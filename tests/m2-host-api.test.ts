import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeBillableEquivalentTokens } from '../src/shared/schemas.js'
import { dafeiyuDomainSchemas } from '../src/host/storage.js'
import DafeiyuService from '../src/host/index.js'
import * as policyPlugin from '../src/host/policy.js'
import { toSinkCredentialRef } from '../src/host/credentials.js'
import { SEEDED_WATCHER_IDS } from '../src/host/templates.js'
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

function createMockCredentialsService() {
  const store = new Map<string, string>()
  return {
    store,
    service: {
      async resolve(ref: string) {
        const val = store.get(ref)
        return val !== undefined ? { value: val } : undefined
      },
      async describe(ref: string) {
        return { configured: store.has(ref) }
      },
      async set(ref: string, value: string) {
        store.set(ref, value)
      },
      async unset(ref: string) {
        store.delete(ref)
      },
    },
  }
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
              delta: JSON.stringify({
                status: 'digest',
                headline: 'Daily digest ready',
                markdown: '# Daily Recap\n\n- Reviewed active threads.',
              }),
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

describe('Task 8: M2 Host Wiring, Dot Greeting, 5 Steward Tools & HTTP API', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function bootHarness(opts?: {
    foreignOwnerPid?: number
    withCredentials?: boolean
    llmHandler?: (cfg: any, opts: any, signal?: AbortSignal) => Promise<{ text: string; usage?: any }>
    dshSessions?: Array<{
      id: string
      title?: string
      cwd?: string
      updatedAt?: string
      events: Array<{ seq: number; role: 'user' | 'assistant'; text: string; time?: string }>
    }>
    subagents?: Record<string, any>
  }) {
    const temp = await createTempDshHome('dsh-m2-host-')
    const ctx = new Context()
    const web = createMockWebServer()
    const agents = createMockAgentsService()
    const tools = createMockToolsService()
    const creds = createMockCredentialsService()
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
    if (opts?.withCredentials !== false) {
      ctx.provide('credentials', creds.service)
    }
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
    if (opts?.subagents) {
      ctx.provide('subagents', {
        getProvider: (name: string) => opts.subagents?.[name],
        startActivation: vi.fn(async () => ({
          childId: 'sub_1',
          result: Promise.resolve({ text: 'ok' }),
          dispose: vi.fn(),
        })),
      })
    }

    const serviceFiber = ctx.plugin(DafeiyuService)
    await serviceFiber
    const dafeiyu = (ctx as any).dafeiyu as DafeiyuService

    const emitDsh = (name: string, ...args: unknown[]) =>
      (ctx.emit as (...a: unknown[]) => void)(name, ...args)

    cleanups.push(async () => {
      await serviceFiber.dispose()
      await temp.cleanup()
    })

    return { ctx, temp, web, agents, tools, creds, llm, dafeiyu, serviceFiber, emitDsh }
  }

  it('registers all 3 executors, 5 sources, 3 sinks, and 4 templates, and supports sources/engines/templates/budget/settings APIs', async () => {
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
    expect(dafeiyu.sinks.list().map((s) => s.id).sort()).toEqual([
      'markdown-export',
      'panel',
      'webhook',
    ])
    expect(dafeiyu.templates.list().map((t) => t.id).sort()).toEqual([
      'blank-watcher',
      'daily-recap',
      'dot-companion',
      'repo-watcher',
    ])

    const enginesRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/engines',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(enginesRes.status).toBe(200)
    expect(enginesRes.json.engines.map((e: any) => e.id).sort()).toEqual(['agy', 'codex', 'dsh'])

    const templatesRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/templates',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(templatesRes.status).toBe(200)
    expect(templatesRes.json.templates).toHaveLength(4)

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

    // Valid M2 settings update syncs dailyRecapTime and cooldownMinutes to seeded watchers
    const patchRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/settings',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        enabledSources: { dsh: true },
        redactionPatterns: ['SECRET_TOKEN_[0-9]+'],
        dailyRecapTime: '21:15',
        proactive: { cooldownMinutes: 7, intervalMinutes: 45 },
      }),
    })
    expect(patchRes.status).toBe(200)
    expect(dafeiyu.listWatchers().find((w) => w.id === 'daily-recap')?.schedule.expression).toBe(
      '15 21 * * *',
    )
    expect(dafeiyu.listWatchers().find((w) => w.id === 'dot-companion')?.cooldownMinutes).toBe(7)

    // Zero-token source scan redacts secrets cleanly
    const scanRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sources/scan',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ sourceIds: ['dsh'] }),
    })
    expect(scanRes.status).toBe(200)
    expect(scanRes.json.items).toHaveLength(1)
    expect(scanRes.json.items[0].rawExcerpt).toContain('[REDACTED]')
    expect(scanRes.json.items[0].rawExcerpt).not.toContain('sk-secret1234567890abcd')

    const budgetRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/budget',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(budgetRes.status).toBe(200)
    expect(budgetRes.json.today.autonomousTokens).toBe(0)
    expect(budgetRes.json.caps.autonomousDailyTokenCap).toBeGreaterThan(0)
  })

  it('enable-proactive and onboard enabledSources enable sources, promote dot-companion to auto, and trigger Dot greeting on 0-turn segment', async () => {
    // Part A: onboard with enabledSources: {} leaves proactive.enabled === false and does NOT greet
    const h1 = await bootHarness({
      dshSessions: [
        {
          id: 'recent_sess_1',
          title: 'Finish release notes',
          events: [{ seq: 1, role: 'user', text: 'Draft release checklist' }],
        },
      ],
    })
    const onboardEmptyRes = await h1.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/onboard',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        displayName: 'Dafeiyu',
        language: 'en',
        quietHours: { start: '00:00', end: '00:00' },
        enabledSources: {},
      }),
    })
    expect(onboardEmptyRes.status).toBe(200)
    expect(onboardEmptyRes.json?.state?.settings?.proactive?.enabled).toBe(false)
    expect(h1.agents.followups).toHaveLength(0)

    // Now explicit one-click enable-proactive on the 0-turn segment enables sources, promotes dot-companion, and greets
    const enableRes = await h1.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sources/enable-proactive',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ sources: ['dsh'] }),
    })
    expect(enableRes.status).toBe(200)
    expect(enableRes.json.settings.enabledSources.dsh).toBe(true)
    expect(enableRes.json.settings.proactive.enabled).toBe(true)
    expect(enableRes.json.watcher.id).toBe(SEEDED_WATCHER_IDS.dotCompanion)
    expect(enableRes.json.watcher.mode).toBe('auto')
    expect(enableRes.json.greeting?.status).toBe('sent')

    const seg1 = h1.dafeiyu.segments.getActiveSegment()!
    const segFollowups = h1.agents.followups.filter((f) => f.sessionId === seg1.sessionId)
    expect(segFollowups).toHaveLength(1)
    expect(segFollowups[0]!.msg.metadata?.origin).toBe('system')
    expect(segFollowups[0]!.msg.content[0].text).toContain('Finish release notes')
    // Close open system turn cleanly before cleanup
    h1.emitDsh('session/event', { id: seg1.sessionId }, { type: 'turn/end' })

    // Part B: onboard with enabledSources: { dsh: true } triggers the exact same flow
    const h2 = await bootHarness({
      dshSessions: [
        {
          id: 'recent_sess_2',
          title: 'Fix CI flakiness',
          events: [{ seq: 1, role: 'user', text: 'Investigate flaky integration job' }],
        },
      ],
    })
    const onboardProactiveRes = await h2.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/onboard',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        displayName: 'Dafeiyu',
        language: 'zh',
        quietHours: { start: '00:00', end: '00:00' },
        enabledSources: { dsh: true },
      }),
    })
    expect(onboardProactiveRes.status).toBe(200)
    expect(onboardProactiveRes.json?.state?.settings?.proactive?.enabled).toBe(true)
    expect(onboardProactiveRes.json?.state?.settings?.enabledSources?.dsh).toBe(true)
    expect(h2.dafeiyu.listWatchers().find((w) => w.id === 'dot-companion')?.mode).toBe('auto')
    expect(h2.agents.followups).toHaveLength(1)
  })

  it('POST /__dafeiyu/steward/greet returns no_active_segment, skipped_quiet_hours, skipped_busy, and sent', async () => {
    const { ctx, web, dafeiyu, agents, emitDsh } = await bootHarness()
    const stewardFiber = ctx.plugin(policyPlugin, { role: 'steward' })
    await stewardFiber
    await dafeiyu.store.updateSettings({
      language: 'en',
      quietHours: { start: '00:00', end: '00:00' },
    })

    // 1. No active segment
    const noSegRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/steward/greet',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ scan: false }),
    })
    expect(noSegRes.status).toBe(200)
    expect(noSegRes.json.status).toBe('no_active_segment')

    const seg = await dafeiyu.segments.ensureActiveSegment()

    // 2. Quiet hours
    await dafeiyu.store.updateSettings({ quietHours: { start: '00:00', end: '23:59' } })
    const quietRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/steward/greet',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ scan: false }),
    })
    expect(quietRes.status).toBe(200)
    expect(quietRes.json.status).toBe('skipped_quiet_hours')

    // 3. Busy (open turn)
    await dafeiyu.store.updateSettings({ quietHours: { start: '00:00', end: '00:00' } })
    dafeiyu.segments.markTurnStart(seg.sessionId, 'user')
    const busyRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/steward/greet',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ scan: false }),
    })
    expect(busyRes.status).toBe(200)
    expect(busyRes.json.status).toBe('skipped_busy')

    // Close turn and test force=true (bypasses recent-turn cooldown) -> sent
    emitDsh('session/event', { id: seg.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))
    const sentRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/steward/greet',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ scan: false, force: true }),
    })
    expect(sentRes.status).toBe(200)
    expect(sentRes.json.status).toBe('sent')
    expect(agents.followups).toHaveLength(1)

    // Subsequent non-forced greet within cooldownMinutes -> skipped_busy
    emitDsh('session/event', { id: seg.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))
    const cooldownRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/steward/greet',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ scan: false }),
    })
    expect(cooldownRes.status).toBe(200)
    expect(cooldownRes.json.status).toBe('skipped_busy')

    await stewardFiber.dispose()
  })

  it('enforces mode=auto approval gate (PF-13) on POST/PATCH /watchers and resolves AttentionItem to flip auto', async () => {
    const { web, dafeiyu } = await bootHarness()
    await dafeiyu.completeOnboarding({
      allowlistRoots: [dafeiyu.store.paths.workspaceDir],
      quietHours: { start: '00:00', end: '00:00' },
    })

    // Non-full-access Steward: requesting mode: 'auto' creates in 'observe' + pendingUpgradeAttentionId
    const createRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/watchers',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        name: 'PR Watch',
        templateId: 'repo-watcher',
        mode: 'auto',
      }),
    })
    expect(createRes.status).toBe(201)
    expect(createRes.json.watcher.mode).toBe('observe')
    expect(createRes.json.pendingUpgradeAttentionId).toMatch(/^att_/)
    const watcherId = createRes.json.watcher.id as string
    const attId = createRes.json.pendingUpgradeAttentionId as string

    // Approve AttentionItem -> flips watcher to 'auto'
    const resolveRes = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/attention/${attId}/resolve`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ decision: 'allow_once' }),
    })
    expect(resolveRes.status).toBe(200)
    expect(resolveRes.json.item.status).toBe('resolved')
    expect(dafeiyu.listWatchers().find((w) => w.id === watcherId)?.mode).toBe('auto')

    // PATCH requesting mode: 'auto' while in observe & non-full-access keeps observe and opens upgrade attention
    await dafeiyu.updateWatcher(watcherId, { mode: 'observe' })
    const patchAutoRes = await web.dispatch({
      method: 'PATCH',
      url: `/__dafeiyu/watchers/${watcherId}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ mode: 'auto', prompt: 'Updated prompt text' }),
    })
    expect(patchAutoRes.status).toBe(200)
    expect(patchAutoRes.json.watcher.mode).toBe('observe')
    expect(patchAutoRes.json.pendingUpgradeAttentionId).toMatch(/^att_/)

    // GET /watchers and GET /watchers/:id return prompt
    const listWatchersRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/watchers',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(listWatchersRes.status).toBe(200)
    expect(listWatchersRes.json.watchers.find((w: any) => w.id === watcherId)?.prompt).toBe(
      'Updated prompt text',
    )

    // Manual run + runs history + 409 watcher_already_running + delete
    const runRes = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/watchers/${watcherId}/run`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ force: true }),
    })
    expect(runRes.status).toBe(200)
    expect(runRes.json.envelope.status).toBe('observed')

    const runsRes = await web.dispatch({
      method: 'GET',
      url: `/__dafeiyu/watchers/${watcherId}/runs?limit=5`,
      headers: { host: '127.0.0.1:3080' },
    })
    expect(runsRes.status).toBe(200)
    expect(runsRes.json.runs).toHaveLength(1)

    const delRes = await web.dispatch({
      method: 'DELETE',
      url: `/__dafeiyu/watchers/${watcherId}`,
      headers: CSRF_HEADERS,
    })
    expect(delRes.status).toBe(200)
    expect(delRes.json.ok).toBe(true)
  })

  it('stores sink connection secrets in ctx.credentials under DAFEIYU_SINK_<ID> without echoing secrets, and supports recap edit/regenerate/export + 409s', async () => {
    const { temp, web, creds, dafeiyu } = await bootHarness()
    await dafeiyu.completeOnboarding({
      timezone: 'UTC',
      quietHours: { start: '00:00', end: '00:00' },
      allowlistRoots: [dafeiyu.store.paths.workspaceDir],
    })

    // Create webhook connection with secret
    const createWebhookRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        id: 'ops_hook',
        sinkId: 'webhook',
        label: 'Ops Hook',
        config: { url: 'https://example.com/hook', headerName: 'X-Api-Key' },
        secret: 'Bearer super-secret-value',
      }),
    })
    expect(createWebhookRes.status).toBe(201)
    expect(createWebhookRes.json.connection.credentialConfigured).toBe(true)
    expect(createWebhookRes.text).not.toContain('super-secret-value')
    expect(creds.store.get(toSinkCredentialRef('ops_hook'))).toBe('Bearer super-secret-value')

    const listConnsRes = await web.dispatch({
      method: 'GET',
      url: '/__dafeiyu/sinks/connections',
      headers: { host: '127.0.0.1:3080' },
    })
    expect(listConnsRes.status).toBe(200)
    expect(listConnsRes.text).not.toContain('super-secret-value')
    expect(listConnsRes.json.connections[0].credentialConfigured).toBe(true)

    // Invalid webhook URL & sensitive export dir rejected with 400
    const badWebhookRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        sinkId: 'webhook',
        label: 'Bad Hook',
        config: { url: 'file:///etc/passwd' },
      }),
    })
    expect(badWebhookRes.status).toBe(400)

    const badExportRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        sinkId: 'markdown-export',
        label: 'Inside DSH',
        config: { targetDir: path.join(temp.dshHome, 'exports') },
      }),
    })
    expect(badExportRes.status).toBe(400)

    // Valid markdown-export connection outside $DSH_HOME
    const exportDir = path.join(path.dirname(temp.dshHome), `export-${path.basename(temp.dshHome)}`)
    cleanups.push(() => fs.rm(exportDir, { recursive: true, force: true }))
    const createExportRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        id: 'local_md',
        sinkId: 'markdown-export',
        label: 'Local Export',
        config: { targetDir: exportDir },
      }),
    })
    expect(createExportRes.status).toBe(201)

    // Clear webhook secret via PATCH secret: null, then delete
    const patchHookRes = await web.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/sinks/connections/ops_hook',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ secret: null, enabled: false }),
    })
    expect(patchHookRes.status).toBe(200)
    expect(patchHookRes.json.connection.credentialConfigured).toBe(false)
    expect(creds.store.has(toSinkCredentialRef('ops_hook'))).toBe(false)

    // Recap lifecycle: regenerate -> edit -> conflict 409 -> confirmOverwrite -> export
    const today = new Date().toISOString().slice(0, 10)
    const regen1 = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/recaps/${today}/regenerate`,
      headers: CSRF_HEADERS,
    })
    expect(regen1.status).toBe(200)
    expect(regen1.json.markdown).toContain('Daily Recap')

    const editRes = await web.dispatch({
      method: 'PUT',
      url: `/__dafeiyu/recaps/${today}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ markdown: '# Daily Recap\n\n- User curated edit.\n' }),
    })
    expect(editRes.status).toBe(200)
    expect(editRes.json.recap.userEdited).toBe(true)

    const conflictRes = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/recaps/${today}/regenerate`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({}),
    })
    expect(conflictRes.status).toBe(409)
    expect(conflictRes.json.error).toBe('recap_user_edited')

    const expiredRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/recaps/2020-01-01/regenerate',
      headers: CSRF_HEADERS,
      body: JSON.stringify({}),
    })
    expect(expiredRes.status).toBe(409)
    expect(expiredRes.json.error).toBe('activity_expired')

    const exportRes = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/recaps/${today}/export`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ connectionId: 'local_md' }),
    })
    expect(exportRes.status).toBe(200)
    const exportedMd = await fs.readFile(path.join(exportDir, `${today}.md`), 'utf8')
    expect(exportedMd).toContain('User curated edit.')

    // Dismiss candidate with empty body and with { reason } (PF-16)
    const c1 = (await dafeiyu.createTask({ title: 'Cand empty', origin: 'watcher', isCandidate: true, sourceRef: 'ref:e1' })).card!
    const c2 = (await dafeiyu.createTask({ title: 'Cand reason', origin: 'watcher', isCandidate: true, sourceRef: 'ref:e2' })).card!
    const dis1 = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/tasks/${c1.id}/dismiss`,
      headers: CSRF_HEADERS,
    })
    expect(dis1.status).toBe(200)
    const dis2 = await web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/tasks/${c2.id}/dismiss`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ reason: 'Not relevant now' }),
    })
    expect(dis2.status).toBe(200)
    expect(dafeiyu.store.table('dismissed_refs').get('ref:e2')?.reason).toBe('Not relevant now')
  })

  it('enforces active-Steward-only guard and system-turn rules on all 5 new Steward tools', async () => {
    const sessions = [
      {
        id: 'ext_tool_sess',
        title: 'Tool scan target',
        events: [{ seq: 1, role: 'user' as const, text: 'Inspect logs' }],
      },
    ]
    const { ctx, tools, agents, dafeiyu, emitDsh } = await bootHarness({
      dshSessions: sessions,
    })
    const stewardFiber = ctx.plugin(policyPlugin, { role: 'steward' })
    await stewardFiber

    await dafeiyu.completeOnboarding({
      enabledSources: { dsh: true },
      quietHours: { start: '00:00', end: '00:00' },
      allowlistRoots: [dafeiyu.store.paths.workspaceDir],
    })
    const seg = dafeiyu.segments.getActiveSegment()!
    // Close initial greeting system turn cleanly
    emitDsh('session/event', { id: seg.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))

    // Add a new external event after onboarding's initial scan so dafeiyu_scan_history observes fresh activity
    sessions[0]!.events.push({ seq: 2, role: 'user', text: 'Follow up on build log' })

    const listTool = tools.registered.get('dafeiyu_list_watchers')!
    const runTool = tools.registered.get('dafeiyu_run_watcher')!
    const modeTool = tools.registered.get('dafeiyu_set_watcher_mode')!
    const scanTool = tools.registered.get('dafeiyu_scan_history')!
    const recapTool = tools.registered.get('dafeiyu_read_recap')!

    // Foreign session denied on all 5 new tools
    for (const tool of [listTool, runTool, modeTool, scanTool, recapTool]) {
      await expect(
        tool.execute(
          { watcherId: 'daily-recap', mode: 'observe' },
          { agent: { session: { id: 'foreign_sess_1' } } },
        ),
      ).rejects.toThrow(/Steward/i)
    }

    // Put active Steward into 'system' turn
    dafeiyu.segments.markTurnStart(seg.sessionId, 'system')
    const stewardAgent = agents.service.get(seg.sessionId)!

    // Sentinel guard + direct execute block dafeiyu_run_watcher and dafeiyu_set_watcher_mode(auto)
    const runGuard = tools.guards
      .map((g) => g({ name: 'dafeiyu_run_watcher', arguments: { watcherId: 'daily-recap' }, agent: stewardAgent }))
      .filter(Boolean)
    expect(runGuard.length).toBeGreaterThan(0)
    await expect(
      runTool.execute({ watcherId: 'daily-recap' }, { agent: stewardAgent }),
    ).rejects.toThrow(/system/i)

    const autoGuard = tools.guards
      .map((g) =>
        g({
          name: 'dafeiyu_set_watcher_mode',
          arguments: { watcherId: 'daily-recap', mode: 'auto' },
          agent: stewardAgent,
        }),
      )
      .filter(Boolean)
    expect(autoGuard.length).toBeGreaterThan(0)
    await expect(
      modeTool.execute({ watcherId: 'daily-recap', mode: 'auto' }, { agent: stewardAgent }),
    ).rejects.toThrow(/system/i)

    // System turn allows dafeiyu_list_watchers, dafeiyu_scan_history, dafeiyu_read_recap, and set_watcher_mode(observe)
    const listed = (await listTool.execute({}, { agent: stewardAgent })) as { watchers: any[] }
    expect(listed.watchers.length).toBeGreaterThanOrEqual(2)
    const scanned = (await scanTool.execute({ sourceIds: ['dsh'] }, { agent: stewardAgent })) as {
      items: any[]
    }
    expect(scanned.items.length).toBeGreaterThanOrEqual(1)
    const recap = (await recapTool.execute({}, { agent: stewardAgent })) as { date: string }
    expect(recap.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const modeObserve = (await modeTool.execute(
      { watcherId: 'daily-recap', mode: 'observe' },
      { agent: stewardAgent },
    )) as { watcher: any }
    expect(modeObserve.watcher.mode).toBe('observe')

    // End system turn -> user turn allows dafeiyu_run_watcher and non-full-access auto opens upgrade attention
    emitDsh('session/event', { id: seg.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))
    const runOut = (await runTool.execute(
      { watcherId: 'daily-recap', force: true },
      { agent: stewardAgent },
    )) as { envelope: any }
    expect(runOut.envelope.watcherId).toBe('daily-recap')

    const upgradeOut = (await modeTool.execute(
      { watcherId: 'daily-recap', mode: 'auto' },
      { agent: stewardAgent },
    )) as { watcher: any; pendingUpgradeAttentionId?: string }
    expect(upgradeOut.watcher.mode).toBe('observe')
    expect(upgradeOut.pendingUpgradeAttentionId).toMatch(/^att_/)

    await stewardFiber.dispose()
  })

  it('rejects missing CSRF (403) and passive mode (409) on all new mutation routes', async () => {
    const hOwner = await bootHarness()
    const mutations: Array<{ method: string; url: string; body?: string }> = [
      { method: 'POST', url: '/__dafeiyu/sources/scan', body: '{}' },
      { method: 'POST', url: '/__dafeiyu/sources/enable-proactive', body: '{}' },
      { method: 'POST', url: '/__dafeiyu/steward/greet', body: '{}' },
      { method: 'POST', url: '/__dafeiyu/watchers', body: JSON.stringify({ name: 'W1' }) },
      { method: 'PATCH', url: '/__dafeiyu/watchers/daily-recap', body: JSON.stringify({ mode: 'off' }) },
      { method: 'DELETE', url: '/__dafeiyu/watchers/daily-recap' },
      { method: 'POST', url: '/__dafeiyu/watchers/daily-recap/run', body: '{}' },
      { method: 'PUT', url: '/__dafeiyu/recaps/2026-12-16', body: JSON.stringify({ markdown: '# hi' }) },
      { method: 'POST', url: '/__dafeiyu/recaps/2026-12-16/regenerate', body: '{}' },
      { method: 'POST', url: '/__dafeiyu/recaps/2026-12-16/export', body: '{}' },
      {
        method: 'POST',
        url: '/__dafeiyu/sinks/connections',
        body: JSON.stringify({ sinkId: 'webhook', label: 'H', config: { url: 'https://example.com' } }),
      },
      { method: 'PATCH', url: '/__dafeiyu/sinks/connections/c1', body: JSON.stringify({ enabled: false }) },
      { method: 'DELETE', url: '/__dafeiyu/sinks/connections/c1' },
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

  it('Review Focus #3: rapid Owner -> Passive -> Owner -> Passive stops scheduler/triggers and aborts in-flight watcher runs with zero late writes, then restarts cleanly', async () => {
    let resolveLlm!: (v: { text: string }) => void
    let llmCallCount = 0
    const llmStarted = new Promise<void>((resolve) => {
      // signaled on first call
      void resolve
    })
    let markFirstLlmStarted!: () => void
    const firstLlmStarted = new Promise<void>((r) => {
      markFirstLlmStarted = r
    })

    const { temp, dafeiyu, web } = await bootHarness({
      llmHandler: async (_cfg, _opts, signal) => {
        llmCallCount += 1
        if (llmCallCount === 1) {
          markFirstLlmStarted()
          return await new Promise<{ text: string }>((resolve) => {
            resolveLlm = resolve
            void signal
          })
        }
        return {
          text: JSON.stringify({
            status: 'digest',
            headline: 'Recovered run',
            markdown: '# Daily Recap\n\n- Recovered.',
          }),
        }
      },
    })

    await dafeiyu.completeOnboarding({
      enabledSources: { dsh: true },
      quietHours: { start: '00:00', end: '00:00' },
    })

    // Start in-flight watcher run (ignores AbortSignal on purpose to test late LLM completion guard)
    const inFlightPromise = web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/watchers/daily-recap/run',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ force: true }),
    })
    await firstLlmStarted

    // Also confirm 409 watcher_already_running while in flight
    const dupRunRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/watchers/daily-recap/run',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ force: true }),
    })
    expect(dupRunRes.status).toBe(409)
    expect(dupRunRes.json.error).toBe('watcher_already_running')

    const writeForeign = async (id: string) => {
      await fs.writeFile(
        path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
        JSON.stringify({
          instanceId: id,
          pid: process.pid,
          hostKind: 'dsh',
          acquiredAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
    }
    const writeDead = async (id: string) => {
      await fs.writeFile(
        path.join(temp.dshHome, 'dafeiyu', 'owner.lease'),
        JSON.stringify({
          instanceId: id,
          pid: 999_999_999,
          hostKind: 'dsh',
          acquiredAt: Date.now() - 1000,
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
    }

    // Demote to Passive -> aborts in-flight watcher run + stops scheduler/triggers
    await writeForeign('foreign_1')
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)
    await inFlightPromise

    // Resolve the late LLM promise AFTER demotion -> must write NOTHING (0 runs, 0 recaps, 0 budget)
    resolveLlm({
      text: JSON.stringify({
        status: 'digest',
        headline: 'Late write must be discarded',
        markdown: '# Should not exist',
      }),
    })
    await new Promise((r) => setTimeout(r, 25))
    expect(await dafeiyu.listWatcherRuns('daily-recap')).toHaveLength(0)
    expect(dafeiyu.listRecaps()).toHaveLength(0)
    expect(dafeiyu.getBudget().today.autonomousTokens).toBe(0)

    // Re-acquire -> Demote -> Re-acquire rapid cycle
    await writeDead('dead_2')
    await dafeiyu.lease.forceTakeoverIfDead()
    await writeForeign('foreign_2')
    await dafeiyu.lease.tick()
    expect(dafeiyu.lease.status().isOwner).toBe(false)
    await writeDead('dead_3')
    await dafeiyu.lease.forceTakeoverIfDead()
    await (dafeiyu as any).leaseTransitionChain

    expect(dafeiyu.lease.status().isOwner).toBe(true)
    const afterReacquireRes = await web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/watchers/daily-recap/run',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ force: true }),
    })
    expect(afterReacquireRes.status).toBe(200)
    expect(afterReacquireRes.json.envelope.status).toBe('observed')
    expect(await dafeiyu.listWatcherRuns('daily-recap')).toHaveLength(1)
    void llmStarted
  })

  it('invokes post-rotation handoff bridge with wake:true when proactive.enabled=true and never rolls back rotation on wakeup failure', async () => {
    const { ctx, dafeiyu, agents, emitDsh } = await bootHarness()
    const stewardFiber = ctx.plugin(policyPlugin, { role: 'steward' })
    await stewardFiber
    await dafeiyu.completeOnboarding({
      enabledSources: { dsh: true },
      quietHours: { start: '00:00', end: '00:00' },
    })

    const seg1 = dafeiyu.segments.getActiveSegment()!
    emitDsh('session/event', { id: seg1.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))
    const followupsBeforeRotate = agents.followups.length

    const seg2 = await dafeiyu.segments.rotateSegment('manual')
    await new Promise((r) => setTimeout(r, 20))
    const seg2Followups = agents.followups.slice(followupsBeforeRotate).filter((f) => f.sessionId === seg2.sessionId)
    expect(seg2Followups).toHaveLength(1)
    expect(seg2Followups[0]!.msg.metadata?.origin).toBe('system')

    // If wakeup fails on next rotation, rotation STILL commits seg3 cleanly
    emitDsh('session/event', { id: seg2.sessionId }, { type: 'turn/end' })
    await new Promise((r) => setTimeout(r, 15))
    const origCreate = agents.service.create.bind(agents.service)
    agents.service.create = async (opts: any) => {
      const h = await origCreate(opts)
      h.agent.followup = async () => {
        throw new Error('Bridge followup failure')
      }
      return h
    }

    const seg3 = await dafeiyu.segments.rotateSegment('manual')
    await new Promise((r) => setTimeout(r, 20))
    expect(seg3.seq).toBe(3)
    expect(dafeiyu.segments.getActiveSegment()?.id).toBe(seg3.id)

    await stewardFiber.dispose()
  })

  it('unifies TaskManager events via SinkDispatcher, flushes deferred_notifications on quiet-hours exit, and records Steward user interactiveTokens', async () => {
    const { dafeiyu, agents, emitDsh } = await bootHarness()
    await dafeiyu.completeOnboarding({
      timezone: 'UTC',
      quietHours: { start: '00:00', end: '23:59' },
      allowlistRoots: [dafeiyu.store.paths.workspaceDir],
    })
    const seg1 = dafeiyu.segments.getActiveSegment()!

    // Steward user turn/end records interactiveTokens once even if both session/event and turn/end fire
    const usagePayload = { inputTokens: 1000, cachedTokens: 200, outputTokens: 100 }
    emitDsh('session/event', { id: seg1.sessionId }, { type: 'turn/end', turn: 10, usage: usagePayload })
    emitDsh('turn/end', { session: { id: seg1.sessionId } }, { turn: 10, usage: usagePayload })
    await new Promise((r) => setTimeout(r, 20))
    expect(dafeiyu.getBudget().today.interactiveTokens).toBe(
      computeBillableEquivalentTokens(usagePayload),
    )

    // System-origin turn must NOT add to interactiveTokens
    dafeiyu.segments.markTurnStart(seg1.sessionId, 'system')
    emitDsh('session/event', { id: seg1.sessionId }, { type: 'turn/end', turn: 11, usage: usagePayload })
    await new Promise((r) => setTimeout(r, 20))
    expect(dafeiyu.getBudget().today.interactiveTokens).toBe(
      computeBillableEquivalentTokens(usagePayload),
    )

    // Task completion (origin='user') during quiet hours defers with wakeSteward: true and zero inject/followup
    const card = (await dafeiyu.createTask({ title: 'Deferred user task', origin: 'manual', isCandidate: false })).card!
    const followupsBefore = agents.followups.filter((f) => f.sessionId === seg1.sessionId).length
    const injectsBefore = agents.injects.filter((f) => f.sessionId === seg1.sessionId).length
    const res = await dafeiyu.dispatchTask({
      taskCardId: card.id,
      prompt: 'Finish silently',
      engine: 'dsh',
      cwd: dafeiyu.store.paths.workspaceDir,
      permissionTier: 'readonly',
      origin: 'user',
      accessMode: 'workspace-write',
    })
    emitDsh('session/event', { id: res.run!.externalRef }, { type: 'turn/end', text: 'Done!' })
    await new Promise((r) => setTimeout(r, 25))
    expect(agents.followups.filter((f) => f.sessionId === seg1.sessionId)).toHaveLength(followupsBefore)
    expect(agents.injects.filter((f) => f.sessionId === seg1.sessionId)).toHaveLength(injectsBefore)

    const pending = dafeiyu.store.table('deferred_notifications').list().filter((d) => !d.deliveredAt)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.wakeSteward).toBe(true)

    // Exit quiet hours and trigger scheduler tick -> flushes into 1 merged wakeup and marks deliveredAt
    await dafeiyu.updateSettings({ quietHours: { start: '00:00', end: '00:00' } })
    await (dafeiyu as any).scheduler.tick()
    await new Promise((r) => setTimeout(r, 20))

    expect(agents.followups.filter((f) => f.sessionId === seg1.sessionId)).toHaveLength(
      followupsBefore + 1,
    )
    const afterFlush = dafeiyu.store.table('deferred_notifications').list()
    expect(afterFlush.every((d) => Boolean(d.deliveredAt))).toBe(true)
  })

  it('handles missing credentials (503), default proactive sources, GET /watchers/:id, globalEventRoutes delivery, and stop() abort cleanup', async () => {
    // 1. Missing credentials service -> 503 credentials_unavailable when secret is supplied
    const hNoCred = await bootHarness({ withCredentials: false })
    const noCredRes = await hNoCred.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        sinkId: 'webhook',
        label: 'Needs Creds',
        config: { url: 'https://example.com/hook' },
        secret: 'secret-token',
      }),
    })
    expect(noCredRes.status).toBe(503)
    expect(noCredRes.json.error).toBe('credentials_unavailable')

    // 2. Empty enable-proactive defaults to ['dsh', 'agy', 'codex'], GET /watchers/:id, globalEventRoutes, and stop()
    const webhookCalls: Array<{ url: string; init: RequestInit }> = []
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
      webhookCalls.push({ url: String(url), init })
      return new Response('ok', { status: 200 })
    }) as any

    try {
      let markRunStarted!: () => void
      const runStarted = new Promise<void>((r) => {
        markRunStarted = r
      })
      const h = await bootHarness({
        llmHandler: async (_cfg, _opts, signal) => {
          markRunStarted()
          return await new Promise<{ text: string }>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('Aborted on stop')), { once: true })
          })
        },
      })

      await h.dafeiyu.completeOnboarding({
        quietHours: { start: '00:00', end: '00:00' },
        allowlistRoots: [h.dafeiyu.store.paths.workspaceDir],
      })
      const defEnableRes = await h.web.dispatch({
        method: 'POST',
        url: '/__dafeiyu/sources/enable-proactive',
        headers: CSRF_HEADERS,
      })
      expect(defEnableRes.status).toBe(200)
      expect(defEnableRes.json.settings.enabledSources).toMatchObject({
        dsh: true,
        agy: true,
        codex: true,
      })

      const getOneRes = await h.web.dispatch({
        method: 'GET',
        url: '/__dafeiyu/watchers/dot-companion',
        headers: { host: '127.0.0.1:3080' },
      })
      expect(getOneRes.status).toBe(200)
      expect(getOneRes.json.watcher.id).toBe('dot-companion')
      expect(typeof getOneRes.json.prompt).toBe('string')

      const missingOneRes = await h.web.dispatch({
        method: 'GET',
        url: '/__dafeiyu/watchers/does-not-exist',
        headers: { host: '127.0.0.1:3080' },
      })
      expect(missingOneRes.status).toBe(404)

      // Wire webhook into globalEventRoutes['task.completed'] and dispatch a user task
      const hookConn = await h.dafeiyu.createSinkConnection({
        id: 'task_hook',
        sinkId: 'webhook',
        label: 'Task Hook',
        config: { url: 'https://example.com/task-done' },
        secret: 'Bearer hook-tok',
      })
      await h.dafeiyu.updateSettings({
        globalEventRoutes: { 'task.completed': [hookConn.id] },
      })
      const card = (await h.dafeiyu.createTask({ title: 'Hooked Task', origin: 'manual', isCandidate: false })).card!
      const disp = await h.dafeiyu.dispatchTask({
        taskCardId: card.id,
        prompt: 'Complete task',
        engine: 'dsh',
        cwd: h.dafeiyu.store.paths.workspaceDir,
        permissionTier: 'readonly',
        origin: 'user',
        accessMode: 'workspace-write',
      })
      h.emitDsh('session/event', { id: disp.run!.externalRef }, { type: 'turn/end', text: 'Task finished' })
      await vi.waitFor(() => {
        expect(webhookCalls.length).toBeGreaterThanOrEqual(1)
      })
      expect(webhookCalls[0]!.url).toBe('https://example.com/task-done')
      expect((webhookCalls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer hook-tok')

      // Start an in-flight watcher run and verify stop() aborts it cleanly before closing domain
      const inFlight = h.dafeiyu.runWatcher('daily-recap', { force: true }).catch((err) => err)
      await runStarted
      await h.serviceFiber.dispose()
      const errResult = await inFlight
      expect(errResult).toBeInstanceOf(Error)
      expect((h.dafeiyu as any).domain).toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('[Fix Round 1] enforces lease/epoch guards in greetSteward, enableProactive, and handleTaskManagerEvent, maps exportRecap missing connection to 404, and rolls back + scrubs secrets on sink connection failures', async () => {
    // 1. Mid-greetSteward demotion skips enqueueInput and leaves lastGreetAt untouched;
    //    handleTaskManagerEvent while passive skips deferred_notifications and sinkDispatcher.dispatch;
    //    mid-enableProactive demotion stops before triggers.reconfigure & greetSteward and returns 409 passive_mode.
    const h1 = await bootHarness()
    await h1.dafeiyu.completeOnboarding({
      quietHours: { start: '00:00', end: '00:00' },
    })
    await h1.dafeiyu.updateSettings({ enabledSources: { dsh: true } })

    const followupsBefore = h1.agents.followups.length
    let markGreetScanStarted!: () => void
    const greetScanStarted = new Promise<void>((r) => {
      markGreetScanStarted = r
    })
    let releaseGreetScan!: () => void
    const greetScanGate = new Promise<void>((r) => {
      releaseGreetScan = r
    })
    h1.ctx.provide('sessionQuery', {
      async filterSessions() {
        markGreetScanStarted()
        await greetScanGate
        return []
      },
      async readSession() {
        return { session: { id: 's' }, events: [] }
      },
    })

    const greetPromise = h1.dafeiyu.greetSteward({ scan: true, force: true })
    await greetScanStarted

    // Demote while greetSteward is awaiting collectSources
    await fs.writeFile(
      path.join(h1.temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'foreign_greet_demote',
        pid: process.pid,
        hostKind: 'dsh',
        acquiredAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await h1.dafeiyu.lease.tick()
    expect(h1.dafeiyu.lease.status().isOwner).toBe(false)

    releaseGreetScan()
    const greetRes = await greetPromise
    expect(greetRes.status).toBe('no_active_segment')
    expect(h1.agents.followups).toHaveLength(followupsBefore)
    expect((h1.dafeiyu as any).lastGreetAt).toBeUndefined()

    // handleTaskManagerEvent while passive writes ZERO deferred_notifications and skips sinkDispatcher.dispatch
    const dispatchSpy = vi.spyOn(h1.dafeiyu.sinkDispatcher, 'dispatch')
    const deferredBefore = h1.dafeiyu.store.table('deferred_notifications').list().length
    await (h1.dafeiyu as any).handleTaskManagerEvent({
      kind: 'followup.due',
      card: {
        id: 'tc_passive_evt',
        title: 'Passive follow-up',
        description: '',
        status: 'waiting_watch',
        priority: 'normal',
        engine: 'dsh',
        origin: 'manual',
        isCandidate: false,
        followUpCount: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tags: [],
      },
    })
    expect(h1.dafeiyu.store.table('deferred_notifications').list()).toHaveLength(deferredBefore)
    expect(dispatchSpy).not.toHaveBeenCalled()
    dispatchSpy.mockRestore()

    // Re-acquire lease and test mid-enableProactive demotion during store.updateSettings
    await fs.writeFile(
      path.join(h1.temp.dshHome, 'dafeiyu', 'owner.lease'),
      JSON.stringify({
        instanceId: 'dead_reclaim_enable',
        pid: 999_999_999,
        hostKind: 'dsh',
        acquiredAt: Date.now() - 1000,
        expiresAt: Date.now() + 60_000,
      }),
      'utf8',
    )
    await h1.dafeiyu.lease.forceTakeoverIfDead()
    await (h1.dafeiyu as any).leaseTransitionChain
    expect(h1.dafeiyu.lease.status().isOwner).toBe(true)

    const reconfigureSpy = vi.spyOn(h1.dafeiyu.triggers, 'reconfigure')
    const greetSpy = vi.spyOn(h1.dafeiyu, 'greetSteward')
    const origUpdateSettings = h1.dafeiyu.store.updateSettings.bind(h1.dafeiyu.store)
    vi.spyOn(h1.dafeiyu.store, 'updateSettings').mockImplementationOnce(async (patch) => {
      const updated = await origUpdateSettings(patch)
      await fs.writeFile(
        path.join(h1.temp.dshHome, 'dafeiyu', 'owner.lease'),
        JSON.stringify({
          instanceId: 'foreign_enable_demote',
          pid: process.pid,
          hostKind: 'dsh',
          acquiredAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
        'utf8',
      )
      await h1.dafeiyu.lease.tick()
      return updated
    })

    const enableDemoteRes = await h1.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sources/enable-proactive',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ sources: ['dsh'] }),
    })
    expect(enableDemoteRes.status).toBe(409)
    expect(enableDemoteRes.json.error).toBe('passive_mode')
    expect(reconfigureSpy).not.toHaveBeenCalled()
    expect(greetSpy).not.toHaveBeenCalled()

    // 2. POST /__dafeiyu/recaps/:date/export with no enabled markdown-export connection -> 404 (not 500)
    const h2 = await bootHarness()
    const today = new Date().toISOString().slice(0, 10)
    await h2.dafeiyu.saveRecapEdit(today, '# Recap\n\n- Something.\n')
    const missingExportConnRes = await h2.web.dispatch({
      method: 'POST',
      url: `/__dafeiyu/recaps/${today}/export`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({}),
    })
    expect(missingExportConnRes.status).toBe(404)
    expect(missingExportConnRes.json.error).toBe('not_found')

    // 3a. PATCH /__dafeiyu/sinks/connections/:id rolls back credential when store.put throws
    const connWithSecret = await h2.dafeiyu.createSinkConnection({
      id: 'rb_hook_existing',
      sinkId: 'webhook',
      label: 'Existing Secret Hook',
      config: { url: 'https://example.com/rb1' },
      secret: 'old-secret-123',
    })
    const connNoSecret = await h2.dafeiyu.createSinkConnection({
      id: 'rb_hook_new',
      sinkId: 'webhook',
      label: 'No Secret Hook',
      config: { url: 'https://example.com/rb2' },
    })

    const origTable = h2.dafeiyu.store.table.bind(h2.dafeiyu.store)
    const putFailureSpy = vi.spyOn(h2.dafeiyu.store, 'table').mockImplementation(((name: any) => {
      const tbl = origTable(name)
      if (name === 'sink_connections') {
        return {
          ...tbl,
          put: async () => {
            throw new Error('storage write failed')
          },
        }
      }
      return tbl
    }) as any)

    // Rollback updated secret to previous value
    const patchFailUpdateRes = await h2.web.dispatch({
      method: 'PATCH',
      url: `/__dafeiyu/sinks/connections/${connWithSecret.id}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ secret: 'new-secret-999' }),
    })
    expect(patchFailUpdateRes.status).toBe(500)
    expect(h2.creds.store.get(toSinkCredentialRef(connWithSecret.id))).toBe('old-secret-123')

    // Rollback cleared secret back to previous value
    const patchFailClearRes = await h2.web.dispatch({
      method: 'PATCH',
      url: `/__dafeiyu/sinks/connections/${connWithSecret.id}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ secret: null }),
    })
    expect(patchFailClearRes.status).toBe(500)
    expect(h2.creds.store.get(toSinkCredentialRef(connWithSecret.id))).toBe('old-secret-123')

    // Rollback newly added secret by unsetting it
    const patchFailNewRes = await h2.web.dispatch({
      method: 'PATCH',
      url: `/__dafeiyu/sinks/connections/${connNoSecret.id}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ secret: 'fresh-secret-777' }),
    })
    expect(patchFailNewRes.status).toBe(500)
    expect(h2.creds.store.has(toSinkCredentialRef(connNoSecret.id))).toBe(false)

    putFailureSpy.mockRestore()

    // 3b. POST and PATCH scrub secret from credentials.set error messages (returning 400 without echoing secret)
    const leakSecretA = 'secret-leak-alpha-123'
    const leakSecretB = 'secret-leak-beta-456'
    vi.spyOn(h2.creds.service, 'set').mockImplementation(async (_ref, value) => {
      throw new Error(`invalid token: ${value}`)
    })

    const postScrubRes = await h2.web.dispatch({
      method: 'POST',
      url: '/__dafeiyu/sinks/connections',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        sinkId: 'webhook',
        label: 'Scrub POST',
        config: { url: 'https://example.com/scrub1' },
        secret: leakSecretA,
      }),
    })
    expect(postScrubRes.status).toBe(400)
    expect(postScrubRes.text).toContain('[REDACTED]')
    expect(postScrubRes.text).not.toContain(leakSecretA)

    const patchScrubRes = await h2.web.dispatch({
      method: 'PATCH',
      url: `/__dafeiyu/sinks/connections/${connWithSecret.id}`,
      headers: CSRF_HEADERS,
      body: JSON.stringify({ secret: leakSecretB }),
    })
    expect(patchScrubRes.status).toBe(400)
    expect(patchScrubRes.text).toContain('[REDACTED]')
    expect(patchScrubRes.text).not.toContain(leakSecretB)
  })
})
