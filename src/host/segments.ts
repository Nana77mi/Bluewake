import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type {
  AttentionItem,
  StewardSegment,
  TaskCard,
  TaskCardStatus,
  TurnOrigin,
} from '../shared/schemas.js'
import { buildDeterministicHandoff, buildStewardFrozenPrompt } from './prompts.js'
import type { SessionAccessMode, SessionOwnership } from './sentinel.js'
import type { DafeiyuStore } from './storage.js'
import type { TaskManager } from './tasks.js'

export type SegmentRotateReason = 'overflow' | 'compaction_cap' | 'daily_rollover' | 'manual'

export interface TurnStateSnapshot {
  hadTurnOrigin: boolean
  turnOrigin?: TurnOrigin
  wasOpen: boolean
  mutated: boolean
  expectedEpoch: number
}

export interface SegmentHostBridge {
  createStewardSession(opts: {
    cwd: string
    title: string
    frozenPrompt: string
  }): Promise<{ sessionId: string }>
  measureTokens(
    sessionId: string,
  ): Promise<{ totalTokens: number; surfaceTokens: number; contextWindow: number } | null>
  compactSession(sessionId: string): Promise<{ ok: boolean; error?: string }>
  summarizeForHandoff(sessionId: string): Promise<{ markdown: string; oneLine: string }>
  archiveSession(sessionId: string): Promise<void>
  deliverMessage(
    sessionId: string,
    text: string,
    opts: { wake: boolean; origin: TurnOrigin },
  ): Promise<void>
  detachSessionListeners(sessionId: string): void
  onActiveSegmentChanged?(seg: StewardSegment): void
}

export interface SegmentOwnershipRegistry {
  register(sessionId: string, ownership: SessionOwnership): void
  unregister(sessionId: string): void
}

export interface SegmentManagerOptions {
  store: DafeiyuStore
  bridge: SegmentHostBridge
  taskManager?: Pick<TaskManager, 'listCards' | 'listAttention'>
  ownershipRegistry?: SegmentOwnershipRegistry
  now?: () => number
  defaultAccessMode?: SessionAccessMode
  onPostRotationBridge?: (seg: StewardSegment, oneLine: string) => void | Promise<void>
}

interface BufferedInput {
  text: string
  opts: { wake: boolean; origin: TurnOrigin }
}

interface PendingDeferredRotation {
  sessionId: string
  reason: SegmentRotateReason
  nowMs?: number
  promise: Promise<StewardSegment>
  resolve: (seg: StewardSegment) => void
  reject: (err: unknown) => void
}

const ACTIVE_CARD_STATUSES = new Set<TaskCardStatus>([
  'candidate',
  'todo',
  'running',
  'waiting_human',
  'waiting_watch',
  'blocked',
  'review',
])
const MAX_CONCLUSIONS_PER_SEGMENT = 8
const CONCLUSION_MAX_CHARS = 240
const ONE_LINE_MAX_CHARS = 200

function safeTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(0))
    return timeZone
  } catch {
    return 'UTC'
  }
}

/** Format epoch milliseconds into an ISO `YYYY-MM-DD` calendar date in the given IANA timezone. */
export function formatIanaDate(nowMs: number, timeZone: string): string {
  const tz = safeTimeZone(timeZone)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs))
}

function parseHhMmMinutes(raw: string): number | null {
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return hour * 60 + minute
}

/** Evaluate whether `nowMs` falls within `quietHours` in the configured IANA timezone (supports overnight windows). */
export function isWithinQuietHours(
  nowMs: number,
  timeZone: string,
  quietHours: { start: string; end: string },
): boolean {
  const startMin = parseHhMmMinutes(quietHours.start)
  const endMin = parseHhMmMinutes(quietHours.end)
  if (startMin === null || endMin === null || startMin === endMin) {
    return false
  }

  const tz = safeTimeZone(timeZone)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs))

  const hourPart = parts.find((p) => p.type === 'hour')?.value
  const minutePart = parts.find((p) => p.type === 'minute')?.value
  const curHour = Number(hourPart)
  const curMinute = Number(minutePart)
  if (!Number.isFinite(curHour) || !Number.isFinite(curMinute)) {
    return false
  }
  const currentMin = curHour * 60 + curMinute

  if (startMin > endMin) {
    return currentMin >= startMin || currentMin < endMin
  }
  return currentMin >= startMin && currentMin < endMin
}

function normalizeOneLine(raw: string, fallback: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return fallback
  if (collapsed.length <= ONE_LINE_MAX_CHARS) return collapsed
  return `${collapsed.slice(0, ONE_LINE_MAX_CHARS - 3).trimEnd()}...`
}

function formatHandoffRelativePath(seq: number): string {
  return `segments/handoff-${String(seq).padStart(4, '0')}.md`
}

/**
 * Manages the continuous Steward session lifecycle: single-active-segment invariant,
 * auto-compaction with cooldown, auto-new rotation, atomic handoff with rollback,
 * mid-rotation input buffering, startup recovery, and `turnOrigin` tracking.
 */
export class SegmentManager {
  private readonly store: DafeiyuStore
  private readonly bridge: SegmentHostBridge
  private readonly taskManager?: Pick<TaskManager, 'listCards' | 'listAttention'>
  private readonly ownershipRegistry?: SegmentOwnershipRegistry
  private readonly now: () => number
  private readonly defaultAccessMode: SessionAccessMode
  private readonly onPostRotationBridge?: SegmentManagerOptions['onPostRotationBridge']

  private readonly turnOrigins = new Map<string, TurnOrigin>()
  private readonly turnEpochs = new Map<string, number>()
  private readonly lastClosedTurnOrigins = new Map<string, { origin: TurnOrigin; epoch: number }>()
  private readonly sessionAccessModes = new Map<string, SessionAccessMode>()
  private readonly openTurns = new Set<string>()
  private readonly inputBuffer: BufferedInput[] = []
  private readonly conclusionsBySegment = new Map<string, string[]>()

  private nextTurnEpoch = 0
  private ensurePromise: Promise<StewardSegment> | null = null
  private rotationPromise: Promise<StewardSegment> | null = null
  private flushingBuffer = false
  private idleDeliveryChain: Promise<void> = Promise.resolve()
  private evaluatingTurnEndSessionId: string | null = null
  private pendingRotation: PendingDeferredRotation | null = null
  private disposed = false

  constructor(options: SegmentManagerOptions) {
    this.store = options.store
    this.bridge = options.bridge
    this.taskManager = options.taskManager
    this.ownershipRegistry = options.ownershipRegistry
    this.now = options.now ?? (() => Date.now())
    this.defaultAccessMode = options.defaultAccessMode ?? 'workspace-write'
    this.onPostRotationBridge = options.onPostRotationBridge
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('SegmentManager is disposed')
    }
  }

  private isInFlightRotation(): boolean {
    return this.rotationPromise !== null || this.flushingBuffer
  }

  private isRotationActive(): boolean {
    if (this.isInFlightRotation()) return true
    return this.store.table('segments').list().some((s) => s.status === 'rotating')
  }

  private registerActiveOwnership(sessionId: string): void {
    if (!this.ownershipRegistry) return
    this.ownershipRegistry.register(sessionId, {
      role: 'steward',
      turnOrigin: this.getTurnOrigin(sessionId),
      accessMode: this.sessionAccessModes.get(sessionId) ?? this.defaultAccessMode,
      cwd: this.store.paths.workspaceDir,
    })
  }

  private registerArchivedOwnership(sessionId: string): void {
    if (!this.ownershipRegistry) return
    this.ownershipRegistry.register(sessionId, {
      role: 'steward',
      turnOrigin: 'user',
      accessMode: 'readonly',
      permissionTier: 'readonly',
      cwd: this.store.paths.workspaceDir,
    })
  }

  private syncOwnershipRegistry(): void {
    if (!this.ownershipRegistry) return
    for (const seg of this.listSegments()) {
      if (seg.status === 'archived') {
        this.registerArchivedOwnership(seg.sessionId)
      } else {
        this.registerActiveOwnership(seg.sessionId)
      }
    }
  }

  private bumpTurnEpoch(sessionId: string): number {
    const next = ++this.nextTurnEpoch
    this.turnEpochs.set(sessionId, next)
    return next
  }

  private cleanupSessionState(seg: StewardSegment): void {
    this.bumpTurnEpoch(seg.sessionId)
    this.turnOrigins.delete(seg.sessionId)
    this.lastClosedTurnOrigins.delete(seg.sessionId)
    this.sessionAccessModes.delete(seg.sessionId)
    this.openTurns.delete(seg.sessionId)
    this.conclusionsBySegment.delete(seg.id)
  }

  private listActiveCardsForHandoff(): TaskCard[] {
    if (this.taskManager) {
      return this.taskManager.listCards({ status: Array.from(ACTIVE_CARD_STATUSES) })
    }
    return this.store
      .table('task_cards')
      .list()
      .filter((c) => ACTIVE_CARD_STATUSES.has(c.status))
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  private listOpenAttentionForHandoff(): AttentionItem[] {
    if (this.taskManager) {
      return this.taskManager.listAttention('open')
    }
    return this.store
      .table('attention_items')
      .list()
      .filter((a) => a.status === 'open')
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  /** Record a concise conclusion for the segment to enrich deterministic `HANDOFF.md` fallbacks. */
  recordConclusion(segmentId: string, text: string): void {
    const normalized = text.replace(/\s+/g, ' ').trim()
    if (!normalized) return
    const clipped =
      normalized.length <= CONCLUSION_MAX_CHARS
        ? normalized
        : `${normalized.slice(0, CONCLUSION_MAX_CHARS - 3).trimEnd()}...`
    const existing = this.conclusionsBySegment.get(segmentId) ?? []
    existing.push(clipped)
    if (existing.length > MAX_CONCLUSIONS_PER_SEGMENT) {
      existing.splice(0, existing.length - MAX_CONCLUSIONS_PER_SEGMENT)
    }
    this.conclusionsBySegment.set(segmentId, existing)
  }

  /** Update the permission access mode recorded in `ownershipRegistry` for an active Steward session. */
  setSessionAccessMode(sessionId: string, accessMode: SessionAccessMode): void {
    const seg = this.listSegments().find((s) => s.sessionId === sessionId)
    if (seg && seg.status === 'archived') {
      this.registerArchivedOwnership(sessionId)
      return
    }
    this.sessionAccessModes.set(sessionId, accessMode)
    if (seg) {
      this.registerActiveOwnership(sessionId)
    }
  }

  /** Return all persisted Steward segments ordered by ascending `seq`. */
  listSegments(): StewardSegment[] {
    return this.store.table('segments').list().sort((a, b) => a.seq - b.seq)
  }

  /** Return the single currently active Steward segment, or `undefined` if none/rotating. */
  getActiveSegment(): StewardSegment | undefined {
    const segments = this.listSegments()
    if (segments.some((s) => s.status === 'rotating')) {
      return undefined
    }
    const meta = this.store.getMeta()
    if (meta.activeSegmentId) {
      const candidate = segments.find((s) => s.id === meta.activeSegmentId)
      if (candidate?.status === 'active') {
        return candidate
      }
    }
    const active = segments.filter((s) => s.status === 'active')
    return active.length > 0 ? active[active.length - 1] : undefined
  }

  /** Check whether `sessionId` belongs to any registered Steward segment (active, rotating, or archived). */
  isStewardSession(sessionId: string): boolean {
    return this.store.table('segments').list().some((s) => s.sessionId === sessionId)
  }

  /** Return whether a segment rotation is in progress or the Steward session currently has an open turn. */
  isBusy(sessionId?: string): boolean {
    if (this.isRotationActive()) return true
    const targetSessionId = sessionId ?? this.getActiveSegment()?.sessionId
    if (!targetSessionId) return false
    return this.openTurns.has(targetSessionId) || this.evaluatingTurnEndSessionId === targetSessionId
  }

  /** Return the current `turnOrigin` for `sessionId` (defaults to `'user'`). */
  getTurnOrigin(sessionId: string): TurnOrigin {
    return this.turnOrigins.get(sessionId) ?? 'user'
  }

  /**
   * Resolve the `turnOrigin` for a `turn/end` event regardless of whether `onTurnEnd`
   * already closed and reset `turnOrigins` synchronously in the same event tick.
   */
  getTurnOriginForTurnEnd(sessionId: string): TurnOrigin {
    if (this.openTurns.has(sessionId)) {
      return this.getTurnOrigin(sessionId)
    }
    const closed = this.lastClosedTurnOrigins.get(sessionId)
    if (closed) {
      return closed.origin
    }
    return this.getTurnOrigin(sessionId)
  }

  /** Snapshot current turn-tracking state for `sessionId` so failed wakeups can roll back safely. */
  getTurnState(sessionId: string): TurnStateSnapshot {
    return {
      hadTurnOrigin: this.turnOrigins.has(sessionId),
      turnOrigin: this.turnOrigins.get(sessionId),
      wasOpen: this.openTurns.has(sessionId),
      mutated: true,
      expectedEpoch: this.turnEpochs.get(sessionId) ?? 0,
    }
  }

  /** Mark the start of a Steward turn, update `Sentinel` ownership metadata, and return a rollback snapshot. */
  markTurnStart(sessionId: string, origin: TurnOrigin): TurnStateSnapshot {
    const preHadTurnOrigin = this.turnOrigins.has(sessionId)
    const preTurnOrigin = this.turnOrigins.get(sessionId)
    const preWasOpen = this.openTurns.has(sessionId)
    this.lastClosedTurnOrigins.delete(sessionId)
    this.turnOrigins.set(sessionId, origin)
    this.openTurns.add(sessionId)
    const expectedEpoch = this.bumpTurnEpoch(sessionId)
    const seg = this.listSegments().find((s) => s.sessionId === sessionId)
    if (seg && seg.status !== 'archived') {
      this.registerActiveOwnership(sessionId)
    }
    return {
      hadTurnOrigin: preHadTurnOrigin,
      turnOrigin: preTurnOrigin,
      wasOpen: preWasOpen,
      mutated: true,
      expectedEpoch,
    }
  }

  /** Restore prior `openTurns` and `turnOrigin` state if a wakeup failed before starting a turn. */
  rollbackTurnStart(sessionId: string, snapshot: TurnStateSnapshot): void {
    if (this.disposed || !snapshot.mutated) return
    if ((this.turnEpochs.get(sessionId) ?? 0) !== snapshot.expectedEpoch) {
      return
    }
    this.bumpTurnEpoch(sessionId)
    if (snapshot.wasOpen) {
      this.openTurns.add(sessionId)
    } else {
      this.openTurns.delete(sessionId)
    }
    if (snapshot.hadTurnOrigin && snapshot.turnOrigin !== undefined) {
      this.turnOrigins.set(sessionId, snapshot.turnOrigin)
    } else {
      this.turnOrigins.delete(sessionId)
    }
    const seg = this.listSegments().find((s) => s.sessionId === sessionId)
    if (seg && seg.status !== 'archived') {
      this.registerActiveOwnership(sessionId)
    }
  }

  /** Check whether `nowMs` is within configured `quietHours` in the user's IANA timezone. */
  isQuietHours(nowMs: number = this.now()): boolean {
    const settings = this.store.getSettings()
    return isWithinQuietHours(nowMs, settings.timezone, settings.quietHours)
  }

  /**
   * Ensure an active Steward segment exists (creating `seq: 1` on first launch).
   * Single-flight guarded so concurrent callers never create duplicate segments.
   */
  async ensureActiveSegment(): Promise<StewardSegment> {
    this.assertNotDisposed()

    if (this.rotationPromise) {
      return this.rotationPromise
    }

    const existingActive = this.getActiveSegment()
    if (existingActive) {
      if (this.store.getMeta().activeSegmentId !== existingActive.id) {
        await this.store.updateMeta((cur) =>
          cur.activeSegmentId === existingActive.id
            ? cur
            : { ...cur, activeSegmentId: existingActive.id },
        )
      }
      this.registerActiveOwnership(existingActive.sessionId)
      return existingActive
    }

    if (this.ensurePromise) {
      return this.ensurePromise
    }

    this.ensurePromise = this.createInitialOrRecoveredSegment().finally(() => {
      this.ensurePromise = null
    })
    return this.ensurePromise
  }

  private async createInitialOrRecoveredSegment(): Promise<StewardSegment> {
    const stuckRotating = this.listSegments().some((s) => s.status === 'rotating')
    if (stuckRotating) {
      await this.recoverOnOwnerStart()
      this.assertNotDisposed()
      const recovered = this.getActiveSegment()
      if (recovered) {
        return recovered
      }
    }

    const existing = this.listSegments()
    const nextSeq = existing.length > 0 ? existing[existing.length - 1]!.seq + 1 : 1
    const lastArchived = [...existing].reverse().find((s) => s.status === 'archived' && s.handoffFile)

    let handoffMarkdown: string | undefined
    if (lastArchived?.handoffFile) {
      const loaded = await this.store.readRelativeFile(lastArchived.handoffFile).catch(() => null)
      this.assertNotDisposed()
      if (loaded) {
        handoffMarkdown = loaded
      }
    }

    const settings = this.store.getSettings()
    const memory = await this.store.readMemorySnapshot()
    this.assertNotDisposed()

    const frozenPrompt = buildStewardFrozenPrompt({
      memory: { user: memory.user, memory: memory.memory, habits: memory.habits },
      ...(handoffMarkdown ? { handoffMarkdown } : {}),
      displayName: settings.displayName,
      timezone: settings.timezone,
    })

    const created = await this.bridge.createStewardSession({
      cwd: this.store.paths.workspaceDir,
      title: `${settings.displayName} #${String(nextSeq).padStart(4, '0')}`,
      frozenPrompt,
    })

    if (this.disposed) {
      try {
        this.bridge.detachSessionListeners(created.sessionId)
      } catch {
        // Best-effort cleanup on disposal.
      }
      await this.bridge.archiveSession(created.sessionId).catch(() => {})
      throw new Error('SegmentManager is disposed')
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const seg: StewardSegment = {
      id: createId('seg', nowMs),
      seq: nextSeq,
      sessionId: created.sessionId,
      status: 'active',
      createdAt: nowIso,
      compactionCount: 0,
      turnCount: 0,
    }

    let prevActiveSegmentId: string | undefined
    let metaUpdated = false
    try {
      await this.store.table('segments').put(seg.id, seg)
      await this.store.updateMeta((cur) => {
        prevActiveSegmentId = cur.activeSegmentId
        return {
          ...cur,
          activeSegmentId: seg.id,
        }
      })
      metaUpdated = true
      this.assertNotDisposed()
    } catch (err) {
      await this.store.table('segments').delete(seg.id).catch(() => {})
      if (metaUpdated) {
        await this.store
          .updateMeta((cur) =>
            cur.activeSegmentId === seg.id
              ? { ...cur, activeSegmentId: prevActiveSegmentId }
              : cur,
          )
          .catch(() => {})
      }
      try {
        this.bridge.detachSessionListeners(created.sessionId)
      } catch {
        // Best-effort cleanup on failed segment creation.
      }
      await this.bridge.archiveSession(created.sessionId).catch(() => {})
      throw err
    }

    this.syncOwnershipRegistry()
    this.bridge.onActiveSegmentChanged?.(seg)
    return seg
  }

  /**
   * Finalize a Steward turn: resets `turnOrigin` to `'user'`, increments `turnCount`,
   * executes deferred rotation if pending, and evaluates auto-compact / auto-new policies.
   */
  async onTurnEnd(
    sessionId: string,
    opts?: { nowMs?: number; summary?: string },
  ): Promise<{ action: 'none' | 'compacted' | 'rotated'; segment: StewardSegment }> {
    this.assertNotDisposed()

    const closedTurnOrigin = this.turnOrigins.get(sessionId) ?? 'user'
    // Always reset turnOrigin to 'user' immediately as the turn closes.
    const closedEpoch = this.bumpTurnEpoch(sessionId)
    this.lastClosedTurnOrigins.set(sessionId, { origin: closedTurnOrigin, epoch: closedEpoch })
    queueMicrotask(() => {
      const cur = this.lastClosedTurnOrigins.get(sessionId)
      if (cur && cur.epoch === closedEpoch) {
        this.lastClosedTurnOrigins.delete(sessionId)
      }
    })
    this.openTurns.delete(sessionId)
    this.turnOrigins.set(sessionId, 'user')

    const seg = this.listSegments().find((s) => s.sessionId === sessionId)
    if (!seg) {
      throw new Error(`Unknown Steward session "${sessionId}"`)
    }

    if (seg.status !== 'archived') {
      this.registerActiveOwnership(sessionId)
    }

    if (opts?.summary) {
      this.recordConclusion(seg.id, opts.summary)
    }

    if (seg.status === 'archived') {
      return { action: 'none', segment: seg }
    }

    if (seg.status === 'rotating') {
      if (this.rotationPromise) {
        const rotated = await this.rotationPromise
        return { action: 'rotated', segment: rotated }
      }
      return { action: 'none', segment: seg }
    }

    const nowMs = opts?.nowMs ?? this.now()
    const nowIso = new Date(nowMs).toISOString()

    this.evaluatingTurnEndSessionId = sessionId
    try {
      let currentSeg = await this.store.table('segments').update(seg.id, (cur) => ({
        ...cur,
        turnCount: (cur.turnCount ?? 0) + 1,
        lastTurnAt: nowIso,
      }))

      const flushPendingRotation = async (): Promise<
        { action: 'none' | 'compacted' | 'rotated'; segment: StewardSegment } | null
      > => {
        if (!this.pendingRotation) return null
        const pending = this.pendingRotation
        this.pendingRotation = null
        this.evaluatingTurnEndSessionId = null
        try {
          const rotatedSeg = await this.rotateSegment(pending.reason, pending.nowMs ?? nowMs)
          pending.resolve(rotatedSeg)
          return { action: 'rotated', segment: rotatedSeg }
        } catch (err) {
          pending.reject(err)
          return { action: 'none', segment: this.getActiveSegment() ?? currentSeg }
        }
      }

      // Execute any manual/scheduled rotation that was deferred while this turn was open.
      const prePendingResult = await flushPendingRotation()
      if (prePendingResult) {
        return prePendingResult
      }

      const settings = this.store.getSettings()
      if (currentSeg.compactionCount >= settings.maxCompactionsPerSegment) {
        this.evaluatingTurnEndSessionId = null
        return this.tryAutoRotate('compaction_cap', nowMs, currentSeg, false)
      }

      const usage = await this.bridge.measureTokens(currentSeg.sessionId)
      const midPendingResult = await flushPendingRotation()
      if (midPendingResult) {
        return midPendingResult
      }
      if (!usage || usage.contextWindow <= 0) {
        return { action: 'none', segment: currentSeg }
      }

      const currentTurn = currentSeg.turnCount ?? 0
      const turnsSinceCompact =
        currentSeg.lastCompactedTurn === undefined
          ? Number.POSITIVE_INFINITY
          : currentTurn - currentSeg.lastCompactedTurn
      const totalRatio = usage.totalTokens / usage.contextWindow

      if (totalRatio < settings.compactThresholdRatio || turnsSinceCompact < settings.compactCooldownTurns) {
        return { action: 'none', segment: currentSeg }
      }

      let compactResult: { ok: boolean; error?: string }
      try {
        compactResult = await this.bridge.compactSession(currentSeg.sessionId)
      } catch (err) {
        compactResult = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }

      if (!compactResult.ok) {
        this.evaluatingTurnEndSessionId = null
        return this.tryAutoRotate('overflow', nowMs, currentSeg, false)
      }

      currentSeg = await this.store.table('segments').update(currentSeg.id, (cur) => ({
        ...cur,
        compactionCount: cur.compactionCount + 1,
        lastCompactedTurn: currentTurn,
      }))

      if (currentSeg.compactionCount >= settings.maxCompactionsPerSegment) {
        this.evaluatingTurnEndSessionId = null
        return this.tryAutoRotate('compaction_cap', nowMs, currentSeg, true)
      }

      const postUsage = await this.bridge.measureTokens(currentSeg.sessionId)
      if (postUsage && postUsage.contextWindow > 0) {
        const surfaceRatio = postUsage.surfaceTokens / postUsage.contextWindow
        if (surfaceRatio >= settings.rotateAfterCompactRatio) {
          this.evaluatingTurnEndSessionId = null
          return this.tryAutoRotate('overflow', nowMs, currentSeg, true)
        }
      }

      const postPendingResult = await flushPendingRotation()
      if (postPendingResult) {
        return postPendingResult
      }

      return { action: 'compacted', segment: currentSeg }
    } catch (err) {
      if (this.evaluatingTurnEndSessionId === sessionId) {
        this.evaluatingTurnEndSessionId = null
      }
      if (this.pendingRotation && this.pendingRotation.sessionId === sessionId) {
        const pending = this.pendingRotation
        this.pendingRotation = null
        pending.reject(err)
      }
      throw err
    } finally {
      if (this.evaluatingTurnEndSessionId === sessionId) {
        this.evaluatingTurnEndSessionId = null
      }
    }
  }

  private async tryAutoRotate(
    reason: SegmentRotateReason,
    nowMs: number,
    fallbackSeg: StewardSegment,
    compactedBeforeRotate: boolean,
  ): Promise<{ action: 'none' | 'compacted' | 'rotated'; segment: StewardSegment }> {
    const pending = this.pendingRotation
    this.pendingRotation = null
    try {
      const newSeg = await this.rotateSegment(reason, nowMs)
      pending?.resolve(newSeg)
      return { action: 'rotated', segment: newSeg }
    } catch (err) {
      pending?.reject(err)
      return {
        action: compactedBeforeRotate ? 'compacted' : 'none',
        segment: this.getActiveSegment() ?? fallbackSeg,
      }
    }
  }

  /**
   * Rotate the active Steward segment atomically to a fresh DSH session with `HANDOFF.md`.
   * Single-flight guarded; defers until `onTurnEnd` if a turn is currently open; buffers concurrent
   * inputs and flushes them in order (to the new segment on success, or old segment on rollback).
   */
  async rotateSegment(
    reason: SegmentRotateReason,
    nowMs?: number,
  ): Promise<StewardSegment> {
    this.assertNotDisposed()

    if (this.rotationPromise) {
      return this.rotationPromise
    }

    let active = this.getActiveSegment()
    if (!active) {
      if (this.isInFlightRotation()) {
        throw new Error('Segment rotation is already in progress')
      }
      const hadStuckRotating = this.listSegments().some((s) => s.status === 'rotating')
      const ensured = await this.ensureActiveSegment()
      if (this.rotationPromise) {
        return this.rotationPromise
      }
      if (!hadStuckRotating) {
        return ensured
      }
      active = this.getActiveSegment() ?? ensured
    }

    // Never rotate mid-turn or while onTurnEnd is evaluating compaction; defer until turn-end finishes.
    if (this.openTurns.has(active.sessionId) || this.evaluatingTurnEndSessionId === active.sessionId) {
      if (this.pendingRotation) {
        return this.pendingRotation.promise
      }
      let resolve!: (seg: StewardSegment) => void
      let reject!: (err: unknown) => void
      const promise = new Promise<StewardSegment>((res, rej) => {
        resolve = res
        reject = rej
      })
      // Prevent unhandled rejection warnings if an error occurs before a caller awaits this deferred promise.
      promise.catch(() => {})
      this.pendingRotation = { sessionId: active.sessionId, reason, nowMs, promise, resolve, reject }
      return promise
    }

    let rotationOp!: Promise<StewardSegment>
    const clearRotationRef = () => {
      if (this.rotationPromise === rotationOp) {
        this.rotationPromise = null
      }
    }
    rotationOp = this.executeRotation(active, reason, nowMs ?? this.now(), clearRotationRef)
    this.rotationPromise = rotationOp
    return rotationOp
  }

  private async executeRotation(
    oldSeg: StewardSegment,
    reason: SegmentRotateReason,
    nowMs: number,
    clearRotationRef: () => void,
  ): Promise<StewardSegment> {
    const nowIso = new Date(nowMs).toISOString()
    const settings = this.store.getSettings()

    let writtenHandoffPath: string | undefined
    let createdSessionId: string | undefined
    let createdSegmentId: string | undefined
    let prevLastDailyRolloverDate: string | undefined
    let metaSwapped = false
    let handoffMarkdown = ''
    let handoffOneLine = ''
    let committedNewSeg: StewardSegment

    try {
      try {
        // Step 1: Mark current segment as 'rotating' so new enqueueInput calls buffer,
        // then wait for any in-flight idle delivery to settle before summarizing/archiving oldSeg.
        await this.store.table('segments').update(oldSeg.id, (cur) => ({
          ...cur,
          status: 'rotating',
        }))
        await this.idleDeliveryChain.catch(() => {})
        this.assertNotDisposed()

        // Step 2: Generate HANDOFF.md (LLM summarizer with deterministic 5-section fallback).
        const activeCards = this.listActiveCardsForHandoff()
        const openAttention = this.listOpenAttentionForHandoff()
        const conclusions = this.conclusionsBySegment.get(oldSeg.id) ?? []
        const deterministic = buildDeterministicHandoff({
          segmentSeq: oldSeg.seq,
          activeCards,
          openAttention,
          recentConclusions: conclusions,
        })

        handoffMarkdown = deterministic.markdown
        handoffOneLine = deterministic.oneLine
        try {
          const llmSummary = await this.bridge.summarizeForHandoff(oldSeg.sessionId)
          if (llmSummary && llmSummary.markdown && llmSummary.markdown.trim().length > 0) {
            handoffMarkdown = llmSummary.markdown
            handoffOneLine = normalizeOneLine(llmSummary.oneLine ?? '', deterministic.oneLine)
          }
        } catch {
          // Guaranteed fallback to deterministic 5-section HANDOFF.md.
        }

        const handoffRel = formatHandoffRelativePath(oldSeg.seq)
        writtenHandoffPath = await this.store.writeHandoff(oldSeg.seq, handoffMarkdown)
        this.assertNotDisposed()

        // Step 3: Create fresh DSH Steward session with frozen memory snapshot + new HANDOFF.md.
        const memory = await this.store.readMemorySnapshot()
        const frozenPrompt = buildStewardFrozenPrompt({
          memory: { user: memory.user, memory: memory.memory, habits: memory.habits },
          handoffMarkdown,
          displayName: settings.displayName,
          timezone: settings.timezone,
        })

        const maxSeq = this.listSegments().reduce((acc, s) => Math.max(acc, s.seq), oldSeg.seq)
        const nextSeq = maxSeq + 1
        const created = await this.bridge.createStewardSession({
          cwd: this.store.paths.workspaceDir,
          title: `${settings.displayName} #${String(nextSeq).padStart(4, '0')}`,
          frozenPrompt,
        })
        createdSessionId = created.sessionId
        this.assertNotDisposed()

        // Step 4: Atomic pointer swap in storageDomain.
        const newSeg: StewardSegment = {
          id: createId('seg', nowMs),
          seq: nextSeq,
          sessionId: createdSessionId,
          status: 'active',
          createdAt: nowIso,
          compactionCount: 0,
          turnCount: 0,
        }
        createdSegmentId = newSeg.id
        await this.store.table('segments').put(newSeg.id, newSeg)

        await this.store.table('segments').update(oldSeg.id, (cur) => ({
          ...cur,
          status: 'archived',
          rotatedAt: nowIso,
          rotateReason: reason,
          handoffFile: handoffRel,
          summaryOneLine: handoffOneLine,
        }))

        await this.store.updateMeta((cur) => {
          prevLastDailyRolloverDate = cur.lastDailyRolloverDate
          return {
            ...cur,
            activeSegmentId: newSeg.id,
            ...(reason === 'daily_rollover'
              ? { lastDailyRolloverDate: formatIanaDate(nowMs, cur.settings.timezone) }
              : {}),
          }
        })
        metaSwapped = true
        committedNewSeg = newSeg
      } catch (err) {
        // Step 6: Rollback on Steps 1-4 failure — old segment returns to 'active' and receives buffered inputs.
        await this.idleDeliveryChain.catch(() => {})
        if (createdSegmentId) {
          await this.store.table('segments').delete(createdSegmentId).catch(() => {})
        }
        if (createdSessionId) {
          try {
            this.bridge.detachSessionListeners(createdSessionId)
          } catch {
            // Best-effort cleanup of aborted new session.
          }
          await this.bridge.archiveSession(createdSessionId).catch(() => {})
        }
        if (writtenHandoffPath) {
          await fs.rm(writtenHandoffPath, { force: true }).catch(() => {})
        }

        await this.store
          .table('segments')
          .update(oldSeg.id, () => ({
            ...oldSeg,
            status: 'active',
          }))
          .catch(() => oldSeg)

        await this.store
          .updateMeta((cur) => {
            if (!metaSwapped && cur.activeSegmentId === oldSeg.id) {
              return cur
            }
            return {
              ...cur,
              activeSegmentId: oldSeg.id,
              ...(metaSwapped && reason === 'daily_rollover'
                ? { lastDailyRolloverDate: prevLastDailyRolloverDate }
                : {}),
            }
          })
          .catch(() => {})

        this.registerActiveOwnership(oldSeg.sessionId)
        await this.drainBufferAndClearRotation(oldSeg.sessionId, clearRotationRef)
        throw err
      }

      // Step 5: Post-commit cleanup, ownership transition, UI notification, and FIFO buffered input delivery.
      const inheritedAccessMode = this.sessionAccessModes.get(oldSeg.sessionId)
      if (inheritedAccessMode) {
        this.sessionAccessModes.set(committedNewSeg.sessionId, inheritedAccessMode)
      }
      this.cleanupSessionState(oldSeg)
      this.registerArchivedOwnership(oldSeg.sessionId)
      this.registerActiveOwnership(committedNewSeg.sessionId)

      try {
        this.bridge.detachSessionListeners(oldSeg.sessionId)
      } catch {
        // Post-commit listener cleanup must not break active swap.
      }
      await this.bridge.archiveSession(oldSeg.sessionId).catch(() => {})
      try {
        this.bridge.onActiveSegmentChanged?.(committedNewSeg)
      } catch {
        // Post-commit notification errors must not roll back or drop buffered inputs.
      }
      await this.drainBufferAndClearRotation(committedNewSeg.sessionId, clearRotationRef)
      if (!this.disposed && handoffMarkdown && handoffOneLine && this.onPostRotationBridge) {
        const bridgeCb = this.onPostRotationBridge
        void Promise.resolve()
          .then(() => {
            if (!this.disposed) {
              return bridgeCb(committedNewSeg, handoffOneLine)
            }
          })
          .catch(() => {})
      }
      return committedNewSeg
    } finally {
      this.flushingBuffer = false
      clearRotationRef()
    }
  }

  private async drainBufferAndClearRotation(
    targetSessionId: string,
    clearRotationRef: () => void,
  ): Promise<void> {
    this.flushingBuffer = true
    try {
      while (!this.disposed) {
        while (this.inputBuffer.length > 0 && !this.disposed) {
          const next = this.inputBuffer.shift()!
          try {
            await this.bridge.deliverMessage(targetSessionId, next.text, next.opts)
          } catch {
            // Continue flushing subsequent buffered messages so no remaining inputs are dropped.
          }
        }
        // Clear both flags synchronously together when the buffer is drained so no microtask gap
        // between flushingBuffer=false and rotationPromise=null can strand late enqueueInput calls.
        this.flushingBuffer = false
        clearRotationRef()
        if (this.inputBuffer.length === 0 || this.disposed) {
          break
        }
        this.flushingBuffer = true
      }
    } finally {
      this.flushingBuffer = false
      clearRotationRef()
    }
  }

  /**
   * Deliver input to the active Steward segment immediately when idle,
   * or buffer in strict FIFO order while a segment rotation or buffer flush is in progress.
   */
  async enqueueInput(
    text: string,
    opts: { wake: boolean; origin: TurnOrigin },
  ): Promise<void> {
    this.assertNotDisposed()

    if (this.isRotationActive()) {
      this.inputBuffer.push({ text, opts })
      return
    }

    const delivery = this.idleDeliveryChain.then(async () => {
      if (this.disposed) return
      if (this.isRotationActive()) {
        this.inputBuffer.push({ text, opts })
        return
      }
      const active = await this.ensureActiveSegment()
      if (this.disposed) return
      if (this.isRotationActive()) {
        this.inputBuffer.push({ text, opts })
        return
      }
      await this.bridge.deliverMessage(active.sessionId, text, opts)
    })

    this.idleDeliveryChain = delivery.then(
      () => undefined,
      () => undefined,
    )
    return delivery
  }

  /**
   * Check whether the calendar day rolled forward in the configured IANA timezone
   * and the active segment has reached `minTurnsForDailyRotate`.
   */
  async maybeDailyRollover(nowMs: number = this.now()): Promise<boolean> {
    this.assertNotDisposed()
    if (this.isRotationActive()) return false

    const active = this.getActiveSegment()
    if (!active) return false

    const settings = this.store.getSettings()
    const currentDate = formatIanaDate(nowMs, settings.timezone)
    const createdMs = Date.parse(active.createdAt)
    const segmentDate = Number.isNaN(createdMs)
      ? currentDate
      : formatIanaDate(createdMs, settings.timezone)

    const meta = this.store.getMeta()
    const baselineDate =
      meta.lastDailyRolloverDate && meta.lastDailyRolloverDate > segmentDate
        ? meta.lastDailyRolloverDate
        : segmentDate

    if (currentDate <= baselineDate) {
      return false
    }

    if ((active.turnCount ?? 0) < settings.minTurnsForDailyRotate) {
      return false
    }

    if (this.openTurns.has(active.sessionId)) {
      if (!this.pendingRotation) {
        void this.rotateSegment('daily_rollover', nowMs).catch(() => {})
      }
      return false
    }

    await this.rotateSegment('daily_rollover', nowMs)
    return true
  }

  /**
   * Recover any segment left stuck in `'rotating'` after an unclean Host shutdown,
   * discard incomplete orphan state, repair `activeSegmentId`, and sync ownership entries.
   */
  async recoverOnOwnerStart(): Promise<void> {
    this.assertNotDisposed()

    // Best-effort cleanup of leftover atomicWriteFile temp artifacts inside segmentsDir.
    try {
      const entries = await fs.readdir(this.store.paths.segmentsDir)
      await Promise.all(
        entries
          .filter((name) => name.endsWith('.tmp'))
          .map((name) => fs.rm(path.join(this.store.paths.segmentsDir, name), { force: true })),
      )
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }

    const segments = this.listSegments()
    if (segments.length === 0) {
      return
    }

    const meta = this.store.getMeta()
    const activeSegs = segments.filter((s) => s.status === 'active')
    const rotatingSegs = segments.filter((s) => s.status === 'rotating')

    let chosenActive: StewardSegment | undefined

    const restoreRotatingSegment = async (target: StewardSegment): Promise<StewardSegment> => {
      const restored = await this.store.table('segments').update(target.id, (cur) => ({
        ...cur,
        status: 'active',
        rotatedAt: undefined,
        rotateReason: undefined,
        handoffFile: undefined,
        summaryOneLine: undefined,
      }))
      await fs.rm(this.store.paths.handoffFile(target.seq), { force: true }).catch(() => {})
      return restored
    }

    if (rotatingSegs.length > 0 && activeSegs.length === 0) {
      // Crash occurred before new segment was written: restore latest rotating segment to 'active'.
      const target = rotatingSegs[rotatingSegs.length - 1]!
      for (const older of rotatingSegs.slice(0, -1)) {
        await this.store.table('segments').update(older.id, (cur) => ({
          ...cur,
          status: 'archived',
        }))
      }
      chosenActive = await restoreRotatingSegment(target)
    } else if (rotatingSegs.length > 0 && activeSegs.length > 0) {
      const metaActive = activeSegs.find((s) => s.id === meta.activeSegmentId)
      if (metaActive) {
        // Swap already pointed meta to the new active segment: finalize rotating segments as archived.
        chosenActive = metaActive
        for (const extraActive of activeSegs) {
          if (extraActive.id !== metaActive.id) {
            await this.store.table('segments').update(extraActive.id, (cur) => ({
              ...cur,
              status: 'archived',
            }))
          }
        }
        for (const rot of rotatingSegs) {
          await this.store.table('segments').update(rot.id, (cur) => ({
            ...cur,
            status: 'archived',
          }))
        }
      } else {
        // Crash occurred mid-Step-4 before meta swap: discard orphan newer active records and restore rotating.
        const target = rotatingSegs[rotatingSegs.length - 1]!
        for (const orphan of activeSegs) {
          await this.store.table('segments').delete(orphan.id).catch(() => {})
          this.bridge.detachSessionListeners(orphan.sessionId)
          await this.bridge.archiveSession(orphan.sessionId).catch(() => {})
        }
        for (const older of rotatingSegs.slice(0, -1)) {
          await this.store.table('segments').update(older.id, (cur) => ({
            ...cur,
            status: 'archived',
          }))
        }
        chosenActive = await restoreRotatingSegment(target)
      }
    } else if (activeSegs.length > 1) {
      // Defensive single-active-segment repair.
      const preferred =
        activeSegs.find((s) => s.id === meta.activeSegmentId) ?? activeSegs[activeSegs.length - 1]!
      chosenActive = preferred
      for (const extra of activeSegs) {
        if (extra.id !== preferred.id) {
          await this.store.table('segments').update(extra.id, (cur) => ({
            ...cur,
            status: 'archived',
          }))
        }
      }
    } else if (activeSegs.length === 1) {
      chosenActive = activeSegs[0]
    }

    if (chosenActive && meta.activeSegmentId !== chosenActive.id) {
      await this.store.updateMeta((cur) =>
        cur.activeSegmentId === chosenActive.id
          ? cur
          : {
              ...cur,
              activeSegmentId: chosenActive.id,
            },
      )
    }

    this.syncOwnershipRegistry()
  }

  /** Clean up in-memory state on Host shutdown/disposal. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.inputBuffer.length = 0
    this.openTurns.clear()
    this.turnOrigins.clear()
    this.lastClosedTurnOrigins.clear()
    this.turnEpochs.clear()
    this.nextTurnEpoch += 1
    this.sessionAccessModes.clear()
    this.conclusionsBySegment.clear()
    if (this.pendingRotation) {
      const pending = this.pendingRotation
      this.pendingRotation = null
      pending.promise.catch(() => {})
      pending.reject(new Error('SegmentManager disposed'))
    }
  }
}
