import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dafeiyuDomainSchemas } from '../src/host/storage.js'
import DafeiyuService from '../src/host/index.js'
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
  }): Promise<{ status: number; headers: Record<string, string>; text: string; json: any }> {
    const pathname = opts.url.split('?')[0]!
    const exactMatch = routes.find((r) => r.kind === 'exact' && r.path === pathname)
    const prefixMatch = routes
      .filter((r) => r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(`${r.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0]
    const route = exactMatch ?? prefixMatch
    if (!route) {
      return { status: 404, headers: {}, text: 'Not found', json: null }
    }

    const req = new EventEmitter() as unknown as IncomingMessage
    ;(req as any).method = opts.method
    ;(req as any).url = opts.url
    ;(req as any).readableEnded = false
    ;(req as any).destroy = () => {}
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
    return { status: statusCode, headers: resHeaders, text, json }
  }

  return { routes, service, dispatch }
}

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
        status: 'idle',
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

function createMockSubprocessService() {
  return {
    spawn() {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      queueMicrotask(() => {
        stdout.end()
        stderr.end()
      })
      return {
        stdout,
        stderr,
        done: Promise.resolve({ exitCode: 1, signal: null }),
        terminate() {},
      }
    },
  }
}

function createMockLlmService(
  handler?: (
    cfg: any,
    opts: any,
    signal?: AbortSignal,
  ) => Promise<{ text: string; usage?: any }>,
) {
  const calls: Array<{ cfg: any; opts: any }> = []
  return {
    calls,
    service: {
      async prepareCall(cfg: any, signal?: AbortSignal) {
        return {
          config: cfg,
          async *stream(opts: any) {
            calls.push({ cfg, opts })
            if (handler) {
              const out = await handler(cfg, opts, signal)
              if (out.usage) {
                yield { type: 'usage', usage: out.usage }
              }
              yield { type: 'text-delta', delta: out.text }
              yield { type: 'finish', reason: 'stop' }
              return
            }
            yield {
              type: 'usage',
              usage: { inputTokens: 40, cachedTokens: 10, outputTokens: 15 },
            }
            yield {
              type: 'text-delta',
              delta: JSON.stringify({ decision: 'silent', reason: 'noop' }),
            }
            yield { type: 'finish', reason: 'stop' }
          },
        }
      },
    },
  }
}

const CSRF_HEADERS = {
  host: '127.0.0.1:3080',
  'x-dafeiyu-csrf': '1',
  'content-type': 'application/json',
}

describe('Host Wiring: Executors, Sources, Retained HTTP API & Retired M2 Route Removal', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function bootHarness(opts?: {
    foreignOwnerPid?: number
    llmHandler?: (cfg: any, opts: any, signal?: AbortSignal) => Promise<{ text: string; usage?: any }>
    dshSessions?: Array<{
      id: string
      title?: string
      cwd?: string
      updatedAt?: string
      events: Array<{ seq: number; role: 'user' | 'assistant'; text: string; time?: string }>
    }>
  }) {
    const temp = await createTempDshHome('dsh-host-api-')
    const ctx = new Context()
    const web = createMockWebServer()
    const agents = createMockAgentsService()
    const tools = createMockToolsService()
    const llm = createMockLlmService(opts?.llmHandler)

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
    ctx.provide('subprocess', createMockSubprocessService())
    ctx.provide('llm', llm.service)
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    })
    ctx.provide('tokenMeter', {
      measure: () => ({ totalTokens: 120, surfaceTokens: 90 }),
      contextPressure: () => ({ pressureTokens: 120, contextWindow: 100_000 }),
    })
    ctx.provide('compaction', {
      compactNow: vi.fn(async () => ({ ok: true })),
    })
    if (opts?.dshSessions) {
      ctx.provide('sessionQuery', {
        async filterSessions() {
          return opts.dshSessions!.map((s) => ({
            id: s.id,
            title: s.title,
            cwd: s.cwd,
            updatedAt: s.updatedAt ?? new Date().toISOString(),
          }))
        },
        async readSession(id: string) {
          const found = opts.dshSessions!.find((s) => s.id === id)
          if (!found) throw new Error(`Session ${id} not found`)
          return {
            session: { id: found.id, title: found.title, cwd: found.cwd },
            events: found.events,
          }
        },
      })
    }

    const serviceFiber = ctx.plugin(DafeiyuService)
    await serviceFiber
    const dafeiyu = (ctx as any).dafeiyu as DafeiyuService

    cleanups.push(async () => {
      await serviceFiber.dispose()
      await temp.cleanup()
    })

    return { ctx, temp, web, agents, tools, llm, dafeiyu, serviceFiber }
  }

  it('registers all 3 executors and 5 sources, supports GET /engines, GET /sources, PATCH /settings, and removes retired M2 routes', async () => {
    const { web, dafeiyu } = await bootHarness({
      dshSessions: [
        {
          id: 'ext_dsh_1',
          title: 'External refactor session',
          events: [{ seq: 1, role: 'user', text: 'Check api-key sk-secret1234567890abcd' }],
        },
      ],
    })

    expect(dafeiyu.executors.list().map((e) => e.id).sort()).toEqual(['agy', 'codex', 'dsh'])
    expect(dafeiyu.sources.list().map((s) => s.id).sort()).toEqual([
      'agy',
      'codex',
      'dsh',
      'folder',
      'github',
    ])

    const enginesRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/engines',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(enginesRes.status).toBe(200)
    expect(enginesRes.json.engines.map((e: any) => e.id).sort()).toEqual(['agy', 'codex', 'dsh'])

    const sourcesRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/sources',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(sourcesRes.status).toBe(200)
    expect(sourcesRes.json.sources).toHaveLength(5)

    // Invalid redaction pattern in PATCH /settings -> 400
    const badRedactionRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ redactionPatterns: ['(a+)+'] }),
    })
    expect(badRedactionRes.status).toBe(400)

    // Valid settings update persists redactionPatterns & timezone
    const patchRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        timezone: 'Asia/Shanghai',
        redactionPatterns: ['SECRET_TOKEN_[0-9]+'],
      }),
    })
    expect(patchRes.status).toBe(200)
    expect(patchRes.json.settings.timezone).toBe('Asia/Shanghai')
    expect(patchRes.json.settings.redactionPatterns).toContain('SECRET_TOKEN_[0-9]+')

    // Retired M2 HTTP routes return 404 (or 405 for read-only /tasks & /sources)
    const retiredRoutes: Array<{ method: string; url: string; body?: string; expected: number[] }> = [
      { method: 'POST', url: '/__dafeiyu/onboard', body: '{}', expected: [404] },
      { method: 'POST', url: '/__dafeiyu/segments/rotate', body: '{}', expected: [404] },
      { method: 'GET', url: '/__dafeiyu/templates', expected: [404] },
      { method: 'GET', url: '/__dafeiyu/budget', expected: [404] },
      { method: 'POST', url: '/__dafeiyu/steward/greet', body: '{}', expected: [404] },
      { method: 'POST', url: '/__dafeiyu/sources/scan', body: '{}', expected: [404, 405] },
      { method: 'POST', url: '/__dafeiyu/sources/enable-proactive', body: '{}', expected: [404, 405] },
      { method: 'GET', url: '/__dafeiyu/watchers', expected: [404] },
      { method: 'POST', url: '/__dafeiyu/watchers', body: '{}', expected: [404] },
      { method: 'GET', url: '/__dafeiyu/recaps', expected: [404] },
      { method: 'GET', url: '/__dafeiyu/sinks', expected: [404] },
      { method: 'GET', url: '/__dafeiyu/attention', expected: [404] },
      { method: 'POST', url: '/__dafeiyu/companion/mode', body: JSON.stringify({ mode: 'legacy_m2' }), expected: [404] },
      { method: 'POST', url: '/__dafeiyu/companion/legacy-workspace', body: JSON.stringify({ hidden: false }), expected: [404] },
    ]
    for (const r of retiredRoutes) {
      const res = await web.dispatch({
        method: r.method,
        url: r.url,
        headers: CSRF_HEADERS,
        body: r.body,
      })
      expect(r.expected, `${r.method} ${r.url} returned ${res.status}`).toContain(res.status)
    }
  })

  it('rejects missing CSRF (403) and passive mode (409) on active companion and settings mutation routes', async () => {
    const hOwner = await bootHarness()
    const mutations: Array<{ method: string; url: string; body?: string }> = [
      { method: 'PATCH', url: '/__dafeiyu/settings', body: JSON.stringify({ timezone: 'UTC' }) },
      { method: 'POST', url: '/__dafeiyu/companion/consent', body: JSON.stringify({ sourceConsent: { dsh: true } }) },
      { method: 'PATCH', url: '/__dafeiyu/companion/preferences', body: JSON.stringify({ userDisplayName: 'Test' }) },
      { method: 'POST', url: '/__dafeiyu/companion/mark-read' },
      { method: 'POST', url: '/__dafeiyu/companion/check-now', body: '{}' },
      { method: 'POST', url: '/__dafeiyu/companion/rotate', body: JSON.stringify({ reason: 'manual' }) },
      { method: 'POST', url: '/__dafeiyu/companion/recover' },
      { method: 'POST', url: '/__dafeiyu/companion/kb/config', body: JSON.stringify({ enabled: false }) },
    ]

    for (const m of mutations) {
      const res = await hOwner.web.dispatch({
        method: m.method,
        url: m.url,
        headers: { host: '127.0.0.1:3080', 'content-type': 'application/json' },
        body: m.body,
      })
      expect(res.status, `${m.method} ${m.url} without CSRF`).toBe(403)
    }

    const hPassive = await bootHarness({ foreignOwnerPid: process.pid })
    expect(hPassive.dafeiyu.lease.status().isOwner).toBe(false)

    for (const m of mutations) {
      const res = await hPassive.web.dispatch({
        method: m.method,
        url: m.url,
        headers: CSRF_HEADERS,
        body: m.body,
      })
      expect(res.status, `${m.method} ${m.url} in passive mode`).toBe(409)
      expect(res.json?.error).toBe('passive_mode')
    }
  })
})
