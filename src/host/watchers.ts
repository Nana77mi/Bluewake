import { DEFAULTS, M2_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import {
  resolveM2Settings,
  watcherEnvelopeSchema,
  watcherLlmOutputSchema,
  type ActivityItem,
  type AttentionItem,
  type ModelRef,
  type SinkEvent,
  type SourceAdapter,
  type TaskRunUsage,
  type WatcherEnvelope,
  type WatcherInstance,
  type WatcherLlmOutput,
} from '../shared/schemas.js'
import { ActivityPool, collectSources } from './activity-pool.js'
import { BudgetTracker, formatDateInTimezone } from './budget.js'
import { RecapConflictError, RecapManager } from './recaps.js'
import { compileRedactor } from './redaction.js'
import type { ExtensionRegistry } from './registry.js'
import type { TriggerEvent } from './scheduler.js'
import type { SinkDispatcher } from './sinks/dispatcher.js'
import type { CreateAttentionInput } from './sinks/panel.js'
import type { DafeiyuStore } from './storage.js'
import type { TaskManager } from './tasks.js'
import { SEEDED_WATCHER_IDS } from './templates.js'
import type { WatcherStore } from './watcher-store.js'

export type StructuredLlmRunner = (opts: {
  system: string
  prompt: string
  model?: ModelRef
  fallbacks: ModelRef[]
  signal: AbortSignal
}) => Promise<{ text: string; usage: TaskRunUsage | null; modelUsed?: ModelRef }>

export interface WatcherTaskManagerLike {
  createCard: TaskManager['createCard']
  createAttention?: (input: CreateAttentionInput) => Promise<AttentionItem>
}

export interface WatcherRunnerDeps {
  store: DafeiyuStore
  watcherStore: WatcherStore
  pool: ActivityPool
  sourceRegistry: ExtensionRegistry<SourceAdapter>
  budget: BudgetTracker
  recaps: RecapManager
  sinkDispatcher: SinkDispatcher
  tasks: WatcherTaskManagerLike
  structuredLlm: StructuredLlmRunner
  createAttention?: (input: CreateAttentionInput) => Promise<AttentionItem>
  getDefaultModel?: () => ModelRef | undefined
  concurrency?: number
  now?: () => number
}

export interface RunWatcherOptions {
  trigger: TriggerEvent | { kind: 'manual' }
  force?: boolean
  date?: string
  confirmOverwrite?: boolean
}

export class WatcherAlreadyRunningError extends Error {
  readonly code = 'watcher_already_running'
  readonly watcherId: string

  constructor(watcherId: string) {
    super(`Watcher "${watcherId}" is already running`)
    this.name = 'WatcherAlreadyRunningError'
    this.watcherId = watcherId
  }
}

const TERMINAL_CARD_STATUSES = new Set(['done', 'failed', 'cancelled'])
const MAX_PROMPT_ITEMS = 80
const MAX_ITEM_EXCERPT_CHARS = 400

const EXPECTED_JSON_SHAPE = `{
  "status": "noop" | "digest" | "actionable",
  "headline": "optional string",
  "markdown": "optional markdown string",
  "candidateCards": [
    {
      "title": "string",
      "description": "string",
      "priority": "low" | "normal" | "high",
      "sourceRef": "optional string",
      "suggestedEngine": "dsh" | "codex" | "agy",
      "tags": ["optional string"]
    }
  ]
}`

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Watcher run aborted')
  err.name = 'AbortError'
  return err
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  if (err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError') {
    return true
  }
  return false
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // Suppress late rejections if the signal aborts before the underlying promise settles
  promise.catch(() => {})
  if (signal.aborted) {
    throw createAbortError(signal.reason)
  }
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      onAbort = () => {
        reject(createAbortError(signal.reason))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(resolve, reject)
    })
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function subtractCalendarDays(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(year!, month! - 1, day! - Math.max(0, Math.floor(days))))
  const yy = String(dt.getUTCFullYear()).padStart(4, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function modelKey(m: ModelRef): string {
  return `${m.provider}::${m.model}::${m.reasoningEffort ?? ''}`
}

function resolveCandidateModels(
  watcher: WatcherInstance,
  runner: WatcherRunnerDeps,
): Array<ModelRef | undefined> {
  const settings = runner.store.getSettings()
  const primary =
    watcher.model ??
    settings.models.handoff ??
    settings.models.primary ??
    runner.getDefaultModel?.()

  const seen = new Set<string>()
  const chain: Array<ModelRef | undefined> = []

  if (primary) {
    seen.add(modelKey(primary))
    chain.push(primary)
  }

  for (const fb of settings.models.fallbacks) {
    const key = modelKey(fb)
    if (!seen.has(key)) {
      seen.add(key)
      chain.push(fb)
    }
  }

  if (chain.length === 0) {
    chain.push(undefined)
  }
  return chain
}

function extractErrorFields(err: unknown): { status?: number; code: string; message: string } {
  if (!err || typeof err !== 'object') {
    return { code: '', message: String(err) }
  }
  const obj = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown }
  let status: number | undefined
  if (typeof obj.status === 'number') status = obj.status
  else if (typeof obj.statusCode === 'number') status = obj.statusCode
  else if (typeof obj.status === 'string' && /^\d{3}$/.test(obj.status)) status = Number(obj.status)

  const code = typeof obj.code === 'string' ? obj.code.toLowerCase() : ''
  const message = typeof obj.message === 'string' ? obj.message : String(err)
  return { status, code, message }
}

const AUTH_MESSAGE_RE =
  /\b(401|403|unauthorized|invalid[_\s-]?api[_\s-]?key|authentication failed|invalid credentials|forbidden)\b/i
const QUOTA_MESSAGE_RE =
  /\b(insufficient[_\s-]?quota|quota[_\s-]?exceeded|exceeded your current quota|billing[_\s-]?(?:hard[_\s-]?)?limit|out of credits)\b/i
const RETRYABLE_MESSAGE_RE =
  /\b(429|5\d\d|rate\s*limit|too many requests|timed?\s*out|timeout|quota|overloaded|service unavailable|bad gateway|gateway timeout|finish[._\s-]?reason)\b/i

const AUTH_CODES = new Set([
  'invalid_api_key',
  'unauthorized',
  'authentication_error',
  'permission_denied',
  'auth_error',
])

const QUOTA_CODES = new Set([
  'insufficient_quota',
  'quota_exceeded',
  'billing_hard_limit_reached',
])

const RETRYABLE_CODES = new Set([
  'etimedout',
  'econnreset',
  'econnrefused',
  'eai_again',
  'rate_limit_exceeded',
  'timeout',
  'server_error',
  'overloaded',
])

function isAuthError(err: unknown): boolean {
  const { status, code, message } = extractErrorFields(err)
  if (status === 401 || status === 403) return true
  if (AUTH_CODES.has(code)) return true
  return AUTH_MESSAGE_RE.test(message)
}

function isQuotaError(err: unknown): boolean {
  const { code, message } = extractErrorFields(err)
  if (QUOTA_CODES.has(code)) return true
  return QUOTA_MESSAGE_RE.test(message)
}

function isRetryableFallbackError(err: unknown): boolean {
  if (isAuthError(err)) return false
  const { status, code, message } = extractErrorFields(err)
  if (status === 429 || (status !== undefined && status >= 500 && status <= 599)) return true
  if (RETRYABLE_CODES.has(code)) return true
  if (isQuotaError(err)) return true
  return RETRYABLE_MESSAGE_RE.test(message)
}

function mergeUsage(a: TaskRunUsage | null, b: TaskRunUsage | null): TaskRunUsage | null {
  if (!a) return b
  if (!b) return a
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    billableEquivalentTokens: a.billableEquivalentTokens + b.billableEquivalentTokens,
    ...(a.estimatedCostUsd !== undefined || b.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: (a.estimatedCostUsd ?? 0) + (b.estimatedCostUsd ?? 0) }
      : {}),
  }
}

/** Strip optional markdown fences and surrounding prose before validating `watcherLlmOutputSchema`. */
export function parseWatcherLlmOutput(rawText: string): WatcherLlmOutput {
  let trimmed = rawText.trim()
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenceMatch) {
    trimmed = fenceMatch[1]!.trim()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const firstBrace = trimmed.indexOf('{')
    const lastBrace = trimmed.lastIndexOf('}')
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))
    } else {
      throw new Error('Response does not contain valid JSON')
    }
  }

  return watcherLlmOutputSchema.parse(parsed)
}

function buildSystemPrompt(opts: {
  watcher: WatcherInstance
  watcherPrompt: string
  watcherHabits: string
  language: 'zh' | 'en'
  memory: { user: string; memory: string; habits: string }
}): string {
  const parts = [
    'You are executing an isolated, strictly tool-less 1A watcher turn.',
    'Do NOT attempt to call tools or emit tool syntax. Produce ONLY a single valid JSON object matching watcherLlmOutputSchema.',
    `Preferred user language: ${opts.language}.`,
    `Watcher Name: ${opts.watcher.name} (${opts.watcher.id})`,
  ]
  if (opts.watcherPrompt.trim()) {
    parts.push(`--- WATCHER PROMPT ---\n${opts.watcherPrompt.trim()}`)
  }
  if (opts.watcherHabits.trim()) {
    parts.push(`--- WATCHER HABITS ---\n${opts.watcherHabits.trim()}`)
  }
  if (opts.memory.user.trim()) {
    parts.push(`--- USER PROFILE ---\n${opts.memory.user.trim()}`)
  }
  if (opts.memory.memory.trim()) {
    parts.push(`--- LONG-TERM MEMORY ---\n${opts.memory.memory.trim()}`)
  }
  if (opts.memory.habits.trim()) {
    parts.push(`--- GLOBAL HABITS ---\n${opts.memory.habits.trim()}`)
  }
  return parts.join('\n\n')
}

function buildUserPrompt(opts: {
  watcher: WatcherInstance
  trigger: TriggerEvent | { kind: 'manual' }
  targetDate: string
  items: ActivityItem[]
}): string {
  const omitted = Math.max(0, opts.items.length - MAX_PROMPT_ITEMS)
  const slice = omitted > 0 ? opts.items.slice(-MAX_PROMPT_ITEMS) : opts.items
  const bounded = slice.map((item) => ({
    sourceId: item.sourceId,
    sourceRef: item.sourceRef,
    timestamp: item.timestamp,
    title: item.title,
    summary: item.summary,
    ...(item.rawExcerpt ? { rawExcerpt: item.rawExcerpt.slice(0, MAX_ITEM_EXCERPT_CHARS) } : {}),
    ...(item.urlOrPath ? { urlOrPath: item.urlOrPath } : {}),
    ...(item.project ? { project: item.project } : {}),
    ...(item.kind ? { kind: item.kind } : {}),
  }))

  const lines = [
    `Watcher ID: ${opts.watcher.id}`,
    `Trigger: ${JSON.stringify(opts.trigger)}`,
    `Target Date: ${opts.targetDate}`,
    `Activity Items (${opts.items.length} total, showing ${bounded.length}):`,
  ]
  if (omitted > 0) {
    lines.push(`Note: ${omitted} earlier item(s) omitted; showing the ${bounded.length} most recent items.`)
  }
  lines.push(JSON.stringify(bounded, null, 2))

  return lines.join('\n\n')
}

function buildSchemaRepairPrompt(
  originalPrompt: string,
  invalidOutput: string,
  parseError: string,
): string {
  return [
    'Your previous response was NOT valid JSON matching the required schema.',
    `Validation/Parse Error: ${parseError}`,
    `Previous Invalid Output:\n${invalidOutput.slice(0, 600)}`,
    `Required JSON Schema Shape:\n${EXPECTED_JSON_SHAPE}`,
    'Return ONLY the corrected raw JSON object with no markdown prose or extra text.',
    `Original Request Context:\n${originalPrompt}`,
  ].join('\n\n')
}

function countBySource(items: readonly ActivityItem[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) {
    counts[item.sourceId] = (counts[item.sourceId] ?? 0) + 1
  }
  return counts
}

/** Strict tool-less `1A` watcher executor with `2A` observe/auto policy, 2-slot pool, fallback chain, and circuit breaker. */
export class WatcherRunner {
  private readonly concurrency: number
  private readonly now: () => number

  private epoch = 0
  private activeCount = 0
  private readonly activeRunByWatcher = new Map<string, string>()
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly waitQueue: Array<{
    epoch: number
    resolve: () => void
    reject: (err: Error) => void
  }> = []

  constructor(private readonly deps: WatcherRunnerDeps) {
    this.concurrency = Math.max(1, deps.concurrency ?? DEFAULTS.watcherConcurrency)
    this.now = deps.now ?? Date.now
  }

  isRunning(watcherId: string): boolean {
    return this.activeRunByWatcher.has(watcherId)
  }

  /** Abort all in-flight and queued watcher runs (e.g. on lease demotion or shutdown). */
  abortAll(): void {
    this.epoch += 1
    const abortErr = createAbortError('WatcherRunner aborted')

    while (this.waitQueue.length > 0) {
      const waiter = this.waitQueue.shift()!
      waiter.reject(abortErr)
    }

    // Snapshot controllers and let each run's finally release its own slot and map entries
    const controllers = Array.from(this.activeControllers.values())
    for (const controller of controllers) {
      controller.abort(abortErr)
    }
  }

  private async acquireSlot(runEpoch: number): Promise<void> {
    if (runEpoch !== this.epoch) {
      throw createAbortError('WatcherRunner aborted')
    }

    if (this.activeCount < this.concurrency) {
      this.activeCount += 1
      return
    }

    await new Promise<void>((resolve, reject) => {
      this.waitQueue.push({ epoch: runEpoch, resolve, reject })
    })
  }

  private releaseSlot(
    watcherId: string,
    runId: string,
    controller: AbortController,
    slotAcquired: boolean,
  ): void {
    if (this.activeControllers.get(runId) === controller) {
      this.activeControllers.delete(runId)
    }
    if (this.activeRunByWatcher.get(watcherId) === runId) {
      this.activeRunByWatcher.delete(watcherId)
    }

    if (!slotAcquired) return

    while (this.waitQueue.length > 0) {
      const next = this.waitQueue.shift()!
      if (next.epoch !== this.epoch) {
        next.reject(createAbortError('WatcherRunner aborted'))
        continue
      }
      // Direct slot handoff: keep activeCount unchanged
      next.resolve()
      return
    }

    this.activeCount = Math.max(0, this.activeCount - 1)
  }

  private async emitAttention(input: CreateAttentionInput, nowMs: number): Promise<AttentionItem> {
    if (this.deps.tasks.createAttention) {
      return this.deps.tasks.createAttention(input)
    }
    if (this.deps.createAttention) {
      return this.deps.createAttention(input)
    }
    const item: AttentionItem = {
      id: createId('att', nowMs),
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      relatedId: input.relatedId,
      payload: input.payload,
      status: 'open',
      expiresAt: input.expiresAt,
      createdAt: new Date(nowMs).toISOString(),
    }
    await this.deps.store.table('attention_items').put(item.id, item)
    return item
  }

  private filterDeduplicatedCards(
    cards: NonNullable<WatcherLlmOutput['candidateCards']>,
  ): NonNullable<WatcherLlmOutput['candidateCards']> {
    const existingCards = this.deps.store.table('task_cards').list()
    const activeSourceRefs = new Set<string>()
    for (const c of existingCards) {
      if (c.sourceRef && !TERMINAL_CARD_STATUSES.has(c.status)) {
        activeSourceRefs.add(c.sourceRef)
      }
    }

    const batchRefs = new Set<string>()
    const kept: NonNullable<WatcherLlmOutput['candidateCards']> = []
    for (const card of cards) {
      if (card.sourceRef) {
        if (this.deps.store.table('dismissed_refs').get(card.sourceRef)) {
          continue
        }
        if (activeSourceRefs.has(card.sourceRef) || batchRefs.has(card.sourceRef)) {
          continue
        }
        batchRefs.add(card.sourceRef)
      }
      kept.push(card)
    }
    return kept
  }

  async run(watcherId: string, opts: RunWatcherOptions): Promise<WatcherEnvelope> {
    if (this.activeRunByWatcher.has(watcherId)) {
      throw new WatcherAlreadyRunningError(watcherId)
    }
    if (!this.deps.watcherStore.get(watcherId)) {
      throw new Error(`Watcher "${watcherId}" not found`)
    }

    const runEpoch = this.epoch
    const runId = createId('wrun', this.now())
    const controller = new AbortController()
    this.activeRunByWatcher.set(watcherId, runId)

    let slotAcquired = false
    let wallTimer: ReturnType<typeof globalThis.setTimeout> | undefined

    try {
      await this.acquireSlot(runEpoch)
      slotAcquired = true

      if (runEpoch !== this.epoch) {
        throw createAbortError('WatcherRunner aborted')
      }

      const freshWatcher = this.deps.watcherStore.get(watcherId)
      if (!freshWatcher) {
        throw new Error(`Watcher "${watcherId}" not found`)
      }

      this.activeControllers.set(runId, controller)

      const maxWallMs = freshWatcher.budget.maxWallMsPerRun ?? M2_DEFAULTS.watcherMaxWallMs
      wallTimer = globalThis.setTimeout(() => {
        controller.abort(new Error(`Watcher "${watcherId}" exceeded maxWallMs (${maxWallMs}ms)`))
      }, maxWallMs)
      wallTimer.unref?.()

      return await this.executeRun(freshWatcher, runId, runEpoch, controller.signal, opts)
    } finally {
      if (wallTimer !== undefined) {
        globalThis.clearTimeout(wallTimer)
      }
      this.releaseSlot(watcherId, runId, controller, slotAcquired)
    }
  }

  private async executeRun(
    watcher: WatcherInstance,
    runId: string,
    runEpoch: number,
    signal: AbortSignal,
    opts: RunWatcherOptions,
  ): Promise<WatcherEnvelope> {
    const assertActive = (): void => {
      if (signal.aborted || runEpoch !== this.epoch) {
        throw createAbortError(signal.reason)
      }
    }

    assertActive()

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const settings = this.deps.store.getSettings()
    const today = formatDateInTimezone(nowMs, settings.timezone)
    const isManual = opts.trigger.kind === 'manual'
    const isAutoTrigger = !isManual
    const isDotCompanion =
      watcher.id === SEEDED_WATCHER_IDS.dotCompanion ||
      watcher.templateId === SEEDED_WATCHER_IDS.dotCompanion

    if (watcher.mode === 'off' && isAutoTrigger) {
      return watcherEnvelopeSchema.parse({
        runId,
        watcherId: watcher.id,
        status: 'noop',
        summary: 'Watcher is off',
      })
    }

    const effectiveMode: 'observe' | 'auto' = watcher.mode === 'auto' ? 'auto' : 'observe'

    if (isAutoTrigger) {
      const budgetCheck = this.deps.budget.canRunAutomatic(watcher)
      if (!budgetCheck.allowed) {
        assertActive()
        const envelope = watcherEnvelopeSchema.parse({
          runId,
          watcherId: watcher.id,
          status: 'budget_tripped',
          summary: `Skipped due to ${budgetCheck.reason ?? 'budget_cap'}`,
        })
        assertActive()
        await this.deps.watcherStore.writeRun(watcher.id, today, {
          ...envelope,
          trigger: opts.trigger,
          createdAt: nowIso,
        })
        assertActive()
        await this.deps.watcherStore.update(watcher.id, {
          lastRunAt: nowIso,
          lastStatus: 'budget_tripped',
        })
        return envelope
      }
    }

    const targetDate = opts.date ?? today
    let items: ActivityItem[] = []
    let sourcesUsed: string[] = []
    let commitWatermark: (() => Promise<void>) | undefined

    if (watcher.outputPolicy.writeDailyRecap) {
      if (targetDate === today) {
        const collected = await raceWithAbort(
          collectSources({
            store: this.deps.store,
            registry: this.deps.sourceRegistry,
            pool: this.deps.pool,
            scopeKey: 'global',
            writeToPool: true,
            signal,
          }),
          signal,
        )
        assertActive()
        sourcesUsed = Object.keys(collected.bySource).filter(
          (id) => !collected.bySource[id]?.skippedDisabled,
        )
      } else if (!(await this.deps.pool.hasDate(targetDate))) {
        assertActive()
        throw new RecapConflictError('activity_expired', targetDate)
      }
      assertActive()
      items = await this.deps.pool.readDate(targetDate)
      assertActive()
      if (sourcesUsed.length === 0) {
        sourcesUsed = Array.from(new Set(items.map((item) => item.sourceId)))
      }
    } else if (watcher.sources === 'all-enabled') {
      const collected = await raceWithAbort(
        collectSources({
          store: this.deps.store,
          registry: this.deps.sourceRegistry,
          pool: this.deps.pool,
          scopeKey: 'global',
          writeToPool: true,
          signal,
        }),
        signal,
      )
      assertActive()
      const recentDates = [subtractCalendarDays(today, 1), today]
      const unconsumed = await this.deps.pool.readUnconsumedForWatcher(
        watcher.id,
        recentDates,
        settings.timezone,
        MAX_PROMPT_ITEMS,
      )
      assertActive()
      items = unconsumed.items
      commitWatermark = unconsumed.commit
      sourcesUsed = Array.from(
        new Set([
          ...Object.keys(collected.bySource).filter(
            (id) => !collected.bySource[id]?.skippedDisabled,
          ),
          ...items.map((item) => item.sourceId),
        ]),
      )
    } else {
      const sourceIds = watcher.sources.map((s) => s.sourceId)
      const sourceOverrides = Object.fromEntries(
        watcher.sources.map((s) => [
          s.sourceId,
          { config: s.config, exclude: s.exclude },
        ]),
      )
      const collected = await raceWithAbort(
        collectSources({
          store: this.deps.store,
          registry: this.deps.sourceRegistry,
          pool: this.deps.pool,
          scopeKey: `watcher:${watcher.id}`,
          sourceIds,
          sourceOverrides,
          writeToPool: false,
          signal,
        }),
        signal,
      )
      assertActive()
      items = collected.items
      sourcesUsed = Object.keys(collected.bySource).filter(
        (id) => !collected.bySource[id]?.skippedDisabled,
      )
    }

    if (
      items.length === 0 &&
      opts.trigger.kind !== 'file_burst' &&
      !opts.force &&
      !watcher.allowEmptyRun
    ) {
      assertActive()
      const envelope = watcherEnvelopeSchema.parse({
        runId,
        watcherId: watcher.id,
        status: 'noop',
        summary: 'No new activity items',
        ...(watcher.outputPolicy.writeDailyRecap ? { recapDate: targetDate } : {}),
      })
      assertActive()
      await this.deps.watcherStore.writeRun(watcher.id, today, {
        ...envelope,
        trigger: opts.trigger,
        createdAt: nowIso,
      })
      assertActive()
      await commitWatermark?.()
      assertActive()
      await this.deps.watcherStore.update(watcher.id, {
        lastRunAt: nowIso,
        lastStatus: 'noop',
        consecutiveFailures: 0,
        lastError: undefined,
      })
      return envelope
    }

    const [watcherPrompt, watcherHabits, memorySnap] = await Promise.all([
      this.deps.watcherStore.readPrompt(watcher.id),
      this.deps.watcherStore.readHabits(watcher.id),
      this.deps.store.readMemorySnapshot(),
    ])
    assertActive()

    const systemPrompt = buildSystemPrompt({
      watcher,
      watcherPrompt,
      watcherHabits,
      language: settings.language,
      memory: memorySnap,
    })
    const userPrompt = buildUserPrompt({
      watcher,
      trigger: opts.trigger,
      targetDate,
      items,
    })

    const candidates = resolveCandidateModels(watcher, this.deps)
    let llmOut: WatcherLlmOutput | undefined
    let totalUsage: TaskRunUsage | null = null
    let lastErr: unknown
    let sawAuthOrQuota = false

    for (const candidate of candidates) {
      assertActive()
      try {
        const firstRes = await raceWithAbort(
          this.deps.structuredLlm({
            system: systemPrompt,
            prompt: userPrompt,
            model: candidate,
            fallbacks: [],
            signal,
          }),
          signal,
        )
        assertActive()
        totalUsage = mergeUsage(totalUsage, firstRes.usage)

        try {
          llmOut = parseWatcherLlmOutput(firstRes.text)
          break
        } catch (parseErr) {
          assertActive()
          const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr)
          const repairPrompt = buildSchemaRepairPrompt(userPrompt, firstRes.text, parseMsg)
          const repairRes = await raceWithAbort(
            this.deps.structuredLlm({
              system: systemPrompt,
              prompt: repairPrompt,
              model: candidate,
              fallbacks: [],
              signal,
            }),
            signal,
          )
          assertActive()
          totalUsage = mergeUsage(totalUsage, repairRes.usage)
          llmOut = parseWatcherLlmOutput(repairRes.text)
          break
        }
      } catch (err) {
        if (isAbortError(err, signal) || runEpoch !== this.epoch) {
          throw createAbortError(signal.reason ?? err)
        }
        lastErr = err
        if (isAuthError(err)) {
          sawAuthOrQuota = true
          break
        }
        if (isQuotaError(err)) {
          sawAuthOrQuota = true
        }
        if (isRetryableFallbackError(err)) {
          continue
        }
        break
      }
    }

    assertActive()

    if (!llmOut) {
      if (totalUsage !== null) {
        assertActive()
        await this.deps.budget.recordAutonomous({
          tokens: totalUsage.billableEquivalentTokens,
          watcherId: watcher.id,
          nowMs,
        })
        assertActive()
      }

      const rawErrorMsg =
        lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'Watcher LLM failed')
      const errorMsg = compileRedactor(
        resolveM2Settings(settings).redactionPatterns,
      ).redactText(rawErrorMsg)
      const nextFailures = watcher.consecutiveFailures + 1
      const shouldDemote = watcher.mode === 'auto' && (sawAuthOrQuota || nextFailures >= 3)

      const envelope = watcherEnvelopeSchema.parse({
        runId,
        watcherId: watcher.id,
        status: 'error',
        summary: errorMsg,
        usage: totalUsage,
      })

      assertActive()
      await this.deps.watcherStore.writeRun(watcher.id, today, {
        ...envelope,
        trigger: opts.trigger,
        createdAt: nowIso,
      })
      assertActive()
      await this.deps.watcherStore.update(watcher.id, {
        lastRunAt: nowIso,
        lastStatus: 'error',
        consecutiveFailures: nextFailures,
        lastError: errorMsg,
        ...(shouldDemote ? { mode: 'observe' } : {}),
      })
      assertActive()

      if (shouldDemote) {
        assertActive()
        await this.emitAttention(
          {
            kind: 'watcher_demoted',
            title: `Watcher "${watcher.name}" demoted to observe`,
            summary: `Demoted after ${nextFailures} failure(s): ${errorMsg}`,
            relatedId: watcher.id,
            payload: {
              watcherId: watcher.id,
              reason: errorMsg,
              consecutiveFailures: nextFailures,
              authOrQuota: sawAuthOrQuota,
            },
          },
          nowMs,
        )
      }

      return envelope
    }

    if (totalUsage !== null) {
      await this.deps.budget.recordAutonomous({
        tokens: totalUsage.billableEquivalentTokens,
        watcherId: watcher.id,
        nowMs,
      })
      assertActive()
    }

    const itemCounts = countBySource(items)
    const eligibleCards = llmOut.candidateCards
      ? this.filterDeduplicatedCards(llmOut.candidateCards)
      : []

    const wouldDo: string[] = []
    let didNotify = false

    const dispatchOpts = {
      bindings: watcher.sinkBindings.length > 0 ? watcher.sinkBindings : undefined,
      notifyOn: watcher.outputPolicy.notifyOn,
      quietHoursOverride: watcher.schedule.quietHours,
      isDotCompanion,
      includePanel: true,
    }

    const watcherOutputEvent: SinkEvent = {
      id: createId('evt', nowMs),
      kind: 'watcher.output',
      timestamp: nowIso,
      title: llmOut.headline ?? watcher.name,
      summary: llmOut.headline ?? watcher.description,
      markdown: llmOut.markdown,
      watcherId: watcher.id,
      ...(watcher.outputPolicy.writeDailyRecap ? { recapDate: targetDate } : {}),
      metadata: {
        status: llmOut.status,
        runId,
        watcherMode: effectiveMode,
        isDotCompanion,
      },
    }

    const notifyOn = watcher.outputPolicy.notifyOn
    const shouldNotifyOutput =
      (notifyOn === 'always' && llmOut.status !== 'noop') ||
      (notifyOn === 'actionable' && llmOut.status === 'actionable')

    if (effectiveMode === 'observe') {
      if (watcher.outputPolicy.writeDailyRecap && llmOut.markdown) {
        assertActive()
        const recapRes = await this.deps.recaps.writeGenerated({
          date: targetDate,
          markdown: llmOut.markdown,
          watcherId: watcher.id,
          mode: watcher.mode,
          sourcesUsed,
          itemCounts,
          automatic: isAutoTrigger,
          confirmOverwrite: opts.confirmOverwrite,
        })
        assertActive()
        if (recapRes.skippedConflict) {
          wouldDo.push(`recap: skipped overwriting user-edited recap for ${targetDate}`)
        }
      }

      if (watcher.outputPolicy.createCandidateCards) {
        for (const card of eligibleCards) {
          wouldDo.push(`would create candidate card: ${card.title}`)
        }
      }

      if (shouldNotifyOutput) {
        wouldDo.push(...this.deps.sinkDispatcher.describeWouldDo(watcherOutputEvent, dispatchOpts))
      }
    } else {
      if (watcher.outputPolicy.writeDailyRecap && llmOut.markdown) {
        assertActive()
        const recapRes = await this.deps.recaps.writeGenerated({
          date: targetDate,
          markdown: llmOut.markdown,
          watcherId: watcher.id,
          mode: watcher.mode,
          sourcesUsed,
          itemCounts,
          automatic: isAutoTrigger,
          confirmOverwrite: opts.confirmOverwrite,
        })
        assertActive()
        if (recapRes.skippedConflict) {
          wouldDo.push(`recap: skipped overwriting user-edited recap for ${targetDate}`)
          assertActive()
          await this.emitAttention(
            {
              kind: 'recap_conflict',
              title: `Daily recap conflict (${targetDate})`,
              summary: `Skipped automatic overwrite of user-edited recap for ${targetDate}`,
              relatedId: targetDate,
              payload: {
                date: targetDate,
                watcherId: watcher.id,
              },
            },
            nowMs,
          )
          assertActive()
        } else {
          assertActive()
          await this.deps.sinkDispatcher.dispatch(
            {
              id: createId('evt', nowMs),
              kind: 'recap.written',
              timestamp: nowIso,
              title: `Daily Recap (${targetDate})`,
              summary: llmOut.headline ?? `Daily recap written for ${targetDate}`,
              markdown: llmOut.markdown,
              watcherId: watcher.id,
              recapDate: targetDate,
              filePath: recapRes.recap.filePath,
            },
            dispatchOpts,
          )
          assertActive()
        }
      }

      if (watcher.outputPolicy.createCandidateCards) {
        for (const card of eligibleCards) {
          assertActive()
          await this.deps.tasks.createCard({
            title: card.title,
            description: card.description,
            priority: card.priority ?? 'normal',
            engine: card.suggestedEngine ?? 'manual',
            origin: 'watcher',
            sourceRef: card.sourceRef,
            isCandidate: true,
            tags: card.tags ?? [],
          })
          assertActive()
        }
      }

      if (shouldNotifyOutput) {
        assertActive()
        const dispatchResult = await this.deps.sinkDispatcher.dispatch(watcherOutputEvent, dispatchOpts)
        assertActive()
        didNotify = dispatchResult.delivered.some(
          (id) => id !== 'panel' || llmOut.status === 'actionable',
        )
      }
    }

    assertActive()

    const envelopeStatus: WatcherEnvelope['status'] =
      llmOut.status === 'noop'
        ? 'noop'
        : effectiveMode === 'observe'
          ? 'observed'
          : 'ok'

    const envelope = watcherEnvelopeSchema.parse({
      runId,
      watcherId: watcher.id,
      status: envelopeStatus,
      summary: llmOut.headline ?? (llmOut.status === 'noop' ? 'No actionable changes' : 'Watcher completed'),
      ...(llmOut.markdown !== undefined ? { markdown: llmOut.markdown } : {}),
      ...(eligibleCards.length > 0
        ? {
            candidateCards: eligibleCards.map((c) => ({
              title: c.title,
              description: c.description,
              ...(c.sourceRef !== undefined ? { sourceRef: c.sourceRef } : {}),
              ...(c.priority !== undefined ? { priority: c.priority } : {}),
              ...(c.tags !== undefined ? { tags: c.tags } : {}),
            })),
          }
        : {}),
      ...(wouldDo.length > 0 ? { wouldDo } : {}),
      ...(watcher.outputPolicy.writeDailyRecap ? { recapDate: targetDate } : {}),
      usage: totalUsage,
    })

    assertActive()
    await this.deps.watcherStore.writeRun(watcher.id, today, {
      ...envelope,
      trigger: opts.trigger,
      createdAt: nowIso,
    })

    assertActive()
    await commitWatermark?.()
    assertActive()

    await this.deps.watcherStore.update(watcher.id, {
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: envelopeStatus,
      consecutiveFailures: 0,
      lastError: undefined,
      ...(didNotify ? { lastNotifiedAt: nowIso } : {}),
    })

    return envelope
  }
}
