import { createId } from '../../shared/ids.js'
import type { ActivityItem, SourceAdapter } from '../../shared/schemas.js'
import {
  cloneCursorRecord,
  extractTextContent,
  firstNonEmptyLine,
  isTimestampBeforeCutoff,
  MAX_SOURCE_EXCERPT_CHARS,
  parseSinceMs,
  toIsoTimestamp,
  truncateText,
} from './index.js'

export interface DshSessionSummaryLike {
  id?: string
  sessionId?: string
  origin?: string
  cwd?: string
  updatedAt?: string | number
  createdAt?: string | number
  title?: string
}

export interface DshSessionEventLike {
  seq: number
  time?: number | string
  timestamp?: number | string
  type?: string
  role?: string
  text?: string
  content?: unknown
  message?: unknown
  [key: string]: unknown
}

export interface DshSessionDetailLike {
  session: DshSessionSummaryLike
  inheritedEventCount?: number
  events: DshSessionEventLike[]
}

export interface DshSessionQueryLike {
  filterSessions(filters: unknown[], signal?: AbortSignal): Promise<DshSessionSummaryLike[]>
  readSession(sessionId: string): Promise<DshSessionDetailLike>
  readTitle?(sessionId: string): Promise<string | undefined>
}

export interface DshSessionPersistenceLike {
  list(): Promise<DshSessionSummaryLike[]> | DshSessionSummaryLike[]
}

interface DshSessionCursor {
  lastSeq: number
  updatedAt: string
}

const EXCLUDED_ORIGINS = new Set(['subagent', 'side'])
const USER_EVENT_TYPES = new Set(['user', 'user_message', 'message/user', 'input'])
const ASSISTANT_EVENT_TYPES = new Set([
  'assistant',
  'assistant_message',
  'message/assistant',
  'output',
])

function resolveEventRoleAndText(
  event: DshSessionEventLike,
): { role: 'user' | 'assistant'; text: string } | null {
  const rawType = typeof event.type === 'string' ? event.type.toLowerCase() : ''
  const rawRole = typeof event.role === 'string' ? event.role.toLowerCase() : ''
  const msgObj =
    event.message && typeof event.message === 'object'
      ? (event.message as Record<string, unknown>)
      : null
  const msgRole =
    msgObj && typeof msgObj.role === 'string' ? msgObj.role.toLowerCase() : ''

  let role: 'user' | 'assistant' | null = null
  if (rawRole === 'user' || msgRole === 'user' || USER_EVENT_TYPES.has(rawType)) {
    role = 'user'
  } else if (
    rawRole === 'assistant' ||
    msgRole === 'assistant' ||
    ASSISTANT_EVENT_TYPES.has(rawType)
  ) {
    role = 'assistant'
  }

  if (!role) return null

  const text =
    (typeof event.text === 'string' ? event.text.trim() : '') ||
    extractTextContent(event.content) ||
    (msgObj ? extractTextContent(msgObj.text ?? msgObj.content) : '')

  if (!text) return null
  return { role, text }
}

function isExcludedOrigin(origin: string | undefined): boolean {
  return typeof origin === 'string' && EXCLUDED_ORIGINS.has(origin)
}

/**
 * Create the read-only DSH session source adapter (`id: 'dsh'`).
 * Never touches `.v4.jsonl.zstd` directly; reads via `sessionQuery` or falls back to
 * `sessionPersistence.list()` metadata when `sessionQuery` is unavailable.
 */
export function createDshSource(deps: {
  getSessionQuery: () => DshSessionQueryLike | undefined
  getSessionPersistence: () => DshSessionPersistenceLike | undefined
  getExcludedSessionIds: () => Set<string>
}): SourceAdapter {
  return {
    id: 'dsh',
    label: 'DeepSeek Harness',

    async detect() {
      const available = Boolean(deps.getSessionQuery() || deps.getSessionPersistence())
      return available
        ? { available: true }
        : { available: false, reason: 'DSH session query and persistence services unavailable' }
    },

    async collect({ cursor, limit = 20, since, signal }) {
      const nextCursor = cloneCursorRecord<DshSessionCursor>(cursor)
      if (signal?.aborted) {
        return { items: [], nextCursor }
      }

      const sessionQuery = deps.getSessionQuery()
      const sessionPersistence = deps.getSessionPersistence()
      if (!sessionQuery && !sessionPersistence) {
        return { items: [], nextCursor }
      }

      const excludedIds = deps.getExcludedSessionIds()
      const sinceMs = parseSinceMs(since)
      const rawSessions = sessionQuery
        ? await sessionQuery.filterSessions([], signal)
        : await Promise.resolve(sessionPersistence!.list())

      const candidates = rawSessions
        .map((entry) => {
          const id = entry.id ?? entry.sessionId
          const updatedAt = toIsoTimestamp(entry.updatedAt) ?? toIsoTimestamp(entry.createdAt)
          return { entry, id, updatedAt }
        })
        .filter((item): item is { entry: DshSessionSummaryLike; id: string; updatedAt: string | undefined } => {
          if (!item.id) return false
          if (excludedIds.has(item.id)) return false
          if (isExcludedOrigin(item.entry.origin)) return false
          if (isTimestampBeforeCutoff(item.updatedAt, sinceMs)) return false
          return true
        })
        .sort((a, b) => {
          const aMs = a.updatedAt ? Date.parse(a.updatedAt) : 0
          const bMs = b.updatedAt ? Date.parse(b.updatedAt) : 0
          return bMs - aMs
        })
        .slice(0, Math.max(0, limit))

      const items: ActivityItem[] = []

      for (const candidate of candidates) {
        if (signal?.aborted) break

        const { id, entry } = candidate
        const prev = nextCursor[id]

        if (sessionQuery) {
          const detail = await sessionQuery.readSession(id)
          const sessionInfo = detail.session ?? {}
          if (isExcludedOrigin(sessionInfo.origin)) continue
          const resolvedId = sessionInfo.id ?? sessionInfo.sessionId ?? id
          if (excludedIds.has(resolvedId)) continue

          const prevLastSeq = prev?.lastSeq ?? -1
          let maxSeq = prevLastSeq
          const extractedLines: string[] = []
          let latestEventTs: string | undefined
          let firstUserText: string | undefined

          for (const ev of detail.events) {
            if (typeof ev.seq !== 'number' || ev.seq <= prevLastSeq) {
              continue
            }
            if (ev.seq > maxSeq) {
              maxSeq = ev.seq
            }
            const evTs = toIsoTimestamp(ev.time ?? ev.timestamp)
            if (isTimestampBeforeCutoff(evTs, sinceMs)) {
              continue
            }
            const parsed = resolveEventRoleAndText(ev)
            if (!parsed) continue
            if (parsed.role === 'user' && !firstUserText) {
              firstUserText = parsed.text
            }
            extractedLines.push(
              `${parsed.role === 'user' ? 'User' : 'Assistant'}: ${parsed.text}`,
            )
            if (evTs) {
              latestEventTs = evTs
            }
          }

          const updatedAt =
            latestEventTs ??
            toIsoTimestamp(sessionInfo.updatedAt) ??
            candidate.updatedAt ??
            new Date().toISOString()

          if (maxSeq > prevLastSeq) {
            nextCursor[id] = { lastSeq: maxSeq, updatedAt }
          }

          if (extractedLines.length === 0) {
            continue
          }

          const resolvedTitle =
            sessionInfo.title?.trim() ||
            entry.title?.trim() ||
            (await sessionQuery.readTitle?.(id))?.trim() ||
            (firstUserText ? firstNonEmptyLine(firstUserText) : undefined) ||
            `DSH session ${id}`

          const rawExcerpt = truncateText(extractedLines.join('\n'), MAX_SOURCE_EXCERPT_CHARS)
          const cwd = sessionInfo.cwd ?? entry.cwd

          items.push({
            id: createId('act'),
            sourceId: 'dsh',
            sourceRef: `dsh:${id}`,
            timestamp: updatedAt,
            title: resolvedTitle,
            summary: truncateText(extractedLines[extractedLines.length - 1]!, 200),
            rawExcerpt,
            project: cwd,
            kind: 'session',
            metadata: {
              sessionId: id,
              lastSeq: maxSeq,
              ...(cwd ? { cwd } : {}),
            },
          })
        } else {
          const stampKey = candidate.updatedAt ?? 'undated'
          if (prev && prev.updatedAt === stampKey) {
            continue
          }

          nextCursor[id] = {
            lastSeq: prev?.lastSeq ?? 0,
            updatedAt: stampKey,
          }

          const updatedAt = candidate.updatedAt ?? new Date().toISOString()
          const title = entry.title?.trim() || `DSH session ${id}`
          items.push({
            id: createId('act'),
            sourceId: 'dsh',
            sourceRef: `dsh:${id}`,
            timestamp: updatedAt,
            title,
            summary: entry.cwd ? `Session activity in ${entry.cwd}` : 'Session updated',
            project: entry.cwd,
            kind: 'session_meta',
            metadata: {
              sessionId: id,
              metadataOnly: true,
              ...(entry.cwd ? { cwd: entry.cwd } : {}),
            },
          })
        }
      }

      return { items, nextCursor }
    },
  }
}
