import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { createId } from '../shared/ids.js'
import {
  projectTaskCardForTool,
  projectTaskRunForTool,
  toLosslessJson,
} from '../shared/lossless-json.js'
import {
  commitmentActionPolicySchema,
  commitmentActorSchema,
  commitmentKindSchema,
  commitmentProbeSchema,
  commitmentStateSchema,
  kbSuggestedTargetSchema,
  matterStateSchema,
  memoryLayerSchema,
  memorySpeakerAttributionSchema,
  permissionLevelSchema,
  type CommitmentItem,
  type CompanionCard,
  type MatterItem,
  type MemoryRecord,
  type PermissionLevel,
  type SourceConsentState,
} from '../shared/m3-schemas.js'
import { isPathWithinAnyRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type {
  DailyRecap,
  ExecutorProbeResult,
  TaskCard,
  TaskCardStatus,
  TaskRun,
  TurnOrigin,
} from '../shared/schemas.js'
import type { CollectSourcesResult } from './activity-pool.js'
import { appendTimelineEvent } from './activity-view.js'
import {
  getOptionalService,
  type DshAgent,
  type DshToolDefinition,
  type DshToolRunContext,
  type DshToolsService,
} from './adapter.js'
import { formatDateInTimezone } from './budget.js'
import type { M3Store } from './m3-storage.js'
import {
  MemoryLockedError,
  MemoryTombstoneError,
  type MemoryEngine,
} from './memory-engine.js'
import type { Sentinel, SentinelEnv, SessionAccessMode, SessionOwnership } from './sentinel.js'
import type { DispatchTaskRequest, DispatchTaskResult } from './tasks.js'
import { normalizeDailyTime } from './time-utils.js'
import type { WikiKnowledgeBridge } from './wiki-bridge.js'

export const SUPPORTED_COMPANION_CARD_KINDS = [
  'followup',
  'workspace_confirm',
  'kb_auth',
  'task_progress',
  'task_result',
  'l2_confirm',
  'l3_confirm',
  'consent',
  'commitment_receipt',
] as const

export type CompanionCardKind = (typeof SUPPORTED_COMPANION_CARD_KINDS)[number]

export const CONSENTABLE_SOURCE_IDS = ['dsh', 'codex', 'agy', 'github', 'folder'] as const
export type ConsentableSourceId = (typeof CONSENTABLE_SOURCE_IDS)[number]

export interface WorkspaceCandidate {
  projectId: string
  title: string
  cwd: string
  aliases?: string[]
}

export interface CompanionToolsHost {
  m3Store: M3Store
  memory: MemoryEngine
  sentinel: Sentinel
  wikiBridge?: WikiKnowledgeBridge
  getSentinelEnv(): SentinelEnv
  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined
  getAllowlistRoots(): readonly string[]
  isLeaseOwner(): boolean
  getLeaseOwnerPid(): number | undefined
  isActiveCompanionSession(sessionId: string): boolean
  getTimezone(): string
  getTaskCard(id: string): TaskCard | undefined
  listTaskCards?(): TaskCard[]
  listTaskRuns?(cardId: string): TaskRun[]
  updateTaskCardStatus(id: string, status: TaskCardStatus): Promise<TaskCard>
  dispatchTask(req: DispatchTaskRequest): Promise<DispatchTaskResult>
  answerTaskQuestion?(taskCardId: string, answer: string): Promise<TaskRun>
  cancelTask(id: string): Promise<TaskCard>
  readTaskResult(args: { taskCardId?: string; runId?: string; maxChars?: number }): Promise<{
    card?: TaskCard
    run: TaskRun
    output: string
  }>
  waitForTaskRun?(runId: string, timeoutMs: number, signal?: AbortSignal): Promise<void>
  probeExecutor?(engine: 'dsh' | 'codex' | 'agy'): Promise<ExecutorProbeResult>
  getCurrentTurnEpoch?(sessionId: string): { seq: number; startedAtMs: number }
  getLatestUserUtterance?(sessionId: string): string | undefined
  getCurrentTurnNumber?(sessionId: string): number | undefined
  readRecap(date: string): Promise<{
    recap: DailyRecap | null
    markdown: string
    canRegenerate: boolean
  }>
  collectConsentedSources(opts: {
    sourceIds: readonly string[]
    since?: string
    limit?: number
  }): Promise<CollectSourcesResult>
  /**
   * Optional hook returning a host-verified one-shot approval token for L2 or L3 operations.
   * Deliberately decoupled from LLM-supplied `explicitConfirmation` booleans so the model
   * cannot self-approve L2 workspace edits or L3 git commit/push/PR/tag dispatches.
   */
  getPerActionApprovalToken?: (info: {
    sessionId: string
    level: PermissionLevel
    targetWorkspace: string
    command?: string
  }) => string | undefined
}

const companionCardKindSchema = z.enum(SUPPORTED_COMPANION_CARD_KINDS)

const manageMatterArgsSchema = z.object({
  action: z.enum(['create', 'list', 'update', 'snooze', 'close']),
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  summary: z.string().optional(),
  projectId: z.string().trim().min(1).optional(),
  targetWorkspace: z.string().trim().min(1).optional(),
  state: z.union([matterStateSchema, z.array(matterStateSchema)]).optional(),
  waitingOn: z.string().optional(),
  nextStep: z.string().optional(),
  snoozeUntil: z.string().trim().min(1).optional(),
  linkedTaskCardIds: z.array(z.string().trim().min(1)).optional(),
  linkedCommitmentIds: z.array(z.string().trim().min(1)).optional(),
  linkedSourceRefs: z.array(z.string().trim().min(1)).optional(),
  limit: z.number().int().positive().max(200).optional(),
})

const manageCommitmentArgsSchema = z.object({
  action: z.enum(['create', 'update', 'list', 'pause', 'resume', 'cancel', 'fulfill']),
  id: z.string().trim().min(1).optional(),
  actor: commitmentActorSchema.optional(),
  statement: z.string().trim().min(1).optional(),
  kind: commitmentKindSchema.optional(),
  projectId: z.string().trim().min(1).optional(),
  targetWorkspace: z.string().trim().min(1).optional(),
  matterId: z.string().trim().min(1).optional(),
  conditionSummary: z.string().trim().min(1).optional(),
  keywords: z.array(z.string().trim().min(1)).optional(),
  sourceIds: z.array(z.string().trim().min(1)).optional(),
  checkIntervalMinutes: z.number().int().positive().optional(),
  dueAt: z.string().trim().min(1).optional(),
  dailyTime: z.string().trim().min(1).optional(),
  actionPolicy: commitmentActionPolicySchema.optional(),
  probe: commitmentProbeSchema.omit({ lastByteOffset: true }).optional(),
  state: z.union([commitmentStateSchema, z.array(commitmentStateSchema)]).optional(),
  limit: z.number().int().positive().max(200).optional(),
})

const memoryRecallArgsSchema = z.object({
  query: z.string().trim().min(1),
  layer: memoryLayerSchema.optional(),
  projectId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  includeWiki: z.boolean().optional(),
})

const memoryWriteArgsSchema = z.object({
  action: z.enum(['write', 'correct', 'forget']),
  layer: memoryLayerSchema.optional(),
  category: z.enum(['identity', 'preference', 'project', 'experience']).optional(),
  speakerAttribution: memorySpeakerAttributionSchema.optional(),
  contradictsMemoryId: z.string().trim().min(1).optional(),
  sourceExcerpt: z.string().optional(),
  allowOverrideTombstone: z.boolean().optional(),
  key: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  summary: z.string().trim().min(1).optional(),
  content: z.string().optional(),
  projectId: z.string().trim().min(1).optional(),
  aliases: z.array(z.string().trim().min(1)).optional(),
  rootPaths: z.array(z.string().trim().min(1)).optional(),
  importance: z.enum(['low', 'normal', 'high']).optional(),
  oldId: z.string().trim().min(1).optional(),
  id: z.string().trim().min(1).optional(),
  hardDelete: z.boolean().optional(),
  syncToKb: z.boolean().optional(),
  suggestedTarget: kbSuggestedTargetSchema.optional(),
  emitKbAuthCard: z.boolean().optional(),
})

const optionalNonEmptyString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().min(1).optional(),
)

const dispatchTaskArgsSchema = z.object({
  prompt: z.string().trim().min(1),
  title: optionalNonEmptyString,
  description: z.string().optional(),
  engine: z.enum(['dsh', 'codex', 'agy']).optional(),
  cwd: optionalNonEmptyString,
  projectHint: optionalNonEmptyString,
  permissionLevel: permissionLevelSchema.optional(),
  explicitConfirmation: z.boolean().optional(),
  matterId: optionalNonEmptyString,
  commitmentId: optionalNonEmptyString,
  commandPreview: optionalNonEmptyString,
  answerTaskCardId: optionalNonEmptyString,
})

function isProseDescriptionNotShellCommand(raw: string | undefined): boolean {
  if (!raw) return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  // Shell commands start with ASCII binaries/paths/env/flags, never CJK prose sentences.
  if (!/^[\u3400-\u9fff\uf900-\ufaff]/.test(trimmed)) return false
  // If it contains shell piping, chaining, redirection, subshells, or dangerous CLI verbs, treat as command.
  if (/[|;&><`$]/.test(trimmed)) return false
  if (/\b(?:git|rm|del|curl|wget|npm|pnpm|yarn|node|pwsh|powershell|bash|sh|python|sed|chmod|chown)\b/i.test(trimmed)) {
    return false
  }
  return true
}

const emitCardArgsSchema = z.object({
  kind: companionCardKindSchema,
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  matterId: z.string().trim().min(1).optional(),
  commitmentId: z.string().trim().min(1).optional(),
  taskCardId: z.string().trim().min(1).optional(),
  taskRunId: z.string().trim().min(1).optional(),
  kbSyncId: z.string().trim().min(1).optional(),
  permissionLevel: permissionLevelSchema.optional(),
  targetWorkspace: z.string().trim().min(1).optional(),
  turn: z.number().int().nonnegative().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
})

const cancelTaskArgsSchema = z.object({
  taskCardId: z.string().trim().min(1),
})

const readTaskResultArgsSchema = z
  .object({
    taskCardId: z.string().trim().min(1).optional(),
    runId: z.string().trim().min(1).optional(),
    maxChars: z.number().int().positive().max(20_000).optional(),
    waitMs: z.number().int().min(0).max(60_000).optional(),
  })
  .refine((v) => Boolean(v.taskCardId || v.runId), {
    message: 'Either taskCardId or runId is required',
  })

const ALL_DISPATCH_ENGINES = ['dsh', 'codex', 'agy'] as const
const RECENT_REJECT_FALLBACK_WINDOW_MS = 30_000
const DEFAULT_READ_RESULT_WAIT_MS = 30_000
const MAX_TARGET_ATTEMPTS_PER_TURN = 2
const MAX_TOTAL_DISPATCHES_PER_TURN = 3

const readRecapArgsSchema = z.object({
  date: z.string().trim().min(1).optional(),
})

const scanSourcesArgsSchema = z.object({
  sourceIds: z.array(z.string().trim().min(1)).optional(),
  sinceIso: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(200).optional(),
})

const TERMINAL_CARD_STATUSES = new Set<TaskCardStatus>(['done', 'cancelled'])
const CANCEL_ONLY_CLOSE_STATUSES = new Set<TaskCardStatus>(['candidate', 'failed'])
const OPEN_COMMITMENT_STATES = new Set(['active', 'paused'])

export function isSourceIdConsented(sourceId: string, consent: SourceConsentState): boolean {
  switch (sourceId) {
    case 'dsh':
      return consent.dsh === true
    case 'codex':
      return consent.codex === true
    case 'agy':
      return consent.agy === true
    case 'github':
      return consent.github === true
    case 'folder':
      return consent.folder === true
    default:
      // Fail closed for unknown external sources.
      return false
  }
}

function makeToolOutput(): DshToolDefinition['output'] {
  return {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      },
    ],
  }
}

function resolveCallerSessionId(
  boundSessionId: string,
  exec: DshToolRunContext | undefined,
  agentCtx: Context,
): string {
  const fromExec = exec?.agent?.session?.id ?? exec?.session?.id ?? exec?.sessionId
  if (fromExec) return fromExec
  const agent = getOptionalService<DshAgent>(agentCtx, 'agent')
  if (agent?.session?.id) return agent.session.id
  const session = getOptionalService<{ id?: string }>(agentCtx, 'session')
  if (session?.id) return session.id
  return boundSessionId
}

function assertActiveCompanionCaller(
  host: CompanionToolsHost,
  boundSessionId: string,
  exec: DshToolRunContext | undefined,
  agentCtx: Context,
): { sessionId: string; turnOrigin: TurnOrigin; accessMode: SessionAccessMode } {
  if (!host.isLeaseOwner()) {
    throw new Error(
      `Companion tool rejected: host is in passive mode (owner PID: ${host.getLeaseOwnerPid() ?? 'unknown'})`,
    )
  }

  const callerSessionId = resolveCallerSessionId(boundSessionId, exec, agentCtx)
  if (callerSessionId !== boundSessionId || !host.isActiveCompanionSession(callerSessionId)) {
    throw new Error(
      `Companion tool rejected: session "${callerSessionId}" is not the active companion segment`,
    )
  }

  const ownership = host.resolveOwnership(callerSessionId, exec?.agent)
  return {
    sessionId: callerSessionId,
    turnOrigin: ownership?.turnOrigin ?? 'user',
    accessMode: ownership?.accessMode ?? 'workspace-write',
  }
}

async function resolveWorkspaceCandidates(
  host: CompanionToolsHost,
  allowlistRoots: readonly string[],
): Promise<WorkspaceCandidate[]> {
  const env = host.getSentinelEnv()
  const platform = env.platform ?? process.platform
  const projectMemories = await host.memory.listMemories({
    layer: 'project',
    status: 'active',
  })

  const seenPaths = new Set<string>()
  const candidates: WorkspaceCandidate[] = []

  for (const mem of projectMemories) {
    for (const rawPath of mem.rootPaths ?? []) {
      const normalized = normalizeFsPath(rawPath, platform)
      if (!normalized || seenPaths.has(normalized)) continue
      seenPaths.add(normalized)
      candidates.push({
        projectId: mem.projectId ?? mem.title,
        title: mem.title,
        cwd: rawPath,
        ...(mem.aliases && mem.aliases.length > 0 ? { aliases: mem.aliases } : {}),
      })
    }
  }

  for (const root of allowlistRoots) {
    const normalized = normalizeFsPath(root, platform)
    if (!normalized || seenPaths.has(normalized)) continue
    seenPaths.add(normalized)
    const base = path.basename(root.replace(/[\\/]+$/, '')) || root
    candidates.push({
      projectId: base,
      title: base,
      cwd: root,
    })
  }
  return candidates
}

function matchWorkspaceCandidate(candidate: WorkspaceCandidate, hintLower: string): boolean {
  const base = path.basename(candidate.cwd.replace(/[\\/]+$/, '')).toLowerCase()
  const fields = [
    candidate.projectId.toLowerCase(),
    candidate.title.toLowerCase(),
    base,
    candidate.cwd.toLowerCase(),
    ...(candidate.aliases ?? []).map((a) => a.toLowerCase()),
  ]
  return fields.some((f) => f === hintLower || f.includes(hintLower) || hintLower.includes(f))
}

async function persistCompanionCard(
  host: CompanionToolsHost,
  sessionId: string,
  input: {
    kind: CompanionCardKind
    title: string
    summary: string
    matterId?: string
    commitmentId?: string
    taskCardId?: string
    taskRunId?: string
    kbSyncId?: string
    permissionLevel?: PermissionLevel
    targetWorkspace?: string
    turn?: number
    payload?: Record<string, unknown>
  },
): Promise<CompanionCard> {
  const card: CompanionCard = {
    id: createId('card'),
    kind: input.kind,
    sessionId,
    ...(input.turn !== undefined ? { turn: input.turn } : {}),
    title: input.title,
    summary: input.summary,
    status: 'open',
    ...(input.matterId ? { matterId: input.matterId } : {}),
    ...(input.commitmentId ? { commitmentId: input.commitmentId } : {}),
    ...(input.taskCardId ? { taskCardId: input.taskCardId } : {}),
    ...(input.taskRunId ? { taskRunId: input.taskRunId } : {}),
    ...(input.kbSyncId ? { kbSyncId: input.kbSyncId } : {}),
    ...(input.permissionLevel ? { permissionLevel: input.permissionLevel } : {}),
    ...(input.targetWorkspace ? { targetWorkspace: input.targetWorkspace } : {}),
    payload: input.payload ?? {},
    createdAt: new Date().toISOString(),
  }
  await host.m3Store.table('companion_cards').put(card.id, card)
  return card
}

const FORGET_NEGATION_RE =
  /(?:别|不要|不用|不必|不想|先别|不许|千万别|绝对不要)\s*(?:忘|删|移|清除|去掉|改|动)|保持原样|\b(?:don'?t|do\s+not|never)\s+(?:forget|delete|remove|erase|drop|clear)\b/i
const FORGET_HYPOTHETICAL_RE =
  /如果|假如|要是|万一|会不会|要不试试|假设|说不定|(?:忘掉|忘记|删掉|删除|移除)[^。！]{0,20}(?:怎么样|好不好|行不行|合适吗|可以吗|会怎样)|what\s+if|suppose|hypothetically|if\s+(?:i|we)\s+(?:forget|forgot|delete|deleted|remove|removed)|would\s+it\s+be/i
const FORGET_THIRD_PARTY_QUOTE_RE =
  /(?:同事|别人|老板|他|她|朋友|客户|领导|管理员)\s*(?:让我|叫我|要我|要求我|说让我)|(?:文档|文章|笔记|消息|readme|例子|示例|原文)\s*里?\s*(?:写着?|说|是|提到)|里面写着|有人说|\b(?:someone|he|she|they|colleague|boss|friend|client|manager)\s+(?:told|asked|wants?)\s+me\b|\b(?:doc|document|readme|note|article|example|message)\s+says\b|\bquoted\b|「[^」]*(?:忘记|忘掉|删掉|删除|移除|forget|delete|remove)[^」]*」|"[^"]*(?:忘记|忘掉|删掉|删除|移除|forget|delete|remove)[^"]*"/i
const FORGET_EXPLICIT_INTENT_RE =
  /忘记|忘掉|删掉|删除|移除|别记着?|不要记着?|\b(?:forget|delete|remove)\b/i
const FORGET_STOP_TOKENS = new Set([
  '忘记', '忘掉', '删掉', '删除', '移除', '别记', '不要', '记着', '记住',
  '我的', '这条', '这个', '记忆', '偏好', '记录', '帮我', '请你', '用户',
  '项目', '经历', '身份', '经验', '喜欢', '使用', '默认', '设置', '习惯',
  '保持', '平时', '时候', '临时',
  'forget', 'delete', 'remove', 'the', 'this', 'that', 'with', 'from',
  'your', 'memory', 'preference', 'preferences', 'project', 'projects',
  'identity', 'experience', 'please', 'about', 'item', 'note', 'temp',
  'cache', 'folder', 'keep', 'default', 'user', 'like', 'likes',
])
const FORGET_EXPLICIT_CONCEPT_GROUPS: readonly (readonly string[])[] = [
  ['称呼', '昵称', 'nickname'],
  ['语言偏好', '语言设置', 'language preference'],
  ['回复语气', '回复风格', '语气偏好', 'reply style'],
  ['时区', 'timezone'],
  ['主题偏好', '配色主题', 'color theme'],
]

function tokenizeForForgetMatch(text: string): Set<string> {
  const tokens = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9]+/g)) {
    const tok = m[0]
    if (tok.length >= 3 && !FORGET_STOP_TOKENS.has(tok)) tokens.add(tok)
  }
  for (const m of lower.matchAll(/\p{Script=Han}+/gu)) {
    const run = m[0]
    if (run.length >= 2) {
      for (let i = 0; i < run.length - 1; i += 1) {
        const bg = run.slice(i, i + 2)
        if (!FORGET_STOP_TOKENS.has(bg)) tokens.add(bg)
      }
    }
  }
  return tokens
}

function matchesLockedForgetTarget(lowerUtterance: string, candidate: MemoryRecord): boolean {
  const normTitle = candidate.title.replace(/\s+/g, ' ').trim().toLowerCase()
  if (normTitle.length >= 2 && !FORGET_STOP_TOKENS.has(normTitle) && lowerUtterance.includes(normTitle)) {
    return true
  }

  for (const rawAlias of candidate.aliases ?? []) {
    const alias = rawAlias.replace(/\s+/g, ' ').trim().toLowerCase()
    if (alias.length >= 2 && !FORGET_STOP_TOKENS.has(alias) && lowerUtterance.includes(alias)) {
      return true
    }
  }

  const candidateText = [
    candidate.title,
    candidate.summary,
    ...(candidate.aliases ?? []),
  ].join(' ')
  const lowerCandidate = candidateText.toLowerCase()
  for (const group of FORGET_EXPLICIT_CONCEPT_GROUPS) {
    if (
      group.some((term) => lowerUtterance.includes(term)) &&
      group.some((term) => lowerCandidate.includes(term))
    ) {
      return true
    }
  }

  const utteranceTokens = tokenizeForForgetMatch(lowerUtterance)
  const candidateTokens = tokenizeForForgetMatch(candidateText)
  let overlapCount = 0
  for (const tok of utteranceTokens) {
    if (candidateTokens.has(tok)) {
      overlapCount += 1
      if (overlapCount >= 2) return true
    }
  }
  return false
}

function verifyLockedMemoryForgetIntent(
  latestUserUtterance: string | undefined,
  target: MemoryRecord,
  activeLockedRecords: readonly MemoryRecord[],
):
  | { allowed: true }
  | { allowed: false; lockedCandidates: Array<{ id: string; title: string; summary: string }> } {
  const fallbackCandidate = [{ id: target.id, title: target.title, summary: target.summary }]
  const utterance = (latestUserUtterance ?? '').replace(/\s+/g, ' ').trim()
  if (!utterance) return { allowed: false, lockedCandidates: fallbackCandidate }
  if (
    FORGET_NEGATION_RE.test(utterance) ||
    FORGET_HYPOTHETICAL_RE.test(utterance) ||
    FORGET_THIRD_PARTY_QUOTE_RE.test(utterance)
  ) {
    return { allowed: false, lockedCandidates: fallbackCandidate }
  }
  if (!FORGET_EXPLICIT_INTENT_RE.test(utterance)) {
    return { allowed: false, lockedCandidates: fallbackCandidate }
  }

  const lowerUtterance = utterance.toLowerCase()
  const matched = activeLockedRecords.filter((rec) => matchesLockedForgetTarget(lowerUtterance, rec))
  if (matched.length === 1 && matched[0]!.id === target.id) {
    return { allowed: true }
  }
  if (matched.length > 1) {
    return {
      allowed: false,
      lockedCandidates: matched.map((c) => ({ id: c.id, title: c.title, summary: c.summary })),
    }
  }
  return { allowed: false, lockedCandidates: fallbackCandidate }
}

function extractScopeLabel(commitment: CommitmentItem): string {
  const rawWs = commitment.targetWorkspace ?? commitment.triggerSpec.probe?.targetWorkspace
  if (rawWs) {
    const cleaned = rawWs.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (cleaned) {
      const idx = cleaned.lastIndexOf('/')
      return idx >= 0 ? cleaned.slice(idx + 1) || cleaned : cleaned
    }
  }
  const project = commitment.projectId?.trim()
  if (project) return project
  return '当前工作区'
}

function formatIntervalLabel(intervalMinutes: number): string {
  if (intervalMinutes >= 60 && intervalMinutes % 60 === 0) {
    return `每 ${intervalMinutes / 60} 小时查看一次`
  }
  return `每 ${intervalMinutes} 分钟查看一次`
}

function validateWorkspaceFileTailProbe<
  T extends { kind: 'activity_sources' | 'workspace_file_tail'; targetWorkspace?: string },
>(host: CompanionToolsHost, probe: T | undefined, fallbackWorkspace?: string): T | undefined {
  if (probe?.kind !== 'workspace_file_tail') return probe
  const probeWs = probe.targetWorkspace ?? fallbackWorkspace
  if (!probeWs) {
    throw new Error('workspace_file_tail probe requires targetWorkspace inside allowlistRoots')
  }
  const env = host.getSentinelEnv()
  const platform = env.platform ?? process.platform
  if (isSensitivePath(probeWs, env)) {
    throw new Error(`workspace_file_tail targetWorkspace is a sensitive path: ${probeWs}`)
  }
  if (!isPathWithinAnyRoot(probeWs, host.getAllowlistRoots(), platform)) {
    throw new Error(`workspace_file_tail targetWorkspace "${probeWs}" is outside allowlistRoots`)
  }
  return { ...probe, targetWorkspace: probeWs }
}

async function emitCommitmentReceipt(
  host: CompanionToolsHost,
  sessionId: string,
  commitment: CommitmentItem,
  action: 'create' | 'update',
): Promise<CompanionCard> {
  const checkIntervalMinutes =
    commitment.triggerSpec.reminderPolicy?.checkIntervalMinutes ??
    commitment.triggerSpec.checkIntervalMinutes ??
    host.m3Store.getCompanionMeta().checkIntervalMinutes
  const scopeLabel = extractScopeLabel(commitment)
  const dailyTime = commitment.triggerSpec.dailyTime
  const intervalLabel = dailyTime ? `每天 ${dailyTime}` : formatIntervalLabel(checkIntervalMinutes)
  const rawStatement = commitment.statement.replace(/\s+/g, ' ').trim()
  const shortStatement = rawStatement.length > 60 ? `${rawStatement.slice(0, 60)}…` : rawStatement
  const title = action === 'update' ? `已更新跟进：${shortStatement}` : `已开始跟进：${shortStatement}`
  const summary = `范围：${scopeLabel} · ${intervalLabel}`
  const turn = host.getCurrentTurnNumber?.(sessionId)

  const receiptCard = await persistCompanionCard(host, sessionId, {
    kind: 'commitment_receipt',
    commitmentId: commitment.id,
    ...(commitment.matterId ? { matterId: commitment.matterId } : {}),
    ...(turn !== undefined ? { turn } : {}),
    title,
    summary,
    ...(commitment.targetWorkspace ? { targetWorkspace: commitment.targetWorkspace } : {}),
    payload: {
      checkIntervalMinutes,
      ...(dailyTime ? { dailyTime } : {}),
      scopeLabel,
    },
  })

  await appendTimelineEvent(host.m3Store, {
    kind: 'commitment_created',
    title,
    detail: summary,
    sourceLabel: '来自这段对话',
    commitmentId: commitment.id,
    ...(commitment.matterId ? { matterId: commitment.matterId } : {}),
    notifiedUser: true,
    createdAt: commitment.updatedAt,
  })

  return receiptCard
}

async function linkTaskCardToMatter(
  host: CompanionToolsHost,
  matterId: string,
  taskCardId: string,
): Promise<void> {
  const existing = host.m3Store.table('matters').get(matterId)
  if (!existing) return
  if (existing.linkedTaskCardIds.includes(taskCardId)) return
  const nowIso = new Date().toISOString()
  await host.m3Store.table('matters').update(matterId, (cur: MatterItem) => ({
    ...cur,
    linkedTaskCardIds: Array.from(new Set([...cur.linkedTaskCardIds, taskCardId])),
    lastActivityAt: nowIso,
    updatedAt: nowIso,
  }))
}

async function linkCommitmentToMatter(
  host: CompanionToolsHost,
  matterId: string,
  commitmentId: string,
): Promise<void> {
  const existing = host.m3Store.table('matters').get(matterId)
  if (!existing) return
  if (existing.linkedCommitmentIds.includes(commitmentId)) return
  const nowIso = new Date().toISOString()
  await host.m3Store.table('matters').update(matterId, (cur: MatterItem) => ({
    ...cur,
    linkedCommitmentIds: Array.from(new Set([...cur.linkedCommitmentIds, commitmentId])),
    lastActivityAt: nowIso,
    updatedAt: nowIso,
  }))
}

async function syncMemoryToKbIfRequested(
  host: CompanionToolsHost,
  sessionId: string,
  record: { id: string; canonicalKey: string; title: string; summary: string; content: string; updatedAt: string },
  opts: {
    syncToKb?: boolean
    suggestedTarget?: z.infer<typeof kbSuggestedTargetSchema>
    emitKbAuthCard?: boolean
  },
): Promise<{
  kb?: Awaited<ReturnType<WikiKnowledgeBridge['writeCandidate']>>
  card?: CompanionCard
}> {
  if (!opts.syncToKb || !host.wikiBridge) {
    return {}
  }

  const kb = await host.wikiBridge.writeCandidate({
    memoryId: record.id,
    sourceRef: `companion:${sessionId}`,
    topicKey: record.canonicalKey,
    suggestedTarget: opts.suggestedTarget ?? 'knowledge',
    title: record.title,
    body: record.content || record.summary,
    observedAt: record.updatedAt,
  })

  let card: CompanionCard | undefined
  if (kb.status === 'needs_authorization' && opts.emitKbAuthCard) {
    card = await persistCompanionCard(host, sessionId, {
      kind: 'kb_auth',
      title: `Allow saving "${record.title}" to knowledge base candidates?`,
      summary:
        'External knowledge base candidate writes are not authorized yet. Approve once to enable writing only under candidates/.',
      payload: {
        memoryId: record.id,
        topicKey: record.canonicalKey,
        suggestedTarget: opts.suggestedTarget ?? 'knowledge',
      },
    })
  }

  return { kb, ...(card ? { card } : {}) }
}

function findMatchingApprovalCard(
  host: CompanionToolsHost,
  sessionId: string,
  kind: 'l2_confirm' | 'l3_confirm',
  targetWorkspace: string | undefined,
  turnEpoch: { seq: number; startedAtMs: number } | undefined,
  platform: NodeJS.Platform,
): { openCard?: CompanionCard; rejectedCard?: CompanionCard } {
  const normalizedWs = targetWorkspace ? normalizeFsPath(targetWorkspace, platform) : undefined
  const cards = host.m3Store
    .table('companion_cards')
    .list()
    .filter((c) => {
      if (c.sessionId !== sessionId || c.kind !== kind) return false
      if (!normalizedWs || !c.targetWorkspace) return true
      return normalizeFsPath(c.targetWorkspace, platform) === normalizedWs
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const openCard = cards.find((c) => c.status === 'open')
  const nowMs = Date.now()
  const rejectedCard = cards.find((c) => {
    if (c.status !== 'dismissed' || c.resolution !== 'reject') return false
    const resolvedMs = Date.parse(c.resolvedAt ?? c.createdAt)
    if (turnEpoch && turnEpoch.seq > 0) {
      if (c.payload?.turnEpochSeq === turnEpoch.seq) return true
      if (turnEpoch.startedAtMs > 0 && Number.isFinite(resolvedMs) && resolvedMs >= turnEpoch.startedAtMs) {
        return true
      }
      return false
    }
    return Number.isFinite(resolvedMs) && nowMs - resolvedMs <= RECENT_REJECT_FALLBACK_WINDOW_MS
  })

  return { openCard, rejectedCard }
}

function buildCompanionToolDefinitions(
  agentCtx: Context,
  boundSessionId: string,
  host: CompanionToolsHost,
): DshToolDefinition[] {
  const output = makeToolOutput()
  const turnTargetDispatches = new Map<
    string,
    { attempts: number; lastTaskCardId?: string; lastRunId?: string }
  >()
  const turnTotalDispatches = new Map<string, number>()

  return [
    {
      name: 'dafeiyu_manage_matter',
      description:
        'Create, list, update, snooze, or close long-term MatterItems (the single user-facing source of truth). Closing cascades to linked commitments and non-running linked task cards while keeping running tasks alive.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'list', 'update', 'snooze', 'close'] },
          id: { type: 'string' },
          title: { type: 'string' },
          summary: { type: 'string' },
          projectId: { type: 'string' },
          targetWorkspace: { type: 'string' },
          state: {
            oneOf: [
              {
                type: 'string',
                enum: ['active', 'waiting_external', 'blocked', 'snoozed', 'done', 'dropped'],
              },
              {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['active', 'waiting_external', 'blocked', 'snoozed', 'done', 'dropped'],
                },
              },
            ],
          },
          waitingOn: { type: 'string' },
          nextStep: { type: 'string' },
          snoozeUntil: { type: 'string' },
          linkedTaskCardIds: { type: 'array', items: { type: 'string' } },
          linkedCommitmentIds: { type: 'array', items: { type: 'string' } },
          linkedSourceRefs: { type: 'array', items: { type: 'string' } },
          limit: { type: 'number' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = manageMatterArgsSchema.parse(rawArgs)

        if (args.action === 'list') {
          const matters = await host.memory.listMatters({
            state: args.state,
            projectId: args.projectId,
            limit: args.limit,
          })
          return { matters }
        }

        if (args.action === 'create') {
          if (!args.title) {
            throw new Error('title is required for dafeiyu_manage_matter(create)')
          }
          const singleState = Array.isArray(args.state) ? args.state[0] : args.state
          const matter = await host.memory.upsertMatter({
            id: args.id,
            title: args.title,
            summary: args.summary ?? args.title,
            projectId: args.projectId,
            targetWorkspace: args.targetWorkspace,
            state: singleState,
            waitingOn: args.waitingOn,
            nextStep: args.nextStep,
            snoozeUntil: args.snoozeUntil,
            linkedTaskCardIds: args.linkedTaskCardIds,
            linkedCommitmentIds: args.linkedCommitmentIds,
            linkedSourceRefs: args.linkedSourceRefs,
          })
          return { matter }
        }

        if (!args.id) {
          throw new Error(`id is required for dafeiyu_manage_matter(${args.action})`)
        }

        if (args.action === 'update') {
          const existing = host.m3Store.table('matters').get(args.id)
          if (!existing) {
            throw new Error(`Matter "${args.id}" not found`)
          }
          const singleState = Array.isArray(args.state) ? args.state[0] : args.state
          const matter = await host.memory.upsertMatter({
            id: existing.id,
            title: args.title ?? existing.title,
            summary: args.summary ?? existing.summary,
            projectId: args.projectId,
            targetWorkspace: args.targetWorkspace,
            state: singleState,
            waitingOn: args.waitingOn,
            nextStep: args.nextStep,
            snoozeUntil: args.snoozeUntil,
            linkedTaskCardIds: args.linkedTaskCardIds,
            linkedCommitmentIds: args.linkedCommitmentIds,
            linkedSourceRefs: args.linkedSourceRefs,
          })
          return { matter }
        }

        if (args.action === 'snooze') {
          if (!args.snoozeUntil || Number.isNaN(Date.parse(args.snoozeUntil))) {
            throw new Error('A valid ISO snoozeUntil timestamp is required for snooze')
          }
          const matter = await host.memory.transitionMatterState(args.id, 'snoozed', {
            snoozeUntil: args.snoozeUntil,
            summary: args.summary,
            nextStep: args.nextStep,
          })
          if (!matter) {
            throw new Error(`Matter "${args.id}" not found`)
          }
          return { matter }
        }

        // action === 'close'
        const existing = host.m3Store.table('matters').get(args.id)
        if (!existing) {
          throw new Error(`Matter "${args.id}" not found`)
        }
        const singleState = Array.isArray(args.state) ? args.state[0] : args.state
        const targetState: 'done' | 'dropped' = singleState === 'dropped' ? 'dropped' : 'done'
        const matter = (await host.memory.transitionMatterState(existing.id, targetState, {
          summary: args.summary,
          nextStep: args.nextStep,
        }))!

        // Cascade linked commitments (from both matter.linkedCommitmentIds and commitment.matterId).
        const targetCommitmentState = targetState === 'done' ? 'fulfilled' : 'cancelled'
        const linkedCommitments = new Set<string>(matter.linkedCommitmentIds)
        for (const cmt of host.m3Store.table('commitments').list()) {
          if (cmt.matterId === matter.id) {
            linkedCommitments.add(cmt.id)
          }
        }
        const closedCommitmentIds: string[] = []
        for (const cmtId of linkedCommitments) {
          const cmt = host.m3Store.table('commitments').get(cmtId)
          if (!cmt || !OPEN_COMMITMENT_STATES.has(cmt.state)) continue
          await host.memory.transitionCommitmentState(cmtId, targetCommitmentState)
          closedCommitmentIds.push(cmtId)
        }

        // Cascade non-running linked TaskCards; leave active running TaskCards alive with a warning.
        const closedTaskCardIds: string[] = []
        const runningTaskCardIds: string[] = []
        for (const cardId of matter.linkedTaskCardIds) {
          const card = host.getTaskCard(cardId)
          if (!card || TERMINAL_CARD_STATUSES.has(card.status)) continue

          const runs = host.listTaskRuns?.(card.id) ?? []
          const hasRunningRun =
            card.status === 'running' || runs.some((r) => r.status === 'running')
          if (hasRunningRun) {
            runningTaskCardIds.push(card.id)
            continue
          }

          if (runs.some((r) => r.status === 'queued')) {
            await host.cancelTask(card.id)
            closedTaskCardIds.push(card.id)
            continue
          }

          const desiredCardStatus: TaskCardStatus =
            targetState === 'done' && !CANCEL_ONLY_CLOSE_STATUSES.has(card.status)
              ? 'done'
              : 'cancelled'
          await host.updateTaskCardStatus(card.id, desiredCardStatus)
          closedTaskCardIds.push(card.id)
        }

        return {
          matter,
          closedCommitmentIds,
          closedTaskCardIds,
          runningTaskCardIds,
          ...(runningTaskCardIds.length > 0
            ? {
                warning: `${runningTaskCardIds.length} linked task(s) are still running and were left active. Cancel them explicitly if desired.`,
              }
            : {}),
        }
      },
    },
    {
      name: 'dafeiyu_manage_commitment',
      description:
        'Create, update, list, pause, resume, cancel, or fulfill scoped user commitments, watch conditions, and fixed-time daily work recaps. For a daily work summary (e.g. "每天晚上十点帮我总结今天的工作"), pass kind="daily_recap" and dailyTime="22:00" (24h HH:MM in user timezone). When watching project log files, set probe={ kind: "workspace_file_tail", targetWorkspace, fileGlobs } and checkIntervalMinutes. Never enables global background proactive monitoring.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'update', 'list', 'pause', 'resume', 'cancel', 'fulfill'],
          },
          id: { type: 'string' },
          actor: { type: 'string', enum: ['user_asked', 'companion_promised'] },
          statement: { type: 'string' },
          kind: {
            type: 'string',
            enum: [
              'watch_condition',
              'follow_up_reminder',
              'deferred_action',
              'recurring_check',
              'daily_recap',
            ],
          },
          projectId: { type: 'string' },
          targetWorkspace: { type: 'string' },
          matterId: { type: 'string' },
          conditionSummary: { type: 'string' },
          keywords: { type: 'array', items: { type: 'string' } },
          sourceIds: { type: 'array', items: { type: 'string' } },
          checkIntervalMinutes: { type: 'number' },
          dueAt: { type: 'string' },
          dailyTime: {
            type: 'string',
            description:
              'Optional fixed daily time in 24-hour HH:MM format (e.g. "22:00") evaluated in the user timezone for daily_recap or recurring daily check-ins.',
          },
          actionPolicy: { type: 'string', enum: ['notify_only', 'verify_readonly_then_notify'] },
          probe: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['activity_sources', 'workspace_file_tail'] },
              targetWorkspace: { type: 'string' },
              fileGlobs: { type: 'array', items: { type: 'string' } },
              maxBytesPerRead: { type: 'number' },
            },
            required: ['kind'],
            additionalProperties: false,
          },
          state: {
            oneOf: [
              { type: 'string', enum: ['active', 'paused', 'fulfilled', 'cancelled', 'expired'] },
              {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['active', 'paused', 'fulfilled', 'cancelled', 'expired'],
                },
              },
            ],
          },
          limit: { type: 'number' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const caller = assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = manageCommitmentArgsSchema.parse(rawArgs)

        // Single-delegation invariant: NEVER mutate companion_meta.globalBgProactiveEnabled.
        if (args.action === 'list') {
          const commitments = await host.memory.listCommitments({
            state: args.state,
            projectId: args.projectId,
            matterId: args.matterId,
            limit: args.limit,
          })
          return { commitments }
        }

        if (args.action === 'create') {
          if (!args.statement) {
            throw new Error('statement is required for dafeiyu_manage_commitment(create)')
          }
          if (args.dueAt && Number.isNaN(Date.parse(args.dueAt))) {
            throw new Error(`Invalid dueAt ISO timestamp: "${args.dueAt}"`)
          }
          let normalizedDailyTime: string | undefined
          if (args.dailyTime !== undefined) {
            const parsed = normalizeDailyTime(args.dailyTime)
            if (!parsed) {
              throw new Error(`Invalid dailyTime "${args.dailyTime}": expected 24-hour HH:MM`)
            }
            normalizedDailyTime = parsed
          } else if (args.kind === 'daily_recap') {
            normalizedDailyTime = '22:00'
          }

          const probe = validateWorkspaceFileTailProbe(host, args.probe, args.targetWorkspace)

          const commitment = await host.memory.upsertCommitment({
            id: args.id,
            actor: args.actor ?? 'user_asked',
            statement: args.statement,
            kind: args.kind ?? 'watch_condition',
            projectId: args.projectId,
            targetWorkspace: args.targetWorkspace ?? probe?.targetWorkspace,
            matterId: args.matterId,
            actionPolicy:
              args.actionPolicy ??
              (args.kind === 'daily_recap' ? 'notify_only' : 'verify_readonly_then_notify'),
            triggerSpec: {
              conditionSummary: args.conditionSummary ?? args.statement,
              ...(args.keywords ? { keywords: args.keywords } : {}),
              ...(args.sourceIds ? { sourceIds: args.sourceIds } : {}),
              ...(args.checkIntervalMinutes !== undefined
                ? { checkIntervalMinutes: args.checkIntervalMinutes }
                : {}),
              ...(args.dueAt ? { dueAt: args.dueAt } : {}),
              ...(normalizedDailyTime ? { dailyTime: normalizedDailyTime } : {}),
              ...(probe ? { probe } : {}),
            },
          })

          if (args.matterId) {
            await linkCommitmentToMatter(host, args.matterId, commitment.id)
          }
          const receiptCard = await emitCommitmentReceipt(host, caller.sessionId, commitment, 'create')

          return {
            commitment,
            receiptCard,
            globalBgProactiveEnabled: host.m3Store.getCompanionMeta().globalBgProactiveEnabled,
          }
        }

        if (args.action === 'update') {
          if (!args.id) {
            throw new Error('id is required for dafeiyu_manage_commitment(update)')
          }
          const existing = host.m3Store.table('commitments').get(args.id)
          if (!existing) {
            throw new Error(`Commitment "${args.id}" not found`)
          }
          if (args.dueAt && Number.isNaN(Date.parse(args.dueAt))) {
            throw new Error(`Invalid dueAt ISO timestamp: "${args.dueAt}"`)
          }
          let normalizedDailyTime: string | undefined
          if (args.dailyTime !== undefined) {
            const parsed = normalizeDailyTime(args.dailyTime)
            if (!parsed) {
              throw new Error(`Invalid dailyTime "${args.dailyTime}": expected 24-hour HH:MM`)
            }
            normalizedDailyTime = parsed
          }

          const fallbackWs = args.targetWorkspace ?? existing.targetWorkspace
          const probe = args.probe
            ? validateWorkspaceFileTailProbe(host, args.probe, fallbackWs)
            : existing.triggerSpec.probe

          const commitment = await host.memory.upsertCommitment({
            id: existing.id,
            actor: args.actor ?? existing.actor,
            statement: args.statement ?? existing.statement,
            kind: args.kind ?? existing.kind,
            projectId: args.projectId ?? existing.projectId,
            targetWorkspace: args.targetWorkspace ?? probe?.targetWorkspace ?? existing.targetWorkspace,
            matterId: args.matterId ?? existing.matterId,
            actionPolicy: args.actionPolicy ?? existing.actionPolicy,
            state: existing.state,
            lastCheckedAt: existing.lastCheckedAt,
            triggerSpec: {
              ...existing.triggerSpec,
              conditionSummary: args.conditionSummary ?? existing.triggerSpec.conditionSummary,
              ...(args.keywords !== undefined ? { keywords: args.keywords } : {}),
              ...(args.sourceIds !== undefined ? { sourceIds: args.sourceIds } : {}),
              ...(args.checkIntervalMinutes !== undefined
                ? { checkIntervalMinutes: args.checkIntervalMinutes }
                : {}),
              ...(args.dueAt !== undefined ? { dueAt: args.dueAt } : {}),
              ...(normalizedDailyTime !== undefined ? { dailyTime: normalizedDailyTime } : {}),
              ...(probe ? { probe } : {}),
            },
          })

          if (commitment.matterId) {
            await linkCommitmentToMatter(host, commitment.matterId, commitment.id)
          }
          const receiptCard = await emitCommitmentReceipt(host, caller.sessionId, commitment, 'update')

          return {
            commitment,
            receiptCard,
            globalBgProactiveEnabled: host.m3Store.getCompanionMeta().globalBgProactiveEnabled,
          }
        }

        if (!args.id) {
          throw new Error(`id is required for dafeiyu_manage_commitment(${args.action})`)
        }
        const nextState =
          args.action === 'pause'
            ? 'paused'
            : args.action === 'resume'
              ? 'active'
              : args.action === 'cancel'
                ? 'cancelled'
                : 'fulfilled'
        const commitment = await host.memory.transitionCommitmentState(args.id, nextState)
        if (!commitment) {
          throw new Error(`Commitment "${args.id}" not found`)
        }

        const timelineKind =
          args.action === 'pause'
            ? 'commitment_paused'
            : args.action === 'resume'
              ? 'commitment_resumed'
              : 'commitment_ended'
        const verb =
          args.action === 'pause'
            ? '已暂停跟进'
            : args.action === 'resume'
              ? '已恢复跟进'
              : args.action === 'cancel'
                ? '已取消跟进'
                : '已完成跟进'
        await appendTimelineEvent(host.m3Store, {
          kind: timelineKind,
          title: `${verb}：${commitment.statement}`,
          sourceLabel: '来自这段对话',
          commitmentId: commitment.id,
          ...(commitment.matterId ? { matterId: commitment.matterId } : {}),
          notifiedUser: true,
          createdAt: commitment.updatedAt,
        })

        return {
          commitment,
          globalBgProactiveEnabled: host.m3Store.getCompanionMeta().globalBgProactiveEnabled,
        }
      },
    },
    {
      name: 'dafeiyu_memory_recall',
      description:
        'Recall relevant records from the 5-layer companion memory plus optional confirmed external Wiki snippets.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          layer: { type: 'string', enum: ['user', 'project', 'matter', 'commitment', 'episodic'] },
          projectId: { type: 'string' },
          limit: { type: 'number' },
          includeWiki: { type: 'boolean' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = memoryRecallArgsSchema.parse(rawArgs)
        const res = await host.memory.recall({
          text: args.query,
          layers: args.layer ? [args.layer] : undefined,
          projectId: args.projectId,
          limit: args.limit,
          includeWiki: args.includeWiki,
        })
        return {
          query: args.query,
          memories: res.memories,
          byLayer: res.byLayer,
          matters: res.matters,
          commitments: res.commitments,
          wikiSnippets: res.wikiSnippets,
        }
      },
    },
    {
      name: 'dafeiyu_memory_write',
      description:
        'Write, correct (supersede), or forget companion memories. Live-chat writes are always attributed as companion_chat; locked memories and tombstones are host-verified against the current user turn utterance and may return needs_clarification with lockedCandidates. Use sourceExcerpt to store raw quotes separately from summary. Optionally stages a candidate in the external Wiki bridge only after explicit write authorization.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['write', 'correct', 'forget'] },
          layer: { type: 'string', enum: ['user', 'project', 'matter', 'commitment', 'episodic'] },
          category: { type: 'string', enum: ['identity', 'preference', 'project', 'experience'] },
          speakerAttribution: {
            type: 'string',
            enum: ['user_explicit', 'observed_work', 'assistant_inference'],
          },
          contradictsMemoryId: { type: 'string' },
          sourceExcerpt: { type: 'string' },
          allowOverrideTombstone: { type: 'boolean' },
          key: { type: 'string' },
          title: { type: 'string' },
          summary: { type: 'string' },
          content: { type: 'string' },
          projectId: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          rootPaths: { type: 'array', items: { type: 'string' } },
          importance: { type: 'string', enum: ['low', 'normal', 'high'] },
          oldId: { type: 'string' },
          id: { type: 'string' },
          hardDelete: { type: 'boolean' },
          syncToKb: { type: 'boolean' },
          suggestedTarget: {
            type: 'string',
            enum: ['projects', 'decisions', 'lessons', 'people', 'knowledge'],
          },
          emitKbAuthCard: { type: 'boolean' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const caller = assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = memoryWriteArgsSchema.parse(rawArgs)
        const effectiveContent = args.sourceExcerpt?.trim() ? args.sourceExcerpt : args.content
        const latestUserUtterance = host.getLatestUserUtterance?.(caller.sessionId)

        if (args.action === 'forget') {
          const targetId = args.oldId ?? args.id
          if (!targetId) {
            throw new Error('oldId is required for dafeiyu_memory_write(forget)')
          }
          const target = host.m3Store.table('memories').get(targetId)
          if (target?.status === 'active' && target.userLocked === true) {
            if (caller.turnOrigin !== 'user') {
              return {
                status: 'skipped_user_locked',
                action: 'skipped_user_locked',
                forgotten: false,
                id: targetId,
              }
            }
            const activeLockedRecords = host.m3Store
              .table('memories')
              .list()
              .filter((rec) => rec.status === 'active' && rec.userLocked === true)
            const forgetCheck = verifyLockedMemoryForgetIntent(
              latestUserUtterance,
              target,
              activeLockedRecords,
            )
            if (!forgetCheck.allowed) {
              return {
                status: 'needs_clarification',
                action: 'needs_clarification',
                forgotten: false,
                id: targetId,
                lockedCandidates: forgetCheck.lockedCandidates,
              }
            }
          }
          const effectiveHardDelete = target?.userLocked === true ? false : args.hardDelete
          const res = await host.memory.forgetMemory(targetId, { hardDelete: effectiveHardDelete })
          return {
            status: res.forgotten ? 'forgotten' : 'not_found',
            forgotten: res.forgotten,
            id: targetId,
          }
        }

        if (args.action === 'correct') {
          const targetId = args.oldId ?? args.id
          if (!targetId) {
            throw new Error('oldId is required for dafeiyu_memory_write(correct)')
          }
          if (!args.summary) {
            throw new Error('summary is required for dafeiyu_memory_write(correct)')
          }
          let corrected: Awaited<ReturnType<MemoryEngine['correctMemory']>>
          try {
            corrected = await host.memory.correctMemory(targetId, {
              title: args.title,
              summary: args.summary,
              content: effectiveContent,
              speakerAttribution: args.speakerAttribution,
              allowOverrideTombstone: args.allowOverrideTombstone,
              sourceRef: `companion:${caller.sessionId}`,
              sourceKind: 'companion_chat',
              latestUserUtterance,
              turnOrigin: caller.turnOrigin,
            })
          } catch (err) {
            if (err instanceof MemoryLockedError) {
              return {
                status: err.action,
                action: err.action,
                record: null,
                ...(err.lockedCandidates.length > 0
                  ? { lockedCandidates: err.lockedCandidates }
                  : {}),
              }
            }
            if (err instanceof MemoryTombstoneError) {
              return {
                status: err.action,
                action: err.action,
                record: null,
              }
            }
            throw err
          }
          const kbRes = await syncMemoryToKbIfRequested(host, caller.sessionId, corrected.current, {
            syncToKb: args.syncToKb,
            suggestedTarget: args.suggestedTarget,
            emitKbAuthCard: args.emitKbAuthCard,
          })
          return {
            status: kbRes.kb ? kbRes.kb.status : 'corrected',
            superseded: corrected.superseded,
            record: corrected.current,
            ...(kbRes.kb ? { kb: kbRes.kb } : {}),
            ...(kbRes.card ? { card: kbRes.card } : {}),
          }
        }

        // action === 'write'
        if (!args.layer) {
          throw new Error('layer is required for dafeiyu_memory_write(write)')
        }
        if (!args.summary) {
          throw new Error('summary is required for dafeiyu_memory_write(write)')
        }
        const writeRes = await host.memory.writeMemory({
          layer: args.layer,
          canonicalKey: args.key,
          category: args.category,
          speakerAttribution: args.speakerAttribution,
          contradictsMemoryId: args.contradictsMemoryId,
          allowOverrideTombstone: args.allowOverrideTombstone,
          title: args.title ?? args.summary.slice(0, 60),
          summary: args.summary,
          content: effectiveContent,
          projectId: args.projectId,
          aliases: args.aliases,
          rootPaths: args.rootPaths,
          importance: args.importance,
          sourceKind: 'companion_chat',
          sourceRef: `companion:${caller.sessionId}`,
          userConfirmed: false,
          latestUserUtterance,
          turnOrigin: caller.turnOrigin,
        })

        if (!writeRes.record) {
          return {
            status: writeRes.action,
            action: writeRes.action,
            record: null,
            ...(writeRes.lockedCandidates && writeRes.lockedCandidates.length > 0
              ? { lockedCandidates: writeRes.lockedCandidates }
              : {}),
          }
        }

        const kbRes = await syncMemoryToKbIfRequested(host, caller.sessionId, writeRes.record, {
          syncToKb: args.syncToKb,
          suggestedTarget: args.suggestedTarget,
          emitKbAuthCard: args.emitKbAuthCard,
        })
        return {
          status: kbRes.kb ? kbRes.kb.status : writeRes.action,
          action: writeRes.action,
          record: writeRes.record,
          ...(kbRes.kb ? { kb: kbRes.kb } : {}),
          ...(kbRes.card ? { card: kbRes.card } : {}),
        }
      },
    },
    {
      name: 'dafeiyu_dispatch_task',
      description:
        'Dispatch a background worker task (default engine="dsh"; avoid unconfigured codex/agy) bound to an unambiguous targetWorkspace and gated by Sentinel L0-L4 permissions. Use permissionLevel="L0" for read-only inspection, "L1" for running local tests/typecheck/lint, "L2" for editing code files (triggers ONE host approval card automatically — do not emit another card), "L3" for git commit/push/PR. To answer a paused worker question (waiting_human), pass answerTaskCardId and the user\'s answer in prompt. If the user\'s latest message did not specify which project to target and multiple workspaces exist, omit cwd or ask the user first instead of guessing from an earlier turn.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          engine: { type: 'string', enum: ['dsh', 'codex', 'agy'] },
          cwd: { type: 'string' },
          projectHint: { type: 'string' },
          permissionLevel: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
          explicitConfirmation: { type: 'boolean' },
          matterId: { type: 'string' },
          commitmentId: { type: 'string' },
          commandPreview: {
            type: 'string',
            description:
              'Optional exact shell command preview ONLY when executing an exact shell command (e.g. "npm test", "git commit -m ..."). Omit for natural-language descriptions.',
          },
          answerTaskCardId: {
            type: 'string',
            description:
              'Optional ID of a waiting_human TaskCard whose pending question is being answered by the user; puts the user answer in prompt and resumes that worker.',
          },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const caller = assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = dispatchTaskArgsSchema.parse(rawArgs)

        if (args.answerTaskCardId) {
          if (caller.turnOrigin !== 'user') {
            return {
              status: 'denied',
              ruleId: 'SYSTEM_TURN_ANSWER_DENIED',
              reason: 'Background system turns cannot answer human-required task questions.',
              taskCardId: args.answerTaskCardId,
            }
          }
          if (!host.answerTaskQuestion) {
            throw new Error('Answering worker questions is unavailable on this host')
          }
          const run = await host.answerTaskQuestion(args.answerTaskCardId, args.prompt)
          const card = host.getTaskCard(args.answerTaskCardId)
          return {
            status: 'answered',
            taskCardId: args.answerTaskCardId,
            ...(card ? { card: projectTaskCardForTool(card) } : {}),
            run: projectTaskRunForTool(run),
          }
        }
        const allowlistRoots = host.getAllowlistRoots()
        const turnEpoch = host.getCurrentTurnEpoch?.(caller.sessionId)

        let targetWorkspace = args.cwd?.trim()
        if (!targetWorkspace) {
          const allCandidates = await resolveWorkspaceCandidates(host, allowlistRoots)
          const hintLower = args.projectHint?.trim().toLowerCase()
          const matched = hintLower
            ? allCandidates.filter((c) => matchWorkspaceCandidate(c, hintLower))
            : allCandidates

          if (matched.length !== 1) {
            const candidates = matched.length > 0 ? matched : allCandidates
            return {
              status: 'needs_disambiguation',
              reason: hintLower
                ? matched.length === 0
                  ? `No project workspace matched "${args.projectHint}". Ask the user to pick one or specify cwd.`
                  : `Multiple project workspaces matched "${args.projectHint}". Ask the user to clarify.`
                : candidates.length === 0
                  ? 'No project workspace is known yet. Ask the user to specify cwd.'
                  : 'Multiple project workspaces exist and cwd was omitted. Ask the user which project to target.',
              candidates,
            }
          }
          targetWorkspace = matched[0]!.cwd
        }

        const requestedLevel: PermissionLevel = args.permissionLevel ?? 'L0'
        const effectiveCommandPreview =
          (requestedLevel === 'L0' || requestedLevel === 'L1') &&
          isProseDescriptionNotShellCommand(args.commandPreview)
            ? undefined
            : args.commandPreview
        const sentinelEnv = host.getSentinelEnv()
        const platform = sentinelEnv.platform ?? process.platform

        // Evaluate first without any confirmation or token so effective level reflects commandPreview
        // and we never trust LLM-supplied explicitConfirmation booleans for L2 or L3.
        let decision = host.sentinel.evaluateTieredExecution({
          level: requestedLevel,
          turnOrigin: caller.turnOrigin,
          targetWorkspace,
          allowlistRoots,
          command: effectiveCommandPreview,
          explicitlyConfirmed: false,
          accessMode: caller.accessMode,
          env: sentinelEnv,
        })

        // Hard-deny L4 regardless of approval token or danger-full-access: background task dispatch only maps L0-L3.
        if (decision.action === 'deny' || decision.level === 'L4') {
          return {
            status: 'denied',
            level: decision.level,
            reason: decision.reason ?? 'L4 operations cannot be dispatched via companion task tool',
            ruleId: decision.code ?? 'L4_DENIED',
            targetWorkspace,
          }
        }

        if (
          decision.action === 'ask' &&
          (decision.code === 'L2_CONFIRMATION_REQUIRED' || decision.code === 'L3_APPROVAL_REQUIRED')
        ) {
          const approvalToken = host.getPerActionApprovalToken?.({
            sessionId: caller.sessionId,
            level: decision.level,
            targetWorkspace,
            command: args.commandPreview,
          })
          if (approvalToken) {
            decision = host.sentinel.evaluateTieredExecution({
              level: requestedLevel,
              turnOrigin: caller.turnOrigin,
              targetWorkspace,
              allowlistRoots,
              command: args.commandPreview,
              explicitlyConfirmed: decision.level === 'L2',
              perActionApprovalToken: approvalToken,
              accessMode: caller.accessMode,
              env: sentinelEnv,
            })
            if (decision.action === 'deny' || decision.level === 'L4') {
              return {
                status: 'denied',
                level: decision.level,
                reason:
                  decision.reason ?? 'L4 operations cannot be dispatched via companion task tool',
                ruleId: decision.code ?? 'L4_DENIED',
                targetWorkspace,
              }
            }
          }
        }

        if (decision.action === 'ask') {
          let cardId: string | undefined
          if (
            caller.turnOrigin === 'user' &&
            caller.sessionId &&
            (decision.code === 'L2_CONFIRMATION_REQUIRED' ||
              decision.code === 'L3_APPROVAL_REQUIRED')
          ) {
            const cardKind: 'l2_confirm' | 'l3_confirm' =
              decision.level === 'L3' ? 'l3_confirm' : 'l2_confirm'
            const { openCard, rejectedCard } = findMatchingApprovalCard(
              host,
              caller.sessionId,
              cardKind,
              targetWorkspace,
              turnEpoch,
              platform,
            )
            if (rejectedCard) {
              return {
                status: 'denied',
                level: decision.level,
                ruleId: 'USER_REJECTED_IN_TURN',
                rejectedCardId: rejectedCard.id,
                targetWorkspace,
                reason:
                  'User already rejected this modification request in the current turn. Acknowledge the cancellation and do not re-prompt or emit another approval card.',
              }
            }
            if (openCard) {
              cardId = openCard.id
            } else {
              const title =
                args.title ??
                (decision.level === 'L3'
                  ? '需要批准执行 L3 操作'
                  : '需要确认执行 L2 修改')
              const summary =
                decision.reason ??
                `${decision.level} operation requires explicit approval`
              const card = await persistCompanionCard(host, caller.sessionId, {
                kind: cardKind,
                title,
                summary,
                matterId: args.matterId,
                commitmentId: args.commitmentId,
                permissionLevel: decision.level,
                targetWorkspace,
                payload: {
                  prompt: args.prompt,
                  ...(args.title !== undefined ? { title: args.title } : {}),
                  ...(args.description !== undefined ? { description: args.description } : {}),
                  engine: args.engine ?? 'dsh',
                  targetWorkspace,
                  ...(turnEpoch ? { turnEpochSeq: turnEpoch.seq } : {}),
                  ...(args.commandPreview !== undefined
                    ? { commandPreview: args.commandPreview }
                    : {}),
                },
              })
              cardId = card.id
            }
          }
          return {
            status: 'needs_approval',
            level: decision.level,
            reason: decision.reason ?? `${decision.level} operation requires explicit approval`,
            targetWorkspace,
            ...(decision.code ? { code: decision.code } : {}),
            ...(cardId
              ? {
                  cardId,
                  approvalCardAlreadyShown: true,
                  note: `An open approval card (${cardId}) has already been shown to the user; do not call dafeiyu_emit_card again for this request.`,
                }
              : {}),
          }
        }

        const permissionTier =
          decision.level === 'L0' || decision.level === 'L1' ? 'readonly' : 'workspace-write'
        const engine = args.engine ?? 'dsh'
        const normalizedWs = normalizeFsPath(targetWorkspace, platform)

        // 1. Pre-dispatch executor availability check: avoid creating orphan TaskCards or spam AttentionItems.
        if (host.probeExecutor) {
          const probe = await host.probeExecutor(engine)
          if (!probe.available) {
            const availableEngines: string[] = []
            for (const candidate of ALL_DISPATCH_ENGINES) {
              if (candidate === engine) continue
              const res = await host.probeExecutor(candidate).catch(() => ({ available: false }))
              if (res.available) availableEngines.push(candidate)
            }
            return {
              status: 'engine_unavailable',
              engine,
              availableEngines,
              targetWorkspace,
              reason:
                probe.reason ?? `Engine "${engine}" is not configured or unavailable on this host`,
              ...(probe.setupHint ? { setupHint: probe.setupHint } : {}),
              note:
                availableEngines.length > 0
                  ? `Engine "${engine}" is unavailable. Do NOT retry it; use one of [${availableEngines.join(', ')}] instead or report this clearly.`
                  : `Engine "${engine}" is unavailable and no fallback engine is configured. Report this clearly without retrying.`,
            }
          }
        }

        // 2. Deduplicate against active (running/queued) runs on the same engine + workspace + tier.
        if (host.listTaskCards && host.listTaskRuns) {
          for (const existingCard of host.listTaskCards()) {
            if (existingCard.engine !== engine) continue
            if (!existingCard.cwd || normalizeFsPath(existingCard.cwd, platform) !== normalizedWs) {
              continue
            }
            const runs = host.listTaskRuns(existingCard.id)
            const activeRun = runs.find(
              (r) =>
                (r.status === 'running' || r.status === 'queued') &&
                r.permissionTier === permissionTier,
            )
            if (activeRun) {
              return {
                status: 'deduplicated',
                taskStatus: activeRun.status,
                taskCardId: existingCard.id,
                runId: activeRun.id,
                targetWorkspace,
                engine,
                permissionLevel: decision.level,
                note: `An equivalent ${engine} worker (${activeRun.id}) is already ${activeRun.status} for this workspace. Call dafeiyu_read_task_result({ taskCardId: "${existingCard.id}" }) instead of dispatching a duplicate worker.`,
              }
            }
          }
        }

        // 3. Same-turn dedup & retry limits (only enforced when interactive turn epochs are tracked).
        const turnSeq = turnEpoch?.seq ?? 0
        const targetKey = `${caller.sessionId}:${turnSeq}:${engine}:${normalizedWs}:${decision.level}`
        const turnKey = `${caller.sessionId}:${turnSeq}`
        if (turnEpoch) {
          const prevTarget = turnTargetDispatches.get(targetKey)
          if (prevTarget?.lastTaskCardId && host.listTaskRuns) {
            const prevRuns = host.listTaskRuns(prevTarget.lastTaskCardId)
            const prevRun = prevTarget.lastRunId
              ? prevRuns.find((r) => r.id === prevTarget.lastRunId)
              : prevRuns[prevRuns.length - 1]
            if (prevRun && prevRun.status === 'succeeded') {
              return {
                status: 'deduplicated',
                taskStatus: 'succeeded',
                taskCardId: prevTarget.lastTaskCardId,
                runId: prevRun.id,
                targetWorkspace,
                engine,
                permissionLevel: decision.level,
                note: `An equivalent task (${prevTarget.lastTaskCardId}) already succeeded in this turn. Call dafeiyu_read_task_result({ taskCardId: "${prevTarget.lastTaskCardId}" }) instead of re-running it.`,
              }
            }
          }
          if (prevTarget && prevTarget.attempts >= MAX_TARGET_ATTEMPTS_PER_TURN) {
            return {
              status: 'retry_limit_reached',
              attempts: prevTarget.attempts,
              maxAttempts: MAX_TARGET_ATTEMPTS_PER_TURN,
              targetWorkspace,
              engine,
              ...(prevTarget.lastTaskCardId ? { lastTaskCardId: prevTarget.lastTaskCardId } : {}),
              ...(prevTarget.lastRunId ? { lastRunId: prevTarget.lastRunId } : {}),
              note: `Retry limit (${MAX_TARGET_ATTEMPTS_PER_TURN}) reached for this workspace in the current turn. Stop dispatching workers and report the actual status or error to the user.`,
            }
          }
          const turnTotal = turnTotalDispatches.get(turnKey) ?? 0
          if (turnTotal >= MAX_TOTAL_DISPATCHES_PER_TURN) {
            return {
              status: 'retry_limit_reached',
              attempts: turnTotal,
              maxAttempts: MAX_TOTAL_DISPATCHES_PER_TURN,
              targetWorkspace,
              engine,
              note: `Per-turn dispatch limit (${MAX_TOTAL_DISPATCHES_PER_TURN}) reached. Stop dispatching workers and summarize current results to the user.`,
            }
          }
        }

        const dispatchRes = await host.dispatchTask({
          title: args.title,
          description: args.description,
          prompt: args.prompt,
          engine,
          cwd: targetWorkspace,
          permissionTier,
          origin: caller.turnOrigin,
          accessMode: caller.accessMode,
          matterId: args.matterId,
          commitmentId: args.commitmentId,
          permissionLevel: decision.level,
        })

        if (dispatchRes.status === 'awaiting_approval' || dispatchRes.status === 'awaiting_allowlist') {
          return {
            status: 'needs_approval',
            level: decision.level,
            reason: dispatchRes.reason ?? 'Dispatch requires explicit approval',
            targetWorkspace,
            taskCardId: dispatchRes.card.id,
            ...(dispatchRes.attention?.id ? { attentionId: dispatchRes.attention.id } : {}),
          }
        }

        if (dispatchRes.status === 'rejected') {
          return {
            status: 'denied',
            level: decision.level,
            reason: dispatchRes.reason ?? 'Task dispatch rejected',
            ruleId: 'TASK_MANAGER_REJECTED',
            targetWorkspace,
            taskCardId: dispatchRes.card.id,
          }
        }

        if (turnEpoch) {
          const prevTarget = turnTargetDispatches.get(targetKey)
          turnTargetDispatches.set(targetKey, {
            attempts: (prevTarget?.attempts ?? 0) + 1,
            lastTaskCardId: dispatchRes.card.id,
            lastRunId: dispatchRes.run?.id,
          })
          turnTotalDispatches.set(turnKey, (turnTotalDispatches.get(turnKey) ?? 0) + 1)
        }

        if (args.matterId) {
          await linkTaskCardToMatter(host, args.matterId, dispatchRes.card.id)
        }

        return {
          status: 'dispatched',
          taskStatus: dispatchRes.status,
          taskCardId: dispatchRes.card.id,
          ...(dispatchRes.run?.id ? { runId: dispatchRes.run.id } : {}),
          targetWorkspace,
          engine: dispatchRes.card.engine,
          permissionLevel: decision.level,
          note: `Call dafeiyu_read_task_result({ taskCardId: "${dispatchRes.card.id}" }) once to wait for and read the real output. Do not dispatch duplicate workers.`,
        }
      },
    },
    {
      name: 'dafeiyu_emit_card',
      description:
        'Persist an actionable CompanionCard (minimal-card UX: only emit when user decision, confirmation, consent, or task progress/result is needed). Do NOT emit duplicate l2_confirm/l3_confirm cards when dafeiyu_dispatch_task already returned approvalCardAlreadyShown or when the user rejected the request.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...SUPPORTED_COMPANION_CARD_KINDS] },
          title: { type: 'string' },
          summary: { type: 'string' },
          matterId: { type: 'string' },
          commitmentId: { type: 'string' },
          taskCardId: { type: 'string' },
          taskRunId: { type: 'string' },
          kbSyncId: { type: 'string' },
          permissionLevel: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
          targetWorkspace: { type: 'string' },
          turn: { type: 'number' },
          payload: { type: 'object', additionalProperties: true },
        },
        required: ['kind', 'title', 'summary'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const caller = assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = emitCardArgsSchema.parse(rawArgs)
        const turnEpoch = host.getCurrentTurnEpoch?.(caller.sessionId)
        if (args.kind === 'l2_confirm' || args.kind === 'l3_confirm') {
          const refCardId =
            typeof args.payload?.cardId === 'string' ? args.payload.cardId.trim() : undefined
          if (refCardId) {
            const existingById = host.m3Store.table('companion_cards').get(refCardId)
            if (existingById) {
              return {
                card: existingById,
                deduplicated: true,
                rejectedByUser:
                  existingById.status === 'dismissed' && existingById.resolution === 'reject',
              }
            }
          }
          const platform = host.getSentinelEnv().platform ?? process.platform
          const { openCard, rejectedCard } = findMatchingApprovalCard(
            host,
            caller.sessionId,
            args.kind,
            args.targetWorkspace,
            turnEpoch,
            platform,
          )
          if (openCard) {
            return { card: openCard, deduplicated: true }
          }
          if (rejectedCard) {
            return {
              card: rejectedCard,
              deduplicated: true,
              rejectedByUser: true,
              note: 'The user already rejected this modification request. Acknowledge the cancellation and do not emit another confirmation card.',
            }
          }
        }
        const card = await persistCompanionCard(host, caller.sessionId, {
          ...args,
          payload: {
            ...(args.payload ?? {}),
            ...(turnEpoch && (args.kind === 'l2_confirm' || args.kind === 'l3_confirm')
              ? { turnEpochSeq: turnEpoch.seq }
              : {}),
          },
        })
        return { card }
      },
    },
    {
      name: 'dafeiyu_cancel_task',
      description: 'Cancel a queued or running background task card and its active run.',
      parameters: {
        type: 'object',
        properties: {
          taskCardId: { type: 'string' },
        },
        required: ['taskCardId'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = cancelTaskArgsSchema.parse(rawArgs)
        const card = await host.cancelTask(args.taskCardId)
        return { card: projectTaskCardForTool(card) }
      },
    },
    {
      name: 'dafeiyu_read_task_result',
      description:
        'Read bounded output markdown and metadata for a background task run. If the run is still queued/running, automatically waits briefly (up to waitMs, default 30s) for completion before returning the output.',
      parameters: {
        type: 'object',
        properties: {
          taskCardId: { type: 'string' },
          runId: { type: 'string' },
          maxChars: { type: 'number' },
          waitMs: { type: 'number' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = readTaskResultArgsSchema.parse(rawArgs)
        let res = await host.readTaskResult({
          taskCardId: args.taskCardId,
          runId: args.runId,
          maxChars: args.maxChars,
        })
        const effectiveWaitMs = args.waitMs ?? DEFAULT_READ_RESULT_WAIT_MS
        if (
          host.waitForTaskRun &&
          effectiveWaitMs > 0 &&
          (res.run.status === 'queued' || res.run.status === 'running')
        ) {
          await host.waitForTaskRun(res.run.id, effectiveWaitMs, exec?.signal)
          res = await host.readTaskResult({
            taskCardId: args.taskCardId,
            runId: res.run.id,
            maxChars: args.maxChars,
          })
        }
        const stillRunning = res.run.status === 'queued' || res.run.status === 'running'
        const runView = projectTaskRunForTool(res.run)
        return {
          ...(res.card ? { card: projectTaskCardForTool(res.card) } : {}),
          run: runView,
          output: typeof res.output === 'string' ? res.output : '',
          stillRunning,
          ...(stillRunning
            ? {
                note: 'Task is still running in the background. Do NOT dispatch a duplicate worker or switch to an unavailable engine.',
              }
            : {}),
        }
      },
    },
    {
      name: 'dafeiyu_read_recap',
      description:
        'Read the daily recap markdown and metadata for a calendar date (defaults to today in configured timezone).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = readRecapArgsSchema.parse(rawArgs ?? {})
        const targetDate = args.date ?? formatDateInTimezone(Date.now(), host.getTimezone())
        const res = await host.readRecap(targetDate)
        return { date: targetDate, ...res }
      },
    },
    {
      name: 'dafeiyu_scan_sources',
      description:
        'Scan explicitly consented activity sources (dsh, codex, agy, github, folder) and index discovered project roots. Never invokes adapters for unconsented sources.',
      parameters: {
        type: 'object',
        properties: {
          sourceIds: { type: 'array', items: { type: 'string' } },
          sinceIso: { type: 'string' },
          limit: { type: 'number' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveCompanionCaller(host, boundSessionId, exec, agentCtx)
        const args = scanSourcesArgsSchema.parse(rawArgs ?? {})
        const consent = host.m3Store.getCompanionMeta().sourceConsent

        const requestedIds =
          args.sourceIds && args.sourceIds.length > 0
            ? Array.from(new Set(args.sourceIds))
            : [...CONSENTABLE_SOURCE_IDS]

        const allowedIds: string[] = []
        const skippedUnconsented: string[] = []
        for (const id of requestedIds) {
          if (isSourceIdConsented(id, consent)) {
            allowedIds.push(id)
          } else {
            skippedUnconsented.push(id)
          }
        }

        if (allowedIds.length === 0) {
          return {
            status: 'consent_required',
            items: [],
            bySource: {},
            count: 0,
            skippedUnconsented,
            indexedProjects: 0,
          }
        }

        const scanned = await host.collectConsentedSources({
          sourceIds: allowedIds,
          since: args.sinceIso,
          limit: args.limit,
        })
        const sync = await host.memory.syncProjectsFromConsentedActivities(scanned.items, consent)

        return {
          status: 'ok',
          items: scanned.items,
          bySource: scanned.bySource,
          count: scanned.items.length,
          skippedUnconsented,
          indexedProjects: sync.indexed,
        }
      },
    },
  ]
}

/**
 * Register the 10 cohesive M3 companion tools onto `agentCtx`'s `tools` service.
 * Watches `internal/service` so late-mounted or replaced `tools` services stay synchronized,
 * and returns an idempotent cleanup disposer.
 */
export function registerCompanionTools(
  agentCtx: Context,
  sessionId: string,
  host: CompanionToolsHost,
): () => void {
  let toolDisposers: Array<() => void> = []
  let disposed = false

  const clearTools = () => {
    for (let i = toolDisposers.length - 1; i >= 0; i -= 1) {
      try {
        toolDisposers[i]!()
      } catch {
        // Best-effort tool unregistration.
      }
    }
    toolDisposers = []
  }

  const mountTools = (toolsSvc: DshToolsService | undefined) => {
    clearTools()
    if (disposed || !toolsSvc) return
    const definitions = buildCompanionToolDefinitions(agentCtx, sessionId, host).map((def) => ({
      ...def,
      execute: async (rawArgs: unknown, exec: DshToolRunContext) =>
        toLosslessJson(await def.execute(rawArgs, exec)),
    }))
    toolDisposers = definitions.map((def) => toolsSvc.register(def))
  }

  mountTools(getOptionalService<DshToolsService>(agentCtx, 'tools'))

  const offServiceWatch =
    typeof agentCtx.on === 'function'
      ? agentCtx.on('internal/service', (svcName: string, value: unknown) => {
          if (svcName === 'tools') {
            mountTools(value as DshToolsService | undefined)
          }
        })
      : undefined

  return () => {
    if (disposed) return
    disposed = true
    if (typeof offServiceWatch === 'function') {
      try {
        offServiceWatch()
      } catch {
        // Best-effort listener cleanup.
      }
    }
    clearTools()
  }
}

/** Helper factory producing the `registerCompanionTools` callback expected by `CompanionRuntimeDeps`. */
export function createCompanionToolsRegistrar(
  host: CompanionToolsHost,
): (agentCtx: Context, sessionId: string) => () => void {
  return (agentCtx, sessionId) => registerCompanionTools(agentCtx, sessionId, host)
}
