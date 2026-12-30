import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityPool } from '../src/host/activity-pool.js'
import { buildActivityView } from '../src/host/activity-view.js'
import { DshRuntimeAdapter, type DshToolDefinition } from '../src/host/adapter.js'
import { PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT } from '../src/host/companion-runtime.js'
import { createCompanionToolsRegistrar } from '../src/host/companion-tools.js'
import DafeiyuService from '../src/host/index.js'
import { auditAndMigrateLegacyWatchersAndSinks } from '../src/host/m3-migration.js'
import { M3Store, createInMemoryM3Domain, m3DomainSchemas } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import { apply as applyWorkerPolicy } from '../src/host/policy.js'
import { ProactivityEngine } from '../src/host/proactivity.js'
import { buildCompanionSystemPrompt } from '../src/host/prompts.js'
import { RecapConflictError, RecapManager } from '../src/host/recaps.js'
import { Sentinel } from '../src/host/sentinel.js'
import {
  DafeiyuPaths,
  DafeiyuStore,
  createInMemoryDomain,
  dafeiyuDomainSchemas,
} from '../src/host/storage.js'
import {
  computeNextDailyOccurrenceMs,
  isDailyTimeDueToday,
  isInQuietHours,
  normalizeDailyTime,
  parseDailyTimeFromCron,
} from '../src/host/time-utils.js'
import {
  createDefaultCompanionMeta,
  createDefaultProactivityState,
} from '../src/shared/m3-schemas.js'
import { computeBillableEquivalentTokens, createDefaultSettings } from '../src/shared/schemas.js'
import { createTempDshHome } from './setup.js'

function createSharedPersistentStorage() {
  const domains = new Map<string, Map<string, Map<string, unknown>>>()

  function getTableMap(domainName: string, tableName: string): Map<string, unknown> {
    let dom = domains.get(domainName)
    if (!dom) {
      dom = new Map()
      domains.set(domainName, dom)
    }
    let tbl = dom.get(tableName)
    if (!tbl) {
      tbl = new Map()
      dom.set(tableName, tbl)
    }
    return tbl
  }

  return {
    getTableMap,
    service: {
      async open(spec: { name: string }) {
        const domainName = spec.name
        const schemas: Record<string, any> =
          domainName === 'dafeiyu_m3_v1' ? m3DomainSchemas : dafeiyuDomainSchemas
        return {
          table(name: string) {
            const map = getTableMap(domainName, name)
            const schema = schemas[name]
            return {
              get(key: string) {
                const v = map.get(key)
                return v === undefined ? undefined : structuredClone(v)
              },
              entries() {
                return Array.from(map.entries(), ([k, v]) => [k, structuredClone(v)] as [string, unknown])
              },
              keys() {
                return map.keys()
              },
              get size() {
                return map.size
              },
              async put(key: string, value: unknown) {
                const parsed = schema ? schema.parse(structuredClone(value)) : structuredClone(value)
                map.set(key, structuredClone(parsed))
              },
              async update(key: string, fn: (cur: unknown) => unknown) {
                const cur = map.get(key)
                if (cur === undefined) throw new Error(`Missing key ${key} in ${name}`)
                const updated = fn(structuredClone(cur))
                const parsed = schema ? schema.parse(structuredClone(updated)) : structuredClone(updated)
                map.set(key, structuredClone(parsed))
                return structuredClone(parsed)
              },
              async delete(key: string) {
                return map.delete(key)
              },
            }
          },
          async close() {},
        }
      },
    },
  }
}

function createBootHarness(opts: {
  dshHome: string
  storage: ReturnType<typeof createSharedPersistentStorage>
  sandbox?: 'workspace-write' | 'danger-full-access'
  onFollowup?: (sessionId: string, input: any) => Promise<void> | void
}) {
  const ctx = new Context()
  const handles = new Map<string, any>()
  const registeredTools = new Map<string, Map<string, DshToolDefinition>>()
  const toolGuards = new Map<string, Array<(call: any) => any>>()
  const preToolHooks = new Map<string, Array<(exec: any) => any>>()
  const followups: Array<{ sessionId: string; input: any; originAtCall?: string }> = []
  let svcRef: DafeiyuService | null = null

  ctx.provide('storageDomain', opts.storage.service)
  ctx.provide('homePaths', { resolveDshHome: () => opts.dshHome })
  ctx.provide('agents', {
    async create(createOpts: any) {
      const sid = createOpts.sessionId
      const agentCtx = new Context()
      const toolsMap = new Map<string, DshToolDefinition>()
      const guards: Array<(call: any) => any> = []
      const preHooks: Array<(exec: any) => any> = []
      registeredTools.set(sid, toolsMap)
      toolGuards.set(sid, guards)
      preToolHooks.set(sid, preHooks)

      agentCtx.provide('tools', {
        register(def: DshToolDefinition) {
          toolsMap.set(def.name, def)
          return () => {
            if (toolsMap.get(def.name) === def) toolsMap.delete(def.name)
          }
        },
        guard(fn: (call: any) => any) {
          guards.push(fn)
          return () => {
            const idx = guards.indexOf(fn)
            if (idx !== -1) guards.splice(idx, 1)
          }
        },
      })
      const origOn = agentCtx.on.bind(agentCtx)
      ;(agentCtx as any).on = (name: string, fn: any, options?: any) => {
        if (name === 'tools/pre-execute') {
          preHooks.push(fn)
          return () => {
            const idx = preHooks.indexOf(fn)
            if (idx !== -1) preHooks.splice(idx, 1)
          }
        }
        return origOn(name as any, fn, options)
      }

      const agent = {
        id: sid,
        session: {
          id: sid,
          header: { sandbox: opts.sandbox ?? 'workspace-write', approval: 'ask' },
        },
        ctx: agentCtx,
        status: 'idle',
        async inject() {},
        async followup(input: any) {
          followups.push({
            sessionId: sid,
            input,
            originAtCall: svcRef?.resolveOwnership(sid)?.turnOrigin,
          })
          await opts.onFollowup?.(sid, input)
        },
        async cancel() {},
      }
      if (createOpts.setup) {
        await createOpts.setup(agentCtx, agent)
      }
      const handle = {
        agent,
        async dispose() {
          handles.delete(sid)
        },
      }
      handles.set(sid, handle)
      return handle
    },
    async resume(resumeOpts: any) {
      return this.create({ ...resumeOpts, sessionId: resumeOpts.resumeSessionId })
    },
    get(sid: string) {
      return handles.get(sid)?.agent
    },
  })

  return {
    ctx,
    handles,
    registeredTools,
    toolGuards,
    preToolHooks,
    followups,
    setService(svc: DafeiyuService) {
      svcRef = svc
    },
  }
}

describe('Audit Completeness & Regression Suite (P0/P1 Restorations, Daily Recap, Legacy Migration)', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    vi.useRealTimers()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  // ============================================================================
  // P0 #1: DafeiyuService.recordInteractiveUsageIfApplicable
  // ============================================================================
  it('P0 #1: records interactiveTokens exactly once across dual turn/end events and excludes proactive system turns, foreign sessions, and passive hosts', async () => {
    const temp = await createTempDshHome('dsh-audit-p0-budget-')
    cleanups.push(temp.cleanup)

    const storage = createSharedPersistentStorage()
    const m3Meta = createDefaultCompanionMeta({ onboarded: true })
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', m3Meta)
    const harness = createBootHarness({ dshHome: temp.dshHome, storage })

    const fiber = harness.ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (harness.ctx as any).dafeiyu as DafeiyuService
    harness.setService(svc)

    const activeSeg = svc.companion.getActiveSegment()!
    expect(activeSeg).toBeDefined()
    const sid = activeSeg.sessionId

    // 1. User turn emitting BOTH `session/event` (turn/end) AND `turn/end` with same turn id -> counted EXACTLY ONCE
    const userUsage = { inputTokens: 1000, cachedTokens: 400, outputTokens: 200 }
    const expectedUserBillable = computeBillableEquivalentTokens(userUsage)
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/start', turn: 10, source: { kind: 'user' } })
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/end', turn: 10, usage: userUsage })
    ;(harness.ctx as any).emit('turn/end', { session: { id: sid } }, { turn: 10, usage: userUsage })
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.budget.getToday().interactiveTokens).toBe(expectedUserBillable)

    // 2. Also handles nested `data.usage` payload on a new user turn
    const nestedUsage = { inputTokens: 500, cachedTokens: 0, outputTokens: 100 }
    const expectedNested = computeBillableEquivalentTokens(nestedUsage)
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/start', turn: 11, source: { kind: 'user' } })
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/end', turn: 11, data: { usage: nestedUsage } })
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.budget.getToday().interactiveTokens).toBe(expectedUserBillable + expectedNested)

    // 3. Proactive SYSTEM turn -> handleTurnEnd resets live ownership to 'user' BEFORE recordInteractiveUsageIfApplicable,
    //    yet system tokens MUST NOT be miscounted into interactiveTokens!
    await svc.companion.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'Proactive alert',
      text: 'Checking build error',
    })
    ;(harness.ctx as any).emit(
      'session/event',
      { id: sid },
      { type: 'turn/start', turn: 12, source: { kind: 'dafeiyu-proactive' } },
    )
    ;(harness.ctx as any).emit(
      'session/event',
      { id: sid },
      { type: 'turn/end', turn: 12, usage: { inputTokens: 4000, cachedTokens: 0, outputTokens: 500 } },
    )
    ;(harness.ctx as any).emit(
      'turn/end',
      { session: { id: sid } },
      { turn: 12, usage: { inputTokens: 4000, cachedTokens: 0, outputTokens: 500 } },
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.budget.getToday().interactiveTokens).toBe(expectedUserBillable + expectedNested)

    // 4. Non-companion session -> 0 added
    ;(harness.ctx as any).emit(
      'session/event',
      { id: 'sess_foreign_99' },
      { type: 'turn/end', turn: 1, usage: { inputTokens: 3000, cachedTokens: 0, outputTokens: 300 } },
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.budget.getToday().interactiveTokens).toBe(expectedUserBillable + expectedNested)

    // 5. Passive lease host -> 0 added
    vi.spyOn(svc.lease, 'status').mockReturnValue({
      isOwner: false,
      instanceId: 'passive-inst',
      current: { pid: 99999, instanceId: 'other', hostKind: 'desktop', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 },
    })
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/start', turn: 13, source: { kind: 'user' } })
    ;(harness.ctx as any).emit(
      'session/event',
      { id: sid },
      { type: 'turn/end', turn: 13, usage: { inputTokens: 2000, cachedTokens: 0, outputTokens: 100 } },
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.budget.getToday().interactiveTokens).toBe(expectedUserBillable + expectedNested)
  })

  // ============================================================================
  // P0 #2: handleTaskManagerEvent lease/epoch guard, unlinked attention, worker approval card & answerQuestion
  // ============================================================================
  it('P0 #2: enforces lease/epoch guards in handleTaskManagerEvent, surfaces unlinked attention.opened, prevents worker-write approval deadlock, and answers waiting_human tasks', async () => {
    const temp = await createTempDshHome('dsh-audit-p0-tasks-')
    cleanups.push(temp.cleanup)

    const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-audit-ws-demo-'))
    cleanups.push(async () => {
      await fs.rm(wsDir, { recursive: true, force: true })
    })

    const storage = createSharedPersistentStorage()
    const m2Meta = {
      schemaVersion: 1 as const,
      onboarded: true,
      settings: createDefaultSettings({ allowlistRoots: [wsDir] }),
    }
    storage.getTableMap('dafeiyu_v1', 'meta').set('plugin', m2Meta)
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', createDefaultCompanionMeta({ onboarded: true }))
    const harness = createBootHarness({ dshHome: temp.dshHome, storage })

    const fiber = harness.ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (harness.ctx as any).dafeiyu as DafeiyuService
    harness.setService(svc)

    const activeSeg = svc.companion.getActiveSegment()!
    const deliverSpy = vi.spyOn(svc.companion, 'deliverProactiveNotice')
    const proactivitySpy = vi.spyOn(svc.proactivity, 'runCycle')

    // Part A: Passive lease -> handleTaskManagerEvent does ZERO writes / cards / notices / proactivity calls
    const passiveLeaseSpy = vi.spyOn(svc.lease, 'status').mockReturnValue({
      isOwner: false,
      instanceId: 'i-passive',
      current: { pid: 8888, instanceId: 'other', hostKind: 'desktop', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 },
    })
    const dummyCard = {
      id: 'tc_passive_1',
      title: 'Passive test task',
      description: 'desc',
      status: 'running' as const,
      priority: 'normal' as const,
      engine: 'dsh' as const,
      cwd: wsDir,
      origin: 'manual' as const,
      isCandidate: false,
      followUpCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tags: [],
    }
    await (svc as any).handleTaskManagerEvent({ kind: 'task.completed', card: dummyCard })
    await (svc as any).handleTaskManagerEvent({ kind: 'task.failed', card: dummyCard })
    await (svc as any).handleTaskManagerEvent({ kind: 'followup.due', card: dummyCard })
    await (svc as any).handleTaskManagerEvent({
      kind: 'attention.opened',
      card: dummyCard,
      attention: {
        id: 'att_passive_1',
        kind: 'question',
        title: 'Need input',
        summary: 'Which branch?',
        relatedId: dummyCard.id,
        payload: { taskCardId: dummyCard.id },
        status: 'open',
        createdAt: new Date().toISOString(),
      },
    })
    expect(svc.m3Store.table('companion_cards').list()).toHaveLength(0)
    expect(deliverSpy).not.toHaveBeenCalled()
    expect(proactivitySpy).not.toHaveBeenCalled()
    passiveLeaseSpy.mockRestore()

    // Part B: Unlinked (no MatterItem) `attention.opened` surfaces a CompanionCard + notice instead of dropping silently
    const unlinkedQuestionAtt = {
      id: 'att_unlinked_q1',
      kind: 'question' as const,
      title: 'Question from "Build check"',
      summary: 'Should I run integration tests too?',
      relatedId: 'tc_unlinked_1',
      payload: { taskCardId: 'tc_unlinked_1', question: 'Should I run integration tests too?' },
      status: 'open' as const,
      createdAt: new Date().toISOString(),
    }
    await (svc as any).handleTaskManagerEvent({
      kind: 'attention.opened',
      card: { ...dummyCard, id: 'tc_unlinked_1', title: 'Build check', status: 'waiting_human' },
      attention: unlinkedQuestionAtt,
    })
    const qCards = svc.m3Store.table('companion_cards').list().filter((c) => c.payload?.attentionId === 'att_unlinked_q1')
    expect(qCards).toHaveLength(1)
    expect(deliverSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'dafeiyu-task-result',
        text: expect.stringContaining('answerTaskCardId'),
      }),
    )

    // Part C: worker-write in-session approval/request emits an l2_confirm CompanionCard and resolves immediately on approve_l2
    const workerSessionId = 'worker_sess_approval_1'
    svc.registerOwnership(workerSessionId, {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'workspace-write',
      cwd: wsDir,
      permissionTier: 'workspace-write',
      taskCardId: 'tc_worker_apr_1',
      taskRunId: 'run_worker_apr_1',
    })
    let approvalHandler: ((req: any, next: () => Promise<any>) => Promise<any>) | undefined
    const workerCtx = new Context()
    workerCtx.provide('dafeiyu', svc as any)
    workerCtx.provide('tools', { guard: () => () => {} })
    const origWorkerOn = workerCtx.on.bind(workerCtx)
    ;(workerCtx as any).on = (name: string, fn: any, options?: any) => {
      if (name === 'approval/request') {
        approvalHandler = fn
        return () => {}
      }
      return origWorkerOn(name as any, fn, options)
    }
    applyWorkerPolicy(workerCtx as any, { role: 'worker-write' })
    expect(approvalHandler).toBeDefined()

    const outcomePromise = approvalHandler!(
      {
        toolName: 'edit_file',
        reason: 'Confirm workspace file update',
        sessionId: workerSessionId,
      },
      async () => 'rejected',
    )
    await new Promise((r) => setTimeout(r, 25))

    const openApprovalCard = svc.m3Store
      .table('companion_cards')
      .list()
      .find((c) => c.kind === 'l2_confirm' && c.status === 'open' && c.taskCardId === 'tc_worker_apr_1')
    expect(openApprovalCard).toBeDefined()
    expect(openApprovalCard!.targetWorkspace).toBe(wsDir)

    // Acting on the card immediately unblocks the worker approval (no 30-minute deadlock!)
    const actRes = await svc.actOnCompanionCard(openApprovalCard!.id, { action: 'approve_l2' })
    expect(actRes.ok).toBe(true)
    await expect(outcomePromise).resolves.toBe('allowed-once')

    // End the proactive notice turn so the next tool call runs in an interactive user turn
    ;(svc as any).adapter.setTurnOrigin(activeSeg.sessionId, 'user')

    // Part D: `dafeiyu_dispatch_task({ answerTaskCardId, prompt })` forwards user answers & blocks system turns
    const answerSpy = vi.spyOn(svc.tasks, 'answerQuestion').mockResolvedValue({
      id: 'run_resumed_1',
      taskCardId: 'tc_unlinked_1',
      engine: 'dsh',
      prompt: 'Yes, run integration tests',
      cwd: wsDir,
      permissionTier: 'readonly',
      origin: 'user',
      status: 'queued',
    })
    const toolsMap = harness.registeredTools.get(activeSeg.sessionId)!
    const dispatchTool = toolsMap.get('dafeiyu_dispatch_task')!
    const ansRes = await dispatchTool.execute(
      {
        answerTaskCardId: 'tc_unlinked_1',
        prompt: 'Yes, run integration tests',
      },
      { name: 'dafeiyu_dispatch_task' },
    )
    expect((ansRes as any).status).toBe('answered')
    expect(answerSpy).toHaveBeenCalledWith('tc_unlinked_1', 'Yes, run integration tests')

    // System turn must be hard-denied from answering human questions
    ;(svc as any).adapter.setTurnOrigin(activeSeg.sessionId, 'system')
    const sysAnsRes = await dispatchTool.execute(
      {
        answerTaskCardId: 'tc_unlinked_1',
        prompt: 'Unauthorized system answer',
      },
      { name: 'dafeiyu_dispatch_task' },
    )
    expect((sysAnsRes as any).status).toBe('denied')
    expect((sysAnsRes as any).ruleId).toBe('SYSTEM_TURN_ANSWER_DENIED')
    ;(svc as any).adapter.setTurnOrigin(activeSeg.sessionId, 'user')
  })

  // ============================================================================
  // P0 #3: E2E system-turn write blocking under danger-full-access + reset on turn/end
  // ============================================================================
  it('P0 #3: blocks mutating tools during proactive system wakeup under danger-full-access and restores user turn on turn/end', async () => {
    const temp = await createTempDshHome('dsh-audit-p0-sysblock-')
    cleanups.push(temp.cleanup)

    const wsDir = path.join(temp.dshHome, 'ws-sys')
    await fs.mkdir(wsDir, { recursive: true })
    const storage = createSharedPersistentStorage()
    storage.getTableMap('dafeiyu_v1', 'meta').set('plugin', {
      schemaVersion: 1 as const,
      onboarded: true,
      settings: createDefaultSettings({ allowlistRoots: [wsDir] }),
    })
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', createDefaultCompanionMeta({ onboarded: true }))

    const harness = createBootHarness({
      dshHome: temp.dshHome,
      storage,
      sandbox: 'danger-full-access',
    })
    const fiber = harness.ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (harness.ctx as any).dafeiyu as DafeiyuService
    harness.setService(svc)

    const sid = svc.companion.getActiveSegment()!.sessionId
    const guards = harness.toolGuards.get(sid)!
    const preHooks = harness.preToolHooks.get(sid)!
    expect(guards.length).toBeGreaterThan(0)
    expect(preHooks.length).toBeGreaterThan(0)

    await svc.companion.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'System check',
      text: 'Alert text',
    })
    // turnOrigin MUST be flipped to 'system' BEFORE agent.followup was called
    expect(harness.followups.at(-1)?.originAtCall).toBe('system')
    expect(svc.resolveOwnership(sid)?.turnOrigin).toBe('system')

    // Start system turn & verify BOTH tools.guard AND tools/pre-execute hard-deny mutating calls
    ;(harness.ctx as any).emit(
      'session/event',
      { id: sid },
      { type: 'turn/start', turn: 1, source: { kind: 'dafeiyu-proactive' } },
    )
    const guardRes = guards.map((g) => g({ name: 'write_file', args: { path: path.join(wsDir, 'a.ts') }, sessionId: sid }))
    expect(guardRes.some((r) => typeof r === 'string' && r.length > 0)).toBe(true)

    const preRes = await Promise.all(
      preHooks.map((h) =>
        (h as any)(
          { name: 'write_file', args: { path: path.join(wsDir, 'a.ts') }, sessionId: sid },
          async () => ({ kind: 'allow' }),
        ),
      ),
    )
    expect(preRes.some((r) => r && r.kind === 'deny')).toBe(true)

    // Read-only companion tool passes guard cleanly
    const readGuardRes = guards.map((g) => g({ name: 'dafeiyu_memory_recall', args: { query: 'status' }, sessionId: sid }))
    expect(readGuardRes.every((r) => r === undefined)).toBe(true)

    // Sentinel STILL hard-blocks ask_user_question during proactive system turns (hard enforcement intact)
    const askGuardRes = guards.map((g) =>
      g({ name: 'ask_user_question', args: { questions: [] }, sessionId: sid }),
    )
    expect(askGuardRes.some((r) => typeof r === 'string' && /ask_user_question/i.test(r))).toBe(true)
    const askPreRes = await Promise.all(
      preHooks.map((h) =>
        (h as any)(
          { name: 'ask_user_question', args: { questions: [] }, sessionId: sid },
          async () => ({ kind: 'allow' }),
        ),
      ),
    )
    expect(askPreRes.some((r) => r && r.kind === 'deny' && /ask_user_question/i.test(String(r.reason)))).toBe(true)

    // turn/end restores turnOrigin back to 'user'
    ;(harness.ctx as any).emit('session/event', { id: sid }, { type: 'turn/end', turn: 1 })
    expect(svc.resolveOwnership(sid)?.turnOrigin).toBe('user')
  })

  it('Proactive Prompt Constraint: injects ask_user_question prohibition in base prompt (ZH/EN) and dynamically on system wakeup turns only', async () => {
    // 1. Base system prompt includes explicit prohibition in both Chinese and English
    const zhPrompt = buildCompanionSystemPrompt({
      language: 'zh',
      userMemories: [],
      matters: [],
      commitments: [],
      projectMemories: [],
      episodicMemories: [],
    })
    const enPrompt = buildCompanionSystemPrompt({
      language: 'en',
      userMemories: [],
      matters: [],
      commitments: [],
      projectMemories: [],
      episodicMemories: [],
    })
    expect(zhPrompt).toContain('ask_user_question')
    expect(zhPrompt).toMatch(/严禁调用.*ask_user_question/)
    expect(enPrompt).toContain('ask_user_question')
    expect(enPrompt).toMatch(/never call.*ask_user_question/i)

    // 2. Live CompanionRuntime systemPrompt.section dynamically appends PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT
    //    strictly when turnOrigin === 'system' and omits it on normal user turns
    const temp = await createTempDshHome('dsh-audit-proactive-prompt-')
    cleanups.push(temp.cleanup)

    const storage = createSharedPersistentStorage()
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', createDefaultCompanionMeta({ onboarded: true }))
    const ctx = new Context()
    let promptGetter: (() => string) | null = null
    const handles = new Map<string, any>()
    ctx.provide('storageDomain', storage.service)
    ctx.provide('homePaths', { resolveDshHome: () => temp.dshHome })
    ctx.provide('agents', {
      async create(createOpts: any) {
        const sid = createOpts.sessionId
        const agentCtx = new Context()
        agentCtx.provide('systemPrompt', {
          section(opts: { text: string | (() => string) }) {
            promptGetter = typeof opts.text === 'function' ? opts.text : () => opts.text as string
            return () => {}
          },
        })
        const agent = {
          id: sid,
          session: { id: sid, header: { sandbox: 'workspace-write', approval: 'ask' } },
          ctx: agentCtx,
          status: 'idle',
          async inject() {},
          async followup() {},
          async cancel() {},
        }
        if (createOpts.setup) await createOpts.setup(agentCtx, agent)
        const handle = { agent, async dispose() { handles.delete(sid) } }
        handles.set(sid, handle)
        return handle
      },
      async resume(resumeOpts: any) {
        return this.create({ ...resumeOpts, sessionId: resumeOpts.resumeSessionId })
      },
      get(sid: string) {
        return handles.get(sid)?.agent
      },
    })

    const fiber = ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (ctx as any).dafeiyu as DafeiyuService
    const sid = svc.companion.getActiveSegment()!.sessionId
    expect(promptGetter).not.toBeNull()

    // Normal user turn -> omits the system-turn-only addendum
    expect(svc.resolveOwnership(sid)?.turnOrigin).toBe('user')
    expect(promptGetter!()).not.toContain(PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT)

    // Proactive system wakeup -> appends PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT dynamically
    await svc.companion.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'Test proactive alert',
      text: 'Checking alert',
    })
    expect(svc.resolveOwnership(sid)?.turnOrigin).toBe('system')
    const sysPromptText = promptGetter!()
    expect(sysPromptText).toContain(PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT)
    expect(sysPromptText).toContain('NEVER call `ask_user_question`')

    // After turn/end -> restored to user turn, addendum removed automatically
    ;(ctx as any).emit('session/event', { id: sid }, { type: 'turn/end', turn: 1 })
    expect(svc.resolveOwnership(sid)?.turnOrigin).toBe('user')
    expect(promptGetter!()).not.toContain(PROACTIVE_SYSTEM_TURN_PROMPT_CONSTRAINT)
  })

  // ============================================================================
  // P0 #4: Rapid Lease Oscillation (Owner -> Passive -> Owner -> Passive)
  // ============================================================================
  it('P0 #4: stops/restarts companion heartbeat & catchup cleanly on rapid lease oscillation and halts mid-flight ticks', async () => {
    const temp = await createTempDshHome('dsh-audit-p0-lease-')
    cleanups.push(temp.cleanup)

    const storage = createSharedPersistentStorage()
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', createDefaultCompanionMeta({ onboarded: true }))
    const harness = createBootHarness({ dshHome: temp.dshHome, storage })

    const fiber = harness.ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (harness.ctx as any).dafeiyu as DafeiyuService
    harness.setService(svc)

    expect((svc as any).companionHeartbeatTimer).not.toBeNull()
    expect((svc as any).maintenanceTimer).not.toBeNull()

    // Seed a deferred notice and simulate lease demotion mid-drain
    await svc.store.table('deferred_notifications').put('dfn_osc_1', {
      id: 'dfn_osc_1',
      kind: 'companion:proactive',
      title: 'Deferred item',
      summary: 'Queued overnight',
      wakeSteward: true,
      createdAt: new Date().toISOString(),
    })

    // Demote -> timers stop immediately
    vi.spyOn(svc.lease, 'status').mockReturnValue({
      isOwner: false,
      instanceId: 'inst',
      current: { pid: 5555, instanceId: 'other', hostKind: 'desktop', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 },
    })
    ;(svc as any).handleLeaseDemoted()
    expect((svc as any).companionHeartbeatTimer).toBeNull()
    expect((svc as any).maintenanceTimer).toBeNull()

    // Passive tick does zero work and does not flush deferred notifications
    const runCycleSpy = vi.spyOn(svc.proactivity, 'runCycle')
    await svc.tickCompanionProactivity(Date.now() + 120 * 60_000)
    expect(runCycleSpy).not.toHaveBeenCalled()
    expect(svc.store.table('deferred_notifications').get('dfn_osc_1')?.deliveredAt).toBeUndefined()

    // Re-acquire -> restarts timers cleanly without duplicates
    vi.spyOn(svc.lease, 'status').mockReturnValue({
      isOwner: true,
      instanceId: 'inst',
      current: { pid: process.pid, instanceId: 'inst', hostKind: 'desktop', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 },
    })
    await svc.onLeaseAcquired()
    const timerAfterReacquire = (svc as any).companionHeartbeatTimer
    expect(timerAfterReacquire).not.toBeNull()

    // Second rapid demotion stops cleanly again
    vi.spyOn(svc.lease, 'status').mockReturnValue({
      isOwner: false,
      instanceId: 'inst',
      current: { pid: 6666, instanceId: 'other2', hostKind: 'desktop', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 },
    })
    ;(svc as any).handleLeaseDemoted()
    expect((svc as any).companionHeartbeatTimer).toBeNull()
  })

  // ============================================================================
  // P1 #5: Full isInQuietHours & Daily Time Scheduling Edge-Case Matrix
  // ============================================================================
  it('P1 #5: evaluates isInQuietHours and daily fixed-time scheduling across daytime, overnight, boundaries, invalid inputs, and DST', () => {
    // Daytime window 12:00-13:00 in Asia/Shanghai (UTC+8)
    const daytime = { start: '12:00', end: '13:00' }
    expect(isInQuietHours(daytime, 'Asia/Shanghai', Date.parse('2026-12-20T03:59:00Z'))).toBe(false) // 11:59
    expect(isInQuietHours(daytime, 'Asia/Shanghai', Date.parse('2026-12-20T04:00:00Z'))).toBe(true) // 12:00 inclusive
    expect(isInQuietHours(daytime, 'Asia/Shanghai', Date.parse('2026-12-20T04:59:00Z'))).toBe(true) // 12:59
    expect(isInQuietHours(daytime, 'Asia/Shanghai', Date.parse('2026-12-20T05:00:00Z'))).toBe(false) // 13:00 exclusive

    // Overnight window 23:00-08:00 in Asia/Shanghai (UTC+8)
    const overnight = { start: '23:00', end: '08:00' }
    expect(isInQuietHours(overnight, 'Asia/Shanghai', Date.parse('2026-12-20T14:59:00Z'))).toBe(false) // 22:59
    expect(isInQuietHours(overnight, 'Asia/Shanghai', Date.parse('2026-12-20T15:00:00Z'))).toBe(true) // 23:00 inclusive
    expect(isInQuietHours(overnight, 'Asia/Shanghai', Date.parse('2026-12-20T16:00:00Z'))).toBe(true) // 00:00 midnight
    expect(isInQuietHours(overnight, 'Asia/Shanghai', Date.parse('2026-12-20T23:59:00Z'))).toBe(true) // 07:59
    expect(isInQuietHours(overnight, 'Asia/Shanghai', Date.parse('2026-12-21T00:00:00Z'))).toBe(false) // 08:00 exclusive

    // Undefined, malformed times, and invalid IANA timezone fallback to UTC
    expect(isInQuietHours(undefined, 'Asia/Shanghai', Date.parse('2026-12-20T15:30:00Z'))).toBe(false)
    expect(isInQuietHours({ start: '25:00', end: '08:00' }, 'UTC', Date.parse('2026-12-20T01:00:00Z'))).toBe(false)
    expect(isInQuietHours({ start: '12:60', end: '13:00' }, 'UTC', Date.parse('2026-12-20T12:30:00Z'))).toBe(false)
    expect(isInQuietHours({ start: 'bad', end: '08:00' }, 'UTC', Date.parse('2026-12-20T01:00:00Z'))).toBe(false)
    expect(isInQuietHours({ start: '01:00', end: '02:00' }, 'Mars/Olympus', Date.parse('2026-12-20T01:30:00Z'))).toBe(true)

    // DST in America/New_York: 2026-03-08 springs forward (EST UTC-5 -> EDT UTC-4 at 02:00 -> 03:00)
    // 2026-03-08T07:30:00Z = 03:30 EDT -> inside 03:00-04:00, outside 01:00-02:30
    expect(isInQuietHours({ start: '03:00', end: '04:00' }, 'America/New_York', Date.parse('2026-03-08T07:30:00Z'))).toBe(true)
    // 2026-11-01 falls back (EDT UTC-4 -> EST UTC-5): 2026-11-01T06:30:00Z = 01:30 EST
    expect(isInQuietHours({ start: '01:00', end: '02:00' }, 'America/New_York', Date.parse('2026-11-01T06:30:00Z'))).toBe(true)

    // Daily time utilities
    expect(normalizeDailyTime('9:05')).toBe('09:05')
    expect(normalizeDailyTime('22:00')).toBe('22:00')
    expect(normalizeDailyTime('24:00')).toBeNull()
    expect(parseDailyTimeFromCron('0 22 * * *')).toBe('22:00')
    expect(parseDailyTimeFromCron('30 9 * * *')).toBe('09:30')
    expect(parseDailyTimeFromCron('0 22 * * 1-5')).toBeNull()

    // isDailyTimeDueToday & computeNextDailyOccurrenceMs
    const shanghai2159 = Date.parse('2026-12-29T13:59:00Z') // 21:59 Asia/Shanghai
    const shanghai2200 = Date.parse('2026-12-29T14:00:00Z') // 22:00 Asia/Shanghai
    expect(isDailyTimeDueToday('22:00', 'Asia/Shanghai', shanghai2159)).toEqual({
      due: false,
      todayDate: '2026-12-29',
    })
    expect(isDailyTimeDueToday('22:00', 'Asia/Shanghai', shanghai2200)).toEqual({
      due: true,
      todayDate: '2026-12-29',
    })
    expect(isDailyTimeDueToday('22:00', 'Asia/Shanghai', shanghai2200, '2026-12-29')).toEqual({
      due: false,
      todayDate: '2026-12-29',
    })

    expect(computeNextDailyOccurrenceMs('22:00', 'Asia/Shanghai', shanghai2159)).toBe(shanghai2200)
    expect(
      computeNextDailyOccurrenceMs('22:00', 'Asia/Shanghai', shanghai2200, {
        lastTriggeredDate: '2026-12-29',
      }),
    ).toBe(Date.parse('2026-12-30T14:00:00Z'))
  })

  // ============================================================================
  // P1 #6: RecapManager edge cases & user-edit protection
  // ============================================================================
  it('P1 #6: enforces RecapManager ENOENT, canRegenerate, path-traversal rejection, and userEdited overwrite protection', async () => {
    const temp = await createTempDshHome('dsh-audit-p1-recap-')
    cleanups.push(temp.cleanup)

    const paths = new DafeiyuPaths(temp.dshHome)
    await paths.ensureLayout()
    const fixedNow = Date.parse('2026-12-29T12:00:00Z') // 2026-12-29 Asia/Shanghai
    const store = new DafeiyuStore(createInMemoryDomain(), paths)
    await store.updateSettings({ timezone: 'Asia/Shanghai' })
    const pool = new ActivityPool(store)
    const recaps = new RecapManager({ store, pool, now: () => fixedNow })

    // Missing historical date with no activity log -> canRegenerate: false
    const missingOld = await recaps.read('2020-01-01')
    expect(missingOld).toEqual({ recap: null, markdown: '', canRegenerate: false })

    // Today with missing file -> canRegenerate: true
    const missingToday = await recaps.read('2026-12-29')
    expect(missingToday).toEqual({ recap: null, markdown: '', canRegenerate: true })

    // Historical date backed by activity JSONL -> canRegenerate: true
    await fs.writeFile(paths.activityFile('2026-12-20'), '{"id":"a1"}\n', 'utf8')
    expect((await recaps.read('2026-12-20')).canRegenerate).toBe(true)

    // Path traversal & invalid dates rejected
    await expect(recaps.read('../escape')).rejects.toThrow(/Invalid (?:date token|calendar date)/i)
    await expect(recaps.read('2026-13-01')).rejects.toThrow(/Invalid (?:date token|calendar date)/i)
    await expect(recaps.read('..\\secret')).rejects.toThrow(/Invalid (?:date token|calendar date)/i)

    // User-edited recap is protected against automatic daily-recap overwrite
    await recaps.writeGenerated({
      date: '2026-12-29',
      markdown: '# Initial Recap\n- Item A\n',
      sourcesUsed: ['codex'],
      itemCounts: { codex: 1 },
      automatic: true,
    })
    const edited = await recaps.saveEdit('2026-12-29', '# Initial Recap\n- User custom note\n')
    expect(edited.recap.userEdited).toBe(true)
    const autoAttempt = await recaps.writeGenerated({
      date: '2026-12-29',
      markdown: '# Overwrite attempt\n',
      sourcesUsed: ['codex'],
      itemCounts: { codex: 2 },
      automatic: true,
    })
    expect(autoAttempt.skippedConflict).toBe(true)
    expect((await recaps.read('2026-12-29')).markdown).toContain('User custom note')
    await expect(
      recaps.writeGenerated({
        date: '2026-12-29',
        markdown: '# Manual overwrite\n',
        sourcesUsed: ['codex'],
        itemCounts: { codex: 2 },
        automatic: false,
      }),
    ).rejects.toBeInstanceOf(RecapConflictError)
  })

  // ============================================================================
  // Item #2A: Natural-Language Daily Recap Commitment + Once-Per-Day Execution + dueAt Auto-Fulfill
  // ============================================================================
  it('Item #2A: schedules daily 22:00 work recap via natural-language commitment, runs once per day across consented sources only, persists recap markdown, and auto-fulfills one-shot dueAt', async () => {
    const temp = await createTempDshHome('dsh-audit-daily-recap-')
    cleanups.push(temp.cleanup)

    const paths = new DafeiyuPaths(temp.dshHome)
    await paths.ensureLayout()
    const m2Store = new DafeiyuStore(createInMemoryDomain(), paths)
    await m2Store.updateSettings({ timezone: 'Asia/Shanghai', language: 'zh' })
    const pool = new ActivityPool(m2Store)
    const recaps = new RecapManager({ store: m2Store, pool })
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      onboarded: true,
      sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
    }))
    const memory = new MemoryEngine({ m3Store, getLanguage: () => 'zh', getTimezone: () => 'Asia/Shanghai' })
    const sentinel = new Sentinel()

    // 1. Create daily recap commitment via companion tool `dafeiyu_manage_commitment`
    const toolsMap = new Map<string, DshToolDefinition>()
    const fakeAgentCtx = {
      get: (name: string) =>
        name === 'tools'
          ? {
              register: (def: DshToolDefinition) => {
                toolsMap.set(def.name, def)
                return () => toolsMap.delete(def.name)
              },
            }
          : undefined,
    } as any
    const register = createCompanionToolsRegistrar({
      m3Store,
      memory,
      sentinel,
      getSentinelEnv: () => ({ homeDir: temp.dshHome, dshHome: temp.dshHome, platform: process.platform }),
      resolveOwnership: () => ({ role: 'steward', turnOrigin: 'user', accessMode: 'workspace-write', cwd: temp.dshHome }),
      getAllowlistRoots: () => [],
      isLeaseOwner: () => true,
      getLeaseOwnerPid: () => process.pid,
      isActiveCompanionSession: () => true,
      getTimezone: () => 'Asia/Shanghai',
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
      readRecap: (date) => recaps.read(date),
      collectConsentedSources: async () => ({ items: [], bySource: {} }),
    })
    register(fakeAgentCtx, 'cmp_test_1')

    const manageTool = toolsMap.get('dafeiyu_manage_commitment')!
    const createdRes = (await manageTool.execute(
      {
        action: 'create',
        kind: 'daily_recap',
        dailyTime: '22:00',
        statement: '每天晚上十点帮我总结今天的工作',
      },
      { name: 'dafeiyu_manage_commitment' },
    )) as any
    expect(createdRes.commitment.kind).toBe('daily_recap')
    expect(createdRes.commitment.triggerSpec.dailyTime).toBe('22:00')
    expect(createdRes.receiptCard.summary).toContain('每天 22:00')

    // Activity view renders dailyTime='22:00' and nextCheckAt at 22:00 Asia/Shanghai
    const now2155 = Date.parse('2026-12-29T13:55:00Z') // 21:55 Asia/Shanghai
    const viewBefore = buildActivityView(m3Store, {
      timezone: 'Asia/Shanghai',
      nowMs: now2155,
      language: 'zh',
    })
    expect(viewBefore.followUps[0]?.dailyTime).toBe('22:00')
    expect(viewBefore.followUps[0]?.nextCheckAt).toBe('2026-12-29T14:00:00.000Z')

    // Seed activity items for today (including an UNCONSENTED 'agy' item that MUST be excluded!)
    await pool.append(
      [
        {
          id: 'act_codex_1',
          sourceId: 'codex',
          sourceRef: 'codex:s1',
          timestamp: '2026-12-29T06:00:00.000Z',
          title: '完成登录态重构',
          summary: '通过全部 42 个单测',
        },
        {
          id: 'act_agy_secret',
          sourceId: 'agy',
          sourceRef: 'agy:s2',
          timestamp: '2026-12-29T07:00:00.000Z',
          title: '未授权 AGY 机密记录',
          summary: '不应出现在日报中',
        },
      ],
      'Asia/Shanghai',
    )

    let fakeNow = now2155
    const deliveredNotices: Array<{ summary: string; text: string }> = []
    const thinkInputs: string[] = []
    const proactivity = new ProactivityEngine({
      m3Store,
      memory,
      companion: {
        async deliverProactiveNotice(n) {
          deliveredNotices.push({ summary: n.summary, text: n.text })
          return { sessionId: 'cmp_test_1', unreadCount: deliveredNotices.length }
        },
      },
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => ({ homeDir: temp.dshHome, dshHome: temp.dshHome, platform: process.platform }),
      collectConsentedSources: async () => ({ items: [], bySource: {} }),
      readActivityDate: (d) => pool.readDate(d),
      writeDailyRecap: (opts) => recaps.writeGenerated(opts),
      getLanguage: () => 'zh',
      now: () => fakeNow,
      think: async ({ contextText }) => {
        thinkInputs.push(contextText)
        return {
          decision: 'notify',
          urgency: 'high',
          summary: '今日工作回顾（2026-12-29）',
          text: '# 今日工作回顾（2026-12-29）\n\n## 今天完成了什么\n- 完成登录态重构，42 个单测通过\n\n## 明天建议优先\n- 推进灰度验证',
          tokensUsed: 320,
        }
      },
    })

    // Before 22:00 -> silent, no recap yet
    const resBefore = await proactivity.runCycle({
      kind: 'commitment_check',
      commitmentId: createdRes.commitment.id,
    })
    expect(resBefore.outcome).toBe('silent')
    expect(deliveredNotices).toHaveLength(0)

    // At 22:00 Asia/Shanghai -> runs once, excludes unconsented AGY, delivers to chat, writes RecapManager!
    fakeNow = Date.parse('2026-12-29T14:00:00Z')
    const resAt22 = await proactivity.runCycle({
      kind: 'commitment_check',
      commitmentId: createdRes.commitment.id,
    })
    expect(resAt22.outcome).toBe('notified')
    expect(deliveredNotices).toHaveLength(1)
    expect(deliveredNotices[0]!.text).toContain('完成登录态重构')
    expect(thinkInputs[0]).toContain('完成登录态重构')
    expect(thinkInputs[0]).not.toContain('未授权 AGY 机密记录')
    expect(m3Store.table('commitments').get(createdRes.commitment.id)?.triggerSpec.lastTriggeredDate).toBe(
      '2026-12-29',
    )

    // `dafeiyu_read_recap` now reads the newly generated recap!
    const readRecapTool = toolsMap.get('dafeiyu_read_recap')!
    const recapRead = (await readRecapTool.execute(
      { date: '2026-12-29' },
      { name: 'dafeiyu_read_recap' },
    )) as any
    expect(recapRead.markdown).toContain('完成登录态重构')

    // At 22:05 same day -> does NOT repeat!
    fakeNow = Date.parse('2026-12-29T14:05:00Z')
    const resAt2205 = await proactivity.runCycle({
      kind: 'commitment_check',
      commitmentId: createdRes.commitment.id,
    })
    expect(resAt2205.outcome).toBe('silent')
    expect(deliveredNotices).toHaveLength(1)

    // Next evening 22:00 (2026-12-30) -> fires again cleanly
    await pool.append(
      [
        {
          id: 'act_codex_next',
          sourceId: 'codex',
          sourceRef: 'codex:s3',
          timestamp: '2026-12-30T08:00:00.000Z',
          title: '完成灰度验证',
          summary: '线上稳定',
        },
      ],
      'Asia/Shanghai',
    )
    fakeNow = Date.parse('2026-12-30T14:00:00Z')
    const resNextDay = await proactivity.runCycle({
      kind: 'commitment_check',
      commitmentId: createdRes.commitment.id,
    })
    expect(resNextDay.outcome).toBe('notified')
    expect(deliveredNotices).toHaveLength(2)

    // One-shot `dueAt` commitment auto-marks `fulfilled` after notifying so it never repeats 24h later
    const oneShot = await memory.upsertCommitment({
      actor: 'user_asked',
      statement: '下午三点提醒我核对发布单',
      kind: 'follow_up_reminder',
      actionPolicy: 'notify_only',
      triggerSpec: {
        conditionSummary: '到点提醒核对发布单',
        dueAt: '2026-12-30T14:00:00.000Z',
      },
    })
    fakeNow = Date.parse('2026-12-30T14:02:00Z')
    const dueRes = await proactivity.runCycle({ kind: 'commitment_check', commitmentId: oneShot.id })
    expect(dueRes.outcome).toBe('notified')
    expect(m3Store.table('commitments').get(oneShot.id)?.state).toBe('fulfilled')
  })

  // ============================================================================
  // Item #2B: Explicit Non-Silent Legacy Watcher & Sink Migration
  // ============================================================================
  it('Item #2B: migrates observe-only daily-recap as paused (never auto-activating), auto daily-recap as active, and surfaces retired sinks without deleting files', async () => {
    const temp = await createTempDshHome('dsh-audit-legacy-watchers-')
    cleanups.push(temp.cleanup)

    // Case 1: User's real daily shape (daily-recap observe 22:00 + dot-companion observe 120m + migratedFromM2At already set)
    {
      const paths = new DafeiyuPaths(path.join(temp.dshHome, 'case-observe'))
      await paths.ensureLayout()
      await fs.mkdir(paths.watcherDir('daily-recap'), { recursive: true })
      await fs.mkdir(paths.watcherDir('dot-companion'), { recursive: true })
      const dailyJsonPath = paths.watcherConfigFile('daily-recap')
      await fs.writeFile(
        dailyJsonPath,
        JSON.stringify({
          id: 'daily-recap',
          name: 'Daily Recap',
          templateId: 'daily-recap',
          mode: 'observe',
          schedule: { kind: 'cron', expression: '0 22 * * *', timezone: 'Asia/Shanghai' },
        }),
        'utf8',
      )
      await fs.writeFile(
        paths.watcherConfigFile('dot-companion'),
        JSON.stringify({
          id: 'dot-companion',
          name: 'Dot Companion',
          templateId: 'dot-companion',
          mode: 'observe',
          schedule: { kind: 'interval', expression: '120m', timezone: 'Asia/Shanghai' },
        }),
        'utf8',
      )

      const m2Store = new DafeiyuStore(createInMemoryDomain(), paths)
      const m3Store = new M3Store(createInMemoryM3Domain())
      // Simulate existing M3 user who already ran M2->M3 migration earlier
      await m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        migratedFromM2At: '2026-12-25T00:00:00.000Z',
        globalBgProactiveEnabled: false,
      }))
      const memoryEngine = new MemoryEngine({ m3Store })

      const res1 = await auditAndMigrateLegacyWatchersAndSinks({
        m2Store,
        m3Store,
        memoryEngine,
        language: 'zh',
      })
      expect(res1.skipped).toBe(false)
      expect(res1.migratedDailyRecapCommitmentId).toBe('cmt_m2_daily_recap')
      expect(res1.migratedDailyRecapState).toBe('paused')
      expect(res1.noticeRecorded).toBe(true)

      const cmt = m3Store.table('commitments').get('cmt_m2_daily_recap')!
      expect(cmt.kind).toBe('daily_recap')
      expect(cmt.state).toBe('paused') // NEVER silently auto-activated!
      expect(cmt.triggerSpec.dailyTime).toBe('22:00')
      expect(m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)
      expect(await fs.readFile(dailyJsonPath, 'utf8')).toContain('"daily-recap"')

      const events = m3Store.table('timeline_events').list()
      expect(events).toHaveLength(1)
      expect(events[0]!.detail).toContain('22:00')
      expect(events[0]!.detail).toContain('暂停')

      // Idempotent on subsequent boot
      const res2 = await auditAndMigrateLegacyWatchersAndSinks({ m2Store, m3Store, memoryEngine, language: 'zh' })
      expect(res2.skipped).toBe(true)
      expect(m3Store.table('timeline_events').list()).toHaveLength(1)
    }

    // Case 2: Legacy auto daily-recap + custom repo watcher + retired webhook & markdown-export sinks
    {
      const paths = new DafeiyuPaths(path.join(temp.dshHome, 'case-auto-sinks'))
      await paths.ensureLayout()
      await fs.mkdir(paths.watcherDir('daily-recap'), { recursive: true })
      await fs.mkdir(paths.watcherDir('my-repo'), { recursive: true })
      await fs.writeFile(
        paths.watcherConfigFile('daily-recap'),
        JSON.stringify({
          id: 'daily-recap',
          name: 'Daily Recap',
          templateId: 'daily-recap',
          mode: 'auto',
          schedule: { kind: 'cron', expression: '30 21 * * *', timezone: 'Asia/Shanghai' },
        }),
        'utf8',
      )
      await fs.writeFile(
        paths.watcherConfigFile('my-repo'),
        JSON.stringify({
          id: 'my-repo',
          name: 'Repo Watcher',
          templateId: 'repo-watcher',
          mode: 'auto',
          schedule: { kind: 'interval', expression: '60m', timezone: 'Asia/Shanghai' },
        }),
        'utf8',
      )

      const m2Store = new DafeiyuStore(createInMemoryDomain(), paths)
      await m2Store.table('sink_connections').put('sink_wh_1', {
        id: 'sink_wh_1',
        sinkId: 'webhook',
        label: 'Team Hook',
        config: { url: 'https://example.invalid/hook' },
        enabled: true,
      })
      await m2Store.table('sink_connections').put('sink_md_1', {
        id: 'sink_md_1',
        sinkId: 'markdown-export',
        label: 'Obsidian Export',
        config: { outputDir: '/tmp/notes' },
        enabled: true,
      })

      const m3Store = new M3Store(createInMemoryM3Domain())
      const memoryEngine = new MemoryEngine({ m3Store })
      const res = await auditAndMigrateLegacyWatchersAndSinks({
        m2Store,
        m3Store,
        memoryEngine,
        language: 'zh',
      })
      expect(res.migratedDailyRecapState).toBe('active')
      const cmt = m3Store.table('commitments').get('cmt_m2_daily_recap')!
      expect(cmt.state).toBe('active')
      expect(cmt.triggerSpec.dailyTime).toBe('21:30')

      const evt = m3Store.table('timeline_events').list()[0]!
      expect(evt.detail).toContain('21:30')
      expect(evt.detail).toContain('Repo Watcher')
      expect(evt.detail).toContain('Team Hook (webhook)')
      expect(evt.detail).toContain('Obsidian Export (markdown-export)')
      // Legacy sink records untouched in dafeiyu_v1
      expect(m2Store.table('sink_connections').list()).toHaveLength(2)
    }
  })
})
