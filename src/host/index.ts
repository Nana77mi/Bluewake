import path from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { createId } from '../shared/ids.js'
import { isPathWithinRoot, normalizeFsPath } from '../shared/paths.js'
import {
  computeBillableEquivalentTokens,
  resolveM2Settings,
  type ActivityItem,
  type AttentionItem,
  type DailyRecap,
  type ExecutorAdapter,
  type ModelRef,
  type SettingsState,
  type SourceAdapter,
  type TaskCard,
  type TaskCardStatus,
  type TaskRun,
} from '../shared/schemas.js'
import { ActivityPool, collectSources, type CollectSourcesResult } from './activity-pool.js'
import {
  DshRuntimeAdapter,
  getOptionalService,
  openDafeiyuStorageDomain,
  openM3StorageDomain,
  resolveDshHome,
  type DshAgent,
  type DshAgentDefaultModelService,
  type DshStorageDomainService,
  type DshWebServerService,
} from './adapter.js'
import {
  CompanionRuntime,
  type CompanionLegacyRemediationSummary,
  type CompanionPublicState,
} from './companion-runtime.js'
import { createCompanionToolsRegistrar, isSourceIdConsented } from './companion-tools.js'
import { CatchupManager } from './catchup.js'
import type {
  CommitmentItem,
  CommitmentReminderPolicy,
  CommitmentState,
  CompanionCard,
  CompanionMeta,
  CompanionMode,
  KbSuggestedTarget,
  PermissionLevel,
  ProactiveContactLevel,
  SourceConsentState,
} from '../shared/m3-schemas.js'
import {
  appendTimelineEvent,
  buildActivityView,
  computeNextCheckAt,
  ensureTimelineBackfilled,
  type ActivityViewPayload,
} from './activity-view.js'
import {
  auditAndMigrateLegacyWatchersAndSinks,
  hasLegacyM2State,
  runIdempotentM2ToM3Migration,
} from './m3-migration.js'
import { M3Store, type M3StorageHandle } from './m3-storage.js'
import { MemoryEngine } from './memory-engine.js'
import {
  MemoryDistillCoordinator,
  remediateLegacyDirtyMemories,
  type DistillMemoriesRequest,
  type DistillMemoriesResult,
  type UndoDistillResult,
} from './memory-governance.js'
import {
  ProactivityEngine,
  buildProactiveThinkSystemPrompt,
  hashSignal,
  type ManualCheckResult,
  type ThinkDecision,
  type ThinkOutput,
} from './proactivity.js'
import { WikiKnowledgeBridge } from './wiki-bridge.js'
import {
  AutonomousTokenBudgetCoordinator,
  BudgetTracker,
  formatDateInTimezone,
} from './budget.js'
import { createAgyExecutor } from './executors/agy-executor.js'
import { createCodexExecutor } from './executors/codex-executor.js'
import { createDshExecutor } from './executors/dsh-executor.js'
import {
  CardActionError,
  registerDafeiyuHttpRoutes,
  type CompanionCardActInput,
  type CompanionCardActResult,
  type CompanionPreferencesPatch,
  type DafeiyuBootstrapState,
} from './http.js'
import { OwnerLease } from './lease.js'
import { RecapManager } from './recaps.js'
import { compileRedactor, validateRedactionPattern } from './redaction.js'
import { createDafeiyuRegistries, type DafeiyuRegistries, type ExtensionRegistry } from './registry.js'
import { Sentinel, type SentinelEnv, type SessionOwnership } from './sentinel.js'
import type { EngineStatusInfo, SourceStatusInfo } from './service-types.js'
import {
  createBuiltinSources,
  type DshSessionPersistenceLike,
  type DshSessionQueryLike,
} from './sources/index.js'
import { DafeiyuPaths, DafeiyuStore, type StorageDomainHandle } from './storage.js'
import {
  TaskManager,
  type CreateCardInput,
  type DispatchTaskRequest,
  type DispatchTaskResult,
  type TaskManagerEvent,
  type UpdateCardPatch,
} from './tasks.js'
import { isDailyTimeDueToday, isInQuietHours } from './time-utils.js'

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

const RUN_OUTPUT_DEFAULT_MAX_CHARS = 12_000
const MAINTENANCE_INTERVAL_MS = 60_000
const COMPANION_HEARTBEAT_CHECK_MS = 30_000
const COMPANION_DEFERRED_KIND_PREFIX = 'companion:'
const MAX_DEFERRED_FLUSH_ITEMS = 10
const MAX_DEFERRED_FLUSH_CHARS = 2000
const MAX_TURN_DEDUP_KEYS = 256
const DAILY_RECAP_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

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

function formatMatterBackflowNotice(
  evt: TaskManagerEvent,
  language: 'zh' | 'en',
  redact: (text: string) => string,
): { summary: string; text: string; nextStep: string } {
  const title = redact(evt.card.title).trim()
  const rawDetail =
    evt.kind === 'task.completed'
      ? evt.run?.resultSummary ?? ''
      : evt.kind === 'task.failed'
        ? evt.run?.errorRaw ?? evt.attention?.summary ?? ''
        : evt.attention?.summary ?? evt.attention?.title ?? ''
  const cleanDetail = redact(rawDetail).replace(/\s+/g, ' ').trim().slice(0, 220)

  if (language === 'zh') {
    if (evt.kind === 'task.completed') {
      return {
        summary: `「${title}」已完成`,
        text: cleanDetail
          ? `「${title}」已经跑完了：${cleanDetail}。你可以看看结果，决定要不要继续下一步。`
          : `「${title}」已经跑完了，你可以看看结果，决定要不要继续下一步。`,
        nextStep: `确认「${title}」的结果，决定下一步`,
      }
    }
    if (evt.kind === 'task.failed') {
      return {
        summary: `「${title}」遇到了问题`,
        text: cleanDetail
          ? `「${title}」这次没能完成：${cleanDetail}。我先标成需要处理了，要我帮你看看原因吗？`
          : `「${title}」这次没能完成，我先标成需要处理了，要我帮你看看原因吗？`,
        nextStep: `处理「${title}」的问题并决定是否重试`,
      }
    }
    return {
      summary: `「${title}」需要你确认`,
      text: cleanDetail
        ? `「${title}」有个地方需要你拿个主意：${cleanDetail}。`
        : `「${title}」有个地方需要你拿个主意。`,
      nextStep: `等待你确认「${title}」`,
    }
  }

  if (evt.kind === 'task.completed') {
    return {
      summary: `Finished "${title}"`,
      text: cleanDetail
        ? `I finished "${title}": ${cleanDetail}. Take a look whenever you're ready and let me know the next step.`
        : `I finished "${title}". Take a look whenever you're ready and let me know the next step.`,
      nextStep: `Review result for "${title}" and decide next step`,
    }
  }
  if (evt.kind === 'task.failed') {
    return {
      summary: `Issue with "${title}"`,
      text: cleanDetail
        ? `"${title}" ran into an issue: ${cleanDetail}. I marked it blocked for now — want me to take a look?`
        : `"${title}" ran into an issue, so I marked it blocked for now — want me to take a look?`,
      nextStep: `Check why "${title}" failed and decide whether to retry`,
    }
  }
  return {
    summary: `Decision needed for "${title}"`,
    text: cleanDetail
      ? `"${title}" needs a quick decision from you: ${cleanDetail}.`
      : `"${title}" needs a quick decision from you.`,
    nextStep: `Waiting for your confirmation on "${title}"`,
  }
}

const VALID_KB_TARGETS = new Set<KbSuggestedTarget>([
  'projects',
  'decisions',
  'lessons',
  'people',
  'knowledge',
])

const VALID_DISPATCH_ENGINES = new Set(['dsh', 'codex', 'agy'])

const PERMISSION_LEVEL_RANK: Record<PermissionLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
  L4: 4,
}

function maxPermissionLevel(a: PermissionLevel, b: PermissionLevel): PermissionLevel {
  return PERMISSION_LEVEL_RANK[a] >= PERMISSION_LEVEL_RANK[b] ? a : b
}

function readAttentionDispatchCwd(attention: AttentionItem): string | undefined {
  const dispatchReq = attention.payload?.dispatchReq
  if (dispatchReq && typeof dispatchReq === 'object') {
    const cwd = (dispatchReq as Record<string, unknown>).cwd
    if (typeof cwd === 'string' && cwd.trim()) return cwd.trim()
  }
  const directWs = attention.payload?.targetWorkspace ?? attention.payload?.cwd
  if (typeof directWs === 'string' && directWs.trim()) {
    return directWs.trim()
  }
  return undefined
}

function extractSessionIdFromAgentArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') return arg
  if (!arg || typeof arg !== 'object') return undefined
  const rec = arg as Record<string, any>
  return rec.session?.id ?? rec.agent?.session?.id ?? rec.sessionId ?? rec.id
}

function extractBillableTokensFromEvent(eventObj: unknown): number | null {
  if (!eventObj || typeof eventObj !== 'object') return null
  const rec = eventObj as Record<string, unknown>
  const dataObj =
    rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : undefined
  const rawUsage = rec.usage ?? dataObj?.usage
  if (!rawUsage || typeof rawUsage !== 'object') return null
  const u = rawUsage as Record<string, unknown>

  if (
    typeof u.billableEquivalentTokens === 'number' &&
    Number.isFinite(u.billableEquivalentTokens) &&
    u.billableEquivalentTokens > 0
  ) {
    return u.billableEquivalentTokens
  }

  const inputTokens = Number(u.inputTokens ?? u.promptTokens ?? u.input_tokens ?? 0)
  const cachedTokens = Number(u.cachedTokens ?? u.cacheReadTokens ?? u.cached_tokens ?? 0)
  const outputTokens = Number(u.outputTokens ?? u.completionTokens ?? u.output_tokens ?? 0)
  if (!Number.isFinite(inputTokens) || !Number.isFinite(cachedTokens) || !Number.isFinite(outputTokens)) {
    return null
  }
  if (inputTokens === 0 && cachedTokens === 0 && outputTokens === 0) {
    return null
  }
  return computeBillableEquivalentTokens({
    inputTokens: Math.max(0, inputTokens),
    cachedTokens: Math.max(0, cachedTokens),
    outputTokens: Math.max(0, outputTokens),
  })
}

function buildTurnUsageDedupKey(sessionId: string, eventObj: unknown): string | null {
  if (!eventObj || typeof eventObj !== 'object') return null
  const rec = eventObj as Record<string, unknown>
  const idPart = rec.eventId ?? rec.id ?? rec.turnId
  if (typeof idPart === 'string' || typeof idPart === 'number') {
    return `${sessionId}:id:${String(idPart)}`
  }
  if (typeof rec.turn === 'number' || typeof rec.turn === 'string') {
    return `${sessionId}:turn:${String(rec.turn)}`
  }
  if (typeof rec.seq === 'number' || typeof rec.seq === 'string') {
    return `${sessionId}:seq:${String(rec.seq)}`
  }
  return null
}

class PassiveModeError extends Error {
  readonly code = 'passive_mode'
  readonly ownerPid?: number

  constructor(ownerPid?: number, message = 'Host is in passive mode') {
    super(message)
    this.name = 'PassiveModeError'
    this.ownerPid = ownerPid
  }
}

export default class DafeiyuService extends Service {
  static inject = ['storageDomain']

  readonly sources: ExtensionRegistry<SourceAdapter>
  readonly executors: ExtensionRegistry<ExecutorAdapter>

  private readonly registries: DafeiyuRegistries
  readonly sentinel: Sentinel

  store!: DafeiyuStore
  m3Store!: M3Store
  wikiBridge!: WikiKnowledgeBridge
  memory!: MemoryEngine
  autonomousBudget!: AutonomousTokenBudgetCoordinator
  memoryDistill!: MemoryDistillCoordinator
  companion!: CompanionRuntime
  proactivity!: ProactivityEngine
  catchup!: CatchupManager
  lease!: OwnerLease
  tasks!: TaskManager
  budget!: BudgetTracker
  pool!: ActivityPool
  recaps!: RecapManager

  private domain: StorageDomainHandle | null = null
  private m3Domain: M3StorageHandle | null = null
  private adapter!: DshRuntimeAdapter
  private readonly extensionDisposers: Array<() => void> = []
  private disposeHttpRoutes: (() => void) | null = null
  private maintenanceTimer: ReturnType<typeof globalThis.setInterval> | null = null
  private maintenanceInFlight: Promise<void> | null = null
  private companionHeartbeatTimer: ReturnType<typeof globalThis.setInterval> | null = null
  private lastCompanionHeartbeatAt: number | null = null
  private companionHeartbeatInFlight: Promise<void> | null = null
  private ownerReconcilePromise: Promise<void> | null = null
  private ownerReconcileEpoch: number | null = null
  private leaseTransitionChain: Promise<void> = Promise.resolve()
  private leaseTransitionEpoch = 0
  private lastActivityPruneDate: string | null = null
  private activeManualCheckCount = 0
  private legacyRemediationSummary: CompanionLegacyRemediationSummary | undefined
  private activityIngestChain: Promise<void> = Promise.resolve()
  private preferencesWriteChain: Promise<void> = Promise.resolve()
  private readonly seenIngestedActivityKeys = new Set<string>()
  private readonly interactiveUsageDedup = {
    objects: new WeakSet<object>(),
    keys: new Set<string>(),
  }
  private stopped = false

  constructor(ctx: Context) {
    super(ctx, 'dafeiyu')
    this.registries = createDafeiyuRegistries()
    this.sources = this.registries.sources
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

    this.m3Domain = await openM3StorageDomain(storageDomain)
    this.m3Store = new M3Store(this.m3Domain)

    this.pool = new ActivityPool(this.store)
    this.recaps = new RecapManager({ store: this.store, pool: this.pool })

    this.budget = new BudgetTracker({
      store: this.store,
    })

    this.adapter = new DshRuntimeAdapter({
      ctx: this.ctx,
      store: this.store,
      isArchivedSession: (sessionId) => {
        if (this.companion?.isArchivedCompanionSession(sessionId)) return true
        const seg = this.store
          .table('segments')
          .list()
          .find((s) => s.sessionId === sessionId)
        return seg?.status === 'archived'
      },
    })

    this.wikiBridge = new WikiKnowledgeBridge({
      m3Store: this.m3Store,
      runner: this.adapter.getSubprocessRunner(),
      getCustomRedactionPatterns: () => this.store.getSettings().redactionPatterns,
      getSentinelEnv: () => this.adapter.getSentinelEnv(),
      onConfigChanged: () => {
        this.memory?.clearWikiCache()
        void this.memory?.buildCachedPromptSnapshot().catch(() => {})
      },
    })
    this.memory = new MemoryEngine({
      m3Store: this.m3Store,
      wikiBridge: this.wikiBridge,
      getLanguage: () => this.store.getSettings().language,
      getTimezone: () => this.store.getSettings().timezone,
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      getCustomRedactionPatterns: () => this.store.getSettings().redactionPatterns,
    })

    // Ruling #2: ONE shared singleton AutonomousTokenBudgetCoordinator across ProactivityEngine
    // and MemoryDistillCoordinator so concurrent calls share atomic reservations & the global cap.
    this.autonomousBudget = new AutonomousTokenBudgetCoordinator({
      m3Store: this.m3Store,
      getLegacyAutonomousTokens: (date) =>
        this.store.table('daily_budgets').get(date)?.autonomousTokens ?? 0,
    })

    this.memoryDistill = new MemoryDistillCoordinator({
      m3Store: this.m3Store,
      budgetCoordinator: this.autonomousBudget,
      getGlobalCap: () => this.store.getSettings().autonomousDailyTokenCap,
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      redactor: {
        redactText: (s) =>
          compileRedactor(this.store.getSettings().redactionPatterns).redactText(s),
      },
      callDistillLlm: async ({ prompt, maxInputTokens, signal }) => {
        const settings = this.store.getSettings()
        const model =
          (settings.models as { proactive?: ModelRef }).proactive ?? this.getCompanionDefaultModel()
        const controller = new AbortController()
        const onAbort = () => controller.abort(signal?.reason)
        signal?.addEventListener('abort', onAbort, { once: true })
        try {
          const res = await this.adapter.callLlm({
            system:
              'You are a careful memory distillation assistant. Reply with strict JSON only: {"items":[{"id":string,"title":string,"summary":string,"action":"polish"|"archive"}]}. Do not invent facts or preferences.',
            prompt: prompt.slice(0, Math.max(200, maxInputTokens * 3)),
            model,
            fallbacks: settings.models.fallbacks ?? [],
            signal: controller.signal,
          })
          return {
            text: res.text,
            ...(res.usage
              ? {
                  usage: {
                    totalTokens: res.usage.billableEquivalentTokens,
                    inputTokens: res.usage.inputTokens,
                    outputTokens: res.usage.outputTokens,
                  },
                }
              : {}),
          }
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      },
      formatDate: (ms) => formatDateInTimezone(ms, this.store.getSettings().timezone),
    })

    const executorProbeCache = new Map<
      string,
      { result: { available: boolean; reason?: string; setupHint?: string }; expiresAt: number }
    >()
    const probeExecutorCached = async (engine: 'dsh' | 'codex' | 'agy') => {
      const nowMs = Date.now()
      const cached = executorProbeCache.get(engine)
      if (cached && cached.expiresAt > nowMs) {
        return cached.result
      }
      const adapter = this.registries.executors.get(engine)
      const result = adapter
        ? await adapter.probe().catch((err) => ({
            available: false,
            reason: err instanceof Error ? err.message : String(err),
          }))
        : { available: false, reason: `Executor "${engine}" is not registered` }
      executorProbeCache.set(engine, { result, expiresAt: nowMs + 30_000 })
      return result
    }

    const companionCwd = path.join(paths.root, 'companion')
    this.companion = new CompanionRuntime({
      m3Store: this.m3Store,
      legacyStore: this.store,
      adapter: this.adapter,
      companionCwd,
      legacyWorkspaceDir: paths.workspaceDir,
      sentinel: this.sentinel,
      isLeaseOwner: () => Boolean(this.lease?.status().isOwner),
      getLeaseOwnerPid: () => this.lease?.status().current?.pid,
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      getModelRef: () => this.getCompanionDefaultModel(),
      getSystemPromptText: () => this.memory.buildCachedPromptSnapshot(),
      getLiveSystemPromptText: () => this.memory.getCachedPromptSnapshot(),
      getTimezone: () => this.store.getSettings().timezone,
      isCheckActive: () => this.activeManualCheckCount > 0,
      getLegacyRemediationSummary: () => this.legacyRemediationSummary,
      registerCompanionTools: createCompanionToolsRegistrar({
        m3Store: this.m3Store,
        memory: this.memory,
        sentinel: this.sentinel,
        wikiBridge: this.wikiBridge,
        getSentinelEnv: () => this.adapter.getSentinelEnv(),
        resolveOwnership: (sessionId, agent) => this.adapter.resolveOwnership(sessionId, agent),
        getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
        isLeaseOwner: () => Boolean(this.lease?.status().isOwner),
        getLeaseOwnerPid: () => this.lease?.status().current?.pid,
        isActiveCompanionSession: (sessionId) => this.companion.isActiveCompanionSession(sessionId),
        getTimezone: () => this.store.getSettings().timezone,
        getTaskCard: (id) => this.tasks.getCard(id),
        listTaskCards: () => this.tasks.listCards(),
        listTaskRuns: (cardId) => this.tasks.listRuns(cardId),
        updateTaskCardStatus: (id, status) => this.tasks.updateCard(id, { status }),
        dispatchTask: (req) => this.dispatchTask(req),
        answerTaskQuestion: (taskCardId, answer) => this.tasks.answerQuestion(taskCardId, answer),
        cancelTask: (id) => this.cancelTask(id),
        readTaskResult: (args) => this.readTaskResultForTools(args),
        waitForTaskRun: async (runId, timeoutMs, signal) => {
          await this.tasks.waitForRunSettled(runId, timeoutMs, signal)
        },
        probeExecutor: probeExecutorCached,
        getCurrentTurnEpoch: (sessionId) => this.companion.getCurrentTurnEpoch(sessionId),
        getLatestUserUtterance: (sessionId) => this.companion.getLatestUserUtterance(sessionId),
        getCurrentTurnNumber: (sessionId) => this.companion.getCurrentTurnNumber(sessionId),
        readRecap: (date) => this.readRecap(date),
        collectConsentedSources: (opts) => this.collectConsentedSources(opts),
      }),
      onSegmentRotated: () => {
        void this.memory.buildCachedPromptSnapshot().catch(() => {})
      },
      onUserTurnStart: () => {
        if (!this.stopped && this.lease?.status().isOwner) {
          void this.proactivity?.onUserInteractiveTurn().catch(() => {})
        }
      },
    })

    this.adapter.setSubagentParentResolver(async () => {
      const ensured = await this.companion.ensureActiveSession()
      const sessionId = ensured?.segment?.sessionId
      if (!sessionId) return undefined
      const agent = this.adapter.getAgent(sessionId)
      return agent ? { sessionId, agent } : undefined
    })

    this.proactivity = new ProactivityEngine({
      m3Store: this.m3Store,
      memory: this.memory,
      companion: this.companion,
      runner: this.adapter.getSubprocessRunner(),
      budgetCoordinator: this.autonomousBudget,
      getGlobalCap: () => this.store.getSettings().autonomousDailyTokenCap,
      getLegacyAutonomousTokens: (date) =>
        this.store.table('daily_budgets').get(date)?.autonomousTokens ?? 0,
      isLeaseOwner: () => Boolean(this.lease?.status().isOwner),
      isUserActive: () => this.isCompanionBusy(),
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      getQuietHours: () => this.store.getSettings().quietHours,
      getTimezone: () => this.store.getSettings().timezone,
      getSentinelEnv: () => this.adapter.getSentinelEnv(),
      getCustomRedactionPatterns: () => this.store.getSettings().redactionPatterns,
      collectConsentedSources: (opts) => this.collectConsentedSources(opts),
      readActivityDate: (date) => this.pool.readDate(date),
      writeDailyRecap: (opts) => this.recaps.writeGenerated(opts),
      getLanguage: () => this.store.getSettings().language,
      deferNotification: async (notice) => {
        const id = createId('dfn')
        await this.store.table('deferred_notifications').put(id, {
          id,
          kind: `${COMPANION_DEFERRED_KIND_PREFIX}${notice.kind}`,
          title: notice.title,
          summary: notice.summary,
          ...(notice.relatedId ? { relatedId: notice.relatedId } : {}),
          wakeSteward: notice.wakeSteward ?? true,
          createdAt: new Date().toISOString(),
        })
      },
      think: (input) => this.callProactiveThink(input.contextText, input.signal),
    })

    this.catchup = new CatchupManager({
      m3Store: this.m3Store,
      companion: this.companion,
      proactivity: this.proactivity,
      isLeaseOwner: () => Boolean(this.lease?.status().isOwner),
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      getSentinelEnv: () => this.adapter.getSentinelEnv(),
      getCustomRedactionPatterns: () => this.store.getSettings().redactionPatterns,
      collectConsentedSources: (opts) => this.collectConsentedSources(opts),
      listInterruptedRuns: (windowStartIso) => {
        const startMs = Date.parse(windowStartIso)
        return this.store
          .table('task_runs')
          .list()
          .filter((r) => {
            if (r.status !== 'interrupted') return false
            const refIso = r.endedAt ?? r.startedAt
            if (!refIso || !Number.isFinite(startMs)) return true
            const refMs = Date.parse(refIso)
            return Number.isFinite(refMs) && refMs >= startMs
          })
          .map((r) => {
            const card = this.tasks?.getCard(r.taskCardId)
            return {
              id: r.id,
              taskCardId: r.taskCardId,
              ...(card?.title ? { title: card.title } : {}),
              status: r.status,
            }
          })
      },
      peekDeferredNotifications: () =>
        this.store
          .table('deferred_notifications')
          .list()
          .filter((d) => !d.deliveredAt && d.kind.startsWith(COMPANION_DEFERRED_KIND_PREFIX))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((d) => ({
            id: d.id,
            kind: d.kind,
            title: d.title,
            summary: d.summary,
          })),
      markDeferredDelivered: async (ids) => {
        const deliveredAt = new Date().toISOString()
        for (const id of ids) {
          await this.store
            .table('deferred_notifications')
            .update(id, (cur) => (cur.deliveredAt ? cur : { ...cur, deliveredAt }))
            .catch(() => {})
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
      budget: this.budget,
      ownershipRegistry,
      onEvent: (evt) => this.handleTaskManagerEvent(evt),
      trackExternalRef: (id, active) => {
        this.adapter.trackExternalRunId(id, active)
      },
    })

    // Register built-in read-only sources and task executors
    for (const src of createBuiltinSources({
      getSessionQuery: () => getOptionalService<DshSessionQueryLike>(this.ctx, 'sessionQuery'),
      getSessionPersistence: () =>
        getOptionalService<DshSessionPersistenceLike>(this.ctx, 'sessionPersistence'),
      getExcludedSessionIds: () => {
        const excluded = this.adapter.getExcludedExternalRunIds()
        // Keep historical legacy segment IDs excluded so old conversations are never re-ingested as DSH source items.
        for (const seg of this.store.table('segments').list()) {
          excluded.add(seg.sessionId)
        }
        for (const seg of this.m3Store.table('companion_segments').list()) {
          excluded.add(seg.sessionId)
        }
        return excluded
      },
      getExcludedExternalIds: () => this.adapter.getExcludedExternalRunIds(),
      runner: this.adapter.getSubprocessRunner(),
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
    })) {
      this.extensionDisposers.push(this.sources.register(src))
    }

    const builtinDshExecutor = createDshExecutor(this.adapter.createDshSessionRunner(), {
      onSessionStart: (info) => {
        this.adapter.registerOwnership(info.sessionId, {
          role: 'worker',
          turnOrigin: info.origin,
          accessMode:
            info.permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly',
          cwd: info.cwd,
          permissionTier: info.permissionTier,
          ...(info.verificationOnly ? { verificationOnly: true } : {}),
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
    this.extensionDisposers.push(this.executors.register(builtinDshExecutor))

    const codexExecutor = createCodexExecutor({
      runner: this.adapter.getSubprocessRunner(),
      getEnginePath: () => this.store.getSettings().enginePaths.codex,
      hasSubagentProvider: () => this.adapter.hasSubagentProvider('codex'),
      startSubagent: (opts) => this.adapter.startSubagentActivation(opts),
      trackExternalRef: (id, active) => this.adapter.trackExternalRunId(id, active),
    })
    this.extensionDisposers.push(this.executors.register(codexExecutor))

    const agyExecutor = createAgyExecutor({
      runner: this.adapter.getSubprocessRunner(),
      getEnginePath: () => this.store.getSettings().enginePaths.agy,
      hasSubagentProvider: () => this.adapter.hasSubagentProvider('acp'),
      startSubagent: (opts) => this.adapter.startSubagentActivation(opts),
      trackExternalRef: (id, active) => this.adapter.trackExternalRunId(id, active),
    })
    this.extensionDisposers.push(this.executors.register(agyExecutor))

    // Watch DSH session/turn/agent disposal events for companion turns, worker tracking, budget, & C26 cleanup
    const onEvent = this.ctx.on.bind(this.ctx) as (
      eventName: string,
      listener: (...args: any[]) => any,
      options?: { global?: boolean; prepend?: boolean },
    ) => () => boolean

    onEvent(
      'session/event',
      (session: { id?: string } | undefined, evt: any) => {
        if (!session?.id || !evt) return
        if (evt.type === 'turn/start' && this.companion?.isActiveCompanionSession(session.id)) {
          this.companion.handleTurnStart(session.id, evt, 'session/event')
        }
        if (evt.type === 'turn/end') {
          if (this.companion?.isActiveCompanionSession(session.id)) {
            this.companion.handleTurnEnd(session.id, evt, 'session/event')
          }
          this.recordInteractiveUsageIfApplicable(session.id, evt)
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
          const eventObj = arg1 ?? arg0
          this.recordInteractiveUsageIfApplicable(sessionId, eventObj)
          this.adapter.notifyTurnEnd(sessionId, eventObj)
        }
      },
      { global: true },
    )

    onEvent(
      'turn/start',
      (arg0: any) => {
        const sessionId = extractSessionIdFromAgentArg(arg0)
        if (sessionId && !this.stopped && this.lease?.status().isOwner) {
          if (
            this.companion?.isActiveCompanionSession(sessionId) &&
            (this.resolveOwnership(sessionId)?.turnOrigin ?? 'user') === 'user'
          ) {
            void this.proactivity?.onUserInteractiveTurn().catch(() => {})
          }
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

  private recordInteractiveUsageIfApplicable(sessionId: string, eventObj: unknown): void {
    if (this.stopped || !this.lease?.status().isOwner) return
    if (!this.companion?.isActiveCompanionSession(sessionId)) return

    const billable = extractBillableTokensFromEvent(eventObj)
    if (billable === null || billable <= 0) return

    const origin = this.companion.getTurnOriginForTurnEnd(sessionId, eventObj)
    if (origin !== 'user') return

    if (eventObj && typeof eventObj === 'object') {
      if (this.interactiveUsageDedup.objects.has(eventObj)) return
      this.interactiveUsageDedup.objects.add(eventObj)
    }
    const key = buildTurnUsageDedupKey(sessionId, eventObj)
    if (key) {
      if (this.interactiveUsageDedup.keys.has(key)) return
      if (this.interactiveUsageDedup.keys.size >= MAX_TURN_DEDUP_KEYS) {
        const oldest = this.interactiveUsageDedup.keys.values().next().value
        if (oldest !== undefined) this.interactiveUsageDedup.keys.delete(oldest)
      }
      this.interactiveUsageDedup.keys.add(key)
    }

    void this.budget.recordInteractive(billable).catch(() => {})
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

  private startCompanionHeartbeatTimer(): void {
    if (this.stopped || this.companionHeartbeatTimer || !this.lease?.status().isOwner) {
      return
    }
    if (this.lastCompanionHeartbeatAt === null) {
      this.lastCompanionHeartbeatAt = Date.now()
    }
    this.companionHeartbeatTimer = globalThis.setInterval(() => {
      if (this.stopped || !this.lease?.status().isOwner) {
        return
      }
      void this.tickCompanionProactivity().catch(() => {})
    }, COMPANION_HEARTBEAT_CHECK_MS)
    this.companionHeartbeatTimer.unref?.()
  }

  private stopCompanionHeartbeatTimer(): void {
    if (this.companionHeartbeatTimer) {
      globalThis.clearInterval(this.companionHeartbeatTimer)
      this.companionHeartbeatTimer = null
    }
    this.lastCompanionHeartbeatAt = null
  }

  /**
   * Immediately reschedule the companion heartbeat timer after interval or enablement changes.
   */
  rescheduleCompanionHeartbeat(): void {
    if (this.companionHeartbeatTimer) {
      globalThis.clearInterval(this.companionHeartbeatTimer)
      this.companionHeartbeatTimer = null
    }
    const nowMs = Date.now()
    const meta = this.m3Store?.getCompanionMeta()
    const state = this.m3Store?.getProactivityState()
    const nextIso = state?.nextGlobalCheckAt
    const nextMs = nextIso ? Date.parse(nextIso) : Number.NaN
    const intervalMs = Math.max(1, meta?.checkIntervalMinutes ?? 30) * 60_000
    if (Number.isFinite(nextMs) && nextMs > nowMs) {
      this.lastCompanionHeartbeatAt = Math.max(0, nextMs - intervalMs)
    } else {
      const lastIso = state?.lastGlobalCheckAt
      const lastMs = lastIso ? Date.parse(lastIso) : Number.NaN
      this.lastCompanionHeartbeatAt = Number.isFinite(lastMs) ? lastMs : nowMs
    }
    this.startCompanionHeartbeatTimer()
  }

  /**
   * Periodic companion scheduler tick: evaluates active commitment intervals/dueAt timestamps
   * and triggers `proactivity.runCycle({ kind: 'heartbeat' })` strictly using `meta.checkIntervalMinutes`.
   */
  async tickCompanionProactivity(nowMs: number = Date.now()): Promise<void> {
    if (this.stopped || !this.lease?.status().isOwner || !this.proactivity) {
      return
    }
    if (this.companionHeartbeatInFlight) {
      return this.companionHeartbeatInFlight
    }

    const run = (async () => {
      const settings = this.store.getSettings()
      const meta = this.m3Store.getCompanionMeta()
      if (
        this.isCompanionRuntimeActive() &&
        (!meta.quietHoursEnabled || !isInQuietHours(settings.quietHours, settings.timezone, nowMs))
      ) {
        await this.drainCompanionDeferredNotices(settings).catch(() => {})
      }

      const commitments = this.m3Store
        .table('commitments')
        .list()
        .filter((c) => c.state === 'active')

      for (const cmt of commitments) {
        if (this.stopped || !this.lease?.status().isOwner) {
          return
        }
        if (cmt.triggerSpec.dailyTime || cmt.kind === 'daily_recap') {
          const dailyTime = cmt.triggerSpec.dailyTime ?? '22:00'
          const { due } = isDailyTimeDueToday(
            dailyTime,
            settings.timezone,
            nowMs,
            cmt.triggerSpec.lastTriggeredDate,
          )
          if (due) {
            await this.proactivity
              .runCycle({ kind: 'commitment_check', commitmentId: cmt.id })
              .catch(() => {})
          }
          continue
        }
        const dueAtMs = cmt.triggerSpec.dueAt ? Date.parse(cmt.triggerSpec.dueAt) : NaN
        const dueAtReady = Number.isFinite(dueAtMs) && dueAtMs <= nowMs
        const intervalMin =
          cmt.triggerSpec.reminderPolicy?.checkIntervalMinutes ??
          cmt.triggerSpec.checkIntervalMinutes ??
          meta.checkIntervalMinutes
        const lastCheckedMs = cmt.lastCheckedAt ? Date.parse(cmt.lastCheckedAt) : NaN
        const intervalReady =
          typeof intervalMin === 'number' &&
          intervalMin > 0 &&
          (!Number.isFinite(lastCheckedMs) || nowMs - lastCheckedMs >= intervalMin * 60_000)

        if (dueAtReady || intervalReady) {
          await this.proactivity.runCycle({ kind: 'commitment_check', commitmentId: cmt.id }).catch(() => {})
        }
      }

      if (this.stopped || !this.lease?.status().isOwner) {
        return
      }
      const heartbeatMs = Math.max(1, meta.checkIntervalMinutes) * 60_000
      if (this.lastCompanionHeartbeatAt === null) {
        this.lastCompanionHeartbeatAt = nowMs
      }
      if (nowMs - this.lastCompanionHeartbeatAt >= heartbeatMs) {
        this.lastCompanionHeartbeatAt = nowMs
        await this.proactivity.runCycle({ kind: 'heartbeat' }).catch(() => {})
      }
    })().finally(() => {
      if (this.companionHeartbeatInFlight === run) {
        this.companionHeartbeatInFlight = null
      }
    })

    this.companionHeartbeatInFlight = run
    return run
  }

  private async drainCompanionDeferredNotices(settings: SettingsState): Promise<void> {
    const epoch = this.leaseTransitionEpoch
    if (this.stopped || !this.isCurrentAcquireEpoch(epoch) || !this.companion) return

    const pending = this.store
      .table('deferred_notifications')
      .list()
      .filter((item) => !item.deliveredAt && item.kind.startsWith(COMPANION_DEFERRED_KIND_PREFIX))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    if (pending.length === 0) return

    const redactor = compileRedactor(settings.redactionPatterns)
    const lines =
      settings.language === 'zh'
        ? [`安静时段结束后有 ${pending.length} 条待提醒更新：`]
        : [`${pending.length} update(s) queued during quiet hours:`]
    for (const item of pending.slice(0, MAX_DEFERRED_FLUSH_ITEMS)) {
      const title = redactor.redactText(item.title).replace(/\s+/g, ' ').trim()
      const snippet = redactor.redactText(item.summary).replace(/\s+/g, ' ').trim().slice(0, 140)
      lines.push(`- ${title}${snippet && snippet !== title ? `：${snippet}` : ''}`)
    }
    if (pending.length > MAX_DEFERRED_FLUSH_ITEMS) {
      lines.push(
        settings.language === 'zh'
          ? `- 另有 ${pending.length - MAX_DEFERRED_FLUSH_ITEMS} 条更新`
          : `- ... and ${pending.length - MAX_DEFERRED_FLUSH_ITEMS} more update(s)`,
      )
    }
    let text = lines.join('\n')
    if (text.length > MAX_DEFERRED_FLUSH_CHARS) {
      text = `${text.slice(0, MAX_DEFERRED_FLUSH_CHARS - 14)}\n...[truncated]`
    }

    const summary =
      settings.language === 'zh'
        ? `安静时段有 ${pending.length} 条更新`
        : `${pending.length} update(s) from quiet hours`

    // Mark delivered ONLY after deliverProactiveNotice succeeds so failures retry next tick.
    await this.companion.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary,
      text,
      incrementUnread: true,
    })

    const deliveredAt = new Date().toISOString()
    for (const item of pending) {
      if (!this.isCurrentAcquireEpoch(epoch)) break
      await this.store
        .table('deferred_notifications')
        .update(item.id, (cur) => (cur.deliveredAt ? cur : { ...cur, deliveredAt }))
        .catch(() => {})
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

  private assertCurrentAcquireEpoch(epoch: number): void {
    if (!this.isCurrentAcquireEpoch(epoch)) {
      throw new PassiveModeError(this.lease?.status().current?.pid)
    }
  }

  private handleLeaseDemoted(): void {
    this.leaseTransitionEpoch += 1
    this.stopMaintenanceTimer()
    this.stopCompanionHeartbeatTimer()
    this.catchup?.stopMonitor()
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
      this.stopCompanionHeartbeatTimer()
      this.catchup?.stopMonitor()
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
      await this.tasks.pruneOldTaskSessions()
      if (this.stopped || !this.lease.status().isOwner) return
      await this.memory?.pruneExpiredEpisodic().catch(() => {})
      if (this.stopped || !this.lease.status().isOwner) return
      const settings = this.store.getSettings()
      const todayKey = formatDateInTimezone(Date.now(), settings.timezone)
      if (this.lastActivityPruneDate !== todayKey) {
        this.lastActivityPruneDate = todayKey
        await this.pool
          .pruneExpired(settings.retentionDays.activity, Date.now(), settings.timezone)
          .catch(() => {})
      }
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

    // Phase 2 lossless migration: auto-migrate any persisted `legacy_m2` user to `companion`
    // while strictly preserving sourceConsent, globalBgProactiveEnabled, memories, commitments,
    // settings, and all historical `dafeiyu_v1` data on disk.
    const initialCompanionMeta = this.m3Store.getCompanionMeta()
    let migratedFromLegacyMode = false
    if (initialCompanionMeta.mode === 'legacy_m2') {
      migratedFromLegacyMode = true
      await this.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        mode: 'companion',
      }))
      if (!this.isCurrentAcquireEpoch(epoch)) return
    }

    if (
      !this.m3Store.getCompanionMeta().migratedFromM2At &&
      (await hasLegacyM2State(this.store).catch(() => false))
    ) {
      await runIdempotentM2ToM3Migration({
        m2Store: this.store,
        m3Store: this.m3Store,
        memoryEngine: this.memory,
      }).catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) return
    }

    if (!this.m3Store.getCompanionMeta().legacyWatchersNoticedAt) {
      await auditAndMigrateLegacyWatchersAndSinks({
        m2Store: this.store,
        m3Store: this.m3Store,
        memoryEngine: this.memory,
        language: this.store.getSettings().language,
      }).catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) return
    }

    const rem = await remediateLegacyDirtyMemories(this.m3Store, {
      allowlistRoots: this.store.getSettings().allowlistRoots,
      redactor: compileRedactor(this.store.getSettings().redactionPatterns),
      nowIso: new Date().toISOString(),
    }).catch(() => null)
    if (!this.isCurrentAcquireEpoch(epoch)) return
    if (rem?.ran && (rem.cleanedCount > 0 || rem.archivedCount > 0)) {
      this.legacyRemediationSummary = rem
    }

    await ensureTimelineBackfilled(this.m3Store).catch(() => {})
    if (!this.isCurrentAcquireEpoch(epoch)) return

    const latestCompanionMeta = this.m3Store.getCompanionMeta()
    const hasActiveCommitments = this.m3Store
      .table('commitments')
      .list()
      .some((c) => c.state === 'active')
    if (
      latestCompanionMeta.activeCompanionSegmentId ||
      migratedFromLegacyMode ||
      latestCompanionMeta.onboarded ||
      latestCompanionMeta.globalBgProactiveEnabled ||
      hasActiveCommitments
    ) {
      await this.companion.ensureActiveSession().catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) return
    }

    if (!this.isCurrentAcquireEpoch(epoch)) {
      this.stopCompanionHeartbeatTimer()
      this.catchup?.stopMonitor()
      return
    }
    this.catchup?.startMonitor()
    this.startCompanionHeartbeatTimer()
    void this.catchup?.checkRestartGapOnBoot().catch(() => {})
  }

  private async handleTaskManagerEvent(evt: TaskManagerEvent): Promise<void> {
    if (this.stopped || !this.lease?.status().isOwner) return
    const epoch = this.leaseTransitionEpoch
    if (
      evt.kind !== 'task.completed' &&
      evt.kind !== 'task.failed' &&
      evt.kind !== 'attention.opened' &&
      evt.kind !== 'followup.due'
    ) {
      return
    }

    const nowIso = new Date().toISOString()
    const text = formatTaskEventNotice(evt)
    const companionActive = this.isCompanionRuntimeActive()

    // Matter-linked execution backflow: update linked MatterItem(s) without auto-closing,
    // emit at most one optional actionable card, deliver EXACTLY ONE natural backflow notice,
    // and bypass Task 7's proactivity `task_event` path so a single event never double-delivers.
    if (
      companionActive &&
      (evt.kind === 'task.completed' ||
        evt.kind === 'task.failed' ||
        evt.kind === 'attention.opened')
    ) {
      const linkedMatters = this.m3Store
        .table('matters')
        .list()
        .filter(
          (m) =>
            (evt.matterId !== undefined && m.id === evt.matterId) ||
            m.linkedTaskCardIds.includes(evt.card.id),
        )
      if (linkedMatters.length > 0) {
        if (!this.isCurrentAcquireEpoch(epoch)) return
        const settings = this.store.getSettings()
        const redactor = compileRedactor(settings.redactionPatterns)
        const notice = formatMatterBackflowNotice(evt, settings.language, (s) =>
          redactor.redactText(s),
        )

        for (const matter of linkedMatters) {
          await this.m3Store
            .table('matters')
            .update(matter.id, (cur) => {
              const keepClosed = cur.state === 'done' || cur.state === 'dropped'
              // NEVER auto-close parent MatterItem on task.completed; mark blocked on failure/attention.
              const nextState =
                evt.kind === 'task.failed' || evt.kind === 'attention.opened'
                  ? keepClosed
                    ? cur.state
                    : 'blocked'
                  : cur.state
              return {
                ...cur,
                state: nextState,
                nextStep: notice.nextStep,
                linkedTaskCardIds: Array.from(new Set([...cur.linkedTaskCardIds, evt.card.id])),
                lastActivityAt: nowIso,
                updatedAt: nowIso,
              }
            })
            .catch(() => {})
        }
        void this.memory?.buildCachedPromptSnapshot().catch(() => {})

        const activeSeg = this.companion.getActiveSegment()
        if (activeSeg) {
          const cardKind =
            evt.kind === 'attention.opened'
              ? evt.attention?.kind === 'cwd_allowlist'
                ? 'workspace_confirm'
                : evt.attention?.kind === 'approval'
                  ? evt.permissionLevel === 'L3'
                    ? 'l3_confirm'
                    : 'l2_confirm'
                  : 'task_result'
              : 'task_result'

          const existingOpen = this.m3Store
            .table('companion_cards')
            .list()
            .find(
              (c) =>
                c.status === 'open' &&
                c.kind === cardKind &&
                c.taskCardId === evt.card.id &&
                (evt.run?.id ? c.taskRunId === evt.run.id : true) &&
                (evt.attention?.id ? c.payload.attentionId === evt.attention.id : true),
            )
          if (!existingOpen) {
            const backflowCard: CompanionCard = {
              id: createId('card'),
              kind: cardKind,
              sessionId: activeSeg.sessionId,
              title: notice.summary,
              summary: notice.text,
              status: 'open',
              matterId: linkedMatters[0]!.id,
              taskCardId: evt.card.id,
              ...(evt.run?.id ? { taskRunId: evt.run.id } : {}),
              ...(evt.permissionLevel ? { permissionLevel: evt.permissionLevel } : {}),
              ...(evt.card.cwd ? { targetWorkspace: evt.card.cwd } : {}),
              payload: {
                ...(evt.attention?.id ? { attentionId: evt.attention.id } : {}),
                ...(evt.kind === 'task.completed'
                  ? { status: 'completed' }
                  : evt.kind === 'task.failed'
                    ? { status: 'failed' }
                    : { status: 'needs_input' }),
                ...(evt.attention?.payload ? evt.attention.payload : {}),
              },
              createdAt: nowIso,
            }
            await this.m3Store.table('companion_cards').put(backflowCard.id, backflowCard).catch(() => {})
          }
        }

        await this.companion
          .deliverProactiveNotice({
            kind: 'dafeiyu-task-result',
            summary: notice.summary,
            text: notice.text,
            incrementUnread: !this.isCompanionBusy(),
          })
          .catch(() => {})
        return
      }
    }

    if (evt.kind === 'followup.due') {
      if (!companionActive || !this.isCurrentAcquireEpoch(epoch)) return
      await this.proactivity
        ?.runCycle({
          kind: 'manual_check',
          signals: [
            {
              id: `sig_followup_${evt.card.id}`,
              kind: 'task_event',
              targetWorkspace: evt.card.cwd,
              signalHash: hashSignal(`followup:${evt.card.id}:${evt.card.followUpCount}`),
              title: `任务跟进到期：${evt.card.title}`,
              summary: text,
              urgency: 'high',
              fastPath: true,
              observedAt: nowIso,
            },
          ],
        })
        .catch(() => {})
      return
    }

    if (evt.kind === 'task.completed') {
      if (!this.isCurrentAcquireEpoch(epoch) || !companionActive) return
      void this.proactivity
        ?.runCycle({
          kind: 'task_event',
          cardId: evt.card.id,
          ...(evt.run?.id ? { runId: evt.run.id } : {}),
          status: 'completed',
          summary: evt.run?.resultSummary ?? text,
          ...(evt.card.cwd ? { targetWorkspace: evt.card.cwd } : {}),
        })
        .catch(() => {})
      return
    }

    if (evt.kind === 'task.failed') {
      if (!this.isCurrentAcquireEpoch(epoch) || !companionActive) return
      void this.proactivity
        ?.runCycle({
          kind: 'task_event',
          cardId: evt.card.id,
          ...(evt.run?.id ? { runId: evt.run.id } : {}),
          status: 'failed',
          summary: evt.run?.errorRaw ?? evt.attention?.summary ?? text,
          ...(evt.card.cwd ? { targetWorkspace: evt.card.cwd } : {}),
        })
        .catch(() => {})
      return
    }

    if (evt.kind === 'attention.opened') {
      if (!this.isCurrentAcquireEpoch(epoch) || !companionActive) return
      const activeSeg = this.companion.getActiveSegment()
      const settings = this.store.getSettings()
      const redactor = compileRedactor(settings.redactionPatterns)
      const notice = formatMatterBackflowNotice(evt, settings.language, (s) =>
        redactor.redactText(s),
      )

      if (activeSeg) {
        const cardKind =
          evt.attention?.kind === 'cwd_allowlist'
            ? 'workspace_confirm'
            : evt.attention?.kind === 'approval'
              ? evt.permissionLevel === 'L3'
                ? 'l3_confirm'
                : 'l2_confirm'
              : 'task_result'

        const existingOpen = this.m3Store
          .table('companion_cards')
          .list()
          .find(
            (c) =>
              c.status === 'open' &&
              c.kind === cardKind &&
              c.taskCardId === evt.card.id &&
              (evt.attention?.id ? c.payload.attentionId === evt.attention.id : true),
          )
        if (!existingOpen) {
          const card: CompanionCard = {
            id: createId('card'),
            kind: cardKind,
            sessionId: activeSeg.sessionId,
            title: notice.summary,
            summary: notice.text,
            status: 'open',
            taskCardId: evt.card.id,
            ...(evt.run?.id ? { taskRunId: evt.run.id } : {}),
            ...(evt.permissionLevel ? { permissionLevel: evt.permissionLevel } : {}),
            ...(evt.card.cwd ? { targetWorkspace: evt.card.cwd } : {}),
            payload: {
              ...(evt.attention?.id ? { attentionId: evt.attention.id } : {}),
              status: 'needs_input',
              ...(evt.attention?.payload ? evt.attention.payload : {}),
            },
            createdAt: nowIso,
          }
          await this.m3Store.table('companion_cards').put(card.id, card).catch(() => {})
        }
      }

      const extraHint =
        evt.attention?.kind === 'question'
          ? settings.language === 'zh'
            ? `\n（任务编号 ${evt.card.id}，用户回复后可通过 dafeiyu_dispatch_task({ answerTaskCardId: "${evt.card.id}", prompt }) 转交回答继续执行）`
            : `\n(Task ${evt.card.id}: forward the user's answer via dafeiyu_dispatch_task({ answerTaskCardId: "${evt.card.id}", prompt }) to resume)`
          : ''

      await this.companion
        .deliverProactiveNotice({
          kind: 'dafeiyu-task-result',
          summary: notice.summary,
          text: `${notice.text}${extraHint}`,
          incrementUnread: !this.isCompanionBusy(),
        })
        .catch(() => {})
    }
  }

  /**
   * Surface an in-session `worker-write` approval request directly in the companion chat as an
   * inline confirmation card linked to `attention.id`, preventing silent 30-minute approval hangs.
   */
  async notifyWorkerApprovalNeeded(
    attention: AttentionItem,
    ownership: SessionOwnership,
  ): Promise<void> {
    if (this.stopped || !this.lease?.status().isOwner || !this.isCompanionRuntimeActive()) {
      return
    }
    const activeSeg = this.companion.getActiveSegment()
    if (!activeSeg) return

    const existingOpen = this.m3Store
      .table('companion_cards')
      .list()
      .find(
        (c) =>
          c.status === 'open' &&
          c.payload?.attentionId === attention.id,
      )
    const settings = this.store.getSettings()
    const redactor = compileRedactor(settings.redactionPatterns)
    const cleanTitle = redactor.redactText(attention.title).slice(0, 160)
    const cleanSummary = redactor.redactText(attention.summary).slice(0, 600)
    const nowIso = new Date().toISOString()

    if (!existingOpen) {
      const card: CompanionCard = {
        id: createId('card'),
        kind: 'l2_confirm',
        sessionId: activeSeg.sessionId,
        title: cleanTitle,
        summary: cleanSummary,
        status: 'open',
        ...(ownership.taskCardId ? { taskCardId: ownership.taskCardId } : {}),
        ...(ownership.taskRunId ? { taskRunId: ownership.taskRunId } : {}),
        permissionLevel: 'L2',
        ...(ownership.cwd ? { targetWorkspace: ownership.cwd } : {}),
        payload: {
          attentionId: attention.id,
          ...(attention.payload ?? {}),
          ...(ownership.cwd ? { targetWorkspace: ownership.cwd } : {}),
        },
        createdAt: nowIso,
      }
      await this.m3Store.table('companion_cards').put(card.id, card).catch(() => {})
    }

    const noticeText =
      settings.language === 'zh'
        ? `后台任务需要你确认操作「${cleanTitle}」：${cleanSummary}`
        : `A background worker needs your approval for "${cleanTitle}": ${cleanSummary}`

    await this.companion
      .deliverProactiveNotice({
        kind: 'dafeiyu-task-result',
        summary: cleanTitle,
        text: noticeText,
        incrementUnread: !this.isCompanionBusy(),
      })
      .catch(() => {})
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

    const legacySegments = this.store
      .table('segments')
      .list()
      .sort((a, b) => a.seq - b.seq)

    return {
      onboarded: this.m3Store?.getCompanionMeta().onboarded ?? meta.onboarded,
      lease: this.lease.status(),
      activeSegment: null,
      segments: legacySegments,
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

  async updateSettings(patch: Partial<SettingsState>): Promise<SettingsState> {
    if (patch.redactionPatterns !== undefined) {
      for (const pat of patch.redactionPatterns) {
        const check = validateRedactionPattern(pat)
        if (!check.ok) {
          throw new Error(`Invalid redactionPattern "${pat}": ${check.reason}`)
        }
      }
    }
    if (
      patch.dailyRecapTime !== undefined &&
      !DAILY_RECAP_TIME_RE.test(patch.dailyRecapTime.trim())
    ) {
      throw new Error(`Invalid dailyRecapTime "${patch.dailyRecapTime}": expected HH:MM (24h)`)
    }

    const current = this.store.getSettings()
    const normalizedPatch: Partial<SettingsState> = {
      ...patch,
      ...(patch.dailyRecapTime !== undefined
        ? { dailyRecapTime: patch.dailyRecapTime.trim() }
        : {}),
      ...(patch.proactive !== undefined
        ? { proactive: { ...(current.proactive ?? {}), ...patch.proactive } }
        : {}),
    }

    const updated = await this.store.updateSettings(normalizedPatch)
    await this.memory?.buildCachedPromptSnapshot().catch(() => {})
    return updated
  }

  async listSources(): Promise<SourceStatusInfo[]> {
    const settings = this.store.getSettings()
    const m2 = resolveM2Settings(settings)
    return Promise.all(
      this.sources.list().map(async (adapter) => {
        const config = m2.sourceConfigs[adapter.id] ?? {}
        const detect = adapter.detect
          ? await adapter.detect(config).catch((err) => ({
              available: false,
              reason: err instanceof Error ? err.message : String(err),
            }))
          : { available: true }
        const cursor = this.store.table('source_cursors').get(`${adapter.id}:global`) ?? null
        return {
          id: adapter.id,
          label: adapter.label,
          enabled: settings.enabledSources[adapter.id] === true,
          config,
          detect,
          cursor,
        }
      }),
    )
  }

  async scanSources(opts?: {
    sourceIds?: string[]
    limit?: number
    since?: string
  }): Promise<CollectSourcesResult & { count: number }> {
    const res = await collectSources({
      store: this.store,
      registry: this.sources,
      pool: this.pool,
      scopeKey: 'global',
      sourceIds: opts?.sourceIds,
      limit: opts?.limit,
      since: opts?.since,
      writeToPool: true,
    })
    return { ...res, count: res.items.length }
  }

  /**
   * Collect items strictly from sources consented in `dafeiyu_m3_v1.companion_meta.sourceConsent`,
   * without mutating `dafeiyu_v1.meta.settings.enabledSources`.
   */
  async collectConsentedSources(opts: {
    sourceIds: readonly string[]
    since?: string
    limit?: number
  }): Promise<CollectSourcesResult> {
    const consent = this.m3Store.getCompanionMeta().sourceConsent
    const allowedIds = Array.from(new Set(opts.sourceIds)).filter((id) =>
      isSourceIdConsented(id, consent),
    )
    if (allowedIds.length === 0) {
      return { items: [], bySource: {} }
    }

    const baseSettings = this.store.getSettings()
    const scopedEnabledSources: Record<string, boolean> = {}
    for (const id of allowedIds) {
      scopedEnabledSources[id] = true
    }
    const scopedStore = Object.assign(Object.create(this.store) as DafeiyuStore, {
      getSettings: () => ({ ...baseSettings, enabledSources: scopedEnabledSources }),
    })

    const res = await collectSources({
      store: scopedStore,
      registry: this.sources,
      pool: this.pool,
      scopeKey: 'global',
      sourceIds: allowedIds,
      limit: opts.limit,
      since: opts.since,
      writeToPool: true,
    })

    if (res.items.length > 0) {
      void this.enqueueConsentedActivityIngest(res.items).catch(() => {})
    }
    return res
  }

  private enqueueConsentedActivityIngest(items: ActivityItem[]): Promise<void> {
    const next = this.activityIngestChain.then(
      () => this.ingestConsentedActivitiesAsync(items),
      () => this.ingestConsentedActivitiesAsync(items),
    )
    this.activityIngestChain = next.catch(() => {})
    return next
  }

  private async ingestConsentedActivitiesAsync(items: ActivityItem[]): Promise<void> {
    if (this.stopped || !this.lease?.status().isOwner || items.length === 0 || !this.memory) {
      return
    }
    const freshConsent = this.m3Store.getCompanionMeta().sourceConsent
    const fingerprint = (item: ActivityItem) =>
      `${item.sourceId}\0${item.sourceRef}\0${item.timestamp}\0${item.title}\0${item.summary}\0${item.contentHash ?? ''}`
    const consentedItems = items.filter(
      (item) =>
        isSourceIdConsented(item.sourceId, freshConsent) &&
        !this.seenIngestedActivityKeys.has(fingerprint(item)),
    )
    if (consentedItems.length === 0) {
      return
    }

    const ingestRes = await this.memory.ingestActivities(consentedItems, freshConsent)
    for (const item of consentedItems) {
      const key = fingerprint(item)
      this.seenIngestedActivityKeys.add(key)
      if (this.seenIngestedActivityKeys.size > 500) {
        const oldest = this.seenIngestedActivityKeys.values().next().value
        if (oldest !== undefined) this.seenIngestedActivityKeys.delete(oldest)
      }
    }
    let promptDirty = ingestRes.indexed > 0

    if (ingestRes.indexed > 0 && !this.stopped && this.lease?.status().isOwner && this.memoryDistill) {
      const latestMeta = this.m3Store.getCompanionMeta()
      if (latestMeta.memoryDistill.enabled) {
        const candidates = this.m3Store
          .table('memories')
          .list()
          .filter((rec) => {
            if (rec.status !== 'active' || rec.userLocked === true || rec.tombstone === true) {
              return false
            }
            const maxConfidence = rec.provenance.reduce(
              (max, p) => (p.confidence > max ? p.confidence : max),
              0,
            )
            return maxConfidence < 0.7
          })
        if (candidates.length > 0) {
          const date = formatDateInTimezone(Date.now(), this.store.getSettings().timezone)
          const flushRes = await this.memoryDistill.flushAutoDistillQueue(candidates, { date })
          if (flushRes.processedCount > 0) {
            promptDirty = true
          }
        }
      }
    }

    if (promptDirty && !this.stopped && this.lease?.status().isOwner) {
      await this.memory.buildCachedPromptSnapshot().catch(() => {})
    }
  }

  private async readTaskResultForTools(args: {
    taskCardId?: string
    runId?: string
    maxChars?: number
  }): Promise<{ card?: TaskCard; run: TaskRun; output: string }> {
    let card: TaskCard | undefined
    let targetRunId = args.runId

    if (args.taskCardId) {
      card = this.tasks.getCard(args.taskCardId)
      if (!card) {
        throw new Error(`TaskCard "${args.taskCardId}" not found`)
      }
      if (!targetRunId) {
        targetRunId = card.latestRunId ?? this.tasks.listRuns(card.id).at(-1)?.id
      }
    }

    if (!targetRunId) {
      throw new Error(`No TaskRun found for TaskCard "${args.taskCardId ?? ''}"`)
    }

    const { run, output } = await this.readRunOutput(targetRunId, args.maxChars)
    if (!card) {
      card = this.tasks.getCard(run.taskCardId)
    }
    return { ...(card ? { card } : {}), run, output }
  }

  async listEngines(): Promise<EngineStatusInfo[]> {
    const settings = this.store.getSettings()
    return Promise.all(
      this.executors.list().map(async (adapter) => {
        const probe = await adapter.probe().catch((err) => ({
          available: false,
          reason: err instanceof Error ? err.message : String(err),
        }))
        const configuredPath = settings.enginePaths[adapter.id]?.trim()
        return {
          id: adapter.id,
          label: adapter.label,
          ...probe,
          ...(configuredPath ? { path: configuredPath } : {}),
        }
      }),
    )
  }

  async readRecap(
    date: string,
  ): Promise<{ recap: DailyRecap | null; markdown: string; canRegenerate: boolean }> {
    this.store.paths.recapFile(date)
    return this.recaps.read(date)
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

  async listCompanionCards(filter?: {
    sessionId?: string
    status?: CompanionCard['status'][]
  }): Promise<CompanionCard[]> {
    const allowed = filter?.status ? new Set(filter.status) : null
    return this.m3Store
      .table('companion_cards')
      .list()
      .filter((c) => {
        if (filter?.sessionId && c.sessionId !== filter.sessionId) return false
        if (allowed && !allowed.has(c.status)) return false
        return true
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async actOnCompanionCard(
    cardId: string,
    body: CompanionCardActInput,
  ): Promise<CompanionCardActResult> {
    const card = this.m3Store.table('companion_cards').get(cardId)
    if (!card) {
      throw new CardActionError(404, 'not_found', `Companion card "${cardId}" not found`)
    }
    if (card.status !== 'open') {
      throw new CardActionError(
        409,
        'card_already_closed',
        `Companion card "${cardId}" is already ${card.status}`,
      )
    }

    const nowIso = new Date().toISOString()
    const closeCard = async (
      status: 'resolved' | 'dismissed',
      resolution: string,
      extra?: Partial<CompanionCard>,
    ): Promise<CompanionCard> =>
      this.m3Store.table('companion_cards').update(card.id, (cur) => ({
        ...cur,
        ...extra,
        status,
        resolvedAt: nowIso,
        resolution,
      }))

    const injectReceipt = async (receiptText: string): Promise<boolean> =>
      this.companion.injectSilentReceipt(receiptText).catch(() => false)

    switch (body.action) {
      case 'resolved': {
        if (card.matterId) {
          await this.memory.transitionMatterState(card.matterId, 'done')
          await this.proactivity.recordFeedback(card.matterId, 'resolved')
        }
        const updated = await closeCard('resolved', 'resolved')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User marked "${card.title}" as resolved.`,
        )
        return { ok: true, card: updated, receiptInjected }
      }

      case 'snooze': {
        let snoozeUntil = body.snoozeUntil
        if (snoozeUntil !== undefined) {
          if (!Number.isFinite(Date.parse(snoozeUntil))) {
            throw new CardActionError(400, 'invalid_snooze_until', 'Invalid snoozeUntil timestamp')
          }
        } else {
          snoozeUntil = new Date(Date.now() + 2 * 60 * 60_000).toISOString()
        }
        if (card.matterId) {
          await this.memory.transitionMatterState(card.matterId, 'snoozed', { snoozeUntil })
          await this.proactivity.recordFeedback(card.matterId, 'snoozed', {
            snoozeUntilIso: snoozeUntil,
          })
        }
        const updated = await closeCard('resolved', 'snooze')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User snoozed "${card.title}" until ${snoozeUntil}.`,
        )
        return { ok: true, card: updated, receiptInjected }
      }

      case 'cancel_commitment': {
        if (card.commitmentId) {
          await this.memory.transitionCommitmentState(card.commitmentId, 'cancelled')
        }
        const updated = await closeCard('resolved', 'cancel_commitment')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User cancelled the commitment on "${card.title}".`,
        )
        return { ok: true, card: updated, receiptInjected }
      }

      case 'reject': {
        if (card.matterId) {
          await this.proactivity.recordFeedback(card.matterId, 'dismissed')
        }
        const attentionId =
          typeof card.payload.attentionId === 'string' && card.payload.attentionId.trim()
            ? card.payload.attentionId.trim()
            : undefined
        if (attentionId) {
          const att = this.store.table('attention_items').get(attentionId)
          if (att && att.status === 'open') {
            await this.tasks.resolveAttention(att.id, { decision: 'deny' }).catch(() => {})
          }
        }
        const updated = await closeCard('dismissed', 'reject')
        if (card.kind === 'l2_confirm' || card.kind === 'l3_confirm') {
          const platform = this.adapter.getSentinelEnv().platform ?? process.platform
          const normWs = card.targetWorkspace
            ? normalizeFsPath(card.targetWorkspace, platform)
            : undefined
          for (const sibling of this.m3Store.table('companion_cards').list()) {
            if (sibling.id === card.id || sibling.status !== 'open') continue
            if (sibling.sessionId !== card.sessionId || sibling.kind !== card.kind) continue
            if (
              normWs &&
              sibling.targetWorkspace &&
              normalizeFsPath(sibling.targetWorkspace, platform) !== normWs
            ) {
              continue
            }
            await this.m3Store
              .table('companion_cards')
              .update(sibling.id, (cur) => ({
                ...cur,
                status: 'dismissed',
                resolvedAt: nowIso,
                resolution: 'reject',
              }))
              .catch(() => {})
          }
        }
        const receiptInjected = await injectReceipt(
          card.kind === 'l2_confirm' || card.kind === 'l3_confirm'
            ? `[Dafeiyu Receipt] User rejected "${card.title}" (${card.kind}${card.targetWorkspace ? `, workspace=${card.targetWorkspace}` : ''}). Do not modify files and do not emit another confirmation card for this request.`
            : `[Dafeiyu Receipt] User dismissed "${card.title}".`,
        )
        return { ok: true, card: updated, receiptInjected }
      }

      case 'kb_authorize': {
        const currentKb = this.m3Store.getCompanionMeta().kbConfig
        const configuredVaultDir = currentKb.vaultDir?.trim()
        if (!configuredVaultDir) {
          throw new CardActionError(
            400,
            'missing_vault_dir',
            'Configure a knowledge base vault directory in Settings before authorizing candidate writes',
          )
        }
        const payloadVaultDir =
          typeof card.payload.vaultDir === 'string' && card.payload.vaultDir.trim()
            ? card.payload.vaultDir.trim()
            : undefined
        const sentinelEnv = this.adapter.getSentinelEnv()
        const platform = sentinelEnv.platform ?? process.platform
        if (
          payloadVaultDir &&
          normalizeFsPath(path.resolve(payloadVaultDir), platform) !==
            normalizeFsPath(path.resolve(configuredVaultDir), platform)
        ) {
          throw new CardActionError(
            400,
            'vault_dir_mismatch',
            'Card vaultDir does not match the vault directory configured in Settings',
          )
        }
        await this.wikiBridge.configure({
          enabled: true,
          mode: 'candidates_write',
          writeAuthorized: true,
          vaultDir: configuredVaultDir,
        })

        let kbResult: unknown
        const pending = card.payload.pendingCandidate
        if (pending && typeof pending === 'object') {
          const rec = pending as Record<string, unknown>
          if (
            typeof rec.memoryId === 'string' &&
            typeof rec.sourceRef === 'string' &&
            typeof rec.topicKey === 'string' &&
            typeof rec.suggestedTarget === 'string' &&
            VALID_KB_TARGETS.has(rec.suggestedTarget as KbSuggestedTarget) &&
            typeof rec.title === 'string' &&
            typeof rec.body === 'string'
          ) {
            kbResult = await this.wikiBridge.writeCandidate({
              memoryId: rec.memoryId,
              sourceRef: rec.sourceRef,
              topicKey: rec.topicKey,
              suggestedTarget: rec.suggestedTarget as KbSuggestedTarget,
              title: rec.title,
              body: rec.body,
            })
          }
        }

        const updated = await closeCard('resolved', 'kb_authorize')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User authorized candidate note writes for external knowledge base.`,
        )
        return {
          ok: true,
          card: updated,
          receiptInjected,
          ...(kbResult !== undefined ? { kb: kbResult } : {}),
        }
      }

      case 'kb_standalone': {
        await this.wikiBridge.configure({ writeAuthorized: false })
        const updated = await closeCard('dismissed', 'kb_standalone')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User chose to keep knowledge storage standalone (local only).`,
        )
        return { ok: true, card: updated, receiptInjected }
      }

      case 'kb_revoke': {
        const syncRecordId =
          card.kbSyncId ??
          (typeof card.payload.syncRecordId === 'string' ? card.payload.syncRecordId : undefined)
        if (!syncRecordId) {
          throw new CardActionError(400, 'missing_kb_sync_id', 'Card has no kbSyncId to revoke')
        }
        const revokeRes = await this.wikiBridge.revokeCandidate(syncRecordId)
        if (!revokeRes.revoked) {
          const statusCode =
            revokeRes.reason === 'not_found'
              ? 404
              : revokeRes.reason === 'path_escape'
                ? 403
                : revokeRes.reason === 'unavailable'
                  ? 503
                  : revokeRes.reason === 'io_error'
                    ? 500
                    : 409
          throw new CardActionError(
            statusCode,
            revokeRes.reason,
            revokeRes.detail ?? `Unable to revoke candidate (${revokeRes.reason})`,
          )
        }
        const updated = await closeCard('resolved', 'kb_revoke')
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User revoked candidate note "${syncRecordId}".`,
        )
        return { ok: true, card: updated, receiptInjected, kb: revokeRes }
      }

      case 'pick_workspace': {
        const targetWorkspace = body.targetWorkspace ?? card.targetWorkspace
        if (!targetWorkspace || !targetWorkspace.trim()) {
          throw new CardActionError(
            400,
            'missing_target_workspace',
            'targetWorkspace is required for pick_workspace',
          )
        }
        const cleanWs = targetWorkspace.trim()
        const sentinelEnv = this.adapter.getSentinelEnv()
        const platform = sentinelEnv.platform ?? process.platform
        const normCleanWs = normalizeFsPath(cleanWs, platform)

        const attentionId =
          typeof card.payload.attentionId === 'string' && card.payload.attentionId.trim()
            ? card.payload.attentionId.trim()
            : undefined
        const existingAttention = attentionId
          ? this.store.table('attention_items').get(attentionId)
          : undefined

        let dispatchResult: unknown
        if (existingAttention && existingAttention.status === 'open') {
          if (existingAttention.kind !== 'cwd_allowlist') {
            throw new CardActionError(
              400,
              'invalid_attention_kind',
              `pick_workspace cannot resolve attention kind "${existingAttention.kind}"`,
            )
          }
          const payloadCwd =
            typeof existingAttention.payload?.cwd === 'string' && existingAttention.payload.cwd.trim()
              ? existingAttention.payload.cwd.trim()
              : undefined
          const dispatchCwd = readAttentionDispatchCwd(existingAttention)
          const authoritativeCwd = dispatchCwd ?? payloadCwd
          if (!authoritativeCwd) {
            throw new CardActionError(
              400,
              'missing_attention_workspace',
              `AttentionItem "${existingAttention.id}" is missing its target cwd`,
            )
          }
          const normAuthoritative = normalizeFsPath(authoritativeCwd, platform)
          const normPayloadCwd = payloadCwd ? normalizeFsPath(payloadCwd, platform) : undefined
          if (
            !normCleanWs ||
            normCleanWs !== normAuthoritative ||
            (normPayloadCwd !== undefined && normCleanWs !== normPayloadCwd)
          ) {
            throw new CardActionError(
              400,
              'workspace_mismatch',
              `Chosen workspace "${cleanWs}" does not match attention target "${authoritativeCwd}"`,
            )
          }
          const item = await this.tasks.resolveAttention(existingAttention.id, {
            decision: 'allow_once',
          })
          dispatchResult = { status: 'attention_resolved', attention: item }
        } else {
          const pendingDispatch = card.payload.pendingDispatch
          if (pendingDispatch && typeof pendingDispatch === 'object') {
            const rec = pendingDispatch as Record<string, unknown>
            const reqLevel: PermissionLevel =
              rec.permissionLevel === 'L1' ||
              rec.permissionLevel === 'L2' ||
              rec.permissionLevel === 'L3' ||
              rec.permissionLevel === 'L4'
                ? rec.permissionLevel
                : 'L0'
            const command =
              typeof rec.commandPreview === 'string'
                ? rec.commandPreview
                : typeof rec.command === 'string'
                  ? rec.command
                  : undefined
            const decision = this.sentinel.evaluateTieredExecution({
              level: reqLevel,
              turnOrigin: 'user',
              targetWorkspace: cleanWs,
              allowlistRoots: this.store.getSettings().allowlistRoots,
              command,
              explicitlyConfirmed: false,
              isDestructive: rec.isDestructive === true,
              isExternalSend: rec.isExternalSend === true,
              env: sentinelEnv,
            })
            if (decision.action === 'deny' || decision.level === 'L4') {
              throw new CardActionError(
                403,
                decision.code ?? 'sentinel_denied',
                decision.reason ?? 'Workspace dispatch denied by security policy',
                { level: decision.level },
              )
            }
            if (decision.action === 'allow') {
              const rawEngine = typeof rec.engine === 'string' ? rec.engine : 'dsh'
              const engine = VALID_DISPATCH_ENGINES.has(rawEngine) ? rawEngine : 'dsh'
              const permissionTier =
                decision.level === 'L0' || decision.level === 'L1' ? 'readonly' : 'workspace-write'
              const accessMode =
                permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly'
              const dispatchRes = await this.dispatchTask({
                taskCardId: card.taskCardId,
                title: typeof rec.title === 'string' ? rec.title : card.title,
                description: typeof rec.description === 'string' ? rec.description : card.summary,
                prompt:
                  body.prompt ??
                  (typeof rec.prompt === 'string' ? rec.prompt : card.summary || card.title),
                engine,
                cwd: cleanWs,
                permissionTier,
                origin: 'user',
                accessMode,
                matterId: card.matterId,
                commitmentId: card.commitmentId,
                permissionLevel: decision.level,
              })
              dispatchResult = dispatchRes
            } else {
              dispatchResult = {
                status: 'needs_approval',
                level: decision.level,
                code: decision.code,
                reason: decision.reason,
              }
            }
          }
        }

        if (card.matterId && this.m3Store.table('matters').get(card.matterId)) {
          await this.m3Store.table('matters').update(card.matterId, (cur) => ({
            ...cur,
            targetWorkspace: cleanWs,
            updatedAt: nowIso,
          }))
          void this.memory?.buildCachedPromptSnapshot().catch(() => {})
        }

        const updated = await closeCard('resolved', 'pick_workspace', {
          targetWorkspace: cleanWs,
        })
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User selected workspace "${cleanWs}" for "${card.title}".`,
        )
        return {
          ok: true,
          card: updated,
          receiptInjected,
          ...(dispatchResult !== undefined ? { dispatch: dispatchResult } : {}),
        }
      }

      case 'dispatch_readonly':
      case 'approve_l2':
      case 'approve_l3': {
        const actionLevel: PermissionLevel =
          body.action === 'dispatch_readonly'
            ? 'L0'
            : body.action === 'approve_l2'
              ? 'L2'
              : 'L3'
        const kindBaseline: PermissionLevel =
          card.kind === 'l3_confirm'
            ? 'L3'
            : card.kind === 'l2_confirm'
              ? 'L2'
              : 'L0'
        const requiredLevel = card.permissionLevel
          ? maxPermissionLevel(kindBaseline, card.permissionLevel)
          : kindBaseline

        if (
          card.payload.isExternalSend === true ||
          card.payload.isDestructive === true ||
          requiredLevel === 'L4'
        ) {
          throw new CardActionError(
            403,
            card.payload.isDestructive === true ? 'DESTRUCTIVE_OP_DENIED' : 'L4_DENIED',
            'L4 operations are hard-denied on companion cards',
            { level: 'L4' },
          )
        }

        if (PERMISSION_LEVEL_RANK[actionLevel] < PERMISSION_LEVEL_RANK[requiredLevel]) {
          throw new CardActionError(
            403,
            'tier_downgrade_denied',
            `Action "${body.action}" (${actionLevel}) cannot approve a ${requiredLevel} card`,
            { level: requiredLevel },
          )
        }

        const sentinelEnv = this.adapter.getSentinelEnv()
        const platform = sentinelEnv.platform ?? process.platform

        const attentionId =
          typeof card.payload.attentionId === 'string' && card.payload.attentionId.trim()
            ? card.payload.attentionId.trim()
            : undefined
        const existingAttention = attentionId
          ? this.store.table('attention_items').get(attentionId)
          : undefined

        let cleanWs: string
        if (existingAttention && existingAttention.status === 'open') {
          if (existingAttention.kind !== 'approval') {
            throw new CardActionError(
              400,
              'invalid_attention_kind',
              `Action "${body.action}" cannot resolve attention kind "${existingAttention.kind}"`,
            )
          }
          const authoritativeCwd = readAttentionDispatchCwd(existingAttention)
          if (!authoritativeCwd) {
            throw new CardActionError(
              400,
              'missing_attention_workspace',
              `AttentionItem "${existingAttention.id}" is missing dispatchReq.cwd`,
            )
          }
          if (body.targetWorkspace !== undefined) {
            if (
              normalizeFsPath(body.targetWorkspace.trim(), platform) !==
              normalizeFsPath(authoritativeCwd, platform)
            ) {
              throw new CardActionError(
                400,
                'workspace_mismatch',
                `Requested workspace "${body.targetWorkspace}" does not match attention dispatchReq.cwd "${authoritativeCwd}"`,
              )
            }
          }
          cleanWs = authoritativeCwd
        } else {
          const targetWorkspace =
            body.targetWorkspace ??
            card.targetWorkspace ??
            (typeof card.payload.targetWorkspace === 'string'
              ? card.payload.targetWorkspace
              : undefined)
          if (!targetWorkspace || !targetWorkspace.trim()) {
            throw new CardActionError(
              400,
              'missing_target_workspace',
              'targetWorkspace is required to dispatch or approve task execution',
            )
          }
          cleanWs = targetWorkspace.trim()
        }

        const command =
          typeof card.payload.commandPreview === 'string'
            ? card.payload.commandPreview
            : typeof card.payload.command === 'string'
              ? card.payload.command
              : undefined

        const effectiveRequestedLevel = maxPermissionLevel(actionLevel, requiredLevel)
        const allowlistRoots = this.store.getSettings().allowlistRoots

        // Pre-evaluate WITHOUT any confirmation or approval token so effective level reflects
        // commandPreview / flags and we NEVER issue an L3 token for an L4 operation.
        const preDecision = this.sentinel.evaluateTieredExecution({
          level: effectiveRequestedLevel,
          turnOrigin: 'user',
          targetWorkspace: cleanWs,
          allowlistRoots,
          command,
          explicitlyConfirmed: false,
          isDestructive: card.payload.isDestructive === true,
          isExternalSend: card.payload.isExternalSend === true,
          env: sentinelEnv,
        })

        if (preDecision.action === 'deny' || preDecision.level === 'L4') {
          throw new CardActionError(
            403,
            preDecision.code ?? 'L4_DENIED',
            preDecision.reason ?? `Action "${body.action}" denied at ${preDecision.level}`,
            { level: preDecision.level },
          )
        }

        // Generate one-shot approval token strictly host-side after CSRF + owner-lease + non-L4 check.
        const hostOneShotToken = body.action === 'approve_l3' ? createId('apr') : undefined

        const decision = this.sentinel.evaluateTieredExecution({
          level: effectiveRequestedLevel,
          turnOrigin: 'user',
          targetWorkspace: cleanWs,
          allowlistRoots,
          command,
          explicitlyConfirmed: body.action === 'approve_l2' || body.action === 'approve_l3',
          perActionApprovalToken: hostOneShotToken,
          isDestructive: card.payload.isDestructive === true,
          isExternalSend: card.payload.isExternalSend === true,
          env: sentinelEnv,
        })

        if (decision.action !== 'allow' || decision.level === 'L4') {
          throw new CardActionError(
            403,
            decision.code ?? 'sentinel_denied',
            decision.reason ?? `Action "${body.action}" denied at ${decision.level}`,
            { level: decision.level },
          )
        }

        let dispatchResult: unknown
        let resolvedTaskCardId = card.taskCardId
        let resolvedTaskRunId = card.taskRunId

        if (existingAttention && existingAttention.status === 'open') {
          const item = await this.tasks.resolveAttention(existingAttention.id, {
            decision: 'allow_once',
          })
          dispatchResult = { status: 'attention_resolved', attention: item }
        } else {
          const rawEngine = typeof card.payload.engine === 'string' ? card.payload.engine : 'dsh'
          const engine = VALID_DISPATCH_ENGINES.has(rawEngine) ? rawEngine : 'dsh'
          const permissionTier =
            body.action === 'dispatch_readonly' ? 'readonly' : 'workspace-write'
          const accessMode = permissionTier === 'workspace-write' ? 'workspace-write' : 'readonly'
          const res = await this.dispatchTask({
            taskCardId: card.taskCardId,
            title: card.title,
            description: card.summary,
            prompt:
              body.prompt ??
              (typeof card.payload.prompt === 'string'
                ? card.payload.prompt
                : card.summary || card.title),
            engine,
            cwd: cleanWs,
            permissionTier,
            origin: 'user',
            accessMode,
            matterId: card.matterId,
            commitmentId: card.commitmentId,
            permissionLevel: decision.level,
          })
          dispatchResult = res
          resolvedTaskCardId = res.card?.id ?? resolvedTaskCardId
          resolvedTaskRunId = res.run?.id ?? resolvedTaskRunId
          if (card.matterId && res.card?.id && this.m3Store.table('matters').get(card.matterId)) {
            await this.m3Store.table('matters').update(card.matterId, (cur) => ({
              ...cur,
              linkedTaskCardIds: Array.from(new Set([...cur.linkedTaskCardIds, res.card.id])),
              lastActivityAt: nowIso,
              updatedAt: nowIso,
            }))
          }
        }

        const updated = await closeCard('resolved', body.action, {
          ...(resolvedTaskCardId ? { taskCardId: resolvedTaskCardId } : {}),
          ...(resolvedTaskRunId ? { taskRunId: resolvedTaskRunId } : {}),
        })
        const receiptInjected = await injectReceipt(
          `[Dafeiyu Receipt] User approved "${body.action}" for "${card.title}" (${decision.level}).`,
        )
        return { ok: true, card: updated, receiptInjected, dispatch: dispatchResult }
      }
    }
  }

  getCompanionMode(): CompanionMode {
    return 'companion'
  }

  private isCompanionRuntimeActive(): boolean {
    return Boolean(this.companion?.getActiveSegment())
  }

  private isCompanionBusy(): boolean {
    const activeSeg = this.companion?.getActiveSegment()
    if (!activeSeg) return false
    const liveAgent = this.adapter.getAgent(activeSeg.sessionId)
    return Boolean(liveAgent?.status && liveAgent.status !== 'idle' && liveAgent.status !== 'ready')
  }

  private async callProactiveThink(contextText: string, signal: AbortSignal): Promise<ThinkOutput> {
    const settings = this.store.getSettings()
    const contactLevel: ProactiveContactLevel = this.m3Store.getCompanionMeta().proactiveContactLevel
    const model =
      (settings.models as { proactive?: ModelRef }).proactive ?? this.getCompanionDefaultModel()
    const res = await this.adapter.callLlm({
      system: buildProactiveThinkSystemPrompt(contactLevel),
      prompt: contextText,
      model,
      fallbacks: settings.models.fallbacks ?? [],
      signal,
    })
    const tokensUsed = res.usage?.billableEquivalentTokens ?? 0
    const raw = res.text.trim()
    const jsonText = raw.startsWith('```')
      ? raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
      : raw
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>
      const validDecisions = new Set<ThinkDecision>([
        'silent',
        'verify_readonly',
        'notify',
        'memory_update_only',
      ])
      const decision =
        typeof parsed.decision === 'string' && validDecisions.has(parsed.decision as ThinkDecision)
          ? (parsed.decision as ThinkDecision)
          : 'silent'
      const urgency =
        parsed.urgency === 'low' || parsed.urgency === 'normal' || parsed.urgency === 'high'
          ? parsed.urgency
          : undefined
      const rawNote =
        parsed.memoryNote && typeof parsed.memoryNote === 'object'
          ? (parsed.memoryNote as Record<string, unknown>)
          : undefined
      const memoryNote =
        rawNote && typeof rawNote.title === 'string' && typeof rawNote.summary === 'string'
          ? { title: rawNote.title, summary: rawNote.summary }
          : undefined
      return {
        decision,
        ...(typeof parsed.summary === 'string' ? { summary: parsed.summary } : {}),
        ...(typeof parsed.text === 'string' ? { text: parsed.text } : {}),
        ...(urgency ? { urgency } : {}),
        ...(typeof parsed.targetWorkspace === 'string'
          ? { targetWorkspace: parsed.targetWorkspace }
          : {}),
        ...(Array.isArray(parsed.fileGlobs)
          ? { fileGlobs: parsed.fileGlobs.filter((g): g is string => typeof g === 'string') }
          : {}),
        ...(memoryNote ? { memoryNote } : {}),
        tokensUsed,
      }
    } catch {
      return { decision: 'silent', tokensUsed }
    }
  }

  private getCompanionDefaultModel() {
    const defaultModelSvc = getOptionalService<DshAgentDefaultModelService>(
      this.ctx,
      'agentDefaultModel',
    )
    const selected = defaultModelSvc?.currentSelection?.()
    if (selected?.provider && selected?.model) {
      return selected
    }
    return this.store.getSettings().models.primary
  }

  getLegacyRemediationSummary(): CompanionLegacyRemediationSummary | undefined {
    return this.legacyRemediationSummary
  }

  getCompanionActivityView(): ActivityViewPayload {
    const settings = this.store.getSettings()
    return buildActivityView(this.m3Store, {
      timezone: settings.timezone,
      language: settings.language,
    })
  }

  async runCompanionCheckNow(opts?: { commitmentId?: string }): Promise<ManualCheckResult> {
    if (!this.lease?.status().isOwner) {
      throw new PassiveModeError(this.lease?.status().current?.pid)
    }
    this.activeManualCheckCount += 1
    try {
      return await this.proactivity.runManualCheck(opts)
    } finally {
      this.activeManualCheckCount = Math.max(0, this.activeManualCheckCount - 1)
    }
  }

  async updateCompanionPreferences(
    patch: CompanionPreferencesPatch,
  ): Promise<{ ok: true; state: CompanionPublicState }> {
    if (patch.quietHours !== undefined) {
      if (
        !DAILY_RECAP_TIME_RE.test(patch.quietHours.start) ||
        !DAILY_RECAP_TIME_RE.test(patch.quietHours.end)
      ) {
        throw new Error('quietHours start and end must use 24-hour HH:MM format')
      }
    }

    const runWrite = async (): Promise<{ ok: true; state: CompanionPublicState }> => {
      const priorMeta = structuredClone(this.m3Store.getCompanionMeta())
      const priorQuietHours = structuredClone(this.store.getSettings().quietHours)

      const nextMeta = await this.m3Store.updateCompanionMeta((cur) => {
        let nextReplyStyle: CompanionMeta['replyStyle'] = cur.replyStyle
        if (patch.replyStyle !== undefined) {
          const merged: CompanionMeta['replyStyle'] = {
            preset: patch.replyStyle.preset ?? cur.replyStyle.preset,
            ...(cur.replyStyle.customNote !== undefined
              ? { customNote: cur.replyStyle.customNote }
              : {}),
          }
          if (patch.replyStyle.customNote !== undefined) {
            const trimmed = patch.replyStyle.customNote.trim()
            if (trimmed) {
              merged.customNote = trimmed
            } else {
              delete merged.customNote
            }
          }
          nextReplyStyle = merged
        }

        return {
          ...cur,
          ...(patch.userDisplayName !== undefined ? { userDisplayName: patch.userDisplayName } : {}),
          ...(patch.replyStyle !== undefined ? { replyStyle: nextReplyStyle } : {}),
          ...(patch.checkIntervalMinutes !== undefined
            ? { checkIntervalMinutes: patch.checkIntervalMinutes }
            : {}),
          ...(patch.proactiveContactLevel !== undefined
            ? { proactiveContactLevel: patch.proactiveContactLevel }
            : {}),
          ...(patch.dailyProactiveMessageCap !== undefined
            ? { dailyProactiveMessageCap: patch.dailyProactiveMessageCap }
            : {}),
          ...(patch.quietHoursEnabled !== undefined
            ? { quietHoursEnabled: patch.quietHoursEnabled }
            : {}),
          ...(patch.quietHours !== undefined
            ? { quietHours: { start: patch.quietHours.start, end: patch.quietHours.end } }
            : {}),
          ...(patch.memoryDistill !== undefined
            ? { memoryDistill: { ...cur.memoryDistill, ...patch.memoryDistill } }
            : {}),
          ...(patch.uiPrefs !== undefined ? { uiPrefs: { ...cur.uiPrefs, ...patch.uiPrefs } } : {}),
          ...(patch.sourceConsent !== undefined
            ? { sourceConsent: { ...cur.sourceConsent, ...patch.sourceConsent } }
            : {}),
          ...(patch.globalBgProactiveEnabled !== undefined
            ? { globalBgProactiveEnabled: patch.globalBgProactiveEnabled }
            : {}),
        }
      })

      let quietHoursMirrored = false
      try {
        if (patch.quietHours !== undefined) {
          await this.store.updateSettings({ quietHours: nextMeta.quietHours })
          quietHoursMirrored = true
        }

        if (
          patch.checkIntervalMinutes !== undefined ||
          patch.globalBgProactiveEnabled !== undefined
        ) {
          await this.m3Store.updateProactivityState((cur) => {
            if (!nextMeta.globalBgProactiveEnabled) {
              if (cur.nextGlobalCheckAt === undefined) return cur
              const next = { ...cur }
              delete next.nextGlobalCheckAt
              return next
            }
            return {
              ...cur,
              nextGlobalCheckAt: computeNextCheckAt({
                lastCheckedAt: cur.lastGlobalCheckAt,
                intervalMinutes: nextMeta.checkIntervalMinutes,
                nowMs: Date.now(),
              }),
            }
          })
          this.rescheduleCompanionHeartbeat()
        }
      } catch (err) {
        if (quietHoursMirrored) {
          await this.store.updateSettings({ quietHours: priorQuietHours }).catch(() => {})
        }
        await this.m3Store
          .updateCompanionMeta((cur) => {
            const restored: CompanionMeta = { ...cur }
            if (patch.userDisplayName !== undefined) {
              if (priorMeta.userDisplayName === undefined) {
                delete restored.userDisplayName
              } else {
                restored.userDisplayName = priorMeta.userDisplayName
              }
            }
            if (patch.replyStyle !== undefined) {
              const restoredStyle: CompanionMeta['replyStyle'] = { ...restored.replyStyle }
              if (patch.replyStyle.preset !== undefined) {
                restoredStyle.preset = priorMeta.replyStyle.preset
              }
              if (patch.replyStyle.customNote !== undefined) {
                if (priorMeta.replyStyle.customNote === undefined) {
                  delete restoredStyle.customNote
                } else {
                  restoredStyle.customNote = priorMeta.replyStyle.customNote
                }
              }
              restored.replyStyle = restoredStyle
            }
            if (patch.checkIntervalMinutes !== undefined) {
              restored.checkIntervalMinutes = priorMeta.checkIntervalMinutes
            }
            if (patch.proactiveContactLevel !== undefined) {
              restored.proactiveContactLevel = priorMeta.proactiveContactLevel
            }
            if (patch.dailyProactiveMessageCap !== undefined) {
              restored.dailyProactiveMessageCap = priorMeta.dailyProactiveMessageCap
            }
            if (patch.quietHoursEnabled !== undefined) {
              restored.quietHoursEnabled = priorMeta.quietHoursEnabled
            }
            if (patch.quietHours !== undefined) {
              restored.quietHours = { ...priorMeta.quietHours }
            }
            if (patch.memoryDistill !== undefined) {
              const nextDistill = { ...restored.memoryDistill }
              for (const k of Object.keys(patch.memoryDistill) as Array<keyof typeof patch.memoryDistill>) {
                if (patch.memoryDistill[k] !== undefined) {
                  ;(nextDistill as Record<string, unknown>)[k] = priorMeta.memoryDistill[k]
                }
              }
              restored.memoryDistill = nextDistill
            }
            if (patch.uiPrefs !== undefined) {
              const nextUiPrefs = { ...restored.uiPrefs }
              for (const k of Object.keys(patch.uiPrefs) as Array<keyof typeof patch.uiPrefs>) {
                if (patch.uiPrefs[k] !== undefined) {
                  ;(nextUiPrefs as Record<string, unknown>)[k] = priorMeta.uiPrefs[k]
                }
              }
              restored.uiPrefs = nextUiPrefs
            }
            if (patch.sourceConsent !== undefined) {
              const nextConsent = { ...restored.sourceConsent }
              for (const k of Object.keys(patch.sourceConsent) as Array<keyof typeof patch.sourceConsent>) {
                if (patch.sourceConsent[k] !== undefined) {
                  ;(nextConsent as Record<string, unknown>)[k] = priorMeta.sourceConsent[k]
                }
              }
              restored.sourceConsent = nextConsent
            }
            if (patch.globalBgProactiveEnabled !== undefined) {
              restored.globalBgProactiveEnabled = priorMeta.globalBgProactiveEnabled
            }
            return restored
          })
          .catch(() => {})
        throw err
      }

      await this.memory.buildCachedPromptSnapshot().catch(() => {})
      return { ok: true, state: await this.companion.getPublicState() }
    }

    const op = this.preferencesWriteChain.then(runWrite, runWrite)
    this.preferencesWriteChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  async updateCompanionCommitment(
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
  } | null> {
    const existing = this.m3Store.table('commitments').get(id)
    if (!existing) return null

    const prevState = existing.state
    const stateChanged = patch.state !== undefined && patch.state !== prevState
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()

    const updated = await this.m3Store.table('commitments').update(id, (cur) => ({
      ...cur,
      ...(patch.state !== undefined ? { state: patch.state } : {}),
      ...(patch.reminderPolicy !== undefined
        ? {
            triggerSpec: {
              ...cur.triggerSpec,
              reminderPolicy: {
                ...(cur.triggerSpec.reminderPolicy ?? {}),
                ...patch.reminderPolicy,
              },
            },
          }
        : {}),
      updatedAt: nowIso,
    }))

    const linkedMatterIds = new Set<string>()
    if (existing.matterId) linkedMatterIds.add(existing.matterId)
    for (const matter of this.m3Store.table('matters').list()) {
      if (matter.linkedCommitmentIds.includes(existing.id)) {
        linkedMatterIds.add(matter.id)
      }
    }

    const cascadedMatterIds: string[] = []
    if (stateChanged && (patch.state === 'cancelled' || patch.state === 'fulfilled')) {
      if (patch.cascadeLinkedMatter !== false) {
        const allCommitments = this.m3Store.table('commitments').list()
        for (const matterId of linkedMatterIds) {
          const matter = this.m3Store.table('matters').get(matterId)
          if (!matter || matter.state === 'done' || matter.state === 'dropped') continue
          const hasRemainingOpenSibling = allCommitments.some(
            (c) =>
              c.id !== existing.id &&
              (c.state === 'active' || c.state === 'paused') &&
              (c.matterId === matter.id || matter.linkedCommitmentIds.includes(c.id)),
          )
          if (hasRemainingOpenSibling) continue
          await this.memory.transitionMatterState(matter.id, 'done')
          cascadedMatterIds.push(matter.id)
        }
      }
    } else if (stateChanged && patch.state === 'active' && patch.cascadeLinkedMatter === true) {
      for (const matterId of linkedMatterIds) {
        const matter = this.m3Store.table('matters').get(matterId)
        if (matter && matter.state === 'done') {
          await this.memory.transitionMatterState(matter.id, 'active')
          cascadedMatterIds.push(matter.id)
        }
      }
    }

    const firstCascadedMatterId = cascadedMatterIds[0]
    if (stateChanged && patch.state !== undefined) {
      const lang = this.store.getSettings().language
      const sourceLabel = lang === 'en' ? 'Your settings' : '你的设置'
      const firstMatterId = firstCascadedMatterId ?? Array.from(linkedMatterIds)[0]
      const eventMeta =
        patch.state === 'paused'
          ? {
              kind: 'commitment_paused' as const,
              title: lang === 'en' ? `Paused: ${updated.statement}` : `已暂停跟进：${updated.statement}`,
            }
          : patch.state === 'active'
            ? {
                kind: 'commitment_resumed' as const,
                title: lang === 'en' ? `Resumed: ${updated.statement}` : `已恢复跟进：${updated.statement}`,
              }
            : {
                kind: 'commitment_ended' as const,
                title: lang === 'en' ? `Ended: ${updated.statement}` : `已结束跟进：${updated.statement}`,
              }
      await appendTimelineEvent(
        this.m3Store,
        {
          kind: eventMeta.kind,
          title: eventMeta.title,
          sourceLabel,
          commitmentId: updated.id,
          ...(firstMatterId ? { matterId: firstMatterId } : {}),
          notifiedUser: true,
          createdAt: nowIso,
        },
        nowMs,
      ).catch(() => {})
    }

    await this.memory.buildCachedPromptSnapshot().catch(() => {})
    return {
      commitment: updated,
      ...(firstCascadedMatterId ? { cascadedMatterId: firstCascadedMatterId } : {}),
      ...(cascadedMatterIds.length > 0 ? { cascadedMatterIds } : {}),
    }
  }

  async distillCompanionMemories(req: DistillMemoriesRequest): Promise<DistillMemoriesResult> {
    const result = await this.memoryDistill.runDistill(req)
    if (req.mode === 'apply') {
      await this.memory.buildCachedPromptSnapshot().catch(() => {})
    }
    return result
  }

  async undoCompanionMemoryDistill(batchId: string): Promise<UndoDistillResult> {
    const result = await this.memoryDistill.undoBatch(batchId)
    if (result.undone) {
      await this.memory.buildCachedPromptSnapshot().catch(() => {})
    }
    return result
  }

  async updateCompanionConsent(patch: {
    sources?: Partial<SourceConsentState>
    globalBgProactiveEnabled?: boolean
    onboarded?: boolean
    userDisplayName?: string
  }): Promise<CompanionPublicState> {
    const runWrite = async (): Promise<CompanionPublicState> => {
      await this.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        ...(patch.sources !== undefined
          ? { sourceConsent: { ...cur.sourceConsent, ...patch.sources } }
          : {}),
        ...(patch.globalBgProactiveEnabled !== undefined
          ? { globalBgProactiveEnabled: patch.globalBgProactiveEnabled }
          : {}),
        ...(patch.onboarded !== undefined ? { onboarded: patch.onboarded } : {}),
        ...(patch.userDisplayName !== undefined ? { userDisplayName: patch.userDisplayName } : {}),
      }))
      await this.memory.buildCachedPromptSnapshot().catch(() => {})
      return this.companion.getPublicState()
    }
    const op = this.preferencesWriteChain.then(runWrite, runWrite)
    this.preferencesWriteChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  trackAgentDisposer(sessionId: string, disposer: () => void): void {
    this.adapter.trackAgentDisposer(sessionId, disposer)
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.leaseTransitionEpoch += 1

    this.stopMaintenanceTimer()
    this.stopCompanionHeartbeatTimer()
    this.catchup?.stopMonitor()
    this.sentinel.cancelAllPending()

    const inFlightOps: Promise<unknown>[] = [this.leaseTransitionChain]
    if (this.ownerReconcilePromise) inFlightOps.push(this.ownerReconcilePromise)
    if (this.maintenanceInFlight) inFlightOps.push(this.maintenanceInFlight)
    if (this.companionHeartbeatInFlight) inFlightOps.push(this.companionHeartbeatInFlight)
    if (inFlightOps.length > 0) {
      await Promise.allSettled(inFlightOps)
    }

    await this.tasks?.dispose().catch(() => {})
    await this.adapter?.disposeAll().catch(() => {})

    this.disposeHttpRoutes?.()
    this.disposeHttpRoutes = null
    for (let i = this.extensionDisposers.length - 1; i >= 0; i -= 1) {
      try {
        this.extensionDisposers[i]!()
      } catch {
        // Best-effort extension unregistration
      }
    }
    this.extensionDisposers.length = 0

    await this.lease?.stop().catch(() => {})
    await this.m3Domain?.close().catch(() => {})
    this.m3Domain = null
    await this.domain?.close().catch(() => {})
    this.domain = null
  }
}
