import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULTS, M2_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import {
  resolveM2Settings,
  watcherEnvelopeSchema,
  watcherInstanceSchema,
  type SettingsState,
  type TemplateDefinition,
  type WatcherEnvelope,
  type WatcherInstance,
} from '../shared/schemas.js'
import { computeNextRunAt, type TriggerEvent } from './scheduler.js'
import { atomicWriteFile, type DafeiyuStore } from './storage.js'
import { BUILTIN_TEMPLATES, SEEDED_WATCHER_IDS, getBuiltinTemplate } from './templates.js'

export type WatcherRunTrigger = TriggerEvent | { kind: 'manual' }

export type WatcherRunRecord = WatcherEnvelope & {
  trigger?: WatcherRunTrigger
  createdAt?: string
}

export interface CreateWatcherInput {
  id?: string
  name?: string
  templateId?: string
  templateVersion?: number
  description?: string
  mode?: WatcherInstance['mode']
  prompt?: string
  habits?: string
  schedule?: Partial<WatcherInstance['schedule']>
  sources?: WatcherInstance['sources']
  sinkBindings?: WatcherInstance['sinkBindings']
  model?: WatcherInstance['model']
  budget?: Partial<WatcherInstance['budget']>
  outputPolicy?: Partial<WatcherInstance['outputPolicy']>
  triggers?: WatcherInstance['triggers']
  cooldownMinutes?: number
  allowEmptyRun?: boolean
}

export interface WatcherStoreOptions {
  now?: () => number
  resolveTemplate?: (id: string) => TemplateDefinition | undefined
}

const DAILY_TIME_RE = /^(\d{1,2}):(\d{2})$/

function parseDailyRecapCron(rawTime: string): string {
  const match = DAILY_TIME_RE.exec(rawTime.trim())
  if (match) {
    const hour = Number(match[1])
    const minute = Number(match[2])
    if (Number.isInteger(hour) && Number.isInteger(minute) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${minute} ${hour} * * *`
    }
  }
  const fallback = DAILY_TIME_RE.exec(M2_DEFAULTS.dailyRecapTime)!
  return `${Number(fallback[2])} ${Number(fallback[1])} * * *`
}

function stripUndefinedKeys<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  return out as T
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

function sameSchedule(a: WatcherInstance['schedule'], b: WatcherInstance['schedule']): boolean {
  return (
    a.kind === b.kind &&
    a.expression === b.expression &&
    a.timezone === b.timezone &&
    a.jitterPercent === b.jitterPercent &&
    a.quietHours?.start === b.quietHours?.start &&
    a.quietHours?.end === b.quietHours?.end
  )
}

async function fileExists(filePath: string): Promise<boolean> {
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

async function readTextOrEmpty(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }
    throw err
  }
}

/** Filesystem-backed store for `watchers/<id>/watcher.json`, `PROMPT.md`, `HABITS.md`, and run logs. */
export class WatcherStore {
  private readonly now: () => number
  private readonly resolveTemplate: (id: string) => TemplateDefinition | undefined
  private readonly watchers = new Map<string, WatcherInstance>()
  private writeChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: DafeiyuStore,
    opts: WatcherStoreOptions = {},
  ) {
    this.now = opts.now ?? Date.now
    this.resolveTemplate =
      opts.resolveTemplate ?? ((id) => getBuiltinTemplate(id))
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const op = this.writeChain.then(fn, fn)
    this.writeChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  private lookupTemplate(templateId: string): TemplateDefinition | undefined {
    return this.resolveTemplate(templateId) ?? BUILTIN_TEMPLATES.find((t) => t.id === templateId)
  }

  async loadAll(): Promise<WatcherInstance[]> {
    return this.enqueueWrite(async () => {
      this.watchers.clear()
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(this.store.paths.watchersDir, { withFileTypes: true })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return []
        }
        throw err
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        let configPath: string
        try {
          configPath = this.store.paths.watcherConfigFile(entry.name)
        } catch {
          continue
        }
        try {
          const raw = await fs.readFile(configPath, 'utf8')
          const parsed = watcherInstanceSchema.parse(JSON.parse(raw))
          this.watchers.set(parsed.id, parsed)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            continue
          }
          // Skip corrupt watcher.json rather than breaking all watchers
          continue
        }
      }

      return this.list()
    })
  }

  list(): WatcherInstance[] {
    return Array.from(this.watchers.values(), (w) => structuredClone(w)).sort((a, b) =>
      a.id.localeCompare(b.id),
    )
  }

  get(id: string): WatcherInstance | undefined {
    const found = this.watchers.get(id)
    return found ? structuredClone(found) : undefined
  }

  async readPrompt(id: string): Promise<string> {
    return readTextOrEmpty(this.store.paths.watcherPromptFile(id))
  }

  async readHabits(id: string): Promise<string> {
    return readTextOrEmpty(this.store.paths.watcherHabitsFile(id))
  }

  async seedDefaults(timezone: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const tz = timezone || 'UTC'
      const dailyTpl = getBuiltinTemplate(SEEDED_WATCHER_IDS.dailyRecap)!
      const dotTpl = getBuiltinTemplate(SEEDED_WATCHER_IDS.dotCompanion)!

      await this.seedOneUnlocked(SEEDED_WATCHER_IDS.dailyRecap, dailyTpl, {
        schedule: { ...dailyTpl.defaultSchedule, timezone: tz },
      })

      await this.seedOneUnlocked(SEEDED_WATCHER_IDS.dotCompanion, dotTpl, {
        schedule: { ...dotTpl.defaultSchedule, timezone: tz },
        cooldownMinutes: dotTpl.defaultCooldownMinutes ?? M2_DEFAULTS.cooldownMinutes,
      })
    })
  }

  private async seedOneUnlocked(
    id: string,
    tpl: TemplateDefinition,
    overrides: Partial<CreateWatcherInput>,
  ): Promise<void> {
    const configPath = this.store.paths.watcherConfigFile(id)
    if (this.watchers.has(id) || (await fileExists(configPath))) {
      if (!this.watchers.has(id)) {
        try {
          const raw = await fs.readFile(configPath, 'utf8')
          const parsed = watcherInstanceSchema.parse(JSON.parse(raw))
          this.watchers.set(parsed.id, parsed)
        } catch {
          // Leave unreadable custom file untouched
        }
      }
      return
    }

    await this.createUnlocked({
      id,
      name: tpl.name,
      templateId: tpl.id,
      templateVersion: tpl.version,
      description: tpl.description,
      mode: 'observe',
      prompt: tpl.defaultPrompt,
      sources: tpl.defaultSources ?? 'all-enabled',
      sinkBindings: [],
      outputPolicy: { ...tpl.defaultOutputPolicy },
      triggers: tpl.defaultTriggers ? [...tpl.defaultTriggers] : ['schedule'],
      ...overrides,
    })
  }

  async create(input: CreateWatcherInput): Promise<WatcherInstance> {
    return this.enqueueWrite(() => this.createUnlocked(input))
  }

  private async createUnlocked(input: CreateWatcherInput): Promise<WatcherInstance> {
    const nowMs = this.now()
    const templateId = input.templateId ?? 'blank-watcher'
    const tpl = this.lookupTemplate(templateId)
    if (!tpl) {
      throw new Error(`Unknown watcher template: "${templateId}"`)
    }

    const id = input.id?.trim() || createId('w', nowMs)
    const configPath = this.store.paths.watcherConfigFile(id)
    if (this.watchers.has(id) || (await fileExists(configPath))) {
      throw new Error(`Watcher "${id}" already exists`)
    }

    const settingsTz = this.store.getSettings().timezone || 'UTC'
    const schedule: WatcherInstance['schedule'] = {
      ...tpl.defaultSchedule,
      timezone: settingsTz,
      ...(input.schedule ?? {}),
    }
    const nextRunAt = computeNextRunAt(schedule, nowMs) ?? undefined

    const candidate = stripUndefinedKeys({
      id,
      name: input.name ?? tpl.name,
      templateId: tpl.id,
      templateVersion: input.templateVersion ?? tpl.version,
      description: input.description ?? tpl.description,
      mode: input.mode ?? 'observe',
      schedule,
      sources: input.sources ?? tpl.defaultSources ?? 'all-enabled',
      sinkBindings: input.sinkBindings ? structuredClone(input.sinkBindings) : [],
      model: input.model ? structuredClone(input.model) : undefined,
      budget: {
        maxWallMsPerRun: input.budget?.maxWallMsPerRun ?? M2_DEFAULTS.watcherMaxWallMs,
        maxDailyTokens: input.budget?.maxDailyTokens ?? DEFAULTS.watcherDailyTokenCap,
      },
      outputPolicy: {
        ...tpl.defaultOutputPolicy,
        ...(input.outputPolicy ?? {}),
      },
      nextRunAt,
      consecutiveFailures: 0,
      triggers: input.triggers ?? tpl.defaultTriggers,
      cooldownMinutes: input.cooldownMinutes ?? tpl.defaultCooldownMinutes,
      allowEmptyRun: input.allowEmptyRun,
    })

    const parsed = watcherInstanceSchema.parse(candidate)
    await fs.mkdir(this.store.paths.watcherRunsDir(id), { recursive: true })
    await atomicWriteFile(configPath, `${JSON.stringify(parsed, null, 2)}\n`)

    const promptPath = this.store.paths.watcherPromptFile(id)
    if (!(await fileExists(promptPath))) {
      await atomicWriteFile(promptPath, input.prompt ?? tpl.defaultPrompt)
    }

    const habitsPath = this.store.paths.watcherHabitsFile(id)
    if (!(await fileExists(habitsPath))) {
      await atomicWriteFile(habitsPath, input.habits ?? `# ${parsed.name} Habits\n`)
    }

    this.watchers.set(id, parsed)
    return structuredClone(parsed)
  }

  async update(
    id: string,
    patch: Partial<WatcherInstance> & { prompt?: string },
  ): Promise<WatcherInstance> {
    return this.enqueueWrite(() => this.updateUnlocked(id, patch))
  }

  private async updateUnlocked(
    id: string,
    patch: Partial<WatcherInstance> & { prompt?: string },
  ): Promise<WatcherInstance> {
    const existing = this.watchers.get(id)
    if (!existing) {
      throw new Error(`Watcher "${id}" not found`)
    }

    const { prompt, ...restPatch } = patch
    const mergedRaw: Record<string, unknown> = { ...existing, ...restPatch, id }

    if (
      restPatch.schedule !== undefined &&
      !sameSchedule(existing.schedule, restPatch.schedule) &&
      restPatch.nextRunAt === undefined
    ) {
      mergedRaw.nextRunAt = computeNextRunAt(restPatch.schedule, this.now()) ?? undefined
    }

    const cleaned = stripUndefinedKeys(mergedRaw)
    const parsed = watcherInstanceSchema.parse(cleaned)
    const configPath = this.store.paths.watcherConfigFile(id)

    if (prompt !== undefined) {
      await atomicWriteFile(this.store.paths.watcherPromptFile(id), prompt)
    }
    await atomicWriteFile(configPath, `${JSON.stringify(parsed, null, 2)}\n`)

    this.watchers.set(id, parsed)
    return structuredClone(parsed)
  }

  async delete(id: string): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const dir = this.store.paths.watcherDir(id)
      const existed = this.watchers.delete(id) || (await fileExists(dir))
      await fs.rm(dir, { recursive: true, force: true })
      return existed
    })
  }

  async syncFromSettings(settings: SettingsState): Promise<void> {
    return this.enqueueWrite(async () => {
      const m2 = resolveM2Settings(settings)
      const tz = settings.timezone || 'UTC'

      const daily = this.watchers.get(SEEDED_WATCHER_IDS.dailyRecap)
      if (daily) {
        const nextExpr = parseDailyRecapCron(m2.dailyRecapTime)
        const nextSchedule: WatcherInstance['schedule'] = {
          ...daily.schedule,
          kind: 'cron',
          expression: nextExpr,
          timezone: tz,
        }
        if (!sameSchedule(daily.schedule, nextSchedule)) {
          await this.updateUnlocked(SEEDED_WATCHER_IDS.dailyRecap, { schedule: nextSchedule })
        }
      }

      const dot = this.watchers.get(SEEDED_WATCHER_IDS.dotCompanion)
      if (dot) {
        const nextExpr = `${m2.proactive.intervalMinutes}m`
        const nextSchedule: WatcherInstance['schedule'] = {
          ...dot.schedule,
          kind: 'interval',
          expression: nextExpr,
          timezone: tz,
        }
        const nextTriggers: NonNullable<WatcherInstance['triggers']> = ['schedule']
        if (m2.proactive.wakeOnAgentIdle) nextTriggers.push('agent_idle')
        if (m2.proactive.wakeOnFileBurst) nextTriggers.push('file_burst')
        const nextCooldown = m2.proactive.cooldownMinutes

        const scheduleChanged = !sameSchedule(dot.schedule, nextSchedule)
        const triggersChanged = !sameStringArray(dot.triggers, nextTriggers)
        const cooldownChanged = dot.cooldownMinutes !== nextCooldown

        if (scheduleChanged || triggersChanged || cooldownChanged) {
          await this.updateUnlocked(SEEDED_WATCHER_IDS.dotCompanion, {
            ...(scheduleChanged ? { schedule: nextSchedule } : {}),
            ...(triggersChanged ? { triggers: nextTriggers } : {}),
            ...(cooldownChanged ? { cooldownMinutes: nextCooldown } : {}),
          })
        }
      }
    })
  }

  async writeRun(
    watcherId: string,
    date: string,
    record: WatcherRunRecord,
  ): Promise<void> {
    return this.enqueueWrite(async () => {
      if (!this.watchers.has(watcherId)) {
        return
      }
      const runsDir = this.store.paths.watcherRunsDir(watcherId)
      await fs.mkdir(runsDir, { recursive: true })
      const filePath = this.store.paths.watcherRunFile(watcherId, date, record.runId)
      await atomicWriteFile(filePath, `${JSON.stringify(record, null, 2)}\n`)
    })
  }

  async listRuns(watcherId: string, limit = 20): Promise<WatcherRunRecord[]> {
    const runsDir = this.store.paths.watcherRunsDir(watcherId)
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(runsDir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return []
      }
      throw err
    }

    const items: Array<{ filename: string; record: WatcherRunRecord }> = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const raw = await fs.readFile(path.join(runsDir, entry.name), 'utf8')
        const parsedJson = JSON.parse(raw) as Record<string, unknown>
        const envelope = watcherEnvelopeSchema.parse(parsedJson)
        const record: WatcherRunRecord = {
          ...envelope,
          ...(parsedJson.trigger !== undefined ? { trigger: parsedJson.trigger as WatcherRunTrigger } : {}),
          ...(typeof parsedJson.createdAt === 'string' ? { createdAt: parsedJson.createdAt } : {}),
        }
        items.push({ filename: entry.name, record })
      } catch {
        // Ignore corrupt run record files
      }
    }

    items.sort((a, b) => {
      const ca = a.record.createdAt ?? ''
      const cb = b.record.createdAt ?? ''
      if (ca !== cb) return cb.localeCompare(ca)
      return b.filename.localeCompare(a.filename)
    })

    return items.slice(0, Math.max(0, limit)).map((x) => x.record)
  }
}
