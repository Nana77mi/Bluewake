import { createId } from '../shared/ids.js'
import type { AttentionItem, DailyBudget, WatcherInstance } from '../shared/schemas.js'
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
