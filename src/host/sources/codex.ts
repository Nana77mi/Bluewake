import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createId } from '../../shared/ids.js'
import { isPathWithinRoot, normalizeFsPath } from '../../shared/paths.js'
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

interface CodexRolloutCursor {
  offset: number
  mtimeMs: number
  sessionId?: string
  cwd?: string
  isSubagent?: boolean
}

interface CodexIndexEntry {
  threadName?: string
  updatedAt?: string
}

async function loadSessionIndex(rootDir: string): Promise<Map<string, CodexIndexEntry>> {
  const indexMap = new Map<string, CodexIndexEntry>()
  const indexPath = path.join(rootDir, 'session_index.jsonl')
  let raw: string
  try {
    raw = await fs.readFile(indexPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return indexMap
    }
    throw err
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const id =
        typeof parsed.id === 'string'
          ? parsed.id
          : typeof parsed.session_id === 'string'
            ? parsed.session_id
            : undefined
      if (!id) continue
      const threadName =
        typeof parsed.thread_name === 'string' ? parsed.thread_name.trim() : undefined
      const updatedAt = toIsoTimestamp(parsed.updated_at)
      indexMap.set(id, {
        ...(threadName ? { threadName } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      })
    } catch {
      // Skip malformed line
    }
  }
  return indexMap
}

async function collectRolloutFiles(
  sessionsDir: string,
  signal?: AbortSignal,
): Promise<Array<{ relKey: string; filePath: string; mtimeMs: number; size: number }>> {
  let sessionsReal: string
  try {
    sessionsReal = await fs.realpath(sessionsDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw err
  }

  const visitedDirs = new Set<string>([normalizeFsPath(sessionsReal)])
  const found: Array<{ relKey: string; filePath: string; mtimeMs: number; size: number }> = []

  async function walk(currentDir: string): Promise<void> {
    if (signal?.aborted) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }

    for (const entry of entries) {
      if (signal?.aborted) return
      const fullPath = path.join(currentDir, entry.name)
      let lstat: import('node:fs').Stats
      try {
        lstat = await fs.lstat(fullPath)
      } catch {
        continue
      }

      if (lstat.isSymbolicLink()) {
        let realTarget: string
        let realStat: import('node:fs').Stats
        try {
          realTarget = await fs.realpath(fullPath)
          if (!isPathWithinRoot(realTarget, sessionsReal)) continue
          realStat = await fs.stat(realTarget)
        } catch {
          continue
        }
        if (realStat.isDirectory()) {
          const norm = normalizeFsPath(realTarget)
          if (!visitedDirs.has(norm)) {
            visitedDirs.add(norm)
            await walk(realTarget)
          }
        } else if (realStat.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
          const relKey = path.relative(sessionsDir, fullPath).replaceAll('\\', '/')
          found.push({ relKey, filePath: fullPath, mtimeMs: realStat.mtimeMs, size: realStat.size })
        }
      } else if (lstat.isDirectory()) {
        let realDir: string
        try {
          realDir = await fs.realpath(fullPath)
        } catch {
          continue
        }
        const norm = normalizeFsPath(realDir)
        if (!visitedDirs.has(norm)) {
          visitedDirs.add(norm)
          await walk(fullPath)
        }
      } else if (lstat.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        const relKey = path.relative(sessionsDir, fullPath).replaceAll('\\', '/')
        found.push({ relKey, filePath: fullPath, mtimeMs: lstat.mtimeMs, size: lstat.size })
      }
    }
  }

  await walk(sessionsDir)
  return found
}

/**
 * Create the read-only Codex CLI (`~/.codex`) source adapter (`id: 'codex'`).
 * Joins `session_index.jsonl`, skips `parent_thread_id` subagents and excluded IDs,
 * and incrementally parses `response_item` and `event_msg(task_complete)` entries.
 */
export function createCodexSource(deps: {
  getExcludedIds: () => Set<string>
  defaultRootDir?: string
}): SourceAdapter {
  const defaultRoot = deps.defaultRootDir ?? path.join(os.homedir(), '.codex')

  return {
    id: 'codex',
    label: 'Codex',

    async detect(config) {
      const rootDir = resolveConfiguredRootDir(config, defaultRoot)
      const exists = await isExistingDirectory(rootDir)
      return exists
        ? { available: true, path: rootDir }
        : { available: false, path: rootDir, reason: 'Codex home directory not found' }
    },

    async collect({ cursor, config, limit = 20, since, signal }) {
      const nextCursor = cloneCursorRecord<CodexRolloutCursor>(cursor)
      if (signal?.aborted) {
        return { items: [], nextCursor }
      }

      const rootDir = resolveConfiguredRootDir(config, defaultRoot)
      const sessionsDir = path.join(rootDir, 'sessions')
      const [indexMap, rolloutFiles] = await Promise.all([
        loadSessionIndex(rootDir),
        collectRolloutFiles(sessionsDir, signal),
      ])

      const maxItems = Math.max(0, limit)
      if (maxItems === 0) {
        return { items: [], nextCursor }
      }

      rolloutFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const excludedIds = deps.getExcludedIds()
      const sinceMs = parseSinceMs(since)
      const items: ActivityItem[] = []

      for (const file of rolloutFiles) {
        if (signal?.aborted || items.length >= maxItems) break

        const prev = nextCursor[file.relKey]
        const prevOffset = prev?.offset ?? 0
        if (prev && prev.mtimeMs === file.mtimeMs && file.size === prevOffset) {
          continue
        }

        let inc: Awaited<ReturnType<typeof readAllJsonlIncremental>>
        try {
          inc = await readAllJsonlIncremental(file.filePath, prevOffset)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            continue
          }
          throw err
        }
        let sessionId = inc.truncated ? undefined : prev?.sessionId
        let cwd = inc.truncated ? undefined : prev?.cwd
        let isSubagent = inc.truncated ? false : Boolean(prev?.isSubagent)

        const extractedLines: string[] = []
        const speakerSegments: Array<{ speaker: 'user' | 'assistant' | 'tool'; text: string }> = []
        let firstUserText: string | undefined
        let latestUserText: string | undefined
        let latestTs: string | undefined

        for (const rawLine of inc.lines) {
          let entry: Record<string, unknown>
          try {
            entry = JSON.parse(rawLine) as Record<string, unknown>
          } catch {
            continue
          }
          if (!entry || typeof entry !== 'object') continue

          const payload =
            entry.payload && typeof entry.payload === 'object'
              ? (entry.payload as Record<string, unknown>)
              : undefined
          const entryTs = toIsoTimestamp(
            payload?.completed_at ?? payload?.timestamp ?? entry.timestamp ?? entry.created_at,
          )

          if (entry.type === 'session_meta' && payload) {
            const metaId =
              typeof payload.id === 'string'
                ? payload.id
                : typeof payload.session_id === 'string'
                  ? payload.session_id
                  : undefined
            if (metaId) sessionId = metaId
            if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
              cwd = payload.cwd.trim()
            }
            if (typeof payload.parent_thread_id === 'string' && payload.parent_thread_id.trim()) {
              isSubagent = true
            } else if (payload.parent_thread_id) {
              isSubagent = true
            }
          } else if (
            entry.type === 'response_item' &&
            payload?.type === 'message' &&
            (payload.role === 'user' || payload.role === 'assistant')
          ) {
            const text = extractTextContent(payload.content)
            if (text && !isTimestampBeforeCutoff(entryTs, sinceMs)) {
              if (payload.role === 'user') {
                if (!firstUserText) firstUserText = text
                latestUserText = text
              }
              speakerSegments.push({
                speaker: payload.role,
                text: truncateText(text, 400),
              })
              extractedLines.push(
                `${payload.role === 'user' ? 'User' : 'Assistant'}: ${text}`,
              )
              if (entryTs) latestTs = entryTs
            }
          } else if (entry.type === 'event_msg' && payload?.type === 'task_complete') {
            const lastMsg =
              typeof payload.last_agent_message === 'string'
                ? payload.last_agent_message.trim()
                : ''
            if (lastMsg && !isTimestampBeforeCutoff(entryTs, sinceMs)) {
              extractedLines.push(`Assistant: ${lastMsg}`)
              speakerSegments.push({
                speaker: 'assistant',
                text: truncateText(lastMsg, 400),
              })
              if (entryTs) latestTs = entryTs
            }
          }
        }

        nextCursor[file.relKey] = {
          offset: inc.nextOffset,
          mtimeMs: inc.mtimeMs,
          ...(sessionId ? { sessionId } : {}),
          ...(cwd ? { cwd } : {}),
          isSubagent,
        }

        if (isSubagent) continue
        if (sessionId && excludedIds.has(sessionId)) continue
        if (extractedLines.length === 0) continue

        const indexed = sessionId ? indexMap.get(sessionId) : undefined
        const title =
          indexed?.threadName ||
          (firstUserText ? firstNonEmptyLine(firstUserText) : undefined) ||
          path.basename(file.filePath, '.jsonl')
        const timestamp = latestTs ?? indexed?.updatedAt ?? new Date(inc.mtimeMs).toISOString()
        const safeWorkspacePath =
          cwd && !/(?:^|[\\/])(?:transcript\.jsonl|rollout-[^\\/]*\.jsonl)$/i.test(cwd)
            ? cwd
            : undefined

        items.push({
          id: createId('act'),
          sourceId: 'codex',
          sourceRef: `codex:${sessionId ?? file.relKey}`,
          timestamp,
          title,
          summary: truncateText(latestUserText ?? extractedLines[extractedLines.length - 1]!, 200),
          rawExcerpt: truncateText(extractedLines.join('\n'), MAX_SOURCE_EXCERPT_CHARS),
          urlOrPath: file.filePath,
          ...(cwd ? { project: cwd } : {}),
          kind: 'session',
          metadata: {
            ...(sessionId ? { sessionId } : {}),
            ...(cwd ? { cwd } : {}),
            ...(safeWorkspacePath ? { workspacePath: safeWorkspacePath } : {}),
            file: file.relKey,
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
