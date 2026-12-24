import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createId, sha256Hex } from '../shared/ids.js'
import {
  kbSuggestedTargetSchema,
  type KbConfigState,
  type KbMode,
  type KbSuggestedTarget,
  type KbSyncRecord,
} from '../shared/m3-schemas.js'
import { isPathWithinRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type { M3Store } from './m3-storage.js'
import type { WikiBridgeLike, WikiSnippet } from './memory-engine.js'
import { compileRedactor } from './redaction.js'
import { atomicWriteFile } from './storage.js'
import { SubprocessRunner } from './subprocess.js'

/** Only confirmed directories are valid read targets; `sessions/` and `candidates/` are excluded. */
export const CONFIRMED_WIKI_DIRS = [
  'projects',
  'decisions',
  'lessons',
  'people',
  'knowledge',
] as const

const CONFIRMED_DIR_SET = new Set<string>(CONFIRMED_WIKI_DIRS)
const MARKDOWN_EXT_RE = /\.(md|markdown)$/i
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//
const YAML_PLAIN_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9_./:@+-]*$/
const YAML_RESERVED_WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off'])
const CANDIDATE_REL_PATH_RE = /^candidates\/[^/\\]+\.md$/i
const AWIKI_PATH_TOKEN_RE = /(?:^|[\s\-*•[(`])([A-Za-z0-9_.\-/\\]+\.(?:md|markdown))(?=$|[:\s\]\)\—–`])/i

const DEFAULT_AWIKI_TIMEOUT_MS = 5_000
const AWIKI_MAX_OUTPUT_BYTES = 256 * 1024
const DEFAULT_SEARCH_LIMIT = 3
const MAX_SEARCH_LIMIT = 20
const DEFAULT_MAX_FS_FILES_SCANNED = 200
const DEFAULT_MAX_FS_FILE_BYTES = 128 * 1024
const MAX_CANDIDATE_DEDUP_FILES = 500
const MAX_EXCERPT_CHARS = 360
const MAX_TITLE_CHARS = 80
const MAX_SLUG_CHARS = 60
const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 200

export interface KbBridgeStatus {
  enabled: boolean
  available: boolean
  mode: KbMode
  vaultDir?: string
  writeAuthorized: boolean
  writeAuthorizedAt?: string
  awikiAvailable: boolean
  reason?: string
}

export interface KbCandidateInput {
  memoryId: string
  sourceRef: string
  topicKey: string
  suggestedTarget: KbSuggestedTarget
  title: string
  body: string
  observedAt?: string
}

export type KbWriteResult =
  | {
      status: 'written'
      syncRecord: KbSyncRecord
      filePath: string
    }
  | {
      status: 'deduplicated'
      syncRecordId: string
      candidateRelPath?: string
    }
  | {
      status: 'needs_authorization'
    }
  | {
      status: 'disabled' | 'unavailable'
      reason?: string
    }
  | {
      status: 'rejected_secret'
      reason: string
    }

/** Raised when a Wiki bridge configuration update violates required constraints (maps to HTTP 400). */
export class WikiBridgeConfigError extends Error {
  readonly code: 'missing_vault_dir' | 'invalid_parameter'

  constructor(message: string, code: 'missing_vault_dir' | 'invalid_parameter' = 'invalid_parameter') {
    super(message)
    this.name = 'WikiBridgeConfigError'
    this.code = code
  }
}

export type KbRevokeResult =
  | {
      revoked: true
      syncRecord: KbSyncRecord
    }
  | {
      revoked: false
      reason:
        | 'not_found'
        | 'already_revoked'
        | 'unavailable'
        | 'vault_mismatch'
        | 'path_escape'
        | 'modified_by_user'
        | 'io_error'
      detail?: string
    }

export interface WikiKnowledgeBridgeOptions {
  m3Store: M3Store
  runner?: SubprocessRunner
  awikiPath?: string
  getCustomRedactionPatterns?: () => readonly string[] | undefined
  getSentinelEnv?: () => { homeDir: string; dshHome: string; platform?: NodeJS.Platform }
  onConfigChanged?: (next: KbConfigState) => void
  now?: () => number
  maxFsFilesScanned?: number
  maxFsFileBytes?: number
  awikiTimeoutMs?: number
}

interface ParsedAwikiResult {
  sawPathLine: boolean
  hits: Array<{ relPath: string; title?: string; excerpt?: string }>
}

function toPosixRelPath(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/^\.\//, '')
}

function isConfirmedWikiRelPath(rawRelPath: string): { ok: true; relPosix: string; target: KbSuggestedTarget } | { ok: false } {
  const trimmed = rawRelPath.trim()
  if (!trimmed || trimmed.includes('\0') || URL_SCHEME_RE.test(trimmed)) {
    return { ok: false }
  }
  if (path.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed) || path.posix.isAbsolute(trimmed)) {
    return { ok: false }
  }
  const normalized = path.posix.normalize(trimmed.replaceAll('\\', '/'))
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/')
  ) {
    return { ok: false }
  }
  const topDir = normalized.split('/')[0]?.toLowerCase() ?? ''
  if (!CONFIRMED_DIR_SET.has(topDir)) {
    return { ok: false }
  }
  return {
    ok: true,
    relPosix: normalized,
    target: topDir as KbSuggestedTarget,
  }
}

function toSingleLine(raw: string, maxChars: number): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxChars) return cleaned
  if (maxChars <= 3) return cleaned.slice(0, maxChars)
  return `${cleaned.slice(0, maxChars - 3).trimEnd()}...`
}

function formatYamlScalar(value: string): string {
  const trimmed = value.trim()
  if (
    YAML_PLAIN_SAFE_RE.test(trimmed) &&
    !YAML_RESERVED_WORDS.has(trimmed.toLowerCase()) &&
    !trimmed.includes(': ')
  ) {
    return trimmed
  }
  return JSON.stringify(trimmed)
}

function parseFrontmatter(markdown: string): {
  data: Record<string, string>
  body: string
} {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) {
    return { data: {}, body: normalized }
  }
  const data: Record<string, string> = {}
  for (const line of match[1]!.split('\n')) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const key = line.slice(0, colonIdx).trim()
    let val = line.slice(colonIdx + 1).trim()
    if (!key) continue
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      try {
        val = String(JSON.parse(val))
      } catch {
        val = val.slice(1, -1)
      }
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1).replace(/''/g, "'")
    }
    data[key] = val
  }
  return {
    data,
    body: normalized.slice(match[0].length),
  }
}

function extractTitle(
  frontmatter: Record<string, string>,
  body: string,
  relPosix: string,
): string {
  const fmTitle = frontmatter.title?.trim()
  if (fmTitle) return toSingleLine(fmTitle, MAX_TITLE_CHARS)
  const headingMatch = body.match(/^\s*#\s+(.+)$/m)
  if (headingMatch?.[1]) {
    return toSingleLine(headingMatch[1], MAX_TITLE_CHARS)
  }
  const base = path.posix.basename(relPosix).replace(MARKDOWN_EXT_RE, '')
  return toSingleLine(base, MAX_TITLE_CHARS) || 'Untitled'
}

function extractExcerptAroundTerms(body: string, query: string, terms: readonly string[]): string {
  const lines = body.split('\n')
  const queryLower = query.toLowerCase()
  let bestLineIdx = -1

  for (let i = 0; i < lines.length; i += 1) {
    const lineLower = lines[i]!.toLowerCase()
    if (lineLower.includes(queryLower)) {
      bestLineIdx = i
      break
    }
    if (bestLineIdx === -1 && terms.some((t) => lineLower.includes(t))) {
      bestLineIdx = i
    }
  }

  const snippetSource =
    bestLineIdx >= 0
      ? lines
          .slice(Math.max(0, bestLineIdx), Math.min(lines.length, bestLineIdx + 3))
          .filter((l) => l.trim().length > 0)
          .join(' ')
      : body

  return toSingleLine(snippetSource, MAX_EXCERPT_CHARS)
}

function slugifyCandidate(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/[^a-z0-9\p{Script=Han}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  const sliced = cleaned.slice(0, MAX_SLUG_CHARS).replace(/-+$/g, '')
  return sliced || 'candidate'
}

function formatUtcDate(iso: string): string {
  const parsedMs = Date.parse(iso)
  const dt = Number.isFinite(parsedMs) ? new Date(parsedMs) : new Date()
  const yy = String(dt.getUTCFullYear()).padStart(4, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

async function readBoundedUtf8(filePath: string, maxBytes: number): Promise<string> {
  const handle = await fs.open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(Math.max(0, maxBytes))
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function parseAwikiOutput(stdout: string): ParsedAwikiResult {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return { sawPathLine: false, hits: [] }
  }

  // 1. Tolerantly accept structured JSON arrays or `{ results | items | hits }`.
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? (['results', 'items', 'hits'] as const)
              .map((key) => (parsed as Record<string, unknown>)[key])
              .find((val) => Array.isArray(val))
          : undefined
      if (Array.isArray(list)) {
        const hits: ParsedAwikiResult['hits'] = []
        let sawPathLine = false
        for (const entry of list) {
          if (typeof entry === 'string') {
            sawPathLine = true
            hits.push({ relPath: entry })
            continue
          }
          if (!entry || typeof entry !== 'object') continue
          const rec = entry as Record<string, unknown>
          const rawPath = rec.docPath ?? rec.path ?? rec.file ?? rec.relPath
          if (typeof rawPath !== 'string' || !rawPath.trim()) continue
          sawPathLine = true
          const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : undefined
          const excerptRaw = rec.excerpt ?? rec.snippet ?? rec.summary ?? rec.text
          const excerpt =
            typeof excerptRaw === 'string' && excerptRaw.trim() ? excerptRaw.trim() : undefined
          hits.push({
            relPath: rawPath.trim(),
            ...(title ? { title } : {}),
            ...(excerpt ? { excerpt } : {}),
          })
        }
        return { sawPathLine: sawPathLine || list.length === 0, hits }
      }
    } catch {
      // Fall through to plain-text parsing.
    }
  }

  // 2. Parse line-oriented plain text output (`path:line: excerpt`, `path: excerpt`, or bare path).
  const hits: ParsedAwikiResult['hits'] = []
  let sawPathLine = false
  for (const rawLine of trimmed.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(AWIKI_PATH_TOKEN_RE)
    if (!match?.[1]) continue
    sawPathLine = true
    const relPath = match[1]
    const matchEnd = (match.index ?? 0) + match[0].length
    const remainder = line
      .slice(matchEnd)
      .replace(/^:\d+(?::\d+)?:\s*/, '')
      .replace(/^[:\—–\-]\s*/, '')
      .trim()
    hits.push({
      relPath,
      ...(remainder ? { excerpt: remainder } : {}),
    })
  }
  return { sawPathLine, hits }
}

/**
 * Portable optional bridge for Markdown Wiki / AgentKB vaults.
 * Operates 100% standalone when disabled, unconfigured, or unavailable.
 * Reads strictly from confirmed directories (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`),
 * writes strictly to `candidates/` after explicit first-time authorization and secret gating,
 * never promotes candidates, never invokes `git`, and safely refuses revoking user-modified files.
 */
export class WikiKnowledgeBridge implements WikiBridgeLike {
  private readonly m3Store: M3Store
  private readonly runner: SubprocessRunner
  private readonly awikiPath?: string
  private readonly getCustomRedactionPatterns?: () => readonly string[] | undefined
  private readonly getSentinelEnv?: () => { homeDir: string; dshHome: string; platform?: NodeJS.Platform }
  private readonly onConfigChanged?: (next: KbConfigState) => void
  private readonly now: () => number
  private readonly maxFsFilesScanned: number
  private readonly maxFsFileBytes: number
  private readonly awikiTimeoutMs: number
  private writeChain: Promise<void> = Promise.resolve()

  constructor(opts: WikiKnowledgeBridgeOptions) {
    this.m3Store = opts.m3Store
    this.runner = opts.runner ?? new SubprocessRunner()
    this.awikiPath = opts.awikiPath
    this.getCustomRedactionPatterns = opts.getCustomRedactionPatterns
    this.getSentinelEnv = opts.getSentinelEnv
    this.onConfigChanged = opts.onConfigChanged
    this.now = opts.now ?? (() => Date.now())
    this.maxFsFilesScanned = Math.max(1, opts.maxFsFilesScanned ?? DEFAULT_MAX_FS_FILES_SCANNED)
    this.maxFsFileBytes = Math.max(128, opts.maxFsFileBytes ?? DEFAULT_MAX_FS_FILE_BYTES)
    this.awikiTimeoutMs = Math.max(100, opts.awikiTimeoutMs ?? DEFAULT_AWIKI_TIMEOUT_MS)
  }

  private async resolveReadableVaultDir(rawVaultDir: string | undefined): Promise<string | null> {
    const trimmed = rawVaultDir?.trim()
    if (!trimmed) return null
    try {
      const resolved = path.resolve(trimmed)
      const stat = await fs.stat(resolved)
      if (!stat.isDirectory()) return null
      const realDir = await fs.realpath(resolved)
      await fs.access(realDir, fsConstants.R_OK)
      return realDir
    } catch {
      return null
    }
  }

  private async resolveSafeConfirmedFile(
    realVaultDir: string,
    rawRelPath: string,
  ): Promise<{ realTarget: string; docPath: string; target: KbSuggestedTarget } | null> {
    const checked = isConfirmedWikiRelPath(rawRelPath)
    if (!checked.ok) return null

    const absCandidate = path.resolve(realVaultDir, checked.relPosix)
    if (!isPathWithinRoot(absCandidate, realVaultDir)) {
      return null
    }

    try {
      const realTarget = await fs.realpath(absCandidate)
      if (!isPathWithinRoot(realTarget, realVaultDir)) {
        return null
      }
      // Re-validate after symlink resolution so links inside confirmed dirs cannot target sessions/ or candidates/.
      const realRel = toPosixRelPath(path.relative(realVaultDir, realTarget))
      const realChecked = isConfirmedWikiRelPath(realRel)
      if (!realChecked.ok) {
        return null
      }
      const stat = await fs.stat(realTarget)
      if (!stat.isFile()) {
        return null
      }
      return {
        realTarget,
        docPath: checked.relPosix,
        target: realChecked.target,
      }
    } catch {
      return null
    }
  }

  private async resolveSafeCandidatesDir(
    realVaultDir: string,
    opts: { createIfMissing: boolean },
  ): Promise<{ status: 'ok'; realCandidatesDir: string } | { status: 'missing' } | { status: 'escape' }> {
    const candidatesAbs = path.join(realVaultDir, 'candidates')
    if (!isPathWithinRoot(candidatesAbs, realVaultDir)) {
      return { status: 'escape' }
    }

    try {
      const lst = await fs.lstat(candidatesAbs)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        return { status: 'escape' }
      }
      const realCandidatesDir = await fs.realpath(candidatesAbs)
      if (
        !isPathWithinRoot(realCandidatesDir, realVaultDir) ||
        normalizeFsPath(realCandidatesDir) !== normalizeFsPath(path.join(realVaultDir, 'candidates'))
      ) {
        return { status: 'escape' }
      }
      return { status: 'ok', realCandidatesDir }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { status: 'escape' }
      }
    }

    if (!opts.createIfMissing) {
      return { status: 'missing' }
    }

    try {
      await fs.mkdir(candidatesAbs, { recursive: false })
      const lst = await fs.lstat(candidatesAbs)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        return { status: 'escape' }
      }
      const realCandidatesDir = await fs.realpath(candidatesAbs)
      if (
        !isPathWithinRoot(realCandidatesDir, realVaultDir) ||
        normalizeFsPath(realCandidatesDir) !== normalizeFsPath(path.join(realVaultDir, 'candidates'))
      ) {
        return { status: 'escape' }
      }
      return { status: 'ok', realCandidatesDir }
    } catch {
      return { status: 'escape' }
    }
  }

  private async resolveAwikiExecutable(): Promise<string | null> {
    try {
      return await this.runner.resolveExecutable(['awiki'], this.awikiPath)
    } catch {
      return null
    }
  }

  /** Return current bridge availability, authorization state, and `awiki` CLI probe result. */
  async getStatus(): Promise<KbBridgeStatus> {
    const cfg = this.m3Store.getCompanionMeta().kbConfig
    if (!cfg.enabled) {
      return {
        enabled: false,
        available: false,
        mode: 'standalone',
        ...(cfg.vaultDir ? { vaultDir: cfg.vaultDir } : {}),
        writeAuthorized: false,
        ...(cfg.writeAuthorizedAt ? { writeAuthorizedAt: cfg.writeAuthorizedAt } : {}),
        awikiAvailable: false,
        reason: 'disabled',
      }
    }

    if (!cfg.vaultDir?.trim()) {
      return {
        enabled: true,
        available: false,
        mode: 'standalone',
        writeAuthorized: false,
        awikiAvailable: false,
        reason: 'missing_vault_dir',
      }
    }

    const realVaultDir = await this.resolveReadableVaultDir(cfg.vaultDir)
    if (!realVaultDir) {
      return {
        enabled: true,
        available: false,
        mode: 'standalone',
        vaultDir: cfg.vaultDir,
        writeAuthorized: false,
        ...(cfg.writeAuthorizedAt ? { writeAuthorizedAt: cfg.writeAuthorizedAt } : {}),
        awikiAvailable: false,
        reason: 'vault_unavailable',
      }
    }

    const awikiAvailable = (await this.resolveAwikiExecutable()) !== null
    return {
      enabled: true,
      available: true,
      mode: cfg.mode === 'standalone' ? 'readonly' : cfg.mode,
      vaultDir: cfg.vaultDir,
      writeAuthorized: cfg.writeAuthorized,
      ...(cfg.writeAuthorizedAt ? { writeAuthorizedAt: cfg.writeAuthorizedAt } : {}),
      awikiAvailable,
    }
  }

  /**
   * Update Wiki bridge configuration in `dafeiyu_m3_v1.companion_meta.kbConfig`.
   * Changing `vaultDir` resets prior write authorization unless explicitly re-authorized for the new dir.
   */
  async configure(patch: Partial<KbConfigState>): Promise<KbConfigState> {
    const updated = await this.m3Store.updateCompanionMeta((cur) => {
      const prev = cur.kbConfig
      const nextEnabled = patch.enabled !== undefined ? patch.enabled : prev.enabled
      const nextVaultDirRaw = 'vaultDir' in patch ? patch.vaultDir : prev.vaultDir
      const nextVaultDir = nextVaultDirRaw?.trim() ? nextVaultDirRaw.trim() : undefined

      if (nextVaultDir) {
        const sentinelEnv = this.getSentinelEnv?.() ?? {
          homeDir: os.homedir(),
          dshHome: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
          platform: process.platform,
        }
        const platform = sentinelEnv.platform ?? process.platform
        const pathImpl = platform === 'win32' ? path.win32 : path.posix
        const expanded =
          /^~(?:[/\\]|$)/.test(nextVaultDir) && sentinelEnv.homeDir
            ? pathImpl.join(sentinelEnv.homeDir, nextVaultDir.slice(1))
            : nextVaultDir
        const resolvedVault = pathImpl.resolve(expanded)
        if (isSensitivePath(expanded, sentinelEnv) || isSensitivePath(resolvedVault, sentinelEnv)) {
          throw new WikiBridgeConfigError(
            `Refusing sensitive vaultDir path: ${nextVaultDir}`,
            'invalid_parameter',
          )
        }
      }

      const vaultChanged =
        (prev.vaultDir ? normalizeFsPath(path.resolve(prev.vaultDir)) : '') !==
        (nextVaultDir ? normalizeFsPath(path.resolve(nextVaultDir)) : '')

      if (patch.writeAuthorized === true && !nextVaultDir) {
        throw new WikiBridgeConfigError(
          'Cannot authorize Wiki candidate writes without a vaultDir',
          'missing_vault_dir',
        )
      }

      if (!nextEnabled) {
        return {
          ...cur,
          kbConfig: {
            enabled: false,
            ...(nextVaultDir ? { vaultDir: nextVaultDir } : {}),
            mode: 'standalone',
            writeAuthorized: false,
          },
        }
      }

      let nextWriteAuthorized = vaultChanged ? false : prev.writeAuthorized
      let nextWriteAuthorizedAt = vaultChanged ? undefined : prev.writeAuthorizedAt
      let nextMode: KbMode = patch.mode ?? (prev.mode === 'standalone' ? 'readonly' : prev.mode)

      if (vaultChanged && patch.writeAuthorized !== true && nextMode === 'candidates_write') {
        nextMode = 'readonly'
      }

      if (patch.writeAuthorized === false || patch.mode === 'readonly' || patch.mode === 'standalone') {
        nextWriteAuthorized = false
        nextWriteAuthorizedAt = undefined
        if (nextMode === 'candidates_write' || nextMode === 'standalone') {
          nextMode = 'readonly'
        }
      } else if (patch.writeAuthorized === true) {
        nextWriteAuthorized = true
        nextWriteAuthorizedAt = patch.writeAuthorizedAt ?? new Date(this.now()).toISOString()
        nextMode = 'candidates_write'
      } else if (nextMode === 'candidates_write' && !nextWriteAuthorized) {
        // Never allow `mode: 'candidates_write'` to bypass explicit first-time write authorization.
        nextMode = 'readonly'
      } else if (nextMode === 'standalone') {
        nextMode = 'readonly'
      }

      const nextConfig: KbConfigState = {
        enabled: true,
        ...(nextVaultDir ? { vaultDir: nextVaultDir } : {}),
        mode: nextMode,
        writeAuthorized: nextWriteAuthorized,
        ...(nextWriteAuthorized && nextWriteAuthorizedAt ? { writeAuthorizedAt: nextWriteAuthorizedAt } : {}),
      }

      return {
        ...cur,
        kbConfig: nextConfig,
      }
    })

    this.onConfigChanged?.(updated.kbConfig)
    return updated.kbConfig
  }

  /**
   * Search confirmed Wiki directories (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`).
   * Prefers `awiki --vault <vaultDir> search <query>` (no shell) and falls back to bounded pure-FS search.
   * Never throws and never returns snippets from `sessions/`, `candidates/`, or symlink escapes.
   */
  async searchConfirmed(query: string, limit: number = DEFAULT_SEARCH_LIMIT): Promise<WikiSnippet[]> {
    const trimmed = query.trim()
    if (!trimmed || trimmed.includes('\0')) return []

    const cfg = this.m3Store.getCompanionMeta().kbConfig
    if (!cfg.enabled || cfg.mode === 'standalone') return []

    const realVaultDir = await this.resolveReadableVaultDir(cfg.vaultDir)
    if (!realVaultDir) return []

    const safeLimit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(limit)))

    const awikiResult = await this.tryAwikiSearch(realVaultDir, trimmed, safeLimit)
    if (awikiResult !== null) {
      return awikiResult
    }

    return this.searchConfirmedFs(realVaultDir, trimmed, safeLimit)
  }

  private async tryAwikiSearch(
    realVaultDir: string,
    query: string,
    limit: number,
  ): Promise<WikiSnippet[] | null> {
    const awikiBin = await this.resolveAwikiExecutable()
    if (!awikiBin) return null

    try {
      const res = await this.runner.run({
        argv: [awikiBin, '--vault', realVaultDir, 'search', query],
        cwd: realVaultDir,
        timeoutMs: this.awikiTimeoutMs,
        maxOutputBytes: AWIKI_MAX_OUTPUT_BYTES,
      })
      if (res.exitCode !== 0 || res.timedOut || res.aborted) {
        return null
      }
      if (!res.stdout.trim()) {
        return []
      }

      const parsed = parseAwikiOutput(res.stdout)
      if (!parsed.sawPathLine) {
        // Non-empty unrecognized stdout format -> safely fall back to pure-FS confirmed search.
        return null
      }

      const snippets: WikiSnippet[] = []
      const seenPaths = new Set<string>()
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0)

      for (const hit of parsed.hits) {
        if (snippets.length >= limit) break
        const safe = await this.resolveSafeConfirmedFile(realVaultDir, hit.relPath)
        if (!safe || seenPaths.has(safe.docPath)) continue
        seenPaths.add(safe.docPath)

        let title = hit.title ? toSingleLine(hit.title, MAX_TITLE_CHARS) : ''
        let excerpt = hit.excerpt ? toSingleLine(hit.excerpt, MAX_EXCERPT_CHARS) : ''

        if (!title || !excerpt) {
          try {
            const raw = await readBoundedUtf8(safe.realTarget, this.maxFsFileBytes)
            const { data, body } = parseFrontmatter(raw)
            if (!title) title = extractTitle(data, body, safe.docPath)
            if (!excerpt) excerpt = extractExcerptAroundTerms(body, query, terms)
          } catch {
            continue
          }
        }

        snippets.push({
          docPath: safe.docPath,
          title,
          excerpt,
          target: safe.target,
        })
      }

      return snippets
    } catch {
      return null
    }
  }

  private async searchConfirmedFs(
    realVaultDir: string,
    query: string,
    limit: number,
  ): Promise<WikiSnippet[]> {
    const queryLower = query.toLowerCase()
    const terms = Array.from(new Set(queryLower.split(/\s+/).filter((t) => t.length > 0)))
    const visitedDirs = new Set<string>()
    const scored: Array<{ snippet: WikiSnippet; score: number }> = []
    let filesScanned = 0

    const walkDir = async (dirPath: string): Promise<void> => {
      if (filesScanned >= this.maxFsFilesScanned) return

      let realDir: string
      try {
        realDir = await fs.realpath(dirPath)
      } catch {
        return
      }
      if (!isPathWithinRoot(realDir, realVaultDir)) return
      const realDirRel = toPosixRelPath(path.relative(realVaultDir, realDir))
      if (!isConfirmedWikiRelPath(realDirRel).ok) return
      const visitKey = normalizeFsPath(realDir)
      if (visitedDirs.has(visitKey)) return
      visitedDirs.add(visitKey)

      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(realDir, { withFileTypes: true })
      } catch {
        return
      }

      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (filesScanned >= this.maxFsFilesScanned) return
        if (entry.name.startsWith('.')) continue
        const fullPath = path.join(realDir, entry.name)

        if (entry.isDirectory()) {
          await walkDir(fullPath)
          continue
        }
        if (entry.isSymbolicLink()) {
          // Only descend/read symlinks if their resolved realpath stays strictly inside confirmed dirs.
          try {
            const realLinked = await fs.realpath(fullPath)
            if (!isPathWithinRoot(realLinked, realVaultDir)) continue
            const linkedRel = toPosixRelPath(path.relative(realVaultDir, realLinked))
            if (!isConfirmedWikiRelPath(linkedRel).ok) continue
            const lst = await fs.stat(realLinked)
            if (lst.isDirectory()) {
              await walkDir(realLinked)
              continue
            }
            if (!lst.isFile() || !MARKDOWN_EXT_RE.test(entry.name)) continue
          } catch {
            continue
          }
        } else if (!entry.isFile() || !MARKDOWN_EXT_RE.test(entry.name)) {
          continue
        }

        const relPath = toPosixRelPath(path.relative(realVaultDir, fullPath))
        const safe = await this.resolveSafeConfirmedFile(realVaultDir, relPath)
        if (!safe) continue

        filesScanned += 1
        let raw: string
        try {
          raw = await readBoundedUtf8(safe.realTarget, this.maxFsFileBytes)
        } catch {
          continue
        }

        const { data, body } = parseFrontmatter(raw)
        const title = extractTitle(data, body, safe.docPath)
        const titleLower = `${title} ${safe.docPath}`.toLowerCase()
        const bodyLower = body.toLowerCase()

        let score = 0
        if (titleLower.includes(queryLower)) score += 10
        if (bodyLower.includes(queryLower)) score += 6
        for (const term of terms) {
          if (titleLower.includes(term)) score += 3
          if (bodyLower.includes(term)) score += 1
        }
        if (score === 0) continue

        scored.push({
          score,
          snippet: {
            docPath: safe.docPath,
            title,
            excerpt: extractExcerptAroundTerms(body, query, terms),
            target: safe.target,
          },
        })
      }
    }

    for (const dirName of CONFIRMED_WIKI_DIRS) {
      if (filesScanned >= this.maxFsFilesScanned) break
      const rootSub = path.join(realVaultDir, dirName)
      try {
        const stat = await fs.stat(rootSub)
        if (!stat.isDirectory()) continue
      } catch {
        continue
      }
      await walkDir(rootSub)
    }

    scored.sort((a, b) => b.score - a.score || a.snippet.docPath.localeCompare(b.snippet.docPath))
    return scored.slice(0, limit).map((s) => s.snippet)
  }

  private matchesVaultDir(recordVaultDir: string, realVaultDir: string): boolean {
    return normalizeFsPath(path.resolve(recordVaultDir)) === normalizeFsPath(realVaultDir)
  }

  private async legacyCandidateFileExists(
    record: KbSyncRecord,
    realCandidatesDir: string,
  ): Promise<boolean> {
    const relPosix = toPosixRelPath(record.candidateRelPath.trim())
    if (
      !CANDIDATE_REL_PATH_RE.test(relPosix) ||
      relPosix.includes('..') ||
      relPosix.includes('\0')
    ) {
      return false
    }
    const filename = relPosix.slice('candidates/'.length)
    const targetAbs = path.join(realCandidatesDir, filename)
    if (
      !isPathWithinRoot(targetAbs, realCandidatesDir) ||
      normalizeFsPath(path.dirname(targetAbs)) !== normalizeFsPath(realCandidatesDir)
    ) {
      return false
    }
    try {
      const lst = await fs.lstat(targetAbs)
      if (lst.isSymbolicLink() || !lst.isFile()) return false
      const realTarget = await fs.realpath(targetAbs)
      return (
        isPathWithinRoot(realTarget, realCandidatesDir) &&
        normalizeFsPath(path.dirname(realTarget)) === normalizeFsPath(realCandidatesDir)
      )
    } catch {
      return false
    }
  }

  private async findExistingCandidateMatch(
    realVaultDir: string,
    realCandidatesDir: string,
    topicKey: string,
    payloadHash: string,
  ): Promise<{ candidateRelPath: string; syncRecordId: string } | null> {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(realCandidatesDir, { withFileTypes: true })
    } catch {
      return null
    }

    const activeRecords = this.m3Store
      .table('kb_sync_records')
      .list()
      .filter(
        (r) =>
          r.status === 'written' &&
          (!r.vaultDir || this.matchesVaultDir(r.vaultDir, realVaultDir)),
      )
    // Prefer vault-exact records over legacy records missing `vaultDir`.
    const byRelPath = new Map<string, KbSyncRecord>()
    for (const rec of activeRecords) {
      const key = toPosixRelPath(rec.candidateRelPath)
      const prev = byRelPath.get(key)
      if (!prev || (!prev.vaultDir && rec.vaultDir)) {
        byRelPath.set(key, rec)
      }
    }

    let scanned = 0
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (scanned >= MAX_CANDIDATE_DEDUP_FILES) break
      if (!entry.isFile() || !MARKDOWN_EXT_RE.test(entry.name)) continue
      const fullPath = path.join(realCandidatesDir, entry.name)
      try {
        const realTarget = await fs.realpath(fullPath)
        if (!isPathWithinRoot(realTarget, realCandidatesDir)) continue
        scanned += 1
        const raw = await readBoundedUtf8(realTarget, this.maxFsFileBytes)
        const { data } = parseFrontmatter(raw)
        if (data.topic_key === topicKey || data.content_hash === payloadHash) {
          const candidateRelPath = `candidates/${entry.name}`
          const matchedRecord = byRelPath.get(candidateRelPath)
          return {
            candidateRelPath,
            syncRecordId: matchedRecord?.id ?? `existing:${candidateRelPath}`,
          }
        }
      } catch {
        continue
      }
    }
    return null
  }

  /**
   * Write an unconfirmed candidate Markdown note strictly under `<vaultDir>/candidates/`.
   * Requires `enabled === true`, valid `vaultDir`, `writeAuthorized === true`, and `mode === 'candidates_write'`.
   * Rejects payloads containing detected secrets, deduplicates by `topicKey` or payload hash,
   * and records a revocable `KbSyncRecord` (storing the exact file SHA-256 hash for tamper-safe revocation).
   */
  async writeCandidate(input: KbCandidateInput): Promise<KbWriteResult> {
    const run = async (): Promise<KbWriteResult> => {
      const cfg = this.m3Store.getCompanionMeta().kbConfig
      if (!cfg.enabled) {
        return { status: 'disabled' }
      }
      if (!cfg.vaultDir?.trim()) {
        return { status: 'unavailable', reason: 'missing_vault_dir' }
      }
      const realVaultDir = await this.resolveReadableVaultDir(cfg.vaultDir)
      if (!realVaultDir) {
        return { status: 'unavailable', reason: 'vault_unavailable' }
      }
      if (!cfg.writeAuthorized || cfg.mode !== 'candidates_write') {
        return { status: 'needs_authorization' }
      }

      const suggestedTarget = kbSuggestedTargetSchema.parse(input.suggestedTarget)
      const title = input.title.replace(/[\r\n]+/g, ' ').trim()
      const body = input.body.trim()
      const topicKey = input.topicKey.replace(/[\r\n]+/g, ' ').trim()
      const sourceRef = input.sourceRef.replace(/[\r\n]+/g, ' ').trim()

      // Secret gate runs before any directory creation or file write.
      const redactor = compileRedactor(this.getCustomRedactionPatterns?.())
      const fieldsToCheck = [title, body, topicKey, sourceRef]
      if (fieldsToCheck.some((val) => val && redactor.redactText(val) !== val)) {
        return {
          status: 'rejected_secret',
          reason: 'Candidate payload contains detected secret or credential material',
        }
      }

      const candidatesDirRes = await this.resolveSafeCandidatesDir(realVaultDir, {
        createIfMissing: true,
      })
      if (candidatesDirRes.status !== 'ok') {
        return { status: 'unavailable', reason: 'candidates_path_unsafe' }
      }
      const { realCandidatesDir } = candidatesDirRes

      // Payload hash identifies duplicate content across timestamps; file hash guards safe revocation.
      const payloadHash = sha256Hex(`${title}\n\n${body}`)

      const activeRecords = this.m3Store
        .table('kb_sync_records')
        .list()
        .filter((r) => r.status === 'written')
      let existingByTopic: KbSyncRecord | undefined
      for (const rec of activeRecords) {
        if (rec.topicKey !== topicKey) continue
        if (rec.vaultDir) {
          if (this.matchesVaultDir(rec.vaultDir, realVaultDir)) {
            existingByTopic = rec
            break
          }
          continue
        }
        // Legacy records without `vaultDir` only deduplicate if the file exists in this vault.
        if (await this.legacyCandidateFileExists(rec, realCandidatesDir)) {
          existingByTopic = rec
          break
        }
      }
      if (existingByTopic) {
        return {
          status: 'deduplicated',
          syncRecordId: existingByTopic.id,
          candidateRelPath: existingByTopic.candidateRelPath,
        }
      }

      const existingOnDisk = await this.findExistingCandidateMatch(
        realVaultDir,
        realCandidatesDir,
        topicKey,
        payloadHash,
      )
      if (existingOnDisk) {
        return {
          status: 'deduplicated',
          syncRecordId: existingOnDisk.syncRecordId,
          candidateRelPath: existingOnDisk.candidateRelPath,
        }
      }

      const nowMs = this.now()
      const observedAt = input.observedAt?.trim() || new Date(nowMs).toISOString()
      const datePrefix = formatUtcDate(observedAt)
      const baseSlug = slugifyCandidate(topicKey || title)

      let filename = `${datePrefix}-${baseSlug}.md`
      let targetAbs = path.join(realCandidatesDir, filename)
      try {
        await fs.lstat(targetAbs)
        // Avoid overwriting an unrelated candidate on slug collision.
        filename = `${datePrefix}-${baseSlug}-${payloadHash.slice(0, 8)}.md`
        targetAbs = path.join(realCandidatesDir, filename)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          return { status: 'unavailable', reason: 'candidate_stat_failed' }
        }
      }

      if (!isPathWithinRoot(targetAbs, realCandidatesDir)) {
        return { status: 'unavailable', reason: 'candidates_path_unsafe' }
      }

      const markdown = [
        '---',
        'status: candidate-unconfirmed',
        'source_agent: dsh-dafeiyu',
        `source_ref: ${formatYamlScalar(sourceRef)}`,
        `observed_at: ${formatYamlScalar(observedAt)}`,
        `topic_key: ${formatYamlScalar(topicKey)}`,
        `content_hash: ${payloadHash}`,
        `suggested_target: ${suggestedTarget}`,
        '---',
        '',
        `# ${title}`,
        '',
        body,
        '',
      ].join('\n')

      const fileHash = sha256Hex(markdown)
      await atomicWriteFile(targetAbs, markdown)

      const syncRecord: KbSyncRecord = {
        id: createId('kbs', nowMs),
        vaultDir: realVaultDir,
        candidateRelPath: `candidates/${filename}`,
        memoryId: input.memoryId,
        sourceRef,
        topicKey,
        contentHash: fileHash,
        suggestedTarget,
        writtenAt: new Date(nowMs).toISOString(),
        status: 'written',
      }

      try {
        await this.m3Store.table('kb_sync_records').put(syncRecord.id, syncRecord)
      } catch (err) {
        await fs.unlink(targetAbs).catch(() => {})
        throw err
      }

      return {
        status: 'written',
        syncRecord,
        filePath: targetAbs,
      }
    }

    const op = this.writeChain.then(run, run)
    this.writeChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  /**
   * Safely revoke a previously written candidate file if and only if:
   * - its path stays strictly inside `<vaultDir>/candidates/` (no traversal or symlink swap), and
   * - its current file SHA-256 still matches `record.contentHash` (never deletes user-edited files).
   */
  async revokeCandidate(syncRecordId: string): Promise<KbRevokeResult> {
    const run = async (): Promise<KbRevokeResult> => {
      const record = this.m3Store.table('kb_sync_records').get(syncRecordId)
      if (!record) {
        return { revoked: false, reason: 'not_found' }
      }
      if (record.status === 'revoked') {
        return { revoked: false, reason: 'already_revoked' }
      }

      const relPosix = toPosixRelPath(record.candidateRelPath.trim())
      if (
        !CANDIDATE_REL_PATH_RE.test(relPosix) ||
        relPosix.includes('..') ||
        relPosix.includes('\0')
      ) {
        return {
          revoked: false,
          reason: 'path_escape',
          detail: 'Candidate relative path escapes candidates/',
        }
      }

      const cfg = this.m3Store.getCompanionMeta().kbConfig
      const realVaultDir = await this.resolveReadableVaultDir(cfg.vaultDir)
      if (!realVaultDir) {
        return { revoked: false, reason: 'unavailable', detail: 'Wiki vault is unavailable' }
      }

      if (record.vaultDir && !this.matchesVaultDir(record.vaultDir, realVaultDir)) {
        return {
          revoked: false,
          reason: 'vault_mismatch',
          detail: 'Candidate record belongs to a different Wiki vault',
        }
      }

      const candidatesDirRes = await this.resolveSafeCandidatesDir(realVaultDir, {
        createIfMissing: false,
      })
      if (candidatesDirRes.status === 'escape') {
        return {
          revoked: false,
          reason: 'path_escape',
          detail: 'candidates/ directory failed containment check',
        }
      }

      const markRevoked = async (): Promise<KbRevokeResult> => {
        const updated = await this.m3Store.table('kb_sync_records').update(syncRecordId, (cur) => ({
          ...cur,
          status: 'revoked',
          revokedAt: new Date(this.now()).toISOString(),
        }))
        return { revoked: true, syncRecord: updated }
      }

      if (candidatesDirRes.status === 'missing') {
        return markRevoked()
      }

      const { realCandidatesDir } = candidatesDirRes
      const filename = relPosix.slice('candidates/'.length)
      const targetAbs = path.join(realCandidatesDir, filename)
      if (
        !isPathWithinRoot(targetAbs, realCandidatesDir) ||
        normalizeFsPath(path.dirname(targetAbs)) !== normalizeFsPath(realCandidatesDir)
      ) {
        return { revoked: false, reason: 'path_escape' }
      }

      try {
        const lst = await fs.lstat(targetAbs)
        if (lst.isSymbolicLink() || !lst.isFile()) {
          return {
            revoked: false,
            reason: 'path_escape',
            detail: 'Candidate target is a symlink or non-regular file',
          }
        }
        const realTarget = await fs.realpath(targetAbs)
        if (
          !isPathWithinRoot(realTarget, realCandidatesDir) ||
          normalizeFsPath(path.dirname(realTarget)) !== normalizeFsPath(realCandidatesDir)
        ) {
          return {
            revoked: false,
            reason: 'path_escape',
            detail: 'Candidate target resolved outside candidates/',
          }
        }

        const currentContent = await fs.readFile(realTarget, 'utf8')
        if (sha256Hex(currentContent) !== record.contentHash) {
          return { revoked: false, reason: 'modified_by_user' }
        }

        await fs.unlink(realTarget)
        return markRevoked()
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
          return markRevoked()
        }
        return {
          revoked: false,
          reason: 'io_error',
          detail: err instanceof Error ? err.message : String(err),
        }
      }
    }

    const op = this.writeChain.then(run, run)
    this.writeChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  /** List `KbSyncRecord` entries sorted newest first. */
  async listSyncRecords(limit: number = DEFAULT_LIST_LIMIT): Promise<KbSyncRecord[]> {
    const safeLimit = Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(limit)))
    return this.m3Store
      .table('kb_sync_records')
      .list()
      .sort((a, b) => b.writtenAt.localeCompare(a.writtenAt))
      .slice(0, safeLimit)
  }
}
