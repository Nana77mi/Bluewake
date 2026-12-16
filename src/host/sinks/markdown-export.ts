import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { SinkAdapter, SinkEvent } from '../../shared/schemas.js'
import { isPathWithinRoot, normalizeFsPath } from '../../shared/paths.js'
import { atomicWriteFile } from '../storage.js'

const SENSITIVE_HOME_DIRS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.config/gh',
  '.config/gcloud',
] as const

const DATE_TOKEN_RE = /^\d{4}-\d{2}-\d{2}$/

export interface MarkdownExportSinkDeps {
  dshHome: string
  homeDir: string
  platform?: NodeJS.Platform
}

function assertSafeFilenameToken(token: string, label: string): string {
  if (
    !token ||
    token === '.' ||
    token === '..' ||
    token.includes('/') ||
    token.includes('\\') ||
    token.includes('..') ||
    token.includes('\0') ||
    token.includes('\r') ||
    token.includes('\n')
  ) {
    throw new Error(`Invalid ${label}: "${token}"`)
  }
  return token
}

function assertSafeDateToken(date: string): string {
  if (!DATE_TOKEN_RE.test(date)) {
    throw new Error(`Invalid date token: "${date}"`)
  }
  const [year, month, day] = date.split('-').map(Number)
  const dt = new Date(Date.UTC(year!, month! - 1, day!))
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month! - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: "${date}"`)
  }
  return date
}

function resolveAncestorRealSync(targetPath: string): string {
  let cursor = path.resolve(targetPath)
  const missingSegments: string[] = []
  for (let i = 0; i < 64; i += 1) {
    try {
      const realBase = fsSync.realpathSync(cursor)
      return missingSegments.length === 0
        ? realBase
        : path.join(realBase, ...missingSegments.reverse())
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        return cursor
      }
      const parent = path.dirname(cursor)
      if (parent === cursor) {
        return path.resolve(targetPath)
      }
      missingSegments.push(path.basename(cursor))
      cursor = parent
    }
  }
  return path.resolve(targetPath)
}

function assertTargetDirNotSensitive(
  resolved: string,
  dshHome: string,
  homeDir: string,
  platform: NodeJS.Platform,
): void {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const root = pathImpl.parse(resolved).root
  if (normalizeFsPath(resolved, platform) === normalizeFsPath(root, platform)) {
    throw new Error(`Export targetDir cannot be filesystem root: "${resolved}"`)
  }

  if (dshHome && isPathWithinRoot(resolved, dshHome, platform)) {
    throw new Error(`Export targetDir cannot be inside $DSH_HOME: "${resolved}"`)
  }

  if (homeDir) {
    if (normalizeFsPath(resolved, platform) === normalizeFsPath(homeDir, platform)) {
      throw new Error(`Export targetDir cannot be home directory root: "${resolved}"`)
    }
    for (const entry of SENSITIVE_HOME_DIRS) {
      const sensitive = pathImpl.join(homeDir, ...entry.split('/'))
      if (isPathWithinRoot(resolved, sensitive, platform)) {
        throw new Error(`Export targetDir cannot point inside sensitive path "${entry}": "${resolved}"`)
      }
    }
  }
}

/**
 * Validate `targetDir` for `markdown-export`: must be an absolute path that does not point to
 * filesystem root, `$HOME` root, `$DSH_HOME`, or sensitive credential directories (including via symlinks).
 */
export function validateExportTargetDir(
  targetDir: string,
  deps: MarkdownExportSinkDeps,
): string {
  if (typeof targetDir !== 'string') {
    throw new Error('Export targetDir must be a string')
  }
  const trimmed = targetDir.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\r') || trimmed.includes('\n')) {
    throw new Error('Export targetDir must be a non-empty valid path')
  }

  const platform = deps.platform ?? process.platform
  const pathImpl = platform === 'win32' ? path.win32 : path.posix

  if (!pathImpl.isAbsolute(trimmed)) {
    throw new Error(`Export targetDir must be an absolute path: "${targetDir}"`)
  }
  if (
    platform === 'win32' &&
    !/^[A-Za-z]:[\\/]/.test(trimmed) &&
    !/^\\\\[^\\]+[\\/][^\\]+/.test(trimmed) &&
    !/^\/\/\?\/[A-Za-z]:[\\/]/.test(trimmed) &&
    !/^\\\\\?\\[A-Za-z]:[\\/]/.test(trimmed)
  ) {
    throw new Error(`Export targetDir must include a drive or UNC root: "${targetDir}"`)
  }

  const resolved = platform === process.platform ? path.resolve(trimmed) : pathImpl.normalize(trimmed)
  assertTargetDirNotSensitive(resolved, deps.dshHome, deps.homeDir, platform)

  if (platform === process.platform) {
    const realTarget = resolveAncestorRealSync(resolved)
    const realDshHome = deps.dshHome ? resolveAncestorRealSync(deps.dshHome) : ''
    const realHomeDir = deps.homeDir ? resolveAncestorRealSync(deps.homeDir) : ''
    assertTargetDirNotSensitive(realTarget, realDshHome, realHomeDir, platform)
  }

  return resolved
}

function formatMarkdownContent(event: SinkEvent): string {
  return event.markdown ?? `# ${event.title}\n\n${event.summary ?? ''}\n`
}

function resolveWatcherDate(event: SinkEvent): string {
  if (typeof event.timestamp === 'string' && event.timestamp.length >= 10) {
    const candidate = event.timestamp.slice(0, 10)
    try {
      return assertSafeDateToken(candidate)
    } catch {
      // Fallback to today's UTC date below.
    }
  }
  return new Date().toISOString().slice(0, 10)
}

/** Create the built-in `markdown-export` sink adapter. */
export function createMarkdownExportSink(deps: MarkdownExportSinkDeps): SinkAdapter {
  const platform = deps.platform ?? process.platform

  return {
    id: 'markdown-export',
    label: 'Markdown Export',

    async deliver(event, opts) {
      if (event.kind !== 'recap.written' && event.kind !== 'watcher.output') {
        return
      }

      const rawTargetDir = opts.config?.targetDir
      if (typeof rawTargetDir !== 'string') {
        throw new Error('markdown-export sink requires config.targetDir')
      }
      const targetDir = validateExportTargetDir(rawTargetDir, deps)

      await fs.mkdir(targetDir, { recursive: true })
      const realTargetDir = await fs.realpath(targetDir)
      const realDshHome = deps.dshHome ? resolveAncestorRealSync(deps.dshHome) : ''
      const realHomeDir = deps.homeDir ? resolveAncestorRealSync(deps.homeDir) : ''
      assertTargetDirNotSensitive(realTargetDir, realDshHome, realHomeDir, platform)

      const content = formatMarkdownContent(event)

      if (event.kind === 'recap.written') {
        const recapDate = assertSafeDateToken(event.recapDate ?? '')
        const outFile = path.join(realTargetDir, `${recapDate}.md`)
        if (!isPathWithinRoot(outFile, realTargetDir, platform)) {
          throw new Error(`Export path escapes targetDir: "${outFile}"`)
        }
        await atomicWriteFile(outFile, content)
        return
      }

      const watcherId = assertSafeFilenameToken(event.watcherId ?? '', 'watcherId')
      const rawRunId =
        typeof event.metadata?.runId === 'string' && event.metadata.runId
          ? event.metadata.runId
          : event.id
      const runId = assertSafeFilenameToken(rawRunId, 'runId')
      const dateToken = resolveWatcherDate(event)

      const watcherDir = path.join(realTargetDir, 'watchers', watcherId)
      if (!isPathWithinRoot(watcherDir, realTargetDir, platform)) {
        throw new Error(`Watcher export directory escapes targetDir: "${watcherDir}"`)
      }
      await fs.mkdir(watcherDir, { recursive: true })
      const realWatcherDir = await fs.realpath(watcherDir)
      if (!isPathWithinRoot(realWatcherDir, realTargetDir, platform)) {
        throw new Error(`Watcher export symlink escapes targetDir: "${watcherDir}"`)
      }

      const outFile = path.join(realWatcherDir, `${dateToken}-${runId}.md`)
      if (!isPathWithinRoot(outFile, realWatcherDir, platform)) {
        throw new Error(`Watcher export file escapes directory: "${outFile}"`)
      }
      await atomicWriteFile(outFile, content)
    },
  }
}
