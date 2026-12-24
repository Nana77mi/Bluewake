import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS } from '../src/shared/constants.js'
import type {
  ExecutorAdapter,
  ExecutorRunHandle,
  ExecutorRunRequest,
  ExecutorRunResult,
} from '../src/shared/schemas.js'
import { createDafeiyuRegistries } from '../src/host/registry.js'
import { Sentinel, type SessionOwnership } from '../src/host/sentinel.js'
import { TaskManager, type TaskManagerEvent } from '../src/host/tasks.js'
import { createTestStore, type TestStoreContext } from './setup.js'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface FakeRunController {
  req: ExecutorRunRequest
  sessionId: string
  deferred: ReturnType<typeof createDeferred<ExecutorRunResult>>
}

function createControlledExecutor(id = 'dsh') {
  const active = new Map<string, FakeRunController>()
  const startedOrder: string[] = []
  const cancelledIds: string[] = []
  const prunedRefs: string[] = []

  const executor: ExecutorAdapter = {
    id,
    label: id.toUpperCase(),
    supportsResume: true,
    probe: async () => ({ available: true }),
    start: async (req: ExecutorRunRequest): Promise<ExecutorRunHandle> => {
      const deferred = createDeferred<ExecutorRunResult>()
      const sessionId = `sess_${req.runId}`
      startedOrder.push(req.runId)
      active.set(req.runId, { req, sessionId, deferred })
      req.signal.addEventListener(
        'abort',
        () => {
          deferred.reject(new Error('Aborted'))
        },
        { once: true },
      )
      return {
        runId: req.runId,
        externalRef: sessionId,
        result: deferred.promise,
      }
    },
    cancel: async (runId: string) => {
      cancelledIds.push(runId)
      const entry = active.get(runId)
      if (entry) {
        entry.deferred.reject(new Error('Cancelled'))
      }
    },
    pruneSession: async (externalRef: string) => {
      prunedRefs.push(externalRef)
    },
  }

  return {
    executor,
    active,
    startedOrder,
    cancelledIds,
    prunedRefs,
    resolveRun(runId: string, result: Partial<ExecutorRunResult> & { text: string }) {
      const entry = active.get(runId)
      if (!entry) throw new Error(`No active run ${runId}`)
      entry.deferred.resolve({
        outcome: result.outcome ?? 'succeeded',
        text: result.text,
        questionText: result.questionText,
        usage: result.usage ?? null,
        externalRef: result.externalRef ?? entry.sessionId,
      })
    },
    rejectRun(runId: string, err: Error) {
      const entry = active.get(runId)
      if (!entry) throw new Error(`No active run ${runId}`)
      entry.deferred.reject(err)
    },
  }
}

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

describe('TaskManager', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    vi.useRealTimers()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function setupManager(opts?: {
    allowlistRoots?: string[]
    now?: () => number
    taskMaxWallMs?: number
    onEvent?: (evt: TaskManagerEvent) => void
    ownershipMap?: Map<string, SessionOwnership>
  }) {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    await fs.mkdir(allowedRoot, { recursive: true })
    await ctx.store.updateSettings({
      allowlistRoots: opts?.allowlistRoots ?? [allowedRoot],
    })

    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    const codexCtrl = createControlledExecutor('codex')
    registries.executors.register(dshCtrl.executor)
    registries.executors.register(codexCtrl.executor)

    const sentinel = new Sentinel()
    const events: TaskManagerEvent[] = []
    const ownershipMap = opts?.ownershipMap ?? new Map<string, SessionOwnership>()

    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel,
      now: opts?.now,
      taskMaxWallMs: opts?.taskMaxWallMs,
      ownershipRegistry: {
        register: (sessionId, ownership) => ownershipMap.set(sessionId, ownership),
        unregister: (sessionId) => ownershipMap.delete(sessionId),
      },
      onEvent: (evt) => {
        events.push(evt)
        opts?.onEvent?.(evt)
      },
    })
    cleanups.push(() => manager.dispose())

    return { ctx, allowedRoot, registries, sentinel, manager, dshCtrl, codexCtrl, events, ownershipMap }
  }

  it('enforces global 3+1 priority queue (3 bg + 1 user-reserved, 2nd user queues ahead of pending system)', async () => {
    const { manager, allowedRoot, dshCtrl } = await setupManager()

    const s1 = await manager.dispatchTask({
      title: 'Sys 1',
      prompt: 's1',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s2 = await manager.dispatchTask({
      title: 'Sys 2',
      prompt: 's2',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s3 = await manager.dispatchTask({
      title: 'Sys 3',
      prompt: 's3',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s4 = await manager.dispatchTask({
      title: 'Sys 4',
      prompt: 's4',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })

    expect(s1.status).toBe('running')
    expect(s2.status).toBe('running')
    expect(s3.status).toBe('running')
    expect(s4.status).toBe('queued')
    expect(manager.listRuns(s4.card.id)[0]?.status).toBe('queued')

    // 1st user run takes the 4th reserved slot immediately
    const u1 = await manager.dispatchTask({
      title: 'User 1',
      prompt: 'u1',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(u1.status).toBe('running')

    // 2nd user run queues ahead of pending s4
    const u2 = await manager.dispatchTask({
      title: 'User 2',
      prompt: 'u2',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(u2.status).toBe('queued')

    // Finish s1 -> u2 must start before s4
    dshCtrl.resolveRun(s1.run!.id, { text: 's1 done' })
    await flushAsync()

    expect(manager.listRuns(u2.card.id)[0]?.status).toBe('running')
    expect(manager.listRuns(s4.card.id)[0]?.status).toBe('queued')

    // Finish u2 -> s4 now starts in freed bg slot
    dshCtrl.resolveRun(u2.run!.id, { text: 'u2 done' })
    await flushAsync()

    expect(manager.listRuns(s4.card.id)[0]?.status).toBe('running')
  })

  it('enforces single-active-run invariant, system readonly gate, and agy M1 rejection', async () => {
    const { manager, allowedRoot } = await setupManager()

    const first = await manager.dispatchTask({
      title: 'Single run card',
      prompt: 'do work',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(first.status).toBe('running')

    const second = await manager.dispatchTask({
      taskCardId: first.card.id,
      prompt: 'duplicate dispatch',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(second.status).toBe('rejected')

    // System turn cannot dispatch workspace-write even under danger-full-access
    const sysWrite = await manager.dispatchTask({
      title: 'System write attempt',
      prompt: 'write files',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'workspace-write',
      origin: 'system',
      accessMode: 'danger-full-access',
    })
    expect(sysWrite.status).toBe('rejected')

    // agy placeholder rejects by default in M1
    const agyRes = await manager.dispatchTask({
      title: 'Agy attempt',
      prompt: 'run agy',
      engine: 'agy',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(agyRes.status).toBe('rejected')
  })

  it('handles needs_input -> waiting_human -> slot release -> answerQuestion and guards ended cards', async () => {
    const { manager, allowedRoot, dshCtrl } = await setupManager()

    const r1 = await manager.dispatchTask({
      title: 'Interactive task',
      prompt: 'Initial prompt',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s2 = await manager.dispatchTask({
      title: 'Bg 2',
      prompt: 'p2',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s3 = await manager.dispatchTask({
      title: 'Bg 3',
      prompt: 'p3',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    const s4 = await manager.dispatchTask({
      title: 'Bg 4 queued',
      prompt: 'p4',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    expect(s2.status).toBe('running')
    expect(s3.status).toBe('running')
    expect(s4.status).toBe('queued')

    // r1 emits needs_input -> moves to waiting_human, opens question attention, frees bg slot for s4
    dshCtrl.resolveRun(r1.run!.id, {
      outcome: 'needs_input',
      questionText: 'Use PostgreSQL or SQLite?',
      text: 'Question asked',
    })
    await flushAsync()

    const updatedCard = manager.getCard(r1.card.id)!
    expect(updatedCard.status).toBe('waiting_human')
    expect(updatedCard.pendingQuestion?.question).toBe('Use PostgreSQL or SQLite?')
    expect(manager.listRuns(s4.card.id)[0]?.status).toBe('running')

    const openAtts = manager.listAttention('open')
    const qAtt = openAtts.find((a) => a.kind === 'question' && a.relatedId === r1.card.id)
    expect(qAtt).toBeDefined()

    // Answer question -> resolves attention and queues a new TaskRun with answer appended
    const resumedRun = await manager.answerQuestion(r1.card.id, 'Use SQLite')
    expect(resumedRun.id).not.toBe(r1.run!.id)
    expect(resumedRun.prompt).toContain('Initial prompt')
    expect(resumedRun.prompt).toContain('Use SQLite')
    expect(manager.listAttention('open').find((a) => a.id === qAtt!.id)).toBeUndefined()

    // Answering again when no longer waiting_human must fail
    await expect(manager.answerQuestion(r1.card.id, 'Duplicate')).rejects.toThrow()
  })

  it('deduplicates candidates and records dismissed sourceRefs', async () => {
    const { manager } = await setupManager()

    const c1 = await manager.createCard({
      title: 'Follow up PR #42',
      description: 'Review PR #42',
      origin: 'watcher',
      sourceRef: 'github:pr:42',
      isCandidate: true,
    })
    expect(c1.deduplicated).toBe(false)
    expect(c1.card?.status).toBe('candidate')

    const c2 = await manager.createCard({
      title: 'Duplicate PR #42',
      description: 'Duplicate',
      origin: 'watcher',
      sourceRef: 'github:pr:42',
      isCandidate: true,
    })
    expect(c2.deduplicated).toBe(true)
    expect(c2.card?.id).toBe(c1.card?.id)

    await manager.dismissCandidate(c1.card!.id)
    expect(manager.getCard(c1.card!.id)?.status).toBe('cancelled')

    const c3 = await manager.createCard({
      title: 'Re-proposed PR #42',
      description: 'Should be suppressed',
      origin: 'watcher',
      sourceRef: 'github:pr:42',
      isCandidate: true,
    })
    expect(c3).toEqual({ card: null, deduplicated: true })

    // Legal vs illegal updateCard state transitions
    const todoCreated = await manager.createCard({
      title: 'Candidate to accept',
      origin: 'watcher',
      sourceRef: 'github:pr:43',
      isCandidate: true,
    })
    await expect(
      manager.updateCard(todoCreated.card!.id, { status: 'done' }),
    ).rejects.toThrow()

    const accepted = await manager.acceptCandidate(todoCreated.card!.id)
    expect(accepted.status).toBe('todo')
    expect(accepted.isCandidate).toBe(false)
  })

  it('triggers followUpAt up to 3 times with 1h -> 2h -> 4h backoff and guards duplicate same-nowMs ticks', async () => {
    let nowMs = Date.parse('2026-12-01T10:00:00.000Z')
    const { manager, events } = await setupManager({ now: () => nowMs })

    const created = await manager.createCard({
      title: 'Waiting watch card',
      origin: 'manual',
      isCandidate: false,
    })
    await manager.updateCard(created.card!.id, { status: 'waiting_watch' })

    const t0 = Date.parse('2026-12-01T11:00:00.000Z')
    await manager.scheduleFollowUp(created.card!.id, new Date(t0).toISOString())

    // Before due -> nothing
    expect(await manager.tickFollowUps(t0 - 1)).toHaveLength(0)

    // Tick 1 at t0 -> count=1, next followUpAt = t0 + 1h
    const f1 = await manager.tickFollowUps(t0)
    expect(f1).toHaveLength(1)
    expect(f1[0]!.followUpCount).toBe(1)
    expect(Date.parse(f1[0]!.followUpAt!)).toBe(t0 + 1 * DEFAULTS.followUpBaseDelayMs)

    // Duplicate tick at same nowMs must NOT double-increment
    expect(await manager.tickFollowUps(t0)).toHaveLength(0)
    expect(manager.getCard(created.card!.id)?.followUpCount).toBe(1)

    // Tick 2 at t0 + 1h -> count=2, next followUpAt = t1 + 2h
    const t1 = t0 + 1 * DEFAULTS.followUpBaseDelayMs
    const f2 = await manager.tickFollowUps(t1)
    expect(f2).toHaveLength(1)
    expect(f2[0]!.followUpCount).toBe(2)
    expect(Date.parse(f2[0]!.followUpAt!)).toBe(t1 + 2 * DEFAULTS.followUpBaseDelayMs)

    // Tick 3 at t1 + 2h -> count=3, clears followUpAt after 3rd
    const t2 = t1 + 2 * DEFAULTS.followUpBaseDelayMs
    const f3 = await manager.tickFollowUps(t2)
    expect(f3).toHaveLength(1)
    expect(f3[0]!.followUpCount).toBe(3)
    expect(f3[0]!.followUpAt).toBeUndefined()

    // 4th tick even +4h later -> stops
    const t3 = t2 + 4 * DEFAULTS.followUpBaseDelayMs
    expect(await manager.tickFollowUps(t3)).toHaveLength(0)
    expect(events.filter((e) => e.kind === 'followup.due')).toHaveLength(3)
  })

  it('reconciles crashed runs idempotently on owner start', async () => {
    const { ctx, manager, allowedRoot } = await setupManager()

    const cReadonly = await manager.createCard({
      title: 'Readonly running',
      origin: 'steward_split',
      isCandidate: false,
    })
    await manager.updateCard(cReadonly.card!.id, { status: 'running' })
    await ctx.store.table('task_runs').put('run_ro_crash', {
      id: 'run_ro_crash',
      taskCardId: cReadonly.card!.id,
      engine: 'dsh',
      prompt: 'ro',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      status: 'running',
      startedAt: new Date().toISOString(),
    })

    const cWrite = await manager.createCard({
      title: 'Write running',
      origin: 'manual',
      isCandidate: false,
    })
    await manager.updateCard(cWrite.card!.id, { status: 'running' })
    await ctx.store.table('task_runs').put('run_rw_crash', {
      id: 'run_rw_crash',
      taskCardId: cWrite.card!.id,
      engine: 'dsh',
      prompt: 'rw',
      cwd: allowedRoot,
      permissionTier: 'workspace-write',
      origin: 'user',
      status: 'running',
      startedAt: new Date().toISOString(),
    })

    const cCodex = await manager.createCard({
      title: 'Codex queued',
      origin: 'manual',
      isCandidate: false,
    })
    await ctx.store.table('task_runs').put('run_codex_crash', {
      id: 'run_codex_crash',
      taskCardId: cCodex.card!.id,
      engine: 'codex',
      prompt: 'codex',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      status: 'queued',
    })

    const res1 = await manager.reconcileOnOwnerStart()
    expect(res1).toEqual({ requeued: 1, interrupted: 2 })

    expect(ctx.store.table('task_runs').get('run_ro_crash')?.status).toBe('queued')
    expect(ctx.store.table('task_runs').get('run_rw_crash')?.status).toBe('interrupted')
    expect(ctx.store.table('task_runs').get('run_codex_crash')?.status).toBe('interrupted')
    expect(manager.getCard(cWrite.card!.id)?.status).toBe('blocked')
    expect(manager.getCard(cCodex.card!.id)?.status).toBe('blocked')

    const recoveryAtts = manager.listAttention('open').filter((a) => a.kind === 'recovery_needed')
    expect(recoveryAtts).toHaveLength(2)

    // Idempotent second call
    const res2 = await manager.reconcileOnOwnerStart()
    expect(res2).toEqual({ requeued: 0, interrupted: 0 })
    expect(manager.listAttention('open').filter((a) => a.kind === 'recovery_needed')).toHaveLength(2)
  })

  it('prunes old DSH sessions after 30 days while keeping runs/<id>.md intact', async () => {
    const nowMs = Date.parse('2026-12-31T00:00:00.000Z')
    const { ctx, manager, allowedRoot, dshCtrl } = await setupManager({ now: () => nowMs })

    const card = (await manager.createCard({ title: 'Old task', origin: 'manual', isCandidate: false })).card!
    const oldRunId = 'run_old_35d'
    const newRunId = 'run_new_5d'

    const oldFile = await ctx.store.writeRunOutput(oldRunId, 'Full old output preserved')
    const newFile = await ctx.store.writeRunOutput(newRunId, 'Recent output')

    await ctx.store.table('task_runs').put(oldRunId, {
      id: oldRunId,
      taskCardId: card.id,
      engine: 'dsh',
      prompt: 'old',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      status: 'succeeded',
      externalRef: 'sess_old_35d',
      resultFile: oldFile,
      endedAt: new Date(nowMs - 35 * 86_400_000).toISOString(),
    })

    await ctx.store.table('task_runs').put(newRunId, {
      id: newRunId,
      taskCardId: card.id,
      engine: 'dsh',
      prompt: 'new',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      status: 'succeeded',
      externalRef: 'sess_new_5d',
      resultFile: newFile,
      endedAt: new Date(nowMs - 5 * 86_400_000).toISOString(),
    })

    const prunedCount = await manager.pruneOldTaskSessions(nowMs)
    expect(prunedCount).toBe(1)
    expect(dshCtrl.prunedRefs).toEqual(['sess_old_35d'])
    expect(ctx.store.table('task_runs').get(oldRunId)?.sessionPruned).toBe(true)
    expect(ctx.store.table('task_runs').get(newRunId)?.sessionPruned).toBeUndefined()

    // Output file remains intact on disk
    expect(await fs.readFile(oldFile, 'utf8')).toBe('Full old output preserved')
  })

  it('handles cwd_allowlist, approval attention forwarding, duplicate resolution guard, output normalization, timeout, and ownership cleanup', async () => {
    const ownershipMap = new Map<string, SessionOwnership>()
    const { ctx, manager, allowedRoot, sentinel, dshCtrl, events } = await setupManager({
      taskMaxWallMs: 50,
      ownershipMap,
    })
    const outsideDir = path.join(ctx.dshHome, 'outside-project')
    await fs.mkdir(outsideDir, { recursive: true })

    // Outside allowlist -> awaiting_allowlist
    const blockedRes = await manager.dispatchTask({
      title: 'Outside cwd',
      prompt: 'scan outside',
      engine: 'dsh',
      cwd: outsideDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(blockedRes.status).toBe('awaiting_allowlist')
    expect(blockedRes.attention?.kind).toBe('cwd_allowlist')
    expect(blockedRes.card.status).toBe('blocked')

    // allow_once dispatches without adding to allowlistRoots
    await manager.resolveAttention(blockedRes.attention!.id, { decision: 'allow_once' })
    expect(ctx.store.getSettings().allowlistRoots).not.toContain(outsideDir)
    const run1 = manager.listRuns(blockedRes.card.id)[0]!
    expect(run1.status).toBe('running')
    expect(ownershipMap.get(run1.externalRef!)).toMatchObject({
      role: 'worker',
      taskCardId: blockedRes.card.id,
      taskRunId: run1.id,
    })

    // Duplicate resolution throws
    await expect(
      manager.resolveAttention(blockedRes.attention!.id, { decision: 'deny' }),
    ).rejects.toThrow()

    // Complete run with long multiline output -> normalized <= 400 chars, full text in runs/<id>.md
    const longText = 'Hello\n\n  world   '.repeat(50)
    dshCtrl.resolveRun(run1.id, { text: longText })
    await flushAsync()

    const finishedRun = manager.listRuns(blockedRes.card.id)[0]!
    expect(finishedRun.status).toBe('succeeded')
    expect(finishedRun.resultSummary!.length).toBeLessThanOrEqual(400)
    expect(finishedRun.resultSummary).not.toContain('\n')
    expect(await fs.readFile(finishedRun.resultFile!, 'utf8')).toBe(longText)
    expect(ownershipMap.has(run1.externalRef!)).toBe(false)

    // allow_and_add persists cwd into settings.allowlistRoots
    const secondOutside = path.join(ctx.dshHome, 'outside-two')
    await fs.mkdir(secondOutside, { recursive: true })
    const blocked2 = await manager.dispatchTask({
      title: 'Outside 2',
      prompt: 'timeout test',
      engine: 'dsh',
      cwd: secondOutside,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    await manager.resolveAttention(blocked2.attention!.id, { decision: 'allow_and_add' })
    expect(ctx.store.getSettings().allowlistRoots).toContain(secondOutside)

    // Wait for 50ms wall-clock timeout
    await new Promise((r) => setTimeout(r, 90))
    const timedOutRun = manager.listRuns(blocked2.card.id)[0]!
    expect(timedOutRun.status).toBe('timed_out')
    expect(dshCtrl.cancelledIds).toContain(timedOutRun.id)
    expect(events.some((e) => e.kind === 'task.failed' && e.run?.id === timedOutRun.id)).toBe(true)

    // Approval attention forwards to sentinel.resolvePendingApproval
    const approvalPromise = sentinel.createPendingApproval('appr_1', 10_000)
    await ctx.store.table('attention_items').put('att_appr_1', {
      id: 'att_appr_1',
      kind: 'approval',
      title: 'Approve command',
      summary: 'git commit',
      relatedId: 'appr_1',
      payload: { approvalId: 'appr_1' },
      status: 'open',
      createdAt: new Date().toISOString(),
    })
    await manager.resolveAttention('att_appr_1', { decision: 'allow_once' })
    expect(await approvalPromise).toBe('allowed-once')

    // cancelCard cancels running run and releases slot
    const cCancel = await manager.dispatchTask({
      title: 'Cancel me',
      prompt: 'long work',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    const cancelledCard = await manager.cancelCard(cCancel.card.id)
    expect(cancelledCard.status).toBe('cancelled')
    expect(manager.listRuns(cCancel.card.id)[0]?.status).toBe('cancelled')
  })

  it('enforces 3+1 and single-active-run under concurrent Promise.all dispatches, releases slots on failure/cancel, and delegates question resolveAttention', async () => {
    const ownershipMap = new Map<string, SessionOwnership>()
    const { manager, allowedRoot, dshCtrl } = await setupManager({ ownershipMap })

    // 4 concurrent system dispatches via Promise.all -> exactly 3 running, 1 queued
    const batch = await Promise.all([
      manager.dispatchTask({
        title: 'Concurrent S1',
        prompt: 'p1',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      }),
      manager.dispatchTask({
        title: 'Concurrent S2',
        prompt: 'p2',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      }),
      manager.dispatchTask({
        title: 'Concurrent S3',
        prompt: 'p3',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      }),
      manager.dispatchTask({
        title: 'Concurrent S4',
        prompt: 'p4',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      }),
    ])
    expect(batch.filter((r) => r.status === 'running')).toHaveLength(3)
    expect(batch.filter((r) => r.status === 'queued')).toHaveLength(1)
    const queuedRes = batch.find((r) => r.status === 'queued')!

    // Cancelling the queued card removes it from queue without starting it
    await manager.cancelCard(queuedRes.card.id)
    expect(manager.getCard(queuedRes.card.id)?.status).toBe('cancelled')
    expect(manager.listRuns(queuedRes.card.id)[0]?.status).toBe('cancelled')

    // Concurrent dispatch on the same card -> one succeeds, one rejected
    const sharedCard = (await manager.createCard({ title: 'Shared', origin: 'manual', isCandidate: false })).card!
    const [dA, dB] = await Promise.all([
      manager.dispatchTask({
        taskCardId: sharedCard.id,
        prompt: 'first',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      }),
      manager.dispatchTask({
        taskCardId: sharedCard.id,
        prompt: 'second',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      }),
    ])
    expect([dA.status, dB.status].sort()).toEqual(['rejected', 'running'])

    // Failing a running run frees slot & cleans up ownership
    const runningUser = dA.status === 'running' ? dA : dB
    expect(ownershipMap.has(runningUser.run!.externalRef!)).toBe(true)
    dshCtrl.rejectRun(runningUser.run!.id, new Error('Worker crashed'))
    await flushAsync()

    expect(manager.getCard(sharedCard.id)?.status).toBe('failed')
    expect(manager.listRuns(sharedCard.id)[0]?.status).toBe('failed')
    expect(ownershipMap.has(runningUser.run!.externalRef!)).toBe(false)

    // resolveAttention({ decision: 'answer', answer }) delegates to answerQuestion
    const runningSys = batch.find((r) => r.status === 'running')!
    dshCtrl.resolveRun(runningSys.run!.id, {
      outcome: 'needs_input',
      questionText: 'Pick A or B?',
      text: 'Need choice',
    })
    await flushAsync()

    const qAtt = manager
      .listAttention('open')
      .find((a) => a.kind === 'question' && a.relatedId === runningSys.card.id)!
    expect(qAtt).toBeDefined()

    const resolved = await manager.resolveAttention(qAtt.id, {
      decision: 'answer',
      answer: 'Pick B',
    })
    expect(resolved.status).toBe('resolved')
    expect(manager.listRuns(runningSys.card.id)).toHaveLength(2)
    expect(manager.listRuns(runningSys.card.id)[1]?.prompt).toContain('Pick B')
  })

  it('prevents settlingPromise overwrite race between handleTimeout, handle.result rejection, and concurrent cancelCard', async () => {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    await fs.mkdir(allowedRoot, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [allowedRoot] })

    const registries = createDafeiyuRegistries()
    const sentinel = new Sentinel()
    const events: TaskManagerEvent[] = []

    const cancelGate1 = createDeferred<void>()
    let cancelCalls1 = 0
    const slowTimeoutExecutor: ExecutorAdapter = {
      id: 'dsh',
      label: 'DSH',
      supportsResume: true,
      probe: async () => ({ available: true }),
      start: async (req) => {
        const deferred = createDeferred<ExecutorRunResult>()
        req.signal.addEventListener('abort', () => deferred.reject(new Error('Aborted')), { once: true })
        return { runId: req.runId, externalRef: `sess_${req.runId}`, result: deferred.promise }
      },
      cancel: async () => {
        cancelCalls1 += 1
        await cancelGate1.promise
      },
    }
    registries.executors.register(slowTimeoutExecutor)

    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel,
      taskMaxWallMs: 25,
      onEvent: (evt) => {
        events.push(evt)
      },
    })
    cleanups.push(() => manager.dispose())

    const res1 = await manager.dispatchTask({
      title: 'Timeout vs cancelCard race',
      prompt: 'hang',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(res1.status).toBe('running')

    // Wait until wall-clock timer fires and enters slow executor.cancel (which also rejected handle.result)
    await new Promise((r) => setTimeout(r, 45))
    expect(cancelCalls1).toBe(1)

    // Invoke cancelCard while handleTimeout is still awaiting executor.cancel
    const raceCancelPromise = manager.cancelCard(res1.card.id)
    await flushAsync()

    // Release executor.cancel; handleTimeout must win and cancelCard must NOT overwrite 'failed' to 'cancelled'
    cancelGate1.resolve()
    const afterCancel = await raceCancelPromise
    expect(afterCancel.status).toBe('failed')
    expect(manager.getCard(res1.card.id)?.status).toBe('failed')
    expect(manager.listRuns(res1.card.id)[0]?.status).toBe('timed_out')
    expect(manager.listAttention('open').some((a) => a.kind === 'task_failed' && a.relatedId === res1.card.id)).toBe(
      true,
    )

    // Now verify two concurrent cancelCard calls while executor.cancel is slow
    const cancelGate2 = createDeferred<void>()
    let cancelCalls2 = 0
    slowTimeoutExecutor.cancel = async () => {
      cancelCalls2 += 1
      await cancelGate2.promise
    }
    const res2 = await manager.dispatchTask({
      title: 'Concurrent cancelCard race',
      prompt: 'hang2',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    const c1 = manager.cancelCard(res2.card.id)
    const c2 = manager.cancelCard(res2.card.id)
    await flushAsync()
    expect(cancelCalls2).toBe(1)
    cancelGate2.resolve()
    const [cardA, cardB] = await Promise.all([c1, c2])
    expect(cardA.status).toBe('cancelled')
    expect(cardB.status).toBe('cancelled')
    expect(events.filter((e) => e.kind === 'task.cancelled' && e.card.id === res2.card.id)).toHaveLength(1)
  })

  it('keeps attention and card state intact when re-dispatch is rejected in resolveAttention and answerQuestion', async () => {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    const outsideRoot = path.join(ctx.dshHome, 'outside-rejected')
    await fs.mkdir(allowedRoot, { recursive: true })
    await fs.mkdir(outsideRoot, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [allowedRoot] })

    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    const disposeExecutor = registries.executors.register(dshCtrl.executor)
    const sentinel = new Sentinel()
    const manager = new TaskManager({ store: ctx.store, registries, sentinel })
    cleanups.push(() => manager.dispose())

    // 1. cwd_allowlist + allow_and_add when card transitioned to done or executor becomes missing
    const blocked = await manager.dispatchTask({
      title: 'Blocked allowlist',
      prompt: 'scan outside',
      engine: 'dsh',
      cwd: outsideRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(blocked.status).toBe('awaiting_allowlist')
    const allowlistAttId = blocked.attention!.id

    // Unregister executor before resolving allow_and_add
    disposeExecutor()
    await expect(
      manager.resolveAttention(allowlistAttId, { decision: 'allow_and_add' }),
    ).rejects.toThrow()

    // Attention stays open, card stays blocked, and allowlistRoots was NOT polluted
    expect(ctx.store.table('attention_items').get(allowlistAttId)?.status).toBe('open')
    expect(manager.getCard(blocked.card.id)?.status).toBe('blocked')
    expect(ctx.store.getSettings().allowlistRoots).toEqual([allowedRoot])

    // Re-register executor, test card moved to 'done' before allow_once
    const disposeExecutor2 = registries.executors.register(dshCtrl.executor)
    await manager.updateCard(blocked.card.id, { status: 'done' })
    await expect(
      manager.resolveAttention(allowlistAttId, { decision: 'allow_once' }),
    ).rejects.toThrow()
    expect(ctx.store.table('attention_items').get(allowlistAttId)?.status).toBe('open')
    expect(manager.getCard(blocked.card.id)?.status).toBe('done')

    // 2. answerQuestion when re-dispatch is rejected (missing executor)
    const qRes = await manager.dispatchTask({
      title: 'Question card',
      prompt: 'ask user',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    dshCtrl.resolveRun(qRes.run!.id, {
      outcome: 'needs_input',
      questionText: 'Confirm target?',
      text: 'waiting',
    })
    await flushAsync()

    const qAtt = manager
      .listAttention('open')
      .find((a) => a.kind === 'question' && a.relatedId === qRes.card.id)!
    expect(qAtt).toBeDefined()

    disposeExecutor2()
    await expect(manager.answerQuestion(qRes.card.id, 'Yes target')).rejects.toThrow()

    // Card remains waiting_human with pendingQuestion intact, and question AttentionItem stays open
    const cardAfterReject = manager.getCard(qRes.card.id)!
    expect(cardAfterReject.status).toBe('waiting_human')
    expect(cardAfterReject.pendingQuestion?.question).toBe('Confirm target?')
    expect(ctx.store.table('attention_items').get(qAtt.id)?.status).toBe('open')
  })

  it('does not emit unhandledRejection when cancelPromise rejects and preserves concurrent allowlistRoots updates on allow_and_add', async () => {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    const outsideRoot = path.join(ctx.dshHome, 'outside-concurrent')
    const concurrentRoot = path.join(ctx.dshHome, 'concurrent-added')
    await fs.mkdir(allowedRoot, { recursive: true })
    await fs.mkdir(outsideRoot, { recursive: true })
    await fs.mkdir(concurrentRoot, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [allowedRoot] })

    const registries = createDafeiyuRegistries()
    let startGate: ReturnType<typeof createDeferred<void>> | undefined
    const dshExecutor: ExecutorAdapter = {
      id: 'dsh',
      label: 'DSH',
      supportsResume: true,
      probe: async () => ({ available: true }),
      start: async (req) => {
        if (startGate) {
          await startGate.promise
        }
        const deferred = createDeferred<ExecutorRunResult>()
        req.signal.addEventListener('abort', () => deferred.reject(new Error('Aborted')), { once: true })
        return { runId: req.runId, externalRef: `sess_${req.runId}`, result: deferred.promise }
      },
      cancel: async () => {},
    }
    registries.executors.register(dshExecutor)

    const sentinel = new Sentinel()
    const manager = new TaskManager({ store: ctx.store, registries, sentinel })
    cleanups.push(() => manager.dispose())

    // 1. Rejection inside cancelPromise must not produce an unhandledRejection on entry.settlingPromise
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const r1 = await manager.dispatchTask({
        title: 'Fail cancelCard',
        prompt: 'work',
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      const origTable = ctx.store.table.bind(ctx.store)
      const tableSpy = vi.spyOn(ctx.store, 'table').mockImplementation(((name: string) => {
        const handle = origTable(name as never)
        if (name === 'task_runs') {
          return {
            ...handle,
            update: async () => {
              throw new Error('Simulated cancel store failure')
            },
          }
        }
        return handle
      }) as typeof ctx.store.table)

      await expect(manager.cancelCard(r1.card.id)).rejects.toThrow('Simulated cancel store failure')
      tableSpy.mockRestore()
      await flushAsync()
      expect(unhandled).toHaveLength(0)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }

    // 2. allow_and_add re-reads current settings after dispatch succeeds so concurrent edits are preserved
    const blocked = await manager.dispatchTask({
      title: 'Allowlist concurrent test',
      prompt: 'outside',
      engine: 'dsh',
      cwd: outsideRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(blocked.status).toBe('awaiting_allowlist')

    startGate = createDeferred<void>()
    const resolvePromise = manager.resolveAttention(blocked.attention!.id, {
      decision: 'allow_and_add',
    })
    await flushAsync()

    // While dispatch is in flight, allowlistRoots has NOT been prematurely mutated
    expect(ctx.store.getSettings().allowlistRoots).toEqual([allowedRoot])

    // Concurrent settings update arrives while dispatch is awaiting executor.start()
    await ctx.store.updateSettings({
      allowlistRoots: [...ctx.store.getSettings().allowlistRoots, concurrentRoot],
    })

    startGate.resolve()
    startGate = undefined
    const resolved = await resolvePromise
    expect(resolved.status).toBe('resolved')
    expect(ctx.store.getSettings().allowlistRoots).toEqual([
      allowedRoot,
      concurrentRoot,
      outsideRoot,
    ])

    // 3. Mismatched dispatchReq.cwd inside cwd_allowlist payload is rejected without mutating settings
    const mismatchAttId = 'att_mismatch'
    await ctx.store.table('attention_items').put(mismatchAttId, {
      id: mismatchAttId,
      kind: 'cwd_allowlist',
      title: 'Mismatched payload',
      summary: 'mismatch',
      relatedId: blocked.card.id,
      payload: {
        cwd: path.join(ctx.dshHome, 'other-dir'),
        dispatchReq: {
          title: 'Mismatch',
          prompt: 'p',
          engine: 'dsh',
          cwd: path.join(ctx.dshHome, 'different-dir'),
          permissionTier: 'readonly',
          origin: 'user',
          accessMode: 'workspace-write',
        },
      },
      status: 'open',
      createdAt: new Date().toISOString(),
    })
    await expect(
      manager.resolveAttention(mismatchAttId, { decision: 'allow_and_add' }),
    ).rejects.toThrow(/dispatchReq\.cwd/)
    expect(ctx.store.getSettings().allowlistRoots).toEqual([
      allowedRoot,
      concurrentRoot,
      outsideRoot,
    ])
  })

  it('[Task 7 Fix Round 2 / Important #2] suspendOnLeaseLoss stops active runs and queues without mutating storage, ignores late settlement while suspended, and allows subsequent reconcileOnOwnerStart', async () => {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    await fs.mkdir(allowedRoot, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [allowedRoot] })

    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    const sentinel = new Sentinel()
    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel,
    })
    cleanups.push(() => manager.dispose())

    // Register a custom executor where:
    // - run #0..#2 ignore abort/cancel so we can test late async settlement while suspended
    // - run #3 rejects immediately on abort (matching normal AbortController executors) so we ALSO
    //   verify abort-triggered synchronous rejection during suspendOnLeaseLoss never mutates storage
    const lateHandles = new Map<string, ReturnType<typeof createDeferred<ExecutorRunResult>>>()
    const lateStarted: string[] = []
    const lateCancelled: string[] = []
    const disposeLateExecutor = registries.executors.register({
      id: 'dsh',
      label: 'DSH-LATE-TEST',
      supportsResume: true,
      probe: async () => ({ available: true }),
      start: async (req) => {
        const idx = lateStarted.length
        lateStarted.push(req.runId)
        const d = createDeferred<ExecutorRunResult>()
        lateHandles.set(req.runId, d)
        if (idx === 3) {
          req.signal.addEventListener(
            'abort',
            () => {
              d.reject(new Error('Aborted synchronously during suspend'))
            },
            { once: true },
          )
        }
        return {
          runId: req.runId,
          externalRef: `sess_${req.runId}`,
          result: d.promise,
        }
      },
      cancel: async (runId) => {
        lateCancelled.push(runId)
      },
      pruneSession: async () => {},
    })

    // Fill all 4 global slots (3 system + 1 user) + 1 queued system run (all dsh/readonly)
    const activeRuns: Array<{ cardId: string; runId: string }> = []
    for (let i = 0; i < 3; i += 1) {
      const res = await manager.dispatchTask({
        title: `Sys active ${i}`,
        prompt: `run sys ${i}`,
        engine: 'dsh',
        cwd: allowedRoot,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      })
      expect(res.status).toBe('running')
      activeRuns.push({ cardId: res.card.id, runId: res.run!.id })
    }
    const userRes = await manager.dispatchTask({
      title: 'User active',
      prompt: 'run user',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(userRes.status).toBe('running')
    activeRuns.push({ cardId: userRes.card.id, runId: userRes.run!.id })

    const queuedRes = await manager.dispatchTask({
      title: 'Queued after limit',
      prompt: 'queued work',
      engine: 'dsh',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    expect(queuedRes.status).toBe('queued')
    expect(lateStarted).toHaveLength(4)

    await manager.suspendOnLeaseLoss()
    await flushAsync()

    // Active runs had cancel() invoked, queued run was NOT launched, and persisted storage was NOT mutated to failed/cancelled
    expect(lateCancelled.sort()).toEqual(activeRuns.map((r) => r.runId).sort())
    expect(lateStarted).toHaveLength(4)
    expect(manager.listAttention('open')).toHaveLength(0)

    for (const r of activeRuns) {
      expect(ctx.store.table('task_runs').get(r.runId)?.status).toBe('running')
      expect(manager.getCard(r.cardId)?.status).toBe('running')
    }
    expect(ctx.store.table('task_runs').get(queuedRes.run!.id)?.status).toBe('queued')
    expect(manager.getCard(queuedRes.card.id)?.status).toBe('todo')

    // Late resolve and late reject while suspended must be ignored and must NOT trigger drainQueue()
    lateHandles.get(activeRuns[0]!.runId)!.resolve({
      outcome: 'succeeded',
      text: 'Late result should be ignored',
      usage: null,
      externalRef: `sess_${activeRuns[0]!.runId}`,
    })
    lateHandles.get(activeRuns[1]!.runId)!.reject(new Error('Late error should be ignored'))
    await flushAsync()

    expect(lateStarted).toHaveLength(4)
    expect(manager.listAttention('open')).toHaveLength(0)
    expect(ctx.store.table('task_runs').get(activeRuns[0]!.runId)?.status).toBe('running')
    expect(ctx.store.table('task_runs').get(activeRuns[1]!.runId)?.status).toBe('running')
    expect(ctx.store.table('task_runs').get(queuedRes.run!.id)?.status).toBe('queued')

    // Unregister late executor, register controlled executor, and regain ownership -> reconcileOnOwnerStart re-queues cleanly
    disposeLateExecutor()
    registries.executors.register(dshCtrl.executor)
    const rec = await manager.reconcileOnOwnerStart()
    // All 5 dsh/readonly runs (4 previously running + 1 already queued) are re-queued
    expect(rec).toEqual({ requeued: 5, interrupted: 0 })

    // Wait for the 100ms drain timer scheduled by reconcileOnOwnerStart
    await new Promise((r) => setTimeout(r, 140))
    await flushAsync()

    // Queued runs launch (respecting 3+1 global queue limits: 3 system + 1 user = 4 started immediately)
    expect(dshCtrl.startedOrder).toHaveLength(4)
  })

  it('[Task 7 Fix Round 3 / Important #2] reconcileOnOwnerStart halts mid-loop immediately when suspendOnLeaseLoss() fires across async store updates', async () => {
    const ctx: TestStoreContext = await createTestStore()
    cleanups.push(ctx.cleanup)
    const allowedRoot = path.join(ctx.dshHome, 'allowed')
    await fs.mkdir(allowedRoot, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [allowedRoot] })

    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    registries.executors.register(dshCtrl.executor)
    const sentinel = new Sentinel()
    const events: TaskManagerEvent[] = []

    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel,
      onEvent: (evt) => {
        events.push(evt)
      },
    })
    cleanups.push(() => manager.dispose())

    // Seed 3 crash-recovered runs: 2 requeueable dsh/readonly + 1 workspace-write (would become interrupted + recovery_needed)
    const c1 = (await manager.createCard({ title: 'Recover RO 1', origin: 'manual', isCandidate: false })).card!
    const c2 = (await manager.createCard({ title: 'Recover RO 2', origin: 'manual', isCandidate: false })).card!
    const c3 = (await manager.createCard({ title: 'Recover RW 3', origin: 'manual', isCandidate: false })).card!

    await ctx.store.table('task_cards').update(c1.id, (cur) => ({ ...cur, status: 'running' }))
    await ctx.store.table('task_cards').update(c2.id, (cur) => ({ ...cur, status: 'running' }))
    await ctx.store.table('task_cards').update(c3.id, (cur) => ({ ...cur, status: 'running' }))

    await ctx.store.table('task_runs').put('run_rec_1', {
      id: 'run_rec_1',
      taskCardId: c1.id,
      engine: 'dsh',
      prompt: 'p1',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'user',
      status: 'running',
      startedAt: new Date().toISOString(),
    })
    await ctx.store.table('task_runs').put('run_rec_2', {
      id: 'run_rec_2',
      taskCardId: c2.id,
      engine: 'dsh',
      prompt: 'p2',
      cwd: allowedRoot,
      permissionTier: 'readonly',
      origin: 'system',
      status: 'running',
      startedAt: new Date().toISOString(),
    })
    await ctx.store.table('task_runs').put('run_rec_3', {
      id: 'run_rec_3',
      taskCardId: c3.id,
      engine: 'dsh',
      prompt: 'p3',
      cwd: allowedRoot,
      permissionTier: 'workspace-write',
      origin: 'user',
      status: 'running',
      startedAt: new Date().toISOString(),
    })

    // Intercept the first task_runs.update() await inside reconcileOnOwnerStart and invoke suspendOnLeaseLoss() before it resolves
    let interceptActive = true
    const origTable = ctx.store.table.bind(ctx.store)
    vi.spyOn(ctx.store, 'table').mockImplementation(((name: any) => {
      const handle = origTable(name)
      if (name === 'task_runs' && interceptActive) {
        const origUpdate = handle.update.bind(handle)
        return {
          ...handle,
          update: async (key: string, updater: any) => {
            if (interceptActive) {
              interceptActive = false
              void manager.suspendOnLeaseLoss()
            }
            return origUpdate(key, updater)
          },
        }
      }
      return handle
    }) as any)

    const partial = await manager.reconcileOnOwnerStart()
    // Stopped immediately after the first run's task_runs.update without updating c1 card, enqueuing, or touching run_rec_2/run_rec_3
    expect(partial).toEqual({ requeued: 0, interrupted: 0 })
    expect(manager.getCard(c1.id)?.status).toBe('running')
    expect(ctx.store.table('task_runs').get('run_rec_2')?.status).toBe('running')
    expect(ctx.store.table('task_runs').get('run_rec_3')?.status).toBe('running')
    expect(manager.listAttention('open')).toHaveLength(0)
    expect(events).toHaveLength(0)

    // No reconcileDrainTimer should have been scheduled while suspended
    await new Promise((r) => setTimeout(r, 60))
    await flushAsync()
    expect(dshCtrl.startedOrder).toHaveLength(0)

    // After regaining ownership, a clean reconcileOnOwnerStart() recovers all 3 runs cleanly
    vi.restoreAllMocks()
    const recovered = await manager.reconcileOnOwnerStart()
    expect(recovered).toEqual({ requeued: 2, interrupted: 1 })
    expect(manager.getCard(c3.id)?.status).toBe('blocked')
    expect(manager.listAttention('open').filter((a) => a.kind === 'recovery_needed')).toHaveLength(1)

    await new Promise((r) => setTimeout(r, 60))
    await flushAsync()
    expect(dshCtrl.startedOrder).toEqual(['run_rec_1', 'run_rec_2'])
  })

  it('propagates verificationOnly=true only for L1 readonly dsh tasks and rejects L1 on system turns', async () => {
    const ctx = await createTestStore()
    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    registries.executors.register(dshCtrl.executor)
    const ownerships = new Map<string, SessionOwnership>()

    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel: new Sentinel(),
      ownershipRegistry: {
        register(sid, o) {
          ownerships.set(sid, o)
        },
        unregister(sid) {
          ownerships.delete(sid)
        },
      },
    })

    const ws = path.join(ctx.dshHome, 'proj')
    await fs.mkdir(ws, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [ws] })

    const l0Res = await manager.dispatchTask({
      title: 'Inspect files',
      prompt: 'Read status',
      engine: 'dsh',
      cwd: ws,
      permissionTier: 'readonly',
      permissionLevel: 'L0',
      origin: 'user',
      accessMode: 'readonly',
    })
    expect(l0Res.status).toBe('running')
    const l0Req = dshCtrl.active.get(l0Res.run!.id)!.req
    expect(l0Req.verificationOnly).toBeUndefined()
    expect(ownerships.get(`sess_${l0Res.run!.id}`)?.verificationOnly).toBeUndefined()
    dshCtrl.resolveRun(l0Res.run!.id, { text: 'done' })
    await flushAsync()

    const l1Res = await manager.dispatchTask({
      title: 'Run tests',
      prompt: 'Run pnpm test',
      engine: 'dsh',
      cwd: ws,
      permissionTier: 'readonly',
      permissionLevel: 'L1',
      origin: 'user',
      accessMode: 'readonly',
    })
    expect(l1Res.status).toBe('running')
    const l1Req = dshCtrl.active.get(l1Res.run!.id)!.req
    expect(l1Req.verificationOnly).toBe(true)
    expect(ownerships.get(`sess_${l1Res.run!.id}`)?.verificationOnly).toBe(true)
    dshCtrl.resolveRun(l1Res.run!.id, { text: 'tests passed' })
    await flushAsync()

    const sysL1 = await manager.dispatchTask({
      title: 'System verify',
      prompt: 'Run tests autonomously',
      engine: 'dsh',
      cwd: ws,
      permissionTier: 'readonly',
      permissionLevel: 'L1',
      origin: 'system',
      accessMode: 'readonly',
    })
    expect(sysL1.status).toBe('rejected')

    await manager.dispose()
    await ctx.cleanup()
  })

  it('fails runs whose executor returns empty text on succeeded outcome and wakes waitForRunSettled', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    const ws = path.join(ctx.dshHome, 'ws-empty-guard')
    await fs.mkdir(ws, { recursive: true })
    await ctx.store.updateSettings({ allowlistRoots: [ws] })

    const registries = createDafeiyuRegistries()
    const dshCtrl = createControlledExecutor('dsh')
    registries.executors.register(dshCtrl.executor)
    const manager = new TaskManager({
      store: ctx.store,
      registries,
      sentinel: new Sentinel(),
    })
    cleanups.push(() => manager.dispose())

    const res = await manager.dispatchTask({
      title: 'Diagnose crawler',
      prompt: 'Read logs and report',
      engine: 'dsh',
      cwd: ws,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'readonly',
    })
    expect(res.status).toBe('running')
    const waitPromise = manager.waitForRunSettled(res.run!.id, 5_000)

    dshCtrl.resolveRun(res.run!.id, { outcome: 'succeeded', text: '   ' })
    const settled = await waitPromise
    expect(settled?.status).toBe('failed')
    expect(settled?.errorRaw).toMatch(/empty output/i)
    expect(manager.getCard(res.card.id)?.status).toBe('failed')
  })
})
