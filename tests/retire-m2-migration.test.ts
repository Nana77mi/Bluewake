import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityPool } from '../src/host/activity-pool.js'
import DafeiyuService from '../src/host/index.js'
import { m3DomainSchemas } from '../src/host/m3-storage.js'
import { RecapManager } from '../src/host/recaps.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain, dafeiyuDomainSchemas } from '../src/host/storage.js'
import { isInQuietHours } from '../src/host/time-utils.js'
import { createDefaultCompanionMeta, createDefaultProactivityState } from '../src/shared/m3-schemas.js'
import { createDefaultSettings } from '../src/shared/schemas.js'
import { createTempDshHome } from './setup.js'

const ROOT_DIR = process.cwd()

interface RegisteredRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth?: unknown
  handler: (req: IncomingMessage, res: ServerResponse) => unknown
}

function createFakeWeb() {
  const routes: RegisteredRoute[] = []
  const service = {
    register(route: RegisteredRoute) {
      routes.push(route)
      return () => {
        const i = routes.indexOf(route)
        if (i !== -1) routes.splice(i, 1)
      }
    },
  }
  async function dispatch(method: string, url: string, body?: unknown) {
    const pathname = url.split('?')[0]!
    const exact = routes.find((r) => r.kind === 'exact' && r.path === pathname)
    const prefix = routes
      .filter((r) => r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(`${r.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0]
    const route = exact ?? prefix
    if (!route) return { status: 404, json: null, text: 'Not found' }

    const req = new EventEmitter() as unknown as IncomingMessage
    ;(req as any).method = method
    ;(req as any).url = url
    ;(req as any).readableEnded = false
    ;(req as any).destroy = () => {}
    ;(req as any).headers = {
      host: '127.0.0.1:3080',
      'x-dafeiyu-csrf': '1',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    }

    let statusCode = 200
    const chunks: Buffer[] = []
    let finished = false
    const res = {
      get statusCode() {
        return statusCode
      },
      set statusCode(c: number) {
        statusCode = c
      },
      get headersSent() {
        return finished
      },
      get writableEnded() {
        return finished
      },
      setHeader() {},
      getHeader() {
        return undefined
      },
      end(chunk?: string | Uint8Array) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk))
        }
        finished = true
        return this
      },
    } as unknown as ServerResponse

    const p = Promise.resolve(route.handler(req, res))
    queueMicrotask(() => {
      if (body !== undefined) {
        req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
      }
      ;(req as any).readableEnded = true
      req.emit('end')
    })
    await p
    const text = Buffer.concat(chunks).toString('utf8')
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    return { status: statusCode, json, text }
  }
  return { routes, service, dispatch }
}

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

function createMiniReact() {
  let stateSlots: any[] = []
  let stateCursor = 0
  let refSlots: any[] = []
  let refCursor = 0
  let memoSlots: Array<{ deps?: unknown[]; value: unknown }> = []
  let memoCursor = 0
  let effectSlots: Array<{ deps?: unknown[]; fn: () => (() => void) | void; cleanup?: () => void }> = []
  let effectCursor = 0
  let mountedComp: ((p: any) => any) | null = null
  let mountedProps: any = {}
  let latestTree: any = null

  function reset() {
    for (const ef of effectSlots) {
      try {
        ef.cleanup?.()
      } catch {}
    }
    stateSlots = []
    refSlots = []
    memoSlots = []
    effectSlots = []
    mountedComp = null
    latestTree = null
  }

  function renderNode(node: any): any {
    if (node == null || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(renderNode)
    if (typeof node.type === 'function') {
      return renderNode(node.type(node.props ?? {}))
    }
    if (node.props && 'children' in node.props) {
      return {
        ...node,
        props: {
          ...node.props,
          children: renderNode(node.props.children),
        },
      }
    }
    return node
  }

  function rerender() {
    if (!mountedComp) return
    stateCursor = 0
    refCursor = 0
    memoCursor = 0
    effectCursor = 0
    latestTree = renderNode(mountedComp(mountedProps))
    for (let i = 0; i < effectCursor; i += 1) {
      const slot = effectSlots[i]!
      if (slot && (slot as any).pending) {
        ;(slot as any).pending = false
        slot.cleanup?.()
        const cleanup = slot.fn()
        slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      }
    }
  }

  const react = {
    Fragment: ({ children }: any) => children,
    createElement(type: any, props: any, ...children: any[]) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return {
        type,
        props: { ...(props ?? {}), ...(flat !== undefined ? { children: flat } : {}) },
      }
    },
    useState(init: any) {
      const idx = stateCursor++
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof init === 'function' ? init() : init
      }
      const setState = (next: any) => {
        const val = typeof next === 'function' ? next(stateSlots[idx]) : next
        if (!Object.is(val, stateSlots[idx])) {
          stateSlots[idx] = val
          rerender()
        }
      }
      return [stateSlots[idx], setState]
    },
    useRef(init: any) {
      const idx = refCursor++
      if (!(idx in refSlots)) refSlots[idx] = { current: init }
      return refSlots[idx]
    },
    useMemo(fn: () => any, deps?: unknown[]) {
      const idx = memoCursor++
      const prev = memoSlots[idx]
      const changed = !prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps![i]))
      if (changed) {
        const value = fn()
        memoSlots[idx] = { deps, value }
        return value
      }
      return prev.value
    },
    useCallback(fn: any, deps?: unknown[]) {
      return react.useMemo(() => fn, deps)
    },
    useEffect(fn: () => (() => void) | void, deps?: unknown[]) {
      const idx = effectCursor++
      const prev = effectSlots[idx]
      const changed = !prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps![i]))
      if (changed) {
        effectSlots[idx] = { deps, fn, cleanup: prev?.cleanup }
        ;(effectSlots[idx] as any).pending = true
      }
    },
    useSyncExternalStore(subscribe: any, getSnapshot: any) {
      const [, setTick] = react.useState(0)
      react.useEffect(() => subscribe(() => setTick((x: number) => x + 1)), [subscribe])
      return getSnapshot()
    },
  }

  function findAll(pred: (n: any) => boolean, node: any = latestTree, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const c of node) findAll(pred, c, out)
      return out
    }
    if (pred(node)) out.push(node)
    if (node.props?.children !== undefined) findAll(pred, node.props.children, out)
    return out
  }

  return {
    react,
    mount(comp: (p: any) => any, props: any = {}) {
      reset()
      mountedComp = comp
      mountedProps = props
      rerender()
    },
    unmount: reset,
    findAll,
  }
}

describe('Retire M2 Compatibility View: Lossless Migration, Unified History, Error Recovery & Hygiene', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.doUnmock('react')
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  it('Phase 2: auto-migrates persisted legacy_m2 users to companion without enabling unauthorized sources or deleting legacy data files', async () => {
    const temp = await createTempDshHome('dsh-retire-m2-mig-')
    cleanups.push(temp.cleanup)

    // Pre-seed legacy Markdown memory file on disk
    const paths = new DafeiyuPaths(temp.dshHome)
    await paths.ensureLayout()
    const userMdPath = path.join(paths.memoryDir, 'USER.md')
    await fs.writeFile(userMdPath, '# User Profile\n- Prefers concise Chinese status summaries.\n', 'utf8')

    // Pre-seed shared persistent storage with legacy_m2 state + M2 segments + M2 task cards + M3 memories/commitments
    const storage = createSharedPersistentStorage()
    const m2Meta = {
      schemaVersion: 1 as const,
      onboarded: true,
      settings: createDefaultSettings({
        displayName: '大肥鱼',
        timezone: 'Asia/Shanghai',
      }),
    }
    storage.getTableMap('dafeiyu_v1', 'meta').set('plugin', m2Meta)
    storage.getTableMap('dafeiyu_v1', 'segments').set('seg_m2_1', {
      id: 'seg_m2_1',
      seq: 1,
      sessionId: 'sess_m2_legacy_1',
      status: 'archived',
      createdAt: '2026-12-20T08:00:00.000Z',
      archivedAt: '2026-12-21T08:00:00.000Z',
      compactionCount: 0,
      turnCount: 4,
    })
    storage.getTableMap('dafeiyu_v1', 'task_cards').set('tc_m2_1', {
      id: 'tc_m2_1',
      title: 'Historical M2 task',
      description: 'Keep intact on disk',
      status: 'todo',
      priority: 'normal',
      engine: 'dsh',
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:00:00.000Z',
      tags: [],
    })

    const m3Meta = createDefaultCompanionMeta()
    m3Meta.mode = 'legacy_m2'
    m3Meta.onboarded = true
    m3Meta.userDisplayName = '少爷'
    m3Meta.replyStyle = { preset: 'direct_calm', customNote: '先给结论' }
    m3Meta.checkIntervalMinutes = 30
    m3Meta.proactiveContactLevel = 'quiet'
    m3Meta.sourceConsent = { dsh: true, codex: false, agy: false, github: false, folder: false }
    m3Meta.globalBgProactiveEnabled = true
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', m3Meta)
    storage.getTableMap('dafeiyu_m3_v1', 'proactivity_state').set('state', createDefaultProactivityState())
    storage.getTableMap('dafeiyu_m3_v1', 'memories').set('mem_keep_1', {
      id: 'mem_keep_1',
      layer: 'user',
      canonicalKey: 'user:title',
      title: '称呼',
      summary: '喜欢被称呼为少爷',
      content: '喜欢被称呼为少爷',
      category: 'identity',
      status: 'active',
      locked: true,
      confidence: 1,
      userConfirmed: true,
      provenance: [{ sourceKind: 'user_chat', sourceRef: 'chat:1', observedAt: '2026-12-20T10:00:00.000Z', confidence: 1 }],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:00:00.000Z',
    })
    storage.getTableMap('dafeiyu_m3_v1', 'commitments').set('cmt_keep_1', {
      id: 'cmt_keep_1',
      title: '跟进采集脚本',
      description: '出现报错时提醒',
      state: 'active',
      sourceScopes: ['dsh'],
      keywords: ['采集'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:00:00.000Z',
    })

    const ctx = new Context()
    const web = createFakeWeb()
    const createdSessions: string[] = []
    const handles = new Map<string, any>()
    ctx.provide('storageDomain', storage.service)
    ctx.provide('homePaths', { resolveDshHome: () => temp.dshHome })
    ctx.provide('webServer', web.service)
    ctx.provide('agents', {
      async create(opts: any) {
        createdSessions.push(opts.sessionId)
        const agent = {
          id: opts.sessionId,
          session: { id: opts.sessionId, header: { sandbox: 'workspace-write' } },
          ctx: new Context(),
          status: 'idle',
          async inject() {},
          async followup() {},
          async cancel() {},
        }
        if (opts.setup) await opts.setup(agent.ctx, agent)
        const handle = { agent, async dispose() { handles.delete(opts.sessionId) } }
        handles.set(opts.sessionId, handle)
        return handle
      },
      async resume(opts: any) {
        return this.create({ ...opts, sessionId: opts.resumeSessionId })
      },
      get: (sid: string) => handles.get(sid)?.agent,
    })
    ctx.provide('sessionData', {
      async open(id: string) {
        if (id === 'sess_m2_legacy_1') {
          return {
            async readEvents() {
              return [
                { seq: 1, type: 'user/message', source: { kind: 'user' }, content: [{ type: 'text', text: '旧版历史问题：检查同步状态' }], time: '2026-12-20T08:01:00.000Z' },
                { seq: 2, type: 'assistant/message', content: [{ type: 'text', text: '旧版历史回复：同步状态正常。' }], time: '2026-12-20T08:01:10.000Z' },
              ]
            },
            async close() {},
          }
        }
        return { async readEvents() { return [] }, async close() {} }
      },
    })
    ctx.provide('sessionQuery', {
      async filterSessions() {
        return []
      },
      async readSession(id: string) {
        if (id === 'sess_m2_legacy_1') {
          return {
            session: { id, title: 'Legacy M2 Session' },
            events: [
              { seq: 1, type: 'user/message', content: [{ type: 'text', text: '旧版历史问题：检查同步状态' }], time: '2026-12-20T08:01:00.000Z' },
              { seq: 2, type: 'assistant/message', content: [{ type: 'text', text: '旧版历史回复：同步状态正常。' }], time: '2026-12-20T08:01:10.000Z' },
            ],
          }
        }
        return { session: { id }, events: [] }
      },
    })

    const fiber = ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })
    const svc = (ctx as any).dafeiyu as DafeiyuService

    // 1. Auto-migrated to companion & persisted on storage
    expect(svc.getCompanionMode()).toBe('companion')
    const persistedMeta = storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').get('companion') as any
    expect(persistedMeta.mode).toBe('companion')

    // 2. Preserved exact authorization boundaries (NEVER enables unauthorized sources!)
    expect(persistedMeta.sourceConsent).toEqual({
      dsh: true,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    })
    expect(persistedMeta.globalBgProactiveEnabled).toBe(true)
    expect(persistedMeta.userDisplayName).toBe('少爷')
    expect(persistedMeta.replyStyle).toEqual({ preset: 'direct_calm', customNote: '先给结论' })
    expect(persistedMeta.checkIntervalMinutes).toBe(30)
    expect(persistedMeta.proactiveContactLevel).toBe('quiet')

    // 3. Companion session restored & background heartbeat active
    expect(createdSessions.length).toBeGreaterThanOrEqual(1)
    expect(svc.companion.getActiveSegment()).not.toBeNull()
    expect((svc as any).companionHeartbeatTimer).not.toBeNull()

    // 4. All historical memories, commitments, M2 records & disk files remain untouched
    expect(svc.m3Store.table('memories').get('mem_keep_1')?.summary).toBe('喜欢被称呼为少爷')
    expect(svc.m3Store.table('commitments').get('cmt_keep_1')?.state).toBe('active')
    expect(svc.store.table('segments').get('seg_m2_1')?.sessionId).toBe('sess_m2_legacy_1')
    expect(svc.store.table('task_cards').get('tc_m2_1')?.title).toBe('Historical M2 task')
    expect(await fs.readFile(userMdPath, 'utf8')).toContain('Prefers concise Chinese status summaries.')

    // 5. Legacy M2 history is seamlessly readable through unified companion history API
    const historyRes = await web.dispatch('GET', '/__dafeiyu/companion/history?limit=20')
    expect(historyRes.status).toBe(200)
    expect(historyRes.json.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          segmentSource: 'm2',
          role: 'user',
          text: expect.stringContaining('旧版历史问题：检查同步状态'),
        }),
        expect.objectContaining({
          segmentSource: 'm2',
          role: 'assistant',
          text: expect.stringContaining('旧版历史回复：同步状态正常'),
        }),
      ]),
    )
  })

  it('Phase 2: legacy_m2 user with background follow-ups disabled stays disabled after auto-migration', async () => {
    const temp = await createTempDshHome('dsh-retire-m2-noauth-')
    cleanups.push(temp.cleanup)

    const storage = createSharedPersistentStorage()
    const m3Meta = createDefaultCompanionMeta()
    m3Meta.mode = 'legacy_m2'
    m3Meta.onboarded = true
    m3Meta.sourceConsent = { dsh: false, codex: false, agy: false, github: false, folder: false }
    m3Meta.globalBgProactiveEnabled = false
    storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').set('companion', m3Meta)

    const ctx = new Context()
    const handles = new Map<string, any>()
    ctx.provide('storageDomain', storage.service)
    ctx.provide('homePaths', { resolveDshHome: () => temp.dshHome })
    ctx.provide('agents', {
      async create(opts: any) {
        const agent = {
          id: opts.sessionId,
          session: { id: opts.sessionId, header: { sandbox: 'workspace-write' } },
          ctx: new Context(),
          status: 'idle',
          async inject() {},
          async followup() {},
          async cancel() {},
        }
        if (opts.setup) await opts.setup(agent.ctx, agent)
        const handle = { agent, async dispose() { handles.delete(opts.sessionId) } }
        handles.set(opts.sessionId, handle)
        return handle
      },
      async resume(opts: any) {
        return this.create({ ...opts, sessionId: opts.resumeSessionId })
      },
      get: (sid: string) => handles.get(sid)?.agent,
    })

    const fiber = ctx.plugin(DafeiyuService)
    await fiber
    cleanups.push(async () => {
      await fiber.dispose()
    })

    const persisted = storage.getTableMap('dafeiyu_m3_v1', 'companion_meta').get('companion') as any
    expect(persisted.mode).toBe('companion')
    expect(persisted.globalBgProactiveEnabled).toBe(false)
    expect(persisted.sourceConsent).toEqual({
      dsh: false,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    })
  })

  it('Phase 3: renders calm Retry & Diagnostics card on companion error without silently reverting to legacy M2, and recovers on Retry', async () => {
    const mini = createMiniReact()
    vi.doMock('react', () => mini.react)
    vi.resetModules()

    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    let failCompanion = true
    const okState = {
      mode: 'companion',
      onboarded: true,
      activeSegmentId: 'cmp_recovered_1',
      segmentsCount: 1,
      unreadCount: 0,
      sourceConsent: { dsh: false, codex: false, agy: false, github: false, folder: false },
      globalBgProactiveEnabled: false,
      legacyWorkspace: { workspaceId: null, hidden: true, archived: false },
      kbConfig: { enabled: false, mode: 'readonly', writeAuthorized: false },
      resumedFromDisk: false,
      replyStyle: { preset: 'warm_concise' },
      checkIntervalMinutes: 60,
      proactiveContactLevel: 'balanced',
      dailyProactiveMessageCap: 5,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
      memoryDistill: { enabled: false, dailyTokenCap: 50000 },
      uiPrefs: { panelOpen: true, panelWidthPx: 340, showTechDetails: false },
      checkTelemetry: { notifiedToday: 0, activeChecking: false },
      budgetStatus: { proactiveUsed: 0, proactiveCap: 250000, distillUsed: 0, distillCap: 50000 },
    }

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        if (failCompanion) {
          return new Response(
            JSON.stringify({ error: 'service_unavailable', code: 'service_unavailable', message: 'Host warming up' }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify(okState), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(
          JSON.stringify({
            onboarded: true,
            lease: { isOwner: true, instanceId: 'i1', current: { pid: 1234 } },
            activeSegment: null,
            segments: [],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false, followUps: [], timeline: [], telemetry: {} }), {
        status: 200,
      })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    expect(store.getEffectiveMode()).toBe('companion')
    expect(store.getSnapshot().companionUnavailable).toBe(true)

    const Main = createCompanionMain(store, {
      getOptionalService: (() => ({
        retain: () => ({ id: 'cmp_recovered_1', release: () => {} }),
      })) as any,
    })
    mini.mount(Main, {
      SessionProvider: ({ children }: any) => children,
      renderSlot: () => mini.react.createElement('div', { 'data-testid': 'live-chat' }, 'chat'),
    })

    // Shows calm error card with Retry, Recover & Diagnostics (never reverts to M2)
    expect(mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-error-card')).toHaveLength(1)
    expect(mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-retry-btn')).toHaveLength(1)
    expect(mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-recover-btn')).toHaveLength(1)
    expect(mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-diagnostics')).toHaveLength(1)

    // Host recovers -> clicking Retry mounts live companion conversation cleanly
    failCompanion = false
    const retryBtn = mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-retry-btn')[0]!
    await retryBtn.props.onClick()
    await new Promise((r) => setTimeout(r, 10))

    expect(mini.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-error-card')).toHaveLength(0)
    expect(mini.findAll((n) => n.props?.['data-testid'] === 'live-chat')).toHaveLength(1)

    mini.unmount()
    store.dispose()
  })

  it('Phase 2 race safety: client store triggers unified legacy history load even if refreshCompanionState resolves before bootstrap refresh', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')

    let historyCalls = 0
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify({
            mode: 'companion',
            onboarded: true,
            activeSegmentId: 'cmp_only_1',
            segmentsCount: 1,
            unreadCount: 0,
            sourceConsent: { dsh: false, codex: false, agy: false, github: false, folder: false },
            globalBgProactiveEnabled: false,
            legacyWorkspace: { workspaceId: null, hidden: true, archived: false },
            kbConfig: { enabled: false, mode: 'readonly', writeAuthorized: false },
            resumedFromDisk: false,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(
          JSON.stringify({
            onboarded: true,
            lease: { isOwner: true, instanceId: 'i1', current: { pid: 100 } },
            activeSegment: null,
            segments: [
              {
                id: 'seg_m2_1',
                seq: 1,
                sessionId: 'sess_m2_legacy_1',
                status: 'archived',
                createdAt: '2026-12-20T00:00:00Z',
                compactionCount: 0,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.includes('/__dafeiyu/companion/history')) {
        historyCalls += 1
        return new Response(
          JSON.stringify({
            messages: [
              {
                id: 'm1',
                segmentId: 'seg_m2_1',
                segmentSeq: 1,
                segmentSource: 'm2',
                seq: 1,
                role: 'user',
                text: 'Legacy message',
              },
            ],
            hasMore: false,
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })

    // Companion state resolves BEFORE bootstrap (segmentsCount=1, bootstrap=null)
    await store.refreshCompanionState()
    expect(historyCalls).toBe(0)

    // Bootstrap arrives later with legacy M2 segment -> history auto-loads!
    await store.refresh()
    await new Promise((r) => setTimeout(r, 15))
    expect(historyCalls).toBe(1)
    expect(store.getSnapshot().companionHistory).toHaveLength(1)
    expect(store.getSnapshot().companionHistory[0]?.segmentSource).toBe('m2')
    store.dispose()
  })

  it('Phase 1: enforces 4-way locale parity and zero internal M1/M2/M3/compat jargon across EN/ZH files and client fallbacks', async () => {
    const { FALLBACK_EN, FALLBACK_ZH } = await import('../src/client/api.js')
    const enJson = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'locale/en.json'), 'utf8'))
    const zhJson = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'locale/zh.json'), 'utf8'))

    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }

    const enFlat = flatten(enJson)
    const zhFlat = flatten(zhJson)
    const enKeys = Object.keys(enFlat).sort()
    expect(Object.keys(zhFlat).sort()).toEqual(enKeys)
    expect(Object.keys(FALLBACK_EN).sort()).toEqual(enKeys)
    expect(Object.keys(FALLBACK_ZH).sort()).toEqual(enKeys)

    const forbidden = /\bM[123](?:\.5)?\b|legacy_m2|兼容视图|兼容模式|旧版工作区|遗留工作区|旧版工作台/i
    for (const [label, table] of [
      ['locale/en.json', enFlat],
      ['locale/zh.json', zhFlat],
      ['FALLBACK_EN', FALLBACK_EN],
      ['FALLBACK_ZH', FALLBACK_ZH],
    ] as const) {
      for (const [k, v] of Object.entries(table)) {
        expect(v, `Forbidden term in ${label}["${k}"]: ${v}`).not.toMatch(forbidden)
      }
    }
  })

  it('preserves quiet-hours time-utils and read-only historical RecapManager support', async () => {
    // Overnight quiet hours 23:00-08:00 in Asia/Shanghai (UTC+8)
    // 2026-12-20T15:30:00Z = 23:30 Asia/Shanghai -> in quiet hours
    expect(isInQuietHours({ start: '23:00', end: '08:00' }, 'Asia/Shanghai', Date.parse('2026-12-20T15:30:00Z'))).toBe(true)
    // 2026-12-20T04:00:00Z = 12:00 Asia/Shanghai -> outside quiet hours
    expect(isInQuietHours({ start: '23:00', end: '08:00' }, 'Asia/Shanghai', Date.parse('2026-12-20T04:00:00Z'))).toBe(false)
    // Equal start/end -> disabled
    expect(isInQuietHours({ start: '00:00', end: '00:00' }, 'UTC', Date.parse('2026-12-20T15:30:00Z'))).toBe(false)

    // Read-only historical recap reading still works for companion tool `dafeiyu_read_recap`
    const temp = await createTempDshHome('dsh-recap-ro-')
    cleanups.push(temp.cleanup)
    const paths = new DafeiyuPaths(temp.dshHome)
    await paths.ensureLayout()
    const store = new DafeiyuStore(createInMemoryDomain(), paths)
    const recaps = new RecapManager({ store, pool: new ActivityPool(store) })
    await fs.writeFile(path.join(paths.recapsDir, '2026-12-18.md'), '# Recap\n\n- Saved item.\n', 'utf8')
    const readRes = await recaps.read('2026-12-18')
    expect(readRes.markdown).toContain('Saved item.')

    // Regression: source_cursors record written after first-scan error (missing or null cursor) must parse cleanly on reboot
    const { sourceCursorSchema } = await import('../src/shared/schemas.js')
    expect(
      sourceCursorSchema.safeParse({
        sourceId: 'dsh',
        scopeKey: 'global',
        updatedAt: '2026-12-29T03:25:10.605Z',
        lastItemCount: 0,
        lastError: 'transient source read error',
      }).success,
    ).toBe(true)
    expect(
      sourceCursorSchema.safeParse({
        sourceId: 'dsh',
        scopeKey: 'global',
        cursor: null,
        updatedAt: '2026-12-29T03:25:10.605Z',
        lastItemCount: 0,
        lastError: 'transient source read error',
      }).success,
    ).toBe(true)
  })
})
