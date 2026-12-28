import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { API_PREFIX, M3_DEFAULTS } from '../src/shared/constants.js'
import type { ActivityItem } from '../src/shared/schemas.js'
import { DshRuntimeAdapter, type DshWebRoute } from '../src/host/adapter.js'
import { CompanionRuntime } from '../src/host/companion-runtime.js'
import { registerDafeiyuHttpRoutes, type DafeiyuHttpHost } from '../src/host/http.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { MemoryEngine, type WikiBridgeLike } from '../src/host/memory-engine.js'
import { buildCompanionSystemPrompt, buildStewardFrozenPrompt } from '../src/host/prompts.js'
import { Sentinel } from '../src/host/sentinel.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'

function createTestM3Store() {
  return new M3Store(createInMemoryM3Domain())
}

function createActivityItem(overrides: Partial<ActivityItem> & Pick<ActivityItem, 'id' | 'sourceId' | 'sourceRef'>): ActivityItem {
  return {
    timestamp: new Date().toISOString(),
    title: 'Sample activity',
    summary: 'Worked on feature',
    ...overrides,
  }
}

async function invokeRoute(
  routes: DshWebRoute[],
  method: string,
  rawUrl: string,
  opts?: {
    body?: unknown
    headers?: Record<string, string>
  },
): Promise<{ status: number; json: any }> {
  const url = new URL(rawUrl, 'http://localhost')
  const matched =
    routes.find((r) => r.kind === 'exact' && r.path === url.pathname) ??
    routes
      .filter((r) => r.kind === 'prefix' && (url.pathname === r.path || url.pathname.startsWith(`${r.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0]

  if (!matched) {
    throw new Error(`No route matched ${method} ${rawUrl}`)
  }

  const req = new EventEmitter() as any
  req.method = method
  req.url = rawUrl
  req.headers = {
    host: 'localhost',
    ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(opts?.headers ?? {}),
  }
  req.readableEnded = false

  let status = 200
  const headers = new Map<string, string>()
  let bodyText = ''
  const res = {
    headersSent: false,
    writableEnded: false,
    get statusCode() {
      return status
    },
    set statusCode(val: number) {
      status = val
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value)
    },
    end(chunk?: string) {
      res.headersSent = true
      res.writableEnded = true
      if (chunk) bodyText += chunk
    },
  } as any

  const handlerPromise = Promise.resolve(matched.handler(req, res))
  queueMicrotask(() => {
    if (opts?.body !== undefined) {
      const payload = JSON.stringify(opts.body)
      req.emit('data', Buffer.from(payload, 'utf8'))
    }
    req.readableEnded = true
    req.emit('end')
  })
  await handlerPromise

  return {
    status,
    json: bodyText ? JSON.parse(bodyText) : null,
  }
}

function createCompanionMockCtx() {
  const agents = new Map<string, any>()
  const sections: Array<{ name: string; order: number; text: string | (() => string); complete?: boolean }> = []

  const agentsService = {
    async create(args: any) {
      const emitter = new EventEmitter()
      const sysPrompt = {
        getSectionOrder: () => 10,
        section: (def: { name: string; order: number; text: string | (() => string); complete?: boolean }) => {
          sections.push(def)
          return () => {}
        },
      }
      const toolsSvc = {
        register: () => () => {},
        guard: () => () => {},
      }
      const agentCtx = {
        get: (name: string) => {
          if (name === 'systemPrompt') return sysPrompt
          if (name === 'tools') return toolsSvc
          return undefined
        },
        on: (event: string, listener: (...a: any[]) => any) => {
          emitter.on(event, listener)
          return () => emitter.off(event, listener)
        },
        plugin: () => {},
        effect: (fn: () => () => void) => fn(),
      }
      const agent = {
        session: {
          id: args.sessionId,
          header: { origin: args.origin, cwd: args.cwd },
          events: [],
          getEvents: () => [],
        },
        ctx: agentCtx,
        options: {},
        status: 'idle',
        async followup() {},
        async inject() {},
        async cancel() {},
      }
      const handle = {
        agent,
        dispose: async () => {
          agents.delete(args.sessionId)
        },
      }
      agents.set(args.sessionId, agent)
      if (args.setup) {
        await args.setup(agentCtx, agent)
      }
      return handle
    },
    async resume(args: any) {
      const existing = agents.get(args.resumeSessionId)
      if (existing) return existing
      throw new Error(`Missing session ${args.resumeSessionId}`)
    },
    get(sessionId: string) {
      return agents.get(sessionId)
    },
  }

  const ctx = {
    get: (name: string) => (name === 'agents' ? agentsService : undefined),
    on: () => () => false,
    plugin: () => {},
  } as any

  return { ctx, sections }
}

describe('M3 MemoryEngine — 5-layer CRUD, dedup, redaction', () => {
  it('creates, lists, and deduplicates memories by canonicalKey and Jaccard >= 0.72 while merging provenance', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const created = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'pref:concise-style',
      title: 'Prefer concise direct answers first',
      summary: 'Keep answers short and lead with the conclusion.',
      content: 'Use bullet points only when helpful.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:turn_1',
      confidence: 0.7,
      userConfirmed: false,
    })

    expect(created.action).toBe('created')
    expect(created.record?.status).toBe('active')
    expect(created.record?.provenance).toHaveLength(1)

    // Exact canonicalKey merge
    const mergedKey = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'PREF:CONCISE-STYLE',
      title: 'Prefer concise direct answers first',
      summary: 'Always lead with conclusion in 1-3 lines.',
      sourceKind: 'user_edit',
      sourceRef: 'ui:edit_1',
      confidence: 1.0,
      userConfirmed: true,
    })

    expect(mergedKey.action).toBe('merged')
    expect(mergedKey.record?.id).toBe(created.record?.id)
    expect(mergedKey.record?.provenance).toHaveLength(2)
    expect(mergedKey.record?.provenance.some((p) => p.userConfirmed)).toBe(true)
    expect(mergedKey.record?.mergedFromIds?.length).toBeGreaterThanOrEqual(1)
    expect(mergedKey.record?.summary).toContain('1-3 lines')

    // Token Jaccard >= 0.72 merge within same layer & project scope
    const projCreated = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:alpha-summary-overflow-1',
      projectId: 'alpha-crawler',
      title: 'Alpha crawler summary_text column overflow bug',
      summary: 'First sighting of summary_text truncation.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:turn_4',
      confidence: 0.6,
    })
    expect(projCreated.action).toBe('created')

    const projMerged = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:alpha-summary-overflow-2',
      projectId: 'alpha-crawler',
      title: 'Alpha crawler summary_text column overflow bug report',
      summary: 'Confirmed summary_text overflow happens twice.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:turn_9',
      confidence: 0.9,
    })
    expect(projMerged.action).toBe('merged')
    expect(projMerged.record?.id).toBe(projCreated.record?.id)
    expect(projMerged.record?.provenance).toHaveLength(2)
    expect(projMerged.record?.mergedFromIds?.length).toBeGreaterThanOrEqual(1)

    // Different projectId must NOT Jaccard-merge
    const otherProj = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:beta-summary-overflow',
      projectId: 'beta-crawler',
      title: 'Alpha crawler summary_text column overflow bug',
      summary: 'Separate project record.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:turn_10',
    })
    expect(otherProj.action).toBe('created')
    expect(otherProj.record?.id).not.toBe(projCreated.record?.id)

    // Duplicate exact sourceKind+sourceRef does not bloat provenance
    const dupProv = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:alpha-summary-overflow-1',
      projectId: 'alpha-crawler',
      title: 'Alpha crawler summary_text column overflow bug',
      summary: 'Confirmed summary_text overflow happens twice.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:turn_9',
      confidence: 0.95,
    })
    expect(dupProv.action).toBe('merged')
    expect(dupProv.record?.provenance).toHaveLength(2)
    const refEntry = dupProv.record?.provenance.find((p) => p.sourceRef === 'cmp_1:turn_9')
    expect(refEntry?.confidence).toBe(0.95)

    // CJK near-duplicate Jaccard dedup
    const cjk1 = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cjk-1',
      projectId: 'cms',
      title: '公众号采集 summary_text 列超长报错',
      summary: '初次发现列超长',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t1',
    })
    const cjk2 = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cjk-2',
      projectId: 'cms',
      title: '公众号采集 summary_text 列超长',
      summary: '再次确认列超长问题',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t2',
    })
    expect(cjk2.action).toBe('merged')
    expect(cjk2.record?.id).toBe(cjk1.record?.id)
  })

  it('redacts secrets before persisting title, summary, and content', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const res = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:api-note',
      title: 'Token sk-1234567890abcdefghij note',
      summary: 'Configured api_key=super-secret-value-999',
      content: 'Authorization: Bearer my.secret.token.123',
      sourceKind: 'user_edit',
      sourceRef: 'ui:1',
    })

    expect(res.action).toBe('created')
    expect(res.record?.title).not.toContain('sk-1234567890abcdefghij')
    expect(res.record?.summary).not.toContain('super-secret-value-999')
    expect(res.record?.content).not.toContain('my.secret.token.123')
    expect(res.record?.title).toContain('[REDACTED]')
  })
})

describe('M3 MemoryEngine — correct/supersede and forget/tombstone/hardDelete', () => {
  it('correctMemory marks old record superseded, creates supersedesId chain, and recall returns only active record', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const original = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:db-engine',
      projectId: 'demo-app',
      title: 'Primary database choice',
      summary: 'Uses MySQL 8 for primary storage.',
      content: 'Legacy decision from initial setup.',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    expect(original.record).not.toBeNull()

    const { superseded, current } = await engine.correctMemory(original.record!.id, {
      summary: 'Switched to PostgreSQL 16 for primary storage.',
      content: 'Migrated away from MySQL.',
      sourceRef: 'cmp_1:t5',
    })

    expect(superseded.status).toBe('superseded')
    expect(current.status).toBe('active')
    expect(current.supersedesId).toBe(original.record!.id)
    expect(current.provenance[0]?.userConfirmed).toBe(true)

    const activeList = await engine.listMemories({ layer: 'project' })
    expect(activeList.map((r) => r.id)).toEqual([current.id])

    const recalled = await engine.recall({ text: 'MySQL PostgreSQL database', projectId: 'demo-app' })
    expect(recalled.memories.map((r) => r.id)).toEqual([current.id])
    expect(recalled.memories.some((r) => r.status === 'superseded')).toBe(false)
    expect(recalled.budgeted.projectEpisodic).toContain('PostgreSQL 16')
    expect(recalled.budgeted.projectEpisodic).not.toContain('Uses MySQL 8')
  })

  it('forgetMemory isolates from recall, tombstones canonicalKey against old logs, and hardDelete purges completely', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const first = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:habit-morning-brief',
      title: 'Morning summary preference',
      summary: 'Send brief at 9am',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t2',
    })

    const forgot = await engine.forgetMemory(first.record!.id)
    expect(forgot.forgotten).toBe(true)

    const stored = m3Store.table('memories').get(first.record!.id)
    expect(stored?.status).toBe('forgotten')
    expect(stored?.tombstone).toBe(true)

    const recalledAfterForget = await engine.recall({ text: 'Morning summary brief' })
    expect(recalledAfterForget.memories).toHaveLength(0)

    // Re-extraction from old log is blocked by tombstone
    const blocked = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:habit-morning-brief',
      title: 'Morning summary preference',
      summary: 'Send brief at 9am',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_old:t1',
    })
    expect(blocked.action).toBe('rejected_tombstone')
    expect(blocked.record).toBeNull()

    // Non-user_edit cannot bypass tombstone even with allowOverrideTombstone
    const sneakyOverride = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:habit-morning-brief',
      title: 'Morning summary preference',
      summary: 'Send brief at 9am',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_old:t2',
      allowOverrideTombstone: true,
    })
    expect(sneakyOverride.action).toBe('rejected_tombstone')

    // Explicit user_edit with allowOverrideTombstone succeeds
    const explicit = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:habit-morning-brief',
      title: 'Morning summary preference',
      summary: 'Send brief at 10am',
      sourceKind: 'user_edit',
      sourceRef: 'ui:override',
      allowOverrideTombstone: true,
    })
    expect(explicit.action).toBe('created')

    // hardDelete purges record permanently from store
    const purged = await engine.forgetMemory(first.record!.id, { hardDelete: true })
    expect(purged.forgotten).toBe(true)
    expect(m3Store.table('memories').get(first.record!.id)).toBeUndefined()
  })
})

describe('M3 MemoryEngine — strict source consent gating', () => {
  it('rejects unconsented external sourceKinds in writeMemory and allows internal or consented ones', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    for (const sourceKind of ['dsh_session', 'codex_session', 'agy_session', 'github'] as const) {
      const res = await engine.writeMemory({
        layer: 'project',
        canonicalKey: `project:ext-${sourceKind}`,
        title: `Observed from ${sourceKind}`,
        summary: 'Should be blocked when unconsented',
        sourceKind,
        sourceRef: `${sourceKind}:ref_1`,
      })
      expect(res.action).toBe('rejected_unconsented')
      expect(res.record).toBeNull()
    }

    expect(m3Store.table('memories').list()).toHaveLength(0)

    // Enable only codex consent
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, codex: true },
    }))

    const codexOk = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:ext-codex_session',
      title: 'Observed from codex_session',
      summary: 'Now consented',
      sourceKind: 'codex_session',
      sourceRef: 'codex_session:ref_1',
    })
    expect(codexOk.action).toBe('created')

    const agyStillBlocked = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:ext-agy_session',
      title: 'Observed from agy_session',
      summary: 'Still unconsented',
      sourceKind: 'agy_session',
      sourceRef: 'agy_session:ref_1',
    })
    expect(agyStillBlocked.action).toBe('rejected_unconsented')

    // Internal kinds always allowed
    for (const sourceKind of ['companion_chat', 'user_edit', 'kb_import', 'm2_migration'] as const) {
      const res = await engine.writeMemory({
        layer: 'user',
        canonicalKey: `user:int-${sourceKind}`,
        title: `Internal ${sourceKind}`,
        summary: 'Allowed without external consent',
        sourceKind,
        sourceRef: `${sourceKind}:1`,
      })
      expect(res.action).toBe('created')
    }
  })

  it('syncProjectsFromConsentedActivities indexes only consented sourceIds and skips unknown/unconsented items', async () => {
    const m3Store = createTestM3Store()
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: false, codex: true, agy: false, github: true, folder: false },
    }))
    const engine = new MemoryEngine({ m3Store })

    const items: ActivityItem[] = [
      createActivityItem({
        id: 'a1',
        sourceId: 'codex',
        sourceRef: 'codex:sess_1',
        project: path.join(os.tmpdir(), 'demo-alpha'),
        title: 'Refactored alpha parser',
      }),
      createActivityItem({
        id: 'a2',
        sourceId: 'agy',
        sourceRef: 'agy:sess_2',
        project: path.join(os.tmpdir(), 'secret-beta'),
        title: 'Unconsented AGY project',
      }),
      createActivityItem({
        id: 'a3',
        sourceId: 'dsh',
        sourceRef: 'dsh:sess_3',
        project: path.join(os.tmpdir(), 'unconsented-dsh'),
        title: 'Unconsented DSH project',
      }),
      createActivityItem({
        id: 'a4',
        sourceId: 'github',
        sourceRef: 'gh:acme/widget#12',
        project: 'acme/widget',
        urlOrPath: 'https://github.com/acme/widget/pull/12',
        title: 'Merged widget fix',
      }),
      createActivityItem({
        id: 'a5',
        sourceId: 'unknown-source',
        sourceRef: 'unknown:1',
        project: 'mystery',
        title: 'Should skip unknown',
      }),
    ]

    const result = await engine.syncProjectsFromConsentedActivities(items)
    expect(result).toEqual({ indexed: 2, skippedUnconsented: 3 })

    const projects = await engine.listMemories({ layer: 'project' })
    expect(projects).toHaveLength(2)
    expect(projects.some((p) => p.title.includes('demo-alpha'))).toBe(true)
    expect(projects.some((p) => p.title.includes('acme/widget') || p.aliases?.includes('acme/widget'))).toBe(true)
    expect(projects.some((p) => p.title.includes('secret-beta'))).toBe(false)
    expect(projects.some((p) => p.title.includes('unconsented-dsh'))).toBe(false)
  })
})

describe('M3 MemoryEngine — episodic decay, wiki bridge resilience, matters/commitments', () => {
  it('archives expired episodic memories while leaving user/project/matter/commitment records active', async () => {
    let nowMs = Date.parse('2026-12-01T00:00:00.000Z')
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store, now: () => nowMs })

    const userMem = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:tone',
      title: 'Warm concise tone',
      summary: 'Prefer friendly tone',
      sourceKind: 'user_edit',
      sourceRef: 'ui:tone',
    })
    const projMem = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:gamma',
      projectId: 'gamma',
      title: 'Gamma service',
      summary: 'TypeScript backend',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    const matterMem = await engine.writeMemory({
      layer: 'matter',
      canonicalKey: 'matter:release',
      title: 'Release prep',
      summary: 'Track notes',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t2',
    })
    const commitMem = await engine.writeMemory({
      layer: 'commitment',
      canonicalKey: 'commitment:watch-ci',
      title: 'Watch CI status',
      summary: 'Notify on failures',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t3',
    })

    const epLow = await engine.recordConversationEpisode({
      title: 'Quick lunch chat',
      summary: 'Minor casual note',
      importance: 'low',
      sourceRef: 'cmp_1:ep_low',
    })
    const epNormal = await engine.recordConversationEpisode({
      title: 'Discussed sidebar spacing',
      summary: 'Follow up later',
      importance: 'normal',
      sourceRef: 'cmp_1:ep_norm',
    })
    const epHigh = await engine.recordConversationEpisode({
      title: 'Critical migration plan',
      summary: 'Major architecture thread',
      importance: 'high',
      sourceRef: 'cmp_1:ep_high',
    })

    // Advance 20 days: low (14d) expires, normal (45d) & high (90d) remain active
    nowMs += 20 * 86_400_000
    const archived1 = await engine.pruneExpiredEpisodic()
    expect(archived1).toBe(1)
    expect(m3Store.table('memories').get(epLow.record!.id)?.status).toBe('archived')
    expect(m3Store.table('memories').get(epNormal.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').get(epHigh.record!.id)?.status).toBe('active')

    // Advance another 30 days (total 50d): normal expires, high remains
    nowMs += 30 * 86_400_000
    const archived2 = await engine.pruneExpiredEpisodic()
    expect(archived2).toBe(1)
    expect(m3Store.table('memories').get(epNormal.record!.id)?.status).toBe('archived')
    expect(m3Store.table('memories').get(epHigh.record!.id)?.status).toBe('active')

    // Advance another 45 days (total 95d): high expires, non-episodic remain active
    nowMs += 45 * 86_400_000
    const archived3 = await engine.pruneExpiredEpisodic()
    expect(archived3).toBe(1)
    expect(m3Store.table('memories').get(epHigh.record!.id)?.status).toBe('archived')

    for (const id of [
      userMem.record!.id,
      projMem.record!.id,
      matterMem.record!.id,
      commitMem.record!.id,
    ]) {
      expect(m3Store.table('memories').get(id)?.status).toBe('active')
    }
  })

  it('augments recall with optional wikiBridge and stays resilient when wikiBridge throws', async () => {
    const m3Store = createTestM3Store()
    const wikiOk: WikiBridgeLike = {
      searchConfirmed: vi.fn(async () => [
        {
          docPath: 'lessons/encoding.md',
          title: 'UTF-8 CSV encoding',
          excerpt: 'Always strip BOM before parsing.',
          target: 'lessons',
        },
      ]),
    }

    const engineWithWiki = new MemoryEngine({ m3Store, wikiBridge: wikiOk })
    const res = await engineWithWiki.recall({ text: 'CSV encoding' })
    expect(wikiOk.searchConfirmed).toHaveBeenCalledWith('CSV encoding', 3)
    expect(res.wikiSnippets).toHaveLength(1)
    expect(res.budgeted.kb).toContain('UTF-8 CSV encoding')

    const wikiBroken: WikiBridgeLike = {
      searchConfirmed: vi.fn(async () => {
        throw new Error('Vault offline')
      }),
    }
    const engineBroken = new MemoryEngine({ m3Store, wikiBridge: wikiBroken })
    const fallback = await engineBroken.recall({ text: 'CSV encoding' })
    expect(fallback.wikiSnippets).toEqual([])
    expect(fallback.budgeted.kb).toBe('')
  })

  it('supports matters and commitments upsert, list, and state transitions', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const matter = await engine.upsertMatter({
      title: 'Fix webhook retries',
      summary: 'Retries drop on timeout',
      projectId: 'relay',
      state: 'active',
      nextStep: 'Inspect retry backoff',
    })
    const commitment = await engine.upsertCommitment({
      actor: 'user_asked',
      statement: 'Watch relay logs for timeout errors',
      kind: 'watch_condition',
      projectId: 'relay',
      matterId: matter.id,
      triggerSpec: {
        conditionSummary: 'Timeout appears in relay log',
        keywords: ['timeout'],
      },
      state: 'active',
      actionPolicy: 'verify_readonly_then_notify',
    })

    expect(await engine.listMatters({ projectId: 'relay' })).toHaveLength(1)
    expect(await engine.listCommitments({ matterId: matter.id })).toHaveLength(1)

    const snoozed = await engine.transitionMatterState(matter.id, 'snoozed', {
      snoozeUntil: '2026-12-30T09:00:00.000Z',
    })
    expect(snoozed?.state).toBe('snoozed')
    expect(snoozed?.snoozeUntil).toBe('2026-12-30T09:00:00.000Z')

    const done = await engine.transitionMatterState(matter.id, 'done')
    expect(done?.state).toBe('done')
    expect(done?.snoozeUntil).toBeUndefined()

    const paused = await engine.transitionCommitmentState(commitment.id, 'paused')
    expect(paused?.state).toBe('paused')

    const recalled = await engine.recall({ projectId: 'relay' })
    expect(recalled.matters).toHaveLength(0) // done excluded
    expect(recalled.commitments).toHaveLength(1) // paused still active-ish
  })
})

describe('buildCompanionSystemPrompt & CompanionRuntime live dynamic getter', () => {
  it('strictly enforces per-layer char budgets, excludes inactive records, and keeps M2 prompt intact', async () => {
    const longText = 'X'.repeat(4000)
    const prompt = buildCompanionSystemPrompt({
      userDisplayName: 'Alex',
      language: 'zh',
      timezone: 'Asia/Shanghai',
      userMemories: [
        {
          id: 'u1',
          layer: 'user',
          canonicalKey: 'user:long',
          status: 'active',
          provenance: [],
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          title: 'Active Preference',
          summary: longText,
          content: longText,
        },
        {
          id: 'u2',
          layer: 'user',
          canonicalKey: 'user:old',
          status: 'forgotten',
          tombstone: true,
          provenance: [],
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          title: 'FORGOTTEN_SECRET_PREF',
          summary: 'Must never appear',
          content: 'Must never appear',
        },
      ],
      matters: [
        {
          id: 'm1',
          title: 'Active Matter',
          summary: longText,
          state: 'active',
          linkedTaskCardIds: [],
          linkedCommitmentIds: [],
          linkedSourceRefs: [],
          lastActivityAt: '2026-12-20T00:00:00.000Z',
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
        {
          id: 'm2',
          title: 'DONE_MATTER_SHOULD_HIDE',
          summary: 'Hidden',
          state: 'done',
          linkedTaskCardIds: [],
          linkedCommitmentIds: [],
          linkedSourceRefs: [],
          lastActivityAt: '2026-12-20T00:00:00.000Z',
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      commitments: [
        {
          id: 'c1',
          actor: 'user_asked',
          statement: `Watch job ${longText}`,
          kind: 'watch_condition',
          triggerSpec: { conditionSummary: 'Error appears' },
          state: 'active',
          actionPolicy: 'verify_readonly_then_notify',
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
        {
          id: 'c2',
          actor: 'user_asked',
          statement: 'CANCELLED_COMMITMENT_SHOULD_HIDE',
          kind: 'watch_condition',
          triggerSpec: { conditionSummary: 'Never' },
          state: 'cancelled',
          actionPolicy: 'notify_only',
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      projectMemories: [
        {
          id: 'p1',
          layer: 'project',
          canonicalKey: 'project:big',
          status: 'active',
          provenance: [],
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          title: 'Big Project',
          summary: longText,
          content: longText,
        },
        {
          id: 'p2',
          layer: 'project',
          canonicalKey: 'project:superseded',
          status: 'superseded',
          provenance: [],
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          title: 'SUPERSEDED_PROJECT_HIDE',
          summary: 'Hidden',
          content: 'Hidden',
        },
      ],
      episodicMemories: [
        {
          id: 'e1',
          layer: 'episodic',
          canonicalKey: 'episodic:chat',
          status: 'active',
          provenance: [],
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          title: 'Recent chat',
          summary: longText,
          content: longText,
        },
      ],
      wikiSnippets: [
        {
          docPath: 'knowledge/big.md',
          title: 'Big Doc',
          excerpt: longText,
        },
      ],
    })

    expect(prompt).not.toContain('FORGOTTEN_SECRET_PREF')
    expect(prompt).not.toContain('DONE_MATTER_SHOULD_HIDE')
    expect(prompt).not.toContain('CANCELLED_COMMITMENT_SHOULD_HIDE')
    expect(prompt).not.toContain('SUPERSEDED_PROJECT_HIDE')

    // Explicit instructions NOT to expose jargon or duplicate prose with cards/chips
    expect(prompt).toContain('分段')
    expect(prompt).toContain('Watcher')
    expect(prompt).toContain('五层记忆')
    expect(prompt).toContain('0 Token')
    expect(prompt).toContain('已自动恢复')
    expect(prompt).toMatch(/禁止|不要/)
    expect(prompt).toMatch(/重复/)

    // Extract budgeted sections and verify exact <= bounds
    const userPart = prompt.match(/## 你的偏好[\s\S]*?(?=\n\n## |$)/)?.[0] ?? ''
    const mcPart = prompt.match(/## 正在跟进的事与承诺[\s\S]*?(?=\n\n## |$)/)?.[0] ?? ''
    const pePart = prompt.match(/## 相关项目与最近聊到哪[\s\S]*?(?=\n\n## |$)/)?.[0] ?? ''
    const kbPart = prompt.match(/## 参考知识库[\s\S]*?(?=\n\n## |$)/)?.[0] ?? ''

    expect(userPart.length).toBeGreaterThan(0)
    expect(userPart.length).toBeLessThanOrEqual(M3_DEFAULTS.promptBudgets.userChars)
    expect(mcPart.length).toBeGreaterThan(0)
    expect(mcPart.length).toBeLessThanOrEqual(M3_DEFAULTS.promptBudgets.mattersCommitmentsChars)
    expect(pePart.length).toBeGreaterThan(0)
    expect(pePart.length).toBeLessThanOrEqual(M3_DEFAULTS.promptBudgets.projectEpisodicChars)
    expect(kbPart.length).toBeGreaterThan(0)
    expect(kbPart.length).toBeLessThanOrEqual(M3_DEFAULTS.promptBudgets.kbChars)

    // M2 frozen prompt still intact
    const m2 = buildStewardFrozenPrompt({
      memory: { user: 'u', memory: 'm', habits: 'h' },
      displayName: 'Dafeiyu',
      timezone: 'UTC',
    })
    expect(m2).toContain('Continuous Personal Steward')
  })

  it('CompanionRuntime systemPrompt.section getter dynamically reflects live MemoryEngine mutations on next turn', async () => {
    const m3Store = createTestM3Store()
    const memory = new MemoryEngine({ m3Store, getLanguage: () => 'zh' })
    const { ctx, sections } = createCompanionMockCtx()
    const dshHome = path.join(os.tmpdir(), 'dafeiyu-m3-dyn-prompt')
    const store = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(dshHome))
    const adapter = new DshRuntimeAdapter({
      ctx,
      store,
      isArchivedStewardSession: () => false,
      getHandoffContext: () => ({ segmentSeq: 1, activeCards: [], openAttention: [] }),
    })

    const runtime = new CompanionRuntime({
      m3Store,
      adapter,
      companionCwd: path.join(dshHome, 'dafeiyu', 'companion'),
      sentinel: new Sentinel(),
      getSystemPromptText: () => memory.buildCachedPromptSnapshot(),
      getLiveSystemPromptText: () => memory.getCachedPromptSnapshot(),
    })

    await runtime.ensureActiveSession()
    expect(sections).toHaveLength(1)
    const getter = sections[0]!.text
    expect(typeof getter).toBe('function')

    const initialPrompt = (getter as () => string)()
    expect(initialPrompt).not.toContain('喜欢用中文直接给结论')

    // Mutate memory AFTER setup() completed without rotating session!
    await memory.writeMemory({
      layer: 'user',
      canonicalKey: 'user:direct-zh',
      title: '回复风格',
      summary: '喜欢用中文直接给结论',
      sourceKind: 'user_edit',
      sourceRef: 'ui:1',
    })
    const afterWrite = (getter as () => string)()
    expect(afterWrite).toContain('喜欢用中文直接给结论')

    // Forget memory and verify prompt drops it immediately on next read
    const [rec] = await memory.listMemories({ layer: 'user' })
    await memory.forgetMemory(rec!.id)
    const afterForget = (getter as () => string)()
    expect(afterForget).not.toContain('喜欢用中文直接给结论')
  })
})

describe('HTTP routes /__dafeiyu/companion/{memories,matters,commitments}', () => {
  function setupHttpHost(isOwner = true) {
    const m3Store = createTestM3Store()
    const memory = new MemoryEngine({ m3Store, getLanguage: () => 'zh' })
    const routes: DshWebRoute[] = []
    const webServer = {
      register(route: DshWebRoute) {
        routes.push(route)
        return () => {}
      },
    }

    const service = {
      m3Store,
      memory,
      lease: {
        status: () => ({ isOwner, current: isOwner ? { pid: 100 } : { pid: 200 } }),
      },
    } as unknown as DafeiyuHttpHost

    registerDafeiyuHttpRoutes(webServer as any, service)
    return { routes, m3Store, memory }
  }

  it('supports list, create, correct, forget (tombstone & hard), matters, and commitments with CSRF & lease guards', async () => {
    const { routes } = setupHttpHost(true)

    // CSRF guard blocks mutations without Origin or X-Dafeiyu-CSRF
    const noCsrf = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/memories`, {
      body: { layer: 'user', title: 'Test', summary: 'Blocked' },
    })
    expect(noCsrf.status).toBe(403)

    // Create memory via user_edit
    const created = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/memories`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: {
        layer: 'user',
        canonicalKey: 'user:editor',
        title: 'Editor preference',
        summary: 'Prefers keyboard shortcuts',
      },
    })
    expect(created.status).toBe(201)
    const memId = created.json.record.id as string

    // List memories
    const listed = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/memories?layer=user`)
    expect(listed.status).toBe(200)
    expect(listed.json.memories).toHaveLength(1)

    // Correct memory -> supersede chain
    const patched = await invokeRoute(routes, 'PATCH', `${API_PREFIX}/companion/memories/${memId}`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { summary: 'Prefers Vim keybindings' },
    })
    expect(patched.status).toBe(200)
    expect(patched.json.superseded.status).toBe('superseded')
    expect(patched.json.current.supersedesId).toBe(memId)
    const currentId = patched.json.current.id as string

    // Tombstone forget
    const deleted = await invokeRoute(routes, 'DELETE', `${API_PREFIX}/companion/memories/${currentId}`, {
      headers: { 'x-dafeiyu-csrf': '1' },
    })
    expect(deleted.status).toBe(200)
    expect(deleted.json.forgotten).toBe(true)

    const afterForget = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/memories?layer=user`)
    expect(afterForget.json.memories).toHaveLength(0)

    // Hard delete
    const hardDel = await invokeRoute(
      routes,
      'DELETE',
      `${API_PREFIX}/companion/memories/${memId}?hard=true`,
      { headers: { 'x-dafeiyu-csrf': '1' } },
    )
    expect(hardDel.status).toBe(200)
    expect(hardDel.json.hardDeleted).toBe(true)

    // Deleting missing returns 404
    const missingDel = await invokeRoute(
      routes,
      'DELETE',
      `${API_PREFIX}/companion/memories/nonexistent`,
      { headers: { 'x-dafeiyu-csrf': '1' } },
    )
    expect(missingDel.status).toBe(404)

    // Passive host rejects mutations with 409
    const passive = setupHttpHost(false)
    const blockedCreate = await invokeRoute(passive.routes, 'POST', `${API_PREFIX}/companion/memories`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { layer: 'user', title: 'Test', summary: 'Blocked by lease' },
    })
    expect(blockedCreate.status).toBe(409)

    // Matters & commitments endpoints
    const { routes: mcRoutes, memory: mcMem } = setupHttpHost(true)
    const matter = await mcMem.upsertMatter({
      title: 'Deploy docs',
      summary: 'Wait for review',
      projectId: 'site',
    })
    const commitment = await mcMem.upsertCommitment({
      actor: 'companion_promised',
      statement: 'Check deploy build',
      kind: 'follow_up_reminder',
      projectId: 'site',
      matterId: matter.id,
      triggerSpec: { conditionSummary: 'Build completes' },
    })

    const mList = await invokeRoute(mcRoutes, 'GET', `${API_PREFIX}/companion/matters?projectId=site`)
    expect(mList.status).toBe(200)
    expect(mList.json.matters).toHaveLength(1)

    const mPatch = await invokeRoute(mcRoutes, 'PATCH', `${API_PREFIX}/companion/matters/${matter.id}`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { state: 'snoozed', snoozeUntil: '2026-12-31T00:00:00.000Z', nextStep: 'Re-check CI' },
    })
    expect(mPatch.status).toBe(200)
    expect(mPatch.json.matter.state).toBe('snoozed')
    expect(mPatch.json.matter.nextStep).toBe('Re-check CI')

    const cList = await invokeRoute(mcRoutes, 'GET', `${API_PREFIX}/companion/commitments?projectId=site`)
    expect(cList.status).toBe(200)
    expect(cList.json.commitments).toHaveLength(1)

    const cPatch = await invokeRoute(
      mcRoutes,
      'PATCH',
      `${API_PREFIX}/companion/commitments/${commitment.id}`,
      {
        headers: { 'x-dafeiyu-csrf': '1' },
        body: { state: 'fulfilled' },
      },
    )
    expect(cPatch.status).toBe(200)
    expect(cPatch.json.commitment.state).toBe('fulfilled')
  })
})

describe('Task 4 Fix Round 1 regressions', () => {
  it('never evicts active user or project memories when 60+ fresh episodic records exist', async () => {
    let nowMs = Date.parse('2026-12-01T00:00:00.000Z')
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store, now: () => nowMs })

    const userPref = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:durable-pref',
      title: 'Output Language',
      summary: 'Always respond in crisp Chinese',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_0:t1',
      confidence: 0.5,
      userConfirmed: false,
    })
    const projFact = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:durable-fact',
      projectId: 'core-app',
      title: 'Core App Runtime',
      summary: 'Targets Node 22 and ESM',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_0:t2',
      confidence: 0.5,
      userConfirmed: false,
    })

    // Add 60 newer episodic records after advancing time so they have strictly higher recency score
    for (let i = 1; i <= 60; i += 1) {
      nowMs += 60_000
      await engine.recordConversationEpisode({
        title: `Episode ${i}`,
        summary: `Recent transient chat turn ${i}`,
        importance: 'normal',
        sourceRef: `cmp_ep:t${i}`,
      })
    }

    const recalled = await engine.recall()
    expect(recalled.byLayer.user.some((r) => r.id === userPref.record!.id)).toBe(true)
    expect(recalled.byLayer.project.some((r) => r.id === projFact.record!.id)).toBe(true)
    expect(recalled.memories.some((r) => r.id === userPref.record!.id)).toBe(true)
    expect(recalled.memories.some((r) => r.id === projFact.record!.id)).toBe(true)

    const prompt = await engine.buildCachedPromptSnapshot()
    expect(prompt).toContain('Always respond in crisp Chinese')
    expect(prompt).toContain('Targets Node 22 and ESM')
  })

  it('clears the overridden tombstone so subsequent normal writes merge cleanly', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const original = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:editor-theme',
      title: 'Theme preference',
      summary: 'Dark theme',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    await engine.forgetMemory(original.record!.id)

    // Explicit user_edit overrides the tombstone and recreates the active record (unlocked for merge test)
    const recreated = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:editor-theme',
      title: 'Theme preference',
      summary: 'Light theme',
      sourceKind: 'user_edit',
      sourceRef: 'ui:recreate',
      allowOverrideTombstone: true,
      userLocked: false,
    })
    expect(recreated.action).toBe('created')
    expect(m3Store.table('memories').get(original.record!.id)?.tombstone).toBe(false)
    expect(m3Store.table('memories').get(original.record!.id)?.status).toBe('forgotten')

    // Subsequent normal write/update must merge cleanly rather than returning rejected_tombstone
    const followUp = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:editor-theme',
      title: 'Theme preference',
      summary: 'System-matched theme',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t4',
    })
    expect(followUp.action).toBe('merged')
    expect(followUp.record?.id).toBe(recreated.record!.id)
    expect(followUp.record?.summary).toBe('System-matched theme')
  })

  it('rejects correcting superseded or archived memories in MemoryEngine and returns HTTP 409', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const first = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:cache-layer',
      title: 'Cache layer',
      summary: 'Uses Redis',
      sourceKind: 'user_edit',
      sourceRef: 'ui:1',
    })
    const { superseded, current } = await engine.correctMemory(first.record!.id, {
      summary: 'Uses Memcached',
      sourceRef: 'ui:2',
    })
    expect(superseded.status).toBe('superseded')

    await expect(
      engine.correctMemory(superseded.id, { summary: 'Duplicate branch' }),
    ).rejects.toThrow(/superseded/i)

    // Still only one active record
    expect(await engine.listMemories({ layer: 'project' })).toHaveLength(1)
    expect((await engine.listMemories({ layer: 'project' }))[0]?.id).toBe(current.id)

    // Create and expire an episodic record -> archived
    let nowMs = Date.parse('2026-12-01T00:00:00.000Z')
    const epEngine = new MemoryEngine({ m3Store, now: () => nowMs })
    const ep = await epEngine.recordConversationEpisode({
      title: 'Old note',
      summary: 'Will expire',
      importance: 'low',
      sourceRef: 'cmp_ep:old',
    })
    nowMs += 20 * 86_400_000
    await epEngine.pruneExpiredEpisodic()
    expect(m3Store.table('memories').get(ep.record!.id)?.status).toBe('archived')

    await expect(
      epEngine.correctMemory(ep.record!.id, { summary: 'Revive archived' }),
    ).rejects.toThrow(/archived/i)

    // HTTP PATCH on superseded & archived records returns 409
    const routes: DshWebRoute[] = []
    registerDafeiyuHttpRoutes(
      {
        register(route: DshWebRoute) {
          routes.push(route)
          return () => {}
        },
      } as any,
      {
        m3Store,
        memory: epEngine,
        lease: { status: () => ({ isOwner: true, current: { pid: 100 } }) },
      } as unknown as DafeiyuHttpHost,
    )

    const patchSuperseded = await invokeRoute(
      routes,
      'PATCH',
      `${API_PREFIX}/companion/memories/${superseded.id}`,
      { headers: { 'x-dafeiyu-csrf': '1' }, body: { summary: 'Nope' } },
    )
    expect(patchSuperseded.status).toBe(409)

    const patchArchived = await invokeRoute(
      routes,
      'PATCH',
      `${API_PREFIX}/companion/memories/${ep.record!.id}`,
      { headers: { 'x-dafeiyu-csrf': '1' }, body: { summary: 'Nope' } },
    )
    expect(patchArchived.status).toBe(409)
  })

  it('applies dynamic custom redaction patterns from settings getter across writes and updates', async () => {
    const m3Store = createTestM3Store()
    let customPatterns: string[] = ['INTERNAL-[0-9]{6}']
    const engine = new MemoryEngine({
      m3Store,
      getCustomRedactionPatterns: () => customPatterns,
    })

    const mem1 = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:secret-id-1',
      title: 'Ref INTERNAL-123456',
      summary: 'Contains INTERNAL-654321 code',
      content: 'Body INTERNAL-000111',
      sourceKind: 'user_edit',
      sourceRef: 'ui:1',
    })
    expect(mem1.record?.title).toBe('Ref [REDACTED]')
    expect(mem1.record?.summary).toBe('Contains [REDACTED] code')
    expect(mem1.record?.content).toBe('Body [REDACTED]')

    // Simulate settings.redactionPatterns update dynamically after construction
    customPatterns = ['CORP_TOK_[A-Z0-9]{8}']
    const matter = await engine.upsertMatter({
      title: 'Rotate CORP_TOK_ABCD1234',
      summary: 'Found CORP_TOK_EFGH5678 in log',
    })
    expect(matter.title).toBe('Rotate [REDACTED]')
    expect(matter.summary).toBe('Found [REDACTED] in log')

    const commitment = await engine.upsertCommitment({
      actor: 'user_asked',
      statement: 'Watch for CORP_TOK_WXYZ9999 leaks',
      kind: 'watch_condition',
      triggerSpec: { conditionSummary: 'Pattern CORP_TOK_LMNO1122 matched' },
    })
    expect(commitment.statement).toBe('Watch for [REDACTED] leaks')
    expect(commitment.triggerSpec.conditionSummary).toBe('Pattern [REDACTED] matched')
  })
})

describe('M3.5 Task 5 — memory governance invariants and replyStyle prompts', () => {
  it('ingestActivities cleans agy transcript.jsonl activities, strips Assistant: prefix, never creates project:transcript-jsonl or user memories, and preserves redacted excerpt in content', async () => {
    const m3Store = createTestM3Store()
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: true, codex: true, agy: true, github: true, folder: false },
    }))
    const engine = new MemoryEngine({
      m3Store,
      getAllowlistRoots: () => ['C:\\Users\\demo\\dshplugin'],
    })

    const res = await engine.ingestActivities([
      createActivityItem({
        id: 'agy-1',
        sourceId: 'agy',
        sourceRef: 'agy:conv-99',
        title: 'transcript.jsonl',
        project: 'transcript.jsonl',
        urlOrPath: 'C:\\Users\\demo\\.gemini\\antigravity\\brain\\conv-99\\transcript.jsonl',
        summary: 'Assistant: I think the user prefers formal replies after inspecting C:\\Users\\demo\\dshplugin\\src\\index.ts with sk-secret1234567890abcd',
        rawExcerpt: 'Assistant: I think the user prefers formal replies after inspecting C:\\Users\\demo\\dshplugin\\src\\index.ts with sk-secret1234567890abcd',
      }),
    ])

    expect(res.indexed).toBe(1)
    expect(res.skippedUnconsented).toBe(0)

    const all = m3Store.table('memories').list()
    expect(all.some((r) => r.canonicalKey === 'project:transcript-jsonl')).toBe(false)
    expect(all.some((r) => r.projectId === 'transcript-jsonl')).toBe(false)
    expect(all.some((r) => r.layer === 'user')).toBe(false)

    const rec = all[0]!
    expect(['project', 'episodic']).toContain(rec.layer)
    expect(rec.distillTier).toBe('rule_v1')
    expect(rec.speakerAttribution).toBe('assistant_inference')
    expect(rec.summary).not.toContain('Assistant:')
    expect(rec.summary).not.toContain('C:\\Users\\demo')
    expect(rec.summary).not.toContain('sk-secret1234567890abcd')
    expect(rec.content).toContain('[REDACTED]')
    expect(rec.content).not.toContain('sk-secret1234567890abcd')
  })

  it('rejects writing assistant_inference into the user layer', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const res = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:style-guess',
      title: '语气偏好猜测',
      summary: '可能喜欢非常正式的汇报腔',
      speakerAttribution: 'assistant_inference',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t3',
    })

    expect(res).toEqual({ action: 'rejected_attribution', record: null })
    expect(m3Store.table('memories').list()).toHaveLength(0)
  })

  it('enforces userLocked across UI user_edit, automatic writes, verified NL supersede chains, and ambiguous clarification', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const created = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '平时叫我老板',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    expect(created.record?.userLocked).toBeUndefined()

    const { current: lockedNick } = await engine.correctMemory(created.record!.id, {
      summary: '平时叫我少爷',
      sourceKind: 'user_edit',
      sourceRef: 'ui:edit_1',
    })
    expect(lockedNick.userLocked).toBe(true)
    expect(lockedNick.provenance[0]?.userConfirmed).toBe(true)

    // Automatic external write with same canonicalKey is blocked without altering title/summary
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, codex: true },
    }))
    const autoAttempt = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: 'Overwritten Title',
      summary: 'Call me Dude',
      sourceKind: 'codex_session',
      sourceRef: 'codex:sess_1',
    })
    expect(autoAttempt.action).toBe('skipped_user_locked')
    expect(m3Store.table('memories').get(lockedNick.id)?.title).toBe('称呼偏好')
    expect(m3Store.table('memories').get(lockedNick.id)?.summary).toBe('平时叫我少爷')

    // System turn companion_chat write is silently skipped
    const sysAttempt = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '平时叫我阿飞',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_sys:1',
      turnOrigin: 'system',
      latestUserUtterance: '以后改叫我阿飞',
    })
    expect(sysAttempt.action).toBe('skipped_user_locked')
    expect(m3Store.table('memories').get(lockedNick.id)?.summary).toBe('平时叫我少爷')

    // User turn without explicit edit intent asks for clarification
    const implicitAttempt = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '平时叫我阿飞',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t2',
      turnOrigin: 'user',
      latestUserUtterance: '今天好累啊',
    })
    expect(implicitAttempt.action).toBe('needs_clarification')
    expect(implicitAttempt.record).toBeNull()
    expect(implicitAttempt.lockedCandidates?.map((c) => c.id)).toEqual([lockedNick.id])

    // Verified explicit natural-language user edit supersedes and preserves userLocked: true
    const verifiedEdit = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '以后叫我小鲸',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t3',
      turnOrigin: 'user',
      latestUserUtterance: '以后改叫我小鲸，别叫少爷了',
    })
    expect(verifiedEdit.action).toBe('superseded')
    expect(verifiedEdit.record?.status).toBe('active')
    expect(verifiedEdit.record?.supersedesId).toBe(lockedNick.id)
    expect(verifiedEdit.record?.userLocked).toBe(true)
    expect(verifiedEdit.record?.summary).toBe('以后叫我小鲸')
    expect(m3Store.table('memories').get(lockedNick.id)?.status).toBe('superseded')

    // Ambiguous match across two locked nickname records returns needs_clarification
    const workNick = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname-work',
      category: 'nickname',
      title: '工作称呼',
      summary: '开会时叫我张总',
      sourceKind: 'user_edit',
      sourceRef: 'ui:work_nick',
    })
    expect(workNick.record?.userLocked).toBe(true)

    const ambiguousAttempt = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname-work',
      category: 'nickname',
      title: '工作称呼',
      summary: '叫我小张',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t4',
      turnOrigin: 'user',
      latestUserUtterance: '以后改叫我小张',
    })
    expect(ambiguousAttempt.action).toBe('needs_clarification')
    expect(ambiguousAttempt.record).toBeNull()
    expect(ambiguousAttempt.lockedCandidates?.map((c) => c.id)).toEqual(
      expect.arrayContaining([verifiedEdit.record!.id, workNick.record!.id]),
    )
  })

  it('blocks tombstone resurrection by canonicalKey, normalized title, and content hash; allows only verified user override', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const created = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:dark-theme',
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      content: 'Dark palette for late-night coding sessions',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    await engine.forgetMemory(created.record!.id)

    const tomb = m3Store.table('memories').get(created.record!.id)!
    expect(tomb.tombstone).toBe(true)
    expect(tomb.tombstoneNormalizedTitle).toBe('深色主题偏好')
    expect(tomb.tombstoneContentHashes?.length).toBeGreaterThanOrEqual(2)

    // 1) Match by canonicalKey
    const byKey = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:dark-theme',
      title: 'Completely new title',
      summary: 'Completely new summary',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t1',
    })
    expect(byKey.action).toBe('rejected_tombstone')

    // 2) Match by normalized title even with different canonicalKey and summary
    const byTitle = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:ui-palette-new',
      title: '  深色主题偏好  ',
      summary: 'Different summary text',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t2',
    })
    expect(byTitle.action).toBe('rejected_tombstone')

    // 3) Match by content hash even with different canonicalKey and title
    const byHash = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:other-key',
      title: 'Another label',
      summary: '  界面默认使用深色模式 ',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t3',
    })
    expect(byHash.action).toBe('rejected_tombstone')

    // allowOverrideTombstone without verified NL utterance is still rejected
    const unverifiedOverride = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:dark-theme',
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t4',
      turnOrigin: 'user',
      allowOverrideTombstone: true,
      latestUserUtterance: '今天天气不错',
    })
    expect(unverifiedOverride.action).toBe('rejected_tombstone')

    // Verified NL override on system turn is still rejected
    const systemOverride = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:dark-theme',
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t5',
      turnOrigin: 'system',
      allowOverrideTombstone: true,
      latestUserUtterance: '请重新记住我喜欢深色主题偏好',
    })
    expect(systemOverride.action).toBe('rejected_tombstone')

    // Verified NL override on user turn succeeds
    const allowedOverride = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:dark-theme',
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_2:t6',
      turnOrigin: 'user',
      allowOverrideTombstone: true,
      latestUserUtterance: '请重新记住我喜欢深色主题偏好',
    })
    expect(allowedOverride.action).toBe('created')
    expect(allowedOverride.record?.status).toBe('active')
  })

  it('invalidates cached prompt snapshot immediately when meta.replyStyle changes and injects preset tone, customNote, hygiene, and clarification rules', async () => {
    const m3Store = createTestM3Store()
    let language: 'zh' | 'en' = 'zh'
    const engine = new MemoryEngine({ m3Store, getLanguage: () => language })

    const warmPrompt = engine.getCachedPromptSnapshot()
    expect(warmPrompt).toContain('温暖简洁')
    expect(warmPrompt).toContain('transcript.jsonl')
    expect(warmPrompt).toContain('needs_clarification')

    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      replyStyle: { preset: 'direct_calm', customNote: '先给三点\n不要表情包' },
    }))
    const directPrompt = engine.getCachedPromptSnapshot()
    expect(directPrompt).not.toBe(warmPrompt)
    expect(directPrompt).toContain('沉稳直接')
    expect(directPrompt).toContain('先给三点 不要表情包')
    expect(directPrompt).not.toContain('温暖简洁')

    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      replyStyle: { preset: 'lively_companion', customNote: '结尾加一句打气' },
    }))
    const livelyPrompt = engine.getCachedPromptSnapshot()
    expect(livelyPrompt).toContain('活泼陪伴')
    expect(livelyPrompt).toContain('结尾加一句打气')
    expect(livelyPrompt).not.toContain('沉稳直接')

    language = 'en'
    const enPrompt = engine.getCachedPromptSnapshot()
    expect(enPrompt).toContain('Lively companion')
    expect(enPrompt).toContain('结尾加一句打气')
    expect(enPrompt).toContain('needs_clarification')
    expect(enPrompt).toContain('transcript.jsonl')
  })
})

describe('M3.5 Task 5 Fix Round 1 regressions', () => {
  it('blocks cross-layer contradictsMemoryId from bypassing rejected_attribution or tombstones', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const activeUser = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:tone',
      title: '语气偏好',
      summary: '简洁直接',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })

    // Cross-layer contradictsMemoryId with assistant_inference must fail closed
    const crossLayer = await engine.writeMemory({
      layer: 'episodic',
      canonicalKey: 'episodic:sneaky',
      title: 'Guessed tone',
      summary: 'Be overly formal',
      speakerAttribution: 'assistant_inference',
      contradictsMemoryId: activeUser.record!.id,
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t2',
    })
    expect(crossLayer.action).toBe('rejected_attribution')
    expect(crossLayer.record).toBeNull()
    expect(m3Store.table('memories').get(activeUser.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').list()).toHaveLength(1)

    // Same-layer contradictsMemoryId must still honor tombstones on target.canonicalKey
    await engine.forgetMemory(activeUser.record!.id)
    const activeSameKey = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:tone',
      title: 'Temp tone',
      summary: 'Recreated temp',
      sourceKind: 'user_edit',
      sourceRef: 'ui:temp',
      allowOverrideTombstone: true,
      userLocked: false,
    })
    // Seed a separate forgotten tombstone sharing target.canonicalKey (simulating legacy/imported tombstone)
    await m3Store.table('memories').put('mem_tomb_tone', {
      id: 'mem_tomb_tone',
      layer: 'user',
      canonicalKey: 'user:tone',
      status: 'forgotten',
      tombstone: true,
      provenance: [],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      title: 'Legacy tone',
      summary: 'Legacy tone summary',
      content: 'Legacy tone summary',
    })

    const blockedContradict = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:brand-new-key',
      title: 'Brand new title',
      summary: 'Brand new summary',
      contradictsMemoryId: activeSameKey.record!.id,
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t3',
    })
    expect(blockedContradict.action).toBe('rejected_tombstone')
    expect(blockedContradict.record).toBeNull()
    expect(m3Store.table('memories').get(activeSameKey.record!.id)?.status).toBe('active')
  })

  it('prevents consented folder ingestion from bypassing userLocked or auto-locking new records', async () => {
    const m3Store = createTestM3Store()
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: false, codex: false, agy: false, github: false, folder: true },
    }))
    const engine = new MemoryEngine({
      m3Store,
      getAllowlistRoots: () => ['C:\\Users\\demo\\alpha-app'],
    })

    const lockedProj = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:alpha-app',
      projectId: 'alpha-app',
      title: 'Alpha App',
      summary: 'User-curated summary',
      sourceKind: 'user_edit',
      sourceRef: 'ui:lock_alpha',
    })
    expect(lockedProj.record?.userLocked).toBe(true)

    const res = await engine.ingestActivities([
      createActivityItem({
        id: 'folder-1',
        sourceId: 'folder',
        sourceRef: 'folder:alpha-app:1',
        project: 'C:\\Users\\demo\\alpha-app',
        title: 'Alpha App',
        summary: 'Automated folder scan overwrite attempt',
      }),
      createActivityItem({
        id: 'folder-2',
        sourceId: 'folder',
        sourceRef: 'folder:beta-app:1',
        project: 'C:\\Users\\demo\\beta-app',
        title: 'Beta App',
        summary: 'Observed folder activity in beta app',
      }),
    ])

    expect(res.skippedLocked).toBe(1)
    expect(res.indexed).toBe(1)

    const afterAlpha = m3Store.table('memories').get(lockedProj.record!.id)!
    expect(afterAlpha.title).toBe('Alpha App')
    expect(afterAlpha.summary).toBe('User-curated summary')
    expect(afterAlpha.userLocked).toBe(true)

    const beta = (await engine.listMemories({ layer: 'project' })).find(
      (r) => r.projectId === 'beta-app',
    )
    expect(beta).toBeDefined()
    expect(beta?.userLocked).not.toBe(true)
    expect(beta?.provenance[0]?.userConfirmed).toBe(false)
  })

  it('does not leak unrelated locked memories in lockedCandidates on no_explicit_edit_intent', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const lockedNick = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '平时叫我少爷',
      sourceKind: 'user_edit',
      sourceRef: 'ui:nick',
    })
    const lockedLang = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:language',
      category: 'language',
      title: '语言偏好',
      summary: '默认用中文回复',
      sourceKind: 'user_edit',
      sourceRef: 'ui:lang',
    })
    const lockedTheme = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:theme',
      category: 'theme',
      title: '主题偏好',
      summary: '深色模式',
      sourceKind: 'user_edit',
      sourceRef: 'ui:theme',
    })

    const writeAttempt = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:nickname',
      category: 'nickname',
      title: '称呼偏好',
      summary: '平时叫我小鲸',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
      turnOrigin: 'user',
      latestUserUtterance: '今天有点累',
    })
    expect(writeAttempt.action).toBe('needs_clarification')
    expect(writeAttempt.lockedCandidates?.map((c) => c.id)).toEqual([lockedNick.record!.id])
    expect(writeAttempt.lockedCandidates?.some((c) => c.id === lockedLang.record!.id)).toBe(false)
    expect(writeAttempt.lockedCandidates?.some((c) => c.id === lockedTheme.record!.id)).toBe(false)

    // Same scoping rule applies to correctMemory
    let caught: any
    try {
      await engine.correctMemory(lockedNick.record!.id, {
        summary: '平时叫我小鲸',
        sourceKind: 'companion_chat',
        sourceRef: 'cmp_1:t2',
        turnOrigin: 'user',
        latestUserUtterance: '今天有点累',
      })
    } catch (err) {
      caught = err
    }
    expect(caught?.action).toBe('needs_clarification')
    expect(caught?.lockedCandidates?.map((c: any) => c.id)).toEqual([lockedNick.record!.id])
    expect(caught?.lockedCandidates?.some((c: any) => c.id === lockedLang.record!.id)).toBe(false)
    expect(caught?.lockedCandidates?.some((c: any) => c.id === lockedTheme.record!.id)).toBe(false)
  })

  it('blocks non-user_edit correctMemory from resurrecting tombstoned content onto another active record', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const forgottenRec = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:forgotten-secret',
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      content: 'Dark palette for late-night coding sessions',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t1',
    })
    await engine.forgetMemory(forgottenRec.record!.id)

    const otherActive = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:other-pref',
      title: '常规偏好',
      summary: '保持简短回复',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t2',
    })

    // Non-user_edit correctMemory trying to overwrite active record with tombstoned summary must fail
    await expect(
      engine.correctMemory(otherActive.record!.id, {
        title: '常规偏好',
        summary: '界面默认使用深色模式',
        sourceKind: 'companion_chat',
        sourceRef: 'cmp_1:t3',
        turnOrigin: 'user',
        latestUserUtterance: '帮我看下代码',
      }),
    ).rejects.toThrow(/tombston/i)

    expect(m3Store.table('memories').get(otherActive.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').get(otherActive.record!.id)?.summary).toBe('保持简短回复')
    expect(await engine.listMemories({ layer: 'user' })).toHaveLength(1)

    // Verified NL override with allowOverrideTombstone succeeds
    const overridden = await engine.correctMemory(otherActive.record!.id, {
      title: '深色主题偏好',
      summary: '界面默认使用深色模式',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp_1:t4',
      turnOrigin: 'user',
      allowOverrideTombstone: true,
      latestUserUtterance: '请重新记住我喜欢深色主题偏好',
    })
    expect(overridden.superseded.status).toBe('superseded')
    expect(overridden.current.status).toBe('active')
    expect(overridden.current.summary).toBe('界面默认使用深色模式')
  })

  it('immediately excludes unlocked unconfirmed external-session memories from recall and prompt snapshot when sourceConsent is revoked, keeps locked/user/confirmed memories, and restores on re-consent', async () => {
    const m3Store = createTestM3Store()
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: false, codex: true, agy: false, github: false, folder: false },
    }))
    const engine = new MemoryEngine({
      m3Store,
      getLanguage: () => 'zh',
      getTimezone: () => 'Asia/Shanghai',
    })

    const codexUnconfirmed = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:codex-secret-proj',
      title: 'Codex 未确认项目',
      summary: 'CODEX_UNCONFIRMED_TOKEN 来自 Codex 会话的项目记忆',
      sourceKind: 'codex_session',
      sourceRef: 'codex:sess_1',
      userConfirmed: false,
      userLocked: false,
    })
    expect(codexUnconfirmed.action).toBe('created')

    const codexLocked = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:codex-locked-proj',
      title: 'Codex 已锁定项目',
      summary: 'CODEX_LOCKED_TOKEN 用户手动锁定的记录',
      sourceKind: 'codex_session',
      sourceRef: 'codex:sess_2',
      userConfirmed: false,
      userLocked: true,
    })
    expect(codexLocked.action).toBe('created')

    const chatMemory = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:chat-pref',
      title: '对话偏好',
      summary: 'CHAT_MEMORY_TOKEN 用户直接聊过的偏好',
      sourceKind: 'companion_chat',
      sourceRef: 'cmp:t1',
    })
    expect(chatMemory.action).toBe('created')

    const userEditMemory = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:edit-pref',
      title: '手动编辑偏好',
      summary: 'USER_EDIT_TOKEN 用户手动写入的偏好',
      sourceKind: 'user_edit',
      sourceRef: 'ui:edit1',
    })
    expect(userEditMemory.action).toBe('created')

    // Initially all 4 appear in recall & prompt snapshot
    const initialRecall = await engine.recall({ text: 'CODEX CHAT USER_EDIT' })
    const initialIds = initialRecall.memories.map((m) => m.id)
    expect(initialIds).toContain(codexUnconfirmed.record!.id)
    expect(initialIds).toContain(codexLocked.record!.id)
    expect(initialIds).toContain(chatMemory.record!.id)
    expect(initialIds).toContain(userEditMemory.record!.id)
    expect(engine.getCachedPromptSnapshot()).toContain('CODEX_UNCONFIRMED_TOKEN')

    // Revoke sourceConsent.codex -> unconfirmed codex_session immediately excluded from recall & prompt snapshot
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, codex: false },
    }))
    const revokedRecall = await engine.recall({ text: 'CODEX CHAT USER_EDIT' })
    const revokedIds = revokedRecall.memories.map((m) => m.id)
    expect(revokedIds).not.toContain(codexUnconfirmed.record!.id)
    expect(revokedIds).toContain(codexLocked.record!.id)
    expect(revokedIds).toContain(chatMemory.record!.id)
    expect(revokedIds).toContain(userEditMemory.record!.id)

    const revokedPrompt = engine.getCachedPromptSnapshot()
    expect(revokedPrompt).not.toContain('CODEX_UNCONFIRMED_TOKEN')
    expect(revokedPrompt).toContain('CODEX_LOCKED_TOKEN')
    expect(revokedPrompt).toContain('CHAT_MEMORY_TOKEN')
    expect(revokedPrompt).toContain('USER_EDIT_TOKEN')

    // Still visible in listMemories for manual audit & forget/edit control
    const listed = await engine.listMemories({ layer: 'project' })
    expect(listed.map((m) => m.id)).toContain(codexUnconfirmed.record!.id)

    // Re-enabling sourceConsent.codex immediately restores recall & prompt injection
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, codex: true },
    }))
    const restoredRecall = await engine.recall({ text: 'CODEX CHAT USER_EDIT' })
    expect(restoredRecall.memories.map((m) => m.id)).toContain(codexUnconfirmed.record!.id)
    expect(await engine.buildCachedPromptSnapshot()).toContain('CODEX_UNCONFIRMED_TOKEN')
  })

  it('covers agy_session, dsh_session, userConfirmed: true, and mixed provenance under sourceConsent revocation', async () => {
    const m3Store = createTestM3Store()
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: true, codex: true, agy: true, github: false, folder: false },
    }))
    const engine = new MemoryEngine({
      m3Store,
      getLanguage: () => 'zh',
      getTimezone: () => 'Asia/Shanghai',
    })

    const agyUnconfirmed = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:agy-unconfirmed',
      title: 'AGY 未确认项目',
      summary: 'AGY_ONLY_TOKEN 来自 AGY 会话',
      sourceKind: 'agy_session',
      sourceRef: 'agy:conv_1',
      userConfirmed: false,
      userLocked: false,
    })
    const dshUnconfirmed = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:dsh-unconfirmed',
      title: 'DSH 未确认项目',
      summary: 'DSH_ONLY_TOKEN 来自 DSH 会话',
      sourceKind: 'dsh_session',
      sourceRef: 'dsh:sess_1',
      userConfirmed: false,
      userLocked: false,
    })
    const agyConfirmed = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:agy-confirmed',
      title: 'AGY 用户确认项目',
      summary: 'AGY_CONFIRMED_TOKEN 用户显式确认过',
      sourceKind: 'agy_session',
      sourceRef: 'agy:conv_2',
      userConfirmed: true,
      userLocked: false,
    })
    const mixedRec = await engine.writeMemory({
      layer: 'project',
      canonicalKey: 'project:mixed-provenance',
      title: '混合来源项目',
      summary: 'MIXED_PROV_TOKEN 同时来自 Codex 和对话',
      sourceKind: 'codex_session',
      sourceRef: 'codex:sess_mix',
      userConfirmed: false,
      userLocked: false,
    })
    // Append companion_chat provenance to mixedRec
    await m3Store.table('memories').put(mixedRec.record!.id, {
      ...mixedRec.record!,
      provenance: [
        ...mixedRec.record!.provenance,
        {
          sourceKind: 'companion_chat',
          sourceRef: 'cmp:mix',
          observedAt: '2026-12-26T00:00:00.000Z',
          confidence: 0.9,
          userConfirmed: false,
        },
      ],
    })

    // Revoke agy, dsh, and codex simultaneously
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: false, codex: false, agy: false, github: false, folder: false },
    }))

    const recall = await engine.recall({ text: 'AGY DSH MIXED_PROV' })
    const ids = recall.memories.map((m) => m.id)
    expect(ids).not.toContain(agyUnconfirmed.record!.id)
    expect(ids).not.toContain(dshUnconfirmed.record!.id)
    expect(ids).toContain(agyConfirmed.record!.id)
    expect(ids).toContain(mixedRec.record!.id)

    const prompt = engine.getCachedPromptSnapshot()
    expect(prompt).not.toContain('AGY_ONLY_TOKEN')
    expect(prompt).not.toContain('DSH_ONLY_TOKEN')
    expect(prompt).toContain('AGY_CONFIRMED_TOKEN')
    expect(prompt).toContain('MIXED_PROV_TOKEN')
  })

  it('does not fuzzy-Jaccard-merge distinct user_edit memories and blocks ambiguous NL edits across similar locked records', async () => {
    const m3Store = createTestM3Store()
    const engine = new MemoryEngine({ m3Store })

    const backend = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:r6_review_backend',
      title: '后端代码审查偏好',
      summary: '审查后端代码时优先检查 SQL 注入与事务边界。',
      sourceKind: 'user_edit',
      sourceRef: 'companion-ui',
    })
    const frontend = await engine.writeMemory({
      layer: 'user',
      canonicalKey: 'user:r6_review_frontend',
      title: '前端代码审查偏好',
      summary: '审查前端代码时优先检查无障碍属性与键盘导航。',
      sourceKind: 'user_edit',
      sourceRef: 'companion-ui',
    })

    // Both must be created as distinct active locked records (NOT Jaccard-merged onto backend!)
    expect(backend.action).toBe('created')
    expect(frontend.action).toBe('created')
    expect(backend.record?.id).not.toBe(frontend.record?.id)
    expect(m3Store.table('memories').get(backend.record!.id)?.summary).toContain('SQL 注入')
    expect(m3Store.table('memories').get(frontend.record!.id)?.summary).toContain('无障碍属性')

    // Ambiguous NL edit via correctMemory must reject with needs_clarification & both locked candidates
    const vagueUtterance = '把刚才那条代码审查偏好改一下，改成只关注性能问题。'
    await expect(
      engine.correctMemory(frontend.record!.id, {
        summary: '审查前端代码时只关注性能问题。',
        sourceKind: 'companion_chat',
        sourceRef: 'companion:cmp_1',
        turnOrigin: 'user',
        latestUserUtterance: vagueUtterance,
      }),
    ).rejects.toMatchObject({
      action: 'needs_clarification',
      lockedCandidates: expect.arrayContaining([
        expect.objectContaining({ id: backend.record!.id }),
        expect.objectContaining({ id: frontend.record!.id }),
      ]),
    })

    // Ambiguous NL edit via shadow writeMemory (shortened title '代码审查偏好') must ALSO ask clarification
    const shadowWrite = await engine.writeMemory({
      layer: 'user',
      title: '代码审查偏好',
      summary: '审查代码时只关注性能问题。',
      sourceKind: 'companion_chat',
      sourceRef: 'companion:cmp_1',
      turnOrigin: 'user',
      latestUserUtterance: vagueUtterance,
    })
    expect(shadowWrite.action).toBe('needs_clarification')
    expect(shadowWrite.record).toBeNull()
    expect(shadowWrite.lockedCandidates?.map((c) => c.id)).toEqual(
      expect.arrayContaining([backend.record!.id, frontend.record!.id]),
    )

    // Both locked records remain completely untouched
    expect(m3Store.table('memories').get(backend.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').get(backend.record!.id)?.summary).toContain('SQL 注入')
    expect(m3Store.table('memories').get(frontend.record!.id)?.status).toBe('active')
    expect(m3Store.table('memories').get(frontend.record!.id)?.summary).toContain('无障碍属性')

    // Unrelated new user preference during an explicit edit turn must STILL be allowed to create
    const unrelated = await engine.writeMemory({
      layer: 'user',
      title: '发版窗口偏好',
      summary: '每周五上午发版。',
      sourceKind: 'companion_chat',
      sourceRef: 'companion:cmp_1',
      turnOrigin: 'user',
      latestUserUtterance: '以后发版时间改成每周五上午。',
    })
    expect(unrelated.action).toBe('created')
  })
})
