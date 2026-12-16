import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityPool } from '../src/host/activity-pool.js'
import { BudgetTracker } from '../src/host/budget.js'
import { CredentialHelper } from '../src/host/credentials.js'
import { RecapConflictError, RecapManager } from '../src/host/recaps.js'
import { createExtensionRegistry } from '../src/host/registry.js'
import { SinkDispatcher } from '../src/host/sinks/dispatcher.js'
import { createPanelSink, type CreateAttentionInput } from '../src/host/sinks/panel.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import { BUILTIN_TEMPLATES, SEEDED_WATCHER_IDS } from '../src/host/templates.js'
import { WatcherStore } from '../src/host/watcher-store.js'
import {
  WatcherAlreadyRunningError,
  WatcherRunner,
  type StructuredLlmRunner,
} from '../src/host/watchers.js'
import { createId } from '../src/shared/ids.js'
import {
  createDefaultSettings,
  type ActivityItem,
  type AttentionItem,
  type ModelRef,
  type SinkAdapter,
  type SinkEvent,
  type SourceAdapter,
  type TaskCard,
  type TaskRunUsage,
  type WatcherInstance,
} from '../src/shared/schemas.js'

const cleanups: Array<() => Promise<void>> = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

function makeUsage(tokens = 150): TaskRunUsage {
  return {
    inputTokens: 100,
    cachedTokens: 0,
    outputTokens: 50,
    billableEquivalentTokens: tokens,
  }
}

function makeActivity(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    id: createId('act', 1765886400000),
    sourceId: 'git',
    sourceRef: 'git:repo:commit1',
    timestamp: '2026-12-16T10:00:00.000Z',
    title: 'Commit fix',
    summary: 'Fixed scheduler edge case',
    ...overrides,
  }
}

async function createTestHarness(opts: {
  nowMs?: number
  settings?: Partial<ReturnType<typeof createDefaultSettings>>
  structuredLlm?: StructuredLlmRunner
  sourceItems?: ActivityItem[]
  extraSink?: SinkAdapter
} = {}) {
  const root = await makeTempDir('dafeiyu-watchers-')
  const dshHome = path.join(root, 'dsh-home')
  const paths = new DafeiyuPaths(dshHome)
  await paths.ensureLayout()
  const store = new DafeiyuStore(createInMemoryDomain(), paths)

  const nowRef = { value: opts.nowMs ?? Date.parse('2026-12-16T12:00:00.000Z') }
  const now = () => nowRef.value

  await store.updateSettings({
    timezone: 'UTC',
    language: 'en',
    enabledSources: { git: true },
    quietHours: { start: '23:00', end: '08:00' },
    ...opts.settings,
  })

  const pool = new ActivityPool(store)
  const sourceRegistry = createExtensionRegistry<SourceAdapter>('source')
  const sinkRegistry = createExtensionRegistry<SinkAdapter>('sink')

  const sourceItemsRef = { value: opts.sourceItems ?? [] }
  sourceRegistry.register({
    id: 'git',
    label: 'Git',
    async collect() {
      return { items: sourceItemsRef.value, nextCursor: { done: true } }
    },
  })

  const wakeCalls: Array<{ text: string; wake: boolean }> = []
  const createdAttentions: AttentionItem[] = []
  const createAttention = async (input: CreateAttentionInput): Promise<AttentionItem> => {
    const item: AttentionItem = {
      id: createId('att', now()),
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      relatedId: input.relatedId,
      payload: input.payload,
      status: 'open',
      expiresAt: input.expiresAt,
      createdAt: new Date(now()).toISOString(),
    }
    await store.table('attention_items').put(item.id, item)
    createdAttentions.push(item)
    return item
  }

  sinkRegistry.register(
    createPanelSink({
      store,
      getSettings: () => store.getSettings(),
      wakeSteward: async (text, wakeOpts) => {
        wakeCalls.push({ text, wake: wakeOpts.wake })
      },
      createAttention,
      now,
    }),
  )

  const deliveredSinkEvents: SinkEvent[] = []
  if (opts.extraSink) {
    sinkRegistry.register(opts.extraSink)
  } else {
    sinkRegistry.register({
      id: 'webhook',
      label: 'Webhook',
      async deliver(event) {
        deliveredSinkEvents.push(event)
      },
    })
  }

  const credentials = new CredentialHelper(() => undefined)
  const sinkDispatcher = new SinkDispatcher({ store, registry: sinkRegistry, credentials, now })
  const budget = new BudgetTracker({ store, now })
  const watcherStore = new WatcherStore(store, { now })
  const recaps = new RecapManager({ store, pool, now })

  const createdCards: TaskCard[] = []
  const tasks = {
    async createCard(input: {
      title: string
      description?: string
      priority?: TaskCard['priority']
      engine?: TaskCard['engine']
      cwd?: string
      origin: TaskCard['origin']
      sourceRef?: string
      isCandidate: boolean
      tags?: string[]
    }) {
      if (input.isCandidate && input.sourceRef) {
        if (store.table('dismissed_refs').get(input.sourceRef)) {
          return { card: null, deduplicated: true }
        }
        const active = store
          .table('task_cards')
          .list()
          .find(
            (c) =>
              c.sourceRef === input.sourceRef &&
              c.status !== 'done' &&
              c.status !== 'failed' &&
              c.status !== 'cancelled',
          )
        if (active) {
          return { card: active, deduplicated: true }
        }
      }
      const nowIso = new Date(now()).toISOString()
      const card: TaskCard = {
        id: createId('tc', now()),
        title: input.title,
        description: input.description ?? '',
        status: input.isCandidate ? 'candidate' : 'todo',
        priority: input.priority ?? 'normal',
        engine: input.engine ?? 'dsh',
        cwd: input.cwd,
        origin: input.origin,
        sourceRef: input.sourceRef,
        isCandidate: input.isCandidate,
        followUpCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        tags: input.tags ? [...input.tags] : [],
      }
      await store.table('task_cards').put(card.id, card)
      createdCards.push(card)
      return { card, deduplicated: false }
    },
    createAttention,
  }

  const defaultLlm: StructuredLlmRunner = async () => ({
    text: JSON.stringify({
      status: 'digest',
      headline: 'All good',
      markdown: '# Daily Recap\n- Did work',
    }),
    usage: makeUsage(),
  })

  const runner = new WatcherRunner({
    store,
    watcherStore,
    pool,
    sourceRegistry,
    budget,
    recaps,
    sinkDispatcher,
    tasks,
    structuredLlm: opts.structuredLlm ?? defaultLlm,
    now,
  })

  return {
    root,
    dshHome,
    paths,
    store,
    pool,
    sourceRegistry,
    sinkRegistry,
    sinkDispatcher,
    budget,
    watcherStore,
    recaps,
    tasks,
    runner,
    nowRef,
    sourceItemsRef,
    wakeCalls,
    createdAttentions,
    deliveredSinkEvents,
    createdCards,
  }
}

describe('BUILTIN_TEMPLATES & WatcherStore', () => {
  it('exposes all 4 built-in templates without personal paths or info', () => {
    const ids = BUILTIN_TEMPLATES.map((t) => t.id)
    expect(ids).toEqual(['daily-recap', 'dot-companion', 'repo-watcher', 'blank-watcher'])
    for (const tpl of BUILTIN_TEMPLATES) {
      expect(tpl.defaultPrompt.length).toBeGreaterThan(20)
      expect(tpl.defaultPrompt).not.toMatch(/\/Users\/|C:\\Users\\|@gmail\.com/i)
    }
  })

  it('seedDefaults creates daily-recap and dot-companion in observe mode idempotently without overwriting edits', async () => {
    const h = await createTestHarness()
    await h.watcherStore.seedDefaults('UTC')

    const daily = h.watcherStore.get(SEEDED_WATCHER_IDS.dailyRecap)
    const dot = h.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)
    expect(daily?.mode).toBe('observe')
    expect(daily?.outputPolicy.writeDailyRecap).toBe(true)
    expect(daily?.nextRunAt).toBeTruthy()
    expect(dot?.mode).toBe('observe')
    expect(dot?.triggers).toEqual(['schedule', 'agent_idle', 'file_burst'])
    expect(dot?.cooldownMinutes).toBe(20)

    await h.watcherStore.update(SEEDED_WATCHER_IDS.dailyRecap, {
      mode: 'auto',
      prompt: 'Custom daily recap prompt',
    })

    // Re-seeding and reloading must preserve user edits
    await h.watcherStore.seedDefaults('America/New_York')
    const reloaded = await h.watcherStore.loadAll()
    const dailyAfter = reloaded.find((w) => w.id === SEEDED_WATCHER_IDS.dailyRecap)
    expect(dailyAfter?.mode).toBe('auto')
    expect(await h.watcherStore.readPrompt(SEEDED_WATCHER_IDS.dailyRecap)).toBe('Custom daily recap prompt')
  })

  it('syncFromSettings updates daily-recap cron and dot-companion interval/triggers/cooldown and recomputes nextRunAt', async () => {
    const h = await createTestHarness({
      nowMs: Date.parse('2026-12-16T10:00:00.000Z'),
    })
    await h.watcherStore.seedDefaults('UTC')

    const beforeDailyNext = h.watcherStore.get(SEEDED_WATCHER_IDS.dailyRecap)?.nextRunAt
    const beforeDotNext = h.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)?.nextRunAt

    const updatedSettings = await h.store.updateSettings({
      timezone: 'Asia/Tokyo',
      dailyRecapTime: '21:30',
      proactive: {
        enabled: true,
        intervalMinutes: 45,
        cooldownMinutes: 15,
        wakeOnAgentIdle: false,
        wakeOnFileBurst: true,
      },
    })

    await h.watcherStore.syncFromSettings(updatedSettings)

    const daily = h.watcherStore.get(SEEDED_WATCHER_IDS.dailyRecap)!
    expect(daily.schedule.kind).toBe('cron')
    expect(daily.schedule.expression).toBe('30 21 * * *')
    expect(daily.schedule.timezone).toBe('Asia/Tokyo')
    expect(daily.nextRunAt).not.toBe(beforeDailyNext)

    const dot = h.watcherStore.get(SEEDED_WATCHER_IDS.dotCompanion)!
    expect(dot.schedule.kind).toBe('interval')
    expect(dot.schedule.expression).toBe('45m')
    expect(dot.schedule.timezone).toBe('Asia/Tokyo')
    expect(dot.cooldownMinutes).toBe(15)
    expect(dot.triggers).toEqual(['schedule', 'file_burst'])
    expect(dot.nextRunAt).not.toBe(beforeDotNext)
  })
})

describe('WatcherRunner', () => {
  it('enforces 2-slot isolated pool concurrency and queues the 3rd watcher until a slot frees', async () => {
    let active = 0
    let maxConcurrent = 0
    const started: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async ({ prompt }) => {
        active += 1
        maxConcurrent = Math.max(maxConcurrent, active)
        const match = /Watcher ID:\s*(\S+)/.exec(prompt)
        const id = match?.[1] ?? 'unknown'
        started.push(id)
        if (id === 'w1') {
          await firstGate
        } else {
          await new Promise((r) => setTimeout(r, 15))
        }
        active -= 1
        return {
          text: JSON.stringify({ status: 'digest', headline: `ok-${id}` }),
          usage: makeUsage(50),
        }
      },
    })

    for (const id of ['w1', 'w2', 'w3']) {
      await h.watcherStore.create({
        id,
        templateId: 'blank-watcher',
        mode: 'observe',
        sources: [{ sourceId: 'git' }],
      })
    }

    const p1 = h.runner.run('w1', { trigger: { kind: 'schedule' } })
    const p2 = h.runner.run('w2', { trigger: { kind: 'schedule' } })
    const p3 = h.runner.run('w3', { trigger: { kind: 'schedule' } })

    await new Promise((r) => setTimeout(r, 30))
    // w2 finished, so w3 should now be able to run while w1 is still holding 1 slot, maxConcurrent <= 2
    expect(maxConcurrent).toBeLessThanOrEqual(2)

    releaseFirst()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect([r1.status, r2.status, r3.status]).toEqual(['observed', 'observed', 'observed'])
    expect(maxConcurrent).toBe(2)
    expect(started).toHaveLength(3)
  })

  it('short-circuits with 0 LLM calls when zero new items are present', async () => {
    const llmSpy = vi.fn<StructuredLlmRunner>()
    const h = await createTestHarness({
      sourceItems: [],
      structuredLlm: llmSpy,
    })

    await h.watcherStore.create({
      id: 'w-empty',
      templateId: 'blank-watcher',
      mode: 'auto',
    })

    const env = await h.runner.run('w-empty', { trigger: { kind: 'schedule' } })
    expect(env.status).toBe('noop')
    expect(llmSpy).not.toHaveBeenCalled()
    expect(h.watcherStore.get('w-empty')?.lastStatus).toBe('noop')
  })

  it('retries once with schema-repair prompt on invalid JSON (supporting fenced JSON)', async () => {
    let calls = 0
    const prompts: string[] = []
    const llm: StructuredLlmRunner = async ({ prompt, fallbacks }) => {
      expect(fallbacks).toEqual([])
      calls += 1
      prompts.push(prompt)
      if (calls === 1) {
        return { text: 'not valid json at all', usage: makeUsage(40) }
      }
      return {
        text: '```json\n{"status":"digest","headline":"Repaired summary"}\n```',
        usage: makeUsage(60),
      }
    }

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: llm,
    })
    await h.watcherStore.create({
      id: 'w-repair',
      templateId: 'blank-watcher',
      mode: 'observe',
    })

    const env = await h.runner.run('w-repair', { trigger: { kind: 'schedule' } })
    expect(calls).toBe(2)
    expect(prompts[1]).toMatch(/invalid|schema|json/i)
    expect(env.status).toBe('observed')
    expect(env.summary).toBe('Repaired summary')
    expect(env.usage?.billableEquivalentTokens).toBe(100)
  })

  it('recovers from 429 using fallback model chain while always passing fallbacks: [] per call', async () => {
    const primary: ModelRef = { provider: 'openai', model: 'gpt-primary' }
    const fallback1: ModelRef = { provider: 'anthropic', model: 'claude-fallback' }
    const attemptedModels: Array<ModelRef | undefined> = []

    const llm: StructuredLlmRunner = async ({ model, fallbacks }) => {
      expect(fallbacks).toEqual([])
      attemptedModels.push(model)
      if (model?.model === 'gpt-primary') {
        const err = new Error('HTTP 429 rate limit exceeded') as Error & { status: number }
        err.status = 429
        throw err
      }
      return {
        text: JSON.stringify({ status: 'digest', headline: 'Recovered via fallback' }),
        usage: makeUsage(80),
        modelUsed: model,
      }
    }

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      settings: {
        models: { primary, fallbacks: [primary, fallback1] },
      },
      structuredLlm: llm,
    })
    await h.watcherStore.create({
      id: 'w-fallback',
      templateId: 'blank-watcher',
      mode: 'observe',
    })

    const env = await h.runner.run('w-fallback', { trigger: { kind: 'schedule' } })
    expect(attemptedModels).toEqual([primary, fallback1])
    expect(env.status).toBe('observed')
    expect(env.summary).toBe('Recovered via fallback')
  })

  it('circuit breaker demotes auto -> observe after 3 consecutive failures or 1 auth/quota error', async () => {
    // Case A: 3 consecutive 500 failures
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => {
        const err = new Error('HTTP 502 bad gateway') as Error & { status: number }
        err.status = 502
        throw err
      },
    })
    await h.watcherStore.create({
      id: 'w-flaky',
      templateId: 'blank-watcher',
      mode: 'auto',
      sources: [{ sourceId: 'git' }],
    })

    const r1 = await h.runner.run('w-flaky', { trigger: { kind: 'schedule' } })
    expect(r1.status).toBe('error')
    expect(h.watcherStore.get('w-flaky')?.mode).toBe('auto')
    expect(h.watcherStore.get('w-flaky')?.consecutiveFailures).toBe(1)

    await h.runner.run('w-flaky', { trigger: { kind: 'schedule' } })
    expect(h.watcherStore.get('w-flaky')?.mode).toBe('auto')
    expect(h.watcherStore.get('w-flaky')?.consecutiveFailures).toBe(2)

    await h.runner.run('w-flaky', { trigger: { kind: 'schedule' } })
    expect(h.watcherStore.get('w-flaky')?.mode).toBe('observe')
    expect(h.watcherStore.get('w-flaky')?.consecutiveFailures).toBe(3)
    expect(h.createdAttentions.some((a) => a.kind === 'watcher_demoted' && a.relatedId === 'w-flaky')).toBe(true)

    // Case B: 1 auth error immediately demotes auto -> observe without calling fallback
    const authAttempts: Array<ModelRef | undefined> = []
    const h2 = await createTestHarness({
      sourceItems: [makeActivity()],
      settings: {
        models: {
          primary: { provider: 'openai', model: 'p1' },
          fallbacks: [{ provider: 'anthropic', model: 'f1' }],
        },
      },
      structuredLlm: async ({ model }) => {
        authAttempts.push(model)
        const err = new Error('401 invalid_api_key') as Error & { status: number }
        err.status = 401
        throw err
      },
    })
    await h2.watcherStore.create({
      id: 'w-auth',
      templateId: 'blank-watcher',
      mode: 'auto',
      sources: [{ sourceId: 'git' }],
    })
    const authRes = await h2.runner.run('w-auth', { trigger: { kind: 'schedule' } })
    expect(authRes.status).toBe('error')
    expect(authAttempts).toHaveLength(1)
    expect(h2.watcherStore.get('w-auth')?.mode).toBe('observe')
    expect(h2.createdAttentions.some((a) => a.kind === 'watcher_demoted' && a.relatedId === 'w-auth')).toBe(true)
  })

  it('observe mode and manual run on off watcher populate wouldDo with zero sink/card side effects and preserve off mode', async () => {
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => ({
        text: JSON.stringify({
          status: 'actionable',
          headline: 'Found follow-up',
          candidateCards: [
            {
              title: 'Follow up PR',
              description: 'Review diff',
              sourceRef: 'git:repo:pr1',
              priority: 'high',
            },
          ],
        }),
        usage: makeUsage(90),
      }),
    })

    await h.store.table('sink_connections').put('conn_wh', {
      id: 'conn_wh',
      sinkId: 'webhook',
      label: 'Team Hook',
      config: { url: 'https://example.com/hook' },
      enabled: true,
    })

    await h.watcherStore.create({
      id: 'w-off',
      templateId: 'blank-watcher',
      mode: 'off',
      outputPolicy: { notifyOn: 'actionable', createCandidateCards: true },
      sinkBindings: [{ connectionId: 'conn_wh', events: ['watcher.output'] }],
    })

    // Automatic trigger while off -> noop with 0 LLM calls
    const autoOff = await h.runner.run('w-off', { trigger: { kind: 'schedule' } })
    expect(autoOff.status).toBe('noop')

    // Manual trigger while off -> runs in observe mode without mutating persisted mode
    const manualOff = await h.runner.run('w-off', { trigger: { kind: 'manual' } })
    expect(manualOff.status).toBe('observed')
    expect(manualOff.wouldDo?.some((line) => line.includes('Follow up PR'))).toBe(true)
    expect(manualOff.wouldDo?.some((line) => line.includes('Team Hook'))).toBe(true)
    expect(h.watcherStore.get('w-off')?.mode).toBe('off')
    expect(h.watcherStore.get('w-off')?.lastStatus).toBe('observed')
    expect(h.deliveredSinkEvents).toHaveLength(0)
    expect(h.wakeCalls).toHaveLength(0)
    expect(h.createdCards).toHaveLength(0)
    expect(h.createdAttentions).toHaveLength(0)
  })

  it('auto mode dispatches SinkEvent and deduplicates candidateCards against dismissed_refs and active TaskCards', async () => {
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => ({
        text: JSON.stringify({
          status: 'actionable',
          headline: 'Three findings',
          candidateCards: [
            { title: 'Dismissed one', description: 'skip', sourceRef: 'ref:dismissed' },
            { title: 'Active one', description: 'skip', sourceRef: 'ref:active' },
            { title: 'Brand new one', description: 'create', sourceRef: 'ref:new', priority: 'high', tags: ['ci'] },
          ],
        }),
        usage: makeUsage(110),
      }),
    })

    await h.store.table('dismissed_refs').put('ref:dismissed', {
      sourceRef: 'ref:dismissed',
      dismissedAt: '2026-12-16T00:00:00.000Z',
    })
    await h.store.table('task_cards').put('tc_existing', {
      id: 'tc_existing',
      title: 'Already active',
      description: 'Active card',
      status: 'todo',
      priority: 'normal',
      engine: 'dsh',
      origin: 'watcher',
      sourceRef: 'ref:active',
      isCandidate: false,
      followUpCount: 0,
      createdAt: '2026-12-16T01:00:00.000Z',
      updatedAt: '2026-12-16T01:00:00.000Z',
      tags: [],
    })

    await h.store.table('sink_connections').put('conn_wh', {
      id: 'conn_wh',
      sinkId: 'webhook',
      label: 'Team Hook',
      config: { url: 'https://example.com/hook' },
      enabled: true,
    })

    await h.watcherStore.create({
      id: 'w-auto',
      templateId: 'blank-watcher',
      mode: 'auto',
      outputPolicy: { notifyOn: 'actionable', createCandidateCards: true },
      sinkBindings: [{ connectionId: 'conn_wh', events: ['watcher.output'] }],
    })

    const env = await h.runner.run('w-auto', { trigger: { kind: 'schedule' } })
    expect(env.status).toBe('ok')
    expect(h.createdCards).toHaveLength(1)
    expect(h.createdCards[0]?.title).toBe('Brand new one')
    expect(h.createdCards[0]?.status).toBe('candidate')
    expect(h.createdCards[0]?.isCandidate).toBe(true)
    expect(h.createdCards[0]?.origin).toBe('watcher')
    expect(h.deliveredSinkEvents).toHaveLength(1)
    expect(h.deliveredSinkEvents[0]?.kind).toBe('watcher.output')
    expect(h.deliveredSinkEvents[0]?.metadata).toMatchObject({
      status: 'actionable',
      runId: env.runId,
      watcherMode: 'auto',
    })
    expect(h.wakeCalls).toHaveLength(1)
  })

  it('abortAll() cancels in-flight watcher LLM call and discards late completion without persisting recap or dispatching sinks', async () => {
    let resolveLate!: (val: { text: string; usage: TaskRunUsage }) => void
    const latePromise = new Promise<{ text: string; usage: TaskRunUsage }>((resolve) => {
      resolveLate = resolve
    })

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => latePromise,
    })

    await h.store.table('sink_connections').put('conn_wh', {
      id: 'conn_wh',
      sinkId: 'webhook',
      label: 'Team Hook',
      config: { url: 'https://example.com/hook' },
      enabled: true,
    })

    await h.watcherStore.create({
      id: 'w-abort',
      templateId: 'daily-recap',
      mode: 'auto',
      sources: [{ sourceId: 'git' }],
      outputPolicy: { notifyOn: 'always', createCandidateCards: true, writeDailyRecap: true },
      sinkBindings: [{ connectionId: 'conn_wh', events: ['watcher.output', 'recap.written'] }],
    })

    const runPromise = h.runner.run('w-abort', { trigger: { kind: 'schedule' } })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.runner.isRunning('w-abort')).toBe(true)

    h.runner.abortAll()
    await expect(runPromise).rejects.toThrow(/abort/i)

    // Even if the underlying LLM resolves afterwards, nothing is persisted or dispatched
    resolveLate({
      text: JSON.stringify({
        status: 'actionable',
        headline: 'Late output',
        markdown: '# Late Recap',
        candidateCards: [{ title: 'Late card', description: 'Should not exist' }],
      }),
      usage: makeUsage(200),
    })
    await new Promise((r) => setTimeout(r, 30))

    expect(h.runner.isRunning('w-abort')).toBe(false)
    expect(h.recaps.list()).toHaveLength(0)
    expect(h.deliveredSinkEvents).toHaveLength(0)
    expect(h.createdCards).toHaveLength(0)
    expect(h.watcherStore.get('w-abort')?.lastRunAt).toBeUndefined()
  })

  it('skips automatic runs with budget_tripped when cap reached while allowing manual runs', async () => {
    const llmSpy = vi.fn<StructuredLlmRunner>(async () => ({
      text: JSON.stringify({ status: 'digest', headline: 'Manual ok' }),
      usage: makeUsage(25),
    }))
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      settings: { watcherDailyTokenCap: 100, autonomousDailyTokenCap: 100 },
      structuredLlm: llmSpy,
    })

    await h.watcherStore.create({
      id: 'w-budget',
      templateId: 'blank-watcher',
      mode: 'auto',
      budget: { maxWallMsPerRun: 60_000, maxDailyTokens: 100 },
    })

    await h.budget.recordAutonomous({ tokens: 100, watcherId: 'w-budget' })

    const autoRes = await h.runner.run('w-budget', { trigger: { kind: 'schedule' } })
    expect(autoRes.status).toBe('budget_tripped')
    expect(llmSpy).not.toHaveBeenCalled()
    expect(h.watcherStore.get('w-budget')?.lastStatus).toBe('budget_tripped')

    const manualRes = await h.runner.run('w-budget', { trigger: { kind: 'manual' } })
    expect(manualRes.status).toBe('ok')
    expect(llmSpy).toHaveBeenCalledTimes(1)
  })

  it('commits all-enabled pool watermark only on success and preserves items on failure', async () => {
    let failMode = true
    const h = await createTestHarness({
      sourceItems: [makeActivity({ sourceRef: 'git:1' })],
      structuredLlm: async () => {
        if (failMode) {
          throw new Error('quota_exceeded')
        }
        return {
          text: JSON.stringify({ status: 'digest', headline: 'Processed items' }),
          usage: makeUsage(40),
        }
      },
    })

    await h.watcherStore.create({
      id: 'w-pool',
      templateId: 'blank-watcher',
      mode: 'auto',
      sources: 'all-enabled',
    })

    const failed = await h.runner.run('w-pool', { trigger: { kind: 'schedule' } })
    expect(failed.status).toBe('error')
    expect(h.watcherStore.get('w-pool')?.mode).toBe('observe')

    failMode = false
    const succeeded = await h.runner.run('w-pool', { trigger: { kind: 'manual' } })
    expect(succeeded.status).toBe('observed')

    const nextEmpty = await h.runner.run('w-pool', { trigger: { kind: 'manual' } })
    expect(nextEmpty.status).toBe('noop')

    const runs = await h.watcherStore.listRuns('w-pool', 10)
    expect(runs).toHaveLength(3)
    expect(await h.watcherStore.delete('w-pool')).toBe(true)
    expect(h.watcherStore.get('w-pool')).toBeUndefined()
  })

  it('rejects overlapping concurrent runs for the same watcher with WatcherAlreadyRunningError', async () => {
    let releaseLlm!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseLlm = resolve
    })

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => {
        await gate
        return {
          text: JSON.stringify({ status: 'digest', headline: 'done' }),
          usage: makeUsage(20),
        }
      },
    })

    await h.watcherStore.create({
      id: 'w-dup',
      templateId: 'blank-watcher',
      mode: 'observe',
    })

    const firstRun = h.runner.run('w-dup', { trigger: { kind: 'schedule' } })
    await expect(
      h.runner.run('w-dup', { trigger: { kind: 'manual' } }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WatcherAlreadyRunningError &&
        err.code === 'watcher_already_running' &&
        err.watcherId === 'w-dup',
    )

    releaseLlm()
    const env = await firstRun
    expect(env.status).toBe('observed')
    expect(h.runner.isRunning('w-dup')).toBe(false)
  })

  it('direct slot handoff never exceeds 2-slot concurrency under microtask interleaving', async () => {
    let active = 0
    let maxConcurrent = 0
    const resolvers = new Map<string, () => void>()

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async ({ prompt }) => {
        active += 1
        maxConcurrent = Math.max(maxConcurrent, active)
        const id = /Watcher ID:\s*(\S+)/.exec(prompt)?.[1] ?? 'unknown'
        await new Promise<void>((resolve) => {
          resolvers.set(id, resolve)
        })
        active -= 1
        return {
          text: JSON.stringify({ status: 'digest', headline: id }),
          usage: makeUsage(10),
        }
      },
    })

    for (const id of ['s1', 's2', 's3', 's4']) {
      await h.watcherStore.create({
        id,
        templateId: 'blank-watcher',
        mode: 'observe',
        sources: [{ sourceId: 'git' }],
      })
    }

    const p1 = h.runner.run('s1', { trigger: { kind: 'schedule' } })
    const p2 = h.runner.run('s2', { trigger: { kind: 'schedule' } })
    const p3 = h.runner.run('s3', { trigger: { kind: 'schedule' } })

    await new Promise((r) => setTimeout(r, 20))
    expect(active).toBe(2)

    // Resolve s2 and immediately enqueue s4 in the same turn before s3's continuation runs
    resolvers.get('s2')!()
    const p4 = h.runner.run('s4', { trigger: { kind: 'schedule' } })

    await new Promise((r) => setTimeout(r, 20))
    expect(maxConcurrent).toBe(2)

    resolvers.get('s1')!()
    await new Promise((r) => setTimeout(r, 20))
    resolvers.get('s3')?.()
    await new Promise((r) => setTimeout(r, 20))
    resolvers.get('s4')?.()

    const results = await Promise.all([p1, p2, p3, p4])
    expect(results.map((r) => r.status)).toEqual(['observed', 'observed', 'observed', 'observed'])
    expect(maxConcurrent).toBe(2)
  })

  it('abortAll() with an uncooperative LLM promise releases slot and allows fresh re-acquired run', async () => {
    let callNum = 0
    let rejectUncooperative!: (err: Error) => void

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => {
        callNum += 1
        if (callNum === 1) {
          return new Promise((_, reject) => {
            rejectUncooperative = reject
          })
        }
        return {
          text: JSON.stringify({ status: 'digest', headline: 'Fresh run after re-acquire' }),
          usage: makeUsage(30),
        }
      },
    })

    await h.watcherStore.create({
      id: 'w-reacquire',
      templateId: 'blank-watcher',
      mode: 'observe',
      sources: [{ sourceId: 'git' }],
    })

    const abortedRun = h.runner.run('w-reacquire', { trigger: { kind: 'schedule' } })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.runner.isRunning('w-reacquire')).toBe(true)

    h.runner.abortAll()
    await expect(abortedRun).rejects.toThrow(/abort/i)
    expect(h.runner.isRunning('w-reacquire')).toBe(false)

    // Late rejection from uncooperative LLM must not cause unhandledRejection or affect fresh run
    rejectUncooperative(new Error('late failure after abort'))

    const freshRun = await h.runner.run('w-reacquire', { trigger: { kind: 'manual' } })
    expect(freshRun.status).toBe('observed')
    expect(freshRun.summary).toBe('Fresh run after re-acquire')
  })

  it('uses fresh watcher state after queuing and rejects if deleted while queued', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async ({ prompt }) => {
        const id = /Watcher ID:\s*(\S+)/.exec(prompt)?.[1] ?? ''
        if (id === 'q1') {
          await firstGate
        }
        return {
          text: JSON.stringify({ status: 'actionable', headline: `ran-${id}` }),
          usage: makeUsage(25),
        }
      },
    })

    for (const id of ['q1', 'q2', 'q3', 'q4']) {
      await h.watcherStore.create({
        id,
        templateId: 'blank-watcher',
        mode: 'observe',
        sources: [{ sourceId: 'git' }],
      })
    }

    const p1 = h.runner.run('q1', { trigger: { kind: 'schedule' } })
    const p2 = h.runner.run('q2', { trigger: { kind: 'schedule' } })
    const p3 = h.runner.run('q3', { trigger: { kind: 'schedule' } })
    const p4 = h.runner.run('q4', { trigger: { kind: 'schedule' } })
    const p4Assertion = expect(p4).rejects.toThrow(/not found/i)

    // Mutate q3 to auto and delete q4 while both are queued
    await h.watcherStore.update('q3', { mode: 'auto' })
    await h.watcherStore.delete('q4')

    releaseFirst()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1.status).toBe('observed')
    expect(r2.status).toBe('observed')
    expect(r3.status).toBe('ok')
    await p4Assertion
  })

  it('delivers and commits only the first 80 unconsumed items when >80 exist in ActivityPool', async () => {
    const items: ActivityItem[] = Array.from({ length: 95 }, (_, idx) =>
      makeActivity({
        id: `act_${String(idx).padStart(3, '0')}`,
        sourceRef: `git:commit:${idx}`,
        title: `Commit ${idx}`,
        timestamp: `2026-12-16T10:${String(Math.floor(idx / 60)).padStart(2, '0')}:${String(idx % 60).padStart(2, '0')}.000Z`,
      }),
    )

    const seenBatches: number[] = []
    const h = await createTestHarness({
      sourceItems: items,
      structuredLlm: async ({ prompt }) => {
        const match = /Activity Items \((\d+) total, showing (\d+)\)/.exec(prompt)
        seenBatches.push(Number(match?.[1] ?? 0))
        return {
          text: JSON.stringify({ status: 'digest', headline: 'batch processed' }),
          usage: makeUsage(40),
        }
      },
    })

    await h.watcherStore.create({
      id: 'w-batch80',
      templateId: 'blank-watcher',
      mode: 'observe',
      sources: 'all-enabled',
    })

    const r1 = await h.runner.run('w-batch80', { trigger: { kind: 'schedule' } })
    expect(r1.status).toBe('observed')

    // Second run with no new source items still receives remaining 15 unconsumed items from pool
    h.sourceItemsRef.value = []
    const r2 = await h.runner.run('w-batch80', { trigger: { kind: 'schedule' } })
    expect(r2.status).toBe('observed')

    // Third run sees 0 remaining items
    const r3 = await h.runner.run('w-batch80', { trigger: { kind: 'schedule' } })
    expect(r3.status).toBe('noop')

    expect(seenBatches).toEqual([80, 15])
  })

  it('does not dispatch watcher.output or update lastNotifiedAt on digest under notifyOn: actionable', async () => {
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => ({
        text: JSON.stringify({ status: 'digest', headline: 'Quiet digest' }),
        usage: makeUsage(30),
      }),
    })

    await h.store.table('sink_connections').put('conn_wh', {
      id: 'conn_wh',
      sinkId: 'webhook',
      label: 'Team Hook',
      config: { url: 'https://example.com/hook' },
      enabled: true,
    })

    await h.watcherStore.create({
      id: 'w-digest',
      templateId: 'blank-watcher',
      mode: 'auto',
      outputPolicy: { notifyOn: 'actionable', createCandidateCards: false },
      sinkBindings: [{ connectionId: 'conn_wh', events: ['watcher.output'] }],
    })

    const env = await h.runner.run('w-digest', { trigger: { kind: 'schedule' } })
    expect(env.status).toBe('ok')
    expect(h.deliveredSinkEvents).toHaveLength(0)
    expect(h.wakeCalls).toHaveLength(0)
    expect(h.watcherStore.get('w-digest')?.lastNotifiedAt).toBeUndefined()
  })

  it('writeRun racing delete(id) does not recreate the deleted watcher directory', async () => {
    const h = await createTestHarness()
    await h.watcherStore.create({
      id: 'w-race-del',
      templateId: 'blank-watcher',
      mode: 'observe',
    })

    const delPromise = h.watcherStore.delete('w-race-del')
    const writePromise = h.watcherStore.writeRun('w-race-del', '2026-12-16', {
      runId: 'wrun_race',
      watcherId: 'w-race-del',
      status: 'observed',
      summary: 'Should not recreate dir',
      trigger: { kind: 'manual' },
      createdAt: '2026-12-16T12:00:00.000Z',
    })

    await Promise.all([delPromise, writePromise])
    await expect(fs.access(h.paths.watcherDir('w-race-del'))).rejects.toThrow()
  })
})

describe('RecapManager & user-edit conflict protection', () => {
  it('saveEdit writes unified diff to recaps/.diffs/, sets userEdited: true, and records feedback_events(recap_edit)', async () => {
    const h = await createTestHarness()
    await h.recaps.writeGenerated({
      date: '2026-12-16',
      markdown: '# Recap\n- Item A\n- Item B\n',
      watcherId: 'daily-recap',
      mode: 'auto',
      sourcesUsed: ['git'],
      itemCounts: { git: 2 },
      automatic: false,
    })

    const { recap, diffPath } = await h.recaps.saveEdit(
      '2026-12-16',
      '# Recap\n- Item A (edited)\n- Item B\n- Item C\n',
    )

    expect(recap.userEdited).toBe(true)
    expect(recap.editedAt).toBeTruthy()
    expect(recap.lastDiffRef).toBe(diffPath)
    expect(diffPath.startsWith(h.paths.recapsDiffsDir)).toBe(true)

    const diffText = await fs.readFile(diffPath, 'utf8')
    expect(diffText).toContain('@@')
    expect(diffText).toContain('-- Item A')
    expect(diffText).toContain('+- Item A (edited)')
    expect(diffText).toContain('+- Item C')

    const feedbacks = h.store.table('feedback_events').list()
    expect(feedbacks).toHaveLength(1)
    expect(feedbacks[0]?.kind).toBe('recap_edit')
    expect(feedbacks[0]?.refId).toBe('2026-12-16')
    expect(feedbacks[0]?.detail).toBe(diffPath)
  })

  it('manual writeGenerated throws RecapConflictError without confirmOverwrite, and writes snapshot on confirmOverwrite: true', async () => {
    const h = await createTestHarness()
    await h.recaps.writeGenerated({
      date: '2026-12-16',
      markdown: '# Original\n',
      sourcesUsed: ['git'],
      itemCounts: { git: 1 },
      automatic: false,
    })
    await h.recaps.saveEdit('2026-12-16', '# User Edited Content\n')

    await expect(
      h.recaps.writeGenerated({
        date: '2026-12-16',
        markdown: '# Overwrite Attempt\n',
        sourcesUsed: ['git'],
        itemCounts: { git: 1 },
        automatic: false,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof RecapConflictError && err.code === 'recap_user_edited')

    expect((await h.recaps.read('2026-12-16')).markdown).toBe('# User Edited Content\n')

    const overwritten = await h.recaps.writeGenerated({
      date: '2026-12-16',
      markdown: '# Confirmed Regenerated\n',
      sourcesUsed: ['git'],
      itemCounts: { git: 2 },
      automatic: false,
      confirmOverwrite: true,
    })
    expect(overwritten.skippedConflict).toBe(false)
    expect(overwritten.recap.userEdited).toBe(false)
    expect((await h.recaps.read('2026-12-16')).markdown).toBe('# Confirmed Regenerated\n')

    const snapshots = await fs.readdir(h.paths.recapsSnapshotsDir)
    expect(snapshots).toHaveLength(1)
    const snapContent = await fs.readFile(path.join(h.paths.recapsSnapshotsDir, snapshots[0]!), 'utf8')
    expect(snapContent).toBe('# User Edited Content\n')
  })

  it('automatic daily-recap run skips overwrite on user-edited recap, preserves file, and creates AttentionItem(recap_conflict)', async () => {
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => ({
        text: JSON.stringify({
          status: 'digest',
          headline: 'Auto recap',
          markdown: '# Auto Generated Recap\n',
        }),
        usage: makeUsage(75),
      }),
    })

    await h.recaps.saveEdit('2026-12-16', '# My Hand-Crafted Recap\n')
    await h.watcherStore.seedDefaults('UTC')
    await h.watcherStore.update(SEEDED_WATCHER_IDS.dailyRecap, {
      mode: 'auto',
      sinkBindings: [],
    })

    const env = await h.runner.run(SEEDED_WATCHER_IDS.dailyRecap, { trigger: { kind: 'schedule' } })
    expect(env.status).toBe('ok')
    expect(env.wouldDo?.some((s) => s.toLowerCase().includes('user-edited'))).toBe(true)
    expect((await h.recaps.read('2026-12-16')).markdown).toBe('# My Hand-Crafted Recap\n')
    expect(
      h.createdAttentions.some((a) => a.kind === 'recap_conflict' && a.relatedId === '2026-12-16'),
    ).toBe(true)
  })

  it('read(oldDate) with no activity/oldDate.jsonl returns canRegenerate: false and runner throws activity_expired', async () => {
    const h = await createTestHarness()
    const readRes = await h.recaps.read('2026-11-01')
    expect(readRes.canRegenerate).toBe(false)
    expect(readRes.markdown).toBe('')
    expect(readRes.recap).toBeNull()

    await h.watcherStore.seedDefaults('UTC')
    await expect(
      h.runner.run(SEEDED_WATCHER_IDS.dailyRecap, {
        trigger: { kind: 'manual' },
        date: '2026-11-01',
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof RecapConflictError && err.code === 'activity_expired')
  })

  it('inherits globalEventRoutes for watcher.output and recap.written when sinkBindings is [], and overrides when non-empty', async () => {
    const deliveredByConn: Array<{ connId: string; kind: string }> = []
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      extraSink: {
        id: 'webhook',
        label: 'Webhook',
        async deliver(event, ctx) {
          const tag = String((ctx.config as { tag?: string })?.tag ?? 'unknown')
          deliveredByConn.push({ connId: tag, kind: event.kind })
        },
      },
      structuredLlm: async () => ({
        text: JSON.stringify({
          status: 'actionable',
          headline: 'Global route deliverable',
          markdown: '# Recap\n- Item',
        }),
        usage: makeUsage(40),
      }),
    })

    await h.store.table('sink_connections').put('conn_global', {
      id: 'conn_global',
      sinkId: 'webhook',
      label: 'Global Hook',
      config: { tag: 'global' },
      enabled: true,
    })
    await h.store.table('sink_connections').put('conn_override', {
      id: 'conn_override',
      sinkId: 'webhook',
      label: 'Override Hook',
      config: { tag: 'override' },
      enabled: true,
    })
    await h.store.updateSettings({
      globalEventRoutes: {
        'watcher.output': ['conn_global'],
        'recap.written': ['conn_global'],
      },
    })

    // 1. Observe mode with empty sinkBindings -> describeWouldDo includes global route
    await h.watcherStore.create({
      id: 'w-global-observe',
      templateId: 'blank-watcher',
      mode: 'observe',
      outputPolicy: { notifyOn: 'always', writeDailyRecap: false, createCandidateCards: false },
      sinkBindings: [],
    })
    const obsEnv = await h.runner.run('w-global-observe', { trigger: { kind: 'schedule' } })
    expect(obsEnv.status).toBe('observed')
    expect(obsEnv.wouldDo?.some((line) => line.includes('Global Hook') && line.includes('watcher.output'))).toBe(true)

    // 2. Auto mode with empty sinkBindings -> inherits globalEventRoutes for both recap.written and watcher.output
    await h.watcherStore.create({
      id: 'w-global-auto',
      templateId: 'blank-watcher',
      mode: 'auto',
      outputPolicy: { notifyOn: 'always', writeDailyRecap: true, createCandidateCards: false },
      sinkBindings: [],
    })
    const autoEnv = await h.runner.run('w-global-auto', { trigger: { kind: 'schedule' } })
    expect(autoEnv.status).toBe('ok')
    expect(deliveredByConn).toEqual([
      { connId: 'global', kind: 'recap.written' },
      { connId: 'global', kind: 'watcher.output' },
    ])

    // 3. Auto mode with non-empty sinkBindings -> uses its own bindings instead of globalEventRoutes
    deliveredByConn.length = 0
    await h.watcherStore.create({
      id: 'w-override-auto',
      templateId: 'blank-watcher',
      mode: 'auto',
      outputPolicy: { notifyOn: 'always', writeDailyRecap: true, createCandidateCards: false },
      sinkBindings: [{ connectionId: 'conn_override', events: ['watcher.output'] }],
    })
    const overrideEnv = await h.runner.run('w-override-auto', { trigger: { kind: 'schedule' } })
    expect(overrideEnv.status).toBe('ok')
    expect(deliveredByConn).toEqual([{ connId: 'override', kind: 'watcher.output' }])
  })

  it('redacts secrets in WatcherRunner errorMsg before persisting lastError, runs/*.json, and watcher_demoted attention', async () => {
    const secret = 'sk-proj-watcherSecretToken987654'
    const h = await createTestHarness({
      sourceItems: [makeActivity()],
      structuredLlm: async () => {
        throw new Error(`401 Unauthorized: invalid key ${secret}`)
      },
    })

    await h.watcherStore.create({
      id: 'w-err-redact',
      templateId: 'blank-watcher',
      mode: 'auto',
      sources: [{ sourceId: 'git' }],
    })

    const env = await h.runner.run('w-err-redact', { trigger: { kind: 'schedule' } })
    expect(env.status).toBe('error')
    expect(env.summary).not.toContain(secret)
    expect(env.summary).toContain('[REDACTED]')

    const persistedWatcher = JSON.parse(
      await fs.readFile(h.paths.watcherConfigFile('w-err-redact'), 'utf8'),
    ) as WatcherInstance
    expect(persistedWatcher.mode).toBe('observe')
    expect(persistedWatcher.lastError).not.toContain(secret)
    expect(persistedWatcher.lastError).toContain('[REDACTED]')

    const runs = await h.watcherStore.listRuns('w-err-redact')
    expect(runs).toHaveLength(1)
    expect(runs[0]?.summary).not.toContain(secret)
    expect(runs[0]?.summary).toContain('[REDACTED]')

    const demotedAtt = h.createdAttentions.find((a) => a.kind === 'watcher_demoted')
    expect(demotedAtt).toBeDefined()
    expect(demotedAtt?.summary).not.toContain(secret)
    expect(demotedAtt?.summary).toContain('[REDACTED]')
    expect(String(demotedAtt?.payload?.reason ?? '')).not.toContain(secret)
    expect(String(demotedAtt?.payload?.reason ?? '')).toContain('[REDACTED]')
  })
})
