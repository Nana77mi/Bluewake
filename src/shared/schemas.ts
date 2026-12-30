import { z } from 'zod'
import { DEFAULTS, M2_DEFAULTS } from './constants.js'

export const turnOriginSchema = z.enum(['user', 'system'])
export type TurnOrigin = z.infer<typeof turnOriginSchema>

export const taskCardStatusSchema = z.enum([
  'candidate',
  'todo',
  'running',
  'waiting_human',
  'waiting_watch',
  'blocked',
  'review',
  'done',
  'failed',
  'cancelled',
])
export type TaskCardStatus = z.infer<typeof taskCardStatusSchema>

export const taskRunStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'needs_input',
  'failed',
  'cancelled',
  'interrupted',
  'timed_out',
])
export type TaskRunStatus = z.infer<typeof taskRunStatusSchema>

export const permissionTierSchema = z.enum(['readonly', 'workspace-write'])
export type PermissionTier = z.infer<typeof permissionTierSchema>

export const sentinelDecisionSchema = z.enum(['allow', 'ask', 'checkpoint', 'deny'])
export type SentinelDecision = z.infer<typeof sentinelDecisionSchema>

export const apiErrorBodySchema = z.object({
  error: z.string(),
  message: z.string().optional(),
  ownerPid: z.number().int().positive().optional(),
  details: z.unknown().optional(),
})
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>

export const sinkEventKindSchema = z.enum([
  'watcher.output',
  'recap.written',
  'task.completed',
  'task.failed',
  'attention.opened',
  'habit.proposed',
])
export type SinkEventKind = z.infer<typeof sinkEventKindSchema>

export const sinkEventSchema = z.object({
  id: z.string(),
  kind: sinkEventKindSchema,
  timestamp: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  markdown: z.string().optional(),
  watcherId: z.string().optional(),
  taskCardId: z.string().optional(),
  attentionId: z.string().optional(),
  recapDate: z.string().optional(),
  filePath: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})
export type SinkEvent = z.infer<typeof sinkEventSchema>

export const stewardSegmentSchema = z.object({
  id: z.string(),
  seq: z.number().int().positive(),
  sessionId: z.string(),
  status: z.enum(['active', 'rotating', 'archived']),
  createdAt: z.string(),
  rotatedAt: z.string().optional(),
  rotateReason: z.enum(['overflow', 'compaction_cap', 'daily_rollover', 'manual']).optional(),
  compactionCount: z.number().int().nonnegative(),
  turnCount: z.number().int().nonnegative().optional(),
  lastTurnAt: z.string().optional(),
  lastCompactedTurn: z.number().int().nonnegative().optional(),
  handoffFile: z.string().optional(),
  summaryOneLine: z.string().optional(),
})
export type StewardSegment = z.infer<typeof stewardSegmentSchema>

export const taskCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: taskCardStatusSchema,
  priority: z.enum(['low', 'normal', 'high']),
  engine: z.enum(['dsh', 'codex', 'agy', 'manual']),
  cwd: z.string().optional(),
  origin: z.enum(['steward_split', 'history_extracted', 'watcher', 'manual']),
  sourceRef: z.string().optional(),
  isCandidate: z.boolean(),
  latestRunId: z.string().optional(),
  followUpAt: z.string().optional(),
  followUpCount: z.number().int().nonnegative(),
  progressNote: z.string().optional(),
  pendingQuestion: z
    .object({
      question: z.string(),
      runId: z.string().optional(),
      askedAt: z.string().optional(),
    })
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  tags: z.array(z.string()),
})
export type TaskCard = z.infer<typeof taskCardSchema>

export const taskRunUsageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  cachedTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  billableEquivalentTokens: z.number().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().optional(),
})
export type TaskRunUsage = z.infer<typeof taskRunUsageSchema>

/**
 * Compute billable-equivalent tokens with 0.1x weight on cached input tokens.
 */
export function computeBillableEquivalentTokens(u: {
  inputTokens: number
  cachedTokens: number
  outputTokens: number
}): number {
  const uncachedInput = Math.max(0, u.inputTokens - u.cachedTokens)
  return uncachedInput + u.outputTokens + Math.ceil(u.cachedTokens * 0.1)
}

export const taskRunSchema = z.strictObject({
  id: z.string(),
  taskCardId: z.string(),
  engine: z.enum(['dsh', 'codex', 'agy']),
  prompt: z.string(),
  cwd: z.string(),
  permissionTier: permissionTierSchema,
  origin: turnOriginSchema,
  status: taskRunStatusSchema,
  externalRef: z.string().optional(),
  sessionPruned: z.boolean().optional(),
  checkpointRef: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  resultSummary: z.string().optional(),
  resultFile: z.string().optional(),
  questionText: z.string().optional(),
  errorRaw: z.string().optional(),
  usage: taskRunUsageSchema.nullable().optional(),
})
export type TaskRun = z.infer<typeof taskRunSchema>

export const modelRefSchema = z.object({
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string().optional(),
})
export type ModelRef = z.infer<typeof modelRefSchema>

export const watcherInstanceSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  templateId: z.string(),
  templateVersion: z.number().int().positive(),
  description: z.string(),
  mode: z.enum(['off', 'observe', 'auto']),
  schedule: z.object({
    kind: z.enum(['cron', 'rrule', 'interval']),
    expression: z.string(),
    timezone: z.string(),
    jitterPercent: z.number().min(0).max(100).optional(),
    quietHours: z
      .object({
        start: z.string(),
        end: z.string(),
      })
      .optional(),
  }),
  sources: z.union([
    z.literal('all-enabled'),
    z.array(
      z.object({
        sourceId: z.string(),
        config: z.record(z.string(), z.unknown()).optional(),
        exclude: z.array(z.string()).optional(),
      }),
    ),
  ]),
  sinkBindings: z.array(
    z.object({
      connectionId: z.string(),
      events: z.array(sinkEventKindSchema),
    }),
  ),
  model: modelRefSchema.optional(),
  budget: z.object({
    maxWallMsPerRun: z.number().positive(),
    maxDailyTokens: z.number().nonnegative(),
  }),
  outputPolicy: z.object({
    notifyOn: z.enum(['never', 'actionable', 'always']),
    createCandidateCards: z.boolean(),
    writeDailyRecap: z.boolean().optional(),
  }),
  nextRunAt: z.string().optional(),
  pendingCoalesced: z.boolean().optional(),
  consecutiveFailures: z.number().int().nonnegative(),
  lastRunAt: z.string().optional(),
  lastSuccessAt: z.string().optional(),
  lastStatus: z.enum(['noop', 'ok', 'observed', 'error', 'budget_tripped']).optional(),
  triggers: z.array(z.enum(['schedule', 'agent_idle', 'file_burst'])).optional(),
  cooldownMinutes: z.number().int().nonnegative().optional(),
  lastNotifiedAt: z.string().optional(),
  allowEmptyRun: z.boolean().optional(),
  lastError: z.string().optional(),
})
export type WatcherInstance = z.infer<typeof watcherInstanceSchema>

export const watcherLlmOutputSchema = z.object({
  status: z.enum(['noop', 'digest', 'actionable']),
  headline: z.string().optional(),
  markdown: z.string().optional(),
  candidateCards: z
    .array(
      z.object({
        title: z.string(),
        description: z.string(),
        priority: z.enum(['low', 'normal', 'high']).optional(),
        sourceRef: z.string().optional(),
        suggestedEngine: z.enum(['dsh', 'codex', 'agy']).optional(),
        tags: z.array(z.string()).optional(),
      }),
    )
    .optional(),
})
export type WatcherLlmOutput = z.infer<typeof watcherLlmOutputSchema>

export const sourceCursorSchema = z.object({
  sourceId: z.string(),
  scopeKey: z.string(),
  cursor: z.unknown().optional(),
  updatedAt: z.string(),
  lastItemCount: z.number().int().nonnegative(),
  lastError: z.string().optional(),
})
export type SourceCursor = z.infer<typeof sourceCursorSchema>

export const dismissedSourceRefSchema = z.object({
  sourceRef: z.string(),
  dismissedAt: z.string(),
  reason: z.string().optional(),
})
export type DismissedSourceRef = z.infer<typeof dismissedSourceRefSchema>

export const dailyRecapSchema = z.object({
  date: z.string(),
  filePath: z.string(),
  generatedAt: z.string(),
  editedAt: z.string().optional(),
  watcherId: z.string().optional(),
  mode: z.enum(['off', 'observe', 'auto']).optional(),
  sourcesUsed: z.array(z.string()).optional(),
  itemCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  contentHash: z.string().optional(),
  userEdited: z.boolean(),
  lastDiffRef: z.string().optional(),
})
export type DailyRecap = z.infer<typeof dailyRecapSchema>

export const habitProposalSchema = z.object({
  id: z.string(),
  scope: z.string(),
  topicKey: z.string(),
  targetKind: z.enum(['habits_md', 'user_md', 'memory_md', 'watcher_safe_config']),
  targetPath: z.string(),
  title: z.string(),
  rationale: z.string(),
  evidenceRefs: z.array(z.string()),
  unifiedDiff: z.string(),
  proposedPatch: z.unknown(),
  baseHash: z.string(),
  status: z.enum(['pending', 'accepted', 'edited_accepted', 'rejected', 'superseded']),
  rejectReason: z.string().optional(),
  cooldownUntil: z.string().optional(),
  snapshotId: z.string().optional(),
  createdAt: z.string(),
  decidedAt: z.string().optional(),
})
export type HabitProposal = z.infer<typeof habitProposalSchema>

export const attentionKindSchema = z.enum([
  'approval',
  'cwd_allowlist',
  'watcher_auto_upgrade',
  'question',
  'task_review',
  'task_failed',
  'budget_tripped',
  'watcher_demoted',
  'recovery_needed',
  'engine_unavailable',
  'watcher_actionable',
  'recap_conflict',
])
export type AttentionKind = z.infer<typeof attentionKindSchema>

export const attentionItemSchema = z.object({
  id: z.string(),
  kind: attentionKindSchema,
  title: z.string(),
  summary: z.string(),
  relatedId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(['open', 'resolved', 'dismissed', 'expired']),
  expiresAt: z.string().optional(),
  createdAt: z.string(),
  resolvedAt: z.string().optional(),
  resolution: z.string().optional(),
})
export type AttentionItem = z.infer<typeof attentionItemSchema>

export const dailyBudgetSchema = z.object({
  date: z.string(),
  autonomousTokens: z.number().nonnegative(),
  interactiveTokens: z.number().nonnegative(),
  autonomousMissingUsageRuns: z.number().int().nonnegative(),
  watcherTokens: z.record(z.string(), z.number().nonnegative()),
  softWarned: z.boolean().optional(),
  tripped: z.boolean().optional(),
  updatedAt: z.string(),
})
export type DailyBudget = z.infer<typeof dailyBudgetSchema>

export const feedbackEventSchema = z.object({
  id: z.string(),
  kind: z.enum([
    'explicit_correction',
    'recap_edit',
    'candidate_dismissed',
    'watcher_feedback',
    'proposal_rejected',
  ]),
  refId: z.string().optional(),
  watcherId: z.string().optional(),
  topicKey: z.string().optional(),
  detail: z.string().optional(),
  createdAt: z.string(),
})
export type FeedbackEvent = z.infer<typeof feedbackEventSchema>

export const sinkConnectionSchema = z.object({
  id: z.string(),
  sinkId: z.string(),
  label: z.string(),
  config: z.record(z.string(), z.unknown()),
  credentialRef: z.string().optional(),
  enabled: z.boolean().optional(),
})
export type SinkConnection = z.infer<typeof sinkConnectionSchema>

export const sentinelRuleSchema = z.object({
  id: z.string(),
  pattern: z.string(),
  action: sentinelDecisionSchema,
  scope: z.string().optional(),
  description: z.string().optional(),
  enabled: z.boolean(),
})
export type SentinelRule = z.infer<typeof sentinelRuleSchema>

export const deferredNotificationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  summary: z.string(),
  relatedId: z.string().optional(),
  wakeSteward: z.boolean(),
  createdAt: z.string(),
  deliveredAt: z.string().optional(),
})
export type DeferredNotification = z.infer<typeof deferredNotificationSchema>

export const proactiveSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().positive().optional(),
  agentIdleDebounceSec: z.number().int().nonnegative().optional(),
  fileBurstThreshold: z.number().int().positive().optional(),
  fileBurstWindowSec: z.number().int().positive().optional(),
  fileBurstDebounceSec: z.number().int().nonnegative().optional(),
  cooldownMinutes: z.number().int().nonnegative().optional(),
  greetOnFirstEnable: z.boolean().optional(),
  wakeOnAgentIdle: z.boolean().optional(),
  wakeOnFileBurst: z.boolean().optional(),
  watchedRoots: z.array(z.string()).optional(),
  ignorePatterns: z.array(z.string()).optional(),
})
export type ProactiveSettings = z.infer<typeof proactiveSettingsSchema>

export interface ResolvedProactiveSettings {
  enabled: boolean
  intervalMinutes: number
  agentIdleDebounceSec: number
  fileBurstThreshold: number
  fileBurstWindowSec: number
  fileBurstDebounceSec: number
  cooldownMinutes: number
  greetOnFirstEnable: boolean
  wakeOnAgentIdle: boolean
  wakeOnFileBurst: boolean
  watchedRoots?: string[]
  ignorePatterns: string[]
}

export const settingsStateSchema = z.object({
  displayName: z.string(),
  language: z.enum(['zh', 'en']),
  timezone: z.string(),
  allowlistRoots: z.array(z.string()),
  compactThresholdRatio: z.number().min(0.1).max(0.95),
  compactCooldownTurns: z.number().int().nonnegative(),
  rotateAfterCompactRatio: z.number().min(0.1).max(0.95),
  maxCompactionsPerSegment: z.number().int().positive(),
  minTurnsForDailyRotate: z.number().int().positive(),
  quietHours: z.object({
    start: z.string(),
    end: z.string(),
  }),
  approvalTimeoutMs: z.number().int().positive(),
  autonomousDailyTokenCap: z.number().int().nonnegative(),
  watcherDailyTokenCap: z.number().int().nonnegative(),
  autonomousMissingUsageRunCap: z.number().int().nonnegative(),
  retentionDays: z.object({
    activity: z.number().int().positive(),
    taskSessions: z.number().int().positive(),
    segments: z.number().int().positive(),
    rejectCooldown: z.number().int().positive(),
  }),
  markdownExportDir: z.string().optional(),
  models: z.object({
    primary: modelRefSchema.optional(),
    handoff: modelRefSchema.optional(),
    fallbacks: z.array(modelRefSchema),
  }),
  enabledSources: z.record(z.string(), z.boolean()),
  stewardFallbackEnabled: z.boolean(),
  enginePaths: z.record(z.string(), z.string()),
  onboarded: z.boolean(),
  proactive: proactiveSettingsSchema.optional(),
  sourceConfigs: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  redactionPatterns: z.array(z.string()).optional(),
  globalEventRoutes: z.record(z.string(), z.array(z.string())).optional(),
  dailyRecapTime: z.string().optional(),
})
export type SettingsState = z.infer<typeof settingsStateSchema>

/** Resolve optional M2 settings fields with safe defaults without mutating M1 stored settings. */
export function resolveM2Settings(settings: SettingsState): {
  proactive: ResolvedProactiveSettings
  sourceConfigs: Record<string, Record<string, unknown>>
  redactionPatterns: string[]
  globalEventRoutes: Record<string, string[]>
  dailyRecapTime: string
} {
  const p = settings.proactive
  return {
    proactive: {
      enabled: p?.enabled ?? false,
      intervalMinutes: p?.intervalMinutes ?? M2_DEFAULTS.proactiveIntervalMinutes,
      agentIdleDebounceSec: p?.agentIdleDebounceSec ?? M2_DEFAULTS.agentIdleDebounceSec,
      fileBurstThreshold: p?.fileBurstThreshold ?? M2_DEFAULTS.fileBurstThreshold,
      fileBurstWindowSec: p?.fileBurstWindowSec ?? M2_DEFAULTS.fileBurstWindowSec,
      fileBurstDebounceSec: p?.fileBurstDebounceSec ?? M2_DEFAULTS.fileBurstDebounceSec,
      cooldownMinutes: p?.cooldownMinutes ?? M2_DEFAULTS.cooldownMinutes,
      greetOnFirstEnable: p?.greetOnFirstEnable ?? true,
      wakeOnAgentIdle: p?.wakeOnAgentIdle ?? true,
      wakeOnFileBurst: p?.wakeOnFileBurst ?? true,
      watchedRoots: p?.watchedRoots ? [...p.watchedRoots] : undefined,
      ignorePatterns: p?.ignorePatterns ? [...p.ignorePatterns] : [],
    },
    sourceConfigs: settings.sourceConfigs
      ? Object.fromEntries(
          Object.entries(settings.sourceConfigs).map(([k, v]) => [k, { ...v }]),
        )
      : {},
    redactionPatterns: settings.redactionPatterns ? [...settings.redactionPatterns] : [],
    globalEventRoutes: settings.globalEventRoutes
      ? Object.fromEntries(
          Object.entries(settings.globalEventRoutes).map(([k, v]) => [k, [...v]]),
        )
      : {},
    dailyRecapTime: settings.dailyRecapTime || M2_DEFAULTS.dailyRecapTime,
  }
}

export function createDefaultSettings(overrides?: Partial<SettingsState>): SettingsState {
  const detectedTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    } catch {
      return 'UTC'
    }
  })()

  return {
    displayName: 'Dafeiyu',
    language: 'zh',
    timezone: detectedTz,
    allowlistRoots: [],
    compactThresholdRatio: DEFAULTS.compactThresholdRatio,
    compactCooldownTurns: DEFAULTS.compactCooldownTurns,
    rotateAfterCompactRatio: DEFAULTS.rotateAfterCompactRatio,
    maxCompactionsPerSegment: DEFAULTS.maxCompactionsPerSegment,
    minTurnsForDailyRotate: DEFAULTS.minTurnsForDailyRotate,
    quietHours: { ...DEFAULTS.quietHours },
    approvalTimeoutMs: DEFAULTS.approvalTimeoutMs,
    autonomousDailyTokenCap: DEFAULTS.autonomousDailyTokenCap,
    watcherDailyTokenCap: DEFAULTS.watcherDailyTokenCap,
    autonomousMissingUsageRunCap: DEFAULTS.autonomousMissingUsageRunCap,
    retentionDays: { ...DEFAULTS.retentionDays },
    models: {
      fallbacks: [],
    },
    enabledSources: {},
    stewardFallbackEnabled: true,
    enginePaths: {},
    onboarded: false,
    ...overrides,
  }
}

export const pluginMetaSchema = z.object({
  schemaVersion: z.number().int().positive(),
  onboarded: z.boolean(),
  activeSegmentId: z.string().optional(),
  lastDailyRolloverDate: z.string().optional(),
  settings: settingsStateSchema,
})
export type PluginMeta = z.infer<typeof pluginMetaSchema>

export const activityItemSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceRef: z.string(),
  timestamp: z.string(),
  title: z.string(),
  summary: z.string(),
  rawExcerpt: z.string().optional(),
  urlOrPath: z.string().optional(),
  actor: z.string().optional(),
  contentHash: z.string().optional(),
  project: z.string().optional(),
  kind: z.string().optional(),
  tags: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})
export type ActivityItem = z.infer<typeof activityItemSchema>

export const watcherEnvelopeSchema = z.object({
  runId: z.string(),
  watcherId: z.string(),
  status: z.enum(['noop', 'ok', 'observed', 'error', 'budget_tripped']),
  summary: z.string(),
  markdown: z.string().optional(),
  candidateCards: z
    .array(
      z.object({
        title: z.string(),
        description: z.string(),
        sourceRef: z.string().optional(),
        priority: z.enum(['low', 'normal', 'high']).optional(),
        tags: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  wouldDo: z.array(z.string()).optional(),
  recapDate: z.string().optional(),
  usage: taskRunUsageSchema.nullable().optional(),
})
export type WatcherEnvelope = z.infer<typeof watcherEnvelopeSchema>

export interface ExecutorRunRequest {
  runId: string
  taskCardId: string
  prompt: string
  cwd: string
  permissionTier: PermissionTier
  verificationOnly?: boolean
  accessMode?: 'readonly' | 'workspace-write' | 'danger-full-access'
  origin: TurnOrigin
  signal: AbortSignal
  maxSteps?: number
  maxWallMs?: number
  onExternalRef?: (ref: string) => void
}

export interface ExecutorRunResult {
  outcome: 'succeeded' | 'needs_input'
  text: string
  questionText?: string
  usage: TaskRun['usage']
  externalRef?: string
}

export interface ExecutorRunHandle {
  runId: string
  externalRef?: string
  result: Promise<ExecutorRunResult>
}

export interface ExecutorProbeResult {
  available: boolean
  version?: string
  reason?: string
  setupHint?: string
}

export interface ExecutorAdapter {
  readonly id: string
  readonly label: string
  readonly supportsResume?: boolean
  probe(): Promise<ExecutorProbeResult>
  start(req: ExecutorRunRequest): Promise<ExecutorRunHandle>
  cancel(runId: string): Promise<void>
  pruneSession?(externalRef: string): Promise<void>
}

export interface SourceAdapter {
  readonly id: string
  readonly label: string
  detect?(config?: Record<string, unknown>): Promise<{
    available: boolean
    path?: string
    reason?: string
    setupHint?: string
  }>
  collect(opts: {
    cursor: unknown
    config?: Record<string, unknown>
    limit?: number
    since?: string
    signal?: AbortSignal
  }): Promise<{
    items: ActivityItem[]
    nextCursor: unknown
  }>
}

export interface SinkAdapter {
  readonly id: string
  readonly label: string
  deliver(
    event: SinkEvent,
    opts: { config?: Record<string, unknown>; credential?: string },
  ): Promise<void>
}

export interface TemplateDefinition {
  readonly id: string
  readonly version: number
  readonly name: string
  readonly description: string
  readonly defaultPrompt: string
  readonly defaultSchedule: WatcherInstance['schedule']
  readonly defaultOutputPolicy: WatcherInstance['outputPolicy']
  readonly defaultSources?: WatcherInstance['sources']
  readonly defaultTriggers?: Array<'schedule' | 'agent_idle' | 'file_burst'>
  readonly defaultCooldownMinutes?: number
}
