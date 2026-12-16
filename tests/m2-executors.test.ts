import { Context } from '@deepseek-ai/cordis'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DshRuntimeAdapter,
  type DshAgentHandle,
  type DshStreamChunk,
} from '../src/host/adapter.js'
import { BudgetTracker } from '../src/host/budget.js'
import { createAgyExecutor } from '../src/host/executors/agy-executor.js'
import { createCodexExecutor } from '../src/host/executors/codex-executor.js'
import { createDafeiyuRegistries } from '../src/host/registry.js'
import { Sentinel } from '../src/host/sentinel.js'
import type { SubprocessRunOptions, SubprocessRunResult, SubprocessRunner } from '../src/host/subprocess.js'
import { TaskManager } from '../src/host/tasks.js'
import {
  computeBillableEquivalentTokens,
  type ExecutorAdapter,
  type ExecutorRunHandle,
  type ExecutorRunRequest,
  type ExecutorRunResult,
} from '../src/shared/schemas.js'
import { createTestStore } from './setup.js'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushAsync(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

function makeFakeRunner(opts: {
  resolveMap?: Record<string, string | null>
  onRun?: (runOpts: SubprocessRunOptions) => Promise<SubprocessRunResult>
}): SubprocessRunner {
  return {
    resolveExecutable: vi.fn(async (names: readonly string[], overridePath?: string) => {
      if (overridePath && overridePath.trim()) {
        if (opts.resolveMap && overridePath in opts.resolveMap) {
          return opts.resolveMap[overridePath] ?? null
        }
        return overridePath
      }
      for (const n of names) {
        if (opts.resolveMap && n in opts.resolveMap) {
          return opts.resolveMap[n] ?? null
        }
      }
      return null
    }),
    run: vi.fn(async (runOpts: SubprocessRunOptions) => {
      if (opts.onRun) {
        return opts.onRun(runOpts)
      }
      return {
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
      }
    }),
  } as unknown as SubprocessRunner
}

function makeExecReq(overrides: Partial<ExecutorRunRequest> = {}): ExecutorRunRequest {
  const ac = new AbortController()
  return {
    runId: 'run_1',
    taskCardId: 'tc_1',
    prompt: 'Analyze repository layout',
    cwd: path.join(os.tmpdir(), 'dfy-work'),
    permissionTier: 'readonly',
    accessMode: 'workspace-write',
    origin: 'user',
    signal: ac.signal,
    ...overrides,
  }
}

describe('M2 Executors, Adapter LLM/Subagents & TaskManager Integration', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  describe('CodexExecutor', () => {
    it('probe() checks enginePaths.codex, then PATH, then subagents, returning setupHint when absent', async () => {
      const overrideBin = path.join(os.tmpdir(), 'custom-codex')
      const runnerWithOverride = makeFakeRunner({
        resolveMap: { [overrideBin]: overrideBin },
        onRun: async (runOpts) => {
          expect(runOpts.argv).toEqual([overrideBin, '--version'])
          return {
            exitCode: 0,
            signal: null,
            stdout: 'codex-cli 0.25.0\n',
            stderr: '',
            timedOut: false,
            aborted: false,
          }
        },
      })

      const execOverride = createCodexExecutor({
        runner: runnerWithOverride,
        getEnginePath: () => overrideBin,
        hasSubagentProvider: () => false,
        trackExternalRef: () => {},
      })
      expect(await execOverride.probe()).toEqual({
        available: true,
        version: 'codex-cli 0.25.0',
      })

      const runnerWithPath = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          expect(runOpts.argv).toEqual(['codex', '--version'])
          return {
            exitCode: 0,
            signal: null,
            stdout: 'codex 0.26.1\n',
            stderr: '',
            timedOut: false,
            aborted: false,
          }
        },
      })
      const execPath = createCodexExecutor({
        runner: runnerWithPath,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: () => {},
      })
      expect(await execPath.probe()).toEqual({
        available: true,
        version: 'codex 0.26.1',
      })

      const runnerMissing = makeFakeRunner({ resolveMap: {} })
      const execSubagentOnly = createCodexExecutor({
        runner: runnerMissing,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
        trackExternalRef: () => {},
      })
      const subProbe = await execSubagentOnly.probe()
      expect(subProbe.available).toBe(true)
      expect(subProbe.reason).toContain('subagent')

      const execAbsent = createCodexExecutor({
        runner: runnerMissing,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: () => {},
      })
      const absentProbe = await execAbsent.probe()
      expect(absentProbe.available).toBe(false)
      expect(absentProbe.setupHint).toBeTruthy()
      expect(absentProbe.setupHint).toContain('History reading')
    })

    it('start() with local CLI passes --json --sandbox --cd - + stdin, tracks live thread_id, parses item.completed, falls back to raw stdout, and returns usage: null', async () => {
      const trackedEvents: Array<{ id: string; active: boolean }> = []
      const runDeferred = createDeferred<SubprocessRunResult>()
      let capturedRunOpts: SubprocessRunOptions | undefined

      const runner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          capturedRunOpts = runOpts
          runOpts.onStdoutLine?.('{"type":"thread.started","thread_id":"thr_live_123"}')
          return runDeferred.promise
        },
      })

      const executor = createCodexExecutor({
        runner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: (id, active) => trackedEvents.push({ id, active }),
      })

      const cwd = path.join(os.tmpdir(), 'codex-repo')
      const handle = await executor.start(
        makeExecReq({
          runId: 'run_codex_ro',
          prompt: 'Inspect status please',
          cwd,
          permissionTier: 'readonly',
        }),
      )

      // While subprocess is still running, thread_id is already tracked live
      await flushAsync(2)
      expect(capturedRunOpts?.argv).toEqual([
        'codex',
        'exec',
        '--json',
        '--sandbox',
        'read-only',
        '--cd',
        cwd,
        '-',
      ])
      expect(capturedRunOpts?.stdinText).toBe('Inspect status please')
      expect(handle.externalRef).toBe('thr_live_123')
      expect(trackedEvents).toEqual([{ id: 'thr_live_123', active: true }])

      capturedRunOpts?.onStdoutLine?.(
        '{"type":"item.completed","item":{"id":"item_1","type":"reasoning","text":"Internal thinking"}}',
      )
      capturedRunOpts?.onStdoutLine?.(
        '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"All checks passed."}}',
      )
      runDeferred.resolve({
        exitCode: 0,
        signal: null,
        stdout: '{"type":"thread.started","thread_id":"thr_live_123"}\n{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"All checks passed."}}\n',
        stderr: '',
        timedOut: false,
        aborted: false,
      })

      const res = await handle.result
      expect(res).toEqual({
        outcome: 'succeeded',
        text: 'All checks passed.',
        usage: null,
        externalRef: 'thr_live_123',
      })
      expect(trackedEvents).toEqual([
        { id: 'thr_live_123', active: true },
        { id: 'thr_live_123', active: false },
      ])

      // Second test: workspace-write sandbox + non-JSONL plain stdout fallback
      let rwArgv: readonly string[] | undefined
      const rawRunner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          rwArgv = runOpts.argv
          runOpts.onStdoutLine?.('Plain non-JSONL output')
          return {
            exitCode: 0,
            signal: null,
            stdout: 'Plain non-JSONL output\n',
            stderr: '',
            timedOut: false,
            aborted: false,
          }
        },
      })
      const rwExec = createCodexExecutor({
        runner: rawRunner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: () => {},
      })
      const rwHandle = await rwExec.start(
        makeExecReq({
          runId: 'run_codex_rw',
          cwd,
          permissionTier: 'workspace-write',
        }),
      )
      const rwRes = await rwHandle.result
      expect(rwArgv).toEqual([
        'codex',
        'exec',
        '--json',
        '--sandbox',
        'workspace-write',
        '--cd',
        cwd,
        '-',
      ])
      expect(rwRes).toEqual({
        outcome: 'succeeded',
        text: 'Plain non-JSONL output',
        usage: null,
      })

      // Third test: cancel(runId) aborts CLI run and releases live externalRef, non-zero exit throws
      const failRunner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async () => ({
          exitCode: 2,
          signal: null,
          stdout: '',
          stderr: 'fatal error in codex',
          timedOut: false,
          aborted: false,
        }),
      })
      const failExec = createCodexExecutor({
        runner: failRunner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: () => {},
      })
      const failHandle = await failExec.start(makeExecReq({ runId: 'run_codex_fail' }))
      await expect(failHandle.result).rejects.toThrow(/code 2.*fatal error/i)

      const cancelDeferred = createDeferred<SubprocessRunResult>()
      const cancelTracked: Array<{ id: string; active: boolean }> = []
      const cancelRunner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          runOpts.onStdoutLine?.('{"type":"thread.started","thread_id":"thr_cancel_1"}')
          runOpts.signal?.addEventListener('abort', () => {
            cancelDeferred.resolve({
              exitCode: null,
              signal: 'SIGTERM',
              stdout: '',
              stderr: '',
              timedOut: false,
              aborted: true,
            })
          })
          return cancelDeferred.promise
        },
      })
      const cancelExec = createCodexExecutor({
        runner: cancelRunner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
        trackExternalRef: (id, active) => cancelTracked.push({ id, active }),
      })
      const cancelHandle = await cancelExec.start(makeExecReq({ runId: 'run_codex_cancel' }))
      await flushAsync(2)
      await cancelExec.cancel('run_codex_cancel')
      await expect(cancelHandle.result).rejects.toThrow(/aborted/i)
      expect(cancelTracked).toEqual([
        { id: 'thr_cancel_1', active: true },
        { id: 'thr_cancel_1', active: false },
      ])
    })

    it('start() without CLI rejects system and readonly, and succeeds ONLY for user + danger-full-access + workspace-write', async () => {
      const startSubagent = vi.fn(async () => ({
        childId: 'sub_codex_1',
        result: Promise.resolve({ text: 'Codex subagent finished' }),
        dispose: vi.fn(async () => {}),
      }))
      const tracked: Array<{ id: string; active: boolean }> = []
      const executor = createCodexExecutor({
        runner: makeFakeRunner({ resolveMap: {} }),
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
        startSubagent,
        trackExternalRef: (id, active) => tracked.push({ id, active }),
      })

      await expect(
        executor.start(
          makeExecReq({
            origin: 'system',
            permissionTier: 'workspace-write',
            accessMode: 'danger-full-access',
          }),
        ),
      ).rejects.toThrow(/system|danger-full-access|subagent/i)

      await expect(
        executor.start(
          makeExecReq({
            origin: 'user',
            permissionTier: 'readonly',
            accessMode: 'danger-full-access',
          }),
        ),
      ).rejects.toThrow(/readonly|danger-full-access|subagent/i)

      await expect(
        executor.start(
          makeExecReq({
            origin: 'user',
            permissionTier: 'workspace-write',
            accessMode: 'workspace-write',
          }),
        ),
      ).rejects.toThrow(/danger-full-access|subagent/i)

      expect(startSubagent).not.toHaveBeenCalled()

      const okHandle = await executor.start(
        makeExecReq({
          runId: 'run_sub_ok',
          origin: 'user',
          permissionTier: 'workspace-write',
          accessMode: 'danger-full-access',
        }),
      )
      expect(startSubagent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
          label: 'dafeiyu:run_sub_ok',
        }),
      )
      const okRes = await okHandle.result
      expect(okRes).toEqual({
        outcome: 'succeeded',
        text: 'Codex subagent finished',
        usage: null,
        externalRef: 'sub_codex_1',
      })
      expect(tracked).toEqual([
        { id: 'sub_codex_1', active: true },
        { id: 'sub_codex_1', active: false },
      ])
    })
  })

  describe('AgyExecutor', () => {
    it('probe().available is false when CLI exists without acp provider, and true iff acp provider exists', async () => {
      const cliOnlyRunner = makeFakeRunner({
        resolveMap: { agy: '/usr/local/bin/agy' },
      })
      const execCliOnly = createAgyExecutor({
        runner: cliOnlyRunner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
      })
      const p1 = await execCliOnly.probe()
      expect(p1.available).toBe(false)
      expect(p1.reason).toContain('dsh-subagent-acp')
      expect(p1.setupHint).toContain('history reading')

      const noCliNoAcp = createAgyExecutor({
        runner: makeFakeRunner({ resolveMap: {} }),
        getEnginePath: () => undefined,
        hasSubagentProvider: () => false,
      })
      const p2 = await noCliNoAcp.probe()
      expect(p2.available).toBe(false)
      expect(p2.setupHint).toContain('history reading')

      const acpReady = createAgyExecutor({
        runner: makeFakeRunner({ resolveMap: {} }),
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
      })
      const p3 = await acpReady.probe()
      expect(p3.available).toBe(true)
    })

    it('start() rejects system turns and routes user turns via acp subagent', async () => {
      const startSubagent = vi.fn(async () => ({
        childId: 'acp_child_1',
        result: Promise.resolve('AGY execution complete'),
        dispose: vi.fn(async () => {}),
      }))
      const tracked: Array<{ id: string; active: boolean }> = []
      const executor = createAgyExecutor({
        runner: makeFakeRunner({ resolveMap: {} }),
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
        startSubagent,
        trackExternalRef: (id, active) => tracked.push({ id, active }),
      })

      await expect(
        executor.start(
          makeExecReq({
            origin: 'system',
            permissionTier: 'readonly',
            accessMode: 'danger-full-access',
          }),
        ),
      ).rejects.toThrow(/system/i)
      expect(startSubagent).not.toHaveBeenCalled()

      const handle = await executor.start(
        makeExecReq({
          runId: 'run_agy_user',
          origin: 'user',
          permissionTier: 'readonly',
          accessMode: 'workspace-write',
        }),
      )
      expect(startSubagent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'acp',
          label: 'dafeiyu:run_agy_user',
        }),
      )
      const res = await handle.result
      expect(res).toEqual({
        outcome: 'succeeded',
        text: 'AGY execution complete',
        usage: null,
        externalRef: 'acp_child_1',
      })
      expect(tracked).toEqual([
        { id: 'acp_child_1', active: true },
        { id: 'acp_child_1', active: false },
      ])
    })
  })

  describe('DshRuntimeAdapter (Review Focus #5, callLlm, and excluded external run IDs)', () => {
    it('Review Focus #5: defers handle.dispose() on archiveSession(seg1Id) until active ctx.subagents activation settles, and decrements on startActivation throw', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)

      const ctx = new Context()
      const handleDisposeSpy = vi.fn(async (_sessionId: string) => {})
      const handles = new Map<string, DshAgentHandle>()
      const createdAgents = new Map<string, any>()

      ctx.provide('agents', {
        async create(opts: any) {
          const agent = {
            id: opts.sessionId,
            session: { id: opts.sessionId, header: { sandbox: 'workspace-write' } },
            options: opts.agentOptions ?? {},
            async inject() {},
            async followup() {},
          }
          createdAgents.set(opts.sessionId, agent)
          const handle: DshAgentHandle = {
            agent,
            dispose: async () => {
              await handleDisposeSpy(opts.sessionId)
            },
          }
          handles.set(opts.sessionId, handle)
          return handle
        },
        get(sessionId: string) {
          return createdAgents.get(sessionId)
        },
      })

      let activationCounter = 0
      const deferreds: Array<ReturnType<typeof createDeferred<unknown>>> = []
      let throwOnStart = false
      const subagentDisposeSpy = vi.fn(async () => {})
      const startActivationCalls: any[] = []

      ctx.provide('subagents', {
        getProvider(name: string) {
          return name === 'acp' ? { name: 'acp' } : undefined
        },
        async startActivation(opts: any) {
          startActivationCalls.push(opts)
          if (throwOnStart) {
            throw new Error('subagent launch boom')
          }
          const d = createDeferred<unknown>()
          deferreds.push(d)
          activationCounter += 1
          return {
            childId: `child_rf5_${activationCounter}`,
            result: d.promise,
            dispose: subagentDisposeSpy,
          }
        },
      })

      let activeSessionId: string | undefined
      const adapter = new DshRuntimeAdapter({
        ctx,
        store: testStore.store,
        isArchivedStewardSession: () => false,
        getActiveStewardSessionId: () => activeSessionId,
        getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
      })

      const bridge = adapter.createSegmentHostBridge({
        onBeforeWake: () => ({
          hadTurnOrigin: false,
          wasOpen: false,
          mutated: true,
          expectedEpoch: 0,
        }),
        onWakeFailed: () => {},
      })

      const seg1 = await bridge.createStewardSession({
        cwd: testStore.paths.workspaceDir,
        title: 'Seg 1',
        frozenPrompt: 'Frozen 1',
      })
      activeSessionId = seg1.sessionId

      const ac = new AbortController()
      const act1 = await adapter.startSubagentActivation({
        provider: 'acp',
        label: 'dafeiyu:test_rf5_1',
        cwd: testStore.paths.workspaceDir,
        prompt: 'Do ACP work 1',
        signal: ac.signal,
      })
      const act2 = await adapter.startSubagentActivation({
        provider: 'acp',
        label: 'dafeiyu:test_rf5_2',
        cwd: testStore.paths.workspaceDir,
        prompt: 'Do ACP work 2',
        signal: ac.signal,
      })
      expect(startActivationCalls[0].parent).toBe(createdAgents.get(seg1.sessionId))
      expect(startActivationCalls[0].delivery).toBe('caller')

      // Rotate segment and archive seg1 while activations are still pending
      const seg2 = await bridge.createStewardSession({
        cwd: testStore.paths.workspaceDir,
        title: 'Seg 2',
        frozenPrompt: 'Frozen 2',
      })
      activeSessionId = seg2.sessionId
      await bridge.archiveSession(seg1.sessionId)

      // CRITICAL: handle.dispose() must NOT be called yet!
      expect(handleDisposeSpy).not.toHaveBeenCalled()

      // First settles -> still 1 active subagent -> still deferred
      deferreds[0]!.resolve({ text: 'Done ACP 1' })
      await act1.result
      expect(handleDisposeSpy).not.toHaveBeenCalled()

      // Second settles -> count reaches 0 -> handle.dispose() runs immediately
      deferreds[1]!.resolve({ text: 'Done ACP 2' })
      await act2.result
      expect(handleDisposeSpy).toHaveBeenCalledTimes(1)
      expect(handleDisposeSpy).toHaveBeenCalledWith(seg1.sessionId)

      // Also verify count decrements if startActivation throws, so archiveSession disposes immediately
      throwOnStart = true
      await expect(
        adapter.startSubagentActivation({
          provider: 'acp',
          label: 'dafeiyu:test_throw',
          cwd: testStore.paths.workspaceDir,
          prompt: 'Fail launch',
          signal: ac.signal,
        }),
      ).rejects.toThrow(/subagent launch boom/)

      await bridge.archiveSession(seg2.sessionId)
      expect(handleDisposeSpy).toHaveBeenCalledTimes(2)
      expect(handleDisposeSpy).toHaveBeenCalledWith(seg2.sessionId)
    })

    it('callLlm uses sync agentDefaultModel.currentSelection(), maps cacheReadTokens -> cachedTokens, checks finish.reason.kind, and retries fallbacks on 429/5xx/timeout/quota but NOT 401/403', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)

      const ctx = new Context()
      const preparedModels: string[] = []
      let behavior: (model: string) => AsyncIterable<DshStreamChunk> = () => {
        throw new Error('unset')
      }

      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({
          provider: 'deepseek',
          model: 'deepseek-chat',
          reasoningEffort: 'medium',
        }),
      })

      ctx.provide('llm', {
        async prepareCall(cfg: { provider?: string; model?: string }) {
          const modelKey = `${cfg.provider}:${cfg.model}`
          preparedModels.push(modelKey)
          return {
            config: cfg,
            stream() {
              return behavior(modelKey)
            },
          }
        },
      })

      const adapter = new DshRuntimeAdapter({
        ctx,
        store: testStore.store,
        isArchivedStewardSession: () => false,
        getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
      })

      // 1. Default model + cacheReadTokens -> cachedTokens + finish stop
      behavior = () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', delta: '{"status":"noop"}' }
          yield {
            type: 'usage',
            usage: { inputTokens: 1000, cacheReadTokens: 400, outputTokens: 50 },
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })

      const r1 = await adapter.callLlm({
        system: 'sys',
        prompt: 'p1',
        fallbacks: [],
        signal: new AbortController().signal,
      })
      expect(preparedModels).toEqual(['deepseek:deepseek-chat'])
      expect(r1.text).toBe('{"status":"noop"}')
      expect(r1.modelUsed).toEqual({
        provider: 'deepseek',
        model: 'deepseek-chat',
        reasoningEffort: 'medium',
      })
      expect(r1.usage).toEqual({
        inputTokens: 1000,
        cachedTokens: 400,
        outputTokens: 50,
        billableEquivalentTokens: computeBillableEquivalentTokens({
          inputTokens: 1000,
          cachedTokens: 400,
          outputTokens: 50,
        }),
      })

      // 2. Retries fallback on 429 / 5xx / timeout / quota
      for (const transientMsg of [
        'HTTP 429 rate limit exceeded',
        'HTTP 503 service unavailable',
        'Request timed out after 30000ms',
        'insufficient_quota on primary',
      ]) {
        preparedModels.length = 0
        behavior = (modelKey) => ({
          async *[Symbol.asyncIterator]() {
            if (modelKey === 'p1:m1') {
              throw new Error(transientMsg)
            }
            yield { type: 'text-delta', delta: 'fallback-ok' }
            yield { type: 'finish', reason: { kind: 'max-tokens' } }
          },
        })
        const res = await adapter.callLlm({
          system: 'sys',
          prompt: 'p2',
          model: { provider: 'p1', model: 'm1' },
          fallbacks: [{ provider: 'p2', model: 'm2' }],
          signal: new AbortController().signal,
        })
        expect(preparedModels).toEqual(['p1:m1', 'p2:m2'])
        expect(res.text).toBe('fallback-ok')
        expect(res.modelUsed).toEqual({ provider: 'p2', model: 'm2' })
      }

      // 3. Does NOT retry fallback on 401 or 403 auth errors
      for (const authErr of [
        Object.assign(new Error('Unauthorized'), { status: 401 }),
        Object.assign(new Error('Forbidden'), { status: 403 }),
      ]) {
        preparedModels.length = 0
        behavior = () => ({
          async *[Symbol.asyncIterator]() {
            throw authErr
          },
        })
        await expect(
          adapter.callLlm({
            system: 'sys',
            prompt: 'p3',
            model: { provider: 'p1', model: 'm1' },
            fallbacks: [{ provider: 'p2', model: 'm2' }],
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow()
        expect(preparedModels).toEqual(['p1:m1'])
      }

      // 4. Rejects abnormal finish.reason.kind
      behavior = () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', delta: 'partial' }
          yield { type: 'finish', reason: { kind: 'content-filter' } }
        },
      })
      await expect(
        adapter.callLlm({
          system: 'sys',
          prompt: 'p4',
          model: { provider: 'p1', model: 'm1' },
          fallbacks: [],
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(/content-filter/)

      // 5. Does NOT retry fallback when signal.aborted is true
      preparedModels.length = 0
      const abortCtrl = new AbortController()
      behavior = () => ({
        async *[Symbol.asyncIterator]() {
          abortCtrl.abort(new Error('caller cancelled'))
          yield { type: 'text-delta', delta: 'partial' }
        },
      })
      await expect(
        adapter.callLlm({
          system: 'sys',
          prompt: 'p5',
          model: { provider: 'p1', model: 'm1' },
          fallbacks: [{ provider: 'p2', model: 'm2' }],
          signal: abortCtrl.signal,
        }),
      ).rejects.toThrow(/cancelled/i)
      expect(preparedModels).toEqual(['p1:m1'])
    })

    it('getExcludedExternalRunIds returns union of inFlightExternalRunIds and persisted task_runs.externalRef', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)

      await testStore.store.table('task_runs').put('run_saved_1', {
        id: 'run_saved_1',
        taskCardId: 'tc_1',
        engine: 'codex',
        prompt: 'hello',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        status: 'succeeded',
        externalRef: 'thr_persisted_1',
      })

      const adapter = new DshRuntimeAdapter({
        ctx: new Context(),
        store: testStore.store,
        isArchivedStewardSession: () => false,
        getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
      })

      adapter.trackExternalRunId('thr_inflight_1', true)
      expect(adapter.getExcludedExternalRunIds()).toEqual(
        new Set(['thr_inflight_1', 'thr_persisted_1']),
      )

      adapter.trackExternalRunId('thr_inflight_1', false)
      expect(adapter.getExcludedExternalRunIds()).toEqual(new Set(['thr_persisted_1']))
    })
  })

  describe('TaskManager M2 Integration', () => {
    it('opens AttentionItem(kind=engine_unavailable) when codex/agy probe().available === false', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)
      const registries = createDafeiyuRegistries()
      const sentinel = new Sentinel()

      registries.executors.register(
        createCodexExecutor({
          runner: makeFakeRunner({ resolveMap: {} }),
          getEnginePath: () => undefined,
          hasSubagentProvider: () => false,
          trackExternalRef: () => {},
        }),
      )
      registries.executors.register(
        createAgyExecutor({
          runner: makeFakeRunner({ resolveMap: {} }),
          getEnginePath: () => undefined,
          hasSubagentProvider: () => false,
        }),
      )

      const manager = new TaskManager({
        store: testStore.store,
        registries,
        sentinel,
      })

      const res = await manager.dispatchTask({
        title: 'Run codex unavailable',
        prompt: 'do something',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })

      expect(res.status).toBe('rejected')
      expect(res.attention?.kind).toBe('engine_unavailable')
      expect(res.attention?.payload?.engine).toBe('codex')
      expect(res.attention?.payload?.setupHint).toBeTruthy()

      const agyRes = await manager.dispatchTask({
        title: 'Run agy unavailable',
        prompt: 'do something agy',
        engine: 'agy',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      expect(agyRes.status).toBe('rejected')
      expect(agyRes.attention?.kind).toBe('engine_unavailable')
      expect(agyRes.attention?.payload?.engine).toBe('agy')
      expect(manager.listAttention('open')).toHaveLength(2)
    })

    it('gates agy workspace-write behind AttentionItem(kind=approval) unless danger-full-access, and resumes on allow_once', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)
      const registries = createDafeiyuRegistries()
      const sentinel = new Sentinel()
      const startedReqs: ExecutorRunRequest[] = []

      registries.executors.register({
        id: 'agy',
        label: 'AGY',
        probe: async () => ({ available: true }),
        start: async (req): Promise<ExecutorRunHandle> => {
          startedReqs.push(req)
          return {
            runId: req.runId,
            externalRef: `acp_${req.runId}`,
            result: Promise.resolve({
              outcome: 'succeeded',
              text: 'AGY write succeeded',
              usage: null,
              externalRef: `acp_${req.runId}`,
            }),
          }
        },
        cancel: async () => {},
      })

      const manager = new TaskManager({
        store: testStore.store,
        registries,
        sentinel,
      })

      const gated = await manager.dispatchTask({
        title: 'AGY edit',
        prompt: 'edit file',
        engine: 'agy',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'workspace-write',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      expect(gated.status).toBe('awaiting_approval')
      expect(gated.attention?.kind).toBe('approval')
      expect(startedReqs).toHaveLength(0)

      const resolved = await manager.resolveAttention(gated.attention!.id, {
        decision: 'allow_once',
      })
      expect(resolved.status).toBe('resolved')
      await flushAsync()
      expect(startedReqs).toHaveLength(1)
      expect(startedReqs[0]!.accessMode).toBe('workspace-write')
      expect(manager.getCard(gated.card.id)?.status).toBe('done')

      // danger-full-access bypasses approval gate directly
      const direct = await manager.dispatchTask({
        title: 'AGY full access',
        prompt: 'edit directly',
        engine: 'agy',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'workspace-write',
        origin: 'user',
        accessMode: 'danger-full-access',
      })
      expect(direct.status).toBe('running')
      await flushAsync()
      expect(startedReqs).toHaveLength(2)
      expect(startedReqs[1]!.accessMode).toBe('danger-full-access')
    })

    it('increments autonomousMissingUsageRuns for system external readonly runs, blocks at cap, persists mid-run externalRef, records dismissCandidate reason, and calls onApproveWatcherUpgrade', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)
      await testStore.store.updateSettings({
        autonomousMissingUsageRunCap: 2,
      })

      const registries = createDafeiyuRegistries()
      const sentinel = new Sentinel()
      const budget = new BudgetTracker({ store: testStore.store })
      const upgradedWatchers: string[] = []

      const runner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          runOpts.onStdoutLine?.('{"type":"thread.started","thread_id":"thr_sys_1"}')
          runOpts.onStdoutLine?.(
            '{"type":"item.completed","item":{"type":"agent_message","text":"Inspected"}}',
          )
          return {
            exitCode: 0,
            signal: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: false,
          }
        },
      })
      registries.executors.register(
        createCodexExecutor({
          runner,
          getEnginePath: () => undefined,
          hasSubagentProvider: () => false,
          trackExternalRef: () => {},
        }),
      )

      const manager = new TaskManager({
        store: testStore.store,
        registries,
        sentinel,
        budget,
        onApproveWatcherUpgrade: async (watcherId) => {
          upgradedWatchers.push(watcherId)
        },
      })

      const r1 = await manager.dispatchTask({
        title: 'System codex 1',
        prompt: 'inspect 1',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'readonly',
      })
      expect(r1.status).toBe('running')
      await flushAsync()
      expect(budget.getToday().autonomousMissingUsageRuns).toBe(1)
      expect(manager.listRuns(r1.card.id)[0]?.externalRef).toBe('thr_sys_1')

      const r2 = await manager.dispatchTask({
        title: 'System codex 2',
        prompt: 'inspect 2',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'readonly',
      })
      expect(r2.status).toBe('running')
      await flushAsync()
      expect(budget.getToday().autonomousMissingUsageRuns).toBe(2)

      // Cap reached -> 3rd system external run is blocked
      const r3 = await manager.dispatchTask({
        title: 'System codex 3',
        prompt: 'inspect 3',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'readonly',
      })
      expect(r3.status).toBe('rejected')
      expect(r3.reason).toBe('missing_usage_cap')

      // dismissCandidate(id, reason) persists reason
      const cand = await manager.createCard({
        title: 'Candidate noisy',
        origin: 'watcher',
        sourceRef: 'github:issue:99',
        isCandidate: true,
      })
      await manager.dismissCandidate(cand.card!.id, 'Already fixed in main')
      expect(testStore.store.table('dismissed_refs').get('github:issue:99')?.reason).toBe(
        'Already fixed in main',
      )
      const fb = testStore.store.table('feedback_events').list()
      expect(fb.some((e) => e.detail === 'Already fixed in main')).toBe(true)

      // watcher_auto_upgrade resolution invokes callback on approval, not on deny
      await testStore.store.table('attention_items').put('att_upgrade_deny', {
        id: 'att_upgrade_deny',
        kind: 'watcher_auto_upgrade',
        title: 'Upgrade watcher to auto (denied)',
        summary: '3 consecutive clean runs',
        relatedId: 'w_other',
        payload: { watcherId: 'w_other' },
        status: 'open',
        createdAt: new Date().toISOString(),
      })
      const deniedAtt = await manager.resolveAttention('att_upgrade_deny', {
        decision: 'deny',
      })
      expect(deniedAtt.status).toBe('resolved')
      expect(upgradedWatchers).toEqual([])

      await testStore.store.table('attention_items').put('att_upgrade_1', {
        id: 'att_upgrade_1',
        kind: 'watcher_auto_upgrade',
        title: 'Upgrade watcher to auto',
        summary: '3 consecutive clean runs',
        relatedId: 'w_daily',
        payload: { watcherId: 'w_daily' },
        status: 'open',
        createdAt: new Date().toISOString(),
      })
      const attRes = await manager.resolveAttention('att_upgrade_1', {
        decision: 'allow_once',
      })
      expect(attRes.status).toBe('resolved')
      expect(upgradedWatchers).toEqual(['w_daily'])

      // Also verify DSH usage accounting: interactive vs autonomous + budget_tripped
      await testStore.store.updateSettings({ autonomousDailyTokenCap: 100 })
      registries.executors.register({
        id: 'dsh',
        label: 'DSH',
        probe: async () => ({ available: true }),
        start: async (req): Promise<ExecutorRunHandle> => ({
          runId: req.runId,
          externalRef: `sess_${req.runId}`,
          result: Promise.resolve({
            outcome: 'succeeded',
            text: 'DSH ok',
            usage: {
              inputTokens: 100,
              cachedTokens: 0,
              outputTokens: 20,
              billableEquivalentTokens: 120,
            },
            externalRef: `sess_${req.runId}`,
          }),
        }),
        cancel: async () => {},
      })

      const userDsh = await manager.dispatchTask({
        title: 'User DSH',
        prompt: 'user task',
        engine: 'dsh',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      expect(userDsh.status).toBe('running')
      await flushAsync()
      expect(budget.getToday().interactiveTokens).toBe(120)
      expect(budget.getToday().autonomousTokens).toBe(0)

      const sysDsh = await manager.dispatchTask({
        title: 'System DSH',
        prompt: 'sys task',
        engine: 'dsh',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'readonly',
      })
      expect(sysDsh.status).toBe('running')
      await flushAsync()
      expect(budget.getToday().autonomousTokens).toBe(120)
      expect(budget.getToday().tripped).toBe(true)

      const blockedSysDsh = await manager.dispatchTask({
        title: 'System DSH blocked',
        prompt: 'sys task 2',
        engine: 'dsh',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'readonly',
      })
      expect(blockedSysDsh.status).toBe('rejected')
      expect(blockedSysDsh.reason).toBe('budget_tripped')
    })
  })
})
