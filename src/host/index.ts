import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { DEFAULTS, M2_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import { isPathWithinRoot, normalizeFsPath } from '../shared/paths.js'
import {
  computeBillableEquivalentTokens,
  resolveM2Settings,
  type ActivityItem,
  type AttentionItem,
  type DailyBudget,
  type DailyRecap,
  type DeferredNotification,
  type ExecutorAdapter,
  type ModelRef,
  type SettingsState,
  type SinkAdapter,
  type SinkConnection,
  type SourceAdapter,
  type StewardSegment,
  type TaskCard,
  type TaskCardStatus,
  type TaskRun,
  type TemplateDefinition,
  type TurnOrigin,
  type WatcherEnvelope,
  type WatcherInstance,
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
import { hasLegacyM2State, runIdempotentM2ToM3Migration } from './m3-migration.js'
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
import { CredentialHelper, toSinkCredentialRef, type DshCredentialsService } from './credentials.js'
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
import { WatcherScheduler, isInQuietHours, type TriggerEvent } from './scheduler.js'
import { SegmentManager } from './segments.js'
import { Sentinel, type SentinelEnv, type SessionOwnership } from './sentinel.js'
import {
  SinkDispatcher,
  createBuiltinSinks,
  scrubSecret,
  validateExportTargetDir,
  validateWebhookUrl,
  type CreateAttentionInput,
} from './sinks/index.js'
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
import { BUILTIN_TEMPLATES, SEEDED_WATCHER_IDS } from './templates.js'
import type {
  EngineStatusInfo,
  GreetStewardResult,
  MemorySearchHit,
  SinkConnectionView,
  SourceStatusInfo,
  UpdateWatcherPatch,
} from './tools.js'
import { EventTriggerMonitor } from './triggers.js'
import { WatcherStore, type CreateWatcherInput, type WatcherRunRecord } from './watcher-store.js'
import { WatcherRunner } from './watchers.js'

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
const COMPANION_HEARTBEAT_CHECK_MS = 30_000
const COMPANION_DEFERRED_KIND_PREFIX = 'companion:'
const MAX_DEFERRED_FLUSH_ITEMS = 10
const MAX_DEFERRED_FLUSH_CHARS = 2000
const MAX_TURN_DEDUP_KEYS = 256
const DAILY_RECAP_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const WEBHOOK_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const DEFAULT_PROACTIVE_SOURCES = ['dsh', 'agy', 'codex'] as const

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

function subtractCalendarDays(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(year!, month! - 1, day! - Math.max(0, Math.floor(days))))
  const yy = String(dt.getUTCFullYear()).padStart(4, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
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
  const rawUsage = rec.usage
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

function validateSinkConnectionConfig(
  sinkId: string,
  rawConfig: Record<string, unknown>,
  dshHome: string,
  homeDir: string,
): Record<string, unknown> {
  if (sinkId === 'webhook') {
    const rawUrl = rawConfig.url
    if (typeof rawUrl !== 'string') {
      throw new Error('Webhook sink connection requires config.url')
    }
    const parsed = validateWebhookUrl(rawUrl)
    if (rawConfig.headerName !== undefined) {
      if (typeof rawConfig.headerName !== 'string' || !WEBHOOK_HEADER_NAME_RE.test(rawConfig.headerName)) {
        throw new Error('Invalid webhook headerName')
      }
    }
    return { ...rawConfig, url: parsed.toString() }
  }

  if (sinkId === 'markdown-export') {
    const rawTargetDir = rawConfig.targetDir
    if (typeof rawTargetDir !== 'string') {
      throw new Error('markdown-export sink connection requires config.targetDir')
    }
    const validated = validateExportTargetDir(rawTargetDir, { dshHome, homeDir })
    return { ...rawConfig, targetDir: validated }
  }

  return { ...rawConfig }
}

function buildGreetingPrompt(opts: {
  displayName: string
  language: 'zh' | 'en'
  items: ActivityItem[]
}): string {
  const lines = opts.items.map((item) => {
    const title = item.title.replace(/\s+/g, ' ').trim().slice(0, 120)
    const summary = item.summary.replace(/\s+/g, ' ').trim().slice(0, 160)
    return `- [${item.sourceId}] ${title}${summary && summary !== title ? `: ${summary}` : ''}`
  })

  if (opts.language === 'zh') {
    return [
      `[Dot Greeting] 请以 ${opts.displayName}（温暖、简练的个人总管）的口吻，用中文写 2-4 句开场问候。`,
      lines.length > 0
        ? '自然提及下面 1-3 条最近进展，并询问用户是否要继续推进其中哪一项；不要强行打断或编造细节：'
        : '暂时没有新的历史记录，温暖打招呼并询问今天想推进什么工作即可。',
      ...(lines.length > 0 ? ['', ...lines] : []),
    ].join('\n')
  }

  return [
    `[Dot Greeting] Greet the user warmly in English as ${opts.displayName} in 2-4 concise sentences.`,
    lines.length > 0
      ? 'Mention 1-3 concrete recent threads from below and ask which one they want to move forward without being pushy:'
      : 'There are no recent activity items yet; say hello warmly and ask what they would like to focus on today.',
    ...(lines.length > 0 ? ['', ...lines] : []),
  ].join('\n')
}

function buildPostRotationBridgePrompt(oneLine: string, language: 'zh' | 'en'): string {
  if (language === 'zh') {
    return [
      '[Segment Handoff Bridge] 已切换至新对话段。请用中文写 1-2 句自然、温和的衔接语，承接上一段的摘要并询问是否继续当前方向：',
      `上一对话段摘要：${oneLine}`,
    ].join('\n')
  }
  return [
    '[Segment Handoff Bridge] A fresh Steward segment is now active. Write 1-2 brief, natural sentences bridging from the previous segment summary and ask how to proceed:',
    `Previous segment summary: ${oneLine}`,
  ].join('\n')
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
  readonly sinks: ExtensionRegistry<SinkAdapter>
  readonly templates: ExtensionRegistry<TemplateDefinition>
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
  segments!: SegmentManager
  budget!: BudgetTracker
  pool!: ActivityPool
  recaps!: RecapManager
  watcherStore!: WatcherStore
  sinkDispatcher!: SinkDispatcher
  watcherRunner!: WatcherRunner
  scheduler!: WatcherScheduler
  triggers!: EventTriggerMonitor
  credentials!: CredentialHelper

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
  private flushDeferredPromise: Promise<void> | null = null
  private leaseTransitionChain: Promise<void> = Promise.resolve()
  private leaseTransitionEpoch = 0
  private lastGreetAt: number | undefined
  private activeManualCheckCount = 0
  private legacyRemediationSummary: CompanionLegacyRemediationSummary | undefined
  private activityIngestChain: Promise<void> = Promise.resolve()
  private preferencesWriteChain: Promise<void> = Promise.resolve()
  private readonly seenIngestedActivityKeys = new Set<string>()
  private readonly inFlightWatcherRuns = new Set<Promise<unknown>>()
  private readonly interactiveUsageDedup = {
    objects: new WeakSet<object>(),
    keys: new Set<string>(),
  }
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

    this.m3Domain = await openM3StorageDomain(storageDomain)
    this.m3Store = new M3Store(this.m3Domain)

    this.credentials = new CredentialHelper(() =>
      getOptionalService<DshCredentialsService>(this.ctx, 'credentials'),
    )
    this.pool = new ActivityPool(this.store)
    this.recaps = new RecapManager({ store: this.store, pool: this.pool })
    this.watcherStore = new WatcherStore(this.store, {
      resolveTemplate: (id) => this.templates.get(id),
    })

    this.budget = new BudgetTracker({
      store: this.store,
      onAttention: async (item) => {
        if (this.stopped || !this.lease?.status().isOwner) return
        await this.sinkDispatcher
          .dispatch({
            id: createId('evt'),
            kind: 'attention.opened',
            timestamp: item.createdAt,
            title: item.title,
            summary: item.summary,
            attentionId: item.id,
            metadata: { kind: item.kind },
          })
          .catch(() => {})
      },
    })

    this.adapter = new DshRuntimeAdapter({
      ctx: this.ctx,
      store: this.store,
      isArchivedStewardSession: (sessionId) => {
        if (this.companion?.isArchivedCompanionSession(sessionId)) return true
        const seg = this.segments?.listSegments().find((s) => s.sessionId === sessionId)
        return seg?.status === 'archived'
      },
      getActiveStewardSessionId: () => this.segments?.getActiveSegment()?.sessionId,
      getHandoffContext: (sessionId) => {
        const seg = this.segments?.listSegments().find((s) => s.sessionId === sessionId)
        return {
          segmentSeq: seg?.seq ?? 1,
          activeCards: this.tasks?.listCards({ status: Array.from(ACTIVE_TASK_STATUSES) }) ?? [],
          openAttention: this.tasks?.listAttention('open') ?? [],
        }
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
      isUserActive: () => this.isCompanionOrStewardBusy(),
      getAllowlistRoots: () => this.store.getSettings().allowlistRoots,
      getQuietHours: () => this.store.getSettings().quietHours,
      getTimezone: () => this.store.getSettings().timezone,
      getSentinelEnv: () => this.adapter.getSentinelEnv(),
      getCustomRedactionPatterns: () => this.store.getSettings().redactionPatterns,
      collectConsentedSources: (opts) => this.collectConsentedSources(opts),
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
      onApproveWatcherUpgrade: async (watcherId) => {
        await this.watcherStore.update(watcherId, { mode: 'auto' })
      },
      trackExternalRef: (id, active) => {
        this.adapter.trackExternalRunId(id, active)
      },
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
      onPostRotationBridge: async (seg, oneLine) => {
        if (this.stopped || !this.lease?.status().isOwner) return
        const settings = this.store.getSettings()
        if (!resolveM2Settings(settings).proactive.enabled) return
        if (isInQuietHours(settings.quietHours, settings.timezone, Date.now())) return
        if (this.segments.getActiveSegment()?.id !== seg.id) return
        const prompt = buildPostRotationBridgePrompt(oneLine, settings.language)
        await this.segments.enqueueInput(prompt, { origin: 'system', wake: true }).catch(() => {})
      },
    })

    // Register built-in templates, sources, sinks, and executors
    for (const tpl of BUILTIN_TEMPLATES) {
      this.extensionDisposers.push(this.templates.register(tpl))
    }

    for (const src of createBuiltinSources({
      getSessionQuery: () => getOptionalService<DshSessionQueryLike>(this.ctx, 'sessionQuery'),
      getSessionPersistence: () =>
        getOptionalService<DshSessionPersistenceLike>(this.ctx, 'sessionPersistence'),
      getExcludedSessionIds: () => {
        const excluded = this.adapter.getExcludedExternalRunIds()
        for (const seg of this.segments.listSegments()) {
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

    for (const sink of createBuiltinSinks({
      panel: {
        store: this.store,
        getSettings: () => this.store.getSettings(),
        wakeSteward: (text, opts) => this.wakeStewardIfMounted(text, opts),
        createAttention: (input) => this.createAndDispatchAttention(input),
      },
      markdownExport: {
        dshHome: paths.dshHome,
        homeDir: os.homedir(),
      },
      webhook: {},
    })) {
      this.extensionDisposers.push(this.sinks.register(sink))
    }

    this.sinkDispatcher = new SinkDispatcher({
      store: this.store,
      registry: this.sinks,
      credentials: this.credentials,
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

    this.watcherRunner = new WatcherRunner({
      store: this.store,
      watcherStore: this.watcherStore,
      pool: this.pool,
      sourceRegistry: this.sources,
      budget: this.budget,
      recaps: this.recaps,
      sinkDispatcher: this.sinkDispatcher,
      tasks: this.tasks,
      createAttention: (input) => this.createAndDispatchAttention(input),
      structuredLlm: (opts) => this.adapter.callLlm(opts),
      getDefaultModel: () => {
        const defaultModelSvc = getOptionalService<DshAgentDefaultModelService>(
          this.ctx,
          'agentDefaultModel',
        )
        return defaultModelSvc?.currentSelection?.()
      },
    })

    this.scheduler = new WatcherScheduler({
      listWatchers: () => this.watcherStore.list(),
      saveWatcher: async (w) => {
        if (this.stopped || !this.lease?.status().isOwner) return
        if (!this.watcherStore.get(w.id)) return
        await this.watcherStore.update(w.id, w)
      },
      runWatcher: async (id, trigger) => {
        await this.launchWatcherRun(id, trigger)
      },
      isRunning: (id) => this.watcherRunner.isRunning(id),
      flushDeferred: () => this.flushDeferred(),
      pruneActivity: async () => {
        if (this.stopped || !this.lease?.status().isOwner) return
        const settings = this.store.getSettings()
        await this.pool.pruneExpired(settings.retentionDays.activity, Date.now(), settings.timezone)
      },
      getSettings: () => this.store.getSettings(),
    })

    this.triggers = new EventTriggerMonitor({
      dafeiyuRoot: paths.root,
      getSettings: () => this.store.getSettings(),
      getExcludedExternalIds: () => this.adapter.getExcludedExternalRunIds(),
      getOwnedDshSessionIds: () => new Set(this.segments.listSegments().map((s) => s.sessionId)),
      getCooldownMs: () =>
        (this.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)?.cooldownMinutes ??
          resolveM2Settings(this.store.getSettings()).proactive.cooldownMinutes) * 60_000,
      onTrigger: (evt) => this.handleTriggerEvent(evt),
    })

    // Load existing watchers read-only so passive instances can also serve GET /watchers
    await this.watcherStore.loadAll()

    // Watch DSH session/turn/agent disposal events for worker turn tracking, triggers, budget, & C26 cleanup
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
        if (!this.stopped && this.lease?.status().isOwner && typeof evt.type === 'string') {
          this.triggers.handleDshSessionEvent(session.id, evt.type)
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
          if (!this.stopped && this.lease?.status().isOwner) {
            this.triggers.handleDshSessionEvent(sessionId, 'turn/end')
          }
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
          this.triggers.handleDshSessionEvent(sessionId, 'turn/start')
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
        this.lease?.status().isOwner &&
        this.shouldSyncLegacyStewardWorkspace()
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

  private recordInteractiveUsageIfApplicable(sessionId: string, eventObj: unknown): void {
    if (this.stopped || !this.lease?.status().isOwner) return
    if (!this.segments?.isStewardSession(sessionId)) return

    const billable = extractBillableTokensFromEvent(eventObj)
    if (billable === null || billable <= 0) return

    const origin = this.segments.getTurnOriginForTurnEnd(sessionId)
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

  private launchWatcherRun(
    watcherId: string,
    trigger: TriggerEvent | { kind: 'manual' },
    opts?: { force?: boolean; date?: string; confirmOverwrite?: boolean },
  ): Promise<WatcherEnvelope> {
    const op = this.watcherRunner
      .run(watcherId, {
        trigger,
        force: opts?.force,
        date: opts?.date,
        confirmOverwrite: opts?.confirmOverwrite,
      })
      .finally(() => {
        this.inFlightWatcherRuns.delete(op)
        if (!this.stopped && this.lease?.status().isOwner) {
          void this.scheduler.notifyRunFinished(watcherId).catch(() => {})
        }
      })
    this.inFlightWatcherRuns.add(op)
    return op
  }

  private handleTriggerEvent(evt: TriggerEvent): void {
    if (this.stopped || !this.lease?.status().isOwner) return
    const companionActive = this.isCompanionRuntimeActive()
    if (companionActive) {
      void this.proactivity?.runCycle({ kind: 'event', event: evt }).catch(() => {})
    }
    const m2 = resolveM2Settings(this.store.getSettings())
    for (const watcher of this.watcherStore.list()) {
      if (watcher.mode === 'off') continue
      const isDot =
        watcher.id === SEEDED_WATCHER_IDS.dotCompanion ||
        watcher.templateId === SEEDED_WATCHER_IDS.dotCompanion
      if (isDot && (companionActive || !m2.proactive.enabled)) continue
      const triggers = watcher.triggers ?? ['schedule']
      if (!triggers.includes(evt.kind)) continue
      if (this.watcherRunner.isRunning(watcher.id)) continue
      void this.launchWatcherRun(watcher.id, evt).catch(() => {})
    }
  }

  private async wakeStewardIfMounted(
    text: string,
    opts: { wake: boolean },
  ): Promise<void> {
    if (this.stopped || !this.lease?.status().isOwner) return
    const hasSegmentOrOnboarded =
      Boolean(this.segments.getActiveSegment()) || this.store.getMeta().onboarded
    if (!hasSegmentOrOnboarded) return
    await this.segments.enqueueInput(text, { wake: opts.wake, origin: 'system' }).catch(() => {})
  }

  private async createAndDispatchAttention(input: CreateAttentionInput): Promise<AttentionItem> {
    const nowMs = Date.now()
    const item: AttentionItem = {
      id: createId('att', nowMs),
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      ...(input.relatedId !== undefined ? { relatedId: input.relatedId } : {}),
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      status: 'open',
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      createdAt: new Date(nowMs).toISOString(),
    }
    await this.store.table('attention_items').put(item.id, item)

    if (
      !this.stopped &&
      this.lease?.status().isOwner &&
      input.kind !== 'watcher_actionable'
    ) {
      await this.sinkDispatcher
        .dispatch(
          {
            id: createId('evt', nowMs),
            kind: 'attention.opened',
            timestamp: item.createdAt,
            title: item.title,
            summary: item.summary,
            attentionId: item.id,
            metadata: { kind: item.kind },
          },
          { includePanel: !this.isCompanionRuntimeActive() },
        )
        .catch(() => {})
    }

    return item
  }

  async flushDeferred(): Promise<void> {
    if (this.flushDeferredPromise) {
      return this.flushDeferredPromise
    }
    const op = this.runFlushDeferred().finally(() => {
      if (this.flushDeferredPromise === op) {
        this.flushDeferredPromise = null
      }
    })
    this.flushDeferredPromise = op
    return op
  }

  private async runFlushDeferred(): Promise<void> {
    const epoch = this.leaseTransitionEpoch
    if (this.stopped || !this.lease?.status().isOwner) return

    const hasSegmentOrOnboarded =
      Boolean(this.segments.getActiveSegment()) || this.store.getMeta().onboarded
    if (!hasSegmentOrOnboarded) return

    const pending = this.store
      .table('deferred_notifications')
      .list()
      .filter((item) => !item.deliveredAt && !item.kind.startsWith(COMPANION_DEFERRED_KIND_PREFIX))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

    if (pending.length === 0) return

    const anyWake = pending.some((item) => item.wakeSteward === true)
    const lines = [
      `[Dafeiyu Deferred Summary] ${pending.length} notification(s) queued during quiet hours:`,
    ]
    for (const item of pending.slice(0, MAX_DEFERRED_FLUSH_ITEMS)) {
      const snippet = item.summary.replace(/\s+/g, ' ').trim().slice(0, 140)
      lines.push(
        `- [${item.kind}] ${item.title}${snippet && snippet !== item.title ? `: ${snippet}` : ''}`,
      )
    }
    if (pending.length > MAX_DEFERRED_FLUSH_ITEMS) {
      lines.push(`- ... and ${pending.length - MAX_DEFERRED_FLUSH_ITEMS} more notification(s).`)
    }
    let merged = lines.join('\n')
    if (merged.length > MAX_DEFERRED_FLUSH_CHARS) {
      merged = `${merged.slice(0, MAX_DEFERRED_FLUSH_CHARS - 14)}\n...[truncated]`
    }

    if (!this.isCurrentAcquireEpoch(epoch)) return

    await this.segments.enqueueInput(merged, { origin: 'system', wake: anyWake })

    const deliveredAt = new Date().toISOString()
    for (const item of pending) {
      if (!this.isCurrentAcquireEpoch(epoch)) break
      await this.store
        .table('deferred_notifications')
        .update(item.id, (cur) => (cur.deliveredAt ? cur : { ...cur, deliveredAt }))
        .catch(() => {})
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

  private startCompanionHeartbeatTimer(): void {
    if (
      this.stopped ||
      this.companionHeartbeatTimer ||
      !this.lease?.status().isOwner ||
      this.getCompanionMode() !== 'companion'
    ) {
      return
    }
    if (this.lastCompanionHeartbeatAt === null) {
      this.lastCompanionHeartbeatAt = Date.now()
    }
    this.companionHeartbeatTimer = globalThis.setInterval(() => {
      if (
        this.stopped ||
        !this.lease?.status().isOwner ||
        this.getCompanionMode() !== 'companion'
      ) {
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
    if (
      this.stopped ||
      !this.lease?.status().isOwner ||
      this.getCompanionMode() !== 'companion' ||
      !this.proactivity
    ) {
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
        if (this.stopped || !this.lease?.status().isOwner || this.getCompanionMode() !== 'companion') {
          return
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

      if (this.stopped || !this.lease?.status().isOwner || this.getCompanionMode() !== 'companion') {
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
    this.scheduler?.stop()
    this.triggers?.stop()
    this.catchup?.stopMonitor()
    this.watcherRunner?.abortAll()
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
      this.scheduler?.stop()
      this.triggers?.stop()
      this.catchup?.stopMonitor()
      this.watcherRunner?.abortAll()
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
      if (this.stopped || !this.lease.status().isOwner) return
      await this.memory?.pruneExpiredEpisodic().catch(() => {})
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
    const companionMeta = this.m3Store.getCompanionMeta()
    if (!companionMeta.migratedFromM2At && (await hasLegacyM2State(this.store).catch(() => false))) {
      await runIdempotentM2ToM3Migration({
        m2Store: this.store,
        m3Store: this.m3Store,
        memoryEngine: this.memory,
      }).catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) return
    }
    const latestCompanionMeta = this.m3Store.getCompanionMeta()
    if (latestCompanionMeta.mode === 'companion') {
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
    }
    if (latestCompanionMeta.mode === 'companion' && latestCompanionMeta.activeCompanionSegmentId) {
      await this.companion.ensureActiveSession().catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) return
    } else if (
      companionMeta.mode === 'legacy_m2' ||
      this.store.getMeta().onboarded ||
      this.segments.listSegments().length > 0
    ) {
      await this.segments.recoverOnOwnerStart()
      if (!this.isCurrentAcquireEpoch(epoch)) return
      if (this.store.getMeta().onboarded) {
        const seg = await this.segments.ensureActiveSegment()
        if (!this.isCurrentAcquireEpoch(epoch)) return
        await this.adapter.ensureStewardFrozenPrompt(seg.sessionId)
        if (!this.isCurrentAcquireEpoch(epoch)) return
        await this.adapter.syncStewardWorkspace().catch(() => {})
      } else {
        const active = this.segments.getActiveSegment()
        if (active && this.isCurrentAcquireEpoch(epoch)) {
          await this.adapter.ensureStewardFrozenPrompt(active.sessionId)
          if (!this.isCurrentAcquireEpoch(epoch)) return
          await this.adapter.syncStewardWorkspace().catch(() => {})
        }
      }
    }
    if (!this.isCurrentAcquireEpoch(epoch)) return
    await this.watcherStore.loadAll()
    if (!this.isCurrentAcquireEpoch(epoch)) return
    const settings = this.store.getSettings()
    await this.watcherStore.seedDefaults(settings.timezone)
    if (!this.isCurrentAcquireEpoch(epoch)) return
    await this.watcherStore.syncFromSettings(settings)
    if (!this.isCurrentAcquireEpoch(epoch)) return
    this.scheduler.start()
    await this.triggers.start()
    if (!this.isCurrentAcquireEpoch(epoch)) {
      this.scheduler.stop()
      this.triggers.stop()
      this.stopCompanionHeartbeatTimer()
      this.catchup?.stopMonitor()
      this.watcherRunner.abortAll()
      return
    }
    if (companionMeta.mode === 'companion') {
      this.catchup?.startMonitor()
      this.startCompanionHeartbeatTimer()
      void this.catchup?.checkRestartGapOnBoot().catch(() => {})
    }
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
            incrementUnread: !this.isCompanionOrStewardBusy(),
          })
          .catch(() => {})

        await this.sinkDispatcher
          .dispatch(
            {
              id: createId('evt'),
              kind: evt.kind,
              timestamp: nowIso,
              title: evt.attention?.title ?? evt.card.title,
              summary: text,
              taskCardId: evt.card.id,
              ...(evt.attention?.id ? { attentionId: evt.attention.id } : {}),
              ...(evt.attention?.kind ? { metadata: { kind: evt.attention.kind } } : {}),
            },
            {
              ...(evt.kind === 'task.completed'
                ? { isUserTaskCompletion: evt.run?.origin === 'user' }
                : {}),
              includePanel: false,
            },
          )
          .catch(() => {})
        return
      }
    }

    if (evt.kind === 'followup.due') {
      if (companionActive) {
        if (!this.isCurrentAcquireEpoch(epoch)) return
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
      if (this.segments.isQuietHours()) {
        if (!this.isCurrentAcquireEpoch(epoch)) return
        const notice: DeferredNotification = {
          id: createId('dfn'),
          kind: evt.kind,
          title: evt.card.title,
          summary: text,
          relatedId: evt.card.id,
          wakeSteward: true,
          createdAt: nowIso,
        }
        await this.store.table('deferred_notifications').put(notice.id, notice).catch(() => {})
        return
      }
      if (!this.isCurrentAcquireEpoch(epoch)) return
      await this.wakeStewardIfMounted(text, { wake: true })
      return
    }

    if (evt.kind === 'task.completed') {
      if (!this.isCurrentAcquireEpoch(epoch)) return
      if (companionActive) {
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
      }
      await this.sinkDispatcher
        .dispatch(
          {
            id: createId('evt'),
            kind: 'task.completed',
            timestamp: nowIso,
            title: evt.card.title,
            summary: text,
            taskCardId: evt.card.id,
          },
          {
            isUserTaskCompletion: evt.run?.origin === 'user',
            includePanel: !companionActive,
          },
        )
        .catch(() => {})
      return
    }

    if (evt.kind === 'task.failed') {
      if (!this.isCurrentAcquireEpoch(epoch)) return
      if (companionActive) {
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
      }
      await this.sinkDispatcher
        .dispatch(
          {
            id: createId('evt'),
            kind: 'task.failed',
            timestamp: nowIso,
            title: evt.card.title,
            summary: text,
            taskCardId: evt.card.id,
          },
          { includePanel: !companionActive },
        )
        .catch(() => {})
      return
    }

    if (evt.kind === 'attention.opened') {
      if (!this.isCurrentAcquireEpoch(epoch)) return
      await this.sinkDispatcher
        .dispatch(
          {
            id: createId('evt'),
            kind: 'attention.opened',
            timestamp: nowIso,
            title: evt.attention?.title ?? evt.card.title,
            summary: text,
            taskCardId: evt.card.id,
            ...(evt.attention?.id ? { attentionId: evt.attention.id } : {}),
            ...(evt.attention?.kind ? { metadata: { kind: evt.attention.kind } } : {}),
          },
          { includePanel: !companionActive && evt.attention?.kind !== 'watcher_actionable' },
        )
        .catch(() => {})
    }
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
    const enabledIds = Object.entries(patch.enabledSources ?? {})
      .filter(([, enabled]) => enabled === true)
      .map(([id]) => id)

    const currentSettings = this.store.getSettings()
    const settingsPatch: Partial<SettingsState> = {
      ...patch,
      onboarded: true,
    }

    if (enabledIds.length === 0 && patch.proactive?.enabled === undefined) {
      settingsPatch.proactive = {
        ...(currentSettings.proactive ?? {}),
        ...(patch.proactive ?? {}),
        enabled: false,
      }
    }

    const updated = await this.store.updateSettings(settingsPatch)
    const activeSegment = await this.segments.ensureActiveSegment()
    await this.watcherStore.seedDefaults(updated.timezone)
    await this.watcherStore.syncFromSettings(updated)

    if (enabledIds.length > 0) {
      await this.enableProactive({ sources: enabledIds })
    }

    return {
      state: this.getBootstrapState(),
      activeSegment,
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
    if (!this.stopped && this.lease?.status().isOwner) {
      await this.watcherStore.syncFromSettings(updated)
      await this.triggers.reconfigure()
    }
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

  async enableProactive(opts?: {
    sources?: string[]
    greet?: boolean
  }): Promise<{
    settings: SettingsState
    watcher: WatcherInstance | null
    greeting?: GreetStewardResult
  }> {
    const epoch = this.leaseTransitionEpoch
    this.assertCurrentAcquireEpoch(epoch)

    const targetSources =
      opts?.sources !== undefined
        ? Array.from(new Set(opts.sources))
        : DEFAULT_PROACTIVE_SOURCES.filter((id) => Boolean(this.sources.get(id)))

    if (targetSources.length === 0) {
      throw new Error('At least one valid source must be selected to enable proactive mode')
    }

    for (const sourceId of targetSources) {
      if (!this.sources.get(sourceId)) {
        throw new Error(`Unknown source "${sourceId}"`)
      }
    }

    const currentSettings = this.store.getSettings()
    const nextEnabledSources: Record<string, boolean> = { ...currentSettings.enabledSources }
    for (const sourceId of targetSources) {
      nextEnabledSources[sourceId] = true
    }

    await this.watcherStore.seedDefaults(currentSettings.timezone)
    this.assertCurrentAcquireEpoch(epoch)

    const nextSettings = await this.store.updateSettings({
      enabledSources: nextEnabledSources,
      proactive: {
        ...(currentSettings.proactive ?? {}),
        enabled: true,
      },
    })
    this.assertCurrentAcquireEpoch(epoch)

    let dotWatcher = this.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)
    if (dotWatcher) {
      dotWatcher = await this.watcherStore.update(dotWatcher.id, { mode: 'auto' })
      this.assertCurrentAcquireEpoch(epoch)
    }
    await this.watcherStore.syncFromSettings(nextSettings)
    this.assertCurrentAcquireEpoch(epoch)
    dotWatcher = this.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)
    await this.triggers.reconfigure()
    if (!this.isCurrentAcquireEpoch(epoch)) {
      this.triggers.stop()
      throw new PassiveModeError(this.lease?.status().current?.pid)
    }

    const m2 = resolveM2Settings(nextSettings)
    const activeSeg = this.segments.getActiveSegment()
    let greeting: GreetStewardResult | undefined
    if (
      opts?.greet !== false &&
      m2.proactive.greetOnFirstEnable &&
      activeSeg &&
      (activeSeg.turnCount ?? 0) === 0
    ) {
      greeting = await this.greetSteward({ scan: true, force: true }).catch(() => ({
        status: 'skipped_busy' as const,
      }))
    }

    return {
      settings: nextSettings,
      watcher: dotWatcher ?? null,
      ...(greeting ? { greeting } : {}),
    }
  }

  async greetSteward(opts?: { scan?: boolean; force?: boolean }): Promise<GreetStewardResult> {
    const epoch = this.leaseTransitionEpoch
    if (!this.isCurrentAcquireEpoch(epoch)) {
      return { status: 'no_active_segment' }
    }
    if (this.segments.isBusy()) {
      return { status: 'skipped_busy' }
    }

    const activeSegment = this.segments.getActiveSegment()
    if (!activeSegment) {
      return { status: 'no_active_segment' }
    }

    const liveAgent = this.adapter.getAgent(activeSegment.sessionId)
    if (liveAgent?.status && liveAgent.status !== 'idle' && liveAgent.status !== 'ready') {
      return { status: 'skipped_busy' }
    }

    const settings = this.store.getSettings()
    const nowMs = Date.now()
    const m2 = resolveM2Settings(settings)

    if (!opts?.force) {
      if (isInQuietHours(settings.quietHours, settings.timezone, nowMs)) {
        return { status: 'skipped_quiet_hours' }
      }
      const cooldownMs =
        (this.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)?.cooldownMinutes ??
          m2.proactive.cooldownMinutes) * 60_000
      if (cooldownMs > 0) {
        if (this.lastGreetAt !== undefined && nowMs - this.lastGreetAt < cooldownMs) {
          return { status: 'skipped_busy' }
        }
        if (activeSegment.lastTurnAt) {
          const lastTurnMs = Date.parse(activeSegment.lastTurnAt)
          if (Number.isFinite(lastTurnMs) && nowMs - lastTurnMs < cooldownMs) {
            return { status: 'skipped_busy' }
          }
        }
      }
    }

    if (opts?.scan !== false) {
      await collectSources({
        store: this.store,
        registry: this.sources,
        pool: this.pool,
        scopeKey: 'global',
        writeToPool: true,
      }).catch(() => {})
      if (!this.isCurrentAcquireEpoch(epoch)) {
        return { status: 'no_active_segment' }
      }
      if (this.segments.isBusy()) {
        return { status: 'skipped_busy' }
      }
      if (this.segments.getActiveSegment()?.id !== activeSegment.id) {
        return { status: 'no_active_segment' }
      }
    }

    const today = formatDateInTimezone(nowMs, settings.timezone)
    const yesterday = subtractCalendarDays(today, 1)
    const [yesterdayItems, todayItems] = await Promise.all([
      this.pool.readDate(yesterday),
      this.pool.readDate(today),
    ])
    if (!this.isCurrentAcquireEpoch(epoch)) {
      return { status: 'no_active_segment' }
    }
    if (this.segments.isBusy()) {
      return { status: 'skipped_busy' }
    }
    if (this.segments.getActiveSegment()?.id !== activeSegment.id) {
      return { status: 'no_active_segment' }
    }
    const latestAgent = this.adapter.getAgent(activeSegment.sessionId)
    if (latestAgent?.status && latestAgent.status !== 'idle' && latestAgent.status !== 'ready') {
      return { status: 'skipped_busy' }
    }

    const recentItems = [...yesterdayItems, ...todayItems]
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 10)

    const prompt = buildGreetingPrompt({
      displayName: settings.displayName,
      language: settings.language,
      items: recentItems,
    })

    try {
      await this.segments.enqueueInput(prompt, { origin: 'system', wake: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/busy|queued|in[- ]progress|active turn/i.test(msg)) {
        return { status: 'skipped_busy' }
      }
      throw err
    }

    if (!this.isCurrentAcquireEpoch(epoch) || this.segments.getActiveSegment()?.id !== activeSegment.id) {
      return { status: 'no_active_segment' }
    }

    this.lastGreetAt = Date.now()
    return { status: 'sent' }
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

  listTemplates(): TemplateDefinition[] {
    return this.templates.list()
  }

  listWatchers(): WatcherInstance[] {
    return this.watcherStore.list()
  }

  async getWatcher(
    id: string,
  ): Promise<{ watcher: WatcherInstance; prompt: string; habits: string } | undefined> {
    const watcher = this.watcherStore.get(id)
    if (!watcher) return undefined
    const [prompt, habits] = await Promise.all([
      this.watcherStore.readPrompt(id),
      this.watcherStore.readHabits(id),
    ])
    return { watcher, prompt, habits }
  }

  private isStewardFullAccess(): boolean {
    const active = this.segments.getActiveSegment()
    if (!active) return false
    return this.resolveOwnership(active.sessionId)?.accessMode === 'danger-full-access'
  }

  private async openWatcherUpgradeAttention(watcher: WatcherInstance): Promise<AttentionItem> {
    return this.createAndDispatchAttention({
      kind: 'watcher_auto_upgrade',
      title: `Approve auto mode for watcher "${watcher.name}"`,
      summary: `Watcher "${watcher.name}" requested mode="auto" while Steward is not in danger-full-access mode.`,
      relatedId: watcher.id,
      payload: {
        watcherId: watcher.id,
        requestedMode: 'auto',
      },
    })
  }

  async createWatcher(
    input: CreateWatcherInput,
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }> {
    if (input.mode === 'auto' && !this.isStewardFullAccess()) {
      const watcher = await this.watcherStore.create({ ...input, mode: 'observe' })
      const attention = await this.openWatcherUpgradeAttention(watcher)
      return { watcher, pendingUpgradeAttentionId: attention.id }
    }
    const watcher = await this.watcherStore.create(input)
    return { watcher }
  }

  async updateWatcher(
    id: string,
    patch: UpdateWatcherPatch,
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }> {
    const existing = this.watcherStore.get(id)
    if (!existing) {
      throw new Error(`Watcher "${id}" not found`)
    }

    const { schedule, budget, outputPolicy, ...rest } = patch
    const mergedPatch: Partial<WatcherInstance> & { prompt?: string } = {
      ...rest,
      ...(schedule ? { schedule: { ...existing.schedule, ...schedule } } : {}),
      ...(budget ? { budget: { ...existing.budget, ...budget } } : {}),
      ...(outputPolicy ? { outputPolicy: { ...existing.outputPolicy, ...outputPolicy } } : {}),
    }

    if (mergedPatch.mode === 'auto' && existing.mode !== 'auto' && !this.isStewardFullAccess()) {
      const { mode: _ignored, ...safePatch } = mergedPatch
      const watcher = await this.watcherStore.update(id, safePatch)
      const attention = await this.openWatcherUpgradeAttention(watcher)
      return { watcher, pendingUpgradeAttentionId: attention.id }
    }

    const watcher = await this.watcherStore.update(id, mergedPatch)
    if (patch.cooldownMinutes === 0) {
      this.triggers.notifyWatcherCooldownCleared(id)
    }
    return { watcher }
  }

  async setWatcherMode(
    id: string,
    mode: WatcherInstance['mode'],
    opts: { origin: TurnOrigin; accessMode?: string },
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }> {
    const existing = this.watcherStore.get(id)
    if (!existing) {
      throw new Error(`Watcher "${id}" not found`)
    }
    if (opts.origin === 'system' && mode === 'auto') {
      throw new Error('System-initiated turns cannot set a watcher to auto mode')
    }
    if (mode === 'auto' && existing.mode !== 'auto' && opts.accessMode !== 'danger-full-access') {
      const attention = await this.openWatcherUpgradeAttention(existing)
      return { watcher: existing, pendingUpgradeAttentionId: attention.id }
    }
    const watcher = await this.watcherStore.update(id, { mode })
    return { watcher }
  }

  async deleteWatcher(id: string): Promise<{ ok: true }> {
    const existing = this.watcherStore.get(id)
    if (!existing) {
      throw new Error(`Watcher "${id}" not found`)
    }
    await this.watcherStore.delete(id)
    return { ok: true }
  }

  async runWatcher(
    id: string,
    opts?: { force?: boolean; date?: string; confirmOverwrite?: boolean },
  ): Promise<{ envelope: WatcherEnvelope }> {
    const envelope = await this.launchWatcherRun(id, { kind: 'manual' }, opts)
    return { envelope }
  }

  async listWatcherRuns(id: string, limit = 20): Promise<WatcherRunRecord[]> {
    if (!this.watcherStore.get(id)) {
      throw new Error(`Watcher "${id}" not found`)
    }
    return this.watcherStore.listRuns(id, limit)
  }

  listRecaps(): DailyRecap[] {
    return this.recaps.list()
  }

  async readRecap(
    date: string,
  ): Promise<{ recap: DailyRecap | null; markdown: string; canRegenerate: boolean }> {
    this.store.paths.recapFile(date)
    return this.recaps.read(date)
  }

  async saveRecapEdit(
    date: string,
    markdown: string,
  ): Promise<{ recap: DailyRecap; diffPath: string }> {
    this.store.paths.recapFile(date)
    return this.recaps.saveEdit(date, markdown)
  }

  async regenerateRecap(
    date: string,
    opts?: { confirmOverwrite?: boolean },
  ): Promise<{ envelope: WatcherEnvelope; recap: DailyRecap | null; markdown: string }> {
    this.store.paths.recapFile(date)
    if (!this.watcherStore.get(SEEDED_WATCHER_IDS.dailyRecap)) {
      throw new Error(`Watcher "${SEEDED_WATCHER_IDS.dailyRecap}" not found`)
    }
    const envelope = await this.launchWatcherRun(
      SEEDED_WATCHER_IDS.dailyRecap,
      { kind: 'manual' },
      {
        force: true,
        date,
        confirmOverwrite: opts?.confirmOverwrite,
      },
    )
    const { recap, markdown } = await this.recaps.read(date)
    return { envelope, recap, markdown }
  }

  async exportRecap(
    date: string,
    connectionId?: string,
  ): Promise<{ ok: true; connectionId: string; date: string }> {
    this.store.paths.recapFile(date)
    const { recap, markdown } = await this.recaps.read(date)
    if (!recap && !markdown) {
      throw new Error(`Recap for "${date}" not found`)
    }

    const conn = connectionId
      ? this.store.table('sink_connections').get(connectionId)
      : this.store
          .table('sink_connections')
          .list()
          .sort((a, b) => a.id.localeCompare(b.id))
          .find((c) => c.sinkId === 'markdown-export' && c.enabled !== false)

    if (!conn) {
      throw new Error(
        connectionId
          ? `SinkConnection "${connectionId}" not found`
          : 'Enabled markdown-export sink connection not found',
      )
    }
    if (conn.sinkId !== 'markdown-export') {
      throw new Error(
        `SinkConnection "${conn.id}" has sinkId "${conn.sinkId}", expected "markdown-export"`,
      )
    }

    const adapter = this.sinks.get('markdown-export')
    if (!adapter) {
      throw new Error('markdown-export sink adapter not found')
    }

    await adapter.deliver(
      {
        id: createId('evt'),
        kind: 'recap.written',
        timestamp: new Date().toISOString(),
        title: `Daily Recap (${date})`,
        summary: `Exported daily recap for ${date}`,
        markdown,
        recapDate: date,
        ...(recap?.filePath ? { filePath: recap.filePath } : {}),
      },
      { config: conn.config },
    )

    return { ok: true, connectionId: conn.id, date }
  }

  listSinks(): Array<{ id: string; label: string }> {
    return this.sinks.list().map((s) => ({ id: s.id, label: s.label }))
  }

  async listSinkConnections(): Promise<SinkConnectionView[]> {
    const conns = this.store
      .table('sink_connections')
      .list()
      .sort((a, b) => a.id.localeCompare(b.id))
    return Promise.all(
      conns.map(async (conn) => {
        const credentialConfigured = conn.credentialRef
          ? await this.credentials.isConfigured(conn.credentialRef).catch(() => false)
          : false
        return { ...conn, credentialConfigured }
      }),
    )
  }

  private async setCredentialSafely(ref: string, secret: string): Promise<void> {
    try {
      await this.credentials.set(ref, secret)
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err)
      const scrubbedMsg = scrubSecret(rawMsg, secret)
      if (err instanceof Error) {
        const scrubbedErr = new Error(scrubbedMsg)
        scrubbedErr.name = err.name
        const rec = err as unknown as Record<string, unknown>
        const outRec = scrubbedErr as unknown as Record<string, unknown>
        if (rec.code !== undefined) outRec.code = rec.code
        if (rec.status !== undefined) outRec.status = rec.status
        throw scrubbedErr
      }
      throw new Error(scrubbedMsg)
    }
  }

  async createSinkConnection(input: {
    id?: string
    sinkId: string
    label: string
    config: Record<string, unknown>
    enabled?: boolean
    secret?: string
  }): Promise<SinkConnectionView> {
    if (!this.sinks.get(input.sinkId)) {
      throw new Error(`Unknown sink "${input.sinkId}"`)
    }

    const validatedConfig = validateSinkConnectionConfig(
      input.sinkId,
      input.config,
      this.store.paths.dshHome,
      os.homedir(),
    )

    const id = input.id?.trim() || createId('snk')
    if (
      id === '.' ||
      id === '..' ||
      id.includes('/') ||
      id.includes('\\') ||
      id.includes('..') ||
      id.includes('\0')
    ) {
      throw new Error(`Invalid sink connection id "${id}"`)
    }
    if (this.store.table('sink_connections').get(id)) {
      throw new Error(`SinkConnection "${id}" already exists`)
    }

    let credentialRef: string | undefined
    if (typeof input.secret === 'string' && input.secret.length > 0) {
      if (input.sinkId === 'webhook' && /[\r\n\0]/.test(input.secret)) {
        throw new Error('Webhook credential contains invalid header characters')
      }
      const ref = toSinkCredentialRef(id)
      await this.setCredentialSafely(ref, input.secret)
      credentialRef = ref
    }

    const conn: SinkConnection = {
      id,
      sinkId: input.sinkId,
      label: input.label,
      config: validatedConfig,
      enabled: input.enabled ?? true,
      ...(credentialRef ? { credentialRef } : {}),
    }

    try {
      await this.store.table('sink_connections').put(id, conn)
    } catch (err) {
      if (credentialRef) {
        await this.credentials.unset(credentialRef).catch(() => {})
      }
      throw err
    }

    return {
      ...conn,
      credentialConfigured: Boolean(credentialRef),
    }
  }

  async updateSinkConnection(
    id: string,
    patch: {
      label?: string
      config?: Record<string, unknown>
      enabled?: boolean
      secret?: string | null
    },
  ): Promise<SinkConnectionView> {
    const existing = this.store.table('sink_connections').get(id)
    if (!existing) {
      throw new Error(`SinkConnection "${id}" not found`)
    }

    const nextConfig =
      patch.config !== undefined
        ? validateSinkConnectionConfig(
            existing.sinkId,
            patch.config,
            this.store.paths.dshHome,
            os.homedir(),
          )
        : existing.config

    const isUpdatingSecret = typeof patch.secret === 'string' && patch.secret.length > 0
    const isClearingSecret = patch.secret === null || patch.secret === ''

    if (isUpdatingSecret && existing.sinkId === 'webhook' && /[\r\n\0]/.test(patch.secret!)) {
      throw new Error('Webhook credential contains invalid header characters')
    }

    const prevSecret =
      (isUpdatingSecret || isClearingSecret) && existing.credentialRef
        ? await this.credentials.resolve(existing.credentialRef).catch(() => undefined)
        : undefined

    let nextCredentialRef = existing.credentialRef
    let wroteNewSecretRef: string | undefined
    if (isUpdatingSecret) {
      const ref = existing.credentialRef ?? toSinkCredentialRef(id)
      await this.setCredentialSafely(ref, patch.secret!)
      nextCredentialRef = ref
      wroteNewSecretRef = ref
    } else if (isClearingSecret) {
      if (existing.credentialRef) {
        await this.credentials.unset(existing.credentialRef).catch(() => {})
      }
      nextCredentialRef = undefined
    }

    const updated: SinkConnection = {
      id: existing.id,
      sinkId: existing.sinkId,
      label: patch.label ?? existing.label,
      config: nextConfig,
      enabled: patch.enabled ?? existing.enabled ?? true,
      ...(nextCredentialRef ? { credentialRef: nextCredentialRef } : {}),
    }

    try {
      await this.store.table('sink_connections').put(id, updated)
    } catch (err) {
      if (isUpdatingSecret || isClearingSecret) {
        if (prevSecret !== undefined && existing.credentialRef) {
          await this.credentials.set(existing.credentialRef, prevSecret).catch(() => {})
        } else if (wroteNewSecretRef) {
          await this.credentials.unset(wroteNewSecretRef).catch(() => {})
        }
      }
      throw err
    }

    const credentialConfigured = nextCredentialRef
      ? await this.credentials.isConfigured(nextCredentialRef).catch(() => false)
      : false

    return {
      ...updated,
      credentialConfigured,
    }
  }

  async deleteSinkConnection(id: string): Promise<{ ok: true }> {
    const existing = this.store.table('sink_connections').get(id)
    if (!existing) {
      throw new Error(`SinkConnection "${id}" not found`)
    }
    if (existing.credentialRef) {
      await this.credentials.unset(existing.credentialRef).catch(() => {})
    }
    await this.store.table('sink_connections').delete(id)
    return { ok: true }
  }

  getBudget(): {
    today: DailyBudget
    caps: {
      autonomousDailyTokenCap: number
      watcherDailyTokenCap: number
      autonomousMissingUsageRunCap: number
    }
  } {
    const settings = this.store.getSettings()
    return {
      today: this.budget.getToday(settings.timezone),
      caps: {
        autonomousDailyTokenCap: settings.autonomousDailyTokenCap,
        watcherDailyTokenCap: settings.watcherDailyTokenCap,
        autonomousMissingUsageRunCap: settings.autonomousMissingUsageRunCap,
      },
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
    return this.m3Store?.getCompanionMeta().mode ?? 'companion'
  }

  private isCompanionRuntimeActive(): boolean {
    return this.getCompanionMode() === 'companion' && Boolean(this.companion?.getActiveSegment())
  }

  private shouldSyncLegacyStewardWorkspace(): boolean {
    if (this.getCompanionMode() === 'legacy_m2') return true
    return (
      !this.m3Store?.getCompanionMeta().activeCompanionSegmentId &&
      Boolean(this.segments?.listSegments().length)
    )
  }

  private isCompanionOrStewardBusy(): boolean {
    if (this.segments?.isBusy()) return true
    const activeSeg = this.companion?.getActiveSegment()
    if (!activeSeg) return false
    const liveAgent = this.adapter.getAgent(activeSeg.sessionId)
    return Boolean(liveAgent?.status && liveAgent.status !== 'idle' && liveAgent.status !== 'ready')
  }

  private async callProactiveThink(contextText: string, signal: AbortSignal): Promise<ThinkOutput> {
    const settings = this.store.getSettings()
    const contactLevel: ProactiveContactLevel = this.m3Store.getCompanionMeta().proactiveContactLevel
    const contactGuidance: Record<ProactiveContactLevel, string> = {
      quiet: 'Contact level: quiet. 除非确有重要异常、阻塞或到期承诺，否则保持静默。',
      balanced: 'Contact level: balanced. 有明确进展、反复问题或值得推进的下一步时简短提醒。',
      active: 'Contact level: active. 遇到有价值的进展线索、待收尾事项或可优化点可主动轻声同步。',
    }
    const model =
      (settings.models as { proactive?: ModelRef }).proactive ?? this.getCompanionDefaultModel()
    const res = await this.adapter.callLlm({
      system: [
        'You are the silent proactive triage engine for Dafeiyu. Reply with strict JSON only: {"decision":"silent"|"verify_readonly"|"notify"|"memory_update_only","summary"?:string,"text"?:string,"urgency"?:"low"|"normal"|"high","targetWorkspace"?:string,"fileGlobs"?:string[],"memoryNote"?:{"title":string,"summary":string}}.',
        contactGuidance[contactLevel],
      ].join(' '),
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

  async setCompanionMode(mode: CompanionMode): Promise<CompanionPublicState> {
    await this.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      mode,
    }))
    if (mode === 'legacy_m2') {
      this.catchup?.stopMonitor()
      this.stopCompanionHeartbeatTimer()
      if (!this.stopped && this.lease?.status().isOwner) {
        await this.adapter.syncStewardWorkspace().catch(() => {})
      }
    } else if (!this.stopped && this.lease?.status().isOwner) {
      this.catchup?.startMonitor()
      this.startCompanionHeartbeatTimer()
    }
    return this.companion.getPublicState()
  }

  async updateLegacyWorkspaceState(patch: {
    hidden?: boolean
    archived?: boolean
  }): Promise<{ workspaceId: string | null; hidden: boolean; archived: boolean }> {
    const updated = await this.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      ...(patch.hidden !== undefined ? { legacyWorkspaceHidden: patch.hidden } : {}),
      ...(patch.archived !== undefined ? { legacyWorkspaceArchived: patch.archived } : {}),
    }))
    const detected = await this.companion.detectLegacyWorkspace().catch(() => null)
    const workspaceId = detected?.workspaceId ?? updated.legacyWorkspaceId ?? null
    if (patch.archived === true && workspaceId) {
      await this.adapter.tryRemoveWorkspaceFromRegistry(workspaceId).catch(() => {})
    }
    return {
      workspaceId,
      hidden: updated.legacyWorkspaceHidden,
      archived: updated.legacyWorkspaceArchived,
    }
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
    this.scheduler?.stop()
    this.triggers?.stop()
    this.catchup?.stopMonitor()
    this.watcherRunner?.abortAll()
    this.sentinel.cancelAllPending()
    this.adapter?.abortInFlightHandoffs('Dafeiyu service stopped')

    const inFlightOps: Promise<unknown>[] = [
      this.leaseTransitionChain,
      ...Array.from(this.inFlightWatcherRuns),
    ]
    if (this.ownerReconcilePromise) inFlightOps.push(this.ownerReconcilePromise)
    if (this.maintenanceInFlight) inFlightOps.push(this.maintenanceInFlight)
    if (this.flushDeferredPromise) inFlightOps.push(this.flushDeferredPromise)
    if (inFlightOps.length > 0) {
      await Promise.allSettled(inFlightOps)
    }

    this.segments?.dispose()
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
