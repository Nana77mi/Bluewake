import * as React from 'react'
import { API_PREFIX, M3_DEFAULTS } from '../shared/constants.js'
import type {
  ActivityItem,
  ApiErrorBody,
  AttentionItem,
  DailyBudget,
  DailyRecap,
  ModelRef,
  PermissionTier,
  SettingsState,
  SinkConnection,
  SinkEventKind,
  SourceCursor,
  StewardSegment,
  TaskCard,
  TaskCardStatus,
  TaskRun,
  TemplateDefinition,
  WatcherEnvelope,
  WatcherInstance,
} from '../shared/schemas.js'
import type { LeaseStatus } from '../host/lease.js'

export type CompanionMode = 'companion' | 'legacy_m2'
export type CompanionPanelTab = 'activity' | 'memory' | 'custom'
export type ReplyStylePreset = 'warm_concise' | 'direct_calm' | 'lively_companion'
export type ProactiveContactLevel = 'quiet' | 'balanced' | 'active'
export type MemoryDistillTier = 'raw' | 'rule_v1' | 'turn_inline' | 'model_v1'
export type MemorySpeakerAttribution = 'user_explicit' | 'observed_work' | 'assistant_inference'
export type SilentReason =
  | 'no_new_signals'
  | 'quiet_hours'
  | 'cooldown'
  | 'daily_message_cap'
  | 'below_contact_threshold'
  | 'false_alarm_verified'
  | 'budget_capped'
  | 'passive_lease'

export type TimelineEventKind =
  | 'commitment_created'
  | 'commitment_paused'
  | 'commitment_resumed'
  | 'commitment_ended'
  | 'check_completed_quiet'
  | 'proactive_finding'
  | 'proactive_deferred'
  | 'task_dispatched'
  | 'task_finished'
  | 'catchup_completed'

export const PANEL_UI_STORAGE_KEY = 'dafeiyu.panel.ui.v1'

export interface CompanionReplyStyle {
  preset: ReplyStylePreset
  customNote?: string
}

export interface CompanionMemoryDistillConfig {
  enabled: boolean
  dailyTokenCap: number
}

export interface CompanionUiPrefs {
  panelOpen: boolean
  panelWidthPx: number
  showTechDetails: boolean
}

export interface CompanionCheckTelemetry {
  lastGlobalCheckAt?: string
  nextGlobalCheckAt?: string
  lastGlobalCheckOutcome?: string
  lastGlobalSilentReason?: SilentReason
  notifiedToday: number
  activeChecking: boolean
}

export interface CompanionBudgetStatus {
  proactiveUsed: number
  proactiveCap: number
  distillUsed: number
  distillCap: number
}

export interface CompanionLegacyRemediationSummary {
  ran: boolean
  cleanedCount: number
  archivedCount: number
  skippedLockedCount: number
  skippedTombstoneCount: number
}

export interface CompanionPreferencesPatch {
  userDisplayName?: string
  replyStyle?: Partial<CompanionReplyStyle>
  checkIntervalMinutes?: number
  proactiveContactLevel?: ProactiveContactLevel
  dailyProactiveMessageCap?: number
  quietHoursEnabled?: boolean
  quietHours?: { start: string; end: string }
  memoryDistill?: Partial<CompanionMemoryDistillConfig>
  uiPrefs?: Partial<CompanionUiPrefs>
  sourceConsent?: Partial<SourceConsentState>
  globalBgProactiveEnabled?: boolean
}

export interface CommitmentReminderPolicy {
  checkIntervalMinutes?: number
  contactLevelOverride?: 'inherit' | 'priority'
  bypassQuietHours?: boolean
}

export interface FollowUpViewItem {
  id: string
  kind: 'commitment' | 'matter'
  linkedMatterId?: string
  title: string
  status: 'active' | 'paused' | 'waiting_external' | 'blocked' | 'snoozed'
  checkIntervalMinutes: number
  scopeLabel: string
  conditionSummary: string
  lastCheckedAt?: string
  nextCheckAt?: string
  nextCheckInQuietHours: boolean
  lastCheckOutcome?: string
  lastSilentReason?: SilentReason
  reminderPolicy?: CommitmentReminderPolicy
  technicalDetails?: {
    lastDurationMs?: number
    thinkCalled?: boolean
    tokensUsed?: number
    gateCode?: string
  }
}

export interface TimelineDisplayItem {
  id: string
  kind: TimelineEventKind | 'quiet_check_aggregate'
  title: string
  detail?: string
  sourceLabel: string
  createdAt: string
  notifiedUser: boolean
  silentReason?: SilentReason
  aggregatedCount?: number
  aggregatedTimes?: string[]
}

export interface ActivityViewPayload {
  followUps: FollowUpViewItem[]
  standaloneMatters: FollowUpViewItem[]
  globalCheck: {
    enabled: boolean
    intervalMinutes: number
    lastCheckedAt?: string
    nextCheckAt?: string
    nextCheckInQuietHours: boolean
    lastOutcome?: string
    lastSilentReason?: SilentReason
    notifiedToday: number
    dailyMessageCap: number
  }
  timelineGroups: Array<{
    dayKey: 'today' | 'yesterday' | 'earlier'
    items: TimelineDisplayItem[]
  }>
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

export interface SourceConsentState {
  dsh: boolean
  codex: boolean
  agy: boolean
  github: boolean
  folder: boolean
}

export interface KbConfigState {
  enabled: boolean
  vaultDir?: string
  mode: 'standalone' | 'readonly' | 'candidates_write'
  writeAuthorized: boolean
  writeAuthorizedAt?: string
}

export interface CompanionPublicState {
  mode: CompanionMode
  onboarded: boolean
  activeSegmentId: string | null
  segmentsCount: number
  lastUserTurnNumber?: number
  unreadCount: number
  sourceConsent: SourceConsentState
  globalBgProactiveEnabled: boolean
  legacyWorkspace: {
    workspaceId: string | null
    hidden: boolean
    archived: boolean
  }
  kbConfig: KbConfigState
  resumedFromDisk: boolean
  recoveryError?: string
  userDisplayName?: string
  catchupStatus?: {
    reason: 'cold_restart' | 'sleep_wake'
    completed: boolean
    pendingCount: number
    failedCount: number
    updatedAt: string
  }
  replyStyle?: CompanionReplyStyle
  checkIntervalMinutes?: number
  proactiveContactLevel?: ProactiveContactLevel
  dailyProactiveMessageCap?: number
  quietHoursEnabled?: boolean
  quietHours?: { start: string; end: string }
  memoryDistill?: CompanionMemoryDistillConfig
  uiPrefs?: CompanionUiPrefs
  checkTelemetry?: CompanionCheckTelemetry
  budgetStatus?: CompanionBudgetStatus
  legacyRemediationSummary?: CompanionLegacyRemediationSummary
}

export type MemoryLayer = 'user' | 'project' | 'matter' | 'commitment' | 'episodic'
export type MemoryStatus = 'active' | 'superseded' | 'forgotten' | 'archived'
export type MemorySourceKind =
  | 'companion_chat'
  | 'dsh_session'
  | 'codex_session'
  | 'agy_session'
  | 'github'
  | 'user_edit'
  | 'kb_import'
  | 'm2_migration'

export interface CompanionMemoryRecord {
  id: string
  layer: MemoryLayer
  canonicalKey: string
  status: MemoryStatus
  provenance: Array<{
    sourceKind: MemorySourceKind
    sourceRef: string
    observedAt: string
    confidence: number
    userConfirmed: boolean
  }>
  createdAt: string
  updatedAt: string
  title: string
  summary: string
  content: string
  category?: string
  projectId?: string
  importance?: 'low' | 'normal' | 'high'
  distillTier?: MemoryDistillTier
  speakerAttribution?: MemorySpeakerAttribution
  userLocked?: boolean
  sourceExcerpt?: string
}

export type MatterState = 'active' | 'waiting_external' | 'blocked' | 'snoozed' | 'done' | 'dropped'
export interface CompanionMatterItem {
  id: string
  title: string
  summary: string
  projectId?: string
  targetWorkspace?: string
  state: MatterState
  waitingOn?: string
  nextStep?: string
  snoozeUntil?: string
  linkedTaskCardIds: string[]
  linkedCommitmentIds: string[]
  linkedSourceRefs: string[]
  lastActivityAt: string
  createdAt: string
  updatedAt: string
}

export type CommitmentState = 'active' | 'paused' | 'fulfilled' | 'cancelled' | 'expired'
export interface CompanionCommitmentItem {
  id: string
  actor: 'user_asked' | 'companion_promised'
  statement: string
  kind: 'watch_condition' | 'follow_up_reminder' | 'deferred_action' | 'recurring_check'
  projectId?: string
  targetWorkspace?: string
  matterId?: string
  triggerSpec: {
    conditionSummary: string
    keywords?: string[]
    sourceIds?: string[]
    checkIntervalMinutes?: number
    dueAt?: string
    reminderPolicy?: CommitmentReminderPolicy
  }
  state: CommitmentState
  actionPolicy: 'notify_only' | 'verify_readonly_then_notify'
  lastCheckedAt?: string
  lastCheckOutcome?: string
  lastSilentReason?: SilentReason
  createdAt: string
  updatedAt: string
}

export interface CompanionKbSyncRecord {
  id: string
  vaultDir?: string
  candidateRelPath: string
  memoryId: string
  sourceRef: string
  topicKey: string
  contentHash: string
  suggestedTarget: 'projects' | 'decisions' | 'lessons' | 'people' | 'knowledge'
  writtenAt: string
  status: 'written' | 'revoked'
  revokedAt?: string
}

export interface CompanionKbStatus {
  enabled: boolean
  available: boolean
  mode: 'standalone' | 'readonly' | 'candidates_write'
  vaultDir?: string
  writeAuthorized: boolean
  writeAuthorizedAt?: string
  awikiAvailable: boolean
  reason?: string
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

export interface CompanionCardActPayload {
  action: CompanionCardActionId
  snoozeUntil?: string
  targetWorkspace?: string
  prompt?: string
}

export interface CompanionCardActResponse {
  ok: boolean
  card: CompanionClientCard
  receiptInjected: boolean
  dispatch?: unknown
  kb?: unknown
}

export interface CompanionHistoryMessage {
  id: string
  segmentSeq: number
  segmentSource: 'm3' | 'm2'
  role: 'user' | 'assistant' | 'notice'
  text: string
  time?: string
  seq: number
}

export interface CompanionUnifiedHistoryResult {
  messages: CompanionHistoryMessage[]
  hasMore: boolean
  nextBeforeSegmentSeq?: number
  nextBeforeSeq?: number
}

export interface CompanionHistoryCursor {
  beforeSegmentSeq: number
  beforeSeq?: number
}

export interface CompanionConsentPayload {
  sources?: Partial<SourceConsentState>
  globalBgProactiveEnabled?: boolean
  onboarded?: boolean
  userDisplayName?: string
}

export interface CompanionLegacyWorkspacePayload {
  hidden?: boolean
  archived?: boolean
}

export type CompanionDrawerId = 'matters' | 'memory' | 'settings'

export type CompanionActionableCardKind =
  | 'consent'
  | 'followup'
  | 'commitment_receipt'
  | 'l2_confirm'
  | 'l3_confirm'
  | 'workspace_confirm'
  | 'kb_auth'
  | 'task_progress'
  | 'task_result'

export interface CompanionCardAction {
  id: string
  label: string
  variant?: 'primary' | 'default' | 'danger' | 'ghost'
  disabled?: boolean
  onClick?: () => void | Promise<void>
}

export interface CompanionClientCard {
  id: string
  kind: CompanionActionableCardKind
  sessionId: string
  turn?: number
  title: string
  summary: string
  status?: 'open' | 'resolved' | 'dismissed' | 'expired'
  matterId?: string
  commitmentId?: string
  taskCardId?: string
  taskRunId?: string
  kbSyncId?: string
  targetWorkspace?: string
  permissionLevel?: 'L0' | 'L1' | 'L2' | 'L3' | 'L4'
  payload?: Record<string, unknown>
  createdAt?: string
  resolvedAt?: string
  resolution?: string
  actions?: CompanionCardAction[]
}

export function isValidCompanionPublicState(raw: unknown): raw is CompanionPublicState {
  if (!raw || typeof raw !== 'object') return false
  const rec = raw as Record<string, unknown>
  return (
    (rec.mode === 'companion' || rec.mode === 'legacy_m2') &&
    typeof rec.onboarded === 'boolean' &&
    typeof rec.unreadCount === 'number' &&
    typeof rec.globalBgProactiveEnabled === 'boolean'
  )
}

export interface BootstrapState {
  onboarded: boolean
  lease: LeaseStatus
  activeSegment: StewardSegment | null
  segments: StewardSegment[]
  counts?: {
    totalTasks?: number
    activeTasks?: number
    runningTasks?: number
    candidateTasks?: number
    waitingHumanTasks?: number
    openAttention?: number
    byStatus?: Partial<Record<TaskCardStatus, number>>
  }
  settings?: SettingsState
}

export interface OnboardPayload {
  displayName?: string
  language?: 'zh' | 'en'
  timezone?: string
  allowlistRoots?: string[]
  quietHours?: { start: string; end: string }
  enabledSources?: Record<string, boolean>
  stewardFallbackEnabled?: boolean
  enginePaths?: Record<string, string>
  models?: {
    primary?: ModelRef
    handoff?: ModelRef
    fallbacks?: ModelRef[]
  }
}

export interface CreateTaskPayload {
  title: string
  description?: string
  priority?: 'low' | 'normal' | 'high'
  engine?: 'dsh' | 'codex' | 'agy' | 'manual'
  cwd?: string
  tags?: string[]
  followUpAt?: string
  isCandidate?: boolean
  sourceRef?: string
}

export interface PatchTaskPayload {
  title?: string
  description?: string
  status?: TaskCardStatus
  priority?: 'low' | 'normal' | 'high'
  engine?: 'dsh' | 'codex' | 'agy' | 'manual'
  cwd?: string
  tags?: string[]
  progressNote?: string
  followUpAt?: string
}

export interface DispatchTaskPayload {
  prompt?: string
  engine?: 'dsh' | 'codex' | 'agy'
  cwd?: string
  permissionTier?: PermissionTier
  title?: string
  description?: string
}

export interface ResolveAttentionPayload {
  decision: 'allow_once' | 'allow_and_add' | 'deny' | 'dismiss' | 'answer'
  answer?: string
}

export interface HandoffResponse {
  segmentId: string
  seq: number
  handoffFile: string
  markdown: string
}

export interface RunOutputResponse {
  runId: string
  run: TaskRun
  output: string
}

export interface SourceStatusView {
  id: string
  label: string
  enabled: boolean
  config: Record<string, unknown>
  detect: {
    available: boolean
    path?: string
    reason?: string
    setupHint?: string
  }
  cursor: SourceCursor | null
}

export interface ScanSourcesPayload {
  sourceIds?: string[]
  limit?: number
  since?: string
}

export interface ScanSourcesResponse {
  count: number
  items: ActivityItem[]
  bySource: Record<
    string,
    {
      collected: number
      written: number
      deduplicated: number
      skippedDisabled?: boolean
      error?: string
    }
  >
}

export interface EnableProactivePayload {
  sources?: string[]
  greet?: boolean
}

export interface GreetStewardPayload {
  scan?: boolean
  force?: boolean
}

export interface GreetStewardResponse {
  status: 'sent' | 'skipped_busy' | 'skipped_quiet_hours' | 'no_active_segment'
}

export interface EnableProactiveResponse {
  settings: SettingsState
  watcher: WatcherInstance | null
  greeting?: GreetStewardResponse
}

export interface EngineStatusView {
  id: string
  label: string
  available: boolean
  version?: string
  reason?: string
  setupHint?: string
  path?: string
}

export type WatcherSummary = WatcherInstance & { prompt: string }

export interface WatcherDetailResponse {
  watcher: WatcherInstance
  prompt: string
  habits: string
}

export interface CreateWatcherPayload {
  id?: string
  name: string
  templateId?: string
  description?: string
  mode?: 'off' | 'observe' | 'auto'
  schedule?: Partial<WatcherInstance['schedule']>
  sources?: WatcherInstance['sources']
  sinkBindings?: Array<{ connectionId: string; events: SinkEventKind[] }>
  triggers?: Array<'schedule' | 'agent_idle' | 'file_burst'>
  cooldownMinutes?: number
  model?: ModelRef
  budget?: Partial<WatcherInstance['budget']>
  outputPolicy?: Partial<WatcherInstance['outputPolicy']>
  prompt?: string
  habits?: string
  allowEmptyRun?: boolean
}

export type PatchWatcherPayload = Partial<Omit<CreateWatcherPayload, 'id' | 'templateId' | 'habits'>>

export interface WatcherMutationResponse {
  watcher: WatcherInstance
  pendingUpgradeAttentionId?: string
}

export interface RunWatcherPayload {
  force?: boolean
  date?: string
  confirmOverwrite?: boolean
}

export type WatcherRunView = WatcherEnvelope & {
  trigger?: unknown
  createdAt?: string
}

export interface ReadRecapResponse {
  date: string
  recap: DailyRecap | null
  markdown: string
  canRegenerate: boolean
}

export interface SaveRecapEditResponse {
  recap: DailyRecap
  diffPath: string
}

export interface RegenerateRecapResponse {
  envelope: WatcherEnvelope
  recap: DailyRecap | null
  markdown: string
}

export interface ExportRecapResponse {
  ok: true
  connectionId: string
  date: string
}

export interface SinkDescriptor {
  id: string
  label: string
}

export interface SinkConnectionView extends SinkConnection {
  credentialConfigured: boolean
}

export interface CreateSinkConnectionPayload {
  id?: string
  sinkId: string
  label: string
  config: Record<string, unknown>
  enabled?: boolean
  secret?: string
}

export interface PatchSinkConnectionPayload {
  label?: string
  config?: Record<string, unknown>
  enabled?: boolean
  secret?: string | null
}

export interface BudgetStatusResponse {
  today: DailyBudget
  caps: {
    autonomousDailyTokenCap: number
    watcherDailyTokenCap: number
    autonomousMissingUsageRunCap: number
  }
}

export class DafeiyuApiError extends Error {
  readonly status: number
  readonly code: string
  readonly ownerPid?: number
  readonly date?: string
  readonly watcherId?: string
  readonly details?: unknown

  constructor(opts: {
    status: number
    code: string
    message: string
    ownerPid?: number
    date?: string
    watcherId?: string
    details?: unknown
  }) {
    super(opts.message)
    this.name = 'DafeiyuApiError'
    this.status = opts.status
    this.code = opts.code
    this.ownerPid = opts.ownerPid
    this.date = opts.date
    this.watcherId = opts.watcherId
    this.details = opts.details
  }
}

export function isPassiveModeError(err: unknown): err is DafeiyuApiError {
  return (
    err instanceof DafeiyuApiError &&
    err.status === 409 &&
    (err.code === 'passive_mode' || err.code === 'lease_held')
  )
}

export function formatApiError(err: unknown): string {
  if (err instanceof DafeiyuApiError) {
    if (isPassiveModeError(err) && err.ownerPid) {
      return `${err.message} (PID ${err.ownerPid})`
    }
    return err.message
  }
  if (err instanceof Error) return err.message
  return String(err)
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Typed HTTP client for `/__dafeiyu/*` endpoints.
 * Enforces `same-origin` credentials, `X-Dafeiyu-CSRF: 1` on mutations,
 * and omits `Content-Type` on body-less requests.
 */
export class DafeiyuApiClient {
  private readonly fetchImpl: FetchLike

  constructor(fetchImpl?: FetchLike) {
    this.fetchImpl =
      fetchImpl ??
      ((input, init) => {
        if (typeof globalThis.fetch !== 'function') {
          return Promise.reject(new Error('Fetch API is unavailable in this environment'))
        }
        return globalThis.fetch(input, init)
      })
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    routePath: string,
    opts?: { body?: unknown; signal?: AbortSignal },
  ): Promise<T> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`
    const headers: Record<string, string> = {}
    const isMutation = method !== 'GET'
    if (isMutation) {
      headers['X-Dafeiyu-CSRF'] = '1'
    }

    let encodedBody: string | undefined
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      encodedBody = JSON.stringify(opts.body)
    }

    const res = await this.fetchImpl(`${API_PREFIX}${normalizedPath}`, {
      method,
      credentials: 'same-origin',
      headers,
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    })

    const rawText = await res.text()
    let parsed: unknown = null
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }
    }

    if (!res.ok) {
      const errBody = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ApiErrorBody> & {
        code?: string
        date?: string
        watcherId?: string
      }
      throw new DafeiyuApiError({
        status: res.status,
        code: errBody.code ?? errBody.error ?? `http_${res.status}`,
        message: errBody.message ?? `Request failed with status ${res.status}`,
        ownerPid: typeof errBody.ownerPid === 'number' ? errBody.ownerPid : undefined,
        date: typeof errBody.date === 'string' ? errBody.date : undefined,
        watcherId: typeof errBody.watcherId === 'string' ? errBody.watcherId : undefined,
        details: errBody.details,
      })
    }

    return (parsed ?? {}) as T
  }

  /** Issue an authenticated PUT mutation with `X-Dafeiyu-CSRF: 1`. */
  put<T = unknown>(routePath: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>('PUT', routePath, {
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  /** Issue an authenticated DELETE mutation, omitting `Content-Type` when body is undefined. */
  delete<T = unknown>(routePath: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>('DELETE', routePath, {
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  getState(signal?: AbortSignal): Promise<BootstrapState> {
    return this.request<BootstrapState>('GET', '/state', { signal })
  }

  completeOnboarding(
    patch: OnboardPayload,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: BootstrapState; activeSegment: StewardSegment }> {
    return this.request('POST', '/onboard', { body: patch, signal })
  }

  patchSettings(
    patch: Partial<SettingsState>,
    signal?: AbortSignal,
  ): Promise<{ settings: SettingsState }> {
    return this.request('PATCH', '/settings', { body: patch, signal })
  }

  takeoverLease(signal?: AbortSignal): Promise<{ ok: boolean; lease: LeaseStatus }> {
    return this.request('POST', '/lease/takeover', { signal })
  }

  rotateSegment(
    reason: 'manual' | 'daily_rollover' = 'manual',
    signal?: AbortSignal,
  ): Promise<{ segment: StewardSegment }> {
    return this.request('POST', '/segments/rotate', { body: { reason }, signal })
  }

  getSegmentHandoff(segmentId: string, signal?: AbortSignal): Promise<HandoffResponse> {
    return this.request('GET', `/segments/${encodeURIComponent(segmentId)}/handoff`, { signal })
  }

  listTasks(
    filter?: { status?: TaskCardStatus[]; engine?: string },
    signal?: AbortSignal,
  ): Promise<{ tasks: TaskCard[] }> {
    const params = new URLSearchParams()
    if (filter?.status && filter.status.length > 0) {
      params.set('status', filter.status.join(','))
    }
    if (filter?.engine) {
      params.set('engine', filter.engine)
    }
    const qs = params.toString()
    return this.request('GET', qs ? `/tasks?${qs}` : '/tasks', { signal })
  }

  createTask(
    payload: CreateTaskPayload,
    signal?: AbortSignal,
  ): Promise<{ card: TaskCard | null; deduplicated: boolean }> {
    return this.request('POST', '/tasks', { body: payload, signal })
  }

  patchTask(
    taskId: string,
    patch: PatchTaskPayload,
    signal?: AbortSignal,
  ): Promise<{ card: TaskCard }> {
    return this.request('PATCH', `/tasks/${encodeURIComponent(taskId)}`, { body: patch, signal })
  }

  dispatchTask(
    taskId: string,
    payload?: DispatchTaskPayload,
    signal?: AbortSignal,
  ): Promise<{
    card: TaskCard
    run?: TaskRun
    attention?: AttentionItem
    status: string
    reason?: string
  }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/dispatch`, {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  cancelTask(taskId: string, signal?: AbortSignal): Promise<{ card: TaskCard }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`, { signal })
  }

  acceptCandidate(taskId: string, signal?: AbortSignal): Promise<{ card: TaskCard }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/accept`, { signal })
  }

  dismissCandidate(
    taskId: string,
    reasonOrSignal?: string | { reason?: string } | AbortSignal,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean }> {
    let resolvedReason: string | undefined
    let resolvedSignal = signal
    if (typeof reasonOrSignal === 'string') {
      resolvedReason = reasonOrSignal.trim() || undefined
    } else if (reasonOrSignal && typeof (reasonOrSignal as AbortSignal).aborted === 'boolean') {
      resolvedSignal = reasonOrSignal as AbortSignal
    } else if (reasonOrSignal && typeof reasonOrSignal === 'object') {
      const r = (reasonOrSignal as { reason?: unknown }).reason
      if (typeof r === 'string' && r.trim().length > 0) {
        resolvedReason = r.trim()
      }
    }
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/dismiss`, {
      ...(resolvedReason !== undefined ? { body: { reason: resolvedReason } } : {}),
      ...(resolvedSignal ? { signal: resolvedSignal } : {}),
    })
  }

  answerTaskQuestion(
    taskId: string,
    answer: string,
    signal?: AbortSignal,
  ): Promise<{ run: TaskRun }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/answer`, {
      body: { answer },
      signal,
    })
  }

  listTaskRuns(taskId: string, signal?: AbortSignal): Promise<{ runs: TaskRun[] }> {
    return this.request('GET', `/tasks/${encodeURIComponent(taskId)}/runs`, { signal })
  }

  getRunOutput(runId: string, signal?: AbortSignal): Promise<RunOutputResponse> {
    return this.request('GET', `/runs/${encodeURIComponent(runId)}/output`, { signal })
  }

  listAttention(
    status: 'open' | 'all' = 'open',
    signal?: AbortSignal,
  ): Promise<{ items: AttentionItem[] }> {
    return this.request('GET', `/attention?status=${encodeURIComponent(status)}`, { signal })
  }

  resolveAttention(
    attentionId: string,
    resolution: ResolveAttentionPayload,
    signal?: AbortSignal,
  ): Promise<{ item: AttentionItem }> {
    return this.request('POST', `/attention/${encodeURIComponent(attentionId)}/resolve`, {
      body: resolution,
      signal,
    })
  }

  listSources(signal?: AbortSignal): Promise<{ sources: SourceStatusView[] }> {
    return this.request('GET', '/sources', { signal })
  }

  scanSources(
    payload?: ScanSourcesPayload,
    signal?: AbortSignal,
  ): Promise<ScanSourcesResponse> {
    return this.request('POST', '/sources/scan', {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  enableProactive(
    payload?: EnableProactivePayload,
    signal?: AbortSignal,
  ): Promise<EnableProactiveResponse> {
    return this.request('POST', '/sources/enable-proactive', {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  greetSteward(
    payload?: GreetStewardPayload,
    signal?: AbortSignal,
  ): Promise<GreetStewardResponse> {
    return this.request('POST', '/steward/greet', {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  listEngines(signal?: AbortSignal): Promise<{ engines: EngineStatusView[] }> {
    return this.request('GET', '/engines', { signal })
  }

  listTemplates(signal?: AbortSignal): Promise<{ templates: TemplateDefinition[] }> {
    return this.request('GET', '/templates', { signal })
  }

  listWatchers(signal?: AbortSignal): Promise<{ watchers: WatcherSummary[] }> {
    return this.request('GET', '/watchers', { signal })
  }

  getWatcher(watcherId: string, signal?: AbortSignal): Promise<WatcherDetailResponse> {
    return this.request('GET', `/watchers/${encodeURIComponent(watcherId)}`, { signal })
  }

  createWatcher(
    payload: CreateWatcherPayload,
    signal?: AbortSignal,
  ): Promise<WatcherMutationResponse> {
    return this.request('POST', '/watchers', { body: payload, signal })
  }

  updateWatcher(
    watcherId: string,
    patch: PatchWatcherPayload,
    signal?: AbortSignal,
  ): Promise<WatcherMutationResponse> {
    return this.request('PATCH', `/watchers/${encodeURIComponent(watcherId)}`, {
      body: patch,
      signal,
    })
  }

  deleteWatcher(watcherId: string, signal?: AbortSignal): Promise<{ ok: true }> {
    return this.delete(`/watchers/${encodeURIComponent(watcherId)}`, undefined, signal)
  }

  runWatcher(
    watcherId: string,
    payload?: RunWatcherPayload,
    signal?: AbortSignal,
  ): Promise<{ envelope: WatcherEnvelope }> {
    return this.request('POST', `/watchers/${encodeURIComponent(watcherId)}/run`, {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  listWatcherRuns(
    watcherId: string,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<{ runs: WatcherRunView[] }> {
    const qs = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : ''
    return this.request('GET', `/watchers/${encodeURIComponent(watcherId)}/runs${qs}`, { signal })
  }

  listRecaps(signal?: AbortSignal): Promise<{ recaps: DailyRecap[] }> {
    return this.request('GET', '/recaps', { signal })
  }

  readRecap(date: string, signal?: AbortSignal): Promise<ReadRecapResponse> {
    return this.request('GET', `/recaps/${encodeURIComponent(date)}`, { signal })
  }

  saveRecapEdit(
    date: string,
    markdown: string,
    signal?: AbortSignal,
  ): Promise<SaveRecapEditResponse> {
    return this.put(`/recaps/${encodeURIComponent(date)}`, { markdown }, signal)
  }

  regenerateRecap(
    date: string,
    payload?: { confirmOverwrite?: boolean },
    signal?: AbortSignal,
  ): Promise<RegenerateRecapResponse> {
    return this.request('POST', `/recaps/${encodeURIComponent(date)}/regenerate`, {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  exportRecap(
    date: string,
    connectionOrOpts?: string | { connectionId?: string },
    signal?: AbortSignal,
  ): Promise<ExportRecapResponse> {
    const body =
      typeof connectionOrOpts === 'string'
        ? { connectionId: connectionOrOpts }
        : connectionOrOpts
    return this.request('POST', `/recaps/${encodeURIComponent(date)}/export`, {
      ...(body !== undefined ? { body } : {}),
      signal,
    })
  }

  listSinks(signal?: AbortSignal): Promise<{ sinks: SinkDescriptor[] }> {
    return this.request('GET', '/sinks', { signal })
  }

  listSinkConnections(signal?: AbortSignal): Promise<{ connections: SinkConnectionView[] }> {
    return this.request('GET', '/sinks/connections', { signal })
  }

  createSinkConnection(
    payload: CreateSinkConnectionPayload,
    signal?: AbortSignal,
  ): Promise<{ connection: SinkConnectionView }> {
    return this.request('POST', '/sinks/connections', { body: payload, signal })
  }

  updateSinkConnection(
    connectionId: string,
    patch: PatchSinkConnectionPayload,
    signal?: AbortSignal,
  ): Promise<{ connection: SinkConnectionView }> {
    return this.request('PATCH', `/sinks/connections/${encodeURIComponent(connectionId)}`, {
      body: patch,
      signal,
    })
  }

  deleteSinkConnection(connectionId: string, signal?: AbortSignal): Promise<{ ok: true }> {
    return this.delete(`/sinks/connections/${encodeURIComponent(connectionId)}`, undefined, signal)
  }

  getBudget(signal?: AbortSignal): Promise<BudgetStatusResponse> {
    return this.request('GET', '/budget', { signal })
  }

  getCompanionState(signal?: AbortSignal): Promise<CompanionPublicState> {
    return this.request<CompanionPublicState>('GET', '/companion/state', { signal })
  }

  getCompanionHistory(
    opts?: { beforeSegmentSeq?: number; beforeSeq?: number; limit?: number },
    signal?: AbortSignal,
  ): Promise<CompanionUnifiedHistoryResult> {
    const params = new URLSearchParams()
    if (opts?.beforeSegmentSeq !== undefined) {
      params.set('beforeSegmentSeq', String(opts.beforeSegmentSeq))
    }
    if (opts?.beforeSeq !== undefined && opts?.beforeSegmentSeq !== undefined) {
      params.set('beforeSeq', String(opts.beforeSeq))
    }
    if (opts?.limit !== undefined) {
      params.set('limit', String(opts.limit))
    }
    const qs = params.toString()
    return this.request<CompanionUnifiedHistoryResult>(
      'GET',
      qs ? `/companion/history?${qs}` : '/companion/history',
      { signal },
    )
  }

  markCompanionRead(signal?: AbortSignal): Promise<{ ok: boolean; unreadCount: number }> {
    return this.request('POST', '/companion/mark-read', { signal })
  }

  updateCompanionConsent(
    payload: CompanionConsentPayload,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: CompanionPublicState }> {
    return this.request('POST', '/companion/consent', { body: payload, signal })
  }

  setCompanionMode(
    mode: CompanionMode,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: CompanionPublicState }> {
    return this.request('POST', '/companion/mode', { body: { mode }, signal })
  }

  updateLegacyWorkspace(
    payload: CompanionLegacyWorkspacePayload,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    legacyWorkspace: { workspaceId: string | null; hidden: boolean; archived: boolean }
  }> {
    return this.request('POST', '/companion/legacy-workspace', { body: payload, signal })
  }

  recoverCompanionSession(signal?: AbortSignal): Promise<{ ok: boolean; segment: unknown }> {
    return this.request('POST', '/companion/recover', { signal })
  }

  listCompanionCards(
    filter?: { sessionId?: string; status?: string },
    signal?: AbortSignal,
  ): Promise<{ cards: CompanionClientCard[] }> {
    const params = new URLSearchParams()
    if (filter?.sessionId) params.set('sessionId', filter.sessionId)
    if (filter?.status) params.set('status', filter.status)
    const qs = params.toString()
    return this.request('GET', qs ? `/companion/cards?${qs}` : '/companion/cards', { signal })
  }

  actOnCompanionCard(
    cardId: string,
    payload: CompanionCardActPayload,
    signal?: AbortSignal,
  ): Promise<CompanionCardActResponse> {
    return this.request('POST', `/companion/cards/${encodeURIComponent(cardId)}/act`, {
      body: payload,
      signal,
    })
  }

  listCompanionMemories(
    filter?: {
      layer?: MemoryLayer
      status?: MemoryStatus
      projectId?: string
      query?: string
      limit?: number
    },
    signal?: AbortSignal,
  ): Promise<{
    memories: CompanionMemoryRecord[]
    legacyRemediationSummary?: CompanionLegacyRemediationSummary
  }> {
    const params = new URLSearchParams()
    if (filter?.layer) params.set('layer', filter.layer)
    if (filter?.status) params.set('status', filter.status)
    if (filter?.projectId) params.set('projectId', filter.projectId)
    if (filter?.query) params.set('query', filter.query)
    if (filter?.limit !== undefined) params.set('limit', String(filter.limit))
    const qs = params.toString()
    return this.request('GET', qs ? `/companion/memories?${qs}` : '/companion/memories', { signal })
  }

  updateCompanionMemory(
    memoryId: string,
    patch: { title?: string; summary: string; content?: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; current: CompanionMemoryRecord }> {
    return this.request('PATCH', `/companion/memories/${encodeURIComponent(memoryId)}`, {
      body: patch,
      signal,
    })
  }

  deleteCompanionMemory(
    memoryId: string,
    opts?: { hard?: boolean },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; forgotten: boolean }> {
    const qs = opts?.hard ? '?hard=true' : ''
    return this.delete(`/companion/memories/${encodeURIComponent(memoryId)}${qs}`, undefined, signal)
  }

  listCompanionMatters(
    filter?: { state?: string; projectId?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<{ matters: CompanionMatterItem[] }> {
    const params = new URLSearchParams()
    if (filter?.state) params.set('state', filter.state)
    if (filter?.projectId) params.set('projectId', filter.projectId)
    if (filter?.limit !== undefined) params.set('limit', String(filter.limit))
    const qs = params.toString()
    return this.request('GET', qs ? `/companion/matters?${qs}` : '/companion/matters', { signal })
  }

  updateCompanionMatter(
    matterId: string,
    patch: {
      state?: MatterState
      waitingOn?: string
      nextStep?: string
      snoozeUntil?: string
      summary?: string
    },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; matter: CompanionMatterItem }> {
    return this.request('PATCH', `/companion/matters/${encodeURIComponent(matterId)}`, {
      body: patch,
      signal,
    })
  }

  listCompanionCommitments(
    filter?: { state?: string; projectId?: string; matterId?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<{ commitments: CompanionCommitmentItem[] }> {
    const params = new URLSearchParams()
    if (filter?.state) params.set('state', filter.state)
    if (filter?.projectId) params.set('projectId', filter.projectId)
    if (filter?.matterId) params.set('matterId', filter.matterId)
    if (filter?.limit !== undefined) params.set('limit', String(filter.limit))
    const qs = params.toString()
    return this.request(
      'GET',
      qs ? `/companion/commitments?${qs}` : '/companion/commitments',
      { signal },
    )
  }

  updateCompanionCommitment(
    commitmentId: string,
    patch: { state: CommitmentState },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; commitment: CompanionCommitmentItem }> {
    return this.request('PATCH', `/companion/commitments/${encodeURIComponent(commitmentId)}`, {
      body: patch,
      signal,
    })
  }

  getCompanionKbStatus(
    limit?: number,
    signal?: AbortSignal,
  ): Promise<{ status: CompanionKbStatus; records: CompanionKbSyncRecord[] }> {
    const qs = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : ''
    return this.request('GET', `/companion/kb/status${qs}`, { signal })
  }

  configureCompanionKb(
    patch: {
      enabled?: boolean
      vaultDir?: string
      mode?: 'standalone' | 'readonly' | 'candidates_write'
      writeAuthorized?: boolean
    },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; kbConfig: KbConfigState; status: CompanionKbStatus }> {
    return this.request('POST', '/companion/kb/config', { body: patch, signal })
  }

  revokeCompanionKbCandidate(
    syncRecordId: string,
    signal?: AbortSignal,
  ): Promise<{ ok?: boolean; revoked: boolean; reason?: string; detail?: string }> {
    return this.request('POST', '/companion/kb/revoke', { body: { syncRecordId }, signal })
  }

  patchCompanionPreferences(
    patch: CompanionPreferencesPatch,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: CompanionPublicState }> {
    return this.request('PATCH', '/companion/preferences', { body: patch, signal })
  }

  getCompanionActivityView(signal?: AbortSignal): Promise<ActivityViewPayload> {
    return this.request<ActivityViewPayload>('GET', '/companion/activity-view', { signal })
  }

  triggerCompanionCheckNow(
    opts?: { commitmentId?: string },
    signal?: AbortSignal,
  ): Promise<ManualCheckResult> {
    const body = opts?.commitmentId !== undefined ? { commitmentId: opts.commitmentId } : {}
    return this.request<ManualCheckResult>('POST', '/companion/check-now', { body, signal })
  }

  patchCompanionCommitment(
    commitmentId: string,
    patch: {
      state?: CommitmentState
      reminderPolicy?: CommitmentReminderPolicy
      cascadeLinkedMatter?: boolean
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    commitment: CompanionCommitmentItem
    cascadedMatterId?: string
    cascadedMatterIds?: string[]
  }> {
    return this.request('PATCH', `/companion/commitments/${encodeURIComponent(commitmentId)}`, {
      body: patch,
      signal,
    })
  }

  distillCompanionMemories(
    req: DistillMemoriesRequest,
    signal?: AbortSignal,
  ): Promise<DistillMemoriesResult> {
    return this.request<DistillMemoriesResult>('POST', '/companion/memories/distill', {
      body: req,
      signal,
    })
  }

  undoCompanionMemoryDistill(
    batchId: string,
    signal?: AbortSignal,
  ): Promise<UndoDistillResult> {
    return this.request<UndoDistillResult>(
      'POST',
      `/companion/memories/distill/${encodeURIComponent(batchId)}/undo`,
      { signal },
    )
  }
}

export const FALLBACK_EN: Record<string, string> = {
  'meta.title': 'Dafeiyu',
  'meta.description':
    'Continuous personal steward, cross-engine task cards, and privacy-first always-on watchers for DSH.',
  panel: 'Dafeiyu',
  'sidebar.label': 'Dafeiyu',
  'sidebar.attentionBadge': '{count} items need attention',
  'sidebar.passiveBadge': 'Passive',
  'onboarding.title': 'Meet Dafeiyu',
  'onboarding.subtitle': 'Your continuous personal steward in DSH.',
  'onboarding.step1Title': '1. Allowed workspace folders',
  'onboarding.step1Hint': 'Choose directories where Dafeiyu tasks may inspect or modify files.',
  'onboarding.addRootPlaceholder': 'Enter an absolute workspace path',
  'onboarding.addRootButton': 'Add folder',
  'onboarding.step2Title': '2. Quiet hours and timezone',
  'onboarding.quietStartLabel': 'Quiet start',
  'onboarding.quietEndLabel': 'Quiet end',
  'onboarding.timezoneLabel': 'Timezone',
  'onboarding.sourcesTitle': '3. Optional history sources',
  'onboarding.sourcesHint':
    'All sources stay off by default. Checked sources are read-only, stay local, and redact secrets before indexing.',
  'onboarding.sourceDsh': 'DSH local sessions',
  'onboarding.sourceAgy': 'AGY local history',
  'onboarding.sourceCodex': 'Codex local history',
  'onboarding.step3Title': '4. Ready to begin',
  'onboarding.step3Body':
    'Dafeiyu manages long-running tasks in isolated sessions and rotates context automatically so your main conversation stays sharp.',
  'onboarding.startButton': 'Start continuous steward',
  'onboarding.starting': 'Starting...',
  'onboarding.loading': 'Loading Dafeiyu state...',
  'onboarding.passiveNotice':
    'Another DSH process (PID {pid}) currently holds the active lease. Actions are read-only until you take over.',
  'onboarding.takeOverButton': 'Take over lease',
  'onboarding.languageLabel': 'Language',
  'onboarding.openActiveSegment': 'Open steward segment',
  'onboarding.noActiveSegment': 'No active steward segment is available yet.',
  'onboarding.retryButton': 'Retry',
  'segmentBar.segmentLabel': 'Segment #{seq}',
  'segmentBar.archivedBanner': 'Read-only archived segment',
  'segmentBar.backToActive': 'Back to active segment',
  'segmentBar.startNewSegment': 'Start new segment',
  'segmentBar.rotating': 'Rotating segment...',
  'segmentBar.handoffToggle': 'Previous segment handoff',
  'segmentBar.handoffEmpty': 'No handoff summary for this segment yet.',
  'segmentBar.runningTasks': '{count} running',
  'segmentBar.openAttention': '{count} need attention',
  'segmentBar.passiveBanner': 'Passive mode (owner PID {pid})',
  'segmentBar.segmentSelectLabel': 'Steward segment',
  'segmentBar.archivedOptionSuffix': ' (archived)',
  'segmentBar.proactiveCtaPrompt':
    'Enable proactive check-ins across your local DSH / AGY / Codex history?',
  'segmentBar.proactiveCtaButton': 'Enable DSH / AGY / Codex proactive check-ins',
  'segmentBar.proactiveCtaEnabling': 'Enabling...',
  'segmentBar.proactiveCtaDismiss': 'Not now',
  'tabs.taskCards': 'Task cards',
  'tabs.watchers': 'Watchers',
  'tabs.recaps': 'Recaps',
  'tabs.recapAndHabits': 'Recap and habits',
  'tasks.title': 'Task cards',
  'tasks.newCard': 'New card',
  'tasks.createSubmit': 'Create card',
  'tasks.cancel': 'Cancel',
  'tasks.cardTitleLabel': 'Title',
  'tasks.cardTitlePlaceholder': 'Describe the task',
  'tasks.cardDescriptionLabel': 'Description',
  'tasks.cardDescriptionPlaceholder': 'Optional context or acceptance criteria',
  'tasks.cardPriorityLabel': 'Priority',
  'tasks.cardEngineLabel': 'Engine',
  'tasks.cardCwdLabel': 'Workspace directory',
  'tasks.cardCwdPlaceholder': 'Optional absolute directory path',
  'tasks.empty': 'No task cards match the current filter.',
  'tasks.countSummary': '{count} items',
  'tasks.filters.all': 'All',
  'tasks.filters.candidate': 'Candidates',
  'tasks.filters.active': 'Active',
  'tasks.filters.attention': 'Needs attention',
  'tasks.filters.waitingHuman': 'Needs attention',
  'tasks.filters.waitingWatch': 'Waiting',
  'tasks.filters.completed': 'Completed',
  'tasks.filters.sourceAll': 'All',
  'tasks.filters.sourceDsh': 'DSH',
  'tasks.filters.sourceAgy': 'AGY',
  'tasks.filters.sourceCodex': 'Codex',
  'tasks.filters.sourceManual': 'Manual',
  'tasks.filters.sourceGroup': 'Source',
  'tasks.filters.priorityGroup': 'Priority',
  'tasks.status.candidate': 'Candidate',
  'tasks.status.todo': 'To do',
  'tasks.status.running': 'Running',
  'tasks.status.waiting_human': 'Needs input',
  'tasks.status.waiting_watch': 'Watching',
  'tasks.status.blocked': 'Blocked',
  'tasks.status.review': 'In review',
  'tasks.status.done': 'Done',
  'tasks.status.failed': 'Failed',
  'tasks.status.cancelled': 'Cancelled',
  'tasks.priority.low': 'Low',
  'tasks.priority.normal': 'Normal',
  'tasks.priority.high': 'High',
  'tasks.origin.steward_split': 'Steward split',
  'tasks.origin.history_extracted': 'History',
  'tasks.origin.watcher': 'Watcher',
  'tasks.origin.manual': 'Manual',
  'tasks.engine.manual': 'Manual',
  'tasks.actions.dispatch': 'Dispatch',
  'tasks.actions.retry': 'Retry',
  'tasks.actions.cancel': 'Cancel',
  'tasks.actions.markDone': 'Mark done',
  'tasks.actions.reply': 'Reply',
  'tasks.actions.acceptCandidate': 'Accept',
  'tasks.actions.dismissCandidate': 'Ignore',
  'tasks.actions.dismissWithReason': 'Ignore & stop suggesting',
  'tasks.actions.viewOutput': 'View output',
  'tasks.actions.openSession': 'Open session',
  'tasks.actions.scanNow': 'Scan now',
  'tasks.actions.scanning': 'Scanning...',
  'tasks.actions.inspectNow': 'Inspect now',
  'tasks.actions.inspecting': 'Inspecting...',
  'tasks.actions.enableProactive': 'Enable DSH / AGY / Codex proactive check-ins',
  'tasks.actions.scheduleFollowUp': 'Set follow-up',
  'tasks.externalSandboxBadge': 'External sandbox',
  'tasks.externalSandboxNotice':
    'Runs in an isolated {engine} external sandbox under workspace allowlist and timeout limits.',
  'tasks.outputModalTitle': 'Task run output',
  'tasks.detailModalTitle': 'Task details',
  'tasks.closeModal': 'Close',
  'tasks.replyPlaceholder': 'Enter your answer...',
  'tasks.outputEmpty': 'No run output recorded yet.',
  'tasks.runsSummary': 'Run {runId} · {engine} · {status}',
  'tasks.pendingQuestionPrefix': 'Question: ',
  'tasks.sendReply': 'Send reply',
  'tasks.scanSummary': 'Scanned: {written} new, {deduped} deduplicated',
  'tasks.inspectDone': 'Inspection finished ({status})',
  'tasks.inspectNoop': 'Inspection finished: nothing new',
  'tasks.inspectAlreadyRunning': 'Companion watcher is already running.',
  'tasks.proactiveCtaNote':
    'No history sources are active yet. Enable read-only scanning for proactive candidate cards.',
  'tasks.originLabel': 'Origin',
  'tasks.dismissReasonLabel': 'Ignore reason (optional)',
  'tasks.dismissReasonPlaceholder': 'Optional note for why this suggestion is not needed',
  'tasks.dispatchEngineLabel': 'Execution engine',
  'tasks.dispatchTierLabel': 'Permission tier',
  'tasks.dispatchTierReadonly': 'Read-only',
  'tasks.dispatchTierWrite': 'Workspace write',
  'tasks.dispatchPromptLabel': 'Prompt',
  'tasks.dispatchPromptPlaceholder': 'Optional override instructions for this run',
  'tasks.followUpLabel': 'Follow-up time',
  'tasks.followUpSave': 'Save follow-up',
  'tasks.latestRunOutput': 'Latest run output',
  'tasks.noDescription': 'No description provided.',
  'watchers.title': 'Watchers',
  'watchers.subtitle': 'Always-on proactive companions and scheduled digests.',
  'watchers.newWatcher': 'New watcher',
  'watchers.createTitle': 'Create watcher',
  'watchers.editTitle': 'Edit watcher',
  'watchers.empty': 'No watchers configured yet.',
  'watchers.countSummary': '{count} watchers',
  'watchers.mode.off': 'Off',
  'watchers.mode.observe': 'Observe',
  'watchers.mode.auto': 'Auto',
  'watchers.status.noop': 'Noop',
  'watchers.status.ok': 'OK',
  'watchers.status.observed': 'Observed',
  'watchers.status.error': 'Error',
  'watchers.status.budget_tripped': 'Budget tripped',
  'watchers.actions.runNow': 'Run now',
  'watchers.actions.running': 'Running...',
  'watchers.actions.save': 'Save watcher',
  'watchers.actions.edit': 'Edit',
  'watchers.actions.viewRuns': 'Run history',
  'watchers.actions.delete': 'Delete',
  'watchers.actions.deleteConfirm': 'Confirm delete',
  'watchers.actions.create': 'Create watcher',
  'watchers.fields.name': 'Name',
  'watchers.fields.template': 'Template',
  'watchers.fields.description': 'Description',
  'watchers.fields.mode': 'Mode',
  'watchers.fields.schedule': 'Schedule',
  'watchers.fields.scheduleKind': 'Schedule kind',
  'watchers.fields.scheduleExpression': 'Expression',
  'watchers.fields.scheduleTimezone': 'Timezone',
  'watchers.fields.jitterPercent': 'Jitter (%)',
  'watchers.fields.dailyBudget': 'Daily token budget',
  'watchers.fields.unlimited': 'Unlimited',
  'watchers.fields.triggers': 'Event triggers',
  'watchers.fields.cooldownMinutes': 'Cooldown (minutes)',
  'watchers.fields.sources': 'Sources',
  'watchers.fields.allEnabledSources': 'All enabled sources',
  'watchers.fields.prompt': 'Prompt',
  'watchers.fields.habits': 'Habits & rules',
  'watchers.fields.notifyOn': 'Notify policy',
  'watchers.fields.createCards': 'Create candidate cards',
  'watchers.fields.writeRecap': 'Write daily recap',
  'watchers.fields.sinks': 'Sink bindings',
  'watchers.fields.lastRun': 'Last run',
  'watchers.fields.nextRun': 'Next run',
  'watchers.fields.consecutiveFailures': 'Failures',
  'watchers.notifyOn.never': 'Never',
  'watchers.notifyOn.actionable': 'Actionable',
  'watchers.notifyOn.always': 'Always',
  'watchers.triggers.schedule': 'Schedule',
  'watchers.triggers.agent_idle': 'Agent idle',
  'watchers.triggers.file_burst': 'File burst',
  'watchers.runsTitle': 'Run history',
  'watchers.runsEmpty': 'No watcher runs recorded yet.',
  'watchers.runsWouldDo': 'Would do in auto mode:',
  'watchers.runResult': 'Run finished ({status}): {summary}',
  'watchers.upgradePending': 'Auto mode requires approval in the session panel before taking effect.',
  'watchers.alreadyRunning': 'This watcher is already running.',
  'watchers.neverRun': 'Never run',
  'recaps.title': 'Daily recaps',
  'recaps.subtitle': 'Review, edit, regenerate, and export daily activity summaries.',
  'recaps.empty': 'No daily recaps available yet.',
  'recaps.loading': 'Loading recap...',
  'recaps.emptyMarkdown': 'No recap markdown has been written for this date yet.',
  'recaps.badgeUserEdited': 'User edited',
  'recaps.actions.edit': 'Edit',
  'recaps.actions.cancelEdit': 'Cancel edit',
  'recaps.actions.preview': 'Preview',
  'recaps.actions.saveEdit': 'Save edit',
  'recaps.actions.saving': 'Saving...',
  'recaps.actions.generateToday': 'Generate today',
  'recaps.actions.generateNow': 'Generate now',
  'recaps.actions.regenerate': 'Regenerate',
  'recaps.actions.regenerating': 'Regenerating...',
  'recaps.actions.confirmOverwrite': 'Overwrite my edits and regenerate',
  'recaps.actions.export': 'Export markdown',
  'recaps.actions.exporting': 'Exporting...',
  'recaps.savedNotice': 'Recap saved (diff recorded at {diffPath}).',
  'recaps.exportedNotice': 'Exported recap for {date}.',
  'recaps.conflictUserEdited': 'This recap was edited manually. Confirm overwrite to regenerate.',
  'recaps.conflictExpired':
    'Source activity logs for this date have expired and cannot be regenerated.',
  'recaps.confirmOverwriteTitle': 'Overwrite manual edits?',
  'recaps.confirmOverwriteBody':
    'Your manual edits will be backed up to .snapshots/ before regenerating.',
  'recaps.noExportSink': 'No enabled markdown-export sink configured. Add one in settings.',
  'recaps.itemCountSummary': '{count} items',
  'recaps.generatedAt': 'Generated at {time}',
  'recaps.editedAt': 'Edited at {time}',
  'recaps.sourcesUsed': 'Sources: {sources}',
  'recaps.selectDate': 'Select date',
  'panelSection.title': 'Dafeiyu attention',
  'panelSection.activeTasks': 'Active tasks',
  'panelSection.pendingItems': 'Pending decisions',
  'panelSection.allowOnce': 'Allow once',
  'panelSection.allowAndAdd': 'Allow and add to allowlist',
  'panelSection.deny': 'Deny',
  'panelSection.answerPlaceholder': 'Reply to continue...',
  'panelSection.sendReply': 'Send reply',
  'panelSection.dismiss': 'Dismiss',
  'panelSection.approveUpgrade': 'Approve auto mode',
  'panelSection.denyUpgrade': 'Keep observe',
  'settings.title': 'Dafeiyu',
  'settings.subtitle': 'Continuous steward, security boundaries, and lifecycle settings.',
  'settings.allowlistTitle': 'Allowed workspace roots',
  'settings.allowlistEmpty': 'No workspace roots configured yet.',
  'settings.addPathPlaceholder': 'Add absolute directory path',
  'settings.addButton': 'Add',
  'settings.removeButton': 'Remove',
  'settings.thresholdsTitle': 'Context compaction and rotation',
  'settings.compactThreshold': 'Auto-compact threshold',
  'settings.rotateThreshold': 'Post-compact rotate threshold',
  'settings.maxCompactions': 'Max compactions per segment',
  'settings.minTurnsDailyRotate': 'Minimum turns for daily rotate',
  'settings.quietHoursTitle': 'Quiet hours and timezone',
  'settings.quietStart': 'Quiet start (HH:MM)',
  'settings.quietEnd': 'Quiet end (HH:MM)',
  'settings.timezone': 'Timezone',
  'settings.retentionTitle': 'Data retention (days)',
  'settings.activityDays': 'Activity pool',
  'settings.taskSessionDays': 'Completed task sessions',
  'settings.segmentDays': 'Archived segments',
  'settings.rejectCooldownDays': 'Habit rejection cooldown (days)',
  'settings.leaseTitle': 'Owner lease and diagnostics',
  'settings.leaseOwner': 'Active owner (PID {pid}, {hostKind})',
  'settings.leasePassive': 'Passive mode — owner is PID {pid}',
  'settings.leaseUnknown': 'No active lease owner',
  'settings.takeOver': 'Take over',
  'settings.save': 'Save settings',
  'settings.saved': 'Settings saved',
  'settings.m2NoteTitle': 'Proactive sources and engines',
  'settings.m2NoteBody':
    'History source connectors (DSH, AGY, Codex, GitHub, folders), external Codex or AGY engines, sinks, and daily token budgets are configured below.',
  'settings.languageLabel': 'Language',
  'settings.fallbackSwitchLabel': 'Allow fallback to steward model',
  'settings.passiveWarning': 'Settings are read-only while another DSH process holds the lease.',
  'settings.sourcesTitle': 'History sources',
  'settings.sourcesHint': 'Sources are read-only and local-first unless configured.',
  'settings.sourcesScanNow': 'Scan now',
  'settings.sourcesScanning': 'Scanning...',
  'settings.sourcesRefresh': 'Refresh status',
  'settings.sourcesScanSummary': 'Scanned {count} items.',
  'settings.sourceAvailable': 'Available',
  'settings.sourceUnavailable': 'Unavailable',
  'settings.sourceConfigLabel': 'Source config (JSON)',
  'settings.sourcePathLabel': 'Path / directory',
  'settings.sourceLastCount': 'Last scan: {count}',
  'settings.sourceExcludeLabel': 'Exclude rules (one per line)',
  'settings.sourceRootDir': 'Root directory',
  'settings.sourceGhPath': 'gh executable path (optional)',
  'settings.sourceAllowRepos': 'Allowed repos (owner/repo, one per line)',
  'settings.sourceDenyRepos': 'Denied repos (owner/repo, one per line)',
  'settings.sourceIncludeLocalUnpushed': 'Include local unpushed commits',
  'settings.sourceFolderDirs': 'Folder directories (one per line)',
  'settings.sourceFolderMaxDepth': 'Max walk depth',
  'settings.enginesTitle': 'Execution engines',
  'settings.enginesReprobe': 'Re-probe',
  'settings.enginesExternalSandbox': 'External sandbox',
  'settings.engineAvailable': 'Available',
  'settings.engineUnavailable': 'Unavailable',
  'settings.engineVersion': 'Version {version}',
  'settings.enginePathPlaceholder': 'Optional custom executable path',
  'settings.proactiveTitle': 'Proactive check-ins and triggers',
  'settings.proactiveEnabled': 'Enable proactive check-ins',
  'settings.proactiveInterval': 'Inspection interval (minutes)',
  'settings.proactiveIdleDebounce': 'Agent idle debounce (seconds)',
  'settings.proactiveBurstThreshold': 'File burst threshold',
  'settings.proactiveBurstWindow': 'File burst window (seconds)',
  'settings.proactiveBurstDebounce': 'File burst debounce (seconds)',
  'settings.proactiveCooldown': 'Proactive cooldown (minutes)',
  'settings.proactiveCooldownHint': 'Cooldown applies only to event triggers, not scheduled runs.',
  'settings.proactiveGreetOnFirstEnable': 'Greet on first enable',
  'settings.proactiveWakeOnIdle': 'Wake on agent idle',
  'settings.proactiveWakeOnBurst': 'Wake on file burst',
  'settings.proactiveWatchedRoots': 'Watched roots (one per line)',
  'settings.proactiveIgnorePatterns': 'Ignore patterns (one per line)',
  'settings.dailyRecapTime': 'Daily recap time (HH:MM)',
  'settings.redactionTitle': 'Privacy redaction patterns',
  'settings.redactionPlaceholder': 'One regex pattern per line',
  'settings.redactionHint': 'Each regex must be <= 200 characters without nested quantifiers.',
  'settings.sinksTitle': 'Output sinks and connections',
  'settings.sinksEmpty': 'No sink connections configured yet.',
  'settings.sinkNewTitle': 'Add sink connection',
  'settings.sinkEditTitle': 'Edit sink connection',
  'settings.sinkTypeLabel': 'Sink type',
  'settings.sinkLabelField': 'Label',
  'settings.sinkEnabled': 'Enabled',
  'settings.sinkWebhookUrl': 'Webhook URL',
  'settings.sinkWebhookHeader': 'Header name',
  'settings.sinkExportDir': 'Export directory',
  'settings.sinkExportDirHint': 'Absolute directory path outside $DSH_HOME and sensitive dotfiles.',
  'settings.sinkSecretField': 'Signing secret (optional)',
  'settings.sinkSecretConfigured': 'Secret configured',
  'settings.sinkSecretNotConfigured': 'No secret',
  'settings.sinkSecretKeepPlaceholder': 'Leave blank to keep existing secret',
  'settings.sinkSecretClear': 'Clear secret',
  'settings.sinkAddButton': 'Add connection',
  'settings.sinkEditButton': 'Edit',
  'settings.sinkSaveButton': 'Save connection',
  'settings.sinkDeleteButton': 'Delete',
  'settings.sinkCredentialsUnavailable':
    'System credential vault is unavailable; cannot save secret.',
  'settings.sinkEventWatcherOutput': 'Watcher output',
  'settings.sinkEventRecapWritten': 'Recap written',
  'settings.sinkEventTaskCompleted': 'Task completed',
  'settings.sinkEventTaskFailed': 'Task failed',
  'settings.sinkEventAttentionOpened': 'Attention opened',
  'settings.budgetTitle': 'Daily token budget',
  'settings.budgetAutonomous': 'Autonomous tasks',
  'settings.budgetInteractive': 'Steward conversation',
  'settings.budgetWatcher': 'Watcher: {id}',
  'settings.budgetMissingRuns': 'Runs without usage telemetry',
  'settings.budgetSoftWarned': 'Soft warning threshold reached today.',
  'settings.budgetTripped': 'Budget cap tripped today — autonomous execution paused.',
  'settings.budgetUnlimited': 'Unlimited',
  'settings.budgetRefresh': 'Refresh',
  'settings.autonomousDailyTokenCap': 'Autonomous daily token cap',
  'settings.watcherDailyTokenCap': 'Watcher daily token cap',
  'settings.autonomousMissingUsageRunCap': 'Missing-usage run cap',
  'settings.globalRoutesTitle': 'Global event routing',
  'companion.title': 'Dafeiyu',
  'companion.statusListening': 'Here whenever you need me',
  'companion.statusWatching': 'Keeping an eye on things',
  'companion.nav.matters': 'Matters',
  'companion.nav.memory': 'Memory',
  'companion.nav.settings': 'Settings',
  'companion.recoveryMessage':
    'This conversation lost its connection. Reconnect to pick up right where we left off.',
  'companion.recoveryAction': 'Reconnect conversation',
  'companion.reconnecting': 'Reconnecting...',
  'companion.recoveryFailed': "Couldn't reconnect just now. Please try again in a moment.",
  'companion.loading': 'Getting things ready...',
  'companion.welcomeGreetingNamed': 'Hello, {name}.',
  'companion.welcomeGreetingNeutral': 'Hello there.',
  'companion.welcomeBody':
    "I'm Dafeiyu, and I'll be working right alongside you. You can hand things off to me anytime, or ask me to keep an eye on the details that are easy to miss. Want me to get familiar with what you've been working on lately?",
  'companion.welcomeExplore': 'Look at recent work',
  'companion.welcomeStartChat': 'Start chatting',
  'companion.consentTitle': 'Choose what I can look at',
  'companion.consentHint':
    'Nothing is selected by default. Pick only the local tools you want me to read.',
  'companion.consentSourceDsh': 'DSH local conversations',
  'companion.consentSourceCodex': 'Codex local history',
  'companion.consentSourceAgy': 'AGY local history',
  'companion.consentSourceGithub': 'GitHub activity',
  'companion.consentBgToggle': 'Keep quietly watching these tools in the background',
  'companion.consentBgNote':
    'Only runs while DSH is open; pauses when closed or asleep, and catches up when you return.',
  'companion.consentConfirm': 'Continue with selected tools',
  'companion.consentSkip': 'Skip for now',
  'companion.historyLoadMore': 'View earlier messages',
  'companion.historyLoading': 'Loading earlier messages...',
  'companion.historyToday': 'Today',
  'companion.historyYesterday': 'Yesterday',
  'companion.historyTwoDaysAgo': 'Two days ago',
  'companion.historyNoticeLabel': 'Gentle note',
  'companion.unreadBadge': '{count} unread updates',
  'companion.cards.markDone': 'Done',
  'companion.cards.snooze': 'Later',
  'companion.cards.dismiss': 'Dismiss',
  'companion.cards.approveL2': 'Confirm edit',
  'companion.cards.approveL3': 'Approve action',
  'companion.cards.reject': 'Not now',
  'companion.cards.kbAuthorize': 'Allow saving notes',
  'companion.cards.kbStandalone': 'Keep local only',
  'companion.cards.kbRevoke': 'Undo note',
  'companion.cards.cancelCommitment': 'Stop watching',
  'companion.cards.pickWorkspace': 'Use this folder',
  'companion.drawers.close': 'Close',
  'companion.drawers.mattersTitle': 'Matters & promises',
  'companion.drawers.mattersPromised': 'What I promised to watch',
  'companion.drawers.mattersActive': 'In progress & waiting',
  'companion.drawers.mattersDone': 'Recently completed',
  'companion.drawers.mattersEmpty':
    'Nothing here yet. You can ask me in chat anytime to keep track of something.',
  'companion.drawers.mattersLoading': 'Loading matters...',
  'companion.drawers.matterStateActive': 'In progress',
  'companion.drawers.matterStateWaitingExternal': 'Waiting',
  'companion.drawers.matterStateBlocked': 'Needs attention',
  'companion.drawers.matterStateSnoozed': 'Snoozed',
  'companion.drawers.matterStateDone': 'Done',
  'companion.drawers.matterStateDropped': 'Stopped',
  'companion.drawers.matterActionDone': 'Mark done',
  'companion.drawers.matterActionSnooze': 'Snooze',
  'companion.drawers.matterActionResume': 'Resume',
  'companion.drawers.matterActionDrop': 'Stop following',
  'companion.drawers.matterWaitingOn': 'Waiting on: {who}',
  'companion.drawers.matterNextStep': 'Next: {step}',
  'companion.drawers.commitmentStateActive': 'Watching',
  'companion.drawers.commitmentStatePaused': 'Paused',
  'companion.drawers.commitmentStateFulfilled': 'Done',
  'companion.drawers.commitmentStateCancelled': 'Cancelled',
  'companion.drawers.commitmentStateExpired': 'Expired',
  'companion.drawers.commitmentActionPause': 'Pause',
  'companion.drawers.commitmentActionResume': 'Resume',
  'companion.drawers.commitmentActionFulfill': 'Mark done',
  'companion.drawers.commitmentActionCancel': 'Cancel',
  'companion.drawers.memoryTitle': 'What Dafeiyu remembers',
  'companion.drawers.memoryPreferences': 'Your preferences',
  'companion.drawers.memoryProjects': 'Projects & context',
  'companion.drawers.memoryMatters': 'Things we are following',
  'companion.drawers.memoryPromises': 'Promises',
  'companion.drawers.memoryRecent': 'Where we left off',
  'companion.drawers.memoryEmpty': 'No notes saved yet.',
  'companion.drawers.memoryLoading': 'Loading notes...',
  'companion.drawers.memorySearchPlaceholder': 'Search what I remember...',
  'companion.drawers.memoryFilterAll': 'All',
  'companion.drawers.memoryLayerUser': 'About you',
  'companion.drawers.memoryLayerProject': 'Projects',
  'companion.drawers.memoryLayerMatter': 'Following',
  'companion.drawers.memoryLayerCommitment': 'Promises',
  'companion.drawers.memoryLayerEpisodic': 'Recent notes',
  'companion.drawers.memorySourceChat': 'Chat',
  'companion.drawers.memorySourceUserEdit': 'Your edit',
  'companion.drawers.memorySourceDsh': 'DSH',
  'companion.drawers.memorySourceCodex': 'Codex',
  'companion.drawers.memorySourceAgy': 'AGY',
  'companion.drawers.memorySourceGithub': 'GitHub',
  'companion.drawers.memorySourceKb': 'Knowledge base',
  'companion.drawers.memorySourceMigration': 'Imported',
  'companion.drawers.memoryActionEdit': 'Edit',
  'companion.drawers.memoryActionForget': 'Forget',
  'companion.drawers.memoryActionSave': 'Save',
  'companion.drawers.memoryActionCancel': 'Cancel',
  'companion.drawers.memoryKbTitle': 'Optional external knowledge base',
  'companion.drawers.memoryKbStandalone':
    'No external knowledge base connected. Everything stays saved locally.',
  'companion.drawers.memoryKbConnected': 'Connected in read-only mode.',
  'companion.drawers.memoryKbCandidates': 'Connected with candidate notes enabled.',
  'companion.drawers.settingsTitle': 'Dafeiyu settings',
  'companion.drawers.displayNameLabel': 'What should I call you?',
  'companion.drawers.displayNamePlaceholder': 'Optional name',
  'companion.drawers.sourcesTitle': 'Readable tool sources',
  'companion.drawers.bgWatchTitle': 'Background attention',
  'companion.drawers.catchupIncomplete':
    'Last catch-up was incomplete ({pending} pending, {failed} failed). It will continue next time you open DSH.',
  'companion.drawers.kbSectionTitle': 'Optional external knowledge base',
  'companion.drawers.kbEnableToggle': 'Connect a local markdown knowledge base',
  'companion.drawers.kbVaultDirLabel': 'Folder path',
  'companion.drawers.kbVaultDirPlaceholder': 'Enter local markdown folder path',
  'companion.drawers.kbModeLabel': 'Access mode',
  'companion.drawers.kbModeReadonly': 'Read-only lookup',
  'companion.drawers.kbModeCandidates': 'Save candidate notes after approval',
  'companion.drawers.kbWriteAuthToggle': 'Allow saving candidate notes to candidates/',
  'companion.drawers.kbSaveButton': 'Save knowledge base',
  'companion.drawers.kbSyncHistoryTitle': 'Candidate note history',
  'companion.drawers.kbSyncEmpty': 'No candidate notes written yet.',
  'companion.drawers.kbSyncWritten': 'Written',
  'companion.drawers.kbSyncRevoked': 'Undone',
  'companion.drawers.kbActionRevoke': 'Undo',
  'companion.drawers.saveButton': 'Save',
  'companion.drawers.saving': 'Saving...',
  'companion.drawers.saved': 'Saved',
  'companion.drawers.advancedTitle': 'Advanced & legacy compatibility',
  'companion.drawers.legacyWorkspaceShow': 'Show legacy workspace in sidebar',
  'companion.drawers.legacyWorkspaceHide': 'Hide legacy workspace from sidebar',
  'companion.drawers.legacyWorkspaceArchive': 'Hide and mark legacy workspace archived (keeps local files)',
  'companion.drawers.legacyWorkspaceArchived': 'Hidden and marked archived (local files kept)',
  'companion.drawers.switchToLegacy': 'Switch to legacy task workspace',
  'companion.drawers.switchToCompanion': 'Switch back to companion view',
  'companion.drawers.modeHint': 'Switching keeps all existing conversations and records intact.',
  'companion.panel.tabs.activity': 'Activity',
  'companion.panel.tabs.memory': 'Memory',
  'companion.panel.tabs.custom': 'Custom',
  'companion.panel.toggleOpen': 'Open companion panel',
  'companion.panel.toggleClose': 'Collapse companion panel',
  'companion.panel.closeDrawer': 'Close panel',
  'companion.panel.resizerLabel': 'Resize companion panel',
  'companion.panel.moreMenu': 'More actions',
  'companion.panel.placeholderActivity': 'Follow-ups and recent updates will appear here.',
  'companion.panel.placeholderMemory':
    'Notes Dafeiyu remembers about you and your projects will appear here.',
  'companion.panel.placeholderCustom':
    'Style, quiet hours, and check-in preferences will appear here.',
  'companion.menu.checkNow': 'Check now',
  'companion.menu.checkingNow': 'Checking...',
  'companion.menu.pauseBgWatch': 'Pause background attention',
  'companion.menu.resumeBgWatch': 'Resume background attention',
  'companion.menu.showTechDetails': 'Show execution details & usage',
  'companion.menu.hideTechDetails': 'Hide execution details & usage',
  'companion.menu.organizeMemory': 'Organize memory',
  'companion.menu.switchLegacyView': 'Switch compatibility view (M2)',
  'companion.avatarStatus.working': 'Checking progress...',
  'companion.avatarStatus.unread': 'Just noticed {count} updates',
  'companion.avatarStatus.watching': 'Quietly keeping watch',
  'companion.avatarStatus.quiet': 'Quiet hours · silent check only',
  'companion.avatarStatus.idle': 'Ready to chat anytime',
  'companion.avatarStatus.readonly': 'Read-only (active in another window)',
  'companion.activity.followUpsTitle': 'Following up',
  'companion.activity.followUpsEmpty':
    'Nothing being watched yet. Ask me in chat anytime to keep an eye on something.',
  'companion.activity.standaloneMattersTitle': 'Other open matters',
  'companion.activity.globalCheckTitle': 'Background check',
  'companion.activity.timelineTitle': 'Recent activity',
  'companion.activity.timelineEmpty': 'No activity recorded yet.',
  'companion.activity.dayToday': 'Today',
  'companion.activity.dayYesterday': 'Yesterday',
  'companion.activity.dayEarlier': 'Earlier',
  'companion.activity.quietAggregateToday': 'Checked {count} times today, no issues found',
  'companion.activity.quietAggregateYesterday': 'Checked {count} times yesterday, no issues found',
  'companion.activity.quietAggregateEarlier': 'Checked {count} times, no issues found',
  'companion.activity.statusActive': 'Watching',
  'companion.activity.statusPaused': 'Paused',
  'companion.activity.statusWaitingExternal': 'Waiting',
  'companion.activity.statusBlocked': 'Needs attention',
  'companion.activity.statusSnoozed': 'Snoozed',
  'companion.activity.intervalMinutes': 'Every {minutes} min',
  'companion.activity.intervalHours': 'Every {hours} hr',
  'companion.activity.intervalHourly': 'Hourly',
  'companion.activity.intervalDaily': 'Daily',
  'companion.activity.fieldScope': 'Scope',
  'companion.activity.fieldCondition': 'When to notify',
  'companion.activity.fieldLastCheck': 'Last checked',
  'companion.activity.fieldNextCheck': 'Next check',
  'companion.activity.fieldSilentReason': 'Why no message was sent',
  'companion.activity.fieldNotifiedToday': 'Notified today',
  'companion.activity.neverChecked': 'Not checked yet',
  'companion.activity.quietHoursNote': 'Inside quiet hours (silent log only)',
  'companion.activity.techDetailsSummary': 'Technical details',
  'companion.activity.techDuration': 'Duration',
  'companion.activity.techThinkCalled': 'Model called',
  'companion.activity.techTokensUsed': 'Tokens used',
  'companion.activity.techGateCode': 'Gate code',
  'companion.activity.yes': 'Yes',
  'companion.activity.no': 'No',
  'companion.activity.policyToggle': 'Reminder settings',
  'companion.activity.policyIntervalLabel': 'Check interval',
  'companion.activity.policyContactLabel': 'Priority',
  'companion.activity.policyContactInherit': 'Follow global setting',
  'companion.activity.policyContactPriority': 'Priority reminder',
  'companion.activity.policyBypassQuiet': 'Allow alerts during quiet hours',
  'companion.activity.policySave': 'Save settings',
  'companion.activity.policySaving': 'Saving...',
  'companion.activity.policySaved': 'Saved',
  'companion.activity.actionPause': 'Pause',
  'companion.activity.actionResume': 'Resume',
  'companion.activity.actionCheckNow': 'Check now',
  'companion.activity.actionChecking': 'Checking...',
  'companion.activity.actionEnd': 'End follow-up',
  'companion.activity.actionError': 'Could not update just now. Please try again.',
  'companion.activity.undoEnded': 'Ended "{title}"',
  'companion.activity.undoAction': 'Undo',
  'companion.activity.expandDetails': 'Expand details',
  'companion.activity.collapseDetails': 'Collapse details',
  'companion.activity.silent.no_new_signals': 'No new issues found',
  'companion.activity.silent.quiet_hours': 'Inside quiet hours, logged silently',
  'companion.activity.silent.cooldown': 'Cooling down after a recent reminder',
  'companion.activity.silent.daily_message_cap': 'Daily reminder limit reached',
  'companion.activity.silent.below_contact_threshold': 'Minor change, skipping notification',
  'companion.activity.silent.false_alarm_verified': 'Verified, no need to interrupt',
  'companion.activity.silent.budget_capped': 'Daily allowance reached',
  'companion.activity.silent.passive_lease': 'Read-only mode',
  'companion.memory.searchPlaceholder': 'Search what I remember...',
  'companion.memory.organizeButton': 'Organize memory',
  'companion.memory.loading': 'Loading memories...',
  'companion.memory.emptyAll': 'No memories saved yet.',
  'companion.memory.emptySearch': 'No matching memories found.',
  'companion.memory.sectionAboutYou': 'About you',
  'companion.memory.sectionPreferences': 'Your preferences',
  'companion.memory.sectionProjects': 'Your projects',
  'companion.memory.sectionRecent': 'Recent experiences',
  'companion.memory.lockedBadge': 'Locked',
  'companion.memory.actionSource': 'View source',
  'companion.memory.actionEdit': 'Edit',
  'companion.memory.actionForget': 'Forget',
  'companion.memory.actionSave': 'Save',
  'companion.memory.actionCancel': 'Cancel',
  'companion.memory.actionError': 'Could not update just now. Please try again.',
  'companion.memory.sourceLabel': 'Source',
  'companion.memory.sourceTime': 'Recorded',
  'companion.memory.sourceMethod': 'How remembered',
  'companion.memory.sourceFromChat': 'From this conversation',
  'companion.memory.sourceFromAgy': 'From AGY session',
  'companion.memory.sourceFromCodex': 'From Codex session',
  'companion.memory.sourceFromDsh': 'From DSH session',
  'companion.memory.sourceFromGithub': 'From GitHub activity',
  'companion.memory.sourceFromKb': 'From external knowledge base',
  'companion.memory.sourceFromUser': 'Confirmed by you',
  'companion.memory.sourceFromLocal': 'From local records',
  'companion.memory.methodInline': 'Remembered in chat',
  'companion.memory.methodAuto': 'Organized automatically',
  'companion.memory.methodDeep': 'Deeply organized',
  'companion.memory.methodUserConfirmed': 'Confirmed by you',
  'companion.memory.sourceDetailsSummary': 'Original reference & details',
  'companion.memory.sourceRefLabel': 'Reference',
  'companion.memory.sourceExcerptLabel': 'Excerpt',
  'companion.memory.sourceMethodCodeLabel': 'Method code',
  'companion.memory.remediationNotice': 'Automatically cleaned {cleaned} older notes and archived {archived}.',
  'companion.memory.remediationDismiss': 'Dismiss',
  'companion.memory.distillTitle': 'Organize past memories',
  'companion.memory.distillClose': 'Close',
  'companion.memory.distillScopeLabel': 'Range',
  'companion.memory.distillScopeDirty': 'Pending cleanup only',
  'companion.memory.distillScopeAll': 'All active memories',
  'companion.memory.distillUseModelLabel': 'Use deep polish for wording',
  'companion.memory.distillUseModelDisabledHint': 'Enable smart memory organization in the custom tab first.',
  'companion.memory.distillLoading': 'Preparing preview...',
  'companion.memory.distillRuleCleanCount': 'Free cleanup available for {count} items',
  'companion.memory.distillModelCandidateCount': '{count} items eligible for deep polish',
  'companion.memory.distillSkippedSummary': 'Skipped: {locked} locked · {tombstone} forgotten · {unchanged} unchanged',
  'companion.memory.distillPreviewEmpty': 'Everything already looks tidy.',
  'companion.memory.distillDiffClean': 'Clean',
  'companion.memory.distillDiffArchive': 'Archive',
  'companion.memory.distillDiffPolish': 'Polish',
  'companion.memory.distillDetailsSummary': 'Estimated usage & technical note',
  'companion.memory.distillEstimatedMax': 'Estimated cap: {tokens} tokens',
  'companion.memory.distillFallbackLabel': 'Fallback note',
  'companion.memory.distillConfirmApply': 'Apply organization',
  'companion.memory.distillApplying': 'Organizing...',
  'companion.memory.distillAppliedSummary': 'Finished organizing {count} memories.',
  'companion.memory.distillUndoButton': 'Undo this organization',
  'companion.memory.distillUndoing': 'Undoing...',
  'companion.memory.distillUndoSuccess': 'Undid organization and restored {restored} memories.',
  'companion.memory.distillUndoWithConflicts': 'Restored {restored} memories; skipped {skipped} changed items: {details}.',
  'companion.memory.conflictUserEdited': 'manually edited',
  'companion.memory.conflictUserLocked': 'locked',
  'companion.memory.conflictForgotten': 'forgotten',
  'companion.memory.conflictModifiedAfter': 'updated afterward',
  'companion.custom.displayNameLabel': 'What should I call you',
  'companion.custom.displayNamePlaceholder': 'Optional name',
  'companion.custom.replyStyleLabel': 'Personality & reply style',
  'companion.custom.styleWarmConcise': 'Warm & concise',
  'companion.custom.styleDirectCalm': 'Calm & direct',
  'companion.custom.styleLively': 'Lively companion',
  'companion.custom.styleNotePlaceholder': 'Optional phrasing or tone preference...',
  'companion.custom.intervalLabel': 'Background check frequency',
  'companion.custom.interval15': '15 min',
  'companion.custom.interval30': '30 min',
  'companion.custom.interval60': '1 hour',
  'companion.custom.intervalCustom': 'Custom',
  'companion.custom.intervalMinutesUnit': 'min (5–1440)',
  'companion.custom.contactLevelLabel': 'Proactive contact level',
  'companion.custom.contactQuiet': 'Quiet',
  'companion.custom.contactBalanced': 'Balanced',
  'companion.custom.contactActive': 'Active',
  'companion.custom.dailyCapLabel': 'Daily proactive message limit',
  'companion.custom.capDecrease': 'Decrease daily limit',
  'companion.custom.capIncrease': 'Increase daily limit',
  'companion.custom.quietHoursLabel': 'Quiet hours',
  'companion.custom.quietHoursToggle': 'Mute alerts during quiet hours',
  'companion.custom.quietHoursStart': 'Start',
  'companion.custom.quietHoursEnd': 'End',
  'companion.custom.quietHoursHint': 'Checks continue quietly during these hours without sending notifications.',
  'companion.custom.quietHoursInvalid': 'Please enter a valid 24-hour time (HH:MM).',
  'companion.custom.sourcesLabel': 'Data source access',
  'companion.custom.bgWatchToggle': 'Keep quietly watching enabled sources in the background',
  'companion.custom.sourceDsh': 'DSH local conversations',
  'companion.custom.sourceCodex': 'Codex local history',
  'companion.custom.sourceAgy': 'AGY local history',
  'companion.custom.sourceGithub': 'GitHub activity',
  'companion.custom.catchupIncomplete': 'Last catch-up was incomplete ({pending} pending, {failed} failed). It will continue next time you open DSH.',
  'companion.custom.kbLabel': 'External knowledge base',
  'companion.custom.kbEnableToggle': 'Connect a local markdown knowledge base',
  'companion.custom.kbVaultDirLabel': 'Folder path',
  'companion.custom.kbVaultDirPlaceholder': 'Enter local markdown folder path',
  'companion.custom.kbVaultDirHint': 'Changes save automatically when you leave the field.',
  'companion.custom.kbModeLabel': 'Access mode',
  'companion.custom.kbModeReadonly': 'Read-only lookup',
  'companion.custom.kbModeCandidates': 'Save candidate notes after approval',
  'companion.custom.kbWriteAuthToggle': 'Allow saving candidate notes to candidates/',
  'companion.custom.kbSyncHistoryTitle': 'Candidate note history',
  'companion.custom.kbSyncEmpty': 'No candidate notes written yet.',
  'companion.custom.kbSyncWritten': 'Written',
  'companion.custom.kbSyncRevoked': 'Undone',
  'companion.custom.kbActionRevoke': 'Undo',
  'companion.custom.distillLabel': 'Smart memory organization',
  'companion.custom.distillEnableToggle': 'Allow deep wording polish when organizing memories',
  'companion.custom.distillHint': 'Off by default. Basic rule cleanup stays free and automatic only when requested.',
  'companion.custom.distillDailyCapLabel': 'Daily allowance limit',
  'companion.custom.savedBadge': 'Saved',
  'companion.custom.saveFailed': 'Could not save that change. Previous value restored.',
  'companion.custom.advancedSummary': 'Advanced settings',
  'companion.custom.showTechDetailsToggle': 'Show execution details & usage',
  'companion.custom.budgetHeading': 'Daily usage breakdown',
  'companion.custom.budgetProactive': 'Proactive checks',
  'companion.custom.budgetDistill': 'Memory organization',
  'companion.custom.budgetTokensUnit': 'tokens',
  'companion.custom.legacyWorkspaceLabel': 'Legacy workspace visibility',
  'companion.custom.legacyWorkspaceShow': 'Show legacy workspace in sidebar',
  'companion.custom.legacyWorkspaceHide': 'Hide legacy workspace from sidebar',
  'companion.custom.legacyWorkspaceArchive': 'Hide and mark legacy workspace archived (keeps local files)',
  'companion.custom.legacyWorkspaceArchived': 'Hidden and marked archived (local files kept)',
  'companion.custom.switchLegacyView': 'Switch compatibility view (M2)',
  'companion.custom.modeHint': 'Switching keeps all existing conversations and records intact.',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.refresh': 'Refresh',
  'common.loading': 'Loading...',
  'common.errorPrefix': 'Error: ',
}

export const FALLBACK_ZH: Record<string, string> = {
  'meta.title': '大肥鱼',
  'meta.description': 'DSH 原生连续个人总管、跨引擎任务卡片与隐私优先的全天候分身插件。',
  panel: '大肥鱼',
  'sidebar.label': '大肥鱼',
  'sidebar.attentionBadge': '{count} 项待处理',
  'sidebar.passiveBadge': '从属模式',
  'onboarding.title': '认识大肥鱼',
  'onboarding.subtitle': '你在 DSH 中的连续个人总管。',
  'onboarding.step1Title': '1. 允许派发的工作区目录',
  'onboarding.step1Hint': '选择允许大肥鱼任务读取或修改文件的工作区根目录。',
  'onboarding.addRootPlaceholder': '输入工作区绝对路径',
  'onboarding.addRootButton': '添加目录',
  'onboarding.step2Title': '2. 免打扰时段与时区',
  'onboarding.quietStartLabel': '免打扰开始',
  'onboarding.quietEndLabel': '免打扰结束',
  'onboarding.timezoneLabel': '时区',
  'onboarding.sourcesTitle': '3. 可选的历史上下文来源',
  'onboarding.sourcesHint': '所有来源默认关闭。勾选后仅以只读方式在本地扫描，并在入池前自动脱敏。',
  'onboarding.sourceDsh': 'DSH 本地会话',
  'onboarding.sourceAgy': 'AGY 本地历史',
  'onboarding.sourceCodex': 'Codex 本地历史',
  'onboarding.step3Title': '4. 准备就绪',
  'onboarding.step3Body':
    '大肥鱼会在隔离会话中调度长耗时任务，并自动压缩和轮换上下文分段，让主对话始终保持清晰。',
  'onboarding.startButton': '开启连续总管',
  'onboarding.starting': '正在启动...',
  'onboarding.loading': '正在加载大肥鱼状态...',
  'onboarding.passiveNotice':
    '另一个 DSH 进程（PID {pid}）当前持有主租约。在接管之前仅可只读查看。',
  'onboarding.takeOverButton': '接管主租约',
  'onboarding.languageLabel': '界面语言',
  'onboarding.openActiveSegment': '打开总管分段',
  'onboarding.noActiveSegment': '当前尚无活跃的总管分段。',
  'onboarding.retryButton': '重试',
  'segmentBar.segmentLabel': '分段 #{seq}',
  'segmentBar.archivedBanner': '只读历史分段',
  'segmentBar.backToActive': '返回当前段',
  'segmentBar.startNewSegment': '开启新分段',
  'segmentBar.rotating': '正在轮换分段...',
  'segmentBar.handoffToggle': '上段交接摘要',
  'segmentBar.handoffEmpty': '当前分段暂无上段交接摘要。',
  'segmentBar.runningTasks': '{count} 个进行中',
  'segmentBar.openAttention': '{count} 项待拍板',
  'segmentBar.passiveBanner': '从属只读模式（主进程 PID {pid}）',
  'segmentBar.segmentSelectLabel': '总管分段',
  'segmentBar.archivedOptionSuffix': '（已归档）',
  'segmentBar.proactiveCtaPrompt': '要让大肥鱼帮你留意 DSH / AGY / Codex 的近期进展吗？',
  'segmentBar.proactiveCtaButton': '开启 DSH / AGY / Codex 主动巡检',
  'segmentBar.proactiveCtaEnabling': '正在开启...',
  'segmentBar.proactiveCtaDismiss': '暂不',
  'tabs.taskCards': '任务卡片',
  'tabs.watchers': '全天候分身',
  'tabs.recaps': '复盘',
  'tabs.recapAndHabits': '复盘与习惯',
  'tasks.title': '任务卡片',
  'tasks.newCard': '新建卡片',
  'tasks.createSubmit': '创建卡片',
  'tasks.cancel': '取消',
  'tasks.cardTitleLabel': '标题',
  'tasks.cardTitlePlaceholder': '输入任务标题',
  'tasks.cardDescriptionLabel': '详细说明',
  'tasks.cardDescriptionPlaceholder': '可选的上下文或完成标准',
  'tasks.cardPriorityLabel': '优先级',
  'tasks.cardEngineLabel': '执行引擎',
  'tasks.cardCwdLabel': '工作目录',
  'tasks.cardCwdPlaceholder': '可选的绝对工作目录路径',
  'tasks.empty': '当前筛选条件下暂无任务卡片。',
  'tasks.countSummary': '共 {count} 条',
  'tasks.filters.all': '全部',
  'tasks.filters.candidate': '候选',
  'tasks.filters.active': '进行中',
  'tasks.filters.attention': '待拍板',
  'tasks.filters.waitingHuman': '待拍板',
  'tasks.filters.waitingWatch': '等待中',
  'tasks.filters.completed': '已完成',
  'tasks.filters.sourceAll': '全部',
  'tasks.filters.sourceDsh': 'DSH',
  'tasks.filters.sourceAgy': 'AGY',
  'tasks.filters.sourceCodex': 'Codex',
  'tasks.filters.sourceManual': '手动',
  'tasks.filters.sourceGroup': '来源',
  'tasks.filters.priorityGroup': '优先级',
  'tasks.status.candidate': '候选',
  'tasks.status.todo': '待办',
  'tasks.status.running': '执行中',
  'tasks.status.waiting_human': '待拍板',
  'tasks.status.waiting_watch': '等待跟进',
  'tasks.status.blocked': '已阻塞',
  'tasks.status.review': '待验收',
  'tasks.status.done': '已完成',
  'tasks.status.failed': '失败',
  'tasks.status.cancelled': '已取消',
  'tasks.priority.low': '低',
  'tasks.priority.normal': '普通',
  'tasks.priority.high': '高',
  'tasks.origin.steward_split': '总管拆解',
  'tasks.origin.history_extracted': '历史提取',
  'tasks.origin.watcher': '分身发现',
  'tasks.origin.manual': '手动创建',
  'tasks.engine.manual': '手动',
  'tasks.actions.dispatch': '派发',
  'tasks.actions.retry': '重试',
  'tasks.actions.cancel': '取消',
  'tasks.actions.markDone': '确认完成',
  'tasks.actions.reply': '回复',
  'tasks.actions.acceptCandidate': '采纳',
  'tasks.actions.dismissCandidate': '忽略',
  'tasks.actions.dismissWithReason': '忽略且不再提示',
  'tasks.actions.viewOutput': '查看输出',
  'tasks.actions.openSession': '跳转原会话',
  'tasks.actions.scanNow': '立即扫描',
  'tasks.actions.scanning': '扫描中...',
  'tasks.actions.inspectNow': '立即巡检',
  'tasks.actions.inspecting': '巡检中...',
  'tasks.actions.enableProactive': '开启 DSH / AGY / Codex 主动巡检',
  'tasks.actions.scheduleFollowUp': '设跟进时间',
  'tasks.externalSandboxBadge': '外部沙箱',
  'tasks.externalSandboxNotice': '将在隔离的 {engine} 外部沙箱中执行，受工作区白名单与超时限制保护。',
  'tasks.outputModalTitle': '任务执行输出',
  'tasks.detailModalTitle': '任务详情',
  'tasks.closeModal': '关闭',
  'tasks.replyPlaceholder': '输入你的回复...',
  'tasks.outputEmpty': '暂无任务执行输出。',
  'tasks.runsSummary': '运行 {runId} · {engine} · {status}',
  'tasks.pendingQuestionPrefix': '待回复问题：',
  'tasks.sendReply': '发送回复',
  'tasks.scanSummary': '已扫描：新增 {written} 条，去重 {deduped} 条',
  'tasks.inspectDone': '巡检完成（{status}）',
  'tasks.inspectNoop': '巡检完成：暂无新动态',
  'tasks.inspectAlreadyRunning': '分身正在巡检中，请稍候。',
  'tasks.proactiveCtaNote': '尚未开启历史来源采集。开启后可自动从本地会话中沉淀候选任务。',
  'tasks.originLabel': '来源',
  'tasks.dismissReasonLabel': '忽略原因（可选）',
  'tasks.dismissReasonPlaceholder': '可选备注，帮助以后减少同类打扰',
  'tasks.dispatchEngineLabel': '派发引擎',
  'tasks.dispatchTierLabel': '权限级别',
  'tasks.dispatchTierReadonly': '只读',
  'tasks.dispatchTierWrite': '工作区读写',
  'tasks.dispatchPromptLabel': '执行指令',
  'tasks.dispatchPromptPlaceholder': '可选：覆盖本次运行的指令',
  'tasks.followUpLabel': '跟进时间',
  'tasks.followUpSave': '保存跟进',
  'tasks.latestRunOutput': '最近一次运行输出',
  'tasks.noDescription': '暂无详细说明。',
  'watchers.title': '全天候分身',
  'watchers.subtitle': '持续关注动态并定时汇总的全天候分身。',
  'watchers.newWatcher': '新建分身',
  'watchers.createTitle': '创建分身',
  'watchers.editTitle': '编辑分身',
  'watchers.empty': '暂无分身配置。',
  'watchers.countSummary': '共 {count} 个分身',
  'watchers.mode.off': '关闭',
  'watchers.mode.observe': '仅观察',
  'watchers.mode.auto': '自动',
  'watchers.status.noop': '无新动态',
  'watchers.status.ok': '正常',
  'watchers.status.observed': '已记录观察',
  'watchers.status.error': '错误',
  'watchers.status.budget_tripped': '预算熔断',
  'watchers.actions.runNow': '立即运行',
  'watchers.actions.running': '运行中...',
  'watchers.actions.save': '保存分身',
  'watchers.actions.edit': '编辑',
  'watchers.actions.viewRuns': '运行日志',
  'watchers.actions.delete': '删除',
  'watchers.actions.deleteConfirm': '确认删除',
  'watchers.actions.create': '创建分身',
  'watchers.fields.name': '名称',
  'watchers.fields.template': '模板',
  'watchers.fields.description': '描述',
  'watchers.fields.mode': '运行模式',
  'watchers.fields.schedule': '调度计划',
  'watchers.fields.scheduleKind': '调度方式',
  'watchers.fields.scheduleExpression': '表达式',
  'watchers.fields.scheduleTimezone': '时区',
  'watchers.fields.jitterPercent': '随机抖动 (%)',
  'watchers.fields.dailyBudget': '每日 Token 预算',
  'watchers.fields.unlimited': '无上限',
  'watchers.fields.triggers': '事件触发',
  'watchers.fields.cooldownMinutes': '冷却时间（分钟）',
  'watchers.fields.sources': '数据源',
  'watchers.fields.allEnabledSources': '全部已启用来源',
  'watchers.fields.prompt': '提示词',
  'watchers.fields.habits': '习惯与偏好',
  'watchers.fields.notifyOn': '通知策略',
  'watchers.fields.createCards': '自动创建候选卡片',
  'watchers.fields.writeRecap': '写入每日复盘',
  'watchers.fields.sinks': '输出通道绑定',
  'watchers.fields.lastRun': '上次运行',
  'watchers.fields.nextRun': '下次运行',
  'watchers.fields.consecutiveFailures': '连续失败',
  'watchers.notifyOn.never': '从不',
  'watchers.notifyOn.actionable': '仅需关注',
  'watchers.notifyOn.always': '每次运行',
  'watchers.triggers.schedule': '定时',
  'watchers.triggers.agent_idle': '对话空闲',
  'watchers.triggers.file_burst': '文件高频改动',
  'watchers.runsTitle': '运行记录',
  'watchers.runsEmpty': '暂无分身运行记录。',
  'watchers.runsWouldDo': '自动模式下将执行：',
  'watchers.runResult': '运行完成（{status}）：{summary}',
  'watchers.upgradePending': '切换为自动模式需要你在会话侧边栏待处理项中确认批准后生效。',
  'watchers.alreadyRunning': '该分身正在运行中，请稍候。',
  'watchers.neverRun': '尚未运行',
  'recaps.title': '每日复盘',
  'recaps.subtitle': '查看、编辑、重算与导出每日工作复盘。',
  'recaps.empty': '暂无每日复盘记录。',
  'recaps.loading': '正在加载复盘...',
  'recaps.emptyMarkdown': '该日期暂无复盘正文。',
  'recaps.badgeUserEdited': '已人工编辑',
  'recaps.actions.edit': '编辑',
  'recaps.actions.cancelEdit': '取消编辑',
  'recaps.actions.preview': '预览',
  'recaps.actions.saveEdit': '保存编辑',
  'recaps.actions.saving': '保存中...',
  'recaps.actions.generateToday': '生成今日复盘',
  'recaps.actions.generateNow': '立即生成',
  'recaps.actions.regenerate': '重新生成',
  'recaps.actions.regenerating': '正在重新生成...',
  'recaps.actions.confirmOverwrite': '确认覆盖人工编辑并重新生成',
  'recaps.actions.export': '导出 Markdown',
  'recaps.actions.exporting': '导出中...',
  'recaps.savedNotice': '复盘已保存（差异已记录至 {diffPath}）。',
  'recaps.exportedNotice': '已导出 {date} 的复盘。',
  'recaps.conflictUserEdited': '该日期复盘包含人工编辑，确认覆盖后才能重新生成。',
  'recaps.conflictExpired': '该日期的原始活动记录已过期清理，无法重新生成。',
  'recaps.confirmOverwriteTitle': '确认覆盖人工编辑？',
  'recaps.confirmOverwriteBody': '重新生成前会将你的人工编辑备份到 .snapshots/ 目录。',
  'recaps.noExportSink': '尚未启用 Markdown 导出通道，请先在设置中配置。',
  'recaps.itemCountSummary': '共 {count} 条',
  'recaps.generatedAt': '生成于 {time}',
  'recaps.editedAt': '编辑于 {time}',
  'recaps.sourcesUsed': '数据来源：{sources}',
  'recaps.selectDate': '选择日期',
  'panelSection.title': '大肥鱼待处理',
  'panelSection.activeTasks': '活跃任务',
  'panelSection.pendingItems': '待拍板事项',
  'panelSection.allowOnce': '允许一次',
  'panelSection.allowAndAdd': '允许并加入白名单',
  'panelSection.deny': '拒绝',
  'panelSection.answerPlaceholder': '输入回复以继续...',
  'panelSection.sendReply': '发送回复',
  'panelSection.dismiss': '忽略',
  'panelSection.approveUpgrade': '批准自动模式',
  'panelSection.denyUpgrade': '保持仅观察',
  'settings.title': '大肥鱼',
  'settings.subtitle': '连续总管、安全边界与生命周期配置。',
  'settings.allowlistTitle': '允许的工作区根目录白名单',
  'settings.allowlistEmpty': '尚未配置允许的工作区根目录。',
  'settings.addPathPlaceholder': '添加工作区绝对路径',
  'settings.addButton': '添加',
  'settings.removeButton': '移除',
  'settings.thresholdsTitle': '上下文压缩与分段轮换',
  'settings.compactThreshold': '自动压缩阈值',
  'settings.rotateThreshold': '压缩后轮换阈值',
  'settings.maxCompactions': '单段最大压缩次数',
  'settings.minTurnsDailyRotate': '每日轮换最少轮次',
  'settings.quietHoursTitle': '免打扰时段与时区',
  'settings.quietStart': '免打扰开始（HH:MM）',
  'settings.quietEnd': '免打扰结束（HH:MM）',
  'settings.timezone': '默认时区',
  'settings.retentionTitle': '数据保留天数',
  'settings.activityDays': '活动池',
  'settings.taskSessionDays': '已结束任务会话',
  'settings.segmentDays': '归档分段',
  'settings.rejectCooldownDays': '习惯建议拒绝冷却（天）',
  'settings.leaseTitle': '主租约与运行诊断',
  'settings.leaseOwner': '当前主进程（PID {pid}，{hostKind}）',
  'settings.leasePassive': '从属模式 —— 当前主进程 PID {pid}',
  'settings.leaseUnknown': '暂无活跃租约持有者',
  'settings.takeOver': '接管租约',
  'settings.save': '保存设置',
  'settings.saved': '设置已保存',
  'settings.m2NoteTitle': '主动来源与外部引擎',
  'settings.m2NoteBody':
    '多源历史只读采集（DSH、AGY、Codex、GitHub、本地目录）、外部 Codex / AGY 引擎、输出通道与每日 Token 预算在下方配置。',
  'settings.languageLabel': '界面语言',
  'settings.fallbackSwitchLabel': '允许回退至总管模型',
  'settings.passiveWarning': '另一个 DSH 进程持有主租约期间，设置处于只读状态。',
  'settings.sourcesTitle': '历史上下文数据源',
  'settings.sourcesHint': '数据源均以只读模式运行，默认保持本地处理。',
  'settings.sourcesScanNow': '立即扫描',
  'settings.sourcesScanning': '扫描中...',
  'settings.sourcesRefresh': '刷新状态',
  'settings.sourcesScanSummary': '已扫描 {count} 条活动。',
  'settings.sourceAvailable': '可用',
  'settings.sourceUnavailable': '不可用',
  'settings.sourceConfigLabel': '数据源配置（JSON）',
  'settings.sourcePathLabel': '路径 / 目录',
  'settings.sourceLastCount': '上次扫描：{count} 条',
  'settings.sourceExcludeLabel': '排除规则（每行一条）',
  'settings.sourceRootDir': '根目录路径',
  'settings.sourceGhPath': 'gh 可执行文件路径（可选）',
  'settings.sourceAllowRepos': '允许仓库（owner/repo，每行一个）',
  'settings.sourceDenyRepos': '排除仓库（owner/repo，每行一个）',
  'settings.sourceIncludeLocalUnpushed': '包含本地未推送提交',
  'settings.sourceFolderDirs': '监控目录（每行一个）',
  'settings.sourceFolderMaxDepth': '最大递归深度',
  'settings.enginesTitle': '外部执行引擎',
  'settings.enginesReprobe': '重新探测',
  'settings.enginesExternalSandbox': '外部沙箱',
  'settings.engineAvailable': '已就绪',
  'settings.engineUnavailable': '未检测到',
  'settings.engineVersion': '版本 {version}',
  'settings.enginePathPlaceholder': '可选：自定义可执行文件路径',
  'settings.proactiveTitle': '主动巡检与事件触发',
  'settings.proactiveEnabled': '开启主动巡检',
  'settings.proactiveInterval': '巡检周期（分钟）',
  'settings.proactiveIdleDebounce': '对话空闲防抖（秒）',
  'settings.proactiveBurstThreshold': '文件改动突发阈值',
  'settings.proactiveBurstWindow': '文件突发统计窗口（秒）',
  'settings.proactiveBurstDebounce': '文件突发防抖（秒）',
  'settings.proactiveCooldown': '主动唤醒冷却时间（分钟）',
  'settings.proactiveCooldownHint': '冷却时间仅作用于事件触发，不影响定时任务。',
  'settings.proactiveGreetOnFirstEnable': '首次开启时主动打招呼',
  'settings.proactiveWakeOnIdle': '对话空闲时允许唤醒',
  'settings.proactiveWakeOnBurst': '文件高频改动时允许唤醒',
  'settings.proactiveWatchedRoots': '监听目录（每行一个，留空则沿用白名单）',
  'settings.proactiveIgnorePatterns': '忽略规则（每行一个）',
  'settings.dailyRecapTime': '每日复盘时间（HH:MM）',
  'settings.redactionTitle': '隐私脱敏正则规则',
  'settings.redactionPlaceholder': '每行一条正则表达式',
  'settings.redactionHint': '每条正则不超过 200 字符，且禁止嵌套量词。',
  'settings.sinksTitle': '输出通道与连接',
  'settings.sinksEmpty': '暂未配置外部输出连接。',
  'settings.sinkNewTitle': '添加输出连接',
  'settings.sinkEditTitle': '编辑输出连接',
  'settings.sinkTypeLabel': '通道类型',
  'settings.sinkLabelField': '名称',
  'settings.sinkEnabled': '启用',
  'settings.sinkWebhookUrl': 'Webhook 地址',
  'settings.sinkWebhookHeader': '请求头名称',
  'settings.sinkExportDir': '导出目录',
  'settings.sinkExportDirHint': '请填写位于 $DSH_HOME 及敏感目录之外的绝对路径。',
  'settings.sinkSecretField': '签名密钥（可选）',
  'settings.sinkSecretConfigured': '已配置密钥',
  'settings.sinkSecretNotConfigured': '未配置密钥',
  'settings.sinkSecretKeepPlaceholder': '留空保持不变',
  'settings.sinkSecretClear': '清除密钥',
  'settings.sinkAddButton': '添加连接',
  'settings.sinkEditButton': '编辑',
  'settings.sinkSaveButton': '保存连接',
  'settings.sinkDeleteButton': '删除',
  'settings.sinkCredentialsUnavailable': '当前环境缺少安全凭据存储服务，无法保存密钥。',
  'settings.sinkEventWatcherOutput': '分身产出',
  'settings.sinkEventRecapWritten': '复盘写入',
  'settings.sinkEventTaskCompleted': '任务完成',
  'settings.sinkEventTaskFailed': '任务失败',
  'settings.sinkEventAttentionOpened': '待拍板提醒',
  'settings.budgetTitle': '每日 Token 预算看板',
  'settings.budgetAutonomous': '后台自主任务',
  'settings.budgetInteractive': '总管主对话',
  'settings.budgetWatcher': '分身：{id}',
  'settings.budgetMissingRuns': '缺失用量统计的运行次数',
  'settings.budgetSoftWarned': '今日已达预算软告警阈值。',
  'settings.budgetTripped': '今日预算已触发熔断 —— 后台自主执行已暂停。',
  'settings.budgetUnlimited': '无上限',
  'settings.budgetRefresh': '刷新',
  'settings.autonomousDailyTokenCap': '自主任务每日 Token 上限',
  'settings.watcherDailyTokenCap': '单个分身每日 Token 上限',
  'settings.autonomousMissingUsageRunCap': '缺失用量运行次数上限',
  'settings.globalRoutesTitle': '全局事件路由',
  'companion.title': '大肥鱼',
  'companion.statusListening': '在听，有事随时叫我',
  'companion.statusWatching': '正在帮你留意',
  'companion.nav.matters': '事项',
  'companion.nav.memory': '记忆',
  'companion.nav.settings': '设置',
  'companion.recoveryMessage': '刚才的对话连接有点波动，点一下就能接着聊。',
  'companion.recoveryAction': '重新连接对话',
  'companion.reconnecting': '正在重新连接...',
  'companion.recoveryFailed': '刚才没能重新连上，稍后再点一次试试。',
  'companion.loading': '正在准备对话...',
  'companion.welcomeGreetingNamed': '你好，{name}。',
  'companion.welcomeGreetingNeutral': '你好。',
  'companion.welcomeBody':
    '我是大肥鱼，以后就和你一起工作啦。你可以随时把事情交给我，也可以让我帮你留意那些忙起来容易忘记的事。要不要先认识一下你最近在做的事情？',
  'companion.welcomeExplore': '看看最近的工作',
  'companion.welcomeStartChat': '直接开始聊',
  'companion.consentTitle': '选择允许我查看的内容',
  'companion.consentHint': '所有来源默认都不勾选，你可以只打开想让我了解的本地工具记录。',
  'companion.consentSourceDsh': 'DSH 本地对话',
  'companion.consentSourceCodex': 'Codex 本地记录',
  'companion.consentSourceAgy': 'AGY 本地记录',
  'companion.consentSourceGithub': 'GitHub 动态',
  'companion.consentBgToggle': '平时帮我持续留意这些工具的新进展',
  'companion.consentBgNote': '仅在应用运行期间生效；退出或电脑休眠时暂停，重新打开后会自动补查。',
  'companion.consentConfirm': '确认并继续',
  'companion.consentSkip': '先不开启，直接聊',
  'companion.historyLoadMore': '查看更早的对话',
  'companion.historyLoading': '正在加载更早的对话...',
  'companion.historyToday': '今天',
  'companion.historyYesterday': '昨天',
  'companion.historyTwoDaysAgo': '前天',
  'companion.historyNoticeLabel': '顺便提醒',
  'companion.unreadBadge': '{count} 条新消息',
  'companion.cards.markDone': '已处理',
  'companion.cards.snooze': '稍后提醒',
  'companion.cards.dismiss': '忽略',
  'companion.cards.approveL2': '确认修改',
  'companion.cards.approveL3': '批准本次操作',
  'companion.cards.reject': '暂不执行',
  'companion.cards.kbAuthorize': '允许写入候选笔记',
  'companion.cards.kbStandalone': '继续独立保存',
  'companion.cards.kbRevoke': '撤回候选笔记',
  'companion.cards.cancelCommitment': '取消追踪',
  'companion.cards.pickWorkspace': '选择这个目录',
  'companion.drawers.close': '关闭',
  'companion.drawers.mattersTitle': '事项与答应你的事',
  'companion.drawers.mattersPromised': '答应你盯着的事',
  'companion.drawers.mattersActive': '正在推进 / 等待外部',
  'companion.drawers.mattersDone': '近期完成',
  'companion.drawers.mattersEmpty': '暂时还没有记录。随时可以在对话里告诉我需要帮你记着的事。',
  'companion.drawers.mattersLoading': '正在加载事项...',
  'companion.drawers.matterStateActive': '推进中',
  'companion.drawers.matterStateWaitingExternal': '等待外部',
  'companion.drawers.matterStateBlocked': '需要处理',
  'companion.drawers.matterStateSnoozed': '稍后提醒',
  'companion.drawers.matterStateDone': '已完成',
  'companion.drawers.matterStateDropped': '不再跟进',
  'companion.drawers.matterActionDone': '标记完成',
  'companion.drawers.matterActionSnooze': '暂停提醒',
  'companion.drawers.matterActionResume': '恢复推进',
  'companion.drawers.matterActionDrop': '不再跟进',
  'companion.drawers.matterWaitingOn': '等待：{who}',
  'companion.drawers.matterNextStep': '下一步：{step}',
  'companion.drawers.commitmentStateActive': '盯着中',
  'companion.drawers.commitmentStatePaused': '已暂停',
  'companion.drawers.commitmentStateFulfilled': '已完成',
  'companion.drawers.commitmentStateCancelled': '已取消',
  'companion.drawers.commitmentStateExpired': '已过期',
  'companion.drawers.commitmentActionPause': '暂停',
  'companion.drawers.commitmentActionResume': '继续',
  'companion.drawers.commitmentActionFulfill': '已完成',
  'companion.drawers.commitmentActionCancel': '取消',
  'companion.drawers.memoryTitle': '大肥鱼记住了什么',
  'companion.drawers.memoryPreferences': '你的偏好',
  'companion.drawers.memoryProjects': '项目与背景',
  'companion.drawers.memoryMatters': '正在跟的事',
  'companion.drawers.memoryPromises': '答应你的事',
  'companion.drawers.memoryRecent': '最近聊到哪',
  'companion.drawers.memoryEmpty': '还没有记下内容。',
  'companion.drawers.memoryLoading': '正在加载记忆...',
  'companion.drawers.memorySearchPlaceholder': '搜索记住的内容...',
  'companion.drawers.memoryFilterAll': '全部',
  'companion.drawers.memoryLayerUser': '关于你',
  'companion.drawers.memoryLayerProject': '项目',
  'companion.drawers.memoryLayerMatter': '正在跟的事',
  'companion.drawers.memoryLayerCommitment': '答应你的事',
  'companion.drawers.memoryLayerEpisodic': '近期经历',
  'companion.drawers.memorySourceChat': '对话',
  'companion.drawers.memorySourceUserEdit': '你修改',
  'companion.drawers.memorySourceDsh': 'DSH',
  'companion.drawers.memorySourceCodex': 'Codex',
  'companion.drawers.memorySourceAgy': 'AGY',
  'companion.drawers.memorySourceGithub': 'GitHub',
  'companion.drawers.memorySourceKb': '知识库',
  'companion.drawers.memorySourceMigration': '旧版迁移',
  'companion.drawers.memoryActionEdit': '修改',
  'companion.drawers.memoryActionForget': '忘记',
  'companion.drawers.memoryActionSave': '保存',
  'companion.drawers.memoryActionCancel': '取消',
  'companion.drawers.memoryKbTitle': '可选外部知识库',
  'companion.drawers.memoryKbStandalone': '未连接外部知识库，当前独立保存。',
  'companion.drawers.memoryKbConnected': '已连接（仅只读查阅）。',
  'companion.drawers.memoryKbCandidates': '已连接（经确认后可写入候选笔记）。',
  'companion.drawers.settingsTitle': '大肥鱼设置',
  'companion.drawers.displayNameLabel': '希望我怎么称呼你？',
  'companion.drawers.displayNamePlaceholder': '可选昵称',
  'companion.drawers.sourcesTitle': '允许查看的工具记录',
  'companion.drawers.bgWatchTitle': '后台持续留意',
  'companion.drawers.catchupIncomplete':
    '上次补查还没全部完成（待查 {pending} 项，失败 {failed} 项），下次打开会继续。',
  'companion.drawers.kbSectionTitle': '可选外部知识库',
  'companion.drawers.kbEnableToggle': '启用本地 Markdown 知识库',
  'companion.drawers.kbVaultDirLabel': '知识库目录路径',
  'companion.drawers.kbVaultDirPlaceholder': '输入本地 Markdown 知识库目录',
  'companion.drawers.kbModeLabel': '访问模式',
  'companion.drawers.kbModeReadonly': '仅只读查阅',
  'companion.drawers.kbModeCandidates': '允许经确认后写入候选笔记',
  'companion.drawers.kbWriteAuthToggle': '授权将候选笔记写入 candidates/ 目录',
  'companion.drawers.kbSaveButton': '保存知识库设置',
  'companion.drawers.kbSyncHistoryTitle': '候选笔记记录',
  'companion.drawers.kbSyncEmpty': '还没有写入过候选笔记。',
  'companion.drawers.kbSyncWritten': '已写入',
  'companion.drawers.kbSyncRevoked': '已撤回',
  'companion.drawers.kbActionRevoke': '撤回',
  'companion.drawers.saveButton': '保存',
  'companion.drawers.saving': '保存中...',
  'companion.drawers.saved': '已保存',
  'companion.drawers.advancedTitle': '高级与旧版数据兼容',
  'companion.drawers.legacyWorkspaceShow': '在侧边栏显示旧版工作区',
  'companion.drawers.legacyWorkspaceHide': '在侧边栏隐藏旧版工作区',
  'companion.drawers.legacyWorkspaceArchive': '隐藏并标记旧版工作区已归档（保留本地文件）',
  'companion.drawers.legacyWorkspaceArchived': '已隐藏并标记归档（本地文件已保留）',
  'companion.drawers.switchToLegacy': '切换到旧版任务工作台',
  'companion.drawers.switchToCompanion': '切换回伴侣对话',
  'companion.drawers.modeHint': '切换模式不会删除任何已有对话和记录。',
  'companion.panel.tabs.activity': '动态',
  'companion.panel.tabs.memory': '记忆',
  'companion.panel.tabs.custom': '自定义',
  'companion.panel.toggleOpen': '展开伴侣面板',
  'companion.panel.toggleClose': '收起伴侣面板',
  'companion.panel.closeDrawer': '关闭面板',
  'companion.panel.resizerLabel': '调整面板宽度',
  'companion.panel.moreMenu': '更多操作',
  'companion.panel.placeholderActivity': '跟进事项与近期动态会显示在这里。',
  'companion.panel.placeholderMemory': '大肥鱼记住的偏好与项目背景会显示在这里。',
  'companion.panel.placeholderCustom': '回复风格、免打扰时段与主动提醒偏好会显示在这里。',
  'companion.menu.checkNow': '立即检查一次',
  'companion.menu.checkingNow': '正在检查...',
  'companion.menu.pauseBgWatch': '暂停后台留意',
  'companion.menu.resumeBgWatch': '恢复后台留意',
  'companion.menu.showTechDetails': '显示执行过程与用量',
  'companion.menu.hideTechDetails': '隐藏执行过程与用量',
  'companion.menu.organizeMemory': '整理记忆',
  'companion.menu.switchLegacyView': '切换兼容视图 (M2)',
  'companion.avatarStatus.working': '正在查看工作进展...',
  'companion.avatarStatus.unread': '刚发现 {count} 条新动态',
  'companion.avatarStatus.watching': '正在安静留意',
  'companion.avatarStatus.quiet': '免打扰中 · 仅静默记录',
  'companion.avatarStatus.idle': '随时可以聊',
  'companion.avatarStatus.readonly': '只读模式（另一窗口接管中）',
  'companion.activity.followUpsTitle': '正在跟进',
  'companion.activity.followUpsEmpty':
    '还没有在跟进的事。随时可以在对话里告诉我需要帮你留意什么。',
  'companion.activity.standaloneMattersTitle': '其他待跟进事项',
  'companion.activity.globalCheckTitle': '全局后台查看',
  'companion.activity.timelineTitle': '近期动态',
  'companion.activity.timelineEmpty': '暂时还没有动态记录。',
  'companion.activity.dayToday': '今天',
  'companion.activity.dayYesterday': '昨天',
  'companion.activity.dayEarlier': '更早',
  'companion.activity.quietAggregateToday': '今天已例行查看 {count} 次，均无异常',
  'companion.activity.quietAggregateYesterday': '昨天已例行查看 {count} 次，均无异常',
  'companion.activity.quietAggregateEarlier': '已例行查看 {count} 次，均无异常',
  'companion.activity.statusActive': '跟进中',
  'companion.activity.statusPaused': '已暂停',
  'companion.activity.statusWaitingExternal': '等待外部',
  'companion.activity.statusBlocked': '需处理',
  'companion.activity.statusSnoozed': '稍后提醒',
  'companion.activity.intervalMinutes': '每 {minutes} 分钟',
  'companion.activity.intervalHours': '每 {hours} 小时',
  'companion.activity.intervalHourly': '每小时',
  'companion.activity.intervalDaily': '每天',
  'companion.activity.fieldScope': '查看范围',
  'companion.activity.fieldCondition': '提醒条件',
  'companion.activity.fieldLastCheck': '上次实际检查',
  'companion.activity.fieldNextCheck': '下次预计检查',
  'companion.activity.fieldSilentReason': '未发送提醒原因',
  'companion.activity.fieldNotifiedToday': '今日已提醒',
  'companion.activity.neverChecked': '尚未检查',
  'companion.activity.quietHoursNote': '处于免打扰时段，仅静默记录',
  'companion.activity.techDetailsSummary': '查看技术详情',
  'companion.activity.techDuration': '耗时',
  'companion.activity.techThinkCalled': '是否调用模型',
  'companion.activity.techTokensUsed': '消耗用量',
  'companion.activity.techGateCode': '拦截代码',
  'companion.activity.yes': '是',
  'companion.activity.no': '否',
  'companion.activity.policyToggle': '调整提醒设置',
  'companion.activity.policyIntervalLabel': '检查频率',
  'companion.activity.policyContactLabel': '提醒优先级',
  'companion.activity.policyContactInherit': '跟随全局设置',
  'companion.activity.policyContactPriority': '优先提醒',
  'companion.activity.policyBypassQuiet': '免打扰时段也提醒',
  'companion.activity.policySave': '保存设置',
  'companion.activity.policySaving': '保存中...',
  'companion.activity.policySaved': '已保存',
  'companion.activity.actionPause': '暂停',
  'companion.activity.actionResume': '恢复',
  'companion.activity.actionCheckNow': '立即检查',
  'companion.activity.actionChecking': '检查中...',
  'companion.activity.actionEnd': '结束跟进',
  'companion.activity.actionError': '刚才没能完成操作，请稍后再试。',
  'companion.activity.undoEnded': '已结束跟进「{title}」',
  'companion.activity.undoAction': '撤销',
  'companion.activity.expandDetails': '展开详情',
  'companion.activity.collapseDetails': '收起详情',
  'companion.activity.silent.no_new_signals': '未发现新异常',
  'companion.activity.silent.quiet_hours': '免打扰时段内，仅静默记录',
  'companion.activity.silent.cooldown': '同类提醒冷却中',
  'companion.activity.silent.daily_message_cap': '已达今日提醒上限',
  'companion.activity.silent.below_contact_threshold': '本次变化较轻，暂不打扰',
  'companion.activity.silent.false_alarm_verified': '核实后无需打扰',
  'companion.activity.silent.budget_capped': '已达今日额度',
  'companion.activity.silent.passive_lease': '只读模式',
  'companion.memory.searchPlaceholder': '搜索记住的内容...',
  'companion.memory.organizeButton': '整理历史记忆',
  'companion.memory.loading': '正在加载记忆...',
  'companion.memory.emptyAll': '还没有记下内容。',
  'companion.memory.emptySearch': '没有找到匹配的记忆。',
  'companion.memory.sectionAboutYou': '关于你',
  'companion.memory.sectionPreferences': '你的偏好',
  'companion.memory.sectionProjects': '你的项目',
  'companion.memory.sectionRecent': '最近的经历',
  'companion.memory.lockedBadge': '已锁定',
  'companion.memory.actionSource': '查看来源',
  'companion.memory.actionEdit': '纠正',
  'companion.memory.actionForget': '忘记',
  'companion.memory.actionSave': '保存',
  'companion.memory.actionCancel': '取消',
  'companion.memory.actionError': '刚才没能完成操作，请稍后再试。',
  'companion.memory.sourceLabel': '来源',
  'companion.memory.sourceTime': '记录时间',
  'companion.memory.sourceMethod': '整理方式',
  'companion.memory.sourceFromChat': '来自这段对话',
  'companion.memory.sourceFromAgy': '来自 Antigravity 会话',
  'companion.memory.sourceFromCodex': '来自 Codex 会话',
  'companion.memory.sourceFromDsh': '来自 DSH 会话',
  'companion.memory.sourceFromGithub': '来自 GitHub 动态',
  'companion.memory.sourceFromKb': '来自外部知识库',
  'companion.memory.sourceFromUser': '来自本人确认',
  'companion.memory.sourceFromLocal': '来自本地记录',
  'companion.memory.methodInline': '对话记住',
  'companion.memory.methodAuto': '自动整理',
  'companion.memory.methodDeep': '深度整理',
  'companion.memory.methodUserConfirmed': '本人确认',
  'companion.memory.sourceDetailsSummary': '查看原始引用与技术详情',
  'companion.memory.sourceRefLabel': '原始引用',
  'companion.memory.sourceExcerptLabel': '摘录',
  'companion.memory.sourceMethodCodeLabel': '处理标记',
  'companion.memory.remediationNotice': '已自动清理 {cleaned} 条旧记忆，归档 {archived} 条。',
  'companion.memory.remediationDismiss': '知道了',
  'companion.memory.distillTitle': '整理历史记忆',
  'companion.memory.distillClose': '关闭',
  'companion.memory.distillScopeLabel': '整理范围',
  'companion.memory.distillScopeDirty': '仅待整理记录',
  'companion.memory.distillScopeAll': '全部有效记录',
  'companion.memory.distillUseModelLabel': '使用智能提炼优化表述',
  'companion.memory.distillUseModelDisabledHint': '需先在「自定义」中开启智能记忆提炼。',
  'companion.memory.distillLoading': '正在生成预览...',
  'companion.memory.distillRuleCleanCount': '可免费清理 {count} 条',
  'companion.memory.distillModelCandidateCount': '待深度优化 {count} 条',
  'companion.memory.distillSkippedSummary': '已跳过：已锁定 {locked} 条 · 已忘记 {tombstone} 条 · 未变化 {unchanged} 条',
  'companion.memory.distillPreviewEmpty': '目前记忆已经很整洁，没有需要整理的记录。',
  'companion.memory.distillDiffClean': '清理',
  'companion.memory.distillDiffArchive': '归档',
  'companion.memory.distillDiffPolish': '优化',
  'companion.memory.distillDetailsSummary': '查看预计用量与备注',
  'companion.memory.distillEstimatedMax': '预计最多消耗 {tokens} 用量',
  'companion.memory.distillFallbackLabel': '回退说明',
  'companion.memory.distillConfirmApply': '确认整理',
  'companion.memory.distillApplying': '正在整理...',
  'companion.memory.distillAppliedSummary': '已完成整理，共处理 {count} 条记忆。',
  'companion.memory.distillUndoButton': '撤销本次整理',
  'companion.memory.distillUndoing': '正在撤销...',
  'companion.memory.distillUndoSuccess': '已撤销本次整理，恢复 {restored} 条记录。',
  'companion.memory.distillUndoWithConflicts': '已恢复 {restored} 条记录；跳过 {skipped} 条冲突项：{details}。',
  'companion.memory.conflictUserEdited': '手动修改过',
  'companion.memory.conflictUserLocked': '已锁定',
  'companion.memory.conflictForgotten': '已忘记',
  'companion.memory.conflictModifiedAfter': '整理后已更新',
  'companion.custom.displayNameLabel': '如何称呼你',
  'companion.custom.displayNamePlaceholder': '可选昵称',
  'companion.custom.replyStyleLabel': '性格与回复风格',
  'companion.custom.styleWarmConcise': '温暖简练',
  'companion.custom.styleDirectCalm': '冷静直接',
  'companion.custom.styleLively': '活泼陪伴',
  'companion.custom.styleNotePlaceholder': '可选：补充语气或表达偏好...',
  'companion.custom.intervalLabel': '后台检查频率',
  'companion.custom.interval15': '15 分钟',
  'companion.custom.interval30': '30 分钟',
  'companion.custom.interval60': '1 小时',
  'companion.custom.intervalCustom': '自定义',
  'companion.custom.intervalMinutesUnit': '分钟（5–1440）',
  'companion.custom.contactLevelLabel': '主动联系程度',
  'companion.custom.contactQuiet': '安静',
  'companion.custom.contactBalanced': '适中',
  'companion.custom.contactActive': '积极',
  'companion.custom.dailyCapLabel': '每日主动消息上限',
  'companion.custom.capDecrease': '减少每日上限',
  'companion.custom.capIncrease': '增加每日上限',
  'companion.custom.quietHoursLabel': '免打扰时段',
  'companion.custom.quietHoursToggle': '免打扰时段内暂停主动提醒',
  'companion.custom.quietHoursStart': '开始',
  'companion.custom.quietHoursEnd': '结束',
  'companion.custom.quietHoursHint': '免打扰期间仍会安静记录，不会弹消息打扰你。',
  'companion.custom.quietHoursInvalid': '请输入有效的 24 小时时间（HH:MM）。',
  'companion.custom.sourcesLabel': '数据来源授权',
  'companion.custom.bgWatchToggle': '后台持续留意已授权的数据来源',
  'companion.custom.sourceDsh': 'DSH 本地对话',
  'companion.custom.sourceCodex': 'Codex 本地记录',
  'companion.custom.sourceAgy': 'AGY 本地记录',
  'companion.custom.sourceGithub': 'GitHub 动态',
  'companion.custom.catchupIncomplete': '上次补查还没全部完成（待查 {pending} 项，失败 {failed} 项），下次打开会继续。',
  'companion.custom.kbLabel': '外部知识库',
  'companion.custom.kbEnableToggle': '启用本地 Markdown 知识库',
  'companion.custom.kbVaultDirLabel': '知识库目录路径',
  'companion.custom.kbVaultDirPlaceholder': '输入本地 Markdown 知识库目录',
  'companion.custom.kbVaultDirHint': '离开输入框后自动保存。',
  'companion.custom.kbModeLabel': '访问模式',
  'companion.custom.kbModeReadonly': '仅只读查阅',
  'companion.custom.kbModeCandidates': '允许经确认后写入候选笔记',
  'companion.custom.kbWriteAuthToggle': '授权将候选笔记写入 candidates/ 目录',
  'companion.custom.kbSyncHistoryTitle': '候选笔记记录',
  'companion.custom.kbSyncEmpty': '还没有写入过候选笔记。',
  'companion.custom.kbSyncWritten': '已写入',
  'companion.custom.kbSyncRevoked': '已撤回',
  'companion.custom.kbActionRevoke': '撤回',
  'companion.custom.distillLabel': '智能记忆提炼',
  'companion.custom.distillEnableToggle': '允许在整理记忆时深度润色表述',
  'companion.custom.distillHint': '默认关闭。基础规则清理始终免费，且仅在你发起时执行。',
  'companion.custom.distillDailyCapLabel': '每日额度上限',
  'companion.custom.savedBadge': '已保存',
  'companion.custom.saveFailed': '没能保存这项修改，已恢复为原来的设置。',
  'companion.custom.advancedSummary': '高级设置',
  'companion.custom.showTechDetailsToggle': '显示执行过程与用量',
  'companion.custom.budgetHeading': '今日用量明细',
  'companion.custom.budgetProactive': '主动查看',
  'companion.custom.budgetDistill': '记忆整理',
  'companion.custom.budgetTokensUnit': '用量',
  'companion.custom.legacyWorkspaceLabel': '遗留工作区可见性',
  'companion.custom.legacyWorkspaceShow': '在侧边栏显示旧版工作区',
  'companion.custom.legacyWorkspaceHide': '在侧边栏隐藏旧版工作区',
  'companion.custom.legacyWorkspaceArchive': '隐藏并标记旧版工作区已归档（保留本地文件）',
  'companion.custom.legacyWorkspaceArchived': '已隐藏并标记归档（本地文件已保留）',
  'companion.custom.switchLegacyView': '切换兼容视图 (M2)',
  'companion.custom.modeHint': '切换模式不会删除任何已有对话和记录。',
  'common.save': '保存',
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.refresh': '刷新',
  'common.loading': '加载中...',
  'common.errorPrefix': '错误：',
}

export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string

export interface LocaleLike {
  current?: string
  language?: string
  t?: (key: string, vars?: Record<string, unknown>) => string
  bind?: (ns: string) => (key: string, vars?: Record<string, unknown>) => string
  getSnapshot?: () => { active?: string; revision?: number }
  subscribe?: (listener: () => void) => () => void
  register?: (
    ns: string,
    dicts: Record<string, Record<string, string>>,
  ) => (() => void) | void
}

function interpolateVars(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  )
}

function detectLanguage(locale?: LocaleLike, settingsLang?: 'zh' | 'en'): 'zh' | 'en' {
  const snapshotActive =
    typeof locale?.getSnapshot === 'function' ? locale.getSnapshot()?.active : undefined
  const raw =
    snapshotActive ??
    locale?.current ??
    locale?.language ??
    settingsLang ??
    (typeof document !== 'undefined' ? document.documentElement?.lang : undefined) ??
    (typeof navigator !== 'undefined' ? navigator.language : undefined) ??
    'en'
  return raw.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function createTranslator(
  locale: LocaleLike | undefined,
  getSettingsLang?: () => 'zh' | 'en' | undefined,
): TranslateFn {
  const boundNs = (() => {
    if (typeof locale?.bind !== 'function') return undefined
    try {
      return locale.bind('dafeiyu') ?? locale.bind('dsh-dafeiyu')
    } catch {
      return undefined
    }
  })()

  return (key, vars) => {
    if (boundNs) {
      const val = boundNs(key, vars)
      if (typeof val === 'string' && val.length > 0 && val !== key && val !== `dafeiyu.${key}`) {
        return interpolateVars(val, vars)
      }
    }
    if (typeof locale?.t === 'function') {
      const direct = locale.t(key, vars)
      if (
        typeof direct === 'string' &&
        direct.length > 0 &&
        direct !== key &&
        direct !== `dafeiyu.${key}`
      ) {
        return interpolateVars(direct, vars)
      }
    }
    const lang = detectLanguage(locale, getSettingsLang?.())
    const table = lang === 'zh' ? FALLBACK_ZH : FALLBACK_EN
    const template = table[key] ?? FALLBACK_EN[key] ?? key
    return interpolateVars(template, vars)
  }
}

export interface DafeiyuStoreSnapshot {
  bootstrap: BootstrapState | null
  loading: boolean
  error: string | null
  activeSessionId: string | null
  companionState: CompanionPublicState | null
  companionUnavailable: boolean
  companionHistory: CompanionHistoryMessage[]
  companionHistoryHasMore: boolean
  companionHistoryCursor: CompanionHistoryCursor | null
  companionHistoryExpanded: boolean
  companionHistoryLoading: boolean
  companionCards: CompanionClientCard[]
  activeDrawer: CompanionDrawerId | null
  activityView: ActivityViewPayload | null
  checkingInFlight: boolean
  panelOpen: boolean
  panelOpenSignalSeq: number
  memoriesRefreshSeq: number
  panelWidthPx: number
  activePanelTab: CompanionPanelTab
  focusedCommitmentId: string | null
  revision: number
}

export interface RefreshOptions {
  signal?: AbortSignal
  force?: boolean
}

export interface DafeiyuClientStore {
  readonly api: DafeiyuApiClient
  readonly t: TranslateFn
  getSnapshot(): DafeiyuStoreSnapshot
  getEffectiveMode(): CompanionMode
  subscribe(listener: () => void): () => void
  refresh(signalOrOptions?: AbortSignal | RefreshOptions): Promise<BootstrapState | null>
  applyBootstrap(next: BootstrapState): void
  refreshCompanionState(signal?: AbortSignal): Promise<CompanionPublicState | null>
  applyCompanionState(next: CompanionPublicState): void
  loadCompanionHistory(opts?: {
    reset?: boolean
    expand?: boolean
    limit?: number
  }): Promise<CompanionUnifiedHistoryResult | null>
  setCompanionHistoryExpanded(expanded: boolean): void
  markCompanionRead(): Promise<void>
  updateCompanionConsent(payload: CompanionConsentPayload): Promise<CompanionPublicState | null>
  patchCompanionPreferences(patch: CompanionPreferencesPatch): Promise<CompanionPublicState | null>
  refreshCompanionActivityView(signal?: AbortSignal): Promise<ActivityViewPayload | null>
  triggerCompanionCheckNow(commitmentId?: string): Promise<ManualCheckResult | null>
  patchCompanionCommitment(
    id: string,
    patch: {
      state?: CommitmentState
      reminderPolicy?: CommitmentReminderPolicy
      cascadeLinkedMatter?: boolean
    },
  ): Promise<{
    ok: boolean
    commitment: CompanionCommitmentItem
    cascadedMatterId?: string
    cascadedMatterIds?: string[]
  } | null>
  distillCompanionMemories(req: DistillMemoriesRequest): Promise<DistillMemoriesResult | null>
  undoCompanionMemoryDistill(batchId: string): Promise<UndoDistillResult | null>
  setCompanionMode(mode: CompanionMode): Promise<CompanionPublicState | null>
  updateLegacyWorkspace(payload: CompanionLegacyWorkspacePayload): Promise<void>
  recoverCompanionSession(): Promise<boolean>
  refreshCompanionCards(signal?: AbortSignal): Promise<CompanionClientCard[]>
  actOnCompanionCard(
    cardId: string,
    payload: CompanionCardActPayload,
  ): Promise<CompanionCardActResponse | null>
  setCompanionCards(cards: CompanionClientCard[]): void
  setActiveDrawer(drawer: CompanionDrawerId | null): void
  setPanelOpen(open: boolean): void
  notifyMemoriesDirty(): void
  setPanelWidth(px: number): void
  setActivePanelTab(tab: CompanionPanelTab, focusCommitmentId?: string | null): void
  setActiveSessionId(sessionId: string | null): void
  openStewardSession(sessionId: string): void
  dispose(): void
}

function parseRefreshArg(
  signalOrOptions?: AbortSignal | RefreshOptions,
): { signal?: AbortSignal; force: boolean } {
  if (!signalOrOptions) return { force: false }
  if (typeof (signalOrOptions as AbortSignal).aborted === 'boolean') {
    return { signal: signalOrOptions as AbortSignal, force: false }
  }
  const opts = signalOrOptions as RefreshOptions
  return { signal: opts.signal, force: Boolean(opts.force) }
}

function awaitWithCallerSignal(
  promise: Promise<BootstrapState | null>,
  signal?: AbortSignal,
): Promise<BootstrapState | null> {
  if (!signal) return promise
  if (signal.aborted) return Promise.resolve(null)
  return new Promise<BootstrapState | null>((resolve) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      signal.removeEventListener?.('abort', onAbort)
      resolve(null)
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        if (settled) return
        settled = true
        signal.removeEventListener?.('abort', onAbort)
        resolve(val)
      },
      () => {
        if (settled) return
        settled = true
        signal.removeEventListener?.('abort', onAbort)
        resolve(null)
      },
    )
  })
}

interface PersistedPanelUiPrefs {
  panelOpen: boolean
  panelWidthPx: number
  activeTab: CompanionPanelTab
}

function clampStoredPanelWidth(px: number): number {
  if (!Number.isFinite(px)) return M3_DEFAULTS.panelWidthDefault
  return Math.round(Math.min(M3_DEFAULTS.panelWidthMax, Math.max(M3_DEFAULTS.panelWidthMin, px)))
}

function isCompanionPanelTab(raw: unknown): raw is CompanionPanelTab {
  return raw === 'activity' || raw === 'memory' || raw === 'custom'
}

function loadPersistedPanelUi(): { hasSaved: boolean; prefs: PersistedPanelUiPrefs } {
  const defaults: PersistedPanelUiPrefs = {
    panelOpen: true,
    panelWidthPx: M3_DEFAULTS.panelWidthDefault,
    activeTab: 'activity',
  }
  if (typeof localStorage === 'undefined') {
    return { hasSaved: false, prefs: defaults }
  }
  try {
    const raw = localStorage.getItem(PANEL_UI_STORAGE_KEY)
    if (!raw) return { hasSaved: false, prefs: defaults }
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') {
      return { hasSaved: false, prefs: defaults }
    }
    return {
      hasSaved: true,
      prefs: {
        panelOpen: typeof parsed.panelOpen === 'boolean' ? parsed.panelOpen : defaults.panelOpen,
        panelWidthPx:
          typeof parsed.panelWidthPx === 'number'
            ? clampStoredPanelWidth(parsed.panelWidthPx)
            : defaults.panelWidthPx,
        activeTab: isCompanionPanelTab(parsed.activeTab) ? parsed.activeTab : defaults.activeTab,
      },
    }
  } catch {
    return { hasSaved: false, prefs: defaults }
  }
}

function savePersistedPanelUi(prefs: PersistedPanelUiPrefs): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PANEL_UI_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota or private-browsing failures
  }
}

export function createDafeiyuClientStore(opts: {
  api: DafeiyuApiClient
  locale?: LocaleLike
  openSession?: (sessionId: string) => void
  initialSessionId?: string | null
}): DafeiyuClientStore {
  const loadedPanelUi = loadPersistedPanelUi()
  let hasLocalPanelUiOverride = loadedPanelUi.hasSaved
  let snapshot: DafeiyuStoreSnapshot = {
    bootstrap: null,
    loading: true,
    error: null,
    activeSessionId: opts.initialSessionId ?? null,
    companionState: null,
    companionUnavailable: false,
    companionHistory: [],
    companionHistoryHasMore: false,
    companionHistoryCursor: null,
    companionHistoryExpanded: false,
    companionHistoryLoading: false,
    companionCards: [],
    activeDrawer: null,
    activityView: null,
    checkingInFlight: false,
    panelOpen: loadedPanelUi.prefs.panelOpen,
    panelOpenSignalSeq: 0,
    memoriesRefreshSeq: 0,
    panelWidthPx: loadedPanelUi.prefs.panelWidthPx,
    activePanelTab: loadedPanelUi.prefs.activeTab,
    focusedCommitmentId: null,
    revision: 0,
  }

  const listeners = new Set<() => void>()
  let disposed = false
  let refreshGeneration = 0
  let companionGeneration = 0
  let historyGeneration = 0
  let historyLoadedForSegmentId: string | null = null
  let markReadInFlight: Promise<void> | null = null
  let inFlightRefresh: { gen: number; promise: Promise<BootstrapState | null> } | null = null
  let inFlightCompanionRefresh: { gen: number; promise: Promise<CompanionPublicState | null> } | null = null
  let inFlightCardsRefresh: Promise<CompanionClientCard[]> | null = null
  let inFlightActivityViewRefresh: Promise<ActivityViewPayload | null> | null = null
  let inFlightCheckNow: Promise<ManualCheckResult | null> | null = null
  let prefPatchSeq = 0
  let pendingUiPrefsPatch: Partial<CompanionUiPrefs> = {}
  let uiPrefsSyncTimer: ReturnType<typeof globalThis.setTimeout> | null = null
  const UI_PREFS_DEBOUNCE_MS = 300
  const activeFetchControllers = new Set<AbortController>()

  const t = createTranslator(opts.locale, () => snapshot.bootstrap?.settings?.language)
  let localeUnsub: (() => void) | null = null
  if (typeof opts.locale?.subscribe === 'function') {
    try {
      const unsub = opts.locale.subscribe(() => {
        if (!disposed) {
          update({})
        }
      })
      if (typeof unsub === 'function') {
        localeUnsub = unsub
      }
    } catch {
      // Ignore optional locale subscription errors
    }
  }

  function emit(): void {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {
        // Subscriber errors must not break store updates
      }
    }
  }

  function update(patch: Partial<DafeiyuStoreSnapshot>): void {
    snapshot = {
      ...snapshot,
      ...patch,
      revision: snapshot.revision + 1,
    }
    emit()
  }

  function getEffectiveMode(): CompanionMode {
    if (snapshot.companionState) return snapshot.companionState.mode
    if (snapshot.companionUnavailable) return 'legacy_m2'
    return 'companion'
  }

  function toHistoryCursor(res: CompanionUnifiedHistoryResult): CompanionHistoryCursor | null {
    if (!res.hasMore || res.nextBeforeSegmentSeq === undefined) return null
    return {
      beforeSegmentSeq: res.nextBeforeSegmentSeq,
      ...(res.nextBeforeSeq !== undefined ? { beforeSeq: res.nextBeforeSeq } : {}),
    }
  }

  function mergeHistoryChronological(
    older: CompanionHistoryMessage[],
    existing: CompanionHistoryMessage[],
  ): CompanionHistoryMessage[] {
    const byId = new Map<string, CompanionHistoryMessage>()
    for (const msg of older) byId.set(msg.id, msg)
    for (const msg of existing) byId.set(msg.id, msg)
    return Array.from(byId.values()).sort((a, b) => a.segmentSeq - b.segmentSeq || a.seq - b.seq)
  }

  async function loadCompanionHistoryInternal(loadOpts?: {
    reset?: boolean
    expand?: boolean
    limit?: number
  }): Promise<CompanionUnifiedHistoryResult | null> {
    if (disposed || typeof opts.api.getCompanionHistory !== 'function') return null
    const reset = Boolean(loadOpts?.reset)
    const cursor = reset ? null : snapshot.companionHistoryCursor
    if (!reset && snapshot.companionHistoryLoading) return null
    if (!reset && !cursor && snapshot.companionHistory.length > 0 && !snapshot.companionHistoryHasMore) {
      return null
    }

    const gen = ++historyGeneration
    update({
      companionHistoryLoading: true,
      ...(loadOpts?.expand ? { companionHistoryExpanded: true } : {}),
    })

    try {
      const res = await opts.api.getCompanionHistory({
        ...(cursor ? { beforeSegmentSeq: cursor.beforeSegmentSeq } : {}),
        ...(cursor && cursor.beforeSeq !== undefined ? { beforeSeq: cursor.beforeSeq } : {}),
        limit: loadOpts?.limit ?? 20,
      })
      if (disposed || gen !== historyGeneration) return null
      const incoming = Array.isArray(res?.messages) ? res.messages : []
      const nextMessages = reset
        ? incoming
        : mergeHistoryChronological(incoming, snapshot.companionHistory)
      update({
        companionHistory: nextMessages,
        companionHistoryHasMore: Boolean(res?.hasMore),
        companionHistoryCursor: toHistoryCursor(res),
        companionHistoryLoading: false,
        ...(loadOpts?.expand ? { companionHistoryExpanded: true } : {}),
      })
      return res
    } catch {
      if (disposed || gen !== historyGeneration) return null
      update({ companionHistoryLoading: false })
      return null
    }
  }

  function maybeLoadInitialHistory(next: CompanionPublicState): void {
    if (next.mode !== 'companion') return
    const segKey = next.activeSegmentId ?? '__none__'
    const shouldFetch =
      next.segmentsCount > 1 || (snapshot.bootstrap?.segments?.length ?? 0) > 0
    if (!shouldFetch) return
    if (historyLoadedForSegmentId === segKey) return
    historyLoadedForSegmentId = segKey
    void loadCompanionHistoryInternal({ reset: true, limit: 20 })
  }

  function refreshCompanionCardsInternal(signal?: AbortSignal): Promise<CompanionClientCard[]> {
    if (disposed || typeof opts.api.listCompanionCards !== 'function') {
      return Promise.resolve(snapshot.companionCards)
    }
    if (inFlightCardsRefresh) {
      return inFlightCardsRefresh
    }
    const activeSegId = snapshot.companionState?.activeSegmentId ?? undefined
    const op = (async (): Promise<CompanionClientCard[]> => {
      try {
        const res = await opts.api.listCompanionCards(
          {
            ...(activeSegId ? { sessionId: activeSegId } : {}),
            status: 'open',
          },
          signal,
        )
        if (disposed) return snapshot.companionCards
        if (Array.isArray(res?.cards)) {
          update({ companionCards: res.cards })
          return res.cards
        }
        return snapshot.companionCards
      } catch {
        return snapshot.companionCards
      }
    })()
    inFlightCardsRefresh = op
    void op.finally(() => {
      if (inFlightCardsRefresh === op) {
        inFlightCardsRefresh = null
      }
    })
    return op
  }

  function refreshCompanionActivityViewInternal(
    signal?: AbortSignal,
  ): Promise<ActivityViewPayload | null> {
    if (disposed || typeof opts.api.getCompanionActivityView !== 'function') {
      return Promise.resolve(snapshot.activityView)
    }
    if (inFlightActivityViewRefresh) {
      return inFlightActivityViewRefresh
    }
    const op = (async (): Promise<ActivityViewPayload | null> => {
      try {
        const view = await opts.api.getCompanionActivityView(signal)
        if (disposed) return snapshot.activityView
        if (view && typeof view === 'object' && Array.isArray((view as ActivityViewPayload).followUps)) {
          update({ activityView: view })
          return view
        }
        return snapshot.activityView
      } catch {
        return snapshot.activityView
      }
    })()
    inFlightActivityViewRefresh = op
    void op.finally(() => {
      if (inFlightActivityViewRefresh === op) {
        inFlightActivityViewRefresh = null
      }
    })
    return op
  }

  function isPassiveLease(): boolean {
    return Boolean(snapshot.bootstrap?.lease && !snapshot.bootstrap.lease.isOwner)
  }

  function scheduleUiPrefsSync(patch: Partial<CompanionUiPrefs>): void {
    if (disposed || isPassiveLease() || typeof opts.api.patchCompanionPreferences !== 'function') {
      return
    }
    pendingUiPrefsPatch = { ...pendingUiPrefsPatch, ...patch }
    if (uiPrefsSyncTimer !== null) {
      globalThis.clearTimeout(uiPrefsSyncTimer)
    }
    uiPrefsSyncTimer = globalThis.setTimeout(() => {
      uiPrefsSyncTimer = null
      if (disposed) return
      if (isPassiveLease()) {
        pendingUiPrefsPatch = {}
        return
      }
      const payload = pendingUiPrefsPatch
      pendingUiPrefsPatch = {}
      if (Object.keys(payload).length === 0) return
      void opts.api
        .patchCompanionPreferences({ uiPrefs: payload })
        .then((res) => {
          if (disposed) return
          if (isValidCompanionPublicState(res?.state)) {
            companionGeneration += 1
            inFlightCompanionRefresh = null
            update({ companionState: res.state, companionUnavailable: false })
          }
        })
        .catch(() => {
          // Best-effort server preference sync; localStorage remains authoritative locally
        })
    }, UI_PREFS_DEBOUNCE_MS)
  }

  function persistPanelUi(): void {
    hasLocalPanelUiOverride = true
    savePersistedPanelUi({
      panelOpen: snapshot.panelOpen,
      panelWidthPx: snapshot.panelWidthPx,
      activeTab: snapshot.activePanelTab,
    })
  }

  function commitCompanionState(next: CompanionPublicState): void {
    const patch: Partial<DafeiyuStoreSnapshot> = {
      companionState: next,
      companionUnavailable: false,
    }
    if (!hasLocalPanelUiOverride && next.uiPrefs) {
      patch.panelOpen = next.uiPrefs.panelOpen
      patch.panelWidthPx = clampStoredPanelWidth(next.uiPrefs.panelWidthPx)
    }
    update(patch)
    maybeLoadInitialHistory(next)
    if (next.mode === 'companion' && next.activeSegmentId) {
      void refreshCompanionCardsInternal()
    }
  }

  async function refreshCompanionStateInternal(
    signal?: AbortSignal,
    expectedGen?: number,
  ): Promise<CompanionPublicState | null> {
    if (disposed || signal?.aborted) return null
    if (typeof opts.api.getCompanionState !== 'function') {
      if (expectedGen === undefined || expectedGen === companionGeneration) {
        update({ companionState: null, companionUnavailable: true })
      }
      return null
    }
    if (expectedGen === undefined && inFlightCompanionRefresh) {
      return inFlightCompanionRefresh.promise
    }

    const gen = expectedGen ?? ++companionGeneration
    const op = (async (): Promise<CompanionPublicState | null> => {
      try {
        const data = await opts.api.getCompanionState(signal)
        if (disposed || gen !== companionGeneration) return null
        if (!isValidCompanionPublicState(data)) {
          update({ companionState: null, companionUnavailable: true })
          return null
        }
        commitCompanionState(data)
        return data
      } catch (err) {
        if (disposed || gen !== companionGeneration) return null
        if ((err as Error)?.name === 'AbortError') return null
        update({ companionState: null, companionUnavailable: true })
        return null
      } finally {
        if (inFlightCompanionRefresh?.gen === gen) {
          inFlightCompanionRefresh = null
        }
      }
    })()

    inFlightCompanionRefresh = { gen, promise: op }
    return op
  }

  return {
    api: opts.api,
    t,
    getSnapshot() {
      return snapshot
    },
    getEffectiveMode,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async refresh(signalOrOptions?: AbortSignal | RefreshOptions) {
      const { signal, force } = parseRefreshArg(signalOrOptions)
      if (disposed || signal?.aborted) {
        return null
      }
      if (!force && inFlightRefresh) {
        return awaitWithCallerSignal(inFlightRefresh.promise, signal)
      }

      const gen = ++refreshGeneration
      if (!snapshot.bootstrap) {
        update({ loading: true, error: null })
      }

      const storeAc = new AbortController()
      activeFetchControllers.add(storeAc)

      const pending = (async (): Promise<BootstrapState | null> => {
        try {
          const data = await opts.api.getState(storeAc.signal)
          if (disposed || gen !== refreshGeneration) {
            return null
          }
          update({
            bootstrap: data,
            loading: false,
            error: null,
          })
          return data
        } catch (err) {
          if (disposed || gen !== refreshGeneration) {
            return null
          }
          if ((err as Error)?.name === 'AbortError') {
            return null
          }
          update({
            loading: false,
            error: formatApiError(err),
          })
          return null
        } finally {
          activeFetchControllers.delete(storeAc)
          if (inFlightRefresh?.gen === gen) {
            inFlightRefresh = null
          }
          if (gen === refreshGeneration && snapshot.loading) {
            update({ loading: false })
          }
        }
      })()

      inFlightRefresh = { gen, promise: pending }
      return awaitWithCallerSignal(pending, signal)
    },
    applyBootstrap(next) {
      if (disposed) return
      refreshGeneration += 1
      inFlightRefresh = null
      update({
        bootstrap: next,
        loading: false,
        error: null,
      })
    },
    refreshCompanionState(signal) {
      return refreshCompanionStateInternal(signal)
    },
    applyCompanionState(next) {
      if (disposed) return
      companionGeneration += 1
      inFlightCompanionRefresh = null
      commitCompanionState(next)
    },
    loadCompanionHistory(loadOpts) {
      return loadCompanionHistoryInternal(loadOpts)
    },
    setCompanionHistoryExpanded(expanded) {
      if (snapshot.companionHistoryExpanded === expanded) return
      update({ companionHistoryExpanded: expanded })
    },
    async markCompanionRead() {
      if (disposed || typeof opts.api.markCompanionRead !== 'function') return
      if (markReadInFlight) return markReadInFlight
      const op = (async () => {
        try {
          const res = await opts.api.markCompanionRead()
          if (disposed) return
          if (snapshot.companionState) {
            companionGeneration += 1
            inFlightCompanionRefresh = null
            update({
              companionState: {
                ...snapshot.companionState,
                unreadCount: typeof res?.unreadCount === 'number' ? res.unreadCount : 0,
              },
            })
          }
        } catch {
          // Non-fatal; next poll reconciles unread state
        } finally {
          markReadInFlight = null
        }
      })()
      markReadInFlight = op
      return op
    },
    async updateCompanionConsent(payload) {
      if (disposed || typeof opts.api.updateCompanionConsent !== 'function') return null
      companionGeneration += 1
      inFlightCompanionRefresh = null
      const res = await opts.api.updateCompanionConsent(payload)
      if (disposed) return null
      if (isValidCompanionPublicState(res?.state)) {
        commitCompanionState(res.state)
        return res.state
      }
      return refreshCompanionStateInternal()
    },
    async patchCompanionPreferences(patch) {
      if (disposed || typeof opts.api.patchCompanionPreferences !== 'function') return null
      const mySeq = ++prefPatchSeq
      let res: Awaited<ReturnType<NonNullable<typeof opts.api.patchCompanionPreferences>>>
      try {
        res = await opts.api.patchCompanionPreferences(patch)
      } catch (err) {
        if (!disposed && mySeq === prefPatchSeq) {
          void refreshCompanionStateInternal().catch(() => {})
        }
        throw err
      }
      if (disposed) return null
      if (mySeq !== prefPatchSeq) {
        void refreshCompanionStateInternal().catch(() => {})
        return snapshot.companionState
      }
      if (isValidCompanionPublicState(res?.state)) {
        companionGeneration += 1
        inFlightCompanionRefresh = null
        commitCompanionState(res.state)
        return res.state
      }
      return refreshCompanionStateInternal()
    },
    refreshCompanionActivityView(signal) {
      return refreshCompanionActivityViewInternal(signal)
    },
    triggerCompanionCheckNow(commitmentId) {
      if (disposed || typeof opts.api.triggerCompanionCheckNow !== 'function') {
        return Promise.resolve(null)
      }
      if (inFlightCheckNow) {
        return inFlightCheckNow
      }
      update({ checkingInFlight: true })
      const op = (async (): Promise<ManualCheckResult | null> => {
        try {
          const result = await opts.api.triggerCompanionCheckNow(
            commitmentId !== undefined ? { commitmentId } : {},
          )
          if (!disposed) {
            await Promise.allSettled([
              refreshCompanionActivityViewInternal(),
              refreshCompanionStateInternal(),
            ])
          }
          return result
        } finally {
          inFlightCheckNow = null
          if (!disposed) {
            update({ checkingInFlight: false })
          }
        }
      })()
      inFlightCheckNow = op
      return op
    },
    async patchCompanionCommitment(id, patch) {
      if (disposed || typeof opts.api.patchCompanionCommitment !== 'function') return null
      const res = await opts.api.patchCompanionCommitment(id, patch)
      if (!disposed) {
        void refreshCompanionActivityViewInternal()
      }
      return res
    },
    async distillCompanionMemories(req) {
      if (disposed || typeof opts.api.distillCompanionMemories !== 'function') return null
      return opts.api.distillCompanionMemories(req)
    },
    async undoCompanionMemoryDistill(batchId) {
      if (disposed || typeof opts.api.undoCompanionMemoryDistill !== 'function') return null
      return opts.api.undoCompanionMemoryDistill(batchId)
    },
    async setCompanionMode(mode) {
      if (disposed || typeof opts.api.setCompanionMode !== 'function') return null
      companionGeneration += 1
      inFlightCompanionRefresh = null
      const res = await opts.api.setCompanionMode(mode)
      if (disposed) return null
      if (isValidCompanionPublicState(res?.state)) {
        commitCompanionState(res.state)
        return res.state
      }
      return refreshCompanionStateInternal()
    },
    async updateLegacyWorkspace(payload) {
      if (disposed || typeof opts.api.updateLegacyWorkspace !== 'function') return
      companionGeneration += 1
      inFlightCompanionRefresh = null
      const res = await opts.api.updateLegacyWorkspace(payload)
      if (disposed) return
      if (snapshot.companionState && res?.legacyWorkspace) {
        update({
          companionState: {
            ...snapshot.companionState,
            legacyWorkspace: res.legacyWorkspace,
          },
        })
      }
    },
    async recoverCompanionSession() {
      if (disposed || typeof opts.api.recoverCompanionSession !== 'function') return false
      companionGeneration += 1
      inFlightCompanionRefresh = null
      await opts.api.recoverCompanionSession()
      if (disposed) return false
      historyLoadedForSegmentId = null
      const refreshed = await refreshCompanionStateInternal()
      return Boolean(refreshed && !refreshed.recoveryError)
    },
    refreshCompanionCards(signal) {
      return refreshCompanionCardsInternal(signal)
    },
    async actOnCompanionCard(cardId, payload) {
      if (disposed || typeof opts.api.actOnCompanionCard !== 'function') return null
      const prevCards = snapshot.companionCards
      // Optimistically hide the card while the action completes.
      update({
        companionCards: prevCards.filter((c) => c.id !== cardId),
      })
      try {
        const res = await opts.api.actOnCompanionCard(cardId, payload)
        if (!disposed) {
          void refreshCompanionCardsInternal()
        }
        return res
      } catch (err) {
        if (!disposed) {
          update({ companionCards: prevCards })
        }
        throw err
      }
    },
    setCompanionCards(cards) {
      if (disposed) return
      update({ companionCards: cards })
    },
    setActiveDrawer(drawer) {
      if (drawer === null) {
        if (snapshot.activeDrawer === null) return
        update({ activeDrawer: null })
        return
      }
      const tab: CompanionPanelTab =
        drawer === 'matters' ? 'activity' : drawer === 'memory' ? 'memory' : 'custom'
      update({
        activeDrawer: null,
        panelOpen: true,
        activePanelTab: tab,
        focusedCommitmentId: null,
      })
      persistPanelUi()
    },
    setPanelOpen(open) {
      if (open) {
        const nextSignalSeq = snapshot.panelOpenSignalSeq + 1
        if (snapshot.panelOpen) {
          update({ panelOpenSignalSeq: nextSignalSeq })
          return
        }
        update({ panelOpen: true, panelOpenSignalSeq: nextSignalSeq })
        persistPanelUi()
        scheduleUiPrefsSync({ panelOpen: true })
        return
      }
      if (!snapshot.panelOpen) return
      update({ panelOpen: false })
      persistPanelUi()
      scheduleUiPrefsSync({ panelOpen: false })
    },
    notifyMemoriesDirty() {
      if (disposed) return
      update({ memoriesRefreshSeq: snapshot.memoriesRefreshSeq + 1 })
    },
    setPanelWidth(px) {
      const clamped = clampStoredPanelWidth(px)
      if (snapshot.panelWidthPx === clamped) return
      update({ panelWidthPx: clamped })
      persistPanelUi()
      scheduleUiPrefsSync({ panelWidthPx: clamped })
    },
    setActivePanelTab(tab, focusCommitmentId) {
      const nextFocus = focusCommitmentId !== undefined ? focusCommitmentId : null
      if (snapshot.activePanelTab === tab && snapshot.focusedCommitmentId === nextFocus) return
      update({ activePanelTab: tab, focusedCommitmentId: nextFocus })
      persistPanelUi()
    },
    setActiveSessionId(sessionId) {
      if (snapshot.activeSessionId === sessionId) return
      update({ activeSessionId: sessionId })
    },
    openStewardSession(sessionId) {
      if (snapshot.activeSessionId !== sessionId) {
        update({ activeSessionId: sessionId })
      }
      opts.openSession?.(sessionId)
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (localeUnsub) {
        try {
          localeUnsub()
        } catch {
          // Ignore locale unsubscribe errors
        }
        localeUnsub = null
      }
      if (uiPrefsSyncTimer !== null) {
        globalThis.clearTimeout(uiPrefsSyncTimer)
        uiPrefsSyncTimer = null
      }
      pendingUiPrefsPatch = {}
      refreshGeneration += 1
      companionGeneration += 1
      historyGeneration += 1
      inFlightRefresh = null
      inFlightCompanionRefresh = null
      inFlightActivityViewRefresh = null
      inFlightCheckNow = null
      for (const ac of Array.from(activeFetchControllers)) {
        ac.abort()
      }
      activeFetchControllers.clear()
      if (snapshot.loading) {
        update({ loading: false })
      }
    },
  }
}

/**
 * Subscribe to the shared Dafeiyu client store inside React components.
 */
export function useDafeiyuStore(store: DafeiyuClientStore): DafeiyuStoreSnapshot {
  const [state, setState] = React.useState<DafeiyuStoreSnapshot>(() => store.getSnapshot())

  React.useEffect(() => {
    setState(store.getSnapshot())
    return store.subscribe(() => {
      setState(store.getSnapshot())
    })
  }, [store])

  return state
}
