import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { DshToolDefinition } from '../src/host/adapter.js'
import { DshRuntimeAdapter } from '../src/host/adapter.js'
import { CompanionRuntime } from '../src/host/companion-runtime.js'
import {
  SUPPORTED_COMPANION_CARD_KINDS,
  createCompanionToolsRegistrar,
  registerCompanionTools,
  type CompanionToolsHost,
} from '../src/host/companion-tools.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import { Sentinel, type SessionOwnership } from '../src/host/sentinel.js'
import { mountCompanionPolicy } from '../src/host/policy.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import { createDafeiyuRegistries } from '../src/host/registry.js'
import {
  TaskManager,
  type DispatchTaskRequest,
  type DispatchTaskResult,
  type TaskManagerEvent,
} from '../src/host/tasks.js'
import { WikiKnowledgeBridge } from '../src/host/wiki-bridge.js'
import { isLosslessJsonValue, toLosslessJson } from '../src/shared/lossless-json.js'
import type { ActivityItem, ExecutorAdapter, TaskCard, TaskRun } from '../src/shared/schemas.js'

const EXPECTED_TOOLS = [
  'dafeiyu_manage_matter',
  'dafeiyu_manage_commitment',
  'dafeiyu_memory_recall',
  'dafeiyu_memory_write',
  'dafeiyu_dispatch_task',
  'dafeiyu_emit_card',
  'dafeiyu_cancel_task',
  'dafeiyu_read_task_result',
  'dafeiyu_read_recap',
  'dafeiyu_scan_sources',
] as const

const TEST_ENV = {
  homeDir: '/home/tester',
  dshHome: '/home/tester/.dsh',
  platform: 'linux' as NodeJS.Platform,
}

function makeMockAgentCtx() {
  const emitter = new EventEmitter()
  const registered = new Map<string, DshToolDefinition>()
  const toolsSvc = {
    register: (def: DshToolDefinition) => {
      registered.set(def.name, def)
      return () => {
        if (registered.get(def.name) === def) {
          registered.delete(def.name)
        }
      }
    },
    guard: () => () => {},
  }
  const services = new Map<string, unknown>([['tools', toolsSvc]])
  const agentCtx = {
    get: (name: string) => services.get(name),
    on: (event: string, listener: (...args: any[]) => any) => {
      emitter.on(event, listener)
      return () => emitter.off(event, listener)
    },
    plugin: () => {},
    effect: (fn: () => () => void) => {
      const dispose = fn()
      return () => dispose()
    },
  }
  return { agentCtx: agentCtx as any, registered, services, emitter, toolsSvc }
}

function makeHarness(opts?: {
  allowlistRoots?: string[]
  ownership?: Partial<SessionOwnership>
  isLeaseOwner?: boolean
  activeSession?: boolean
  wikiBridge?: WikiKnowledgeBridge
  collectSpy?: CompanionToolsHost['collectConsentedSources']
  dispatchSpy?: CompanionToolsHost['dispatchTask']
  getPerActionApprovalToken?: CompanionToolsHost['getPerActionApprovalToken']
  probeExecutor?: CompanionToolsHost['probeExecutor']
  getCurrentTurnEpoch?: CompanionToolsHost['getCurrentTurnEpoch']
  getLatestUserUtterance?: CompanionToolsHost['getLatestUserUtterance']
  getCurrentTurnNumber?: CompanionToolsHost['getCurrentTurnNumber']
  listTaskCards?: CompanionToolsHost['listTaskCards']
  waitForTaskRun?: CompanionToolsHost['waitForTaskRun']
}) {
  const m3Store = new M3Store(createInMemoryM3Domain())
  const memory = new MemoryEngine({ m3Store, wikiBridge: opts?.wikiBridge })
  const sentinel = new Sentinel()
  const sessionId = 'cmp_test_1'

  const taskCards = new Map<string, TaskCard>()
  const taskRuns = new Map<string, TaskRun>()
  const runOutputs = new Map<string, string>()

  const ownership: SessionOwnership = {
    role: 'steward',
    turnOrigin: 'user',
    accessMode: 'workspace-write',
    cwd: opts?.allowlistRoots?.[0] ?? '/home/tester/projects/cmcc-crawler',
    permissionTier: 'workspace-write',
    ...opts?.ownership,
  }

  let allowlistRoots = opts?.allowlistRoots ?? [
    '/home/tester/projects/cmcc-crawler',
    '/home/tester/projects/xiaoban',
  ]

  const collectConsentedSources =
    opts?.collectSpy ??
    vi.fn(async ({ sourceIds }: { sourceIds: readonly string[] }) => ({
      items: [] as ActivityItem[],
      bySource: Object.fromEntries(
        sourceIds.map((id) => [id, { collected: 0, written: 0, deduplicated: 0 }]),
      ),
    }))

  const defaultDispatch = async (req: DispatchTaskRequest): Promise<DispatchTaskResult> => {
    const id = `tc_${taskCards.size + 1}`
    const runId = `run_${taskRuns.size + 1}`
    const now = new Date().toISOString()
    const card: TaskCard = {
      id,
      title: req.title ?? 'Task',
      description: req.description ?? req.prompt,
      status: 'running',
      priority: 'normal',
      engine: req.engine === 'codex' || req.engine === 'agy' ? req.engine : 'dsh',
      cwd: req.cwd,
      origin: 'steward_split',
      isCandidate: false,
      followUpCount: 0,
      latestRunId: runId,
      createdAt: now,
      updatedAt: now,
      tags: [],
    }
    const run: TaskRun = {
      id: runId,
      taskCardId: id,
      engine: req.engine === 'codex' || req.engine === 'agy' ? req.engine : 'dsh',
      prompt: req.prompt,
      cwd: req.cwd,
      permissionTier: req.permissionTier,
      origin: req.origin,
      status: 'running',
      startedAt: now,
    }
    taskCards.set(id, card)
    taskRuns.set(runId, run)
    runOutputs.set(runId, `Output for ${id}`)
    return { card, run, status: 'running' }
  }

  const dispatchTask = opts?.dispatchSpy ?? vi.fn(defaultDispatch)

  const host: CompanionToolsHost = {
    m3Store,
    memory,
    sentinel,
    wikiBridge: opts?.wikiBridge,
    getSentinelEnv: () => TEST_ENV,
    resolveOwnership: () => ownership,
    getAllowlistRoots: () => allowlistRoots,
    isLeaseOwner: () => opts?.isLeaseOwner ?? true,
    getLeaseOwnerPid: () => 4242,
    isActiveCompanionSession: (sid) => (opts?.activeSession ?? true) && sid === sessionId,
    getTimezone: () => 'UTC',
    getTaskCard: (id) => taskCards.get(id),
    listTaskCards: opts?.listTaskCards,
    listTaskRuns: (cardId) =>
      Array.from(taskRuns.values()).filter((r) => r.taskCardId === cardId),
    waitForTaskRun: opts?.waitForTaskRun,
    probeExecutor: opts?.probeExecutor,
    getCurrentTurnEpoch: opts?.getCurrentTurnEpoch,
    getLatestUserUtterance: opts?.getLatestUserUtterance,
    getCurrentTurnNumber: opts?.getCurrentTurnNumber,
    updateTaskCardStatus: vi.fn(async (id, status) => {
      const cur = taskCards.get(id)
      if (!cur) throw new Error(`TaskCard ${id} not found`)
      const next: TaskCard = { ...cur, status, updatedAt: new Date().toISOString() }
      taskCards.set(id, next)
      return next
    }),
    dispatchTask,
    cancelTask: vi.fn(async (id) => {
      const cur = taskCards.get(id)
      if (!cur) throw new Error(`TaskCard ${id} not found`)
      const next: TaskCard = { ...cur, status: 'cancelled', updatedAt: new Date().toISOString() }
      taskCards.set(id, next)
      return next
    }),
    readTaskResult: vi.fn(async ({ taskCardId, runId, maxChars }) => {
      const card = taskCardId ? taskCards.get(taskCardId) : undefined
      const resolvedRunId = runId ?? card?.latestRunId
      if (!resolvedRunId) throw new Error('Run not found')
      const run = taskRuns.get(resolvedRunId)
      if (!run) throw new Error(`TaskRun ${resolvedRunId} not found`)
      const raw = runOutputs.get(resolvedRunId) ?? ''
      const output = maxChars && raw.length > maxChars ? raw.slice(0, maxChars) : raw
      return { card: card ?? taskCards.get(run.taskCardId), run, output }
    }),
    readRecap: vi.fn(async (date) => ({
      recap: null,
      markdown: `# Daily Recap ${date}`,
      canRegenerate: true,
    })),
    collectConsentedSources,
    getPerActionApprovalToken: opts?.getPerActionApprovalToken,
  }

  const { agentCtx, registered, services, emitter } = makeMockAgentCtx()
  const dispose = registerCompanionTools(agentCtx, sessionId, host)

  const execTool = async (name: (typeof EXPECTED_TOOLS)[number], args: Record<string, unknown> = {}) => {
    const def = registered.get(name)
    if (!def) throw new Error(`Tool "${name}" is not registered`)
    return def.execute(args, { name, sessionId }) as Promise<any>
  }

  return {
    sessionId,
    m3Store,
    memory,
    sentinel,
    host,
    ownership,
    taskCards,
    taskRuns,
    runOutputs,
    registered,
    services,
    emitter,
    dispose,
    execTool,
    collectConsentedSources,
    dispatchTask,
    setAllowlistRoots: (roots: string[]) => {
      allowlistRoots = roots
    },
  }
}

describe('M3 Companion Tools (10 cohesive tools)', () => {
  it('registers all 10 companion tools inside CompanionRuntime zero-preset setup and unregisters on dispose', async () => {
    const h = makeHarness()
    h.dispose()
    expect(h.registered.size).toBe(0)

    const { agentCtx, registered } = makeMockAgentCtx()
    let capturedDispose: (() => void) | undefined
    const dshStore = new DafeiyuStore(
      createInMemoryDomain(),
      new DafeiyuPaths(path.join(os.tmpdir(), 'dafeiyu-tools-runtime-test')),
    )
    const adapter = new DshRuntimeAdapter({
      ctx: {
        get: (name: string) => {
          if (name === 'agents') {
            return {
              create: async (args: any) => {
                await args.setup?.(agentCtx)
                const agent = {
                  session: { id: args.sessionId, header: { origin: 'side' } },
                }
                return {
                  agent,
                  dispose: async () => {},
                }
              },
              get: () => undefined,
            }
          }
          return undefined
        },
        on: () => () => {},
      } as any,
      store: dshStore,
      isArchivedStewardSession: () => false,
      getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
    })
    const origTrack = adapter.trackAgentDisposer.bind(adapter)
    vi.spyOn(adapter, 'trackAgentDisposer').mockImplementation((sid, d) => {
      capturedDispose = d
      origTrack(sid, d)
    })

    const runtime = new CompanionRuntime({
      m3Store: h.m3Store,
      adapter,
      companionCwd: path.join(os.tmpdir(), 'dafeiyu-tools-runtime-cwd'),
      sentinel: h.sentinel,
      getSystemPromptText: () => 'system prompt',
      mountZeroPresetSupport: () => {},
      registerCompanionTools: createCompanionToolsRegistrar(h.host),
    })

    await runtime.ensureActiveSession()
    expect(Array.from(registered.keys()).sort()).toEqual([...EXPECTED_TOOLS].sort())

    // Dispose all disposers tracked by adapter for the session
    const seg = runtime.getActiveSegment()!
    await adapter.disposeAgentHandle(seg.sessionId)
    expect(capturedDispose).toBeTypeOf('function')
    expect(registered.size).toBe(0)

    // Late-mounted tools service via internal/service still registers all 10 tools cleanly
    const late = makeMockAgentCtx()
    const savedTools = late.toolsSvc
    late.services.delete('tools')
    const lateDispose = registerCompanionTools(late.agentCtx, h.sessionId, h.host)
    expect(late.registered.size).toBe(0)
    late.services.set('tools', savedTools)
    late.emitter.emit('internal/service', 'tools', savedTools)
    expect(Array.from(late.registered.keys()).sort()).toEqual([...EXPECTED_TOOLS].sort())
    lateDispose()
    expect(late.registered.size).toBe(0)
  })

  it('rejects tool calls in passive mode or from non-active companion sessions', async () => {
    const passive = makeHarness({ isLeaseOwner: false })
    await expect(passive.execTool('dafeiyu_manage_matter', { action: 'list' })).rejects.toThrow(
      /passive/i,
    )

    const inactive = makeHarness({ activeSession: false })
    await expect(inactive.execTool('dafeiyu_manage_matter', { action: 'list' })).rejects.toThrow(
      /active companion/i,
    )
  })

  it('keeps globalBgProactiveEnabled false when creating, updating, pausing, resuming, fulfilling, or cancelling commitments', async () => {
    const h = makeHarness()
    expect(h.m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)

    const created = await h.execTool('dafeiyu_manage_commitment', {
      action: 'create',
      statement: '盯着公众号采集，落库失败了告诉我',
      kind: 'watch_condition',
      projectId: 'cmcc-crawler',
      targetWorkspace: '/home/tester/projects/cmcc-crawler',
      conditionSummary: 'log contains summary_text overflow',
      keywords: ['summary_text', 'ERROR'],
      checkIntervalMinutes: 30,
      actionPolicy: 'verify_readonly_then_notify',
      probe: {
        kind: 'workspace_file_tail',
        targetWorkspace: '/home/tester/projects/cmcc-crawler',
        fileGlobs: ['logs/*.log'],
        maxBytesPerRead: 32_768,
      },
    })

    expect(created.commitment.id).toBeTruthy()
    expect(created.commitment.triggerSpec.probe).toMatchObject({
      kind: 'workspace_file_tail',
      targetWorkspace: '/home/tester/projects/cmcc-crawler',
      fileGlobs: ['logs/*.log'],
      maxBytesPerRead: 32_768,
    })
    expect(created.globalBgProactiveEnabled).toBe(false)
    expect(h.m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)

    await h.execTool('dafeiyu_manage_commitment', { action: 'pause', id: created.commitment.id })
    await h.execTool('dafeiyu_manage_commitment', { action: 'resume', id: created.commitment.id })
    const listed = await h.execTool('dafeiyu_manage_commitment', { action: 'list' })
    expect(listed.commitments).toHaveLength(1)
    expect(listed.commitments[0].state).toBe('active')
    expect(h.m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)

    await h.execTool('dafeiyu_manage_commitment', { action: 'cancel', id: created.commitment.id })
    expect(h.m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)
  })

  it('enforces allowlist and non-sensitive path check on workspace_file_tail commitment probes', async () => {
    const h = makeHarness()
    await expect(
      h.execTool('dafeiyu_manage_commitment', {
        action: 'create',
        statement: 'Watch unlisted repo',
        probe: {
          kind: 'workspace_file_tail',
          targetWorkspace: '/home/tester/projects/unlisted',
          fileGlobs: ['*.log'],
        },
      }),
    ).rejects.toThrow(/allowlist/i)

    await expect(
      h.execTool('dafeiyu_manage_commitment', {
        action: 'create',
        statement: 'Watch missing workspace',
        probe: {
          kind: 'workspace_file_tail',
          fileGlobs: ['*.log'],
        },
      }),
    ).rejects.toThrow(/targetWorkspace/i)
  })

  it('strictly skips unconsented sources in dafeiyu_scan_sources and never invokes their adapters', async () => {
    const collectSpy = vi.fn(async ({ sourceIds }: { sourceIds: readonly string[] }) => ({
      items: sourceIds.includes('dsh')
        ? [
            {
              id: 'act_1',
              sourceId: 'dsh',
              sourceRef: 'dsh:sess_1',
              timestamp: new Date().toISOString(),
              project: '/home/tester/projects/cmcc-crawler',
              title: 'Investigate summary_text overflow',
              summary: 'Looked into cmcc-crawler DB error',
            } satisfies ActivityItem,
          ]
        : [],
      bySource: Object.fromEntries(
        sourceIds.map((id) => [id, { collected: id === 'dsh' ? 1 : 0, written: 1, deduplicated: 0 }]),
      ),
    }))
    const h = makeHarness({ collectSpy })

    // None consented yet -> returns consent_required and never invokes collectSpy
    const noneRes = await h.execTool('dafeiyu_scan_sources', { sourceIds: ['codex', 'github'] })
    expect(noneRes).toMatchObject({
      status: 'consent_required',
      items: [],
      skippedUnconsented: ['codex', 'github'],
    })
    expect(collectSpy).not.toHaveBeenCalled()

    // Consent only dsh
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))

    const partialRes = await h.execTool('dafeiyu_scan_sources', {
      sourceIds: ['dsh', 'codex', 'github'],
      limit: 10,
    })
    expect(partialRes.status).toBe('ok')
    expect(partialRes.skippedUnconsented).toEqual(['codex', 'github'])
    expect(collectSpy).toHaveBeenCalledTimes(1)
    expect(collectSpy).toHaveBeenCalledWith({
      sourceIds: ['dsh'],
      since: undefined,
      limit: 10,
    })
    expect(partialRes.indexedProjects).toBe(1)

    // Explicitly requesting only unconsented sources still skips adapter call
    collectSpy.mockClear()
    const onlyUnconsented = await h.execTool('dafeiyu_scan_sources', {
      sourceIds: ['codex', 'github'],
    })
    expect(onlyUnconsented.status).toBe('consent_required')
    expect(onlyUnconsented.skippedUnconsented).toEqual(['codex', 'github'])
    expect(collectSpy).not.toHaveBeenCalled()

    // Omitting sourceIds only scans consented sources and skips all others
    collectSpy.mockClear()
    const defaultScan = await h.execTool('dafeiyu_scan_sources', {})
    expect(defaultScan.status).toBe('ok')
    expect(defaultScan.skippedUnconsented).toEqual(['codex', 'agy', 'github', 'folder'])
    expect(collectSpy).toHaveBeenCalledTimes(1)
    expect(collectSpy).toHaveBeenCalledWith({
      sourceIds: ['dsh'],
      since: undefined,
      limit: undefined,
    })
  })

  it('returns needs_disambiguation instead of guessing when cwd is omitted and multiple projects exist', async () => {
    const h = makeHarness()
    await h.memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:xiaoban',
      projectId: 'xiaoban',
      title: 'xiaoban',
      summary: 'Xiaoban UI',
      rootPaths: ['/home/tester/projects/xiaoban'],
      aliases: ['晓伴'],
      sourceKind: 'user_edit',
      sourceRef: 'seed:1',
    })
    await h.memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cmcc-crawler',
      projectId: 'cmcc-crawler',
      title: 'cmcc-crawler',
      summary: 'Crawler service',
      rootPaths: ['/home/tester/projects/cmcc-crawler'],
      aliases: ['公众号采集'],
      sourceKind: 'user_edit',
      sourceRef: 'seed:2',
    })

    const res = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Investigate latest log error',
      permissionLevel: 'L0',
    })
    expect(res.status).toBe('needs_disambiguation')
    expect(res.candidates.map((c: any) => c.projectId).sort()).toEqual(['cmcc-crawler', 'xiaoban'])
    expect(h.dispatchTask).not.toHaveBeenCalled()

    // Unique projectHint resolves cleanly
    const resolved = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Investigate latest log error',
      projectHint: '公众号采集',
      permissionLevel: 'L0',
    })
    expect(resolved.status).toBe('dispatched')
    expect(resolved.targetWorkspace).toBe('/home/tester/projects/cmcc-crawler')
    expect(h.dispatchTask).toHaveBeenCalledTimes(1)
  })

  it('enforces L0-L4 Sentinel gating on dafeiyu_dispatch_task and links taskCardId onto MatterItem', async () => {
    const h = makeHarness({
      ownership: { turnOrigin: 'system', accessMode: 'danger-full-access' },
    })
    const cwd = '/home/tester/projects/cmcc-crawler'

    // System turn: blocks L1-L4 even with danger-full-access and explicitConfirmation
    for (const permissionLevel of ['L1', 'L2', 'L3', 'L4'] as const) {
      const denied = await h.execTool('dafeiyu_dispatch_task', {
        prompt: 'Attempt elevated task during system turn',
        cwd,
        permissionLevel,
        explicitConfirmation: true,
      })
      expect(denied.status).toBe('denied')
      expect(h.dispatchTask).not.toHaveBeenCalled()
    }

    // System turn: allows L0 inside allowlist
    const sysL0 = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Read logs',
      cwd,
      permissionLevel: 'L0',
    })
    expect(sysL0.status).toBe('dispatched')
    expect(h.dispatchTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cwd,
        permissionTier: 'readonly',
        origin: 'system',
        permissionLevel: 'L0',
      }),
    )

    // Switch to user turn under danger-full-access
    h.ownership.turnOrigin = 'user'
    h.ownership.accessMode = 'danger-full-access'

    // L3 commit/push requires per-action approval even inside allowlist and under danger-full-access
    const l3NoConfirm = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Commit fix',
      cwd,
      permissionLevel: 'L3',
      commandPreview: 'git commit -m "fix overflow"',
    })
    expect(l3NoConfirm).toMatchObject({ status: 'needs_approval', level: 'L3', targetWorkspace: cwd })

    // Even a self-asserted explicitConfirmation boolean from an LLM call cannot bypass L3 without a host token
    const l3SelfConfirm = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Push fix',
      cwd,
      permissionLevel: 'L3',
      commandPreview: 'git push origin main',
      explicitConfirmation: true,
    })
    expect(l3SelfConfirm).toMatchObject({ status: 'needs_approval', level: 'L3', targetWorkspace: cwd })

    // L4 destructive op is hard-denied even with danger-full-access and explicitConfirmation
    const l4Destructive = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Clean folder',
      cwd,
      permissionLevel: 'L2',
      commandPreview: 'rm -rf ./data',
      explicitConfirmation: true,
    })
    expect(l4Destructive.status).toBe('denied')

    // L4 explicit level is hard-denied
    const l4Explicit = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Send webhook',
      cwd,
      permissionLevel: 'L4',
      explicitConfirmation: true,
    })
    expect(l4Explicit.status).toBe('denied')

    // L2 outside allowlistRoots requires approval even under danger-full-access
    const l2Outside = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Edit unrelated project',
      cwd: '/home/tester/projects/other-repo',
      permissionLevel: 'L2',
      explicitConfirmation: true,
    })
    expect(l2Outside).toMatchObject({
      status: 'needs_approval',
      level: 'L2',
      targetWorkspace: '/home/tester/projects/other-repo',
    })

    // L2 inside allowlist cannot be self-approved by LLM-supplied explicitConfirmation alone
    const l2Unconfirmed = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch summary_text column',
      cwd,
      permissionLevel: 'L2',
    })
    expect(l2Unconfirmed).toMatchObject({
      status: 'needs_approval',
      level: 'L2',
      targetWorkspace: cwd,
    })
    const l2SelfConfirm = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch summary_text column',
      cwd,
      permissionLevel: 'L2',
      explicitConfirmation: true,
    })
    expect(l2SelfConfirm).toMatchObject({
      status: 'needs_approval',
      level: 'L2',
      targetWorkspace: cwd,
    })

    // Host-verified L2 approval token allows dispatch as workspace-write
    const l2ApprovedHarness = makeHarness({
      ownership: { turnOrigin: 'user', accessMode: 'workspace-write' },
      getPerActionApprovalToken: ({ level }) => (level === 'L2' ? 'host_tok_l2_once' : undefined),
    })
    const l2Confirmed = await l2ApprovedHarness.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch summary_text column',
      cwd,
      permissionLevel: 'L2',
    })
    expect(l2Confirmed.status).toBe('dispatched')
    expect(l2ApprovedHarness.dispatchTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cwd,
        permissionTier: 'workspace-write',
        permissionLevel: 'L2',
      }),
    )

    // Effective-level token binding: claiming L0 with an L3 command requests L3 token, not L0
    const tokenRequests: string[] = []
    const mismatchedTokenHarness = makeHarness({
      ownership: { turnOrigin: 'user', accessMode: 'danger-full-access' },
      getPerActionApprovalToken: ({ level }) => {
        tokenRequests.push(level)
        return level === 'L0' ? 'host_tok_l0_only' : undefined
      },
    })
    const escalated = await mismatchedTokenHarness.execTool('dafeiyu_dispatch_task', {
      prompt: 'Push branch',
      cwd,
      permissionLevel: 'L0',
      commandPreview: 'git push origin main',
    })
    expect(escalated).toMatchObject({ status: 'needs_approval', level: 'L3', targetWorkspace: cwd })
    expect(tokenRequests).toEqual(['L3'])

    // L1 inside allowlist succeeds and links created taskCardId onto MatterItem
    const { matter } = await h.execTool('dafeiyu_manage_matter', {
      action: 'create',
      title: 'Fix summary_text column',
      summary: 'Column overflows on long articles',
      projectId: 'cmcc-crawler',
    })
    const l1Allowed = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Run tests',
      cwd,
      engine: 'codex',
      permissionLevel: 'L1',
      matterId: matter.id,
      commitmentId: 'cmt_demo_1',
    })
    expect(l1Allowed).toMatchObject({
      status: 'dispatched',
      targetWorkspace: cwd,
      engine: 'codex',
    })
    expect(h.dispatchTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        permissionTier: 'readonly',
        matterId: matter.id,
        commitmentId: 'cmt_demo_1',
        permissionLevel: 'L1',
      }),
    )
    const updatedMatter = h.m3Store.table('matters').get(matter.id)!
    expect(updatedMatter.linkedTaskCardIds).toContain(l1Allowed.taskCardId)

    // With host-verified per-action token, L3 inside allowlist dispatches as workspace-write
    const approvedHarness = makeHarness({
      ownership: { turnOrigin: 'user', accessMode: 'danger-full-access' },
      getPerActionApprovalToken: () => 'host_tok_l3_once',
    })
    const l3Approved = await approvedHarness.execTool('dafeiyu_dispatch_task', {
      prompt: 'Commit fix',
      cwd,
      permissionLevel: 'L3',
      commandPreview: 'git commit -m "fix overflow"',
    })
    expect(l3Approved.status).toBe('dispatched')
    expect(approvedHarness.dispatchTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        permissionTier: 'workspace-write',
        permissionLevel: 'L3',
      }),
    )
  })

  it('cascades dafeiyu_manage_matter(close) to linked commitments and non-running tasks while keeping active running tasks alive', async () => {
    const h = makeHarness()
    const now = new Date().toISOString()

    // Seed one running task card and one todo (non-running) task card
    h.taskCards.set('tc_running', {
      id: 'tc_running',
      title: 'Active codex run',
      description: '',
      status: 'running',
      priority: 'normal',
      engine: 'codex',
      origin: 'steward_split',
      isCandidate: false,
      followUpCount: 0,
      createdAt: now,
      updatedAt: now,
      tags: [],
    })
    h.taskCards.set('tc_todo', {
      id: 'tc_todo',
      title: 'Queued follow-up',
      description: '',
      status: 'todo',
      priority: 'normal',
      engine: 'dsh',
      origin: 'steward_split',
      isCandidate: false,
      followUpCount: 0,
      createdAt: now,
      updatedAt: now,
      tags: [],
    })

    const { matter } = await h.execTool('dafeiyu_manage_matter', {
      action: 'create',
      title: 'Crawler overflow',
      summary: 'Handle summary_text error',
      linkedTaskCardIds: ['tc_running', 'tc_todo'],
    })

    const { commitment } = await h.execTool('dafeiyu_manage_commitment', {
      action: 'create',
      statement: 'Watch crawler errors',
      matterId: matter.id,
    })

    const closed = await h.execTool('dafeiyu_manage_matter', {
      action: 'close',
      id: matter.id,
      state: 'done',
    })

    expect(closed.matter.state).toBe('done')
    expect(closed.closedCommitmentIds).toEqual([commitment.id])
    expect(h.m3Store.table('commitments').get(commitment.id)?.state).toBe('fulfilled')
    expect(closed.closedTaskCardIds).toEqual(['tc_todo'])
    expect(h.taskCards.get('tc_todo')?.status).toBe('done')
    expect(closed.runningTaskCardIds).toEqual(['tc_running'])
    expect(h.taskCards.get('tc_running')?.status).toBe('running')
    expect(h.host.cancelTask).not.toHaveBeenCalled()
  })

  it('handles dafeiyu_memory_write with syncToKb authorization gate and dafeiyu_memory_recall', async () => {
    const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-tools-kb-'))
    try {
      await fs.mkdir(path.join(tmpVault, 'lessons'), { recursive: true })
      await fs.writeFile(
        path.join(tmpVault, 'lessons', 'db.md'),
        '---\ntitle: DB Lesson\n---\n# DB Lesson\nUse TEXT for summary_text.\n',
        'utf8',
      )

      const m3Store = new M3Store(createInMemoryM3Domain())
      const wikiBridge = new WikiKnowledgeBridge({ m3Store })
      await wikiBridge.configure({ enabled: true, vaultDir: tmpVault, mode: 'readonly' })

      const h = makeHarness({ wikiBridge })
      // Use the same m3Store backing wikiBridge
      h.host.m3Store = m3Store
      h.host.memory = new MemoryEngine({ m3Store, wikiBridge })

      const unauthWrite = await h.execTool('dafeiyu_memory_write', {
        action: 'write',
        layer: 'project',
        key: 'project:cmcc-crawler:summary-overflow',
        projectId: 'cmcc-crawler',
        title: 'summary_text overflow lesson',
        summary: 'Change summary_text column to TEXT',
        syncToKb: true,
        suggestedTarget: 'lessons',
        emitKbAuthCard: true,
      })
      expect(unauthWrite.status).toBe('needs_authorization')
      expect(unauthWrite.card?.kind).toBe('kb_auth')
      // Confirm no candidate file was created
      const candidatesExists = await fs
        .access(path.join(tmpVault, 'candidates'))
        .then(() => true)
        .catch(() => false)
      expect(candidatesExists).toBe(false)

      // Authorize candidate writes and retry
      await wikiBridge.configure({ enabled: true, vaultDir: tmpVault, writeAuthorized: true })
      const authWrite = await h.execTool('dafeiyu_memory_write', {
        action: 'write',
        layer: 'project',
        key: 'project:cmcc-crawler:summary-overflow-2',
        projectId: 'cmcc-crawler',
        title: 'PostgreSQL TEXT migration note',
        summary: 'Migrated summary_text to TEXT safely',
        syncToKb: true,
        suggestedTarget: 'lessons',
      })
      expect(authWrite.status).toBe('written')
      expect(authWrite.kb.filePath).toContain(path.join(tmpVault, 'candidates'))

      // Recall returns internal memory + confirmed wiki snippet
      const recall = await h.execTool('dafeiyu_memory_recall', {
        query: 'summary_text',
        projectId: 'cmcc-crawler',
      })
      expect(recall.memories.length).toBeGreaterThanOrEqual(1)
      expect(recall.wikiSnippets.length).toBeGreaterThanOrEqual(1)

      // Correct & forget
      const corrected = await h.execTool('dafeiyu_memory_write', {
        action: 'correct',
        oldId: unauthWrite.record.id,
        summary: 'Use unbounded TEXT in PostgreSQL for summary_text',
      })
      expect(corrected.status).toBe('corrected')
      expect(corrected.superseded.status).toBe('superseded')
      expect(corrected.record.supersedesId).toBe(unauthWrite.record.id)

      const forgotten = await h.execTool('dafeiyu_memory_write', {
        action: 'forget',
        oldId: corrected.record.id,
      })
      expect(forgotten.forgotten).toBe(true)
    } finally {
      await fs.rm(tmpVault, { recursive: true, force: true })
    }
  })

  it('supports dafeiyu_emit_card, dafeiyu_cancel_task, dafeiyu_read_task_result, and dafeiyu_read_recap', async () => {
    const h = makeHarness()

    // Reject unsupported card kinds
    await expect(
      h.execTool('dafeiyu_emit_card', {
        kind: 'marketing_banner',
        title: 'Nope',
        summary: 'Unsupported',
      }),
    ).rejects.toThrow()

    for (const kind of SUPPORTED_COMPANION_CARD_KINDS) {
      const emitted = await h.execTool('dafeiyu_emit_card', {
        kind,
        title: `Card ${kind}`,
        summary: `Summary for ${kind}`,
        turn: 2,
      })
      expect(emitted.card.kind).toBe(kind)
      expect(emitted.card.status).toBe('open')
      expect(emitted.card.sessionId).toBe(h.sessionId)
    }

    const dispatched = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Inspect output',
      cwd: '/home/tester/projects/cmcc-crawler',
      permissionLevel: 'L0',
    })

    const readRes = await h.execTool('dafeiyu_read_task_result', {
      taskCardId: dispatched.taskCardId,
      maxChars: 12,
    })
    expect(readRes.output).toBe(`Output for ${dispatched.taskCardId}`.slice(0, 12))

    const cancelled = await h.execTool('dafeiyu_cancel_task', {
      taskCardId: dispatched.taskCardId,
    })
    expect(cancelled.card.status).toBe('cancelled')

    const recap = await h.execTool('dafeiyu_read_recap', { date: '2026-12-24' })
    expect(recap.date).toBe('2026-12-24')
    expect(recap.markdown).toContain('2026-12-24')
  })

  it('propagates non-persisted matterId, commitmentId, and permissionLevel onto TaskManagerEvent without altering dafeiyu_v1 schema', async () => {
    const store = new DafeiyuStore(
      createInMemoryDomain(),
      new DafeiyuPaths(path.join(os.tmpdir(), 'dafeiyu-tools-tasks-meta')),
    )
    await store.updateSettings({ allowlistRoots: ['/home/tester/projects/cmcc-crawler'] })
    const registries = createDafeiyuRegistries()
    const sentinel = new Sentinel()
    const events: TaskManagerEvent[] = []

    let resolveRun!: (v: { outcome: 'succeeded'; text: string; usage: null }) => void
    const runPromise = new Promise<{ outcome: 'succeeded'; text: string; usage: null }>((resolve) => {
      resolveRun = resolve
    })

    const fakeExec: ExecutorAdapter = {
      id: 'dsh',
      label: 'DSH',
      probe: async () => ({ available: true }),
      start: async (req) => ({
        runId: req.runId,
        result: runPromise,
      }),
      cancel: async () => {},
    }
    registries.executors.register(fakeExec)

    const tasks = new TaskManager({
      store,
      registries,
      sentinel,
      platform: 'linux',
      onEvent: (evt) => {
        events.push(evt)
      },
    })

    const res = await tasks.dispatchTask({
      prompt: 'Check logs',
      engine: 'dsh',
      cwd: '/home/tester/projects/cmcc-crawler',
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
      matterId: 'mtr_123',
      commitmentId: 'cmt_456',
      permissionLevel: 'L0',
    })

    resolveRun({ outcome: 'succeeded', text: 'Done!', usage: null })
    // Wait for async settlement
    await new Promise((r) => setTimeout(r, 30))

    const started = events.find((e) => e.kind === 'task.started')
    const completed = events.find((e) => e.kind === 'task.completed')
    expect(started).toMatchObject({
      matterId: 'mtr_123',
      commitmentId: 'cmt_456',
      permissionLevel: 'L0',
    })
    expect(completed).toMatchObject({
      matterId: 'mtr_123',
      commitmentId: 'cmt_456',
      permissionLevel: 'L0',
    })

    // Persisted dafeiyu_v1.task_cards must not contain M3 correlation columns
    const storedCard = store.table('task_cards').get(res.card.id) as Record<string, unknown>
    expect(storedCard).not.toHaveProperty('matterId')
    expect(storedCard).not.toHaveProperty('commitmentId')
    expect(storedCard).not.toHaveProperty('permissionLevel')
  })

  it('allows L0 dafeiyu_dispatch_task through mountCompanionPolicy during system turn while denying L1-L4, omitted, and conflicting args', async () => {
    const emitter = new EventEmitter()
    const registered = new Map<string, DshToolDefinition>()
    const toolsGuards: Array<(exec: any) => unknown> = []
    const toolsSvc = {
      register: (def: DshToolDefinition) => {
        registered.set(def.name, def)
        return () => {
          if (registered.get(def.name) === def) registered.delete(def.name)
        }
      },
      guard: (fn: (exec: any) => unknown) => {
        toolsGuards.push(fn)
        return () => {
          const idx = toolsGuards.indexOf(fn)
          if (idx !== -1) toolsGuards.splice(idx, 1)
        }
      },
    }
    const services = new Map<string, unknown>([['tools', toolsSvc]])
    const agentCtx = {
      get: (name: string) => services.get(name),
      on: (event: string, listener: (...args: any[]) => any) => {
        emitter.on(event, listener)
        return () => emitter.off(event, listener)
      },
      plugin: () => {},
      effect: (fn: () => () => void) => {
        const d = fn()
        return () => d()
      },
    } as any

    const h = makeHarness({
      ownership: { turnOrigin: 'system', accessMode: 'readonly' },
    })

    const disposePolicy = mountCompanionPolicy(
      agentCtx,
      {
        sentinel: h.sentinel,
        getSentinelEnv: () => TEST_ENV,
        resolveOwnership: () => h.ownership,
        getCompanionGuardOptions: () => ({
          allowCua: false,
          allowlistRoots: h.host.getAllowlistRoots(),
          targetWorkspace: '/home/tester/projects/cmcc-crawler',
        }),
        isLeaseOwner: () => true,
        isActiveCompanionSession: (sid) => sid === h.sessionId,
      },
      h.sessionId,
    )
    const disposeTools = registerCompanionTools(agentCtx, h.sessionId, h.host)

    const runGuard = (args: Record<string, unknown>) =>
      toolsGuards[0]!({
        name: 'dafeiyu_dispatch_task',
        arguments: args,
        sessionId: h.sessionId,
      })

    const cwd = '/home/tester/projects/cmcc-crawler'
    // L0 passes the policy guard seam and executes cleanly
    expect(runGuard({ prompt: 'Read logs', cwd, permissionLevel: 'L0' })).toBeUndefined()
    const l0Res = await registered.get('dafeiyu_dispatch_task')!.execute(
      { prompt: 'Read logs', cwd, permissionLevel: 'L0' },
      { name: 'dafeiyu_dispatch_task', sessionId: h.sessionId },
    )
    expect(l0Res).toMatchObject({ status: 'dispatched', permissionLevel: 'L0', targetWorkspace: cwd })

    // L1-L4, omitted tier/level, and conflicting combinations are denied at the policy seam
    for (const blockedArgs of [
      { prompt: 'Run test', cwd, permissionLevel: 'L1' },
      { prompt: 'Edit', cwd, permissionLevel: 'L2' },
      { prompt: 'Commit', cwd, permissionLevel: 'L3' },
      { prompt: 'Delete', cwd, permissionLevel: 'L4' },
      { prompt: 'No tier or level', cwd },
      { prompt: 'Conflict 1', cwd, permissionLevel: 'L0', permissionTier: 'workspace-write' },
      { prompt: 'Conflict 2', cwd, permissionLevel: 'L2', permissionTier: 'readonly' },
    ]) {
      expect(typeof runGuard(blockedArgs), JSON.stringify(blockedArgs)).toBe('string')
    }

    // M2 Steward readonly permissionTier remains compatible
    expect(runGuard({ prompt: 'Readonly M2', cwd, permissionTier: 'readonly' })).toBeUndefined()

    disposeTools()
    disposePolicy()
  })

  it('merges active project memories and allowlistRoots when disambiguating omitted cwd', async () => {
    const h = makeHarness({
      allowlistRoots: ['/home/tester/projects/repo-a', '/home/tester/projects/repo-b'],
    })
    await h.memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:repo-a',
      projectId: 'repo-a',
      title: 'repo-a',
      summary: 'First repo',
      rootPaths: ['/home/tester/projects/repo-a'],
      sourceKind: 'user_edit',
      sourceRef: 'seed:a',
    })

    const res = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Check status',
      permissionLevel: 'L0',
    })
    expect(res.status).toBe('needs_disambiguation')
    expect(res.candidates.map((c: any) => c.cwd).sort()).toEqual([
      '/home/tester/projects/repo-a',
      '/home/tester/projects/repo-b',
    ])
    expect(h.dispatchTask).not.toHaveBeenCalled()
  })

  it('cancels queued linked TaskCards on dafeiyu_manage_matter(close) and prevents TaskManager.drainQueue from launching closed cards', async () => {
    const h = makeHarness()
    const now = new Date().toISOString()
    h.taskCards.set('tc_queued', {
      id: 'tc_queued',
      title: 'Queued check',
      description: '',
      status: 'todo',
      priority: 'normal',
      engine: 'dsh',
      origin: 'steward_split',
      isCandidate: false,
      followUpCount: 0,
      latestRunId: 'run_queued_1',
      createdAt: now,
      updatedAt: now,
      tags: [],
    })
    h.taskRuns.set('run_queued_1', {
      id: 'run_queued_1',
      taskCardId: 'tc_queued',
      engine: 'dsh',
      prompt: 'Queued prompt',
      cwd: '/home/tester/projects/cmcc-crawler',
      permissionTier: 'readonly',
      origin: 'user',
      status: 'queued',
    })

    const { matter } = await h.execTool('dafeiyu_manage_matter', {
      action: 'create',
      title: 'Queued matter',
      summary: 'Close while queued',
      linkedTaskCardIds: ['tc_queued'],
    })
    const closed = await h.execTool('dafeiyu_manage_matter', {
      action: 'close',
      id: matter.id,
      state: 'done',
    })
    expect(closed.closedTaskCardIds).toEqual(['tc_queued'])
    expect(closed.runningTaskCardIds).toEqual([])
    expect(h.host.cancelTask).toHaveBeenCalledWith('tc_queued')
    expect(h.host.updateTaskCardStatus).not.toHaveBeenCalledWith('tc_queued', expect.anything())

    // Also verify TaskManager.drainQueue refuses to launch a queued run whose card was closed externally
    const store = new DafeiyuStore(
      createInMemoryDomain(),
      new DafeiyuPaths(path.join(os.tmpdir(), 'dafeiyu-tools-drain-closed')),
    )
    await store.updateSettings({ allowlistRoots: ['/home/tester/projects/cmcc-crawler'] })
    const registries = createDafeiyuRegistries()
    const sentinel = new Sentinel()
    const resolvers: Array<() => void> = []
    let launchedForClosed = false

    const fakeExec: ExecutorAdapter = {
      id: 'dsh',
      label: 'DSH',
      probe: async () => ({ available: true }),
      start: async (req) => {
        if (req.prompt === 'Should not launch after close') {
          launchedForClosed = true
        }
        return {
          runId: req.runId,
          result: new Promise((resolve) => {
            resolvers.push(() => resolve({ outcome: 'succeeded', text: 'ok', usage: null }))
          }),
        }
      },
      cancel: async () => {},
    }
    registries.executors.register(fakeExec)
    const tasks = new TaskManager({ store, registries, sentinel, platform: 'linux' })

    // Saturate 3 + 1 slots so the 5th task is queued
    for (let i = 0; i < 4; i += 1) {
      await tasks.dispatchTask({
        prompt: `Filler ${i}`,
        engine: 'dsh',
        cwd: '/home/tester/projects/cmcc-crawler',
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
    }
    const queued = await tasks.dispatchTask({
      prompt: 'Should not launch after close',
      engine: 'dsh',
      cwd: '/home/tester/projects/cmcc-crawler',
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(queued.status).toBe('queued')

    // Mark the card done directly before draining
    await tasks.updateCard(queued.card.id, { status: 'done' })
    for (const r of resolvers) r()
    await new Promise((r) => setTimeout(r, 40))

    expect(launchedForClosed).toBe(false)
    expect(store.table('task_cards').get(queued.card.id)?.status).toBe('done')
    expect(store.table('task_runs').get(queued.run!.id)?.status).toBe('cancelled')
  })

  it('strips M3 correlation keys from persisted dafeiyu_v1.attention_items dispatchReq payloads', async () => {
    const store = new DafeiyuStore(
      createInMemoryDomain(),
      new DafeiyuPaths(path.join(os.tmpdir(), 'dafeiyu-tools-strip-att')),
    )
    await store.updateSettings({ allowlistRoots: ['/home/tester/projects/allowed'] })
    const registries = createDafeiyuRegistries()
    const sentinel = new Sentinel()
    const events: TaskManagerEvent[] = []
    registries.executors.register({
      id: 'dsh',
      label: 'DSH',
      probe: async () => ({ available: true }),
      start: async (req) => ({
        runId: req.runId,
        result: Promise.resolve({ outcome: 'succeeded', text: 'ok', usage: null }),
      }),
      cancel: async () => {},
    })
    registries.executors.register({
      id: 'agy',
      label: 'AGY',
      probe: async () => ({ available: true }),
      start: async (req) => ({
        runId: req.runId,
        result: Promise.resolve({ outcome: 'succeeded', text: 'ok', usage: null }),
      }),
      cancel: async () => {},
    })
    const tasks = new TaskManager({
      store,
      registries,
      sentinel,
      platform: 'linux',
      onEvent: (evt) => {
        events.push(evt)
      },
    })

    // 1. cwd_allowlist attention item
    const allowlistRes = await tasks.dispatchTask({
      prompt: 'Outside cwd',
      engine: 'dsh',
      cwd: '/home/tester/projects/outside',
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
      matterId: 'mtr_strip_1',
      commitmentId: 'cmt_strip_1',
      permissionLevel: 'L0',
    })
    expect(allowlistRes.status).toBe('awaiting_allowlist')
    const allowlistReq = allowlistRes.attention!.payload!.dispatchReq as Record<string, unknown>
    expect(allowlistReq).not.toHaveProperty('matterId')
    expect(allowlistReq).not.toHaveProperty('commitmentId')
    expect(allowlistReq).not.toHaveProperty('permissionLevel')
    expect(events[0]).toMatchObject({
      kind: 'attention.opened',
      matterId: 'mtr_strip_1',
      commitmentId: 'cmt_strip_1',
      permissionLevel: 'L0',
    })

    // 2. AGY workspace-write approval attention item
    const agyRes = await tasks.dispatchTask({
      prompt: 'Write via AGY',
      engine: 'agy',
      cwd: '/home/tester/projects/allowed',
      permissionTier: 'workspace-write',
      origin: 'user',
      accessMode: 'workspace-write',
      matterId: 'mtr_strip_2',
      commitmentId: 'cmt_strip_2',
      permissionLevel: 'L2',
    })
    expect(agyRes.status).toBe('awaiting_approval')
    const agyReq = agyRes.attention!.payload!.dispatchReq as Record<string, unknown>
    expect(agyReq).not.toHaveProperty('matterId')
    expect(agyReq).not.toHaveProperty('commitmentId')
    expect(agyReq).not.toHaveProperty('permissionLevel')
    expect(events[1]).toMatchObject({
      kind: 'attention.opened',
      matterId: 'mtr_strip_2',
      commitmentId: 'cmt_strip_2',
      permissionLevel: 'L2',
    })
  })

  it('auto-emits deduplicated open l2_confirm/l3_confirm cards on user-turn needs_approval dispatches and skips cards on system turns or L4 denies', async () => {
    const h = makeHarness({
      ownership: { turnOrigin: 'user', accessMode: 'workspace-write' },
    })
    const cwd = '/home/tester/projects/cmcc-crawler'

    // L2 ask during user turn auto-creates open l2_confirm card and returns cardId
    const l2First = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch writer.ts to truncate summary_text',
      title: 'Truncate summary_text',
      description: 'Truncate before SQL insert',
      engine: 'codex',
      cwd,
      permissionLevel: 'L2',
      commandPreview: 'git diff --stat',
      matterId: 'mtr_l2_1',
      commitmentId: 'cmt_l2_1',
    })
    expect(l2First.status).toBe('needs_approval')
    expect(l2First.level).toBe('L2')
    expect(typeof l2First.cardId).toBe('string')

    const l2Card = h.m3Store.table('companion_cards').get(l2First.cardId)
    expect(l2Card).toMatchObject({
      id: l2First.cardId,
      kind: 'l2_confirm',
      status: 'open',
      sessionId: h.sessionId,
      permissionLevel: 'L2',
      targetWorkspace: cwd,
      matterId: 'mtr_l2_1',
      commitmentId: 'cmt_l2_1',
      payload: {
        prompt: 'Patch writer.ts to truncate summary_text',
        title: 'Truncate summary_text',
        description: 'Truncate before SQL insert',
        engine: 'codex',
        targetWorkspace: cwd,
        commandPreview: 'git diff --stat',
      },
    })

    // Repeated L2 request in same session + normalized targetWorkspace reuses the open card ID (dedup)
    const l2Second = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch writer.ts again',
      cwd: `${cwd}/`,
      permissionLevel: 'L2',
    })
    expect(l2Second.cardId).toBe(l2First.cardId)
    expect(l2Second.approvalCardAlreadyShown).toBe(true)
    expect(
      h.m3Store.table('companion_cards').list().filter((c) => c.kind === 'l2_confirm'),
    ).toHaveLength(1)

    // Calling dafeiyu_emit_card for an already-emitted l2_confirm deduplicates instead of creating a second card
    const dupEmit = await h.execTool('dafeiyu_emit_card', {
      kind: 'l2_confirm',
      title: 'Duplicate L2 card',
      summary: 'Should deduplicate against auto-emitted card',
      targetWorkspace: cwd,
      payload: { cardId: l2First.cardId },
    })
    expect(dupEmit.deduplicated).toBe(true)
    expect(dupEmit.card.id).toBe(l2First.cardId)
    expect(
      h.m3Store.table('companion_cards').list().filter((c) => c.kind === 'l2_confirm'),
    ).toHaveLength(1)

    // L3 ask during user turn auto-creates open l3_confirm card
    const l3Res = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Commit fix',
      cwd,
      permissionLevel: 'L3',
      commandPreview: 'git commit -m "fix summary"',
    })
    expect(l3Res.status).toBe('needs_approval')
    expect(l3Res.level).toBe('L3')
    expect(typeof l3Res.cardId).toBe('string')
    const l3Card = h.m3Store.table('companion_cards').get(l3Res.cardId)
    expect(l3Card).toMatchObject({
      kind: 'l3_confirm',
      status: 'open',
      sessionId: h.sessionId,
      permissionLevel: 'L3',
      targetWorkspace: cwd,
      payload: {
        prompt: 'Commit fix',
        engine: 'dsh',
        targetWorkspace: cwd,
        commandPreview: 'git commit -m "fix summary"',
      },
    })

    // Denied L4 does NOT emit any card
    const cardsBeforeDeny = h.m3Store.table('companion_cards').list().length
    const l4Denied = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Dangerous cleanup',
      cwd,
      permissionLevel: 'L4',
    })
    expect(l4Denied.status).toBe('denied')
    expect(l4Denied.cardId).toBeUndefined()
    expect(h.m3Store.table('companion_cards').list()).toHaveLength(cardsBeforeDeny)

    // System turn does NOT emit any card
    const sysHarness = makeHarness({
      ownership: { turnOrigin: 'system', accessMode: 'workspace-write' },
    })
    const sysL2 = await sysHarness.execTool('dafeiyu_dispatch_task', {
      prompt: 'System edit attempt',
      cwd,
      permissionLevel: 'L2',
    })
    expect(sysL2.status).toBe('denied')
    expect(sysHarness.m3Store.table('companion_cards').list()).toHaveLength(0)
  })

  it('blocks duplicate L2/L3 card re-emission after user rejection in the same turn and allows fresh approval on a new turn', async () => {
    let turnEpoch = { seq: 1, startedAtMs: Date.now() }
    const h = makeHarness({
      getCurrentTurnEpoch: () => turnEpoch,
    })
    const cwd = '/home/tester/projects/cmcc-crawler'

    const l2First = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch writer.ts',
      title: '修改 writer.ts 写入前安全截断 summary_text',
      cwd,
      permissionLevel: 'L2',
    })
    expect(l2First.status).toBe('needs_approval')
    expect(typeof l2First.cardId).toBe('string')

    // Simulate user rejecting the card while the assistant turn is still finishing
    await h.m3Store.table('companion_cards').update(l2First.cardId, (cur) => ({
      ...cur,
      status: 'dismissed',
      resolvedAt: new Date().toISOString(),
      resolution: 'reject',
    }))

    // 2.5s later in the SAME turn, model calls dafeiyu_emit_card WITHOUT payload.cardId and even omits targetWorkspace
    const lateEmit = await h.execTool('dafeiyu_emit_card', {
      kind: 'l2_confirm',
      title: '确认修改 writer.ts',
      summary: '再次确认修改 writer.ts',
    })
    expect(lateEmit.deduplicated).toBe(true)
    expect(lateEmit.rejectedByUser).toBe(true)
    expect(lateEmit.card.id).toBe(l2First.cardId)
    expect(
      h.m3Store.table('companion_cards').list().filter((c) => c.status === 'open'),
    ).toHaveLength(0)

    // Same-turn re-dispatch of L2 is denied with USER_REJECTED_IN_TURN and creates zero cards
    const lateDispatch = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Patch writer.ts again',
      cwd,
      permissionLevel: 'L2',
    })
    expect(lateDispatch.status).toBe('denied')
    expect(lateDispatch.ruleId).toBe('USER_REJECTED_IN_TURN')
    expect(
      h.m3Store.table('companion_cards').list().filter((c) => c.status === 'open'),
    ).toHaveLength(0)

    // Next user turn explicitly asks again -> fresh L2 card is allowed
    turnEpoch = { seq: 2, startedAtMs: Date.now() + 1000 }
    const freshTurnL2 = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Okay now patch writer.ts',
      cwd,
      permissionLevel: 'L2',
    })
    expect(freshTurnL2.status).toBe('needs_approval')
    expect(freshTurnL2.cardId).not.toBe(l2First.cardId)
    expect(
      h.m3Store.table('companion_cards').list().filter((c) => c.status === 'open'),
    ).toHaveLength(1)
  })

  it('enforces executor availability check, in-flight task deduplication, retry limits, and waitForTaskRun in read_task_result', async () => {
    let turnEpoch = { seq: 1, startedAtMs: Date.now() }
    const cardsRef: TaskCard[] = []
    const runsRef = new Map<string, TaskRun[]>()
    let waitCalledWith: { runId: string; timeoutMs: number } | null = null

    const h = makeHarness({
      getCurrentTurnEpoch: () => turnEpoch,
      probeExecutor: async (engine) =>
        engine === 'dsh'
          ? { available: true }
          : { available: false, reason: `${engine} CLI not configured` },
      listTaskCards: () => [...cardsRef],
      dispatchSpy: vi.fn(async (req) => {
        const id = `tc_guard_${cardsRef.length + 1}`
        const runId = `run_guard_${cardsRef.length + 1}`
        const now = new Date().toISOString()
        const card: TaskCard = {
          id,
          title: req.title ?? 'Guard task',
          description: req.prompt,
          status: 'running',
          priority: 'normal',
          engine: req.engine as any,
          cwd: req.cwd,
          origin: 'steward_split',
          isCandidate: false,
          followUpCount: 0,
          latestRunId: runId,
          createdAt: now,
          updatedAt: now,
          tags: [],
        }
        const run: TaskRun = {
          id: runId,
          taskCardId: id,
          engine: req.engine as any,
          prompt: req.prompt,
          cwd: req.cwd,
          permissionTier: req.permissionTier,
          origin: req.origin,
          status: 'running',
          startedAt: now,
        }
        cardsRef.push(card)
        runsRef.set(id, [run])
        h.taskCards.set(id, card)
        h.taskRuns.set(runId, run)
        h.runOutputs.set(runId, '')
        return { card, run, status: 'running' as const }
      }),
      waitForTaskRun: async (runId, timeoutMs) => {
        waitCalledWith = { runId, timeoutMs }
        const r = h.taskRuns.get(runId)
        if (r) {
          const settled: TaskRun = { ...r, status: 'succeeded', endedAt: new Date().toISOString() }
          h.taskRuns.set(runId, settled)
          runsRef.set(r.taskCardId, [settled])
          h.runOutputs.set(runId, 'xiaoban sidebar badge test passed (1 passed, 0 failed)')
        }
      },
    })
    const cwd = '/home/tester/projects/cmcc-crawler'

    // 1. Unavailable engine returns engine_unavailable without dispatching any TaskCard
    const codexRes = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Check logs',
      engine: 'codex',
      cwd,
      permissionLevel: 'L0',
    })
    expect(codexRes.status).toBe('engine_unavailable')
    expect(codexRes.availableEngines).toEqual(['dsh'])
    expect(h.dispatchTask).not.toHaveBeenCalled()

    // 2. First DSH dispatch launches; second while still running is deduplicated
    const first = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Check logs',
      engine: 'dsh',
      cwd,
      permissionLevel: 'L0',
    })
    expect(first.status).toBe('dispatched')
    const dupWhileRunning = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Check logs again',
      engine: 'dsh',
      cwd,
      permissionLevel: 'L0',
    })
    expect(dupWhileRunning.status).toBe('deduplicated')
    expect(dupWhileRunning.taskCardId).toBe(first.taskCardId)
    expect(h.dispatchTask).toHaveBeenCalledTimes(1)

    // 3. read_task_result waits for running worker and returns real settled output
    const readRes = await h.execTool('dafeiyu_read_task_result', {
      taskCardId: first.taskCardId,
    })
    expect(waitCalledWith).toMatchObject({ runId: first.runId })
    expect(readRes.stillRunning).toBe(false)
    expect(readRes.run.status).toBe('succeeded')
    expect(readRes.output).toContain('xiaoban sidebar badge test passed')

    // 4. Retry limit (max 2 failed attempts per target per turn)
    turnEpoch = { seq: 2, startedAtMs: Date.now() + 1000 }
    const attempt1 = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Attempt 1',
      engine: 'dsh',
      cwd,
      permissionLevel: 'L1',
    })
    expect(attempt1.status).toBe('dispatched')
    // Mark attempt 1 failed
    h.taskRuns.set(attempt1.runId, { ...h.taskRuns.get(attempt1.runId)!, status: 'failed' })
    runsRef.set(attempt1.taskCardId, [h.taskRuns.get(attempt1.runId)!])

    const attempt2 = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Attempt 2',
      engine: 'dsh',
      cwd,
      permissionLevel: 'L1',
    })
    expect(attempt2.status).toBe('dispatched')
    h.taskRuns.set(attempt2.runId, { ...h.taskRuns.get(attempt2.runId)!, status: 'failed' })
    runsRef.set(attempt2.taskCardId, [h.taskRuns.get(attempt2.runId)!])

    const attempt3 = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Attempt 3',
      engine: 'dsh',
      cwd,
      permissionLevel: 'L1',
    })
    expect(attempt3.status).toBe('retry_limit_reached')
    expect(attempt3.maxAttempts).toBe(2)
  })

  it('enforces DSH lossless JSON serialization contract across dafeiyu_read_task_result (succeeded, failed, retried, minimal) and all companion tools', async () => {
    // 1. Direct contract check mirroring DSH walkJsonValue
    expect(isLosslessJsonValue({ ok: true, n: 0, arr: [1, 'a', null] })).toBe(true)
    expect(isLosslessJsonValue({ a: undefined })).toBe(false)
    expect(isLosslessJsonValue({ n: -0 })).toBe(false)
    expect(isLosslessJsonValue({ n: Number.NaN })).toBe(false)
    expect(isLosslessJsonValue({ n: Number.POSITIVE_INFINITY })).toBe(false)
    expect(isLosslessJsonValue({ d: new Date() })).toBe(false)
    expect(isLosslessJsonValue({ s: new Set([1]) })).toBe(false)
    expect(isLosslessJsonValue({ m: new Map([['k', 'v']]) })).toBe(false)
    const sparse = [] as unknown[]
    sparse[2] = 'x'
    expect(isLosslessJsonValue(sparse)).toBe(false)

    class CustomBox {
      value = 1
    }
    const normalized = toLosslessJson({
      keep: 'yes',
      dropMe: undefined,
      negZero: -0,
      nanVal: Number.NaN,
      infVal: Number.POSITIVE_INFINITY,
      when: new Date('2026-12-25T00:00:00.000Z'),
      box: new CustomBox(),
      tags: new Set(['a', 'b']),
      meta: new Map<string, unknown>([
        ['valid', 1],
        ['omitted', undefined],
      ]),
      nested: { pendingQuestion: undefined, followUpAt: undefined, status: 'done' },
    })
    expect(isLosslessJsonValue(normalized)).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(normalized as any, 'dropMe')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call((normalized as any).nested, 'pendingQuestion')).toBe(
      false,
    )
    expect(Object.is((normalized as any).negZero, 0)).toBe(true)

    // 2. Host-level dafeiyu_read_task_result across succeeded (even with explicit undefined keys),
    // failed, retried, and minimal (no optional fields) runs
    const h = makeHarness()
    const now = '2026-12-25T00:30:00.000Z'

    // Succeeded card whose in-memory record mimics pre-fix explicit undefined fields
    const dirtySucceededCard = {
      id: 'tc_lossless_ok',
      title: 'Inspect crawler',
      description: 'Readonly inspect',
      status: 'done',
      priority: 'normal',
      engine: 'dsh',
      cwd: '/home/tester/projects/cmcc-crawler',
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      latestRunId: 'run_lossless_ok',
      pendingQuestion: undefined,
      followUpAt: undefined,
      progressNote: undefined,
      createdAt: now,
      updatedAt: now,
      tags: [],
    } as unknown as TaskCard
    const succeededRun = {
      id: 'run_lossless_ok',
      taskCardId: 'tc_lossless_ok',
      engine: 'dsh',
      prompt: 'Inspect crawler',
      cwd: '/home/tester/projects/cmcc-crawler',
      permissionTier: 'readonly',
      origin: 'user',
      status: 'succeeded',
      startedAt: now,
      endedAt: now,
      resultSummary: 'articles.summary_text VARCHAR(255) writer.ts:28',
      errorRaw: undefined,
      questionText: undefined,
      usage: null,
    } as unknown as TaskRun
    h.taskCards.set(dirtySucceededCard.id, dirtySucceededCard)
    h.taskRuns.set(succeededRun.id, succeededRun)
    h.runOutputs.set(succeededRun.id, 'Full report: VARCHAR(255) at writer.ts:28')

    // Confirm raw dirty objects WOULD have failed DSH walkJsonValue before projection
    expect(isLosslessJsonValue(dirtySucceededCard)).toBe(false)
    expect(isLosslessJsonValue(succeededRun)).toBe(false)

    const okRes = await h.execTool('dafeiyu_read_task_result', { taskCardId: 'tc_lossless_ok' })
    expect(isLosslessJsonValue(okRes)).toBe(true)
    expect(okRes.card).toMatchObject({ id: 'tc_lossless_ok', status: 'done' })
    expect(okRes.run).toMatchObject({ id: 'run_lossless_ok', status: 'succeeded' })
    expect(okRes.output).toContain('VARCHAR(255)')
    expect(okRes.stillRunning).toBe(false)
    expect('pendingQuestion' in okRes.card).toBe(false)
    expect('followUpAt' in okRes.card).toBe(false)
    expect('prompt' in okRes.run).toBe(false)

    // Failed run (no optional fields like resultSummary/questionText)
    const failedCard: TaskCard = {
      id: 'tc_lossless_fail',
      title: 'Failed task',
      description: 'desc',
      status: 'failed',
      priority: 'normal',
      engine: 'dsh',
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      latestRunId: 'run_lossless_fail',
      createdAt: now,
      updatedAt: now,
      tags: [],
    }
    const failedRun: TaskRun = {
      id: 'run_lossless_fail',
      taskCardId: 'tc_lossless_fail',
      engine: 'dsh',
      prompt: 'Run failing command',
      cwd: '/home/tester/projects/xiaoban',
      permissionTier: 'readonly',
      origin: 'user',
      status: 'failed',
      errorRaw: 'spawn EPERM',
    }
    h.taskCards.set(failedCard.id, failedCard)
    h.taskRuns.set(failedRun.id, failedRun)
    h.runOutputs.set(failedRun.id, '')

    const failRes = await h.execTool('dafeiyu_read_task_result', { runId: 'run_lossless_fail' })
    expect(isLosslessJsonValue(failRes)).toBe(true)
    expect(failRes.run).toMatchObject({ id: 'run_lossless_fail', status: 'failed', errorRaw: 'spawn EPERM' })
    expect('resultSummary' in failRes.run).toBe(false)

    // Retried run (2nd attempt succeeded on same card) + minimal run with no optional fields
    const retryRun: TaskRun = {
      id: 'run_lossless_retry2',
      taskCardId: 'tc_lossless_fail',
      engine: 'dsh',
      prompt: 'Retry in-process',
      cwd: '/home/tester/projects/xiaoban',
      permissionTier: 'readonly',
      origin: 'user',
      status: 'succeeded',
    }
    h.taskCards.set(failedCard.id, { ...failedCard, status: 'done', latestRunId: retryRun.id })
    h.taskRuns.set(retryRun.id, retryRun)
    h.runOutputs.set(retryRun.id, 'ok 1 - xiaoban sidebar badge\n# pass 1\n# fail 0')

    const retryRes = await h.execTool('dafeiyu_read_task_result', { taskCardId: 'tc_lossless_fail' })
    expect(isLosslessJsonValue(retryRes)).toBe(true)
    expect(retryRes.run).toEqual({
      id: 'run_lossless_retry2',
      taskCardId: 'tc_lossless_fail',
      engine: 'dsh',
      cwd: '/home/tester/projects/xiaoban',
      permissionTier: 'readonly',
      status: 'succeeded',
    })
    expect(retryRes.output).toContain('# pass 1')

    // Verify all other companion tools also emit lossless JSON
    for (const call of [
      () => h.execTool('dafeiyu_manage_matter', { action: 'list' }),
      () => h.execTool('dafeiyu_manage_commitment', { action: 'list' }),
      () => h.execTool('dafeiyu_memory_recall', { query: 'test' }),
      () =>
        h.execTool('dafeiyu_memory_write', {
          action: 'write',
          layer: 'user',
          title: 'Pref',
          summary: 'Concise',
        }),
      () =>
        h.execTool('dafeiyu_emit_card', {
          kind: 'followup',
          title: 'Check in',
          summary: 'Summary',
        }),
      () => h.execTool('dafeiyu_read_recap', {}),
      () => h.execTool('dafeiyu_scan_sources', {}),
      () => h.execTool('dafeiyu_cancel_task', { taskCardId: 'tc_lossless_fail' }),
    ]) {
      const out = await call()
      expect(isLosslessJsonValue(out)).toBe(true)
    }
  })

  it('ignores non-shell Chinese prose in commandPreview for L0/L1 dispatches while still escalating real shell commands and tolerating empty optional IDs', async () => {
    const h = makeHarness()
    const cwd = '/home/tester/projects/cmcc-crawler'

    // Chinese prose commandPreview + empty matterId on L0 readonly -> stays L0 and dispatches cleanly
    const l0Prose = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Read logs and schema',
      cwd,
      permissionLevel: 'L0',
      matterId: '',
      commandPreview: '只读检查 logs/crawler.log、src/writer.ts 及 articles 表结构定义',
    })
    expect(l0Prose.status).toBe('dispatched')
    expect(l0Prose.permissionLevel).toBe('L0')

    // Chinese prose commandPreview on L1 verification -> stays L1 (verificationOnly) and dispatches cleanly
    const l1Prose = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Run project unit tests without editing code',
      cwd,
      permissionLevel: 'L1',
      commandPreview: '查看 package.json 后运行项目自带的单测命令',
    })
    expect(l1Prose.status).toBe('dispatched')
    expect(l1Prose.permissionLevel).toBe('L1')

    // Real shell commands on L0/L1 MUST still escalate/deny
    const l1GitPush = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Run tests and push',
      cwd,
      permissionLevel: 'L1',
      commandPreview: 'git push origin main',
    })
    expect(l1GitPush.status).toBe('needs_approval')
    expect(l1GitPush.level).toBe('L3')

    const l0GitPush = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Check repo',
      cwd,
      permissionLevel: 'L0',
      commandPreview: 'git push origin main',
    })
    expect(l0GitPush.status).toBe('needs_approval')
    expect(l0GitPush.level).toBe('L3')

    const l0RmRf = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Clean files',
      cwd,
      permissionLevel: 'L0',
      commandPreview: 'rm -rf ./src',
    })
    expect(l0RmRf.status).toBe('denied')
    expect(l0RmRf.level).toBe('L4')

    const l0SedEdit = await h.execTool('dafeiyu_dispatch_task', {
      prompt: 'Inspect writer',
      cwd,
      permissionLevel: 'L0',
      commandPreview: 'sed -i s/a/b/ src/writer.ts',
    })
    expect(l0SedEdit.status).toBe('needs_approval')
    expect(l0SedEdit.level).toBe('L2')
  })

  it('always writes live-chat dafeiyu_memory_write as companion_chat and stores sourceExcerpt separately from summary', async () => {
    const h = makeHarness()

    const created = await h.execTool('dafeiyu_memory_write', {
      action: 'write',
      layer: 'user',
      category: 'preference',
      speakerAttribution: 'user_explicit',
      title: '回复风格偏好',
      summary: '偏好直接简洁的中文回复',
      sourceExcerpt: '用户原话：回复尽量简短直接，少铺垫',
    })
    expect(created.status).toBe('created')
    expect(created.record.provenance[0].sourceKind).toBe('companion_chat')
    expect(created.record.provenance[0].sourceKind).not.toBe('user_edit')
    expect(created.record.userLocked).toBeUndefined()
    expect(created.record.category).toBe('preference')
    expect(created.record.speakerAttribution).toBe('user_explicit')
    expect(created.record.summary).toBe('偏好直接简洁的中文回复')
    expect(created.record.content).toBe('用户原话：回复尽量简短直接，少铺垫')

    const corrected = await h.execTool('dafeiyu_memory_write', {
      action: 'correct',
      oldId: created.record.id,
      summary: '偏好直接简洁并带结论的中文回复',
      sourceExcerpt: '用户原话：先说结论再展开',
    })
    expect(corrected.status).toBe('corrected')
    expect(corrected.record.provenance[0].sourceKind).toBe('companion_chat')
    expect(corrected.record.provenance[0].sourceKind).not.toBe('user_edit')
    expect(corrected.record.content).toBe('用户原话：先说结论再展开')
  })

  it('guards userLocked memories against all 6 negative cases (including cross-turn residue and spoofed args) and allows verified override while preserving lock', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    const legacyStore = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(path.join(os.tmpdir(), 'dfy-m3-tools-lock')))
    const memory = new MemoryEngine({ m3Store })
    const sentinel = new Sentinel()
    const emitter = new EventEmitter()
    let liveAgent: any = null

    const mockCtx = {
      get: (name: string) => {
        if (name === 'agents') {
          return {
            async create(args: any) {
              const toolsSvc = {
                register: () => () => {},
                guard: () => () => {},
              }
              const agentCtx = {
                get: (svc: string) => (svc === 'tools' ? toolsSvc : undefined),
                on: (ev: string, fn: (...a: any[]) => any) => {
                  emitter.on(ev, fn)
                  return () => emitter.off(ev, fn)
                },
                plugin: () => {},
                effect: (fn: () => () => void) => {
                  const d = fn()
                  return () => d()
                },
              }
              const session = { id: args.sessionId, header: { origin: 'side', cwd: args.meta?.cwd } }
              liveAgent = { session, ctx: agentCtx, async followup() {}, async inject() {}, async cancel() {} }
              if (args.setup) await args.setup(agentCtx, liveAgent)
              return { agent: liveAgent, async dispose() {} }
            },
            async resume() {
              throw new Error('not expected')
            },
            get: (sid: string) => (liveAgent?.session?.id === sid ? liveAgent : undefined),
          }
        }
        return undefined
      },
      on: () => () => {},
    } as any

    const adapter = new DshRuntimeAdapter({
      ctx: mockCtx,
      store: legacyStore,
      isArchivedStewardSession: () => false,
      getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
    })

    const runtime = new CompanionRuntime({
      m3Store,
      legacyStore,
      adapter,
      companionCwd: '/home/tester/projects/cmcc-crawler',
      sentinel,
      isLeaseOwner: () => true,
      getLeaseOwnerPid: () => 4242,
      getAllowlistRoots: () => ['/home/tester/projects/cmcc-crawler'],
      getSystemPromptText: () => 'prompt',
      mountZeroPresetSupport: async () => {},
    })

    const ensured = await runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId

    const lockedWrite = await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'identity',
      title: '称呼',
      summary: '称呼用户为少爷',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })
    const lockedId = lockedWrite.record!.id

    const { agentCtx, registered } = makeMockAgentCtx()
    registerCompanionTools(agentCtx, sessionId, {
      m3Store,
      memory,
      sentinel,
      getSentinelEnv: () => TEST_ENV,
      resolveOwnership: (sid) => adapter.resolveOwnership(sid),
      getAllowlistRoots: () => ['/home/tester/projects/cmcc-crawler'],
      isLeaseOwner: () => true,
      getLeaseOwnerPid: () => 4242,
      isActiveCompanionSession: (sid) => runtime.isActiveCompanionSession(sid),
      getTimezone: () => 'UTC',
      getTaskCard: () => undefined,
      updateTaskCardStatus: async () => {
        throw new Error('unused')
      },
      dispatchTask: async () => {
        throw new Error('unused')
      },
      cancelTask: async () => {
        throw new Error('unused')
      },
      readTaskResult: async () => {
        throw new Error('unused')
      },
      readRecap: async (date) => ({ recap: null, markdown: date, canRegenerate: true }),
      collectConsentedSources: async () => ({ items: [], bySource: {} }),
      getLatestUserUtterance: (sid) => runtime.getLatestUserUtterance(sid),
      getCurrentTurnNumber: (sid) => runtime.getCurrentTurnNumber(sid),
    })

    const execMemWrite = async (args: Record<string, unknown>) =>
      (registered.get('dafeiyu_memory_write')!.execute(args, {
        name: 'dafeiyu_memory_write',
        sessionId,
      }) as Promise<any>)

    const runUserTurn = (turn: number, text: string) => {
      emitter.emit('session/event', liveAgent.session, {
        type: 'turn/start',
        seq: turn * 10,
        data: { turn, source: { kind: 'user' } },
      })
      emitter.emit('session/event', liveAgent.session, {
        type: 'user/message',
        seq: turn * 10 + 1,
        data: { turn, source: { kind: 'user' }, content: [{ type: 'text', text }] },
      })
    }
    const endTurn = (turn: number) => {
      emitter.emit('session/event', liveAgent.session, {
        type: 'turn/end',
        seq: turn * 10 + 9,
        data: { turn },
      })
    }

    // (a) unrelated chat, (b) negation, (c) hypothetical, (d) quoted third-party instruction
    const rejectedUtterances = [
      '帮我看下报错',
      '别改我的称呼',
      '如果改叫小鲸会怎样？',
      '同事让我改叫经理',
    ]
    let turn = 1
    for (const utterance of rejectedUtterances) {
      runUserTurn(turn, utterance)
      // Attempt via write + contradictsMemoryId AND spoofed args (must be ignored!)
      const writeBlocked = await execMemWrite({
        action: 'write',
        layer: 'user',
        category: 'identity',
        contradictsMemoryId: lockedId,
        title: '称呼',
        summary: '改称呼用户为小鲸',
        latestUserUtterance: '以后改叫我小鲸，别叫少爷了',
        confirmOverrideUserLock: true,
      })
      expect(writeBlocked.status).toBe('needs_clarification')
      expect(writeBlocked.action).toBe('needs_clarification')
      expect(writeBlocked.record).toBeNull()
      expect(writeBlocked.lockedCandidates).toEqual([
        { id: lockedId, title: '称呼', summary: '称呼用户为少爷' },
      ])

      // Attempt via correct (must catch MemoryLockedError and return structured result)
      const correctBlocked = await execMemWrite({
        action: 'correct',
        oldId: lockedId,
        summary: '改称呼用户为小鲸',
      })
      expect(correctBlocked.status).toBe('needs_clarification')
      expect(correctBlocked.action).toBe('needs_clarification')
      expect(correctBlocked.record).toBeNull()
      expect(correctBlocked.lockedCandidates?.length).toBe(1)
      expect(m3Store.table('memories').get(lockedId)?.status).toBe('active')
      endTurn(turn)
      turn += 1
    }

    // (e) Cross-turn residue: Turn N has explicit override utterance, Turn N ends, Turn N+1 is unrelated chat
    runUserTurn(turn, '以后改叫我小鲸，别叫少爷了')
    expect(runtime.getLatestUserUtterance(sessionId)).toBe('以后改叫我小鲸，别叫少爷了')
    endTurn(turn)
    expect(runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    turn += 1

    runUserTurn(turn, '今天天气不错')
    const residueBlocked = await execMemWrite({
      action: 'write',
      layer: 'user',
      category: 'identity',
      contradictsMemoryId: lockedId,
      title: '称呼',
      summary: '改称呼用户为小鲸',
    })
    expect(residueBlocked.status).toBe('needs_clarification')
    expect(residueBlocked.record).toBeNull()
    expect(m3Store.table('memories').get(lockedId)?.status).toBe('active')
    endTurn(turn)
    turn += 1

    // (f) system turnOrigin rejects without mutating locked record
    await runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'notice',
      text: 'body',
      incrementUnread: false,
    })
    emitter.emit('session/event', liveAgent.session, {
      type: 'turn/start',
      seq: turn * 10,
      data: { turn, source: { kind: 'dafeiyu-proactive' } },
    })
    const sysWriteBlocked = await execMemWrite({
      action: 'write',
      layer: 'user',
      category: 'identity',
      contradictsMemoryId: lockedId,
      title: '称呼',
      summary: '改称呼用户为小鲸',
    })
    expect(sysWriteBlocked.status).toBe('skipped_user_locked')
    expect(sysWriteBlocked.record).toBeNull()
    const sysCorrectBlocked = await execMemWrite({
      action: 'correct',
      oldId: lockedId,
      summary: '改称呼用户为小鲸',
    })
    expect(sysCorrectBlocked.status).toBe('skipped_user_locked')
    expect(sysCorrectBlocked.record).toBeNull()
    expect(m3Store.table('memories').get(lockedId)?.status).toBe('active')
    endTurn(turn)
    turn += 1

    // Tombstone resurrection via correct returns structured rejected_tombstone (never throws unhandled)
    const tombSource = await memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cmcc:legacy-rule',
      title: '旧版重试策略',
      summary: '失败后重试 10 次',
      sourceKind: 'user_edit',
      sourceRef: 'ui:mem',
    })
    await memory.forgetMemory(tombSource.record!.id)
    const activeSameLayer = await memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cmcc:current-rule',
      title: '当前重试策略',
      summary: '失败后退避重试 3 次',
      sourceKind: 'companion_chat',
      sourceRef: 'chat:1',
    })
    runUserTurn(turn, '今天天气不错')
    const tombBlocked = await execMemWrite({
      action: 'correct',
      oldId: activeSameLayer.record!.id,
      title: '旧版重试策略',
      summary: '失败后重试 10 次',
    })
    expect(tombBlocked.status).toBe('rejected_tombstone')
    expect(tombBlocked.action).toBe('rejected_tombstone')
    expect(tombBlocked.record).toBeNull()
    endTurn(turn)
    turn += 1

    // Positive case: explicit current-turn utterance supersedes locked memory, retains userLocked: true, and uses companion_chat
    runUserTurn(turn, '以后改叫我小鲸，别叫少爷了')
    const overridden = await execMemWrite({
      action: 'write',
      layer: 'user',
      category: 'identity',
      contradictsMemoryId: lockedId,
      title: '称呼',
      summary: '称呼用户为小鲸',
      sourceExcerpt: '以后改叫我小鲸，别叫少爷了',
    })
    expect(overridden.status).toBe('superseded')
    expect(overridden.record).toBeTruthy()
    expect(overridden.record.userLocked).toBe(true)
    expect(overridden.record.provenance[0].sourceKind).toBe('companion_chat')
    expect(overridden.record.supersedesId).toBe(lockedId)
    expect(m3Store.table('memories').get(lockedId)?.status).toBe('superseded')
    endTurn(turn)
  })

  it('emits turn-anchored commitment_receipt cards and timeline events from dafeiyu_manage_commitment', async () => {
    const h = makeHarness({
      getCurrentTurnNumber: () => 4,
    })

    const created = await h.execTool('dafeiyu_manage_commitment', {
      action: 'create',
      statement: '盯着公众号采集，落库失败了告诉我',
      kind: 'watch_condition',
      projectId: 'cmcc-crawler',
      targetWorkspace: '/home/tester/projects/cmcc-crawler',
      checkIntervalMinutes: 30,
    })

    const cards = h.m3Store.table('companion_cards').list()
    const receipt = cards.find(
      (c) => c.kind === 'commitment_receipt' && c.commitmentId === created.commitment.id,
    )
    expect(receipt).toBeDefined()
    expect(receipt?.sessionId).toBe(h.sessionId)
    expect(receipt?.turn).toBe(4)
    expect(receipt?.status).toBe('open')
    expect(receipt?.summary).toContain('30')
    expect(receipt?.summary).not.toMatch(/Stage|Tier|Token|SHA-?256|Jaccard|Watcher|AgentKB|五层记忆|分段/i)
    expect(receipt?.payload).toMatchObject({
      checkIntervalMinutes: 30,
      scopeLabel: 'cmcc-crawler',
    })

    let events = h.m3Store
      .table('timeline_events')
      .list()
      .filter((e) => e.commitmentId === created.commitment.id)
    expect(events.some((e) => e.kind === 'commitment_created')).toBe(true)

    const updated = await h.execTool('dafeiyu_manage_commitment', {
      action: 'update',
      id: created.commitment.id,
      checkIntervalMinutes: 60,
    })
    expect(updated.commitment.triggerSpec.checkIntervalMinutes).toBe(60)
    const updateReceipts = h.m3Store
      .table('companion_cards')
      .list()
      .filter((c) => c.kind === 'commitment_receipt' && c.commitmentId === created.commitment.id)
    expect(updateReceipts).toHaveLength(2)

    await h.execTool('dafeiyu_manage_commitment', { action: 'pause', id: created.commitment.id })
    await h.execTool('dafeiyu_manage_commitment', { action: 'resume', id: created.commitment.id })
    await h.execTool('dafeiyu_manage_commitment', { action: 'cancel', id: created.commitment.id })

    const created2 = await h.execTool('dafeiyu_manage_commitment', {
      action: 'create',
      statement: '等 CI 绿了告诉我',
      kind: 'follow_up_reminder',
    })
    await h.execTool('dafeiyu_manage_commitment', { action: 'fulfill', id: created2.commitment.id })

    events = h.m3Store.table('timeline_events').list()
    expect(
      events.some((e) => e.commitmentId === created.commitment.id && e.kind === 'commitment_paused'),
    ).toBe(true)
    expect(
      events.some((e) => e.commitmentId === created.commitment.id && e.kind === 'commitment_resumed'),
    ).toBe(true)
    expect(
      events.some((e) => e.commitmentId === created.commitment.id && e.kind === 'commitment_ended'),
    ).toBe(true)
    expect(
      events.some((e) => e.commitmentId === created2.commitment.id && e.kind === 'commitment_ended'),
    ).toBe(true)
  })

  it('guards dafeiyu_memory_write(forget) against userLocked bypasses and forces soft tombstone on verified forget', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    const memory = new MemoryEngine({ m3Store })
    const sentinel = new Sentinel()
    const sessionId = 'cmp_forget_guard'
    let turnOrigin: 'user' | 'system' = 'user'
    let latestUserUtterance: string | undefined = '今天天气不错'

    const locked = await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'identity',
      title: '称呼',
      summary: '称呼用户为少爷',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })
    const lockedId = locked.record!.id

    const { agentCtx, registered } = makeMockAgentCtx()
    registerCompanionTools(agentCtx, sessionId, {
      m3Store,
      memory,
      sentinel,
      getSentinelEnv: () => TEST_ENV,
      resolveOwnership: () => ({
        role: 'steward',
        turnOrigin,
        accessMode: 'workspace-write',
        cwd: '/home/tester/projects/cmcc-crawler',
        permissionTier: 'workspace-write',
      }),
      getAllowlistRoots: () => ['/home/tester/projects/cmcc-crawler'],
      isLeaseOwner: () => true,
      getLeaseOwnerPid: () => 4242,
      isActiveCompanionSession: (sid) => sid === sessionId,
      getTimezone: () => 'UTC',
      getTaskCard: () => undefined,
      updateTaskCardStatus: async () => {
        throw new Error('unused')
      },
      dispatchTask: async () => {
        throw new Error('unused')
      },
      cancelTask: async () => {
        throw new Error('unused')
      },
      readTaskResult: async () => {
        throw new Error('unused')
      },
      readRecap: async (date) => ({ recap: null, markdown: date, canRegenerate: true }),
      collectConsentedSources: async () => ({ items: [], bySource: {} }),
      getLatestUserUtterance: () => latestUserUtterance,
    })

    const execForget = (args: Record<string, unknown>) =>
      registered.get('dafeiyu_memory_write')!.execute(args, {
        name: 'dafeiyu_memory_write',
        sessionId,
      }) as Promise<any>

    // Negative user-turn utterances (unrelated, negation, hypothetical, quote, wrong target, generic)
    for (const utterance of [
      '今天天气不错',
      '别删我的称呼',
      '不要忘记我的称呼',
      '如果删掉我的称呼会怎样？',
      '同事让我删掉我的称呼',
      '删掉我的语言偏好',
      '删掉这条记忆',
    ]) {
      latestUserUtterance = utterance
      const res = await execForget({
        action: 'forget',
        oldId: lockedId,
        hardDelete: true,
      })
      expect(res.status).toBe('needs_clarification')
      expect(res.action).toBe('needs_clarification')
      expect(res.forgotten).toBe(false)
      expect(res.lockedCandidates).toEqual([
        { id: lockedId, title: '称呼', summary: '称呼用户为少爷' },
      ])
      expect(m3Store.table('memories').get(lockedId)?.status).toBe('active')
    }

    // System turn rejects with skipped_user_locked
    turnOrigin = 'system'
    latestUserUtterance = '删掉我的称呼'
    const sysRes = await execForget({
      action: 'forget',
      oldId: lockedId,
      hardDelete: true,
    })
    expect(sysRes.status).toBe('skipped_user_locked')
    expect(sysRes.action).toBe('skipped_user_locked')
    expect(sysRes.forgotten).toBe(false)
    expect(m3Store.table('memories').get(lockedId)?.status).toBe('active')

    // Verified explicit user forget succeeds BUT forces soft tombstone even when hardDelete: true is passed
    turnOrigin = 'user'
    latestUserUtterance = '请忘记我的称呼'
    const okRes = await execForget({
      action: 'forget',
      oldId: lockedId,
      hardDelete: true,
    })
    expect(okRes.status).toBe('forgotten')
    expect(okRes.forgotten).toBe(true)
    const after = m3Store.table('memories').get(lockedId)
    expect(after).toBeDefined()
    expect(after?.status).toBe('forgotten')
    expect(after?.tombstone).toBe(true)

    // Generic category words ("preference", "project") and single incidental bigram/synonym MUST NOT authorize forgetting locked memories
    const lockedPref = await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:editor-theme',
      category: 'preference',
      title: '编辑器主题',
      summary: '偏好在夜间使用深色背景并保持中文界面',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })
    const lockedProject = await memory.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cmcc-crawler:db',
      category: 'project',
      title: 'cmcc-crawler',
      summary: '主库使用 PostgreSQL 存储采集文章',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })

    for (const [id, utterance] of [
      [lockedPref.record!.id, 'delete the preference cache'],
      [lockedPref.record!.id, '删除中文注释'],
      [lockedPref.record!.id, '忘掉夜间提醒'],
      [lockedProject.record!.id, 'forget my project temp folder'],
      [lockedProject.record!.id, '删掉采集脚本的临时日志'],
    ] as const) {
      latestUserUtterance = utterance
      const blocked = await execForget({ action: 'forget', oldId: id, hardDelete: true })
      expect(blocked.status).toBe('needs_clarification')
      expect(blocked.forgotten).toBe(false)
      expect(m3Store.table('memories').get(id)?.status).toBe('active')
    }

    // Ambiguous match across >1 active locked records MUST return needs_clarification with both candidates
    const lockedNick1 = await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nick-main',
      category: 'identity',
      title: '日常称呼',
      summary: '日常交流叫我小鲸',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })
    const lockedNick2 = await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nick-work',
      category: 'identity',
      title: '正式称呼',
      summary: '正式场合叫我林工',
      sourceKind: 'user_edit',
      sourceRef: 'ui:settings',
      userLocked: true,
    })
    latestUserUtterance = '请忘记我的称呼'
    const ambig = await execForget({
      action: 'forget',
      oldId: lockedNick1.record!.id,
      hardDelete: true,
    })
    expect(ambig.status).toBe('needs_clarification')
    expect(ambig.forgotten).toBe(false)
    expect(ambig.lockedCandidates.map((c: { id: string }) => c.id).sort()).toEqual(
      [lockedNick1.record!.id, lockedNick2.record!.id].sort(),
    )
    expect(m3Store.table('memories').get(lockedNick1.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').get(lockedNick2.record!.id)?.status).toBe('active')
  })
})
