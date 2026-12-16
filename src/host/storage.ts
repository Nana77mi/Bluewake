import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { DEFAULTS, DOMAIN_NAME, DOMAIN_VERSION } from '../shared/constants.js'
import { sha256Hex } from '../shared/ids.js'
import { isPathWithinRoot } from '../shared/paths.js'
import {
  attentionItemSchema,
  createDefaultSettings,
  dailyBudgetSchema,
  dailyRecapSchema,
  deferredNotificationSchema,
  dismissedSourceRefSchema,
  feedbackEventSchema,
  habitProposalSchema,
  pluginMetaSchema,
  sentinelRuleSchema,
  settingsStateSchema,
  sinkConnectionSchema,
  sourceCursorSchema,
  stewardSegmentSchema,
  taskCardSchema,
  taskRunSchema,
  type PluginMeta,
  type SettingsState,
} from '../shared/schemas.js'

export const dafeiyuDomainSchemas = {
  meta: pluginMetaSchema,
  segments: stewardSegmentSchema,
  task_cards: taskCardSchema,
  task_runs: taskRunSchema,
  source_cursors: sourceCursorSchema,
  dismissed_refs: dismissedSourceRefSchema,
  recaps: dailyRecapSchema,
  habit_proposals: habitProposalSchema,
  attention_items: attentionItemSchema,
  daily_budgets: dailyBudgetSchema,
  feedback_events: feedbackEventSchema,
  sink_connections: sinkConnectionSchema,
  sentinel_rules: sentinelRuleSchema,
  deferred_notifications: deferredNotificationSchema,
} as const

export type DafeiyuTables = {
  [K in keyof typeof dafeiyuDomainSchemas]: z.infer<(typeof dafeiyuDomainSchemas)[K]>
}

export const dafeiyuDomainSpec = {
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  tables: dafeiyuDomainSchemas,
} as const

export interface DomainTableHandle<T> {
  get(key: string): T | undefined
  list(): T[]
  put(key: string, value: T): Promise<void>
  update(key: string, fn: (cur: T) => T): Promise<T>
  delete(key: string): Promise<boolean>
}

export interface StorageDomainHandle {
  table<K extends keyof DafeiyuTables>(name: K): DomainTableHandle<DafeiyuTables[K]>
  close(): Promise<void>
}

/** Create an in-memory `StorageDomainHandle` that clones on read/write and validates with Zod schemas. */
export function createInMemoryDomain(): StorageDomainHandle {
  const tables = new Map<keyof DafeiyuTables, Map<string, unknown>>()

  function getMap(name: keyof DafeiyuTables): Map<string, unknown> {
    let map = tables.get(name)
    if (!map) {
      map = new Map<string, unknown>()
      tables.set(name, map)
    }
    return map
  }

  return {
    table<K extends keyof DafeiyuTables>(name: K): DomainTableHandle<DafeiyuTables[K]> {
      const schema: z.ZodType = dafeiyuDomainSchemas[name]
      const map = getMap(name)

      return {
        get(key: string): DafeiyuTables[K] | undefined {
          const raw = map.get(key)
          return raw === undefined ? undefined : structuredClone(raw as DafeiyuTables[K])
        },
        list(): DafeiyuTables[K][] {
          return Array.from(map.values(), (v) => structuredClone(v as DafeiyuTables[K]))
        },
        async put(key: string, value: DafeiyuTables[K]): Promise<void> {
          const parsed = schema.parse(structuredClone(value)) as DafeiyuTables[K]
          map.set(key, structuredClone(parsed))
        },
        async update(key: string, fn: (cur: DafeiyuTables[K]) => DafeiyuTables[K]): Promise<DafeiyuTables[K]> {
          const current = map.get(key)
          if (current === undefined) {
            throw new Error(`Record "${key}" not found in table "${String(name)}"`)
          }
          const next = schema.parse(structuredClone(fn(structuredClone(current as DafeiyuTables[K])))) as DafeiyuTables[K]
          map.set(key, structuredClone(next))
          return structuredClone(next)
        },
        async delete(key: string): Promise<boolean> {
          return map.delete(key)
        },
      }
    },
    async close(): Promise<void> {
      // No-op for in-memory storage; retained records remain inspectable until GC.
    },
  }
}

const WIN32_RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

async function renameWithWin32Retry(src: string, dest: string): Promise<void> {
  const maxAttempts = process.platform === 'win32' ? 4 : 1
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await fs.rename(src, dest)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (attempt < maxAttempts && code && WIN32_RETRYABLE_RENAME_CODES.has(code)) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 10))
        continue
      }
      throw err
    }
  }
}

/**
 * Atomically write `content` to `filePath` via a sibling temp file and rename.
 * Ensures parent directories exist and removes any leftover temp file on failure.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const parentDir = path.dirname(filePath)
  await fs.mkdir(parentDir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmpPath, content, 'utf8')
    await renameWithWin32Retry(tmpPath, filePath)
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
}

export type MemoryKind = 'user' | 'memory' | 'habits'

const MEMORY_FILES: Record<MemoryKind, { filename: string; starter: string }> = {
  user: { filename: 'USER.md', starter: '# User Profile\n' },
  memory: { filename: 'MEMORY.md', starter: '# Long-Term Memory\n' },
  habits: { filename: 'HABITS.md', starter: '# User Habits\n' },
}

const TRUNCATION_MARKER = '\n[truncated]'

function truncateMemoryContent(raw: string, limit: number): string {
  if (raw.length <= limit) return raw
  if (limit <= TRUNCATION_MARKER.length) {
    return '[truncated]'.slice(0, limit)
  }
  return `${raw.slice(0, limit - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`
}

function assertSafeFilenameToken(token: string, label: string): string {
  if (
    !token ||
    token === '.' ||
    token === '..' ||
    token.includes('/') ||
    token.includes('\\') ||
    token.includes('..') ||
    token.includes('\0')
  ) {
    throw new Error(`Invalid ${label}: "${token}"`)
  }
  return token
}

const DATE_TOKEN_RE = /^\d{4}-\d{2}-\d{2}$/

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

function resolveWithinDir(dir: string, filename: string, label: string): string {
  const target = path.join(dir, filename)
  if (!isPathWithinRoot(target, dir)) {
    throw new Error(`${label} escapes target directory: "${filename}"`)
  }
  return target
}

/** Canonical filesystem layout under `$DSH_HOME/dafeiyu/`. */
export class DafeiyuPaths {
  readonly dshHome: string
  readonly root: string
  readonly leaseFile: string
  readonly memoryDir: string
  readonly snapshotsDir: string
  readonly activityDir: string
  readonly segmentsDir: string
  readonly recapsDir: string
  readonly recapsDiffsDir: string
  readonly recapsSnapshotsDir: string
  readonly watchersDir: string
  readonly runsDir: string
  readonly workspaceDir: string

  constructor(dshHome: string) {
    this.dshHome = dshHome
    this.root = path.join(dshHome, 'dafeiyu')
    this.leaseFile = path.join(this.root, 'owner.lease')
    this.memoryDir = path.join(this.root, 'memory')
    this.snapshotsDir = path.join(this.memoryDir, 'snapshots')
    this.activityDir = path.join(this.root, 'activity')
    this.segmentsDir = path.join(this.root, 'segments')
    this.recapsDir = path.join(this.root, 'recaps')
    this.recapsDiffsDir = path.join(this.recapsDir, '.diffs')
    this.recapsSnapshotsDir = path.join(this.recapsDir, '.snapshots')
    this.watchersDir = path.join(this.root, 'watchers')
    this.runsDir = path.join(this.root, 'runs')
    this.workspaceDir = path.join(this.root, 'workspace')
  }

  memoryFile(kind: MemoryKind): string {
    return path.join(this.memoryDir, MEMORY_FILES[kind].filename)
  }

  handoffFile(seq: number): string {
    if (!Number.isInteger(seq) || seq < 1) {
      throw new Error(`Invalid segment sequence for handoff file: ${seq}`)
    }
    return path.join(this.segmentsDir, `handoff-${String(seq).padStart(4, '0')}.md`)
  }

  runOutputFile(runId: string): string {
    const safeRunId = assertSafeFilenameToken(runId, 'runId')
    return resolveWithinDir(this.runsDir, `${safeRunId}.md`, 'Run output path')
  }

  activityFile(date: string): string {
    const safeDate = assertSafeDateToken(date)
    return resolveWithinDir(this.activityDir, `${safeDate}.jsonl`, 'Activity path')
  }

  recapFile(date: string): string {
    const safeDate = assertSafeDateToken(date)
    return resolveWithinDir(this.recapsDir, `${safeDate}.md`, 'Recap path')
  }

  recapDiffFile(date: string, stamp: string): string {
    const safeDate = assertSafeDateToken(date)
    const safeStamp = assertSafeFilenameToken(stamp, 'stamp')
    return resolveWithinDir(this.recapsDiffsDir, `${safeDate}-${safeStamp}.diff`, 'Recap diff path')
  }

  recapSnapshotFile(date: string, stamp: string): string {
    const safeDate = assertSafeDateToken(date)
    const safeStamp = assertSafeFilenameToken(stamp, 'stamp')
    return resolveWithinDir(this.recapsSnapshotsDir, `${safeDate}-${safeStamp}.md`, 'Recap snapshot path')
  }

  watcherDir(id: string): string {
    const safeId = assertSafeFilenameToken(id, 'watcherId')
    return resolveWithinDir(this.watchersDir, safeId, 'Watcher directory')
  }

  watcherConfigFile(id: string): string {
    return resolveWithinDir(this.watcherDir(id), 'watcher.json', 'Watcher config path')
  }

  watcherPromptFile(id: string): string {
    return resolveWithinDir(this.watcherDir(id), 'PROMPT.md', 'Watcher prompt path')
  }

  watcherHabitsFile(id: string): string {
    return resolveWithinDir(this.watcherDir(id), 'HABITS.md', 'Watcher habits path')
  }

  watcherRunsDir(id: string): string {
    return resolveWithinDir(this.watcherDir(id), 'runs', 'Watcher runs directory')
  }

  watcherRunFile(id: string, date: string, runId: string): string {
    const runsDir = this.watcherRunsDir(id)
    const safeDate = assertSafeDateToken(date)
    const safeRunId = assertSafeFilenameToken(runId, 'runId')
    return resolveWithinDir(runsDir, `${safeDate}-${safeRunId}.json`, 'Watcher run path')
  }

  async ensureLayout(): Promise<void> {
    const dirs = [
      this.root,
      this.memoryDir,
      this.snapshotsDir,
      this.activityDir,
      this.segmentsDir,
      this.recapsDir,
      this.watchersDir,
      this.runsDir,
      this.workspaceDir,
    ]
    await Promise.all(dirs.map((dir) => fs.mkdir(dir, { recursive: true })))

    const kinds: MemoryKind[] = ['user', 'memory', 'habits']
    await Promise.all(
      kinds.map(async (kind) => {
        try {
          await fs.writeFile(this.memoryFile(kind), MEMORY_FILES[kind].starter, {
            encoding: 'utf8',
            flag: 'wx',
          })
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
            throw err
          }
        }
      }),
    )
  }
}

const META_KEY = 'plugin'

function syncOnboarded(meta: PluginMeta): PluginMeta {
  return {
    ...meta,
    onboarded: meta.onboarded,
    settings: {
      ...meta.settings,
      onboarded: meta.onboarded,
    },
  }
}

/** Persistent Host store combining `dafeiyu_v1` tables and `$DSH_HOME/dafeiyu/` file helpers. */
export class DafeiyuStore {
  private metaWriteChain: Promise<void> = Promise.resolve()

  constructor(
    readonly domain: StorageDomainHandle,
    readonly paths: DafeiyuPaths,
  ) {}

  table<K extends keyof DafeiyuTables>(name: K): DomainTableHandle<DafeiyuTables[K]> {
    return this.domain.table(name)
  }

  getMeta(): PluginMeta {
    const stored = this.domain.table('meta').get(META_KEY)
    if (!stored) {
      return {
        schemaVersion: DOMAIN_VERSION,
        onboarded: false,
        settings: createDefaultSettings({
          onboarded: false,
          allowlistRoots: [this.paths.workspaceDir],
        }),
      }
    }
    return syncOnboarded(stored)
  }

  async updateMeta(
    updater: (current: PluginMeta) => PluginMeta | Promise<PluginMeta>,
  ): Promise<PluginMeta> {
    const run = async (): Promise<PluginMeta> => {
      const current = this.getMeta()
      const nextRaw = await updater(current)
      if (nextRaw === current) {
        return current
      }
      const normalized = pluginMetaSchema.parse(syncOnboarded(nextRaw))
      await this.domain.table('meta').put(META_KEY, normalized)
      return normalized
    }

    const op = this.metaWriteChain.then(run, run)
    this.metaWriteChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  async saveMeta(meta: PluginMeta): Promise<void> {
    await this.updateMeta(() => ({ ...meta }))
  }

  getSettings(): SettingsState {
    return this.getMeta().settings
  }

  async updateSettings(patch: Partial<SettingsState>): Promise<SettingsState> {
    const updated = await this.updateMeta((current) => {
      const nextOnboarded = patch.onboarded !== undefined ? patch.onboarded : current.onboarded
      const mergedSettings = settingsStateSchema.parse({
        ...current.settings,
        ...patch,
        onboarded: nextOnboarded,
      })
      return {
        ...current,
        onboarded: nextOnboarded,
        settings: mergedSettings,
      }
    })
    return updated.settings
  }

  async readMemorySnapshot(): Promise<{ user: string; memory: string; habits: string; hash: string }> {
    const readOrEmpty = async (filePath: string): Promise<string> => {
      try {
        return await fs.readFile(filePath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return ''
        }
        throw err
      }
    }

    const [rawUser, rawMemory, rawHabits] = await Promise.all([
      readOrEmpty(this.paths.memoryFile('user')),
      readOrEmpty(this.paths.memoryFile('memory')),
      readOrEmpty(this.paths.memoryFile('habits')),
    ])

    const user = truncateMemoryContent(rawUser, DEFAULTS.memoryCharLimits.user)
    const memory = truncateMemoryContent(rawMemory, DEFAULTS.memoryCharLimits.memory)
    const habits = truncateMemoryContent(rawHabits, DEFAULTS.memoryCharLimits.habits)
    const hash = sha256Hex(JSON.stringify({ user, memory, habits }))

    return { user, memory, habits, hash }
  }

  async writeRunOutput(runId: string, content: string): Promise<string> {
    const filePath = this.paths.runOutputFile(runId)
    await atomicWriteFile(filePath, content)
    return filePath
  }

  async writeHandoff(seq: number, content: string): Promise<string> {
    const filePath = this.paths.handoffFile(seq)
    await atomicWriteFile(filePath, content)
    return filePath
  }

  async readRelativeFile(relPath: string): Promise<string | null> {
    const trimmed = relPath.trim()
    if (!trimmed || path.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed) || path.posix.isAbsolute(trimmed)) {
      throw new Error(`Relative path required inside dafeiyu root: "${relPath}"`)
    }

    const resolved = path.resolve(this.paths.root, trimmed)
    if (!isPathWithinRoot(resolved, this.paths.root)) {
      throw new Error(`Path traversal outside dafeiyu root rejected: "${relPath}"`)
    }

    try {
      const [realRoot, realTarget] = await Promise.all([
        fs.realpath(this.paths.root),
        fs.realpath(resolved),
      ])
      if (!isPathWithinRoot(realTarget, realRoot)) {
        throw new Error(`Symlink escape outside dafeiyu root rejected: "${relPath}"`)
      }
      return await fs.readFile(realTarget, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null
      }
      throw err
    }
  }
}
