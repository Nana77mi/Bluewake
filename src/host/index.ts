import fs from 'node:fs/promises'
import path from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import { isPathWithinRoot } from '../shared/paths.js'
import type {
  DeferredNotification,
  ExecutorAdapter,
  SettingsState,
  SinkAdapter,
  SourceAdapter,
  StewardSegment,
  TaskCard,
  TaskCardStatus,
  TaskRun,
  TemplateDefinition,
} from '../shared/schemas.js'
import {
  DshRuntimeAdapter,
  getOptionalService,
  openDafeiyuStorageDomain,
  resolveDshHome,
  type DshAgent,
  type DshStorageDomainService,
  type DshWebServerService,
} from './adapter.js'
import { createDshExecutor } from './executors/dsh-executor.js'
import { registerDafeiyuHttpRoutes, type DafeiyuBootstrapState } from './http.js'
import { OwnerLease } from './lease.js'
import { createDafeiyuRegistries, type DafeiyuRegistries, type ExtensionRegistry } from './registry.js'
import { SegmentManager } from './segments.js'
import { Sentinel, type SentinelEnv, type SessionOwnership } from './sentinel.js'
import { DafeiyuPaths, DafeiyuStore, type StorageDomainHandle } from './storage.js'
import {
  TaskManager,
  type CreateCardInput,
  type DispatchTaskRequest,
  type DispatchTaskResult,
  type TaskManagerEvent,
  type UpdateCardPatch,
} from './tasks.js'
import type { MemorySearchHit } from './tools.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dafeiyu: DafeiyuService
    storageDomain: DshStorageDomainService
  }
}

const ACTIVE_TASK_STATUSES = new Set<TaskCardStatus>([
  'candidate',
  'todo',
  'running',
  'waiting_human',
  'waiting_watch',
  'blocked',
  'review',
])

const SEARCH_MAX_HITS = 10
const SEARCH_MAX_SNIPPET_CHARS = 300
const RUN_OUTPUT_DEFAULT_MAX_CHARS = 12_000
const MAINTENANCE_INTERVAL_MS = 60_000

function clipSnippetAroundMatch(line: string, queryLower: string): string {
  const trimmed = line.trim()
  if (trimmed.length <= SEARCH_MAX_SNIPPET_CHARS) {
    return trimmed
  }
  const idx = trimmed.toLowerCase().indexOf(queryLower)
  if (idx === -1) {
    return `${trimmed.slice(0, SEARCH_MAX_SNIPPET_CHARS - 3)}...`
  }
  const half = Math.floor((SEARCH_MAX_SNIPPET_CHARS - 6) / 2)
  const start = Math.max(0, idx - half)
  const end = Math.min(trimmed.length, start + SEARCH_MAX_SNIPPET_CHARS - 6)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < trimmed.length ? '...' : ''
  return `${prefix}${trimmed.slice(start, end)}${suffix}`.slice(0, SEARCH_MAX_SNIPPET_CHARS)
}

function formatTaskEventNotice(evt: TaskManagerEvent): string {
  const card = evt.card
  const run = evt.run
  switch (evt.kind) {
    case 'task.completed':
      return `[Dafeiyu Task Completed] [${card.id}] "${card.title}" (${run?.engine ?? card.engine}): ${run?.resultSummary ?? 'Succeeded.'}`
    case 'task.failed':
      return `[Dafeiyu Task Failed] [${card.id}] "${card.title}" (${run?.engine ?? card.engine}): ${run?.errorRaw ?? evt.attention?.summary ?? 'Failed.'}`
    case 'attention.opened':
      return `[Dafeiyu Attention Needed] [${evt.attention?.id ?? card.id}] (${evt.attention?.kind ?? 'notice'}): ${evt.attention?.title ?? card.title} — ${evt.attention?.summary ?? ''}`
    case 'followup.due':
      return `[Dafeiyu Follow-Up Due] [${card.id}] "${card.title}" (status=${card.status}, followUpCount=${card.followUpCount})`
    default:
      return `[Dafeiyu Event] ${evt.kind}: ${card.title}`
  }
}

function extractSessionIdFromAgentArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') return arg
  if (!arg || typeof arg !== 'object') return undefined
  const rec = arg as Record<string, any>
  return rec.session?.id ?? rec.agent?.session?.id ?? rec.sessionId ?? rec.id
}

export default class DafeiyuService extends Service {
  static inject = ['storageDomain']

  readonly sources: ExtensionRegistry<SourceAdapter>
  readonly sinks: ExtensionRegistry<SinkAdapter>
  readonly templates: ExtensionRegistry<TemplateDefinition>
  readonly executors: ExtensionRegistry<ExecutorAdapter>

  private readonly registries: DafeiyuRegistries
  readonly sentinel: Sentinel

  store!: DafeiyuStore
  lease!: OwnerLease
  tasks!: TaskManager
  segments!: SegmentManager

  private domain: StorageDomainHandle | null = null
  private adapter!: DshRuntimeAdapter
  private disposeBuiltinExecutor: (() => void) | null = null
  private disposeHttpRoutes: (() => void) | null = null
  private maintenanceTimer: ReturnType<typeof globalThis.setInterval> | null = null
  private maintenanceInFlight: Promise<void> | null = null
  private ownerReconcilePromise: Promise<void> | null = null
  private ownerReconcileEpoch: number | null = null
  private leaseTransitionChain: Promise<void> = Promise.resolve()
  private leaseTransitionEpoch = 0
  private stopped = false

  constructor(ctx: Context) {
    super(ctx, 'dafeiyu')
    this.registries = createDafeiyuRegistries()
    this.sources = this.registries.sources
    this.sinks = this.registries.sinks
    this.templates = this.registries.templates
    this.executors = this.registries.executors
    this.sentinel = new Sentinel()
  }

  protected async [Service.init](): Promise<void> {
    this.ctx.effect(() => () => this.stop(), 'dafeiyu-service:lifecycle')

    const dshHome = resolveDshHome(this.ctx)
    const paths = new DafeiyuPaths(dshHome)
    await paths.ensureLayout()

    const storageDomain = this.ctx.get('storageDomain')
    if (!storageDomain) {
      throw new Error('DSH storageDomain service is required')
    }

    this.domain = await openDafeiyuStorageDomain(storageDomain)
    this.store = new DafeiyuStore(this.domain, paths)

    this.adapter = new DshRuntimeAdapter({
      ctx: this.ctx,
      store: this.store,
      isArchivedStewardSession: (sessionId) => {
        const seg = this.segments?.listSegments().find((s) => s.sessionId === sessionId)
        return seg?.status === 'archived'
      },
      getHandoffContext: (sessionId) => {
        const seg = this.segments?.listSegments().find((s) => s.sessionId === sessionId)
        return {
          segmentSeq: seg?.seq ?? 1,
          activeCards: this.tasks?.listCards({ status: Array.from(ACTIVE_TASK_STATUSES) }) ?? [],
          openAttention: this.tasks?.listAttention('open') ?? [],
        }
      },
    })

    const ownershipRegistry = {
      register: (sessionId: string, ownership: SessionOwnership) => {
        this.adapter.registerOwnership(sessionId, ownership)
      },
      unregister: (sessionId: string) => {
        this.adapter.unregisterOwnership(sessionId)
      },
    }

    this.tasks = new TaskManager({
      store: this.store,
      registries: this.registries,
      sentinel: this.sentinel,
      ownershipRegistry,
      onEvent: (evt) => this.handleTaskManagerEvent(evt),
    })

    const bridge = this.adapter.createSegmentHostBridge({
      onBeforeWake: (sessionId, origin) => {
        const pre = this.segments.getTurnState(sessionId)
        // Preserve an active 'system' turn rather than downgrading it mid-turn if another input arrives.
        if (pre.wasOpen && pre.turnOrigin === 'system') {
          return { ...pre, mutated: false }
        }
        return this.segments.markTurnStart(sessionId, origin)
      },
      onWakeFailed: (sessionId, snapshot) => {
        this.segments.rollbackTurnStart(sessionId, snapshot)
      },
    })

    this.segments = new SegmentManager({
      store: this.store,
      bridge,
      taskManager: this.tasks,
      ownershipRegistry,
    })

    const builtinDshExecutor = createDshExecutor(this.adapter.createDshSessionRunner(), {
      onSessionStart: (info) => {
        this.adapter.registerOwnership(info.sessionId, {
          role: 'worker',
          turnOrigin: info.origin,
          accessMode:
            info.permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly',
          cwd: info.cwd,
          permissionTier: info.permissionTier,
          taskCardId: info.taskCardId,
          taskRunId: info.runId,
        })
      },
      onSessionEnd: async (sessionId) => {
        const owned = this.adapter.ownershipMap.get(sessionId)
        if (owned?.role === 'worker') {
          this.adapter.unregisterOwnership(sessionId)
        }
        await this.adapter.disposeWorkerSession(sessionId)
      },
    })
    this.disposeBuiltinExecutor = this.executors.register(builtinDshExecutor)

    // Watch DSH session/turn/agent disposal events for worker turn tracking & C26 cleanup
    const onEvent = this.ctx.on.bind(this.ctx) as (
      eventName: string,
      listener: (...args: any[]) => any,
      options?: { global?: boolean; prepend?: boolean },
    ) => () => boolean

    onEvent(
      'session/event',
      (session: { id?: string } | undefined, evt: any) => {
        if (!session?.id || !evt) return
        if (evt.type === 'turn/end') {
          this.adapter.notifyTurnEnd(session.id, evt)
        }
      },
      { global: true },
    )

    onEvent(
      'turn/end',
      (arg0: any, arg1: any) => {
        const sessionId = extractSessionIdFromAgentArg(arg0)
        if (sessionId) {
          this.adapter.notifyTurnEnd(sessionId, arg1 ?? arg0)
        }
      },
      { global: true },
    )

    onEvent(
      'agent/disposed',
      (arg0: unknown) => {
        const sessionId = extractSessionIdFromAgentArg(arg0)
        if (sessionId) {
          this.adapter.handleAgentDisposed(sessionId)
        }
      },
      { global: true },
    )

    // Mount HTTP routes when webServer is available and react to dynamic webServer updates
    const mountHttp = (webServer: DshWebServerService | undefined) => {
      if (this.disposeHttpRoutes) {
        this.disposeHttpRoutes()
        this.disposeHttpRoutes = null
      }
      if (webServer && !this.stopped) {
        this.disposeHttpRoutes = registerDafeiyuHttpRoutes(webServer, this)
      }
    }

    mountHttp(getOptionalService<DshWebServerService>(this.ctx, 'webServer'))
    this.ctx.on('internal/service', (svcName, value) => {
      if (svcName === 'webServer') {
        mountHttp(value as DshWebServerService | undefined)
      } else if (
        svcName === 'workspaceRegistry' &&
        !this.stopped &&
        this.lease?.status().isOwner
      ) {
        void this.adapter.syncStewardWorkspace().catch(() => {})
      }
    })

    // Start single-owner lease and run owner recovery when owner
    this.lease = new OwnerLease({
      leaseFile: paths.leaseFile,
      onChange: (status) => {
        if (this.stopped) return
        if (status.isOwner) {
          void this.onLeaseAcquired().catch(() => {})
        } else {
          this.handleLeaseDemoted()
        }
      },
    })

    const initialLease = await this.lease.start()
    if (initialLease.isOwner) {
      await this.onLeaseAcquired()
    }
  }

  private startMaintenanceTimer(): void {
    if (this.stopped || this.maintenanceTimer || !this.lease?.status().isOwner) return
    this.maintenanceTimer = globalThis.setInterval(() => {
      if (this.stopped || !this.lease.status().isOwner) return
      void this.runMaintenanceTick().catch(() => {})
    }, MAINTENANCE_INTERVAL_MS)
    this.maintenanceTimer.unref?.()
  }

  private stopMaintenanceTimer(): void {
    if (this.maintenanceTimer) {
      globalThis.clearInterval(this.maintenanceTimer)
      this.maintenanceTimer = null
    }
  }

  private enqueueLeaseTransition(fn: () => Promise<void>): Promise<void> {
    const next = this.leaseTransitionChain.then(fn, fn)
    this.leaseTransitionChain = next.catch(() => {})
    return next
  }

  private isCurrentAcquireEpoch(epoch: number): boolean {
    return !this.stopped && epoch === this.leaseTransitionEpoch && this.lease.status().isOwner
  }

  private handleLeaseDemoted(): void {
    this.leaseTransitionEpoch += 1
    this.stopMaintenanceTimer()
    this.sentinel.cancelAllPending()
    this.ownerReconcilePromise = null
    this.ownerReconcileEpoch = null
    // Flip TaskManager into suspended state synchronously before any await so in-flight
    // reconciliation halts immediately, then serialize worker disposal on leaseTransitionChain
    // while re-asserting suspension inside the turn so stale demotes never destroy newer workers.
    const suspendPromise = this.tasks.suspendOnLeaseLoss()
    void this.enqueueLeaseTransition(async () => {
      await suspendPromise.catch(() => {})
      this.stopMaintenanceTimer()
      this.sentinel.cancelAllPending()
      await this.tasks.suspendOnLeaseLoss().catch(() => {})
      await this.adapter.disposeAllWorkers().catch(() => {})
    }).catch(() => {})
  }

  private async runMaintenanceTick(): Promise<void> {
    if (this.maintenanceInFlight || this.stopped || !this.lease.status().isOwner) {
      return this.maintenanceInFlight ?? undefined
    }
    const tick = (async () => {
      if (this.stopped || !this.lease.status().isOwner) return
      await this.tasks.tickFollowUps()
      if (this.stopped || !this.lease.status().isOwner) return
      await this.segments.maybeDailyRollover()
      if (this.stopped || !this.lease.status().isOwner) return
      await this.tasks.pruneOldTaskSessions()
    })().finally(() => {
      if (this.maintenanceInFlight === tick) {
        this.maintenanceInFlight = null
      }
    })
    this.maintenanceInFlight = tick
    return tick
  }

  async onLeaseAcquired(): Promise<void> {
    if (this.stopped || !this.lease.status().isOwner) return
    if (this.ownerReconcilePromise && this.ownerReconcileEpoch === this.leaseTransitionEpoch) {
      return this.ownerReconcilePromise
    }
    const epoch = ++this.leaseTransitionEpoch
    this.ownerReconcileEpoch = epoch
    const reconcile = this.enqueueLeaseTransition(async () => {
      if (!this.isCurrentAcquireEpoch(epoch)) return
      this.startMaintenanceTimer()
      await this.runOwnerAcquire(epoch)
    }).finally(() => {
      if (this.ownerReconcilePromise === reconcile) {
        this.ownerReconcilePromise = null
        this.ownerReconcileEpoch = null
      }
    })
    this.ownerReconcilePromise = reconcile
    return reconcile
  }

  private async runOwnerAcquire(epoch: number): Promise<void> {
    if (!this.isCurrentAcquireEpoch(epoch)) return
    await this.tasks.reconcileOnOwnerStart()
    if (!this.isCurrentAcquireEpoch(epoch)) return
    await this.segments.recoverOnOwnerStart()
    if (!this.isCurrentAcquireEpoch(epoch)) return
    if (this.store.getMeta().onboarded) {
      const seg = await this.segments.ensureActiveSegment()
      if (!this.isCurrentAcquireEpoch(epoch)) return
      await this.adapter.ensureStewardFrozenPrompt(seg.sessionId)
      await this.adapter.syncStewardWorkspace().catch(() => {})
    } else {
      const active = this.segments.getActiveSegment()
      if (active && this.isCurrentAcquireEpoch(epoch)) {
        await this.adapter.ensureStewardFrozenPrompt(active.sessionId)
        await this.adapter.syncStewardWorkspace().catch(() => {})
      }
    }
  }

  private async handleTaskManagerEvent(evt: TaskManagerEvent): Promise<void> {
    if (this.stopped) return
    if (
      evt.kind !== 'task.completed' &&
      evt.kind !== 'task.failed' &&
      evt.kind !== 'attention.opened' &&
      evt.kind !== 'followup.due'
    ) {
      return
    }

    const inQuietHours = this.segments.isQuietHours()
    let wake = false
    if (!inQuietHours) {
      if (evt.kind === 'task.failed' || evt.kind === 'followup.due') {
        wake = true
      } else if (evt.kind === 'task.completed') {
        wake = evt.run?.origin === 'user'
      } else if (evt.kind === 'attention.opened') {
        wake = evt.attention?.kind === 'question' || evt.run?.origin === 'user'
      }
    }

    const text = formatTaskEventNotice(evt)
    if (!wake) {
      const notice: DeferredNotification = {
        id: createId('dfn'),
        kind: evt.kind,
        title: evt.card.title,
        summary: text,
        relatedId: evt.card.id,
        wakeSteward: false,
        createdAt: new Date().toISOString(),
      }
      await this.store.table('deferred_notifications').put(notice.id, notice).catch(() => {})
    }

    const hasSegmentOrOnboarded =
      Boolean(this.segments.getActiveSegment()) || this.store.getMeta().onboarded
    if (!hasSegmentOrOnboarded) {
      return
    }

    await this.segments.enqueueInput(text, { wake, origin: 'system' }).catch(() => {})
  }

  getBootstrapState(): DafeiyuBootstrapState {
    const meta = this.store.getMeta()
    const cards = this.tasks.listCards()
    const byStatus: Record<TaskCardStatus, number> = {
      candidate: 0,
      todo: 0,
      running: 0,
      waiting_human: 0,
      waiting_watch: 0,
      blocked: 0,
      review: 0,
      done: 0,
      failed: 0,
      cancelled: 0,
    }
    let activeTasks = 0
    for (const card of cards) {
      byStatus[card.status] += 1
      if (ACTIVE_TASK_STATUSES.has(card.status)) {
        activeTasks += 1
      }
    }

    return {
      onboarded: meta.onboarded,
      lease: this.lease.status(),
      activeSegment: this.segments.getActiveSegment() ?? null,
      segments: this.segments.listSegments(),
      counts: {
        totalTasks: cards.length,
        activeTasks,
        runningTasks: byStatus.running,
        candidateTasks: byStatus.candidate,
        waitingHumanTasks: byStatus.waiting_human,
        openAttention: this.tasks.listAttention('open').length,
        byStatus,
      },
      settings: meta.settings,
    }
  }

  async completeOnboarding(
    patch: Partial<SettingsState>,
  ): Promise<{ state: DafeiyuBootstrapState; activeSegment: StewardSegment }> {
    await this.store.updateSettings({
      ...patch,
      onboarded: true,
    })
    const activeSegment = await this.segments.ensureActiveSegment()
    return {
      state: this.getBootstrapState(),
      activeSegment,
    }
  }

  async createTask(
    input: CreateCardInput,
  ): Promise<{ card: TaskCard | null; deduplicated: boolean }> {
    return this.tasks.createCard(input)
  }

  async updateTask(id: string, patch: UpdateCardPatch): Promise<TaskCard> {
    return this.tasks.updateCard(id, patch)
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<DispatchTaskResult> {
    return this.tasks.dispatchTask(req)
  }

  async cancelTask(id: string): Promise<TaskCard> {
    return this.tasks.cancelCard(id)
  }

  async scheduleFollowUp(taskCardId: string, followUpAtIso: string): Promise<TaskCard> {
    return this.tasks.scheduleFollowUp(taskCardId, followUpAtIso)
  }

  async readRunOutput(
    runId: string,
    maxChars: number = RUN_OUTPUT_DEFAULT_MAX_CHARS,
  ): Promise<{ run: TaskRun; output: string }> {
    const run = this.store.table('task_runs').get(runId)
    if (!run) {
      throw new Error(`TaskRun "${runId}" not found`)
    }
    const relPath = `runs/${run.id}.md`
    const content = (await this.store.readRelativeFile(relPath)) ?? run.resultSummary ?? ''
    const bounded =
      content.length > maxChars
        ? `${content.slice(0, Math.max(0, maxChars - 14))}\n...[truncated]`
        : content
    return { run, output: bounded }
  }

  async searchMemory(query: string, limit: number = SEARCH_MAX_HITS): Promise<MemorySearchHit[]> {
    const trimmed = query.trim()
    if (!trimmed) return []

    const maxHits = Math.min(SEARCH_MAX_HITS, Math.max(1, Math.floor(limit)))
    const queryLower = trimmed.toLowerCase()
    const rootDir = this.store.paths.root
    const realRoot = await fs.realpath(rootDir).catch(() => null)
    if (!realRoot) return []

    const candidateRelPaths: string[] = [
      'memory/USER.md',
      'memory/MEMORY.md',
      'memory/HABITS.md',
    ]

    const listDirMd = async (
      dirPath: string,
      relDir: string,
      filter: (name: string) => boolean,
    ) => {
      try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true })
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          if (entry.isFile() && filter(entry.name)) {
            candidateRelPaths.push(`${relDir}/${entry.name}`)
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
    }

    await listDirMd(
      this.store.paths.segmentsDir,
      'segments',
      (name) => name.endsWith('.md') && (name.startsWith('handoff-') || name.endsWith('-handoff.md')),
    )
    await listDirMd(this.store.paths.recapsDir, 'recaps', (name) => name.endsWith('.md'))

    const hits: MemorySearchHit[] = []
    for (const rel of candidateRelPaths) {
      if (hits.length >= maxHits) break
      const absTarget = path.resolve(rootDir, rel)
      if (!isPathWithinRoot(absTarget, rootDir)) continue

      let content: string
      try {
        const realTarget = await fs.realpath(absTarget)
        if (!isPathWithinRoot(realTarget, realRoot)) continue
        content = await fs.readFile(realTarget, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw err
      }

      const lines = content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!
        if (!line.toLowerCase().includes(queryLower)) continue
        hits.push({
          file: rel,
          line: i + 1,
          snippet: clipSnippetAroundMatch(line, queryLower),
        })
        if (hits.length >= maxHits) break
      }
    }

    return hits
  }

  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined {
    return this.adapter.resolveOwnership(sessionId, agent)
  }

  registerOwnership(sessionId: string, ownership: SessionOwnership): void {
    this.adapter.registerOwnership(sessionId, ownership)
  }

  unregisterOwnership(sessionId: string): void {
    this.adapter.unregisterOwnership(sessionId)
  }

  getSentinelEnv(): SentinelEnv {
    return this.adapter.getSentinelEnv()
  }

  getStewardFrozenPrompt(sessionId: string): string | undefined {
    return this.adapter.getStewardFrozenPrompt(sessionId)
  }

  async ensureStewardFrozenPrompt(sessionId: string): Promise<string | undefined> {
    return this.adapter.ensureStewardFrozenPrompt(sessionId)
  }

  trackAgentDisposer(sessionId: string, disposer: () => void): void {
    this.adapter.trackAgentDisposer(sessionId, disposer)
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.leaseTransitionEpoch += 1

    this.stopMaintenanceTimer()
    this.sentinel.cancelAllPending()
    this.adapter?.abortInFlightHandoffs('Dafeiyu service stopped')

    const inFlightOps: Promise<void>[] = [this.leaseTransitionChain]
    if (this.ownerReconcilePromise) inFlightOps.push(this.ownerReconcilePromise)
    if (this.maintenanceInFlight) inFlightOps.push(this.maintenanceInFlight)
    if (inFlightOps.length > 0) {
      await Promise.allSettled(inFlightOps)
    }

    this.segments?.dispose()
    await this.tasks?.dispose().catch(() => {})
    await this.adapter?.disposeAll().catch(() => {})

    this.disposeHttpRoutes?.()
    this.disposeHttpRoutes = null
    this.disposeBuiltinExecutor?.()
    this.disposeBuiltinExecutor = null

    await this.lease?.stop().catch(() => {})
    await this.domain?.close().catch(() => {})
    this.domain = null
  }
}
