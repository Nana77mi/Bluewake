import fs from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type {
  CompanionMeta,
  CompanionMode,
  CompanionSegment,
  KbConfigState,
  SilentReason,
  SourceConsentState,
} from '../shared/m3-schemas.js'
import type { ModelRef, TurnOrigin } from '../shared/schemas.js'
import { computeNextCheckAt } from './activity-view.js'
import { getOptionalService, type DshRuntimeAdapter, type DshSystemPromptService } from './adapter.js'
import {
  formatDateInTimezone,
  getMemoryDistillBudgetStatus,
  getProactiveBudgetStatus,
} from './budget.js'
import type { M3Store } from './m3-storage.js'
import { mountCompanionPolicy, type CompanionPolicyHost } from './policy.js'
import type { Sentinel } from './sentinel.js'
import type { DafeiyuStore } from './storage.js'

export interface CompanionHistoryMessage {
  id: string
  segmentSeq: number
  segmentSource: 'm3' | 'm2'
  role: 'user' | 'assistant' | 'notice'
  text: string
  time?: string
  seq: number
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
  replyStyle: CompanionMeta['replyStyle']
  checkIntervalMinutes: number
  proactiveContactLevel: CompanionMeta['proactiveContactLevel']
  dailyProactiveMessageCap: number
  quietHoursEnabled: boolean
  quietHours: CompanionMeta['quietHours']
  memoryDistill: CompanionMeta['memoryDistill']
  uiPrefs: CompanionMeta['uiPrefs']
  checkTelemetry: CompanionCheckTelemetry
  budgetStatus: CompanionBudgetStatus
  legacyRemediationSummary?: CompanionLegacyRemediationSummary
}

export interface CompanionEnsureResult {
  segment: CompanionSegment | null
  resumed: boolean
  recoveryError?: string
}

export interface CompanionUnifiedHistoryResult {
  messages: CompanionHistoryMessage[]
  hasMore: boolean
  nextBeforeSegmentSeq?: number
  nextBeforeSeq?: number
}

export interface CompanionRuntimeDeps {
  m3Store: M3Store
  legacyStore?: DafeiyuStore
  adapter: DshRuntimeAdapter
  companionCwd: string
  legacyWorkspaceDir?: string
  sentinel: Sentinel
  isLeaseOwner?: () => boolean
  getLeaseOwnerPid?: () => number | undefined
  getAllowlistRoots?: () => readonly string[]
  getModelRef?: () => ModelRef | undefined
  getSystemPromptText: () => Promise<string> | string
  getLiveSystemPromptText?: () => string
  registerCompanionTools?: (agentCtx: Context, sessionId: string) => () => void
  mountZeroPresetSupport?: (agentCtx: Context, sessionId: string) => Promise<void> | void
  onSegmentRotated?: (info: {
    previous: CompanionSegment | null
    active: CompanionSegment
    reason: 'auto_threshold' | 'manual' | 'recovery'
  }) => void
  onUnreadChanged?: (unreadCount: number) => void
  onUserTurnStart?: (sessionId: string) => void | Promise<void>
  getTimezone?: () => string
  isCheckActive?: () => boolean
  getLegacyRemediationSummary?: () => CompanionLegacyRemediationSummary | undefined
}

const DEFAULT_HISTORY_LIMIT = 20
const MAX_HISTORY_LIMIT = 100
const ALLOWED_USER_MESSAGE_KINDS = new Set([
  'user',
  'dafeiyu-proactive',
  'dafeiyu-task-result',
])
const ZERO_PRESET_SUPPORT_PACKAGES = [
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-tool-ask-user',
] as const

const DSH_AGENT_PKG = '@deepseek-ai/dsh-agent'
const DSH_SYSTEM_PROMPT_PKG = '@deepseek-ai/dsh-system-prompt'

export const PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT = [
  '## Active Turn Constraint (System Proactive Wakeup)',
  '- This is a background system-initiated wakeup turn. NEVER call `ask_user_question` or any other interactive question/form/prompt tool.',
  '- Deliver ONE single, concise, natural conversational message directly without calling interactive tools; if you need confirmation or a workspace choice from the user, ask in plain text at the end of your single reply so there are no tool-denial retries or duplicate bubbles.',
].join('\n')

interface DshAgentModule {
  installModelSelection?(agentCtx: Context): void
}

interface DshSystemPromptModule {
  PERSONA_PREFIX_SECTION?: string
}

interface DshExtendedSystemPromptService extends DshSystemPromptService {
  getSectionOrder?(name: string): number
  section(opts: {
    name: string
    order: number
    text: string | (() => string)
    interpolate?: boolean
    complete?: boolean
  }): () => void
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      const rec = block as Record<string, unknown>
      if ((rec.type === 'text' || rec.kind === 'text') && typeof rec.text === 'string') {
        return rec.text
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
    .trim()
}

function normalizeEventTime(rawTime: unknown): string | undefined {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    return new Date(rawTime).toISOString()
  }
  if (typeof rawTime === 'string' && rawTime.trim().length > 0) {
    return rawTime.trim()
  }
  return undefined
}

function parseSessionEventsToHistory(
  events: unknown[],
  segment: { sessionId: string; unifiedSeq: number; source: 'm3' | 'm2' },
): CompanionHistoryMessage[] {
  const out: CompanionHistoryMessage[] = []

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const rec = ev as Record<string, unknown>
    const seq = typeof rec.seq === 'number' && Number.isFinite(rec.seq) ? rec.seq : i
    const time = normalizeEventTime(rec.time)
    const data =
      rec.data && typeof rec.data === 'object'
        ? (rec.data as Record<string, unknown>)
        : undefined

    if (rec.type === 'user/message') {
      const source =
        data?.source && typeof data.source === 'object'
          ? (data.source as Record<string, unknown>)
          : rec.source && typeof rec.source === 'object'
            ? (rec.source as Record<string, unknown>)
            : undefined
      const kind = typeof source?.kind === 'string' ? source.kind : undefined
      if (!kind || !ALLOWED_USER_MESSAGE_KINDS.has(kind)) continue
      if (source?.form === 'reminder') continue

      if (kind === 'user') {
        const text = extractTextFromContent(data?.content ?? rec.content)
        if (!text) continue
        out.push({
          id: `${segment.sessionId}-${seq}`,
          segmentSeq: segment.unifiedSeq,
          segmentSource: segment.source,
          role: 'user',
          text,
          ...(time ? { time } : {}),
          seq,
        })
      } else {
        const summary = typeof source?.summary === 'string' ? source.summary.trim() : ''
        const text = summary || extractTextFromContent(data?.content ?? rec.content)
        if (!text) continue
        out.push({
          id: `${segment.sessionId}-${seq}`,
          segmentSeq: segment.unifiedSeq,
          segmentSource: segment.source,
          role: 'notice',
          text,
          ...(time ? { time } : {}),
          seq,
        })
      }
      continue
    }

    if (rec.type === 'assistant/message') {
      const dataMsg =
        data?.message && typeof data.message === 'object'
          ? (data.message as Record<string, unknown>)
          : undefined
      const rootMsg =
        rec.message && typeof rec.message === 'object'
          ? (rec.message as Record<string, unknown>)
          : undefined
      const rawContent = dataMsg?.content ?? data?.content ?? rootMsg?.content ?? rec.content
      const text = extractTextFromContent(rawContent)
      if (!text) continue
      out.push({
        id: `${segment.sessionId}-${seq}`,
        segmentSeq: segment.unifiedSeq,
        segmentSource: segment.source,
        role: 'assistant',
        text,
        ...(time ? { time } : {}),
        seq,
      })
    }
  }

  return out
}

async function mountDefaultZeroPresetSupport(agentCtx: Context): Promise<void> {
  const pluginFn = (agentCtx as unknown as { plugin?: (mod: unknown) => unknown }).plugin
  if (typeof pluginFn !== 'function') return

  for (const pkgName of ZERO_PRESET_SUPPORT_PACKAGES) {
    try {
      const mod = (await import(/* @vite-ignore */ pkgName)) as { default?: unknown }
      pluginFn.call(agentCtx, mod.default ?? mod)
    } catch {
      // Optional zero-preset support plugins may be unavailable in unit tests or older hosts.
    }
  }
}

const MAX_TURN_DEDUP_KEYS = 256

interface TurnDedupState {
  objects: WeakSet<object>
  keys: Set<string>
}

interface PendingNoticeToken {
  cancelled: boolean
  consumed: boolean
}

interface CompanionTurnState {
  activeTurnOrigin: 'idle' | 'user' | 'system'
  pendingNotices: PendingNoticeToken[]
  preFlippedSystem: boolean
  seenSessionEventChannel: boolean
  latestUserUtterance?: string
  currentTurnNumber?: number
  pendingPreStartMessage: boolean
  pendingPreStartTurnNumber?: number
  lastClosedTurnOrigin?: {
    origin: TurnOrigin
    dedupKey: string | null
    atMs: number
  }
}

type TurnEventChannel = 'session/event' | 'direct'

function buildUserMessageDedupKey(sessionId: string, eventObj: unknown): string | null {
  if (!eventObj || typeof eventObj !== 'object') return null
  const rec = eventObj as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : undefined
  const idPart = rec.eventId ?? data?.eventId ?? rec.id ?? data?.id
  if (typeof idPart === 'string' || typeof idPart === 'number') {
    return `${sessionId}:id:${String(idPart)}`
  }
  const seqVal = rec.seq ?? data?.seq
  if (typeof seqVal === 'number' || typeof seqVal === 'string') {
    return `${sessionId}:seq:${String(seqVal)}`
  }
  return null
}

function isDuplicateEventWithKey(
  state: TurnDedupState,
  eventObj: unknown,
  key: string | null,
): boolean {
  if (eventObj && typeof eventObj === 'object') {
    if (state.objects.has(eventObj)) return true
    state.objects.add(eventObj)
  }
  if (!key) return false
  if (state.keys.has(key)) return true
  if (state.keys.size >= MAX_TURN_DEDUP_KEYS) {
    const oldest = state.keys.values().next().value
    if (oldest !== undefined) state.keys.delete(oldest)
  }
  state.keys.add(key)
  return false
}

function extractEventTurnNumber(eventObj: unknown): number | undefined {
  if (!eventObj || typeof eventObj !== 'object') return undefined
  const rec = eventObj as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : undefined
  const raw = rec.turn ?? data?.turn
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return raw
  }
  return undefined
}

function isReminderSource(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false
  const source = (obj as Record<string, unknown>).source
  if (!source || typeof source !== 'object') return false
  return (source as Record<string, unknown>).form === 'reminder'
}

function isReminderEvent(eventObj: unknown): boolean {
  if (!eventObj || typeof eventObj !== 'object') return false
  const rec = eventObj as Record<string, unknown>
  return (
    isReminderSource(rec) ||
    isReminderSource(rec.data) ||
    isReminderSource(rec.trigger) ||
    isReminderSource(rec.message) ||
    (rec.data && typeof rec.data === 'object'
      ? isReminderSource((rec.data as Record<string, unknown>).trigger) ||
        isReminderSource((rec.data as Record<string, unknown>).message)
      : false)
  )
}

function extractUserMessageSource(eventObj: unknown): Record<string, unknown> | undefined {
  if (!eventObj || typeof eventObj !== 'object') return undefined
  const rec = eventObj as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : undefined
  if (data?.source && typeof data.source === 'object') return data.source as Record<string, unknown>
  if (rec.source && typeof rec.source === 'object') return rec.source as Record<string, unknown>
  if (data?.message && typeof data.message === 'object') {
    const msg = data.message as Record<string, unknown>
    if (msg.source && typeof msg.source === 'object') return msg.source as Record<string, unknown>
  }
  return undefined
}

function extractUserMessageText(eventObj: unknown): string {
  if (!eventObj || typeof eventObj !== 'object') return ''
  const rec = eventObj as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : undefined
  const dataMsg =
    data?.message && typeof data.message === 'object'
      ? (data.message as Record<string, unknown>)
      : undefined
  const rootMsg =
    rec.message && typeof rec.message === 'object'
      ? (rec.message as Record<string, unknown>)
      : undefined
  const dataTrigger =
    data?.trigger && typeof data.trigger === 'object'
      ? (data.trigger as Record<string, unknown>)
      : undefined
  const rawContent =
    data?.content ??
    rec.content ??
    dataMsg?.content ??
    rootMsg?.content ??
    data?.text ??
    rec.text ??
    dataTrigger?.content
  return extractTextFromContent(rawContent)
}

function buildTurnEventDedupKey(sessionId: string, eventObj: unknown): string | null {
  if (!eventObj || typeof eventObj !== 'object') return null
  const rec = eventObj as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : undefined
  const turnVal = rec.turn ?? data?.turn ?? rec.turnId ?? data?.turnId
  if (typeof turnVal === 'number' || typeof turnVal === 'string') {
    return `${sessionId}:turn:${String(turnVal)}`
  }
  const idPart = rec.eventId ?? data?.eventId ?? rec.id ?? data?.id
  if (typeof idPart === 'string' || typeof idPart === 'number') {
    return `${sessionId}:id:${String(idPart)}`
  }
  const seqVal = rec.seq ?? data?.seq
  if (typeof seqVal === 'number' || typeof seqVal === 'string') {
    return `${sessionId}:seq:${String(seqVal)}`
  }
  return null
}

function isDuplicateTurnEvent(
  state: TurnDedupState,
  sessionId: string,
  eventObj: unknown,
): boolean {
  if (eventObj && typeof eventObj === 'object') {
    if (state.objects.has(eventObj)) return true
    state.objects.add(eventObj)
  }
  const key = buildTurnEventDedupKey(sessionId, eventObj)
  if (!key) return false
  if (state.keys.has(key)) return true
  if (state.keys.size >= MAX_TURN_DEDUP_KEYS) {
    const oldest = state.keys.values().next().value
    if (oldest !== undefined) state.keys.delete(oldest)
  }
  state.keys.add(key)
  return false
}

function readSourceKind(obj: unknown): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  const source = (obj as Record<string, unknown>).source
  if (!source || typeof source !== 'object') return undefined
  const kind = (source as Record<string, unknown>).kind
  return typeof kind === 'string' && kind.trim() ? kind.trim() : undefined
}

function extractTurnSourceKind(eventObj: unknown): string | undefined {
  if (!eventObj || typeof eventObj !== 'object') return undefined
  const rec = eventObj as Record<string, unknown>
  return (
    readSourceKind(rec) ??
    readSourceKind(rec.data) ??
    readSourceKind(rec.trigger) ??
    readSourceKind(rec.message) ??
    (rec.data && typeof rec.data === 'object'
      ? readSourceKind((rec.data as Record<string, unknown>).trigger) ??
        readSourceKind((rec.data as Record<string, unknown>).message)
      : undefined)
  )
}

function isSystemNoticeSourceKind(kind: string | undefined): boolean {
  return kind === 'dafeiyu-proactive' || kind === 'dafeiyu-task-result'
}

function extractEventSessionId(arg0: unknown, fallbackSessionId: string): string {
  if (typeof arg0 === 'string') return arg0
  if (arg0 && typeof arg0 === 'object') {
    const rec = arg0 as Record<string, any>
    const id = rec.session?.id ?? rec.agent?.session?.id ?? rec.id
    if (typeof id === 'string' && id) return id
  }
  return fallbackSessionId
}

/**
 * Manages the M3 zero-preset `origin: 'side'` companion session lifecycle, single-flight
 * cold-restart recovery, safe explicit recovery, cross-segment cold history reading, and
 * proactive notice / silent receipt delivery.
 */
export class CompanionRuntime {
  private readonly deps: CompanionRuntimeDeps
  private ensureInFlight: Promise<CompanionEnsureResult> | null = null
  private transitionChain: Promise<void> = Promise.resolve()
  private resumedFromDisk = false
  private readonly turnStates = new Map<string, CompanionTurnState>()
  private readonly userTurnEpochs = new Map<string, { seq: number; startedAtMs: number }>()
  private readonly sessionInitialModelRefs = new Map<string, ModelRef>()
  private readonly turnStartDedup: TurnDedupState = { objects: new WeakSet<object>(), keys: new Set<string>() }
  private readonly turnEndDedup: TurnDedupState = { objects: new WeakSet<object>(), keys: new Set<string>() }
  private readonly userMessageDedup: TurnDedupState = { objects: new WeakSet<object>(), keys: new Set<string>() }

  constructor(deps: CompanionRuntimeDeps) {
    this.deps = deps
  }

  private getOrCreateTurnState(sessionId: string): CompanionTurnState {
    let state = this.turnStates.get(sessionId)
    if (!state) {
      state = {
        activeTurnOrigin: 'idle',
        pendingNotices: [],
        preFlippedSystem: false,
        seenSessionEventChannel: false,
        pendingPreStartMessage: false,
      }
      this.turnStates.set(sessionId, state)
    }
    return state
  }

  private clearUserUtterance(state: CompanionTurnState): void {
    state.latestUserUtterance = undefined
    state.pendingPreStartMessage = false
    state.pendingPreStartTurnNumber = undefined
  }

  private clearTurnTracking(sessionId: string): void {
    this.turnStates.delete(sessionId)
    this.userTurnEpochs.delete(sessionId)
    this.sessionInitialModelRefs.delete(sessionId)
  }

  /**
   * Synchronize a live companion session's model selection when the host default provider changes
   * (for example, pre-login `deepseek-official` transitioning to authenticated `deepseek-account`
   * after interactive sign-in), without overriding a user's manual model choice on the same provider.
   */
  syncSessionModelWithDefault(
    sessionId: string,
    opts?: { forceProviderHeal?: boolean },
  ): boolean {
    const liveDefault = this.deps.getModelRef?.()
    if (!liveDefault?.provider || !liveDefault?.model) return false
    const agent = this.deps.adapter.getAgent(sessionId)
    if (!agent?.model?.select) return false
    const current = agent.model.current?.()
    if (
      current &&
      current.provider === liveDefault.provider &&
      current.model === liveDefault.model &&
      (current.reasoningEffort ?? undefined) === (liveDefault.reasoningEffort ?? undefined)
    ) {
      return false
    }
    const providerChanged = !current || current.provider !== liveDefault.provider
    if (!providerChanged) return false
    const initial = this.sessionInitialModelRefs.get(sessionId)
    const currentMatchesInitial = Boolean(
      current &&
        initial &&
        current.provider === initial.provider &&
        current.model === initial.model &&
        (current.reasoningEffort ?? undefined) === (initial.reasoningEffort ?? undefined),
    )
    const isPreLoginOfficialFallback =
      current?.provider === 'deepseek-official' && liveDefault.provider !== 'deepseek-official'
    if (
      !current ||
      currentMatchesInitial ||
      isPreLoginOfficialFallback ||
      opts?.forceProviderHeal === true
    ) {
      try {
        agent.model.select({
          provider: liveDefault.provider,
          model: liveDefault.model,
          ...(liveDefault.reasoningEffort ? { reasoningEffort: liveDefault.reasoningEffort } : {}),
        })
        this.sessionInitialModelRefs.set(sessionId, { ...liveDefault })
        return true
      } catch {
        return false
      }
    }
    return false
  }

  private bumpUserTurnEpoch(sessionId: string, explicitTurn?: number): number {
    const prev = this.userTurnEpochs.get(sessionId)
    const seg = this.deps.m3Store.table('companion_segments').get(sessionId)
    const persistedFloor = typeof seg?.turnCount === 'number' && Number.isFinite(seg.turnCount) ? seg.turnCount : 0
    const nextSeq =
      explicitTurn !== undefined
        ? Math.max(prev?.seq ?? 0, persistedFloor, explicitTurn)
        : Math.max(prev?.seq ?? 0, persistedFloor) + 1
    this.userTurnEpochs.set(sessionId, {
      seq: nextSeq,
      startedAtMs: Date.now(),
    })
    if (seg && nextSeq > persistedFloor) {
      void Promise.resolve(
        this.deps.m3Store.table('companion_segments').put(sessionId, {
          ...seg,
          turnCount: nextSeq,
        }),
      ).catch(() => {})
    }
    return nextSeq
  }

  /** Return the current interactive user turn epoch (`seq` increments on every new user turn). */
  getCurrentTurnEpoch(sessionId: string): { seq: number; startedAtMs: number } {
    return this.userTurnEpochs.get(sessionId) ?? { seq: 0, startedAtMs: 0 }
  }

  /** Return the host-captured utterance from the active user turn (never writable by tools/LLM). */
  getLatestUserUtterance(sessionId: string): string | undefined {
    const state = this.turnStates.get(sessionId)
    if (!state || state.activeTurnOrigin === 'system') return undefined
    if (state.activeTurnOrigin === 'idle' && !state.pendingPreStartMessage) return undefined
    return state.latestUserUtterance
  }

  /** Return the active interactive turn number for anchoring chat cards such as commitment receipts. */
  getCurrentTurnNumber(sessionId: string): number | undefined {
    const state = this.turnStates.get(sessionId)
    if (!state || state.activeTurnOrigin !== 'user') return undefined
    return state.currentTurnNumber
  }

  /** Capture or clear `latestUserUtterance` from a real host `user/message` event. */
  handleUserMessage(
    sessionId: string,
    eventObj?: unknown,
    channel: TurnEventChannel = 'session/event',
  ): void {
    const state = this.getOrCreateTurnState(sessionId)
    const dedupKey = buildUserMessageDedupKey(sessionId, eventObj)
    if (channel === 'session/event') {
      state.seenSessionEventChannel = true
    } else if (state.seenSessionEventChannel && dedupKey === null) {
      return
    }
    if (eventObj !== undefined && isDuplicateEventWithKey(this.userMessageDedup, eventObj, dedupKey)) {
      return
    }

    const source = extractUserMessageSource(eventObj)
    const kind = typeof source?.kind === 'string' && source.kind.trim() ? source.kind.trim() : undefined
    if (
      source?.form === 'reminder' ||
      Boolean(kind && kind !== 'user') ||
      isSystemNoticeSourceKind(kind) ||
      state.activeTurnOrigin === 'system'
    ) {
      this.clearUserUtterance(state)
      return
    }
    if (kind !== 'user') {
      return
    }

    const text = extractUserMessageText(eventObj)
    const turnNum = extractEventTurnNumber(eventObj)
    state.latestUserUtterance = text || undefined
    if (turnNum !== undefined) {
      state.currentTurnNumber = turnNum
    }
    if (state.activeTurnOrigin === 'idle') {
      state.pendingPreStartMessage = Boolean(text)
      state.pendingPreStartTurnNumber = turnNum
    }
  }

  private beginProactiveTurn(sessionId: string): () => void {
    const state = this.getOrCreateTurnState(sessionId)
    const token: PendingNoticeToken = { cancelled: false, consumed: false }
    state.pendingNotices.push(token)
    if (state.activeTurnOrigin === 'idle') {
      this.clearUserUtterance(state)
      state.currentTurnNumber = undefined
      state.preFlippedSystem = true
      this.deps.adapter.setTurnOrigin(sessionId, 'system')
    }

    let rolledBack = false
    return () => {
      if (rolledBack) return
      rolledBack = true
      token.cancelled = true
      const idx = state.pendingNotices.indexOf(token)
      if (idx !== -1) {
        state.pendingNotices.splice(idx, 1)
      }
      if (
        !token.consumed &&
        state.activeTurnOrigin !== 'system' &&
        state.pendingNotices.length === 0
      ) {
        state.preFlippedSystem = false
        this.deps.adapter.setTurnOrigin(sessionId, 'user')
      }
    }
  }

  /** Reconcile companion `turnOrigin` when a `turn/start` event arrives. */
  handleTurnStart(
    sessionId: string,
    eventObj?: unknown,
    channel: TurnEventChannel = 'session/event',
  ): void {
    const state = this.getOrCreateTurnState(sessionId)
    if (channel === 'session/event') {
      state.seenSessionEventChannel = true
    } else if (state.seenSessionEventChannel && buildTurnEventDedupKey(sessionId, eventObj) === null) {
      return
    }
    if (eventObj !== undefined && isDuplicateTurnEvent(this.turnStartDedup, sessionId, eventObj)) {
      return
    }

    if (isReminderEvent(eventObj)) {
      this.clearUserUtterance(state)
      state.currentTurnNumber = undefined
      return
    }

    const sourceKind = extractTurnSourceKind(eventObj)
    const eventTurn = extractEventTurnNumber(eventObj)
    const canKeepPreStartUtterance =
      state.activeTurnOrigin === 'idle' &&
      state.pendingPreStartMessage &&
      (eventTurn === undefined ||
        state.pendingPreStartTurnNumber === undefined ||
        eventTurn === state.pendingPreStartTurnNumber)

    if (sourceKind === 'user') {
      const payloadText = extractUserMessageText(eventObj)
      if (payloadText) {
        state.latestUserUtterance = payloadText
      } else if (!canKeepPreStartUtterance) {
        state.latestUserUtterance = undefined
      }
      state.pendingPreStartMessage = false
      state.pendingPreStartTurnNumber = undefined
      state.activeTurnOrigin = 'user'
      state.preFlippedSystem = false
      const epochSeq = this.bumpUserTurnEpoch(sessionId, eventTurn)
      state.currentTurnNumber = eventTurn ?? epochSeq
      // Preserve queued proactive notices so finishing this user turn never drops them.
      this.deps.adapter.setTurnOrigin(sessionId, 'user')
      void Promise.resolve(this.deps.onUserTurnStart?.(sessionId)).catch(() => {})
      return
    }
    if (isSystemNoticeSourceKind(sourceKind) || Boolean(sourceKind && sourceKind !== 'user')) {
      this.clearUserUtterance(state)
      state.currentTurnNumber = undefined
      if (isSystemNoticeSourceKind(sourceKind)) {
        const nextToken = state.pendingNotices.shift()
        if (nextToken) nextToken.consumed = true
      }
      state.activeTurnOrigin = 'system'
      state.preFlippedSystem = false
      this.deps.adapter.setTurnOrigin(sessionId, 'system')
      return
    }
    if (state.activeTurnOrigin === 'idle' && state.pendingNotices.length > 0) {
      this.clearUserUtterance(state)
      state.currentTurnNumber = undefined
      const nextToken = state.pendingNotices.shift()
      if (nextToken) nextToken.consumed = true
      state.activeTurnOrigin = 'system'
      state.preFlippedSystem = false
      this.deps.adapter.setTurnOrigin(sessionId, 'system')
      return
    }
    if (state.activeTurnOrigin === 'idle') {
      if (!canKeepPreStartUtterance) {
        state.latestUserUtterance = undefined
      }
      state.pendingPreStartMessage = false
      state.pendingPreStartTurnNumber = undefined
      state.activeTurnOrigin = 'user'
      state.preFlippedSystem = false
      const epochSeq = this.bumpUserTurnEpoch(sessionId, eventTurn)
      state.currentTurnNumber = eventTurn ?? epochSeq
      this.deps.adapter.setTurnOrigin(sessionId, 'user')
      void Promise.resolve(this.deps.onUserTurnStart?.(sessionId)).catch(() => {})
    }
  }

  /** Restore companion `turnOrigin` to `'user'` once the last proactive `system` turn ends. */
  handleTurnEnd(
    sessionId: string,
    eventObj?: unknown,
    channel: TurnEventChannel = 'session/event',
  ): void {
    const state = this.getOrCreateTurnState(sessionId)
    if (channel === 'session/event') {
      state.seenSessionEventChannel = true
    } else if (state.seenSessionEventChannel && buildTurnEventDedupKey(sessionId, eventObj) === null) {
      return
    }
    if (eventObj !== undefined && isDuplicateTurnEvent(this.turnEndDedup, sessionId, eventObj)) {
      return
    }

    // Always clear host-captured user utterance and turnNumber on turn end to prevent cross-turn residue.
    this.clearUserUtterance(state)
    state.currentTurnNumber = undefined

    const closedOrigin: TurnOrigin =
      state.activeTurnOrigin === 'system'
        ? 'system'
        : state.activeTurnOrigin === 'user'
          ? 'user'
          : state.preFlippedSystem
            ? 'system'
            : (this.deps.adapter.resolveOwnership(sessionId)?.turnOrigin ?? 'user')
    state.lastClosedTurnOrigin = {
      origin: closedOrigin,
      dedupKey: buildTurnEventDedupKey(sessionId, eventObj),
      atMs: Date.now(),
    }

    // Self-heal pre-login provider mismatch if the turn ended with a missing credential error.
    if (eventObj && typeof eventObj === 'object') {
      const serialized = JSON.stringify(eventObj)
      if (/MISSING_CREDENTIAL|no API key for provider route/i.test(serialized)) {
        this.syncSessionModelWithDefault(sessionId, { forceProviderHeal: true })
      }
    }

    if (state.activeTurnOrigin === 'user') {
      state.activeTurnOrigin = 'idle'
      state.preFlippedSystem = false
      // Never let a finishing user turn consume a queued proactive notice slot.
      this.deps.adapter.setTurnOrigin(sessionId, 'user')
      return
    }
    if (state.activeTurnOrigin === 'system') {
      state.activeTurnOrigin = 'idle'
      if (state.pendingNotices.length > 0) {
        state.preFlippedSystem = true
        this.deps.adapter.setTurnOrigin(sessionId, 'system')
      } else {
        state.preFlippedSystem = false
        this.deps.adapter.setTurnOrigin(sessionId, 'user')
      }
      return
    }
    if (state.preFlippedSystem && state.pendingNotices.length > 0) {
      const nextToken = state.pendingNotices.shift()
      if (nextToken) nextToken.consumed = true
      if (state.pendingNotices.length > 0) {
        state.preFlippedSystem = true
        this.deps.adapter.setTurnOrigin(sessionId, 'system')
      } else {
        state.preFlippedSystem = false
        this.deps.adapter.setTurnOrigin(sessionId, 'user')
      }
    }
  }

  /**
   * Return the true `TurnOrigin` of a turn ending on `sessionId` even after `handleTurnEnd`
   * has reset the live ownership back to `'user'`, preventing proactive system turns from
   * being miscounted as interactive user tokens.
   */
  getTurnOriginForTurnEnd(sessionId: string, eventObj?: unknown): TurnOrigin {
    const state = this.turnStates.get(sessionId)
    if (state) {
      if (state.activeTurnOrigin === 'system' || state.activeTurnOrigin === 'user') {
        return state.activeTurnOrigin
      }
      if (state.lastClosedTurnOrigin) {
        const key = buildTurnEventDedupKey(sessionId, eventObj)
        if (
          (key !== null && state.lastClosedTurnOrigin.dedupKey === key) ||
          Date.now() - state.lastClosedTurnOrigin.atMs < 5_000
        ) {
          return state.lastClosedTurnOrigin.origin
        }
      }
    }
    return this.deps.adapter.resolveOwnership(sessionId)?.turnOrigin ?? 'user'
  }

  listSegments(): CompanionSegment[] {
    return this.deps.m3Store
      .table('companion_segments')
      .list()
      .sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt))
  }

  getActiveSegment(): CompanionSegment | undefined {
    const activeId = this.deps.m3Store.getCompanionMeta().activeCompanionSegmentId
    if (!activeId) return undefined
    return this.listSegments().find((s) => s.id === activeId || s.sessionId === activeId)
  }

  isActiveCompanionSession(sessionId: string): boolean {
    return this.getActiveSegment()?.sessionId === sessionId
  }

  isArchivedCompanionSession(sessionId: string): boolean {
    const seg = this.listSegments().find((s) => s.sessionId === sessionId)
    return seg?.status === 'archived' || seg?.status === 'corrupt'
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const op = this.transitionChain.then(fn, fn)
    this.transitionChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  private buildPolicyHost(): CompanionPolicyHost {
    return {
      sentinel: this.deps.sentinel,
      getSentinelEnv: () => this.deps.adapter.getSentinelEnv(),
      resolveOwnership: (sessionId, agent) => this.deps.adapter.resolveOwnership(sessionId, agent),
      getCompanionGuardOptions: () => ({
        allowCua: false,
        allowlistRoots: this.deps.getAllowlistRoots?.() ?? [this.deps.companionCwd],
        targetWorkspace: this.deps.companionCwd,
      }),
      isLeaseOwner: this.deps.isLeaseOwner,
      getLeaseOwnerPid: this.deps.getLeaseOwnerPid,
      isActiveCompanionSession: (sessionId) => this.isActiveCompanionSession(sessionId),
      trackAgentDisposer: (sessionId, disposer) =>
        this.deps.adapter.trackAgentDisposer(sessionId, disposer),
    }
  }

  private buildZeroPresetSetup(sessionId: string) {
    return async (agentCtx: Context) => {
      // Register ownership before guards/tools so the earliest call observes valid scope.
      this.deps.adapter.registerOwnership(sessionId, {
        role: 'steward',
        turnOrigin: 'user',
        accessMode: 'workspace-write',
        cwd: this.deps.companionCwd,
        permissionTier: 'workspace-write',
      })

      try {
        const agentMod = (await import(/* @vite-ignore */ DSH_AGENT_PKG)) as Partial<DshAgentModule>
        agentMod.installModelSelection?.(agentCtx)
      } catch {
        // Optional outside full DSH runtime.
      }

      let cachedPromptText = await this.deps.getSystemPromptText()
      let refreshInFlight = false
      const sysPrompt = getOptionalService<DshExtendedSystemPromptService>(agentCtx, 'systemPrompt')
      if (sysPrompt && typeof sysPrompt.section === 'function') {
        let sectionName = 'deployment.persona.prefix'
        try {
          const spMod = (await import(
            /* @vite-ignore */ DSH_SYSTEM_PROMPT_PKG
          )) as Partial<DshSystemPromptModule>
          if (typeof spMod.PERSONA_PREFIX_SECTION === 'string' && spMod.PERSONA_PREFIX_SECTION) {
            sectionName = spMod.PERSONA_PREFIX_SECTION
          }
        } catch {
          // Use canonical default section name when host package is not resolvable.
        }
        const order =
          typeof sysPrompt.getSectionOrder === 'function'
            ? sysPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')
            : 10
        const disposePrompt = sysPrompt.section({
          name: sectionName,
          order,
          text: () => {
            let baseText: string
            if (this.deps.getLiveSystemPromptText) {
              baseText = this.deps.getLiveSystemPromptText()
            } else {
              const next = this.deps.getSystemPromptText()
              if (typeof next === 'string') {
                cachedPromptText = next
                baseText = next
              } else {
                if (!refreshInFlight) {
                  refreshInFlight = true
                  void next.then(
                    (val) => {
                      cachedPromptText = val
                      refreshInFlight = false
                    },
                    () => {
                      refreshInFlight = false
                    },
                  )
                }
                baseText = cachedPromptText
              }
            }
            const turnOrigin = this.deps.adapter.resolveOwnership(sessionId)?.turnOrigin
            if (turnOrigin === 'system') {
              return `${baseText}\n\n${PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT}`
            }
            return baseText
          },
          complete: false,
        })
        if (typeof disposePrompt === 'function') {
          this.deps.adapter.trackAgentDisposer(sessionId, disposePrompt)
        }
      }

      if (this.deps.mountZeroPresetSupport) {
        await this.deps.mountZeroPresetSupport(agentCtx, sessionId)
      } else {
        await mountDefaultZeroPresetSupport(agentCtx)
      }

      mountCompanionPolicy(agentCtx, this.buildPolicyHost(), sessionId)

      if (typeof agentCtx.on === 'function') {
        const onAgentEvent = agentCtx.on.bind(agentCtx) as (
          eventName: string,
          listener: (...args: any[]) => any,
        ) => () => boolean
        const offSessionEvt = onAgentEvent(
          'session/event',
          (session: { id?: string } | undefined, evt: any) => {
            if ((session?.id ?? sessionId) !== sessionId) return
            if (evt?.type === 'turn/start') {
              this.handleTurnStart(sessionId, evt, 'session/event')
            } else if (evt?.type === 'user/message') {
              this.handleUserMessage(sessionId, evt, 'session/event')
            } else if (evt?.type === 'turn/end') {
              this.handleTurnEnd(sessionId, evt, 'session/event')
            }
          },
        )
        const offTurnStart = onAgentEvent('turn/start', (arg0: unknown, arg1: unknown) => {
          if (extractEventSessionId(arg0, sessionId) !== sessionId) return
          this.handleTurnStart(sessionId, arg1 ?? arg0, 'direct')
        })
        const offUserMessage = onAgentEvent('user/message', (arg0: unknown, arg1: unknown) => {
          if (extractEventSessionId(arg0, sessionId) !== sessionId) return
          this.handleUserMessage(sessionId, arg1 ?? arg0, 'direct')
        })
        const offTurnEnd = onAgentEvent('turn/end', (arg0: unknown, arg1: unknown) => {
          if (extractEventSessionId(arg0, sessionId) !== sessionId) return
          this.handleTurnEnd(sessionId, arg1 ?? arg0, 'direct')
        })
        this.deps.adapter.trackAgentDisposer(sessionId, () => {
          this.clearTurnTracking(sessionId)
          for (const off of [offSessionEvt, offTurnStart, offUserMessage, offTurnEnd]) {
            try {
              off()
            } catch {
              // Best-effort cleanup
            }
          }
        })
      }

      if (this.deps.registerCompanionTools) {
        const disposeTools = this.deps.registerCompanionTools(agentCtx, sessionId)
        if (typeof disposeTools === 'function') {
          this.deps.adapter.trackAgentDisposer(sessionId, disposeTools)
        }
      }
    }
  }

  private getNextSegmentSeq(): number {
    let maxSeq = 0
    for (const seg of this.listSegments()) {
      if (seg.seq > maxSeq) maxSeq = seg.seq
    }
    return maxSeq + 1
  }

  private async createFreshSegment(seq: number): Promise<CompanionSegment> {
    await fs.mkdir(this.deps.companionCwd, { recursive: true }).catch(() => {})
    const sessionId = createId('cmp')

    const initialModelRef = this.deps.getModelRef?.()
    try {
      await this.deps.adapter.createCompanionSideSession({
        sessionId,
        cwd: this.deps.companionCwd,
        title: '大肥鱼',
        modelRef: initialModelRef,
        setup: this.buildZeroPresetSetup(sessionId),
      })
      if (initialModelRef?.provider && initialModelRef?.model) {
        this.sessionInitialModelRefs.set(sessionId, { ...initialModelRef })
      }
    } catch (err) {
      this.deps.adapter.unregisterOwnership(sessionId)
      throw err
    }

    const segment: CompanionSegment = {
      id: sessionId,
      seq,
      sessionId,
      origin: 'side',
      status: 'active',
      createdAt: new Date().toISOString(),
      turnCount: 0,
    }

    await this.deps.m3Store.table('companion_segments').put(segment.id, segment)
    await this.deps.m3Store.updateCompanionMeta((cur) => {
      const next = { ...cur, activeCompanionSegmentId: segment.id }
      delete next.lastRecoveryError
      return next
    })

    return segment
  }

  /**
   * Ensure the active `origin: 'side'` companion session is live using a single-flight mutex.
   * On cold-restart resume failure, records `lastRecoveryError` without overwriting
   * `activeCompanionSegmentId` or silently creating a blank session.
   */
  ensureActiveSession(): Promise<CompanionEnsureResult> {
    if (this.ensureInFlight) {
      return this.ensureInFlight
    }
    const op = this.runSerialized(() => this.ensureActiveSessionImpl()).finally(() => {
      if (this.ensureInFlight === op) {
        this.ensureInFlight = null
      }
    })
    this.ensureInFlight = op
    return op
  }

  private async ensureActiveSessionImpl(): Promise<CompanionEnsureResult> {
    const meta = this.deps.m3Store.getCompanionMeta()
    const activeId = meta.activeCompanionSegmentId

    if (activeId) {
      const existingSeg = this.listSegments().find(
        (s) => s.id === activeId || s.sessionId === activeId,
      )
      if (!existingSeg) {
        const message = `Active companion segment "${activeId}" was not found in companion_segments`
        await this.deps.m3Store.updateCompanionMeta((cur) => ({
          ...cur,
          lastRecoveryError: message,
        }))
        return { segment: null, resumed: false, recoveryError: message }
      }

      if (this.deps.adapter.getAgent(existingSeg.sessionId)) {
        this.syncSessionModelWithDefault(existingSeg.sessionId)
        return { segment: existingSeg, resumed: this.resumedFromDisk }
      }

      const resumeModelRef = this.deps.getModelRef?.()
      try {
        await this.deps.adapter.resumeCompanionSideSession({
          sessionId: existingSeg.sessionId,
          modelRef: resumeModelRef,
          setup: this.buildZeroPresetSetup(existingSeg.sessionId),
        })
        if (resumeModelRef?.provider && resumeModelRef?.model) {
          this.sessionInitialModelRefs.set(existingSeg.sessionId, { ...resumeModelRef })
        }
        this.syncSessionModelWithDefault(existingSeg.sessionId)
        this.resumedFromDisk = true
        if (meta.lastRecoveryError !== undefined) {
          await this.deps.m3Store.updateCompanionMeta((cur) => {
            const next = { ...cur }
            delete next.lastRecoveryError
            return next
          })
        }
        return { segment: existingSeg, resumed: true }
      } catch (err) {
        this.deps.adapter.unregisterOwnership(existingSeg.sessionId)
        const message = err instanceof Error ? err.message : String(err)
        await this.deps.m3Store.updateCompanionMeta((cur) => ({
          ...cur,
          lastRecoveryError: message,
        }))
        return { segment: existingSeg, resumed: false, recoveryError: message }
      }
    }

    const segment = await this.createFreshSegment(this.getNextSegmentSeq())
    this.resumedFromDisk = false
    return { segment, resumed: false }
  }

  /**
   * Explicitly recover from a broken persisted segment: marks old segment `corrupt`,
   * clears `lastRecoveryError`, and creates a fresh `origin: 'side'` segment.
   */
  async recoverWithNewSegment(): Promise<CompanionSegment> {
    return this.runSerialized(async () => {
      const previous = this.getActiveSegment() ?? null
      const nextSeq = this.getNextSegmentSeq()
      const fresh = await this.createFreshSegment(nextSeq)

      if (previous && previous.id !== fresh.id) {
        await this.deps.m3Store
          .table('companion_segments')
          .update(previous.id, (cur) => ({
            ...cur,
            status: 'corrupt',
            archivedAt: cur.archivedAt ?? new Date().toISOString(),
          }))
          .catch(() => {})
        await this.deps.adapter.disposeAgentHandle(previous.sessionId)
        this.deps.adapter.unregisterOwnership(previous.sessionId)
        this.clearTurnTracking(previous.sessionId)
      }

      this.resumedFromDisk = false
      this.deps.onSegmentRotated?.({ previous, active: fresh, reason: 'recovery' })
      return fresh
    })
  }

  /** Archive the current segment and create a fresh `origin: 'side'` segment with next `seq`. */
  async rotateCompanionSegment(
    reason: 'auto_threshold' | 'manual' | 'recovery',
    handoffSummary?: string,
  ): Promise<CompanionSegment> {
    return this.runSerialized(async () => {
      const previous = this.getActiveSegment() ?? null
      const nextSeq = this.getNextSegmentSeq()
      const fresh = await this.createFreshSegment(nextSeq)

      if (previous && previous.id !== fresh.id) {
        const archivedAt = new Date().toISOString()
        await this.deps.m3Store
          .table('companion_segments')
          .update(previous.id, (cur) => ({
            ...cur,
            status: reason === 'recovery' ? 'corrupt' : 'archived',
            archivedAt,
            ...(handoffSummary !== undefined ? { handoffSummary } : {}),
          }))
        await this.deps.adapter.disposeAgentHandle(previous.sessionId)
        this.deps.adapter.unregisterOwnership(previous.sessionId)
        this.clearTurnTracking(previous.sessionId)
      }

      this.resumedFromDisk = false
      this.deps.onSegmentRotated?.({ previous, active: fresh, reason })
      return fresh
    })
  }

  /**
   * Read unified chronological history across read-only M2 `dafeiyu_v1.segments` and archived
   * M3 `companion_segments`, strictly stripping system reminders and parsing nested assistant payloads.
   */
  async readUnifiedHistory(opts?: {
    beforeSegmentSeq?: number
    beforeSeq?: number
    limit?: number
  }): Promise<CompanionUnifiedHistoryResult> {
    const rawLimit = opts?.limit ?? DEFAULT_HISTORY_LIMIT
    const limit = Math.max(1, Math.min(MAX_HISTORY_LIMIT, Math.floor(rawLimit)))

    const m2Segments = (this.deps.legacyStore?.table('segments').list() ?? [])
      .slice()
      .sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt))
      .map((s) => ({ sessionId: s.sessionId, source: 'm2' as const }))

    const activeId = this.deps.m3Store.getCompanionMeta().activeCompanionSegmentId
    const m3PriorSegments = this.listSegments()
      .filter((s) => s.status === 'archived' && s.id !== activeId && s.sessionId !== activeId)
      .map((s) => ({ sessionId: s.sessionId, source: 'm3' as const }))

    const combined = [...m2Segments, ...m3PriorSegments].map((seg, idx) => ({
      ...seg,
      unifiedSeq: idx + 1,
    }))

    const eligible =
      opts?.beforeSegmentSeq !== undefined
        ? opts.beforeSeq !== undefined
          ? combined.filter((s) => s.unifiedSeq <= opts.beforeSegmentSeq!)
          : combined.filter((s) => s.unifiedSeq < opts.beforeSegmentSeq!)
        : combined

    if (eligible.length === 0) {
      return { messages: [], hasMore: false }
    }

    const chunks: CompanionHistoryMessage[][] = []
    let total = 0
    let hasMore = false
    let nextBeforeSegmentSeq: number | undefined
    let nextBeforeSeq: number | undefined

    for (let i = eligible.length - 1; i >= 0; i -= 1) {
      const seg = eligible[i]!
      let events: unknown[] = []
      try {
        events = await this.deps.adapter.readSessionHistoryEvents(seg.sessionId)
      } catch {
        // Keep history scrolling resilient if a single cold zstd file is unreadable.
        continue
      }

      let parsed = parseSessionEventsToHistory(events, seg).sort((a, b) => a.seq - b.seq)
      if (opts?.beforeSegmentSeq === seg.unifiedSeq && opts?.beforeSeq !== undefined) {
        parsed = parsed.filter((m) => m.seq < opts.beforeSeq!)
      }
      if (parsed.length === 0) continue

      const remaining = limit - total
      if (parsed.length > remaining) {
        const slice = parsed.slice(parsed.length - remaining)
        chunks.push(slice)
        total += slice.length
        hasMore = true
        nextBeforeSegmentSeq = seg.unifiedSeq
        nextBeforeSeq = slice[0]!.seq
        break
      }

      chunks.push(parsed)
      total += parsed.length

      if (total >= limit) {
        if (i > 0) {
          hasMore = true
          nextBeforeSegmentSeq = seg.unifiedSeq
        }
        break
      }
    }

    chunks.reverse()
    const messages = chunks.flat()

    return {
      messages,
      hasMore,
      ...(hasMore && nextBeforeSegmentSeq !== undefined ? { nextBeforeSegmentSeq } : {}),
      ...(hasMore && nextBeforeSeq !== undefined ? { nextBeforeSeq } : {}),
    }
  }

  /** Deliver a proactive or task-result notice via `followup()` and optionally bump `unreadCount`. */
  async deliverProactiveNotice(opts: {
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'
    summary: string
    text: string
    incrementUnread?: boolean
  }): Promise<{ sessionId: string; unreadCount: number }> {
    const ensured = await this.ensureActiveSession()
    if (!ensured.segment) {
      throw new Error(ensured.recoveryError ?? 'No active companion segment available')
    }

    const sessionId = ensured.segment.sessionId
    const rollback = this.beginProactiveTurn(sessionId)
    try {
      const sent = await this.deps.adapter.sendCompanionNotice(sessionId, {
        kind: opts.kind,
        summary: opts.summary,
        text: opts.text,
      })
      if (!sent) {
        rollback()
        throw new Error(`Companion session "${sessionId}" is not live`)
      }
    } catch (err) {
      rollback()
      throw err
    }

    let unreadCount = this.deps.m3Store.getProactivityState().unreadCount
    if (opts.incrementUnread !== false) {
      const updated = await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        unreadCount: cur.unreadCount + 1,
      }))
      unreadCount = updated.unreadCount
      this.deps.onUnreadChanged?.(unreadCount)
    }

    return { sessionId: ensured.segment.sessionId, unreadCount }
  }

  /** Inject silent context into the active companion session with zero LLM wakeup. */
  async injectSilentReceipt(text: string): Promise<boolean> {
    const ensured = await this.ensureActiveSession()
    if (!ensured.segment) return false
    return this.deps.adapter.injectCompanionSilentReceipt(ensured.segment.sessionId, text)
  }

  /** Clear unread badge counter on `proactivity_state`. */
  async markRead(): Promise<{ unreadCount: number }> {
    await this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      unreadCount: 0,
    }))
    this.deps.onUnreadChanged?.(0)
    return { unreadCount: 0 }
  }

  /** Resolve legacy M2 workspace strictly by filesystem path — never by display name. */
  async detectLegacyWorkspace(): Promise<{
    workspaceId: string | null
    hidden: boolean
    archived: boolean
  }> {
    const meta = this.deps.m3Store.getCompanionMeta()
    let resolvedId: string | null = meta.legacyWorkspaceId ?? null

    if (this.deps.legacyWorkspaceDir) {
      const found = await this.deps.adapter.resolveLegacyWorkspaceByPath(this.deps.legacyWorkspaceDir)
      if (found) {
        resolvedId = found.id
        if (found.id !== meta.legacyWorkspaceId) {
          await this.deps.m3Store.updateCompanionMeta((cur) => ({
            ...cur,
            legacyWorkspaceId: found.id,
          }))
        }
      }
    }

    const latest = this.deps.m3Store.getCompanionMeta()
    return {
      workspaceId: resolvedId,
      hidden: latest.legacyWorkspaceHidden,
      archived: latest.legacyWorkspaceArchived,
    }
  }

  /** Return the companion public snapshot, ensuring the active session first when lease owner. */
  async getPublicState(): Promise<CompanionPublicState> {
    if (this.deps.isLeaseOwner ? this.deps.isLeaseOwner() : true) {
      await this.ensureActiveSession()
    }

    const legacyWorkspace = await this.detectLegacyWorkspace().catch(() => {
      const fallbackMeta = this.deps.m3Store.getCompanionMeta()
      return {
        workspaceId: fallbackMeta.legacyWorkspaceId ?? null,
        hidden: fallbackMeta.legacyWorkspaceHidden,
        archived: fallbackMeta.legacyWorkspaceArchived,
      }
    })

    const latestMeta = this.deps.m3Store.getCompanionMeta()
    const proactivity = this.deps.m3Store.getProactivityState()
    const segmentsCount = this.listSegments().length

    const cp = proactivity.activeCatchupCheckpoint
    const catchupStatus = cp
      ? {
          reason: cp.reason,
          completed: cp.completed,
          pendingCount: cp.items.filter((i) => i.status === 'pending').length,
          failedCount: cp.items.filter((i) => i.status === 'failed').length,
          updatedAt: cp.updatedAt,
        }
      : undefined

    const timezone = this.deps.getTimezone?.() || 'UTC'
    const nowMs = Date.now()
    const today = formatDateInTimezone(nowMs, timezone)
    const proactiveBudget = getProactiveBudgetStatus(
      proactivity,
      today,
      M3_DEFAULTS.proactiveDailyTokenCap,
    )
    const distillBudget = getMemoryDistillBudgetStatus(
      proactivity,
      today,
      latestMeta.memoryDistill.dailyTokenCap,
    )

    let nextGlobalCheckAt: string | undefined
    if (latestMeta.globalBgProactiveEnabled) {
      const computedNext = computeNextCheckAt({
        lastCheckedAt: proactivity.lastGlobalCheckAt,
        intervalMinutes: latestMeta.checkIntervalMinutes,
        nowMs,
      })
      const storedNext = proactivity.nextGlobalCheckAt
      const storedMs = storedNext ? Date.parse(storedNext) : Number.NaN
      const computedMs = Date.parse(computedNext)
      nextGlobalCheckAt =
        Number.isFinite(storedMs) && storedMs > nowMs && storedMs <= computedMs
          ? storedNext
          : computedNext
    }

    const checkTelemetry: CompanionCheckTelemetry = {
      ...(proactivity.lastGlobalCheckAt ? { lastGlobalCheckAt: proactivity.lastGlobalCheckAt } : {}),
      ...(nextGlobalCheckAt ? { nextGlobalCheckAt } : {}),
      ...(proactivity.lastGlobalCheckOutcome
        ? { lastGlobalCheckOutcome: proactivity.lastGlobalCheckOutcome }
        : {}),
      ...(proactivity.lastGlobalSilentReason
        ? { lastGlobalSilentReason: proactivity.lastGlobalSilentReason }
        : {}),
      notifiedToday: proactivity.proactiveNotificationsByDate[today] ?? 0,
      activeChecking: Boolean(this.deps.isCheckActive?.()),
    }

    const budgetStatus: CompanionBudgetStatus = {
      proactiveUsed: proactiveBudget.usedTokens,
      proactiveCap: proactiveBudget.capTokens,
      distillUsed: distillBudget.usedTokens,
      distillCap: distillBudget.capTokens,
    }

    const legacyRemediationSummary = this.deps.getLegacyRemediationSummary?.()

    const activeSegId = latestMeta.activeCompanionSegmentId ?? null
    if (activeSegId) {
      this.syncSessionModelWithDefault(activeSegId)
    }
    const activeSeg = activeSegId ? this.deps.m3Store.table('companion_segments').get(activeSegId) : undefined
    const memEpoch = activeSegId ? this.userTurnEpochs.get(activeSegId)?.seq : undefined
    const segTurnCount =
      typeof activeSeg?.turnCount === 'number' && Number.isFinite(activeSeg.turnCount) && activeSeg.turnCount > 0
        ? activeSeg.turnCount
        : undefined
    const lastUserTurnNumber =
      memEpoch !== undefined && memEpoch > 0
        ? Math.max(memEpoch, segTurnCount ?? 0)
        : segTurnCount

    return {
      mode: 'companion',
      onboarded: latestMeta.onboarded,
      activeSegmentId: activeSegId,
      segmentsCount,
      ...(lastUserTurnNumber !== undefined ? { lastUserTurnNumber } : {}),
      unreadCount: proactivity.unreadCount,
      sourceConsent: latestMeta.sourceConsent,
      globalBgProactiveEnabled: latestMeta.globalBgProactiveEnabled,
      legacyWorkspace,
      kbConfig: latestMeta.kbConfig,
      resumedFromDisk: this.resumedFromDisk,
      ...(latestMeta.lastRecoveryError ? { recoveryError: latestMeta.lastRecoveryError } : {}),
      ...(latestMeta.userDisplayName ? { userDisplayName: latestMeta.userDisplayName } : {}),
      ...(catchupStatus ? { catchupStatus } : {}),
      replyStyle: latestMeta.replyStyle,
      checkIntervalMinutes: latestMeta.checkIntervalMinutes,
      proactiveContactLevel: latestMeta.proactiveContactLevel,
      dailyProactiveMessageCap: latestMeta.dailyProactiveMessageCap,
      quietHoursEnabled: latestMeta.quietHoursEnabled,
      quietHours: latestMeta.quietHours,
      memoryDistill: latestMeta.memoryDistill,
      uiPrefs: latestMeta.uiPrefs,
      checkTelemetry,
      budgetStatus,
      ...(legacyRemediationSummary ? { legacyRemediationSummary } : {}),
    }
  }
}
