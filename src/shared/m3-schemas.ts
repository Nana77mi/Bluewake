import { z } from 'zod'
import { DEFAULTS, M2_DEFAULTS, M3_DEFAULTS } from './constants.js'

export const replyStylePresetSchema = z.enum([
  'warm_concise',
  'direct_calm',
  'lively_companion',
])
export type ReplyStylePreset = z.infer<typeof replyStylePresetSchema>

export const proactiveContactLevelSchema = z.enum(['quiet', 'balanced', 'active'])
export type ProactiveContactLevel = z.infer<typeof proactiveContactLevelSchema>

export const memoryDistillTierSchema = z.enum(['raw', 'rule_v1', 'turn_inline', 'model_v1'])
export type MemoryDistillTier = z.infer<typeof memoryDistillTierSchema>

export const memorySpeakerAttributionSchema = z.enum([
  'user_explicit',
  'observed_work',
  'assistant_inference',
])
export type MemorySpeakerAttribution = z.infer<typeof memorySpeakerAttributionSchema>

export const silentReasonSchema = z.enum([
  'no_new_signals',
  'quiet_hours',
  'cooldown',
  'daily_message_cap',
  'below_contact_threshold',
  'false_alarm_verified',
  'budget_capped',
  'passive_lease',
])
export type SilentReason = z.infer<typeof silentReasonSchema>

export const permissionLevelSchema = z.enum(['L0', 'L1', 'L2', 'L3', 'L4'])
export type PermissionLevel = z.infer<typeof permissionLevelSchema>

export const companionModeSchema = z.enum(['companion', 'legacy_m2'])
export type CompanionMode = z.infer<typeof companionModeSchema>

export const sourceConsentStateSchema = z.object({
  dsh: z.boolean().default(false),
  codex: z.boolean().default(false),
  agy: z.boolean().default(false),
  github: z.boolean().default(false),
  folder: z.boolean().default(false),
})
export type SourceConsentState = z.infer<typeof sourceConsentStateSchema>

export const kbModeSchema = z.enum(['standalone', 'readonly', 'candidates_write'])
export type KbMode = z.infer<typeof kbModeSchema>

export const kbConfigStateSchema = z.object({
  enabled: z.boolean().default(false),
  vaultDir: z.string().optional(),
  mode: kbModeSchema.default('standalone'),
  writeAuthorized: z.boolean().default(false),
  writeAuthorizedAt: z.string().optional(),
})
export type KbConfigState = z.infer<typeof kbConfigStateSchema>

export const companionSegmentSchema = z.object({
  id: z.string(),
  seq: z.number().int().positive(),
  sessionId: z.string(),
  origin: z.literal('side'),
  status: z.enum(['active', 'archived', 'corrupt']),
  createdAt: z.string(),
  archivedAt: z.string().optional(),
  handoffSummary: z.string().optional(),
  turnCount: z.number().int().nonnegative(),
})
export type CompanionSegment = z.infer<typeof companionSegmentSchema>

export const memoryLayerSchema = z.enum(['user', 'project', 'matter', 'commitment', 'episodic'])
export type MemoryLayer = z.infer<typeof memoryLayerSchema>

export const memoryStatusSchema = z.enum(['active', 'superseded', 'forgotten', 'archived'])
export type MemoryStatus = z.infer<typeof memoryStatusSchema>

export const memorySourceKindSchema = z.enum([
  'companion_chat',
  'dsh_session',
  'codex_session',
  'agy_session',
  'github',
  'user_edit',
  'kb_import',
  'm2_migration',
])
export type MemorySourceKind = z.infer<typeof memorySourceKindSchema>

export const memoryProvenanceSchema = z.object({
  sourceKind: memorySourceKindSchema,
  sourceRef: z.string(),
  observedAt: z.string(),
  confidence: z.number().min(0).max(1),
  userConfirmed: z.boolean(),
})
export type MemoryProvenance = z.infer<typeof memoryProvenanceSchema>

export const memoryKeyDecisionSchema = z.object({
  id: z.string(),
  summary: z.string(),
  decidedAt: z.string(),
  sourceRef: z.string(),
})
export type MemoryKeyDecision = z.infer<typeof memoryKeyDecisionSchema>

export const memoryKnownPitfallSchema = z.object({
  id: z.string(),
  summary: z.string(),
  sourceRef: z.string(),
})
export type MemoryKnownPitfall = z.infer<typeof memoryKnownPitfallSchema>

export const memoryRecordSchema = z.object({
  id: z.string(),
  layer: memoryLayerSchema,
  canonicalKey: z.string(),
  status: memoryStatusSchema,
  supersedesId: z.string().optional(),
  mergedFromIds: z.array(z.string()).optional(),
  provenance: z.array(memoryProvenanceSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastAccessedAt: z.string().optional(),
  expiresAt: z.string().optional(),
  title: z.string(),
  summary: z.string(),
  content: z.string(),
  category: z.string().optional(),
  projectId: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  rootPaths: z.array(z.string()).optional(),
  keyDecisions: z.array(memoryKeyDecisionSchema).optional(),
  knownPitfalls: z.array(memoryKnownPitfallSchema).optional(),
  kbDocRefs: z.array(z.string()).optional(),
  importance: z.enum(['low', 'normal', 'high']).optional(),
  lastConversationThread: z.string().optional(),
  tombstone: z.boolean().optional(),
  distillTier: memoryDistillTierSchema.optional(),
  speakerAttribution: memorySpeakerAttributionSchema.optional(),
  userLocked: z.boolean().optional(),
  distilledContentHash: z.string().optional(),
  tombstoneNormalizedTitle: z.string().optional(),
  tombstoneContentHashes: z.array(z.string()).optional(),
})
export type MemoryRecord = z.infer<typeof memoryRecordSchema>

export const matterStateSchema = z.enum([
  'active',
  'waiting_external',
  'blocked',
  'snoozed',
  'done',
  'dropped',
])
export type MatterState = z.infer<typeof matterStateSchema>

export const matterItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  projectId: z.string().optional(),
  targetWorkspace: z.string().optional(),
  state: matterStateSchema,
  waitingOn: z.string().optional(),
  nextStep: z.string().optional(),
  snoozeUntil: z.string().optional(),
  linkedTaskCardIds: z.array(z.string()),
  linkedCommitmentIds: z.array(z.string()),
  linkedSourceRefs: z.array(z.string()),
  lastActivityAt: z.string(),
  lastSurfacedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type MatterItem = z.infer<typeof matterItemSchema>

export const commitmentProbeSchema = z.object({
  kind: z.enum(['activity_sources', 'workspace_file_tail']),
  targetWorkspace: z.string().optional(),
  fileGlobs: z.array(z.string()).optional(),
  maxBytesPerRead: z.number().int().positive().optional(),
  lastByteOffset: z.number().int().nonnegative().optional(),
})
export type CommitmentProbe = z.infer<typeof commitmentProbeSchema>

export const commitmentReminderPolicySchema = z.object({
  checkIntervalMinutes: z.number().int().positive().optional(),
  contactLevelOverride: z.enum(['inherit', 'priority']).optional(),
  bypassQuietHours: z.boolean().optional(),
})
export type CommitmentReminderPolicy = z.infer<typeof commitmentReminderPolicySchema>

export const commitmentTriggerSpecSchema = z.object({
  conditionSummary: z.string(),
  keywords: z.array(z.string()).optional(),
  sourceIds: z.array(z.string()).optional(),
  checkIntervalMinutes: z.number().int().positive().optional(),
  dueAt: z.string().optional(),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  lastTriggeredDate: z.string().optional(),
  linkedWatcherId: z.string().optional(),
  probe: commitmentProbeSchema.optional(),
  reminderPolicy: commitmentReminderPolicySchema.optional(),
})
export type CommitmentTriggerSpec = z.infer<typeof commitmentTriggerSpecSchema>

export const commitmentActorSchema = z.enum(['user_asked', 'companion_promised'])
export type CommitmentActor = z.infer<typeof commitmentActorSchema>

export const commitmentKindSchema = z.enum([
  'watch_condition',
  'follow_up_reminder',
  'deferred_action',
  'recurring_check',
  'daily_recap',
])
export type CommitmentKind = z.infer<typeof commitmentKindSchema>

export const commitmentStateSchema = z.enum([
  'active',
  'paused',
  'fulfilled',
  'cancelled',
  'expired',
])
export type CommitmentState = z.infer<typeof commitmentStateSchema>

export const commitmentActionPolicySchema = z.enum([
  'notify_only',
  'verify_readonly_then_notify',
])
export type CommitmentActionPolicy = z.infer<typeof commitmentActionPolicySchema>

export const commitmentItemSchema = z.object({
  id: z.string(),
  actor: commitmentActorSchema,
  statement: z.string(),
  kind: commitmentKindSchema,
  projectId: z.string().optional(),
  targetWorkspace: z.string().optional(),
  matterId: z.string().optional(),
  triggerSpec: commitmentTriggerSpecSchema,
  state: commitmentStateSchema,
  actionPolicy: commitmentActionPolicySchema,
  lastCheckedAt: z.string().optional(),
  lastCheckOutcome: z.string().optional(),
  lastSilentReason: silentReasonSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type CommitmentItem = z.infer<typeof commitmentItemSchema>

export const companionCardSchema = z.object({
  id: z.string(),
  kind: z.string().min(1),
  sessionId: z.string(),
  turn: z.number().int().nonnegative().optional(),
  title: z.string(),
  summary: z.string(),
  status: z.enum(['open', 'resolved', 'dismissed', 'expired']),
  matterId: z.string().optional(),
  commitmentId: z.string().optional(),
  taskCardId: z.string().optional(),
  taskRunId: z.string().optional(),
  kbSyncId: z.string().optional(),
  permissionLevel: permissionLevelSchema.optional(),
  targetWorkspace: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  resolvedAt: z.string().optional(),
  resolution: z.string().optional(),
})
export type CompanionCard = z.infer<typeof companionCardSchema>

export const kbSuggestedTargetSchema = z.enum([
  'projects',
  'decisions',
  'lessons',
  'people',
  'knowledge',
])
export type KbSuggestedTarget = z.infer<typeof kbSuggestedTargetSchema>

export const kbSyncRecordSchema = z.object({
  id: z.string(),
  vaultDir: z.string().optional(),
  candidateRelPath: z.string(),
  memoryId: z.string(),
  sourceRef: z.string(),
  topicKey: z.string(),
  contentHash: z.string(),
  suggestedTarget: kbSuggestedTargetSchema,
  writtenAt: z.string(),
  status: z.enum(['written', 'revoked']),
  revokedAt: z.string().optional(),
})
export type KbSyncRecord = z.infer<typeof kbSyncRecordSchema>

export const catchupCheckpointItemSchema = z.object({
  key: z.string(),
  kind: z.string(),
  label: z.string(),
  status: z.enum(['pending', 'done', 'failed', 'skipped']),
  cursor: z.unknown().optional(),
  error: z.string().optional(),
  findingCount: z.number().int().nonnegative().optional(),
})
export type CatchupCheckpointItem = z.infer<typeof catchupCheckpointItemSchema>

export const catchupCheckpointSchema = z.object({
  runId: z.string(),
  reason: z.enum(['cold_restart', 'sleep_wake']),
  startedAt: z.string(),
  updatedAt: z.string(),
  windowStart: z.string(),
  windowEnd: z.string(),
  completed: z.boolean(),
  items: z.array(catchupCheckpointItemSchema),
})
export type CatchupCheckpoint = z.infer<typeof catchupCheckpointSchema>

export const timelineEventKindSchema = z.enum([
  'commitment_created',
  'commitment_paused',
  'commitment_resumed',
  'commitment_ended',
  'check_completed_quiet',
  'proactive_finding',
  'proactive_deferred',
  'task_dispatched',
  'task_finished',
  'catchup_completed',
])
export type TimelineEventKind = z.infer<typeof timelineEventKindSchema>

export const timelineEventSchema = z.object({
  id: z.string(),
  kind: timelineEventKindSchema,
  title: z.string(),
  detail: z.string().optional(),
  sourceLabel: z.string(),
  commitmentId: z.string().optional(),
  matterId: z.string().optional(),
  silentReason: silentReasonSchema.optional(),
  notifiedUser: z.boolean(),
  createdAt: z.string(),
})
export type TimelineEvent = z.infer<typeof timelineEventSchema>

export const proactivityStateSchema = z.object({
  id: z.literal('state'),
  unreadCount: z.number().int().nonnegative(),
  lastCleanActiveAt: z.string().optional(),
  lastProactiveAt: z.string().optional(),
  consecutiveSilentCount: z.number().int().nonnegative(),
  currentHeartbeatMinutes: z.number().positive(),
  matterCooldowns: z.record(z.string(), z.string()),
  recentSignalHashes: z.record(z.string(), z.string()),
  topicWeights: z.record(z.string(), z.number()),
  activeCatchupCheckpoint: catchupCheckpointSchema.optional(),
  proactiveTokensByDate: z.record(z.string(), z.number().nonnegative()),
  memoryDistillTokensByDate: z.record(z.string(), z.number().nonnegative()).default({}),
  proactiveNotificationsByDate: z.record(z.string(), z.number().int().nonnegative()).default({}),
  distilledContentHashes: z.record(z.string(), z.string()).default({}),
  lastGlobalCheckAt: z.string().optional(),
  nextGlobalCheckAt: z.string().optional(),
  lastGlobalCheckOutcome: z.string().optional(),
  lastGlobalSilentReason: silentReasonSchema.optional(),
  thinkCooldownUntil: z.string().optional(),
})
export type ProactivityState = z.infer<typeof proactivityStateSchema>

export const companionMetaSchema = z.object({
  id: z.literal('companion'),
  mode: companionModeSchema,
  activeCompanionSegmentId: z.string().optional(),
  onboarded: z.boolean(),
  userDisplayName: z.string().optional(),
  sourceConsent: sourceConsentStateSchema,
  globalBgProactiveEnabled: z.boolean().default(false),
  legacyWorkspaceId: z.string().optional(),
  legacyWorkspaceHidden: z.boolean().default(true),
  legacyWorkspaceArchived: z.boolean().default(false),
  kbConfig: kbConfigStateSchema,
  replyStyle: z
    .object({
      preset: replyStylePresetSchema.default('warm_concise'),
      customNote: z.string().max(240).optional(),
    })
    .default({ preset: 'warm_concise' }),
  checkIntervalMinutes: z.number().int().min(5).max(1440).default(60),
  proactiveContactLevel: proactiveContactLevelSchema.default('balanced'),
  dailyProactiveMessageCap: z
    .number()
    .int()
    .min(1)
    .max(30)
    .default(M3_DEFAULTS.contactLevelDefaultCaps.balanced),
  quietHoursEnabled: z.boolean().default(true),
  quietHours: z
    .object({
      start: z.string().default(DEFAULTS.quietHours.start),
      end: z.string().default(DEFAULTS.quietHours.end),
    })
    .default({ start: DEFAULTS.quietHours.start, end: DEFAULTS.quietHours.end }),
  memoryDistill: z
    .object({
      enabled: z.boolean().default(false),
      dailyTokenCap: z
        .number()
        .int()
        .min(10_000)
        .max(500_000)
        .default(M3_DEFAULTS.memoryDistillDailyTokenCap),
    })
    .default({
      enabled: false,
      dailyTokenCap: M3_DEFAULTS.memoryDistillDailyTokenCap,
    }),
  uiPrefs: z
    .object({
      panelOpen: z.boolean().default(true),
      panelWidthPx: z
        .number()
        .int()
        .min(M3_DEFAULTS.panelWidthMin)
        .max(M3_DEFAULTS.panelWidthMax)
        .default(M3_DEFAULTS.panelWidthDefault),
      showTechDetails: z.boolean().default(false),
    })
    .default({
      panelOpen: true,
      panelWidthPx: M3_DEFAULTS.panelWidthDefault,
      showTechDetails: false,
    }),
  memoryGovernanceVersion: z.number().int().nonnegative().default(1),
  migratedFromM2At: z.string().optional(),
  legacyWatchersNoticedAt: z.string().optional(),
  lastRecoveryError: z.string().optional(),
  updatedAt: z.string(),
})
export type CompanionMeta = z.infer<typeof companionMetaSchema>

export function createDefaultSourceConsent(): SourceConsentState {
  return {
    dsh: false,
    codex: false,
    agy: false,
    github: false,
    folder: false,
  }
}

export function createDefaultKbConfig(): KbConfigState {
  return {
    enabled: false,
    mode: 'standalone',
    writeAuthorized: false,
  }
}

export function createDefaultCompanionMeta(
  overrides?: Partial<Omit<CompanionMeta, 'id'>>,
): CompanionMeta {
  return {
    id: 'companion',
    mode: 'companion',
    onboarded: false,
    sourceConsent: createDefaultSourceConsent(),
    globalBgProactiveEnabled: false,
    legacyWorkspaceHidden: true,
    legacyWorkspaceArchived: false,
    kbConfig: createDefaultKbConfig(),
    replyStyle: { preset: 'warm_concise' },
    checkIntervalMinutes: 60,
    proactiveContactLevel: 'balanced',
    dailyProactiveMessageCap: M3_DEFAULTS.contactLevelDefaultCaps.balanced,
    quietHoursEnabled: true,
    quietHours: { ...DEFAULTS.quietHours },
    memoryDistill: {
      enabled: false,
      dailyTokenCap: M3_DEFAULTS.memoryDistillDailyTokenCap,
    },
    uiPrefs: {
      panelOpen: true,
      panelWidthPx: M3_DEFAULTS.panelWidthDefault,
      showTechDetails: false,
    },
    memoryGovernanceVersion: 1,
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

export function createDefaultProactivityState(
  overrides?: Partial<Omit<ProactivityState, 'id'>>,
): ProactivityState {
  return {
    id: 'state',
    unreadCount: 0,
    consecutiveSilentCount: 0,
    currentHeartbeatMinutes: M2_DEFAULTS.proactiveIntervalMinutes,
    matterCooldowns: {},
    recentSignalHashes: {},
    topicWeights: {},
    proactiveTokensByDate: {},
    memoryDistillTokensByDate: {},
    proactiveNotificationsByDate: {},
    distilledContentHashes: {},
    ...overrides,
  }
}
