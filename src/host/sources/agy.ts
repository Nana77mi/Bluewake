import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createId } from '../../shared/ids.js'
import type { ActivityItem, SourceAdapter } from '../../shared/schemas.js'
import {
  cloneCursorRecord,
  extractTextContent,
  firstNonEmptyLine,
  isExistingDirectory,
  isTimestampBeforeCutoff,
  MAX_SOURCE_EXCERPT_CHARS,
  parseSinceMs,
  readAllJsonlIncremental,
  resolveConfiguredRootDir,
  toIsoTimestamp,
  truncateText,
} from './index.js'

interface AgyConversationCursor {
  offset: number
  mtimeMs: number
  isUserConversation?: boolean
  title?: string
}

interface AgyTranscriptEntry {
  type?: unknown
  source?: unknown
  content?: unknown
  thinking?: unknown
  tool_calls?: unknown
  timestamp?: unknown
  created_at?: unknown
  time?: unknown
}

function hasAgyToolCalls(toolCalls: unknown): boolean {
  if (Array.isArray(toolCalls)) {
    return toolCalls.length > 0
  }
  return Boolean(toolCalls)
}

/**
 * Create the read-only Antigravity (`~/.gemini/antigravity/brain`) source adapter (`id: 'agy'`).
 * Never reads `.db` files; incrementally reads `.system_generated/logs/transcript.jsonl`
 * and skips subagent directories lacking explicit user input.
 */
export function createAgySource(deps: {
  getExcludedIds: () => Set<string>
  defaultRootDir?: string
}): SourceAdapter {
  const defaultRoot =
    deps.defaultRootDir ?? path.join(os.homedir(), '.gemini', 'antigravity', 'brain')

  return {
    id: 'agy',
    label: 'Antigravity',

    async detect(config) {
      const rootDir = resolveConfiguredRootDir(config, defaultRoot)
      const exists = await isExistingDirectory(rootDir)
      return exists
        ? { available: true, path: rootDir }
        : {
            available: false,
            path: rootDir,
            reason: 'Antigravity brain directory not found',
          }
    },

    async collect({ cursor, config, limit = 20, since, signal }) {
      const nextCursor = cloneCursorRecord<AgyConversationCursor>(cursor)
      if (signal?.aborted) {
        return { items: [], nextCursor }
      }

      const rootDir = resolveConfiguredRootDir(config, defaultRoot)
      let dirEntries: import('node:fs').Dirent[]
      try {
        dirEntries = await fs.readdir(rootDir, { withFileTypes: true })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { items: [], nextCursor }
        }
        throw err
      }

      const excludedIds = deps.getExcludedIds()
      const sinceMs = parseSinceMs(since)

      const candidates: Array<{
        convId: string
        transcriptPath: string
        mtimeMs: number
        size: number
      }> = []

      // Only examine subdirectories; never inspect .db or other root files.
      for (const entry of dirEntries) {
        if (!entry.isDirectory()) continue
        if (excludedIds.has(entry.name)) continue

        const transcriptPath = path.join(
          rootDir,
          entry.name,
          '.system_generated',
          'logs',
          'transcript.jsonl',
        )
        try {
          const stat = await fs.stat(transcriptPath)
          if (!stat.isFile()) continue
          candidates.push({
            convId: entry.name,
            transcriptPath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          })
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err
          }
        }
      }

      const maxItems = Math.max(0, limit)
      if (maxItems === 0) {
        return { items: [], nextCursor }
      }

      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const items: ActivityItem[] = []

      for (const candidate of candidates) {
        if (signal?.aborted || items.length >= maxItems) break

        const { convId, transcriptPath, mtimeMs, size } = candidate
        const prev = nextCursor[convId]
        const prevOffset = prev?.offset ?? 0

        if (prev && prev.mtimeMs === mtimeMs && size === prevOffset) {
          continue
        }

        let inc: Awaited<ReturnType<typeof readAllJsonlIncremental>>
        try {
          inc = await readAllJsonlIncremental(transcriptPath, prevOffset)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            continue
          }
          throw err
        }
        let isUserConversation = inc.truncated ? false : Boolean(prev?.isUserConversation)
        let title = inc.truncated ? undefined : prev?.title

        const extractedLines: string[] = []
        const speakerSegments: Array<{ speaker: 'user' | 'assistant' | 'tool'; text: string }> = []
        let latestUserText: string | undefined
        let latestTs: string | undefined

        for (const rawLine of inc.lines) {
          let entry: AgyTranscriptEntry
          try {
            entry = JSON.parse(rawLine) as AgyTranscriptEntry
          } catch {
            continue
          }
          if (!entry || typeof entry !== 'object') continue

          const entryTs = toIsoTimestamp(entry.timestamp ?? entry.created_at ?? entry.time)

          if (entry.type === 'USER_INPUT' && entry.source === 'USER_EXPLICIT') {
            isUserConversation = true
            const text = extractTextContent(entry.content)
            if (text) {
              if (!title) {
                title = firstNonEmptyLine(text)
              }
              if (!isTimestampBeforeCutoff(entryTs, sinceMs)) {
                extractedLines.push(`User: ${text}`)
                speakerSegments.push({ speaker: 'user', text: truncateText(text, 400) })
                latestUserText = text
                if (entryTs) latestTs = entryTs
              }
            }
          } else if (
            entry.type === 'PLANNER_RESPONSE' &&
            typeof entry.content === 'string' &&
            !hasAgyToolCalls(entry.tool_calls)
          ) {
            const text = entry.content.trim()
            if (text && !isTimestampBeforeCutoff(entryTs, sinceMs)) {
              extractedLines.push(`Assistant: ${text}`)
              speakerSegments.push({ speaker: 'assistant', text: truncateText(text, 400) })
              if (entryTs) latestTs = entryTs
            }
          }
        }

        nextCursor[convId] = {
          offset: inc.nextOffset,
          mtimeMs: inc.mtimeMs,
          isUserConversation,
          ...(title ? { title } : {}),
        }

        if (!isUserConversation || extractedLines.length === 0) {
          continue
        }

        const itemTs = latestTs ?? new Date(inc.mtimeMs).toISOString()
        const rawExcerpt = truncateText(extractedLines.join('\n'), MAX_SOURCE_EXCERPT_CHARS)

        items.push({
          id: createId('act'),
          sourceId: 'agy',
          sourceRef: `agy:${convId}`,
          timestamp: itemTs,
          title: title ?? `Antigravity ${convId}`,
          summary: truncateText(latestUserText ?? extractedLines[extractedLines.length - 1]!, 200),
          rawExcerpt,
          urlOrPath: transcriptPath,
          kind: 'session',
          metadata: {
            sessionId: convId,
            conversationId: convId,
            offset: inc.nextOffset,
            speakerSegments: speakerSegments.slice(-20),
            isTranscriptLogPath: true,
          },
        })
      }

      return { items, nextCursor }
    },
  }
}
