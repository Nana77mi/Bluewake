import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { API_PREFIX, M3_DEFAULTS } from '../shared/constants.js'
import {
  modelRefSchema,
  settingsStateSchema,
  sinkEventKindSchema,
  taskCardStatusSchema,
  type SettingsState,
  type StewardSegment,
  type TaskCard,
  type TaskCardStatus,
  type TaskRun,
} from '../shared/schemas.js'
import {
  commitmentReminderPolicySchema,
  commitmentStateSchema,
  companionModeSchema,
  kbModeSchema,
  matterStateSchema,
  memoryLayerSchema,
  memoryStatusSchema,
  proactiveContactLevelSchema,
  replyStylePresetSchema,
  type CommitmentItem,
  type CommitmentReminderPolicy,
  type CommitmentState,
  type CompanionCard,
  type CompanionMeta,
  type CompanionSegment,
  type KbConfigState,
  type KbSyncRecord,
  type MatterItem,
  type MatterState,
  type MemoryLayer,
  type MemoryRecord,
  type MemoryStatus,
  type ProactiveContactLevel,
  type SourceConsentState,
} from '../shared/m3-schemas.js'
import type { ActivityViewPayload } from './activity-view.js'
import type { DshWebRoute, DshWebServerService } from './adapter.js'
import type {
  CompanionLegacyRemediationSummary,
  CompanionPublicState,
  CompanionUnifiedHistoryResult,
} from './companion-runtime.js'
import type { LeaseStatus } from './lease.js'
import type { M3Store } from './m3-storage.js'
import {
  MemoryConflictError,
  type ListCommitmentsFilter,
  type ListMattersFilter,
  type ListMemoriesFilter,
  type WriteMemoryInput,
  type WriteMemoryResult,
} from './memory-engine.js'
import type {
  DistillMemoriesRequest,
  DistillMemoriesResult,
  UndoDistillResult,
} from './memory-governance.js'
import type { ManualCheckResult } from './proactivity.js'
import { RecapConflictError } from './recaps.js'
import type { DafeiyuServiceApi } from './tools.js'
import { WatcherAlreadyRunningError } from './watchers.js'
import {
  WikiBridgeConfigError,
  type KbBridgeStatus,
  type KbRevokeResult,
} from './wiki-bridge.js'

export interface DafeiyuBootstrapState {
  onboarded: boolean
  lease: LeaseStatus
  activeSegment: StewardSegment | null
  segments: StewardSegment[]
  counts: {
    totalTasks: number
    activeTasks: number
    runningTasks: number
    candidateTasks: number
    waitingHumanTasks: number
    openAttention: number
    byStatus: Record<TaskCardStatus, number>
  }
  settings: SettingsState
}

export interface DafeiyuCompanionHttpApi {
  getPublicState(): Promise<CompanionPublicState>
  readUnifiedHistory(opts?: {
    beforeSegmentSeq?: number
    beforeSeq?: number
    limit?: number
  }): Promise<CompanionUnifiedHistoryResult>
  markRead(): Promise<{ unreadCount: number }>
  rotateCompanionSegment(
    reason: 'auto_threshold' | 'manual' | 'recovery',
    handoffSummary?: string,
  ): Promise<CompanionSegment>
  recoverWithNewSegment(): Promise<CompanionSegment>
}

export interface DafeiyuMemoryHttpApi {
  listMemories(filter?: ListMemoriesFilter): Promise<MemoryRecord[]>
  writeMemory(input: WriteMemoryInput): Promise<WriteMemoryResult>
  correctMemory(
    oldId: string,
    patch: {
      title?: string
      summary: string
      content?: string
      sourceRef?: string
      sourceKind?: WriteMemoryInput['sourceKind']
    },
  ): Promise<{ superseded: MemoryRecord; current: MemoryRecord }>
  forgetMemory(id: string, opts?: { hardDelete?: boolean }): Promise<{ forgotten: boolean }>
  listMatters(filter?: ListMattersFilter): Promise<MatterItem[]>
  transitionMatterState(
    id: string,
    state: MatterState,
    patch?: { waitingOn?: string; nextStep?: string; snoozeUntil?: string; summary?: string },
  ): Promise<MatterItem | null>
  listCommitments(filter?: ListCommitmentsFilter): Promise<CommitmentItem[]>
  transitionCommitmentState(id: string, state: CommitmentState): Promise<CommitmentItem | null>
}

export interface DafeiyuWikiBridgeHttpApi {
  getStatus(): Promise<KbBridgeStatus>
  configure(patch: Partial<KbConfigState>): Promise<KbConfigState>
  revokeCandidate(syncRecordId: string): Promise<KbRevokeResult>
  listSyncRecords(limit?: number): Promise<KbSyncRecord[]>
}

export type CompanionCardActionId =
  | 'resolved'
  | 'snooze'
  | 'cancel_commitment'
  | 'approve_l2'
  | 'approve_l3'
  | 'reject'
  | 'kb_authorize'
  | 'kb_standalone'
  | 'kb_revoke'
  | 'pick_workspace'
  | 'dispatch_readonly'

export interface CompanionCardActInput {
  action: CompanionCardActionId
  snoozeUntil?: string
  targetWorkspace?: string
  prompt?: string
}

export interface CompanionCardActResult {
  ok: true
  card: CompanionCard
  receiptInjected: boolean
  dispatch?: unknown
  kb?: unknown
}

/** Structured error for companion card action routes so HTTP status codes stay exact. */
export class CardActionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'CardActionError'
  }
}

export interface CompanionPreferencesPatch {
  userDisplayName?: string
  replyStyle?: Partial<CompanionMeta['replyStyle']>
  checkIntervalMinutes?: number
  proactiveContactLevel?: ProactiveContactLevel
  dailyProactiveMessageCap?: number
  quietHoursEnabled?: boolean
  quietHours?: { start: string; end: string }
  memoryDistill?: Partial<CompanionMeta['memoryDistill']>
  uiPrefs?: Partial<CompanionMeta['uiPrefs']>
  sourceConsent?: Partial<SourceConsentState>
  globalBgProactiveEnabled?: boolean
}

export interface DafeiyuHttpHost extends DafeiyuServiceApi {
  getBootstrapState(): DafeiyuBootstrapState
  completeOnboarding(patch: Partial<SettingsState>): Promise<{
    state: DafeiyuBootstrapState
    activeSegment: StewardSegment
  }>
  onLeaseAcquired(): Promise<void>
  readonly m3Store?: M3Store
  readonly companion?: DafeiyuCompanionHttpApi
  readonly memory?: DafeiyuMemoryHttpApi
  readonly wikiBridge?: DafeiyuWikiBridgeHttpApi
  listCompanionCards?(filter?: {
    sessionId?: string
    status?: CompanionCard['status'][]
  }): Promise<CompanionCard[]>
  actOnCompanionCard?(
    cardId: string,
    body: CompanionCardActInput,
  ): Promise<CompanionCardActResult>
  updateCompanionConsent?(patch: {
    sources?: Partial<SourceConsentState>
    globalBgProactiveEnabled?: boolean
    onboarded?: boolean
    userDisplayName?: string
  }): Promise<CompanionPublicState>
  updateCompanionPreferences?(patch: CompanionPreferencesPatch): Promise<{
    ok: true
    state: CompanionPublicState
  }>
  getCompanionActivityView?(): Promise<ActivityViewPayload> | ActivityViewPayload
  runCompanionCheckNow?(opts?: { commitmentId?: string }): Promise<ManualCheckResult>
  updateCompanionCommitment?(
    id: string,
    patch: {
      state?: CommitmentState
      reminderPolicy?: CommitmentReminderPolicy
      cascadeLinkedMatter?: boolean
    },
  ): Promise<{
    commitment: CommitmentItem
    cascadedMatterId?: string
    cascadedMatterIds?: string[]
  } | null>
  distillCompanionMemories?(req: DistillMemoriesRequest): Promise<DistillMemoriesResult>
  undoCompanionMemoryDistill?(batchId: string): Promise<UndoDistillResult>
  getLegacyRemediationSummary?(): CompanionLegacyRemediationSummary | undefined
  setCompanionMode?(mode: 'companion' | 'legacy_m2'): Promise<CompanionPublicState>
  updateLegacyWorkspaceState?(patch: {
    hidden?: boolean
    archived?: boolean
  }): Promise<{ workspaceId: string | null; hidden: boolean; archived: boolean }>
}

const MAX_BODY_BYTES = 1024 * 1024

const onboardBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    language: z.enum(['zh', 'en']).optional(),
    timezone: z.string().trim().min(1).optional(),
    allowlistRoots: z.array(z.string().trim().min(1)).optional(),
    quietHours: z
      .object({
        start: z.string().trim().min(1),
        end: z.string().trim().min(1),
      })
      .optional(),
    models: z
      .object({
        primary: modelRefSchema.optional(),
        handoff: modelRefSchema.optional(),
        fallbacks: z.array(modelRefSchema).optional(),
      })
      .optional(),
    enabledSources: z.record(z.string(), z.boolean()).optional(),
    stewardFallbackEnabled: z.boolean().optional(),
    enginePaths: z.record(z.string(), z.string()).optional(),
  })
  .strict()

const rotateBodySchema = z
  .object({
    reason: z.enum(['manual', 'daily_rollover']).optional(),
  })
  .strict()

const createTaskBodySchema = z
  .object({
    title: z.string().trim().min(1),
    description: z.string().optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    engine: z.enum(['dsh', 'codex', 'agy', 'manual']).optional(),
    cwd: z.string().optional(),
    tags: z.array(z.string()).optional(),
    followUpAt: z.string().optional(),
    isCandidate: z.boolean().optional(),
    sourceRef: z.string().optional(),
  })
  .strict()

const patchTaskBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    description: z.string().optional(),
    status: taskCardStatusSchema.optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    engine: z.enum(['dsh', 'codex', 'agy', 'manual']).optional(),
    cwd: z.string().optional(),
    tags: z.array(z.string()).optional(),
    progressNote: z.string().optional(),
    followUpAt: z.string().optional(),
  })
  .strict()

const dispatchTaskBodySchema = z
  .object({
    prompt: z.string().trim().min(1).optional(),
    engine: z.enum(['dsh', 'codex', 'agy']).optional(),
    cwd: z.string().trim().min(1).optional(),
    permissionTier: z.enum(['readonly', 'workspace-write']).optional(),
    title: z.string().trim().min(1).optional(),
    description: z.string().optional(),
  })
  .strict()

const answerBodySchema = z
  .object({
    answer: z.string().trim().min(1),
  })
  .strict()

const resolveAttentionBodySchema = z
  .object({
    decision: z.enum(['allow_once', 'allow_and_add', 'deny', 'dismiss', 'answer']),
    answer: z.string().optional(),
  })
  .strict()

const patchSettingsBodySchema = settingsStateSchema.partial().strict()

const dismissBodySchema = z
  .object({
    reason: z.string().optional(),
  })
  .strict()

const scanSourcesBodySchema = z
  .object({
    sourceIds: z.array(z.string().trim().min(1)).optional(),
    limit: z.number().int().positive().max(200).optional(),
    since: z.string().trim().min(1).optional(),
  })
  .strict()

const enableProactiveBodySchema = z
  .object({
    sources: z.array(z.string().trim().min(1)).optional(),
    greet: z.boolean().optional(),
  })
  .strict()

const greetBodySchema = z
  .object({
    scan: z.boolean().optional(),
    force: z.boolean().optional(),
  })
  .strict()

const companionConsentBodySchema = z
  .object({
    sources: z
      .object({
        dsh: z.boolean().optional(),
        codex: z.boolean().optional(),
        agy: z.boolean().optional(),
        github: z.boolean().optional(),
        folder: z.boolean().optional(),
      })
      .strict()
      .optional(),
    globalBgProactiveEnabled: z.boolean().optional(),
    onboarded: z.boolean().optional(),
    userDisplayName: z.string().trim().min(1).max(80).optional(),
  })
  .strict()

const companionModeBodySchema = z
  .object({
    mode: companionModeSchema,
  })
  .strict()

const companionLegacyWorkspaceBodySchema = z
  .object({
    hidden: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .strict()

const companionRotateBodySchema = z
  .object({
    reason: z.enum(['manual', 'auto_threshold']).optional(),
  })
  .strict()

const createCompanionMemoryBodySchema = z
  .object({
    layer: memoryLayerSchema,
    canonicalKey: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(2000),
    content: z.string().max(16_000).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    projectId: z.string().trim().min(1).max(120).optional(),
    aliases: z.array(z.string().trim().min(1).max(120)).optional(),
    rootPaths: z.array(z.string().trim().min(1).max(512)).optional(),
    importance: z.enum(['low', 'normal', 'high']).optional(),
    sourceRef: z.string().trim().min(1).max(200).optional(),
    allowOverrideTombstone: z.boolean().optional(),
  })
  .strict()

const patchCompanionMemoryBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().min(1).max(2000),
    content: z.string().max(16_000).optional(),
    sourceRef: z.string().trim().min(1).max(200).optional(),
  })
  .strict()

const patchCompanionMatterBodySchema = z
  .object({
    state: matterStateSchema.optional(),
    waitingOn: z.string().max(400).optional(),
    nextStep: z.string().max(400).optional(),
    snoozeUntil: z.string().trim().min(1).max(80).optional(),
    summary: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const companionPreferencesBodySchema = z
  .object({
    userDisplayName: z.string().trim().min(1).max(80).optional(),
    replyStyle: z
      .object({
        preset: replyStylePresetSchema.optional(),
        customNote: z.string().max(240).optional(),
      })
      .strict()
      .optional(),
    checkIntervalMinutes: z.number().int().min(5).max(1440).optional(),
    proactiveContactLevel: proactiveContactLevelSchema.optional(),
    dailyProactiveMessageCap: z.number().int().min(1).max(30).optional(),
    quietHoursEnabled: z.boolean().optional(),
    quietHours: z
      .object({
        start: z.string().regex(HH_MM_RE, 'Expected valid 24-hour HH:MM time'),
        end: z.string().regex(HH_MM_RE, 'Expected valid 24-hour HH:MM time'),
      })
      .strict()
      .optional(),
    memoryDistill: z
      .object({
        enabled: z.boolean().optional(),
        dailyTokenCap: z.number().int().min(10_000).max(500_000).optional(),
      })
      .strict()
      .optional(),
    uiPrefs: z
      .object({
        panelOpen: z.boolean().optional(),
        panelWidthPx: z
          .number()
          .int()
          .min(M3_DEFAULTS.panelWidthMin)
          .max(M3_DEFAULTS.panelWidthMax)
          .optional(),
        showTechDetails: z.boolean().optional(),
      })
      .strict()
      .optional(),
    sourceConsent: z
      .object({
        dsh: z.boolean().optional(),
        codex: z.boolean().optional(),
        agy: z.boolean().optional(),
        github: z.boolean().optional(),
        folder: z.boolean().optional(),
      })
      .strict()
      .optional(),
    globalBgProactiveEnabled: z.boolean().optional(),
  })
  .strict()

const companionCheckNowBodySchema = z
  .object({
    commitmentId: z.string().trim().min(1).max(200).optional(),
  })
  .strict()

const companionDistillBodySchema = z
  .object({
    mode: z.enum(['preview', 'apply']),
    scope: z.enum(['dirty_only', 'all_active']),
    useModel: z.boolean(),
  })
  .strict()

const patchCompanionCommitmentBodySchema = z
  .object({
    state: commitmentStateSchema.optional(),
    reminderPolicy: commitmentReminderPolicySchema.strict().optional(),
    cascadeLinkedMatter: z.boolean().optional(),
  })
  .strict()
  .refine(
    (val) => val.state !== undefined || val.reminderPolicy !== undefined,
    'At least one of "state" or "reminderPolicy" must be provided',
  )

const companionKbConfigBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    vaultDir: z.string().max(1024).optional(),
    mode: kbModeSchema.optional(),
    writeAuthorized: z.boolean().optional(),
  })
  .strict()

const companionKbRevokeBodySchema = z
  .object({
    syncRecordId: z.string().trim().min(1).max(200),
  })
  .strict()

const companionCardStatusSchema = z.enum(['open', 'resolved', 'dismissed', 'expired'])

const companionCardActBodySchema = z
  .object({
    action: z.enum([
      'resolved',
      'snooze',
      'cancel_commitment',
      'approve_l2',
      'approve_l3',
      'reject',
      'kb_authorize',
      'kb_standalone',
      'kb_revoke',
      'pick_workspace',
      'dispatch_readonly',
    ]),
    snoozeUntil: z.string().trim().min(1).max(80).optional(),
    targetWorkspace: z.string().trim().min(1).max(1024).optional(),
    prompt: z.string().trim().min(1).max(16_000).optional(),
  })
  .strict()

const watcherSchedulePartialSchema = z
  .object({
    kind: z.enum(['cron', 'rrule', 'interval']).optional(),
    expression: z.string().trim().min(1).optional(),
    timezone: z.string().trim().min(1).optional(),
    jitterPercent: z.number().min(0).max(100).optional(),
    quietHours: z
      .object({
        start: z.string().trim().min(1),
        end: z.string().trim().min(1),
      })
      .strict()
      .optional(),
  })
  .strict()

const watcherSourcesSchema = z.union([
  z.literal('all-enabled'),
  z.array(
    z
      .object({
        sourceId: z.string().trim().min(1),
        config: z.record(z.string(), z.unknown()).optional(),
        exclude: z.array(z.string()).optional(),
      })
      .strict(),
  ),
])

const watcherSinkBindingSchema = z
  .object({
    connectionId: z.string().trim().min(1),
    events: z.array(sinkEventKindSchema),
  })
  .strict()

const watcherBudgetPartialSchema = z
  .object({
    maxWallMsPerRun: z.number().positive().optional(),
    maxDailyTokens: z.number().nonnegative().optional(),
  })
  .strict()

const watcherOutputPolicyPartialSchema = z
  .object({
    notifyOn: z.enum(['never', 'actionable', 'always']).optional(),
    createCandidateCards: z.boolean().optional(),
    writeDailyRecap: z.boolean().optional(),
  })
  .strict()

const createWatcherBodySchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1),
    templateId: z.string().trim().min(1).optional(),
    description: z.string().optional(),
    mode: z.enum(['off', 'observe', 'auto']).optional(),
    schedule: watcherSchedulePartialSchema.optional(),
    sources: watcherSourcesSchema.optional(),
    sinkBindings: z.array(watcherSinkBindingSchema).optional(),
    triggers: z.array(z.enum(['schedule', 'agent_idle', 'file_burst'])).optional(),
    cooldownMinutes: z.number().int().nonnegative().optional(),
    model: modelRefSchema.optional(),
    budget: watcherBudgetPartialSchema.optional(),
    outputPolicy: watcherOutputPolicyPartialSchema.optional(),
    prompt: z.string().optional(),
    habits: z.string().optional(),
    allowEmptyRun: z.boolean().optional(),
  })
  .strict()

const patchWatcherBodySchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    description: z.string().optional(),
    mode: z.enum(['off', 'observe', 'auto']).optional(),
    schedule: watcherSchedulePartialSchema.optional(),
    sources: watcherSourcesSchema.optional(),
    sinkBindings: z.array(watcherSinkBindingSchema).optional(),
    triggers: z.array(z.enum(['schedule', 'agent_idle', 'file_burst'])).optional(),
    cooldownMinutes: z.number().int().nonnegative().optional(),
    model: modelRefSchema.optional(),
    budget: watcherBudgetPartialSchema.optional(),
    outputPolicy: watcherOutputPolicyPartialSchema.optional(),
    prompt: z.string().optional(),
    allowEmptyRun: z.boolean().optional(),
  })
  .strict()

const runWatcherBodySchema = z
  .object({
    force: z.boolean().optional(),
    date: z.string().trim().min(1).optional(),
    confirmOverwrite: z.boolean().optional(),
  })
  .strict()

const putRecapBodySchema = z
  .object({
    markdown: z.string(),
  })
  .strict()

const regenerateRecapBodySchema = z
  .object({
    confirmOverwrite: z.boolean().optional(),
  })
  .strict()

const exportRecapBodySchema = z
  .object({
    connectionId: z.string().trim().min(1).optional(),
  })
  .strict()

const createSinkConnectionBodySchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    sinkId: z.string().trim().min(1),
    label: z.string().trim().min(1),
    config: z.record(z.string(), z.unknown()),
    enabled: z.boolean().optional(),
    secret: z.string().optional(),
  })
  .strict()

const patchSinkConnectionBodySchema = z
  .object({
    label: z.string().trim().min(1).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
    secret: z.string().nullable().optional(),
  })
  .strict()

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message)
  }
}

function getSingleHeader(
  req: IncomingMessage,
  name: string,
  conflictStatus: number = 400,
): string | undefined {
  const raw = req.headers[name.toLowerCase()]
  if (raw === undefined) return undefined
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    const trimmed = raw.map((v) => v.trim()).filter((v) => v.length > 0)
    if (trimmed.length === 0) return undefined
    const first = trimmed[0]!
    if (trimmed.length > 1 || raw.length > 1) {
      const hasConflict = trimmed.some((v) => v !== first)
      if (hasConflict || trimmed.length > 1) {
        throw new HttpError(
          conflictStatus,
          conflictStatus === 403 ? 'csrf_failed' : 'invalid_header',
          `Multiple "${name}" headers are not allowed`,
        )
      }
    }
    return first
  }
  return undefined
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.writableEnded) return
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(payload)
}

function assertCsrf(req: IncomingMessage): void {
  const secFetchSite = getSingleHeader(req, 'sec-fetch-site', 403)?.trim().toLowerCase()
  if (secFetchSite === 'cross-site') {
    throw new HttpError(403, 'csrf_failed', 'Cross-site request rejected')
  }

  const origin = getSingleHeader(req, 'origin', 403)?.trim()
  const host = getSingleHeader(req, 'host', 400)?.trim()

  if (origin) {
    if (!host || origin === 'null') {
      throw new HttpError(403, 'csrf_failed', 'Invalid Origin header')
    }
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      throw new HttpError(403, 'csrf_failed', 'Malformed Origin header')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(403, 'csrf_failed', 'Unsupported Origin protocol')
    }
    if (parsed.host.toLowerCase() !== host.toLowerCase()) {
      throw new HttpError(403, 'csrf_failed', 'Origin host mismatch')
    }
    return
  }

  const csrfToken = getSingleHeader(req, 'x-dafeiyu-csrf', 403)?.trim()
  if (csrfToken !== '1') {
    throw new HttpError(403, 'csrf_failed', 'Missing Origin or X-Dafeiyu-CSRF: 1 header')
  }
}

function assertOwnerLease(service: DafeiyuHttpHost): void {
  const leaseStatus = service.lease.status()
  if (!leaseStatus.isOwner) {
    throw new HttpError(409, 'passive_mode', 'Host is in passive mode', {
      ownerPid: leaseStatus.current?.pid,
    })
  }
}

function assertJsonContentTypeIfPresent(req: IncomingMessage): void {
  const ct = getSingleHeader(req, 'content-type', 400)?.trim()
  if (!ct) return
  const mediaType = ct.split(';')[0]!.trim().toLowerCase()
  if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) {
    throw new HttpError(
      415,
      'unsupported_media_type',
      `Unsupported Content-Type "${mediaType}"; expected application/json`,
    )
  }
}

async function readJsonBody(req: IncomingMessage, allowEmpty = false): Promise<unknown> {
  assertJsonContentTypeIfPresent(req)

  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    let ended = false

    const cleanup = () => {
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('error', onError)
      req.removeListener('aborted', onAborted)
      req.removeListener('close', onClose)
    }

    const fail = (err: unknown) => {
      if (done) return
      done = true
      cleanup()
      reject(err)
    }

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      total += buf.length
      if (total > MAX_BODY_BYTES) {
        fail(new HttpError(413, 'payload_too_large', 'Request body exceeds 1 MiB limit'))
        ;(req as { destroy?: () => void }).destroy?.()
        return
      }
      chunks.push(buf)
    }

    const onEnd = () => {
      ended = true
      if (done) return
      done = true
      cleanup()
      resolve(Buffer.concat(chunks).toString('utf8').trim())
    }

    const onError = (err: unknown) => {
      fail(err)
    }

    const onAborted = () => {
      fail(new HttpError(400, 'request_aborted', 'Request body stream was aborted'))
    }

    const onClose = () => {
      if (done) return
      if (!ended && !(req as { readableEnded?: boolean }).readableEnded) {
        fail(new HttpError(400, 'request_aborted', 'Request stream closed before completion'))
      }
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    req.on('close', onClose)
  })

  if (!raw) {
    if (allowEmpty) return {}
    throw new HttpError(400, 'invalid_json', 'Request body is required')
  }

  try {
    return JSON.parse(raw)
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON')
  }
}

function parseWithSchema<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new HttpError(400, 'validation_error', 'Invalid request body', {
      details: parsed.error.issues,
    })
  }
  return parsed.data
}

function decodeSafeParam(raw: string, label: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, 'invalid_parameter', `Invalid ${label} encoding`)
  }
  if (
    !decoded ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('..')
  ) {
    throw new HttpError(400, 'invalid_parameter', `Invalid ${label}`)
  }
  return decoded
}

function parseUrl(req: IncomingMessage): URL {
  const rawUrl = req.url ?? '/'
  return new URL(rawUrl, 'http://localhost')
}

function handleCaughtError(res: ServerResponse, err: unknown): void {
  if (res.headersSent || res.writableEnded) return
  if (err instanceof HttpError) {
    sendJson(res, err.status, {
      error: err.code,
      code: err.code,
      message: err.message,
      ...(err.extra ?? {}),
    })
    return
  }

  if (err instanceof Error && (err as { code?: unknown }).code === 'passive_mode') {
    const ownerPid = (err as { ownerPid?: unknown }).ownerPid
    sendJson(res, 409, {
      error: 'passive_mode',
      code: 'passive_mode',
      message: err.message,
      ...(typeof ownerPid === 'number' ? { ownerPid } : {}),
    })
    return
  }

  if (err instanceof WatcherAlreadyRunningError) {
    sendJson(res, 409, {
      error: err.code,
      code: err.code,
      message: err.message,
      watcherId: err.watcherId,
    })
    return
  }

  if (err instanceof RecapConflictError) {
    sendJson(res, 409, {
      error: err.code,
      code: err.code,
      message: err.message,
      date: err.date,
    })
    return
  }

  if (err instanceof MemoryConflictError) {
    sendJson(res, 409, {
      error: err.code,
      code: err.code,
      message: err.message,
    })
    return
  }

  if (err instanceof WikiBridgeConfigError) {
    sendJson(res, 400, {
      error: err.code,
      code: err.code,
      message: err.message,
    })
    return
  }

  if (err instanceof CardActionError) {
    sendJson(res, err.status, {
      error: err.code,
      code: err.code,
      message: err.message,
      ...(err.extra ?? {}),
    })
    return
  }

  if (err instanceof z.ZodError) {
    sendJson(res, 400, {
      error: 'validation_error',
      code: 'validation_error',
      message: 'Invalid request payload',
      details: err.issues,
    })
    return
  }

  const message = err instanceof Error ? err.message : 'Request failed'
  if (/credentials service is unavailable/i.test(message)) {
    sendJson(res, 503, { error: 'credentials_unavailable', code: 'credentials_unavailable', message })
    return
  }
  if (/not found/i.test(message)) {
    sendJson(res, 404, { error: 'not_found', message })
    return
  }
  if (
    /illegal|invalid|required|requires|expected|cannot|must\b|already|expired|missing|escapes|unsupported|unknown|empty/i.test(
      message,
    )
  ) {
    sendJson(res, 400, { error: 'bad_request', message })
    return
  }
  sendJson(res, 500, { error: 'internal_error', message: 'Internal server error' })
}

function wrapHandler(
  fn: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>,
): DshWebRoute['handler'] {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = parseUrl(req)
      await fn(req, res, url)
    } catch (err) {
      handleCaughtError(res, err)
    }
  }
}

/**
 * Register all authenticated `/__dafeiyu/*` HTTP routes onto `ctx.webServer`.
 * Every route declares `auth: 'required'`; every non-GET route enforces CSRF Origin / X-Dafeiyu-CSRF
 * and passive-mode `409` protection (except `/__dafeiyu/lease/takeover`).
 */
export function registerDafeiyuHttpRoutes(
  webServer: DshWebServerService,
  service: DafeiyuHttpHost,
): () => void {
  const routes: DshWebRoute[] = [
    {
      kind: 'exact',
      path: `${API_PREFIX}/state`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        sendJson(res, 200, service.getBootstrapState())
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/onboard`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(onboardBodySchema, raw)
        const currentSettings = service.store.getSettings()
        const patch: Partial<SettingsState> = {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
          ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
          ...(body.allowlistRoots !== undefined ? { allowlistRoots: body.allowlistRoots } : {}),
          ...(body.quietHours !== undefined ? { quietHours: body.quietHours } : {}),
          ...(body.enabledSources !== undefined ? { enabledSources: body.enabledSources } : {}),
          ...(body.stewardFallbackEnabled !== undefined
            ? { stewardFallbackEnabled: body.stewardFallbackEnabled }
            : {}),
          ...(body.enginePaths !== undefined ? { enginePaths: body.enginePaths } : {}),
          ...(body.models !== undefined
            ? {
                models: {
                  ...currentSettings.models,
                  ...body.models,
                  fallbacks: body.models.fallbacks ?? currentSettings.models.fallbacks,
                },
              }
            : {}),
        }
        const out = await service.completeOnboarding(patch)
        sendJson(res, 200, { ok: true, ...out })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/settings`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'PATCH') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const raw = await readJsonBody(req)
        const patch = parseWithSchema(patchSettingsBodySchema, raw)
        const settings = await service.updateSettings(patch)
        sendJson(res, 200, { settings })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/lease/takeover`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        const acquired = await service.lease.forceTakeoverIfDead()
        if (!acquired) {
          const cur = service.lease.status()
          throw new HttpError(409, 'lease_held', 'Lease is still held by a live host process', {
            ownerPid: cur.current?.pid,
          })
        }
        await service.onLeaseAcquired()
        sendJson(res, 200, { ok: true, lease: service.lease.status() })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/segments`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/segments`.length)

        if (sub === '/rotate') {
          if (req.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(rotateBodySchema, raw)
          const segment = await service.segments.rotateSegment(body.reason ?? 'manual')
          sendJson(res, 200, { segment })
          return
        }

        const handoffMatch = sub.match(/^\/([^/]+)\/handoff$/)
        if (handoffMatch) {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const segmentId = decodeSafeParam(handoffMatch[1]!, 'segmentId')
          const seg = service.segments.listSegments().find((s) => s.id === segmentId)
          if (!seg) {
            throw new HttpError(404, 'not_found', `Segment "${segmentId}" not found`)
          }
          const relPath =
            seg.handoffFile ?? `segments/handoff-${String(seg.seq).padStart(4, '0')}.md`
          const markdown = await service.store.readRelativeFile(relPath)
          if (markdown === null) {
            throw new HttpError(404, 'not_found', `Handoff file for "${segmentId}" not found`)
          }
          sendJson(res, 200, {
            segmentId: seg.id,
            seq: seg.seq,
            handoffFile: relPath,
            markdown,
          })
          return
        }

        throw new HttpError(404, 'not_found', 'Unknown segments endpoint')
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/tasks`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/tasks`.length)

        if (sub === '' || sub === '/') {
          if (req.method === 'GET') {
            const statusParam = url.searchParams.get('status')
            const engineParam = url.searchParams.get('engine') ?? undefined
            let statuses: TaskCardStatus[] | undefined
            if (statusParam) {
              const rawStatuses = statusParam
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
              statuses = parseWithSchema(z.array(taskCardStatusSchema), rawStatuses)
            }
            const tasks = service.tasks.listCards({
              ...(statuses ? { status: statuses } : {}),
              ...(engineParam ? { engine: engineParam } : {}),
            })
            sendJson(res, 200, { tasks })
            return
          }

          if (req.method === 'POST') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const body = parseWithSchema(createTaskBodySchema, raw)
            const result = await service.createTask({
              ...body,
              origin: 'manual',
              isCandidate: body.isCandidate ?? false,
            })
            sendJson(res, 201, result)
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        const actionMatch = sub.match(/^\/([^/]+)(?:\/(dispatch|cancel|accept|dismiss|answer|runs))?$/)
        if (!actionMatch) {
          throw new HttpError(404, 'not_found', 'Unknown tasks endpoint')
        }

        const taskId = decodeSafeParam(actionMatch[1]!, 'taskId')
        const action = actionMatch[2]

        if (!action) {
          if (req.method !== 'PATCH') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          const raw = await readJsonBody(req)
          const patch = parseWithSchema(patchTaskBodySchema, raw)
          const card = await service.updateTask(taskId, patch)
          sendJson(res, 200, { card })
          return
        }

        if (action === 'runs') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const card = service.tasks.getCard(taskId)
          if (!card) {
            throw new HttpError(404, 'not_found', `TaskCard "${taskId}" not found`)
          }
          const runs: TaskRun[] = service.tasks.listRuns(taskId)
          sendJson(res, 200, { runs })
          return
        }

        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)

        if (action === 'dispatch') {
          const card: TaskCard | undefined = service.tasks.getCard(taskId)
          if (!card) {
            throw new HttpError(404, 'not_found', `TaskCard "${taskId}" not found`)
          }
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(dispatchTaskBodySchema, raw)
          const activeSeg = service.segments.getActiveSegment()
          const ownership = activeSeg ? service.resolveOwnership(activeSeg.sessionId) : undefined
          const engine =
            body.engine ?? (card.engine === 'manual' ? 'dsh' : card.engine)
          const result = await service.dispatchTask({
            taskCardId: card.id,
            title: body.title ?? card.title,
            description: body.description ?? card.description,
            prompt: body.prompt ?? (card.description || card.title),
            engine,
            cwd: body.cwd ?? card.cwd ?? service.store.paths.workspaceDir,
            permissionTier: body.permissionTier ?? 'readonly',
            origin: 'user',
            accessMode: ownership?.accessMode ?? 'workspace-write',
          })
          sendJson(res, 200, result)
          return
        }

        if (action === 'cancel') {
          const card = await service.cancelTask(taskId)
          sendJson(res, 200, { card })
          return
        }

        if (action === 'accept') {
          const card = await service.tasks.acceptCandidate(taskId)
          sendJson(res, 200, { card })
          return
        }

        if (action === 'dismiss') {
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(dismissBodySchema, raw)
          await service.tasks.dismissCandidate(taskId, body.reason)
          sendJson(res, 200, { ok: true })
          return
        }

        if (action === 'answer') {
          const raw = await readJsonBody(req)
          const body = parseWithSchema(answerBodySchema, raw)
          const run = await service.tasks.answerQuestion(taskId, body.answer)
          sendJson(res, 200, { run })
          return
        }
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/runs`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        const sub = url.pathname.slice(`${API_PREFIX}/runs`.length)
        const match = sub.match(/^\/([^/]+)\/output$/)
        if (!match) {
          throw new HttpError(404, 'not_found', 'Unknown runs endpoint')
        }
        const runId = decodeSafeParam(match[1]!, 'runId')
        const { run, output } = await service.readRunOutput(runId)
        sendJson(res, 200, { runId: run.id, run, output })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/attention`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/attention`.length)

        if (sub === '' || sub === '/') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const rawStatus = url.searchParams.get('status')
          const status = rawStatus === 'all' ? 'all' : 'open'
          const items = service.tasks.listAttention(status)
          sendJson(res, 200, { items })
          return
        }

        const resolveMatch = sub.match(/^\/([^/]+)\/resolve$/)
        if (resolveMatch) {
          if (req.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          const attId = decodeSafeParam(resolveMatch[1]!, 'attentionId')
          const raw = await readJsonBody(req)
          const body = parseWithSchema(resolveAttentionBodySchema, raw)
          const item = await service.tasks.resolveAttention(attId, body)
          sendJson(res, 200, { item })
          return
        }

        throw new HttpError(404, 'not_found', 'Unknown attention endpoint')
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/sources`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        const sources = await service.listSources()
        sendJson(res, 200, { sources })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/sources/scan`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(scanSourcesBodySchema, raw)
        const result = await service.scanSources(body)
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/sources/enable-proactive`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(enableProactiveBodySchema, raw)
        const out = await service.enableProactive(body)
        sendJson(res, 200, out)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/engines`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        const engines = await service.listEngines()
        sendJson(res, 200, { engines })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/templates`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        const templates = service.listTemplates()
        sendJson(res, 200, { templates })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/watchers`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/watchers`.length)

        if (sub === '' || sub === '/') {
          if (req.method === 'GET') {
            const rawWatchers = service.listWatchers()
            const watchers = await Promise.all(
              rawWatchers.map(async (w) => ({
                ...w,
                prompt: await service.watcherStore.readPrompt(w.id),
              })),
            )
            sendJson(res, 200, { watchers })
            return
          }

          if (req.method === 'POST') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const body = parseWithSchema(createWatcherBodySchema, raw)
            const result = await service.createWatcher(body)
            sendJson(res, 201, result)
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        const match = sub.match(/^\/([^/]+)(?:\/(run|runs))?$/)
        if (!match) {
          throw new HttpError(404, 'not_found', 'Unknown watchers endpoint')
        }
        const watcherId = decodeSafeParam(match[1]!, 'watcherId')
        const action = match[2]

        if (!action) {
          if (req.method === 'GET') {
            const found = await service.getWatcher(watcherId)
            if (!found) {
              throw new HttpError(404, 'not_found', `Watcher "${watcherId}" not found`)
            }
            sendJson(res, 200, found)
            return
          }

          if (req.method === 'PATCH') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const patch = parseWithSchema(patchWatcherBodySchema, raw)
            const result = await service.updateWatcher(watcherId, patch)
            sendJson(res, 200, result)
            return
          }

          if (req.method === 'DELETE') {
            assertCsrf(req)
            assertOwnerLease(service)
            const result = await service.deleteWatcher(watcherId)
            sendJson(res, 200, result)
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        if (action === 'run') {
          if (req.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(runWatcherBodySchema, raw)
          const result = await service.runWatcher(watcherId, body)
          sendJson(res, 200, result)
          return
        }

        if (action === 'runs') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const rawLimit = url.searchParams.get('limit')
          let limit = 20
          if (rawLimit !== null) {
            const parsed = Number(rawLimit)
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
              throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
            }
            limit = parsed
          }
          const runs = await service.listWatcherRuns(watcherId, limit)
          sendJson(res, 200, { runs })
          return
        }
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/recaps`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/recaps`.length)

        if (sub === '' || sub === '/') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const recaps = service.listRecaps()
          sendJson(res, 200, { recaps })
          return
        }

        const match = sub.match(/^\/([^/]+)(?:\/(regenerate|export))?$/)
        if (!match) {
          throw new HttpError(404, 'not_found', 'Unknown recaps endpoint')
        }
        const date = decodeSafeParam(match[1]!, 'date')
        const action = match[2]

        if (!action) {
          if (req.method === 'GET') {
            const resData = await service.readRecap(date)
            sendJson(res, 200, { date, ...resData })
            return
          }

          if (req.method === 'PUT') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const body = parseWithSchema(putRecapBodySchema, raw)
            const result = await service.saveRecapEdit(date, body.markdown)
            sendJson(res, 200, result)
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)

        if (action === 'regenerate') {
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(regenerateRecapBodySchema, raw)
          const result = await service.regenerateRecap(date, body)
          sendJson(res, 200, result)
          return
        }

        if (action === 'export') {
          const raw = await readJsonBody(req, true)
          const body = parseWithSchema(exportRecapBodySchema, raw)
          const result = await service.exportRecap(date, body.connectionId)
          sendJson(res, 200, result)
          return
        }
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/sinks`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        const sinks = service.listSinks()
        sendJson(res, 200, { sinks })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/sinks/connections`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/sinks/connections`.length)

        if (sub === '' || sub === '/') {
          if (req.method === 'GET') {
            const connections = await service.listSinkConnections()
            sendJson(res, 200, { connections })
            return
          }

          if (req.method === 'POST') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const body = parseWithSchema(createSinkConnectionBodySchema, raw)
            const connection = await service.createSinkConnection(body)
            sendJson(res, 201, { connection })
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        const match = sub.match(/^\/([^/]+)$/)
        if (!match) {
          throw new HttpError(404, 'not_found', 'Unknown sink connections endpoint')
        }
        const connId = decodeSafeParam(match[1]!, 'connectionId')

        if (req.method === 'PATCH') {
          assertCsrf(req)
          assertOwnerLease(service)
          const raw = await readJsonBody(req)
          const patch = parseWithSchema(patchSinkConnectionBodySchema, raw)
          const connection = await service.updateSinkConnection(connId, patch)
          sendJson(res, 200, { connection })
          return
        }

        if (req.method === 'DELETE') {
          assertCsrf(req)
          assertOwnerLease(service)
          const result = await service.deleteSinkConnection(connId)
          sendJson(res, 200, result)
          return
        }

        throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/budget`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        sendJson(res, 200, service.getBudget())
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/steward/greet`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(greetBodySchema, raw)
        const result = await service.greetSteward(body)
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/state`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        sendJson(res, 200, await service.companion.getPublicState())
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/history`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const rawBefore = url.searchParams.get('beforeSegmentSeq')
        let beforeSegmentSeq: number | undefined
        if (rawBefore !== null && rawBefore !== '') {
          const parsed = Number(rawBefore)
          if (!Number.isInteger(parsed) || parsed < 1) {
            throw new HttpError(
              400,
              'invalid_parameter',
              'Invalid beforeSegmentSeq query parameter',
            )
          }
          beforeSegmentSeq = parsed
        }
        const rawBeforeSeq = url.searchParams.get('beforeSeq')
        let beforeSeq: number | undefined
        if (rawBeforeSeq !== null && rawBeforeSeq !== '') {
          const parsed = Number(rawBeforeSeq)
          if (!Number.isInteger(parsed) || parsed < 0) {
            throw new HttpError(400, 'invalid_parameter', 'Invalid beforeSeq query parameter')
          }
          if (beforeSegmentSeq === undefined) {
            throw new HttpError(
              400,
              'invalid_parameter',
              'beforeSeq requires beforeSegmentSeq query parameter',
            )
          }
          beforeSeq = parsed
        }
        const rawLimit = url.searchParams.get('limit')
        let limit: number | undefined
        if (rawLimit !== null && rawLimit !== '') {
          const parsed = Number(rawLimit)
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
            throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
          }
          limit = parsed
        }
        const result = await service.companion.readUnifiedHistory({
          ...(beforeSegmentSeq !== undefined ? { beforeSegmentSeq } : {}),
          ...(beforeSeq !== undefined ? { beforeSeq } : {}),
          ...(limit !== undefined ? { limit } : {}),
        })
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/mark-read`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const result = await service.companion.markRead()
        sendJson(res, 200, { ok: true, ...result })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/preferences`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'PATCH') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.updateCompanionPreferences) {
          throw new HttpError(503, 'companion_unavailable', 'Companion preferences are unavailable')
        }
        const raw = await readJsonBody(req)
        const body = parseWithSchema(companionPreferencesBodySchema, raw)
        const result = await service.updateCompanionPreferences(body)
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/activity-view`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        if (!service.getCompanionActivityView) {
          throw new HttpError(503, 'companion_unavailable', 'Companion activity view is unavailable')
        }
        const view = await service.getCompanionActivityView()
        sendJson(res, 200, view)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/check-now`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.runCompanionCheckNow) {
          throw new HttpError(503, 'companion_unavailable', 'Manual check is unavailable')
        }
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(companionCheckNowBodySchema, raw)
        const result = await service.runCompanionCheckNow(
          body.commitmentId !== undefined ? { commitmentId: body.commitmentId } : undefined,
        )
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/consent`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(companionConsentBodySchema, raw)
        let state: CompanionPublicState
        if (service.updateCompanionConsent) {
          state = await service.updateCompanionConsent(body)
        } else if (service.m3Store) {
          await service.m3Store.updateCompanionMeta((cur) => ({
            ...cur,
            ...(body.sources !== undefined
              ? { sourceConsent: { ...cur.sourceConsent, ...body.sources } }
              : {}),
            ...(body.globalBgProactiveEnabled !== undefined
              ? { globalBgProactiveEnabled: body.globalBgProactiveEnabled }
              : {}),
            ...(body.onboarded !== undefined ? { onboarded: body.onboarded } : {}),
            ...(body.userDisplayName !== undefined
              ? { userDisplayName: body.userDisplayName }
              : {}),
          }))
          state = await service.companion.getPublicState()
        } else {
          throw new HttpError(503, 'companion_unavailable', 'Companion store is unavailable')
        }
        sendJson(res, 200, { ok: true, state })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/mode`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const raw = await readJsonBody(req)
        const body = parseWithSchema(companionModeBodySchema, raw)
        let state: CompanionPublicState
        if (service.setCompanionMode) {
          state = await service.setCompanionMode(body.mode)
        } else if (service.m3Store) {
          await service.m3Store.updateCompanionMeta((cur) => ({
            ...cur,
            mode: body.mode,
          }))
          state = await service.companion.getPublicState()
        } else {
          throw new HttpError(503, 'companion_unavailable', 'Companion store is unavailable')
        }
        sendJson(res, 200, { ok: true, state })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/legacy-workspace`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(companionLegacyWorkspaceBodySchema, raw)
        let legacyWorkspace: { workspaceId: string | null; hidden: boolean; archived: boolean }
        if (service.updateLegacyWorkspaceState) {
          legacyWorkspace = await service.updateLegacyWorkspaceState(body)
        } else if (service.m3Store) {
          const updated = await service.m3Store.updateCompanionMeta((cur) => ({
            ...cur,
            ...(body.hidden !== undefined ? { legacyWorkspaceHidden: body.hidden } : {}),
            ...(body.archived !== undefined ? { legacyWorkspaceArchived: body.archived } : {}),
          }))
          legacyWorkspace = {
            workspaceId: updated.legacyWorkspaceId ?? null,
            hidden: updated.legacyWorkspaceHidden,
            archived: updated.legacyWorkspaceArchived,
          }
        } else {
          throw new HttpError(503, 'companion_unavailable', 'Companion store is unavailable')
        }
        sendJson(res, 200, { ok: true, legacyWorkspace })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/rotate`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const raw = await readJsonBody(req, true)
        const body = parseWithSchema(companionRotateBodySchema, raw)
        const segment = await service.companion.rotateCompanionSegment(body.reason ?? 'manual')
        sendJson(res, 200, { ok: true, segment })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/recover`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.companion) {
          throw new HttpError(503, 'companion_unavailable', 'Companion runtime is unavailable')
        }
        const segment = await service.companion.recoverWithNewSegment()
        sendJson(res, 200, { ok: true, segment })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/companion/memories`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (!service.memory) {
          throw new HttpError(503, 'memory_unavailable', 'Companion memory engine is unavailable')
        }
        const sub = url.pathname.slice(`${API_PREFIX}/companion/memories`.length)

        if (sub === '' || sub === '/') {
          if (req.method === 'GET') {
            const rawLayer = url.searchParams.get('layer')
            const layer: MemoryLayer | undefined =
              rawLayer && rawLayer.trim()
                ? parseWithSchema(memoryLayerSchema, rawLayer.trim())
                : undefined
            const rawStatus = url.searchParams.get('status')
            const status: MemoryStatus | undefined =
              rawStatus && rawStatus.trim()
                ? parseWithSchema(memoryStatusSchema, rawStatus.trim())
                : undefined
            const projectId = url.searchParams.get('projectId')?.trim() || undefined
            const query = url.searchParams.get('query')?.trim() || undefined
            const rawLimit = url.searchParams.get('limit')
            let limit: number | undefined
            if (rawLimit !== null && rawLimit !== '') {
              const parsed = Number(rawLimit)
              if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
                throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
              }
              limit = parsed
            }
            const rawMemories = await service.memory.listMemories({
              ...(layer ? { layer } : {}),
              ...(status ? { status } : {}),
              ...(projectId ? { projectId } : {}),
              ...(query ? { query } : {}),
              ...(limit !== undefined ? { limit } : {}),
            })
            const memories = rawMemories.map((m) => ({
              ...m,
              distillTier: m.distillTier ?? 'raw',
              userLocked: Boolean(m.userLocked),
              ...(m.content && m.content !== m.summary ? { sourceExcerpt: m.content } : {}),
            }))
            const legacyRemediationSummary = service.getLegacyRemediationSummary
              ? service.getLegacyRemediationSummary()
              : service.companion
                ? (await service.companion.getPublicState()).legacyRemediationSummary
                : undefined
            sendJson(res, 200, {
              memories,
              ...(legacyRemediationSummary ? { legacyRemediationSummary } : {}),
            })
            return
          }

          if (req.method === 'POST') {
            assertCsrf(req)
            assertOwnerLease(service)
            const raw = await readJsonBody(req)
            const body = parseWithSchema(createCompanionMemoryBodySchema, raw)
            const result = await service.memory.writeMemory({
              layer: body.layer,
              ...(body.canonicalKey !== undefined ? { canonicalKey: body.canonicalKey } : {}),
              title: body.title,
              summary: body.summary,
              ...(body.content !== undefined ? { content: body.content } : {}),
              ...(body.category !== undefined ? { category: body.category } : {}),
              ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
              ...(body.aliases !== undefined ? { aliases: body.aliases } : {}),
              ...(body.rootPaths !== undefined ? { rootPaths: body.rootPaths } : {}),
              ...(body.importance !== undefined ? { importance: body.importance } : {}),
              ...(body.allowOverrideTombstone !== undefined
                ? { allowOverrideTombstone: body.allowOverrideTombstone }
                : {}),
              sourceKind: 'user_edit',
              sourceRef: body.sourceRef ?? 'companion-ui',
              userConfirmed: true,
              confidence: 1,
            })
            if (result.action === 'rejected_tombstone') {
              throw new HttpError(
                409,
                'memory_tombstoned',
                'Memory was previously forgotten; pass allowOverrideTombstone: true to recreate it',
              )
            }
            sendJson(res, result.action === 'created' ? 201 : 200, result)
            return
          }

          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }

        if (sub === '/distill') {
          if (req.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          if (!service.distillCompanionMemories) {
            throw new HttpError(
              503,
              'memory_distill_unavailable',
              'Memory distillation coordinator is unavailable',
            )
          }
          const raw = await readJsonBody(req)
          const body = parseWithSchema(companionDistillBodySchema, raw)
          const result = await service.distillCompanionMemories(body)
          sendJson(res, 200, result)
          return
        }

        const undoDistillMatch = sub.match(/^\/distill\/([^/]+)\/undo$/)
        if (undoDistillMatch) {
          if (req.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          assertCsrf(req)
          assertOwnerLease(service)
          if (!service.undoCompanionMemoryDistill) {
            throw new HttpError(
              503,
              'memory_distill_unavailable',
              'Memory distillation coordinator is unavailable',
            )
          }
          const batchId = decodeSafeParam(undoDistillMatch[1]!, 'batchId')
          const result = await service.undoCompanionMemoryDistill(batchId)
          sendJson(res, 200, result)
          return
        }

        const idMatch = sub.match(/^\/([^/]+)$/)
        if (!idMatch) {
          throw new HttpError(404, 'not_found', 'Unknown companion memories endpoint')
        }
        const memoryId = decodeSafeParam(idMatch[1]!, 'memoryId')

        if (req.method === 'PATCH') {
          assertCsrf(req)
          assertOwnerLease(service)
          const raw = await readJsonBody(req)
          const body = parseWithSchema(patchCompanionMemoryBodySchema, raw)
          const result = await service.memory.correctMemory(memoryId, {
            ...(body.title !== undefined ? { title: body.title } : {}),
            summary: body.summary,
            ...(body.content !== undefined ? { content: body.content } : {}),
            ...(body.sourceRef !== undefined ? { sourceRef: body.sourceRef } : {}),
            sourceKind: 'user_edit',
          })
          sendJson(res, 200, { ok: true, ...result })
          return
        }

        if (req.method === 'DELETE') {
          assertCsrf(req)
          assertOwnerLease(service)
          const hardDelete = url.searchParams.get('hard') === 'true'
          const result = await service.memory.forgetMemory(memoryId, { hardDelete })
          if (!result.forgotten) {
            throw new HttpError(404, 'not_found', `Memory "${memoryId}" not found`)
          }
          sendJson(res, 200, { ok: true, forgotten: true, hardDeleted: hardDelete })
          return
        }

        throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/companion/matters`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (!service.memory) {
          throw new HttpError(503, 'memory_unavailable', 'Companion memory engine is unavailable')
        }
        const sub = url.pathname.slice(`${API_PREFIX}/companion/matters`.length)

        if (sub === '' || sub === '/') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const rawState = url.searchParams.get('state')
          let state: MatterState[] | undefined
          if (rawState && rawState.trim()) {
            const parts = rawState
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
            state = parseWithSchema(z.array(matterStateSchema), parts)
          }
          const projectId = url.searchParams.get('projectId')?.trim() || undefined
          const rawLimit = url.searchParams.get('limit')
          let limit: number | undefined
          if (rawLimit !== null && rawLimit !== '') {
            const parsed = Number(rawLimit)
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
              throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
            }
            limit = parsed
          }
          const matters = await service.memory.listMatters({
            ...(state ? { state } : {}),
            ...(projectId ? { projectId } : {}),
            ...(limit !== undefined ? { limit } : {}),
          })
          sendJson(res, 200, { matters })
          return
        }

        const idMatch = sub.match(/^\/([^/]+)$/)
        if (!idMatch) {
          throw new HttpError(404, 'not_found', 'Unknown companion matters endpoint')
        }
        if (req.method !== 'PATCH') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const matterId = decodeSafeParam(idMatch[1]!, 'matterId')
        const raw = await readJsonBody(req)
        const body = parseWithSchema(patchCompanionMatterBodySchema, raw)
        let targetState = body.state
        if (!targetState) {
          const existing = (await service.memory.listMatters()).find((m) => m.id === matterId)
          if (!existing) {
            throw new HttpError(404, 'not_found', `Matter "${matterId}" not found`)
          }
          targetState = existing.state
        }
        const matter = await service.memory.transitionMatterState(matterId, targetState, {
          ...(body.waitingOn !== undefined ? { waitingOn: body.waitingOn } : {}),
          ...(body.nextStep !== undefined ? { nextStep: body.nextStep } : {}),
          ...(body.snoozeUntil !== undefined ? { snoozeUntil: body.snoozeUntil } : {}),
          ...(body.summary !== undefined ? { summary: body.summary } : {}),
        })
        if (!matter) {
          throw new HttpError(404, 'not_found', `Matter "${matterId}" not found`)
        }
        sendJson(res, 200, { ok: true, matter })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/companion/commitments`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (!service.memory) {
          throw new HttpError(503, 'memory_unavailable', 'Companion memory engine is unavailable')
        }
        const sub = url.pathname.slice(`${API_PREFIX}/companion/commitments`.length)

        if (sub === '' || sub === '/') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const rawState = url.searchParams.get('state')
          let state: CommitmentState[] | undefined
          if (rawState && rawState.trim()) {
            const parts = rawState
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
            state = parseWithSchema(z.array(commitmentStateSchema), parts)
          }
          const projectId = url.searchParams.get('projectId')?.trim() || undefined
          const matterId = url.searchParams.get('matterId')?.trim() || undefined
          const rawLimit = url.searchParams.get('limit')
          let limit: number | undefined
          if (rawLimit !== null && rawLimit !== '') {
            const parsed = Number(rawLimit)
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
              throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
            }
            limit = parsed
          }
          const commitments = await service.memory.listCommitments({
            ...(state ? { state } : {}),
            ...(projectId ? { projectId } : {}),
            ...(matterId ? { matterId } : {}),
            ...(limit !== undefined ? { limit } : {}),
          })
          sendJson(res, 200, { commitments })
          return
        }

        const idMatch = sub.match(/^\/([^/]+)$/)
        if (!idMatch) {
          throw new HttpError(404, 'not_found', 'Unknown companion commitments endpoint')
        }
        if (req.method !== 'PATCH') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        const commitmentId = decodeSafeParam(idMatch[1]!, 'commitmentId')
        const raw = await readJsonBody(req)
        const body = parseWithSchema(patchCompanionCommitmentBodySchema, raw)
        if (service.updateCompanionCommitment) {
          const result = await service.updateCompanionCommitment(commitmentId, body)
          if (!result) {
            throw new HttpError(404, 'not_found', `Commitment "${commitmentId}" not found`)
          }
          sendJson(res, 200, {
            ok: true,
            commitment: result.commitment,
            ...(result.cascadedMatterId ? { cascadedMatterId: result.cascadedMatterId } : {}),
            ...(result.cascadedMatterIds && result.cascadedMatterIds.length > 0
              ? { cascadedMatterIds: result.cascadedMatterIds }
              : {}),
          })
          return
        }
        if (body.state === undefined) {
          throw new HttpError(
            503,
            'companion_unavailable',
            'Commitment reminderPolicy updates are unavailable',
          )
        }
        const commitment = await service.memory.transitionCommitmentState(commitmentId, body.state)
        if (!commitment) {
          throw new HttpError(404, 'not_found', `Commitment "${commitmentId}" not found`)
        }
        sendJson(res, 200, { ok: true, commitment })
      }),
    },
    {
      kind: 'prefix',
      path: `${API_PREFIX}/companion/cards`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        const sub = url.pathname.slice(`${API_PREFIX}/companion/cards`.length)

        if (sub === '' || sub === '/') {
          if (req.method !== 'GET') {
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
          }
          const sessionId = url.searchParams.get('sessionId')?.trim() || undefined
          const rawStatus = url.searchParams.get('status')
          let statuses: CompanionCard['status'][] | undefined
          if (rawStatus && rawStatus.trim()) {
            const parts = rawStatus
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
            statuses = parseWithSchema(z.array(companionCardStatusSchema), parts)
          }
          let cards: CompanionCard[]
          if (service.listCompanionCards) {
            cards = await service.listCompanionCards({
              ...(sessionId ? { sessionId } : {}),
              ...(statuses ? { status: statuses } : {}),
            })
          } else if (service.m3Store) {
            const allowed = statuses ? new Set(statuses) : null
            cards = service.m3Store
              .table('companion_cards')
              .list()
              .filter((c) => (!sessionId || c.sessionId === sessionId) && (!allowed || allowed.has(c.status)))
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          } else {
            throw new HttpError(503, 'companion_unavailable', 'Companion store is unavailable')
          }
          sendJson(res, 200, { cards })
          return
        }

        const actMatch = sub.match(/^\/([^/]+)\/act$/)
        if (!actMatch) {
          throw new HttpError(404, 'not_found', 'Unknown companion cards endpoint')
        }
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.actOnCompanionCard) {
          throw new HttpError(503, 'companion_unavailable', 'Companion card actions are unavailable')
        }
        const cardId = decodeSafeParam(actMatch[1]!, 'cardId')
        const raw = await readJsonBody(req)
        const body = parseWithSchema(companionCardActBodySchema, raw)
        const result = await service.actOnCompanionCard(cardId, body)
        sendJson(res, 200, result)
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/kb/status`,
      auth: 'required',
      handler: wrapHandler(async (req, res, url) => {
        if (req.method !== 'GET') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        if (!service.wikiBridge) {
          throw new HttpError(503, 'kb_bridge_unavailable', 'Knowledge base bridge is unavailable')
        }
        const rawLimit = url.searchParams.get('limit')
        let limit = 50
        if (rawLimit !== null && rawLimit !== '') {
          const parsed = Number(rawLimit)
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
            throw new HttpError(400, 'invalid_parameter', 'Invalid limit query parameter')
          }
          limit = parsed
        }
        const [status, records] = await Promise.all([
          service.wikiBridge.getStatus(),
          service.wikiBridge.listSyncRecords(limit),
        ])
        sendJson(res, 200, { status, records })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/kb/config`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.wikiBridge) {
          throw new HttpError(503, 'kb_bridge_unavailable', 'Knowledge base bridge is unavailable')
        }
        const raw = await readJsonBody(req)
        const body = parseWithSchema(companionKbConfigBodySchema, raw)
        const kbConfig = await service.wikiBridge.configure(body)
        const status = await service.wikiBridge.getStatus()
        sendJson(res, 200, { ok: true, kbConfig, status })
      }),
    },
    {
      kind: 'exact',
      path: `${API_PREFIX}/companion/kb/revoke`,
      auth: 'required',
      handler: wrapHandler(async (req, res) => {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed')
        }
        assertCsrf(req)
        assertOwnerLease(service)
        if (!service.wikiBridge) {
          throw new HttpError(503, 'kb_bridge_unavailable', 'Knowledge base bridge is unavailable')
        }
        const raw = await readJsonBody(req)
        const body = parseWithSchema(companionKbRevokeBodySchema, raw)
        const result = await service.wikiBridge.revokeCandidate(body.syncRecordId)
        if (result.revoked) {
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        const statusCode =
          result.reason === 'not_found'
            ? 404
            : result.reason === 'path_escape'
              ? 403
              : result.reason === 'unavailable'
                ? 503
                : result.reason === 'io_error'
                  ? 500
                  : // modified_by_user, already_revoked, vault_mismatch
                    409
        sendJson(res, statusCode, { error: result.reason, code: result.reason, ...result })
      }),
    },
  ]

  const disposers = routes.map((route) => webServer.register(route))
  let disposed = false

  return () => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try {
        disposers[i]!()
      } catch {
        // Best-effort route cleanup
      }
    }
  }
}
