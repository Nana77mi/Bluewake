import fs from 'node:fs/promises'
import path from 'node:path'
import { M2_DEFAULTS } from '../../shared/constants.js'
import { createId, sha256Hex } from '../../shared/ids.js'
import { isPathWithinRoot, normalizeFsPath } from '../../shared/paths.js'
import type { ActivityItem, SourceAdapter } from '../../shared/schemas.js'
import {
  cloneCursorRecord,
  firstNonEmptyLine,
  isExistingDirectory,
  MAX_SOURCE_EXCERPT_CHARS,
  parseSinceMs,
  truncateText,
} from './index.js'

const IGNORED_DIR_NAMES = new Set(['.git', 'node_modules', 'dist', 'lib', 'coverage'])
const ALLOWED_EXTENSIONS = new Set(['.md', '.txt', '.jsonl'])

interface FolderFileCursor {
  hash: string
  mtimeMs: number
  size: number
}

function getConfiguredDirs(config: Record<string, unknown> | undefined): string[] {
  if (!Array.isArray(config?.dirs)) return []
  return config.dirs
    .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
    .map((d) => path.resolve(d.trim()))
}

/**
 * Create the read-only local folder source adapter (`id: 'folder'`).
 * Walks configured directories up to `maxDepth`, enforces extension and size caps,
 * rejects symlinks escaping the configured root, and emits only on SHA-256 content changes.
 */
export function createFolderSource(): SourceAdapter {
  return {
    id: 'folder',
    label: 'Local Folder',

    async detect(config) {
      const dirs = getConfiguredDirs(config)
      if (dirs.length === 0) {
        return {
          available: false,
          reason: 'No folders configured',
          setupHint: 'Configure sourceConfigs.folder.dirs with one or more directory paths',
        }
      }
      for (const dir of dirs) {
        if (await isExistingDirectory(dir)) {
          return { available: true, path: dir }
        }
      }
      return {
        available: false,
        reason: 'Configured folders do not exist',
      }
    },

    async collect({ cursor, config, limit = 20, since, signal }) {
      const nextCursor = cloneCursorRecord<FolderFileCursor>(cursor)
      if (signal?.aborted) {
        return { items: [], nextCursor }
      }

      const dirs = getConfiguredDirs(config)
      if (dirs.length === 0) {
        return { items: [], nextCursor }
      }

      const maxDepth =
        typeof config?.maxDepth === 'number' && Number.isFinite(config.maxDepth) && config.maxDepth >= 0
          ? Math.floor(config.maxDepth)
          : M2_DEFAULTS.folderMaxDepth
      const maxFileBytes =
        typeof config?.maxFileBytes === 'number' &&
        Number.isFinite(config.maxFileBytes) &&
        config.maxFileBytes > 0
          ? Math.floor(config.maxFileBytes)
          : M2_DEFAULTS.folderMaxFileBytes
      const sinceMs = parseSinceMs(since)
      const maxItems = Math.max(0, limit)
      const items: ActivityItem[] = []

      for (const rootDir of dirs) {
        if (signal?.aborted || items.length >= maxItems) break

        let rootReal: string
        try {
          rootReal = await fs.realpath(rootDir)
          const rootStat = await fs.stat(rootReal)
          if (!rootStat.isDirectory()) continue
        } catch {
          continue
        }

        const visitedDirs = new Set<string>([normalizeFsPath(rootReal)])

        const processFile = async (
          fileName: string,
          entryPath: string,
          readPath: string,
          stat: import('node:fs').Stats,
        ): Promise<void> => {
          if (signal?.aborted || items.length >= maxItems) return
          const ext = path.extname(fileName).toLowerCase()
          if (!ALLOWED_EXTENSIONS.has(ext)) return
          if (stat.size > maxFileBytes) return
          if (sinceMs !== undefined && stat.mtimeMs < sinceMs) return

          let buf: Buffer
          try {
            buf = await fs.readFile(readPath)
          } catch {
            return
          }
          if (buf.length > maxFileBytes) return

          const hash = sha256Hex(buf)
          const normKey = normalizeFsPath(entryPath)
          const prev = nextCursor[normKey]
          nextCursor[normKey] = {
            hash,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          }

          if (prev && prev.hash === hash) {
            return
          }

          const text = buf.toString('utf8')
          const summary =
            firstNonEmptyLine(text, 200) ?? `${fileName} (${stat.size} bytes)`

          items.push({
            id: createId('act'),
            sourceId: 'folder',
            sourceRef: `folder:${normKey}`,
            timestamp: new Date(stat.mtimeMs).toISOString(),
            title: fileName,
            summary,
            rawExcerpt: truncateText(text, MAX_SOURCE_EXCERPT_CHARS),
            urlOrPath: entryPath,
            contentHash: hash,
            project: rootDir,
            kind: 'file',
            metadata: {
              size: stat.size,
              ext,
            },
          })
        }

        const walk = async (currentDir: string, depth: number): Promise<void> => {
          if (signal?.aborted || items.length >= maxItems) return

          let entries: import('node:fs').Dirent[]
          try {
            entries = await fs.readdir(currentDir, { withFileTypes: true })
          } catch {
            return
          }

          for (const entry of entries) {
            if (signal?.aborted || items.length >= maxItems) return

            const entryPath = path.join(currentDir, entry.name)
            let lstat: import('node:fs').Stats
            try {
              lstat = await fs.lstat(entryPath)
            } catch {
              continue
            }

            if (lstat.isSymbolicLink()) {
              let realTarget: string
              let realStat: import('node:fs').Stats
              try {
                realTarget = await fs.realpath(entryPath)
                if (!isPathWithinRoot(realTarget, rootReal)) {
                  continue
                }
                realStat = await fs.stat(realTarget)
              } catch {
                continue
              }

              if (realStat.isDirectory()) {
                if (IGNORED_DIR_NAMES.has(entry.name) || depth >= maxDepth) continue
                const norm = normalizeFsPath(realTarget)
                if (!visitedDirs.has(norm)) {
                  visitedDirs.add(norm)
                  await walk(realTarget, depth + 1)
                }
              } else if (realStat.isFile()) {
                await processFile(entry.name, entryPath, realTarget, realStat)
              }
            } else if (lstat.isDirectory()) {
              if (IGNORED_DIR_NAMES.has(entry.name) || depth >= maxDepth) continue
              let realDir: string
              try {
                realDir = await fs.realpath(entryPath)
              } catch {
                continue
              }
              const norm = normalizeFsPath(realDir)
              if (!visitedDirs.has(norm)) {
                visitedDirs.add(norm)
                await walk(entryPath, depth + 1)
              }
            } else if (lstat.isFile()) {
              await processFile(entry.name, entryPath, entryPath, lstat)
            }
          }
        }

        await walk(rootDir, 0)
      }

      return { items, nextCursor }
    },
  }
}
