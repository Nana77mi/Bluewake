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

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getZoneFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone || 'UTC'
  const cached = formatterCache.get(key)
  if (cached) return cached

  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: key,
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

const HH_MM_RE = /^(\d{1,2}):(\d{2})$/

function parseTimeMinutes(raw: string): number | null {
  const match = HH_MM_RE.exec(raw.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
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

/** Normalize a 24-hour `H:MM` / `HH:MM` string to canonical `HH:MM`, or `null` if invalid. */
export function normalizeDailyTime(raw: string | undefined): string | null {
  if (!raw) return null
  const mins = parseTimeMinutes(raw)
  if (mins === null) return null
  const hh = String(Math.floor(mins / 60)).padStart(2, '0')
  const mm = String(mins % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

/** Format `ms` as `YYYY-MM-DD` in `timezone` (falling back to UTC for invalid timezones). */
export function formatLocalCalendarDate(ms: number, timezone: string): string {
  const parts = getZonedParts(ms, timezone || 'UTC')
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

/**
 * Evaluate whether a daily fixed-time schedule (`HH:MM` in `timezone`) is due today
 * and has not already been triggered for today's local calendar date.
 */
export function isDailyTimeDueToday(
  dailyTime: string,
  timezone: string,
  nowMs: number,
  lastTriggeredDate?: string,
): { due: boolean; todayDate: string } {
  const tz = timezone || 'UTC'
  const parts = getZonedParts(nowMs, tz)
  const todayDate = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
  const targetMin = parseTimeMinutes(dailyTime)
  if (targetMin === null) {
    return { due: false, todayDate }
  }
  if (lastTriggeredDate === todayDate) {
    return { due: false, todayDate }
  }
  const currentMin = parts.hour * 60 + parts.minute
  return { due: currentMin >= targetMin, todayDate }
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number): {
  year: number
  month: number
  day: number
} {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays))
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  }
}

function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const targetWallUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  let guess = targetWallUtc
  for (let i = 0; i < 3; i += 1) {
    const zp = getZonedParts(guess, timezone)
    const observedWallUtc = Date.UTC(zp.year, zp.month - 1, zp.day, zp.hour, zp.minute, 0, 0)
    const diff = targetWallUtc - observedWallUtc
    if (diff === 0) return guess
    guess += diff
  }
  // Handle DST spring-forward nonexistent local wall-clock time by advancing in 1-minute steps
  // up to 90 minutes until local date/time is at or past the target wall clock.
  for (let step = 0; step <= 90; step += 1) {
    const candidate = guess + step * 60_000
    const zp = getZonedParts(candidate, timezone)
    const observedWallUtc = Date.UTC(zp.year, zp.month - 1, zp.day, zp.hour, zp.minute, 0, 0)
    if (observedWallUtc >= targetWallUtc) return candidate
  }
  return guess
}

/**
 * Compute the next UTC epoch timestamp (ms) when `dailyTime` (`HH:MM`) occurs in `timezone`.
 * Advances to tomorrow when today's occurrence has already passed or `lastTriggeredDate === today`.
 */
export function computeNextDailyOccurrenceMs(
  dailyTime: string,
  timezone: string,
  nowMs: number,
  opts?: { lastTriggeredDate?: string },
): number | null {
  const targetMin = parseTimeMinutes(dailyTime)
  if (targetMin === null) return null
  const tz = timezone || 'UTC'
  const parts = getZonedParts(nowMs, tz)
  const todayDate = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
  const currentMin = parts.hour * 60 + parts.minute
  const targetHour = Math.floor(targetMin / 60)
  const targetMinute = targetMin % 60

  const useTomorrow = opts?.lastTriggeredDate === todayDate || currentMin >= targetMin
  const targetDay = useTomorrow
    ? addCalendarDays(parts.year, parts.month, parts.day, 1)
    : { year: parts.year, month: parts.month, day: parts.day }

  let nextMs = zonedWallClockToUtcMs(
    targetDay.year,
    targetDay.month,
    targetDay.day,
    targetHour,
    targetMinute,
    tz,
  )
  if (nextMs <= nowMs) {
    const nextDay = addCalendarDays(targetDay.year, targetDay.month, targetDay.day, 1)
    nextMs = zonedWallClockToUtcMs(
      nextDay.year,
      nextDay.month,
      nextDay.day,
      targetHour,
      targetMinute,
      tz,
    )
  }
  return nextMs
}

/** Parse a simple daily cron expression like `"0 22 * * *"` or `"30 9 * * *"` into `"HH:MM"`. */
export function parseDailyTimeFromCron(expression: string | undefined): string | null {
  if (!expression) return null
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const [minField, hourField, domField, monField, dowField] = fields
  if (domField !== '*' || monField !== '*' || dowField !== '*') return null
  if (!/^\d{1,2}$/.test(minField!) || !/^\d{1,2}$/.test(hourField!)) return null
  const m = Number(minField)
  const h = Number(hourField)
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}
