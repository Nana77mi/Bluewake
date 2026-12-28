import { createHash } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type {
  MemoryLayer,
  MemoryRecord,
  MemorySourceKind,
  MemorySpeakerAttribution,
} from '../shared/m3-schemas.js'
import { isPathWithinRoot, normalizeFsPath } from '../shared/paths.js'
import type { ActivityItem } from '../shared/schemas.js'
import { AutonomousTokenBudgetCoordinator } from './budget.js'
import type { M3Store } from './m3-storage.js'
import { compileRedactor } from './redaction.js'

/** Patterns matching transcript logs, session storage internals, generic folders, and log files. */
export const NON_PROJECT_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|[\\/])transcript\.jsonl$/i,
  /(?:^|[\\/])rollout-.*\.jsonl$/i,
  /\.system_generated(?:[\\/]|$)/i,
  /\.codex[\\/]sessions(?:[\\/]|$)/i,
  /\.gemini[\\/]antigravity[\\/]brain(?:[\\/]|$)/i,
  /(?:^|[\\/])session\.v4\.jsonl(?:\.zstd)?$/i,
  /^(?:src|logs|tmp|temp)$/i,
  /\.(?:log|logs|jsonl|ndjson|out|err|trace|tmp)$/i,
]

const TRANSCRIPT_OR_LOG_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|[\\/])transcript\.jsonl$/i,
  /(?:^|[\\/])rollout-.*\.jsonl$/i,
  /\.system_generated(?:[\\/]|$)/i,
  /\.codex[\\/]sessions(?:[\\/]|$)/i,
  /\.gemini[\\/]antigravity[\\/]brain(?:[\\/]|$)/i,
  /(?:^|[\\/])session\.v4\.jsonl(?:\.zstd)?$/i,
  /\.(?:log|logs|jsonl|ndjson|out|err|trace|tmp)$/i,
]
const SLUGIFIED_NON_PROJECT_RE = /^(?:transcript-jsonl|rollout-.*-jsonl|session-v4-jsonl)$/i
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//
const WIN_ABS_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\/
const ABS_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\|^\//
const HAN_RUN_RE = /\p{Script=Han}+/gu
const ASCII_TOKEN_RE = /[a-z0-9]+/g
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g
const SPEAKER_PREFIX_LINE_RE = /^[ \t]*(?:user|assistant|tool|system|用户|助手|工具|系统)[ \t]*[:：][ \t]*/gim
const SPEAKER_LINE_PARSE_RE = /^[ \t]*(user|assistant|tool|system|用户|助手|工具|系统)[ \t]*[:：][ \t]*(.*)$/i
const WIN_PATH_INLINE_RE = /[a-zA-Z]:[\\/](?:[^\s"'`<>|;,()[\]{}，。；：！？、“”‘’（）【】]+[\\/]?)+/g
const UNC_PATH_INLINE_RE = /\\\\[^\s"'`<>|;,()[\]{}，。；：！？、“”‘’（）【】]+/g
const POSIX_PATH_INLINE_RE = /(?<![A-Za-z0-9:/._-])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/g
const BARE_LOG_FILENAME_RE =
  /(?<![A-Za-z0-9_.-])(?:transcript\.jsonl|rollout-[A-Za-z0-9._-]+\.jsonl|session\.v4\.jsonl(?:\.zstd)?)(?![A-Za-z0-9_.-])/gi
const DANGLING_CONNECTOR_RE = /(?:^|[ \t]+)(?:中的|里的)[ \t]*/gm
const HAN_CHAR_RE = /\p{Script=Han}/u
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const JS_STACK_FRAME_SOURCE =
  '^[ \\t]*at[ \\t]+(?:async[ \\t]+)?(?:[^\\r\\n()]+\\([^\\r\\n()]*?(?::\\d+(?::\\d+)?|<anonymous>)\\)|(?:file:\\/\\/|[a-zA-Z]:[\\\\/]|\\/)[^\\s]+:\\d+(?::\\d+)?)[ \\t]*$'
const JS_STACK_FRAME_RE = new RegExp(JS_STACK_FRAME_SOURCE, 'gm')
const JS_STACK_FRAME_DETECT_RE = new RegExp(JS_STACK_FRAME_SOURCE, 'm')
const PY_TRACEBACK_HEADER_RE = /^[ \t]*Traceback \(most recent call last\):[^\r\n]*$/gm
const PY_STACK_FRAME_RE = /^[ \t]*File "[^"]+", line \d+[^\r\n]*$/gm
const RAW_ARTIFACT_DETECT_RE =
  /```|^[ \t]*(?:user|assistant|tool|system|用户|助手|工具|系统)[ \t]*[:：]|[a-zA-Z]:[\\/]|(?<![A-Za-z0-9:/._-])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*|(?<![A-Za-z0-9_.-])(?:transcript\.jsonl|rollout-[A-Za-z0-9._-]+\.jsonl|session\.v4\.jsonl(?:\.zstd)?)(?![A-Za-z0-9_.-])|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|^[ \t]*Traceback \(most recent call last\):|^[ \t]*File "[^"]+", line \d+/im

const NEGATION_INTENT_RE =
  /别改|不要改|不要再把[\s\S]*?(?:改|换)|别再把[\s\S]*?(?:改|换)|先不要把[\s\S]*?(?:改|换)|不要把[\s\S]*?(?:改|换)|别把[\s\S]*?(?:改|换)|不想(?:把[\s\S]*?)?(?:改|换)|不必(?:把[\s\S]*?)?(?:改|换)|不用(?:把[\s\S]*?)?(?:改|换)|先别(?:把[\s\S]*?)?(?:改|换)|不许(?:把[\s\S]*?)?(?:改|换)|别动|不要动|保持原样|别更正|不要更正|别重新记住|不要重新记住|don't\s+(?:want\s+to\s+)?(?:change|update|switch|rename|correct|call\s+me|remember)|do\s+not\s+(?:want\s+to\s+)?(?:change|update|switch|rename|correct|call\s+me|remember)|never\s+(?:change|update|switch|rename|correct|call\s+me|remember)|keep\s+.*\s+as\b/i
const HYPOTHETICAL_INTENT_RE =
  /如果|假如|要是|万一|会不会|要不试试|假设|说不定|(?:改成|改叫|换成|改为)[^。！]{0,20}(?:怎么样|好不好|行不行|合适吗|可以吗|怪不怪)|what\s+if|suppose|hypothetically|if\s+(?:i|we)\s+(?:change|changed|switch|switched|rename|renamed|update|updated)|would\s+it\s+be\s+.*\s+if/i
const THIRD_PARTY_QUOTE_RE =
  /(?:同事|别人|老板|他|她|朋友|客户|领导|管理员)\s*(?:让我|叫我|要我|要求我|说让我)|(?:文档|文章|笔记|消息|readme|例子|示例|原文)\s*里?\s*(?:写着?|说|是|提到)|里面写着|有人说|\b(?:someone|he|she|they|colleague|boss|friend|client|manager)\s+(?:told|asked|wants?)\s+me\b|\b(?:doc|document|readme|note|article|example|message)\s+says\b|\bquoted\b|「[^」]*(?:改叫|改成|换成|改为|更正|记住|叫我)[^」]*」|"[^"]*(?:改叫|改成|换成|改为|更正|记住|叫我|change\s+.*\s+to|call\s+me\s+.*\s+instead|switch\s+.*\s+to|rename\s+.*\s+to|update\s+.*\s+preference|remember\s+again)[^"]*"/i
const EXPLICIT_EDIT_INTENT_RE =
  /改叫|改成|换成|更正|改为|别叫.*叫|别再叫|称呼.*改|以后叫我|叫我.*别叫|记住我叫|change\s+.*\s+to|call\s+me\s+.*\s+instead|update\s+.*\s+preference|switch\s+.*\s+to|rename\s+.*\s+to|correct\s+.*\s+to/i
const EXPLICIT_TOMBSTONE_OVERRIDE_RE =
  /重新记住|恢复.*记忆|再次记住|重新记录|remember\s+again|restore\s+memory|re-?add/i

const TOMBSTONE_ASCII_STOPWORDS = new Set([
  'the', 'and', 'but', 'not', 'are', 'was', 'has', 'had', 'for', 'with', 'from', 'into',
  'will', 'your', 'this', 'that', 'use', 'uses', 'used', 'user', 'like', 'likes', 'want',
  'wants', 'again', 'remember', 'restore', 'memory', 'read', 'add', 'please', 'about',
  'buy', 'keep', 'note', 'info', 'item', 'true', 'false', 'that', 'here', 'there',
])
const TOMBSTONE_HAN_GENERIC_TOKENS = new Set([
  '偏好', '记住', '重新', '恢复', '记忆', '再次', '记录', '喜欢', '使用', '用户',
  '默认', '设置', '习惯', '请重', '新记', '我喜', '的记', '把这', '这个', '这条',
  '一下', '帮我', '请你', '住我', '欢这',
])

const CATEGORY_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['称呼', '昵称', '名字', '叫我', '改叫', '别叫', 'nickname', 'name', 'call'],
  ['语言', '中文', '英文', '英语', 'language', 'english', 'chinese'],
  ['语气', '风格', '正式', '活泼', '简洁', 'tone', 'style', 'reply'],
  ['时区', '时间', 'timezone', 'tz'],
  ['主题', '深色', '浅色', '暗色', 'theme', 'dark', 'light'],
]

const EXTERNAL_SESSION_SOURCES = new Set<MemorySourceKind>([
  'dsh_session',
  'codex_session',
  'agy_session',
])

const DISTILL_BATCH_MAX_TOKENS =
  M3_DEFAULTS.memoryDistillMaxInputTokens + M3_DEFAULTS.memoryDistillMaxOutputTokens
const MAX_UNDO_BATCHES = 5
const MAX_CONTENT_EXCERPT_CHARS = 1200
const MAX_SUMMARY_CHARS = 240
const MAX_TITLE_CHARS = 120

const speakerSegmentSchema = z.object({
  speaker: z.enum(['user', 'assistant', 'tool']),
  text: z.string(),
})

const distillLlmOutputSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1).max(160),
      summary: z.string().min(1).max(500),
      action: z.enum(['polish', 'archive']).optional(),
    }),
  ),
})

export interface Tier1MemoryCandidate {
  layer: Exclude<MemoryLayer, 'user'>
  canonicalKey: string
  title: string
  summary: string
  content: string
  projectId?: string
  aliases?: string[]
  rootPaths?: string[]
  distillTier: 'rule_v1'
  speakerAttribution: MemorySpeakerAttribution
  confidence: number
  sourceKind: MemorySourceKind
  sourceRef: string
  observedAt: string
}

export interface DistillMemoriesRequest {
  mode: 'preview' | 'apply'
  scope: 'dirty_only' | 'all_active'
  useModel: boolean
}

export interface DistillMemoriesResult {
  mode: 'preview' | 'apply'
  batchId?: string
  ruleCleanableCount: number
  modelCandidateCount: number
  skippedHashCount: number
  skippedLockedCount: number
  skippedTombstoneCount: number
  estimatedMaxTokens: number
  actualTokensUsed: number
  fallbackReason?: string
  diffs: Array<{
    memoryId: string
    beforeTitle: string
    beforeSummary: string
    afterTitle: string
    afterSummary: string
    action: 'clean' | 'archive' | 'polish'
  }>
}

export interface UndoDistillConflict {
  memoryId: string
  title: string
  reason: 'user_edited' | 'user_locked' | 'forgotten_tombstone' | 'modified_after_batch'
}

export interface UndoDistillResult {
  undone: boolean
  restoredCount: number
  skippedConflicts: UndoDistillConflict[]
}

export interface DistillLlmResult {
  text: string
  usage?: {
    totalTokens?: number
    inputTokens?: number
    outputTokens?: number
  }
}

export interface MemoryDistillCoordinatorOptions {
  m3Store: M3Store
  budgetCoordinator?: AutonomousTokenBudgetCoordinator
  getLegacyAutonomousTokens?: (date: string) => number | Promise<number>
  getGlobalCap?: () => number
  getAllowlistRoots?: () => readonly string[]
  redactor?: { redactText(s: string): string }
  callDistillLlm?: (opts: {
    prompt: string
    maxInputTokens: number
    maxOutputTokens: number
    signal?: AbortSignal
  }) => Promise<DistillLlmResult>
  now?: () => number
  formatDate?: (nowMs: number) => string
}

interface ResolvedProject {
  projectId: string
  title: string
  aliases: string[]
  rootPaths: string[]
}

interface UndoBatchSnapshotItem {
  memoryId: string
  beforeRecord: MemoryRecord
  expectedUpdatedAt: string
  expectedTitle: string
  expectedSummary: string
  expectedStatus: MemoryRecord['status']
  expectedLayer: MemoryLayer
  expectedProjectId?: string
  expectedUserLocked: boolean
  expectedHash: string
}

interface UndoBatchRecord {
  batchId: string
  items: UndoBatchSnapshotItem[]
}

function getPathPlatform(rawPath: string): NodeJS.Platform {
  return WIN_ABS_PATH_RE.test(rawPath) ? 'win32' : 'linux'
}

function pathBasename(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const impl = getPathPlatform(cleaned) === 'win32' ? path.win32 : path.posix
  return impl.basename(cleaned)
}

function slugify(raw: string): string {
  const lowered = raw.trim().toLowerCase()
  const cleaned = lowered
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/[^a-z0-9\p{Script=Han}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || 'item'
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 3) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - 3)}...`
}

function isMeaningfulText(text: string): boolean {
  const stripped = text.replace(/[\s.,;:!?'"`~@#$%^&*()\-_=+[\]{}\\|/<>，。；：！？、“”‘’（）【】]/g, '')
  return stripped.length >= 3
}

function tokenizeForMatching(text: string): Set<string> {
  const tokens = new Set<string>()
  const lower = text.toLowerCase()
  for (const match of lower.matchAll(ASCII_TOKEN_RE)) {
    tokens.add(match[0])
  }
  for (const match of lower.matchAll(HAN_RUN_RE)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.add(run)
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2))
      }
    }
  }
  return tokens
}

function computeMemoryContentHash(record: Pick<MemoryRecord, 'title' | 'summary' | 'content'>): string {
  return computeNormalizedContentHash(`${record.title}\n${record.summary}\n${record.content}`)
}

function mapSourceIdToKind(sourceId: string): MemorySourceKind {
  switch (sourceId) {
    case 'dsh':
      return 'dsh_session'
    case 'codex':
      return 'codex_session'
    case 'agy':
      return 'agy_session'
    case 'github':
      return 'github'
    case 'companion':
      return 'companion_chat'
    default:
      return 'user_edit'
  }
}

/** Return true when `raw` names a transcript/log path, session store directory, or generic folder. */
export function isNonProjectPathOrLabel(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  const base = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? trimmed
  if (SLUGIFIED_NON_PROJECT_RE.test(base)) {
    return true
  }
  return NON_PROJECT_PATH_PATTERNS.some((re) => re.test(trimmed) || re.test(base))
}

/** Compute SHA-256 hex digest of whitespace- and case-normalized text. */
export function computeNormalizedContentHash(text: string): string {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ')
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

/** Remove speaker prefixes, fenced code blocks, absolute paths, UUIDs, and stack traces. */
export function stripRawArtifacts(text: string): string {
  if (!text) return ''
  return text
    .replace(FENCED_CODE_BLOCK_RE, ' ')
    .replace(PY_TRACEBACK_HEADER_RE, '')
    .replace(PY_STACK_FRAME_RE, '')
    .replace(JS_STACK_FRAME_RE, '')
    .replace(SPEAKER_PREFIX_LINE_RE, '')
    .replace(WIN_PATH_INLINE_RE, ' ')
    .replace(UNC_PATH_INLINE_RE, ' ')
    .replace(POSIX_PATH_INLINE_RE, ' ')
    .replace(BARE_LOG_FILENAME_RE, ' ')
    .replace(UUID_RE, ' ')
    .replace(DANGLING_CONNECTOR_RE, (match, offset: number, src: string) => {
      const prev = offset > 0 ? src[offset - 1]! : ''
      const next = offset + match.length < src.length ? src[offset + match.length]! : ''
      if (!prev || prev === '\n' || prev === '\r' || !next || next === '\n' || next === '\r') {
        return ''
      }
      if (HAN_CHAR_RE.test(prev) && HAN_CHAR_RE.test(next)) return ''
      if (/[.,;!?，。；：！？]/.test(next)) return ''
      return ' '
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+([.,;!?，。；：！？])/g, '$1')
    .replace(/\r?\n[ \t]*\r?\n+/g, '\n')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[.,;:!?]+$/.test(line))
    .join('\n')
    .trim()
}

function isTranscriptOrSessionLogPath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  const base = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? trimmed
  if (SLUGIFIED_NON_PROJECT_RE.test(base)) {
    return true
  }
  return TRANSCRIPT_OR_LOG_PATH_PATTERNS.some((re) => re.test(trimmed) || re.test(base))
}

function hasRawArtifacts(text: string): boolean {
  return RAW_ARTIFACT_DETECT_RE.test(text) || JS_STACK_FRAME_DETECT_RE.test(text)
}

function hasNonProjectCanonicalKey(canonicalKey: string): boolean {
  const colonIdx = canonicalKey.indexOf(':')
  const afterPrefix = colonIdx >= 0 ? canonicalKey.slice(colonIdx + 1) : canonicalKey
  if (isNonProjectPathOrLabel(afterPrefix)) {
    return true
  }
  if (!WIN_ABS_PATH_RE.test(afterPrefix)) {
    const subIdx = afterPrefix.indexOf(':')
    if (subIdx >= 0 && isNonProjectPathOrLabel(afterPrefix.slice(0, subIdx))) {
      return true
    }
  }
  return false
}

function normalizeUtteranceForGuard(raw: string): string {
  return raw
    .trim()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
}

function parseLegacySpeakerLines(
  item: ActivityItem,
): {
  userUtterances: string[]
  otherAiReplies: string[]
  toolLogs: string[]
  observedTexts: string[]
} {
  const userUtterances: string[] = []
  const otherAiReplies: string[] = []
  const toolLogs: string[] = []
  const observedTexts: string[] = []

  const sources: string[] = []
  if (item.rawExcerpt?.trim()) sources.push(item.rawExcerpt)
  if (item.summary?.trim() && (!item.rawExcerpt || !item.rawExcerpt.includes(item.summary.trim()))) {
    sources.push(item.summary)
  }

  for (const block of sources) {
    let currentSpeaker: 'user' | 'assistant' | 'tool' | null = null
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue
      const match = SPEAKER_LINE_PARSE_RE.exec(line)
      if (match) {
        const tag = match[1]!.toLowerCase()
        const body = match[2]!.trim()
        if (tag === 'user' || tag === '用户') {
          currentSpeaker = 'user'
          if (body) userUtterances.push(body)
        } else if (tag === 'assistant' || tag === '助手') {
          currentSpeaker = 'assistant'
          if (body) otherAiReplies.push(body)
        } else {
          currentSpeaker = 'tool'
          if (body) toolLogs.push(body)
        }
        continue
      }
      if (currentSpeaker === 'user') {
        userUtterances.push(line)
      } else if (currentSpeaker === 'assistant') {
        otherAiReplies.push(line)
      } else if (currentSpeaker === 'tool') {
        toolLogs.push(line)
      } else {
        observedTexts.push(line)
      }
    }
  }

  return { userUtterances, otherAiReplies, toolLogs, observedTexts }
}

function extractSpeakerBuckets(item: ActivityItem): {
  userUtterances: string[]
  otherAiReplies: string[]
  toolLogs: string[]
  observedTexts: string[]
} {
  const rawSegments = item.metadata?.speakerSegments
  if (Array.isArray(rawSegments) && rawSegments.length > 0) {
    const userUtterances: string[] = []
    const otherAiReplies: string[] = []
    const toolLogs: string[] = []
    let parsedAny = false
    for (const entry of rawSegments) {
      const parsed = speakerSegmentSchema.safeParse(entry)
      if (!parsed.success) continue
      parsedAny = true
      const text = parsed.data.text.trim()
      if (!text) continue
      if (parsed.data.speaker === 'user') {
        userUtterances.push(text)
      } else if (parsed.data.speaker === 'assistant') {
        otherAiReplies.push(text)
      } else {
        toolLogs.push(text)
      }
    }
    if (parsedAny) {
      return { userUtterances, otherAiReplies, toolLogs, observedTexts: [] }
    }
  }
  return parseLegacySpeakerLines(item)
}

function resolveProjectFromPath(rawPath: string): ResolvedProject | null {
  if (!rawPath.trim() || !ABS_PATH_RE.test(rawPath.trim())) return null
  if (isNonProjectPathOrLabel(rawPath)) return null
  const base = pathBasename(rawPath)
  if (!base || isNonProjectPathOrLabel(base)) return null
  const plat = getPathPlatform(rawPath)
  const normalized = normalizeFsPath(rawPath, plat)
  return {
    projectId: slugify(base),
    title: base,
    aliases: [base],
    rootPaths: normalized ? [normalized] : [],
  }
}

function resolveProjectForTier1(
  item: ActivityItem,
  cleanedContextText: string,
  ctx: {
    allowlistRoots: readonly string[]
    existingProjects: readonly MemoryRecord[]
  },
): ResolvedProject | null {
  const meta = item.metadata ?? {}
  const isTranscriptLog = meta.isTranscriptLogPath === true
  const rawWorkspacePath = typeof meta.workspacePath === 'string' ? meta.workspacePath.trim() : ''
  const rawCwd = typeof meta.cwd === 'string' ? meta.cwd.trim() : ''
  const rawProject = item.project?.trim() ?? ''
  const rawUrlOrPath =
    item.urlOrPath && !URL_SCHEME_RE.test(item.urlOrPath) ? item.urlOrPath.trim() : ''

  const candidatePaths: string[] = []
  const pushValidPath = (p: string, skipIfTranscriptFlag: boolean) => {
    if (!p || !ABS_PATH_RE.test(p)) return
    if (skipIfTranscriptFlag && isTranscriptLog) return
    if (isTranscriptOrSessionLogPath(p)) return
    candidatePaths.push(p)
  }
  pushValidPath(rawWorkspacePath, false)
  pushValidPath(rawCwd, false)
  pushValidPath(rawProject, false)
  pushValidPath(rawUrlOrPath, true)

  // Step 1: allowlistRoots
  for (const cand of candidatePaths) {
    for (const root of ctx.allowlistRoots) {
      const trimmedRoot = root.trim()
      if (!trimmedRoot) continue
      const plat: NodeJS.Platform =
        WIN_ABS_PATH_RE.test(cand) || WIN_ABS_PATH_RE.test(trimmedRoot) ? 'win32' : 'linux'
      if (isPathWithinRoot(cand, trimmedRoot, plat)) {
        const resolved = resolveProjectFromPath(trimmedRoot)
        if (resolved) return resolved
      }
    }
  }

  // Step 2: workspacePath (or non-log cwd)
  for (const wsCandidate of [rawWorkspacePath, rawCwd]) {
    if (!wsCandidate) continue
    const resolved = resolveProjectFromPath(wsCandidate)
    if (resolved) return resolved
  }

  // Step 3: existing project aliases / rootPaths / title mentions
  const activeProjects = ctx.existingProjects.filter(
    (rec) => rec.layer === 'project' && rec.status === 'active',
  )
  const lowerProjectLabel =
    rawProject && !ABS_PATH_RE.test(rawProject) && !isNonProjectPathOrLabel(rawProject)
      ? rawProject.toLowerCase()
      : ''
  const lowerText = cleanedContextText.toLowerCase()

  for (const proj of activeProjects) {
    const projectId = proj.projectId || slugify(proj.title)
    const aliases = proj.aliases ?? []
    const rootPaths = proj.rootPaths ?? []

    if (lowerProjectLabel) {
      if (
        projectId.toLowerCase() === lowerProjectLabel ||
        proj.title.toLowerCase() === lowerProjectLabel ||
        aliases.some((a) => a.toLowerCase() === lowerProjectLabel)
      ) {
        return { projectId, title: proj.title, aliases: [...aliases], rootPaths: [...rootPaths] }
      }
    }

    for (const cand of candidatePaths) {
      for (const root of rootPaths) {
        const plat: NodeJS.Platform =
          WIN_ABS_PATH_RE.test(cand) || WIN_ABS_PATH_RE.test(root) ? 'win32' : 'linux'
        if (isPathWithinRoot(cand, root, plat)) {
          return { projectId, title: proj.title, aliases: [...aliases], rootPaths: [...rootPaths] }
        }
      }
    }

    const matchTerms = [proj.title, ...aliases].filter((t) => t.trim().length >= 3)
    if (matchTerms.some((term) => lowerText.includes(term.toLowerCase()))) {
      return { projectId, title: proj.title, aliases: [...aliases], rootPaths: [...rootPaths] }
    }
  }

  // Step 4: fallback to episodic (caller handles null if content is noise)
  return null
}

/**
 * Deterministic Tier 1 activity classifier and cleaner.
 * Never emits `layer: 'user'`, isolates speaker attribution, strips raw artifacts from `summary`,
 * and preserves a redacted excerpt in `content`.
 */
export function classifyActivityForTier1(
  item: ActivityItem,
  ctx: {
    allowlistRoots: readonly string[]
    existingProjects: readonly MemoryRecord[]
    redactor: { redactText(s: string): string }
  },
): Tier1MemoryCandidate | null {
  const buckets = extractSpeakerBuckets(item)
  const cleanText = (raw: string) => stripRawArtifacts(ctx.redactor.redactText(raw))

  const cleanUser = buckets.userUtterances.map(cleanText).filter(isMeaningfulText)
  const cleanObserved = buckets.observedTexts.map(cleanText).filter(isMeaningfulText)
  const cleanAssistant = buckets.otherAiReplies.map(cleanText).filter(isMeaningfulText)

  let chosenSummary = ''
  let speakerAttribution: MemorySpeakerAttribution = 'observed_work'
  if (cleanUser.length > 0) {
    chosenSummary = cleanUser[cleanUser.length - 1]!
    speakerAttribution = 'user_explicit'
  } else if (cleanObserved.length > 0) {
    chosenSummary = cleanObserved[cleanObserved.length - 1]!
    speakerAttribution = 'observed_work'
  } else if (cleanAssistant.length > 0) {
    chosenSummary = cleanAssistant[cleanAssistant.length - 1]!
    speakerAttribution = 'assistant_inference'
  } else {
    return null
  }

  const summary = truncateText(chosenSummary.replace(/\s+/g, ' ').trim(), MAX_SUMMARY_CHARS)
  if (!isMeaningfulText(summary)) {
    return null
  }

  const rawTitleCleaned = stripRawArtifacts(ctx.redactor.redactText(item.title ?? ''))
  const contextText = `${rawTitleCleaned} ${summary}`
  const resolvedProject = resolveProjectForTier1(item, contextText, ctx)

  const title =
    rawTitleCleaned && !isNonProjectPathOrLabel(rawTitleCleaned)
      ? truncateText(rawTitleCleaned.replace(/\s+/g, ' ').trim(), MAX_TITLE_CHARS)
      : resolvedProject
        ? resolvedProject.title
        : truncateText(summary, 60)

  const rawExcerptSource = item.rawExcerpt?.trim() || item.summary?.trim() || summary
  const content = truncateText(ctx.redactor.redactText(rawExcerptSource), MAX_CONTENT_EXCERPT_CHARS)

  const layer: Exclude<MemoryLayer, 'user'> = resolvedProject ? 'project' : 'episodic'
  const confidence =
    speakerAttribution === 'assistant_inference'
      ? 0.45
      : speakerAttribution === 'user_explicit'
        ? resolvedProject
          ? 0.75
          : 0.6
        : resolvedProject
          ? 0.6
          : 0.5

  const canonicalKey = resolvedProject
    ? `project:${resolvedProject.projectId}:${slugify(title)}`
    : `episodic:${slugify(title)}`

  return {
    layer,
    canonicalKey,
    title,
    summary,
    content,
    ...(resolvedProject
      ? {
          projectId: resolvedProject.projectId,
          ...(resolvedProject.aliases.length > 0 ? { aliases: resolvedProject.aliases } : {}),
          ...(resolvedProject.rootPaths.length > 0 ? { rootPaths: resolvedProject.rootPaths } : {}),
        }
      : {}),
    distillTier: 'rule_v1',
    speakerAttribution,
    confidence,
    sourceKind: mapSourceIdToKind(item.sourceId),
    sourceRef: item.sourceRef,
    observedAt: item.timestamp,
  }
}

function projectLockedCandidates(
  candidates: readonly MemoryRecord[],
): Array<{ id: string; title: string; summary: string }> {
  return candidates.map((c) => ({ id: c.id, title: c.title, summary: c.summary }))
}

function isDisallowedUtterance(utterance: string): boolean {
  return (
    NEGATION_INTENT_RE.test(utterance) ||
    HYPOTHETICAL_INTENT_RE.test(utterance) ||
    THIRD_PARTY_QUOTE_RE.test(utterance)
  )
}

function scoreLockedCandidateMatch(candidate: MemoryRecord, utterance: string): number {
  const lowerUtterance = utterance.toLowerCase()
  const utteranceTokens = tokenizeForMatching(utterance)
  const candidateText = [
    candidate.title,
    candidate.summary,
    candidate.category ?? '',
    ...(candidate.aliases ?? []),
  ].join(' ')
  const lowerCandidate = candidateText.toLowerCase()
  const candidateTokens = tokenizeForMatching(candidateText)

  let score = 0
  if (candidate.title.trim().length >= 2 && lowerUtterance.includes(candidate.title.toLowerCase())) {
    score += 4
  }
  if (candidate.category && candidate.category.trim().length >= 2 && lowerUtterance.includes(candidate.category.toLowerCase())) {
    score += 2
  }
  for (const tok of utteranceTokens) {
    if (tok.length >= 2 && candidateTokens.has(tok)) {
      score += 1
    }
  }
  for (const group of CATEGORY_SYNONYM_GROUPS) {
    const utteranceHit = group.some((term) => lowerUtterance.includes(term))
    const candidateHit = group.some((term) => lowerCandidate.includes(term))
    if (utteranceHit && candidateHit) {
      score += 2
    }
  }
  return score
}

/**
 * Host-side trust boundary verifying that a locked memory edit comes from an explicit,
 * non-negated, non-hypothetical, non-quoted user turn matching a single locked record.
 * Never accepts model-supplied override flags.
 */
export function verifyNaturalLanguageLockedEdit(opts: {
  latestUserUtterance?: string
  turnOrigin: 'user' | 'system'
  lockedCandidates: readonly MemoryRecord[]
  targetId?: string
  targetLayer?: MemoryLayer
  targetCategory?: string
}):
  | { allowed: true; target: MemoryRecord }
  | {
      allowed: false
      reason: 'not_user_turn' | 'no_explicit_edit_intent' | 'ambiguous_locked_target'
      lockedCandidates: Array<{ id: string; title: string; summary: string }>
    } {
  if (opts.turnOrigin !== 'user') {
    return {
      allowed: false,
      reason: 'not_user_turn',
      lockedCandidates: projectLockedCandidates(opts.lockedCandidates),
    }
  }

  const utterance = normalizeUtteranceForGuard(opts.latestUserUtterance ?? '')
  if (!utterance || isDisallowedUtterance(utterance) || !EXPLICIT_EDIT_INTENT_RE.test(utterance)) {
    return {
      allowed: false,
      reason: 'no_explicit_edit_intent',
      lockedCandidates: projectLockedCandidates(opts.lockedCandidates),
    }
  }

  let pool = opts.lockedCandidates
  if (opts.targetLayer) {
    pool = pool.filter((c) => c.layer === opts.targetLayer)
  }
  if (opts.targetCategory) {
    const cat = opts.targetCategory.toLowerCase()
    pool = pool.filter((c) => (c.category ?? '').toLowerCase() === cat)
  }
  if (pool.length === 0) {
    return {
      allowed: false,
      reason: 'ambiguous_locked_target',
      lockedCandidates: projectLockedCandidates(opts.lockedCandidates),
    }
  }

  const scored = pool
    .map((candidate) => ({
      candidate,
      score: scoreLockedCandidateMatch(candidate, utterance),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)

  if (scored.length === 0) {
    return {
      allowed: false,
      reason: 'ambiguous_locked_target',
      lockedCandidates: projectLockedCandidates(pool),
    }
  }

  if (scored.length === 1) {
    const match = scored[0]!.candidate
    if (opts.targetId && opts.targetId !== match.id) {
      return {
        allowed: false,
        reason: 'ambiguous_locked_target',
        lockedCandidates: projectLockedCandidates(pool),
      }
    }
    return { allowed: true, target: match }
  }

  const matchingIds = new Set(scored.map((s) => s.candidate.id))
  const orderedMatches = pool.filter((c) => matchingIds.has(c.id))

  const best = scored[0]!
  const second = scored[1]!
  if (best.score >= second.score + 2) {
    if (opts.targetId && opts.targetId !== best.candidate.id) {
      return {
        allowed: false,
        reason: 'ambiguous_locked_target',
        lockedCandidates: projectLockedCandidates(orderedMatches),
      }
    }
    return { allowed: true, target: best.candidate }
  }

  return {
    allowed: false,
    reason: 'ambiguous_locked_target',
    lockedCandidates: projectLockedCandidates(orderedMatches),
  }
}

/**
 * Detect when a `companion_chat` write creates a new shadow record during an ambiguous
 * natural-language edit turn targeting multiple similarly-scoped locked memories.
 */
export function detectAmbiguousLockedShadowWrite(opts: {
  latestUserUtterance?: string
  turnOrigin: 'user' | 'system'
  lockedCandidates: readonly MemoryRecord[]
  incomingTitle: string
  incomingSummary: string
  targetLayer?: MemoryLayer
  targetCategory?: string
}):
  | { ambiguous: false }
  | { ambiguous: true; lockedCandidates: Array<{ id: string; title: string; summary: string }> } {
  if (opts.turnOrigin !== 'user') return { ambiguous: false }
  const utterance = normalizeUtteranceForGuard(opts.latestUserUtterance ?? '')
  if (!utterance || isDisallowedUtterance(utterance) || !EXPLICIT_EDIT_INTENT_RE.test(utterance)) {
    return { ambiguous: false }
  }

  let pool = opts.lockedCandidates
  if (opts.targetLayer) {
    pool = pool.filter((c) => c.layer === opts.targetLayer)
  }
  if (opts.targetCategory) {
    const cat = opts.targetCategory.toLowerCase()
    pool = pool.filter((c) => (c.category ?? '').toLowerCase() === cat)
  }
  if (pool.length < 2) return { ambiguous: false }

  const incomingText = `${opts.incomingTitle} ${opts.incomingSummary}`
  const scored = pool
    .map((candidate) => ({
      candidate,
      utteranceScore: scoreLockedCandidateMatch(candidate, utterance),
      incomingScore: scoreLockedCandidateMatch(candidate, incomingText),
    }))
    .filter((entry) => entry.utteranceScore >= 2 && entry.incomingScore >= 2)
    .sort((a, b) => b.utteranceScore - a.utteranceScore)

  if (scored.length < 2) return { ambiguous: false }
  const best = scored[0]!
  const second = scored[1]!
  if (best.utteranceScore >= second.utteranceScore + 2) {
    return { ambiguous: false }
  }

  return {
    ambiguous: true,
    lockedCandidates: projectLockedCandidates(scored.map((s) => s.candidate)),
  }
}

function isMeaningfulTombstoneToken(tok: string): boolean {
  if (/^[a-z0-9]+$/i.test(tok)) {
    return tok.length >= 3 && !TOMBSTONE_ASCII_STOPWORDS.has(tok.toLowerCase())
  }
  return tok.length >= 2 && !TOMBSTONE_HAN_GENERIC_TOKENS.has(tok)
}

/** Strictly verify that a user explicitly asked to restore/re-remember a tombstoned memory. */
export function verifyNaturalLanguageTombstoneOverride(opts: {
  latestUserUtterance?: string
  turnOrigin: 'user' | 'system'
  title: string
  summary: string
}): boolean {
  if (opts.turnOrigin !== 'user') return false
  const utterance = normalizeUtteranceForGuard(opts.latestUserUtterance ?? '')
  if (!utterance || isDisallowedUtterance(utterance)) return false
  if (!EXPLICIT_TOMBSTONE_OVERRIDE_RE.test(utterance)) return false

  const lowerUtterance = utterance.toLowerCase()
  const trimmedTitle = opts.title.trim()
  if (trimmedTitle.length >= 2 && lowerUtterance.includes(trimmedTitle.toLowerCase())) {
    return true
  }
  const utteranceTokens = tokenizeForMatching(utterance)
  const targetTokens = tokenizeForMatching(`${opts.title} ${opts.summary}`)
  let meaningfulOverlap = 0
  for (const tok of utteranceTokens) {
    if (isMeaningfulTombstoneToken(tok) && targetTokens.has(tok)) {
      meaningfulOverlap += 1
      if (meaningfulOverlap >= 2) {
        return true
      }
    }
  }
  return false
}

function isExternalAiOnlyRecord(rec: MemoryRecord): boolean {
  if (rec.layer !== 'user' || rec.provenance.length === 0) return false
  return rec.provenance.every(
    (p) => EXTERNAL_SESSION_SOURCES.has(p.sourceKind) && !p.userConfirmed,
  )
}

function isDirtyProjectRecord(rec: MemoryRecord): boolean {
  if (rec.layer !== 'project') return false
  return (
    (rec.projectId !== undefined && isNonProjectPathOrLabel(rec.projectId)) ||
    isNonProjectPathOrLabel(rec.title) ||
    hasNonProjectCanonicalKey(rec.canonicalKey)
  )
}

function isDirtyRecord(rec: MemoryRecord): boolean {
  return (
    isDirtyProjectRecord(rec) ||
    isExternalAiOnlyRecord(rec) ||
    hasRawArtifacts(rec.title) ||
    hasRawArtifacts(rec.summary)
  )
}

function planTier1Remediation(
  rec: MemoryRecord,
  allowlistRoots: readonly string[],
  redactor: { redactText(s: string): string },
): {
  action: 'clean' | 'archive' | 'none'
  afterCanonicalKey: string
  afterTitle: string
  afterSummary: string
  afterContent: string
  afterLayer: MemoryLayer
  afterProjectId?: string
  afterSpeakerAttribution?: MemorySpeakerAttribution
} {
  const dirtyProject = isDirtyProjectRecord(rec)
  const externalAi = isExternalAiOnlyRecord(rec)
  const dirtyArtifacts = hasRawArtifacts(rec.title) || hasRawArtifacts(rec.summary)

  if (!dirtyProject && !externalAi && !dirtyArtifacts) {
    return {
      action: 'none',
      afterCanonicalKey: rec.canonicalKey,
      afterTitle: rec.title,
      afterSummary: rec.summary,
      afterContent: rec.content,
      afterLayer: rec.layer,
      afterProjectId: rec.projectId,
      afterSpeakerAttribution: rec.speakerAttribution,
    }
  }

  const cleanedSummary = truncateText(
    stripRawArtifacts(redactor.redactText(rec.summary)).replace(/\s+/g, ' ').trim(),
    MAX_SUMMARY_CHARS,
  )
  const cleanedContent = truncateText(
    redactor.redactText(rec.content || rec.summary),
    MAX_CONTENT_EXCERPT_CHARS,
  )
  const cleanedTitleBase = stripRawArtifacts(redactor.redactText(rec.title))
    .replace(/\s+/g, ' ')
    .trim()

  if (dirtyProject) {
    let recovered: ResolvedProject | null = null
    for (const rootPath of rec.rootPaths ?? []) {
      if (isTranscriptOrSessionLogPath(rootPath)) continue
      for (const allowed of allowlistRoots) {
        const plat: NodeJS.Platform =
          WIN_ABS_PATH_RE.test(rootPath) || WIN_ABS_PATH_RE.test(allowed) ? 'win32' : 'linux'
        if (isPathWithinRoot(rootPath, allowed, plat)) {
          recovered = resolveProjectFromPath(allowed)
          if (recovered) break
        }
      }
      if (recovered) break
    }
    if (!recovered) {
      const archivedTitle =
        cleanedTitleBase && !isNonProjectPathOrLabel(cleanedTitleBase)
          ? truncateText(cleanedTitleBase, MAX_TITLE_CHARS)
          : cleanedSummary
            ? truncateText(cleanedSummary, 60)
            : 'Archived session note'
      return {
        action: 'archive',
        afterCanonicalKey: rec.canonicalKey,
        afterTitle: archivedTitle,
        afterSummary: cleanedSummary || archivedTitle,
        afterContent: cleanedContent,
        afterLayer: rec.layer,
        afterProjectId: undefined,
        afterSpeakerAttribution: rec.speakerAttribution,
      }
    }
    return {
      action: 'clean',
      afterCanonicalKey: `project:${recovered.projectId}`,
      afterTitle:
        cleanedTitleBase && !isNonProjectPathOrLabel(cleanedTitleBase)
          ? truncateText(cleanedTitleBase, MAX_TITLE_CHARS)
          : recovered.title,
      afterSummary: cleanedSummary || recovered.title,
      afterContent: cleanedContent,
      afterLayer: 'project',
      afterProjectId: recovered.projectId,
      afterSpeakerAttribution: rec.speakerAttribution,
    }
  }

  if (!isMeaningfulText(cleanedSummary)) {
    return {
      action: 'archive',
      afterCanonicalKey: rec.canonicalKey,
      afterTitle:
        cleanedTitleBase && !isNonProjectPathOrLabel(cleanedTitleBase)
          ? truncateText(cleanedTitleBase, MAX_TITLE_CHARS)
          : 'Archived note',
      afterSummary: cleanedSummary || 'Archived empty note',
      afterContent: cleanedContent,
      afterLayer: externalAi ? 'episodic' : rec.layer,
      afterProjectId: rec.projectId,
      afterSpeakerAttribution: externalAi ? 'assistant_inference' : rec.speakerAttribution,
    }
  }

  return {
    action: 'clean',
    afterCanonicalKey: rec.canonicalKey,
    afterTitle:
      cleanedTitleBase && !isNonProjectPathOrLabel(cleanedTitleBase)
        ? truncateText(cleanedTitleBase, MAX_TITLE_CHARS)
        : truncateText(cleanedSummary, 60),
    afterSummary: cleanedSummary,
    afterContent: cleanedContent,
    afterLayer: externalAi ? 'episodic' : rec.layer,
    afterProjectId: rec.projectId,
    afterSpeakerAttribution: externalAi ? 'assistant_inference' : rec.speakerAttribution,
  }
}

/**
 * One-shot idempotent remediation of legacy dirty memories guarded by `memoryGovernanceVersion: 2`.
 * Never mutates `userLocked: true` or `tombstone: true` / `forgotten` records.
 */
export async function remediateLegacyDirtyMemories(
  m3Store: M3Store,
  opts: {
    allowlistRoots: readonly string[]
    redactor: { redactText(s: string): string }
    nowIso: string
  },
): Promise<{
  ran: boolean
  cleanedCount: number
  archivedCount: number
  skippedLockedCount: number
  skippedTombstoneCount: number
}> {
  if (m3Store.getCompanionMeta().memoryGovernanceVersion >= 2) {
    return {
      ran: false,
      cleanedCount: 0,
      archivedCount: 0,
      skippedLockedCount: 0,
      skippedTombstoneCount: 0,
    }
  }

  let cleanedCount = 0
  let archivedCount = 0
  let skippedLockedCount = 0
  let skippedTombstoneCount = 0

  for (const rec of m3Store.table('memories').list()) {
    if (rec.status === 'forgotten' || rec.tombstone === true) {
      skippedTombstoneCount += 1
      continue
    }
    if (rec.userLocked === true) {
      skippedLockedCount += 1
      continue
    }
    if (rec.status !== 'active') continue

    const plan = planTier1Remediation(rec, opts.allowlistRoots, opts.redactor)
    if (plan.action === 'none') continue

    const next: MemoryRecord = {
      ...rec,
      layer: plan.afterLayer,
      canonicalKey: plan.afterCanonicalKey,
      status: plan.action === 'archive' ? 'archived' : rec.status,
      title: plan.afterTitle,
      summary: plan.afterSummary,
      content: plan.afterContent,
      distillTier: 'rule_v1',
      ...(plan.afterSpeakerAttribution !== undefined
        ? { speakerAttribution: plan.afterSpeakerAttribution }
        : {}),
      updatedAt: opts.nowIso,
    }
    if (plan.afterProjectId !== undefined) {
      next.projectId = plan.afterProjectId
    } else {
      delete next.projectId
    }

    await m3Store.table('memories').put(rec.id, next)
    if (plan.action === 'archive') {
      archivedCount += 1
    } else {
      cleanedCount += 1
    }
  }

  await m3Store.updateCompanionMeta((cur) => ({
    ...cur,
    memoryGovernanceVersion: 2,
  }))

  return {
    ran: true,
    cleanedCount,
    archivedCount,
    skippedLockedCount,
    skippedTombstoneCount,
  }
}

function parseDistillLlmJson(rawText: string): z.infer<typeof distillLlmOutputSchema> | null {
  let trimmed = rawText.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenced) {
    trimmed = fenced[1]!.trim()
  }
  try {
    const json = JSON.parse(trimmed)
    const parsed = distillLlmOutputSchema.safeParse(json)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function resolveReportedTokens(usage: DistillLlmResult['usage']): number | undefined {
  if (!usage) return undefined
  if (usage.totalTokens !== undefined && Number.isFinite(usage.totalTokens) && usage.totalTokens > 0) {
    return Math.round(usage.totalTokens)
  }
  const input = usage.inputTokens !== undefined && Number.isFinite(usage.inputTokens) && usage.inputTokens > 0 ? usage.inputTokens : 0
  const output = usage.outputTokens !== undefined && Number.isFinite(usage.outputTokens) && usage.outputTokens > 0 ? usage.outputTokens : 0
  return input + output > 0 ? Math.round(input + output) : undefined
}

/** Conservatively estimate prompt tokens counting CJK/non-ASCII chars heavier than ASCII. */
function estimatePromptTokens(text: string): number {
  let total = 0
  for (const ch of text) {
    total += (ch.codePointAt(0) ?? 0) > 0x7f ? 1.5 : 0.3
  }
  return Math.ceil(total)
}

function truncateCodePoints(text: string, maxCodePoints: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxCodePoints) return text
  return chars.slice(0, Math.max(0, maxCodePoints)).join('')
}

/** Build a valid JSON distillation prompt strictly bounded by `maxInputTokens` without mid-JSON slicing. */
export function buildDistillPrompt(items: readonly MemoryRecord[], maxInputTokens: number): string {
  const header =
    'Clean and concisely summarize each memory item as JSON {"items":[{"id","title","summary","action":"polish"|"archive"}]}. Do not invent preferences or output markdown.\n'
  const budget = Math.max(1, maxInputTokens)
  const accepted: Array<{ id: string; layer: MemoryLayer; title: string; summary: string }> = []

  for (const rec of items) {
    const candidate = {
      id: rec.id,
      layer: rec.layer,
      title: truncateCodePoints(rec.title, MAX_TITLE_CHARS),
      summary: truncateCodePoints(rec.summary, MAX_SUMMARY_CHARS),
    }
    if (estimatePromptTokens(`${header}${JSON.stringify([...accepted, candidate])}`) <= budget) {
      accepted.push(candidate)
      continue
    }
    if (accepted.length === 0) {
      // Binary-search the largest valid summary/title slice that keeps the serialized JSON within budget.
      let boundedSummary = candidate.summary
      let lo = 0
      let hi = Array.from(boundedSummary).length
      let bestSummary = ''
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const attempt = { ...candidate, summary: truncateCodePoints(boundedSummary, mid) }
        if (estimatePromptTokens(`${header}${JSON.stringify([attempt])}`) <= budget) {
          bestSummary = attempt.summary
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      candidate.summary = bestSummary
      if (
        (candidate.title.length > 0 || candidate.summary.length > 0) &&
        estimatePromptTokens(`${header}${JSON.stringify([candidate])}`) <= budget
      ) {
        accepted.push(candidate)
      } else {
        let loTitle = 1
        let hiTitle = Array.from(candidate.title).length
        let bestTitle = ''
        while (loTitle <= hiTitle) {
          const mid = (loTitle + hiTitle) >> 1
          const attempt = { ...candidate, title: truncateCodePoints(candidate.title, mid), summary: '' }
          if (estimatePromptTokens(`${header}${JSON.stringify([attempt])}`) <= budget) {
            bestTitle = attempt.title
            loTitle = mid + 1
          } else {
            hiTitle = mid - 1
          }
        }
        if (bestTitle.length > 0) {
          const minimal = { ...candidate, title: bestTitle, summary: '' }
          if (estimatePromptTokens(`${header}${JSON.stringify([minimal])}`) <= budget) {
            accepted.push(minimal)
          }
        }
      }
    }
    break
  }

  return `${header}${JSON.stringify(accepted)}`
}

function estimateFallbackTokens(prompt: string, responseText: string): number {
  return Math.min(
    DISTILL_BATCH_MAX_TOKENS,
    Math.max(1, Math.ceil((prompt.length + responseText.length) / 4)),
  )
}

function hasNewUserEditProvenance(before: MemoryRecord, live: MemoryRecord): boolean {
  const prevKeys = new Set(
    before.provenance
      .filter((p) => p.sourceKind === 'user_edit')
      .map((p) => `${p.sourceRef}::${p.observedAt}`),
  )
  return live.provenance.some(
    (p) => p.sourceKind === 'user_edit' && !prevKeys.has(`${p.sourceRef}::${p.observedAt}`),
  )
}

/**
 * Coordinates Tier 1 rule cleaning, Tier 3 bounded LLM distillation with atomic budget reservation,
 * SHA-256 idempotency, and conflict-safe batch undo (last 5 batches).
 */
export class MemoryDistillCoordinator {
  private readonly m3Store: M3Store
  private readonly budgetCoordinator: AutonomousTokenBudgetCoordinator
  private readonly getGlobalCap?: () => number
  private readonly getAllowlistRoots: () => readonly string[]
  private readonly redactor: { redactText(s: string): string }
  private readonly callDistillLlm?: MemoryDistillCoordinatorOptions['callDistillLlm']
  private readonly now: () => number
  private readonly formatDate: (nowMs: number) => string
  private readonly batches: UndoBatchRecord[] = []

  constructor(opts: MemoryDistillCoordinatorOptions) {
    this.m3Store = opts.m3Store
    this.budgetCoordinator =
      opts.budgetCoordinator ??
      new AutonomousTokenBudgetCoordinator({
        m3Store: opts.m3Store,
        getLegacyAutonomousTokens: opts.getLegacyAutonomousTokens,
      })
    this.getGlobalCap = opts.getGlobalCap
    this.getAllowlistRoots = opts.getAllowlistRoots ?? (() => [])
    this.redactor = opts.redactor ?? compileRedactor()
    this.callDistillLlm = opts.callDistillLlm
    this.now = opts.now ?? (() => Date.now())
    this.formatDate = opts.formatDate ?? ((ms) => new Date(ms).toISOString().slice(0, 10))
  }

  /** Run a zero-token preview or apply a bounded Tier 1 / Tier 3 memory distillation pass. */
  async runDistill(req: DistillMemoriesRequest): Promise<DistillMemoriesResult> {
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const date = this.formatDate(nowMs)
    const allowlistRoots = this.getAllowlistRoots()
    const meta = this.m3Store.getCompanionMeta()
    const state = this.m3Store.getProactivityState()

    let ruleCleanableCount = 0
    let skippedHashCount = 0
    let skippedLockedCount = 0
    let skippedTombstoneCount = 0

    const tier1Plans = new Map<string, ReturnType<typeof planTier1Remediation>>()
    const sourceRecords = new Map<string, MemoryRecord>()
    const modelCandidates: MemoryRecord[] = []

    for (const rec of this.m3Store.table('memories').list()) {
      if (rec.status === 'forgotten' || rec.tombstone === true) {
        skippedTombstoneCount += 1
        continue
      }
      if (rec.userLocked === true) {
        skippedLockedCount += 1
        continue
      }
      if (rec.status !== 'active') continue

      const currentHash = computeMemoryContentHash(rec)
      if (
        rec.distilledContentHash === currentHash ||
        state.distilledContentHashes?.[rec.id] === currentHash
      ) {
        skippedHashCount += 1
        continue
      }

      if (req.scope === 'dirty_only' && !isDirtyRecord(rec)) {
        continue
      }

      const plan = planTier1Remediation(rec, allowlistRoots, this.redactor)
      sourceRecords.set(rec.id, rec)
      if (plan.action !== 'none') {
        ruleCleanableCount += 1
        tier1Plans.set(rec.id, plan)
      }
      modelCandidates.push(rec)
    }

    const batchForModel = modelCandidates.slice(0, M3_DEFAULTS.memoryDistillMaxBatchItems)
    const modelCandidateCount = modelCandidates.length
    const estimatedMaxTokens =
      req.useModel && modelCandidateCount > 0
        ? Math.ceil(modelCandidateCount / M3_DEFAULTS.memoryDistillMaxBatchItems) *
          DISTILL_BATCH_MAX_TOKENS
        : 0

    if (req.mode === 'preview') {
      const diffs: DistillMemoriesResult['diffs'] = []
      for (const [id, plan] of tier1Plans.entries()) {
        const rec = sourceRecords.get(id)!
        diffs.push({
          memoryId: id,
          beforeTitle: rec.title,
          beforeSummary: rec.summary,
          afterTitle: plan.afterTitle,
          afterSummary: plan.afterSummary,
          action: plan.action === 'archive' ? 'archive' : 'clean',
        })
      }
      return {
        mode: 'preview',
        ruleCleanableCount,
        modelCandidateCount,
        skippedHashCount,
        skippedLockedCount,
        skippedTombstoneCount,
        estimatedMaxTokens,
        actualTokensUsed: 0,
        diffs,
      }
    }

    let actualTokensUsed = 0
    let fallbackReason: string | undefined
    const modelOverrides = new Map<
      string,
      { title: string; summary: string; action: 'polish' | 'archive' }
    >()

    const preCallVersions = new Map<string, { updatedAt: string; hash: string }>()
    for (const rec of sourceRecords.values()) {
      preCallVersions.set(rec.id, {
        updatedAt: rec.updatedAt,
        hash: computeMemoryContentHash(rec),
      })
    }

    if (req.useModel && !meta.memoryDistill.enabled && batchForModel.length > 0) {
      fallbackReason = 'distill_disabled'
    } else if (req.useModel && this.callDistillLlm && batchForModel.length > 0) {
      const reserved = await this.budgetCoordinator.reserve({
        bucket: 'memory_distill',
        date,
        estimatedMaxTokens: DISTILL_BATCH_MAX_TOKENS,
        bucketCap: meta.memoryDistill.dailyTokenCap,
        globalCap: this.getGlobalCap?.(),
        requireBelowSoftCap: false,
      })

      if (!reserved.ok) {
        fallbackReason = reserved.reason
      } else {
        const prompt = buildDistillPrompt(batchForModel, M3_DEFAULTS.memoryDistillMaxInputTokens)
        let llmResult: DistillLlmResult | undefined
        try {
          try {
            llmResult = await this.callDistillLlm({
              prompt,
              maxInputTokens: M3_DEFAULTS.memoryDistillMaxInputTokens,
              maxOutputTokens: M3_DEFAULTS.memoryDistillMaxOutputTokens,
            })
          } catch {
            fallbackReason = 'llm_error'
          }

          if (!llmResult) {
            if (!fallbackReason) {
              fallbackReason = 'llm_error'
            }
          } else {
            const responseText = typeof llmResult.text === 'string' ? llmResult.text : ''
            const settled = await reserved.reservation.settle({
              actualTokens: resolveReportedTokens(llmResult.usage),
              fallbackEstimateTokens: estimateFallbackTokens(prompt, responseText),
            })
            actualTokensUsed = settled.chargedTokens

            const parsed = parseDistillLlmJson(responseText)
            if (!parsed) {
              fallbackReason = 'invalid_model_output'
            } else {
              const allowedIds = new Set(batchForModel.map((r) => r.id))
              for (const entry of parsed.items) {
                if (!allowedIds.has(entry.id)) continue
                const cleanTitle = truncateText(
                  stripRawArtifacts(this.redactor.redactText(entry.title))
                    .replace(/\s+/g, ' ')
                    .trim(),
                  MAX_TITLE_CHARS,
                )
                const cleanSummary = truncateText(
                  stripRawArtifacts(this.redactor.redactText(entry.summary))
                    .replace(/\s+/g, ' ')
                    .trim(),
                  MAX_SUMMARY_CHARS,
                )
                if (!cleanTitle || !cleanSummary) continue
                modelOverrides.set(entry.id, {
                  title: cleanTitle,
                  summary: cleanSummary,
                  action: entry.action === 'archive' ? 'archive' : 'polish',
                })
              }
            }
          }
        } finally {
          await reserved.reservation.release().catch(() => {})
        }
      }
    }

    const diffs: DistillMemoriesResult['diffs'] = []
    const snapshots: UndoBatchSnapshotItem[] = []
    const newHashes: Record<string, string> = {}

    const targetIds = new Set<string>([...tier1Plans.keys(), ...modelOverrides.keys()])
    for (const id of targetIds) {
      const live = this.m3Store.table('memories').get(id)
      if (!live || live.status !== 'active' || live.userLocked === true || live.tombstone === true) {
        continue
      }
      const preVersion = preCallVersions.get(id)
      if (
        !preVersion ||
        live.updatedAt !== preVersion.updatedAt ||
        computeMemoryContentHash(live) !== preVersion.hash
      ) {
        continue
      }

      const plan = tier1Plans.get(id)
      const override = modelOverrides.get(id)
      const action: 'clean' | 'archive' | 'polish' =
        plan?.action === 'archive' ? 'archive' : override ? override.action : 'clean'

      const nextTitle = override?.title ?? plan?.afterTitle ?? live.title
      const nextSummary = override?.summary ?? plan?.afterSummary ?? live.summary
      const nextContent = plan?.afterContent ?? live.content
      const nextLayer = plan?.afterLayer ?? live.layer
      const nextCanonicalKey = plan?.afterCanonicalKey ?? live.canonicalKey
      const nextStatus: MemoryRecord['status'] = action === 'archive' ? 'archived' : live.status
      const postHash = computeMemoryContentHash({
        title: nextTitle,
        summary: nextSummary,
        content: nextContent,
      })

      const nextRecord: MemoryRecord = {
        ...live,
        layer: nextLayer,
        canonicalKey: nextCanonicalKey,
        status: nextStatus,
        title: nextTitle,
        summary: nextSummary,
        content: nextContent,
        distillTier: override ? 'model_v1' : 'rule_v1',
        distilledContentHash: postHash,
        ...(plan?.afterSpeakerAttribution !== undefined
          ? { speakerAttribution: plan.afterSpeakerAttribution }
          : {}),
        updatedAt: nowIso,
      }
      if (plan && plan.afterProjectId !== undefined) {
        nextRecord.projectId = plan.afterProjectId
      } else if (plan && isDirtyProjectRecord(live)) {
        delete nextRecord.projectId
      }

      await this.m3Store.table('memories').put(id, nextRecord)
      newHashes[id] = postHash
      snapshots.push({
        memoryId: id,
        beforeRecord: structuredClone(live),
        expectedUpdatedAt: nextRecord.updatedAt,
        expectedTitle: nextRecord.title,
        expectedSummary: nextRecord.summary,
        expectedStatus: nextRecord.status,
        expectedLayer: nextRecord.layer,
        expectedProjectId: nextRecord.projectId,
        expectedUserLocked: Boolean(nextRecord.userLocked),
        expectedHash: postHash,
      })
      diffs.push({
        memoryId: id,
        beforeTitle: live.title,
        beforeSummary: live.summary,
        afterTitle: nextRecord.title,
        afterSummary: nextRecord.summary,
        action,
      })
    }

    if (Object.keys(newHashes).length > 0) {
      await this.m3Store.updateProactivityState((cur) => ({
        ...cur,
        distilledContentHashes: {
          ...cur.distilledContentHashes,
          ...newHashes,
        },
      }))
    }

    const batchId = createId('distill', nowMs)
    if (snapshots.length > 0) {
      this.batches.push({ batchId, items: snapshots })
      while (this.batches.length > MAX_UNDO_BATCHES) {
        this.batches.shift()
      }
    }

    return {
      mode: 'apply',
      batchId,
      ruleCleanableCount,
      modelCandidateCount,
      skippedHashCount,
      skippedLockedCount,
      skippedTombstoneCount,
      estimatedMaxTokens,
      actualTokensUsed,
      ...(fallbackReason ? { fallbackReason } : {}),
      diffs,
    }
  }

  /**
   * Restore untouched records from a recent distillation batch while skipping records that were
   * subsequently forgotten/tombstoned, locked, manually edited, or modified after the batch.
   */
  async undoBatch(batchId: string): Promise<UndoDistillResult> {
    const idx = this.batches.findIndex((b) => b.batchId === batchId)
    if (idx === -1) {
      return { undone: false, restoredCount: 0, skippedConflicts: [] }
    }
    const batch = this.batches.splice(idx, 1)[0]!

    let restoredCount = 0
    const skippedConflicts: UndoDistillConflict[] = []
    const hashKeysToClear: Array<{ id: string; expectedHash: string }> = []

    for (const snap of batch.items) {
      const live = this.m3Store.table('memories').get(snap.memoryId)
      if (!live || live.status === 'forgotten' || live.tombstone === true) {
        skippedConflicts.push({
          memoryId: snap.memoryId,
          title: live?.title ?? snap.expectedTitle,
          reason: 'forgotten_tombstone',
        })
        continue
      }
      if (live.userLocked === true && !snap.expectedUserLocked) {
        skippedConflicts.push({
          memoryId: snap.memoryId,
          title: live.title,
          reason: 'user_locked',
        })
        continue
      }
      if (hasNewUserEditProvenance(snap.beforeRecord, live)) {
        skippedConflicts.push({
          memoryId: snap.memoryId,
          title: live.title,
          reason: 'user_edited',
        })
        continue
      }
      if (
        live.updatedAt !== snap.expectedUpdatedAt ||
        live.title !== snap.expectedTitle ||
        live.summary !== snap.expectedSummary ||
        live.status !== snap.expectedStatus ||
        live.layer !== snap.expectedLayer ||
        live.projectId !== snap.expectedProjectId ||
        Boolean(live.userLocked) !== snap.expectedUserLocked ||
        computeMemoryContentHash(live) !== snap.expectedHash
      ) {
        skippedConflicts.push({
          memoryId: snap.memoryId,
          title: live.title,
          reason: 'modified_after_batch',
        })
        continue
      }

      await this.m3Store.table('memories').put(snap.memoryId, structuredClone(snap.beforeRecord))
      hashKeysToClear.push({ id: snap.memoryId, expectedHash: snap.expectedHash })
      restoredCount += 1
    }

    if (hashKeysToClear.length > 0) {
      await this.m3Store.updateProactivityState((cur) => {
        const nextHashes = { ...cur.distilledContentHashes }
        for (const item of hashKeysToClear) {
          if (nextHashes[item.id] === item.expectedHash) {
            delete nextHashes[item.id]
          }
        }
        return { ...cur, distilledContentHashes: nextHashes }
      })
    }

    return {
      undone: restoredCount > 0,
      restoredCount,
      skippedConflicts,
    }
  }

  /**
   * Process low-confidence memory candidates via Tier 3 distillation only when opted in and strictly
   * below the 80% `manualOnly` soft cap.
   */
  async flushAutoDistillQueue(
    candidates: readonly MemoryRecord[],
    opts: { date: string; signal?: AbortSignal },
  ): Promise<{
    processedCount: number
    skippedHashCount: number
    tokensUsed: number
    pausedReason?: 'disabled' | 'manual_only_soft_cap' | 'budget_paused'
  }> {
    const meta = this.m3Store.getCompanionMeta()
    if (!meta.memoryDistill.enabled) {
      return {
        processedCount: 0,
        skippedHashCount: 0,
        tokensUsed: 0,
        pausedReason: 'disabled',
      }
    }
    if (!this.callDistillLlm) {
      return { processedCount: 0, skippedHashCount: 0, tokensUsed: 0 }
    }

    const state = this.m3Store.getProactivityState()
    let skippedHashCount = 0
    const eligible: MemoryRecord[] = []

    for (const candidate of candidates) {
      if (
        candidate.status !== 'active' ||
        candidate.userLocked === true ||
        candidate.tombstone === true
      ) {
        continue
      }
      const maxConfidence = candidate.provenance.reduce(
        (max, p) => (p.confidence > max ? p.confidence : max),
        0,
      )
      if (maxConfidence >= 0.7) {
        continue
      }
      const currentHash = computeMemoryContentHash(candidate)
      if (
        candidate.distilledContentHash === currentHash ||
        state.distilledContentHashes?.[candidate.id] === currentHash
      ) {
        skippedHashCount += 1
        continue
      }
      eligible.push(candidate)
    }

    const batch = eligible.slice(0, M3_DEFAULTS.memoryDistillMaxBatchItems)
    if (batch.length === 0) {
      return { processedCount: 0, skippedHashCount, tokensUsed: 0 }
    }

    const preCallVersions = new Map<string, { updatedAt: string; hash: string }>()
    for (const rec of batch) {
      preCallVersions.set(rec.id, {
        updatedAt: rec.updatedAt,
        hash: computeMemoryContentHash(rec),
      })
    }

    const reserved = await this.budgetCoordinator.reserve({
      bucket: 'memory_distill',
      date: opts.date,
      estimatedMaxTokens: DISTILL_BATCH_MAX_TOKENS,
      bucketCap: meta.memoryDistill.dailyTokenCap,
      globalCap: this.getGlobalCap?.(),
      requireBelowSoftCap: true,
    })
    if (!reserved.ok) {
      return {
        processedCount: 0,
        skippedHashCount,
        tokensUsed: 0,
        pausedReason:
          reserved.reason === 'bucket_soft_cap' ? 'manual_only_soft_cap' : 'budget_paused',
      }
    }

    const prompt = buildDistillPrompt(batch, M3_DEFAULTS.memoryDistillMaxInputTokens)
    let llmResult: DistillLlmResult | undefined
    let responseText = ''
    let settled: { chargedTokens: number }
    try {
      try {
        llmResult = await this.callDistillLlm({
          prompt,
          maxInputTokens: M3_DEFAULTS.memoryDistillMaxInputTokens,
          maxOutputTokens: M3_DEFAULTS.memoryDistillMaxOutputTokens,
          signal: opts.signal,
        })
      } catch {
        return { processedCount: 0, skippedHashCount, tokensUsed: 0 }
      }

      if (!llmResult) {
        return { processedCount: 0, skippedHashCount, tokensUsed: 0 }
      }

      responseText = typeof llmResult.text === 'string' ? llmResult.text : ''
      settled = await reserved.reservation.settle({
        actualTokens: resolveReportedTokens(llmResult.usage),
        fallbackEstimateTokens: estimateFallbackTokens(prompt, responseText),
      })
    } finally {
      await reserved.reservation.release().catch(() => {})
    }

    const parsed = parseDistillLlmJson(responseText)
    if (!parsed) {
      return { processedCount: 0, skippedHashCount, tokensUsed: settled.chargedTokens }
    }

    const nowIso = new Date(this.now()).toISOString()
    const allowedIds = new Set(batch.map((r) => r.id))
    const newHashes: Record<string, string> = {}
    let processedCount = 0

    for (const entry of parsed.items) {
      if (!allowedIds.has(entry.id)) continue
      const live = this.m3Store.table('memories').get(entry.id)
      if (!live || live.status !== 'active' || live.userLocked === true || live.tombstone === true) {
        continue
      }
      const preVersion = preCallVersions.get(entry.id)
      if (
        !preVersion ||
        live.updatedAt !== preVersion.updatedAt ||
        computeMemoryContentHash(live) !== preVersion.hash
      ) {
        continue
      }
      const liveMaxConfidence = live.provenance.reduce(
        (max, p) => (p.confidence > max ? p.confidence : max),
        0,
      )
      if (liveMaxConfidence >= 0.7) {
        continue
      }

      const cleanTitle = truncateText(
        stripRawArtifacts(this.redactor.redactText(entry.title)).replace(/\s+/g, ' ').trim(),
        MAX_TITLE_CHARS,
      )
      const cleanSummary = truncateText(
        stripRawArtifacts(this.redactor.redactText(entry.summary)).replace(/\s+/g, ' ').trim(),
        MAX_SUMMARY_CHARS,
      )
      if (!cleanTitle || !cleanSummary) continue

      const postHash = computeMemoryContentHash({
        title: cleanTitle,
        summary: cleanSummary,
        content: live.content,
      })
      await this.m3Store.table('memories').put(entry.id, {
        ...live,
        status: entry.action === 'archive' ? 'archived' : live.status,
        title: cleanTitle,
        summary: cleanSummary,
        distillTier: 'model_v1',
        distilledContentHash: postHash,
        updatedAt: nowIso,
      })
      newHashes[entry.id] = postHash
      processedCount += 1
    }

    if (Object.keys(newHashes).length > 0) {
      await this.m3Store.updateProactivityState((cur) => ({
        ...cur,
        distilledContentHashes: {
          ...cur.distilledContentHashes,
          ...newHashes,
        },
      }))
    }

    return {
      processedCount,
      skippedHashCount,
      tokensUsed: settled.chargedTokens,
    }
  }
}
