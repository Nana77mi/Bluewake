import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { M3_DEFAULTS } from '../src/shared/constants.js'
import { API_PREFIX } from '../src/shared/constants.js'
import { DshRuntimeAdapter, createDshUserMessage, type DshWebRoute } from '../src/host/adapter.js'
import { CompanionRuntime } from '../src/host/companion-runtime.js'
import { registerDafeiyuHttpRoutes, type DafeiyuHttpHost } from '../src/host/http.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { Sentinel } from '../src/host/sentinel.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'

interface MockAgentRecord {
  sessionId: string
  origin?: string
  cwd?: string
  title?: string
  preset?: string
  agent: any
  disposed: boolean
  followups: unknown[]
  injects: unknown[]
  preExecuteHandlers: Array<(...args: any[]) => any>
  approvalHandlers: Array<(...args: any[]) => any>
  toolsGuards: Array<(exec: any) => unknown>
  systemPromptSections: Array<{ name: string; order: number; text: string | (() => string); complete?: boolean }>
}

function makeMockCtx(opts?: {
  resumeImpl?: (args: any) => Promise<any>
  createImpl?: (args: any) => Promise<any>
  liveSessions?: Map<string, any>
  coldSessions?: Map<string, { events: unknown[]; throwOnRead?: boolean; closed?: boolean }>
  workspacesByPath?: Map<string, { id: string; title?: string; path: string }>
  workspacesByTitle?: Array<{ id: string; title: string; path: string }>
}) {
  const agentsMap = new Map<string, MockAgentRecord>()
  const createCalls: any[] = []
  const resumeCalls: any[] = []
  const presetMountCalls: any[] = []
  const resolveByPathCalls: string[] = []
  const openColdCalls: Array<{ sessionId: string; opts?: unknown }> = []
  const closedColdIds: string[] = []
  const services = new Map<string, unknown>()

  function buildAgentRecord(params: {
    sessionId: string
    origin?: string
    cwd?: string
    title?: string
    preset?: string
    setup?: (agentCtx: any, agent?: any) => Promise<void> | void
  }) {
    const emitter = new EventEmitter()
    const preExecuteHandlers: Array<(...args: any[]) => any> = []
    const approvalHandlers: Array<(...args: any[]) => any> = []
    const toolsGuards: Array<(exec: any) => unknown> = []
    const systemPromptSections: Array<{
      name: string
      order: number
      text: string | (() => string)
      complete?: boolean
    }> = []
    const followups: unknown[] = []
    const injects: unknown[] = []

    const session = {
      id: params.sessionId,
      header: {
        origin: params.origin,
        cwd: params.cwd,
        agentPreset: params.preset,
        sandbox: 'workspace-write',
      },
      events: [] as unknown[],
      getEvents() {
        return this.events
      },
    }

    const toolsSvc = {
      register: () => () => {},
      guard: (fn: (exec: any) => unknown) => {
        toolsGuards.push(fn)
        return () => {
          const idx = toolsGuards.indexOf(fn)
          if (idx !== -1) toolsGuards.splice(idx, 1)
        }
      },
    }

    const systemPromptSvc = {
      section: (s: { name: string; order: number; text: string | (() => string); complete?: boolean }) => {
        systemPromptSections.push(s)
        return () => {}
      },
      getSectionOrder: () => 10,
    }

    const agentServices = new Map<string, unknown>([
      ['tools', toolsSvc],
      ['systemPrompt', systemPromptSvc],
    ])

    const agentCtx = {
      get: (name: string) => agentServices.get(name),
      on: (event: string, listener: (...args: any[]) => any) => {
        if (event === 'tools/pre-execute') preExecuteHandlers.push(listener)
        if (event === 'approval/request') approvalHandlers.push(listener)
        emitter.on(event, listener)
        return () => {
          emitter.off(event, listener)
        }
      },
      emit: (event: string, ...args: any[]) => {
        emitter.emit(event, ...args)
      },
      plugin: () => {},
      effect: (fn: () => () => void) => {
        const d = fn()
        return () => d()
      },
    }

    const agent = {
      session,
      ctx: agentCtx,
      options: {},
      status: 'idle',
      async followup(msg: unknown) {
        followups.push(msg)
      },
      async inject(msg: unknown) {
        injects.push(msg)
      },
      async cancel() {},
    }

    const record: MockAgentRecord = {
      sessionId: params.sessionId,
      origin: params.origin,
      cwd: params.cwd,
      title: params.title,
      preset: params.preset,
      agent,
      disposed: false,
      followups,
      injects,
      preExecuteHandlers,
      approvalHandlers,
      toolsGuards,
      systemPromptSections,
    }

    return { record, agentCtx, agent }
  }

  const agentsService = {
    async create(args: any) {
      createCalls.push(args)
      if (opts?.createImpl) return opts.createImpl(args)
      const { record, agentCtx, agent } = buildAgentRecord({
        sessionId: args.sessionId,
        origin: args.meta?.origin,
        cwd: args.meta?.cwd,
        title: args.meta?.title,
        preset: args.meta?.agentPreset,
      })
      if (args.setup) {
        await args.setup(agentCtx, agent)
      }
      agentsMap.set(args.sessionId, record)
      return {
        agent,
        async dispose() {
          record.disposed = true
          agentsMap.delete(args.sessionId)
        },
      }
    },
    async resume(args: any) {
      resumeCalls.push(args)
      if (opts?.resumeImpl) return opts.resumeImpl(args)
      const sid = args.resumeSessionId ?? args.sessionId
      const { record, agentCtx, agent } = buildAgentRecord({
        sessionId: sid,
        origin: 'side',
        cwd: args.meta?.cwd,
      })
      if (args.setup) {
        await args.setup(agentCtx, agent)
      }
      agentsMap.set(sid, record)
      return {
        agent,
        async dispose() {
          record.disposed = true
          agentsMap.delete(sid)
        },
      }
    },
    get(sessionId: string) {
      return agentsMap.get(sessionId)?.agent
    },
  }

  const agentPresetsService = {
    async mount(agentCtx: any, presetId: string) {
      presetMountCalls.push({ agentCtx, presetId })
    },
  }

  const sessionsService = {
    get(sessionId: string) {
      return opts?.liveSessions?.get(sessionId)
    },
  }

  const sessionDataService = {
    async open(sessionId: string, openOpts?: { mode?: 'read' | 'write' }) {
      openColdCalls.push({ sessionId, opts: openOpts })
      const entry = opts?.coldSessions?.get(sessionId)
      if (!entry) {
        throw new Error(`Cold session "${sessionId}" not found`)
      }
      return {
        async readEvents() {
          if (entry.throwOnRead) {
            throw new Error(`Corrupt zstd stream for "${sessionId}"`)
          }
          return entry.events
        },
        async close() {
          entry.closed = true
          closedColdIds.push(sessionId)
        },
      }
    },
  }

  const workspaceRegistryService = {
    async resolveByPath(dirPath: string) {
      resolveByPathCalls.push(dirPath)
      return opts?.workspacesByPath?.get(dirPath)
    },
    async create(dirPath: string, title?: string) {
      throw new Error(`Unexpected workspaceRegistry.create(${dirPath}, ${title}) in M3 companion mode`)
    },
    list() {
      return opts?.workspacesByTitle ?? []
    },
  }

  services.set('agents', agentsService)
  services.set('agentPresets', agentPresetsService)
  services.set('sessions', sessionsService)
  services.set('sessionData', sessionDataService)
  services.set('workspaceRegistry', workspaceRegistryService)

  const ctx = {
    get: (name: string) => services.get(name),
    on: () => () => {},
  } as any

  return {
    ctx,
    agentsMap,
    createCalls,
    resumeCalls,
    presetMountCalls,
    resolveByPathCalls,
    openColdCalls,
    closedColdIds,
  }
}

function createHarness(opts?: Parameters<typeof makeMockCtx>[0] & {
  systemPromptText?: string
  isLeaseOwner?: () => boolean
  getModelRef?: () => { provider: string; model: string; reasoningEffort?: string } | undefined
  registerCompanionTools?: (agentCtx: any, sessionId: string) => () => void
  onSegmentRotated?: (info: any) => void
  onUnreadChanged?: (count: number) => void
}) {
  const mock = makeMockCtx(opts)
  const dshHome = path.join(os.tmpdir(), 'dafeiyu-m3-test-home')
  const paths = new DafeiyuPaths(dshHome)
  const legacyStore = new DafeiyuStore(createInMemoryDomain(), paths)
  const m3Store = new M3Store(createInMemoryM3Domain())
  const sentinel = new Sentinel()

  const adapter = new DshRuntimeAdapter({
    ctx: mock.ctx,
    store: legacyStore,
    isArchivedStewardSession: () => false,
    getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
  })

  const companionCwd = path.join(paths.root, 'companion')
  const runtime = new CompanionRuntime({
    m3Store,
    legacyStore,
    adapter,
    companionCwd,
    legacyWorkspaceDir: paths.workspaceDir,
    sentinel,
    isLeaseOwner: opts?.isLeaseOwner ?? (() => true),
    getLeaseOwnerPid: () => 4242,
    getAllowlistRoots: () => [companionCwd],
    getSystemPromptText: () => opts?.systemPromptText ?? '你是大肥鱼，用户的独立常驻伙伴。',
    getModelRef: opts?.getModelRef,
    registerCompanionTools: opts?.registerCompanionTools,
    mountZeroPresetSupport: async () => {},
    onSegmentRotated: opts?.onSegmentRotated,
    onUnreadChanged: opts?.onUnreadChanged,
  })

  return {
    ...mock,
    paths,
    companionCwd,
    legacyStore,
    m3Store,
    adapter,
    sentinel,
    runtime,
  }
}

async function invokeRoute(
  routes: DshWebRoute[],
  method: string,
  rawUrl: string,
  opts?: { headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; json: any; raw: string }> {
  const pathname = new URL(rawUrl, 'http://localhost').pathname
  const route =
    routes.find((r) => r.kind === 'exact' && r.path === pathname) ??
    routes
      .filter((r) => r.kind === 'prefix' && pathname.startsWith(r.path))
      .sort((a, b) => b.path.length - a.path.length)[0]

  if (!route) {
    throw new Error(`No route matched ${method} ${rawUrl}`)
  }

  const req = new EventEmitter() as any
  req.method = method
  req.url = rawUrl
  req.headers = {
    host: '127.0.0.1:4123',
    ...(opts?.headers ?? {}),
  }

  let status = 200
  const headers: Record<string, unknown> = {}
  const chunks: Buffer[] = []
  let resolveDone!: () => void
  const done = new Promise<void>((r) => {
    resolveDone = r
  })

  const res = {
    headersSent: false,
    writableEnded: false,
    get statusCode() {
      return status
    },
    set statusCode(val: number) {
      status = val
    },
    setHeader(k: string, v: unknown) {
      headers[k.toLowerCase()] = v
    },
    writeHead(s: number, h?: Record<string, unknown>) {
      status = s
      if (h) {
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v
      }
      this.headersSent = true
    },
    end(payload?: unknown) {
      if (payload !== undefined) {
        chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8'))
      }
      this.headersSent = true
      this.writableEnded = true
      resolveDone()
    },
  } as any

  const handlerPromise = Promise.resolve(route.handler(req, res))
  if (opts?.body !== undefined) {
    const serialized = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)
    req.emit('data', Buffer.from(serialized, 'utf8'))
  }
  req.emit('end')
  await Promise.all([handlerPromise, done])

  const raw = Buffer.concat(chunks).toString('utf8')
  let json: any = null
  try {
    json = raw ? JSON.parse(raw) : null
  } catch {
    json = null
  }
  return { status, json, raw }
}

describe('M3 Companion Runtime (Task 2)', () => {
  it('creates initial origin:side segment with zero-preset setup and never touches dafeiyu_v1.segments', async () => {
    const registerSpy = vi.fn(() => vi.fn())
    const h = createHarness({ registerCompanionTools: registerSpy })

    const res = await h.runtime.ensureActiveSession()
    expect(res.resumed).toBe(false)
    expect(res.recoveryError).toBeUndefined()
    expect(res.segment).not.toBeNull()
    expect(res.segment?.seq).toBe(1)
    expect(res.segment?.origin).toBe('side')
    expect(res.segment?.status).toBe('active')

    expect(h.createCalls).toHaveLength(1)
    expect(h.createCalls[0].meta).toMatchObject({
      cwd: h.companionCwd,
      origin: 'side',
    })
    expect(h.createCalls[0].meta.agentPreset).toBeUndefined()
    expect(h.presetMountCalls).toHaveLength(0)
    expect(registerSpy).toHaveBeenCalledTimes(1)

    const rec = h.agentsMap.get(res.segment!.sessionId)!
    expect(rec.toolsGuards.length).toBeGreaterThanOrEqual(1)
    expect(rec.preExecuteHandlers.length).toBeGreaterThanOrEqual(1)
    expect(rec.approvalHandlers.length).toBeGreaterThanOrEqual(1)
    expect(rec.systemPromptSections.length).toBeGreaterThanOrEqual(1)

    // Root tool cua_run_code must be denied by mounted companion guard
    const guardReason = rec.toolsGuards[0]!({
      name: 'cua_run_code',
      arguments: { code: 'echo hi' },
      sessionId: res.segment!.sessionId,
      agent: rec.agent,
    })
    expect(typeof guardReason).toBe('string')

    expect(h.m3Store.getCompanionMeta().activeCompanionSegmentId).toBe(res.segment!.id)
    expect(h.legacyStore.table('segments').list()).toHaveLength(0)
  })

  it('serializes 5 concurrent ensureActiveSession() calls on cold restart via single-flight mutex', async () => {
    let releaseResume!: () => void
    const gate = new Promise<void>((r) => {
      releaseResume = r
    })

    const h = createHarness({
      resumeImpl: async (args) => {
        await gate
        const sid = args.resumeSessionId
        const agentCtx = {
          get: () => ({
            guard: () => () => {},
            section: () => () => {},
            getSectionOrder: () => 10,
          }),
          on: () => () => {},
          plugin: () => {},
          effect: (fn: () => () => void) => fn(),
        }
        const agent = {
          session: { id: sid, header: { origin: 'side', sandbox: 'workspace-write' }, events: [] },
          ctx: agentCtx,
          followup: async () => {},
          inject: async () => {},
        }
        if (args.setup) {
          await args.setup(agentCtx, agent)
        }
        return { agent, dispose: async () => {} }
      },
    })

    await h.m3Store.table('companion_segments').put('cmp_existing', {
      id: 'cmp_existing',
      seq: 1,
      sessionId: 'cmp_existing',
      origin: 'side',
      status: 'active',
      createdAt: '2026-12-24T01:00:00.000Z',
      turnCount: 3,
    })
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      activeCompanionSegmentId: 'cmp_existing',
    }))

    const promises = Array.from({ length: 5 }, () => h.runtime.ensureActiveSession())
    await new Promise((r) => setTimeout(r, 20))
    expect(h.resumeCalls).toHaveLength(1)
    expect(h.resumeCalls[0].resumeSessionId).toBe('cmp_existing')
    expect(h.resumeCalls[0].meta?.agentPreset).toBeUndefined()
    expect(typeof h.resumeCalls[0].setup).toBe('function')

    releaseResume()
    const results = await Promise.all(promises)
    for (const r of results) {
      expect(r.resumed).toBe(true)
      expect(r.segment?.sessionId).toBe('cmp_existing')
      expect(r.recoveryError).toBeUndefined()
    }
    expect(h.resumeCalls).toHaveLength(1)
    expect(h.createCalls).toHaveLength(0)
    expect(h.presetMountCalls).toHaveLength(0)
  })

  it('never overwrites activeCompanionSegmentId on resume failure and supports explicit recoverWithNewSegment()', async () => {
    const h = createHarness({
      resumeImpl: async () => {
        throw new Error('Disk session corrupted')
      },
    })

    await h.m3Store.table('companion_segments').put('cmp_broken', {
      id: 'cmp_broken',
      seq: 1,
      sessionId: 'cmp_broken',
      origin: 'side',
      status: 'active',
      createdAt: '2026-12-24T01:00:00.000Z',
      turnCount: 2,
    })
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      activeCompanionSegmentId: 'cmp_broken',
    }))

    const failed = await h.runtime.ensureActiveSession()
    expect(failed.resumed).toBe(false)
    expect(failed.segment?.id).toBe('cmp_broken')
    expect(failed.recoveryError).toContain('Disk session corrupted')
    expect(h.createCalls).toHaveLength(0)

    const metaAfterFail = h.m3Store.getCompanionMeta()
    expect(metaAfterFail.activeCompanionSegmentId).toBe('cmp_broken')
    expect(metaAfterFail.lastRecoveryError).toContain('Disk session corrupted')
    expect(h.m3Store.table('companion_segments').get('cmp_broken')?.status).toBe('active')

    // Explicit recovery marks old segment corrupt, clears error, creates fresh origin:'side' segment
    const recovered = await h.runtime.recoverWithNewSegment()
    expect(recovered.seq).toBe(2)
    expect(recovered.origin).toBe('side')
    expect(recovered.status).toBe('active')
    expect(recovered.id).not.toBe('cmp_broken')

    expect(h.m3Store.table('companion_segments').get('cmp_broken')?.status).toBe('corrupt')
    const metaAfterRecover = h.m3Store.getCompanionMeta()
    expect(metaAfterRecover.activeCompanionSegmentId).toBe(recovered.id)
    expect(metaAfterRecover.lastRecoveryError).toBeUndefined()
  })

  it('rotates companion segment cleanly and archives the previous segment without modifying M2 segments', async () => {
    const rotated = vi.fn()
    const h = createHarness({ onSegmentRotated: rotated })
    const initial = await h.runtime.ensureActiveSession()
    const seg1 = initial.segment!

    const seg2 = await h.runtime.rotateCompanionSegment('manual', 'User asked to continue tomorrow')
    expect(seg2.seq).toBe(2)
    expect(seg2.origin).toBe('side')
    expect(seg2.status).toBe('active')
    expect(seg2.id).not.toBe(seg1.id)

    const archived = h.m3Store.table('companion_segments').get(seg1.id)
    expect(archived?.status).toBe('archived')
    expect(archived?.archivedAt).toBeDefined()
    expect(archived?.handoffSummary).toBe('User asked to continue tomorrow')
    expect(h.m3Store.getCompanionMeta().activeCompanionSegmentId).toBe(seg2.id)
    expect(h.legacyStore.table('segments').list()).toHaveLength(0)
    expect(rotated).toHaveBeenCalledTimes(1)
  })

  it('reads unified history across read-only M2 segments and archived M3 segments, strips system reminders, and parses nested assistant content', async () => {
    const liveSessions = new Map<string, any>([
      [
        'm3_seg_1',
        {
          id: 'm3_seg_1',
          getEvents: () => [
            {
              type: 'user/message',
              seq: 1,
              time: Date.parse('2026-12-23T09:00:00.000Z'),
              data: {
                source: { kind: 'runtime-context' },
                content: [{ type: 'text', text: '<system-reminder>noise runtime</system-reminder>' }],
              },
            },
            {
              type: 'user/message',
              seq: 2,
              time: Date.parse('2026-12-23T09:00:01.000Z'),
              data: {
                source: { kind: 'time-context' },
                content: [{ type: 'text', text: '<system-reminder>2026-12-23</system-reminder>' }],
              },
            },
            {
              type: 'user/message',
              seq: 3,
              time: Date.parse('2026-12-23T09:00:02.000Z'),
              data: {
                source: { kind: 'user' },
                content: [{ type: 'text', text: 'M3 user hello' }],
              },
            },
            {
              type: 'assistant/message',
              seq: 4,
              time: Date.parse('2026-12-23T09:00:03.000Z'),
              data: {
                message: {
                  content: [{ kind: 'text', text: 'M3 nested assistant reply' }],
                },
              },
            },
            {
              type: 'user/message',
              seq: 5,
              time: Date.parse('2026-12-23T09:10:00.000Z'),
              data: {
                source: {
                  kind: 'dafeiyu-proactive',
                  form: 'notice',
                  summary: 'cmcc-crawler 落库报错复现',
                },
                content: [{ type: 'text', text: 'INTERNAL PROMPT TEXT SHOULD NOT APPEAR' }],
              },
            },
            {
              type: 'user/message',
              seq: 6,
              time: Date.parse('2026-12-23T09:15:00.000Z'),
              data: {
                source: {
                  kind: 'dafeiyu-task-result',
                  form: 'notice',
                  summary: 'Codex 只读排查完成',
                },
                content: [{ type: 'text', text: 'INTERNAL TASK RESULT PAYLOAD' }],
              },
            },
            {
              type: 'user/message',
              seq: 7,
              time: Date.parse('2026-12-23T09:16:00.000Z'),
              data: {
                source: { kind: 'dafeiyu-silent-receipt' },
                content: [{ type: 'text', text: 'silent receipt hidden' }],
              },
            },
          ],
        },
      ],
    ])

    const coldSessions = new Map<string, { events: unknown[]; throwOnRead?: boolean; closed?: boolean }>([
      [
        'm2_seg_1',
        {
          events: [
            {
              type: 'user/message',
              seq: 1,
              time: Date.parse('2026-12-22T10:00:00.000Z'),
              data: {
                source: { kind: 'runtime-context' },
                content: [{ type: 'text', text: '<system-reminder>m2 noise</system-reminder>' }],
              },
            },
            {
              type: 'user/message',
              seq: 2,
              time: Date.parse('2026-12-22T10:00:05.000Z'),
              data: {
                source: { kind: 'user' },
                content: [{ type: 'text', text: 'M2 legacy question' }],
              },
            },
            {
              type: 'assistant/message',
              seq: 3,
              time: Date.parse('2026-12-22T10:00:10.000Z'),
              data: {
                content: [{ type: 'text', text: 'M2 legacy answer' }],
              },
            },
          ],
        },
      ],
      [
        'm2_seg_corrupt',
        {
          events: [],
          throwOnRead: true,
        },
      ],
    ])

    const h = createHarness({ liveSessions, coldSessions })

    // Seed read-only M2 segments
    await h.legacyStore.table('segments').put('m2_1', {
      id: 'm2_1',
      seq: 1,
      sessionId: 'm2_seg_1',
      status: 'archived',
      createdAt: '2026-12-22T09:59:00.000Z',
      turnCount: 1,
      compactionCount: 0,
    })
    await h.legacyStore.table('segments').put('m2_2', {
      id: 'm2_2',
      seq: 2,
      sessionId: 'm2_seg_corrupt',
      status: 'active',
      createdAt: '2026-12-22T12:00:00.000Z',
      turnCount: 0,
      compactionCount: 0,
    })

    // Seed M3 archived + active segments
    await h.m3Store.table('companion_segments').put('m3_seg_1', {
      id: 'm3_seg_1',
      seq: 1,
      sessionId: 'm3_seg_1',
      origin: 'side',
      status: 'archived',
      createdAt: '2026-12-23T08:59:00.000Z',
      archivedAt: '2026-12-23T10:00:00.000Z',
      turnCount: 3,
    })
    await h.m3Store.table('companion_segments').put('m3_seg_2', {
      id: 'm3_seg_2',
      seq: 2,
      sessionId: 'm3_seg_2',
      origin: 'side',
      status: 'active',
      createdAt: '2026-12-23T10:00:00.000Z',
      turnCount: 0,
    })

    const full = await h.runtime.readUnifiedHistory({ limit: 50 })
    expect(full.hasMore).toBe(false)
    expect(full.messages.map((m) => ({ src: m.segmentSource, role: m.role, text: m.text }))).toEqual([
      { src: 'm2', role: 'user', text: 'M2 legacy question' },
      { src: 'm2', role: 'assistant', text: 'M2 legacy answer' },
      { src: 'm3', role: 'user', text: 'M3 user hello' },
      { src: 'm3', role: 'assistant', text: 'M3 nested assistant reply' },
      { src: 'm3', role: 'notice', text: 'cmcc-crawler 落库报错复现' },
      { src: 'm3', role: 'notice', text: 'Codex 只读排查完成' },
    ])
    // Ensure cold zstd handles are always closed even when readEvents throws
    expect(h.closedColdIds).toContain('m2_seg_1')
    expect(h.closedColdIds).toContain('m2_seg_corrupt')

    // Pagination by beforeSegmentSeq
    const page1 = await h.runtime.readUnifiedHistory({ limit: 4 })
    expect(page1.hasMore).toBe(true)
    expect(page1.nextBeforeSegmentSeq).toBe(3)
    expect(page1.messages.map((m) => m.segmentSource)).toEqual(['m3', 'm3', 'm3', 'm3'])

    const page2 = await h.runtime.readUnifiedHistory({
      beforeSegmentSeq: page1.nextBeforeSegmentSeq,
      limit: 4,
    })
    expect(page2.hasMore).toBe(false)
    expect(page2.messages.map((m) => m.text)).toEqual(['M2 legacy question', 'M2 legacy answer'])
  })

  it('detects legacy workspace strictly by path and ignores unrelated workspaces titled 大肥鱼', async () => {
    const hUnrelated = createHarness({
      workspacesByPath: new Map(),
      workspacesByTitle: [{ id: 'ws_other', title: '大肥鱼', path: '/some/other/dir' }],
    })
    const miss = await hUnrelated.runtime.detectLegacyWorkspace()
    expect(miss).toEqual({ workspaceId: null, hidden: true, archived: false })
    expect(hUnrelated.resolveByPathCalls).toEqual([hUnrelated.paths.workspaceDir])
    expect(hUnrelated.m3Store.getCompanionMeta().legacyWorkspaceId).toBeUndefined()

    const hMatched = createHarness({
      workspacesByPath: new Map([
        [
          path.join(os.tmpdir(), 'dafeiyu-m3-test-home', 'dafeiyu', 'workspace'),
          { id: 'ws_legacy_real', title: '大肥鱼', path: path.join(os.tmpdir(), 'dafeiyu-m3-test-home', 'dafeiyu', 'workspace') },
        ],
      ]),
    })
    const hit = await hMatched.runtime.detectLegacyWorkspace()
    expect(hit).toEqual({ workspaceId: 'ws_legacy_real', hidden: true, archived: false })
    expect(hMatched.m3Store.getCompanionMeta().legacyWorkspaceId).toBe('ws_legacy_real')
  })

  it('delivers proactive notices via followup with form:notice, injects silent receipts without wakeup, and clears unread on markRead', async () => {
    const onUnreadChanged = vi.fn()
    const h = createHarness({ onUnreadChanged })

    const res = await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'cmcc-crawler 异常',
      text: '检测到一次新的落库失败。',
    })
    expect(res.unreadCount).toBe(1)
    expect(onUnreadChanged).toHaveBeenLastCalledWith(1)

    const rec = h.agentsMap.get(res.sessionId)!
    expect(rec.followups).toHaveLength(1)
    const msg = rec.followups[0] as any
    expect(msg.source).toMatchObject({
      kind: 'dafeiyu-proactive',
      form: 'notice',
      summary: 'cmcc-crawler 异常',
    })
    expect(msg.content).toEqual([{ type: 'text', text: '检测到一次新的落库失败。' }])

    // incrementUnread: false keeps badge count unchanged
    const res2 = await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '排查完成',
      text: '已定位根因。',
      incrementUnread: false,
    })
    expect(res2.unreadCount).toBe(1)

    // Silent receipt uses inject(), never followup()
    const ok = await h.runtime.injectSilentReceipt('quiet receipt context')
    expect(ok).toBe(true)
    expect(rec.injects).toHaveLength(1)
    expect(rec.followups).toHaveLength(2)

    const cleared = await h.runtime.markRead()
    expect(cleared.unreadCount).toBe(0)
    expect(h.m3Store.getProactivityState().unreadCount).toBe(0)
    expect(onUnreadChanged).toHaveBeenLastCalledWith(0)
  })

  it('mounts /__dafeiyu/companion/* HTTP routes with auth, CSRF, passive-mode 409, and structured JSON errors', async () => {
    let isOwner = true
    const h = createHarness({
      isLeaseOwner: () => isOwner,
    })

    const routes: DshWebRoute[] = []
    const webServer = {
      register(route: DshWebRoute) {
        routes.push(route)
        return () => {}
      },
    }

    const fakeHost = {
      store: h.legacyStore,
      m3Store: h.m3Store,
      lease: { status: () => ({ isOwner, current: { pid: 999 } }) },
      companion: h.runtime,
      segments: {
        listSegments: () => [],
        getActiveSegment: () => undefined,
        rotateSegment: async () => ({}),
      },
      tasks: {
        listCards: () => [],
        listAttention: () => [],
        getCard: () => undefined,
        listRuns: () => [],
        acceptCandidate: async () => ({}),
        dismissCandidate: async () => {},
        answerQuestion: async () => ({}),
        resolveAttention: async () => ({}),
      },
      watcherStore: { readPrompt: async () => '' },
      getBootstrapState: () => ({}) as any,
      completeOnboarding: async () => ({}) as any,
      onLeaseAcquired: async () => {},
      updateSettings: async () => ({}) as any,
      listSources: async () => [],
      scanSources: async () => ({}) as any,
      enableProactive: async () => ({}) as any,
      greetSteward: async () => ({ status: 'sent' as const }),
      listEngines: async () => [],
      listTemplates: () => [],
      listWatchers: () => [],
      getWatcher: async () => undefined,
      createWatcher: async () => ({}) as any,
      updateWatcher: async () => ({}) as any,
      deleteWatcher: async () => ({ ok: true as const }),
      runWatcher: async () => ({}) as any,
      listWatcherRuns: async () => [],
      listRecaps: () => [],
      readRecap: async () => ({}) as any,
      saveRecapEdit: async () => ({}) as any,
      regenerateRecap: async () => ({}) as any,
      exportRecap: async () => ({}) as any,
      listSinks: () => [],
      listSinkConnections: async () => [],
      createSinkConnection: async () => ({}) as any,
      updateSinkConnection: async () => ({}) as any,
      deleteSinkConnection: async () => ({ ok: true as const }),
      getBudget: () => ({}) as any,
      createTask: async () => ({}) as any,
      updateTask: async () => ({}) as any,
      dispatchTask: async () => ({}) as any,
      cancelTask: async () => ({}) as any,
      scheduleFollowUp: async () => ({}) as any,
      readRunOutput: async () => ({}) as any,
      searchMemory: async () => [],
      resolveOwnership: () => undefined,
    } as unknown as DafeiyuHttpHost

    registerDafeiyuHttpRoutes(webServer, fakeHost)

    // Verify all companion routes declare auth: 'required'
    const companionRoutes = routes.filter((r) => r.path.startsWith(`${API_PREFIX}/companion`))
    expect(companionRoutes.length).toBeGreaterThanOrEqual(8)
    for (const r of companionRoutes) {
      expect(r.auth).toBe('required')
    }

    // GET /state initializes companion session and returns public snapshot
    const stateRes = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/state`)
    expect(stateRes.status).toBe(200)
    expect(stateRes.json.mode).toBe('companion')
    expect(stateRes.json.activeSegmentId).toBeTruthy()
    expect(stateRes.json.globalBgProactiveEnabled).toBe(false)

    // CSRF rejection without Origin or X-Dafeiyu-CSRF
    const noCsrf = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/mark-read`, {
      body: {},
    })
    expect(noCsrf.status).toBe(403)
    expect(noCsrf.json.code).toBe('csrf_failed')

    // Updating sources consent NEVER implicitly enables globalBgProactiveEnabled
    const consentRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/consent`, {
      headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
      body: { sources: { dsh: true }, onboarded: true, userDisplayName: 'Nanamic' },
    })
    expect(consentRes.status).toBe(200)
    expect(consentRes.json.state.sourceConsent.dsh).toBe(true)
    expect(consentRes.json.state.sourceConsent.codex).toBe(false)
    expect(consentRes.json.state.globalBgProactiveEnabled).toBe(false)
    expect(consentRes.json.state.onboarded).toBe(true)
    expect(consentRes.json.state.userDisplayName).toBe('Nanamic')

    // Mark read works with CSRF
    await h.m3Store.updateProactivityState((cur) => ({ ...cur, unreadCount: 3 }))
    const readRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/mark-read`, {
      headers: { 'x-dafeiyu-csrf': '1' },
    })
    expect(readRes.status).toBe(200)
    expect(readRes.json.unreadCount).toBe(0)

    // Legacy workspace toggle
    const wsRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/legacy-workspace`, {
      headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
      body: { hidden: false, archived: true },
    })
    expect(wsRes.status).toBe(200)
    expect(wsRes.json.legacyWorkspace.hidden).toBe(false)
    expect(wsRes.json.legacyWorkspace.archived).toBe(true)

    // Mode switch
    const modeRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/mode`, {
      headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
      body: { mode: 'legacy_m2' },
    })
    expect(modeRes.status).toBe(200)
    expect(modeRes.json.state.mode).toBe('legacy_m2')

    // Invalid mode returns structured 400
    const badMode = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/mode`, {
      headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
      body: { mode: 'invalid' },
    })
    expect(badMode.status).toBe(400)
    expect(badMode.json.code).toBe('validation_error')

    // Invalid history limit returns structured 400
    const badHistory = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/history?limit=999`)
    expect(badHistory.status).toBe(400)
    expect(badHistory.json.code).toBe('invalid_parameter')

    // Rotate & recover
    const rotRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/rotate`, {
      headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
      body: { reason: 'manual' },
    })
    expect(rotRes.status).toBe(200)
    expect(rotRes.json.segment.seq).toBe(2)

    const recRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/recover`, {
      headers: { 'x-dafeiyu-csrf': '1' },
    })
    expect(recRes.status).toBe(200)
    expect(recRes.json.segment.seq).toBe(3)

    // History returns valid JSON
    const histRes = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/history?limit=10`)
    expect(histRes.status).toBe(200)
    expect(Array.isArray(histRes.json.messages)).toBe(true)

    // Passive mode blocks mutations with 409
    isOwner = false
    const passiveRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/rotate`, {
      headers: { 'x-dafeiyu-csrf': '1' },
    })
    expect(passiveRes.status).toBe(409)
    expect(passiveRes.json.code).toBe('passive_mode')

    // Verify structured JSON error even when runtime throws unexpectedly
    isOwner = true
    vi.spyOn(h.runtime, 'getPublicState').mockRejectedValueOnce(new Error('boom'))
    const errRes = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/state`)
    expect(errRes.status).toBe(500)
    expect(errRes.json.error).toBe('internal_error')
  })

  it('harness script CLI parser and safety guard reject real ~/.dsh', async () => {
    const scriptPath = '../scripts/verify-desktop-m3.mjs'
    const mod = (await import(/* @vite-ignore */ scriptPath)) as {
      parseCliArgs: (argv: string[]) => { mode: string; cdpPort: number }
      assertIsolatedDshHome: (dir: string) => string
    }
    const parsed = mod.parseCliArgs(['--mode', 'mock', '--cdp-port', '9444'])
    expect(parsed.mode).toBe('mock')
    expect(parsed.cdpPort).toBe(9444)

    expect(() => mod.parseCliArgs(['--mode', 'bogus'])).toThrow(/mode/i)
    expect(() => mod.assertIsolatedDshHome(path.join(os.homedir(), '.dsh'))).toThrow(/real.*dsh/i)
    expect(() => mod.assertIsolatedDshHome(path.join(os.homedir(), '.dsh', 'profiles', 'desktop'))).toThrow(/real.*dsh/i)
  })

  it('paginates within a long segment via beforeSeq without dropping or duplicating messages and continues across older segments', async () => {
    const longEvents = Array.from({ length: 30 }, (_, idx) => {
      const n = idx + 1
      return n % 2 === 1
        ? {
            type: 'user/message',
            seq: n,
            time: Date.parse('2026-12-23T10:00:00.000Z') + n * 1000,
            data: { source: { kind: 'user' }, content: [{ type: 'text', text: `long-${n}` }] },
          }
        : {
            type: 'assistant/message',
            seq: n,
            time: Date.parse('2026-12-23T10:00:00.000Z') + n * 1000,
            data: { message: { content: [{ type: 'text', text: `long-${n}` }] } },
          }
    })

    const olderM2Events = [
      {
        type: 'user/message',
        seq: 0,
        time: Date.parse('2026-12-22T09:00:00.000Z'),
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'm2-old-0' }] },
      },
      {
        type: 'assistant/message',
        seq: 1,
        time: Date.parse('2026-12-22T09:00:05.000Z'),
        data: { message: { content: [{ type: 'text', text: 'm2-old-1' }] } },
      },
    ]

    const liveSessions = new Map<string, any>([
      ['m3_long', { id: 'm3_long', getEvents: () => longEvents }],
      ['m2_old', { id: 'm2_old', getEvents: () => olderM2Events }],
    ])

    const h = createHarness({ liveSessions })

    await h.legacyStore.table('segments').put('m2_old', {
      id: 'm2_old',
      seq: 1,
      sessionId: 'm2_old',
      status: 'archived',
      createdAt: '2026-12-22T08:59:00.000Z',
      turnCount: 1,
      compactionCount: 0,
    })
    await h.m3Store.table('companion_segments').put('m3_long', {
      id: 'm3_long',
      seq: 1,
      sessionId: 'm3_long',
      origin: 'side',
      status: 'archived',
      createdAt: '2026-12-23T09:59:00.000Z',
      archivedAt: '2026-12-23T11:00:00.000Z',
      turnCount: 15,
    })
    await h.m3Store.table('companion_segments').put('m3_active', {
      id: 'm3_active',
      seq: 2,
      sessionId: 'm3_active',
      origin: 'side',
      status: 'active',
      createdAt: '2026-12-23T11:00:00.000Z',
      turnCount: 0,
    })

    // 30 messages with limit=20 -> page 1 returns 11..30 with intra-segment cursor
    const page1 = await h.runtime.readUnifiedHistory({ limit: 20 })
    expect(page1.hasMore).toBe(true)
    expect(page1.nextBeforeSegmentSeq).toBe(2)
    expect(page1.nextBeforeSeq).toBe(11)
    expect(page1.messages.map((m) => m.text)).toEqual(
      Array.from({ length: 20 }, (_, i) => `long-${i + 11}`),
    )

    // Page 2 resumes inside seg 2 at seq < 11, then seamlessly includes m2_old (0..1)
    const page2 = await h.runtime.readUnifiedHistory({
      beforeSegmentSeq: page1.nextBeforeSegmentSeq,
      beforeSeq: page1.nextBeforeSeq,
      limit: 20,
    })
    expect(page2.hasMore).toBe(false)
    expect(page2.nextBeforeSegmentSeq).toBeUndefined()
    expect(page2.nextBeforeSeq).toBeUndefined()
    expect(page2.messages.map((m) => m.text)).toEqual([
      'm2-old-0',
      'm2-old-1',
      ...Array.from({ length: 10 }, (_, i) => `long-${i + 1}`),
    ])

    // Verify exact 10-per-page traversal produces zero drops and zero duplicates across all 32 messages
    const collected: string[] = []
    let beforeSegmentSeq: number | undefined
    let beforeSeq: number | undefined
    let pages = 0
    while (true) {
      pages += 1
      expect(pages).toBeLessThanOrEqual(5)
      const p = await h.runtime.readUnifiedHistory({
        ...(beforeSegmentSeq !== undefined ? { beforeSegmentSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        limit: 10,
      })
      collected.unshift(...p.messages.map((m) => m.text))
      if (!p.hasMore) break
      beforeSegmentSeq = p.nextBeforeSegmentSeq
      beforeSeq = p.nextBeforeSeq
    }
    expect(collected).toEqual([
      'm2-old-0',
      'm2-old-1',
      ...Array.from({ length: 30 }, (_, i) => `long-${i + 1}`),
    ])

    // Verify HTTP route /__dafeiyu/companion/history forwards and validates beforeSeq
    const routes: DshWebRoute[] = []
    registerDafeiyuHttpRoutes(
      {
        register(route: DshWebRoute) {
          routes.push(route)
          return () => {}
        },
      },
      {
        store: h.legacyStore,
        m3Store: h.m3Store,
        lease: { status: () => ({ isOwner: true, current: { pid: 1 } }) },
        companion: h.runtime,
        segments: { listSegments: () => [], getActiveSegment: () => undefined, rotateSegment: async () => ({}) },
        tasks: {
          listCards: () => [],
          listAttention: () => [],
          getCard: () => undefined,
          listRuns: () => [],
          acceptCandidate: async () => ({}),
          dismissCandidate: async () => {},
          answerQuestion: async () => ({}),
          resolveAttention: async () => ({}),
        },
        watcherStore: { readPrompt: async () => '' },
      } as unknown as DafeiyuHttpHost,
    )

    const httpPage1 = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/history?limit=20`)
    expect(httpPage1.status).toBe(200)
    expect(httpPage1.json.nextBeforeSegmentSeq).toBe(2)
    expect(httpPage1.json.nextBeforeSeq).toBe(11)

    const httpPage2 = await invokeRoute(
      routes,
      'GET',
      `${API_PREFIX}/companion/history?beforeSegmentSeq=${httpPage1.json.nextBeforeSegmentSeq}&beforeSeq=${httpPage1.json.nextBeforeSeq}&limit=20`,
    )
    expect(httpPage2.status).toBe(200)
    expect(httpPage2.json.hasMore).toBe(false)
    expect(httpPage2.json.messages).toHaveLength(12)

    const badBeforeSeqOnly = await invokeRoute(
      routes,
      'GET',
      `${API_PREFIX}/companion/history?beforeSeq=5&limit=10`,
    )
    expect(badBeforeSeqOnly.status).toBe(400)
    expect(badBeforeSeqOnly.json.code).toBe('invalid_parameter')

    const badNegativeSeq = await invokeRoute(
      routes,
      'GET',
      `${API_PREFIX}/companion/history?beforeSegmentSeq=2&beforeSeq=-1&limit=10`,
    )
    expect(badNegativeSeq.status).toBe(400)
    expect(badNegativeSeq.json.code).toBe('invalid_parameter')
  })

  it('cleans up registered disposers when resumeCompanionSideSession() throws after setup()', async () => {
    const promptDisposed = vi.fn()
    const toolDisposed = vi.fn()
    const guardDisposed = vi.fn()
    const preExecDisposed = vi.fn()

    const h = createHarness({
      registerCompanionTools: () => toolDisposed,
      resumeImpl: async (args) => {
        const agentCtx = {
          get: (name: string) => {
            if (name === 'systemPrompt') {
              return { section: () => promptDisposed, getSectionOrder: () => 10 }
            }
            if (name === 'tools') {
              return { guard: () => guardDisposed, register: () => () => {} }
            }
            return undefined
          },
          on: (event: string) => {
            if (event === 'tools/pre-execute') return preExecDisposed
            return () => {}
          },
          plugin: () => {},
          effect: (fn: () => () => void) => {
            const d = fn()
            return () => d()
          },
        }
        await args.setup(agentCtx, { session: { id: args.resumeSessionId } })
        throw new Error('resume failed after setup')
      },
    })

    await h.m3Store.table('companion_segments').put('cmp_leak_check', {
      id: 'cmp_leak_check',
      seq: 1,
      sessionId: 'cmp_leak_check',
      origin: 'side',
      status: 'active',
      createdAt: '2026-12-24T01:00:00.000Z',
      turnCount: 1,
    })
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      activeCompanionSegmentId: 'cmp_leak_check',
    }))

    const res = await h.runtime.ensureActiveSession()
    expect(res.resumed).toBe(false)
    expect(res.recoveryError).toContain('resume failed after setup')

    expect(promptDisposed).toHaveBeenCalledTimes(1)
    expect(toolDisposed).toHaveBeenCalledTimes(1)
    expect(guardDisposed).toHaveBeenCalledTimes(1)
    expect(preExecDisposed).toHaveBeenCalledTimes(1)
    expect(h.adapter.agentDisposers.has('cmp_leak_check')).toBe(false)
    expect(h.adapter.agentHandles.has('cmp_leak_check')).toBe(false)
    expect(h.adapter.ownershipMap.has('cmp_leak_check')).toBe(false)
  })

  it('sets ownership.turnOrigin to system during deliverProactiveNotice(), enforces Sentinel hard-denials, and restores user on turn/end, user turn/start, or send failure', async () => {
    const h = createHarness()
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!
    const guard = rec.toolsGuards[0]!
    const preExec = rec.preExecuteHandlers[0]!
    const approval = rec.approvalHandlers[0]!

    // Baseline user turn
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // Deliver proactive notice: ownership flips to 'system' BEFORE sendCompanionNotice/followup runs
    let originDuringFollowup: string | undefined
    const origFollowup = rec.agent.followup.bind(rec.agent)
    rec.agent.followup = async (msg: unknown) => {
      originDuringFollowup = h.adapter.resolveOwnership(sessionId)?.turnOrigin
      return origFollowup(msg)
    }

    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '后台检查完成',
      text: '只读检查已结束。',
    })
    expect(originDuringFollowup).toBe('system')
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')

    // During system wakeup turn, Sentinel + mountCompanionPolicy hard-deny L1-L4 / cua_run_code / dispatch(L2) / outside read / approval
    const l2Guard = guard({
      name: 'dafeiyu_dispatch_task',
      arguments: { prompt: 'write code', permissionLevel: 'L2', cwd: h.companionCwd },
      sessionId,
      agent: rec.agent,
    })
    expect(String(l2Guard)).toMatch(/System-initiated/i)

    const cuaGuard = guard({
      name: 'cua_run_code',
      arguments: { code: 'return 1' },
      sessionId,
      agent: rec.agent,
    })
    expect(String(cuaGuard)).toMatch(/system/i)

    const depsDecision = await preExec(
      {
        name: 'load_workspace_dependencies',
        arguments: { path: h.companionCwd },
        sessionId,
        agent: rec.agent,
      },
      async () => ({ kind: 'allow' }),
    )
    expect(depsDecision.kind).toBe('deny')

    const readOutsideDecision = await preExec(
      {
        name: 'read_file',
        arguments: { path: path.join(os.tmpdir(), 'outside-allowlist-test.txt') },
        sessionId,
        agent: rec.agent,
      },
      async () => ({ kind: 'allow' }),
    )
    expect(readOutsideDecision.kind).toBe('deny')

    const approvalOutcome = await approval(
      { toolName: 'read_file', reason: 'outside', sessionId, agent: rec.agent },
      async () => 'allowed-once',
    )
    expect(approvalOutcome).toBe('rejected')

    // Emitting session/event turn/start (no source.kind) keeps system origin active for that turn
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 10 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')

    // Emitting session/event turn/end restores 'user'
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 11 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // On subsequent user turn, L2 dispatch passes sync guard (delegated to L2 confirmation token) and approval passes through to next()
    expect(
      guard({
        name: 'dafeiyu_dispatch_task',
        arguments: { prompt: 'write code', permissionLevel: 'L2', cwd: h.companionCwd },
        sessionId,
        agent: rec.agent,
      }),
    ).toBeUndefined()
    const userApproval = await approval(
      { toolName: 'read_file', reason: 'outside', sessionId, agent: rec.agent },
      async () => 'allowed-once',
    )
    expect(userApproval).toBe('allowed-once')

    // If a proactive turn never receives turn/end, a subsequent source.kind==='user' turn/start restores 'user'
    // while preserving the queued proactive notice until the user turn finishes.
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: '提醒',
      text: '有新进展。',
      incrementUnread: false,
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 20,
      data: { source: { kind: 'user' } },
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')
    // Close the user turn and let the preserved proactive notice finish cleanly
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 21 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 22 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 23 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // If sendCompanionNotice() throws while idle, ownership flips to 'system' pre-send and rolls back cleanly to 'user'
    rec.agent.followup = async () => {
      expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
      throw new Error('followup transport failed')
    }
    await expect(
      h.runtime.deliverProactiveNotice({
        kind: 'dafeiyu-proactive',
        summary: '失败测试',
        text: '应该回滚。',
      }),
    ).rejects.toThrow('followup transport failed')
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // Two queued proactive notices stay 'system' until both turns end (duplicate turn/end seq ignored)
    rec.agent.followup = origFollowup
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: '通知1',
      text: '第一条',
      incrementUnread: false,
    })
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '通知2',
      text: '第二条',
      incrementUnread: false,
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 30 })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 31 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    // Duplicate turn/end with same seq must not prematurely clear the second queued notice
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 31 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 32 })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 33 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')
  })

  it('handles concurrent notice rollback, in-flight user turn isolation, and cross-channel turn/end dedup cleanly', async () => {
    const h = createHarness()
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    // (a) Concurrent notice #1 fails AFTER notice #2 starts: notice #1 rollback must decrement pending slot,
    // leaving only notice #2 pending so turnOrigin returns to 'user' after notice #2 ends (not stuck on 'system').
    let rejectFirst!: (err: Error) => void
    let resolveSecond!: () => void
    let callIdx = 0
    rec.agent.followup = () => {
      callIdx += 1
      if (callIdx === 1) {
        return new Promise<void>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      return new Promise<void>((resolve) => {
        resolveSecond = resolve
      })
    }

    const p1 = h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: '并发通知1',
      text: '第一条会失败',
      incrementUnread: false,
    })
    const p2 = h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '并发通知2',
      text: '第二条会成功',
      incrementUnread: false,
    })

    // Wait until both concurrent deliverProactiveNotice() calls have entered agent.followup()
    await vi.waitFor(() => {
      expect(rejectFirst).toBeTypeOf('function')
      expect(resolveSecond).toBeTypeOf('function')
    })

    // Reject notice #1 AFTER notice #2 already started (turnEpoch already bumped by #2!)
    rejectFirst(new Error('first send failed'))
    await expect(p1).rejects.toThrow('first send failed')
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')

    resolveSecond()
    await p2
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')

    // Only ONE turn is pending now (notice #2); once it finishes, turnOrigin MUST return to 'user'
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 100, data: { turn: 1 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 101, data: { turn: 1 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // (b) Proactive notice queued while a user turn is in flight:
    //     - must NOT flip ownership mid-user-turn
    //     - user turn/end must NOT consume the queued proactive notice
    //     - subsequent user turn/start (if any) must NOT delete queued proactive notice
    //     - proactive turn runs with turnOrigin='system' and restores 'user' on its turn/end
    rec.agent.followup = async () => {}
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 200,
      data: { turn: 2, source: { kind: 'user' } },
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '排队通知',
      text: '用户轮次结束后才运行',
      incrementUnread: false,
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // Finishing user turn must NOT consume the queued proactive notice
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 201, data: { turn: 2 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // Even if another user turn starts and ends first, queued proactive notice is preserved
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 202,
      data: { turn: 3, source: { kind: 'user' } },
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 203, data: { turn: 3 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // Now the queued proactive turn starts (even untagged) -> flips to 'system'!
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 204, data: { turn: 4 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 205, data: { turn: 4 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')

    // (c) Cross-channel dedup: session/event ({ seq: 31, data: { turn: 5 } }) + direct turn/end ({ turn: 5 })
    //     must dedup to a single turn completion and NOT consume a second queued notice.
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: '跨通道1',
      text: '第一条',
      incrementUnread: false,
    })
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-task-result',
      summary: '跨通道2',
      text: '第二条',
      incrementUnread: false,
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 30, data: { turn: 5 } })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 31, data: { turn: 5 } })
    // Same turn via direct channel with no seq -> MUST be deduped!
    rec.agent.ctx.emit('turn/end', rec.agent, { turn: 5 })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    // Unkeyed direct turn/end after session/event channel was seen -> MUST NOT consume notice #2!
    rec.agent.ctx.emit('turn/end', rec.agent, { reason: 'stop' })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    // Second queued notice runs on turn 6 -> restores 'user' on turn/end
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/start', seq: 32, data: { turn: 6 } })
    rec.agent.ctx.emit('session/event', rec.agent.session, { type: 'turn/end', seq: 33, data: { turn: 6 } })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('user')
  })

  it('stamps createDshUserMessage source.kind distinctly for system vs user origins', () => {
    const userMsg = createDshUserMessage('hello user', 'user')
    expect(userMsg.source).toEqual({ kind: 'user' })
    expect(userMsg.metadata).toEqual({ origin: 'user' })

    const defaultMsg = createDshUserMessage('hello worker')
    expect(defaultMsg.source).toEqual({ kind: 'user' })
    expect(defaultMsg.metadata).toBeUndefined()

    const sysMsg = createDshUserMessage('system wakeup', 'system')
    expect(sysMsg.source).toEqual({ kind: 'dafeiyu-system', form: 'notice' })
    expect(sysMsg.metadata).toEqual({ origin: 'system' })
  })

  it('invokes onUserTurnStart when CompanionRuntime receives a user turn via session/event', async () => {
    const onUserTurnStart = vi.fn()
    const h = createHarness({
      // pass via wrapper below
    })
    const runtime = new CompanionRuntime({
      m3Store: h.m3Store,
      legacyStore: h.legacyStore,
      adapter: h.adapter,
      companionCwd: path.join(os.tmpdir(), 'dfy-cmp-turnstart'),
      sentinel: new Sentinel(),
      getSystemPromptText: () => 'prompt',
      onUserTurnStart,
    })

    const ensured = await runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 1,
      data: { turn: 1, source: { kind: 'user' } },
    })
    expect(onUserTurnStart).toHaveBeenCalledTimes(1)
    expect(onUserTurnStart).toHaveBeenCalledWith(sessionId)

    // System-origin proactive turn must NOT trigger onUserTurnStart
    await runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'notice',
      text: 'body',
      incrementUnread: false,
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 2,
      data: { turn: 2, source: { kind: 'dafeiyu-proactive' } },
    })
    expect(onUserTurnStart).toHaveBeenCalledTimes(1)
  })

  it('calls workspaceRegistry.remove/delete best-effort on tryRemoveWorkspaceFromRegistry and tolerates absence', async () => {
    const hAbsent = createHarness()
    expect(await hAbsent.adapter.tryRemoveWorkspaceFromRegistry('ws_1')).toBe(false)

    const removed: string[] = []
    const hWithRemove = createHarness()
    const reg = hWithRemove.ctx.get('workspaceRegistry') as any
    reg.remove = async (id: string) => {
      removed.push(id)
    }
    expect(await hWithRemove.adapter.tryRemoveWorkspaceFromRegistry('ws_2')).toBe(true)
    expect(removed).toEqual(['ws_2'])
  })

  it('mounts agentPresets in createWorkerSession and extracts DSH 0.3.0-rc.4 data.message text without reasoning blocks', async () => {
    const h = createHarness()
    const mountedPresets: string[] = []
    const origGet = h.ctx.get.bind(h.ctx)
    ;(h.ctx as any).get = (name: string) => {
      if (name === 'agentPresets') {
        return {
          mount: async (_agentCtx: unknown, presetId: string) => {
            mountedPresets.push(presetId)
          },
        }
      }
      return origGet(name)
    }

    const runner = h.adapter.createDshSessionRunner()
    const { sessionId } = await runner.createWorkerSession({
      presetId: 'dafeiyu-worker-readonly',
      cwd: path.join(os.tmpdir(), 'dfy-worker-preset-test'),
      title: 'Worker preset test',
    })
    expect(mountedPresets).toEqual(['dafeiyu-worker-readonly'])

    const rec = h.agentsMap.get(sessionId)!
    rec.agent.followup = async () => {
      // Simulate real DSH 0.3.0-rc.4 session/event payloads (nested data.message with reasoning + text blocks)
      const assistantEvt = {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'assistant',
            content: [
              { type: 'reasoning', text: 'internal thought should not leak' },
              { type: 'text', text: 'TABLE=articles COLUMN=summary_text VARCHAR(255) writer.ts:28' },
            ],
            usage: { input_tokens: 120, output_tokens: 30 },
          },
        },
      }
      rec.agent.session.events.push(assistantEvt)
      h.adapter.notifyTurnEnd(sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    }

    const res = await runner.sendAndWait(sessionId, 'inspect', new AbortController().signal)
    expect(res.text).toBe('TABLE=articles COLUMN=summary_text VARCHAR(255) writer.ts:28')
    expect(res.text).not.toContain('internal thought')
    expect(res.usage?.inputTokens).toBe(120)
    expect(res.usage?.outputTokens).toBe(30)
  })

  it('captures host-only latestUserUtterance and turnNumber on user turns and prevents cross-turn residue', async () => {
    const h = createHarness()
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    // Turn 1: standard turn/start -> user/message -> turn/end
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 1,
      data: { turn: 1, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(1)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 2,
      data: {
        turn: 1,
        source: { kind: 'user' },
        content: [{ type: 'text', text: '以后改叫我小鲸，别叫少爷了' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('以后改叫我小鲸，别叫少爷了')

    // Reminders and non-user messages must NOT overwrite latestUserUtterance, and must clear any pending utterance
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 3,
      data: {
        turn: 1,
        source: { kind: 'user', form: 'reminder' },
        content: [{ type: 'text', text: 'system reminder text' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // Ending Turn 1 clears latestUserUtterance immediately
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 4,
      data: { turn: 1 },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // Turn 2: replaces utterance cleanly with Turn 2 message
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 5,
      data: { turn: 2, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(2)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 6,
      data: {
        turn: 2,
        source: { kind: 'user' },
        content: '今天天气不错',
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('今天天气不错')

    // Empty / image-only user message clears previous utterance instead of leaving residue
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 7,
      data: {
        turn: 2,
        source: { kind: 'user' },
        content: [{ type: 'image', url: 'https://example.com/a.png' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // turn/start carrying user message text directly works, and next turn without turn/end still clears it
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 8,
      data: {
        turn: 3,
        source: { kind: 'user' },
        content: [{ type: 'text', text: '把语气改成更简短' }],
      },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(3)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('把语气改成更简短')

    // Proactive / system turn clears utterance immediately
    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'bg',
      text: 'bg body',
      incrementUnread: false,
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 9,
      data: { turn: 4, source: { kind: 'dafeiyu-proactive' } },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // Non-user message during system turn stays undefined
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 10,
      data: {
        turn: 4,
        source: { kind: 'dafeiyu-proactive' },
        content: [{ type: 'text', text: '以后改叫我小鲸，别叫少爷了' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 11,
      data: { turn: 4 },
    })

    // user/message arriving immediately before matching turn/start preserves utterance for that turn
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 12,
      data: {
        turn: 5,
        source: { kind: 'user' },
        content: [{ type: 'text', text: '先记住我喜欢简洁回复' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('先记住我喜欢简洁回复')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 13,
      data: { turn: 5, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(5)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('先记住我喜欢简洁回复')

    // Turn 6 start without intervening turn/end clears Turn 5 utterance
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 14,
      data: { turn: 6, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(6)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // Segment rotation clears turn tracking for archived session
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 15,
      data: {
        turn: 6,
        source: { kind: 'user' },
        content: '临时消息',
      },
    })
    await h.runtime.rotateCompanionSegment('manual')
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()
  })

  it('enriches CompanionPublicState with preferences, checkTelemetry, budgetStatus, and legacyRemediationSummary', async () => {
    const h = createHarness()
    const remediation = {
      ran: true,
      cleanedCount: 2,
      archivedCount: 1,
      skippedLockedCount: 1,
      skippedTombstoneCount: 0,
    }
    const runtime = new CompanionRuntime({
      m3Store: h.m3Store,
      legacyStore: h.legacyStore,
      adapter: h.adapter,
      companionCwd: h.companionCwd,
      legacyWorkspaceDir: h.paths.workspaceDir,
      sentinel: h.sentinel,
      getSystemPromptText: () => 'prompt',
      mountZeroPresetSupport: async () => {},
      getTimezone: () => 'UTC',
      isCheckActive: () => true,
      getLegacyRemediationSummary: () => remediation,
    })

    const today = new Date().toISOString().slice(0, 10)
    const lastCheckAt = new Date(Date.now() - 10 * 60_000).toISOString()
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      replyStyle: { preset: 'direct_calm', customNote: '简短直接' },
      checkIntervalMinutes: 30,
      proactiveContactLevel: 'active',
      dailyProactiveMessageCap: 10,
      quietHoursEnabled: false,
      quietHours: { start: '22:30', end: '07:30' },
      memoryDistill: { enabled: true, dailyTokenCap: 150_000 },
      uiPrefs: { panelOpen: true, panelWidthPx: 380, showTechDetails: true },
      globalBgProactiveEnabled: true,
    }))
    await h.m3Store.updateProactivityState((cur) => ({
      ...cur,
      proactiveTokensByDate: { [today]: 12_345 },
      memoryDistillTokensByDate: { [today]: 4_567 },
      proactiveNotificationsByDate: { [today]: 3 },
      lastGlobalCheckAt: lastCheckAt,
      lastGlobalCheckOutcome: '例行查看，无异常变化',
      lastGlobalSilentReason: 'no_new_signals',
    }))

    const state = await runtime.getPublicState()
    expect(state.replyStyle).toEqual({ preset: 'direct_calm', customNote: '简短直接' })
    expect(state.checkIntervalMinutes).toBe(30)
    expect(state.proactiveContactLevel).toBe('active')
    expect(state.dailyProactiveMessageCap).toBe(10)
    expect(state.quietHoursEnabled).toBe(false)
    expect(state.quietHours).toEqual({ start: '22:30', end: '07:30' })
    expect(state.memoryDistill).toEqual({ enabled: true, dailyTokenCap: 150_000 })
    expect(state.uiPrefs).toEqual({ panelOpen: true, panelWidthPx: 380, showTechDetails: true })
    expect(state.checkTelemetry).toMatchObject({
      lastGlobalCheckAt: lastCheckAt,
      lastGlobalCheckOutcome: '例行查看，无异常变化',
      lastGlobalSilentReason: 'no_new_signals',
      notifiedToday: 3,
      activeChecking: true,
    })
    expect(state.checkTelemetry.nextGlobalCheckAt).toBeTruthy()
    expect(state.budgetStatus).toEqual({
      proactiveUsed: 12_345,
      proactiveCap: M3_DEFAULTS.proactiveDailyTokenCap,
      distillUsed: 4_567,
      distillCap: 150_000,
    })
    expect(state.legacyRemediationSummary).toEqual(remediation)
  })

  it('ignores reminder turn/start payloads, clears currentTurnNumber outside active user turns, and omits stale nextGlobalCheckAt when disabled', async () => {
    const h = createHarness()
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    // Active user turn sets turnNumber and utterance
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 1,
      data: { turn: 7, source: { kind: 'user' } },
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 2,
      data: { turn: 7, source: { kind: 'user' }, content: '正常用户消息' },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(7)
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('正常用户消息')

    // Reminder turn/start must NEVER capture reminder text and must clear pending utterance/turnNumber
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 3,
      data: {
        turn: 8,
        source: { kind: 'user', form: 'reminder' },
        content: [{ type: 'text', text: '以后改叫我小鲸，别叫少爷了' }],
      },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    // Start a fresh real user turn, then end it -> currentTurnNumber must be undefined outside active user turn
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 4,
      data: { turn: 9, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(9)

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 5,
      data: { turn: 9 },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    // Pre-start user/message while idle must NOT expose turnNumber before turn/start flips activeTurnOrigin to 'user'
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 6,
      data: { turn: 10, source: { kind: 'user' }, content: '待开始消息' },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    // System turn/start clears turnNumber even without prior turn/end
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 7,
      data: { turn: 10, source: { kind: 'user' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBe(10)

    await h.runtime.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary: 'bg',
      text: 'bg body',
      incrementUnread: false,
    })
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 8,
      data: { turn: 11, source: { kind: 'dafeiyu-proactive' } },
    })
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    // Disabled global monitoring must NOT expose stale persisted nextGlobalCheckAt
    const staleNext = new Date(Date.now() + 30 * 60_000).toISOString()
    await h.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: false,
    }))
    await h.m3Store.updateProactivityState((cur) => ({
      ...cur,
      nextGlobalCheckAt: staleNext,
    }))
    const state = await h.runtime.getPublicState()
    expect(state.checkTelemetry.nextGlobalCheckAt).toBeUndefined()
  })

  it('clears pending utterance and enforces system turn origin for generic source.kind === "system" and reminder messages', async () => {
    const h = createHarness()
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    // 1. Pre-start user/message followed by source.kind === 'system' user/message clears utterance & pendingPreStartMessage
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 101,
      data: { turn: 20, source: { kind: 'user' }, content: '请记住我喜欢深色模式' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('请记住我喜欢深色模式')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 102,
      data: { turn: 20, source: { kind: 'system' }, content: 'system injected prompt' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()

    // Subsequent turn/start with no explicit sourceKind must NOT resurrect stale pre-start utterance
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 103,
      data: { turn: 20 },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 104,
      data: { turn: 20 },
    })

    // 2. Pre-start user/message followed by source.form === 'reminder' clears utterance & pendingPreStartMessage
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 105,
      data: { turn: 21, source: { kind: 'user' }, content: '记住我叫小鲸' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('记住我叫小鲸')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 106,
      data: { turn: 21, source: { kind: 'user', form: 'reminder' }, content: 'scheduled reminder' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 107,
      data: { turn: 21 },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 108,
      data: { turn: 21 },
    })

    // 3. turn/start with source.kind === 'system' (or other non-'user' source) enforces system origin and clears pending utterance
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 109,
      data: { turn: 22, source: { kind: 'user' }, content: '不要被系统回合继承' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('不要被系统回合继承')
    h.adapter.setTurnOrigin(sessionId, 'user')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 110,
      data: { turn: 22, source: { kind: 'system' } },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 111,
      data: { turn: 22 },
    })
    h.adapter.setTurnOrigin(sessionId, 'user')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 112,
      data: { turn: 23, source: { kind: 'cron-job' } },
    })
    expect(h.adapter.resolveOwnership(sessionId)?.turnOrigin).toBe('system')
    expect(h.runtime.getCurrentTurnNumber(sessionId)).toBeUndefined()

    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 113,
      data: { turn: 23 },
    })

    // 4. Pre-start user/message followed by arbitrary non-'user' user/message (e.g. 'cron-job') clears pending utterance even before source-less turn/start
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 114,
      data: { turn: 24, source: { kind: 'user' }, content: '不要被定时任务继承' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBe('不要被定时任务继承')
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'user/message',
      seq: 115,
      data: { turn: 24, source: { kind: 'cron-job' }, content: 'cron payload' },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/start',
      seq: 116,
      data: { turn: 24 },
    })
    expect(h.runtime.getLatestUserUtterance(sessionId)).toBeUndefined()
  })

  it('syncs pre-login deepseek-official companion session to authenticated deepseek-account without clobbering manual same-provider switches', async () => {
    let defaultModel: { provider: string; model: string; reasoningEffort?: string } = {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    }
    const h = createHarness({
      getModelRef: () => defaultModel,
    })
    const ensured = await h.runtime.ensureActiveSession()
    const sessionId = ensured.segment!.sessionId
    const rec = h.agentsMap.get(sessionId)!

    let selectedModel: { provider: string; model: string; reasoningEffort?: string } = {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    }
    const selectSpy = vi.fn((next: { provider: string; model: string; reasoningEffort?: string }) => {
      selectedModel = { ...next }
    })
    rec.agent.model = {
      current: () => ({ ...selectedModel }),
      select: selectSpy,
    }

    // 1. User logs in interactively -> default model provider flips from deepseek-official to deepseek-account
    defaultModel = {
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    }
    await h.runtime.getPublicState()
    expect(selectSpy).toHaveBeenCalledTimes(1)
    expect(selectSpy).toHaveBeenCalledWith({
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    })
    expect(selectedModel).toEqual(defaultModel)

    // 2. User manually switches model within deepseek-account (Flash -> Pro): must NOT be clobbered
    selectedModel = {
      provider: 'deepseek-account',
      model: 'deepseek-pro',
      reasoningEffort: 'high',
    }
    selectSpy.mockClear()
    await h.runtime.getPublicState()
    expect(selectSpy).not.toHaveBeenCalled()
    expect(selectedModel.model).toBe('deepseek-pro')

    // 3. MISSING_CREDENTIAL turn/end error self-heals a stale provider back to live default provider
    selectedModel = { provider: 'stale-provider', model: 'stale-model' }
    rec.agent.ctx.emit('session/event', rec.agent.session, {
      type: 'turn/end',
      seq: 201,
      data: {
        turn: 1,
        reason: {
          kind: 'error',
          error: { message: 'MISSING_CREDENTIAL: no API key for provider route "stale-provider"' },
        },
      },
    })
    expect(selectSpy).toHaveBeenCalledTimes(1)
    expect(selectedModel).toEqual(defaultModel)
  })
})
