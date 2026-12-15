import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import {
  taskCardStatusSchema,
  type TaskCard,
  type TaskRun,
  type TurnOrigin,
} from '../shared/schemas.js'
import {
  getOptionalService,
  type DshAgent,
  type DshToolDefinition,
  type DshToolRunContext,
  type DshToolsService,
} from './adapter.js'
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

export interface MemorySearchHit {
  file: string
  line: number
  snippet: string
}

export interface DafeiyuServiceApi {
  readonly store: DafeiyuStore
  readonly lease: OwnerLease
  readonly tasks: TaskManager
  readonly segments: SegmentManager
  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined
  createTask(input: CreateCardInput): Promise<{ card: TaskCard | null; deduplicated: boolean }>
  updateTask(id: string, patch: UpdateCardPatch): Promise<TaskCard>
  dispatchTask(req: DispatchTaskRequest): Promise<DispatchTaskResult>
  cancelTask(id: string): Promise<TaskCard>
  scheduleFollowUp(taskCardId: string, followUpAtIso: string): Promise<TaskCard>
  readRunOutput(runId: string, maxChars?: number): Promise<{ run: TaskRun; output: string }>
  searchMemory(query: string, limit?: number): Promise<MemorySearchHit[]>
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
 * Register the 8 Steward-only tools onto `ctx.tools`.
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
        return { card }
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
        return { card, run, output: runOutput }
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
  ]

  const disposers = definitions.map((def) => tools.register(def))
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
