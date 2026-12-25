import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import { isPathWithinRoot, normalizeFsPath } from '../shared/paths.js'
import type { PermissionLevel } from '../shared/m3-schemas.js'
import type {
  AttentionItem,
  ExecutorAdapter,
  ExecutorRunHandle,
  ExecutorRunResult,
  PermissionTier,
  TaskCard,
  TaskCardStatus,
  TaskRun,
  TurnOrigin,
} from '../shared/schemas.js'
import type { BudgetTracker } from './budget.js'
import type { DafeiyuRegistries } from './registry.js'
import type { Sentinel, SessionAccessMode, SessionOwnership } from './sentinel.js'
import type { DafeiyuStore } from './storage.js'

export type TaskManagerEventKind =
  | 'task.queued'
  | 'task.started'
  | 'task.completed'
  | 'task.failed'
  | 'task.cancelled'
  | 'attention.opened'
  | 'attention.resolved'
  | 'followup.due'

export interface TaskManagerEvent {
  kind: TaskManagerEventKind
  card: TaskCard
  run?: TaskRun
  attention?: AttentionItem
  matterId?: string
  commitmentId?: string
  permissionLevel?: PermissionLevel
}

interface RunCorrelationMeta {
  matterId?: string
  commitmentId?: string
  permissionLevel?: PermissionLevel
}

export interface WorkerOwnershipRegistry {
  register(sessionId: string, ownership: SessionOwnership): void
  unregister(sessionId: string): void
}

export interface TaskManagerOptions {
  store: DafeiyuStore
  registries: DafeiyuRegistries
  sentinel: Sentinel
  budget?: BudgetTracker
  now?: () => number
  platform?: NodeJS.Platform
  taskMaxWallMs?: number
  ownershipRegistry?: WorkerOwnershipRegistry
  onEvent?: (evt: TaskManagerEvent) => void | Promise<void>
  onApproveWatcherUpgrade?: (watcherId: string, item: AttentionItem) => Promise<void> | void
  trackExternalRef?: (id: string, active: boolean) => void
}

export interface CreateCardInput {
  title: string
  description?: string
  priority?: TaskCard['priority']
  engine?: TaskCard['engine']
  cwd?: string
  origin: TaskCard['origin']
  sourceRef?: string
  isCandidate: boolean
  tags?: string[]
  followUpAt?: string
  progressNote?: string
}

export interface UpdateCardPatch {
  title?: string
  description?: string
  status?: TaskCardStatus
  priority?: TaskCard['priority']
  engine?: TaskCard['engine']
  cwd?: string
  tags?: string[]
  followUpAt?: string | undefined
  followUpCount?: number
  progressNote?: string | undefined
  pendingQuestion?: TaskCard['pendingQuestion'] | undefined
  latestRunId?: string | undefined
  isCandidate?: boolean
}

export interface DispatchTaskRequest {
  taskCardId?: string
  title?: string
  description?: string
  prompt: string
  engine: string
  cwd: string
  permissionTier: PermissionTier
  origin: TurnOrigin
  accessMode: SessionAccessMode
  matterId?: string
  commitmentId?: string
  permissionLevel?: PermissionLevel
}

export interface DispatchTaskResult {
  card: TaskCard
  run?: TaskRun
  attention?: AttentionItem
  status: 'queued' | 'running' | 'awaiting_allowlist' | 'awaiting_approval' | 'rejected'
  reason?: string
}

export interface AttentionResolutionInput {
  decision: 'allow_once' | 'allow_and_add' | 'deny' | 'dismiss' | 'answer'
  answer?: string
}

interface ActiveRunEntry {
  runId: string
  cardId: string
  origin: TurnOrigin
  engine: TaskRun['engine']
  permissionTier: PermissionTier
  verificationOnly?: boolean
  cwd: string
  abortController: AbortController
  handle?: ExecutorRunHandle
  externalRef?: string
  trackedExternalRefs?: Set<string>
  timer?: ReturnType<typeof globalThis.setTimeout>
  startPersistPromise?: Promise<void>
  settlingPromise?: Promise<void>
  settled: boolean
  cancelled: boolean
  timedOut: boolean
  released?: boolean
}

interface QueuedRunEntry {
  runId: string
  cardId: string
  origin: TurnOrigin
  engine: TaskRun['engine']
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

const FOLLOWUP_ELIGIBLE_STATUSES = new Set<TaskCardStatus>([
  'waiting_watch',
  'waiting_human',
  'blocked',
])

const LEGAL_CARD_TRANSITIONS: Record<TaskCardStatus, ReadonlySet<TaskCardStatus>> = {
  candidate: new Set(['todo', 'cancelled']),
  todo: new Set(['running', 'blocked', 'waiting_human', 'waiting_watch', 'review', 'done', 'cancelled']),
  running: new Set(['todo', 'waiting_human', 'waiting_watch', 'blocked', 'review', 'done', 'failed', 'cancelled']),
  waiting_human: new Set(['todo', 'running', 'blocked', 'waiting_watch', 'review', 'done', 'failed', 'cancelled']),
  waiting_watch: new Set(['todo', 'running', 'waiting_human', 'blocked', 'review', 'done', 'failed', 'cancelled']),
  blocked: new Set(['todo', 'running', 'waiting_human', 'waiting_watch', 'review', 'done', 'failed', 'cancelled']),
  review: new Set(['todo', 'running', 'waiting_human', 'waiting_watch', 'blocked', 'done', 'failed', 'cancelled']),
  failed: new Set(['todo', 'running', 'cancelled']),
  done: new Set(),
  cancelled: new Set(),
}

const SUMMARY_MAX_CHARS = 400
const MS_PER_DAY = 24 * 60 * 60 * 1000

function normalizeResultSummary(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= SUMMARY_MAX_CHARS) return normalized
  return normalized.slice(0, SUMMARY_MAX_CHARS)
}

function isRunEngine(engine: string): engine is TaskRun['engine'] {
  return engine === 'dsh' || engine === 'codex' || engine === 'agy'
}

/**
 * Host service managing `TaskCard` lifecycle, `3 + 1` priority execution queue,
 * `AttentionItem` resolution, follow-up reminders, crash recovery, and session pruning.
 */
export class TaskManager {
  private readonly store: DafeiyuStore
  private readonly registries: DafeiyuRegistries
  private readonly sentinel: Sentinel
  private readonly budget?: BudgetTracker
  private readonly now: () => number
  private readonly platform: NodeJS.Platform
  private readonly taskMaxWallMs: number
  private readonly ownershipRegistry?: WorkerOwnershipRegistry
  private readonly onEvent?: (evt: TaskManagerEvent) => void | Promise<void>
  private readonly onApproveWatcherUpgrade?: (
    watcherId: string,
    item: AttentionItem,
  ) => Promise<void> | void
  private readonly trackExternalRef?: (id: string, active: boolean) => void

  private readonly runningRuns = new Map<string, ActiveRunEntry>()
  private readonly activeCardRuns = new Map<string, string>()
  private readonly runAccessModes = new Map<string, SessionAccessMode>()
  private readonly runCorrelations = new Map<string, RunCorrelationMeta>()
  private readonly pendingCardDispatches = new Set<string>()
  private readonly answeringCardIds = new Set<string>()
  private readonly cancellingCards = new Map<string, Promise<TaskCard>>()
  private readonly resolvingAttentionIds = new Set<string>()
  private readonly runSettleWaiters = new Map<string, Set<() => void>>()
  private readonly queuedUserRuns: QueuedRunEntry[] = []
  private readonly queuedSystemRuns: QueuedRunEntry[] = []

  private draining = false
  private drainRequested = false
  private suspended = false
  private disposed = false
  private reconcileDrainTimer: ReturnType<typeof globalThis.setTimeout> | undefined

  constructor(options: TaskManagerOptions) {
    this.store = options.store
    this.registries = options.registries
    this.sentinel = options.sentinel
    this.budget = options.budget
    this.now = options.now ?? (() => Date.now())
    this.platform = options.platform ?? process.platform
    this.taskMaxWallMs = options.taskMaxWallMs ?? DEFAULTS.taskMaxWallMs
    this.ownershipRegistry = options.ownershipRegistry
    this.onEvent = options.onEvent
    this.onApproveWatcherUpgrade = options.onApproveWatcherUpgrade
    this.trackExternalRef = options.trackExternalRef
  }

  private nowIso(nowMs: number = this.now()): string {
    return new Date(nowMs).toISOString()
  }

  private stripRuntimeCorrelation(
    req: DispatchTaskRequest,
  ): Omit<DispatchTaskRequest, 'matterId' | 'commitmentId' | 'permissionLevel'> {
    const { matterId: _m, commitmentId: _c, permissionLevel: _p, ...persisted } = req
    return persisted
  }

  private extractCorrelation(source: {
    matterId?: string
    commitmentId?: string
    permissionLevel?: PermissionLevel
  }): RunCorrelationMeta | undefined {
    const meta: RunCorrelationMeta = {}
    if (source.matterId !== undefined) meta.matterId = source.matterId
    if (source.commitmentId !== undefined) meta.commitmentId = source.commitmentId
    if (source.permissionLevel !== undefined) meta.permissionLevel = source.permissionLevel
    return Object.keys(meta).length > 0 ? meta : undefined
  }

  private emitEvent(evt: TaskManagerEvent): void {
    if (!this.onEvent) return
    try {
      const maybePromise = this.onEvent(evt)
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        void (maybePromise as Promise<void>).catch(() => {})
      }
    } catch {
      // Event subscribers must never break task state transitions.
    }
  }

  private totalRunningCount(): number {
    return this.runningRuns.size
  }

  private runningSystemCount(): number {
    let count = 0
    for (const entry of this.runningRuns.values()) {
      if (entry.origin === 'system') count += 1
    }
    return count
  }

  private canStartOrigin(origin: TurnOrigin): boolean {
    const totalCap = DEFAULTS.taskConcurrencyBg + DEFAULTS.taskConcurrencyUserReserve
    if (this.totalRunningCount() >= totalCap) return false
    if (origin === 'system') {
      return this.runningSystemCount() < DEFAULTS.taskConcurrencyBg
    }
    return true
  }

  private isRunQueued(runId: string): boolean {
    return (
      this.queuedUserRuns.some((q) => q.runId === runId) ||
      this.queuedSystemRuns.some((q) => q.runId === runId)
    )
  }

  private enqueueEntry(entry: QueuedRunEntry): void {
    if (entry.origin === 'user') {
      this.queuedUserRuns.push(entry)
    } else {
      this.queuedSystemRuns.push(entry)
    }
  }

  private removeQueuedByRunId(runId: string): QueuedRunEntry | undefined {
    const uIdx = this.queuedUserRuns.findIndex((q) => q.runId === runId)
    if (uIdx !== -1) {
      return this.queuedUserRuns.splice(uIdx, 1)[0]
    }
    const sIdx = this.queuedSystemRuns.findIndex((q) => q.runId === runId)
    if (sIdx !== -1) {
      return this.queuedSystemRuns.splice(sIdx, 1)[0]
    }
    return undefined
  }

  private clearRunTimer(entry: ActiveRunEntry): void {
    if (entry.timer !== undefined) {
      globalThis.clearTimeout(entry.timer)
      entry.timer = undefined
    }
  }

  private registerWorkerOwnership(entry: ActiveRunEntry): void {
    if (!entry.externalRef || !this.ownershipRegistry) return
    this.ownershipRegistry.register(entry.externalRef, {
      role: 'worker',
      turnOrigin: entry.origin,
      accessMode: entry.permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly',
      cwd: entry.cwd,
      permissionTier: entry.permissionTier,
      ...(entry.verificationOnly ? { verificationOnly: true } : {}),
      taskCardId: entry.cardId,
      taskRunId: entry.runId,
    })
  }

  private unregisterWorkerOwnership(entry: ActiveRunEntry): void {
    if (!entry.externalRef || !this.ownershipRegistry) return
    this.ownershipRegistry.unregister(entry.externalRef)
  }

  listCards(filter?: { status?: TaskCardStatus[]; engine?: string }): TaskCard[] {
    const all = this.store.table('task_cards').list()
    return all
      .filter((card) => {
        if (filter?.status && filter.status.length > 0 && !filter.status.includes(card.status)) {
          return false
        }
        if (filter?.engine && card.engine !== filter.engine) {
          return false
        }
        return true
      })
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  getCard(id: string): TaskCard | undefined {
    return this.store.table('task_cards').get(id)
  }

  async createCard(input: CreateCardInput): Promise<{ card: TaskCard | null; deduplicated: boolean }> {
    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)

    if (input.isCandidate && input.sourceRef) {
      const dismissed = this.store.table('dismissed_refs').get(input.sourceRef)
      if (dismissed) {
        return { card: null, deduplicated: true }
      }
      const existing = this.store
        .table('task_cards')
        .list()
        .find((c) => c.sourceRef === input.sourceRef && ACTIVE_CARD_STATUSES.has(c.status))
      if (existing) {
        return { card: existing, deduplicated: true }
      }
    }

    const card: TaskCard = {
      id: createId('tc', nowMs),
      title: input.title,
      description: input.description ?? '',
      status: input.isCandidate ? 'candidate' : 'todo',
      priority: input.priority ?? 'normal',
      engine: input.engine ?? 'dsh',
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      origin: input.origin,
      ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
      isCandidate: input.isCandidate,
      followUpCount: 0,
      ...(input.followUpAt !== undefined ? { followUpAt: input.followUpAt } : {}),
      ...(input.progressNote !== undefined ? { progressNote: input.progressNote } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
      tags: input.tags ? [...input.tags] : [],
    }

    await this.store.table('task_cards').put(card.id, card)
    return { card, deduplicated: false }
  }

  async updateCard(id: string, patch: UpdateCardPatch): Promise<TaskCard> {
    const existing = this.store.table('task_cards').get(id)
    if (!existing) {
      throw new Error(`TaskCard "${id}" not found`)
    }

    if (patch.status !== undefined && patch.status !== existing.status) {
      const allowedTargets = LEGAL_CARD_TRANSITIONS[existing.status]
      if (!allowedTargets.has(patch.status)) {
        throw new Error(`Illegal TaskCard status transition: "${existing.status}" -> "${patch.status}"`)
      }
    }

    const nowIso = this.nowIso()
    return this.store.table('task_cards').update(id, (cur) => {
      const next: TaskCard = {
        ...cur,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.engine !== undefined ? { engine: patch.engine } : {}),
        ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
        ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
        ...(patch.followUpCount !== undefined ? { followUpCount: patch.followUpCount } : {}),
        ...(patch.isCandidate !== undefined ? { isCandidate: patch.isCandidate } : {}),
        updatedAt: nowIso,
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'followUpAt')) {
        if (patch.followUpAt === undefined) delete next.followUpAt
        else next.followUpAt = patch.followUpAt
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'progressNote')) {
        if (patch.progressNote === undefined) delete next.progressNote
        else next.progressNote = patch.progressNote
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'pendingQuestion')) {
        if (patch.pendingQuestion === undefined) delete next.pendingQuestion
        else next.pendingQuestion = patch.pendingQuestion
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'latestRunId')) {
        if (patch.latestRunId === undefined) delete next.latestRunId
        else next.latestRunId = patch.latestRunId
      }
      return next
    })
  }

  async acceptCandidate(id: string): Promise<TaskCard> {
    const existing = this.store.table('task_cards').get(id)
    if (!existing) {
      throw new Error(`TaskCard "${id}" not found`)
    }
    if (existing.status !== 'candidate') {
      throw new Error(`TaskCard "${id}" is "${existing.status}", expected "candidate"`)
    }
    return this.updateCard(id, { status: 'todo', isCandidate: false })
  }

  async dismissCandidate(id: string, reason?: string): Promise<void> {
    const existing = this.store.table('task_cards').get(id)
    if (!existing) {
      throw new Error(`TaskCard "${id}" not found`)
    }
    if (existing.status !== 'candidate') {
      throw new Error(`TaskCard "${id}" is "${existing.status}", expected "candidate"`)
    }

    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)
    const trimmedReason = reason?.trim() || undefined
    await this.updateCard(id, { status: 'cancelled' })

    if (existing.sourceRef) {
      await this.store.table('dismissed_refs').put(existing.sourceRef, {
        sourceRef: existing.sourceRef,
        dismissedAt: nowIso,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      })
    }

    const fbId = createId('fb', nowMs)
    const detail = trimmedReason ?? existing.sourceRef
    await this.store.table('feedback_events').put(fbId, {
      id: fbId,
      kind: 'candidate_dismissed',
      refId: existing.id,
      ...(detail ? { detail } : {}),
      createdAt: nowIso,
    })
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<DispatchTaskResult> {
    return this.dispatchTaskInternal(req, { bypassCwdAllowlistOnce: false })
  }

  private checkSystemBudgetAllowance(origin: TurnOrigin, engine: TaskRun['engine']): string | null {
    if (origin !== 'system' || !this.budget) return null
    const autoCheck = this.budget.canRunAutomatic()
    if (!autoCheck.allowed) {
      return 'budget_tripped'
    }
    if (engine !== 'dsh') {
      const missingCheck = this.budget.canRunSystemMissingUsage()
      if (!missingCheck.allowed) {
        return 'missing_usage_cap'
      }
    }
    return null
  }

  private checkDispatchPreconditions(
    card: TaskCard,
    req: DispatchTaskRequest,
  ): { ok: true; engine: TaskRun['engine'] } | { ok: false; reason: string } {
    if (card.status === 'done' || card.status === 'cancelled' || card.status === 'candidate') {
      return { ok: false, reason: `Cannot dispatch TaskCard in status "${card.status}"` }
    }

    const hasStoredActiveRun = this.store
      .table('task_runs')
      .list()
      .some((r) => r.taskCardId === card.id && (r.status === 'running' || r.status === 'queued'))
    if (this.activeCardRuns.has(card.id) || hasStoredActiveRun) {
      return { ok: false, reason: `TaskCard "${card.id}" already has an active run` }
    }

    const callerOwnership: SessionOwnership = {
      role: 'steward',
      turnOrigin: req.origin,
      accessMode: req.accessMode,
    }
    const guard = this.sentinel.evaluateSyncGuard(
      callerOwnership,
      'dafeiyu_dispatch_task',
      {
        permissionTier: req.permissionTier,
        ...(req.permissionLevel !== undefined ? { permissionLevel: req.permissionLevel } : {}),
        cwd: req.cwd,
        engine: req.engine,
      },
      {
        homeDir: '',
        dshHome: this.store.paths.dshHome,
        platform: this.platform,
      },
    )
    if (!guard.allow || (req.origin === 'system' && req.permissionTier !== 'readonly')) {
      return {
        ok: false,
        reason: guard.reason ?? 'System-initiated turns cannot dispatch non-readonly tasks',
      }
    }

    if (!isRunEngine(req.engine)) {
      return { ok: false, reason: `Unsupported execution engine "${req.engine}"` }
    }

    if (!this.registries.executors.get(req.engine)) {
      return { ok: false, reason: `No executor registered for engine "${req.engine}"` }
    }

    const budgetRejection = this.checkSystemBudgetAllowance(req.origin, req.engine)
    if (budgetRejection) {
      return { ok: false, reason: budgetRejection }
    }

    return { ok: true, engine: req.engine }
  }

  private async dispatchTaskInternal(
    req: DispatchTaskRequest,
    opts: { bypassCwdAllowlistOnce: boolean; bypassApprovalOnce?: boolean },
  ): Promise<DispatchTaskResult> {
    if (this.disposed) {
      throw new Error('TaskManager is disposed')
    }
    if (this.suspended) {
      throw new Error('TaskManager is suspended in passive mode')
    }

    const lockKey = req.taskCardId
    if (lockKey) {
      if (this.pendingCardDispatches.has(lockKey)) {
        const existing = this.store.table('task_cards').get(lockKey)
        if (!existing) throw new Error(`TaskCard "${lockKey}" not found`)
        return {
          card: existing,
          status: 'rejected',
          reason: `TaskCard "${lockKey}" dispatch is already in progress`,
        }
      }
      this.pendingCardDispatches.add(lockKey)
    }

    try {
      const nowMs = this.now()
      const nowIso = this.nowIso(nowMs)

      let card: TaskCard
      if (req.taskCardId) {
        const found = this.store.table('task_cards').get(req.taskCardId)
        if (!found) {
          throw new Error(`TaskCard "${req.taskCardId}" not found`)
        }
        card = found
      } else {
        const created = await this.createCard({
          title: req.title?.trim() || req.prompt.slice(0, 80).trim() || 'Untitled task',
          description: req.description ?? req.prompt,
          engine: isRunEngine(req.engine) ? req.engine : 'manual',
          cwd: req.cwd,
          origin: req.origin === 'system' ? 'steward_split' : 'manual',
          isCandidate: false,
        })
        card = created.card!
        if (this.disposed || this.suspended) {
          return {
            card,
            status: 'rejected',
            reason: this.disposed
              ? 'TaskManager is disposed'
              : 'TaskManager is suspended in passive mode',
          }
        }
      }

      const precheck = this.checkDispatchPreconditions(card, req)
      if (!precheck.ok) {
        return {
          card,
          status: 'rejected',
          reason: precheck.reason,
        }
      }

      const callerOwnership: SessionOwnership = {
        role: 'steward',
        turnOrigin: req.origin,
        accessMode: req.accessMode,
      }

      if (!opts.bypassCwdAllowlistOnce) {
        const settings = this.store.getSettings()
        const cwdCheck = this.sentinel.checkCwdDispatch(
          callerOwnership,
          req.cwd,
          settings.allowlistRoots,
          this.platform,
        )
        if (!cwdCheck.allowed) {
          if (!cwdCheck.requiresAllowlistPrompt) {
            return {
              card,
              status: 'rejected',
              reason: cwdCheck.reason,
            }
          }

          const blockedCard = await this.updateCard(card.id, {
            status: 'blocked',
            cwd: card.cwd ?? req.cwd,
          })
          const attention: AttentionItem = {
            id: createId('att', nowMs),
            kind: 'cwd_allowlist',
            title: `Allow working directory for "${blockedCard.title}"`,
            summary: cwdCheck.reason,
            relatedId: blockedCard.id,
            payload: {
              cwd: req.cwd,
              dispatchReq: { ...this.stripRuntimeCorrelation(req), taskCardId: blockedCard.id },
            },
            status: 'open',
            createdAt: nowIso,
          }
          await this.store.table('attention_items').put(attention.id, attention)
          this.emitEvent({
            kind: 'attention.opened',
            card: blockedCard,
            attention,
            ...this.extractCorrelation(req),
          })
          return {
            card: blockedCard,
            attention,
            status: 'awaiting_allowlist',
            reason: cwdCheck.reason,
          }
        }
      } else if (!normalizeFsPath(req.cwd, this.platform)) {
        return {
          card,
          status: 'rejected',
          reason: 'Target working directory is empty or invalid',
        }
      }

      if (precheck.engine === 'codex' || precheck.engine === 'agy') {
        const executor = this.registries.executors.get(precheck.engine)!
        const probe = await executor.probe()
        if (this.disposed || this.suspended) {
          return {
            card,
            status: 'rejected',
            reason: this.disposed
              ? 'TaskManager is disposed'
              : 'TaskManager is suspended in passive mode',
          }
        }
        if (!probe.available) {
          const summary =
            probe.setupHint ??
            probe.reason ??
            `Engine "${precheck.engine}" is currently unavailable`
          const attention: AttentionItem = {
            id: createId('att', nowMs),
            kind: 'engine_unavailable',
            title: `Engine "${precheck.engine}" unavailable for "${card.title}"`,
            summary,
            relatedId: card.id,
            payload: {
              engine: precheck.engine,
              ...(probe.reason ? { reason: probe.reason } : {}),
              ...(probe.setupHint ? { setupHint: probe.setupHint } : {}),
              taskCardId: card.id,
            },
            status: 'open',
            createdAt: nowIso,
          }
          await this.store.table('attention_items').put(attention.id, attention)
          this.emitEvent({
            kind: 'attention.opened',
            card,
            attention,
            ...this.extractCorrelation(req),
          })
          return {
            card,
            attention,
            status: 'rejected',
            reason: probe.reason ?? summary,
          }
        }
      }

      if (
        precheck.engine === 'agy' &&
        req.permissionTier === 'workspace-write' &&
        req.accessMode !== 'danger-full-access' &&
        !opts.bypassApprovalOnce
      ) {
        const blockedCard = await this.updateCard(card.id, {
          status: 'blocked',
          cwd: card.cwd ?? req.cwd,
        })
        const reason = 'AGY workspace-write dispatch requires explicit user approval'
        const attention: AttentionItem = {
          id: createId('att', nowMs),
          kind: 'approval',
          title: `Approve workspace-write for AGY task "${blockedCard.title}"`,
          summary: reason,
          relatedId: blockedCard.id,
          payload: {
            engine: 'agy',
            permissionTier: req.permissionTier,
            taskCardId: blockedCard.id,
            ...(opts.bypassCwdAllowlistOnce ? { cwdApprovedOnce: true } : {}),
            dispatchReq: { ...this.stripRuntimeCorrelation(req), taskCardId: blockedCard.id },
          },
          status: 'open',
          createdAt: nowIso,
        }
        await this.store.table('attention_items').put(attention.id, attention)
        this.emitEvent({
          kind: 'attention.opened',
          card: blockedCard,
          attention,
          ...this.extractCorrelation(req),
        })
        return {
          card: blockedCard,
          attention,
          status: 'awaiting_approval',
          reason,
        }
      }

      const run: TaskRun = {
        id: createId('run', nowMs),
        taskCardId: card.id,
        engine: precheck.engine,
        prompt: req.prompt,
        cwd: req.cwd,
        permissionTier: req.permissionTier,
        origin: req.origin,
        status: 'queued',
      }
      await this.store.table('task_runs').put(run.id, run)
      this.activeCardRuns.set(card.id, run.id)
      this.runAccessModes.set(run.id, req.accessMode)
      const correlation = this.extractCorrelation(req)
      if (correlation) {
        this.runCorrelations.set(run.id, correlation)
      }

      if (this.canStartOrigin(req.origin)) {
        const launchRes = await this.launchRun(run, card)
        if (!launchRes.launched) {
          return {
            card: launchRes.card,
            run: launchRes.run,
            status: 'rejected',
            reason: launchRes.reason ?? 'Failed to start run',
          }
        }
        return {
          card: launchRes.card,
          run: launchRes.run,
          status: 'running',
        }
      }

      this.enqueueEntry({
        runId: run.id,
        cardId: card.id,
        origin: run.origin,
        engine: run.engine,
      })

      const queuedCard = await this.store.table('task_cards').update(card.id, (cur) => {
        const next: TaskCard = {
          ...cur,
          status: 'todo',
          cwd: cur.cwd ?? req.cwd,
          latestRunId: run.id,
          updatedAt: nowIso,
        }
        delete next.pendingQuestion
        return next
      })
      this.emitEvent({
        kind: 'task.queued',
        card: queuedCard,
        run,
        ...this.runCorrelations.get(run.id),
      })
      return {
        card: queuedCard,
        run,
        status: 'queued',
      }
    } finally {
      if (lockKey) {
        this.pendingCardDispatches.delete(lockKey)
      }
    }
  }

  private async launchRun(
    run: TaskRun,
    card: TaskCard,
  ): Promise<{ card: TaskCard; run: TaskRun; launched: boolean; reason?: string }> {
    const executor = this.registries.executors.get(run.engine)
    if (!executor) {
      this.runAccessModes.delete(run.id)
      this.runCorrelations.delete(run.id)
      if (this.activeCardRuns.get(card.id) === run.id) {
        this.activeCardRuns.delete(card.id)
      }
      const failedRun = await this.store.table('task_runs').update(run.id, (cur) => ({
        ...cur,
        status: 'failed',
        endedAt: this.nowIso(),
        errorRaw: `No executor registered for engine "${run.engine}"`,
      }))
      const failedCard = await this.store.table('task_cards').update(card.id, (cur) => ({
        ...cur,
        status: 'failed',
        updatedAt: this.nowIso(),
      }))
      return {
        card: failedCard,
        run: failedRun,
        launched: false,
        reason: failedRun.errorRaw,
      }
    }

    const budgetRejection = this.checkSystemBudgetAllowance(run.origin, run.engine)
    if (budgetRejection) {
      this.runAccessModes.delete(run.id)
      this.runCorrelations.delete(run.id)
      if (this.activeCardRuns.get(card.id) === run.id) {
        this.activeCardRuns.delete(card.id)
      }
      const failedRun = await this.store.table('task_runs').update(run.id, (cur) => ({
        ...cur,
        status: 'failed',
        endedAt: this.nowIso(),
        errorRaw: budgetRejection,
      }))
      const failedCard = await this.store.table('task_cards').update(card.id, (cur) => ({
        ...cur,
        status: 'failed',
        updatedAt: this.nowIso(),
      }))
      return {
        card: failedCard,
        run: failedRun,
        launched: false,
        reason: budgetRejection,
      }
    }

    const correlation = this.runCorrelations.get(run.id)
    const verificationOnly =
      run.engine === 'dsh' &&
      run.permissionTier === 'readonly' &&
      correlation?.permissionLevel === 'L1'
    const abortController = new AbortController()
    const entry: ActiveRunEntry = {
      runId: run.id,
      cardId: card.id,
      origin: run.origin,
      engine: run.engine,
      permissionTier: run.permissionTier,
      ...(verificationOnly ? { verificationOnly: true } : {}),
      cwd: run.cwd,
      abortController,
      settled: false,
      cancelled: false,
      timedOut: false,
    }

    // Reserve slot synchronously before any async I/O.
    this.runningRuns.set(run.id, entry)
    this.activeCardRuns.set(card.id, run.id)

    const startedAt = this.nowIso()
    let runningRun: TaskRun
    let runningCard: TaskCard
    try {
      runningRun = await this.store.table('task_runs').update(run.id, (cur) => ({
        ...cur,
        status: 'running',
        startedAt,
      }))
      runningCard = await this.store.table('task_cards').update(card.id, (cur) => {
        const next: TaskCard = {
          ...cur,
          status: 'running',
          cwd: cur.cwd ?? run.cwd,
          latestRunId: run.id,
          updatedAt: startedAt,
        }
        delete next.pendingQuestion
        return next
      })
    } catch (err) {
      this.releaseActiveEntry(entry)
      throw err
    }

    if (entry.cancelled || this.disposed || this.suspended) {
      if (this.suspended) {
        this.releaseActiveEntry(entry)
        return {
          card: this.store.table('task_cards').get(card.id) ?? runningCard,
          run: this.store.table('task_runs').get(run.id) ?? runningRun,
          launched: false,
          reason: 'Run suspended on lease loss',
        }
      }
      if (!entry.settlingPromise) {
        entry.settlingPromise = this.settleCancelledBeforeHandle(entry)
      }
      await entry.settlingPromise
      return {
        card: this.store.table('task_cards').get(card.id) ?? runningCard,
        run: this.store.table('task_runs').get(run.id) ?? runningRun,
        launched: false,
        reason: 'Run cancelled before start',
      }
    }

    const timer = globalThis.setTimeout(() => {
      if (entry.settled || entry.cancelled || entry.settlingPromise || this.disposed || this.suspended) return
      const p = this.handleTimeout(entry, executor)
      entry.settlingPromise = p
      p.catch(() => {})
    }, this.taskMaxWallMs)
    ;(timer as { unref?: () => void } | undefined)?.unref?.()
    entry.timer = timer

    const accessMode = this.runAccessModes.get(run.id)
    let handle: ExecutorRunHandle
    try {
      handle = await executor.start({
        runId: run.id,
        taskCardId: card.id,
        prompt: run.prompt,
        cwd: run.cwd,
        permissionTier: run.permissionTier,
        ...(entry.verificationOnly ? { verificationOnly: true } : {}),
        ...(accessMode ? { accessMode } : {}),
        origin: run.origin,
        signal: abortController.signal,
        maxSteps: DEFAULTS.taskMaxSteps,
        maxWallMs: this.taskMaxWallMs,
        onExternalRef: (ref) => {
          if (entry.released || this.suspended || this.disposed) return
          this.retainTrackedExternalRef(entry, ref)
          if (!entry.externalRef) {
            entry.externalRef = ref
          }
        },
      })
    } catch (err) {
      if (entry.cancelled || entry.timedOut || this.suspended) {
        if (entry.settlingPromise) {
          await entry.settlingPromise
        }
        return {
          card: this.store.table('task_cards').get(card.id) ?? runningCard,
          run: this.store.table('task_runs').get(run.id) ?? runningRun,
          launched: false,
          reason: err instanceof Error ? err.message : String(err),
        }
      }
      if (!entry.settlingPromise) {
        entry.settlingPromise = this.settleFailed(entry, err)
      }
      await entry.settlingPromise
      return {
        card: this.store.table('task_cards').get(card.id) ?? runningCard,
        run: this.store.table('task_runs').get(run.id) ?? runningRun,
        launched: false,
        reason: err instanceof Error ? err.message : String(err),
      }
    }

    if (entry.cancelled || entry.timedOut || this.disposed || this.suspended) {
      handle.result.catch(() => {})
      if (
        handle.externalRef &&
        !entry.settled &&
        !entry.released &&
        !this.suspended &&
        !this.disposed
      ) {
        this.retainTrackedExternalRef(entry, handle.externalRef)
        if (!entry.externalRef) entry.externalRef = handle.externalRef
      }
      await executor.cancel(run.id).catch(() => {})
      if (this.suspended) {
        this.releaseActiveEntry(entry)
        return {
          card: this.store.table('task_cards').get(card.id) ?? runningCard,
          run: this.store.table('task_runs').get(run.id) ?? runningRun,
          launched: false,
          reason: 'Run suspended on lease loss',
        }
      }
      if (!entry.settled && !entry.settlingPromise) {
        entry.settlingPromise = this.settleCancelledBeforeHandle(entry)
      }
      if (entry.settlingPromise) {
        await entry.settlingPromise
      }
      return {
        card: this.store.table('task_cards').get(card.id) ?? runningCard,
        run: this.store.table('task_runs').get(run.id) ?? runningRun,
        launched: false,
        reason: 'Run cancelled or timed out during start',
      }
    }

    entry.handle = handle
    if (handle.externalRef) {
      entry.externalRef = handle.externalRef
      this.retainTrackedExternalRef(entry, handle.externalRef)
      this.registerWorkerOwnership(entry)
    }

    const persistStart = (async () => {
      if (handle.externalRef) {
        runningRun = await this.store.table('task_runs').update(run.id, (cur) => ({
          ...cur,
          externalRef: handle.externalRef,
        }))
      }
    })()
    entry.startPersistPromise = persistStart

    // Attach settlement listener synchronously so fast rejections never go unhandled.
    handle.result.then(
      (res) => {
        if (entry.settled || entry.cancelled || entry.timedOut || entry.settlingPromise || this.suspended) return
        const p = this.settleOutcome(entry, res)
        entry.settlingPromise = p
        p.catch(() => {})
      },
      (err) => {
        if (entry.settled || entry.cancelled || entry.timedOut || entry.settlingPromise || this.suspended) return
        const p = this.settleFailureOrIgnore(entry, err)
        entry.settlingPromise = p
        p.catch(() => {})
      },
    )

    await persistStart
    if (!entry.settled && !this.suspended) {
      this.emitEvent({
        kind: 'task.started',
        card: runningCard,
        run: runningRun,
        ...this.runCorrelations.get(run.id),
      })
    }

    return { card: runningCard, run: runningRun, launched: true }
  }

  private retainTrackedExternalRef(entry: ActiveRunEntry, externalRef: string | undefined): void {
    if (entry.released || this.suspended || this.disposed) return
    const trimmed = externalRef?.trim()
    if (!trimmed || !this.trackExternalRef) return
    if (!entry.trackedExternalRefs) {
      entry.trackedExternalRefs = new Set<string>()
    }
    if (entry.trackedExternalRefs.has(trimmed)) return
    entry.trackedExternalRefs.add(trimmed)
    this.trackExternalRef(trimmed, true)
  }

  private releaseTrackedExternalRefs(entry: ActiveRunEntry): void {
    if (!entry.trackedExternalRefs || !this.trackExternalRef) return
    for (const ref of entry.trackedExternalRefs) {
      this.trackExternalRef(ref, false)
    }
    entry.trackedExternalRefs.clear()
  }

  private async settleCancelledBeforeHandle(entry: ActiveRunEntry): Promise<void> {
    if (entry.settled || this.suspended || this.disposed) return
    entry.settled = true
    const nowIso = this.nowIso()
    const externalRef = entry.handle?.externalRef ?? entry.externalRef
    this.retainTrackedExternalRef(entry, externalRef)
    try {
      await this.store.table('task_runs').update(entry.runId, (cur) => ({
        ...cur,
        status: 'cancelled',
        ...(externalRef ? { externalRef } : {}),
        endedAt: nowIso,
      }))
    } finally {
      this.releaseActiveEntry(entry)
    }
    await this.drainQueue()
  }

  private notifyRunSettled(runId: string): void {
    const waiters = this.runSettleWaiters.get(runId)
    if (!waiters || waiters.size === 0) return
    this.runSettleWaiters.delete(runId)
    for (const wake of Array.from(waiters)) {
      try {
        wake()
      } catch {
        // Ignore waiter errors.
      }
    }
  }

  private notifyAllRunWaiters(): void {
    for (const runId of Array.from(this.runSettleWaiters.keys())) {
      this.notifyRunSettled(runId)
    }
  }

  /** Wait up to `timeoutMs` for a queued/running `TaskRun` to reach a terminal state. */
  async waitForRunSettled(
    runId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<TaskRun | undefined> {
    const initial = this.store.table('task_runs').get(runId)
    if (!initial) return undefined
    if (initial.status !== 'queued' && initial.status !== 'running') {
      return initial
    }
    if (timeoutMs <= 0 || signal?.aborted || this.disposed || this.suspended) {
      return initial
    }
    if (!this.runningRuns.has(runId) && !this.isRunQueued(runId)) {
      return this.store.table('task_runs').get(runId) ?? initial
    }

    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        globalThis.clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        const set = this.runSettleWaiters.get(runId)
        if (set) {
          set.delete(finish)
          if (set.size === 0) this.runSettleWaiters.delete(runId)
        }
        resolve()
      }

      let set = this.runSettleWaiters.get(runId)
      if (!set) {
        set = new Set()
        this.runSettleWaiters.set(runId, set)
      }
      set.add(finish)

      const timer = globalThis.setTimeout(finish, timeoutMs)
      ;(timer as { unref?: () => void } | undefined)?.unref?.()
      if (signal) {
        signal.addEventListener('abort', finish, { once: true })
      }

      const current = this.store.table('task_runs').get(runId)
      if (!current || (current.status !== 'queued' && current.status !== 'running')) {
        finish()
      }
    })

    return this.store.table('task_runs').get(runId)
  }

  private releaseActiveEntry(entry: ActiveRunEntry): void {
    entry.released = true
    this.clearRunTimer(entry)
    this.unregisterWorkerOwnership(entry)
    this.releaseTrackedExternalRefs(entry)
    this.runAccessModes.delete(entry.runId)
    this.runCorrelations.delete(entry.runId)
    this.runningRuns.delete(entry.runId)
    if (this.activeCardRuns.get(entry.cardId) === entry.runId) {
      this.activeCardRuns.delete(entry.cardId)
    }
    this.notifyRunSettled(entry.runId)
  }

  private async recordBudgetUsage(
    origin: TurnOrigin,
    usage: TaskRun['usage'] | null | undefined,
    recordMissingOnSystem: boolean,
  ): Promise<void> {
    if (!this.budget) return
    if (usage) {
      if (origin === 'user') {
        await this.budget.recordInteractive(usage.billableEquivalentTokens).catch(() => {})
      } else {
        await this.budget
          .recordAutonomous({ tokens: usage.billableEquivalentTokens })
          .catch(() => {})
      }
      return
    }
    if (origin === 'system' && recordMissingOnSystem) {
      await this.budget.recordAutonomousMissingUsage().catch(() => {})
    }
  }

  private async settleOutcome(entry: ActiveRunEntry, res: ExecutorRunResult): Promise<void> {
    if (entry.settled || entry.cancelled || entry.timedOut || this.suspended || this.disposed) return
    if (res.outcome === 'succeeded' && (!res.text || !res.text.trim())) {
      await this.settleFailed(
        entry,
        new Error('Worker finished with empty output (0 bytes); refusing to mark task succeeded'),
      )
      return
    }
    entry.settled = true

    if (entry.startPersistPromise) {
      await entry.startPersistPromise.catch(() => {})
    }
    if (this.suspended || this.disposed) {
      this.releaseActiveEntry(entry)
      return
    }

    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)
    const externalRef = res.externalRef ?? entry.handle?.externalRef ?? entry.externalRef
    this.retainTrackedExternalRef(entry, externalRef)

    const correlation = this.runCorrelations.get(entry.runId)
    let settledCard: TaskCard | undefined
    let settledRun: TaskRun | undefined
    let openedAttention: AttentionItem | undefined
    let eventKind: TaskManagerEventKind = 'task.completed'

    try {
      const resultFile = await this.store.writeRunOutput(entry.runId, res.text)
      if (this.suspended || this.disposed) return
      const resultSummary = normalizeResultSummary(res.text)

      if (res.outcome === 'needs_input') {
        const questionText = res.questionText?.trim() || 'Input required'
        settledRun = await this.store.table('task_runs').update(entry.runId, (cur) => ({
          ...cur,
          status: 'needs_input',
          ...(externalRef ? { externalRef } : {}),
          endedAt: nowIso,
          resultSummary,
          resultFile,
          questionText,
          usage: res.usage ?? null,
        }))

        settledCard = await this.store.table('task_cards').update(entry.cardId, (cur) => ({
          ...cur,
          status: 'waiting_human',
          pendingQuestion: {
            question: questionText,
            runId: entry.runId,
            askedAt: nowIso,
          },
          updatedAt: nowIso,
        }))

        openedAttention = {
          id: createId('att', nowMs),
          kind: 'question',
          title: `Question from "${settledCard.title}"`,
          summary: questionText,
          relatedId: settledCard.id,
          payload: {
            taskCardId: settledCard.id,
            taskRunId: settledRun.id,
            question: questionText,
          },
          status: 'open',
          createdAt: nowIso,
        }
        await this.store.table('attention_items').put(openedAttention.id, openedAttention)
        eventKind = 'attention.opened'
      } else {
        settledRun = await this.store.table('task_runs').update(entry.runId, (cur) => ({
          ...cur,
          status: 'succeeded',
          ...(externalRef ? { externalRef } : {}),
          endedAt: nowIso,
          resultSummary,
          resultFile,
          usage: res.usage ?? null,
        }))

        settledCard = await this.store.table('task_cards').update(entry.cardId, (cur) => {
          const next: TaskCard = {
            ...cur,
            status: 'done',
            updatedAt: nowIso,
          }
          delete next.pendingQuestion
          delete next.followUpAt
          return next
        })
        eventKind = 'task.completed'
      }

      await this.recordBudgetUsage(entry.origin, res.usage ?? null, true)
    } finally {
      this.releaseActiveEntry(entry)
    }

    if (settledCard && settledRun) {
      this.emitEvent({
        kind: eventKind,
        card: settledCard,
        run: settledRun,
        ...(openedAttention ? { attention: openedAttention } : {}),
        ...correlation,
      })
    }

    await this.drainQueue()
  }

  private async settleFailureOrIgnore(entry: ActiveRunEntry, err: unknown): Promise<void> {
    if (entry.settled || entry.cancelled || entry.timedOut || this.suspended || this.disposed) return
    await this.settleFailed(entry, err)
  }

  private async settleFailed(entry: ActiveRunEntry, err: unknown): Promise<void> {
    if (entry.settled || this.suspended || this.disposed) return
    entry.settled = true

    if (entry.startPersistPromise) {
      await entry.startPersistPromise.catch(() => {})
    }
    if (this.suspended || this.disposed) {
      this.releaseActiveEntry(entry)
      return
    }

    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)
    const errorMessage = err instanceof Error ? err.message : String(err)
    const externalRef = entry.handle?.externalRef ?? entry.externalRef
    this.retainTrackedExternalRef(entry, externalRef)

    const correlation = this.runCorrelations.get(entry.runId)
    let failedRun: TaskRun | undefined
    let failedCard: TaskCard | undefined
    let attention: AttentionItem | undefined

    try {
      failedRun = await this.store.table('task_runs').update(entry.runId, (cur) => ({
        ...cur,
        status: 'failed',
        ...(externalRef ? { externalRef } : {}),
        endedAt: nowIso,
        errorRaw: errorMessage,
      }))

      failedCard = await this.store.table('task_cards').update(entry.cardId, (cur) => ({
        ...cur,
        status: 'failed',
        updatedAt: nowIso,
      }))

      attention = {
        id: createId('att', nowMs),
        kind: 'task_failed',
        title: `Task failed: "${failedCard.title}"`,
        summary: errorMessage,
        relatedId: failedCard.id,
        payload: {
          taskCardId: failedCard.id,
          taskRunId: failedRun.id,
          error: errorMessage,
        },
        status: 'open',
        createdAt: nowIso,
      }
      await this.store.table('attention_items').put(attention.id, attention)
      if (entry.handle !== undefined) {
        await this.recordBudgetUsage(entry.origin, null, true)
      }
    } finally {
      this.releaseActiveEntry(entry)
    }

    if (failedCard && failedRun) {
      this.emitEvent({
        kind: 'task.failed',
        card: failedCard,
        run: failedRun,
        ...(attention ? { attention } : {}),
        ...correlation,
      })
    }

    await this.drainQueue()
  }

  private async handleTimeout(entry: ActiveRunEntry, executor: ExecutorAdapter): Promise<void> {
    if (entry.settled || entry.cancelled || this.disposed || this.suspended) return
    entry.timedOut = true
    entry.settled = true

    entry.abortController.abort(new Error(`TaskRun "${entry.runId}" timed out after ${this.taskMaxWallMs}ms`))
    await executor.cancel(entry.runId).catch(() => {})

    if (entry.startPersistPromise) {
      await entry.startPersistPromise.catch(() => {})
    }
    if (this.suspended || this.disposed) {
      this.releaseActiveEntry(entry)
      return
    }

    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)
    const errorMessage = `Timed out after ${this.taskMaxWallMs}ms`
    const externalRef = entry.handle?.externalRef ?? entry.externalRef
    this.retainTrackedExternalRef(entry, externalRef)

    const correlation = this.runCorrelations.get(entry.runId)
    let timedOutRun: TaskRun | undefined
    let failedCard: TaskCard | undefined
    let attention: AttentionItem | undefined

    try {
      timedOutRun = await this.store.table('task_runs').update(entry.runId, (cur) => ({
        ...cur,
        status: 'timed_out',
        ...(externalRef ? { externalRef } : {}),
        endedAt: nowIso,
        errorRaw: errorMessage,
      }))

      failedCard = await this.store.table('task_cards').update(entry.cardId, (cur) => ({
        ...cur,
        status: 'failed',
        updatedAt: nowIso,
      }))

      attention = {
        id: createId('att', nowMs),
        kind: 'task_failed',
        title: `Task timed out: "${failedCard.title}"`,
        summary: errorMessage,
        relatedId: failedCard.id,
        payload: {
          taskCardId: failedCard.id,
          taskRunId: timedOutRun.id,
          error: errorMessage,
        },
        status: 'open',
        createdAt: nowIso,
      }
      await this.store.table('attention_items').put(attention.id, attention)
      await this.recordBudgetUsage(entry.origin, null, true)
    } finally {
      this.releaseActiveEntry(entry)
    }

    if (failedCard && timedOutRun) {
      this.emitEvent({
        kind: 'task.failed',
        card: failedCard,
        run: timedOutRun,
        ...(attention ? { attention } : {}),
        ...correlation,
      })
    }

    await this.drainQueue()
  }

  private async drainQueue(): Promise<void> {
    if (this.disposed || this.suspended) return
    if (this.draining) {
      this.drainRequested = true
      return
    }
    this.draining = true

    try {
      while (!this.disposed && !this.suspended) {
        this.drainRequested = false
        let picked: QueuedRunEntry | undefined

        if (this.canStartOrigin('user')) {
          const idx = this.queuedUserRuns.findIndex((q) => Boolean(this.registries.executors.get(q.engine)))
          if (idx !== -1) {
            picked = this.queuedUserRuns.splice(idx, 1)[0]
          }
        }

        if (!picked && this.canStartOrigin('system')) {
          const idx = this.queuedSystemRuns.findIndex((q) => Boolean(this.registries.executors.get(q.engine)))
          if (idx !== -1) {
            picked = this.queuedSystemRuns.splice(idx, 1)[0]
          }
        }

        if (!picked) break

        const run = this.store.table('task_runs').get(picked.runId)
        const card = this.store.table('task_cards').get(picked.cardId)
        if (!run || !card || run.status !== 'queued') {
          if (this.activeCardRuns.get(picked.cardId) === picked.runId) {
            this.activeCardRuns.delete(picked.cardId)
          }
          this.runAccessModes.delete(picked.runId)
          this.runCorrelations.delete(picked.runId)
          continue
        }
        if (card.status === 'done' || card.status === 'cancelled') {
          if (this.activeCardRuns.get(picked.cardId) === picked.runId) {
            this.activeCardRuns.delete(picked.cardId)
          }
          this.runAccessModes.delete(picked.runId)
          this.runCorrelations.delete(picked.runId)
          await this.store.table('task_runs').update(run.id, (cur) => ({
            ...cur,
            status: 'cancelled',
            endedAt: this.nowIso(),
          }))
          continue
        }

        await this.launchRun(run, card)
      }
    } finally {
      this.draining = false
      if (this.drainRequested && !this.disposed && !this.suspended) {
        void this.drainQueue()
      }
    }
  }

  async answerQuestion(taskCardId: string, answer: string): Promise<TaskRun> {
    const trimmedAnswer = answer.trim()
    if (!trimmedAnswer) {
      throw new Error('Answer text must not be empty')
    }
    if (this.answeringCardIds.has(taskCardId)) {
      throw new Error(`Answer submission for TaskCard "${taskCardId}" is already in progress`)
    }
    this.answeringCardIds.add(taskCardId)

    try {
      const card = this.store.table('task_cards').get(taskCardId)
      if (!card) {
        throw new Error(`TaskCard "${taskCardId}" not found`)
      }
      if (card.status !== 'waiting_human' || !card.pendingQuestion?.question) {
        throw new Error(`TaskCard "${taskCardId}" is not waiting_human with a pending question`)
      }
      if (this.activeCardRuns.has(taskCardId)) {
        throw new Error(`TaskCard "${taskCardId}" already has an active run`)
      }

      const prevRunId = card.pendingQuestion.runId ?? card.latestRunId
      const prevRun = prevRunId ? this.store.table('task_runs').get(prevRunId) : undefined

      const questionPrompt = card.pendingQuestion.question
      const basePrompt = prevRun?.prompt ?? card.description
      const resumedPrompt = [
        basePrompt,
        '',
        `Previous question: ${questionPrompt}`,
        `User answer: ${trimmedAnswer}`,
      ].join('\n')

      const engine = prevRun?.engine ?? (isRunEngine(card.engine) ? card.engine : 'dsh')
      const cwd = prevRun?.cwd ?? card.cwd ?? this.store.paths.workspaceDir
      const permissionTier: PermissionTier = prevRun?.permissionTier ?? 'readonly'
      const origin: TurnOrigin = prevRun?.origin ?? 'user'

      const resumedReq: DispatchTaskRequest = {
        taskCardId: card.id,
        prompt: resumedPrompt,
        engine,
        cwd,
        permissionTier,
        origin,
        accessMode: permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly',
      }

      const precheck = this.checkDispatchPreconditions(card, resumedReq)
      if (!precheck.ok) {
        throw new Error(precheck.reason)
      }

      const openQuestionAttIds = this.store
        .table('attention_items')
        .list()
        .filter(
          (a) =>
            a.status === 'open' &&
            a.kind === 'question' &&
            (a.relatedId === taskCardId || a.payload?.taskCardId === taskCardId),
        )
        .map((a) => a.id)

      const res = await this.dispatchTaskInternal(resumedReq, { bypassCwdAllowlistOnce: true })
      const nowIso = this.nowIso()

      if ((res.status !== 'running' && res.status !== 'queued') || !res.run) {
        if (res.run && res.card.status === 'failed') {
          for (const attId of openQuestionAttIds) {
            const currentAtt = this.store.table('attention_items').get(attId)
            if (currentAtt?.status === 'open') {
              await this.store.table('attention_items').update(attId, (cur) => ({
                ...cur,
                status: 'dismissed',
                resolvedAt: nowIso,
                resolution: 'dispatch_failed',
              }))
            }
          }
        }
        throw new Error(res.reason ?? `Failed to queue resumed TaskRun for "${taskCardId}"`)
      }

      for (const attId of openQuestionAttIds) {
        const currentAtt = this.store.table('attention_items').get(attId)
        if (currentAtt?.status === 'open') {
          await this.store.table('attention_items').update(attId, (cur) => ({
            ...cur,
            status: 'resolved',
            resolvedAt: nowIso,
            resolution: trimmedAnswer,
          }))
        }
      }

      return res.run
    } finally {
      this.answeringCardIds.delete(taskCardId)
    }
  }

  async cancelCard(taskCardId: string): Promise<TaskCard> {
    const existingCancel = this.cancellingCards.get(taskCardId)
    if (existingCancel) {
      return existingCancel
    }
    const cancelOp = this.cancelCardInternal(taskCardId)
    this.cancellingCards.set(taskCardId, cancelOp)
    try {
      return await cancelOp
    } finally {
      this.cancellingCards.delete(taskCardId)
    }
  }

  private async cancelCardInternal(taskCardId: string): Promise<TaskCard> {
    const card = this.store.table('task_cards').get(taskCardId)
    if (!card) {
      throw new Error(`TaskCard "${taskCardId}" not found`)
    }
    if (card.status === 'done') {
      throw new Error(`Cannot cancel completed TaskCard "${taskCardId}"`)
    }
    if (card.status === 'cancelled') {
      return card
    }

    const nowIso = this.nowIso()
    let cancelledRun: TaskRun | undefined
    let cancelledCorrelation: RunCorrelationMeta | undefined

    const activeRunId = this.activeCardRuns.get(taskCardId)
    if (activeRunId) {
      cancelledCorrelation = this.runCorrelations.get(activeRunId)
      const queued = this.removeQueuedByRunId(activeRunId)
      if (queued) {
        this.activeCardRuns.delete(taskCardId)
        this.runAccessModes.delete(queued.runId)
        this.runCorrelations.delete(queued.runId)
        cancelledRun = await this.store.table('task_runs').update(queued.runId, (cur) => ({
          ...cur,
          status: 'cancelled',
          endedAt: nowIso,
        }))
        this.notifyRunSettled(queued.runId)
      } else {
        const entry = this.runningRuns.get(activeRunId)
        if (entry && (entry.settled || entry.settlingPromise)) {
          if (entry.settlingPromise) {
            await entry.settlingPromise
          }
          const refreshedCard = this.store.table('task_cards').get(taskCardId)
          if (!refreshedCard) throw new Error(`TaskCard "${taskCardId}" not found`)
          if (refreshedCard.status === 'done') {
            throw new Error(`Cannot cancel completed TaskCard "${taskCardId}"`)
          }
          if (refreshedCard.status === 'cancelled' || refreshedCard.status === 'failed') {
            return refreshedCard
          }
        } else if (entry && !entry.settled) {
          entry.cancelled = true
          entry.settled = true
          const cancelPromise = (async (): Promise<TaskCard> => {
            entry.abortController.abort(new Error(`TaskCard "${taskCardId}" cancelled`))
            const executor = this.registries.executors.get(entry.engine)
            await executor?.cancel(entry.runId).catch(() => {})
            if (entry.startPersistPromise) {
              await entry.startPersistPromise.catch(() => {})
            }
            const externalRef = entry.handle?.externalRef ?? entry.externalRef
            this.retainTrackedExternalRef(entry, externalRef)
            let runAfterCancel: TaskRun | undefined
            try {
              runAfterCancel = await this.store.table('task_runs').update(entry.runId, (cur) => ({
                ...cur,
                status: 'cancelled',
                ...(externalRef ? { externalRef } : {}),
                endedAt: nowIso,
              }))
            } finally {
              this.releaseActiveEntry(entry)
            }
            const finalizedCard = await this.finalizeCardCancellation(
              taskCardId,
              nowIso,
              runAfterCancel,
              cancelledCorrelation,
            )
            await this.drainQueue()
            return finalizedCard
          })()
          entry.settlingPromise = cancelPromise.then(
            () => undefined,
            () => undefined,
          )
          return cancelPromise
        }
      }
    }

    const updatedCard = await this.finalizeCardCancellation(
      taskCardId,
      nowIso,
      cancelledRun,
      cancelledCorrelation,
    )
    await this.drainQueue()
    return updatedCard
  }

  private async finalizeCardCancellation(
    taskCardId: string,
    nowIso: string,
    cancelledRun: TaskRun | undefined,
    correlation?: RunCorrelationMeta,
  ): Promise<TaskCard> {
    const openAtts = this.store
      .table('attention_items')
      .list()
      .filter((a) => a.status === 'open' && a.relatedId === taskCardId)
    for (const att of openAtts) {
      await this.store.table('attention_items').update(att.id, (cur) => ({
        ...cur,
        status: 'dismissed',
        resolvedAt: nowIso,
        resolution: 'card_cancelled',
      }))
    }

    const updatedCard = await this.updateCard(taskCardId, {
      status: 'cancelled',
      pendingQuestion: undefined,
      followUpAt: undefined,
    })

    this.emitEvent({
      kind: 'task.cancelled',
      card: updatedCard,
      ...(cancelledRun ? { run: cancelledRun } : {}),
      ...correlation,
    })

    return updatedCard
  }

  listRuns(taskCardId: string): TaskRun[] {
    return this.store
      .table('task_runs')
      .list()
      .filter((r) => r.taskCardId === taskCardId)
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  listAttention(status: 'open' | 'all' = 'open'): AttentionItem[] {
    const all = this.store.table('attention_items').list()
    return (status === 'all' ? all : all.filter((a) => a.status === 'open')).sort((a, b) =>
      a.id.localeCompare(b.id),
    )
  }

  private async resumeGatedDispatch(
    attentionId: string,
    dispatchReq: DispatchTaskRequest,
    opts: { bypassCwdAllowlistOnce: boolean; bypassApprovalOnce: boolean },
  ): Promise<{ card: TaskCard; run?: TaskRun; nextAttention?: AttentionItem }> {
    const targetCard = dispatchReq.taskCardId
      ? this.store.table('task_cards').get(dispatchReq.taskCardId)
      : undefined
    if (dispatchReq.taskCardId && !targetCard) {
      throw new Error(`TaskCard "${dispatchReq.taskCardId}" not found`)
    }
    if (targetCard) {
      const precheck = this.checkDispatchPreconditions(targetCard, dispatchReq)
      if (!precheck.ok) {
        throw new Error(precheck.reason)
      }
    }

    const dispatchRes = await this.dispatchTaskInternal(dispatchReq, opts)
    if (!opts.bypassApprovalOnce && dispatchRes.status === 'awaiting_approval' && dispatchRes.attention) {
      return {
        card: dispatchRes.card,
        nextAttention: dispatchRes.attention,
      }
    }
    if ((dispatchRes.status !== 'running' && dispatchRes.status !== 'queued') || !dispatchRes.run) {
      throw new Error(
        dispatchRes.reason ??
          `Failed to dispatch task for attention "${attentionId}" (${dispatchRes.status})`,
      )
    }
    return { card: dispatchRes.card, run: dispatchRes.run }
  }

  async resolveAttention(id: string, resolution: AttentionResolutionInput): Promise<AttentionItem> {
    if (this.resolvingAttentionIds.has(id)) {
      throw new Error(`AttentionItem "${id}" resolution is already in progress`)
    }
    this.resolvingAttentionIds.add(id)

    try {
      const item = this.store.table('attention_items').get(id)
      if (!item) {
        throw new Error(`AttentionItem "${id}" not found`)
      }
      if (item.status !== 'open') {
        throw new Error(`AttentionItem "${id}" is already "${item.status}"`)
      }

      const nowMs = this.now()
      const nowIso = this.nowIso(nowMs)
      if (item.expiresAt !== undefined) {
        const expMs = Date.parse(item.expiresAt)
        if (!Number.isNaN(expMs) && expMs <= nowMs) {
          await this.store.table('attention_items').update(id, (cur) => ({
            ...cur,
            status: 'expired',
            resolvedAt: nowIso,
          }))
          throw new Error(`AttentionItem "${id}" has expired`)
        }
      }

      if (item.kind === 'question') {
        if (resolution.decision === 'answer') {
          const answer = resolution.answer?.trim()
          if (!answer) {
            throw new Error('Answer text is required for "question" attention item')
          }
          const taskCardId =
            (typeof item.payload?.taskCardId === 'string' ? item.payload.taskCardId : undefined) ??
            item.relatedId
          if (!taskCardId) {
            throw new Error(`AttentionItem "${id}" has no associated taskCardId`)
          }
          await this.answerQuestion(taskCardId, answer)
          const updated = this.store.table('attention_items').get(id)!
          const card = this.store.table('task_cards').get(taskCardId)
          if (card) {
            this.emitEvent({ kind: 'attention.resolved', card, attention: updated })
          }
          return updated
        }
        if (resolution.decision !== 'dismiss' && resolution.decision !== 'deny') {
          throw new Error(`Invalid decision "${resolution.decision}" for "question" attention item`)
        }
        const dismissed = await this.store.table('attention_items').update(id, (cur) => ({
          ...cur,
          status: resolution.decision === 'dismiss' ? 'dismissed' : 'resolved',
          resolvedAt: nowIso,
          resolution: resolution.decision,
        }))
        return dismissed
      }

      if (resolution.decision === 'answer') {
        throw new Error(`Decision "answer" is only valid for "question" attention items`)
      }

      if (item.kind === 'cwd_allowlist') {
        const payload = item.payload as
          | { cwd?: unknown; dispatchReq?: DispatchTaskRequest }
          | undefined

        if (resolution.decision === 'allow_once' || resolution.decision === 'allow_and_add') {
          const normPayloadCwd =
            typeof payload?.cwd === 'string' ? normalizeFsPath(payload.cwd, this.platform) : ''
          if (!normPayloadCwd || !payload?.dispatchReq) {
            throw new Error(`AttentionItem "${id}" is missing valid cwd_allowlist payload`)
          }
          const dispatchReq = payload.dispatchReq
          if (!isPathWithinRoot(dispatchReq.cwd, payload.cwd as string, this.platform)) {
            throw new Error(`AttentionItem "${id}" dispatchReq.cwd does not match allowlist payload cwd`)
          }

          const dispatchRes = await this.resumeGatedDispatch(id, dispatchReq, {
            bypassCwdAllowlistOnce: true,
            bypassApprovalOnce: false,
          })

          if (resolution.decision === 'allow_and_add') {
            const currentSettings = this.store.getSettings()
            const alreadyListed = currentSettings.allowlistRoots.some(
              (root) => normalizeFsPath(root, this.platform) === normPayloadCwd,
            )
            if (!alreadyListed) {
              await this.store.updateSettings({
                allowlistRoots: [...currentSettings.allowlistRoots, payload.cwd as string],
              })
            }
          }

          const updated = await this.store.table('attention_items').update(id, (cur) => ({
            ...cur,
            status: 'resolved',
            resolvedAt: nowIso,
            resolution: resolution.decision,
          }))

          this.emitEvent({
            kind: 'attention.resolved',
            card: dispatchRes.card,
            ...(dispatchRes.run ? { run: dispatchRes.run } : {}),
            attention: updated,
            ...(dispatchRes.run ? this.runCorrelations.get(dispatchRes.run.id) : undefined),
          })
          return dispatchRes.nextAttention ?? updated
        }

        const updated = await this.store.table('attention_items').update(id, (cur) => ({
          ...cur,
          status: resolution.decision === 'dismiss' ? 'dismissed' : 'resolved',
          resolvedAt: nowIso,
          resolution: resolution.decision,
        }))
        return updated
      }

      if (item.kind === 'approval') {
        const approvalId =
          (typeof item.payload?.approvalId === 'string' ? item.payload.approvalId : undefined) ??
          item.relatedId ??
          item.id
        const allowed =
          resolution.decision === 'allow_once' || resolution.decision === 'allow_and_add'
        const dispatchReq = item.payload?.dispatchReq as DispatchTaskRequest | undefined

        if (dispatchReq && allowed) {
          const dispatchRes = await this.resumeGatedDispatch(id, dispatchReq, {
            bypassCwdAllowlistOnce: Boolean(item.payload?.cwdApprovedOnce),
            bypassApprovalOnce: true,
          })
          const updated = await this.store.table('attention_items').update(id, (cur) => ({
            ...cur,
            status: 'resolved',
            resolvedAt: nowIso,
            resolution: resolution.decision,
          }))
          this.emitEvent({
            kind: 'attention.resolved',
            card: dispatchRes.card,
            ...(dispatchRes.run ? { run: dispatchRes.run } : {}),
            attention: updated,
            ...(dispatchRes.run ? this.runCorrelations.get(dispatchRes.run.id) : undefined),
          })
          return updated
        }

        this.sentinel.resolvePendingApproval(approvalId, allowed ? 'allowed-once' : 'denied')

        const updated = await this.store.table('attention_items').update(id, (cur) => ({
          ...cur,
          status: resolution.decision === 'dismiss' ? 'dismissed' : 'resolved',
          resolvedAt: nowIso,
          resolution: resolution.decision,
        }))
        return updated
      }

      if (item.kind === 'watcher_auto_upgrade') {
        const allowed =
          resolution.decision === 'allow_once' || resolution.decision === 'allow_and_add'
        if (allowed) {
          const watcherId =
            (typeof item.payload?.watcherId === 'string' && item.payload.watcherId) ||
            item.relatedId ||
            ''
          if (!watcherId) {
            throw new Error(`AttentionItem "${id}" is missing watcherId`)
          }
          await this.onApproveWatcherUpgrade?.(watcherId, item)
        }

        const updated = await this.store.table('attention_items').update(id, (cur) => ({
          ...cur,
          status: resolution.decision === 'dismiss' ? 'dismissed' : 'resolved',
          resolvedAt: nowIso,
          resolution: resolution.decision,
        }))
        return updated
      }

      const updated = await this.store.table('attention_items').update(id, (cur) => ({
        ...cur,
        status: resolution.decision === 'dismiss' ? 'dismissed' : 'resolved',
        resolvedAt: nowIso,
        resolution: resolution.decision,
      }))
      return updated
    } finally {
      this.resolvingAttentionIds.delete(id)
    }
  }

  async scheduleFollowUp(taskCardId: string, followUpAtIso: string): Promise<TaskCard> {
    if (Number.isNaN(Date.parse(followUpAtIso))) {
      throw new Error(`Invalid followUpAt ISO timestamp: "${followUpAtIso}"`)
    }
    return this.updateCard(taskCardId, {
      followUpAt: followUpAtIso,
      followUpCount: 0,
    })
  }

  async tickFollowUps(nowMs: number = this.now()): Promise<TaskCard[]> {
    const cards = this.store.table('task_cards').list()
    const triggered: TaskCard[] = []
    const nowIso = this.nowIso(nowMs)

    for (const card of cards) {
      if (!FOLLOWUP_ELIGIBLE_STATUSES.has(card.status)) continue
      if (!card.followUpAt) continue
      if (card.followUpCount >= DEFAULTS.followUpMaxReminders) continue

      const dueMs = Date.parse(card.followUpAt)
      if (Number.isNaN(dueMs) || dueMs > nowMs) continue

      const nextCount = card.followUpCount + 1
      const hasMore = nextCount < DEFAULTS.followUpMaxReminders
      const delayMs = DEFAULTS.followUpBaseDelayMs * 2 ** card.followUpCount
      const nextFollowUpAt = hasMore ? new Date(nowMs + delayMs).toISOString() : undefined

      const updated = await this.store.table('task_cards').update(card.id, (cur) => ({
        ...cur,
        followUpCount: nextCount,
        followUpAt: nextFollowUpAt,
        updatedAt: nowIso,
      }))
      triggered.push(updated)
      this.emitEvent({ kind: 'followup.due', card: updated })
    }

    return triggered
  }

  async reconcileOnOwnerStart(): Promise<{ requeued: number; interrupted: number }> {
    if (this.disposed) {
      return { requeued: 0, interrupted: 0 }
    }
    this.suspended = false
    if (this.reconcileDrainTimer !== undefined) {
      globalThis.clearTimeout(this.reconcileDrainTimer)
      this.reconcileDrainTimer = undefined
    }

    const runs = this.store.table('task_runs').list()
    const nowMs = this.now()
    const nowIso = this.nowIso(nowMs)

    let requeued = 0
    let interrupted = 0

    for (const run of runs) {
      if (this.suspended || this.disposed) {
        return { requeued, interrupted }
      }
      if (run.status !== 'queued' && run.status !== 'running') continue
      if (this.runningRuns.has(run.id) || this.isRunQueued(run.id)) continue

      if (run.engine === 'dsh' && run.permissionTier === 'readonly') {
        if (this.suspended || this.disposed) return { requeued, interrupted }
        await this.store.table('task_runs').update(run.id, (cur) => {
          const next: TaskRun = {
            ...cur,
            status: 'queued',
          }
          delete next.endedAt
          return next
        })
        if (this.suspended || this.disposed) return { requeued, interrupted }

        const card = this.store.table('task_cards').get(run.taskCardId)
        if (card && card.status === 'running') {
          if (this.suspended || this.disposed) return { requeued, interrupted }
          await this.store.table('task_cards').update(card.id, (cur) => ({
            ...cur,
            status: 'todo',
            updatedAt: nowIso,
          }))
          if (this.suspended || this.disposed) return { requeued, interrupted }
        }

        if (this.suspended || this.disposed) return { requeued, interrupted }
        this.activeCardRuns.set(run.taskCardId, run.id)
        this.enqueueEntry({
          runId: run.id,
          cardId: run.taskCardId,
          origin: run.origin,
          engine: run.engine,
        })
        requeued += 1
        continue
      }

      if (this.suspended || this.disposed) return { requeued, interrupted }
      const interruptedRun = await this.store.table('task_runs').update(run.id, (cur) => ({
        ...cur,
        status: 'interrupted',
        endedAt: nowIso,
      }))
      if (this.suspended || this.disposed) return { requeued, interrupted }

      let updatedCard = this.store.table('task_cards').get(run.taskCardId)
      if (updatedCard && updatedCard.status !== 'done' && updatedCard.status !== 'cancelled') {
        if (this.suspended || this.disposed) return { requeued, interrupted }
        updatedCard = await this.store.table('task_cards').update(updatedCard.id, (cur) => ({
          ...cur,
          status: 'blocked',
          updatedAt: nowIso,
        }))
        if (this.suspended || this.disposed) return { requeued, interrupted }
      }

      const existingRecovery = this.store
        .table('attention_items')
        .list()
        .some(
          (a) =>
            a.status === 'open' &&
            a.kind === 'recovery_needed' &&
            a.payload?.taskRunId === run.id,
        )

      if (!existingRecovery) {
        const attention: AttentionItem = {
          id: createId('att', nowMs),
          kind: 'recovery_needed',
          title: `Recovery needed for "${updatedCard?.title ?? run.taskCardId}"`,
          summary: `Run ${run.id} (${run.engine}, ${run.permissionTier}) was interrupted by host restart`,
          relatedId: updatedCard?.id ?? run.taskCardId,
          payload: {
            taskCardId: run.taskCardId,
            taskRunId: run.id,
            engine: run.engine,
            permissionTier: run.permissionTier,
          },
          status: 'open',
          createdAt: nowIso,
        }
        if (this.suspended || this.disposed) return { requeued, interrupted }
        await this.store.table('attention_items').put(attention.id, attention)
        if (this.suspended || this.disposed) return { requeued, interrupted }
        if (updatedCard) {
          this.emitEvent({
            kind: 'attention.opened',
            card: updatedCard,
            run: interruptedRun,
            attention,
          })
        }
      }

      interrupted += 1
    }

    if (requeued > 0 && !this.disposed && !this.suspended && !this.reconcileDrainTimer) {
      const timer = globalThis.setTimeout(() => {
        this.reconcileDrainTimer = undefined
        if (!this.disposed && !this.suspended) {
          void this.drainQueue()
        }
      }, 0)
      ;(timer as { unref?: () => void } | undefined)?.unref?.()
      this.reconcileDrainTimer = timer
    }

    return { requeued, interrupted }
  }

  /**
   * Pause local in-memory execution on OwnerLease loss without mutating persisted
   * `task_cards` / `task_runs` / `attention_items`, preserving crash-recovery semantics.
   * Reversible when `reconcileOnOwnerStart()` runs on subsequent lease acquisition.
   */
  async suspendOnLeaseLoss(): Promise<void> {
    if (this.disposed || this.suspended) return
    this.suspended = true

    if (this.reconcileDrainTimer !== undefined) {
      globalThis.clearTimeout(this.reconcileDrainTimer)
      this.reconcileDrainTimer = undefined
    }

    this.queuedUserRuns.length = 0
    this.queuedSystemRuns.length = 0
    this.runAccessModes.clear()
    this.runCorrelations.clear()

    const entries = Array.from(this.runningRuns.values())
    this.runningRuns.clear()
    this.activeCardRuns.clear()
    this.notifyAllRunWaiters()

    await Promise.all(
      entries.map(async (entry) => {
        entry.cancelled = true
        entry.settled = true
        entry.released = true
        this.clearRunTimer(entry)
        this.unregisterWorkerOwnership(entry)
        this.releaseTrackedExternalRefs(entry)
        entry.abortController.abort(new Error('TaskManager suspended on lease loss'))
        const executor = this.registries.executors.get(entry.engine)
        await executor?.cancel(entry.runId).catch(() => {})
      }),
    )
  }

  async pruneOldTaskSessions(nowMs: number = this.now()): Promise<number> {
    const retentionDays = this.store.getSettings().retentionDays.taskSessions
    const cutoffMs = nowMs - retentionDays * MS_PER_DAY
    const runs = this.store.table('task_runs').list()
    let pruned = 0

    for (const run of runs) {
      if (run.engine !== 'dsh') continue
      if (run.sessionPruned) continue
      if (run.status === 'queued' || run.status === 'running') continue

      const timestamp = run.endedAt ?? run.startedAt
      if (!timestamp) continue
      const tsMs = Date.parse(timestamp)
      if (Number.isNaN(tsMs) || tsMs >= cutoffMs) continue

      if (run.externalRef) {
        const executor = this.registries.executors.get(run.engine)
        if (!executor?.pruneSession) continue
        await executor.pruneSession(run.externalRef)
      }

      await this.store.table('task_runs').update(run.id, (cur) => ({
        ...cur,
        sessionPruned: true,
      }))
      pruned += 1
    }

    return pruned
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    if (this.reconcileDrainTimer !== undefined) {
      globalThis.clearTimeout(this.reconcileDrainTimer)
      this.reconcileDrainTimer = undefined
    }

    this.queuedUserRuns.length = 0
    this.queuedSystemRuns.length = 0
    this.runAccessModes.clear()
    this.runCorrelations.clear()

    const entries = Array.from(this.runningRuns.values())
    this.runningRuns.clear()
    this.activeCardRuns.clear()
    this.notifyAllRunWaiters()

    await Promise.all(
      entries.map(async (entry) => {
        entry.cancelled = true
        entry.settled = true
        entry.released = true
        this.clearRunTimer(entry)
        this.unregisterWorkerOwnership(entry)
        this.releaseTrackedExternalRefs(entry)
        entry.abortController.abort(new Error('TaskManager disposed'))
        const executor = this.registries.executors.get(entry.engine)
        await executor?.cancel(entry.runId).catch(() => {})
      }),
    )
  }
}
