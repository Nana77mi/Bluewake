import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import {
  projectTaskCardForTool,
  projectTaskRunForTool,
  toLosslessJson,
} from '../shared/lossless-json.js'
import {
  taskCardStatusSchema,
  type DailyBudget,
  type DailyRecap,
  type SettingsState,
  type SinkConnection,
  type SourceCursor,
  type TaskCard,
  type TaskRun,
  type TemplateDefinition,
  type TurnOrigin,
  type WatcherEnvelope,
  type WatcherInstance,
} from '../shared/schemas.js'
import type { CollectSourcesResult } from './activity-pool.js'
import {
  getOptionalService,
  type DshAgent,
  type DshToolDefinition,
  type DshToolRunContext,
  type DshToolsService,
} from './adapter.js'
import { formatDateInTimezone } from './budget.js'
import type { OwnerLease } from './lease.js'
import type { SegmentManager } from './segments.js'
import type { SessionOwnership } from './sentinel.js'
import type { DafeiyuStore } from './storage.js'
import type {
  CreateCardInput,
  DispatchTaskRequest,
  DispatchTaskResult,
  TaskManager,
  UpdateCardPatch,
} from './tasks.js'
import type { CreateWatcherInput, WatcherRunRecord, WatcherStore } from './watcher-store.js'

export interface MemorySearchHit {
  file: string
  line: number
  snippet: string
}

export interface SourceStatusInfo {
  id: string
  label: string
  enabled: boolean
  config: Record<string, unknown>
  detect: {
    available: boolean
    path?: string
    reason?: string
    setupHint?: string
  }
  cursor: SourceCursor | null
}

export interface EngineStatusInfo {
  id: string
  label: string
  available: boolean
  version?: string
  reason?: string
  setupHint?: string
  path?: string
}

export interface GreetStewardResult {
  status: 'sent' | 'skipped_busy' | 'skipped_quiet_hours' | 'no_active_segment'
}

export interface SinkConnectionView extends SinkConnection {
  credentialConfigured: boolean
}

export interface UpdateWatcherPatch
  extends Omit<Partial<WatcherInstance>, 'schedule' | 'budget' | 'outputPolicy'> {
  schedule?: Partial<WatcherInstance['schedule']>
  budget?: Partial<WatcherInstance['budget']>
  outputPolicy?: Partial<WatcherInstance['outputPolicy']>
  prompt?: string
}

export interface DafeiyuServiceApi {
  readonly store: DafeiyuStore
  readonly lease: OwnerLease
  readonly tasks: TaskManager
  readonly segments: SegmentManager
  readonly watcherStore: WatcherStore
  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined
  createTask(input: CreateCardInput): Promise<{ card: TaskCard | null; deduplicated: boolean }>
  updateTask(id: string, patch: UpdateCardPatch): Promise<TaskCard>
  dispatchTask(req: DispatchTaskRequest): Promise<DispatchTaskResult>
  cancelTask(id: string): Promise<TaskCard>
  scheduleFollowUp(taskCardId: string, followUpAtIso: string): Promise<TaskCard>
  readRunOutput(runId: string, maxChars?: number): Promise<{ run: TaskRun; output: string }>
  searchMemory(query: string, limit?: number): Promise<MemorySearchHit[]>
  updateSettings(patch: Partial<SettingsState>): Promise<SettingsState>
  listSources(): Promise<SourceStatusInfo[]>
  scanSources(opts?: {
    sourceIds?: string[]
    limit?: number
    since?: string
  }): Promise<CollectSourcesResult & { count: number }>
  enableProactive(opts?: {
    sources?: string[]
    greet?: boolean
  }): Promise<{
    settings: SettingsState
    watcher: WatcherInstance | null
    greeting?: GreetStewardResult
  }>
  greetSteward(opts?: { scan?: boolean; force?: boolean }): Promise<GreetStewardResult>
  listEngines(): Promise<EngineStatusInfo[]>
  listTemplates(): TemplateDefinition[]
  listWatchers(): WatcherInstance[]
  getWatcher(id: string): Promise<{ watcher: WatcherInstance; prompt: string; habits: string } | undefined>
  createWatcher(
    input: CreateWatcherInput,
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }>
  updateWatcher(
    id: string,
    patch: UpdateWatcherPatch,
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }>
  setWatcherMode(
    id: string,
    mode: WatcherInstance['mode'],
    opts: { origin: TurnOrigin; accessMode?: string },
  ): Promise<{ watcher: WatcherInstance; pendingUpgradeAttentionId?: string }>
  deleteWatcher(id: string): Promise<{ ok: true }>
  runWatcher(
    id: string,
    opts?: { force?: boolean; date?: string; confirmOverwrite?: boolean },
  ): Promise<{ envelope: WatcherEnvelope }>
  listWatcherRuns(id: string, limit?: number): Promise<WatcherRunRecord[]>
  listRecaps(): DailyRecap[]
  readRecap(
    date: string,
  ): Promise<{ recap: DailyRecap | null; markdown: string; canRegenerate: boolean }>
  saveRecapEdit(date: string, markdown: string): Promise<{ recap: DailyRecap; diffPath: string }>
  regenerateRecap(
    date: string,
    opts?: { confirmOverwrite?: boolean },
  ): Promise<{ envelope: WatcherEnvelope; recap: DailyRecap | null; markdown: string }>
  exportRecap(
    date: string,
    connectionId?: string,
  ): Promise<{ ok: true; connectionId: string; date: string }>
  listSinks(): Array<{ id: string; label: string }>
  listSinkConnections(): Promise<SinkConnectionView[]>
  createSinkConnection(input: {
    id?: string
    sinkId: string
    label: string
    config: Record<string, unknown>
    enabled?: boolean
    secret?: string
  }): Promise<SinkConnectionView>
  updateSinkConnection(
    id: string,
    patch: {
      label?: string
      config?: Record<string, unknown>
      enabled?: boolean
      secret?: string | null
    },
  ): Promise<SinkConnectionView>
  deleteSinkConnection(id: string): Promise<{ ok: true }>
  getBudget(): {
    today: DailyBudget
    caps: {
      autonomousDailyTokenCap: number
      watcherDailyTokenCap: number
      autonomousMissingUsageRunCap: number
    }
  }
}

const listTasksArgsSchema = z.object({
  status: z.array(taskCardStatusSchema).optional(),
  engine: z.enum(['dsh', 'codex', 'agy', 'manual']).optional(),
})

const createTaskArgsSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string().optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  engine: z.enum(['dsh', 'codex', 'agy', 'manual']).optional(),
  cwd: z.string().optional(),
  tags: z.array(z.string()).optional(),
  followUpAt: z.string().optional(),
})

const updateTaskArgsSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  status: taskCardStatusSchema.optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  engine: z.enum(['dsh', 'codex', 'agy', 'manual']).optional(),
  cwd: z.string().optional(),
  tags: z.array(z.string()).optional(),
  progressNote: z.string().optional(),
})

const dispatchTaskArgsSchema = z.object({
  taskCardId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  prompt: z.string().trim().min(1),
  engine: z.enum(['dsh', 'codex', 'agy']).optional(),
  cwd: z.string().trim().min(1).optional(),
  permissionTier: z.enum(['readonly', 'workspace-write']).optional(),
})

const cancelTaskArgsSchema = z.object({
  id: z.string().trim().min(1),
})

const readTaskResultArgsSchema = z
  .object({
    taskCardId: z.string().trim().min(1).optional(),
    runId: z.string().trim().min(1).optional(),
    maxChars: z.number().int().positive().max(20_000).optional(),
  })
  .refine((v) => Boolean(v.taskCardId || v.runId), {
    message: 'Either taskCardId or runId is required',
  })

const scheduleFollowUpArgsSchema = z.object({
  taskCardId: z.string().trim().min(1),
  followUpAt: z.string().trim().min(1),
})

const searchMemoryArgsSchema = z.object({
  query: z.string().trim().min(1),
  limit: z.number().int().min(1).max(10).optional(),
})

const listWatchersArgsSchema = z.object({}).strict()

const runWatcherArgsSchema = z.object({
  watcherId: z.string().trim().min(1),
  force: z.boolean().optional(),
  date: z.string().trim().min(1).optional(),
})

const setWatcherModeArgsSchema = z.object({
  watcherId: z.string().trim().min(1),
  mode: z.enum(['off', 'observe', 'auto']),
})

const scanHistoryArgsSchema = z.object({
  sourceIds: z.array(z.string().trim().min(1)).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  since: z.string().trim().min(1).optional(),
})

const readRecapArgsSchema = z.object({
  date: z.string().trim().min(1).optional(),
})

function resolveCallerSessionId(exec: DshToolRunContext | undefined, ctx: Context): string | undefined {
  if (exec?.agent?.session?.id) return exec.agent.session.id
  if (exec?.session?.id) return exec.session.id
  if (exec?.sessionId) return exec.sessionId
  const agent = getOptionalService<DshAgent>(ctx, 'agent')
  if (agent?.session?.id) return agent.session.id
  const session = getOptionalService<{ id?: string }>(ctx, 'session')
  if (session?.id) return session.id
  return getOptionalService<string>(ctx, 'sessionId')
}

function assertActiveStewardCaller(
  service: DafeiyuServiceApi,
  exec: DshToolRunContext | undefined,
  ctx: Context,
): string {
  const leaseStatus = service.lease.status()
  if (!leaseStatus.isOwner) {
    throw new Error(
      `Steward tool rejected: host is in passive mode (owner PID: ${leaseStatus.current?.pid ?? 'unknown'})`,
    )
  }

  const callerSessionId = resolveCallerSessionId(exec, ctx)
  const activeSeg = service.segments.getActiveSegment()
  if (!callerSessionId || !activeSeg || callerSessionId !== activeSeg.sessionId) {
    throw new Error(
      `Steward tool rejected: session "${callerSessionId ?? 'unknown'}" is not the active Steward segment`,
    )
  }

  return callerSessionId
}

function makeToolOutput(): DshToolDefinition['output'] {
  return {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      },
    ],
  }
}

/**
 * Register the 13 Steward-only tools onto `ctx.tools`.
 * Mounted strictly by `dsh-dafeiyu/policy` when `role === 'steward'`; never exposes authority-granting tools.
 */
export function registerStewardTools(ctx: Context, service: DafeiyuServiceApi): () => void {
  const tools = getOptionalService<DshToolsService>(ctx, 'tools')
  if (!tools) {
    throw new Error('ctx.tools is required to register Steward tools')
  }

  const output = makeToolOutput()

  const definitions: DshToolDefinition[] = [
    {
      name: 'dafeiyu_list_tasks',
      description: 'List Dafeiyu TaskCards, optionally filtered by status or execution engine.',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'array',
            items: {
              type: 'string',
              enum: [
                'candidate',
                'todo',
                'running',
                'waiting_human',
                'waiting_watch',
                'blocked',
                'review',
                'done',
                'failed',
                'cancelled',
              ],
            },
          },
          engine: { type: 'string', enum: ['dsh', 'codex', 'agy', 'manual'] },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = listTasksArgsSchema.parse(rawArgs ?? {})
        const tasks = service.tasks.listCards(args)
        return { tasks }
      },
    },
    {
      name: 'dafeiyu_create_task',
      description: 'Create a new Dafeiyu TaskCard in the todo queue.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          priority: { type: 'string', enum: ['low', 'normal', 'high'] },
          engine: { type: 'string', enum: ['dsh', 'codex', 'agy', 'manual'] },
          cwd: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          followUpAt: { type: 'string' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = createTaskArgsSchema.parse(rawArgs)
        return service.createTask({
          ...args,
          origin: 'steward_split',
          isCandidate: false,
        })
      },
    },
    {
      name: 'dafeiyu_update_task',
      description: 'Update metadata or status of an existing non-candidate TaskCard.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: {
            type: 'string',
            enum: [
              'todo',
              'running',
              'waiting_human',
              'waiting_watch',
              'blocked',
              'review',
              'done',
              'failed',
              'cancelled',
            ],
          },
          priority: { type: 'string', enum: ['low', 'normal', 'high'] },
          engine: { type: 'string', enum: ['dsh', 'codex', 'agy', 'manual'] },
          cwd: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          progressNote: { type: 'string' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = updateTaskArgsSchema.parse(rawArgs)
        const existing = service.tasks.getCard(args.id)
        if (existing?.status === 'candidate' && args.status === 'todo') {
          throw new Error('Candidate TaskCards must be accepted explicitly by the user')
        }
        const { id, ...patch } = args
        const card = await service.updateTask(id, patch)
        return { card }
      },
    },
    {
      name: 'dafeiyu_dispatch_task',
      description:
        'Dispatch a background worker TaskRun asynchronously and return immediately with card/run IDs.',
      parameters: {
        type: 'object',
        properties: {
          taskCardId: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          prompt: { type: 'string' },
          engine: { type: 'string', enum: ['dsh', 'codex', 'agy'] },
          cwd: { type: 'string' },
          permissionTier: { type: 'string', enum: ['readonly', 'workspace-write'] },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const callerSessionId = assertActiveStewardCaller(service, exec, ctx)
        const args = dispatchTaskArgsSchema.parse(rawArgs)
        const ownership = service.resolveOwnership(callerSessionId, exec?.agent)
        const origin: TurnOrigin =
          ownership?.turnOrigin ?? service.segments.getTurnOrigin(callerSessionId)
        const accessMode = ownership?.accessMode ?? 'workspace-write'

        return service.dispatchTask({
          taskCardId: args.taskCardId,
          title: args.title,
          description: args.description,
          prompt: args.prompt,
          engine: args.engine ?? 'dsh',
          cwd: args.cwd ?? service.store.paths.workspaceDir,
          permissionTier: args.permissionTier ?? 'readonly',
          origin,
          accessMode,
        })
      },
    },
    {
      name: 'dafeiyu_cancel_task',
      description: 'Cancel a queued or running TaskCard and its active TaskRun.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = cancelTaskArgsSchema.parse(rawArgs)
        const card = await service.cancelTask(args.id)
        return { card: projectTaskCardForTool(card) }
      },
    },
    {
      name: 'dafeiyu_read_task_result',
      description: 'Read bounded output markdown and metadata for a completed or paused TaskRun.',
      parameters: {
        type: 'object',
        properties: {
          taskCardId: { type: 'string' },
          runId: { type: 'string' },
          maxChars: { type: 'number' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = readTaskResultArgsSchema.parse(rawArgs)

        let card: TaskCard | undefined
        let targetRunId = args.runId

        if (args.taskCardId) {
          card = service.tasks.getCard(args.taskCardId)
          if (!card) {
            throw new Error(`TaskCard "${args.taskCardId}" not found`)
          }
          if (!targetRunId) {
            targetRunId = card.latestRunId ?? service.tasks.listRuns(card.id).at(-1)?.id
          }
        }

        if (!targetRunId) {
          throw new Error(`No TaskRun found for TaskCard "${args.taskCardId}"`)
        }

        const { run, output: runOutput } = await service.readRunOutput(targetRunId, args.maxChars)
        if (!card) {
          card = service.tasks.getCard(run.taskCardId)
        }
        return {
          ...(card ? { card: projectTaskCardForTool(card) } : {}),
          run: projectTaskRunForTool(run),
          output: runOutput,
        }
      },
    },
    {
      name: 'dafeiyu_schedule_followup',
      description: 'Schedule a follow-up ISO timestamp reminder on a waiting or blocked TaskCard.',
      parameters: {
        type: 'object',
        properties: {
          taskCardId: { type: 'string' },
          followUpAt: { type: 'string' },
        },
        required: ['taskCardId', 'followUpAt'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = scheduleFollowUpArgsSchema.parse(rawArgs)
        const card = await service.scheduleFollowUp(args.taskCardId, args.followUpAt)
        return { card }
      },
    },
    {
      name: 'dafeiyu_search_memory',
      description:
        'Case-insensitive substring search across USER.md, MEMORY.md, HABITS.md, segment handoffs, and daily recaps (max 10 hits of <=300 chars).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = searchMemoryArgsSchema.parse(rawArgs)
        const hits = await service.searchMemory(args.query, args.limit ?? 10)
        return { query: args.query, hits }
      },
    },
    {
      name: 'dafeiyu_list_watchers',
      description:
        'List configured Dafeiyu watchers with their mode, schedule, triggers, and run status.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        listWatchersArgsSchema.parse(rawArgs ?? {})
        const watchers = service.listWatchers().map((w) => ({
          id: w.id,
          name: w.name,
          mode: w.mode,
          schedule: w.schedule,
          triggers: w.triggers ?? ['schedule'],
          ...(w.lastStatus ? { lastStatus: w.lastStatus } : {}),
          ...(w.lastRunAt ? { lastRunAt: w.lastRunAt } : {}),
          ...(w.nextRunAt ? { nextRunAt: w.nextRunAt } : {}),
        }))
        return { watchers }
      },
    },
    {
      name: 'dafeiyu_run_watcher',
      description: 'Manually trigger a single Dafeiyu watcher run (user turns only).',
      parameters: {
        type: 'object',
        properties: {
          watcherId: { type: 'string' },
          force: { type: 'boolean' },
          date: { type: 'string' },
        },
        required: ['watcherId'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const callerSessionId = assertActiveStewardCaller(service, exec, ctx)
        const ownership = service.resolveOwnership(callerSessionId, exec?.agent)
        const origin: TurnOrigin =
          ownership?.turnOrigin ?? service.segments.getTurnOrigin(callerSessionId)
        if (origin === 'system') {
          throw new Error('System-initiated turns cannot trigger watcher runs')
        }
        const args = runWatcherArgsSchema.parse(rawArgs)
        return service.runWatcher(args.watcherId, {
          force: args.force,
          date: args.date,
        })
      },
    },
    {
      name: 'dafeiyu_set_watcher_mode',
      description:
        'Change a watcher mode between off, observe, and auto (auto requires user turn and full-access approval).',
      parameters: {
        type: 'object',
        properties: {
          watcherId: { type: 'string' },
          mode: { type: 'string', enum: ['off', 'observe', 'auto'] },
        },
        required: ['watcherId', 'mode'],
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        const callerSessionId = assertActiveStewardCaller(service, exec, ctx)
        const args = setWatcherModeArgsSchema.parse(rawArgs)
        const ownership = service.resolveOwnership(callerSessionId, exec?.agent)
        const origin: TurnOrigin =
          ownership?.turnOrigin ?? service.segments.getTurnOrigin(callerSessionId)
        if (origin === 'system' && args.mode === 'auto') {
          throw new Error('System-initiated turns cannot set a watcher to auto mode')
        }
        return service.setWatcherMode(args.watcherId, args.mode, {
          origin,
          accessMode: ownership?.accessMode,
        })
      },
    },
    {
      name: 'dafeiyu_scan_history',
      description:
        'Run a zero-token incremental scan across enabled activity sources and store redacted items in the activity pool.',
      parameters: {
        type: 'object',
        properties: {
          sourceIds: { type: 'array', items: { type: 'string' } },
          limit: { type: 'number' },
          since: { type: 'string' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = scanHistoryArgsSchema.parse(rawArgs ?? {})
        return service.scanSources(args)
      },
    },
    {
      name: 'dafeiyu_read_recap',
      description:
        'Read the daily recap markdown and metadata for a calendar date (defaults to today in configured timezone).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (rawArgs, exec) => {
        assertActiveStewardCaller(service, exec, ctx)
        const args = readRecapArgsSchema.parse(rawArgs ?? {})
        const targetDate =
          args.date ?? formatDateInTimezone(Date.now(), service.store.getSettings().timezone)
        const res = await service.readRecap(targetDate)
        return { date: targetDate, ...res }
      },
    },
  ]

  const disposers = definitions.map((def) =>
    tools.register({
      ...def,
      execute: async (rawArgs, exec) => toLosslessJson(await def.execute(rawArgs, exec)),
    }),
  )
  let disposed = false

  return () => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try {
        disposers[i]!()
      } catch {
        // Best-effort tool unregistration
      }
    }
  }
}
