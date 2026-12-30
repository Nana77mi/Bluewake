import { createHash } from 'node:crypto'
import type fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULTS, M2_DEFAULTS, M3_DEFAULTS } from '../shared/constants.js'
import type {
  CommitmentItem,
  MatterItem,
  ProactiveContactLevel,
  ProactivityState,
  SilentReason,
} from '../shared/m3-schemas.js'
import { isPathWithinAnyRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type { ActivityItem } from '../shared/schemas.js'
import { appendTimelineEvent, computeNextCheckAt } from './activity-view.js'
import type { CollectSourcesResult } from './activity-pool.js'
import {
  AutonomousTokenBudgetCoordinator,
  formatDateInTimezone,
  getProactiveBudgetStatus,
} from './budget.js'
import { isSourceIdConsented } from './companion-tools.js'
import type { M3Store } from './m3-storage.js'
import type { MemoryEngine } from './memory-engine.js'
import { compileRedactor } from './redaction.js'
import { isDailyTimeDueToday, isInQuietHours } from './time-utils.js'
import type { SentinelEnv } from './sentinel.js'
import type { SubprocessRunner } from './subprocess.js'

export type ProactivityTrigger =
  | { kind: 'heartbeat' }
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

export interface DailyRecapSignalMeta {
  date: string
  sourcesUsed: string[]
  itemCounts: Record<string, number>
  fallbackMarkdown: string
}

export interface ObservedSignal {
  id: string
  kind:
    | 'commitment_file_tail'
    | 'commitment_source'
    | 'commitment_due'
    | 'commitment_daily_due'
    | 'commitment_daily_recap'
    | 'task_event'
    | 'global_source'
  commitmentId?: string
  matterId?: string
  targetWorkspace?: string
  fileGlobs?: string[]
  keywords?: string[]
  matchedFile?: string
  matchedEvidence?: string
  actionPolicy?: CommitmentItem['actionPolicy']
  verifyGitArgv?: readonly string[]
  recapMeta?: DailyRecapSignalMeta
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

export interface ManualCheckResult {
  scope: 'global' | 'commitment'
  checkedCommitmentIds: string[]
  checkedGlobal: boolean
  thinkCalled: boolean
  tokensUsed: number
  findings: Array<{ title: string; summary: string; commitmentId?: string; sourceLabel: string }>
  silentReason?: SilentReason
  debounced?: boolean
  inFlightReused?: boolean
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
  budgetCoordinator?: AutonomousTokenBudgetCoordinator
  getGlobalCap?: () => number
  getLegacyAutonomousTokens?: (date: string) => number | Promise<number>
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
  readActivityDate?: (date: string) => Promise<ActivityItem[]>
  writeDailyRecap?: (opts: {
    date: string
    markdown: string
    sourcesUsed: string[]
    itemCounts: Record<string, number>
    automatic: boolean
  }) => Promise<unknown>
  getLanguage?: () => 'zh' | 'en'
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

const ERROR_OR_STALLED_RE =
  /\b(?:error|fatal|critical|exception|traceback|fail(?:ed|ure)?|stalled|stuck|blocked|timeout|timed?\s*out|hang|hung|econnrefused|etimedout|crash(?:ed)?)\b|报错|失败|异常|崩溃|卡住|停滞|超时|阻塞/i

const URGENCY_RANK: Record<'low' | 'normal' | 'high', number> = {
  low: 0,
  normal: 1,
  high: 2,
}

const CONTACT_LEVEL_PROMPT_GUIDANCE: Record<ProactiveContactLevel, string> = {
  quiet: '除非确有重要异常、阻塞或到期承诺，否则保持静默。',
  balanced: '有明确进展、反复问题或值得推进的下一步时简短提醒。',
  active: '遇到有价值的进展线索、待收尾事项或可优化点可主动轻声同步。',
}

/** Build the strict JSON triage system prompt for Stage 3 bounded proactive thinking. */
export function buildProactiveThinkSystemPrompt(contactLevel: ProactiveContactLevel): string {
  return [
    'You are the silent proactive triage engine for Dafeiyu. Reply with strict JSON only:',
    '{"decision":"silent"|"verify_readonly"|"notify"|"memory_update_only","summary"?:string,"text"?:string,"urgency"?:"low"|"normal"|"high","targetWorkspace"?:string,"fileGlobs"?:string[],"memoryNote"?:{"title":string,"summary":string}}.',
    'Decision rules:',
    '- "silent": routine normal progress, passing tests, minor UI tweaks, chitchat, or issues already resolved/fixed.',
    '- "memory_update_only": useful background fact worth remembering quietly without interrupting the user (include memoryNote).',
    '- "notify": clear repeated errors, stalled/blocked tasks, outages, or urgent actionable issues already evidenced in Candidate Signals (include concise summary, actionable text, and urgency). Prefer "notify" over "verify_readonly" for session-activity signals (commitment_source/global_source) that do not point to a concrete local log file.',
    '- "verify_readonly": ONLY when a local workspace file or git check is genuinely needed AND a concrete allowlisted targetWorkspace (plus fileGlobs if checking files) is available; never return "verify_readonly" without a valid local targetWorkspace.',
    `Contact level: ${contactLevel}. ${CONTACT_LEVEL_PROMPT_GUIDANCE[contactLevel]}`,
  ].join(' ')
}

function hasErrorOrStalledClue(...parts: Array<string | undefined>): boolean {
  return parts.some((p) => (p ? ERROR_OR_STALLED_RE.test(p) : false))
}

function naturalOutcomeForReason(reason: SilentReason): string {
  switch (reason) {
    case 'quiet_hours':
      return '免打扰时段内已查看，暂无急事'
    case 'daily_message_cap':
      return '已达到今日提醒上限，结果已记录'
    case 'cooldown':
      return '刚提醒过，暂不重复打扰'
    case 'below_contact_threshold':
      return '已查看，暂无需要打扰的变化'
    case 'false_alarm_verified':
      return '已核实，无需打扰'
    case 'budget_capped':
      return '今日主动分析额度已用完，已暂停分析'
    case 'passive_lease':
      return '当前窗口未负责后台检查'
    case 'no_new_signals':
    default:
      return '例行查看，无异常变化'
  }
}

function estimateFallbackThinkTokens(contextText: string, output: ThinkOutput): number {
  const noteChars = output.memoryNote
    ? output.memoryNote.title.length +
      output.memoryNote.summary.length +
      (output.memoryNote.content?.length ?? 0)
    : 0
  const outputChars = (output.summary?.length ?? 0) + (output.text?.length ?? 0) + noteChars
  return Math.max(1, Math.ceil((contextText.length + outputChars) / 4))
}

function passesContactLevelStage2(
  signal: ObservedSignal,
  contactLevel: ProactiveContactLevel,
  commitment?: CommitmentItem,
): boolean {
  if (signal.kind === 'task_event') return true
  if (
    signal.kind === 'commitment_due' ||
    signal.kind === 'commitment_daily_due' ||
    signal.kind === 'commitment_daily_recap' ||
    signal.kind === 'commitment_file_tail'
  ) {
    return true
  }
  if (commitment?.triggerSpec.reminderPolicy?.contactLevelOverride === 'priority') return true

  if (contactLevel === 'quiet') {
    if (signal.urgency === 'high') return true
    if (signal.kind === 'commitment_source') {
      return hasErrorOrStalledClue(signal.title, signal.summary)
    }
    return false
  }
  if (contactLevel === 'balanced') {
    return URGENCY_RANK[signal.urgency] >= URGENCY_RANK.normal
  }
  return true
}

function passesContactLevelStage3(
  urgency: 'low' | 'normal' | 'high',
  contactLevel: ProactiveContactLevel,
  commitment?: CommitmentItem,
): boolean {
  if (commitment?.triggerSpec.reminderPolicy?.contactLevelOverride === 'priority') {
    return URGENCY_RANK[urgency] >= URGENCY_RANK.normal
  }
  if (contactLevel === 'quiet') return urgency === 'high'
  if (contactLevel === 'balanced') return URGENCY_RANK[urgency] >= URGENCY_RANK.normal
  return true
}

function isExemptFromDailyCap(
  signal: ObservedSignal,
  urgency: 'low' | 'normal' | 'high',
  commitment?: CommitmentItem,
): boolean {
  if (signal.kind === 'task_event') return true
  return (
    commitment?.triggerSpec.reminderPolicy?.contactLevelOverride === 'priority' &&
    urgency === 'high'
  )
}

function buildManualFinding(
  signal: ObservedSignal,
  redactor: ReturnType<typeof compileRedactor>,
  override?: { title?: string; summary?: string },
): { title: string; summary: string; commitmentId?: string; sourceLabel: string } {
  const title = redactor.redactText((override?.title ?? signal.title).trim()).slice(0, 160)
  const rawSummary = override?.summary ?? (signal.matchedEvidence ? `${signal.summary}\n${signal.matchedEvidence}` : signal.summary)
  const summary = redactor.redactText(rawSummary.trim()).slice(0, 600)
  return {
    title: title || '发现一条新动态',
    summary: summary || title || '检查发现需要关注的更新',
    ...(signal.commitmentId ? { commitmentId: signal.commitmentId } : {}),
    sourceLabel: signal.commitmentId ? '跟进检查' : '后台检查',
  }
}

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
  contactLevel: ProactiveContactLevel = 'balanced',
): string {
  const lines: string[] = [
    `## Proactive Policy`,
    CONTACT_LEVEL_PROMPT_GUIDANCE[contactLevel],
    '',
    '## Candidate Signals',
  ]
  for (const sig of signals.slice(0, 10)) {
    const wsTag = sig.targetWorkspace ? ` [workspace: ${sig.targetWorkspace}]` : ''
    lines.push(`- [${sig.urgency}] (${sig.kind})${wsTag} ${sig.title}: ${sig.summary}`)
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
  if (signals.some((s) => s.kind === 'commitment_daily_recap')) {
    lines.push(
      '',
      '## Daily Work Recap Instructions',
      'A scheduled Daily Work Recap commitment is due. Synthesize the candidate signals and open matters into a clear, factual, warm recap with decision="notify", urgency="high", a concise summary title, and structured Markdown in "text" covering: (1) Completed today, (2) Unfinished threads / blockers, (3) Suggested priorities for tomorrow. Reply in the user\'s language.',
    )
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
  private readonly budgetCoordinator: AutonomousTokenBudgetCoordinator
  private readonly perFileOffsets = new Map<string, number>()
  private readonly dismissStreaks = new Map<string, number>()
  private activeManualGlobal: { promise: Promise<ManualCheckResult> } | null = null
  private readonly activeManualCommitments = new Map<
    string,
    { promise: Promise<ManualCheckResult> }
  >()
  private readonly lastCompletedManual = new Map<
    string,
    { atMs: number; result: ManualCheckResult }
  >()
  private readonly activeScheduledCycles = new Set<Promise<ProactivityCycleResult>>()

  constructor(deps: ProactivityEngineDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.budgetCoordinator =
      deps.budgetCoordinator ??
      new AutonomousTokenBudgetCoordinator({
        m3Store: deps.m3Store,
        getLegacyAutonomousTokens: deps.getLegacyAutonomousTokens,
      })
  }

  private hasActiveManualChecks(): boolean {
    return this.activeManualGlobal !== null || this.activeManualCommitments.size > 0
  }

  private async waitForActiveManualChecks(): Promise<void> {
    const pending: Promise<unknown>[] = []
    if (this.activeManualGlobal) pending.push(this.activeManualGlobal.promise)
    for (const entry of this.activeManualCommitments.values()) {
      pending.push(entry.promise)
    }
    if (pending.length > 0) {
      await Promise.allSettled(pending)
    }
  }

  private async waitForActiveScheduledCycles(): Promise<void> {
    while (this.activeScheduledCycles.size > 0) {
      await Promise.allSettled(Array.from(this.activeScheduledCycles))
    }
  }

  private getProactiveTokenCap(): number {
    return this.deps.proactiveDailyTokenCap ?? M3_DEFAULTS.proactiveDailyTokenCap
  }

  private getThinkEstimatedMaxTokens(): number {
    return M3_DEFAULTS.proactiveThinkMaxInputTokens + M3_DEFAULTS.proactiveThinkMaxOutputTokens
  }

  private async logTimeline(
    event: {
      kind:
        | 'check_completed_quiet'
        | 'proactive_finding'
        | 'proactive_deferred'
        | 'task_finished'
      title: string
      detail?: string
      sourceLabel: string
      commitmentId?: string
      matterId?: string
      silentReason?: SilentReason
      notifiedUser: boolean
    },
    nowMs: number,
  ): Promise<void> {
    await appendTimelineEvent(
      this.deps.m3Store,
      {
        ...event,
        createdAt: new Date(nowMs).toISOString(),
      },
      nowMs,
    )
  }

  private async updateCheckTelemetry(opts: {
    nowMs: number
    nowIso: string
    intervalMinutes: number
    checkedGlobal: boolean
    checkedCommitmentIds: readonly string[]
    skipCommitmentIds?: ReadonlySet<string>
    outcomeText: string
    silentReason?: SilentReason
  }): Promise<void> {
    if (opts.checkedGlobal) {
      const nextGlobalCheckAt = computeNextCheckAt({
        lastCheckedAt: opts.nowIso,
        intervalMinutes: opts.intervalMinutes,
        nowMs: opts.nowMs,
      })
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        lastGlobalCheckAt: opts.nowIso,
        nextGlobalCheckAt,
        lastGlobalCheckOutcome: opts.outcomeText,
        lastGlobalSilentReason: opts.silentReason,
      }))
    }

    const table = this.deps.m3Store.table('commitments')
    for (const id of opts.checkedCommitmentIds) {
      if (opts.skipCommitmentIds?.has(id)) continue
      const existing = table.get(id)
      if (!existing) continue
      await table.update(id, (cur) => ({
        ...cur,
        lastCheckedAt: opts.nowIso,
        lastCheckOutcome: opts.outcomeText,
        lastSilentReason: opts.silentReason,
        updatedAt: opts.nowIso,
      }))
    }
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
    const isScheduled = trigger.kind === 'heartbeat' || trigger.kind === 'commitment_check'
    if (isScheduled) {
      while (this.hasActiveManualChecks()) {
        await this.waitForActiveManualChecks()
      }
      const p = this.runCycleInternal(trigger)
      this.activeScheduledCycles.add(p)
      try {
        return await p
      } finally {
        this.activeScheduledCycles.delete(p)
      }
    }
    return this.runCycleInternal(trigger)
  }

  private async runCycleInternal(trigger: ProactivityTrigger): Promise<ProactivityCycleResult> {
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

    const meta = this.deps.m3Store.getCompanionMeta()
    const checkedGlobal = trigger.kind === 'heartbeat'
    const checkedCommitmentIds: string[] = []
    const deferredCommits = new Map<string, () => Promise<void>>()
    const deferredCommitOwner = new Map<string, string>()

    // Stage 1: 0-Token Observe (defer cursor commits until signals are actually handled by Stage 2–5)
    let observed = await this.observe(
      trigger,
      nowMs,
      nowIso,
      deferredCommits,
      checkedCommitmentIds,
      deferredCommitOwner,
    )

    const uncommittedOwnerIds = (): Set<string> => {
      const ids = new Set<string>()
      for (const sigId of deferredCommits.keys()) {
        const owner = deferredCommitOwner.get(sigId)
        if (owner) ids.add(owner)
      }
      return ids
    }

    const effectiveQuietHours = meta.quietHoursEnabled
      ? (this.deps.getQuietHours() ?? meta.quietHours)
      : undefined
    const inQuietHours = isInQuietHours(effectiveQuietHours, this.deps.getTimezone(), nowMs)

    const commitmentsById = new Map(
      this.deps.m3Store
        .table('commitments')
        .list()
        .map((c) => [c.id, c]),
    )

    if (observed.length === 0) {
      const silentReason: SilentReason = inQuietHours ? 'quiet_hours' : 'no_new_signals'
      const outcomeText = naturalOutcomeForReason(silentReason)
      if (checkedGlobal || checkedCommitmentIds.length > 0) {
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds,
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText,
          silentReason,
        })
        await this.logTimeline(
          {
            kind: 'check_completed_quiet',
            title: outcomeText,
            sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
            commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
            silentReason,
            notifiedUser: false,
          },
          nowMs,
        )
      }
      return {
        outcome: 'silent',
        reason: inQuietHours ? 'quiet_hours' : 'no_signal',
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
          deferredCommitOwner.delete(sig.id)
          await fn()
        }
      }
    }

    const state = this.deps.m3Store.getProactivityState()
    let recentHashes = pruneRecentHashes(state.recentSignalHashes, nowMs)

    // Stage 2: 0-Token Triage
    // Gate 2: quietHours (checks STILL execute and log telemetry; only bypassQuietHours commitments continue live)
    if (inQuietHours) {
      const bypassSignals = observed.filter(
        (s) =>
          s.commitmentId !== undefined &&
          commitmentsById.get(s.commitmentId)?.triggerSpec.reminderPolicy?.bypassQuietHours === true,
      )
      const quietSignals = observed.filter((s) => !bypassSignals.includes(s))
      const urgentNew = quietSignals.filter(
        (s) =>
          (s.urgency === 'high' || s.kind === 'task_event') &&
          recentHashes[makeSignalDedupKey(s)] === undefined,
      )
      if (urgentNew.length > 0) {
        const redactor = this.getRedactor()
        if (this.deps.deferNotification) {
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
          recentHashes = nextHashes
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: pruneRecentHashes(
              { ...cur.recentSignalHashes, ...nextHashes },
              nowMs,
            ),
          }))
          await commitSignals(urgentNew)
        }
        const quietOutcome = '免打扰时段内已暂缓提醒'
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds: checkedCommitmentIds.filter(
            (id) => !bypassSignals.some((s) => s.commitmentId === id),
          ),
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText: quietOutcome,
          silentReason: 'quiet_hours',
        })
        await this.logTimeline(
          {
            kind: 'proactive_deferred',
            title: quietOutcome,
            detail: redactor.redactText(urgentNew[0]!.title).slice(0, 200),
            sourceLabel: urgentNew[0]!.commitmentId ? '跟进检查' : '后台检查',
            commitmentId: urgentNew[0]!.commitmentId,
            matterId: urgentNew[0]!.matterId,
            silentReason: 'quiet_hours',
            notifiedUser: false,
          },
          nowMs,
        )
      } else if (quietSignals.length > 0 && bypassSignals.length === 0) {
        const quietOutcome = naturalOutcomeForReason('quiet_hours')
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds,
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText: quietOutcome,
          silentReason: 'quiet_hours',
        })
        await this.logTimeline(
          {
            kind: 'check_completed_quiet',
            title: quietOutcome,
            sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
            commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
            silentReason: 'quiet_hours',
            notifiedUser: false,
          },
          nowMs,
        )
      }

      if (bypassSignals.length === 0) {
        return {
          outcome: 'deferred',
          reason: 'quiet_hours',
          thinkCalled: false,
          tokensUsed: 0,
          signalsObserved: observed.length,
          signalsPassedTriage: 0,
        }
      }
      observed = bypassSignals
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
      const outcomeText = naturalOutcomeForReason('no_new_signals')
      if (checkedGlobal || checkedCommitmentIds.length > 0) {
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds,
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText,
          silentReason: 'no_new_signals',
        })
        await this.logTimeline(
          {
            kind: 'check_completed_quiet',
            title: outcomeText,
            sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
            commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
            silentReason: 'no_new_signals',
            notifiedUser: false,
          },
          nowMs,
        )
      }
      return {
        outcome: 'silent',
        reason: 'duplicate_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Gate 2b (Contact-level 3-tier filter at 0 Token before cooldown/LLM)
    const contactLevel = meta.proactiveContactLevel
    const droppedByContact: ObservedSignal[] = []
    const contactPassed = nonDup.filter((sig) => {
      const cmt = sig.commitmentId ? commitmentsById.get(sig.commitmentId) : undefined
      if (passesContactLevelStage2(sig, contactLevel, cmt)) return true
      droppedByContact.push(sig)
      return false
    })
    if (droppedByContact.length > 0) {
      await commitSignals(droppedByContact)
    }
    if (contactPassed.length === 0) {
      const outcomeText = naturalOutcomeForReason('below_contact_threshold')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'below_contact_threshold',
      })
      await this.logTimeline(
        {
          kind: 'check_completed_quiet',
          title: outcomeText,
          sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
          commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
          silentReason: 'below_contact_threshold',
          notifiedUser: false,
        },
        nowMs,
      )
      return {
        outcome: 'silent',
        reason: 'below_contact_threshold',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Gate 4: global cooldown (20m) & per-matter cooldown (do NOT commit blocked cursors!)
    const lastProactiveMs = state.lastProactiveAt ? Date.parse(state.lastProactiveAt) : NaN
    const globalCooldownMs = this.getGlobalCooldownMs()
    const antiSpamFloorMs = this.getAntiSpamFloorMs()
    const inGlobalCooldown =
      Number.isFinite(lastProactiveMs) && nowMs - lastProactiveMs < globalCooldownMs
    const inAntiSpamFloor =
      Number.isFinite(lastProactiveMs) && nowMs - lastProactiveMs < antiSpamFloorMs

    let sawGlobalCooldown = false
    let sawMatterCooldown = false
    const cooledPassed = contactPassed.filter((sig) => {
      const canBypassCooldown =
        sig.kind === 'task_event' ||
        ((sig.fastPath ||
          sig.kind === 'commitment_daily_recap' ||
          sig.kind === 'commitment_daily_due') &&
          sig.urgency === 'high' &&
          !inAntiSpamFloor)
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
      if (checkedGlobal || checkedCommitmentIds.length > 0) {
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds,
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText: naturalOutcomeForReason('cooldown'),
          silentReason: 'cooldown',
        })
      }
      return {
        outcome: 'silent',
        reason: sawMatterCooldown ? 'matter_cooldown' : sawGlobalCooldown ? 'global_cooldown' : 'global_cooldown',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Fast path: process ALL eligible direct signals (0 LLM tokens!) without dropping concurrent hits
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
        {
          meta,
          checkedGlobal,
          checkedCommitmentIds,
          commitmentsById,
          uncommittedOwnerIds,
        },
      )
    }

    // Gate 7 pre-Think check: avoid burning tokens when daily cap is already reached and no exempt priority signal exists
    const date = formatDateInTimezone(nowMs, this.deps.getTimezone())
    const notifiedToday = state.proactiveNotificationsByDate[date] ?? 0
    const anyCapExempt = cooledPassed.some((sig) => {
      const cmt = sig.commitmentId ? commitmentsById.get(sig.commitmentId) : undefined
      return isExemptFromDailyCap(sig, 'high', cmt)
    })
    if (!anyCapExempt && notifiedToday >= meta.dailyProactiveMessageCap) {
      const nextHashes = this.markSignalHashes(recentHashes, cooledPassed, nowIso)
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...nextHashes },
          nowMs,
        ),
      }))
      await commitSignals(cooledPassed)
      const outcomeText = naturalOutcomeForReason('daily_message_cap')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'daily_message_cap',
      })
      await this.logTimeline(
        {
          kind: 'proactive_deferred',
          title: outcomeText,
          detail: this.getRedactor().redactText(cooledPassed[0]!.title).slice(0, 200),
          sourceLabel: cooledPassed[0]!.commitmentId ? '跟进检查' : '后台检查',
          commitmentId: cooledPassed[0]!.commitmentId,
          matterId: cooledPassed[0]!.matterId,
          silentReason: 'daily_message_cap',
          notifiedUser: false,
        },
        nowMs,
      )
      return {
        outcome: 'silent',
        reason: 'daily_message_cap',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: cooledPassed.length,
      }
    }

    // Decoupled silent LLM backoff: check thinkCooldownUntil ONLY for LLM calls (never stretches check cadence!)
    const thinkCooldownMs = state.thinkCooldownUntil ? Date.parse(state.thinkCooldownUntil) : NaN
    if (Number.isFinite(thinkCooldownMs) && thinkCooldownMs > nowMs) {
      const outcomeText = naturalOutcomeForReason('cooldown')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'cooldown',
      })
      return {
        outcome: 'silent',
        reason: 'think_cooldown',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Gate 5: proactive daily token budget (pre-check before Think handler)
    const bucketCap = this.getProactiveTokenCap()
    const budget = getProactiveBudgetStatus(state, date, bucketCap)
    if (budget.paused) {
      const outcomeText = naturalOutcomeForReason('budget_capped')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'budget_capped',
      })
      await this.logTimeline(
        {
          kind: 'check_completed_quiet',
          title: outcomeText,
          sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
          commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
          silentReason: 'budget_capped',
          notifiedUser: false,
        },
        nowMs,
      )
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
      const outcomeText = naturalOutcomeForReason('budget_capped')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'budget_capped',
      })
      await this.logTimeline(
        {
          kind: 'check_completed_quiet',
          title: outcomeText,
          sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
          commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
          silentReason: 'budget_capped',
          notifiedUser: false,
        },
        nowMs,
      )
      return {
        outcome: 'silent',
        reason: 'budget_high_priority_only',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    // Stage 3: Bounded Think with atomic token reservation
    if (!this.deps.think) {
      const fallbackRecap = budgetCandidates.find(
        (s) => s.kind === 'commitment_daily_recap' && s.recapMeta?.fallbackMarkdown,
      )
      if (fallbackRecap?.recapMeta) {
        const recapSummary = fallbackRecap.title
        const recapText = fallbackRecap.recapMeta.fallbackMarkdown
        const delivered = await this.deliverAndRecord(
          fallbackRecap,
          recapSummary,
          recapText,
          recentHashes,
          nowMs,
          nowIso,
          date,
          meta,
          commitmentsById,
          'dafeiyu-proactive',
          [fallbackRecap],
        )
        if (!delivered.blockedByCap) {
          await this.deps.writeDailyRecap
            ?.({
              date: fallbackRecap.recapMeta.date,
              markdown: recapText,
              sourcesUsed: fallbackRecap.recapMeta.sourcesUsed,
              itemCounts: fallbackRecap.recapMeta.itemCounts,
              automatic: true,
            })
            .catch(() => {})
          await commitSignals([fallbackRecap])
          return {
            outcome: 'notified',
            reason: 'daily_recap_fallback',
            thinkCalled: false,
            tokensUsed: 0,
            signalsObserved: observed.length,
            signalsPassedTriage: budgetCandidates.length,
            unreadCount: delivered.unreadCount,
          }
        }
      }
      return {
        outcome: 'silent',
        reason: 'no_think_handler',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    const primaryUrgency: 'low' | 'normal' | 'high' = budgetCandidates.some(
      (s) => s.urgency === 'high',
    )
      ? 'high'
      : budgetCandidates.some((s) => s.urgency === 'normal')
        ? 'normal'
        : 'low'

    const reserved = await this.budgetCoordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: this.getThinkEstimatedMaxTokens(),
      bucketCap,
      globalCap: this.deps.getGlobalCap?.() ?? DEFAULTS.autonomousDailyTokenCap,
      requireBelowSoftCap: true,
      urgency: primaryUrgency,
    })
    if (!reserved.ok) {
      const outcomeText = naturalOutcomeForReason('budget_capped')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'budget_capped',
      })
      return {
        outcome: 'silent',
        reason: reserved.reason === 'bucket_soft_cap' ? 'budget_high_priority_only' : 'budget_paused',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: observed.length,
        signalsPassedTriage: 0,
      }
    }

    const activeMatters = this.deps.m3Store
      .table('matters')
      .list()
      .filter((m) => m.state === 'active' || m.state === 'blocked' || m.state === 'waiting_external')
    const activeCommitments = Array.from(commitmentsById.values()).filter(
      (c) => c.state === 'active',
    )

    const contextText = buildBoundedThinkContext(
      budgetCandidates,
      activeMatters,
      activeCommitments,
      contactLevel,
    )

    let thinkOutput: ThinkOutput = { decision: 'silent', tokensUsed: 0 }
    let thinkFailed = true
    let tokensUsed = 0
    try {
      const invoked = await this.invokeBoundedThink(
        contextText,
        budgetCandidates,
        activeMatters,
        activeCommitments,
      )
      thinkOutput = invoked.output
      thinkFailed = invoked.failed
      const rawTokens =
        typeof thinkOutput.tokensUsed === 'number' &&
        Number.isFinite(thinkOutput.tokensUsed) &&
        thinkOutput.tokensUsed > 0
          ? Math.round(thinkOutput.tokensUsed)
          : undefined
      const settled = thinkFailed
        ? await reserved.reservation.settle({
            failed: true,
            ...(rawTokens ? { partialUsageTokens: rawTokens } : {}),
          })
        : await reserved.reservation.settle({
            actualTokens: rawTokens,
            fallbackEstimateTokens: estimateFallbackThinkTokens(contextText, thinkOutput),
            failed: false,
          })
      tokensUsed = settled.chargedTokens
    } finally {
      await reserved.reservation.release().catch(() => {})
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
      await this.recordSilentThinkCycle(nextHashes, nowMs, meta.checkIntervalMinutes)
      await commitSignals(budgetCandidates)
      const outcomeText = naturalOutcomeForReason('no_new_signals')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'no_new_signals',
      })
      await this.logTimeline(
        {
          kind: 'check_completed_quiet',
          title: outcomeText,
          sourceLabel: checkedGlobal ? '后台检查' : '跟进检查',
          commitmentId: checkedGlobal ? undefined : checkedCommitmentIds[0],
          silentReason: 'no_new_signals',
          notifiedUser: false,
        },
        nowMs,
      )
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
      thinkCooldownUntil: undefined,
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
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...nextHashes },
          nowMs,
        ),
      }))
      await commitSignals(budgetCandidates)
      const outcomeText = '已更新背景记忆，无需打扰'
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'no_new_signals',
      })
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
          recentSignalHashes: pruneRecentHashes(
            { ...cur.recentSignalHashes, ...nextHashes },
            nowMs,
          ),
        }))
        await commitSignals([primarySignal])
        const outcomeText = naturalOutcomeForReason('false_alarm_verified')
        await this.updateCheckTelemetry({
          nowMs,
          nowIso,
          intervalMinutes: meta.checkIntervalMinutes,
          checkedGlobal,
          checkedCommitmentIds,
          skipCommitmentIds: uncommittedOwnerIds(),
          outcomeText,
          silentReason: 'false_alarm_verified',
        })
        await this.logTimeline(
          {
            kind: 'check_completed_quiet',
            title: outcomeText,
            sourceLabel: primarySignal.commitmentId ? '跟进检查' : '后台检查',
            commitmentId: primarySignal.commitmentId,
            matterId: primarySignal.matterId,
            silentReason: 'false_alarm_verified',
            notifiedUser: false,
          },
          nowMs,
        )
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

    // Stage 3 final contact-level notify threshold
    const primaryCommitment = finalSignal.commitmentId
      ? commitmentsById.get(finalSignal.commitmentId)
      : undefined
    if (!passesContactLevelStage3(finalSignal.urgency, contactLevel, primaryCommitment)) {
      const nextHashes = this.markSignalHashes(recentHashes, budgetCandidates, nowIso)
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...nextHashes },
          nowMs,
        ),
      }))
      await commitSignals(budgetCandidates)
      const outcomeText = naturalOutcomeForReason('below_contact_threshold')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'below_contact_threshold',
      })
      await this.logTimeline(
        {
          kind: 'check_completed_quiet',
          title: outcomeText,
          sourceLabel: primarySignal.commitmentId ? '跟进检查' : '后台检查',
          commitmentId: primarySignal.commitmentId,
          matterId: primarySignal.matterId,
          silentReason: 'below_contact_threshold',
          notifiedUser: false,
        },
        nowMs,
      )
      return {
        outcome: 'silent',
        reason: 'below_contact_threshold',
        thinkCalled: true,
        tokensUsed,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    // Stage 5: Notify & Unread (enforcing Gate 7 daily_message_cap)
    const fallbackNotice = formatSignalNotice(finalSignal)
    const noticeSummary = (thinkOutput.summary ?? fallbackNotice.summary).trim() || fallbackNotice.summary
    const noticeText = (thinkOutput.text ?? fallbackNotice.text).trim() || fallbackNotice.text
    const delivered = await this.deliverAndRecord(
      finalSignal,
      noticeSummary,
      noticeText,
      recentHashes,
      nowMs,
      nowIso,
      date,
      meta,
      commitmentsById,
      'dafeiyu-proactive',
      budgetCandidates,
    )
    if (delivered.blockedByCap) {
      const nextHashes = this.markSignalHashes(recentHashes, budgetCandidates, nowIso)
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...nextHashes },
          nowMs,
        ),
      }))
      await commitSignals(budgetCandidates)
      const outcomeText = naturalOutcomeForReason('daily_message_cap')
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: meta.checkIntervalMinutes,
        checkedGlobal,
        checkedCommitmentIds,
        skipCommitmentIds: uncommittedOwnerIds(),
        outcomeText,
        silentReason: 'daily_message_cap',
      })
      await this.logTimeline(
        {
          kind: 'proactive_deferred',
          title: outcomeText,
          detail: this.getRedactor().redactText(noticeSummary).slice(0, 200),
          sourceLabel: finalSignal.commitmentId ? '跟进检查' : '后台检查',
          commitmentId: finalSignal.commitmentId,
          matterId: finalSignal.matterId,
          silentReason: 'daily_message_cap',
          notifiedUser: false,
        },
        nowMs,
      )
      return {
        outcome: 'silent',
        reason: 'daily_message_cap',
        thinkCalled: true,
        tokensUsed,
        signalsObserved: observed.length,
        signalsPassedTriage: budgetCandidates.length,
      }
    }

    if (finalSignal.kind === 'commitment_daily_recap' && finalSignal.recapMeta) {
      await this.deps.writeDailyRecap
        ?.({
          date: finalSignal.recapMeta.date,
          markdown: this.getRedactor().redactText(noticeText),
          sourcesUsed: finalSignal.recapMeta.sourcesUsed,
          itemCounts: finalSignal.recapMeta.itemCounts,
          automatic: true,
        })
        .catch(() => {})
    }

    await commitSignals(budgetCandidates)
    await this.updateCheckTelemetry({
      nowMs,
      nowIso,
      intervalMinutes: meta.checkIntervalMinutes,
      checkedGlobal,
      checkedCommitmentIds: [],
      skipCommitmentIds: uncommittedOwnerIds(),
      outcomeText: `已提醒：${this.getRedactor().redactText(noticeSummary).slice(0, 60)}`,
      silentReason: undefined,
    })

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

  /**
   * Run an on-demand manual check with scope-isolated single-flight coordination and atomic token budget accounting.
   * Bypasses quiet hours & cooldowns, strictly enforces consent/allowlist/token caps, returns findings directly
   * without pushing a duplicate unsolicited proactive notice, and records dedup hashes so the next heartbeat won't repeat-notify.
   */
  async runManualCheck(opts?: { commitmentId?: string }): Promise<ManualCheckResult> {
    const commitmentId = opts?.commitmentId?.trim() || undefined
    const scope: 'global' | 'commitment' = commitmentId ? 'commitment' : 'global'
    const scopeKey = scope === 'commitment' && commitmentId ? `commitment:${commitmentId}` : 'global'

    await this.waitForActiveScheduledCycles()

    if (scope === 'commitment' && commitmentId) {
      // 4. commitment:A arriving while global is running awaits global and returns A's filtered slice
      //    ONLY when global actually checked A (and was not skipped by passive_lease)
      if (this.activeManualGlobal) {
        const globalRes = await this.activeManualGlobal.promise
        if (
          globalRes.silentReason !== 'passive_lease' &&
          globalRes.checkedCommitmentIds.includes(commitmentId)
        ) {
          const filteredFindings = globalRes.findings.filter((f) => f.commitmentId === commitmentId)
          return {
            scope: 'commitment',
            checkedCommitmentIds: [commitmentId],
            checkedGlobal: false,
            thinkCalled: false,
            tokensUsed: 0,
            findings: filteredFindings,
            ...(filteredFindings.length === 0 && globalRes.silentReason
              ? { silentReason: globalRes.silentReason }
              : {}),
            inFlightReused: true,
          }
        }
      }

      // 1. Identical-scope in-flight reuse
      const existing = this.activeManualCommitments.get(commitmentId)
      if (existing) {
        const res = await existing.promise
        return { ...res, inFlightReused: true, thinkCalled: false, tokensUsed: 0 }
      }

      // 1b. Identical-scope 5s debounce
      const cached = this.lastCompletedManual.get(scopeKey)
      if (cached && this.now() - cached.atMs < M3_DEFAULTS.manualCheckDebounceMs) {
        return { ...cached.result, debounced: true, thinkCalled: false, tokensUsed: 0 }
      }

      // 2. Disjoint commitment runs independently without touching other commitment slots
      const promise = this.executeManualCheck({
        scope: 'commitment',
        commitmentId,
      }).then((result) => {
        if (result.silentReason !== 'passive_lease') {
          this.lastCompletedManual.set(scopeKey, { atMs: this.now(), result })
        }
        return result
      })
      this.activeManualCommitments.set(commitmentId, { promise })
      try {
        return await promise
      } finally {
        if (this.activeManualCommitments.get(commitmentId)?.promise === promise) {
          this.activeManualCommitments.delete(commitmentId)
        }
      }
    }

    // Global scope
    if (this.activeManualGlobal) {
      const res = await this.activeManualGlobal.promise
      return { ...res, inFlightReused: true, thinkCalled: false, tokensUsed: 0 }
    }

    const cachedGlobal = this.lastCompletedManual.get('global')
    if (cachedGlobal && this.now() - cachedGlobal.atMs < M3_DEFAULTS.manualCheckDebounceMs) {
      return { ...cachedGlobal.result, debounced: true, thinkCalled: false, tokensUsed: 0 }
    }

    // 3. global arriving while commitment:A is running awaits A and checks all remaining uncovered targets
    const pendingCommitments = Array.from(this.activeManualCommitments.entries())
    const entry = {
      promise: (async (): Promise<ManualCheckResult> => {
        const settledPriors = await Promise.all(
          pendingCommitments.map(async ([id, pending]) => {
            try {
              const result = await pending.promise
              return { id, result }
            } catch {
              return { id, result: null }
            }
          }),
        )

        const excludeCommitmentIds = new Set<string>()
        const priorCheckedIds: string[] = []
        const priorFindings: ManualCheckResult['findings'] = []
        let priorThinkCalled = false
        let reusedAnyPrior = false
        for (const p of settledPriors) {
          if (p.result && p.result.silentReason !== 'passive_lease') {
            reusedAnyPrior = true
            excludeCommitmentIds.add(p.id)
            for (const cid of p.result.checkedCommitmentIds) {
              if (!priorCheckedIds.includes(cid)) priorCheckedIds.push(cid)
            }
            for (const f of p.result.findings) {
              priorFindings.push(f)
            }
            if (p.result.thinkCalled) priorThinkCalled = true
          }
        }

        const remainder = await this.executeManualCheck({
          scope: 'global',
          excludeCommitmentIds,
        })

        const mergedCheckedIds = Array.from(
          new Set([...priorCheckedIds, ...remainder.checkedCommitmentIds]),
        )
        const mergedFindings = [...priorFindings]
        for (const f of remainder.findings) {
          const dup = mergedFindings.some(
            (existing) =>
              existing.commitmentId === f.commitmentId &&
              existing.title === f.title &&
              existing.summary === f.summary,
          )
          if (!dup) mergedFindings.push(f)
        }

        const merged: ManualCheckResult = {
          scope: 'global',
          checkedCommitmentIds: mergedCheckedIds,
          checkedGlobal: remainder.checkedGlobal,
          thinkCalled: remainder.thinkCalled || priorThinkCalled,
          tokensUsed: remainder.tokensUsed,
          findings: mergedFindings,
          ...(mergedFindings.length === 0 && remainder.silentReason
            ? { silentReason: remainder.silentReason }
            : {}),
          ...(reusedAnyPrior ? { inFlightReused: true } : {}),
        }
        if (merged.silentReason !== 'passive_lease') {
          this.lastCompletedManual.set('global', { atMs: this.now(), result: merged })
        }
        return merged
      })(),
    }

    this.activeManualGlobal = entry
    try {
      return await entry.promise
    } finally {
      if (this.activeManualGlobal === entry) {
        this.activeManualGlobal = null
      }
    }
  }

  private async executeManualCheck(opts: {
    scope: 'global' | 'commitment'
    commitmentId?: string
    excludeCommitmentIds?: ReadonlySet<string>
  }): Promise<ManualCheckResult> {
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()

    if (!this.deps.isLeaseOwner()) {
      return {
        scope: opts.scope,
        checkedCommitmentIds: [],
        checkedGlobal: false,
        thinkCalled: false,
        tokensUsed: 0,
        findings: [],
        silentReason: 'passive_lease',
      }
    }

    const meta = this.deps.m3Store.getCompanionMeta()
    const redactor = this.getRedactor()
    const deferredCommits = new Map<string, () => Promise<void>>()
    const deferredCommitOwner = new Map<string, string>()
    const checkedCommitmentIds: string[] = []
    const observed: ObservedSignal[] = []

    const activeCommitments = this.deps.m3Store
      .table('commitments')
      .list()
      .filter((c) => c.state === 'active')
      .filter((c) => {
        if (opts.scope === 'commitment') return c.id === opts.commitmentId
        return !opts.excludeCommitmentIds?.has(c.id)
      })

    for (const cmt of activeCommitments) {
      checkedCommitmentIds.push(cmt.id)
      const cmtSignals = await this.observeCommitment(
        cmt,
        meta.sourceConsent,
        nowMs,
        nowIso,
        deferredCommits,
        deferredCommitOwner,
        true,
      )
      observed.push(...cmtSignals)
    }

    const checkedGlobal =
      opts.scope === 'global' &&
      meta.globalBgProactiveEnabled === true &&
      Boolean(this.deps.collectConsentedSources)

    if (checkedGlobal && this.deps.collectConsentedSources) {
      const consentedGlobal = GLOBAL_BG_SOURCES.filter((id) =>
        isSourceIdConsented(id, meta.sourceConsent),
      )
      if (consentedGlobal.length > 0) {
        const res = await this.deps.collectConsentedSources({
          sourceIds: consentedGlobal,
          limit: M3_DEFAULTS.catchupMaxItemsPerSource,
        })
        for (const item of res.items) {
          observed.push(this.activityItemToSignal(item, nowIso, redactor))
        }
      }
    }

    const commitSignals = async (signals: readonly ObservedSignal[]): Promise<void> => {
      for (const sig of signals) {
        const fn = deferredCommits.get(sig.id)
        if (fn) {
          deferredCommits.delete(sig.id)
          deferredCommitOwner.delete(sig.id)
          await fn()
        }
      }
    }

    const uncommittedOwnerIds = (): Set<string> => {
      const ids = new Set<string>()
      for (const sigId of deferredCommits.keys()) {
        const owner = deferredCommitOwner.get(sigId)
        if (owner) ids.add(owner)
      }
      return ids
    }

    let workingHashes = pruneRecentHashes(
      this.deps.m3Store.getProactivityState().recentSignalHashes,
      nowMs,
    )
    const alreadyDup: ObservedSignal[] = []
    const freshSignals = observed.filter((sig) => {
      const key = makeSignalDedupKey(sig)
      if (workingHashes[key] !== undefined) {
        alreadyDup.push(sig)
        return false
      }
      return true
    })
    if (alreadyDup.length > 0) {
      await commitSignals(alreadyDup)
    }

    const findings: ManualCheckResult['findings'] = []
    let thinkCalled = false
    let tokensUsed = 0
    let silentReason: SilentReason | undefined

    // 1. Fast-path signals (0 LLM tokens, verify readonly if required)
    const fastSignals = freshSignals.filter((s) => s.fastPath)
    for (const sig of fastSignals) {
      let resolved = sig
      const needsVerify =
        sig.kind === 'commitment_file_tail' && sig.actionPolicy !== 'notify_only'
      if (needsVerify) {
        const verify = await this.verifyReadonly(sig)
        if (!verify.confirmed) {
          silentReason = 'false_alarm_verified'
          workingHashes = this.markSignalHashes(workingHashes, [sig], nowIso)
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: pruneRecentHashes(
              { ...cur.recentSignalHashes, ...workingHashes },
              nowMs,
            ),
          }))
          await commitSignals([sig])
          continue
        }
        if (verify.evidence) {
          resolved = { ...resolved, matchedEvidence: verify.evidence }
        }
      }
      findings.push(buildManualFinding(resolved, redactor))
      workingHashes = this.markSignalHashes(workingHashes, [resolved], nowIso)
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...workingHashes },
          nowMs,
        ),
      }))
      await commitSignals([sig])
    }

    // 2. Non-fast-path signals grouped per commitment (or 'global') so filtered slices are exact
    let anyThinkFailed = false
    const nonFastSignals = freshSignals.filter((s) => !s.fastPath)
    if (nonFastSignals.length > 0 && !this.deps.think) {
      for (const sig of nonFastSignals) {
        if (sig.kind === 'commitment_daily_recap' && sig.recapMeta) {
          findings.push(
            buildManualFinding(sig, redactor, {
              title: sig.title,
              summary: sig.recapMeta.fallbackMarkdown,
            }),
          )
          await this.deps.writeDailyRecap
            ?.({
              date: sig.recapMeta.date,
              markdown: redactor.redactText(sig.recapMeta.fallbackMarkdown),
              sourcesUsed: sig.recapMeta.sourcesUsed,
              itemCounts: sig.recapMeta.itemCounts,
              automatic: true,
            })
            .catch(() => {})
          await commitSignals([sig])
        }
      }
    }
    if (nonFastSignals.length > 0 && this.deps.think) {
      const grouped = new Map<string, ObservedSignal[]>()
      for (const sig of nonFastSignals) {
        const key = sig.commitmentId ?? '__global__'
        const bucket = grouped.get(key)
        if (bucket) {
          bucket.push(sig)
        } else {
          grouped.set(key, [sig])
        }
      }

      const date = formatDateInTimezone(nowMs, this.deps.getTimezone())
      const bucketCap = this.getProactiveTokenCap()
      const activeMatters = this.deps.m3Store
        .table('matters')
        .list()
        .filter((m) => m.state === 'active' || m.state === 'blocked' || m.state === 'waiting_external')
      const allActiveCommitments = this.deps.m3Store
        .table('commitments')
        .list()
        .filter((c) => c.state === 'active')

      for (const [groupKey, groupSignals] of grouped.entries()) {
        const scopedCommitments =
          groupKey !== '__global__'
            ? allActiveCommitments.filter((c) => c.id === groupKey)
            : allActiveCommitments
        const effectiveCommitments =
          scopedCommitments.length > 0 ? scopedCommitments : allActiveCommitments

        const reserved = await this.budgetCoordinator.reserve({
          bucket: 'proactive',
          date,
          estimatedMaxTokens: this.getThinkEstimatedMaxTokens(),
          bucketCap,
          globalCap: this.deps.getGlobalCap?.() ?? DEFAULTS.autonomousDailyTokenCap,
          requireBelowSoftCap: false,
        })
        if (!reserved.ok) {
          silentReason = 'budget_capped'
          continue
        }

        const contextText = buildBoundedThinkContext(
          groupSignals,
          activeMatters,
          effectiveCommitments,
          meta.proactiveContactLevel,
        )

        let thinkOutput: ThinkOutput = { decision: 'silent', tokensUsed: 0 }
        let thinkFailed = true
        try {
          const invoked = await this.invokeBoundedThink(
            contextText,
            groupSignals,
            activeMatters,
            effectiveCommitments,
          )
          thinkOutput = invoked.output
          thinkFailed = invoked.failed
          thinkCalled = true
          const rawTokens =
            typeof thinkOutput.tokensUsed === 'number' &&
            Number.isFinite(thinkOutput.tokensUsed) &&
            thinkOutput.tokensUsed > 0
              ? Math.round(thinkOutput.tokensUsed)
              : undefined
          const settled = thinkFailed
            ? await reserved.reservation.settle({
                failed: true,
                ...(rawTokens ? { partialUsageTokens: rawTokens } : {}),
              })
            : await reserved.reservation.settle({
                actualTokens: rawTokens,
                fallbackEstimateTokens: estimateFallbackThinkTokens(contextText, thinkOutput),
                failed: false,
              })
          tokensUsed += settled.chargedTokens
        } finally {
          await reserved.reservation.release().catch(() => {})
        }

        if (thinkFailed) {
          anyThinkFailed = true
          continue
        }

        const primary = groupSignals[0]!
        if (thinkOutput.decision === 'silent') {
          silentReason = silentReason ?? 'no_new_signals'
          workingHashes = this.markSignalHashes(workingHashes, groupSignals, nowIso)
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: pruneRecentHashes(
              { ...cur.recentSignalHashes, ...workingHashes },
              nowMs,
            ),
          }))
          await commitSignals(groupSignals)
          continue
        }

        if (thinkOutput.decision === 'memory_update_only') {
          if (this.deps.memory && thinkOutput.memoryNote) {
            await this.deps.memory.recordConversationEpisode({
              title: thinkOutput.memoryNote.title,
              summary: thinkOutput.memoryNote.summary,
              content: thinkOutput.memoryNote.content ?? thinkOutput.memoryNote.summary,
              importance: 'normal',
              sourceRef: `proactive:${primary.signalHash}`,
            })
          }
          workingHashes = this.markSignalHashes(workingHashes, groupSignals, nowIso)
          await this.deps.m3Store.updateProactivityState((cur) => ({
            ...cur,
            recentSignalHashes: pruneRecentHashes(
              { ...cur.recentSignalHashes, ...workingHashes },
              nowMs,
            ),
          }))
          await commitSignals(groupSignals)
          continue
        }

        let resolved: ObservedSignal = {
          ...primary,
          ...(thinkOutput.targetWorkspace ? { targetWorkspace: thinkOutput.targetWorkspace } : {}),
          ...(thinkOutput.fileGlobs ? { fileGlobs: thinkOutput.fileGlobs } : {}),
          ...(thinkOutput.verifyGitArgv ? { verifyGitArgv: thinkOutput.verifyGitArgv } : {}),
          ...(thinkOutput.urgency ? { urgency: thinkOutput.urgency } : {}),
        }

        if (thinkOutput.decision === 'verify_readonly') {
          const verify = await this.verifyReadonly(resolved)
          if (!verify.confirmed) {
            silentReason = 'false_alarm_verified'
            workingHashes = this.markSignalHashes(workingHashes, groupSignals, nowIso)
            await this.deps.m3Store.updateProactivityState((cur) => ({
              ...cur,
              recentSignalHashes: pruneRecentHashes(
                { ...cur.recentSignalHashes, ...workingHashes },
                nowMs,
              ),
            }))
            await commitSignals(groupSignals)
            continue
          }
          if (verify.evidence) {
            resolved = { ...resolved, matchedEvidence: verify.evidence }
          }
        }

        const manualFinding = buildManualFinding(resolved, redactor, {
          title: thinkOutput.summary ?? resolved.title,
          summary: thinkOutput.text ?? resolved.summary,
        })
        findings.push(manualFinding)
        if (resolved.kind === 'commitment_daily_recap' && resolved.recapMeta) {
          await this.deps.writeDailyRecap
            ?.({
              date: resolved.recapMeta.date,
              markdown: redactor.redactText(thinkOutput.text ?? resolved.recapMeta.fallbackMarkdown),
              sourcesUsed: resolved.recapMeta.sourcesUsed,
              itemCounts: resolved.recapMeta.itemCounts,
              automatic: true,
            })
            .catch(() => {})
        }
        workingHashes = this.markSignalHashes(workingHashes, groupSignals, nowIso)
        await this.deps.m3Store.updateProactivityState((cur) => ({
          ...cur,
          recentSignalHashes: pruneRecentHashes(
            { ...cur.recentSignalHashes, ...workingHashes },
            nowMs,
          ),
        }))
        await commitSignals(groupSignals)
      }
    }

    const finalSilentReason: SilentReason | undefined =
      findings.length > 0 ? undefined : (silentReason ?? 'no_new_signals')
    const outcomeText =
      findings.length > 0
        ? `手动检查发现 ${findings.length} 项动态`
        : anyThinkFailed && silentReason === undefined
          ? '检查已完成'
          : naturalOutcomeForReason(finalSilentReason ?? 'no_new_signals')

    await this.updateCheckTelemetry({
      nowMs,
      nowIso,
      intervalMinutes: meta.checkIntervalMinutes,
      checkedGlobal: opts.scope === 'global',
      checkedCommitmentIds,
      skipCommitmentIds: uncommittedOwnerIds(),
      outcomeText,
      silentReason: finalSilentReason,
    })

    await this.logTimeline(
      {
        kind: findings.length > 0 ? 'proactive_finding' : 'check_completed_quiet',
        title: outcomeText,
        ...(findings[0] ? { detail: findings[0].summary.slice(0, 200) } : {}),
        sourceLabel: '手动检查',
        commitmentId: opts.scope === 'commitment' ? opts.commitmentId : undefined,
        silentReason: finalSilentReason,
        notifiedUser: findings.length > 0,
      },
      nowMs,
    )

    return {
      scope: opts.scope,
      checkedCommitmentIds,
      checkedGlobal,
      thinkCalled,
      tokensUsed,
      findings,
      ...(finalSilentReason ? { silentReason: finalSilentReason } : {}),
    }
  }

  private async handleFastPathSignals(
    signals: readonly ObservedSignal[],
    initialHashes: Record<string, string>,
    signalsObserved: number,
    signalsPassedTriage: number,
    nowMs: number,
    nowIso: string,
    commitSignals: (sigs: readonly ObservedSignal[]) => Promise<void>,
    ctx: {
      meta: ReturnType<M3Store['getCompanionMeta']>
      checkedGlobal: boolean
      checkedCommitmentIds: readonly string[]
      commitmentsById: ReadonlyMap<string, CommitmentItem>
      uncommittedOwnerIds: () => Set<string>
    },
  ): Promise<ProactivityCycleResult> {
    const date = formatDateInTimezone(nowMs, this.deps.getTimezone())
    let workingHashes = { ...initialHashes }
    let notifiedCount = 0
    let sawVerifyFalseAlarm = false
    let sawVerifiedNotify = false
    let sawDailyCap = false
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
            recentSignalHashes: pruneRecentHashes(
              { ...cur.recentSignalHashes, ...workingHashes },
              nowMs,
            ),
          }))
          await commitSignals([signal])
          await this.logTimeline(
            {
              kind: 'check_completed_quiet',
              title: naturalOutcomeForReason('false_alarm_verified'),
              sourceLabel: signal.commitmentId ? '跟进检查' : '后台检查',
              commitmentId: signal.commitmentId,
              matterId: signal.matterId,
              silentReason: 'false_alarm_verified',
              notifiedUser: false,
            },
            nowMs,
          )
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
        nowMs,
        nowIso,
        date,
        ctx.meta,
        ctx.commitmentsById,
        signal.kind === 'task_event' ? 'dafeiyu-task-result' : 'dafeiyu-proactive',
      )
      if (delivered.blockedByCap) {
        sawDailyCap = true
        workingHashes = this.markSignalHashes(workingHashes, [resolved], nowIso)
        await this.deps.m3Store.updateProactivityState((cur) => ({
          ...cur,
          recentSignalHashes: pruneRecentHashes(
            { ...cur.recentSignalHashes, ...workingHashes },
            nowMs,
          ),
        }))
        await commitSignals([signal])
        const outcomeText = naturalOutcomeForReason('daily_message_cap')
        if (signal.commitmentId) {
          await this.updateCheckTelemetry({
            nowMs,
            nowIso,
            intervalMinutes: ctx.meta.checkIntervalMinutes,
            checkedGlobal: false,
            checkedCommitmentIds: [signal.commitmentId],
            outcomeText,
            silentReason: 'daily_message_cap',
          })
        }
        await this.logTimeline(
          {
            kind: 'proactive_deferred',
            title: outcomeText,
            detail: this.getRedactor().redactText(summary).slice(0, 200),
            sourceLabel: signal.commitmentId ? '跟进检查' : '后台检查',
            commitmentId: signal.commitmentId,
            matterId: signal.matterId,
            silentReason: 'daily_message_cap',
            notifiedUser: false,
          },
          nowMs,
        )
        continue
      }

      workingHashes = this.markSignalHashes(workingHashes, [resolved], nowIso)
      notifiedCount += 1
      lastUnreadCount = delivered.unreadCount
      await commitSignals([signal])
    }

    if (notifiedCount === 0) {
      const silentReason: SilentReason = sawDailyCap
        ? 'daily_message_cap'
        : sawVerifyFalseAlarm
          ? 'false_alarm_verified'
          : 'no_new_signals'
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: ctx.meta.checkIntervalMinutes,
        checkedGlobal: ctx.checkedGlobal,
        checkedCommitmentIds: ctx.checkedCommitmentIds,
        skipCommitmentIds: ctx.uncommittedOwnerIds(),
        outcomeText: naturalOutcomeForReason(silentReason),
        silentReason,
      })
      return {
        outcome: 'silent',
        reason: sawDailyCap
          ? 'daily_message_cap'
          : sawVerifyFalseAlarm
            ? 'verify_false_alarm'
            : 'duplicate_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved,
        signalsPassedTriage,
      }
    }

    if (ctx.checkedGlobal) {
      await this.updateCheckTelemetry({
        nowMs,
        nowIso,
        intervalMinutes: ctx.meta.checkIntervalMinutes,
        checkedGlobal: true,
        checkedCommitmentIds: [],
        outcomeText: `已提醒 ${notifiedCount} 条新动态`,
        silentReason: undefined,
      })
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
    nowMs: number,
    nowIso: string,
    date: string,
    meta: ReturnType<M3Store['getCompanionMeta']>,
    commitmentsById: ReadonlyMap<string, CommitmentItem>,
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result' = 'dafeiyu-proactive',
    dedupSignals?: readonly ObservedSignal[],
  ): Promise<
    | { blockedByCap: true }
    | { blockedByCap: false; sessionId: string; unreadCount: number }
  > {
    const isTaskEvent = signal.kind === 'task_event'
    const cmt = signal.commitmentId ? commitmentsById.get(signal.commitmentId) : undefined
    if (!isTaskEvent && !isExemptFromDailyCap(signal, signal.urgency, cmt)) {
      const currentCount = this.deps.m3Store.getProactivityState().proactiveNotificationsByDate[date] ?? 0
      if (currentCount >= meta.dailyProactiveMessageCap) {
        return { blockedByCap: true }
      }
    }

    const redactor = this.getRedactor()
    const cleanSummary = redactor.redactText(summary)
    const cleanText = redactor.redactText(text)
    const delivered = await this.deps.companion.deliverProactiveNotice({
      kind,
      summary: cleanSummary,
      text: cleanText,
      incrementUnread: true,
    })

    const signalsToMark = dedupSignals && dedupSignals.length > 0 ? dedupSignals : [signal]
    const nextHashes = this.markSignalHashes(recentHashes, signalsToMark, nowIso)
    const cooldownKey = !isTaskEvent ? (signal.matterId ?? signal.commitmentId) : undefined
    const contactCooldownMs =
      M3_DEFAULTS.contactLevelCooldownMinutes[meta.proactiveContactLevel] * 60_000

    await this.deps.m3Store.updateProactivityState((cur) => {
      const nextCooldowns = { ...cur.matterCooldowns }
      if (cooldownKey) {
        const existingMs = nextCooldowns[cooldownKey] ? Date.parse(nextCooldowns[cooldownKey]!) : NaN
        const nextUntilMs = Number.isFinite(existingMs)
          ? Math.max(existingMs, nowMs + contactCooldownMs)
          : nowMs + contactCooldownMs
        nextCooldowns[cooldownKey] = new Date(nextUntilMs).toISOString()
      }

      const nextNotifications = { ...cur.proactiveNotificationsByDate }
      if (!isTaskEvent) {
        nextNotifications[date] = (nextNotifications[date] ?? 0) + 1
      }

      return {
        ...cur,
        lastProactiveAt: nowIso,
        consecutiveSilentCount: 0,
        thinkCooldownUntil: undefined,
        matterCooldowns: nextCooldowns,
        proactiveNotificationsByDate: nextNotifications,
        recentSignalHashes: pruneRecentHashes(
          { ...cur.recentSignalHashes, ...nextHashes },
          nowMs,
        ),
      }
    })

    if (signal.commitmentId) {
      const table = this.deps.m3Store.table('commitments')
      const existing = table.get(signal.commitmentId)
      if (existing) {
        const shouldFulfillOneShotDue =
          signal.kind === 'commitment_due' &&
          !existing.triggerSpec.dailyTime &&
          !existing.triggerSpec.probe &&
          (existing.kind === 'follow_up_reminder' || existing.kind === 'deferred_action')
        await table.update(signal.commitmentId, (cur) => ({
          ...cur,
          ...(shouldFulfillOneShotDue ? { state: 'fulfilled' as const } : {}),
          lastCheckedAt: nowIso,
          lastCheckOutcome: cleanSummary.slice(0, 120),
          lastSilentReason: undefined,
          updatedAt: nowIso,
        }))
      }
    }

    await this.logTimeline(
      {
        kind: isTaskEvent ? 'task_finished' : 'proactive_finding',
        title: cleanSummary.slice(0, 160),
        detail: cleanText.slice(0, 240),
        sourceLabel: isTaskEvent ? '任务回报' : signal.commitmentId ? '跟进检查' : '后台检查',
        commitmentId: signal.commitmentId,
        matterId: signal.matterId,
        notifiedUser: true,
      },
      nowMs,
    )

    return { blockedByCap: false, ...delivered }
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
    checkedCommitmentIds?: string[],
    deferredCommitOwner?: Map<string, string>,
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
        urgency: trigger.status === 'failed' || trigger.status === 'needs_input' ? 'high' : 'normal',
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
      checkedCommitmentIds?.push(cmt.id)
      const cmtSignals = await this.observeCommitment(
        cmt,
        meta.sourceConsent,
        nowMs,
        nowIso,
        deferredCommits,
        deferredCommitOwner,
        false,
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
      urgency: hasErrorOrStalledClue(title, summary) ? 'normal' : 'low',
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
    deferredCommitOwner?: Map<string, string>,
    isManualCheck: boolean = false,
  ): Promise<ObservedSignal[]> {
    const signals: ObservedSignal[] = []
    const redactor = this.getRedactor()
    const tz = this.deps.getTimezone()

    // Fixed daily schedule (e.g. daily 22:00 work recap or recurring daily check-in)
    if (cmt.triggerSpec.dailyTime || cmt.kind === 'daily_recap') {
      const dailyTime = cmt.triggerSpec.dailyTime ?? '22:00'
      const { due, todayDate } = isDailyTimeDueToday(
        dailyTime,
        tz,
        nowMs,
        cmt.triggerSpec.lastTriggeredDate,
      )
      if (!due && !isManualCheck) {
        return signals
      }

      const markDailyTriggered = async (): Promise<void> => {
        await this.deps.m3Store.table('commitments').update(cmt.id, (cur) => ({
          ...cur,
          lastCheckedAt: nowIso,
          updatedAt: nowIso,
          triggerSpec: {
            ...cur.triggerSpec,
            ...(due ? { lastTriggeredDate: todayDate } : {}),
          },
        }))
      }

      if (cmt.kind === 'daily_recap') {
        const requestedSources =
          cmt.triggerSpec.sourceIds && cmt.triggerSpec.sourceIds.length > 0
            ? cmt.triggerSpec.sourceIds
            : [...GLOBAL_BG_SOURCES]
        const allowedSources = Array.from(new Set(requestedSources)).filter((id) =>
          isSourceIdConsented(id, consent),
        )

        const mergedByKey = new Map<string, ActivityItem>()
        if (allowedSources.length > 0 && this.deps.collectConsentedSources) {
          const live = await this.deps.collectConsentedSources({
            sourceIds: allowedSources,
            limit: M3_DEFAULTS.catchupMaxItemsPerSource,
          })
          for (const item of live.items) {
            if (!isSourceIdConsented(item.sourceId, consent)) continue
            const ts = Date.parse(item.timestamp)
            if (Number.isFinite(ts) && formatDateInTimezone(ts, tz) !== todayDate) continue
            mergedByKey.set(`${item.sourceId}:${item.sourceRef}:${item.id}`, item)
          }
        }
        if (allowedSources.length > 0 && this.deps.readActivityDate) {
          const allowedSet = new Set(allowedSources)
          const pooled = await this.deps.readActivityDate(todayDate).catch(() => [])
          for (const item of pooled) {
            if (!allowedSet.has(item.sourceId) || !isSourceIdConsented(item.sourceId, consent)) {
              continue
            }
            mergedByKey.set(`${item.sourceId}:${item.sourceRef}:${item.id}`, item)
          }
        }

        const todayItems = Array.from(mergedByKey.values()).sort((a, b) =>
          a.timestamp.localeCompare(b.timestamp),
        )
        const openMatters = this.deps.m3Store
          .table('matters')
          .list()
          .filter((m) => m.state === 'active' || m.state === 'blocked' || m.state === 'waiting_external')

        if (todayItems.length === 0 && openMatters.length === 0 && !isManualCheck) {
          await markDailyTriggered()
          return signals
        }

        const itemCounts: Record<string, number> = {}
        const sourcesUsedSet = new Set<string>()
        const itemLines: string[] = []
        for (const item of todayItems.slice(-40)) {
          sourcesUsedSet.add(item.sourceId)
          itemCounts[item.sourceId] = (itemCounts[item.sourceId] ?? 0) + 1
          const title = redactor.redactText(item.title).replace(/\s+/g, ' ').trim().slice(0, 120)
          const summary = redactor.redactText(item.summary).replace(/\s+/g, ' ').trim().slice(0, 200)
          itemLines.push(`- [${item.sourceId}] ${title}${summary && summary !== title ? `：${summary}` : ''}`)
        }
        const openMatterLines = openMatters.slice(0, 12).map((m) => {
          const next = m.nextStep ? `（下一步：${redactor.redactText(m.nextStep).slice(0, 100)}）` : ''
          return `- [${m.state}] ${redactor.redactText(m.title).slice(0, 100)}${next}`
        })

        const lang = this.deps.getLanguage?.() ?? 'zh'
        const fallbackParts: string[] =
          lang === 'en'
            ? [`# Daily Work Recap (${todayDate})`, '']
            : [`# 今日工作回顾（${todayDate}）`, '']
        if (itemLines.length > 0) {
          fallbackParts.push(
            lang === 'en' ? '## Today\'s Recorded Work' : '## 今日已完成与记录进展',
            ...itemLines,
            '',
          )
        } else {
          fallbackParts.push(
            lang === 'en'
              ? '## Today\'s Recorded Work\n- No new activity recorded from consented sources today.'
              : '## 今日已完成与记录进展\n- 今日在已授权来源中暂无新活动记录。',
            '',
          )
        }
        if (openMatterLines.length > 0) {
          fallbackParts.push(
            lang === 'en' ? '## Open Threads & Next Priorities' : '## 尚未收尾与明日值得优先处理',
            ...openMatterLines,
          )
        }
        const fallbackMarkdown = fallbackParts.join('\n').trim()
        const recapTitle =
          lang === 'en' ? `Daily work recap (${todayDate})` : `今日工作回顾（${todayDate}）`
        const summaryForThink = fallbackMarkdown.slice(0, 3200)

        const sig: ObservedSignal = {
          id: `sig_daily_recap_${cmt.id}_${todayDate}${isManualCheck ? '_manual' : ''}`,
          kind: 'commitment_daily_recap',
          commitmentId: cmt.id,
          matterId: cmt.matterId,
          targetWorkspace: cmt.targetWorkspace,
          actionPolicy: 'notify_only',
          recapMeta: {
            date: todayDate,
            sourcesUsed: Array.from(sourcesUsedSet),
            itemCounts,
            fallbackMarkdown,
          },
          signalHash: hashSignal(
            `daily_recap:${cmt.id}:${todayDate}${isManualCheck ? `:${nowMs}` : ''}`,
          ),
          title: recapTitle,
          summary: summaryForThink,
          urgency: 'high',
          fastPath: false,
          observedAt: nowIso,
        }
        signals.push(sig)
        deferredCommits.set(sig.id, markDailyTriggered)
        deferredCommitOwner?.set(sig.id, cmt.id)
        return signals
      }

      // General recurring fixed-time daily reminder commitment
      const sig: ObservedSignal = {
        id: `sig_daily_due_${cmt.id}_${todayDate}`,
        kind: 'commitment_daily_due',
        commitmentId: cmt.id,
        matterId: cmt.matterId,
        targetWorkspace: cmt.targetWorkspace,
        actionPolicy: cmt.actionPolicy,
        signalHash: hashSignal(`daily_due:${cmt.id}:${todayDate}`),
        title: `每日定时提醒：${redactor.redactText(cmt.statement).slice(0, 100)}`,
        summary: redactor.redactText(cmt.triggerSpec.conditionSummary).slice(0, 300),
        urgency: 'high',
        fastPath: true,
        observedAt: nowIso,
      }
      signals.push(sig)
      deferredCommits.set(sig.id, markDailyTriggered)
      deferredCommitOwner?.set(sig.id, cmt.id)
      return signals
    }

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
          deferredCommitOwner?.set(res.signal.id, cmt.id)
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
            deferredCommitOwner?.set(ms.id, cmt.id)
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
    nextHashes: Record<string, string> | undefined,
    nowMs: number,
    checkIntervalMinutes: number,
  ): Promise<ProactivityState> {
    const threshold = M3_DEFAULTS.proactiveSilentCircuitThreshold
    const maxMinutes = this.getMaxHeartbeatMinutes()
    const baseMinutes = Math.max(1, checkIntervalMinutes)
    return this.deps.m3Store.updateProactivityState((cur) => {
      const nextCount = cur.consecutiveSilentCount + 1
      const shouldBackoff = nextCount >= threshold && nextCount % threshold === 0
      const step = shouldBackoff ? Math.floor(nextCount / threshold) : 0
      const nextThinkCooldownUntil = shouldBackoff
        ? new Date(
            nowMs + Math.min(maxMinutes, baseMinutes * Math.pow(2, step)) * 60_000,
          ).toISOString()
        : cur.thinkCooldownUntil
      return {
        ...cur,
        consecutiveSilentCount: nextCount,
        // Decoupled invariant: NEVER mutate currentHeartbeatMinutes or checkIntervalMinutes
        thinkCooldownUntil: nextThinkCooldownUntil,
        ...(nextHashes
          ? {
              recentSignalHashes: pruneRecentHashes(
                { ...cur.recentSignalHashes, ...nextHashes },
                nowMs,
              ),
            }
          : {}),
      }
    })
  }

  /** Reset consecutive-silent LLM backoff state on user interactive turn without altering check cadence. */
  async onUserInteractiveTurn(): Promise<ProactivityState> {
    return this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      consecutiveSilentCount: 0,
      thinkCooldownUntil: undefined,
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
