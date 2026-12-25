import { DEFAULTS, M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type { ProactivityState } from '../shared/m3-schemas.js'
import type { AttentionItem, DailyBudget, WatcherInstance } from '../shared/schemas.js'
import type { M3Store } from './m3-storage.js'
import type { DafeiyuStore } from './storage.js'

export interface BudgetTrackerOptions {
  store: DafeiyuStore
  now?: () => number
  onAttention?: (item: AttentionItem) => Promise<void> | void
}

export interface AutomaticBudgetCheckResult {
  allowed: boolean
  reason?: 'global_cap' | 'watcher_cap'
}

export interface MissingUsageCheckResult {
  allowed: boolean
  reason?: 'missing_usage_cap'
}

function formatDateParts(nowMs: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs))

  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  const day = parts.find((p) => p.type === 'day')?.value
  if (!year || !month || !day) {
    throw new Error(`Failed to format date parts for timezone "${timezone}"`)
  }
  return `${year}-${month}-${day}`
}

/** Format a Unix epoch timestamp (ms) into `YYYY-MM-DD` in the given IANA timezone (falling back to UTC). */
export function formatDateInTimezone(nowMs: number, timezone: string): string {
  try {
    return formatDateParts(nowMs, timezone || 'UTC')
  } catch {
    return formatDateParts(nowMs, 'UTC')
  }
}

function createEmptyDailyBudget(date: string, nowMs: number): DailyBudget {
  return {
    date,
    autonomousTokens: 0,
    interactiveTokens: 0,
    autonomousMissingUsageRuns: 0,
    watcherTokens: {},
    softWarned: false,
    tripped: false,
    updatedAt: new Date(nowMs).toISOString(),
  }
}

/** Tracks daily autonomous/interactive token usage, per-watcher caps, and missing-usage run limits. */
export class BudgetTracker {
  private readonly store: DafeiyuStore
  private readonly now: () => number
  private readonly onAttention?: (item: AttentionItem) => Promise<void> | void
  private writeChain: Promise<void> = Promise.resolve()

  constructor(opts: BudgetTrackerOptions) {
    this.store = opts.store
    this.now = opts.now ?? (() => Date.now())
    this.onAttention = opts.onAttention
  }

  /** Return today's `DailyBudget` record in the configured (or specified) timezone without writing to storage. */
  getToday(timezone?: string): DailyBudget {
    const nowMs = this.now()
    const tz = timezone ?? this.store.getSettings().timezone
    const date = formatDateInTimezone(nowMs, tz)
    return this.store.table('daily_budgets').get(date) ?? createEmptyDailyBudget(date, nowMs)
  }

  /** Check whether an automatic/background run is permitted under global and optional watcher daily token caps. */
  canRunAutomatic(watcher?: WatcherInstance): AutomaticBudgetCheckResult {
    const settings = this.store.getSettings()
    const budget = this.getToday(settings.timezone)

    const globalCap = settings.autonomousDailyTokenCap
    if (globalCap > 0 && (budget.tripped || budget.autonomousTokens >= globalCap)) {
      return { allowed: false, reason: 'global_cap' }
    }

    if (watcher) {
      const watcherCap = watcher.budget.maxDailyTokens
      if (watcherCap > 0 && (budget.watcherTokens[watcher.id] ?? 0) >= watcherCap) {
        return { allowed: false, reason: 'watcher_cap' }
      }
    }

    return { allowed: true }
  }

  /** Check whether a system turn with missing provider usage is allowed (independent of `budget.tripped`). */
  canRunSystemMissingUsage(): MissingUsageCheckResult {
    const settings = this.store.getSettings()
    const budget = this.getToday(settings.timezone)
    const cap = settings.autonomousMissingUsageRunCap

    if (cap > 0 && budget.autonomousMissingUsageRuns >= cap) {
      return { allowed: false, reason: 'missing_usage_cap' }
    }

    return { allowed: true }
  }

  /** Record autonomous token consumption, updating 80% warning, 100% trip, and per-watcher totals. */
  recordAutonomous(opts: {
    tokens: number
    watcherId?: string
    nowMs?: number
  }): Promise<DailyBudget> {
    return this.enqueueWrite(async () => {
      const effectiveNow = opts.nowMs ?? this.now()
      const settings = this.store.getSettings()
      const date = formatDateInTimezone(effectiveNow, settings.timezone)
      const current =
        this.store.table('daily_budgets').get(date) ?? createEmptyDailyBudget(date, effectiveNow)

      const added = Number.isFinite(opts.tokens) && opts.tokens > 0 ? opts.tokens : 0
      const nextAutonomous = current.autonomousTokens + added
      const nextWatcherTokens = { ...current.watcherTokens }
      if (opts.watcherId) {
        nextWatcherTokens[opts.watcherId] = (nextWatcherTokens[opts.watcherId] ?? 0) + added
      }

      const globalCap = settings.autonomousDailyTokenCap
      const wasTripped = Boolean(current.tripped)
      const softWarned =
        Boolean(current.softWarned) || (globalCap > 0 && nextAutonomous >= globalCap * 0.8)
      const tripped = wasTripped || (globalCap > 0 && nextAutonomous >= globalCap)

      const next: DailyBudget = {
        ...current,
        autonomousTokens: nextAutonomous,
        watcherTokens: nextWatcherTokens,
        softWarned,
        tripped,
        updatedAt: new Date(effectiveNow).toISOString(),
      }

      await this.store.table('daily_budgets').put(date, next)

      if (!wasTripped && tripped) {
        const attention: AttentionItem = {
          id: createId('att', effectiveNow),
          kind: 'budget_tripped',
          title: `Autonomous daily token budget reached (${date})`,
          summary: `Autonomous usage (${nextAutonomous} tokens) reached the daily cap (${globalCap} tokens).`,
          relatedId: date,
          payload: {
            date,
            autonomousTokens: nextAutonomous,
            cap: globalCap,
            ...(opts.watcherId ? { watcherId: opts.watcherId } : {}),
          },
          status: 'open',
          createdAt: new Date(effectiveNow).toISOString(),
        }
        await this.store.table('attention_items').put(attention.id, attention)
        await this.onAttention?.(attention)
      }

      return next
    })
  }

  /** Record user-initiated interactive token consumption without affecting autonomous caps. */
  recordInteractive(tokens: number, nowMs?: number): Promise<DailyBudget> {
    return this.enqueueWrite(async () => {
      const effectiveNow = nowMs ?? this.now()
      const settings = this.store.getSettings()
      const date = formatDateInTimezone(effectiveNow, settings.timezone)
      const current =
        this.store.table('daily_budgets').get(date) ?? createEmptyDailyBudget(date, effectiveNow)

      const added = Number.isFinite(tokens) && tokens > 0 ? tokens : 0
      const next: DailyBudget = {
        ...current,
        interactiveTokens: current.interactiveTokens + added,
        updatedAt: new Date(effectiveNow).toISOString(),
      }

      await this.store.table('daily_budgets').put(date, next)
      return next
    })
  }

  /** Increment today's count of autonomous runs whose provider omitted token usage. */
  recordAutonomousMissingUsage(nowMs?: number): Promise<DailyBudget> {
    return this.enqueueWrite(async () => {
      const effectiveNow = nowMs ?? this.now()
      const settings = this.store.getSettings()
      const date = formatDateInTimezone(effectiveNow, settings.timezone)
      const current =
        this.store.table('daily_budgets').get(date) ?? createEmptyDailyBudget(date, effectiveNow)

      const next: DailyBudget = {
        ...current,
        autonomousMissingUsageRuns: current.autonomousMissingUsageRuns + 1,
        updatedAt: new Date(effectiveNow).toISOString(),
      }

      await this.store.table('daily_budgets').put(date, next)
      return next
    })
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const op = this.writeChain.then(fn, fn)
    this.writeChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }
}

export interface ProactiveBudgetStatus {
  date: string
  usedTokens: number
  capTokens: number
  ratio: number
  highPriorityOnly: boolean
  paused: boolean
}

/**
 * Evaluate today's dedicated M3 proactive token budget strictly from `dafeiyu_m3_v1.proactivity_state`
 * without touching `dafeiyu_v1.daily_budgets`.
 */
export function getProactiveBudgetStatus(
  state: ProactivityState,
  date: string,
  capTokens: number = M3_DEFAULTS.proactiveDailyTokenCap,
): ProactiveBudgetStatus {
  const rawUsed = state.proactiveTokensByDate[date] ?? 0
  const usedTokens = Number.isFinite(rawUsed) && rawUsed > 0 ? rawUsed : 0
  const effectiveCap = Number.isFinite(capTokens) && capTokens > 0 ? capTokens : 0
  if (effectiveCap === 0) {
    return {
      date,
      usedTokens,
      capTokens: 0,
      ratio: 0,
      highPriorityOnly: false,
      paused: false,
    }
  }

  const ratio = usedTokens / effectiveCap
  return {
    date,
    usedTokens,
    capTokens: effectiveCap,
    ratio,
    highPriorityOnly: ratio >= 0.8,
    paused: ratio >= 1,
  }
}

/**
 * Accumulate M3 proactive Think token consumption in `dafeiyu_m3_v1.proactivity_state.proactiveTokensByDate`
 * without mutating `dafeiyu_v1.daily_budgets`.
 */
export async function recordProactiveTokens(
  m3Store: M3Store,
  tokens: number,
  date: string,
): Promise<ProactivityState> {
  const added = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0
  if (added === 0) {
    return m3Store.getProactivityState()
  }

  return m3Store.updateProactivityState((cur) => ({
    ...cur,
    proactiveTokensByDate: {
      ...cur.proactiveTokensByDate,
      [date]: (cur.proactiveTokensByDate[date] ?? 0) + added,
    },
  }))
}

export interface MemoryDistillBudgetStatus {
  date: string
  usedTokens: number
  capTokens: number
  ratio: number
  manualOnly: boolean
  paused: boolean
}

function sanitizeNonNegative(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Evaluate today's dedicated Tier 3 memory distillation token budget strictly from
 * `dafeiyu_m3_v1.proactivity_state` without touching `dafeiyu_v1.daily_budgets`.
 */
export function getMemoryDistillBudgetStatus(
  state: ProactivityState,
  date: string,
  capTokens: number = M3_DEFAULTS.memoryDistillDailyTokenCap,
): MemoryDistillBudgetStatus {
  const usedTokens = sanitizeNonNegative(state.memoryDistillTokensByDate?.[date])
  const effectiveCap = sanitizeNonNegative(capTokens)
  if (effectiveCap === 0) {
    return {
      date,
      usedTokens,
      capTokens: 0,
      ratio: 0,
      manualOnly: false,
      paused: false,
    }
  }

  const ratio = usedTokens / effectiveCap
  return {
    date,
    usedTokens,
    capTokens: effectiveCap,
    ratio,
    manualOnly: ratio >= 0.8,
    paused: ratio >= 1,
  }
}

/**
 * Accumulate Tier 3 memory distillation token consumption in
 * `dafeiyu_m3_v1.proactivity_state.memoryDistillTokensByDate` without mutating `dafeiyu_v1.daily_budgets`.
 */
export async function recordMemoryDistillTokens(
  m3Store: M3Store,
  tokens: number,
  date: string,
): Promise<ProactivityState> {
  const added = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0
  if (added === 0) {
    return m3Store.getProactivityState()
  }

  return m3Store.updateProactivityState((cur) => ({
    ...cur,
    memoryDistillTokensByDate: {
      ...cur.memoryDistillTokensByDate,
      [date]: (cur.memoryDistillTokensByDate[date] ?? 0) + added,
    },
  }))
}

/**
 * Read-only summation of autonomous token usage across legacy `dafeiyu_v1` and isolated M3 buckets
 * (`proactiveTokensByDate` + `memoryDistillTokensByDate`) against the global autonomous cap.
 */
export function getGlobalAutonomousTokenUsage(opts: {
  legacyAutonomousTokens: number
  proactivityState: ProactivityState
  date: string
  globalCap?: number
}): { usedTokens: number; capTokens: number; paused: boolean } {
  const legacy = sanitizeNonNegative(opts.legacyAutonomousTokens)
  const proactive = sanitizeNonNegative(opts.proactivityState.proactiveTokensByDate?.[opts.date])
  const distill = sanitizeNonNegative(opts.proactivityState.memoryDistillTokensByDate?.[opts.date])
  const usedTokens = legacy + proactive + distill
  const capTokens = sanitizeNonNegative(opts.globalCap ?? DEFAULTS.autonomousDailyTokenCap)
  return {
    usedTokens,
    capTokens,
    paused: capTokens > 0 && usedTokens >= capTokens,
  }
}

export interface TokenBudgetReservation {
  readonly bucket: 'proactive' | 'memory_distill'
  readonly date: string
  readonly reservedTokens: number
  settle(opts?: {
    actualTokens?: number
    fallbackEstimateTokens?: number
    failed?: boolean
    partialUsageTokens?: number
  }): Promise<{ chargedTokens: number; releasedTokens: number }>
  release(): Promise<void>
}

export interface AutonomousTokenBudgetCoordinatorOptions {
  m3Store: M3Store
  getLegacyAutonomousTokens?: (date: string) => number | Promise<number>
}

function reservationKey(bucket: 'proactive' | 'memory_distill', date: string): string {
  return `${bucket}\0${date}`
}

function computeChargedTokens(
  reservedTokens: number,
  opts?: {
    actualTokens?: number
    fallbackEstimateTokens?: number
    failed?: boolean
    partialUsageTokens?: number
  },
): number {
  if (opts?.failed === true) {
    const partial = sanitizeNonNegative(opts.partialUsageTokens)
    return partial > 0 ? Math.max(1, Math.round(partial)) : 0
  }

  if (opts?.actualTokens !== undefined && Number.isFinite(opts.actualTokens) && opts.actualTokens > 0) {
    return Math.max(1, Math.round(opts.actualTokens))
  }

  const rawFallback =
    opts?.fallbackEstimateTokens !== undefined && Number.isFinite(opts.fallbackEstimateTokens)
      ? opts.fallbackEstimateTokens
      : reservedTokens
  return Math.max(1, Math.round(rawFallback))
}

/**
 * Serializes atomic check-and-reserve and idempotent settlement across M3 proactive Think and
 * Tier 3 memory distillation calls. Reads legacy `dafeiyu_v1` usage strictly read-only and writes
 * exclusively to `dafeiyu_m3_v1.proactivity_state`.
 */
export class AutonomousTokenBudgetCoordinator {
  private readonly m3Store: M3Store
  private readonly getLegacyAutonomousTokens: (date: string) => number | Promise<number>
  private readonly inFlightReserved = new Map<string, number>()
  private mutexChain: Promise<void> = Promise.resolve()

  constructor(opts: AutonomousTokenBudgetCoordinatorOptions) {
    this.m3Store = opts.m3Store
    this.getLegacyAutonomousTokens = opts.getLegacyAutonomousTokens ?? (() => 0)
  }

  reserve(opts: {
    bucket: 'proactive' | 'memory_distill'
    date: string
    estimatedMaxTokens: number
    bucketCap: number
    globalCap?: number
    requireBelowSoftCap?: boolean
    urgency?: 'low' | 'normal' | 'high'
  }): Promise<
    | { ok: true; reservation: TokenBudgetReservation }
    | { ok: false; reason: 'bucket_paused' | 'bucket_soft_cap' | 'global_cap_paused' }
  > {
    return this.enqueue(async () => {
      const reservedTokens =
        Number.isFinite(opts.estimatedMaxTokens) && opts.estimatedMaxTokens > 0
          ? Math.ceil(opts.estimatedMaxTokens)
          : 0
      const effectiveBucketCap = sanitizeNonNegative(opts.bucketCap)
      const effectiveGlobalCap = sanitizeNonNegative(
        opts.globalCap ?? DEFAULTS.autonomousDailyTokenCap,
      )

      const legacyAutonomousTokens = sanitizeNonNegative(
        await this.getLegacyAutonomousTokens(opts.date),
      )
      const state = this.m3Store.getProactivityState()
      const proactivePersisted = sanitizeNonNegative(state.proactiveTokensByDate?.[opts.date])
      const distillPersisted = sanitizeNonNegative(state.memoryDistillTokensByDate?.[opts.date])
      const proactiveInFlight = this.getInFlight('proactive', opts.date)
      const distillInFlight = this.getInFlight('memory_distill', opts.date)

      const bucketTotal =
        opts.bucket === 'proactive'
          ? proactivePersisted + proactiveInFlight
          : distillPersisted + distillInFlight
      const globalTotal =
        legacyAutonomousTokens +
        proactivePersisted +
        proactiveInFlight +
        distillPersisted +
        distillInFlight

      if (
        effectiveBucketCap > 0 &&
        (bucketTotal >= effectiveBucketCap || bucketTotal + reservedTokens > effectiveBucketCap)
      ) {
        return { ok: false, reason: 'bucket_paused' }
      }

      if (
        effectiveGlobalCap > 0 &&
        (globalTotal >= effectiveGlobalCap || globalTotal + reservedTokens > effectiveGlobalCap)
      ) {
        return { ok: false, reason: 'global_cap_paused' }
      }

      const enforceSoftCap =
        opts.requireBelowSoftCap === true &&
        (opts.bucket === 'memory_distill' || opts.urgency !== 'high')
      if (enforceSoftCap && effectiveBucketCap > 0 && bucketTotal >= effectiveBucketCap * 0.8) {
        return { ok: false, reason: 'bucket_soft_cap' }
      }

      const key = reservationKey(opts.bucket, opts.date)
      this.inFlightReserved.set(key, (this.inFlightReserved.get(key) ?? 0) + reservedTokens)

      let settled = false
      const settle: TokenBudgetReservation['settle'] = (settleOpts) =>
        this.enqueue(async () => {
          if (settled) {
            return { chargedTokens: 0, releasedTokens: 0 }
          }
          settled = true

          const chargedTokens = computeChargedTokens(reservedTokens, settleOpts)
          try {
            if (chargedTokens > 0) {
              if (opts.bucket === 'proactive') {
                await recordProactiveTokens(this.m3Store, chargedTokens, opts.date)
              } else {
                await recordMemoryDistillTokens(this.m3Store, chargedTokens, opts.date)
              }
            }
          } finally {
            this.decrementInFlight(key, reservedTokens)
          }

          return {
            chargedTokens,
            releasedTokens: Math.max(0, reservedTokens - chargedTokens),
          }
        })

      const reservation: TokenBudgetReservation = {
        bucket: opts.bucket,
        date: opts.date,
        reservedTokens,
        settle,
        release: async () => {
          await settle({ failed: true })
        },
      }

      return { ok: true, reservation }
    })
  }

  private getInFlight(bucket: 'proactive' | 'memory_distill', date: string): number {
    return this.inFlightReserved.get(reservationKey(bucket, date)) ?? 0
  }

  private decrementInFlight(key: string, amount: number): void {
    const next = (this.inFlightReserved.get(key) ?? 0) - amount
    if (next <= 0) {
      this.inFlightReserved.delete(key)
    } else {
      this.inFlightReserved.set(key, next)
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const op = this.mutexChain.then(fn, fn)
    this.mutexChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }
}
