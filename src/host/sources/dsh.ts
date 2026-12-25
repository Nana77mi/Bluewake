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
const TOOL_EVENT_TYPES = new Set(['tool', 'tool_call', 'tool_result', 'message/tool'])

function resolveEventRoleAndText(
  event: DshSessionEventLike,
): { role: 'user' | 'assistant' | 'tool'; text: string } | null {
  const rawType = typeof event.type === 'string' ? event.type.toLowerCase() : ''
  const rawRole = typeof event.role === 'string' ? event.role.toLowerCase() : ''
  const msgObj =
    event.message && typeof event.message === 'object'
      ? (event.message as Record<string, unknown>)
      : null
  const msgRole =
    msgObj && typeof msgObj.role === 'string' ? msgObj.role.toLowerCase() : ''

  let role: 'user' | 'assistant' | 'tool' | null = null
  if (rawRole === 'user' || msgRole === 'user' || USER_EVENT_TYPES.has(rawType)) {
    role = 'user'
  } else if (
    rawRole === 'assistant' ||
    msgRole === 'assistant' ||
    ASSISTANT_EVENT_TYPES.has(rawType)
  ) {
    role = 'assistant'
  } else if (rawRole === 'tool' || msgRole === 'tool' || TOOL_EVENT_TYPES.has(rawType)) {
    role = 'tool'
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

function resolveWorkspacePath(rawCwd: unknown): { cwd?: string; workspacePath?: string } {
  const cwd = typeof rawCwd === 'string' && rawCwd.trim() ? rawCwd.trim() : undefined
  if (!cwd) return {}
  const isTranscriptLog = /(?:^|[\\/])(?:transcript\.jsonl|rollout-[^\\/]*\.jsonl)$/i.test(cwd)
  return isTranscriptLog ? { cwd } : { cwd, workspacePath: cwd }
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
          const speakerSegments: Array<{ speaker: 'user' | 'assistant' | 'tool'; text: string }> = []
          let latestEventTs: string | undefined
          let firstUserText: string | undefined
          let latestUserText: string | undefined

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
            speakerSegments.push({
              speaker: parsed.role,
              text: truncateText(parsed.text, 400),
            })
            if (parsed.role === 'user') {
              if (!firstUserText) firstUserText = parsed.text
              latestUserText = parsed.text
              extractedLines.push(`User: ${parsed.text}`)
            } else if (parsed.role === 'assistant') {
              extractedLines.push(`Assistant: ${parsed.text}`)
            }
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
          const { cwd, workspacePath } = resolveWorkspacePath(sessionInfo.cwd ?? entry.cwd)

          items.push({
            id: createId('act'),
            sourceId: 'dsh',
            sourceRef: `dsh:${id}`,
            timestamp: updatedAt,
            title: resolvedTitle,
            summary: truncateText(latestUserText ?? extractedLines[extractedLines.length - 1]!, 200),
            rawExcerpt,
            project: cwd,
            kind: 'session',
            metadata: {
              sessionId: id,
              lastSeq: maxSeq,
              ...(cwd ? { cwd } : {}),
              ...(workspacePath ? { workspacePath } : {}),
              speakerSegments: speakerSegments.slice(-20),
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
          const { cwd, workspacePath } = resolveWorkspacePath(entry.cwd)
          items.push({
            id: createId('act'),
            sourceId: 'dsh',
            sourceRef: `dsh:${id}`,
            timestamp: updatedAt,
            title,
            summary: cwd ? `Session activity in ${cwd}` : 'Session updated',
            project: cwd,
            kind: 'session_meta',
            metadata: {
              sessionId: id,
              metadataOnly: true,
              ...(cwd ? { cwd } : {}),
              ...(workspacePath ? { workspacePath } : {}),
            },
          })
        }
      }

      return { items, nextCursor }
    },
  }
}
