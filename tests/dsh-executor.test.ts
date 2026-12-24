import { describe, expect, it, vi } from 'vitest'
import { PRESET_WORKER_READONLY, PRESET_WORKER_WRITE } from '../src/shared/constants.js'
import type { ExecutorRunRequest } from '../src/shared/schemas.js'
import { createDshExecutor, type DshSessionRunner } from '../src/host/executors/dsh-executor.js'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeReq(overrides: Partial<ExecutorRunRequest> = {}): ExecutorRunRequest {
  const ac = new AbortController()
  return {
    runId: 'run_1',
    taskCardId: 'tc_1',
    prompt: 'Inspect repo status',
    cwd: '/workspace/app',
    permissionTier: 'readonly',
    origin: 'user',
    signal: ac.signal,
    ...overrides,
  }
}

describe('DshExecutor', () => {
  it('selects PRESET_WORKER_READONLY vs PRESET_WORKER_WRITE and returns succeeded result with externalRef', async () => {
    const createWorkerSession = vi
      .fn<DshSessionRunner['createWorkerSession']>()
      .mockResolvedValueOnce({ sessionId: 'sess_ro' })
      .mockResolvedValueOnce({ sessionId: 'sess_rw' })

    const sendAndWait = vi
      .fn<DshSessionRunner['sendAndWait']>()
      .mockResolvedValueOnce({
        sessionId: 'sess_ro',
        text: 'Readonly summary complete.',
        usage: {
          inputTokens: 100,
          cachedTokens: 20,
          outputTokens: 30,
          billableEquivalentTokens: 112,
        },
      })
      .mockResolvedValueOnce({
        sessionId: 'sess_rw',
        text: 'Write task complete.',
        usage: null,
      })

    const runner: DshSessionRunner = {
      createWorkerSession,
      sendAndWait,
      cancelSession: vi.fn(async () => {}),
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner)
    expect(executor.id).toBe('dsh')
    expect(await executor.probe()).toEqual({ available: true })

    const roHandle = await executor.start(makeReq({ runId: 'run_ro', permissionTier: 'readonly' }))
    expect(roHandle.externalRef).toBe('sess_ro')
    expect(createWorkerSession).toHaveBeenNthCalledWith(1, {
      presetId: PRESET_WORKER_READONLY,
      cwd: '/workspace/app',
      title: expect.any(String),
    })

    const roResult = await roHandle.result
    expect(roResult).toEqual({
      outcome: 'succeeded',
      text: 'Readonly summary complete.',
      usage: {
        inputTokens: 100,
        cachedTokens: 20,
        outputTokens: 30,
        billableEquivalentTokens: 112,
      },
      externalRef: 'sess_ro',
    })

    const rwHandle = await executor.start(makeReq({ runId: 'run_rw', permissionTier: 'workspace-write' }))
    expect(rwHandle.externalRef).toBe('sess_rw')
    expect(createWorkerSession).toHaveBeenNthCalledWith(2, {
      presetId: PRESET_WORKER_WRITE,
      cwd: '/workspace/app',
      title: expect.any(String),
    })

    const rwResult = await rwHandle.result
    expect(rwResult).toEqual({
      outcome: 'succeeded',
      text: 'Write task complete.',
      usage: null,
      externalRef: 'sess_rw',
    })
  })

  it('parses trailing fenced dafeiyu-needs-input JSON block into needs_input outcome', async () => {
    const runner: DshSessionRunner = {
      createWorkerSession: vi.fn(async () => ({ sessionId: 'sess_q' })),
      sendAndWait: vi
        .fn<DshSessionRunner['sendAndWait']>()
        .mockResolvedValueOnce({
          sessionId: 'sess_q',
          text: [
            'Here is some context:',
            '```ts',
            'const x = 1',
            '```',
            '',
            '```dafeiyu-needs-input',
            '{ "question": "Which branch should I target?" }',
            '```',
            '  ',
          ].join('\r\n'),
          usage: null,
        })
        .mockResolvedValueOnce({
          sessionId: 'sess_q',
          text: [
            '```dafeiyu-needs-input',
            '{ "question": "Earlier example should be ignored" }',
            '```',
            '',
            'Actually I figured it out on my own.',
          ].join('\n'),
          usage: null,
        })
        .mockResolvedValueOnce({
          sessionId: 'sess_q',
          text: ['```dafeiyu-needs-input', '{not valid json', '```'].join('\n'),
          usage: null,
        }),
      cancelSession: vi.fn(async () => {}),
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner)

    const h1 = await executor.start(makeReq({ runId: 'r1' }))
    expect(await h1.result).toEqual({
      outcome: 'needs_input',
      questionText: 'Which branch should I target?',
      text: expect.stringContaining('Which branch should I target?'),
      usage: null,
      externalRef: 'sess_q',
    })

    const h2 = await executor.start(makeReq({ runId: 'r2' }))
    expect((await h2.result).outcome).toBe('succeeded')

    const h3 = await executor.start(makeReq({ runId: 'r3' }))
    expect((await h3.result).outcome).toBe('succeeded')
  })

  it('aborts sendAndWait, forwards cancelSession, and handles pre-start/in-flight cancellation', async () => {
    const createDeferred1 = createDeferred<{ sessionId: string }>()
    const sendDeferred = createDeferred<{ text: string; usage: null; sessionId: string }>()
    let observedSignal: AbortSignal | undefined

    const cancelSession = vi.fn(async () => {})
    const runner: DshSessionRunner = {
      createWorkerSession: vi
        .fn<DshSessionRunner['createWorkerSession']>()
        .mockResolvedValueOnce({ sessionId: 'sess_1' })
        .mockImplementationOnce(() => createDeferred1.promise),
      sendAndWait: vi.fn(async (_sessionId, _prompt, signal) => {
        observedSignal = signal
        signal.addEventListener(
          'abort',
          () => {
            sendDeferred.reject(new Error('Aborted'))
          },
          { once: true },
        )
        return sendDeferred.promise
      }),
      cancelSession,
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner)

    // In-flight cancel via executor.cancel
    const handle = await executor.start(makeReq({ runId: 'run_cancel_1' }))
    expect(observedSignal?.aborted).toBe(false)

    await executor.cancel('run_cancel_1')
    expect(observedSignal?.aborted).toBe(true)
    expect(cancelSession).toHaveBeenCalledWith('sess_1')
    await expect(handle.result).rejects.toThrow()

    // Idempotent cancel on already settled or unknown run
    await expect(executor.cancel('run_cancel_1')).resolves.toBeUndefined()
    await expect(executor.cancel('unknown_run')).resolves.toBeUndefined()

    // Cancel while createWorkerSession is still in flight
    const startPromise = executor.start(makeReq({ runId: 'run_cancel_2' }))
    await executor.cancel('run_cancel_2')
    createDeferred1.resolve({ sessionId: 'sess_2' })
    await expect(startPromise).rejects.toThrow()
    expect(cancelSession).toHaveBeenCalledWith('sess_2')
  })

  it('invokes session lifecycle hooks around sendAndWait and delegates pruneSession', async () => {
    const events: string[] = []
    const runner: DshSessionRunner = {
      createWorkerSession: vi.fn(async () => {
        events.push('create')
        return { sessionId: 'sess_hook' }
      }),
      sendAndWait: vi.fn(async () => {
        events.push('send')
        return { sessionId: 'sess_hook', text: 'done', usage: null }
      }),
      cancelSession: vi.fn(async () => {}),
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner, {
      onSessionStart: async (info) => {
        events.push(`start:${info.sessionId}:${info.origin}:${info.permissionTier}`)
      },
      onSessionEnd: async (sessionId) => {
        events.push(`end:${sessionId}`)
      },
    })

    const handle = await executor.start(
      makeReq({ runId: 'run_h', origin: 'system', permissionTier: 'readonly' }),
    )
    await handle.result
    expect(events).toEqual([
      'create',
      'start:sess_hook:system:readonly',
      'send',
      'end:sess_hook',
    ])

    await executor.pruneSession?.('sess_hook')
    expect(runner.archiveOrDisposeSession).toHaveBeenCalledWith('sess_hook')
  })

  it('cleans up parent AbortSignal listener on normal completion and handles parent abort', async () => {
    const sendDeferred = createDeferred<{ text: string; usage: null; sessionId: string }>()
    const cancelSession = vi.fn(async () => {})
    const runner: DshSessionRunner = {
      createWorkerSession: vi.fn(async () => ({ sessionId: 'sess_sig' })),
      sendAndWait: vi.fn(async () => sendDeferred.promise),
      cancelSession,
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner)
    const ac1 = new AbortController()
    const removeSpy = vi.spyOn(ac1.signal, 'removeEventListener')
    const h1 = await executor.start(makeReq({ runId: 'run_sig_1', signal: ac1.signal }))
    sendDeferred.resolve({ text: 'ok', usage: null, sessionId: 'sess_sig' })
    await h1.result
    expect(removeSpy).toHaveBeenCalledTimes(1)

    const ac2 = new AbortController()
    const d2 = createDeferred<{ text: string; usage: null; sessionId: string }>()
    vi.mocked(runner.sendAndWait).mockImplementationOnce(async (_sid, _prompt, signal) => {
      signal.addEventListener('abort', () => d2.reject(new Error('Parent aborted')), { once: true })
      return d2.promise
    })
    const h2 = await executor.start(makeReq({ runId: 'run_sig_2', signal: ac2.signal }))
    ac2.abort()
    await expect(h2.result).rejects.toThrow()
    expect(cancelSession).toHaveBeenCalledWith('sess_sig')
  })

  it('routes L1 verificationOnly dsh tasks to PRESET_WORKER_WRITE while keeping L0 on PRESET_WORKER_READONLY', async () => {
    const startEvents: Array<{ sessionId: string; permissionTier: string; verificationOnly?: boolean }> = []
    const createWorkerSession = vi
      .fn<DshSessionRunner['createWorkerSession']>()
      .mockResolvedValueOnce({ sessionId: 'sess_l0' })
      .mockResolvedValueOnce({ sessionId: 'sess_l1' })
    const runner: DshSessionRunner = {
      createWorkerSession,
      sendAndWait: vi.fn(async (sessionId) => ({ sessionId, text: 'ok', usage: null })),
      cancelSession: vi.fn(async () => {}),
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner, {
      onSessionStart: (info) => {
        startEvents.push({
          sessionId: info.sessionId,
          permissionTier: info.permissionTier,
          verificationOnly: info.verificationOnly,
        })
      },
    })

    const l0 = await executor.start(makeReq({ runId: 'run_l0', permissionTier: 'readonly' }))
    await l0.result
    expect(createWorkerSession).toHaveBeenNthCalledWith(1, {
      presetId: PRESET_WORKER_READONLY,
      cwd: '/workspace/app',
      title: expect.any(String),
    })

    const l1 = await executor.start(
      makeReq({ runId: 'run_l1', permissionTier: 'readonly', verificationOnly: true }),
    )
    await l1.result
    expect(createWorkerSession).toHaveBeenNthCalledWith(2, {
      presetId: PRESET_WORKER_WRITE,
      cwd: '/workspace/app',
      title: expect.any(String),
    })

    expect(startEvents).toEqual([
      { sessionId: 'sess_l0', permissionTier: 'readonly', verificationOnly: undefined },
      { sessionId: 'sess_l1', permissionTier: 'readonly', verificationOnly: true },
    ])
  })

  it('rejects empty/whitespace worker output instead of marking the task succeeded', async () => {
    const runner: DshSessionRunner = {
      createWorkerSession: vi.fn(async () => ({ sessionId: 'sess_empty' })),
      sendAndWait: vi.fn(async () => ({ sessionId: 'sess_empty', text: '   \n\t  ', usage: null })),
      cancelSession: vi.fn(async () => {}),
      archiveOrDisposeSession: vi.fn(async () => {}),
    }

    const executor = createDshExecutor(runner)
    const handle = await executor.start(makeReq({ runId: 'run_empty_output' }))
    await expect(handle.result).rejects.toThrow(/empty output/i)
  })
})
