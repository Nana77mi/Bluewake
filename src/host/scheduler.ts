import { M2_DEFAULTS } from '../shared/constants.js'
import { resolveM2Settings, type SettingsState, type WatcherInstance } from '../shared/schemas.js'
import { formatDateInTimezone } from './budget.js'

export type TriggerEvent =
  | { kind: 'schedule' }
  | { kind: 'agent_idle'; sourceId: 'dsh' | 'codex' | 'agy'; refId: string }
  | { kind: 'file_burst'; root: string; fileCount: number; sampleFiles: string[] }

export interface ComputeNextRunOptions {
  dtstartMs?: number
  countSoFar?: number
}

export interface WatcherSchedulerOptions {
  listWatchers: () => WatcherInstance[]
  saveWatcher: (w: WatcherInstance) => Promise<void>
  runWatcher: (id: string, trigger: TriggerEvent) => Promise<void>
  isRunning: (id: string) => boolean
  flushDeferred: () => Promise<void>
  pruneActivity: () => Promise<void>
  getSettings: () => SettingsState
  now?: () => number
  tickMs?: number
  rng?: () => number
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dow: number
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

const RRULE_DAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getZoneFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone || 'UTC'
  const cached = formatterCache.get(key)
  if (cached) return cached

  let resolvedTz = key
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: resolvedTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    })
    formatterCache.set(key, fmt)
    return fmt
  } catch {
    resolvedTz = 'UTC'
    const fallback =
      formatterCache.get('UTC') ??
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      })
    formatterCache.set('UTC', fallback)
    return fallback
  }
}

function getZonedParts(ms: number, timezone: string): ZonedParts {
  const fmt = getZoneFormatter(timezone)
  const parts = fmt.formatToParts(new Date(ms))
  let year = 0
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let dow = 0

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value)
        break
      case 'month':
        month = Number(part.value)
        break
      case 'day':
        day = Number(part.value)
        break
      case 'hour':
        hour = Number(part.value) % 24
        break
      case 'minute':
        minute = Number(part.value)
        break
      case 'weekday':
        dow = WEEKDAY_MAP[part.value] ?? 0
        break
    }
  }

  return { year, month, day, hour, minute, dow }
}

const INTERVAL_RE = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i
const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
}

function parseIntervalMs(expression: string): number {
  const match = INTERVAL_RE.exec(expression.trim())
  if (!match) {
    throw new Error(`Invalid interval expression: "${expression}"`)
  }
  const value = Number(match[1])
  const unit = (match[2] ?? 'ms').toLowerCase()
  const multiplier = UNIT_MS[unit]
  if (!Number.isFinite(value) || value <= 0 || !multiplier) {
    throw new Error(`Invalid interval expression: "${expression}"`)
  }
  return Math.max(60_000, Math.round(value * multiplier))
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  normalizeValue?: (v: number) => number,
): Set<number> {
  const result = new Set<number>()
  const segments = raw.trim().split(',')
  if (segments.length === 0) {
    throw new Error(`Empty cron field: "${raw}"`)
  }

  for (const segRaw of segments) {
    const seg = segRaw.trim()
    if (!seg) {
      throw new Error(`Empty segment in cron field: "${raw}"`)
    }

    const slashParts = seg.split('/')
    if (slashParts.length > 2) {
      throw new Error(`Invalid step syntax in cron field: "${raw}"`)
    }

    const rangePart = slashParts[0]!
    const step = slashParts.length === 2 ? Number(slashParts[1]) : 1
    if (!Number.isInteger(step) || step < 1) {
      throw new Error(`Invalid step "${slashParts[1]}" in cron field: "${raw}"`)
    }

    let rangeStart: number
    let rangeEnd: number

    if (rangePart === '*') {
      rangeStart = min
      rangeEnd = max
    } else if (rangePart.includes('-')) {
      const dashParts = rangePart.split('-')
      if (dashParts.length !== 2) {
        throw new Error(`Invalid range "${rangePart}" in cron field: "${raw}"`)
      }
      rangeStart = Number(dashParts[0])
      rangeEnd = Number(dashParts[1])
      if (
        !Number.isInteger(rangeStart) ||
        !Number.isInteger(rangeEnd) ||
        rangeStart < min ||
        rangeEnd > max ||
        rangeStart > rangeEnd
      ) {
        throw new Error(`Out-of-bounds range "${rangePart}" in cron field: "${raw}"`)
      }
    } else {
      const single = Number(rangePart)
      if (!Number.isInteger(single) || single < min || single > max) {
        throw new Error(`Out-of-bounds value "${rangePart}" in cron field: "${raw}"`)
      }
      rangeStart = single
      rangeEnd = slashParts.length === 2 ? max : single
    }

    for (let val = rangeStart; val <= rangeEnd; val += step) {
      result.add(normalizeValue ? normalizeValue(val) : val)
    }
  }

  return result
}

const MAX_SEARCH_YEARS_MS = 8 * 366 * 86_400_000
const MAX_SEARCH_ITERATIONS = 100_000

function advanceForNonMatchingDay(parts: ZonedParts): number {
  if (parts.hour < 22) {
    return (22 - parts.hour) * 3_600_000
  }
  if (parts.hour === 22) {
    return 45 * 60_000
  }
  return Math.max(1, 60 - parts.minute) * 60_000
}

function advanceForNonMatchingHour(parts: ZonedParts): number {
  return Math.min(15, Math.max(1, 60 - parts.minute)) * 60_000
}

function computeNextCron(expression: string, timezone: string, afterMs: number): string | null {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new Error(`Invalid 5-field cron expression: "${expression}"`)
  }

  const [minRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [
    string,
    string,
    string,
    string,
    string,
  ]
  const minuteSet = parseCronField(minRaw, 0, 59)
  const hourSet = parseCronField(hourRaw, 0, 23)
  const domSet = parseCronField(domRaw, 1, 31)
  const monthSet = parseCronField(monthRaw, 1, 12)
  const dowSet = parseCronField(dowRaw, 0, 7, (v) => (v === 7 ? 0 : v))

  const domWildcard = domRaw.trim() === '*'
  const dowWildcard = dowRaw.trim() === '*'

  const matchesDay = (day: number, dow: number): boolean => {
    if (domWildcard && dowWildcard) return true
    if (domWildcard) return dowSet.has(dow)
    if (dowWildcard) return domSet.has(day)
    return domSet.has(day) || dowSet.has(dow)
  }

  let candidateMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000
  const maxMs = afterMs + MAX_SEARCH_YEARS_MS

  for (let iter = 0; iter < MAX_SEARCH_ITERATIONS && candidateMs <= maxMs; iter += 1) {
    const parts = getZonedParts(candidateMs, timezone)
    if (!monthSet.has(parts.month) || !matchesDay(parts.day, parts.dow)) {
      candidateMs += advanceForNonMatchingDay(parts)
      continue
    }
    if (!hourSet.has(parts.hour)) {
      candidateMs += advanceForNonMatchingHour(parts)
      continue
    }
    if (!minuteSet.has(parts.minute)) {
      candidateMs += 60_000
      continue
    }
    return new Date(candidateMs).toISOString()
  }

  return null
}

function parseRruleUntil(raw: string): number {
  const trimmed = raw.trim()
  const compactUtc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(trimmed)
  if (compactUtc) {
    return Date.UTC(
      Number(compactUtc[1]),
      Number(compactUtc[2]) - 1,
      Number(compactUtc[3]),
      Number(compactUtc[4]),
      Number(compactUtc[5]),
      Number(compactUtc[6]),
    )
  }

  const compactDate = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed)
  if (compactDate) {
    return Date.UTC(
      Number(compactDate[1]),
      Number(compactDate[2]) - 1,
      Number(compactDate[3]),
      23,
      59,
      59,
      999,
    )
  }

  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid RRULE UNTIL value: "${raw}"`)
  }
  return parsed
}

function parseIntList(raw: string, min: number, max: number, label: string): Set<number> {
  const set = new Set<number>()
  for (const part of raw.split(',')) {
    const val = Number(part.trim())
    if (!Number.isInteger(val) || val < min || val > max) {
      throw new Error(`Invalid RRULE ${label} value: "${raw}"`)
    }
    set.add(val)
  }
  return set
}

function localDayNumber(parts: Pick<ZonedParts, 'year' | 'month' | 'day'>): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000)
}

function localMondayWeekStart(parts: Pick<ZonedParts, 'year' | 'month' | 'day' | 'dow'>): number {
  return localDayNumber(parts) - ((parts.dow + 6) % 7)
}

interface ParsedRrule {
  freq: 'HOURLY' | 'DAILY' | 'WEEKLY'
  interval: number
  byDay?: Set<number>
  byHour?: Set<number>
  byMinute?: Set<number>
  untilMs?: number
  count?: number
}

function parseRrule(expression: string): ParsedRrule {
  const cleaned = expression.trim().replace(/^RRULE:/i, '')
  if (!cleaned) {
    throw new Error('Empty RRULE expression')
  }

  const kv = new Map<string, string>()
  for (const segment of cleaned.split(';')) {
    const trimmed = segment.trim()
    if (!trimmed) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) {
      throw new Error(`Invalid RRULE segment: "${trimmed}"`)
    }
    const key = trimmed.slice(0, eqIdx).trim().toUpperCase()
    const val = trimmed.slice(eqIdx + 1).trim()
    kv.set(key, val)
  }

  const freqRaw = kv.get('FREQ')?.toUpperCase()
  if (freqRaw !== 'HOURLY' && freqRaw !== 'DAILY' && freqRaw !== 'WEEKLY') {
    throw new Error(`Unsupported or missing RRULE FREQ: "${freqRaw ?? ''}"`)
  }

  let interval = 1
  if (kv.has('INTERVAL')) {
    interval = Number(kv.get('INTERVAL'))
    if (!Number.isInteger(interval) || interval < 1) {
      throw new Error(`Invalid RRULE INTERVAL: "${kv.get('INTERVAL')}"`)
    }
  }

  let byDay: Set<number> | undefined
  if (kv.has('BYDAY')) {
    byDay = new Set<number>()
    for (const token of kv.get('BYDAY')!.split(',')) {
      const code = token.trim().toUpperCase()
      const dow = RRULE_DAY_MAP[code]
      if (dow === undefined) {
        throw new Error(`Invalid RRULE BYDAY token: "${token}"`)
      }
      byDay.add(dow)
    }
  }

  const byHour = kv.has('BYHOUR') ? parseIntList(kv.get('BYHOUR')!, 0, 23, 'BYHOUR') : undefined
  const byMinute = kv.has('BYMINUTE')
    ? parseIntList(kv.get('BYMINUTE')!, 0, 59, 'BYMINUTE')
    : undefined
  const untilMs = kv.has('UNTIL') ? parseRruleUntil(kv.get('UNTIL')!) : undefined

  let count: number | undefined
  if (kv.has('COUNT')) {
    count = Number(kv.get('COUNT'))
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Invalid RRULE COUNT: "${kv.get('COUNT')}"`)
    }
  }

  return { freq: freqRaw, interval, byDay, byHour, byMinute, untilMs, count }
}

function findNextRruleMatch(
  rule: ParsedRrule,
  timezone: string,
  anchorParts: ZonedParts,
  anchorHourStartMs: number,
  fromAfterMs: number,
  maxMs: number,
): number | null {
  const minuteSet = rule.byMinute ?? new Set([anchorParts.minute])
  const hourSet =
    rule.freq === 'HOURLY' ? rule.byHour : (rule.byHour ?? new Set([anchorParts.hour]))
  const daySet =
    rule.freq === 'WEEKLY' ? (rule.byDay ?? new Set([anchorParts.dow])) : rule.byDay

  const anchorDayNum = localDayNumber(anchorParts)
  const anchorWeekStart = localMondayWeekStart(anchorParts)

  let candidateMs = Math.floor(fromAfterMs / 60_000) * 60_000 + 60_000

  for (let iter = 0; iter < MAX_SEARCH_ITERATIONS && candidateMs <= maxMs; iter += 1) {
    if (rule.untilMs !== undefined && candidateMs > rule.untilMs) {
      return null
    }

    const parts = getZonedParts(candidateMs, timezone)

    if (daySet && !daySet.has(parts.dow)) {
      candidateMs += advanceForNonMatchingDay(parts)
      continue
    }

    if (rule.freq === 'DAILY' && rule.interval > 1) {
      const dayDiff = localDayNumber(parts) - anchorDayNum
      if (dayDiff < 0 || dayDiff % rule.interval !== 0) {
        candidateMs += advanceForNonMatchingDay(parts)
        continue
      }
    }

    if (rule.freq === 'WEEKLY' && rule.interval > 1) {
      const weekDiff = Math.round((localMondayWeekStart(parts) - anchorWeekStart) / 7)
      if (weekDiff < 0 || weekDiff % rule.interval !== 0) {
        candidateMs += advanceForNonMatchingDay(parts)
        continue
      }
    }

    if (hourSet && !hourSet.has(parts.hour)) {
      candidateMs += advanceForNonMatchingHour(parts)
      continue
    }

    if (rule.freq === 'HOURLY' && rule.interval > 1) {
      const candHourStartMs = Math.floor(candidateMs / 3_600_000) * 3_600_000
      const hourDiff = Math.round((candHourStartMs - anchorHourStartMs) / 3_600_000)
      if (hourDiff < 0 || hourDiff % rule.interval !== 0) {
        candidateMs += advanceForNonMatchingHour(parts)
        continue
      }
    }

    if (!minuteSet.has(parts.minute)) {
      candidateMs += 60_000
      continue
    }

    return candidateMs
  }

  return null
}

function computeNextRrule(
  expression: string,
  timezone: string,
  afterMs: number,
  opts?: ComputeNextRunOptions,
): string | null {
  const rule = parseRrule(expression)
  if (rule.count !== undefined) {
    if (rule.count <= 0) return null
    if (opts?.countSoFar !== undefined && opts.countSoFar >= rule.count) {
      return null
    }
  }
  if (rule.untilMs !== undefined && afterMs >= rule.untilMs) {
    return null
  }

  const anchorMs = opts?.dtstartMs ?? afterMs
  const anchorParts = getZonedParts(anchorMs, timezone)
  const anchorHourStartMs = Math.floor(anchorMs / 3_600_000) * 3_600_000
  const maxMs =
    rule.untilMs !== undefined
      ? Math.min(afterMs + MAX_SEARCH_YEARS_MS, rule.untilMs)
      : afterMs + MAX_SEARCH_YEARS_MS

  if (rule.count !== undefined && opts?.dtstartMs !== undefined) {
    let cursorMs = opts.dtstartMs - 1
    for (let seen = 0; seen < rule.count; seen += 1) {
      const nextMs = findNextRruleMatch(
        rule,
        timezone,
        anchorParts,
        anchorHourStartMs,
        cursorMs,
        maxMs,
      )
      if (nextMs === null) return null
      if (nextMs > afterMs) {
        return new Date(nextMs).toISOString()
      }
      cursorMs = nextMs
    }
    return null
  }

  const matchMs = findNextRruleMatch(
    rule,
    timezone,
    anchorParts,
    anchorHourStartMs,
    afterMs,
    maxMs,
  )
  return matchMs === null ? null : new Date(matchMs).toISOString()
}

/**
 * Compute the next strictly future ISO timestamp for a watcher schedule after `afterMs`.
 * Supports `interval` (`>= 60_000ms` + `±jitterPercent`), 5-field Vixie `cron`, and RFC 5545 `rrule`.
 * Returns `null` only when `UNTIL`/`COUNT` is exhausted or a cron expression has no valid date within horizon.
 */
export function computeNextRunAt(
  schedule: WatcherInstance['schedule'],
  afterMs: number,
  rng: () => number = Math.random,
  opts?: ComputeNextRunOptions,
): string | null {
  if (schedule.kind === 'interval') {
    const baseMs = parseIntervalMs(schedule.expression)
    const jitterPct = Math.max(0, Math.min(100, schedule.jitterPercent ?? 10))
    const offsetMs = jitterPct > 0 ? (rng() * 2 - 1) * (jitterPct / 100) * baseMs : 0
    const delayMs = Math.max(60_000, Math.round(baseMs + offsetMs))
    return new Date(afterMs + delayMs).toISOString()
  }

  if (schedule.kind === 'cron') {
    return computeNextCron(schedule.expression, schedule.timezone || 'UTC', afterMs)
  }

  if (schedule.kind === 'rrule') {
    return computeNextRrule(schedule.expression, schedule.timezone || 'UTC', afterMs, opts)
  }

  throw new Error(`Unsupported schedule kind: "${String((schedule as { kind?: unknown }).kind)}"`)
}

const HH_MM_RE = /^(\d{1,2}):(\d{2})$/

function parseTimeMinutes(raw: string): number | null {
  const match = HH_MM_RE.exec(raw.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return hour * 60 + minute
}

/** Evaluate whether `nowMs` falls within `quietHours` (`start` inclusive, `end` exclusive) in `timezone`. */
export function isInQuietHours(
  quietHours: { start: string; end: string } | undefined,
  timezone: string,
  nowMs: number,
): boolean {
  if (!quietHours) return false
  const startMin = parseTimeMinutes(quietHours.start)
  const endMin = parseTimeMinutes(quietHours.end)
  if (startMin === null || endMin === null || startMin === endMin) {
    return false
  }

  const parts = getZonedParts(nowMs, timezone || 'UTC')
  const currentMin = parts.hour * 60 + parts.minute
  if (startMin > endMin) {
    return currentMin >= startMin || currentMin < endMin
  }
  return currentMin >= startMin && currentMin < endMin
}

function isProactiveCompanion(w: WatcherInstance): boolean {
  return w.id === 'dot-companion' || w.templateId === 'dot-companion'
}

/** Persistent pure-JS scheduler driving watchers, single-catch-up coalescing, quiet-hours flush, and daily pruning. */
export class WatcherScheduler {
  private readonly opts: WatcherSchedulerOptions
  private readonly now: () => number
  private readonly tickMs: number
  private readonly rng: () => number

  private timer: NodeJS.Timeout | undefined
  private stopped = false
  private generation = 0
  private activeTickGen: number | null = null
  private wasInQuietHours: boolean | null = null
  private lastPruneDate: string | null = null

  constructor(opts: WatcherSchedulerOptions) {
    this.opts = opts
    this.now = opts.now ?? (() => Date.now())
    this.tickMs = Math.max(100, opts.tickMs ?? M2_DEFAULTS.schedulerTickMs)
    this.rng = opts.rng ?? Math.random
  }

  /** Start the background scheduler interval (unref'd so it never blocks process shutdown). */
  start(): void {
    if (this.timer && !this.stopped) return
    if (this.stopped) {
      this.stopped = false
      this.generation += 1
      this.activeTickGen = null
    }
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick()
      }, this.tickMs)
      this.timer.unref?.()
    }
  }

  /** Stop the scheduler interval and prevent any further ticks or follow-up runs. */
  stop(): void {
    this.stopped = true
    this.generation += 1
    this.activeTickGen = null
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /** Ensure `w.nextRunAt` is populated and persisted if missing or invalid. */
  async ensureNextRunAt(w: WatcherInstance): Promise<WatcherInstance> {
    if (w.nextRunAt && Number.isFinite(Date.parse(w.nextRunAt))) {
      return w
    }
    const next = computeNextRunAt(w.schedule, this.now(), this.rng)
    if (next === null) {
      return w
    }
    const updated: WatcherInstance = { ...w, nextRunAt: next }
    await this.opts.saveWatcher(updated)
    return updated
  }

  private launchRunWatcher(id: string): void {
    try {
      void Promise.resolve(this.opts.runWatcher(id, { kind: 'schedule' })).catch(() => {
        // Isolate individual watcher failures from the rest of the scheduler loop
      })
    } catch {
      // Isolate synchronous throws from runWatcher
    }
  }

  /** Run one non-overlapping scheduler pass across quiet-hours exit, daily activity pruning, and due watchers. */
  async tick(): Promise<void> {
    const gen = this.generation
    const isStale = (): boolean => this.stopped || gen !== this.generation
    if (isStale() || this.activeTickGen === gen) return
    this.activeTickGen = gen
    try {
      const nowMs = this.now()
      const settings = this.opts.getSettings()
      const m2 = resolveM2Settings(settings)

      const inQuiet = isInQuietHours(settings.quietHours, settings.timezone, nowMs)
      if (!inQuiet && (this.wasInQuietHours === true || this.wasInQuietHours === null)) {
        this.wasInQuietHours = false
        try {
          await this.opts.flushDeferred()
        } catch {
          // Keep scheduler resilient if deferred flush fails
        }
        if (isStale()) return
      } else {
        this.wasInQuietHours = inQuiet
      }

      const today = formatDateInTimezone(nowMs, settings.timezone)
      if (this.lastPruneDate !== today) {
        this.lastPruneDate = today
        try {
          await this.opts.pruneActivity()
        } catch {
          // Keep scheduler resilient if daily prune fails
        }
        if (isStale()) return
      }

      const watchers = this.opts.listWatchers()
      for (const rawWatcher of watchers) {
        if (isStale()) break
        if (rawWatcher.mode === 'off') continue

        const triggers = rawWatcher.triggers ?? ['schedule']
        if (!triggers.includes('schedule')) continue

        if (isProactiveCompanion(rawWatcher) && !m2.proactive.enabled) {
          continue
        }

        const watcher = await this.ensureNextRunAt(rawWatcher)
        if (isStale()) break
        if (!watcher.nextRunAt) continue

        const dueMs = Date.parse(watcher.nextRunAt)
        if (!Number.isFinite(dueMs) || dueMs > nowMs) continue

        const nextFuture = computeNextRunAt(watcher.schedule, nowMs, this.rng)
        if (this.opts.isRunning(watcher.id)) {
          await this.opts.saveWatcher({
            ...watcher,
            nextRunAt: nextFuture ?? undefined,
            pendingCoalesced: true,
          })
          if (isStale()) break
          continue
        }

        await this.opts.saveWatcher({
          ...watcher,
          nextRunAt: nextFuture ?? undefined,
          pendingCoalesced: false,
        })
        if (isStale()) break

        this.launchRunWatcher(watcher.id)
      }
    } finally {
      if (this.activeTickGen === gen) {
        this.activeTickGen = null
      }
    }
  }

  /** Clear `pendingCoalesced` when a run finishes and enqueue at most 1 follow-up scheduled run. */
  async notifyRunFinished(id: string): Promise<void> {
    const gen = this.generation
    if (this.stopped) return
    const watcher = this.opts.listWatchers().find((item) => item.id === id)
    if (!watcher || !watcher.pendingCoalesced || watcher.mode === 'off' || this.opts.isRunning(id)) {
      return
    }

    const m2 = resolveM2Settings(this.opts.getSettings())
    if (isProactiveCompanion(watcher) && !m2.proactive.enabled) {
      await this.opts.saveWatcher({ ...watcher, pendingCoalesced: false })
      return
    }

    await this.opts.saveWatcher({ ...watcher, pendingCoalesced: false })
    if (this.stopped || gen !== this.generation) return
    this.launchRunWatcher(id)
  }
}
