import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExtensionRegistry } from '../src/host/registry.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import {
  createDefaultSettings,
  type AttentionItem,
  type SinkAdapter,
  type SinkConnection,
  type SinkEvent,
} from '../src/shared/schemas.js'
import {
  CredentialHelper,
  toSinkCredentialRef,
  type DshCredentialsService,
} from '../src/host/credentials.js'
import {
  SinkDispatcher,
  createMarkdownExportSink,
  createPanelSink,
  createWebhookSink,
  validateExportTargetDir,
  validateWebhookUrl,
} from '../src/host/sinks/index.js'

const cleanups: Array<() => Promise<void>> = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

async function createTestStore(
  settingsPatch: Partial<ReturnType<typeof createDefaultSettings>> = {},
): Promise<{ store: DafeiyuStore; dshHome: string; homeDir: string }> {
  const root = await makeTempDir('dafeiyu-sinks-')
  const dshHome = path.join(root, 'dsh-home')
  const homeDir = path.join(root, 'user-home')
  await fs.mkdir(dshHome, { recursive: true })
  await fs.mkdir(homeDir, { recursive: true })
  const paths = new DafeiyuPaths(dshHome)
  await paths.ensureLayout()
  const store = new DafeiyuStore(createInMemoryDomain(), paths)
  await store.updateSettings({
    timezone: 'UTC',
    quietHours: { start: '23:00', end: '08:00' },
    ...settingsPatch,
  })
  return { store, dshHome, homeDir }
}

function makeEvent(overrides: Partial<SinkEvent> = {}): SinkEvent {
  return {
    id: 'evt_1',
    kind: 'watcher.output',
    timestamp: '2026-12-16T12:00:00.000Z',
    title: 'Watcher update',
    summary: 'Something happened',
    watcherId: 'watcher-1',
    metadata: { status: 'actionable', runId: 'run_1' },
    ...overrides,
  }
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe('credentials helper', () => {
  it('formats POSIX sink credential refs deterministically', () => {
    expect(toSinkCredentialRef('conn-abc-1')).toBe('DAFEIYU_SINK_CONN_ABC_1')
    expect(toSinkCredentialRef('my.webhook:prod')).toBe('DAFEIYU_SINK_MY_WEBHOOK_PROD')
    expect(() => toSinkCredentialRef('   ')).toThrow()
  })

  it('wraps optional DshCredentialsService safely and validates ref names', async () => {
    const missingHelper = new CredentialHelper(() => undefined)
    expect(await missingHelper.resolve('DAFEIYU_SINK_TEST')).toBeUndefined()
    expect(await missingHelper.isConfigured('DAFEIYU_SINK_TEST')).toBe(false)
    await expect(missingHelper.unset('DAFEIYU_SINK_TEST')).resolves.toBeUndefined()
    await expect(missingHelper.set('DAFEIYU_SINK_TEST', 'secret')).rejects.toThrow(/unavailable/i)

    const store = new Map<string, string>()
    const svc: DshCredentialsService = {
      async resolve(ref) {
        const value = store.get(ref)
        return value !== undefined ? { value } : undefined
      },
      async describe(ref) {
        return { configured: store.has(ref) }
      },
      async set(ref, value) {
        store.set(ref, value)
      },
      async unset(ref) {
        store.delete(ref)
      },
    }

    const helper = new CredentialHelper(() => svc)
    await helper.set('DAFEIYU_SINK_CONN_1', 'tok-123')
    expect(await helper.isConfigured('DAFEIYU_SINK_CONN_1')).toBe(true)
    expect(await helper.resolve('DAFEIYU_SINK_CONN_1')).toBe('tok-123')
    await helper.unset('DAFEIYU_SINK_CONN_1')
    expect(await helper.isConfigured('DAFEIYU_SINK_CONN_1')).toBe(false)
    expect(await helper.resolve('DAFEIYU_SINK_CONN_1')).toBeUndefined()

    await expect(helper.resolve('invalid-ref')).rejects.toThrow()
    await expect(helper.set('123_INVALID', 'v')).rejects.toThrow()
  })
})

describe('panel sink', () => {
  it('treats digest and noop watcher outputs as soft updates without waking or deferring', async () => {
    const { store } = await createTestStore()
    const wakeSteward = vi.fn(async () => {})
    const createAttention = vi.fn(async (input) => ({
      id: 'att_1',
      status: 'open' as const,
      createdAt: '2026-12-16T12:00:00.000Z',
      ...input,
    }))

    const panel = createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward,
      createAttention,
      now: () => Date.parse('2026-12-16T12:00:00.000Z'),
    })

    await panel.deliver(
      makeEvent({ kind: 'watcher.output', metadata: { status: 'digest', runId: 'run_d' } }),
      { config: { notifyOn: 'always' } },
    )
    await panel.deliver(
      makeEvent({ kind: 'watcher.output', metadata: { status: 'noop', runId: 'run_n' } }),
      { config: { notifyOn: 'always' } },
    )
    await panel.deliver(
      makeEvent({ kind: 'watcher.output', metadata: { status: 'actionable', runId: 'run_a' } }),
      { config: { notifyOn: 'never' } },
    )

    expect(wakeSteward).not.toHaveBeenCalled()
    expect(createAttention).not.toHaveBeenCalled()
    expect(store.table('deferred_notifications').list()).toHaveLength(0)
  })

  it('wakes Steward for dot-companion actionable without creating AttentionItem, and creates AttentionItem for non-companion', async () => {
    const { store } = await createTestStore()
    const wakeSteward = vi.fn(async () => {})
    const created: AttentionItem[] = []
    const createAttention = vi.fn(async (input) => {
      const item: AttentionItem = {
        id: `att_${created.length + 1}`,
        status: 'open',
        createdAt: '2026-12-16T12:00:00.000Z',
        ...input,
      }
      created.push(item)
      await store.table('attention_items').put(item.id, item)
      return item
    })

    const panel = createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward,
      createAttention,
      now: () => Date.parse('2026-12-16T12:00:00.000Z'),
    })

    await panel.deliver(
      makeEvent({
        watcherId: 'dot-companion',
        title: 'Proactive nudge',
        summary: 'Want help wrapping up?',
        metadata: { status: 'actionable', runId: 'run_comp', isDotCompanion: true },
      }),
      { config: { isDotCompanion: true, notifyOn: 'actionable' } },
    )

    expect(wakeSteward).toHaveBeenCalledTimes(1)
    expect(wakeSteward).toHaveBeenLastCalledWith(expect.stringContaining('Proactive nudge'), {
      wake: true,
    })
    expect(createAttention).not.toHaveBeenCalled()

    await panel.deliver(
      makeEvent({
        watcherId: 'github-watch',
        title: 'CI broken',
        summary: 'Main branch failed',
        metadata: { status: 'actionable', runId: 'run_gh' },
      }),
      { config: { isDotCompanion: false, notifyOn: 'actionable' } },
    )

    expect(wakeSteward).toHaveBeenCalledTimes(2)
    expect(createAttention).toHaveBeenCalledTimes(1)
    expect(createAttention).toHaveBeenCalledWith({
      kind: 'watcher_actionable',
      title: 'CI broken',
      summary: 'Main branch failed',
      relatedId: 'github-watch',
      payload: { watcherId: 'github-watch', runId: 'run_gh' },
    })
  })

  it('defers notifications during quietHours (including per-watcher override) without calling wakeSteward', async () => {
    const { store } = await createTestStore({
      timezone: 'UTC',
      quietHours: { start: '23:00', end: '08:00' },
    })
    const wakeSteward = vi.fn(async () => {})
    const createAttention = vi.fn(async (input) => ({
      id: 'att_quiet',
      status: 'open' as const,
      createdAt: '2026-12-16T14:00:00.000Z',
      ...input,
    }))

    // 14:00 UTC is daytime globally, but inside per-watcher quietHoursOverride 13:00-15:00
    const panel = createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward,
      createAttention,
      now: () => Date.parse('2026-12-16T14:00:00.000Z'),
    })

    await panel.deliver(
      makeEvent({
        watcherId: 'w-override',
        title: 'Actionable during override quiet hours',
        metadata: { status: 'actionable', runId: 'run_ov' },
      }),
      {
        config: {
          notifyOn: 'actionable',
          quietHoursOverride: { start: '13:00', end: '15:00' },
        },
      },
    )

    expect(wakeSteward).not.toHaveBeenCalled()
    expect(createAttention).toHaveBeenCalledTimes(1)
    const deferred = store.table('deferred_notifications').list()
    expect(deferred).toHaveLength(1)
    expect(deferred[0]).toMatchObject({
      kind: 'watcher.output',
      title: 'Actionable during override quiet hours',
      relatedId: 'w-override',
      wakeSteward: true,
    })
  })

  it('handles daytime non-waking task.completed without deferring and respects quietHours on system task.completed', async () => {
    const { store } = await createTestStore({
      timezone: 'UTC',
      quietHours: { start: '23:00', end: '08:00' },
    })
    const wakeSteward = vi.fn(async () => {})
    const createAttention = vi.fn(async (input) => ({
      id: 'att_1',
      status: 'open' as const,
      createdAt: '2026-12-16T12:00:00.000Z',
      ...input,
    }))

    let currentMs = Date.parse('2026-12-16T12:00:00.000Z')
    const panel = createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward,
      createAttention,
      now: () => currentMs,
    })

    await panel.deliver(
      makeEvent({
        kind: 'task.completed',
        watcherId: undefined,
        taskCardId: 'card_sys_1',
        title: 'Background cleanup done',
        summary: 'Pruned old artifacts',
        metadata: undefined,
      }),
      { config: { isUserTaskCompletion: false } },
    )

    expect(wakeSteward).toHaveBeenCalledTimes(1)
    expect(wakeSteward).toHaveBeenLastCalledWith(expect.stringContaining('Background cleanup done'), {
      wake: false,
    })
    expect(store.table('deferred_notifications').list()).toHaveLength(0)

    // Now at 01:00 UTC (inside global quiet hours)
    currentMs = Date.parse('2026-12-17T01:00:00.000Z')
    await panel.deliver(
      makeEvent({
        kind: 'task.completed',
        watcherId: undefined,
        taskCardId: 'card_sys_2',
        title: 'Nightly system task',
        metadata: undefined,
      }),
      { config: { isUserTaskCompletion: false } },
    )

    expect(wakeSteward).toHaveBeenCalledTimes(1)
    const deferred = store.table('deferred_notifications').list()
    expect(deferred).toHaveLength(1)
    expect(deferred[0]).toMatchObject({
      kind: 'task.completed',
      relatedId: 'card_sys_2',
      wakeSteward: false,
    })
  })

  it('wakes Steward with wake=true for user task.completed and task.failed, and ignores recap.written', async () => {
    const { store } = await createTestStore()
    const wakeSteward = vi.fn(async () => {})
    const createAttention = vi.fn(async (input) => ({
      id: 'att_u',
      status: 'open' as const,
      createdAt: '2026-12-16T12:00:00.000Z',
      ...input,
    }))

    const panel = createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward,
      createAttention,
      now: () => Date.parse('2026-12-16T12:00:00.000Z'),
    })

    await panel.deliver(
      makeEvent({ kind: 'task.completed', taskCardId: 'card_user_1', watcherId: undefined }),
      { config: { isUserTaskCompletion: true } },
    )
    await panel.deliver(
      makeEvent({ kind: 'task.failed', taskCardId: 'card_fail_1', watcherId: undefined }),
      {},
    )
    await panel.deliver(
      makeEvent({ kind: 'recap.written', recapDate: '2026-12-16', watcherId: undefined }),
      {},
    )

    expect(wakeSteward).toHaveBeenCalledTimes(2)
    expect(wakeSteward).toHaveBeenNthCalledWith(1, expect.any(String), { wake: true })
    expect(wakeSteward).toHaveBeenNthCalledWith(2, expect.any(String), { wake: true })
  })
})

describe('markdown-export sink', () => {
  it('atomically overwrites YYYY-MM-DD.md on recap.written and writes watcher output files', async () => {
    const { dshHome, homeDir } = await createTestStore()
    const exportDir = await makeTempDir('dafeiyu-export-')
    const sink = createMarkdownExportSink({ dshHome, homeDir })

    await sink.deliver(
      makeEvent({
        kind: 'recap.written',
        recapDate: '2026-12-16',
        title: 'Daily Recap',
        markdown: '# Recap v1\nFirst draft\n',
      }),
      { config: { targetDir: exportDir } },
    )

    await sink.deliver(
      makeEvent({
        kind: 'recap.written',
        recapDate: '2026-12-16',
        title: 'Daily Recap',
        markdown: '# Recap v2\nUpdated draft\n',
      }),
      { config: { targetDir: exportDir } },
    )

    const files = await fs.readdir(exportDir)
    expect(files).toEqual(['2026-12-16.md'])
    expect(await fs.readFile(path.join(exportDir, '2026-12-16.md'), 'utf8')).toBe(
      '# Recap v2\nUpdated draft\n',
    )

    await sink.deliver(
      makeEvent({
        kind: 'watcher.output',
        watcherId: 'github-watch',
        timestamp: '2026-12-16T15:30:00.000Z',
        title: 'PR #42 ready',
        summary: 'Checks green',
        metadata: { status: 'actionable', runId: 'run_42' },
      }),
      { config: { targetDir: exportDir } },
    )

    const watcherOut = path.join(exportDir, 'watchers', 'github-watch', '2026-12-16-run_42.md')
    expect(await fs.readFile(watcherOut, 'utf8')).toBe('# PR #42 ready\n\nChecks green\n')
  })

  it('rejects relative paths, $DSH_HOME, ~/.ssh, and symlink escapes into sensitive directories', async () => {
    const { dshHome, homeDir } = await createTestStore()
    const sshDir = path.join(homeDir, '.ssh')
    await fs.mkdir(sshDir, { recursive: true })
    await fs.mkdir(path.join(dshHome, 'config'), { recursive: true })

    expect(() => validateExportTargetDir('relative/dir', { dshHome, homeDir })).toThrow()
    expect(() => validateExportTargetDir(dshHome, { dshHome, homeDir })).toThrow()
    expect(() =>
      validateExportTargetDir(path.join(dshHome, 'config'), { dshHome, homeDir }),
    ).toThrow()
    expect(() => validateExportTargetDir(homeDir, { dshHome, homeDir })).toThrow()
    expect(() => validateExportTargetDir(sshDir, { dshHome, homeDir })).toThrow()
    expect(() =>
      validateExportTargetDir(path.join(homeDir, '.aws', 'exports'), { dshHome, homeDir }),
    ).toThrow()
    expect(() =>
      validateExportTargetDir('/', { dshHome: '/dsh', homeDir: '/home/u', platform: 'linux' }),
    ).toThrow()
    expect(() =>
      validateExportTargetDir('C:\\Users\\u\\.ssh', {
        dshHome: 'C:\\Users\\u\\.dsh',
        homeDir: 'C:\\Users\\u',
        platform: 'win32',
      }),
    ).toThrow()

    // Symlink / junction escape test
    const outsideDir = await makeTempDir('dafeiyu-symlink-')
    const linkPath = path.join(outsideDir, 'ssh-link')
    await fs.symlink(sshDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')

    expect(() => validateExportTargetDir(linkPath, { dshHome, homeDir })).toThrow()

    const sink = createMarkdownExportSink({ dshHome, homeDir })
    await expect(
      sink.deliver(
        makeEvent({
          kind: 'recap.written',
          recapDate: '2026-12-16',
          markdown: '# Should not write\n',
        }),
        { config: { targetDir: linkPath } },
      ),
    ).rejects.toThrow()
  })
})

describe('webhook sink', () => {
  it('rejects non-http(s) URLs, URL userinfo, and unsafe headers/credentials without echoing secrets', async () => {
    expect(() => validateWebhookUrl('file:///etc/passwd')).toThrow()
    expect(() => validateWebhookUrl('javascript:alert(1)')).toThrow()
    expect(() => validateWebhookUrl('data:text/plain,hello')).toThrow()
    expect(validateWebhookUrl('https://example.com/hook').href).toBe('https://example.com/hook')

    const urlPassword = 'top-secret-url-password-123'
    try {
      validateWebhookUrl(`https://alice:${urlPassword}@hooks.example.com/hook`)
      expect.fail('Expected validateWebhookUrl to reject URL userinfo')
    } catch (err) {
      expect((err as Error).message).not.toContain(urlPassword)
      expect((err as Error).message).not.toContain('alice')
    }

    try {
      validateWebhookUrl(`https://alice:${urlPassword}@[invalid`)
      expect.fail('Expected validateWebhookUrl to reject malformed URL with userinfo')
    } catch (err) {
      expect((err as Error).message).not.toContain(urlPassword)
    }

    const fetchSpy = vi.fn<typeof globalThis.fetch>(async () => new Response('OK', { status: 200 }))
    const webhook = createWebhookSink({ fetchImpl: fetchSpy, retryDelaysMs: [1, 1] })
    const event = makeEvent()

    try {
      await webhook.deliver(event, {
        config: { url: `https://alice:${urlPassword}@hooks.example.com/hook` },
      })
      expect.fail('Expected webhook.deliver to reject URL userinfo')
    } catch (err) {
      expect((err as Error).message).not.toContain(urlPassword)
    }
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    await expect(
      webhook.deliver(event, {
        config: { url: 'https://hooks.example.test/ok', headerName: 'X-Bad\r\nHeader' },
      }),
    ).rejects.toThrow(/headerName/i)

    await expect(
      webhook.deliver(event, {
        config: { url: 'https://hooks.example.test/ok', headerName: '' },
      }),
    ).rejects.toThrow(/headerName/i)

    for (const badCred of ['tok-secret\r\nX-Injected: 1', 'tok-secret\0null']) {
      try {
        await webhook.deliver(event, {
          config: { url: 'https://hooks.example.test/ok' },
          credential: badCred,
        })
        expect.fail('Expected webhook.deliver to reject unsafe credential')
      } catch (err) {
        const msg = (err as Error).message
        expect(msg).not.toContain('tok-secret')
        expect(msg).not.toContain('X-Injected')
      }
    }
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  it('injects credential into Authorization or custom headerName, retries on 503/network error, and scrubs secrets', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    let attempt = 0
    const secret = 'super-secret-token-xyz-999'

    const fetchImpl = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      attempt += 1
      requests.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      })
      if (attempt === 1) {
        throw new Error(`socket hang up while sending ${secret}`)
      }
      if (attempt === 2) {
        return new Response('Service Unavailable', { status: 503 })
      }
      return new Response('OK', { status: 200 })
    })

    const webhook = createWebhookSink({ fetchImpl, retryDelaysMs: [1, 1], timeoutMs: 2000 })
    const event = makeEvent()
    await webhook.deliver(event, {
      config: { url: 'https://hooks.example.test/dafeiyu', headerName: 'X-Api-Key' },
      credential: secret,
    })

    expect(attempt).toBe(3)
    expect(requests[0]?.headers['X-Api-Key']).toBe(secret)
    expect(requests[0]?.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(requests[0]!.body)).toMatchObject({ id: event.id, kind: event.kind })

    // Default Authorization header when headerName is omitted
    const defaultRequests: Array<{ headers: Record<string, string> }> = []
    const defaultFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      defaultRequests.push({ headers: (init?.headers ?? {}) as Record<string, string> })
      return new Response('OK', { status: 200 })
    })
    const defaultHeaderWebhook = createWebhookSink({ fetchImpl: defaultFetch, retryDelaysMs: [1, 1] })
    await defaultHeaderWebhook.deliver(event, {
      config: { url: 'https://hooks.example.test/default-auth' },
      credential: secret,
    })
    expect(defaultRequests[0]?.headers.Authorization).toBe(secret)

    // 400 must NOT retry
    let badCalls = 0
    const badFetch = vi.fn<typeof globalThis.fetch>(async () => {
      badCalls += 1
      return new Response(`Bad request ${secret}`, { status: 400 })
    })
    const noRetryWebhook = createWebhookSink({ fetchImpl: badFetch, retryDelaysMs: [1, 1] })
    await expect(
      noRetryWebhook.deliver(event, {
        config: { url: 'https://hooks.example.test/fail' },
        credential: secret,
      }),
    ).rejects.toThrow(/400/)
    expect(badCalls).toBe(1)

    // Thrown error after exhausted retries must NEVER contain credential value
    const leakyFetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error(`ECONNREFUSED header=${secret}`)
    })
    const leakyWebhook = createWebhookSink({
      fetchImpl: leakyFetch,
      retryDelaysMs: [1, 1],
      timeoutMs: 500,
    })
    try {
      await leakyWebhook.deliver(event, {
        config: { url: 'https://hooks.example.test/leak' },
        credential: secret,
      })
      expect.fail('Expected webhook.deliver to throw')
    } catch (err) {
      const msg = (err as Error).message
      expect(msg).not.toContain(secret)
      expect(msg).toContain('[REDACTED]')
    }
  })

  it('aborts request after timeoutMs', async () => {
    const fetchImpl = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )

    const webhook = createWebhookSink({
      fetchImpl,
      retryDelaysMs: [1, 1],
      timeoutMs: 25,
    })

    await expect(
      webhook.deliver(makeEvent(), {
        config: { url: 'https://hooks.example.test/slow' },
      }),
    ).rejects.toThrow(/abort/i)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
})

describe('SinkDispatcher', () => {
  it('isolates single-sink failures, scrubs credentials in error output, and routes non-watcher events via globalEventRoutes', async () => {
    const { store, dshHome, homeDir } = await createTestStore({
      timezone: 'UTC',
      quietHours: { start: '00:00', end: '23:59' }, // quiet hours active
      globalEventRoutes: {
        'recap.written': ['conn-broken', 'conn-export'],
      },
    })

    const exportDir = await makeTempDir('dafeiyu-disp-export-')
    const secret = 'secret-bearer-token-456'

    const creds: DshCredentialsService = {
      async resolve(ref) {
        return ref === 'DAFEIYU_SINK_CONN_BROKEN' ? { value: secret } : undefined
      },
      async describe(ref) {
        return { configured: ref === 'DAFEIYU_SINK_CONN_BROKEN' }
      },
      async set() {},
      async unset() {},
    }

    const brokenConn: SinkConnection = {
      id: 'conn-broken',
      sinkId: 'failing-sink',
      label: 'Broken Webhook',
      config: {},
      credentialRef: 'DAFEIYU_SINK_CONN_BROKEN',
      enabled: true,
    }
    const exportConn: SinkConnection = {
      id: 'conn-export',
      sinkId: 'markdown-export',
      label: 'Daily Notes',
      config: { targetDir: exportDir },
      enabled: true,
    }
    await store.table('sink_connections').put(brokenConn.id, brokenConn)
    await store.table('sink_connections').put(exportConn.id, exportConn)

    const registry = createExtensionRegistry<SinkAdapter>('sink')
    const wakeSteward = vi.fn(async () => {})
    const createAttention = vi.fn(async (input) => ({
      id: 'att_disp',
      status: 'open' as const,
      createdAt: '2026-12-16T12:00:00.000Z',
      ...input,
    }))

    registry.register(
      createPanelSink({
        store,
        getSettings: () => store.getSettings(),
        wakeSteward,
        createAttention,
        now: () => Date.parse('2026-12-16T12:00:00.000Z'),
      }),
    )
    registry.register(createMarkdownExportSink({ dshHome, homeDir }))
    registry.register({
      id: 'failing-sink',
      label: 'Failing Sink',
      async deliver(_event, opts) {
        throw new Error(`Failed with credential ${opts.credential}`)
      },
    })

    const dispatcher = new SinkDispatcher({
      store,
      registry,
      credentials: new CredentialHelper(() => creds),
      now: () => Date.parse('2026-12-16T12:00:00.000Z'),
    })

    const recapEvent = makeEvent({
      kind: 'recap.written',
      recapDate: '2026-12-16',
      title: 'Daily Recap',
      markdown: '# Recap Content\n',
      watcherId: undefined,
      metadata: undefined,
    })

    // describeWouldDo has zero side effects and no credential leakage
    const wouldDo = dispatcher.describeWouldDo(recapEvent, {})
    expect(wouldDo.join('\n')).toContain('sink:Broken Webhook (failing-sink): deliver recap.written')
    expect(wouldDo.join('\n')).toContain('sink:Daily Notes (markdown-export): deliver recap.written')
    expect(wouldDo.join('\n')).not.toContain(secret)

    // External markdown-export still runs during quietHours even though panel is deferred on waking events
    const result = await dispatcher.dispatch(recapEvent, {})
    expect(result.delivered).toEqual(['panel', 'conn-export'])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.connectionId).toBe('conn-broken')
    expect(result.errors[0]?.error).not.toContain(secret)
    expect(result.errors[0]?.error).toContain('[REDACTED]')
    expect(await fs.readFile(path.join(exportDir, '2026-12-16.md'), 'utf8')).toBe(
      '# Recap Content\n',
    )

    // Also verify watcher.output during quietHours defers panel yet delivers external markdown-export
    const watcherEvent = makeEvent({
      kind: 'watcher.output',
      watcherId: 'github-watch',
      title: 'Quiet-hours alert',
      summary: 'Urgent PR',
      metadata: { status: 'actionable', runId: 'run_q1' },
    })

    const watcherWouldDo = dispatcher.describeWouldDo(watcherEvent, {
      bindings: [{ connectionId: 'conn-export', events: ['watcher.output'] }],
      notifyOn: 'actionable',
    })
    expect(watcherWouldDo).toContain('panel: create AttentionItem (watcher_actionable)')
    expect(watcherWouldDo).toContain('panel: defer notification (quiet hours)')
    expect(watcherWouldDo).toContain('sink:Daily Notes (markdown-export): deliver watcher.output')

    const watcherRes = await dispatcher.dispatch(watcherEvent, {
      bindings: [{ connectionId: 'conn-export', events: ['watcher.output'] }],
      notifyOn: 'actionable',
    })
    expect(watcherRes.delivered).toEqual(['panel', 'conn-export'])
    expect(wakeSteward).not.toHaveBeenCalled()
    expect(store.table('deferred_notifications').list()).toHaveLength(1)
    expect(
      await fs.readFile(
        path.join(exportDir, 'watchers', 'github-watch', '2026-12-16-run_q1.md'),
        'utf8',
      ),
    ).toBe('# Quiet-hours alert\n\nUrgent PR\n')
  })

  it('isolates panel.deliver and credentials.resolve failures so sibling sinks still deliver', async () => {
    const { store, dshHome, homeDir } = await createTestStore()
    const exportDir = await makeTempDir('dafeiyu-disp-isolate-')

    const badRefConn: SinkConnection = {
      id: 'conn-bad-cred',
      sinkId: 'markdown-export',
      label: 'Bad Cred',
      config: { targetDir: exportDir },
      credentialRef: 'bad-invalid-ref',
      enabled: true,
    }
    const goodConn: SinkConnection = {
      id: 'conn-good',
      sinkId: 'markdown-export',
      label: 'Good Export',
      config: { targetDir: exportDir },
      enabled: true,
    }
    await store.table('sink_connections').put(badRefConn.id, badRefConn)
    await store.table('sink_connections').put(goodConn.id, goodConn)

    const registry = createExtensionRegistry<SinkAdapter>('sink')
    registry.register({
      id: 'panel',
      label: 'Broken Panel',
      async deliver() {
        throw new Error('panel boom')
      },
    })
    registry.register(createMarkdownExportSink({ dshHome, homeDir }))

    const dispatcher = new SinkDispatcher({
      store,
      registry,
      credentials: new CredentialHelper(() => undefined),
    })

    const recapEvent = makeEvent({
      kind: 'recap.written',
      recapDate: '2026-12-16',
      title: 'Isolated Recap',
      markdown: '# Isolated OK\n',
      watcherId: undefined,
      metadata: undefined,
    })

    const res = await dispatcher.dispatch(recapEvent, {
      bindings: [
        { connectionId: 'conn-bad-cred', events: ['recap.written'] },
        { connectionId: 'conn-good', events: ['recap.written'] },
      ],
    })

    expect(res.delivered).toEqual(['conn-good'])
    expect(res.errors).toEqual([
      { connectionId: 'panel', error: 'panel boom' },
      { connectionId: 'conn-bad-cred', error: expect.stringMatching(/Invalid POSIX CredentialRef/i) },
    ])
    expect(await fs.readFile(path.join(exportDir, '2026-12-16.md'), 'utf8')).toBe('# Isolated OK\n')
  })
})
