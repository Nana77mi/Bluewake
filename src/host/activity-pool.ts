import fs from 'node:fs/promises'
import path from 'node:path'
import { M2_DEFAULTS } from '../shared/constants.js'
import { sha256Hex } from '../shared/ids.js'
import {
  activityItemSchema,
  resolveM2Settings,
  type ActivityItem,
  type SourceAdapter,
} from '../shared/schemas.js'
import { formatDateInTimezone } from './budget.js'
import { compileRedactor, isActivityExcluded } from './redaction.js'
import type { ExtensionRegistry } from './registry.js'
import { atomicWriteFile, type DafeiyuStore } from './storage.js'

const ACTIVITY_FILENAME_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

function isValidCalendarDate(dateStr: string): boolean {
  const parts = dateStr.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) {
    return false
  }
  const [year, month, day] = parts
  const dt = new Date(Date.UTC(year!, month! - 1, day!))
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month! - 1 &&
    dt.getUTCDate() === day
  )
}

function subtractCalendarDays(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(year!, month! - 1, day! - Math.max(0, Math.floor(days))))
  const yy = String(dt.getUTCFullYear()).padStart(4, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function resolveActivityDate(timestamp: string, timezone: string): string {
  const parsedMs = Date.parse(timestamp)
  const effectiveMs = Number.isFinite(parsedMs) ? parsedMs : Date.now()
  return formatDateInTimezone(effectiveMs, timezone)
}

function parseActivityJsonl(raw: string): ActivityItem[] {
  const items: ActivityItem[] = []
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = activityItemSchema.safeParse(JSON.parse(trimmed))
      if (parsed.success) {
        items.push(parsed.data)
      }
    } catch {
      // Skip malformed JSONL lines safely
    }
  }
  return items
}

function extractSeenKeys(cursor: unknown): string[] {
  if (!cursor || typeof cursor !== 'object') return []
  const raw = (cursor as { seenKeys?: unknown }).seenKeys
  if (!Array.isArray(raw)) return []
  return raw.filter((v): v is string => typeof v === 'string')
}

function extractLastDate(cursor: unknown): string | null {
  if (!cursor || typeof cursor !== 'object') return null
  const raw = (cursor as { lastDate?: unknown }).lastDate
  return typeof raw === 'string' ? raw : null
}

/** Compute deterministic content hash and deduplication key for an `ActivityItem`. */
export function computeActivityDedupKey(item: ActivityItem): {
  contentHash: string
  key: string
} {
  const contentHash = sha256Hex(
    `${item.title}\n${item.summary}\n${item.rawExcerpt ?? ''}`,
  )
  const key = `${item.sourceRef}|${item.timestamp}|${contentHash}`
  return { contentHash, key }
}

/** Shared 30-day deduplicated JSONL activity pool with per-watcher consumption watermarks. */
export class ActivityPool {
  private readonly dateLocks = new Map<string, Promise<void>>()

  constructor(private readonly store: DafeiyuStore) {}

  private async withDateLock<T>(date: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.dateLocks.get(date) ?? Promise.resolve()
    const op = prev.then(fn, fn)
    const settled = op.then(
      () => undefined,
      () => undefined,
    )
    this.dateLocks.set(date, settled)
    try {
      return await op
    } finally {
      if (this.dateLocks.get(date) === settled) {
        this.dateLocks.delete(date)
      }
    }
  }

  /** Append items into date-partitioned JSONL files, deduplicating across existing and batch items. */
  async append(
    items: readonly ActivityItem[],
    timezone: string,
  ): Promise<{ written: number; deduplicated: number; byDate: Record<string, number> }> {
    if (items.length === 0) {
      return { written: 0, deduplicated: 0, byDate: {} }
    }

    const grouped = new Map<string, ActivityItem[]>()
    for (const item of items) {
      const date = resolveActivityDate(item.timestamp, timezone)
      let bucket = grouped.get(date)
      if (!bucket) {
        bucket = []
        grouped.set(date, bucket)
      }
      bucket.push(item)
    }

    let written = 0
    let deduplicated = 0
    const byDate: Record<string, number> = {}

    await Promise.all(
      Array.from(grouped.entries()).map(([date, batch]) =>
        this.withDateLock(date, async () => {
          const filePath = this.store.paths.activityFile(date)
          let existingRaw = ''
          try {
            existingRaw = await fs.readFile(filePath, 'utf8')
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw err
            }
          }

          const seenKeys = new Set<string>()
          for (const existingItem of parseActivityJsonl(existingRaw)) {
            seenKeys.add(computeActivityDedupKey(existingItem).key)
          }

          const linesToAppend: string[] = []
          let dateWritten = 0
          let dateDeduplicated = 0

          for (const item of batch) {
            const { contentHash, key } = computeActivityDedupKey(item)
            if (seenKeys.has(key)) {
              dateDeduplicated += 1
              continue
            }
            seenKeys.add(key)
            const persisted: ActivityItem = { ...item, contentHash }
            linesToAppend.push(`${JSON.stringify(persisted)}\n`)
            dateWritten += 1
          }

          if (linesToAppend.length > 0) {
            await fs.mkdir(this.store.paths.activityDir, { recursive: true })
            const prefix =
              existingRaw.length === 0
                ? ''
                : existingRaw.endsWith('\n')
                  ? existingRaw
                  : `${existingRaw}\n`
            await atomicWriteFile(filePath, `${prefix}${linesToAppend.join('')}`)
          }

          written += dateWritten
          deduplicated += dateDeduplicated
          if (dateWritten > 0) {
            byDate[date] = dateWritten
          }
        }),
      ),
    )

    return { written, deduplicated, byDate }
  }

  /** Read all valid `ActivityItem` entries stored for a given `YYYY-MM-DD` date. */
  async readDate(date: string): Promise<ActivityItem[]> {
    const filePath = this.store.paths.activityFile(date)
    try {
      const raw = await fs.readFile(filePath, 'utf8')
      return parseActivityJsonl(raw)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return []
      }
      throw err
    }
  }

  /** Check whether an activity file exists on disk for the given `YYYY-MM-DD` date. */
  async hasDate(date: string): Promise<boolean> {
    const filePath = this.store.paths.activityFile(date)
    try {
      await fs.access(filePath)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }
      throw err
    }
  }

  /**
   * Read unconsumed items across `dates` for `watcherId`.
   * Watermark (`pool:watcher:${watcherId}`) is only persisted when the returned `commit()` is called.
   * When `maxItems` is specified, stops collecting at `maxItems` so remaining items stay unconsumed for later runs.
   */
  async readUnconsumedForWatcher(
    watcherId: string,
    dates: readonly string[],
    timezone: string,
    maxItems?: number,
  ): Promise<{ items: ActivityItem[]; commit: () => Promise<void> }> {
    const scopeKey = `watcher:${watcherId}`
    const cursorKey = `pool:${scopeKey}`
    const existing = this.store.table('source_cursors').get(cursorKey)
    const seenKeys = new Set<string>(extractSeenKeys(existing?.cursor))
    const existingLastDate = extractLastDate(existing?.cursor)

    const limit =
      maxItems !== undefined && maxItems >= 0 ? Math.floor(maxItems) : Number.POSITIVE_INFINITY
    const items: ActivityItem[] = []
    const newlySeenKeys: string[] = []

    for (const date of dates) {
      if (items.length >= limit) {
        break
      }
      const dayItems = await this.readDate(date)
      for (const item of dayItems) {
        if (items.length >= limit) {
          break
        }
        const { key } = computeActivityDedupKey(item)
        if (seenKeys.has(key)) {
          continue
        }
        seenKeys.add(key)
        newlySeenKeys.push(key)
        items.push(item)
      }
    }

    const lastDate =
      items.length > 0
        ? resolveActivityDate(items[items.length - 1]!.timestamp, timezone)
        : dates.length > 0
          ? dates[dates.length - 1]!
          : existingLastDate ?? formatDateInTimezone(Date.now(), timezone)

    const commit = async (): Promise<void> => {
      const latest = this.store.table('source_cursors').get(cursorKey)
      const latestKeys = extractSeenKeys(latest?.cursor)
      const merged = Array.from(new Set([...latestKeys, ...newlySeenKeys]))
      const trimmed = merged.slice(-M2_DEFAULTS.poolSeenKeyLimit)
      const updatedAt = new Date().toISOString()

      await this.store.table('source_cursors').put(cursorKey, {
        sourceId: 'pool',
        scopeKey,
        cursor: {
          lastDate,
          seenKeys: trimmed,
          updatedAt,
        },
        updatedAt,
        lastItemCount: items.length,
      })
    }

    return { items, commit }
  }

  /** Delete `YYYY-MM-DD.jsonl` files strictly older than `retentionDays`, ignoring non-date entries. */
  async pruneExpired(
    retentionDays: number,
    nowMs: number,
    timezone: string,
  ): Promise<string[]> {
    const today = formatDateInTimezone(nowMs, timezone)
    const cutoffDate = subtractCalendarDays(today, retentionDays)

    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(this.store.paths.activityDir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return []
      }
      throw err
    }

    const deleted: string[] = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const match = ACTIVITY_FILENAME_RE.exec(entry.name)
      if (!match) continue
      const fileDate = match[1]!
      if (!isValidCalendarDate(fileDate)) continue
      if (fileDate < cutoffDate) {
        const target = path.join(this.store.paths.activityDir, entry.name)
        try {
          await fs.unlink(target)
          deleted.push(entry.name)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err
          }
        }
      }
    }

    return deleted.sort()
  }
}

export type CollectSourceResultEntry = {
  collected: number
  written: number
  deduplicated: number
  skippedDisabled?: boolean
  error?: string
}

export type CollectSourcesResult = {
  items: ActivityItem[]
  bySource: Record<string, CollectSourceResultEntry>
}

/**
 * Collect items from registered `SourceAdapter`s, enforcing `enabledSources[id] === true`,
 * secret redaction, exclusions, per-source error isolation, and optional `ActivityPool` persistence.
 */
export async function collectSources(opts: {
  store: DafeiyuStore
  registry: ExtensionRegistry<SourceAdapter>
  pool: ActivityPool
  scopeKey: string
  sourceIds?: readonly string[]
  sourceOverrides?: Record<string, { config?: Record<string, unknown>; exclude?: string[] }>
  limit?: number
  since?: string
  signal?: AbortSignal
  writeToPool?: boolean
}): Promise<CollectSourcesResult> {
  const settings = opts.store.getSettings()
  const m2 = resolveM2Settings(settings)
  const redactor = compileRedactor(m2.redactionPatterns)

  const targetIds =
    opts.sourceIds !== undefined
      ? Array.from(new Set(opts.sourceIds))
      : opts.registry.list().map((adapter) => adapter.id)

  const collectedItems: ActivityItem[] = []
  const bySource: Record<string, CollectSourceResultEntry> = {}

  for (const sourceId of targetIds) {
    if (opts.signal?.aborted) {
      break
    }

    // Hard privacy gate: disabled/unconfigured sources never execute or touch cursors
    if (settings.enabledSources[sourceId] !== true) {
      bySource[sourceId] = {
        collected: 0,
        written: 0,
        deduplicated: 0,
        skippedDisabled: true,
      }
      continue
    }

    const adapter = opts.registry.get(sourceId)
    if (!adapter) {
      bySource[sourceId] = {
        collected: 0,
        written: 0,
        deduplicated: 0,
        error: `Source adapter "${sourceId}" is not registered`,
      }
      continue
    }

    const cursorKey = `${sourceId}:${opts.scopeKey}`
    const existingRecord = opts.store.table('source_cursors').get(cursorKey)
    const prevCursor = existingRecord?.cursor

    const baseConfig = m2.sourceConfigs[sourceId]
    const override = opts.sourceOverrides?.[sourceId]
    const mergedConfig =
      baseConfig || override?.config
        ? { ...(baseConfig ?? {}), ...(override?.config ?? {}) }
        : undefined

    const baseExclude = Array.isArray(baseConfig?.exclude)
      ? baseConfig.exclude.filter((v): v is string => typeof v === 'string')
      : []
    const excludeRules = [...baseExclude, ...(override?.exclude ?? [])]

    try {
      const { items: rawItems, nextCursor } = await adapter.collect({
        cursor: prevCursor,
        config: mergedConfig,
        limit: opts.limit,
        since: opts.since,
        signal: opts.signal,
      })

      const safeItems: ActivityItem[] = []
      for (const rawItem of rawItems) {
        if (isActivityExcluded(rawItem, excludeRules)) {
          continue
        }
        safeItems.push(redactor.redactItem(rawItem))
      }

      let written = 0
      let deduplicated = 0
      if (opts.writeToPool !== false && safeItems.length > 0) {
        const appendResult = await opts.pool.append(safeItems, settings.timezone)
        written = appendResult.written
        deduplicated = appendResult.deduplicated
      }

      await opts.store.table('source_cursors').put(cursorKey, {
        sourceId,
        scopeKey: opts.scopeKey,
        cursor: nextCursor ?? null,
        updatedAt: new Date().toISOString(),
        lastItemCount: safeItems.length,
      })

      collectedItems.push(...safeItems)
      bySource[sourceId] = {
        collected: safeItems.length,
        written,
        deduplicated,
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      await opts.store.table('source_cursors').put(cursorKey, {
        sourceId,
        scopeKey: opts.scopeKey,
        cursor: prevCursor ?? null,
        updatedAt: new Date().toISOString(),
        lastItemCount: existingRecord?.lastItemCount ?? 0,
        lastError: errorMessage,
      })

      bySource[sourceId] = {
        collected: 0,
        written: 0,
        deduplicated: 0,
        error: errorMessage,
      }
    }
  }

  return {
    items: collectedItems,
    bySource,
  }
}
