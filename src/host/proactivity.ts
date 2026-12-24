import { createHash } from 'node:crypto'
import type fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { M2_DEFAULTS, M3_DEFAULTS } from '../shared/constants.js'
import type {
  CommitmentItem,
  MatterItem,
  ProactivityState,
} from '../shared/m3-schemas.js'
import { isPathWithinAnyRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type { ActivityItem } from '../shared/schemas.js'
import type { CollectSourcesResult } from './activity-pool.js'
import { formatDateInTimezone, getProactiveBudgetStatus, recordProactiveTokens } from './budget.js'
import { isSourceIdConsented } from './companion-tools.js'
import type { M3Store } from './m3-storage.js'
import type { MemoryEngine } from './memory-engine.js'
import { compileRedactor } from './redaction.js'
import { isInQuietHours, type TriggerEvent } from './scheduler.js'
import type { SentinelEnv } from './sentinel.js'
import type { SubprocessRunner } from './subprocess.js'

export type ProactivityTrigger =
  | { kind: 'heartbeat' }
  | { kind: 'event'; event: TriggerEvent }
  | {
      kind: 'task_event'
      cardId: string
      runId?: string
      status: 'completed' | 'failed' | 'needs_input'
      summary: string
      targetWorkspace?: string
      matterId?: string
    }
  | { kind: 'commitment_check'; commitmentId?: string }
  | { kind: 'manual_check'; signals?: ObservedSignal[] }

export interface ObservedSignal {
  id: string
  kind: 'commitment_file_tail' | 'commitment_source' | 'commitment_due' | 'task_event' | 'global_source' | 'trigger_event'
  commitmentId?: string
  matterId?: string
  targetWorkspace?: string
  fileGlobs?: string[]
  keywords?: string[]
  matchedFile?: string
  matchedEvidence?: string
  actionPolicy?: CommitmentItem['actionPolicy']
  verifyGitArgv?: readonly string[]
  signalHash: string
  title: string
  summary: string
  urgency: 'low' | 'normal' | 'high'
  fastPath: boolean
  observedAt: string
}

export type ThinkDecision = 'silent' | 'verify_readonly' | 'notify' | 'memory_update_only'

export interface ThinkOutput {
  decision: ThinkDecision
  summary?: string
  text?: string
  urgency?: 'low' | 'normal' | 'high'
  targetWorkspace?: string
  verifyGitArgv?: readonly string[]
  fileGlobs?: string[]
  memoryNote?: {
    title: string
    summary: string
    content?: string
  }
  tokensUsed?: number
}

export interface ReadonlyVerifyResult {
  confirmed: boolean
  evidence?: string
}

export type ProactivityCycleOutcome =
  | 'silent'
  | 'deferred'
  | 'notified'
  | 'memory_updated'

export interface ProactivityCycleResult {
  outcome: ProactivityCycleOutcome
  reason: string
  thinkCalled: boolean
  tokensUsed: number
  signalsObserved: number
  signalsPassedTriage: number
  unreadCount?: number
}

export interface CompanionNoticeSink {
  deliverProactiveNotice(opts: {
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'
    summary: string
    text: string
    incrementUnread?: boolean
  }): Promise<{ sessionId: string; unreadCount: number }>
}

export interface DeferNotificationInput {
  kind: string
  title: string
  summary: string
  relatedId?: string
  wakeSteward?: boolean
}

export interface ProactivityEngineDeps {
  m3Store: M3Store
  memory?: MemoryEngine
  companion: CompanionNoticeSink
  runner?: SubprocessRunner
  isLeaseOwner: () => boolean
  isUserActive: () => boolean
  getAllowlistRoots: () => readonly string[]
  getQuietHours: () => { start: string; end: string } | undefined
  getTimezone: () => string
  getSentinelEnv: () => SentinelEnv
  getCustomRedactionPatterns?: () => readonly string[] | undefined
  collectConsentedSources?: (opts: {
    sourceIds: readonly string[]
    since?: string
    limit?: number
  }) => Promise<CollectSourcesResult>
  deferNotification?: (notice: DeferNotificationInput) => Promise<void>
  think?: (input: {
    contextText: string
    signals: readonly ObservedSignal[]
    matters: readonly MatterItem[]
    commitments: readonly CommitmentItem[]
    signal: AbortSignal
  }) => Promise<ThinkOutput>
  verifyReadonly?: (input: {
    signal: ObservedSignal
    targetWorkspace: string
    allowlistRoots: readonly string[]
    runner?: SubprocessRunner
  }) => Promise<ReadonlyVerifyResult>
  now?: () => number
  proactiveDailyTokenCap?: number
  globalCooldownMinutes?: number
  defaultHeartbeatMinutes?: number
  thinkTimeoutMs?: number
  antiSpamFloorMs?: number
}

const GLOBAL_BG_SOURCES = ['dsh', 'codex', 'agy', 'github'] as const
const DEFAULT_PROBE_GLOBS = ['**/*.log', '**/*.txt', '**/*.jsonl'] as const
const DEFAULT_HEARTBEAT_MINUTES = 30
const SIGNAL_DEDUP_WINDOW_MS = 24 * 60 * 60_000
const ANTI_SPAM_FLOOR_MS = 60_000
const THINK_MAX_CONTEXT_CHARS = M3_DEFAULTS.proactiveThinkMaxInputTokens
const WALK_MAX_DEPTH = 4
const WALK_MAX_ENTRIES = 2000
const DISMISS_COOLDOWN_MS = [
  2 * 60 * 60_000,
  6 * 60 * 60_000,
  24 * 60 * 60_000,
] as const
const ACTED_WEIGHT_DELTA = 0.15
const DISMISSED_WEIGHT_DELTA = 0.25
const MIN_TOPIC_WEIGHT = 0.1
const MAX_TOPIC_WEIGHT = 2.0

const SKIP_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
])

const SENSITIVE_NAME_SEGMENTS = new Set([
  '.env',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.credentials',
  'credentials',
])

const DEFAULT_ERROR_PATTERNS = [
  /\bERROR\b/i,
  /\bFATAL\b/i,
  /\bCRITICAL\b/i,
  /\bException\b/i,
  /\bTraceback\b/i,
  /Data too long/i,
  /\bECONNREFUSED\b/i,
  /\bETIMEDOUT\b/i,
] as const

const ALLOWED_READONLY_GIT_ARGVS: ReadonlyArray<readonly string[]> = [
  ['git', 'status', '--porcelain'],
  ['git', 'log', '-n', '5', '--oneline'],
  ['git', 'diff', '--stat'],
]

const ABS_PATH_GLOB_RE = /^(?:[a-zA-Z]:[\\/]|[a-zA-Z]:|\\\\|\/)/

/** Check whether a git argv exactly matches the L0 readonly whitelist (no shell, no arbitrary args). */
export function isAllowedReadonlyGitArgv(argv: readonly string[]): boolean {
  return ALLOWED_READONLY_GIT_ARGVS.some(
    (allowed) => allowed.length === argv.length && allowed.every((tok, idx) => argv[idx] === tok),
  )
}

function isSensitiveSegmentOrName(segment: string): boolean {
  const lower = segment.toLowerCase().trim()
  if (!lower) return false
  if (lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env') || /\.env(?:$|\*|\.)/i.test(lower)) {
    return true
  }
  if (SENSITIVE_NAME_SEGMENTS.has(lower)) return true
  if (lower.endsWith('.credentials') || lower === '.credentials' || lower.startsWith('.credentials.')) {
    return true
  }
  return false
}

/** Reject `fileGlobs` containing traversal (`..`), absolute paths, or sensitive file patterns. */
export function validateProbeFileGlobs(
  fileGlobs: readonly string[] | undefined,
): { ok: true; globs: string[] } | { ok: false; reason: string } {
  const rawList = fileGlobs && fileGlobs.length > 0 ? fileGlobs : [...DEFAULT_PROBE_GLOBS]
  const clean: string[] = []

  for (const raw of rawList) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed.includes('\0')) {
      return { ok: false, reason: 'Probe glob contains NUL byte' }
    }
    if (ABS_PATH_GLOB_RE.test(trimmed)) {
      return { ok: false, reason: `Probe glob must be relative, rejected: "${trimmed}"` }
    }
    const posix = trimmed.replaceAll('\\', '/')
    if (posix.startsWith('/')) {
      return { ok: false, reason: `Probe glob must be relative, rejected: "${trimmed}"` }
    }
    const segments = posix.split('/').filter(Boolean)
    if (segments.length === 0) continue
    if (segments.some((seg) => seg === '..')) {
      return { ok: false, reason: `Probe glob traversal rejected: "${trimmed}"` }
    }
    if (segments.some((seg) => isSensitiveSegmentOrName(seg))) {
      return { ok: false, reason: `Probe glob targets sensitive path: "${trimmed}"` }
    }
    clean.push(segments.join('/'))
  }

  return { ok: true, globs: clean.length > 0 ? clean : [...DEFAULT_PROBE_GLOBS] }
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch
}

function compileGlob(pattern: string): { hasSlash: boolean; regex: RegExp } {
  const normalized = pattern.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  let regexStr = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 2
        } else {
          regexStr += '.*'
          i += 1
        }
      } else {
        regexStr += '[^/]*'
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
    } else {
      regexStr += escapeRegexChar(ch)
    }
  }
  regexStr += '$'
  return { hasSlash: normalized.includes('/'), regex: new RegExp(regexStr, 'i') }
}

function isSafeRelativeFile(relPosix: string): boolean {
  const segments = relPosix.split('/').filter(Boolean)
  if (segments.length === 0) return false
  if (segments.some((s) => s === '..' || isSensitiveSegmentOrName(s))) return false
  return true
}

export function hashSignal(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

function makeSignalDedupKey(sig: Pick<ObservedSignal, 'matterId' | 'commitmentId' | 'signalHash'>): string {
  const scope = sig.matterId ?? sig.commitmentId ?? 'global'
  return `${scope}::${sig.signalHash}`
}

async function resolveRealAllowlistRoots(roots: readonly string[]): Promise<string[]> {
  const out: string[] = []
  for (const root of roots) {
    if (!root || !root.trim()) continue
    const abs = path.resolve(root.trim())
    try {
      out.push(await fs.realpath(abs))
    } catch {
      out.push(abs)
    }
  }
  return out
}

export interface ValidatedWorkspaceResult {
  ok: true
  realWorkspace: string
  realAllowlistRoots: string[]
}

export async function validateAllowlistedWorkspace(
  targetWorkspace: string | undefined,
  allowlistRoots: readonly string[],
  env: SentinelEnv,
): Promise<ValidatedWorkspaceResult | { ok: false; reason: string }> {
  if (!targetWorkspace || !targetWorkspace.trim()) {
    return { ok: false, reason: 'Missing targetWorkspace' }
  }
  const platform = env.platform ?? process.platform
  const absTarget = path.resolve(targetWorkspace.trim())
  if (isSensitivePath(absTarget, env)) {
    return { ok: false, reason: `Sensitive targetWorkspace blocked: ${absTarget}` }
  }
  const realAllowlistRoots = await resolveRealAllowlistRoots(allowlistRoots)
  if (realAllowlistRoots.length === 0) {
    return { ok: false, reason: 'allowlistRoots is empty' }
  }
  if (!isPathWithinAnyRoot(absTarget, allowlistRoots, platform) && !isPathWithinAnyRoot(absTarget, realAllowlistRoots, platform)) {
    return { ok: false, reason: `targetWorkspace outside allowlistRoots: ${absTarget}` }
  }

  let realWorkspace: string
  try {
    realWorkspace = await fs.realpath(absTarget)
  } catch (err) {
    return { ok: false, reason: `Unable to resolve targetWorkspace: ${err instanceof Error ? err.message : String(err)}` }
  }

  if (isSensitivePath(realWorkspace, env)) {
    return { ok: false, reason: `Sensitive resolved targetWorkspace blocked: ${realWorkspace}` }
  }
  if (!isPathWithinAnyRoot(realWorkspace, realAllowlistRoots, platform)) {
    return { ok: false, reason: `Resolved targetWorkspace escapes allowlistRoots: ${realWorkspace}` }
  }

  return { ok: true, realWorkspace, realAllowlistRoots }
}

export interface BoundedFileTailResult {
  text: string
  nextOffset: number
  bytesRead: number
  rotated: boolean
}

/** Read at most `maxBytes` from the tail of `filePath` starting at `offset` (handling rotation/truncation). */
export async function readFileTailBounded(
  filePath: string,
  offset: number | undefined,
  maxBytes: number,
): Promise<BoundedFileTailResult> {
  const safeMax = Math.max(1, Math.min(256 * 1024, Math.floor(maxBytes)))
  const fh = await fs.open(filePath, 'r')
  try {
    const stat = await fh.stat()
    if (!stat.isFile()) {
      return { text: '', nextOffset: 0, bytesRead: 0, rotated: false }
    }
    const size = stat.size
    let rotated = false
    let start: number
    if (offset !== undefined && Number.isFinite(offset) && offset >= 0) {
      if (size < offset) {
        rotated = true
        start = Math.max(0, size - safeMax)
      } else if (size === offset) {
        return { text: '', nextOffset: size, bytesRead: 0, rotated: false }
      } else {
        start = Math.max(offset, size - safeMax)
      }
    } else {
      start = Math.max(0, size - safeMax)
    }

    const length = Math.max(0, size - start)
    if (length === 0) {
      return { text: '', nextOffset: size, bytesRead: 0, rotated }
    }
    const buf = Buffer.allocUnsafe(length)
    const { bytesRead } = await fh.read(buf, 0, length, start)
    return {
      text: buf.subarray(0, bytesRead).toString('utf8'),
      nextOffset: start + bytesRead,
      bytesRead,
      rotated,
    }
  } finally {
    await fh.close()
  }
}

export async function collectSafeMatchedFiles(
  realWorkspace: string,
  realAllowlistRoots: readonly string[],
  fileGlobs: readonly string[],
  env: SentinelEnv,
): Promise<string[]> {
  const platform = env.platform ?? process.platform
  const matchers = fileGlobs.map(compileGlob)
  const visitedDirs = new Set<string>([normalizeFsPath(realWorkspace, platform)])
  const results: string[] = []
  let entriesSeen = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > WALK_MAX_DEPTH || entriesSeen >= WALK_MAX_ENTRIES) return
    let entries: fsSync.Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entriesSeen >= WALK_MAX_ENTRIES) return
      entriesSeen += 1
      const fullPath = path.join(dir, entry.name)
      const relPosix = path.relative(realWorkspace, fullPath).replaceAll('\\', '/')
      if (!relPosix || relPosix.startsWith('..')) continue

      let lstat: fsSync.Stats
      try {
        lstat = await fs.lstat(fullPath)
      } catch {
        continue
      }

      if (lstat.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name.toLowerCase()) || isSensitiveSegmentOrName(entry.name)) {
          continue
        }
        let realDir: string
        try {
          realDir = await fs.realpath(fullPath)
        } catch {
          continue
        }
        if (
          !isPathWithinAnyRoot(realDir, [realWorkspace], platform) ||
          !isPathWithinAnyRoot(realDir, realAllowlistRoots, platform) ||
          isSensitivePath(realDir, env)
        ) {
          continue
        }
        const norm = normalizeFsPath(realDir, platform)
        if (!visitedDirs.has(norm)) {
          visitedDirs.add(norm)
          await walk(realDir, depth + 1)
        }
        continue
      }

      if (!lstat.isFile() && !lstat.isSymbolicLink()) continue
      if (!isSafeRelativeFile(relPosix)) continue

      const basename = path.posix.basename(relPosix)
      const matched = matchers.some((m) =>
        m.hasSlash ? m.regex.test(relPosix) : m.regex.test(basename),
      )
      if (!matched) continue

      let realFile: string
      try {
        realFile = await fs.realpath(fullPath)
        const realStat = await fs.stat(realFile)
        if (!realStat.isFile()) continue
      } catch {
        continue
      }

      if (
        !isPathWithinAnyRoot(realFile, [realWorkspace], platform) ||
        !isPathWithinAnyRoot(realFile, realAllowlistRoots, platform) ||
        isSensitivePath(fullPath, env) ||
        isSensitivePath(realFile, env)
      ) {
        continue
      }

      results.push(realFile)
    }
  }

  await walk(realWorkspace, 0)
  return results
}

export function matchProbeErrorLines(text: string, keywords?: readonly string[]): string[] {
  const lines = text.split(/\r?\n/)
  const trimmedKeywords = (keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  const hits: string[] = []

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (trimmedKeywords.length > 0) {
      const lower = line.toLowerCase()
      if (trimmedKeywords.some((kw) => lower.includes(kw))) {
        hits.push(line)
      }
    } else if (DEFAULT_ERROR_PATTERNS.some((re) => re.test(line))) {
      hits.push(line)
    }
  }

  return hits
}

export function pruneRecentHashes(
  recent: Record<string, string>,
  nowMs: number,
): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const [key, iso] of Object.entries(recent)) {
    const ts = Date.parse(iso)
    if (Number.isFinite(ts) && nowMs - ts < SIGNAL_DEDUP_WINDOW_MS) {
      kept[key] = iso
    }
  }
  return kept
}

function buildBoundedThinkContext(
  signals: readonly ObservedSignal[],
  matters: readonly MatterItem[],
  commitments: readonly CommitmentItem[],
): string {
  const lines: string[] = ['## Candidate Signals']
  for (const sig of signals.slice(0, 10)) {
    lines.push(`- [${sig.urgency}] (${sig.kind}) ${sig.title}: ${sig.summary}`)
  }
  if (matters.length > 0) {
    lines.push('', '## Active Matters')
    for (const m of matters.slice(0, 8)) {
      lines.push(`- [${m.state}] ${m.title}: ${m.summary}`)
    }
  }
  if (commitments.length > 0) {
    lines.push('', '## Active Commitments')
    for (const c of commitments.slice(0, 8)) {
      lines.push(`- ${c.statement} (${c.triggerSpec.conditionSummary})`)
    }
  }
  const full = lines.join('\n')
  if (full.length <= THINK_MAX_CONTEXT_CHARS) return full
  return `${full.slice(0, THINK_MAX_CONTEXT_CHARS - 14)}\n...[truncated]`
}

function formatSignalNotice(signal: ObservedSignal): { summary: string; text: string } {
  const evidence = signal.matchedEvidence ? `\n${signal.matchedEvidence}` : ''
  const summary = signal.title.slice(0, 160)
  const text = `${signal.title}：${signal.summary}${evidence}`.slice(0, 1200)
  return { summary, text }
}

/**
 * 5-Stage M3 Proactivity Engine:
 * Observe (0 Token) -> 6-Gate Triage (0 Token) -> Bounded Think -> L0 Readonly Verify -> Notify & Adapt.
 */
export class ProactivityEngine {
  private readonly deps: ProactivityEngineDeps
  private readonly now: () => number
  private readonly perFileOffsets = new Map<string, number>()
  private readonly dismissStreaks = new Map<string, number>()

  constructor(deps: ProactivityEngineDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
  }

  private getRedactor() {
    const custom = this.deps.getCustomRedactionPatterns?.()
    return compileRedactor(custom ? [...custom] : undefined)
  }

  private getDefaultHeartbeatMinutes(): number {
    return this.deps.defaultHeartbeatMinutes ?? DEFAULT_HEARTBEAT_MINUTES
  }

  private getMaxHeartbeatMinutes(): number {
    return M3_DEFAULTS.proactiveMaxBackoffHours * 60
  }

  private getGlobalCooldownMs(): number {
    return (this.deps.globalCooldownMinutes ?? M2_DEFAULTS.cooldownMinutes) * 60_000
  }

  private getAntiSpamFloorMs(): number {
    return this.deps.antiSpamFloorMs ?? ANTI_SPAM_FLOOR_MS
  }

  async runCycle(trigger: ProactivityTrigger): Promise<ProactivityCycleResult> {
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()

    // Gate 1 (checked early before any disk/source probes when passive)
    if (!this.deps.isLeaseOwner()) {
      return {
        outcome: 'silent',
        reason: 'not_lease_owner',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: 0,
        signalsPassedTriage: 0,
      }
    }

    // Stage 1: 0-Token Observe (defer cursor commits until signals are actually handled by Stage 2–5)
    const deferredCommits = new Map<string, () => Promise<void>>()
    const observed = await this.observe(trigger, nowMs, nowIso, deferredCommits)
    if (observed.length === 0) {
      return {
        outcome: 'silent',
        reason: 'no_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: 0,
        signalsPassedTriage: 0,
      }
    }

    const commitSignals = async (signals: readonly ObservedSignal[]): Promise<void> => {
      for (const sig of signals) {
        const fn = deferredCommits.get(sig.id)
        if (fn) {
          deferredCommits.delete(sig.id)
          await fn()
        }
      }
    }

    const state = this.deps.m3Store.getProactivityState()
    const recentHashes = pruneRecentHashes(state.recentSignalHashes, nowMs)

    // Stage 2: 0-Token 6-Gate Triage
    // Gate 2: quietHours (with 24h dedup so repeated cycles never double-defer the same signal)
    if (isInQuietHours(this.deps.getQuietHours(), this.deps.getTimezone(), nowMs)) {
      const urgentNew = observed.filter(
        (s) => s.urgency === 'high' && recentHashes[makeSignalDedupKey(s)] === undefined,
      )
      if (urgentNew.length > 0) {
        if (this.deps.deferNotification) {
          const redactor = this.getRedactor()
          for (const sig of urgentNew) {
            await this.deps.deferNotification({
              kind: sig.kind,
              title: redactor.redactText(sig.title),
              summary: redactor.redactText(sig.summary),
              relatedId: sig.matterId ?? sig.commitmentId,
              wakeSteward: true,
            })
          }
          const nextHashes = this.markSignalHashes(recentHashes, urgentNew, nowIso)
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: nextHashes,
          }))
          await commitSignals(urgentNew)
        }
      }
      return {
        outcome: 'deferred',
        reason: 'quiet_hours',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Gate 3: user actively typing / companion generating (do NOT commit probe cursors!)
    if (this.deps.isUserActive()) {
      return {
        outcome: 'silent',
        reason: 'user_active',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    const mattersById = new Map(
      this.deps.m3Store.table('matters').list().map((m) => [m.id, m]),
    )

    // Gate 6 (dedup 24h) + snoozed matter drop
    const alreadyDup: ObservedSignal[] = []
    const nonDup = observed.filter((sig) => {
      if (sig.matterId) {
        const matter = mattersById.get(sig.matterId)
        if (matter?.state === 'snoozed' && matter.snoozeUntil) {
          const until = Date.parse(matter.snoozeUntil)
          if (Number.isFinite(until) && until > nowMs) return false
        }
      }
      const key = makeSignalDedupKey(sig)
      if (recentHashes[key] !== undefined) {
        alreadyDup.push(sig)
        return false
      }
      return true
    })
    if (alreadyDup.length > 0) {
      await commitSignals(alreadyDup)
    }
    if (nonDup.length === 0) {
      return {
        outcome: 'silent',
        reason: 'duplicate_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Gate 4: global cooldown (20m) & exponential per-matter cooldown (do NOT commit blocked cursors!)
    const lastProactiveMs = state.lastProactiveAt ? Date.parse(state.lastProactiveAt) : NaN
    const globalCooldownMs = this.getGlobalCooldownMs()
    const antiSpamFloorMs = this.getAntiSpamFloorMs()
    const inGlobalCooldown =
      Number.isFinite(lastProactiveMs) && nowMs - lastProactiveMs < globalCooldownMs
    const inAntiSpamFloor =
      Number.isFinite(lastProactiveMs) && nowMs - lastProactiveMs < antiSpamFloorMs

    let sawGlobalCooldown = false
    let sawMatterCooldown = false
    const cooledPassed = nonDup.filter((sig) => {
      const canBypassCooldown = sig.fastPath && sig.urgency === 'high' && !inAntiSpamFloor
      if (inGlobalCooldown && !canBypassCooldown) {
        sawGlobalCooldown = true
        return false
      }
      const cooldownKey = sig.matterId ?? sig.commitmentId
      if (cooldownKey) {
        const untilIso = state.matterCooldowns[cooldownKey]
        if (untilIso) {
          const untilMs = Date.parse(untilIso)
          if (Number.isFinite(untilMs) && untilMs > nowMs && !canBypassCooldown) {
            sawMatterCooldown = true
            return false
          }
        }
      }
      return true
    })

    if (cooledPassed.length === 0) {
      return {
        outcome: 'silent',
        reason: sawMatterCooldown ? 'matter_cooldown' : sawGlobalCooldown ? 'global_cooldown' : 'global_cooldown',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Fast path: process ALL eligible direct high-signal alerts (0 LLM tokens!) without dropping concurrent hits
    const fastPathSignals = cooledPassed.filter((s) => s.fastPath)
    if (fastPathSignals.length > 0) {
      return this.handleFastPathSignals(
        fastPathSignals,
        recentHashes,
        observed.length,
        cooledPassed.length,
        nowMs,
        nowIso,
        commitSignals,
      )
    }

    // Gate 5: proactive daily token budget
    const date = formatDateInTimezone(nowMs, this.deps.getTimezone())
    const budget = getProactiveBudgetStatus(
      state,
      date,
      this.deps.proactiveDailyTokenCap ?? M3_DEFAULTS.proactiveDailyTokenCap,
    )
    if (budget.paused) {
      return {
        outcome: 'silent',
        reason: 'budget_paused',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    const budgetCandidates = budget.highPriorityOnly
      ? cooledPassed.filter((s) => s.urgency === 'high')
      : cooledPassed
    if (budgetCandidates.length === 0) {
      return {
        outcome: 'silent',
        reason: 'budget_high_priority_only',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Stage 3: Bounded Think
    if (!this.deps.think) {
      return {
        outcome: 'silent',
        reason: 'no_think_handler',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    const activeMatters = this.deps.m3Store
      .table('matters')
      .list()
      .filter((m) => m.state === 'active' || m.state === 'blocked' || m.state === 'waiting_external')
    const activeCommitments = this.deps.m3Store
      .table('commitments')
      .list()
      .filter((c) => c.state === 'active')

    const contextText = buildBoundedThinkContext(budgetCandidates, activeMatters, activeCommitments)
    const { output: thinkOutput, failed: thinkFailed } = await this.invokeBoundedThink(
      contextText,
      budgetCandidates,
      activeMatters,
      activeCommitments,
    )
    const tokensUsed =
      typeof thinkOutput.tokensUsed === 'number' && Number.isFinite(thinkOutput.tokensUsed) && thinkOutput.tokensUsed > 0
        ? Math.round(thinkOutput.tokensUsed)
        : 0

    if (tokensUsed > 0) {
      await recordProactiveTokens(this.deps.m3Store, tokensUsed, date)
    }

    if (thinkFailed) {
      // Transient think errors/timeouts must NOT record dedup hashes, commit probe cursors,
      // or increment consecutiveSilentCount so subsequent cycles can retry cleanly.
      return {
        outcome: 'silent',
        reason: 'think_error',
        thinkCalled: true,
        tokensUsed,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    const primarySignal = budgetCandidates[0]!

    if (thinkOutput.decision === 'silent') {
      const nextHashes = this.markSignalHashes(recentHashes, budgetCandidates, nowIso)
      await this.recordSilentThinkCycle(nextHashes)
      await commitSignals(budgetCandidates)
      return {
        outcome: 'silent',
        reason: 'think_silent',
        thinkCalled: true,
        tokensUsed,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    await this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      consecutiveSilentCount: 0,
    }))

    if (thinkOutput.decision === 'memory_update_only') {
      if (this.deps.memory && thinkOutput.memoryNote) {
        await this.deps.memory.recordConversationEpisode({
          title: thinkOutput.memoryNote.title,
          summary: thinkOutput.memoryNote.summary,
          content: thinkOutput.memoryNote.content ?? thinkOutput.memoryNote.summary,
          importance: 'normal',
          sourceRef: `proactive:${primarySignal.signalHash}`,
        })
      }
      const nextHashes = this.markSignalHashes(recentHashes, budgetCandidates, nowIso)
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        recentSignalHashes: nextHashes,
      }))
      await commitSignals(budgetCandidates)
      return {
        outcome: 'memory_updated',
        reason: 'memory_update_only',
        thinkCalled: true,
        tokensUsed,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    let finalSignal: ObservedSignal = {
      ...primarySignal,
      ...(thinkOutput.targetWorkspace ? { targetWorkspace: thinkOutput.targetWorkspace } : {}),
      ...(thinkOutput.fileGlobs ? { fileGlobs: thinkOutput.fileGlobs } : {}),
      ...(thinkOutput.verifyGitArgv ? { verifyGitArgv: thinkOutput.verifyGitArgv } : {}),
      ...(thinkOutput.urgency ? { urgency: thinkOutput.urgency } : {}),
    }

    if (thinkOutput.decision === 'verify_readonly') {
      const verify = await this.verifyReadonly(finalSignal)
      if (!verify.confirmed) {
        const nextHashes = this.markSignalHashes(recentHashes, [finalSignal], nowIso)
        await this.deps.m3Store.updateProactivityState((cur) => ({
          ...cur,
          recentSignalHashes: nextHashes,
        }))
        await commitSignals([primarySignal])
        return {
          outcome: 'silent',
          reason: 'verify_false_alarm',
          thinkCalled: true,
          tokensUsed,
          signalsObserved: observed.length,
          signalsPassedTriage: budgetCandidates.length,
        }
      }
      if (verify.evidence) {
        finalSignal = { ...finalSignal, matchedEvidence: verify.evidence }
      }
    }

    // Stage 5: Notify & Unread
    const fallbackNotice = formatSignalNotice(finalSignal)
    const noticeSummary = (thinkOutput.summary ?? fallbackNotice.summary).trim() || fallbackNotice.summary
    const noticeText = (thinkOutput.text ?? fallbackNotice.text).trim() || fallbackNotice.text
    const delivered = await this.deliverAndRecord(
      finalSignal,
      noticeSummary,
      noticeText,
      recentHashes,
      nowIso,
    )
    await commitSignals([primarySignal])

    return {
      outcome: 'notified',
      reason: thinkOutput.decision === 'verify_readonly' ? 'verified_notify' : 'think_notify',
      thinkCalled: true,
      tokensUsed,
      signalsObserved: observed.length,
      signalsPassedTriage: budgetCandidates.length,
      unreadCount: delivered.unreadCount,
    }
  }

  private async handleFastPathSignals(
    signals: readonly ObservedSignal[],
    initialHashes: Record<string, string>,
    signalsObserved: number,
    signalsPassedTriage: number,
    _nowMs: number,
    nowIso: string,
    commitSignals: (sigs: readonly ObservedSignal[]) => Promise<void>,
  ): Promise<ProactivityCycleResult> {
    let workingHashes = { ...initialHashes }
    let notifiedCount = 0
    let sawVerifyFalseAlarm = false
    let sawVerifiedNotify = false
    let lastUnreadCount: number | undefined

    for (const signal of signals) {
      const dedupKey = makeSignalDedupKey(signal)
      if (workingHashes[dedupKey] !== undefined) {
        await commitSignals([signal])
        continue
      }

      let resolved = signal
      const needsVerify =
        signal.kind === 'commitment_file_tail' &&
        signal.actionPolicy !== 'notify_only'

      if (needsVerify) {
        const verify = await this.verifyReadonly(signal)
        if (!verify.confirmed) {
          sawVerifyFalseAlarm = true
          workingHashes = this.markSignalHashes(workingHashes, [signal], nowIso)
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: workingHashes,
          }))
          await commitSignals([signal])
          continue
        }
        sawVerifiedNotify = true
        if (verify.evidence) {
          resolved = { ...resolved, matchedEvidence: verify.evidence }
        }
      }

      const { summary, text } = formatSignalNotice(resolved)
      const delivered = await this.deliverAndRecord(
        resolved,
        summary,
        text,
        workingHashes,
        nowIso,
        signal.kind === 'task_event' ? 'dafeiyu-task-result' : 'dafeiyu-proactive',
      )
      workingHashes = this.markSignalHashes(workingHashes, [resolved], nowIso)
      notifiedCount += 1
      lastUnreadCount = delivered.unreadCount
      await commitSignals([signal])
    }

    if (notifiedCount === 0) {
      return {
        outcome: 'silent',
        reason: sawVerifyFalseAlarm ? 'verify_false_alarm' : 'duplicate_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved,
        signalsPassedTriage,
      }
    }

    return {
      outcome: 'notified',
      reason: sawVerifiedNotify ? 'fast_path_verified' : 'fast_path_notify',
      thinkCalled: false,
      tokensUsed: 0,
      signalsObserved,
      signalsPassedTriage,
      unreadCount: lastUnreadCount,
    }
  }

  private async deliverAndRecord(
    signal: ObservedSignal,
    summary: string,
    text: string,
    recentHashes: Record<string, string>,
    nowIso: string,
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result' = 'dafeiyu-proactive',
  ): Promise<{ sessionId: string; unreadCount: number }> {
    const redactor = this.getRedactor()
    const delivered = await this.deps.companion.deliverProactiveNotice({
      kind,
      summary: redactor.redactText(summary),
      text: redactor.redactText(text),
      incrementUnread: true,
    })

    const nextHashes = this.markSignalHashes(recentHashes, [signal], nowIso)
    await this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: nowIso,
      consecutiveSilentCount: 0,
      recentSignalHashes: nextHashes,
    }))

    return delivered
  }

  private markSignalHashes(
    base: Record<string, string>,
    signals: readonly ObservedSignal[],
    nowIso: string,
  ): Record<string, string> {
    const next = { ...base }
    for (const sig of signals) {
      next[makeSignalDedupKey(sig)] = nowIso
    }
    return next
  }

  private async invokeBoundedThink(
    contextText: string,
    signals: readonly ObservedSignal[],
    matters: readonly MatterItem[],
    commitments: readonly CommitmentItem[],
  ): Promise<{ output: ThinkOutput; failed: boolean }> {
    const timeoutMs = this.deps.thinkTimeoutMs ?? M3_DEFAULTS.proactiveThinkTimeoutMs
    const ac = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const thinkCall = Promise.resolve()
        .then(() =>
          this.deps.think!({
            contextText: contextText.slice(0, THINK_MAX_CONTEXT_CHARS),
            signals,
            matters,
            commitments,
            signal: ac.signal,
          }),
        )
        .then(
          (output) => ({ output, failed: false }),
          () => ({ output: { decision: 'silent' as const, tokensUsed: 0 }, failed: true }),
        )
      const timeoutPromise = new Promise<{ output: ThinkOutput; failed: boolean }>((resolve) => {
        timer = setTimeout(() => {
          ac.abort()
          resolve({ output: { decision: 'silent', tokensUsed: 0 }, failed: true })
        }, timeoutMs)
        timer.unref?.()
      })
      return await Promise.race([thinkCall, timeoutPromise])
    } catch {
      return { output: { decision: 'silent', tokensUsed: 0 }, failed: true }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * Stage 4 L0 readonly verification inside `allowlistRoots`.
   * Rejects out-of-allowlist/sensitive workspaces, unsafe globs, symlinks escaping allowlist,
   * and non-whitelisted git commands before invoking any probe or verifier hook.
   */
  async verifyReadonly(signal: ObservedSignal): Promise<ReadonlyVerifyResult> {
    const env = this.deps.getSentinelEnv()
    const allowlistRoots = this.deps.getAllowlistRoots()
    const wsCheck = await validateAllowlistedWorkspace(signal.targetWorkspace, allowlistRoots, env)
    if (!wsCheck.ok) {
      return { confirmed: false, evidence: wsCheck.reason }
    }

    if (signal.verifyGitArgv && !isAllowedReadonlyGitArgv(signal.verifyGitArgv)) {
      return { confirmed: false, evidence: 'Git command rejected by L0 readonly whitelist' }
    }

    const globCheck = validateProbeFileGlobs(signal.fileGlobs)
    if (!globCheck.ok) {
      return { confirmed: false, evidence: globCheck.reason }
    }

    if (this.deps.verifyReadonly) {
      return this.deps.verifyReadonly({
        signal,
        targetWorkspace: wsCheck.realWorkspace,
        allowlistRoots: wsCheck.realAllowlistRoots,
        runner: this.deps.runner,
      })
    }

    const redactor = this.getRedactor()
    if (signal.verifyGitArgv && this.deps.runner) {
      const res = await this.deps.runner.run({
        argv: signal.verifyGitArgv,
        cwd: wsCheck.realWorkspace,
        timeoutMs: 15_000,
        maxOutputBytes: M3_DEFAULTS.probeFileTailBytes,
      })
      if (res.exitCode !== 0 || res.timedOut || res.aborted) {
        return { confirmed: false }
      }
      const out = redactor.redactText(res.stdout.trim())
      return out ? { confirmed: true, evidence: out.slice(0, 600) } : { confirmed: false }
    }

    const files = await collectSafeMatchedFiles(
      wsCheck.realWorkspace,
      wsCheck.realAllowlistRoots,
      globCheck.globs,
      env,
    )
    if (files.length === 0) {
      return { confirmed: false }
    }

    for (const file of files) {
      const tail = await readFileTailBounded(file, undefined, M3_DEFAULTS.probeFileTailBytes)
      const hits = matchProbeErrorLines(tail.text, signal.keywords)
      if (hits.length > 0) {
        return { confirmed: true, evidence: redactor.redactText(hits.slice(-3).join('\n')).slice(0, 600) }
      }
    }

    return { confirmed: false }
  }

  private async observe(
    trigger: ProactivityTrigger,
    nowMs: number,
    nowIso: string,
    deferredCommits: Map<string, () => Promise<void>>,
  ): Promise<ObservedSignal[]> {
    const signals: ObservedSignal[] = []
    const redactor = this.getRedactor()

    if (trigger.kind === 'manual_check' && trigger.signals && trigger.signals.length > 0) {
      return [...trigger.signals]
    }

    if (trigger.kind === 'task_event') {
      const cleanSummary = redactor.redactText(trigger.summary).slice(0, 400)
      signals.push({
        id: `sig_task_${trigger.cardId}_${trigger.status}`,
        kind: 'task_event',
        matterId: trigger.matterId,
        targetWorkspace: trigger.targetWorkspace,
        signalHash: hashSignal(`task:${trigger.cardId}:${trigger.runId ?? ''}:${trigger.status}:${cleanSummary}`),
        title: `任务${trigger.status === 'failed' ? '失败' : trigger.status === 'needs_input' ? '需要输入' : '完成'}`,
        summary: cleanSummary,
        urgency: 'high',
        fastPath: true,
        observedAt: nowIso,
      })
      return signals
    }

    // Always evaluate active scoped commitments even when globalBgProactiveEnabled === false.
    const meta = this.deps.m3Store.getCompanionMeta()
    const commitments = this.deps.m3Store
      .table('commitments')
      .list()
      .filter((c) => c.state === 'active')
      .filter((c) =>
        trigger.kind === 'commitment_check' && trigger.commitmentId
          ? c.id === trigger.commitmentId
          : true,
      )

    for (const cmt of commitments) {
      const cmtSignals = await this.observeCommitment(
        cmt,
        meta.sourceConsent,
        nowMs,
        nowIso,
        deferredCommits,
      )
      signals.push(...cmtSignals)
    }

    if (trigger.kind === 'commitment_check') {
      return signals
    }

    // Global multi-source background observation ONLY when explicitly enabled AND strictly consented.
    if (meta.globalBgProactiveEnabled === true && this.deps.collectConsentedSources) {
      const consentedGlobal = GLOBAL_BG_SOURCES.filter((id) =>
        isSourceIdConsented(id, meta.sourceConsent),
      )
      if (consentedGlobal.length > 0) {
        const res = await this.deps.collectConsentedSources({
          sourceIds: consentedGlobal,
          limit: M3_DEFAULTS.catchupMaxItemsPerSource,
        })
        for (const item of res.items) {
          signals.push(this.activityItemToSignal(item, nowIso, redactor))
        }
      }
    }

    if (trigger.kind === 'event' && meta.globalBgProactiveEnabled === true) {
      const ev = trigger.event
      if (ev.kind === 'agent_idle' && isSourceIdConsented(ev.sourceId, meta.sourceConsent)) {
        signals.push({
          id: `sig_ev_${ev.sourceId}_${ev.refId}`,
          kind: 'trigger_event',
          signalHash: hashSignal(`agent_idle:${ev.sourceId}:${ev.refId}`),
          title: `${ev.sourceId} 会话已结束`,
          summary: `检测到 ${ev.sourceId} 会话 ${ev.refId} 已进入空闲状态`,
          urgency: 'normal',
          fastPath: false,
          observedAt: nowIso,
        })
      } else if (ev.kind === 'file_burst' && isSourceIdConsented('folder', meta.sourceConsent)) {
        signals.push({
          id: `sig_burst_${hashSignal(ev.root)}`,
          kind: 'trigger_event',
          targetWorkspace: ev.root,
          signalHash: hashSignal(`file_burst:${ev.root}:${ev.sampleFiles.slice(0, 5).join(',')}`),
          title: `检测到工作区集中文件变更 (${ev.fileCount})`,
          summary: ev.sampleFiles.slice(0, 5).join(', '),
          urgency: 'normal',
          fastPath: false,
          observedAt: nowIso,
        })
      }
    }

    return signals
  }

  private activityItemToSignal(
    item: ActivityItem,
    nowIso: string,
    redactor: ReturnType<typeof compileRedactor>,
  ): ObservedSignal {
    const title = redactor.redactText(item.title).slice(0, 160)
    const summary = redactor.redactText(item.summary).slice(0, 400)
    return {
      id: `sig_act_${item.id}`,
      kind: 'global_source',
      signalHash: hashSignal(`act:${item.sourceId}:${item.sourceRef}:${title}`),
      title,
      summary,
      urgency: 'normal',
      fastPath: false,
      observedAt: nowIso,
    }
  }

  private async observeCommitment(
    cmt: CommitmentItem,
    consent: ReturnType<M3Store['getCompanionMeta']>['sourceConsent'],
    nowMs: number,
    nowIso: string,
    deferredCommits: Map<string, () => Promise<void>>,
  ): Promise<ObservedSignal[]> {
    const signals: ObservedSignal[] = []
    const redactor = this.getRedactor()

    // Due reminder check
    if (cmt.triggerSpec.dueAt) {
      const dueMs = Date.parse(cmt.triggerSpec.dueAt)
      if (Number.isFinite(dueMs) && dueMs <= nowMs) {
        signals.push({
          id: `sig_due_${cmt.id}`,
          kind: 'commitment_due',
          commitmentId: cmt.id,
          matterId: cmt.matterId,
          targetWorkspace: cmt.targetWorkspace,
          actionPolicy: cmt.actionPolicy,
          signalHash: hashSignal(`due:${cmt.id}:${cmt.triggerSpec.dueAt}`),
          title: `委托提醒到期：${redactor.redactText(cmt.statement).slice(0, 100)}`,
          summary: redactor.redactText(cmt.triggerSpec.conditionSummary).slice(0, 300),
          urgency: 'high',
          fastPath: true,
          observedAt: nowIso,
        })
      }
    }

    const probe = cmt.triggerSpec.probe
    if (probe?.kind === 'workspace_file_tail') {
      const res = await this.probeCommitmentFileTailInternal(
        cmt,
        nowIso,
        M3_DEFAULTS.probeFileTailBytes,
        true,
      )
      if (res.signal) {
        signals.push(res.signal)
        if (res.commit) {
          deferredCommits.set(res.signal.id, res.commit)
        }
      }
    } else if (
      (probe?.kind === 'activity_sources' || (cmt.triggerSpec.sourceIds?.length ?? 0) > 0) &&
      this.deps.collectConsentedSources
    ) {
      const allowed = Array.from(new Set(cmt.triggerSpec.sourceIds ?? [])).filter((id) =>
        isSourceIdConsented(id, consent),
      )
      if (allowed.length > 0) {
        const res = await this.deps.collectConsentedSources({
          sourceIds: allowed,
          since: cmt.lastCheckedAt,
          limit: M3_DEFAULTS.catchupMaxItemsPerSource,
        })
        const kw = (cmt.triggerSpec.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
        const matchedSignals: ObservedSignal[] = []
        for (const item of res.items) {
          const hay = `${item.title}\n${item.summary}`.toLowerCase()
          if (kw.length > 0 && !kw.some((k) => hay.includes(k))) continue
          matchedSignals.push({
            id: `sig_cmt_src_${cmt.id}_${item.id}`,
            kind: 'commitment_source',
            commitmentId: cmt.id,
            matterId: cmt.matterId,
            targetWorkspace: cmt.targetWorkspace,
            actionPolicy: cmt.actionPolicy,
            signalHash: hashSignal(`cmt_src:${cmt.id}:${item.sourceId}:${item.sourceRef}`),
            title: redactor.redactText(item.title).slice(0, 160),
            summary: redactor.redactText(item.summary).slice(0, 300),
            urgency: kw.length > 0 ? 'high' : 'normal',
            fastPath: kw.length > 0,
            observedAt: nowIso,
          })
        }
        const commitCheckedAt = async (): Promise<void> => {
          await this.deps.m3Store.table('commitments').update(cmt.id, (cur) => ({
            ...cur,
            lastCheckedAt: nowIso,
            updatedAt: nowIso,
          }))
        }
        if (matchedSignals.length === 0) {
          await commitCheckedAt()
        } else {
          for (const ms of matchedSignals) {
            signals.push(ms)
            deferredCommits.set(ms.id, commitCheckedAt)
          }
        }
      }
    }

    return signals
  }

  /**
   * Read an incremental bounded tail for a `workspace_file_tail` commitment probe,
   * strictly honoring allowlistRoots, sensitive-path rejection, glob safety, and symlink realpath checks.
   */
  async probeCommitmentFileTail(
    cmt: CommitmentItem,
    nowIso: string,
    maxBytes: number = M3_DEFAULTS.probeFileTailBytes,
  ): Promise<ObservedSignal | null> {
    const res = await this.probeCommitmentFileTailInternal(cmt, nowIso, maxBytes, false)
    return res.signal
  }

  private async probeCommitmentFileTailInternal(
    cmt: CommitmentItem,
    nowIso: string,
    maxBytes: number,
    deferCursorOnMatch: boolean,
  ): Promise<{ signal: ObservedSignal | null; commit?: () => Promise<void> }> {
    const probe = cmt.triggerSpec.probe
    if (!probe || probe.kind !== 'workspace_file_tail') return { signal: null }

    const env = this.deps.getSentinelEnv()
    const platform = env.platform ?? process.platform
    const targetWorkspace = probe.targetWorkspace ?? cmt.targetWorkspace
    const wsCheck = await validateAllowlistedWorkspace(
      targetWorkspace,
      this.deps.getAllowlistRoots(),
      env,
    )
    if (!wsCheck.ok) {
      return { signal: null }
    }

    const globCheck = validateProbeFileGlobs(probe.fileGlobs)
    if (!globCheck.ok) {
      return { signal: null }
    }

    const files = await collectSafeMatchedFiles(
      wsCheck.realWorkspace,
      wsCheck.realAllowlistRoots,
      globCheck.globs,
      env,
    )
    if (files.length === 0) {
      await this.deps.m3Store.table('commitments').update(cmt.id, (cur) => ({
        ...cur,
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
      }))
      return { signal: null }
    }

    const effectiveMax = Math.max(
      1,
      Math.min(maxBytes, probe.maxBytesPerRead ?? maxBytes),
    )
    const redactor = this.getRedactor()
    const matchedLines: string[] = []
    let matchedFile: string | undefined
    let maxOffset = probe.lastByteOffset ?? 0
    const nextFileOffsets = new Map<string, number>()

    for (const file of files) {
      const fileKey = `${cmt.id}:${normalizeFsPath(file, platform)}`
      const priorOffset = this.perFileOffsets.get(fileKey) ?? (files.length === 1 ? probe.lastByteOffset : undefined)
      const tail = await readFileTailBounded(file, priorOffset, effectiveMax)
      nextFileOffsets.set(fileKey, tail.nextOffset)
      if (tail.nextOffset > maxOffset) maxOffset = tail.nextOffset
      if (files.length === 1) maxOffset = tail.nextOffset

      if (!tail.text) continue
      const hits = matchProbeErrorLines(tail.text, cmt.triggerSpec.keywords)
      if (hits.length > 0) {
        if (!matchedFile) matchedFile = file
        for (const h of hits) {
          matchedLines.push(redactor.redactText(h))
        }
      }
    }

    const commitCursor = async (): Promise<void> => {
      for (const [k, v] of nextFileOffsets.entries()) {
        this.perFileOffsets.set(k, v)
      }
      await this.deps.m3Store.table('commitments').update(cmt.id, (cur) => ({
        ...cur,
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
        triggerSpec: {
          ...cur.triggerSpec,
          probe: cur.triggerSpec.probe
            ? { ...cur.triggerSpec.probe, lastByteOffset: maxOffset }
            : undefined,
        },
      }))
    }

    if (matchedLines.length === 0) {
      await commitCursor()
      return { signal: null }
    }

    if (!deferCursorOnMatch) {
      await commitCursor()
    }

    const evidence = matchedLines.slice(-3).join('\n').slice(0, 600)
    const relMatched = matchedFile
      ? path.relative(wsCheck.realWorkspace, matchedFile).replaceAll('\\', '/')
      : 'log'
    return {
      signal: {
        id: `sig_probe_${cmt.id}_${maxOffset}`,
        kind: 'commitment_file_tail',
        commitmentId: cmt.id,
        matterId: cmt.matterId,
        targetWorkspace: wsCheck.realWorkspace,
        fileGlobs: globCheck.globs,
        keywords: cmt.triggerSpec.keywords,
        matchedFile,
        matchedEvidence: evidence,
        actionPolicy: cmt.actionPolicy,
        signalHash: hashSignal(`probe:${cmt.id}:${relMatched}:${matchedLines[0]}`),
        title: `监控命中：${redactor.redactText(cmt.statement).slice(0, 100)}`,
        summary: `在 ${relMatched} 检测到 ${matchedLines.length} 条匹配日志`,
        urgency: 'high',
        fastPath: true,
        observedAt: nowIso,
      },
      ...(deferCursorOnMatch ? { commit: commitCursor } : {}),
    }
  }

  private async recordSilentThinkCycle(
    nextHashes?: Record<string, string>,
  ): Promise<ProactivityState> {
    const threshold = M3_DEFAULTS.proactiveSilentCircuitThreshold
    const maxMinutes = this.getMaxHeartbeatMinutes()
    return this.deps.m3Store.updateProactivityState((cur) => {
      const nextCount = cur.consecutiveSilentCount + 1
      const shouldDouble = nextCount >= threshold && nextCount % threshold === 0
      const nextHeartbeat = shouldDouble
        ? Math.min(maxMinutes, Math.max(1, cur.currentHeartbeatMinutes) * 2)
        : cur.currentHeartbeatMinutes
      return {
        ...cur,
        consecutiveSilentCount: nextCount,
        currentHeartbeatMinutes: nextHeartbeat,
        ...(nextHashes ? { recentSignalHashes: nextHashes } : {}),
      }
    })
  }

  /** Reset consecutive-silent circuit breaker and restore default heartbeat interval on user turn. */
  async onUserInteractiveTurn(): Promise<ProactivityState> {
    const defaultMinutes = this.getDefaultHeartbeatMinutes()
    return this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      consecutiveSilentCount: 0,
      currentHeartbeatMinutes: defaultMinutes,
    }))
  }

  /** Calibrate topic weights and exponential per-matter cooldowns from user feedback. */
  async recordFeedback(
    matterId: string,
    action: 'acted' | 'resolved' | 'snoozed' | 'dismissed',
    opts?: { snoozeUntilIso?: string },
  ): Promise<ProactivityState> {
    const nowMs = this.now()
    return this.deps.m3Store.updateProactivityState((cur) => {
      const weights = { ...cur.topicWeights }
      const cooldowns = { ...cur.matterCooldowns }
      const currentWeight = weights[matterId] ?? 1.0

      if (action === 'acted') {
        weights[matterId] = Math.min(MAX_TOPIC_WEIGHT, Number((currentWeight + ACTED_WEIGHT_DELTA).toFixed(4)))
        delete cooldowns[matterId]
        this.dismissStreaks.delete(matterId)
      } else if (action === 'resolved') {
        delete cooldowns[matterId]
        this.dismissStreaks.delete(matterId)
      } else if (action === 'snoozed') {
        const untilMs =
          opts?.snoozeUntilIso && Number.isFinite(Date.parse(opts.snoozeUntilIso))
            ? Date.parse(opts.snoozeUntilIso)
            : nowMs + DISMISS_COOLDOWN_MS[0]
        cooldowns[matterId] = new Date(untilMs).toISOString()
      } else if (action === 'dismissed') {
        const inferredPrior =
          currentWeight <= 0.5 ? 2 : currentWeight <= 0.75 ? 1 : 0
        const nextStreak = (this.dismissStreaks.get(matterId) ?? inferredPrior) + 1
        this.dismissStreaks.set(matterId, nextStreak)
        const cooldownMs =
          DISMISS_COOLDOWN_MS[Math.min(nextStreak - 1, DISMISS_COOLDOWN_MS.length - 1)]!
        cooldowns[matterId] = new Date(nowMs + cooldownMs).toISOString()
        weights[matterId] = Math.max(
          MIN_TOPIC_WEIGHT,
          Number((currentWeight - DISMISSED_WEIGHT_DELTA).toFixed(4)),
        )
      }

      return {
        ...cur,
        topicWeights: weights,
        matterCooldowns: cooldowns,
      }
    })
  }
}
