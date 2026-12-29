import * as React from 'react'
import { API_PREFIX, M3_DEFAULTS } from '../shared/constants.js'
import type {
  ApiErrorBody,
  SettingsState,
  SourceCursor,
  StewardSegment,
  TaskCardStatus,
  TaskRun,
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
  dailyTime?: string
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

export interface EngineStatusView {
  id: string
  label: string
  available: boolean
  version?: string
  reason?: string
  setupHint?: string
  path?: string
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

  patchSettings(
    patch: Partial<SettingsState>,
    signal?: AbortSignal,
  ): Promise<{ settings: SettingsState }> {
    return this.request('PATCH', '/settings', { body: patch, signal })
  }

  takeoverLease(signal?: AbortSignal): Promise<{ ok: boolean; lease: LeaseStatus }> {
    return this.request('POST', '/lease/takeover', { signal })
  }

  listEngines(signal?: AbortSignal): Promise<{ engines: EngineStatusView[] }> {
    return this.request('GET', '/engines', { signal })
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
  "meta.title": "Dafeiyu",
  "meta.description": "Proactive personal AI companion for DeepSeek Harness with persistent memory and workspace-scoped background workers.",
  panel: "Dafeiyu",
  "sidebar.label": "Dafeiyu",
  "sidebar.passiveBadge": "Passive",
  "settings.title": "Dafeiyu",
  "settings.allowlistTitle": "Allowed workspace roots",
  "settings.allowlistEmpty": "No workspace roots configured yet.",
  "settings.addPathPlaceholder": "Add absolute directory path",
  "settings.addButton": "Add",
  "settings.removeButton": "Remove",
  "settings.timezone": "Timezone",
  "settings.leasePassive": "Read-only mode — another window (PID {pid}) currently holds control.",
  "settings.takeOver": "Take over control",
  "settings.save": "Save settings",
  "settings.saved": "Settings saved",
  "settings.languageLabel": "Language",
  "settings.enginesTitle": "Execution engines",
  "settings.enginesReprobe": "Re-probe",
  "settings.engineAvailable": "Available",
  "settings.engineUnavailable": "Unavailable",
  "settings.engineVersion": "Version {version}",
  "settings.enginePathPlaceholder": "Optional custom executable path",
  "settings.redactionTitle": "Privacy redaction patterns",
  "settings.redactionPlaceholder": "One regex pattern per line",
  "settings.redactionHint": "Each regex must be <= 200 characters without nested quantifiers.",
  "companion.title": "Dafeiyu",
  "companion.recoveryMessage": "This conversation lost its connection. Reconnect to pick up right where we left off.",
  "companion.recoveryAction": "Reconnect conversation",
  "companion.reconnecting": "Reconnecting...",
  "companion.recoveryFailed": "Couldn't reconnect just now. Please try again in a moment.",
  "companion.loading": "Getting things ready...",
  "companion.welcomeGreetingNamed": "Hello, {name}.",
  "companion.welcomeGreetingNeutral": "Hello there.",
  "companion.welcomeBody": "I'm Dafeiyu, and I'll be working right alongside you. You can hand things off to me anytime, or ask me to keep an eye on the details that are easy to miss. Want me to get familiar with what you've been working on lately?",
  "companion.welcomeExplore": "Look at recent work",
  "companion.welcomeStartChat": "Start chatting",
  "companion.consentTitle": "Choose what I can look at",
  "companion.consentHint": "Nothing is selected by default. Pick only the local tools you want me to read.",
  "companion.consentSourceDsh": "DSH local conversations",
  "companion.consentSourceCodex": "Codex local history",
  "companion.consentSourceAgy": "AGY local history",
  "companion.consentSourceGithub": "GitHub activity",
  "companion.consentBgToggle": "Keep quietly watching these tools in the background",
  "companion.consentBgNote": "Only runs while DSH is open; pauses when closed or asleep, and catches up when you return.",
  "companion.consentConfirm": "Continue with selected tools",
  "companion.consentSkip": "Skip for now",
  "companion.historyLoadMore": "View earlier messages",
  "companion.historyLoading": "Loading earlier messages...",
  "companion.historyToday": "Today",
  "companion.historyYesterday": "Yesterday",
  "companion.historyTwoDaysAgo": "Two days ago",
  "companion.historyNoticeLabel": "Gentle note",
  "companion.unreadBadge": "{count} unread updates",
  "companion.cards.markDone": "Done",
  "companion.cards.snooze": "Later",
  "companion.cards.dismiss": "Dismiss",
  "companion.cards.approveL2": "Confirm edit",
  "companion.cards.approveL3": "Approve action",
  "companion.cards.reject": "Not now",
  "companion.cards.kbAuthorize": "Allow saving notes",
  "companion.cards.kbStandalone": "Keep local only",
  "companion.cards.kbRevoke": "Undo note",
  "companion.cards.cancelCommitment": "Stop watching",
  "companion.cards.pickWorkspace": "Use this folder",
  "companion.panel.tabs.activity": "Activity",
  "companion.panel.tabs.memory": "Memory",
  "companion.panel.tabs.custom": "Custom",
  "companion.panel.toggleOpen": "Open companion panel",
  "companion.panel.toggleClose": "Collapse companion panel",
  "companion.panel.closeDrawer": "Close panel",
  "companion.panel.resizerLabel": "Resize companion panel",
  "companion.panel.moreMenu": "More actions",
  "companion.menu.checkNow": "Check now",
  "companion.menu.checkingNow": "Checking...",
  "companion.menu.pauseBgWatch": "Pause background attention",
  "companion.menu.resumeBgWatch": "Resume background attention",
  "companion.menu.showTechDetails": "Show execution details & usage",
  "companion.menu.hideTechDetails": "Hide execution details & usage",
  "companion.menu.organizeMemory": "Organize memory",
  "companion.avatarStatus.working": "Checking progress...",
  "companion.avatarStatus.unread": "Just noticed {count} updates",
  "companion.avatarStatus.watching": "Quietly keeping watch",
  "companion.avatarStatus.quiet": "Quiet hours · silent check only",
  "companion.avatarStatus.idle": "Ready to chat anytime",
  "companion.avatarStatus.readonly": "Read-only (active in another window)",
  "companion.activity.followUpsTitle": "Following up",
  "companion.activity.followUpsEmpty": "Nothing being watched yet. Ask me in chat anytime to keep an eye on something.",
  "companion.activity.standaloneMattersTitle": "Other open matters",
  "companion.activity.globalCheckTitle": "Background check",
  "companion.activity.timelineTitle": "Recent activity",
  "companion.activity.timelineEmpty": "No activity recorded yet.",
  "companion.activity.dayToday": "Today",
  "companion.activity.dayYesterday": "Yesterday",
  "companion.activity.dayEarlier": "Earlier",
  "companion.activity.quietAggregateToday": "Checked {count} times today, no issues found",
  "companion.activity.quietAggregateYesterday": "Checked {count} times yesterday, no issues found",
  "companion.activity.quietAggregateEarlier": "Checked {count} times, no issues found",
  "companion.activity.statusActive": "Watching",
  "companion.activity.statusPaused": "Paused",
  "companion.activity.statusWaitingExternal": "Waiting",
  "companion.activity.statusBlocked": "Needs attention",
  "companion.activity.statusSnoozed": "Snoozed",
  "companion.activity.intervalMinutes": "Every {minutes} min",
  "companion.activity.intervalHours": "Every {hours} hr",
  "companion.activity.intervalHourly": "Hourly",
  "companion.activity.intervalDaily": "Daily",
  "companion.activity.intervalDailyAt": "Daily at {time}",
  "companion.activity.fieldScope": "Scope",
  "companion.activity.fieldCondition": "When to notify",
  "companion.activity.fieldLastCheck": "Last checked",
  "companion.activity.fieldNextCheck": "Next check",
  "companion.activity.fieldSilentReason": "Why no message was sent",
  "companion.activity.fieldNotifiedToday": "Notified today",
  "companion.activity.neverChecked": "Not checked yet",
  "companion.activity.quietHoursNote": "Inside quiet hours (silent log only)",
  "companion.activity.techDetailsSummary": "Technical details",
  "companion.activity.techDuration": "Duration",
  "companion.activity.techThinkCalled": "Model called",
  "companion.activity.techTokensUsed": "Tokens used",
  "companion.activity.techGateCode": "Gate code",
  "companion.activity.yes": "Yes",
  "companion.activity.no": "No",
  "companion.activity.policyToggle": "Reminder settings",
  "companion.activity.policyIntervalLabel": "Check interval",
  "companion.activity.policyContactLabel": "Priority",
  "companion.activity.policyContactInherit": "Follow global setting",
  "companion.activity.policyContactPriority": "Priority reminder",
  "companion.activity.policyBypassQuiet": "Allow alerts during quiet hours",
  "companion.activity.policySave": "Save settings",
  "companion.activity.policySaving": "Saving...",
  "companion.activity.policySaved": "Saved",
  "companion.activity.actionPause": "Pause",
  "companion.activity.actionResume": "Resume",
  "companion.activity.actionCheckNow": "Check now",
  "companion.activity.actionChecking": "Checking...",
  "companion.activity.actionEnd": "End follow-up",
  "companion.activity.actionError": "Could not update just now. Please try again.",
  "companion.activity.undoEnded": "Ended \"{title}\"",
  "companion.activity.undoAction": "Undo",
  "companion.activity.expandDetails": "Expand details",
  "companion.activity.collapseDetails": "Collapse details",
  "companion.activity.silent.no_new_signals": "No new issues found",
  "companion.activity.silent.quiet_hours": "Inside quiet hours, logged silently",
  "companion.activity.silent.cooldown": "Cooling down after a recent reminder",
  "companion.activity.silent.daily_message_cap": "Daily reminder limit reached",
  "companion.activity.silent.below_contact_threshold": "Minor change, skipping notification",
  "companion.activity.silent.false_alarm_verified": "Verified, no need to interrupt",
  "companion.activity.silent.budget_capped": "Daily allowance reached",
  "companion.activity.silent.passive_lease": "Read-only mode",
  "companion.memory.searchPlaceholder": "Search what I remember...",
  "companion.memory.organizeButton": "Organize memory",
  "companion.memory.loading": "Loading memories...",
  "companion.memory.emptyAll": "No memories saved yet.",
  "companion.memory.emptySearch": "No matching memories found.",
  "companion.memory.sectionAboutYou": "About you",
  "companion.memory.sectionPreferences": "Your preferences",
  "companion.memory.sectionProjects": "Your projects",
  "companion.memory.sectionRecent": "Recent experiences",
  "companion.memory.lockedBadge": "Locked",
  "companion.memory.actionSource": "View source",
  "companion.memory.actionEdit": "Edit",
  "companion.memory.actionForget": "Forget",
  "companion.memory.actionSave": "Save",
  "companion.memory.actionCancel": "Cancel",
  "companion.memory.actionError": "Could not update just now. Please try again.",
  "companion.memory.sourceLabel": "Source",
  "companion.memory.sourceTime": "Recorded",
  "companion.memory.sourceMethod": "How remembered",
  "companion.memory.sourceFromChat": "From this conversation",
  "companion.memory.sourceFromAgy": "From AGY session",
  "companion.memory.sourceFromCodex": "From Codex session",
  "companion.memory.sourceFromDsh": "From DSH session",
  "companion.memory.sourceFromGithub": "From GitHub activity",
  "companion.memory.sourceFromKb": "From external knowledge base",
  "companion.memory.sourceFromUser": "Confirmed by you",
  "companion.memory.sourceFromLocal": "From local records",
  "companion.memory.methodInline": "Remembered in chat",
  "companion.memory.methodAuto": "Organized automatically",
  "companion.memory.methodDeep": "Deeply organized",
  "companion.memory.methodUserConfirmed": "Confirmed by you",
  "companion.memory.sourceDetailsSummary": "Original reference & details",
  "companion.memory.sourceRefLabel": "Reference",
  "companion.memory.sourceExcerptLabel": "Excerpt",
  "companion.memory.sourceMethodCodeLabel": "Method code",
  "companion.memory.remediationNotice": "Automatically cleaned {cleaned} older notes and archived {archived}.",
  "companion.memory.remediationDismiss": "Dismiss",
  "companion.memory.distillTitle": "Organize past memories",
  "companion.memory.distillClose": "Close",
  "companion.memory.distillScopeLabel": "Range",
  "companion.memory.distillScopeDirty": "Pending cleanup only",
  "companion.memory.distillScopeAll": "All active memories",
  "companion.memory.distillUseModelLabel": "Use deep polish for wording",
  "companion.memory.distillUseModelDisabledHint": "Enable smart memory organization in the custom tab first.",
  "companion.memory.distillLoading": "Preparing preview...",
  "companion.memory.distillRuleCleanCount": "Free cleanup available for {count} items",
  "companion.memory.distillModelCandidateCount": "{count} items eligible for deep polish",
  "companion.memory.distillSkippedSummary": "Skipped: {locked} locked · {tombstone} forgotten · {unchanged} unchanged",
  "companion.memory.distillPreviewEmpty": "Everything already looks tidy.",
  "companion.memory.distillDiffClean": "Clean",
  "companion.memory.distillDiffArchive": "Archive",
  "companion.memory.distillDiffPolish": "Polish",
  "companion.memory.distillDetailsSummary": "Estimated usage & technical note",
  "companion.memory.distillEstimatedMax": "Estimated cap: {tokens} tokens",
  "companion.memory.distillFallbackLabel": "Fallback note",
  "companion.memory.distillConfirmApply": "Apply organization",
  "companion.memory.distillApplying": "Organizing...",
  "companion.memory.distillAppliedSummary": "Finished organizing {count} memories.",
  "companion.memory.distillUndoButton": "Undo this organization",
  "companion.memory.distillUndoing": "Undoing...",
  "companion.memory.distillUndoSuccess": "Undid organization and restored {restored} memories.",
  "companion.memory.distillUndoWithConflicts": "Restored {restored} memories; skipped {skipped} changed items: {details}.",
  "companion.memory.conflictUserEdited": "manually edited",
  "companion.memory.conflictUserLocked": "locked",
  "companion.memory.conflictForgotten": "forgotten",
  "companion.memory.conflictModifiedAfter": "updated afterward",
  "companion.custom.displayNameLabel": "What should I call you",
  "companion.custom.displayNamePlaceholder": "Optional name",
  "companion.custom.replyStyleLabel": "Personality & reply style",
  "companion.custom.styleWarmConcise": "Warm & concise",
  "companion.custom.styleDirectCalm": "Calm & direct",
  "companion.custom.styleLively": "Lively companion",
  "companion.custom.styleNotePlaceholder": "Optional phrasing or tone preference...",
  "companion.custom.intervalLabel": "Background check frequency",
  "companion.custom.interval15": "15 min",
  "companion.custom.interval30": "30 min",
  "companion.custom.interval60": "1 hour",
  "companion.custom.intervalCustom": "Custom",
  "companion.custom.intervalMinutesUnit": "min (5–1440)",
  "companion.custom.contactLevelLabel": "Proactive contact level",
  "companion.custom.contactQuiet": "Quiet",
  "companion.custom.contactBalanced": "Balanced",
  "companion.custom.contactActive": "Active",
  "companion.custom.dailyCapLabel": "Daily proactive message limit",
  "companion.custom.capDecrease": "Decrease daily limit",
  "companion.custom.capIncrease": "Increase daily limit",
  "companion.custom.quietHoursLabel": "Quiet hours",
  "companion.custom.quietHoursToggle": "Mute alerts during quiet hours",
  "companion.custom.quietHoursStart": "Start",
  "companion.custom.quietHoursEnd": "End",
  "companion.custom.quietHoursHint": "Checks continue quietly during these hours without sending notifications.",
  "companion.custom.quietHoursInvalid": "Please enter a valid 24-hour time (HH:MM).",
  "companion.custom.sourcesLabel": "Data source access",
  "companion.custom.bgWatchToggle": "Keep quietly watching enabled sources in the background",
  "companion.custom.sourceDsh": "DSH local conversations",
  "companion.custom.sourceCodex": "Codex local history",
  "companion.custom.sourceAgy": "AGY local history",
  "companion.custom.sourceGithub": "GitHub activity",
  "companion.custom.catchupIncomplete": "Last catch-up was incomplete ({pending} pending, {failed} failed). It will continue next time you open DSH.",
  "companion.custom.kbLabel": "External knowledge base",
  "companion.custom.kbEnableToggle": "Connect a local markdown knowledge base",
  "companion.custom.kbVaultDirLabel": "Folder path",
  "companion.custom.kbVaultDirPlaceholder": "Enter local markdown folder path",
  "companion.custom.kbVaultDirHint": "Changes save automatically when you leave the field.",
  "companion.custom.kbModeLabel": "Access mode",
  "companion.custom.kbModeReadonly": "Read-only lookup",
  "companion.custom.kbModeCandidates": "Save candidate notes after approval",
  "companion.custom.kbWriteAuthToggle": "Allow saving candidate notes to candidates/",
  "companion.custom.kbSyncHistoryTitle": "Candidate note history",
  "companion.custom.kbSyncWritten": "Written",
  "companion.custom.kbSyncRevoked": "Undone",
  "companion.custom.kbActionRevoke": "Undo",
  "companion.custom.distillLabel": "Smart memory organization",
  "companion.custom.distillEnableToggle": "Allow deep wording polish when organizing memories",
  "companion.custom.distillHint": "Off by default. Basic rule cleanup stays free and automatic only when requested.",
  "companion.custom.distillDailyCapLabel": "Daily allowance limit",
  "companion.custom.savedBadge": "Saved",
  "companion.custom.saveFailed": "Could not save that change. Previous value restored.",
  "companion.custom.advancedSummary": "Advanced settings",
  "companion.custom.showTechDetailsToggle": "Show execution details & usage",
  "companion.custom.budgetHeading": "Daily usage breakdown",
  "companion.custom.budgetProactive": "Proactive checks",
  "companion.custom.budgetDistill": "Memory organization",
  "companion.custom.budgetTokensUnit": "tokens",
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.refresh": "Refresh",
  "common.loading": "Loading...",
  "common.errorPrefix": "Error: ",
  "settings.companionPanelHint": "Persona, check frequency, contact level, quiet hours, and data sources are configured directly in the Dafeiyu customize tab.",
  "settings.allowlistHint": "Background workers may only read or edit inside these explicitly allowlisted project directories.",
  "settings.localeSectionTitle": "Timezone and language",
  "settings.enginesHint": "Probe available local worker engines or configure optional custom executable paths.",
  "settings.invalidRedactionRegex": "Invalid redaction pattern: {pattern}",
  "companion.unavailableTitle": "Could not connect to Dafeiyu",
  "companion.unavailableBody": "The companion runtime did not respond just now. Your conversations and memories are still safely stored locally.",
  "companion.sessionConnectFailedTitle": "Conversation could not be attached",
  "companion.sessionConnectFailedBody": "The host session is still initializing or needs a quick reconnect. Retry below or recover with a fresh conversation segment.",
  "companion.retryAction": "Retry connection",
  "companion.retrying": "Retrying...",
  "companion.diagnosticsToggle": "View diagnostics",
  "companion.diagnosticsCopy": "Copy diagnostics",
  "companion.diagnosticsCopied": "Copied",
  "companion.passiveBanner": "Read-only mode — another window (PID {pid}) currently holds control.",
  "companion.takeoverAction": "Take over control",
  "companion.takingOver": "Taking over...",
  "companion.takeoverFailed": "Could not take over control while another window is still active.",
}

export const FALLBACK_ZH: Record<string, string> = {
  "meta.title": "大肥鱼",
  "meta.description": "运行在 DeepSeek Harness 中的主动式个人 AI 伴侣，支持持久记忆与工作区隔离的后台跟进。",
  panel: "大肥鱼",
  "sidebar.label": "大肥鱼",
  "sidebar.passiveBadge": "从属模式",
  "settings.title": "大肥鱼",
  "settings.allowlistTitle": "允许的工作区目录",
  "settings.allowlistEmpty": "尚未配置工作区根目录。",
  "settings.addPathPlaceholder": "输入工作区绝对路径",
  "settings.addButton": "添加",
  "settings.removeButton": "移除",
  "settings.timezone": "时区",
  "settings.leasePassive": "只读模式 — 另一个窗口（PID {pid}）当前持有控制权。",
  "settings.takeOver": "接管控制权",
  "settings.save": "保存设置",
  "settings.saved": "设置已保存",
  "settings.languageLabel": "界面语言",
  "settings.enginesTitle": "执行引擎",
  "settings.enginesReprobe": "重新检测",
  "settings.engineAvailable": "可用",
  "settings.engineUnavailable": "不可用",
  "settings.engineVersion": "版本 {version}",
  "settings.enginePathPlaceholder": "可选自定义可执行文件路径",
  "settings.redactionTitle": "隐私脱敏规则",
  "settings.redactionPlaceholder": "每行一条正则表达式",
  "settings.redactionHint": "单条正则长度不超过 200 字符，且不允许嵌套量词。",
  "companion.title": "大肥鱼",
  "companion.recoveryMessage": "刚才的对话连接有点波动，点一下就能接着聊。",
  "companion.recoveryAction": "重新连接对话",
  "companion.reconnecting": "正在重新连接...",
  "companion.recoveryFailed": "刚才没能重新连上，稍后再点一次试试。",
  "companion.loading": "正在准备对话...",
  "companion.welcomeGreetingNamed": "你好，{name}。",
  "companion.welcomeGreetingNeutral": "你好。",
  "companion.welcomeBody": "我是大肥鱼，以后就和你一起工作啦。你可以随时把事情交给我，也可以让我帮你留意那些忙起来容易忘记的事。要不要先认识一下你最近在做的事情？",
  "companion.welcomeExplore": "看看最近的工作",
  "companion.welcomeStartChat": "直接开始聊",
  "companion.consentTitle": "选择允许我查看的内容",
  "companion.consentHint": "所有来源默认都不勾选，你可以只打开想让我了解的本地工具记录。",
  "companion.consentSourceDsh": "DSH 本地对话",
  "companion.consentSourceCodex": "Codex 本地记录",
  "companion.consentSourceAgy": "AGY 本地记录",
  "companion.consentSourceGithub": "GitHub 动态",
  "companion.consentBgToggle": "平时帮我持续留意这些工具的新进展",
  "companion.consentBgNote": "仅在应用运行期间生效；退出或电脑休眠时暂停，重新打开后会自动补查。",
  "companion.consentConfirm": "确认并继续",
  "companion.consentSkip": "先不开启，直接聊",
  "companion.historyLoadMore": "查看更早的对话",
  "companion.historyLoading": "正在加载更早的对话...",
  "companion.historyToday": "今天",
  "companion.historyYesterday": "昨天",
  "companion.historyTwoDaysAgo": "前天",
  "companion.historyNoticeLabel": "顺便提醒",
  "companion.unreadBadge": "{count} 条新消息",
  "companion.cards.markDone": "已处理",
  "companion.cards.snooze": "稍后提醒",
  "companion.cards.dismiss": "忽略",
  "companion.cards.approveL2": "确认修改",
  "companion.cards.approveL3": "批准本次操作",
  "companion.cards.reject": "暂不执行",
  "companion.cards.kbAuthorize": "允许写入候选笔记",
  "companion.cards.kbStandalone": "继续独立保存",
  "companion.cards.kbRevoke": "撤回候选笔记",
  "companion.cards.cancelCommitment": "取消追踪",
  "companion.cards.pickWorkspace": "选择这个目录",
  "companion.panel.tabs.activity": "动态",
  "companion.panel.tabs.memory": "记忆",
  "companion.panel.tabs.custom": "自定义",
  "companion.panel.toggleOpen": "展开伴侣面板",
  "companion.panel.toggleClose": "收起伴侣面板",
  "companion.panel.closeDrawer": "关闭面板",
  "companion.panel.resizerLabel": "调整面板宽度",
  "companion.panel.moreMenu": "更多操作",
  "companion.menu.checkNow": "立即检查一次",
  "companion.menu.checkingNow": "正在检查...",
  "companion.menu.pauseBgWatch": "暂停后台留意",
  "companion.menu.resumeBgWatch": "恢复后台留意",
  "companion.menu.showTechDetails": "显示执行过程与用量",
  "companion.menu.hideTechDetails": "隐藏执行过程与用量",
  "companion.menu.organizeMemory": "整理记忆",
  "companion.avatarStatus.working": "正在查看工作进展...",
  "companion.avatarStatus.unread": "刚发现 {count} 条新动态",
  "companion.avatarStatus.watching": "正在安静留意",
  "companion.avatarStatus.quiet": "免打扰中 · 仅静默记录",
  "companion.avatarStatus.idle": "随时可以聊",
  "companion.avatarStatus.readonly": "只读模式（另一窗口接管中）",
  "companion.activity.followUpsTitle": "正在跟进",
  "companion.activity.followUpsEmpty": "还没有在跟进的事。随时可以在对话里告诉我需要帮你留意什么。",
  "companion.activity.standaloneMattersTitle": "其他待跟进事项",
  "companion.activity.globalCheckTitle": "全局后台查看",
  "companion.activity.timelineTitle": "近期动态",
  "companion.activity.timelineEmpty": "暂时还没有动态记录。",
  "companion.activity.dayToday": "今天",
  "companion.activity.dayYesterday": "昨天",
  "companion.activity.dayEarlier": "更早",
  "companion.activity.quietAggregateToday": "今天已例行查看 {count} 次，均无异常",
  "companion.activity.quietAggregateYesterday": "昨天已例行查看 {count} 次，均无异常",
  "companion.activity.quietAggregateEarlier": "已例行查看 {count} 次，均无异常",
  "companion.activity.statusActive": "跟进中",
  "companion.activity.statusPaused": "已暂停",
  "companion.activity.statusWaitingExternal": "等待外部",
  "companion.activity.statusBlocked": "需处理",
  "companion.activity.statusSnoozed": "稍后提醒",
  "companion.activity.intervalMinutes": "每 {minutes} 分钟",
  "companion.activity.intervalHours": "每 {hours} 小时",
  "companion.activity.intervalHourly": "每小时",
  "companion.activity.intervalDaily": "每天",
  "companion.activity.intervalDailyAt": "每天 {time}",
  "companion.activity.fieldScope": "查看范围",
  "companion.activity.fieldCondition": "提醒条件",
  "companion.activity.fieldLastCheck": "上次实际检查",
  "companion.activity.fieldNextCheck": "下次预计检查",
  "companion.activity.fieldSilentReason": "未发送提醒原因",
  "companion.activity.fieldNotifiedToday": "今日已提醒",
  "companion.activity.neverChecked": "尚未检查",
  "companion.activity.quietHoursNote": "处于免打扰时段，仅静默记录",
  "companion.activity.techDetailsSummary": "查看技术详情",
  "companion.activity.techDuration": "耗时",
  "companion.activity.techThinkCalled": "是否调用模型",
  "companion.activity.techTokensUsed": "消耗用量",
  "companion.activity.techGateCode": "拦截代码",
  "companion.activity.yes": "是",
  "companion.activity.no": "否",
  "companion.activity.policyToggle": "调整提醒设置",
  "companion.activity.policyIntervalLabel": "检查频率",
  "companion.activity.policyContactLabel": "提醒优先级",
  "companion.activity.policyContactInherit": "跟随全局设置",
  "companion.activity.policyContactPriority": "优先提醒",
  "companion.activity.policyBypassQuiet": "免打扰时段也提醒",
  "companion.activity.policySave": "保存设置",
  "companion.activity.policySaving": "保存中...",
  "companion.activity.policySaved": "已保存",
  "companion.activity.actionPause": "暂停",
  "companion.activity.actionResume": "恢复",
  "companion.activity.actionCheckNow": "立即检查",
  "companion.activity.actionChecking": "检查中...",
  "companion.activity.actionEnd": "结束跟进",
  "companion.activity.actionError": "刚才没能完成操作，请稍后再试。",
  "companion.activity.undoEnded": "已结束跟进「{title}」",
  "companion.activity.undoAction": "撤销",
  "companion.activity.expandDetails": "展开详情",
  "companion.activity.collapseDetails": "收起详情",
  "companion.activity.silent.no_new_signals": "未发现新异常",
  "companion.activity.silent.quiet_hours": "免打扰时段内，仅静默记录",
  "companion.activity.silent.cooldown": "同类提醒冷却中",
  "companion.activity.silent.daily_message_cap": "已达今日提醒上限",
  "companion.activity.silent.below_contact_threshold": "本次变化较轻，暂不打扰",
  "companion.activity.silent.false_alarm_verified": "核实后无需打扰",
  "companion.activity.silent.budget_capped": "已达今日额度",
  "companion.activity.silent.passive_lease": "只读模式",
  "companion.memory.searchPlaceholder": "搜索记住的内容...",
  "companion.memory.organizeButton": "整理历史记忆",
  "companion.memory.loading": "正在加载记忆...",
  "companion.memory.emptyAll": "还没有记下内容。",
  "companion.memory.emptySearch": "没有找到匹配的记忆。",
  "companion.memory.sectionAboutYou": "关于你",
  "companion.memory.sectionPreferences": "你的偏好",
  "companion.memory.sectionProjects": "你的项目",
  "companion.memory.sectionRecent": "最近的经历",
  "companion.memory.lockedBadge": "已锁定",
  "companion.memory.actionSource": "查看来源",
  "companion.memory.actionEdit": "纠正",
  "companion.memory.actionForget": "忘记",
  "companion.memory.actionSave": "保存",
  "companion.memory.actionCancel": "取消",
  "companion.memory.actionError": "刚才没能完成操作，请稍后再试。",
  "companion.memory.sourceLabel": "来源",
  "companion.memory.sourceTime": "记录时间",
  "companion.memory.sourceMethod": "整理方式",
  "companion.memory.sourceFromChat": "来自这段对话",
  "companion.memory.sourceFromAgy": "来自 Antigravity 会话",
  "companion.memory.sourceFromCodex": "来自 Codex 会话",
  "companion.memory.sourceFromDsh": "来自 DSH 会话",
  "companion.memory.sourceFromGithub": "来自 GitHub 动态",
  "companion.memory.sourceFromKb": "来自外部知识库",
  "companion.memory.sourceFromUser": "来自本人确认",
  "companion.memory.sourceFromLocal": "来自本地记录",
  "companion.memory.methodInline": "对话记住",
  "companion.memory.methodAuto": "自动整理",
  "companion.memory.methodDeep": "深度整理",
  "companion.memory.methodUserConfirmed": "本人确认",
  "companion.memory.sourceDetailsSummary": "查看原始引用与技术详情",
  "companion.memory.sourceRefLabel": "原始引用",
  "companion.memory.sourceExcerptLabel": "摘录",
  "companion.memory.sourceMethodCodeLabel": "处理标记",
  "companion.memory.remediationNotice": "已自动清理 {cleaned} 条旧记忆，归档 {archived} 条。",
  "companion.memory.remediationDismiss": "知道了",
  "companion.memory.distillTitle": "整理历史记忆",
  "companion.memory.distillClose": "关闭",
  "companion.memory.distillScopeLabel": "整理范围",
  "companion.memory.distillScopeDirty": "仅待整理记录",
  "companion.memory.distillScopeAll": "全部有效记录",
  "companion.memory.distillUseModelLabel": "使用智能提炼优化表述",
  "companion.memory.distillUseModelDisabledHint": "需先在「自定义」中开启智能记忆提炼。",
  "companion.memory.distillLoading": "正在生成预览...",
  "companion.memory.distillRuleCleanCount": "可免费清理 {count} 条",
  "companion.memory.distillModelCandidateCount": "待深度优化 {count} 条",
  "companion.memory.distillSkippedSummary": "已跳过：已锁定 {locked} 条 · 已忘记 {tombstone} 条 · 未变化 {unchanged} 条",
  "companion.memory.distillPreviewEmpty": "目前记忆已经很整洁，没有需要整理的记录。",
  "companion.memory.distillDiffClean": "清理",
  "companion.memory.distillDiffArchive": "归档",
  "companion.memory.distillDiffPolish": "优化",
  "companion.memory.distillDetailsSummary": "查看预计用量与备注",
  "companion.memory.distillEstimatedMax": "预计最多消耗 {tokens} 用量",
  "companion.memory.distillFallbackLabel": "回退说明",
  "companion.memory.distillConfirmApply": "确认整理",
  "companion.memory.distillApplying": "正在整理...",
  "companion.memory.distillAppliedSummary": "已完成整理，共处理 {count} 条记忆。",
  "companion.memory.distillUndoButton": "撤销本次整理",
  "companion.memory.distillUndoing": "正在撤销...",
  "companion.memory.distillUndoSuccess": "已撤销本次整理，恢复 {restored} 条记录。",
  "companion.memory.distillUndoWithConflicts": "已恢复 {restored} 条记录；跳过 {skipped} 条冲突项：{details}。",
  "companion.memory.conflictUserEdited": "手动修改过",
  "companion.memory.conflictUserLocked": "已锁定",
  "companion.memory.conflictForgotten": "已忘记",
  "companion.memory.conflictModifiedAfter": "整理后已更新",
  "companion.custom.displayNameLabel": "如何称呼你",
  "companion.custom.displayNamePlaceholder": "可选昵称",
  "companion.custom.replyStyleLabel": "性格与回复风格",
  "companion.custom.styleWarmConcise": "温暖简练",
  "companion.custom.styleDirectCalm": "冷静直接",
  "companion.custom.styleLively": "活泼陪伴",
  "companion.custom.styleNotePlaceholder": "可选：补充语气或表达偏好...",
  "companion.custom.intervalLabel": "后台检查频率",
  "companion.custom.interval15": "15 分钟",
  "companion.custom.interval30": "30 分钟",
  "companion.custom.interval60": "1 小时",
  "companion.custom.intervalCustom": "自定义",
  "companion.custom.intervalMinutesUnit": "分钟（5–1440）",
  "companion.custom.contactLevelLabel": "主动联系程度",
  "companion.custom.contactQuiet": "安静",
  "companion.custom.contactBalanced": "适中",
  "companion.custom.contactActive": "积极",
  "companion.custom.dailyCapLabel": "每日主动消息上限",
  "companion.custom.capDecrease": "减少每日上限",
  "companion.custom.capIncrease": "增加每日上限",
  "companion.custom.quietHoursLabel": "免打扰时段",
  "companion.custom.quietHoursToggle": "免打扰时段内暂停主动提醒",
  "companion.custom.quietHoursStart": "开始",
  "companion.custom.quietHoursEnd": "结束",
  "companion.custom.quietHoursHint": "免打扰期间仍会安静记录，不会弹消息打扰你。",
  "companion.custom.quietHoursInvalid": "请输入有效的 24 小时时间（HH:MM）。",
  "companion.custom.sourcesLabel": "数据来源授权",
  "companion.custom.bgWatchToggle": "后台持续留意已授权的数据来源",
  "companion.custom.sourceDsh": "DSH 本地对话",
  "companion.custom.sourceCodex": "Codex 本地记录",
  "companion.custom.sourceAgy": "AGY 本地记录",
  "companion.custom.sourceGithub": "GitHub 动态",
  "companion.custom.catchupIncomplete": "上次补查还没全部完成（待查 {pending} 项，失败 {failed} 项），下次打开会继续。",
  "companion.custom.kbLabel": "外部知识库",
  "companion.custom.kbEnableToggle": "启用本地 Markdown 知识库",
  "companion.custom.kbVaultDirLabel": "知识库目录路径",
  "companion.custom.kbVaultDirPlaceholder": "输入本地 Markdown 知识库目录",
  "companion.custom.kbVaultDirHint": "离开输入框后自动保存。",
  "companion.custom.kbModeLabel": "访问模式",
  "companion.custom.kbModeReadonly": "仅只读查阅",
  "companion.custom.kbModeCandidates": "允许经确认后写入候选笔记",
  "companion.custom.kbWriteAuthToggle": "授权将候选笔记写入 candidates/ 目录",
  "companion.custom.kbSyncHistoryTitle": "候选笔记记录",
  "companion.custom.kbSyncWritten": "已写入",
  "companion.custom.kbSyncRevoked": "已撤回",
  "companion.custom.kbActionRevoke": "撤回",
  "companion.custom.distillLabel": "智能记忆提炼",
  "companion.custom.distillEnableToggle": "允许在整理记忆时深度润色表述",
  "companion.custom.distillHint": "默认关闭。基础规则清理始终免费，且仅在你发起时执行。",
  "companion.custom.distillDailyCapLabel": "每日额度上限",
  "companion.custom.savedBadge": "已保存",
  "companion.custom.saveFailed": "没能保存这项修改，已恢复为原来的设置。",
  "companion.custom.advancedSummary": "高级设置",
  "companion.custom.showTechDetailsToggle": "显示执行过程与用量",
  "companion.custom.budgetHeading": "今日用量明细",
  "companion.custom.budgetProactive": "主动查看",
  "companion.custom.budgetDistill": "记忆整理",
  "companion.custom.budgetTokensUnit": "用量",
  "common.save": "保存",
  "common.cancel": "取消",
  "common.close": "关闭",
  "common.refresh": "刷新",
  "common.loading": "加载中...",
  "common.errorPrefix": "错误：",
  "settings.companionPanelHint": "称呼、性格风格、检查频率、主动联系程度、免打扰时段与数据来源请直接在大肥鱼右侧「自定义」中调整。",
  "settings.allowlistHint": "后台任务仅允许在以下显式授权的项目目录内读取或修改文件。",
  "settings.localeSectionTitle": "时区与界面语言",
  "settings.enginesHint": "检测本机可用的后台执行引擎，或按需填写自定义可执行文件路径。",
  "settings.invalidRedactionRegex": "无效的脱敏正则：{pattern}",
  "companion.unavailableTitle": "暂时无法连接到大肥鱼",
  "companion.unavailableBody": "后台伴侣服务刚刚没有响应。你的对话、记忆与设置仍安全保存在本地。",
  "companion.sessionConnectFailedTitle": "暂时未能挂载对话",
  "companion.sessionConnectFailedBody": "当前会话仍在初始化或连接已断开。可以先重试连接，或直接恢复会话继续对话。",
  "companion.retryAction": "重试连接",
  "companion.retrying": "正在重试...",
  "companion.diagnosticsToggle": "查看诊断信息",
  "companion.diagnosticsCopy": "复制诊断信息",
  "companion.diagnosticsCopied": "已复制",
  "companion.passiveBanner": "只读模式 — 另一个窗口（PID {pid}）当前持有控制权。",
  "companion.takeoverAction": "接管控制权",
  "companion.takingOver": "正在接管...",
  "companion.takeoverFailed": "另一个窗口仍在运行，暂时无法接管控制权。",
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
  companionState: CompanionPublicState | null
  companionLoading: boolean
  companionUnavailable: boolean
  companionError: string | null
  companionErrorCode: string | null
  companionErrorStatus: number | null
  lastCompanionSyncAt: string | null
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
  applySettings(next: SettingsState): void
  takeoverLease(): Promise<boolean>
  refreshCompanionState(
    signalOrOptions?: AbortSignal | RefreshOptions,
  ): Promise<CompanionPublicState | null>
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
    companionState: null,
    companionLoading: false,
    companionUnavailable: false,
    companionError: null,
    companionErrorCode: null,
    companionErrorStatus: null,
    lastCompanionSyncAt: null,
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
    const normalized: CompanionPublicState = {
      ...next,
      mode: 'companion',
    }
    const patch: Partial<DafeiyuStoreSnapshot> = {
      companionState: normalized,
      companionLoading: false,
      companionUnavailable: false,
      companionError: null,
      companionErrorCode: null,
      companionErrorStatus: null,
      lastCompanionSyncAt: new Date().toISOString(),
    }
    if (!hasLocalPanelUiOverride && normalized.uiPrefs) {
      patch.panelOpen = normalized.uiPrefs.panelOpen
      patch.panelWidthPx = clampStoredPanelWidth(normalized.uiPrefs.panelWidthPx)
    }
    update(patch)
    maybeLoadInitialHistory(normalized)
    if (normalized.activeSegmentId) {
      void refreshCompanionCardsInternal()
    }
  }

  async function refreshCompanionStateInternal(
    signal?: AbortSignal,
    expectedGen?: number,
    force = false,
  ): Promise<CompanionPublicState | null> {
    if (disposed || signal?.aborted) return null
    if (typeof opts.api.getCompanionState !== 'function') {
      if (expectedGen === undefined || expectedGen === companionGeneration) {
        update({
          companionState: null,
          companionLoading: false,
          companionUnavailable: true,
          companionError: 'Companion API unavailable',
          companionErrorCode: 'companion_unavailable',
          companionErrorStatus: 503,
        })
      }
      return null
    }
    if (!force && expectedGen === undefined && inFlightCompanionRefresh) {
      return inFlightCompanionRefresh.promise
    }

    const gen = expectedGen ?? ++companionGeneration
    update({ companionLoading: true })
    const op = (async (): Promise<CompanionPublicState | null> => {
      try {
        const data = await opts.api.getCompanionState(signal)
        if (disposed || gen !== companionGeneration) return null
        if (!isValidCompanionPublicState(data)) {
          update({
            companionState: null,
            companionLoading: false,
            companionUnavailable: true,
            companionError: 'Invalid companion state payload',
            companionErrorCode: 'invalid_payload',
            companionErrorStatus: null,
          })
          return null
        }
        commitCompanionState(data)
        return data
      } catch (err) {
        if (disposed || gen !== companionGeneration) return null
        if ((err as Error)?.name === 'AbortError') {
          update({ companionLoading: false })
          return null
        }
        const apiErr = err instanceof DafeiyuApiError ? err : null
        update({
          companionState: null,
          companionLoading: false,
          companionUnavailable: true,
          companionError: formatApiError(err),
          companionErrorCode: apiErr?.code ?? null,
          companionErrorStatus: apiErr?.status ?? null,
        })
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
          if (snapshot.companionState) {
            maybeLoadInitialHistory(snapshot.companionState)
          }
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
      if (snapshot.companionState) {
        maybeLoadInitialHistory(snapshot.companionState)
      }
    },
    applySettings(next) {
      if (disposed || !snapshot.bootstrap) return
      refreshGeneration += 1
      inFlightRefresh = null
      update({
        bootstrap: {
          ...snapshot.bootstrap,
          settings: next,
        },
      })
    },
    async takeoverLease() {
      if (disposed || typeof opts.api.takeoverLease !== 'function') return false
      const res = await opts.api.takeoverLease()
      if (disposed) return false
      if (res?.ok) {
        await Promise.allSettled([
          this.refresh({ force: true }),
          refreshCompanionStateInternal(undefined, undefined, true),
        ])
        return true
      }
      return false
    },
    refreshCompanionState(signalOrOptions) {
      const { signal, force } = parseRefreshArg(signalOrOptions)
      return refreshCompanionStateInternal(signal, undefined, force)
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
    async recoverCompanionSession() {
      if (disposed || typeof opts.api.recoverCompanionSession !== 'function') return false
      companionGeneration += 1
      inFlightCompanionRefresh = null
      await opts.api.recoverCompanionSession()
      if (disposed) return false
      historyLoadedForSegmentId = null
      const refreshed = await refreshCompanionStateInternal(undefined, undefined, true)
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
