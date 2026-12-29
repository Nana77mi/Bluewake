export type TriggerEvent =
  | { kind: 'schedule' }
  | { kind: 'agent_idle'; sourceId: 'dsh' | 'codex' | 'agy'; refId: string }
  | { kind: 'file_burst'; root: string; fileCount: number; sampleFiles: string[] }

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
