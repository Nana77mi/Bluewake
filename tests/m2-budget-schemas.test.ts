import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS, DOMAIN_VERSION, M2_DEFAULTS, SLOTS } from '../src/shared/constants.js'
import { isPathWithinRoot } from '../src/shared/paths.js'
import {
  activityItemSchema,
  attentionKindSchema,
  dailyBudgetSchema,
  pluginMetaSchema,
  resolveM2Settings,
  settingsStateSchema,
  watcherInstanceSchema,
  watcherLlmOutputSchema,
  type AttentionItem,
  type WatcherInstance,
} from '../src/shared/schemas.js'
import { BudgetTracker, formatDateInTimezone } from '../src/host/budget.js'
import { buildStewardFrozenPrompt } from '../src/host/prompts.js'
import { Sentinel, type SentinelEnv, type SessionOwnership } from '../src/host/sentinel.js'
import { DafeiyuPaths, dafeiyuDomainSchemas } from '../src/host/storage.js'
import { createTempDshHome, createTestStore } from './setup.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

function makeWatcher(overrides?: Partial<WatcherInstance>): WatcherInstance {
  return {
    id: 'dot-companion',
    name: 'Dot Companion',
    templateId: 'dot-companion',
    templateVersion: 1,
    description: 'Proactive companion',
    mode: 'observe',
    schedule: {
      kind: 'interval',
      expression: '2h',
      timezone: 'UTC',
    },
    sources: 'all-enabled',
    sinkBindings: [],
    budget: {
      maxWallMsPerRun: 180_000,
      maxDailyTokens: 500_000,
    },
    outputPolicy: {
      notifyOn: 'actionable',
      createCandidateCards: true,
    },
    consecutiveFailures: 0,
    ...overrides,
  }
}

describe('M2 constants, backward-compatible schemas, and resolveM2Settings', () => {
  it('exposes M2 slots and defaults while keeping DOMAIN_VERSION=1 and 14 tables', () => {
    expect(DOMAIN_VERSION).toBe(1)
    expect(Object.keys(dafeiyuDomainSchemas)).toHaveLength(14)

    expect(SLOTS.conversationHeroBrandMark).toBe('conversation.hero.brand.mark')
    expect(SLOTS.conversationHeroHeadline).toBe('conversation.hero.headline')

    expect(DEFAULTS.watcherMaxWallMs).toBe(180_000)
    expect(M2_DEFAULTS).toEqual({
      proactiveIntervalMinutes: 120,
      agentIdleDebounceSec: 45,
      fileBurstThreshold: 10,
      fileBurstWindowSec: 300,
      fileBurstDebounceSec: 45,
      cooldownMinutes: 20,
      dailyRecapTime: '22:00',
      watcherMaxWallMs: 180_000,
      schedulerTickMs: 15_000,
      sourcePollStatMs: 15_000,
      linuxWatchPollMs: 30_000,
      webhookTimeoutMs: 10_000,
      webhookRetries: 2,
      folderMaxDepth: 4,
      folderMaxFileBytes: 512 * 1024,
      maxRedactionPatternLen: 200,
      poolSeenKeyLimit: 2000,
    })
  })

  it('parses a verbatim M1 pluginMetaSchema fixture with zero M2 keys and resolves safe defaults', () => {
    const m1MetaFixture = {
      schemaVersion: 1,
      onboarded: true,
      activeSegmentId: 'seg_01',
      lastDailyRolloverDate: '2026-12-15',
      settings: {
        displayName: 'Dafeiyu',
        language: 'zh',
        timezone: 'Asia/Shanghai',
        allowlistRoots: ['/workspace/project'],
        compactThresholdRatio: 0.65,
        compactCooldownTurns: 2,
        rotateAfterCompactRatio: 0.55,
        maxCompactionsPerSegment: 3,
        minTurnsForDailyRotate: 6,
        quietHours: { start: '23:00', end: '08:00' },
        approvalTimeoutMs: 1_800_000,
        autonomousDailyTokenCap: 2_000_000,
        watcherDailyTokenCap: 500_000,
        autonomousMissingUsageRunCap: 20,
        retentionDays: {
          activity: 30,
          taskSessions: 30,
          segments: 90,
          rejectCooldown: 14,
        },
        models: {
          fallbacks: [],
        },
        enabledSources: { dsh: true },
        stewardFallbackEnabled: true,
        enginePaths: {},
        onboarded: true,
      },
    }

    const parsed = pluginMetaSchema.parse(m1MetaFixture)
    expect(parsed.settings.enabledSources).toEqual({ dsh: true })

    const resolved = resolveM2Settings(parsed.settings)
    expect(resolved.proactive).toEqual({
      enabled: false,
      intervalMinutes: 120,
      agentIdleDebounceSec: 45,
      fileBurstThreshold: 10,
      fileBurstWindowSec: 300,
      fileBurstDebounceSec: 45,
      cooldownMinutes: 20,
      greetOnFirstEnable: true,
      wakeOnAgentIdle: true,
      wakeOnFileBurst: true,
      watchedRoots: undefined,
      ignorePatterns: [],
    })
    expect(resolved.sourceConfigs).toEqual({})
    expect(resolved.redactionPatterns).toEqual([])
    expect(resolved.globalEventRoutes).toEqual({})
    expect(resolved.dailyRecapTime).toBe('22:00')

    const partial = settingsStateSchema.parse({
      ...m1MetaFixture.settings,
      proactive: { enabled: true, watchedRoots: ['/workspace/project'] },
      dailyRecapTime: '21:30',
    })
    const resolvedPartial = resolveM2Settings(partial)
    expect(resolvedPartial.proactive.enabled).toBe(true)
    expect(resolvedPartial.proactive.intervalMinutes).toBe(120)
    expect(resolvedPartial.proactive.watchedRoots).toEqual(['/workspace/project'])
    expect(resolvedPartial.dailyRecapTime).toBe('21:30')
  })

  it('validates watcherLlmOutputSchema, attentionKindSchema, watcherInstanceSchema, and activityItemSchema', () => {
    expect(
      watcherLlmOutputSchema.parse({
        status: 'actionable',
        headline: '2 PRs waiting',
        markdown: '- Review PR #12',
        candidateCards: [
          {
            title: 'Review PR #12',
            description: 'Needs sign-off',
            priority: 'high',
            sourceRef: 'github:pr/12',
            suggestedEngine: 'dsh',
            tags: ['github'],
          },
        ],
      }).status,
    ).toBe('actionable')
    expect(watcherLlmOutputSchema.safeParse({ status: 'unknown' }).success).toBe(false)

    expect(attentionKindSchema.parse('watcher_actionable')).toBe('watcher_actionable')
    expect(attentionKindSchema.parse('recap_conflict')).toBe('recap_conflict')

    const withM2Fields = makeWatcher({
      triggers: ['schedule', 'agent_idle', 'file_burst'],
      cooldownMinutes: 20,
      lastNotifiedAt: '2026-12-16T05:00:00.000Z',
      allowEmptyRun: false,
      lastError: 'transient',
    })
    expect(watcherInstanceSchema.safeParse(withM2Fields).success).toBe(true)
    expect(watcherInstanceSchema.safeParse({ ...withM2Fields, extraUnknown: true }).success).toBe(false)

    expect(
      activityItemSchema.safeParse({
        id: 'act_1',
        sourceId: 'dsh',
        sourceRef: 'dsh:sess_1',
        timestamp: '2026-12-16T05:00:00.000Z',
        title: 'Worked on M2',
        summary: 'Implemented schemas',
        rawExcerpt: 'excerpt',
        urlOrPath: '/repo/src/index.ts',
        actor: 'dev',
        contentHash: 'abc123',
      }).success,
    ).toBe(true)
  })
})

describe('DafeiyuPaths M2 path helpers', () => {
  it('resolves valid activity, recap, and watcher paths inside paths.root and rejects traversal or bad dates', async () => {
    const tmp = await createTempDshHome()
    cleanups.push(tmp.cleanup)
    const paths = new DafeiyuPaths(tmp.dshHome)

    expect(paths.recapsDiffsDir).toBe(path.join(paths.recapsDir, '.diffs'))
    expect(paths.recapsSnapshotsDir).toBe(path.join(paths.recapsDir, '.snapshots'))

    const validPaths = [
      paths.activityFile('2026-12-16'),
      paths.recapFile('2026-12-16'),
      paths.recapDiffFile('2026-12-16', '1734326400'),
      paths.recapSnapshotFile('2026-12-16', '1734326400'),
      paths.watcherDir('dot-companion'),
      paths.watcherConfigFile('dot-companion'),
      paths.watcherPromptFile('dot-companion'),
      paths.watcherHabitsFile('dot-companion'),
      paths.watcherRunsDir('dot-companion'),
      paths.watcherRunFile('dot-companion', '2026-12-16', 'run_01'),
    ]
    for (const p of validPaths) {
      expect(isPathWithinRoot(p, paths.root)).toBe(true)
    }

    expect(paths.watcherConfigFile('dot-companion')).toBe(
      path.join(paths.watchersDir, 'dot-companion', 'watcher.json'),
    )
    expect(paths.watcherRunFile('dot-companion', '2026-12-16', 'run_01')).toBe(
      path.join(paths.watchersDir, 'dot-companion', 'runs', '2026-12-16-run_01.json'),
    )

    expect(() => paths.activityFile('../escape')).toThrow()
    expect(() => paths.activityFile('2026-13-45')).toThrow()
    expect(() => paths.activityFile('2025-02-29')).toThrow()
    expect(() => paths.recapFile('../escape')).toThrow()
    expect(() => paths.recapDiffFile('2026-12-16', '../escape')).toThrow()
    expect(() => paths.recapSnapshotFile('2026-12-16', 'bad/stamp')).toThrow()
    expect(() => paths.watcherDir('../escape')).toThrow()
    expect(() => paths.watcherDir('nested/id')).toThrow()
    expect(() => paths.watcherRunFile('dot-companion', '2026-12-16', '../escape')).toThrow()
    expect(() => paths.watcherRunFile('dot-companion', '../escape', 'run_01')).toThrow()
  })
})

describe('BudgetTracker and timezone date formatting', () => {
  it('formats dates in configured IANA timezone and resolves getToday with default or explicit timezone', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    await ctx.store.updateSettings({ timezone: 'Asia/Shanghai' })

    const lateUtcMs = Date.parse('2026-12-16T23:30:00.000Z')
    expect(formatDateInTimezone(lateUtcMs, 'UTC')).toBe('2026-12-16')
    expect(formatDateInTimezone(lateUtcMs, 'Asia/Shanghai')).toBe('2026-12-17')

    const tracker = new BudgetTracker({
      store: ctx.store,
      now: () => lateUtcMs,
    })

    expect(tracker.getToday().date).toBe('2026-12-17')
    expect(tracker.getToday('UTC').date).toBe('2026-12-16')
  })

  it('tracks 80% softWarned, 100% tripped + single AttentionItem, watcher cap, missing usage cap, and cap=0 unlimited', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const nowMs = Date.parse('2026-12-16T10:00:00.000Z')
    await ctx.store.updateSettings({
      timezone: 'UTC',
      autonomousDailyTokenCap: 1000,
      autonomousMissingUsageRunCap: 20,
    })

    const emitted: AttentionItem[] = []
    const tracker = new BudgetTracker({
      store: ctx.store,
      now: () => nowMs,
      onAttention: (item) => {
        emitted.push(item)
      },
    })

    const watcherA = makeWatcher({
      id: 'watcher-a',
      budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 300 },
    })
    const watcherB = makeWatcher({
      id: 'watcher-b',
      budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 0 },
    })

    // Below 80%
    const b1 = await tracker.recordAutonomous({ tokens: 300, watcherId: 'watcher-a' })
    expect(b1.softWarned).toBe(false)
    expect(b1.tripped).toBe(false)
    expect(tracker.canRunAutomatic(watcherA)).toEqual({ allowed: false, reason: 'watcher_cap' })
    expect(tracker.canRunAutomatic(watcherB)).toEqual({ allowed: true })

    // Reaches 80%
    const b2 = await tracker.recordAutonomous({ tokens: 500, watcherId: 'watcher-b' })
    expect(b2.autonomousTokens).toBe(800)
    expect(b2.softWarned).toBe(true)
    expect(b2.tripped).toBe(false)
    expect(emitted).toHaveLength(0)

    // Reaches 100% -> tripped + exactly 1 AttentionItem
    const b3 = await tracker.recordAutonomous({ tokens: 200, watcherId: 'watcher-b' })
    expect(b3.autonomousTokens).toBe(1000)
    expect(b3.tripped).toBe(true)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.kind).toBe('budget_tripped')
    expect(ctx.store.table('attention_items').list().filter((a) => a.kind === 'budget_tripped')).toHaveLength(1)
    expect(tracker.canRunAutomatic()).toEqual({ allowed: false, reason: 'global_cap' })

    // Subsequent autonomous recording on the same day must NOT emit another AttentionItem
    await tracker.recordAutonomous({ tokens: 50, watcherId: 'watcher-b' })
    expect(emitted).toHaveLength(1)
    expect(ctx.store.table('attention_items').list().filter((a) => a.kind === 'budget_tripped')).toHaveLength(1)

    // Missing usage cap is independent of budget.tripped
    expect(tracker.canRunSystemMissingUsage()).toEqual({ allowed: true })
    for (let i = 0; i < 20; i += 1) {
      await tracker.recordAutonomousMissingUsage()
    }
    expect(tracker.canRunSystemMissingUsage()).toEqual({
      allowed: false,
      reason: 'missing_usage_cap',
    })

    // cap === 0 means unlimited for global, watcher, and missing-usage caps
    await ctx.store.updateSettings({
      autonomousDailyTokenCap: 0,
      autonomousMissingUsageRunCap: 0,
    })
    expect(tracker.canRunAutomatic(watcherB)).toEqual({ allowed: true })
    expect(tracker.canRunSystemMissingUsage()).toEqual({ allowed: true })
  })

  it('keeps missingUsageRuns independent when budget is not tripped and serializes concurrent writes', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    const nowMs = Date.parse('2026-12-16T12:00:00.000Z')
    await ctx.store.updateSettings({
      timezone: 'UTC',
      autonomousDailyTokenCap: 1000,
      autonomousMissingUsageRunCap: 20,
    })

    const tracker = new BudgetTracker({ store: ctx.store, now: () => nowMs })

    await Promise.all(
      Array.from({ length: 10 }, () => tracker.recordAutonomous({ tokens: 10, watcherId: 'w1' })),
    )
    await tracker.recordInteractive(250)

    for (let i = 0; i < 20; i += 1) {
      await tracker.recordAutonomousMissingUsage()
    }

    const today = tracker.getToday()
    expect(today.autonomousTokens).toBe(100)
    expect(today.watcherTokens.w1).toBe(100)
    expect(today.interactiveTokens).toBe(250)
    expect(today.autonomousMissingUsageRuns).toBe(20)
    expect(today.tripped).toBe(false)
    expect(tracker.canRunAutomatic()).toEqual({ allowed: true })
    expect(tracker.canRunSystemMissingUsage()).toEqual({
      allowed: false,
      reason: 'missing_usage_cap',
    })

    // Explicit nowMs records into the date of that timestamp without altering today
    const nextDayMs = Date.parse('2026-12-17T08:00:00.000Z')
    const nextDayBudget = await tracker.recordAutonomous({ tokens: 42, watcherId: 'w1', nowMs: nextDayMs })
    expect(nextDayBudget.date).toBe('2026-12-17')
    expect(nextDayBudget.autonomousTokens).toBe(42)
    expect(tracker.getToday().autonomousTokens).toBe(100)
  })

  it('normalizes NaN, Infinity, -Infinity, and negative token counts to 0 in recordAutonomous and recordInteractive', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    const nowMs = Date.parse('2026-12-16T12:00:00.000Z')
    await ctx.store.updateSettings({ timezone: 'UTC' })

    const tracker = new BudgetTracker({ store: ctx.store, now: () => nowMs })

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
      const autoBudget = await tracker.recordAutonomous({ tokens: bad, watcherId: 'w-bad' })
      expect(dailyBudgetSchema.parse(autoBudget)).toEqual(autoBudget)
      expect(autoBudget.autonomousTokens).toBe(0)
      expect(autoBudget.watcherTokens['w-bad']).toBe(0)

      const interBudget = await tracker.recordInteractive(bad)
      expect(dailyBudgetSchema.parse(interBudget)).toEqual(interBudget)
      expect(interBudget.interactiveTokens).toBe(0)
    }

    const finalBudget = await tracker.recordAutonomous({ tokens: 25, watcherId: 'w-bad' })
    expect(dailyBudgetSchema.parse(finalBudget).autonomousTokens).toBe(25)
    expect(finalBudget.watcherTokens['w-bad']).toBe(25)
  })
})

describe('Sentinel M2 system-turn guard and Steward frozen prompt', () => {
  const posixEnv: SentinelEnv = {
    homeDir: '/home/alice',
    dshHome: '/home/alice/.dsh',
    platform: 'linux',
  }

  const systemSteward: SessionOwnership = {
    role: 'steward',
    turnOrigin: 'system',
    accessMode: 'danger-full-access',
  }

  const userSteward: SessionOwnership = {
    role: 'steward',
    turnOrigin: 'user',
    accessMode: 'workspace-write',
  }

  it('denies dafeiyu_run_watcher and dafeiyu_set_watcher_mode(auto) on system turns while allowing read-only M2 tools', () => {
    const sentinel = new Sentinel()

    expect(
      sentinel.evaluateSyncGuard(systemSteward, 'dafeiyu_run_watcher', { watcherId: 'dot-companion' }, posixEnv).allow,
    ).toBe(false)
    expect(
      sentinel.evaluatePreExecute(systemSteward, 'dafeiyu_run_watcher', { watcherId: 'dot-companion' }, posixEnv).action,
    ).toBe('deny')

    expect(
      sentinel.evaluateSyncGuard(
        systemSteward,
        'dafeiyu_set_watcher_mode',
        { watcherId: 'dot-companion', mode: 'auto' },
        posixEnv,
      ).allow,
    ).toBe(false)
    expect(
      sentinel.evaluatePreExecute(
        systemSteward,
        'dafeiyu_set_watcher_mode',
        { watcherId: 'dot-companion', mode: 'auto' },
        posixEnv,
      ).action,
    ).toBe('deny')

    for (const allowedTool of ['dafeiyu_scan_history', 'dafeiyu_list_watchers', 'dafeiyu_read_recap']) {
      expect(sentinel.evaluateSyncGuard(systemSteward, allowedTool, {}, posixEnv).allow).toBe(true)
      expect(sentinel.evaluatePreExecute(systemSteward, allowedTool, {}, posixEnv).action).toBe('allow')
    }

    expect(
      sentinel.evaluateSyncGuard(userSteward, 'dafeiyu_run_watcher', { watcherId: 'dot-companion' }, posixEnv).allow,
    ).toBe(true)
    expect(
      sentinel.evaluatePreExecute(userSteward, 'dafeiyu_run_watcher', { watcherId: 'dot-companion' }, posixEnv).action,
    ).toBe('allow')
  })

  it('removes dangling dafeiyu_propose_habit and HabitProposal from buildStewardFrozenPrompt and adds Dot-style guidance', () => {
    const prompt = buildStewardFrozenPrompt({
      memory: {
        user: 'Prefers concise updates.',
        memory: 'Working on dsh-dafeiyu.',
        habits: 'Runs tests first.',
      },
      displayName: 'Dafeiyu',
      timezone: 'UTC',
    })

    expect(prompt).not.toContain('dafeiyu_propose_habit')
    expect(prompt).not.toContain('HabitProposal')
    expect(prompt).toContain('USER.md')
    expect(prompt).toContain('MEMORY.md')
    expect(prompt).toContain('HABITS.md')
    expect(prompt).toContain('1-3')
    expect(prompt.toLowerCase()).toContain('dismissed')
  })
})
