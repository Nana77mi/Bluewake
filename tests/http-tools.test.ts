import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS, PRESET_WORKER_READONLY, PRESET_WORKER_WRITE } from '../src/shared/constants.js'
import { dafeiyuDomainSchemas } from '../src/host/storage.js'
import DafeiyuService from '../src/host/index.js'
import * as policyPlugin from '../src/host/policy.js'
import { createTempDshHome } from './setup.js'

interface RegisteredWebRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth?: unknown
  handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => unknown
}

interface MockToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render: (args: unknown, val: unknown) => unknown }
  execute: (args: unknown, exec: any) => Promise<unknown>
}

function createMockWebServer() {
  const routes: RegisteredWebRoute[] = []

  const service = {
    register(route: RegisteredWebRoute) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx !== -1) routes.splice(idx, 1)
      }
    },
  }

  async function dispatch(opts: {
    method: string
    url: string
    headers?: Record<string, string | string[]>
    body?: string
    abortMidStream?: boolean
    emitCloseOnDestroy?: boolean
  }): Promise<{
    status: number
    headers: Record<string, string>
    text: string
    json: any
    destroyed: boolean
  }> {
    const pathname = opts.url.split('?')[0]!
    const exactMatch = routes.find((r) => r.kind === 'exact' && r.path === pathname)
    const prefixMatch = routes
      .filter((r) => r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(`${r.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0]
    const route = exactMatch ?? prefixMatch
    if (!route) {
      return { status: 404, headers: {}, text: 'Not found', json: null, destroyed: false }
    }

    const req = new EventEmitter() as unknown as IncomingMessage
    let destroyed = false
    ;(req as any).method = opts.method
    ;(req as any).url = opts.url
    ;(req as any).readableEnded = false
    ;(req as any).destroy = () => {
      destroyed = true
      if (opts.emitCloseOnDestroy) {
        req.emit('close')
      }
    }
    ;(req as any).headers = Object.fromEntries(
      Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    )

    const resHeaders: Record<string, string> = {}
    const chunks: Buffer[] = []
    let statusCode = 200
    let finished = false

    const res = {
      get statusCode() {
        return statusCode
      },
      set statusCode(code: number) {
        statusCode = code
      },
      get headersSent() {
        return finished
      },
      get writableEnded() {
        return finished
      },
      setHeader(k: string, v: string) {
        resHeaders[k.toLowerCase()] = String(v)
      },
      getHeader(k: string) {
        return resHeaders[k.toLowerCase()]
      },
      writeHead(code: number, headers?: Record<string, string>) {
        statusCode = code
        if (headers) {
          for (const [k, v] of Object.entries(headers)) {
            resHeaders[k.toLowerCase()] = String(v)
          }
        }
        return this
      },
      end(chunk?: string | Uint8Array) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk))
        }
        finished = true
        return this
      },
    } as unknown as ServerResponse

    const handlerPromise = Promise.resolve(route.handler(req, res))
    queueMicrotask(() => {
      if (opts.abortMidStream) {
        req.emit('data', Buffer.from('{"title":"par', 'utf8'))
        req.emit('aborted')
        req.emit('close')
        return
      }
      if (opts.body !== undefined) {
        req.emit('data', Buffer.from(opts.body, 'utf8'))
      }
      ;(req as any).readableEnded = true
      req.emit('end')
    })
    await handlerPromise
    if (!finished) {
      await new Promise((r) => setTimeout(r, 0))
    }

    const text = Buffer.concat(chunks).toString('utf8')
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    return { status: statusCode, headers: resHeaders, text, json, destroyed }
  }

  return { routes, service, dispatch }
}

/** Mimics DSH `@deepseek-ai/dsh-storage-domain` KvTable (exposes entries/keys/size, NO .list()). */
function createMockDshStorageDomainService() {
  const tables = new Map<string, Map<string, unknown>>()

  function getMap(name: string): Map<string, unknown> {
    let m = tables.get(name)
    if (!m) {
      m = new Map<string, unknown>()
      tables.set(name, m)
    }
    return m
  }

  return {
    async open() {
      return {
        table(name: string) {
          const map = getMap(name)
          const schema = (dafeiyuDomainSchemas as Record<string, any>)[name]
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
  }
}

function createMockAgentsService() {
  const handles = new Map<string, any>()
  const createdCalls: any[] = []
  const disposedIds: string[] = []
  const followups: Array<{ sessionId: string; msg: any }> = []
  const injects: Array<{ sessionId: string; msg: any }> = []

  const service = {
    async create(opts: any) {
      createdCalls.push(opts)
      const sessionId = opts.sessionId
      const agentCtx = new Context()
      const agent = {
        id: sessionId,
        session: {
          id: sessionId,
          header: {
            origin: opts.meta?.origin,
            agentPreset: opts.meta?.agentPreset,
            cwd: opts.meta?.cwd,
            sandbox: 'workspace-write',
          },
        },
        ctx: agentCtx,
        options: opts.agentOptions ?? {},
        async inject(msg: any) {
          injects.push({ sessionId, msg })
        },
        async followup(msg: any) {
          followups.push({ sessionId, msg })
        },
        async cancel() {},
      }
      if (opts.setup) {
        await opts.setup(agentCtx, agent)
      }
      const handle = {
        agent,
        async dispose() {
          disposedIds.push(sessionId)
          handles.delete(sessionId)
        },
      }
      handles.set(sessionId, handle)
      return handle
    },
    async resume(opts: any) {
      return this.create(opts)
    },
    get(sessionId: string) {
      return handles.get(sessionId)?.agent
    },
  }

  return { service, handles, createdCalls, disposedIds, followups, injects }
}

function createMockToolsService() {
  const registered = new Map<string, MockToolDef>()
  const guards: Array<(exec: any) => unknown> = []

  const service = {
    register(def: MockToolDef) {
      registered.set(def.name, def)
      return () => {
        registered.delete(def.name)
      }
    },
    guard(fn: (exec: any) => unknown) {
      guards.push(fn)
      return () => {
        const idx = guards.indexOf(fn)
        if (idx !== -1) guards.splice(idx, 1)
      }
    },
    restrict() {
      return () => {}
    },
  }

  return { service, registered, guards }
}

describe('Task 7: Host Adapter, Policy Subpath, Steward Tools, HTTP API, Cordis Service & cordis.patch.yml', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function bootHarness(opts?: { foreignOwnerPid?: number; dshHome?: string; llm?: any }) {
    const ownTemp = !opts?.dshHome
    const temp = opts?.dshHome
      ? { dshHome: opts.dshHome, cleanup: async () => {} }
      : await createTempDshHome()
    const ctx = new Context()
    const web = createMockWebServer()
    const agents = createMockAgentsService()
    const tools = createMockToolsService()
    const promptSections: Array<{ name: string; order: number; text: string | (() => string) }> = []
    let approvalPolicy: 'ask' | 'never' = 'ask'

    const systemPrompt = {
      section(sec: { name: string; order: number; text: string | (() => string) }) {
        promptSections.push(sec)
        return () => {
          const idx = promptSections.indexOf(sec)
          if (idx !== -1) promptSections.splice(idx, 1)
        }
      },
    }

    const approval = {
      get policy() {
        return approvalPolicy
      },
      setPolicy(next: 'ask' | 'never') {
        approvalPolicy = next
      },
      getPolicy() {
        return approvalPolicy
      },
    }

    if (opts?.foreignOwnerPid) {
      const dafeiyuDir = path.join(temp.dshHome, 'dafeiyu')
      await fs.mkdir(dafeiyuDir, { recursive: true })
      await fs.writeFile(
        path.join(dafeiyuDir, 'owner.lease'),
        JSON.stringify({
          instanceId: 'foreign_inst',
          pid: opts.foreignOwnerPid,
          hostKind: 'dsh',
          acquiredAt: Date.now() - 1000,
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
    }

    ctx.provide('storageDomain', createMockDshStorageDomainService())
    ctx.provide('homePaths', { resolveDshHome: () => temp.dshHome })
    ctx.provide('webServer', web.service)
    ctx.provide('agents', agents.service)
    ctx.provide('tools', tools.service)
    ctx.provide('systemPrompt', systemPrompt)
    ctx.provide('approval', approval)
    ctx.provide('tokenMeter', {
      measure: () => ({ totalTokens: 120, surfaceTokens: 90 }),
      contextPressure: () => ({ pressureTokens: 120, contextWindow: 100_000 }),
    })
    ctx.provide('compaction', {
      compactNow: vi.fn(async () => ({ ok: true })),
    })
    if (opts?.llm) {
      ctx.provide('llm', opts.llm)
    }

    const serviceFiber = ctx.plugin(DafeiyuService)
    await serviceFiber
    const dafeiyu = (ctx as any).dafeiyu as DafeiyuService

    const emitDsh = (name: string, ...args: unknown[]) =>
      (ctx.emit as (...a: unknown[]) => void)(name, ...args)
    const waterfallDsh = <T>(name: string, ...args: unknown[]): Promise<T> =>
      (ctx.waterfall as (...a: unknown[]) => Promise<T>)(name, ...args)

    cleanups.push(async () => {
      await serviceFiber.dispose()
      if (ownTemp) {
        await temp.cleanup()
      }
    })

    return {
      ctx,
      temp,
      web,
      agents,
      tools,
      promptSections,
      approval,
      dafeiyu,
      serviceFiber,
      emitDsh,
      waterfallDsh,
    }
  }

  it('registers all /__dafeiyu/* routes with auth: required and enforces CSRF Origin + X-Dafeiyu-CSRF checks (Review Focus #5)', async () => {
    const { web } = await bootHarness()
    expect(web.routes.length).toBeGreaterThan(0)
    for (const route of web.routes) {
      expect(route.auth).toBe('required')
      expect(route.path.startsWith('/__dafeiyu/')).toBe(true)
      expect(route.path.endsWith('/')).toBe(false)
    }

    // Mismatched Origin -> 403
    const evilRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'UTC' }),
    })
    expect(evilRes.status).toBe(403)

    // Missing Origin without X-Dafeiyu-CSRF: 1 -> 403
    const noCsrfRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'UTC' }),
    })
    expect(noCsrfRes.status).toBe(403)

    // Matching Origin -> 200
    const okRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'Asia/Shanghai' }),
    })
    expect(okRes.status).toBe(200)
    expect(okRes.json?.settings?.timezone).toBe('Asia/Shanghai')

    // Absent Origin WITH X-Dafeiyu-CSRF: 1 -> 200
    const csrfTokenRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        'x-dafeiyu-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'UTC' }),
    })
    expect(csrfTokenRes.status).toBe(200)
    expect(csrfTokenRes.json?.settings?.timezone).toBe('UTC')
  })

  it('returns 409 with ownerPid on mutating requests while passive, while GET /__dafeiyu/state returns 200 (Review Focus #5)', async () => {
    const { web, dafeiyu } = await bootHarness({ foreignOwnerPid: process.pid })
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    const getRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/state',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(getRes.status).toBe(200)
    expect(getRes.json?.lease?.isOwner).toBe(false)

    const postRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'Europe/London' }),
    })
    expect(postRes.status).toBe(409)
    expect(postRes.json?.ownerPid).toBe(process.pid)

    // Takeover while holder PID is alive still returns 409 (does not steal from live process)
    const takeoverWhileAlive = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/lease/takeover',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
      },
    })
    expect(takeoverWhileAlive.status).toBe(409)
  })

  it('worker policies do not mount steward tools and cordis.patch.yml defines only worker presets', async () => {
    const { ctx, tools } = await bootHarness()

    const roFiber = ctx.plugin(policyPlugin, { role: 'worker-readonly' })
    await roFiber
    expect(tools.registered.size).toBe(0)
    await roFiber.dispose()

    const patchRaw = await fs.readFile(path.resolve(process.cwd(), 'cordis.patch.yml'), 'utf8')
    expect(patchRaw).toContain('dsh-dafeiyu')
    expect(patchRaw).not.toContain('dafeiyu-steward')
    expect(patchRaw).toContain(PRESET_WORKER_READONLY)
    expect(patchRaw).toContain(PRESET_WORKER_WRITE)
    expect(patchRaw).toContain('dsh-dafeiyu/policy')
    expect(patchRaw).toContain('compaction-basic')
    expect(patchRaw).not.toContain('tool-ask-user')
  })

  it('wires approval/request to AttentionItem (+30m) and honors approval policy never-precedence + non-owned passthrough', async () => {
    const { ctx, approval, dafeiyu, waterfallDsh } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-write' })
    await workerFiber

    // Non-owned session passes through untouched
    const passthrough = await waterfallDsh(
      'approval/request',
      {
        agent: { session: { id: 'ordinary_sess_99' } },
        toolName: 'tool-bash',
        callId: 'call_ext',
        reason: 'Run curl',
      },
      async () => 'allowed-once',
    )
    expect(passthrough).toBe('allowed-once')
    expect(dafeiyu.tasks.listAttention('all')).toHaveLength(0)

    // Owned worker session creates AttentionItem(kind='approval', expiresAt=+30m)
    const workerSessionId = 'worker_sess_1'
    dafeiyu.registerOwnership(workerSessionId, {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'workspace-write',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'workspace-write',
      taskCardId: 'tc_worker_1',
      taskRunId: 'run_worker_1',
    })

    const approvalPromise = waterfallDsh(
      'approval/request',
      {
        agent: { session: { id: workerSessionId } },
        toolName: 'tool-bash',
        callId: 'call_w1',
        reason: 'Run external command',
      },
      async () => 'unavailable',
    )

    await new Promise((r) => setTimeout(r, 10))
    const openAtts = dafeiyu.tasks.listAttention('open')
    expect(openAtts).toHaveLength(1)
    expect(openAtts[0]!.kind).toBe('approval')
    expect(openAtts[0]!.expiresAt).toBeDefined()
    const deltaMs = Date.parse(openAtts[0]!.expiresAt!) - Date.parse(openAtts[0]!.createdAt)
    expect(deltaMs).toBe(DEFAULTS.approvalTimeoutMs)

    await dafeiyu.tasks.resolveAttention(openAtts[0]!.id, { decision: 'allow_once' })
    expect(await approvalPromise).toBe('allowed-once')

    // DSH approval policy 'never' rejects without prompting or creating AttentionItem
    approval.setPolicy('never')
    const neverPre = await waterfallDsh(
      'tools/pre-execute',
      {
        name: 'tool-bash',
        arguments: { command: 'echo hi && touch outside.txt' },
        agent: { session: { id: workerSessionId } },
      },
      async () => ({ kind: 'allow' }),
    )
    expect(neverPre).toMatchObject({ kind: 'deny' })
    expect(dafeiyu.tasks.listAttention('open')).toHaveLength(0)

    await workerFiber.dispose()
  })

  it('normalizes localized displayReason objects to plain strings and fast-rejects verificationOnly / danger-full-access worker approvals', async () => {
    const { ctx, dafeiyu, waterfallDsh } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-write' })
    await workerFiber

    // 1. Normal workspace-write worker with localized displayReason dictionary -> coerced to plain string
    const writeSessId = 'worker_localized_write'
    dafeiyu.registerOwnership(writeSessId, {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'workspace-write',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'workspace-write',
      taskCardId: 'tc_loc_1',
      taskRunId: 'run_loc_1',
    })

    const localizedPromise = waterfallDsh(
      'approval/request',
      {
        agent: { session: { id: writeSessId } },
        toolName: 'pwsh',
        callId: 'call_loc_1',
        reason: 'Run external check',
        displayReason: {
          en: 'Allow this external check',
          zh: '允许执行该外部检查',
        },
      },
      async () => 'unavailable',
    )

    await new Promise((r) => setTimeout(r, 10))
    const openLoc = dafeiyu.tasks.listAttention('open')
    expect(openLoc).toHaveLength(1)
    expect(typeof openLoc[0]!.summary).toBe('string')
    expect(openLoc[0]!.summary).toBe('允许执行该外部检查')
    expect(typeof openLoc[0]!.payload?.reason).toBe('string')
    await dafeiyu.tasks.resolveAttention(openLoc[0]!.id, { decision: 'deny' })
    expect(await localizedPromise).toBe('rejected')

    // 2. danger-full-access sandbox escalation on ANY worker -> immediate 'rejected', zero AttentionItem
    const escalationOutcome = await waterfallDsh(
      'approval/request',
      {
        agent: { session: { id: writeSessId } },
        toolName: 'pwsh',
        callId: 'call_esc_1',
        reason: 'escalate sandbox to danger-full-access: spawn EPERM',
        displayReason: {
          en: 'Allow this operation with danger-full-access permissions',
          zh: '允许本次操作使用 danger-full-access 权限',
        },
      },
      async () => 'allowed-once',
    )
    expect(escalationOutcome).toBe('rejected')
    expect(dafeiyu.tasks.listAttention('open')).toHaveLength(0)

    // 3. verificationOnly worker -> immediate 'rejected', zero AttentionItem (never blocks 30m)
    const verifySessId = 'worker_verify_fast_reject'
    dafeiyu.registerOwnership(verifySessId, {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'workspace-write',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      verificationOnly: true,
      taskCardId: 'tc_verify_1',
      taskRunId: 'run_verify_1',
    })

    const verifyOutcome = await waterfallDsh(
      'approval/request',
      {
        agent: { session: { id: verifySessId } },
        toolName: 'pwsh',
        callId: 'call_verify_1',
        reason: 'Need elevated shell',
      },
      async () => 'allowed-once',
    )
    expect(verifyOutcome).toBe('rejected')
    expect(dafeiyu.tasks.listAttention('open')).toHaveLength(0)

    await workerFiber.dispose()
  })

  it('serves read-only task/run/output and PATCH settings endpoints, creates workers with origin:side, and cleans up on dispose', async () => {
    const { web, agents, dafeiyu, emitDsh, serviceFiber } = await bootHarness()

    // Invalid JSON -> 400
    const badJson = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
      },
      body: '{bad json',
    })
    expect(badJson.status).toBe(400)

    // Zod validation failure -> 400
    const badBody = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
      },
      body: JSON.stringify({ language: 'fr' }),
    })
    expect(badBody.status).toBe(400)

    // Retired M2 mutation routes return 404/405
    const retiredOnboard = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/onboard',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
      body: '{}',
    })
    expect(retiredOnboard.status).toBe(404)

    const retiredPostTask = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/tasks',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
      body: JSON.stringify({ title: 'Nope' }),
    })
    expect(retiredPostTask.status).toBe(405)

    // Dispatch a worker task internally and inspect via read-only GET /tasks, /runs, /runs/:id/output
    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })
    const c1 = (await dafeiyu.createTask({ title: 'Worker check', origin: 'manual', isCandidate: false })).card!
    const dispatchRes = await dafeiyu.dispatchTask({
      taskCardId: c1.id,
      prompt: 'Inspect status',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(dispatchRes.status).toBe('running')
    const runId = dispatchRes.run!.id
    const workerSessionId = dispatchRes.run!.externalRef!
    const workerCreateCall = agents.createdCalls.find((c) => c.sessionId === workerSessionId)
    expect(workerCreateCall?.meta?.origin).toBe('side')
    expect(workerCreateCall?.meta?.agentPreset).toBe(PRESET_WORKER_READONLY)
    expect(workerCreateCall?.agentOptions?.maxSteps).toBe(DEFAULTS.taskMaxSteps)
    expect(dafeiyu.resolveOwnership(workerSessionId)?.role).toBe('worker')

    emitDsh('session/event', { id: workerSessionId }, {
      type: 'turn/end',
      text: 'All checks passed',
      usage: { inputTokens: 100, cachedTokens: 20, outputTokens: 25 },
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(dafeiyu.resolveOwnership(workerSessionId)).toBeUndefined()
    expect(agents.disposedIds).toContain(workerSessionId)

    const listRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/tasks',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(listRes.status).toBe(200)
    expect(listRes.json?.tasks.some((t: any) => t.id === c1.id)).toBe(true)

    const runsRes = await web.dispatch({
      method: 'GET',
      url: `/__dafeiyu/tasks/${c1.id}/runs`,
      headers: { host: '127.0.0.1:3080' },
    })
    expect(runsRes.status).toBe(200)
    expect(runsRes.json?.runs[0]?.usage?.billableEquivalentTokens).toBe(107)

    const outputRes = await web.dispatch({
      method: 'GET',
      url: `/__dafeiyu/runs/${runId}/output`,
      headers: { host: '127.0.0.1:3080' },
    })
    expect(outputRes.status).toBe(200)
    expect(outputRes.json?.output).toContain('All checks passed')

    // PATCH /__dafeiyu/settings
    const settingsRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
      body: JSON.stringify({ displayName: 'WhaleCompanion' }),
    })
    expect(settingsRes.status).toBe(200)
    expect(settingsRes.json?.settings?.displayName).toBe('WhaleCompanion')

    // agent/disposed cleans up tracked per-agent disposer immediately
    let customDisposed = false
    dafeiyu.trackAgentDisposer('tracked_sess_x', () => {
      customDisposed = true
    })
    emitDsh('agent/disposed', { session: { id: 'tracked_sess_x' } })
    expect(customDisposed).toBe(true)

    await serviceFiber.dispose()
    expect(agents.handles.size).toBe(0)
  })

  it('POST /__dafeiyu/lease/takeover reclaims lease from dead PID while passive', async () => {
    // 99999999 is non-existent PID; defaultIsPidAlive returns false -> wait, OwnerLease.start()
    // immediately reclaims dead PIDs. To test takeover while passive, use a live PID first,
    // then overwrite the lease file on disk with a dead PID and call /__dafeiyu/lease/takeover.
    const { web, temp, dafeiyu } = await bootHarness({ foreignOwnerPid: process.pid })
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_inst',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )

    const takeoverRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/lease/takeover',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
    })
    expect(takeoverRes.status).toBe(200)
    expect(takeoverRes.json?.ok).toBe(true)
    expect(dafeiyu.lease.status().isOwner).toBe(true)
  })

  it('[Fix Round 1 / Important #3] stop() awaits active owner reconciliation and lease demotion cancels pending approvals & worker handles', async () => {
    const { ctx, temp, agents, dafeiyu, serviceFiber } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-write' })
    await workerFiber

    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })

    // Verify runMaintenanceTick overlap guard prevents concurrent tickFollowUps execution
    let releaseTick!: () => void
    const tickSpy = vi.spyOn(dafeiyu.tasks, 'tickFollowUps').mockImplementationOnce(
      () =>
        new Promise((res) => {
          releaseTick = () => res([])
        }),
    )
    const t1 = (dafeiyu as any).runMaintenanceTick()
    const t2 = (dafeiyu as any).runMaintenanceTick()
    expect(tickSpy).toHaveBeenCalledTimes(1)
    releaseTick()
    await Promise.all([t1, t2])
    tickSpy.mockRestore()

    // Start a worker run and pending approval
    const card = (await dafeiyu.createTask({ title: 'Long worker', origin: 'manual', isCandidate: false })).card!
    const dispatchRes = await dafeiyu.dispatchTask({
      taskCardId: card.id,
      prompt: 'Run long task',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'workspace-write',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(dispatchRes.status).toBe('running')
    const workerSid = dispatchRes.run!.externalRef!

    const pendingApproval = dafeiyu.sentinel.createPendingApproval('apr_demote', 60_000)

    // Overwrite owner.lease with another live PID and trigger OwnerLease tick -> demotion
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'other_live_inst',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)
    await expect(pendingApproval).resolves.toBe('denied')
    await new Promise((r) => setTimeout(r, 20))
    expect(agents.disposedIds).toContain(workerSid)

    // Reclaim lease with in-flight reconcile + stop() awaiting active ownerReconcilePromise
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_inst_2',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    const reconcileSpy = vi.spyOn(dafeiyu.tasks, 'reconcileOnOwnerStart')
    let releaseReconcile!: () => void
    reconcileSpy.mockImplementationOnce(
      () =>
        new Promise((res) => {
          releaseReconcile = () => res({ requeued: 0, interrupted: 0 })
        }),
    )
    await dafeiyu.lease.forceTakeoverIfDead()
    const acqPromise = dafeiyu.onLeaseAcquired()
    const stopPromise = serviceFiber.dispose()
    await new Promise((r) => setTimeout(r, 15))
    // Domain must not be closed while ownerReconcilePromise is still running
    expect((dafeiyu as any).domain).not.toBeNull()
    releaseReconcile()
    await Promise.all([acqPromise, stopPromise])
    expect((dafeiyu as any).domain).toBeNull()
  })

  it('[Fix Round 1 / Important #4] treats object-shaped error/aborted/cancelled turn/end reasons as worker failure and scopes step/end by session', async () => {
    const { agents, dafeiyu, emitDsh } = await bootHarness()
    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })
    const card = (await dafeiyu.createTask({ title: 'Object reason fail', origin: 'manual', isCandidate: false })).card!
    const res = await dafeiyu.dispatchTask({
      taskCardId: card.id,
      prompt: 'Do work',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    const workerSid = res.run!.externalRef!
    const workerAgent = agents.service.get(workerSid)!
    const cancelSpy = vi.spyOn(workerAgent, 'cancel')

    // step/end from another session must NOT cancel this worker
    for (let i = 0; i < DEFAULTS.taskMaxSteps + 2; i += 1) {
      workerAgent.ctx.emit('session/event', { id: 'other_worker_sid' }, { type: 'step/end' })
    }
    expect(cancelSpy).not.toHaveBeenCalled()

    // Object-shaped aborted reason must fail the TaskRun instead of succeeding
    emitDsh('session/event', { id: workerSid }, {
      type: 'turn/end',
      reason: { kind: 'aborted', failure: 'step limit exceeded' },
      text: 'Partial text',
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(dafeiyu.tasks.getCard(card.id)?.status).toBe('failed')
    expect(dafeiyu.tasks.listRuns(card.id)[0]?.status).toBe('failed')
    expect(dafeiyu.tasks.listRuns(card.id)[0]?.errorRaw).toContain('aborted')
  })

  it('[Fix Round 1 / Important #5] rejects multi-value headers, unsupported Content-Type, aborted streams, and oversized bodies cleanly', async () => {
    const { web } = await bootHarness()

    const dupOrigin = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: ['http://127.0.0.1:3080', 'https://evil.example'],
        'content-type': 'application/json',
      },
      body: JSON.stringify({ timezone: 'UTC' }),
    })
    expect(dupOrigin.status).toBe(403)

    const wrongCt = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'text/plain; charset=utf-8',
      },
      body: JSON.stringify({ timezone: 'UTC' }),
    })
    expect(wrongCt.status).toBe(415)

    const abortedRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json; charset=utf-8',
      },
      abortMidStream: true,
    })
    expect(abortedRes.status).toBe(400)

    const bigRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ displayName: 'x'.repeat(1024 * 1024 + 64) }),
    })
    expect(bigRes.status).toBe(413)
    expect(bigRes.destroyed).toBe(true)
  })

  it('[Fix Round 1 / Important #6 & #8] surfaces storageDomain spec errors and isolates shell group in cordis.patch.yml', async () => {
    // Important #6: openDafeiyuStorageDomain must not swallow domainTable/defineDomain errors
    vi.resetModules()
    vi.doMock('@deepseek-ai/dsh-storage-domain', () => ({
      domainTable: () => {
        throw new Error('Schema validation boom')
      },
      defineDomain: (s: unknown) => s,
    }))
    try {
      const adapterMod = await import('../src/host/adapter.js')
      await expect(
        adapterMod.openDafeiyuStorageDomain({ open: vi.fn() } as any),
      ).rejects.toThrow(/Schema validation boom/)
    } finally {
      vi.doUnmock('@deepseek-ai/dsh-storage-domain')
      vi.resetModules()
    }

    // Regression: when @deepseek-ai/dsh-storage-domain cannot be resolved (e.g. symlinked `link:`
    // installs), fallback DomainSpec must still wrap every table as `{ valueSchema }` so DSH
    // storageDomain.open() can call `tableSpec.valueSchema.parse(raw)` on persisted records.
    const capturedSpecs: any[] = []
    const fallbackAdapter = await import('../src/host/adapter.js')
    const rawPutSpy = vi.fn(async () => {})
    const fakeDomain = {
      table: vi.fn(() => ({
        get: vi.fn(),
        entries: () => [],
        put: rawPutSpy,
        update: vi.fn(),
        delete: vi.fn(async () => false),
      })),
      close: vi.fn(async () => {}),
    }
    const openedDomain = await fallbackAdapter.openDafeiyuStorageDomain({
      open: async (spec: any) => {
        capturedSpecs.push(spec)
        return fakeDomain
      },
    } as any)
    expect(capturedSpecs).toHaveLength(1)
    expect(capturedSpecs[0]).toMatchObject({
      name: 'dafeiyu_v1',
      version: 1,
      invalidRecords: 'backup-and-skip',
    })
    for (const tableName of ['meta', 'segments', 'task_cards', 'attention_items']) {
      expect(typeof capturedSpecs[0].tables[tableName]?.valueSchema?.parse).toBe('function')
    }
    // Write-boundary validation must reject schema-invalid records BEFORE touching raw.put
    await expect(
      openedDomain.table('attention_items').put('att_bad', {
        id: 'att_bad',
        kind: 'approval',
        title: 'Approve pwsh',
        summary: { en: 'localized object not allowed', zh: '不允许对象' } as any,
        status: 'open',
        createdAt: '2026-12-25T00:00:00.000Z',
      }),
    ).rejects.toThrow()
    expect(rawPutSpy).not.toHaveBeenCalled()
    expect(() =>
      capturedSpecs[0].tables.segments.valueSchema.parse({
        id: 'seg_1',
        seq: 1,
        sessionId: 'steward_1',
        status: 'active',
        createdAt: '2026-12-16T00:00:00.000Z',
        compactionCount: 0,
        turnCount: 0,
      }),
    ).not.toThrow()
    expect(() => capturedSpecs[0].tables.meta.valueSchema.parse({})).toThrow()

    // Important #8: cordis.patch.yml mounts OS-gated worker shell tools matching DSH 0.3.0-rc.4 schemas without stale timeoutMs
    const patchRaw = await fs.readFile(path.resolve(process.cwd(), 'cordis.patch.yml'), 'utf8')
    expect(patchRaw).toContain("name: '@deepseek-ai/dsh-tool-bash'")
    expect(patchRaw).toContain("name: '@deepseek-ai/dsh-tool-pwsh'")
    const toolBashBlock = patchRaw.split('- id: tool-bash')[1]!.split('- id: tool-pwsh')[0]!
    const toolPwshBlock = patchRaw.split('- id: tool-pwsh')[1]!.split('- id: tool-fs')[0]!
    expect(toolBashBlock).toContain("process.platform === 'win32'")
    expect(toolPwshBlock).toContain("process.platform !== 'win32'")
    expect(toolBashBlock).not.toContain('timeoutMs')
    expect(toolPwshBlock).not.toContain('timeoutMs')
  })

  it('[Fix Round 2 / Important #2] lease demotion suspends TaskManager and disposes workers cleanly without mutating storage, draining queue, or hanging sendAndWait', async () => {
    const { ctx, temp, agents, dafeiyu, emitDsh } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-readonly' })
    await workerFiber

    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })

    // Wrap builtin 'dsh' executor start() to observe whether every worker handle.result (sendAndWait) settles cleanly
    const dshAdapter = dafeiyu.executors.get('dsh')!
    const origStart = dshAdapter.start.bind(dshAdapter)
    const settledResults: Array<Promise<string>> = []
    dshAdapter.start = async (req) => {
      const handle = await origStart(req)
      settledResults.push(
        handle.result.then(
          (r) => `ok:${r.outcome}`,
          (err) => `err:${err instanceof Error ? err.message : String(err)}`,
        ),
      )
      return handle
    }

    // Dispatch 4 concurrent active runs (3 system + 1 user) + 1 queued system run (all dsh/readonly)
    const activeEntries: Array<{ cardId: string; runId: string; workerSid: string }> = []
    for (let i = 0; i < 3; i += 1) {
      const card = (await dafeiyu.createTask({ title: `Sys worker ${i}`, origin: 'manual', isCandidate: false })).card!
      const res = await dafeiyu.dispatchTask({
        taskCardId: card.id,
        prompt: `Run system worker ${i}`,
        engine: 'dsh',
        cwd: dafeiyu.store.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'system',
        accessMode: 'workspace-write',
      })
      expect(res.status).toBe('running')
      activeEntries.push({ cardId: card.id, runId: res.run!.id, workerSid: res.run!.externalRef! })
    }

    const userCard = (await dafeiyu.createTask({ title: 'User worker', origin: 'manual', isCandidate: false })).card!
    const userRes = await dafeiyu.dispatchTask({
      taskCardId: userCard.id,
      prompt: 'Run user worker',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(userRes.status).toBe('running')
    activeEntries.push({
      cardId: userCard.id,
      runId: userRes.run!.id,
      workerSid: userRes.run!.externalRef!,
    })

    const queuedCard = (await dafeiyu.createTask({ title: 'Queued worker', origin: 'manual', isCandidate: false })).card!
    const queuedRes = await dafeiyu.dispatchTask({
      taskCardId: queuedCard.id,
      prompt: 'Queued work',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    expect(queuedRes.status).toBe('queued')
    expect(settledResults).toHaveLength(4)

    // Cover both cancel() behaviors:
    // - workers 0,1,3: cancel() does NOT emit turn/end synchronously
    // - worker 2: cancel() DOES emit turn/end synchronously
    const syncCancelSid = activeEntries[2]!.workerSid
    const syncCancelAgent = agents.service.get(syncCancelSid)!
    syncCancelAgent.cancel = async () => {
      emitDsh('session/event', { id: syncCancelSid }, { type: 'turn/end', reason: { kind: 'cancelled' } })
    }

    const createdCountBeforeDemote = agents.createdCalls.length

    // Overwrite owner.lease with another live PID and trigger OwnerLease tick -> handleLeaseDemoted()
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'other_live_inst',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    // Every in-flight sendAndWait must settle cleanly (zero hung promises)
    const outcomes = await Promise.all(settledResults.splice(0, settledResults.length))
    expect(outcomes).toHaveLength(4)
    expect(outcomes.every((o) => o.startsWith('err:'))).toBe(true)

    await new Promise((r) => setTimeout(r, 25))

    // Workers disposed, turnEndListeners cleaned up, TaskManager runningRuns empty
    for (const entry of activeEntries) {
      expect(agents.disposedIds).toContain(entry.workerSid)
      expect(agents.service.get(entry.workerSid)).toBeUndefined()
      expect(dafeiyu.tasks.listRuns(entry.cardId)[0]?.status).toBe('running')
      expect(dafeiyu.tasks.getCard(entry.cardId)?.status).toBe('running')
    }
    expect((dafeiyu as any).adapter.turnEndListeners.size).toBe(0)
    expect((dafeiyu as any).tasks.runningRuns.size).toBe(0)

    // Queued run stayed queued (drainQueue did NOT launch it) and zero task_failed attentions were created
    expect(dafeiyu.tasks.listRuns(queuedCard.id)[0]?.status).toBe('queued')
    expect(agents.createdCalls.length).toBe(createdCountBeforeDemote)
    expect(dafeiyu.tasks.listAttention('open').filter((a) => a.kind === 'task_failed')).toHaveLength(0)

    // Reclaim ownership later -> reconcileOnOwnerStart re-queues & drains cleanly
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_inst_reclaim',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)
    await (dafeiyu as any).ownerReconcilePromise
    await new Promise((r) => setTimeout(r, 180))

    // 4 reconciled dsh/readonly runs started on fresh worker sessions
    const newWorkers = agents.createdCalls.slice(createdCountBeforeDemote)
    expect(newWorkers).toHaveLength(4)
    for (const w of newWorkers) {
      emitDsh('session/event', { id: w.sessionId }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Recovered ok' })
    }
    await new Promise((r) => setTimeout(r, 40))

    // The 5th queued run also drains and starts after a slot opens
    const finalWorkers = agents.createdCalls.slice(createdCountBeforeDemote + 4)
    expect(finalWorkers).toHaveLength(1)
    emitDsh('session/event', { id: finalWorkers[0]!.sessionId }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Queued ok' })
    await Promise.all(settledResults)
    await new Promise((r) => setTimeout(r, 40))

    for (const entry of activeEntries) {
      expect(dafeiyu.tasks.getCard(entry.cardId)?.status).toBe('done')
    }
    expect(dafeiyu.tasks.getCard(queuedCard.id)?.status).toBe('done')

    await workerFiber.dispose()
  })

  it('[Fix Round 3 / Important #1] serializes rapid lease demote -> re-acquire and acquire -> demote -> re-acquire without destroying newly recovered workers', async () => {
    const { ctx, temp, agents, dafeiyu, emitDsh, serviceFiber } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-readonly' })
    await workerFiber
    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })

    // --- Interleaving A: Slow disposeAllWorkers() during demotion + rapid re-acquisition ---
    const card1 = (await dafeiyu.createTask({ title: 'Rapid reclaim 1', origin: 'manual', isCandidate: false })).card!
    const run1 = await dafeiyu.dispatchTask({
      taskCardId: card1.id,
      prompt: 'Run 1',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(run1.status).toBe('running')
    const oldWorkerSid = run1.run!.externalRef!

    const adapter = (dafeiyu as any).adapter
    const origDisposeAllWorkers = adapter.disposeAllWorkers.bind(adapter)
    let markDisposeStarted!: () => void
    const disposeStarted = new Promise<void>((r) => {
      markDisposeStarted = r
    })
    let releaseDispose!: () => void
    const disposeGate = new Promise<void>((r) => {
      releaseDispose = r
    })
    let blockDisposeOnce = true
    adapter.disposeAllWorkers = async () => {
      if (blockDisposeOnce) {
        blockDisposeOnce = false
        markDisposeStarted()
        await disposeGate
      }
      return origDisposeAllWorkers()
    }

    const createdBeforeDemote = agents.createdCalls.length

    // Demote -> disposeAllWorkers() blocks inside leaseTransitionChain
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'foreign_live_1',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)
    await disposeStarted

    // Rapidly reclaim lease BEFORE old-worker disposal completes!
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_owner_1',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)

    // Queued acquire must wait behind old-worker disposal on leaseTransitionChain
    await new Promise((r) => setTimeout(r, 25))
    expect(agents.createdCalls.length).toBe(createdBeforeDemote)

    // Let old-worker disposal finish -> queued acquire recovers run1 onto fresh worker
    releaseDispose()
    await (dafeiyu as any).leaseTransitionChain
    await new Promise((r) => setTimeout(r, 140))

    expect(agents.disposedIds).toContain(oldWorkerSid)
    expect(agents.service.get(oldWorkerSid)).toBeUndefined()
    const newWorkersA = agents.createdCalls.slice(createdBeforeDemote)
    expect(newWorkersA).toHaveLength(1)
    const freshSidA = newWorkersA[0]!.sessionId
    expect(freshSidA).not.toBe(oldWorkerSid)
    // Freshly recovered worker must NOT be destroyed by the earlier demote's disposeAllWorkers
    expect(agents.service.get(freshSidA)).toBeDefined()
    expect(agents.disposedIds).not.toContain(freshSidA)

    emitDsh('session/event', { id: freshSidA }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Done A' })
    await new Promise((r) => setTimeout(r, 40))
    expect(dafeiyu.tasks.getCard(card1.id)?.status).toBe('done')

    // --- Interleaving B: Acquire #1 paused mid-reconcile -> demote -> rapid re-acquire -> release ---
    const card2 = (await dafeiyu.createTask({ title: 'Rapid flip 2', origin: 'manual', isCandidate: false })).card!
    const run2 = await dafeiyu.dispatchTask({
      taskCardId: card2.id,
      prompt: 'Run 2',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    expect(run2.status).toBe('running')

    // Cleanly demote once so card2/run2 remain 'running' on disk awaiting owner reconciliation
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'foreign_live_2',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await dafeiyu.lease.tick()
    await (dafeiyu as any).leaseTransitionChain

    // Pause the next task_runs.update() inside reconcileOnOwnerStart()
    let markReconcilePaused!: () => void
    const reconcilePaused = new Promise<void>((r) => {
      markReconcilePaused = r
    })
    let releaseReconcileUpdate!: () => void
    const reconcileUpdateGate = new Promise<void>((r) => {
      releaseReconcileUpdate = r
    })
    let pauseNextUpdate = true
    const origTable = dafeiyu.store.table.bind(dafeiyu.store)
    const tableSpy = vi.spyOn(dafeiyu.store, 'table').mockImplementation(((name: any) => {
      const handle = origTable(name)
      if (name === 'task_runs' && pauseNextUpdate) {
        const origUpdate = handle.update.bind(handle)
        return {
          ...handle,
          update: async (key: string, updater: any) => {
            if (pauseNextUpdate) {
              pauseNextUpdate = false
              markReconcilePaused()
              await reconcileUpdateGate
            }
            return origUpdate(key, updater)
          },
        }
      }
      return handle
    }) as any)

    const createdBeforeFlip = agents.createdCalls.length

    // Trigger Acquire #1 and wait until it pauses mid-reconcile
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_owner_2',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)
    await reconcilePaused

    // While Acquire #1 is paused: demote -> immediately re-acquire!
    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'foreign_live_3',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    await fs.writeFile(
      path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_owner_3',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)

    // Unblock Acquire #1's paused store update -> Acquire #1 halts immediately, demote disposes, Acquire #2 recovers!
    releaseReconcileUpdate()
    await (dafeiyu as any).leaseTransitionChain
    await new Promise((r) => setTimeout(r, 140))
    tableSpy.mockRestore()

    const newWorkersB = agents.createdCalls.slice(createdBeforeFlip)
    expect(newWorkersB).toHaveLength(1)
    const freshSidB = newWorkersB[0]!.sessionId
    expect(agents.service.get(freshSidB)).toBeDefined()
    expect(agents.disposedIds).not.toContain(freshSidB)

    emitDsh('session/event', { id: freshSidB }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Done B' })
    await new Promise((r) => setTimeout(r, 40))
    expect(dafeiyu.tasks.getCard(card2.id)?.status).toBe('done')

    // Ensure stop() drains leaseTransitionChain cleanly without deadlocking
    await workerFiber.dispose()
    await serviceFiber.dispose()
    expect((dafeiyu as any).domain).toBeNull()
  })

  it('[Fix Round 4 / Important #1] skips superseded R2 and re-suspends before D2 under 4-step oscillation, and aborts post-reconcile steps of superseded R1', async () => {
    const { ctx, temp, agents, dafeiyu, emitDsh, serviceFiber } = await bootHarness()
    const workerFiber = ctx.plugin(policyPlugin, { role: 'worker-readonly' })
    await workerFiber
    await dafeiyu.store.updateSettings({ allowlistRoots: [dafeiyu.store.paths.workspaceDir] })

    const writeForeignLease = async (instanceId: string) => {
      await fs.writeFile(
        path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
        JSON.stringify({
          instanceId,
          pid: process.pid,
          hostKind: 'dsh',
          acquiredAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
    }

    const writeDeadLease = async (instanceId: string) => {
      await fs.writeFile(
        path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
        JSON.stringify({
          instanceId,
          pid: 999_999_999,
          hostKind: 'dsh',
          acquiredAt: Date.now() - 1000,
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
    }

    // --- Part A: 4-step rapid oscillation (demote #1 -> acquire #2 -> demote #2 -> acquire #3) while demote #1's disposeAllWorkers() is paused ---
    const cardA = (await dafeiyu.createTask({ title: 'Four-step osc A', origin: 'manual', isCandidate: false })).card!
    const runA = await dafeiyu.dispatchTask({
      taskCardId: cardA.id,
      prompt: 'Run 4-step A',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    expect(runA.status).toBe('running')
    const oldSidA = runA.run!.externalRef!

    const adapter = (dafeiyu as any).adapter
    const origDisposeAllWorkers = adapter.disposeAllWorkers.bind(adapter)
    let markDisposeStarted!: () => void
    const disposeStarted = new Promise<void>((r) => {
      markDisposeStarted = r
    })
    let releaseDispose!: () => void
    const disposeGate = new Promise<void>((r) => {
      releaseDispose = r
    })
    let pauseFirstDispose = true
    adapter.disposeAllWorkers = async () => {
      if (pauseFirstDispose) {
        pauseFirstDispose = false
        markDisposeStarted()
        await disposeGate
      }
      return origDisposeAllWorkers()
    }

    const reconcileSpy = vi.spyOn(dafeiyu.tasks, 'reconcileOnOwnerStart')
    const createdBeforeOsc = agents.createdCalls.length
    const reconcileBeforeOsc = reconcileSpy.mock.calls.length

    // Step 1: demote #1 -> blocks inside disposeAllWorkers()
    await writeForeignLease('foreign_4step_1')
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)
    expect((dafeiyu as any).maintenanceTimer).toBeNull()
    await disposeStarted

    // Step 2: acquire #2 -> queues R2 behind D1
    await writeDeadLease('dead_4step_2')
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)

    // Step 3: demote #2 -> tasks.suspended is already true at enqueue time, queues D2 behind R2
    await writeForeignLease('foreign_4step_2')
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    // Step 4: acquire #3 -> flips isOwner back to true BEFORE D1 finishes, queues R3 behind D2
    await writeDeadLease('dead_4step_3')
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)
    expect(dafeiyu.lease.status().isOwner).toBe(true)

    // Unblock demote #1 -> R2 must be skipped, D2 must not destroy R3's newly recovered worker, and R3 must recover cleanly
    releaseDispose()
    await (dafeiyu as any).leaseTransitionChain
    await new Promise((r) => setTimeout(r, 150))
    adapter.disposeAllWorkers = origDisposeAllWorkers

    expect(reconcileSpy.mock.calls.length - reconcileBeforeOsc).toBe(1)
    expect(agents.disposedIds).toContain(oldSidA)
    expect(agents.service.get(oldSidA)).toBeUndefined()

    const newWorkersA = agents.createdCalls.slice(createdBeforeOsc)
    expect(newWorkersA).toHaveLength(1)
    const freshSidA = newWorkersA[0]!.sessionId
    expect(freshSidA).not.toBe(oldSidA)
    expect(agents.service.get(freshSidA)).toBeDefined()
    expect(agents.disposedIds).not.toContain(freshSidA)

    expect(dafeiyu.tasks.listAttention('open').filter((a) => a.kind === 'task_failed')).toHaveLength(0)
    expect(dafeiyu.tasks.getCard(cardA.id)?.status).toBe('running')
    expect(dafeiyu.lease.status().isOwner).toBe(true)
    expect((dafeiyu as any).tasks.suspended).toBe(false)
    expect((dafeiyu as any).maintenanceTimer).not.toBeNull()

    emitDsh('session/event', { id: freshSidA }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Done 4-step A' })
    await new Promise((r) => setTimeout(r, 40))
    expect(dafeiyu.tasks.getCard(cardA.id)?.status).toBe('done')

    // --- Part B: acquire #1 paused inside reconcileOnOwnerStart -> demote #1 -> acquire #2 must NOT run post-reconcile steps of R1 ---
    await dafeiyu.m3Store.updateCompanionMeta((cur) => ({ ...cur, onboarded: true }))
    const cardB = (await dafeiyu.createTask({ title: 'Post-reconcile guard B', origin: 'manual', isCandidate: false })).card!
    const runB = await dafeiyu.dispatchTask({
      taskCardId: cardB.id,
      prompt: 'Run B',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'system',
      accessMode: 'workspace-write',
    })
    expect(runB.status).toBe('running')

    // Demote once cleanly so cardB/runB wait in 'running' state for owner reconciliation
    await writeForeignLease('foreign_part_b_1')
    await dafeiyu.lease.tick()
    await (dafeiyu as any).leaseTransitionChain

    const ensureCompanionSpy = vi.spyOn(dafeiyu.companion, 'ensureActiveSession')

    let markReconcilePaused!: () => void
    const reconcilePaused = new Promise<void>((r) => {
      markReconcilePaused = r
    })
    let releaseReconcileUpdate!: () => void
    const reconcileUpdateGate = new Promise<void>((r) => {
      releaseReconcileUpdate = r
    })
    let pauseNextUpdate = true
    const origTable = dafeiyu.store.table.bind(dafeiyu.store)
    const tableSpy = vi.spyOn(dafeiyu.store, 'table').mockImplementation(((name: any) => {
      const handle = origTable(name)
      if (name === 'task_runs' && pauseNextUpdate) {
        const origUpdate = handle.update.bind(handle)
        return {
          ...handle,
          update: async (key: string, updater: any) => {
            if (pauseNextUpdate) {
              pauseNextUpdate = false
              markReconcilePaused()
              await reconcileUpdateGate
            }
            return origUpdate(key, updater)
          },
        }
      }
      return handle
    }) as any)

    const createdBeforePartB = agents.createdCalls.length

    // Trigger acquire #1 and wait until R1 pauses mid-reconcile
    await writeDeadLease('dead_part_b_1')
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)
    await reconcilePaused

    // While R1 is paused: demote #1 -> immediately acquire #2
    await writeForeignLease('foreign_part_b_2')
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)

    await writeDeadLease('dead_part_b_2')
    expect(await dafeiyu.lease.forceTakeoverIfDead()).toBe(true)
    expect(dafeiyu.lease.status().isOwner).toBe(true)

    // Unblock R1 -> R1 must exit before ensureActiveSession; only R2 runs it once
    releaseReconcileUpdate()
    await (dafeiyu as any).leaseTransitionChain
    await new Promise((r) => setTimeout(r, 150))
    tableSpy.mockRestore()

    expect(ensureCompanionSpy).toHaveBeenCalledTimes(1)

    const newWorkersB = agents.createdCalls
      .slice(createdBeforePartB)
      .filter((c) => c.sessionId.startsWith('wkr_'))
    expect(newWorkersB).toHaveLength(1)
    const freshSidB = newWorkersB[0]!.sessionId
    expect(agents.service.get(freshSidB)).toBeDefined()
    expect(agents.disposedIds).not.toContain(freshSidB)

    emitDsh('session/event', { id: freshSidB }, { type: 'turn/end', reason: { kind: 'stop' }, text: 'Done B' })
    await new Promise((r) => setTimeout(r, 40))
    expect(dafeiyu.tasks.getCard(cardB.id)?.status).toBe('done')
    expect((dafeiyu as any).maintenanceTimer).not.toBeNull()

    reconcileSpy.mockRestore()
    ensureCompanionSpy.mockRestore()
    await workerFiber.dispose()
    await serviceFiber.dispose()
    expect((dafeiyu as any).domain).toBeNull()
  })

  it('returns 413 even when req.destroy() synchronously emits close', async () => {
    const { web } = await bootHarness()

    // Oversized body (> 1 MiB) with synchronous 'close' emission inside req.destroy() must still return 413
    const oversized = JSON.stringify({ displayName: 'x'.repeat(1024 * 1024 + 64) })
    const res413 = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
      },
      body: oversized,
      emitCloseOnDestroy: true,
    })
    expect(res413.status).toBe(413)
    expect(res413.json?.error).toBe('payload_too_large')
    expect(res413.destroyed).toBe(true)
  })
})
