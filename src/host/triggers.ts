import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { M2_DEFAULTS } from '../shared/constants.js'
import { isPathWithinRoot, normalizeFsPath } from '../shared/paths.js'
import { resolveM2Settings, type SettingsState } from '../shared/schemas.js'
import type { TriggerEvent } from './scheduler.js'
import { readAllJsonlIncremental, resolveConfiguredRootDir } from './sources/index.js'

export interface EventTriggerMonitorOptions {
  dafeiyuRoot: string
  getSettings: () => SettingsState
  getExcludedExternalIds: () => Set<string>
  getOwnedDshSessionIds: () => Set<string>
  onTrigger: (evt: TriggerEvent) => void
  now?: () => number
  statPollMs?: number
  linuxPollMs?: number
  platform?: NodeJS.Platform
  watchFactory?: typeof fsSync.watch
  getCooldownMs?: () => number
}

interface CodexTrackedFile {
  size: number
  mtimeMs: number
  offset: number
  inspectedHeader: boolean
  sessionId?: string
  isSubagent: boolean
}

interface AgyTrackedFile {
  size: number
  mtimeMs: number
  offset: number
  inspectedHeader: boolean
  isUserConversation: boolean
}

interface GlobMatcher {
  hasSlash: boolean
  regex: RegExp
}

const DEFAULT_IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'lib',
  'build',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  'target',
])

const DEFAULT_IGNORED_PATTERNS = ['*.tmp', '*.log', '*.swp']

const MAX_EXTERNAL_CANDIDATES = 5
const CODEX_TASK_COMPLETE_DELAY_MS = 15_000
const LINUX_SCAN_MAX_DEPTH = 5
const LINUX_SCAN_MAX_ENTRIES = 5000

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch
}

function compileGlobMatcher(rawPattern: string): GlobMatcher | null {
  const normalized = rawPattern.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  if (!normalized) return null

  let regexStr = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 2
        } else {
          regexStr += '.*'
          i += 1
        }
      } else {
        regexStr += '[^/]*'
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
    } else {
      regexStr += escapeRegexChar(ch)
    }
  }
  regexStr += '$'

  return {
    hasSlash: normalized.includes('/'),
    regex: new RegExp(regexStr),
  }
}

function compileIgnoreMatchers(customPatterns: readonly string[]): GlobMatcher[] {
  const matchers: GlobMatcher[] = []
  for (const pat of [...DEFAULT_IGNORED_PATTERNS, ...customPatterns]) {
    const compiled = compileGlobMatcher(pat)
    if (compiled) matchers.push(compiled)
  }
  return matchers
}

function isIgnoredRelativePath(relPosix: string, matchers: readonly GlobMatcher[]): boolean {
  const cleaned = relPosix.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!cleaned) return true

  const segments = cleaned.split('/').filter(Boolean)
  for (const seg of segments) {
    if (DEFAULT_IGNORED_SEGMENTS.has(seg)) {
      return true
    }
  }

  const basename = segments[segments.length - 1] ?? cleaned
  for (const matcher of matchers) {
    if (matcher.hasSlash) {
      if (matcher.regex.test(cleaned)) return true
      for (let i = 1; i < segments.length; i += 1) {
        const prefix = segments.slice(0, i).join('/')
        if (matcher.regex.test(prefix)) return true
      }
    } else {
      if (matcher.regex.test(basename)) return true
      if (segments.some((seg) => matcher.regex.test(seg))) return true
    }
  }

  return false
}

async function resolveDafeiyuRootReal(dafeiyuRoot: string): Promise<string> {
  let cursor = path.resolve(dafeiyuRoot)
  const missingSegments: string[] = []
  for (let i = 0; i < 64; i += 1) {
    try {
      const realBase = await fs.realpath(cursor)
      return missingSegments.length === 0
        ? realBase
        : path.join(realBase, ...missingSegments.reverse())
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return path.resolve(dafeiyuRoot)
      }
      const parent = path.dirname(cursor)
      if (parent === cursor) {
        return path.resolve(dafeiyuRoot)
      }
      missingSegments.push(path.basename(cursor))
      cursor = parent
    }
  }
  return path.resolve(dafeiyuRoot)
}

async function isAncestorWithinRoot(
  dirPath: string,
  rootReal: string,
  dafeiyuRootReal: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  let cursor = path.resolve(dirPath)
  for (let i = 0; i < 64; i += 1) {
    if (!isPathWithinRoot(cursor, rootReal, platform)) {
      return false
    }
    try {
      const real = await fs.realpath(cursor)
      return (
        isPathWithinRoot(real, rootReal, platform) &&
        !isPathWithinRoot(real, dafeiyuRootReal, platform)
      )
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return false
      }
      const parent = path.dirname(cursor)
      if (parent === cursor) return false
      cursor = parent
    }
  }
  return false
}

async function collectCodexCandidates(
  sessionsDir: string,
  platform: NodeJS.Platform,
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

  const visitedDirs = new Set<string>([normalizeFsPath(sessionsReal, platform)])
  const found: Array<{ relKey: string; filePath: string; mtimeMs: number; size: number }> = []

  async function walk(currentDir: string): Promise<void> {
    let entries: fsSync.Dirent[]
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      let lstat: fsSync.Stats
      try {
        lstat = await fs.lstat(fullPath)
      } catch {
        continue
      }

      if (lstat.isSymbolicLink()) {
        try {
          const realTarget = await fs.realpath(fullPath)
          if (!isPathWithinRoot(realTarget, sessionsReal, platform)) continue
          const realStat = await fs.stat(realTarget)
          if (realStat.isDirectory()) {
            const norm = normalizeFsPath(realTarget, platform)
            if (!visitedDirs.has(norm)) {
              visitedDirs.add(norm)
              await walk(realTarget)
            }
          } else if (realStat.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
            const relKey = path.relative(sessionsDir, fullPath).replaceAll('\\', '/')
            found.push({ relKey, filePath: fullPath, mtimeMs: realStat.mtimeMs, size: realStat.size })
          }
        } catch {
          continue
        }
      } else if (lstat.isDirectory()) {
        try {
          const realDir = await fs.realpath(fullPath)
          const norm = normalizeFsPath(realDir, platform)
          if (!visitedDirs.has(norm)) {
            visitedDirs.add(norm)
            await walk(fullPath)
          }
        } catch {
          continue
        }
      } else if (lstat.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        const relKey = path.relative(sessionsDir, fullPath).replaceAll('\\', '/')
        found.push({ relKey, filePath: fullPath, mtimeMs: lstat.mtimeMs, size: lstat.size })
      }
    }
  }

  await walk(sessionsDir)
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.slice(0, MAX_EXTERNAL_CANDIDATES)
}

async function collectAgyCandidates(
  agyRootDir: string,
  excludedIds: Set<string>,
  platform: NodeJS.Platform,
): Promise<Array<{ convId: string; filePath: string; mtimeMs: number; size: number }>> {
  let rootReal: string
  try {
    rootReal = await fs.realpath(agyRootDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw err
  }

  let entries: fsSync.Dirent[]
  try {
    entries = await fs.readdir(rootReal, { withFileTypes: true })
  } catch {
    return []
  }

  const found: Array<{ convId: string; filePath: string; mtimeMs: number; size: number }> = []
  for (const entry of entries) {
    if (excludedIds.has(entry.name)) continue
    const convDir = path.join(rootReal, entry.name)
    try {
      const lstat = await fs.lstat(convDir)
      if (lstat.isSymbolicLink()) {
        const realDir = await fs.realpath(convDir)
        if (!isPathWithinRoot(realDir, rootReal, platform)) continue
      } else if (!lstat.isDirectory()) {
        continue
      }

      const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl')
      const realTranscript = await fs.realpath(transcriptPath)
      if (!isPathWithinRoot(realTranscript, rootReal, platform)) continue
      const stat = await fs.stat(realTranscript)
      if (!stat.isFile()) continue
      found.push({
        convId: entry.name,
        filePath: transcriptPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      })
    } catch {
      continue
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.slice(0, MAX_EXTERNAL_CANDIDATES)
}

function parseCodexLines(lines: readonly string[]): {
  sessionId?: string
  isSubagent: boolean
  hasTaskComplete: boolean
} {
  let sessionId: string | undefined
  let isSubagent = false
  let hasTaskComplete = false

  for (const rawLine of lines) {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawLine) as Record<string, unknown>
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue

    const payload =
      parsed.payload && typeof parsed.payload === 'object'
        ? (parsed.payload as Record<string, unknown>)
        : undefined

    if (parsed.type === 'session_meta' && payload) {
      const id =
        typeof payload.id === 'string'
          ? payload.id
          : typeof payload.session_id === 'string'
            ? payload.session_id
            : undefined
      if (id) sessionId = id
      if (
        (typeof payload.parent_thread_id === 'string' && payload.parent_thread_id.trim()) ||
        Boolean(payload.parent_thread_id)
      ) {
        isSubagent = true
      }
    } else if (parsed.type === 'event_msg' && payload?.type === 'task_complete') {
      hasTaskComplete = true
    }
  }

  return { sessionId, isSubagent, hasTaskComplete }
}

function hasAgyExplicitUserInput(lines: readonly string[]): boolean {
  for (const rawLine of lines) {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawLine) as Record<string, unknown>
    } catch {
      continue
    }
    if (parsed?.type === 'USER_INPUT' && parsed?.source === 'USER_EXPLICIT') {
      return true
    }
  }
  return false
}

/**
 * Zero-LLM host event-driven trigger monitor for `agent_idle` (`dsh`, `codex`, `agy`)
 * and `file_burst` (`fs.watch` on win32/darwin with bounded `fs.stat` fallback on Linux).
 * Enforces `cooldownMinutes` strictly on event triggers (never scheduled runs).
 */
export class EventTriggerMonitor {
  private readonly opts: EventTriggerMonitorOptions
  private readonly now: () => number
  private readonly statPollMs: number
  private readonly linuxPollMs: number
  private readonly platform: NodeJS.Platform
  private readonly watchFactory: typeof fsSync.watch
  private readonly getCooldownMs: () => number

  private started = false
  private generation = 0

  private statPollTimer: NodeJS.Timeout | undefined
  private linuxPollTimer: NodeJS.Timeout | undefined
  private cooldownTimer: NodeJS.Timeout | undefined
  private lastEmittedAt: number | undefined
  private pendingEvent: TriggerEvent | undefined

  private readonly idleTimers = new Map<string, NodeJS.Timeout>()
  private readonly fsWatchers: fsSync.FSWatcher[] = []
  private readonly burstWindows = new Map<string, Map<string, number>>()
  private readonly burstDebounceTimers = new Map<string, NodeJS.Timeout>()
  private readonly linuxRoots: string[] = []
  private readonly linuxSnapshots = new Map<string, Map<string, string>>()

  private codexBaselineDone = false
  private agyBaselineDone = false
  private readonly codexFiles = new Map<string, CodexTrackedFile>()
  private readonly agyFiles = new Map<string, AgyTrackedFile>()
  private inFlightExternalPoll: { gen: number; promise: Promise<void> } | undefined
  private inFlightLinuxPoll: { gen: number; promise: Promise<void> } | undefined
  private dafeiyuRootReal: string

  constructor(opts: EventTriggerMonitorOptions) {
    this.opts = opts
    this.now = opts.now ?? (() => Date.now())
    this.statPollMs = Math.max(250, opts.statPollMs ?? M2_DEFAULTS.sourcePollStatMs)
    this.linuxPollMs = Math.max(250, opts.linuxPollMs ?? M2_DEFAULTS.linuxWatchPollMs)
    this.platform = opts.platform ?? process.platform
    this.watchFactory = opts.watchFactory ?? fsSync.watch
    this.getCooldownMs =
      opts.getCooldownMs ??
      (() => resolveM2Settings(this.opts.getSettings()).proactive.cooldownMinutes * 60_000)
    this.dafeiyuRootReal = path.resolve(opts.dafeiyuRoot)
  }

  /** Start monitoring if `proactive.enabled === true`; performs zero watches/reads/timers when disabled. */
  async start(): Promise<void> {
    this.stopActiveResources()
    this.started = true
    const gen = this.generation
    await this.setupActiveMonitors(gen)
  }

  /** Stop all `FSWatcher`s, polling intervals, debounce timers, and cooldown timers. */
  stop(): void {
    this.started = false
    this.stopActiveResources()
  }

  /** Re-read settings and rebuild watches/pollers cleanly (zero watches/timers if disabled). */
  async reconfigure(): Promise<void> {
    this.stopActiveResources()
    if (!this.started) return
    const gen = this.generation
    await this.setupActiveMonitors(gen)
  }

  /** Clear cooldown gating state (used when a watcher cooldown is manually reset). */
  notifyWatcherCooldownCleared(_watcherId?: string): void {
    this.lastEmittedAt = undefined
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer)
      this.cooldownTimer = undefined
    }
    const pending = this.pendingEvent
    this.pendingEvent = undefined
    if (pending && this.started && this.isEventStillPermitted(pending)) {
      this.lastEmittedAt = this.now()
      this.opts.onTrigger(pending)
    }
  }

  /** Handle live DSH session lifecycle events (`turn/start`, `turn/end`). */
  handleDshSessionEvent(sessionId: string, eventType: string): void {
    if (!this.started || !sessionId) return
    const settings = this.opts.getSettings()
    const m2 = resolveM2Settings(settings)
    if (!m2.proactive.enabled || !m2.proactive.wakeOnAgentIdle || settings.enabledSources.dsh !== true) {
      return
    }
    if (this.opts.getOwnedDshSessionIds().has(sessionId)) return
    if (this.opts.getExcludedExternalIds().has(sessionId)) return

    const timerKey = `dsh:${sessionId}`
    if (eventType === 'turn/start' || eventType === 'turn_start') {
      this.clearIdleTimer(timerKey)
      return
    }

    if (eventType === 'turn/end' || eventType === 'turn_end') {
      const delayMs = m2.proactive.agentIdleDebounceSec * 1000
      const gen = this.generation
      this.scheduleIdleTimer(timerKey, delayMs, () => {
        if (!this.started || gen !== this.generation) return
        const curSettings = this.opts.getSettings()
        const curM2 = resolveM2Settings(curSettings)
        if (
          !curM2.proactive.enabled ||
          !curM2.proactive.wakeOnAgentIdle ||
          curSettings.enabledSources.dsh !== true
        ) {
          return
        }
        if (this.opts.getOwnedDshSessionIds().has(sessionId)) return
        if (this.opts.getExcludedExternalIds().has(sessionId)) return
        this.dispatchTrigger({ kind: 'agent_idle', sourceId: 'dsh', refId: sessionId })
      })
    }
  }

  /** Poll external Codex and AGY transcript files via stat/incremental tailing (single-flight per generation). */
  pollExternalTranscripts(): Promise<void> {
    if (!this.started) return Promise.resolve()
    const gen = this.generation
    if (this.inFlightExternalPoll?.gen === gen) {
      return this.inFlightExternalPoll.promise
    }

    const run = this.runExternalTranscriptPoll(gen).finally(() => {
      if (this.inFlightExternalPoll?.gen === gen && this.inFlightExternalPoll.promise === run) {
        this.inFlightExternalPoll = undefined
      }
    })
    this.inFlightExternalPoll = { gen, promise: run }
    return run
  }

  private async runExternalTranscriptPoll(gen: number): Promise<void> {
    if (!this.started || gen !== this.generation) return
    const settings = this.opts.getSettings()
    const m2 = resolveM2Settings(settings)

    if (!m2.proactive.enabled || !m2.proactive.wakeOnAgentIdle) {
      this.clearPrefixIdleTimers('codex:')
      this.clearPrefixIdleTimers('agy:')
      this.codexBaselineDone = false
      this.agyBaselineDone = false
      this.codexFiles.clear()
      this.agyFiles.clear()
      if (!m2.proactive.enabled) {
        this.pendingEvent = undefined
      } else if (this.pendingEvent?.kind === 'agent_idle') {
        this.pendingEvent = undefined
      }
      return
    }

    const excludedIds = this.opts.getExcludedExternalIds()

    if (settings.enabledSources.codex !== true) {
      this.clearPrefixIdleTimers('codex:')
      this.codexBaselineDone = false
      this.codexFiles.clear()
      if (this.pendingEvent?.kind === 'agent_idle' && this.pendingEvent.sourceId === 'codex') {
        this.pendingEvent = undefined
      }
    } else {
      await this.pollCodex(gen, settings, m2.proactive.agentIdleDebounceSec, excludedIds)
      if (!this.started || gen !== this.generation) return
    }

    if (settings.enabledSources.agy !== true) {
      this.clearPrefixIdleTimers('agy:')
      this.agyBaselineDone = false
      this.agyFiles.clear()
      if (this.pendingEvent?.kind === 'agent_idle' && this.pendingEvent.sourceId === 'agy') {
        this.pendingEvent = undefined
      }
    } else {
      await this.pollAgy(gen, settings, m2.proactive.agentIdleDebounceSec, excludedIds)
    }
  }

  private stopActiveResources(): void {
    this.generation += 1

    if (this.statPollTimer) {
      clearInterval(this.statPollTimer)
      this.statPollTimer = undefined
    }
    if (this.linuxPollTimer) {
      clearInterval(this.linuxPollTimer)
      this.linuxPollTimer = undefined
    }
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer)
      this.cooldownTimer = undefined
    }
    this.pendingEvent = undefined
    this.lastEmittedAt = undefined

    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer)
    }
    this.idleTimers.clear()

    for (const timer of this.burstDebounceTimers.values()) {
      clearTimeout(timer)
    }
    this.burstDebounceTimers.clear()

    while (this.fsWatchers.length > 0) {
      const watcher = this.fsWatchers.pop()!
      try {
        watcher.close()
      } catch {
        // Ignore close errors during shutdown
      }
    }

    this.burstWindows.clear()
    this.linuxRoots.length = 0
    this.linuxSnapshots.clear()
    this.codexBaselineDone = false
    this.agyBaselineDone = false
    this.codexFiles.clear()
    this.agyFiles.clear()
    this.inFlightExternalPoll = undefined
    this.inFlightLinuxPoll = undefined
  }

  private async setupActiveMonitors(gen: number): Promise<void> {
    const settings = this.opts.getSettings()
    const m2 = resolveM2Settings(settings)
    if (!m2.proactive.enabled) {
      return
    }

    this.dafeiyuRootReal = await resolveDafeiyuRootReal(this.opts.dafeiyuRoot)
    if (!this.started || gen !== this.generation) return

    if (m2.proactive.wakeOnAgentIdle) {
      if (settings.enabledSources.codex === true || settings.enabledSources.agy === true) {
        await this.pollExternalTranscripts()
        if (!this.started || gen !== this.generation) return
        this.statPollTimer = setInterval(() => {
          void this.pollExternalTranscripts()
        }, this.statPollMs)
        this.statPollTimer.unref?.()
      }
    }

    if (m2.proactive.wakeOnFileBurst) {
      await this.setupFileBurstWatchers(gen, settings, m2.proactive)
    }
  }

  private async setupFileBurstWatchers(
    gen: number,
    settings: SettingsState,
    proactive: ReturnType<typeof resolveM2Settings>['proactive'],
  ): Promise<void> {
    const rawRoots =
      proactive.watchedRoots !== undefined ? proactive.watchedRoots : settings.allowlistRoots
    const seenRoots = new Set<string>()
    const resolvedRoots: string[] = []

    for (const raw of rawRoots) {
      if (!raw || !raw.trim()) continue
      const abs = path.resolve(raw.trim())
      let rootReal: string
      try {
        rootReal = await fs.realpath(abs)
        const stat = await fs.stat(rootReal)
        if (!stat.isDirectory()) continue
      } catch {
        continue
      }

      if (isPathWithinRoot(rootReal, this.dafeiyuRootReal, this.platform)) {
        continue
      }

      const norm = normalizeFsPath(rootReal, this.platform)
      if (seenRoots.has(norm)) continue
      seenRoots.add(norm)
      resolvedRoots.push(rootReal)
    }

    if (!this.started || gen !== this.generation || resolvedRoots.length === 0) {
      return
    }

    const useNativeWatch = this.platform === 'win32' || this.platform === 'darwin'
    for (const rootReal of resolvedRoots) {
      this.burstWindows.set(rootReal, new Map())
      if (useNativeWatch) {
        try {
          const watcher = this.watchFactory(
            rootReal,
            { recursive: true },
            (_eventType, filename) => {
              if (!filename || !this.started || gen !== this.generation) return
              const relRaw = typeof filename === 'string' ? filename : String(filename)
              void this.handleNativeWatchEvent(rootReal, relRaw, gen)
            },
          )
          watcher.on?.('error', () => {
            // Keep host resilient if an underlying FSWatcher emits an error
          })
          this.fsWatchers.push(watcher)
          continue
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code !== 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' && code !== 'ENOSPC') {
            continue
          }
        }
      }

      this.linuxRoots.push(rootReal)
    }

    if (this.linuxRoots.length > 0) {
      await this.pollLinuxRoots(gen, true)
      if (!this.started || gen !== this.generation) return
      this.linuxPollTimer = setInterval(() => {
        void this.pollLinuxRoots(gen, false)
      }, this.linuxPollMs)
      this.linuxPollTimer.unref?.()
    }
  }

  private async handleNativeWatchEvent(
    rootReal: string,
    relRaw: string,
    gen: number,
  ): Promise<void> {
    if (!this.started || gen !== this.generation) return

    const fullPath = path.resolve(rootReal, relRaw)
    if (!isPathWithinRoot(fullPath, rootReal, this.platform)) return
    if (isPathWithinRoot(fullPath, this.dafeiyuRootReal, this.platform)) return

    const relPosix = path.relative(rootReal, fullPath).replaceAll('\\', '/')
    if (!relPosix || relPosix.startsWith('..')) return

    const m2 = resolveM2Settings(this.opts.getSettings())
    if (!m2.proactive.enabled || !m2.proactive.wakeOnFileBurst) return
    const matchers = compileIgnoreMatchers(m2.proactive.ignorePatterns)
    if (isIgnoredRelativePath(relPosix, matchers)) return

    let lstat: fsSync.Stats
    try {
      lstat = await fs.lstat(fullPath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return
      }
      const parentOk = await isAncestorWithinRoot(
        path.dirname(fullPath),
        rootReal,
        this.dafeiyuRootReal,
        this.platform,
      )
      if (!parentOk) return
      if (!this.started || gen !== this.generation) return
      this.recordFileBurstEvent(rootReal, relPosix, gen)
      return
    }

    if (lstat.isDirectory()) return

    let realTarget: string
    try {
      realTarget = await fs.realpath(fullPath)
    } catch {
      return
    }

    if (!isPathWithinRoot(realTarget, rootReal, this.platform)) return
    if (isPathWithinRoot(realTarget, this.dafeiyuRootReal, this.platform)) return
    if (lstat.isSymbolicLink()) {
      try {
        const realStat = await fs.stat(realTarget)
        if (realStat.isDirectory()) return
      } catch {
        return
      }
    }

    if (!this.started || gen !== this.generation) return
    this.recordFileBurstEvent(rootReal, relPosix, gen)
  }

  private async scanLinuxRoot(
    rootReal: string,
    matchers: readonly GlobMatcher[],
  ): Promise<Map<string, string>> {
    const snapshot = new Map<string, string>()
    const visitedDirs = new Set<string>([normalizeFsPath(rootReal, this.platform)])
    let entriesSeen = 0

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (entriesSeen >= LINUX_SCAN_MAX_ENTRIES) return
      let entries: fsSync.Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }

      for (const entry of entries) {
        if (entriesSeen >= LINUX_SCAN_MAX_ENTRIES) break
        entriesSeen += 1

        const fullPath = path.join(dir, entry.name)
        if (isPathWithinRoot(fullPath, this.dafeiyuRootReal, this.platform)) continue

        const relPosix = path.relative(rootReal, fullPath).replaceAll('\\', '/')
        if (!relPosix || isIgnoredRelativePath(relPosix, matchers)) continue

        let lstat: fsSync.Stats
        try {
          lstat = await fs.lstat(fullPath)
        } catch {
          continue
        }

        if (lstat.isSymbolicLink()) {
          try {
            const realTarget = await fs.realpath(fullPath)
            if (!isPathWithinRoot(realTarget, rootReal, this.platform)) continue
            if (isPathWithinRoot(realTarget, this.dafeiyuRootReal, this.platform)) continue
            const realStat = await fs.stat(realTarget)
            if (realStat.isDirectory()) {
              const norm = normalizeFsPath(realTarget, this.platform)
              if (depth < LINUX_SCAN_MAX_DEPTH && !visitedDirs.has(norm)) {
                visitedDirs.add(norm)
                await walk(realTarget, depth + 1)
              }
            } else if (realStat.isFile()) {
              snapshot.set(relPosix, `${realStat.mtimeMs}:${realStat.size}`)
            }
          } catch {
            continue
          }
        } else if (lstat.isDirectory()) {
          try {
            const realDir = await fs.realpath(fullPath)
            if (isPathWithinRoot(realDir, this.dafeiyuRootReal, this.platform)) continue
            const norm = normalizeFsPath(realDir, this.platform)
            if (depth < LINUX_SCAN_MAX_DEPTH && !visitedDirs.has(norm)) {
              visitedDirs.add(norm)
              await walk(fullPath, depth + 1)
            }
          } catch {
            continue
          }
        } else if (lstat.isFile()) {
          snapshot.set(relPosix, `${lstat.mtimeMs}:${lstat.size}`)
        }
      }
    }

    await walk(rootReal, 0)
    return snapshot
  }

  private pollLinuxRoots(gen: number, isBaseline: boolean): Promise<void> {
    if (!this.started || gen !== this.generation) return Promise.resolve()
    if (this.inFlightLinuxPoll?.gen === gen) {
      return this.inFlightLinuxPoll.promise
    }
    const run = this.runLinuxRootsPoll(gen, isBaseline).finally(() => {
      if (this.inFlightLinuxPoll?.gen === gen && this.inFlightLinuxPoll.promise === run) {
        this.inFlightLinuxPoll = undefined
      }
    })
    this.inFlightLinuxPoll = { gen, promise: run }
    return run
  }

  private async runLinuxRootsPoll(gen: number, isBaseline: boolean): Promise<void> {
    if (!this.started || gen !== this.generation) return
    const m2 = resolveM2Settings(this.opts.getSettings())
    if (!m2.proactive.enabled || !m2.proactive.wakeOnFileBurst) return
    const matchers = compileIgnoreMatchers(m2.proactive.ignorePatterns)

    for (const rootReal of this.linuxRoots) {
      if (!this.started || gen !== this.generation) return
      const current = await this.scanLinuxRoot(rootReal, matchers)
      if (!this.started || gen !== this.generation) return

      const prev = this.linuxSnapshots.get(rootReal)
      this.linuxSnapshots.set(rootReal, current)
      if (isBaseline || !prev) {
        continue
      }

      for (const [relPosix, sig] of current) {
        if (prev.get(relPosix) !== sig) {
          this.recordFileBurstEvent(rootReal, relPosix, gen)
        }
      }
      for (const relPosix of prev.keys()) {
        if (!current.has(relPosix)) {
          this.recordFileBurstEvent(rootReal, relPosix, gen)
        }
      }
    }
  }

  private recordFileBurstEvent(rootReal: string, relPosix: string, gen: number): void {
    if (!this.started || gen !== this.generation) return
    const m2 = resolveM2Settings(this.opts.getSettings())
    if (!m2.proactive.enabled || !m2.proactive.wakeOnFileBurst) return

    let windowMap = this.burstWindows.get(rootReal)
    if (!windowMap) {
      windowMap = new Map()
      this.burstWindows.set(rootReal, windowMap)
    }

    const nowMs = this.now()
    const cutoff = nowMs - m2.proactive.fileBurstWindowSec * 1000
    for (const [key, ts] of windowMap) {
      if (ts < cutoff) {
        windowMap.delete(key)
      }
    }
    windowMap.set(relPosix, nowMs)

    if (windowMap.size < m2.proactive.fileBurstThreshold) {
      return
    }

    const existing = this.burstDebounceTimers.get(rootReal)
    if (existing) {
      clearTimeout(existing)
    }

    const debounceMs = m2.proactive.fileBurstDebounceSec * 1000
    const timer = setTimeout(() => {
      this.burstDebounceTimers.delete(rootReal)
      if (!this.started || gen !== this.generation) return
      const curM2 = resolveM2Settings(this.opts.getSettings())
      if (!curM2.proactive.enabled || !curM2.proactive.wakeOnFileBurst) return

      const curCutoff = this.now() - curM2.proactive.fileBurstWindowSec * 1000
      for (const [key, ts] of windowMap!) {
        if (ts < curCutoff) {
          windowMap!.delete(key)
        }
      }
      if (windowMap!.size < curM2.proactive.fileBurstThreshold) return

      const sampleFiles = [...windowMap!.keys()].sort().slice(0, 12)
      const fileCount = windowMap!.size
      windowMap!.clear()
      this.dispatchTrigger({
        kind: 'file_burst',
        root: rootReal,
        fileCount,
        sampleFiles,
      })
    }, debounceMs)
    timer.unref?.()
    this.burstDebounceTimers.set(rootReal, timer)
  }

  private async pollCodex(
    gen: number,
    settings: SettingsState,
    debounceSec: number,
    excludedIds: Set<string>,
  ): Promise<void> {
    const codexRoot = resolveConfiguredRootDir(
      settings.sourceConfigs?.codex,
      path.join(os.homedir(), '.codex'),
    )
    const candidates = await collectCodexCandidates(path.join(codexRoot, 'sessions'), this.platform)
    if (!this.started || gen !== this.generation) return

    if (!this.codexBaselineDone) {
      for (const c of candidates) {
        this.codexFiles.set(c.filePath, {
          size: c.size,
          mtimeMs: c.mtimeMs,
          offset: c.size,
          inspectedHeader: false,
          isSubagent: false,
        })
      }
      this.codexBaselineDone = true
      return
    }

    for (const c of candidates) {
      if (!this.started || gen !== this.generation) return
      const prev = this.codexFiles.get(c.filePath)
      if (prev && c.size <= prev.size) {
        if (c.size < prev.size) {
          this.codexFiles.set(c.filePath, {
            size: c.size,
            mtimeMs: c.mtimeMs,
            offset: 0,
            inspectedHeader: false,
            isSubagent: false,
          })
        }
        continue
      }

      const tracked: CodexTrackedFile = prev
        ? { ...prev }
        : {
            size: 0,
            mtimeMs: c.mtimeMs,
            offset: 0,
            inspectedHeader: false,
            isSubagent: false,
          }

      let hasTaskComplete = false
      try {
        if (!tracked.inspectedHeader && tracked.offset > 0) {
          const headerInc = await readAllJsonlIncremental(c.filePath, 0)
          if (!this.started || gen !== this.generation) return
          const meta = parseCodexLines(headerInc.lines.slice(0, 20))
          if (meta.sessionId) tracked.sessionId = meta.sessionId
          if (meta.isSubagent) tracked.isSubagent = true
          tracked.inspectedHeader = true
        }

        const inc = await readAllJsonlIncremental(c.filePath, tracked.offset)
        if (!this.started || gen !== this.generation) return
        const parsed = parseCodexLines(inc.lines)
        if (parsed.sessionId) tracked.sessionId = parsed.sessionId
        if (parsed.isSubagent) tracked.isSubagent = true
        tracked.inspectedHeader = true
        hasTaskComplete = parsed.hasTaskComplete
        tracked.offset = inc.nextOffset
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw err
      }

      if (!this.started || gen !== this.generation) return
      tracked.size = c.size
      tracked.mtimeMs = c.mtimeMs
      this.codexFiles.set(c.filePath, tracked)
      const timerKey = `codex:${c.filePath}`
      const refId = tracked.sessionId ?? c.relKey
      if (
        tracked.isSubagent ||
        excludedIds.has(refId) ||
        (tracked.sessionId && excludedIds.has(tracked.sessionId)) ||
        excludedIds.has(c.relKey)
      ) {
        this.clearIdleTimer(timerKey)
        continue
      }

      const delayMs = hasTaskComplete ? CODEX_TASK_COMPLETE_DELAY_MS : debounceSec * 1000
      this.scheduleIdleTimer(timerKey, delayMs, () => {
        if (!this.started || gen !== this.generation) return
        const curSettings = this.opts.getSettings()
        const curM2 = resolveM2Settings(curSettings)
        if (
          !curM2.proactive.enabled ||
          !curM2.proactive.wakeOnAgentIdle ||
          curSettings.enabledSources.codex !== true
        ) {
          return
        }
        const curExcl = this.opts.getExcludedExternalIds()
        if (curExcl.has(refId) || (tracked.sessionId && curExcl.has(tracked.sessionId))) {
          return
        }
        this.dispatchTrigger({ kind: 'agent_idle', sourceId: 'codex', refId })
      })
    }
  }

  private async pollAgy(
    gen: number,
    settings: SettingsState,
    debounceSec: number,
    excludedIds: Set<string>,
  ): Promise<void> {
    const agyRoot = resolveConfiguredRootDir(
      settings.sourceConfigs?.agy,
      path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
    )
    const candidates = await collectAgyCandidates(agyRoot, excludedIds, this.platform)
    if (!this.started || gen !== this.generation) return

    if (!this.agyBaselineDone) {
      for (const c of candidates) {
        this.agyFiles.set(c.filePath, {
          size: c.size,
          mtimeMs: c.mtimeMs,
          offset: c.size,
          inspectedHeader: false,
          isUserConversation: false,
        })
      }
      this.agyBaselineDone = true
      return
    }

    for (const c of candidates) {
      if (!this.started || gen !== this.generation) return
      const prev = this.agyFiles.get(c.filePath)
      if (prev && c.size <= prev.size) {
        if (c.size < prev.size) {
          this.agyFiles.set(c.filePath, {
            size: c.size,
            mtimeMs: c.mtimeMs,
            offset: 0,
            inspectedHeader: false,
            isUserConversation: false,
          })
        }
        continue
      }

      const tracked: AgyTrackedFile = prev
        ? { ...prev }
        : {
            size: 0,
            mtimeMs: c.mtimeMs,
            offset: 0,
            inspectedHeader: false,
            isUserConversation: false,
          }

      try {
        const readFrom = tracked.inspectedHeader ? tracked.offset : 0
        const inc = await readAllJsonlIncremental(c.filePath, readFrom)
        if (!this.started || gen !== this.generation) return
        if (!tracked.isUserConversation && hasAgyExplicitUserInput(inc.lines)) {
          tracked.isUserConversation = true
        }
        tracked.inspectedHeader = true
        tracked.offset = inc.nextOffset
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw err
      }

      if (!this.started || gen !== this.generation) return
      tracked.size = c.size
      tracked.mtimeMs = c.mtimeMs
      this.agyFiles.set(c.filePath, tracked)
      const timerKey = `agy:${c.filePath}`
      if (!tracked.isUserConversation || excludedIds.has(c.convId)) {
        this.clearIdleTimer(timerKey)
        continue
      }

      this.scheduleIdleTimer(timerKey, debounceSec * 1000, () => {
        if (!this.started || gen !== this.generation) return
        const curSettings = this.opts.getSettings()
        const curM2 = resolveM2Settings(curSettings)
        if (
          !curM2.proactive.enabled ||
          !curM2.proactive.wakeOnAgentIdle ||
          curSettings.enabledSources.agy !== true
        ) {
          return
        }
        if (this.opts.getExcludedExternalIds().has(c.convId)) return
        this.dispatchTrigger({ kind: 'agent_idle', sourceId: 'agy', refId: c.convId })
      })
    }
  }

  private clearIdleTimer(key: string): void {
    const existing = this.idleTimers.get(key)
    if (existing) {
      clearTimeout(existing)
      this.idleTimers.delete(key)
    }
  }

  private clearPrefixIdleTimers(prefix: string): void {
    for (const [key, timer] of this.idleTimers) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer)
        this.idleTimers.delete(key)
      }
    }
  }

  private scheduleIdleTimer(key: string, delayMs: number, fn: () => void): void {
    this.clearIdleTimer(key)
    const timer = setTimeout(() => {
      this.idleTimers.delete(key)
      fn()
    }, Math.max(0, delayMs))
    timer.unref?.()
    this.idleTimers.set(key, timer)
  }

  private isEventStillPermitted(evt: TriggerEvent): boolean {
    const settings = this.opts.getSettings()
    const m2 = resolveM2Settings(settings)
    if (!m2.proactive.enabled) return false

    if (evt.kind === 'agent_idle') {
      if (!m2.proactive.wakeOnAgentIdle) return false
      if (settings.enabledSources[evt.sourceId] !== true) return false
      if (this.opts.getExcludedExternalIds().has(evt.refId)) return false
      if (evt.sourceId === 'dsh' && this.opts.getOwnedDshSessionIds().has(evt.refId)) {
        return false
      }
      return true
    }

    if (evt.kind === 'file_burst') {
      return m2.proactive.wakeOnFileBurst
    }

    return true
  }

  private dispatchTrigger(evt: TriggerEvent): void {
    if (!this.started) return
    const m2 = resolveM2Settings(this.opts.getSettings())
    if (!m2.proactive.enabled) return

    const cooldownMs = Math.max(0, this.getCooldownMs())
    const nowMs = this.now()

    if (
      cooldownMs <= 0 ||
      this.lastEmittedAt === undefined ||
      nowMs - this.lastEmittedAt >= cooldownMs
    ) {
      if (this.cooldownTimer) {
        clearTimeout(this.cooldownTimer)
        this.cooldownTimer = undefined
      }
      this.pendingEvent = undefined
      this.lastEmittedAt = nowMs
      this.opts.onTrigger(evt)
      return
    }

    // Inside cooldown: coalesce into at most 1 pendingEvent (latest replaces earlier)
    this.pendingEvent = evt
    if (!this.cooldownTimer) {
      const remainingMs = Math.max(0, cooldownMs - (nowMs - this.lastEmittedAt))
      const gen = this.generation
      this.cooldownTimer = setTimeout(() => {
        this.cooldownTimer = undefined
        if (!this.started || gen !== this.generation) return
        const pending = this.pendingEvent
        this.pendingEvent = undefined
        if (pending && this.isEventStillPermitted(pending)) {
          this.lastEmittedAt = this.now()
          this.opts.onTrigger(pending)
        }
      }, remainingMs)
      this.cooldownTimer.unref?.()
    }
  }
}
