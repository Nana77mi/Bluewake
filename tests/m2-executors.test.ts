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

    it('Fix Round 1 #1: getExcludedExternalRunIds retains mid-run thread_id with zero gap across settleOutcome, settleFailed, handleTimeout, and cancelCardInternal while task_runs.update is suspended', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)

      const adapter = new DshRuntimeAdapter({
        ctx: new Context(),
        store: testStore.store,
        isArchivedStewardSession: () => false,
        getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
      })

      let runMode: 'succeed' | 'fail' | 'hang' = 'succeed'
      let nextThreadSeq = 0
      let emitMidRunGate: ReturnType<typeof createDeferred<void>> | null = null

      const runner = makeFakeRunner({
        resolveMap: { codex: 'codex' },
        onRun: async (runOpts) => {
          if (runOpts.argv[1] === '--version') {
            return {
              exitCode: 0,
              signal: null,
              stdout: 'codex 1.0.0\n',
              stderr: '',
              timedOut: false,
              aborted: false,
            }
          }
          if (emitMidRunGate) {
            await emitMidRunGate.promise
          }
          nextThreadSeq += 1
          const tid = `thr_gap_${nextThreadSeq}`
          runOpts.onStdoutLine?.(JSON.stringify({ type: 'thread.started', thread_id: tid }))
          if (runMode === 'succeed') {
            runOpts.onStdoutLine?.(
              JSON.stringify({
                type: 'item.completed',
                item: { type: 'agent_message', text: 'Done ok' },
              }),
            )
            return {
              exitCode: 0,
              signal: null,
              stdout: '',
              stderr: '',
              timedOut: false,
              aborted: false,
            }
          }
          if (runMode === 'fail') {
            return {
              exitCode: 1,
              signal: null,
              stdout: '',
              stderr: 'boom',
              timedOut: false,
              aborted: false,
            }
          }
          return new Promise<SubprocessRunResult>((resolve) => {
            runOpts.signal?.addEventListener(
              'abort',
              () =>
                resolve({
                  exitCode: null,
                  signal: 'SIGTERM',
                  stdout: '',
                  stderr: '',
                  timedOut: false,
                  aborted: true,
                }),
              { once: true },
            )
          })
        },
      })

      // Intercept task_runs.update for terminal statuses so we can inspect getExcludedExternalRunIds()
      // while async persistence is suspended AFTER CodexExecutor.finally has already run.
      let pendingUpdateGate: ReturnType<typeof createDeferred<void>> | null = null
      let updateEnteredGate: ReturnType<typeof createDeferred<void>> | null = null
      const origTable = testStore.store.table.bind(testStore.store)
      vi.spyOn(testStore.store, 'table').mockImplementation(((name: any) => {
        const tbl = origTable(name)
        if (name !== 'task_runs') return tbl
        const origUpdate = tbl.update.bind(tbl)
        return {
          ...tbl,
          async update(key: string, fn: any) {
            const preview = fn(tbl.get(key)!)
            const isTerminal =
              preview.status === 'succeeded' ||
              preview.status === 'failed' ||
              preview.status === 'timed_out' ||
              preview.status === 'cancelled'
            if (isTerminal && pendingUpdateGate) {
              updateEnteredGate?.resolve()
              await pendingUpdateGate.promise
            }
            return origUpdate(key, fn)
          },
        }
      }) as typeof testStore.store.table)

      const registries = createDafeiyuRegistries()
      registries.executors.register(
        createCodexExecutor({
          runner,
          getEnginePath: () => undefined,
          hasSubagentProvider: () => false,
          trackExternalRef: (id, active) => adapter.trackExternalRunId(id, active),
        }),
      )

      const manager = new TaskManager({
        store: testStore.store,
        registries,
        sentinel: new Sentinel(),
        taskMaxWallMs: 80,
        trackExternalRef: (id, active) => adapter.trackExternalRunId(id, active),
      })

      // 1. settleOutcome
      runMode = 'succeed'
      emitMidRunGate = createDeferred<void>()
      pendingUpdateGate = createDeferred<void>()
      updateEnteredGate = createDeferred<void>()
      const r1 = await manager.dispatchTask({
        title: 'Gap test succeed',
        prompt: 'p1',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      emitMidRunGate.resolve()
      await updateEnteredGate.promise
      // Task_runs does not have externalRef persisted yet, CodexExecutor finally already ran,
      // yet TaskManager holds refcount until task_runs.update completes!
      expect(testStore.store.table('task_runs').get(r1.run!.id)?.externalRef).toBeUndefined()
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_1')).toBe(true)
      pendingUpdateGate.resolve()
      await flushAsync()
      expect(testStore.store.table('task_runs').get(r1.run!.id)?.externalRef).toBe('thr_gap_1')
      expect(adapter.inFlightExternalRunIds.has('thr_gap_1')).toBe(false)
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_1')).toBe(true)

      // 2. settleFailed
      runMode = 'fail'
      emitMidRunGate = createDeferred<void>()
      pendingUpdateGate = createDeferred<void>()
      updateEnteredGate = createDeferred<void>()
      const r2 = await manager.dispatchTask({
        title: 'Gap test fail',
        prompt: 'p2',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      emitMidRunGate.resolve()
      await updateEnteredGate.promise
      expect(testStore.store.table('task_runs').get(r2.run!.id)?.externalRef).toBeUndefined()
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_2')).toBe(true)
      pendingUpdateGate.resolve()
      await flushAsync()
      expect(testStore.store.table('task_runs').get(r2.run!.id)?.externalRef).toBe('thr_gap_2')
      expect(adapter.inFlightExternalRunIds.has('thr_gap_2')).toBe(false)
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_2')).toBe(true)

      // 3. handleTimeout
      runMode = 'hang'
      emitMidRunGate = createDeferred<void>()
      pendingUpdateGate = createDeferred<void>()
      updateEnteredGate = createDeferred<void>()
      const r3 = await manager.dispatchTask({
        title: 'Gap test timeout',
        prompt: 'p3',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      emitMidRunGate.resolve()
      await updateEnteredGate.promise
      expect(testStore.store.table('task_runs').get(r3.run!.id)?.externalRef).toBeUndefined()
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_3')).toBe(true)
      pendingUpdateGate.resolve()
      await flushAsync()
      expect(testStore.store.table('task_runs').get(r3.run!.id)?.externalRef).toBe('thr_gap_3')
      expect(adapter.inFlightExternalRunIds.has('thr_gap_3')).toBe(false)
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_3')).toBe(true)

      // 4. cancelCardInternal
      runMode = 'hang'
      emitMidRunGate = createDeferred<void>()
      pendingUpdateGate = createDeferred<void>()
      updateEnteredGate = createDeferred<void>()
      const r4 = await manager.dispatchTask({
        title: 'Gap test cancel',
        prompt: 'p4',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      emitMidRunGate.resolve()
      await flushAsync(2)
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_4')).toBe(true)
      const cancelPromise = manager.cancelCard(r4.card.id)
      await updateEnteredGate.promise
      expect(testStore.store.table('task_runs').get(r4.run!.id)?.externalRef).toBeUndefined()
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_4')).toBe(true)
      pendingUpdateGate.resolve()
      await cancelPromise
      expect(testStore.store.table('task_runs').get(r4.run!.id)?.externalRef).toBe('thr_gap_4')
      expect(adapter.inFlightExternalRunIds.has('thr_gap_4')).toBe(false)
      expect(adapter.getExcludedExternalRunIds().has('thr_gap_4')).toBe(true)
      pendingUpdateGate = null
    })

    it('Fix Round 1 #2: aborting req.signal during startSubagent attaches rejection handling and aborting during resolveExecutable skips launching', async () => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason)
      }
      process.on('unhandledRejection', onUnhandled)
      cleanups.push(async () => {
        process.off('unhandledRejection', onUnhandled)
      })

      // A. Abort while startSubagent is awaiting -> attaches .catch to activation.result before dispose
      const startGate = createDeferred<{
        childId: string
        result: Promise<unknown>
        dispose: () => Promise<void>
      }>()
      const childResultGate = createDeferred<unknown>()
      const disposeSpy = vi.fn(async () => {
        childResultGate.reject(new Error('disposed child result rejected'))
      })

      const subExec = createCodexExecutor({
        runner: makeFakeRunner({ resolveMap: {} }),
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
        startSubagent: () => startGate.promise,
        trackExternalRef: () => {},
      })

      const acSub = new AbortController()
      const startPromise = subExec.start(
        makeExecReq({
          runId: 'run_abort_mid_sub',
          origin: 'user',
          permissionTier: 'workspace-write',
          accessMode: 'danger-full-access',
          signal: acSub.signal,
        }),
      )
      await flushAsync(2)
      acSub.abort(new Error('cancelled while startSubagent pending'))
      startGate.resolve({
        childId: 'child_mid_abort',
        result: childResultGate.promise,
        dispose: disposeSpy,
      })

      await expect(startPromise).rejects.toThrow(/cancelled during subagent start/i)
      await flushAsync(4)
      expect(disposeSpy).toHaveBeenCalledTimes(1)
      expect(unhandled).toEqual([])

      // B. Abort while resolveExecutable is awaiting -> never spawns CLI or subagent
      const resolveGate = createDeferred<string | null>()
      const runSpy = vi.fn(async () => ({
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
      }))
      const subagentSpy = vi.fn(async () => ({
        childId: 'never',
        result: Promise.resolve('never'),
        dispose: async () => {},
      }))
      const cliAbortExec = createCodexExecutor({
        runner: {
          resolveExecutable: () => resolveGate.promise,
          run: runSpy,
        } as unknown as SubprocessRunner,
        getEnginePath: () => undefined,
        hasSubagentProvider: () => true,
        startSubagent: subagentSpy,
        trackExternalRef: () => {},
      })

      const acCli = new AbortController()
      const cliStartPromise = cliAbortExec.start(
        makeExecReq({
          runId: 'run_abort_resolve',
          origin: 'user',
          permissionTier: 'workspace-write',
          accessMode: 'danger-full-access',
          signal: acCli.signal,
        }),
      )
      await flushAsync(2)
      acCli.abort(new Error('aborted during resolveExecutable'))
      resolveGate.resolve('codex')

      await expect(cliStartPromise).rejects.toThrow(/aborted before start/i)
      expect(runSpy).not.toHaveBeenCalled()
      expect(subagentSpy).not.toHaveBeenCalled()
    })

    it('Fix Round 1 #3: resolving cwd_allowlist (allow_and_add and allow_once) on agy workspace-write chains cleanly to approval without throwing and launches on replay', async () => {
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
              text: 'AGY chained launch ok',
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

      // 1. allow_and_add on cwd_allowlist -> chains to approval -> allow_once launches
      const outsideCwd1 = path.join(os.tmpdir(), 'dfy-outside-agy-1')
      const d1 = await manager.dispatchTask({
        title: 'AGY outside 1',
        prompt: 'edit outside 1',
        engine: 'agy',
        cwd: outsideCwd1,
        permissionTier: 'workspace-write',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      expect(d1.status).toBe('awaiting_allowlist')
      expect(d1.attention?.kind).toBe('cwd_allowlist')

      const chained1 = await manager.resolveAttention(d1.attention!.id, {
        decision: 'allow_and_add',
      })
      expect(chained1.kind).toBe('approval')
      expect(chained1.status).toBe('open')
      expect(testStore.store.table('attention_items').get(d1.attention!.id)?.status).toBe('resolved')
      expect(testStore.store.getSettings().allowlistRoots).toContain(outsideCwd1)
      expect(startedReqs).toHaveLength(0)

      const approved1 = await manager.resolveAttention(chained1.id, {
        decision: 'allow_once',
      })
      expect(approved1.status).toBe('resolved')
      await flushAsync()
      expect(startedReqs).toHaveLength(1)
      expect(startedReqs[0]!.cwd).toBe(outsideCwd1)
      expect(manager.getCard(d1.card.id)?.status).toBe('done')

      // 2. allow_once on cwd_allowlist (not persisted in allowlistRoots) -> chains to approval -> allow_once launches without re-prompting cwd
      const outsideCwd2 = path.join(os.tmpdir(), 'dfy-outside-agy-2')
      const d2 = await manager.dispatchTask({
        title: 'AGY outside 2',
        prompt: 'edit outside 2',
        engine: 'agy',
        cwd: outsideCwd2,
        permissionTier: 'workspace-write',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      expect(d2.status).toBe('awaiting_allowlist')

      const chained2 = await manager.resolveAttention(d2.attention!.id, {
        decision: 'allow_once',
      })
      expect(chained2.kind).toBe('approval')
      expect(testStore.store.getSettings().allowlistRoots).not.toContain(outsideCwd2)

      await manager.resolveAttention(chained2.id, { decision: 'allow_once' })
      await flushAsync()
      expect(startedReqs).toHaveLength(2)
      expect(startedReqs[1]!.cwd).toBe(outsideCwd2)
      expect(manager.getCard(d2.card.id)?.status).toBe('done')
    })

    it('Fix Round 1 #4: disposeAll() mid-startSubagentActivation disposes returned handle/activation and rejects; dispose()/cancel() does not flush deferred parent dispose until activation.result settles', async () => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason)
      }
      process.on('unhandledRejection', onUnhandled)
      cleanups.push(async () => {
        process.off('unhandledRejection', onUnhandled)
      })

      // A. disposeAll() while agents.resume is awaiting
      {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const ctx = new Context()
        const resumeGate = createDeferred<DshAgentHandle>()
        const resumedDisposeSpy = vi.fn(async () => {})

        ctx.provide('agents', {
          async create() {
            throw new Error('unexpected')
          },
          async resume() {
            return resumeGate.promise
          },
          get() {
            return undefined
          },
        })
        ctx.provide('subagents', {
          getProvider: () => ({ name: 'acp' }),
          async startActivation() {
            throw new Error('should not startActivation after disposeAll')
          },
        })

        const adapter = new DshRuntimeAdapter({
          ctx,
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getActiveStewardSessionId: () => 'steward_resume_1',
          getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
        })

        const actPromise = adapter.startSubagentActivation({
          provider: 'acp',
          label: 'dafeiyu:race_resume',
          cwd: testStore.paths.workspaceDir,
          prompt: 'hello',
          signal: new AbortController().signal,
        })
        await flushAsync(2)
        await adapter.disposeAll()

        resumeGate.resolve({
          agent: {
            session: { id: 'steward_resume_1' },
            async inject() {},
            async followup() {},
          },
          dispose: resumedDisposeSpy,
        })

        await expect(actPromise).rejects.toThrow(/disposed/i)
        expect(resumedDisposeSpy).toHaveBeenCalledTimes(1)
        expect(adapter.agentHandles.size).toBe(0)
      }

      // B. disposeAll() while subagents.startActivation is awaiting
      {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const ctx = new Context()
        const liveAgent = {
          session: { id: 'steward_live_b' },
          async inject() {},
          async followup() {},
        }
        const startGate = createDeferred<{
          childId: string
          result: Promise<unknown>
          dispose: () => Promise<void>
        }>()
        const childResultGate = createDeferred<unknown>()
        const childDisposeSpy = vi.fn(async () => {
          childResultGate.reject(new Error('child disposed on adapter shutdown'))
        })

        ctx.provide('agents', {
          async create() {
            return { agent: liveAgent, dispose: async () => {} }
          },
          get(sid: string) {
            return sid === 'steward_live_b' ? liveAgent : undefined
          },
        })
        ctx.provide('subagents', {
          getProvider: () => ({ name: 'acp' }),
          startActivation: () => startGate.promise,
        })

        const adapter = new DshRuntimeAdapter({
          ctx,
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getActiveStewardSessionId: () => 'steward_live_b',
          getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
        })

        const actPromise = adapter.startSubagentActivation({
          provider: 'acp',
          label: 'dafeiyu:race_start',
          cwd: testStore.paths.workspaceDir,
          prompt: 'hello',
          signal: new AbortController().signal,
        })
        await flushAsync(2)
        await adapter.disposeAll()

        startGate.resolve({
          childId: 'child_mid_dispose',
          result: childResultGate.promise,
          dispose: childDisposeSpy,
        })

        await expect(actPromise).rejects.toThrow(/disposed/i)
        await flushAsync(4)
        expect(childDisposeSpy).toHaveBeenCalledTimes(1)
        expect(unhandled).toEqual([])
      }

      // C. Calling act.dispose() / cancel() does NOT flush deferred parent handle.dispose() until activation.result settles
      {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const ctx = new Context()
        const parentDisposeSpy = vi.fn(async () => {})
        const liveAgents = new Map<string, any>()
        const childResultGate = createDeferred<unknown>()
        const childDisposeSpy = vi.fn(async () => {})

        ctx.provide('agents', {
          async create(opts: any) {
            const agent = {
              id: opts.sessionId,
              session: { id: opts.sessionId },
              async inject() {},
              async followup() {},
            }
            liveAgents.set(opts.sessionId, agent)
            return {
              agent,
              dispose: parentDisposeSpy,
            }
          },
          get(sid: string) {
            return liveAgents.get(sid)
          },
        })
        ctx.provide('subagents', {
          getProvider: () => ({ name: 'acp' }),
          async startActivation() {
            return {
              childId: 'child_cancel_unwind',
              result: childResultGate.promise,
              dispose: childDisposeSpy,
            }
          },
        })

        let activeSid: string | undefined
        const adapter = new DshRuntimeAdapter({
          ctx,
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getActiveStewardSessionId: () => activeSid,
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
          frozenPrompt: 'F1',
        })
        activeSid = seg1.sessionId

        const act = await adapter.startSubagentActivation({
          provider: 'acp',
          label: 'dafeiyu:cancel_unwind',
          cwd: testStore.paths.workspaceDir,
          prompt: 'work',
          signal: new AbortController().signal,
        })

        await bridge.archiveSession(seg1.sessionId)
        expect(parentDisposeSpy).not.toHaveBeenCalled()

        // Calling dispose() starts teardown while activation.result is still unwinding -> parent dispose MUST stay deferred!
        await act.dispose()
        expect(childDisposeSpy).toHaveBeenCalledTimes(1)
        expect(parentDisposeSpy).not.toHaveBeenCalled()

        // Only once activation.result settles does parent handle.dispose() run
        childResultGate.reject(new Error('cancelled unwind finished'))
        await expect(act.result).rejects.toThrow(/cancelled unwind finished/)
        expect(parentDisposeSpy).toHaveBeenCalledTimes(1)
      }
    })

    it('Fix Round 2: does not leak inFlightExternalRunIds on late onExternalRef after cancel/suspendOnLeaseLoss or late handle.externalRef after entry.settled during start()', async () => {
      // 1A. Late onExternalRef after cancelCard has completed releaseActiveEntry
      {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const adapter = new DshRuntimeAdapter({
          ctx: new Context(),
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
        })

        let capturedOnExternalRef: ((ref: string) => void) | undefined
        const registries = createDafeiyuRegistries()
        registries.executors.register({
          id: 'codex',
          label: 'Codex',
          probe: async () => ({ available: true }),
          start: async (req): Promise<ExecutorRunHandle> => {
            capturedOnExternalRef = req.onExternalRef
            return {
              runId: req.runId,
              result: new Promise<ExecutorRunResult>(() => {}),
            }
          },
          cancel: async () => {},
        })

        const manager = new TaskManager({
          store: testStore.store,
          registries,
          sentinel: new Sentinel(),
          trackExternalRef: (id, active) => adapter.trackExternalRunId(id, active),
        })

        const d = await manager.dispatchTask({
          title: 'Cancel late ref',
          prompt: 'run',
          engine: 'codex',
          cwd: testStore.paths.workspaceDir,
          permissionTier: 'readonly',
          origin: 'user',
          accessMode: 'workspace-write',
        })
        await manager.cancelCard(d.card.id)
        capturedOnExternalRef?.('thr_late_after_cancel')
        expect(adapter.inFlightExternalRunIds.size).toBe(0)
        expect(adapter.getExcludedExternalRunIds().has('thr_late_after_cancel')).toBe(false)
      }

      // 1B. Late onExternalRef emitted synchronously during executor.cancel triggered by suspendOnLeaseLoss
      {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const adapter = new DshRuntimeAdapter({
          ctx: new Context(),
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
        })

        let capturedOnExternalRef: ((ref: string) => void) | undefined
        const registries = createDafeiyuRegistries()
        registries.executors.register({
          id: 'codex',
          label: 'Codex',
          probe: async () => ({ available: true }),
          start: async (req): Promise<ExecutorRunHandle> => {
            capturedOnExternalRef = req.onExternalRef
            return {
              runId: req.runId,
              result: new Promise<ExecutorRunResult>(() => {}),
            }
          },
          cancel: async () => {
            // Simulate stdout flush emitting thread_id during termination after suspendOnLeaseLoss cleared refs
            capturedOnExternalRef?.('thr_late_on_suspend')
          },
        })

        const manager = new TaskManager({
          store: testStore.store,
          registries,
          sentinel: new Sentinel(),
          trackExternalRef: (id, active) => adapter.trackExternalRunId(id, active),
        })

        await manager.dispatchTask({
          title: 'Suspend late ref',
          prompt: 'run',
          engine: 'codex',
          cwd: testStore.paths.workspaceDir,
          permissionTier: 'readonly',
          origin: 'user',
          accessMode: 'workspace-write',
        })
        await manager.suspendOnLeaseLoss()
        expect(adapter.inFlightExternalRunIds.size).toBe(0)
        expect(adapter.getExcludedExternalRunIds().has('thr_late_on_suspend')).toBe(false)
      }

      // 2. executor.start() resolves with handle.externalRef AFTER entry.settled (cancel, timeout, dispose)
      for (const mode of ['cancel', 'timeout', 'dispose'] as const) {
        const testStore = await createTestStore()
        cleanups.push(testStore.cleanup)
        const adapter = new DshRuntimeAdapter({
          ctx: new Context(),
          store: testStore.store,
          isArchivedStewardSession: () => false,
          getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
        })

        const startEntered = createDeferred<void>()
        const startGate = createDeferred<ExecutorRunHandle>()
        const registries = createDafeiyuRegistries()
        registries.executors.register({
          id: 'codex',
          label: 'Codex',
          probe: async () => ({ available: true }),
          start: async () => {
            startEntered.resolve()
            return startGate.promise
          },
          cancel: async () => {},
        })

        const manager = new TaskManager({
          store: testStore.store,
          registries,
          sentinel: new Sentinel(),
          taskMaxWallMs: mode === 'timeout' ? 20 : 60_000,
          trackExternalRef: (id, active) => adapter.trackExternalRunId(id, active),
        })

        const cardRes = await manager.createCard({
          title: `Late handle ${mode}`,
          origin: 'manual',
          isCandidate: false,
        })
        const dispatchPromise = manager.dispatchTask({
          taskCardId: cardRes.card!.id,
          prompt: 'run',
          engine: 'codex',
          cwd: testStore.paths.workspaceDir,
          permissionTier: 'readonly',
          origin: 'user',
          accessMode: 'workspace-write',
        })
        await startEntered.promise

        if (mode === 'cancel') {
          await manager.cancelCard(cardRes.card!.id)
        } else if (mode === 'timeout') {
          await new Promise((r) => setTimeout(r, 45))
        } else {
          await manager.dispose()
        }

        const lateRef = `thr_late_handle_${mode}`
        startGate.resolve({
          runId: 'ignored',
          externalRef: lateRef,
          result: Promise.reject(new Error('late aborted')),
        })
        await dispatchPromise

        expect(adapter.inFlightExternalRunIds.size).toBe(0)
        expect(adapter.getExcludedExternalRunIds().has(lateRef)).toBe(false)
      }
    })

    it('returns cleanly without mutating storage or emitting events if suspended while executor.probe() is pending', async () => {
      const testStore = await createTestStore()
      cleanups.push(testStore.cleanup)

      const probeEntered = createDeferred<void>()
      const probeGate = createDeferred<{ available: boolean; reason?: string }>()
      const startSpy = vi.fn()
      const registries = createDafeiyuRegistries()
      registries.executors.register({
        id: 'codex',
        label: 'Codex',
        probe: async () => {
          probeEntered.resolve()
          return probeGate.promise
        },
        start: startSpy,
        cancel: async () => {},
      })

      const emittedEvents: unknown[] = []
      const manager = new TaskManager({
        store: testStore.store,
        registries,
        sentinel: new Sentinel(),
        onEvent: (evt) => {
          emittedEvents.push(evt)
        },
      })

      const created = await manager.createCard({
        title: 'Probe suspend guard',
        origin: 'manual',
        isCandidate: false,
      })
      const originalCard = created.card!

      const dispatchPromise = manager.dispatchTask({
        taskCardId: originalCard.id,
        prompt: 'Analyze repo',
        engine: 'codex',
        cwd: testStore.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })

      await probeEntered.promise
      await manager.suspendOnLeaseLoss()
      // Resolve probe as unavailable (would otherwise write engine_unavailable attention_item & emit event)
      probeGate.resolve({ available: false, reason: 'Missing binary' })

      const res = await dispatchPromise
      expect(res.status).toBe('rejected')
      expect(startSpy).not.toHaveBeenCalled()
      expect(testStore.store.table('attention_items').list()).toHaveLength(0)
      expect(testStore.store.table('task_runs').list()).toHaveLength(0)
      expect(emittedEvents).toHaveLength(0)
      expect(testStore.store.table('task_cards').get(originalCard.id)).toEqual(originalCard)
    })
  })
})
