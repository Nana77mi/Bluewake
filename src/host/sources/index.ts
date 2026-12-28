import fs from 'node:fs/promises'
import path from 'node:path'
import type { SourceAdapter } from '../../shared/schemas.js'
import type { SubprocessRunner } from '../subprocess.js'
import { createAgySource } from './agy.js'
import { createCodexSource } from './codex.js'
import {
  createDshSource,
  type DshSessionPersistenceLike,
  type DshSessionQueryLike,
} from './dsh.js'
import { createFolderSource } from './folder.js'
import { createGithubSource } from './github.js'

export const MAX_SOURCE_EXCERPT_CHARS = 1200

export interface IncrementalJsonlResult {
  lines: string[]
  nextOffset: number
  truncated: boolean
  size: number
  mtimeMs: number
}

/**
 * Incrementally read complete `\n`-terminated UTF-8 lines from `filePath` starting at byte `offset`.
 * Resets to byte `0` with `truncated: true` if `file.size < offset`, and never advances
 * `nextOffset` past an unterminated trailing line.
 */
export async function readJsonlIncremental(
  filePath: string,
  offset: number,
  maxBytes: number = 2 * 1024 * 1024,
): Promise<IncrementalJsonlResult> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
    const truncated = stat.size < safeOffset
    const startOffset = truncated ? 0 : safeOffset

    if (stat.size <= startOffset || maxBytes <= 0) {
      return {
        lines: [],
        nextOffset: startOffset,
        truncated,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
    }

    const bytesToRead = Math.min(stat.size - startOffset, maxBytes)
    const buf = Buffer.allocUnsafe(bytesToRead)
    let totalRead = 0
    while (totalRead < bytesToRead) {
      const { bytesRead } = await handle.read(
        buf,
        totalRead,
        bytesToRead - totalRead,
        startOffset + totalRead,
      )
      if (bytesRead === 0) break
      totalRead += bytesRead
    }

    const chunk = buf.subarray(0, totalRead)
    const lastNewlineIdx = chunk.lastIndexOf(0x0a)
    if (lastNewlineIdx === -1) {
      return {
        lines: [],
        nextOffset: startOffset,
        truncated,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
    }

    const decoded = chunk.subarray(0, lastNewlineIdx).toString('utf8')
    const lines = decoded
      .split('\n')
      .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
      .filter((line) => line.length > 0)

    return {
      lines,
      nextOffset: startOffset + lastNewlineIdx + 1,
      truncated,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    await handle.close()
  }
}

const MAX_SINGLE_LINE_BYTES = 32 * 1024 * 1024

/** Read all complete JSONL lines from `offset` to EOF in bounded chunks, handling lines larger than `chunkBytes`. */
export async function readAllJsonlIncremental(
  filePath: string,
  offset: number,
  chunkBytes: number = 2 * 1024 * 1024,
): Promise<IncrementalJsonlResult> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
    const truncated = stat.size < safeOffset
    let committedOffset = truncated ? 0 : safeOffset

    if (stat.size <= committedOffset || chunkBytes <= 0) {
      return {
        lines: [],
        nextOffset: committedOffset,
        truncated,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
    }

    const allLines: string[] = []
    let readPos = committedOffset
    let pendingChunks: Buffer[] = []
    let pendingBytes = 0

    while (readPos < stat.size) {
      const bytesToRead = Math.min(stat.size - readPos, chunkBytes)
      const buf = Buffer.allocUnsafe(bytesToRead)
      let totalRead = 0
      while (totalRead < bytesToRead) {
        const { bytesRead } = await handle.read(
          buf,
          totalRead,
          bytesToRead - totalRead,
          readPos + totalRead,
        )
        if (bytesRead === 0) break
        totalRead += bytesRead
      }
      if (totalRead === 0) break

      const chunk = buf.subarray(0, totalRead)
      const lastNewlineIdx = chunk.lastIndexOf(0x0a)
      if (lastNewlineIdx === -1) {
        pendingChunks.push(chunk)
        pendingBytes += chunk.length
        readPos += chunk.length
        if (pendingBytes >= MAX_SINGLE_LINE_BYTES) {
          break
        }
        continue
      }

      const completeBuf =
        pendingChunks.length > 0
          ? Buffer.concat([...pendingChunks, chunk.subarray(0, lastNewlineIdx)])
          : chunk.subarray(0, lastNewlineIdx)
      pendingChunks = []
      pendingBytes = 0

      const decoded = completeBuf.toString('utf8')
      for (const rawLine of decoded.split('\n')) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (line.length > 0) {
          allLines.push(line)
        }
      }

      committedOffset = readPos + lastNewlineIdx + 1
      readPos = committedOffset
    }

    return {
      lines: allLines,
      nextOffset: committedOffset,
      truncated,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    await handle.close()
  }
}

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 3) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - 3)}...`
}

export function firstNonEmptyLine(text: string, maxChars: number = 120): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (trimmed) {
      return truncateText(trimmed, maxChars)
    }
  }
  return undefined
}

export function toIsoTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value
    return new Date(ms).toISOString()
  }
  return undefined
}

export function parseSinceMs(since?: string): number | undefined {
  if (!since) return undefined
  const ms = Date.parse(since)
  return Number.isFinite(ms) ? ms : undefined
}

export function isTimestampBeforeCutoff(
  timestampIso: string | undefined,
  cutoffMs: number | undefined,
): boolean {
  if (cutoffMs === undefined || !timestampIso) return false
  const ms = Date.parse(timestampIso)
  return Number.isFinite(ms) && ms < cutoffMs
}

export function extractTextContent(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const part of value) {
      const text = extractTextContent(part)
      if (text) parts.push(text)
    }
    return parts.join('\n').trim()
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.text === 'string') {
      return obj.text.trim()
    }
    if (obj.content !== undefined) {
      return extractTextContent(obj.content)
    }
  }
  return ''
}

export function cloneCursorRecord<T>(cursor: unknown): Record<string, T> {
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
    return {}
  }
  const copy: Record<string, T> = {}
  for (const [key, val] of Object.entries(cursor as Record<string, unknown>)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      copy[key] = { ...(val as object) } as T
    }
  }
  return copy
}

export async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath)
    return stat.isDirectory()
  } catch {
    return false
  }
}

export function resolveConfiguredRootDir(
  config: Record<string, unknown> | undefined,
  defaultRootDir: string,
): string {
  const raw = config?.rootDir
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return path.resolve(raw.trim())
  }
  return defaultRootDir
}

const TRANSCRIPT_OR_LOG_PATH_RE =
  /(?:^|[\\/])\.system_generated(?:[\\/]|$)|(?:^|[\\/])(?:transcript\.jsonl|rollout-[^\\/]*\.jsonl)[\\/]?$/i

/**
 * Return a trimmed workspace directory path only when `rawPath` is non-empty and does not
 * point to a transcript/rollout log file or `.system_generated` directory.
 */
export function sanitizeWorkspacePath(rawPath: unknown): string | undefined {
  if (typeof rawPath !== 'string') return undefined
  const trimmed = rawPath.trim()
  if (!trimmed || TRANSCRIPT_OR_LOG_PATH_RE.test(trimmed)) return undefined
  return trimmed
}

export interface BuiltinSourcesDeps {
  getSessionQuery: () => DshSessionQueryLike | undefined
  getSessionPersistence: () => DshSessionPersistenceLike | undefined
  getExcludedSessionIds: () => Set<string>
  getExcludedExternalIds: () => Set<string>
  runner: SubprocessRunner
  getAllowlistRoots: () => string[]
  agyRootDir?: string
  codexRootDir?: string
}

/** Instantiate the 5 built-in read-only source adapters (`dsh`, `agy`, `codex`, `github`, `folder`). */
export function createBuiltinSources(deps: BuiltinSourcesDeps): SourceAdapter[] {
  return [
    createDshSource({
      getSessionQuery: deps.getSessionQuery,
      getSessionPersistence: deps.getSessionPersistence,
      getExcludedSessionIds: deps.getExcludedSessionIds,
    }),
    createAgySource({
      getExcludedIds: deps.getExcludedExternalIds,
      defaultRootDir: deps.agyRootDir,
    }),
    createCodexSource({
      getExcludedIds: deps.getExcludedExternalIds,
      defaultRootDir: deps.codexRootDir,
    }),
    createGithubSource({
      runner: deps.runner,
      getAllowlistRoots: deps.getAllowlistRoots,
    }),
    createFolderSource(),
  ]
}

export {
  createAgySource,
  createCodexSource,
  createDshSource,
  createFolderSource,
  createGithubSource,
  type DshSessionPersistenceLike,
  type DshSessionQueryLike,
}
