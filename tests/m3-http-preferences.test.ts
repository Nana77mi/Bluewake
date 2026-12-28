import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DafeiyuService from '../src/host/index.js'
import { m3DomainSchemas } from '../src/host/m3-storage.js'
import { dafeiyuDomainSchemas } from '../src/host/storage.js'
import { createTempDshHome } from './setup.js'

interface RegisteredWebRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth?: unknown
  handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => unknown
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
  }): Promise<{
    status: number
    headers: Record<string, string>
    text: string
    json: any
  }> {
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

/** Multi-domain mock DSH storageDomain keyed by `spec.name` so restarts share persistent tables. */
function createSharedMockStorageDomain() {
  const domains = new Map<string, Map<string, Map<string, unknown>>>()

  function getDomainMap(domainName: string): Map<string, Map<string, unknown>> {
    let d = domains.get(domainName)
    if (!d) {
      d = new Map()
      domains.set(domainName, d)
    }
    return d
  }

  function getTableMap(domainName: string, tableName: string): Map<string, unknown> {
    const d = getDomainMap(domainName)
    let t = d.get(tableName)
    if (!t) {
      t = new Map()
      d.set(tableName, t)
    }
    return t
  }

  const service = {
    async open(spec: { name: string; version?: number; tables?: Record<string, any> }) {
      const domainName = spec.name
      const schemas: Record<string, any> =
        domainName === 'dafeiyu_m3_v1'
          ? m3DomainSchemas
          : domainName === 'dafeiyu_v1'
            ? dafeiyuDomainSchemas
            : {}
      return {
        table(tableName: string) {
          const map = getTableMap(domainName, tableName)
          const schema = schemas[tableName]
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
              const parsed =
                typeof schema?.parse === 'function'
                  ? schema.parse(structuredClone(value))
                  : structuredClone(value)
              map.set(key, structuredClone(parsed))
            },
            async update(key: string, fn: (cur: unknown) => unknown) {
              const cur = map.get(key)
              if (cur === undefined) throw new Error(`Missing key ${key} in ${domainName}.${tableName}`)
              const updated = fn(structuredClone(cur))
              const parsed =
                typeof schema?.parse === 'function'
                  ? schema.parse(structuredClone(updated))
                  : structuredClone(updated)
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

  return { service, domains, getTableMap }
}

const CSRF_HEADERS = {
  'content-type': 'application/json',
  'x-dafeiyu-csrf': '1',
}

async function bootService(opts: {
  dshHome: string
  storageDomain: ReturnType<typeof createSharedMockStorageDomain>['service']
  llmHandler?: (req: { system: string; prompt: string }) => Promise<{ text: string; usage?: any }>
}) {
  const ctx = new Context()
  const webServer = createMockWebServer()

  ctx.provide('homePaths', { resolveDshHome: () => opts.dshHome, dshHome: opts.dshHome } as any)
  ctx.provide('storageDomain', opts.storageDomain as any)
  ctx.provide('webServer', webServer.service as any)
  const createdAgents = new Map<string, any>()
  ctx.provide('agents', {
    async create(createOpts: any) {
      const sessionId = createOpts.sessionId
      const agentCtx = new Context()
      const agent = {
        id: sessionId,
        status: 'idle',
        session: {
          id: sessionId,
          header: { origin: createOpts.meta?.origin, cwd: createOpts.meta?.cwd },
        },
        async followup() {},
        async inject() {},
        async dispose() {},
      }
      createdAgents.set(sessionId, agent)
      await createOpts.setup?.(agentCtx)
      return {
        agent,
        dispose: async () => {
          createdAgents.delete(sessionId)
        },
      }
    },
    async resume(resumeOpts: any) {
      return this.create(resumeOpts)
    },
    get: (id: string) => createdAgents.get(id),
  } as any)

  if (opts.llmHandler) {
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'mock', model: 'mock-model' }),
    } as any)
    ctx.provide('llm', {
      prepareCall(model: any) {
        return {
          model,
          async *stream(input: any) {
            const extractMsgText = (c: any): string => {
              if (typeof c === 'string') return c
              if (Array.isArray(c)) {
                return c
                  .map((b: any) =>
                    typeof b === 'string'
                      ? b
                      : typeof b?.text === 'string'
                        ? b.text
                        : JSON.stringify(b),
                  )
                  .join('\n')
              }
              return JSON.stringify(c)
            }
            const system =
              typeof input.system === 'string'
                ? input.system
                : Array.isArray(input.messages)
                  ? input.messages
                      .filter((m: any) => m.role === 'system')
                      .map((m: any) => extractMsgText(m.content))
                      .join('\n')
                  : ''
            const prompt =
              typeof input.prompt === 'string'
                ? input.prompt
                : Array.isArray(input.messages)
                  ? input.messages
                      .filter((m: any) => m.role !== 'system')
                      .map((m: any) => extractMsgText(m.content))
                      .join('\n')
                  : ''
            const out = await opts.llmHandler!({ system, prompt })
            yield { type: 'text-delta', text: out.text, delta: out.text }
            if (out.usage) {
              yield { type: 'usage', usage: out.usage }
            }
            yield { type: 'finish', reason: 'stop' }
          },
        }
      },
    } as any)
  }

  const service = new DafeiyuService(ctx)
  await (service as any)[Symbol.for('cordis.init')]()

  return { ctx, service, webServer }
}

describe('M3.5 companion HTTP routes & host orchestration', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!().catch(() => {})
    }
  })

  it('enforces CSRF, owner lease, HH:MM validation, persists preferences across cold restart, and injects contact-level think guidance', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)

    const storage = createSharedMockStorageDomain()
    const llmCalls: Array<{ system: string; prompt: string }> = []
    const boot1 = await bootService({
      dshHome: temp.dshHome,
      storageDomain: storage.service,
      llmHandler: async (req) => {
        llmCalls.push(req)
        return { text: '{"decision":"silent"}', usage: { inputTokens: 100, outputTokens: 20 } }
      },
    })
    cleanups.push(() => boot1.service.stop())

    // Verify Ruling #2: shared singleton AutonomousTokenBudgetCoordinator
    expect((boot1.service.proactivity as any).budgetCoordinator).toBe(
      (boot1.service.memoryDistill as any).budgetCoordinator,
    )

    // Missing CSRF header -> 403
    const noCsrf = await boot1.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userDisplayName: '小鱼' }),
    })
    expect(noCsrf.status).toBe(403)

    // Invalid quietHours HH:MM -> 400
    const badQuiet = await boot1.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/preferences',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ quietHours: { start: '25:99', end: '08:00' } }),
    })
    expect(badQuiet.status).toBe(400)

    const emptyQuiet = await boot1.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/preferences',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ quietHours: { start: '', end: '08:00' } }),
    })
    expect(emptyQuiet.status).toBe(400)

    // Passive lease -> 409
    const statusSpy = vi.spyOn(boot1.service.lease, 'status').mockReturnValue({
      isOwner: false,
      current: { pid: 99999, instanceId: 'other', acquiredAt: new Date().toISOString(), renewedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30_000).toISOString() },
    } as any)
    const passiveRes = await boot1.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/preferences',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ userDisplayName: '小鱼' }),
    })
    expect(passiveRes.status).toBe(409)
    expect(passiveRes.json?.code).toBe('passive_mode')
    statusSpy.mockRestore()

    // Valid atomic update
    const patchRes = await boot1.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/preferences',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        userDisplayName: '阿哲',
        replyStyle: { preset: 'direct_calm', customNote: '先说结论再给步骤' },
        checkIntervalMinutes: 15,
        proactiveContactLevel: 'quiet',
        dailyProactiveMessageCap: 2,
        quietHoursEnabled: true,
        quietHours: { start: '22:30', end: '07:15' },
        memoryDistill: { enabled: true, dailyTokenCap: 80_000 },
        uiPrefs: { panelOpen: true, panelWidthPx: 380, showTechDetails: true },
        globalBgProactiveEnabled: true,
      }),
    })
    expect(patchRes.status).toBe(200)
    expect(patchRes.json.ok).toBe(true)
    expect(patchRes.json.state.userDisplayName).toBe('阿哲')
    expect(patchRes.json.state.replyStyle).toEqual({
      preset: 'direct_calm',
      customNote: '先说结论再给步骤',
    })
    expect(patchRes.json.state.checkIntervalMinutes).toBe(15)
    expect(patchRes.json.state.proactiveContactLevel).toBe('quiet')
    expect(patchRes.json.state.dailyProactiveMessageCap).toBe(2)
    expect(patchRes.json.state.quietHours).toEqual({ start: '22:30', end: '07:15' })
    expect(patchRes.json.state.memoryDistill).toEqual({ enabled: true, dailyTokenCap: 80_000 })
    expect(patchRes.json.state.uiPrefs).toEqual({
      panelOpen: true,
      panelWidthPx: 380,
      showTechDetails: true,
    })
    expect(patchRes.json.state.checkTelemetry.nextGlobalCheckAt).toBeTruthy()

    // quietHours mirrored into dafeiyu_v1.settings
    expect(boot1.service.store.getSettings().quietHours).toEqual({ start: '22:30', end: '07:15' })

    // Cached prompt snapshot immediately refreshed with userDisplayName and replyStyle
    const cachedPrompt = boot1.service.memory.getCachedPromptSnapshot()
    expect(cachedPrompt).toContain('阿哲')
    expect(cachedPrompt).toContain('先说结论再给步骤')

    // Contact-level guidance injected into callProactiveThink system prompt
    await (boot1.service as any).callProactiveThink('test context', new AbortController().signal)
    expect(llmCalls.length).toBe(1)
    expect(llmCalls[0]!.system).toContain('quiet')
    expect(llmCalls[0]!.system).toContain('除非确有重要异常、阻塞或到期承诺，否则保持静默。')

    // Heartbeat tick uses meta.checkIntervalMinutes (15m), NOT stretched currentHeartbeatMinutes (360m)
    await boot1.service.m3Store.updateProactivityState((cur) => ({
      ...cur,
      currentHeartbeatMinutes: 360,
    }))
    const cycleSpy = vi.spyOn(boot1.service.proactivity, 'runCycle').mockResolvedValue({
      outcome: 'silent',
      reason: 'no_new_signals',
      thinkCalled: false,
      tokensUsed: 0,
      signalsObserved: 0,
      signalsPassedTriage: 0,
    })
    ;(boot1.service as any).lastCompanionHeartbeatAt = Date.now() - 16 * 60_000
    await boot1.service.tickCompanionProactivity(Date.now())
    expect(cycleSpy).toHaveBeenCalledWith({ kind: 'heartbeat' })
    cycleSpy.mockRestore()

    // Simulate cold restart on the same underlying tables
    await boot1.service.stop()

    const boot2 = await bootService({
      dshHome: temp.dshHome,
      storageDomain: storage.service,
    })
    cleanups.push(() => boot2.service.stop())

    const stateRes = await boot2.webServer.dispatch({
      method: 'GET',
      url: '/__dafeiyu/companion/state',
    })
    expect(stateRes.status).toBe(200)
    expect(stateRes.json.userDisplayName).toBe('阿哲')
    expect(stateRes.json.replyStyle).toEqual({
      preset: 'direct_calm',
      customNote: '先说结论再给步骤',
    })
    expect(stateRes.json.checkIntervalMinutes).toBe(15)
    expect(stateRes.json.proactiveContactLevel).toBe('quiet')
    expect(stateRes.json.dailyProactiveMessageCap).toBe(2)
    expect(stateRes.json.quietHours).toEqual({ start: '22:30', end: '07:15' })
    expect(stateRes.json.memoryDistill).toEqual({ enabled: true, dailyTokenCap: 80_000 })
    expect(stateRes.json.uiPrefs).toEqual({
      panelOpen: true,
      panelWidthPx: 380,
      showTechDetails: true,
    })
    expect(boot2.service.store.getSettings().quietHours).toEqual({ start: '22:30', end: '07:15' })
  })

  it('serves deduplicated followUps, globalCheck, and aggregated timelineGroups from GET /__dafeiyu/companion/activity-view', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const now = new Date()
    const nowIso = now.toISOString()
    const oneMinEarlierIso = new Date(now.getTime() - 60_000).toISOString()

    await boot.service.m3Store.table('matters').put('mat_1', {
      id: 'mat_1',
      title: '监控导出任务',
      summary: '等待导出任务结果',
      state: 'active',
      linkedTaskCardIds: [],
      linkedCommitmentIds: ['cmt_1'],
      linkedSourceRefs: [],
      lastActivityAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    await boot.service.m3Store.table('commitments').put('cmt_1', {
      id: 'cmt_1',
      actor: 'user_asked',
      statement: '持续盯着导出任务是否报错',
      kind: 'watch_condition',
      matterId: 'mat_1',
      triggerSpec: {
        conditionSummary: '导出报错时提醒',
        checkIntervalMinutes: 30,
      },
      state: 'active',
      actionPolicy: 'notify_only',
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    await boot.service.m3Store.table('timeline_events').put('ev_q1', {
      id: 'ev_q1',
      kind: 'check_completed_quiet',
      title: '例行查看',
      sourceLabel: '后台检查',
      silentReason: 'no_new_signals',
      notifiedUser: false,
      createdAt: nowIso,
    })
    await boot.service.m3Store.table('timeline_events').put('ev_q2', {
      id: 'ev_q2',
      kind: 'check_completed_quiet',
      title: '例行查看',
      sourceLabel: '后台检查',
      silentReason: 'no_new_signals',
      notifiedUser: false,
      createdAt: oneMinEarlierIso,
    })

    const res = await boot.webServer.dispatch({
      method: 'GET',
      url: '/__dafeiyu/companion/activity-view',
    })
    expect(res.status).toBe(200)
    expect(res.json.followUps).toHaveLength(1)
    expect(res.json.followUps[0].id).toBe('cmt_1')
    expect(res.json.followUps[0].linkedMatterId).toBe('mat_1')
    expect(res.json.standaloneMatters).toHaveLength(0)
    expect(res.json.globalCheck).toBeDefined()
    expect(res.json.globalCheck.intervalMinutes).toBe(60)
    expect(res.json.timelineGroups.length).toBeGreaterThanOrEqual(1)
    const aggItem = res.json.timelineGroups
      .flatMap((g: any) => g.items)
      .find((i: any) => i.kind === 'quiet_check_aggregate')
    expect(aggItem).toBeDefined()
    expect(aggItem.aggregatedCount).toBe(2)
  })

  it('supports scope-isolated concurrent POST /__dafeiyu/companion/check-now and 5s identical-scope debounce', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const nowIso = new Date().toISOString()
    for (const id of ['cmt_a', 'cmt_b']) {
      await boot.service.m3Store.table('commitments').put(id, {
        id,
        actor: 'user_asked',
        statement: `检查 ${id}`,
        kind: 'watch_condition',
        triggerSpec: {
          conditionSummary: `${id} 变化`,
          checkIntervalMinutes: 30,
        },
        state: 'active',
        actionPolicy: 'notify_only',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    }

    // Reject missing CSRF
    const noCsrf = await boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/check-now',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(noCsrf.status).toBe(403)

    // Global check {} checks all active commitments
    const firstGlobal = await boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/check-now',
      headers: CSRF_HEADERS,
      body: '{}',
    })
    expect(firstGlobal.status).toBe(200)
    expect(firstGlobal.json.scope).toBe('global')
    expect(firstGlobal.json.checkedCommitmentIds).toEqual(expect.arrayContaining(['cmt_a', 'cmt_b']))

    // Immediate identical-scope POST within 5s returns debounced: true, thinkCalled: false
    const debouncedGlobal = await boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/check-now',
      headers: CSRF_HEADERS,
      body: '{}',
    })
    expect(debouncedGlobal.status).toBe(200)
    expect(debouncedGlobal.json.debounced).toBe(true)
    expect(debouncedGlobal.json.thinkCalled).toBe(false)

    // Concurrent disjoint commitment checks return isolated results for each target
    const [resA, resB] = await Promise.all([
      boot.webServer.dispatch({
        method: 'POST',
        url: '/__dafeiyu/companion/check-now',
        headers: CSRF_HEADERS,
        body: JSON.stringify({ commitmentId: 'cmt_a' }),
      }),
      boot.webServer.dispatch({
        method: 'POST',
        url: '/__dafeiyu/companion/check-now',
        headers: CSRF_HEADERS,
        body: JSON.stringify({ commitmentId: 'cmt_b' }),
      }),
    ])
    expect(resA.status).toBe(200)
    expect(resB.status).toBe(200)
    expect(resA.json.scope).toBe('commitment')
    expect(resA.json.checkedCommitmentIds).toEqual(['cmt_a'])
    expect(resB.json.scope).toBe('commitment')
    expect(resB.json.checkedCommitmentIds).toEqual(['cmt_b'])

    // activeChecking reflects in-flight manual check in GET /__dafeiyu/companion/state
    let releaseManual!: () => void
    const manualSpy = vi
      .spyOn(boot.service.proactivity, 'runManualCheck')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseManual = () =>
              resolve({
                scope: 'commitment',
                checkedCommitmentIds: ['cmt_a'],
                checkedGlobal: false,
                thinkCalled: false,
                tokensUsed: 0,
                findings: [],
              })
          }),
      )
    const inFlightReq = boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/check-now',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ commitmentId: 'cmt_a' }),
    })
    await new Promise((r) => setTimeout(r, 10))
    const duringState = await boot.webServer.dispatch({
      method: 'GET',
      url: '/__dafeiyu/companion/state',
    })
    expect(duringState.status).toBe(200)
    expect(duringState.json.checkTelemetry.activeChecking).toBe(true)
    releaseManual()
    await inFlightReq
    const afterState = await boot.webServer.dispatch({
      method: 'GET',
      url: '/__dafeiyu/companion/state',
    })
    expect(afterState.status).toBe(200)
    expect(afterState.json.checkTelemetry.activeChecking).toBe(false)
    manualSpy.mockRestore()
  })

  it('updates reminderPolicy and cascades cancel/restore to linked Matter on PATCH /__dafeiyu/companion/commitments/:id', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const nowIso = new Date().toISOString()
    await boot.service.m3Store.table('matters').put('mat_link', {
      id: 'mat_link',
      title: '发布前检查',
      summary: '等待CI通过',
      state: 'active',
      linkedTaskCardIds: [],
      linkedCommitmentIds: ['cmt_link'],
      linkedSourceRefs: [],
      lastActivityAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    await boot.service.m3Store.table('commitments').put('cmt_link', {
      id: 'cmt_link',
      actor: 'user_asked',
      statement: '盯着发布前 CI',
      kind: 'watch_condition',
      matterId: 'mat_link',
      triggerSpec: {
        conditionSummary: 'CI 状态变更',
        checkIntervalMinutes: 60,
      },
      state: 'active',
      actionPolicy: 'notify_only',
      createdAt: nowIso,
      updatedAt: nowIso,
    })

    // Empty body rejected with 400
    const emptyPatch = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_link',
      headers: CSRF_HEADERS,
      body: '{}',
    })
    expect(emptyPatch.status).toBe(400)

    // Update reminderPolicy without changing state
    const policyRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_link',
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        reminderPolicy: {
          checkIntervalMinutes: 15,
          contactLevelOverride: 'priority',
          bypassQuietHours: true,
        },
      }),
    })
    expect(policyRes.status).toBe(200)
    expect(policyRes.json.commitment.state).toBe('active')
    expect(policyRes.json.commitment.triggerSpec.reminderPolicy).toEqual({
      checkIntervalMinutes: 15,
      contactLevelOverride: 'priority',
      bypassQuietHours: true,
    })

    // Cancel cascades linked Matter -> done and appends commitment_ended event
    const cancelRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_link',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'cancelled' }),
    })
    expect(cancelRes.status).toBe(200)
    expect(cancelRes.json.commitment.state).toBe('cancelled')
    expect(boot.service.m3Store.table('matters').get('mat_link')?.state).toBe('done')
    expect(
      boot.service.m3Store
        .table('timeline_events')
        .list()
        .some((e) => e.kind === 'commitment_ended' && e.commitmentId === 'cmt_link'),
    ).toBe(true)

    // Restore active with cascadeLinkedMatter: true restores Matter -> active and logs commitment_resumed
    const restoreRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_link',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'active', cascadeLinkedMatter: true }),
    })
    expect(restoreRes.status).toBe(200)
    expect(restoreRes.json.commitment.state).toBe('active')
    expect(boot.service.m3Store.table('matters').get('mat_link')?.state).toBe('active')
    expect(
      boot.service.m3Store
        .table('timeline_events')
        .list()
        .some((e) => e.kind === 'commitment_resumed' && e.commitmentId === 'cmt_link'),
    ).toBe(true)

    // Cancel with cascadeLinkedMatter: false leaves Matter active
    const noCascadeRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_link',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'cancelled', cascadeLinkedMatter: false }),
    })
    expect(noCascadeRes.status).toBe(200)
    expect(boot.service.m3Store.table('matters').get('mat_link')?.state).toBe('active')
  })

  it('runs startup remediation/backfill, exposes extended GET /memories, and handles distill preview -> apply -> conflict -> undo without resurrecting tombstones', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()

    // Seed legacy dirty memories BEFORE boot (memoryGovernanceVersion: 1)
    const m3MemTable = storage.getTableMap('dafeiyu_m3_v1', 'memories')
    const nowIso = new Date().toISOString()
    m3MemTable.set('mem_legacy_dirty', {
      id: 'mem_legacy_dirty',
      layer: 'project',
      canonicalKey: 'project:transcript-jsonl',
      status: 'active',
      provenance: [
        {
          sourceKind: 'dsh_session',
          sourceRef: 'transcript.jsonl',
          observedAt: nowIso,
          confidence: 0.6,
          userConfirmed: false,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      title: 'transcript.jsonl',
      summary: 'user: fix build error in D:\\repo\\app\\index.ts',
      content: '```ts\nconsole.log("debug")\n```\nuser: fix build error in D:\\repo\\app\\index.ts',
    })

    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    // Startup remediation ran idempotently and populated summary
    expect(boot.service.m3Store.getCompanionMeta().memoryGovernanceVersion).toBe(2)

    // Create 3 dirty-but-active records for distill preview -> apply -> edit/forget -> undo
    for (const [id, title] of [
      ['mem_keep', '保留原记录'],
      ['mem_edit', '会被手动编辑的记录'],
      ['mem_forget', '会被遗忘的记录'],
    ] as const) {
      await boot.service.m3Store.table('memories').put(id, {
        id,
        layer: 'episodic',
        canonicalKey: `episodic:${id}`,
        status: 'active',
        provenance: [
          {
            sourceKind: 'dsh_session',
            sourceRef: `sess:${id}`,
            observedAt: nowIso,
            confidence: 0.6,
            userConfirmed: false,
          },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
        title,
        summary: `user: ${title} at C:\\temp\\foo.ts`,
        content: `user: ${title} at C:\\temp\\foo.ts\n\`\`\`js\nconst x = 1\n\`\`\``,
      })
    }

    // Extended GET /__dafeiyu/companion/memories
    const listRes = await boot.webServer.dispatch({
      method: 'GET',
      url: '/__dafeiyu/companion/memories',
    })
    expect(listRes.status).toBe(200)
    expect(listRes.json.legacyRemediationSummary).toBeDefined()
    expect(
      listRes.json.legacyRemediationSummary.cleanedCount +
        listRes.json.legacyRemediationSummary.archivedCount,
    ).toBeGreaterThan(0)
    const keepItem = listRes.json.memories.find((m: any) => m.id === 'mem_keep')
    expect(keepItem).toBeDefined()
    expect(keepItem.distillTier).toBe('raw')
    expect(keepItem.userLocked).toBe(false)
    expect(keepItem.sourceExcerpt).toContain('```js')

    // Preview (0 tokens, no mutations)
    const previewRes = await boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/memories/distill',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ mode: 'preview', scope: 'dirty_only', useModel: false }),
    })
    expect(previewRes.status).toBe(200)
    expect(previewRes.json.mode).toBe('preview')
    expect(previewRes.json.actualTokensUsed).toBe(0)
    expect(previewRes.json.ruleCleanableCount).toBe(3)
    expect(boot.service.m3Store.table('memories').get('mem_keep')?.summary).toContain('user:')

    // Apply
    const applyRes = await boot.webServer.dispatch({
      method: 'POST',
      url: '/__dafeiyu/companion/memories/distill',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ mode: 'apply', scope: 'dirty_only', useModel: false }),
    })
    expect(applyRes.status).toBe(200)
    expect(applyRes.json.mode).toBe('apply')
    expect(applyRes.json.batchId).toBeTruthy()
    const batchId: string = applyRes.json.batchId
    expect(boot.service.m3Store.table('memories').get('mem_keep')?.summary).not.toContain('user:')

    // Manually edit mem_edit and forget mem_forget before undo
    const editRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/memories/mem_edit',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ summary: '用户手动修正后的结论' }),
    })
    expect(editRes.status).toBe(200)

    const forgetRes = await boot.webServer.dispatch({
      method: 'DELETE',
      url: '/__dafeiyu/companion/memories/mem_forget',
      headers: CSRF_HEADERS,
    })
    expect(forgetRes.status).toBe(200)

    // Undo skips conflicted records & does NOT resurrect tombstones, restores untouched mem_keep
    const undoRes = await boot.webServer.dispatch({
      method: 'POST',
      url: `/__dafeiyu/companion/memories/distill/${encodeURIComponent(batchId)}/undo`,
      headers: CSRF_HEADERS,
    })
    expect(undoRes.status).toBe(200)
    expect(undoRes.json.undone).toBe(true)
    expect(undoRes.json.restoredCount).toBe(1)
    expect(undoRes.json.skippedConflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ memoryId: 'mem_edit', reason: 'modified_after_batch' }),
        expect.objectContaining({ memoryId: 'mem_forget', reason: 'forgotten_tombstone' }),
      ]),
    )
    expect(boot.service.m3Store.table('memories').get('mem_keep')?.summary).toContain('user:')
    expect(boot.service.m3Store.table('memories').get('mem_forget')?.status).toBe('forgotten')
    expect(boot.service.m3Store.table('memories').get('mem_forget')?.tombstone).toBe(true)
    expect(boot.service.m3Store.table('memories').get('mem_edit')?.status).toBe('superseded')
    const editedReplacementId = editRes.json.current.id
    expect(boot.service.m3Store.table('memories').get(editedReplacementId)?.status).toBe('active')
    expect(boot.service.m3Store.table('memories').get(editedReplacementId)?.summary).toBe(
      '用户手动修正后的结论',
    )
    // Legacy dafeiyu_v1.daily_budgets untouched
    expect(boot.service.store.table('daily_budgets').list()).toHaveLength(0)

    // Ensure collectConsentedSources stays non-blocking and triggers incremental Tier 1 ingestion
    // plus bounded flushAutoDistillQueue when memoryDistill.enabled === true
    const ingestSpy = vi.spyOn(boot.service.memory, 'ingestActivities')
    const flushSpy = vi.spyOn(boot.service.memoryDistill, 'flushAutoDistillQueue')
    await boot.service.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
      memoryDistill: { ...cur.memoryDistill, enabled: true },
    }))
    const origDshSource = boot.service.sources.get('dsh')!
    const collectSpy = vi.spyOn(origDshSource, 'collect').mockResolvedValue({
      items: [
        {
          id: 'act_1',
          sourceId: 'dsh',
          sourceRef: 'dsh:sess_1',
          kind: 'session',
          title: 'Bluewake test item',
          summary: 'Completed M3.5 wiring check',
          timestamp: nowIso,
          project: 'bluewake',
          urlOrPath: path.join(temp.dshHome, 'ws'),
        },
      ],
      cursor: {},
    } as any)
    await boot.service.collectConsentedSources({ sourceIds: ['dsh'] })
    await new Promise((r) => setTimeout(r, 25))
    expect(ingestSpy).toHaveBeenCalled()
    expect(flushSpy).toHaveBeenCalled()
    collectSpy.mockRestore()
    flushSpy.mockRestore()
    ingestSpy.mockRestore()
  })

  it('re-reads live sourceConsent inside detached activity ingestion so mid-flight revocation blocks memory writes', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const nowIso = new Date().toISOString()
    await boot.service.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))

    const origDshSource = boot.service.sources.get('dsh')!
    const collectSpy = vi.spyOn(origDshSource, 'collect').mockImplementation(async () => {
      // Simulate user revoking consent while collectSources is in flight
      await boot.service.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        sourceConsent: { ...cur.sourceConsent, dsh: false },
      }))
      return {
        items: [
          {
            id: 'act_revoked',
            sourceId: 'dsh',
            sourceRef: 'dsh:revoked_sess',
            kind: 'session',
            title: 'Should never be stored after revoke',
            summary: 'Mid-flight revoked session summary',
            timestamp: nowIso,
            project: 'revoked-proj',
            urlOrPath: path.join(temp.dshHome, 'ws-revoked'),
          },
        ],
        cursor: {},
      } as any
    })
    const ingestSpy = vi.spyOn(boot.service.memory, 'ingestActivities')

    await boot.service.collectConsentedSources({ sourceIds: ['dsh'] })
    await new Promise((r) => setTimeout(r, 30))

    expect(ingestSpy).not.toHaveBeenCalled()
    expect(
      boot.service.m3Store
        .table('memories')
        .list()
        .some((m) => m.title.includes('Should never be stored') || m.projectId === 'revoked-proj'),
    ).toBe(false)

    collectSpy.mockRestore()
    ingestSpy.mockRestore()
  })

  it('rolls back companion_meta and settings.quietHours when step 2 or step 3 fails in updateCompanionPreferences', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const origMeta = boot.service.m3Store.getCompanionMeta()
    const origQuietHours = boot.service.store.getSettings().quietHours

    // Step 2 failure (store.updateSettings throws) -> companion_meta rolled back
    const settingsSpy = vi
      .spyOn(boot.service.store, 'updateSettings')
      .mockRejectedValueOnce(new Error('disk full on settings'))
    await expect(
      boot.service.updateCompanionPreferences({
        userDisplayName: '不应该保留的名字',
        quietHours: { start: '21:00', end: '07:00' },
        checkIntervalMinutes: 15,
      }),
    ).rejects.toThrow('disk full on settings')
    expect(boot.service.m3Store.getCompanionMeta().userDisplayName).toBe(origMeta.userDisplayName)
    expect(boot.service.m3Store.getCompanionMeta().quietHours).toEqual(origMeta.quietHours)
    expect(boot.service.m3Store.getCompanionMeta().checkIntervalMinutes).toBe(
      origMeta.checkIntervalMinutes,
    )
    expect(boot.service.store.getSettings().quietHours).toEqual(origQuietHours)
    settingsSpy.mockRestore()

    // Step 3 failure (m3Store.updateProactivityState throws) -> BOTH settings.quietHours and companion_meta rolled back
    const proactivitySpy = vi
      .spyOn(boot.service.m3Store, 'updateProactivityState')
      .mockRejectedValueOnce(new Error('proactivity write failed'))
    await expect(
      boot.service.updateCompanionPreferences({
        userDisplayName: '也不应该保留',
        quietHours: { start: '20:00', end: '06:00' },
        checkIntervalMinutes: 20,
        globalBgProactiveEnabled: true,
      }),
    ).rejects.toThrow('proactivity write failed')
    expect(boot.service.m3Store.getCompanionMeta().userDisplayName).toBe(origMeta.userDisplayName)
    expect(boot.service.m3Store.getCompanionMeta().quietHours).toEqual(origMeta.quietHours)
    expect(boot.service.m3Store.getCompanionMeta().checkIntervalMinutes).toBe(
      origMeta.checkIntervalMinutes,
    )
    expect(boot.service.m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(
      origMeta.globalBgProactiveEnabled,
    )
    expect(boot.service.store.getSettings().quietHours).toEqual(origQuietHours)
    proactivitySpy.mockRestore()
  })

  it('does not close a shared linked Matter while sibling commitments remain open, skips no-op re-cascade, and returns cascadedMatterIds', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const nowIso = new Date().toISOString()
    await boot.service.m3Store.table('matters').put('mat_shared', {
      id: 'mat_shared',
      title: '共享跟进事项',
      summary: '有两个关联承诺',
      state: 'active',
      linkedTaskCardIds: [],
      linkedCommitmentIds: ['cmt_s1', 'cmt_s2'],
      linkedSourceRefs: [],
      lastActivityAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    for (const [id, state] of [
      ['cmt_s1', 'active'],
      ['cmt_s2', 'paused'],
    ] as const) {
      await boot.service.m3Store.table('commitments').put(id, {
        id,
        actor: 'user_asked',
        statement: `共享承诺 ${id}`,
        kind: 'watch_condition',
        matterId: 'mat_shared',
        triggerSpec: { conditionSummary: `${id} 条件`, checkIntervalMinutes: 30 },
        state,
        actionPolicy: 'notify_only',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    }

    // Ending cmt_s1 while paused sibling cmt_s2 still exists must leave mat_shared open
    const res1 = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_s1',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'cancelled' }),
    })
    expect(res1.status).toBe(200)
    expect(res1.json.cascadedMatterId).toBeUndefined()
    expect(boot.service.m3Store.table('matters').get('mat_shared')?.state).toBe('active')

    // Re-submitting cancelled on cmt_s1 must be a no-op (no re-cascade)
    const transitionSpy = vi.spyOn(boot.service.memory, 'transitionMatterState')
    const repeatRes = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_s1',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'cancelled' }),
    })
    expect(repeatRes.status).toBe(200)
    expect(transitionSpy).not.toHaveBeenCalled()
    transitionSpy.mockRestore()

    // Ending the last open sibling cmt_s2 closes mat_shared and populates cascadedMatterId(s)
    const res2 = await boot.webServer.dispatch({
      method: 'PATCH',
      url: '/__dafeiyu/companion/commitments/cmt_s2',
      headers: CSRF_HEADERS,
      body: JSON.stringify({ state: 'fulfilled' }),
    })
    expect(res2.status).toBe(200)
    expect(res2.json.cascadedMatterId).toBe('mat_shared')
    expect(res2.json.cascadedMatterIds).toEqual(['mat_shared'])
    expect(boot.service.m3Store.table('matters').get('mat_shared')?.state).toBe('done')
  })

  it('serializes overlapping activity ingests to prevent duplicate Tier 3 LLM calls and refreshes the cached prompt snapshot', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    let llmCallCount = 0
    let inFlightLlm = 0
    let maxInFlightLlm = 0
    const seenIdsPerCall: string[][] = []
    const boot = await bootService({
      dshHome: temp.dshHome,
      storageDomain: storage.service,
      llmHandler: async ({ prompt }) => {
        llmCallCount += 1
        inFlightLlm += 1
        maxInFlightLlm = Math.max(maxInFlightLlm, inFlightLlm)
        try {
          // Give concurrent callers time to race if unserialized
          await new Promise((r) => setTimeout(r, 40))
          const ids = Array.from(prompt.matchAll(/"id":"([^"]+)"/g), (m) => m[1]!)
          seenIdsPerCall.push(ids)
          return {
            text: JSON.stringify({
              items: ids.map((id) => ({
                id,
                title: id === 'mem_race' ? '整理后的项目记录' : `整理后的-${id}`,
                summary: '已完成序列化蒸馏的摘要',
                action: 'polish',
              })),
            }),
            usage: { inputTokens: 80, outputTokens: 40 },
          }
        } finally {
          inFlightLlm -= 1
        }
      },
    })
    cleanups.push(() => boot.service.stop())

    const nowIso = new Date().toISOString()
    await boot.service.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
      memoryDistill: { ...cur.memoryDistill, enabled: true },
    }))

    // Seed an existing low-confidence active memory that hasn't been distilled yet
    await boot.service.m3Store.table('memories').put('mem_race', {
      id: 'mem_race',
      layer: 'episodic',
      canonicalKey: 'episodic:race-item',
      status: 'active',
      provenance: [
        {
          sourceKind: 'dsh_session',
          sourceRef: 'dsh:race',
          observedAt: nowIso,
          confidence: 0.5,
          userConfirmed: false,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      title: '需要蒸馏的临时记忆',
      summary: '等待模型蒸馏整理',
      content: '等待模型蒸馏整理',
    })

    const origDshSource = boot.service.sources.get('dsh')!
    const collectSpy = vi.spyOn(origDshSource, 'collect').mockImplementation(async () => ({
      items: [
        {
          id: 'act_race_same',
          sourceId: 'dsh',
          sourceRef: 'dsh:race_same',
          kind: 'session',
          title: 'Race project same',
          summary: 'Progress update same',
          timestamp: nowIso,
          project: 'race-proj',
          urlOrPath: path.join(temp.dshHome, 'ws-race'),
        },
      ],
      cursor: {},
    } as any))
    const promptRefreshSpy = vi.spyOn(boot.service.memory, 'buildCachedPromptSnapshot')

    // Trigger two overlapping collects concurrently on identical un-hashed records
    await Promise.all([
      boot.service.collectConsentedSources({ sourceIds: ['dsh'] }),
      boot.service.collectConsentedSources({ sourceIds: ['dsh'] }),
    ])
    // Wait for serialized ingest chain to drain
    await new Promise((r) => setTimeout(r, 200))

    // Serialized chain prevents concurrent LLM races and duplicate mem_race / identical-item spend
    expect(maxInFlightLlm).toBe(1)
    expect(llmCallCount).toBe(1)
    const memRaceCount = seenIdsPerCall.flat().filter((id) => id === 'mem_race').length
    expect(memRaceCount).toBe(1)
    expect(promptRefreshSpy).toHaveBeenCalled()
    expect(boot.service.memory.getCachedPromptSnapshot()).toContain('整理后的项目记录')

    collectSpy.mockRestore()
    promptRefreshSpy.mockRestore()
  })

  it('serializes concurrent updateCompanionPreferences patches so patch #2 rollback does not clobber patch #1', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const origQuietHours = boot.service.store.getSettings().quietHours
    const origInterval = boot.service.m3Store.getCompanionMeta().checkIntervalMinutes

    let releasePatch1Settings!: () => void
    const patch1Started = new Promise<void>((resolve) => {
      const origUpdate = boot.service.store.updateSettings.bind(boot.service.store)
      vi.spyOn(boot.service.store, 'updateSettings').mockImplementationOnce(async (patch) => {
        resolve()
        await new Promise<void>((r) => {
          releasePatch1Settings = r
        })
        return origUpdate(patch)
      })
    })

    const p1 = boot.service.updateCompanionPreferences({
      userDisplayName: '小鲸一号',
      quietHours: { start: '23:30', end: '07:30' },
    })
    await patch1Started

    // Patch #2 runs after patch #1 commits and fails on quiet-hours mirror
    vi.spyOn(boot.service.store, 'updateSettings').mockRejectedValueOnce(
      new Error('patch2 mirror failure'),
    )
    const p2 = boot.service.updateCompanionPreferences({
      userDisplayName: '失败的二号',
      checkIntervalMinutes: 15,
      quietHours: { start: '20:00', end: '06:00' },
    })

    releasePatch1Settings()
    await expect(p1).resolves.toMatchObject({ ok: true })
    await expect(p2).rejects.toThrow('patch2 mirror failure')

    // Patch #1 stays committed; ONLY patch #2 fields rolled back
    const finalMeta = boot.service.m3Store.getCompanionMeta()
    expect(finalMeta.userDisplayName).toBe('小鲸一号')
    expect(finalMeta.quietHours).toEqual({ start: '23:30', end: '07:30' })
    expect(boot.service.store.getSettings().quietHours).toEqual({ start: '23:30', end: '07:30' })
    expect(finalMeta.checkIntervalMinutes).toBe(origInterval)
    expect(origQuietHours).toBeDefined()
  })

  it('drains deferred quiet-hours notices immediately when quietHoursEnabled is false during an active quiet-hours window', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    await boot.service.store.updateSettings({
      timezone: 'UTC',
      quietHours: { start: '22:00', end: '08:00' },
    })
    await boot.service.m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      mode: 'companion',
      quietHoursEnabled: false,
      quietHours: { start: '22:00', end: '08:00' },
    }))
    await boot.service.store.table('deferred_notifications').put('def_qh_off', {
      id: 'def_qh_off',
      kind: 'proactive',
      title: '延后通知',
      summary: '关闭免打扰后应立即补发',
      wakeSteward: false,
      createdAt: '2026-12-25T23:00:00.000Z',
    })

    const segSpy = vi
      .spyOn(boot.service.companion, 'getActiveSegment')
      .mockReturnValue({ sessionId: 'cmp_qh_off', id: 'seg_qh_off' } as any)
    const drainSpy = vi
      .spyOn(boot.service as any, 'drainCompanionDeferredNotices')
      .mockResolvedValueOnce(undefined)

    // 23:30 UTC is inside 22:00-08:00 quiet hours window, but quietHoursEnabled === false
    await boot.service.tickCompanionProactivity(Date.parse('2026-12-25T23:30:00.000Z'))
    expect(drainSpy).toHaveBeenCalledTimes(1)
    drainSpy.mockRestore()
    segSpy.mockRestore()
  })

  it('aligns lastCompanionHeartbeatAt with nextGlobalCheckAt when shortening checkIntervalMinutes from 60m to 15m', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    const fixedNow = Date.parse('2026-12-26T12:00:00.000Z')
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)
    try {
      await boot.service.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        checkIntervalMinutes: 60,
        globalBgProactiveEnabled: true,
      }))
      await boot.service.m3Store.updateProactivityState((cur) => ({
        ...cur,
        lastGlobalCheckAt: new Date(fixedNow - 45 * 60_000).toISOString(),
      }))

      await boot.service.updateCompanionPreferences({
        checkIntervalMinutes: 15,
      })

      const state = boot.service.m3Store.getProactivityState()
      expect(Date.parse(state.nextGlobalCheckAt!)).toBe(fixedNow + 15 * 60_000)
      expect((boot.service as any).lastCompanionHeartbeatAt).toBe(fixedNow)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('shares preferencesWriteChain with updateCompanionConsent and preserves non-overlapping keys on selective rollback', async () => {
    const temp = await createTempDshHome()
    cleanups.push(temp.cleanup)
    const storage = createSharedMockStorageDomain()
    const boot = await bootService({ dshHome: temp.dshHome, storageDomain: storage.service })
    cleanups.push(() => boot.service.stop())

    let releasePref1!: () => void
    const pref1Started = new Promise<void>((resolve) => {
      const origUpdate = boot.service.store.updateSettings.bind(boot.service.store)
      vi.spyOn(boot.service.store, 'updateSettings').mockImplementationOnce(async (patch) => {
        resolve()
        await new Promise<void>((r) => {
          releasePref1 = r
        })
        return origUpdate(patch)
      })
    })

    // 1. Start updateCompanionPreferences (fails after consent queues behind it)
    const failingPref = boot.service.updateCompanionPreferences({
      userDisplayName: '将被回滚的昵称',
      sourceConsent: { agy: true },
      quietHours: { start: '21:00', end: '07:00' },
    })
    await pref1Started

    // 2. Concurrent updateCompanionConsent touches a non-overlapping source (`codex`) and queues on preferencesWriteChain
    const consentOp = boot.service.updateCompanionConsent({
      sources: { codex: true },
      onboarded: true,
    })

    // 3. Another preference update touching only `checkIntervalMinutes` succeeds, then a failing patch rolls back only its own keys
    vi.spyOn(boot.service.store, 'updateSettings').mockRejectedValueOnce(
      new Error('first quietHours mirror failure'),
    )
    releasePref1()
    await expect(failingPref).resolves.toMatchObject({ ok: true })
    await expect(consentOp).resolves.toMatchObject({ onboarded: true })

    // Now test selective rollback against non-overlapping committed keys (codex consent + userDisplayName stay intact)
    const failingPartial = boot.service.updateCompanionPreferences({
      checkIntervalMinutes: 15,
      quietHours: { start: '22:15', end: '06:45' },
    })
    await expect(failingPartial).rejects.toThrow('first quietHours mirror failure')

    const finalMeta = boot.service.m3Store.getCompanionMeta()
    expect(finalMeta.sourceConsent.codex).toBe(true)
    expect(finalMeta.sourceConsent.agy).toBe(true)
    expect(finalMeta.userDisplayName).toBe('将被回滚的昵称')
    expect(finalMeta.onboarded).toBe(true)
    expect(finalMeta.checkIntervalMinutes).toBe(60)
    expect(finalMeta.quietHours).toEqual({ start: '21:00', end: '07:00' })
  })
})
