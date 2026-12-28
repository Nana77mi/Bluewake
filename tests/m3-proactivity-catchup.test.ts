import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AutonomousTokenBudgetCoordinator,
  getGlobalAutonomousTokenUsage,
  getMemoryDistillBudgetStatus,
  getProactiveBudgetStatus,
  recordMemoryDistillTokens,
  recordProactiveTokens,
} from '../src/host/budget.js'
import {
  CatchupManager,
  formatCatchupSummary,
  type CatchupFinding,
} from '../src/host/catchup.js'
import DafeiyuService from '../src/host/index.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import {
  ProactivityEngine,
  buildProactiveThinkSystemPrompt,
  isAllowedReadonlyGitArgv,
  validateProbeFileGlobs,
  type ObservedSignal,
  type ThinkOutput,
} from '../src/host/proactivity.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import type { SubprocessRunner } from '../src/host/subprocess.js'
import { SEEDED_WATCHER_IDS } from '../src/host/templates.js'
import { DEFAULTS, M3_DEFAULTS } from '../src/shared/constants.js'
import {
  createDefaultProactivityState,
  type CatchupCheckpoint,
  type CommitmentItem,
} from '../src/shared/m3-schemas.js'
import type { ActivityItem } from '../src/shared/schemas.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function makeTempEnv() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-m3-proact-'))
  tempDirs.push(base)
  const homeDir = path.join(base, 'home')
  const dshHome = path.join(homeDir, '.dsh')
  const workspaceRoot = path.join(base, 'projects')
  const projectDir = path.join(workspaceRoot, 'cmcc-crawler')
  const outsideDir = path.join(base, 'outside')
  await fs.mkdir(path.join(projectDir, 'logs'), { recursive: true })
  await fs.mkdir(outsideDir, { recursive: true })
  await fs.mkdir(dshHome, { recursive: true })
  return {
    base,
    homeDir,
    dshHome,
    workspaceRoot,
    projectDir,
    outsideDir,
    env: { homeDir, dshHome, platform: process.platform },
  }
}

function makeFakeCompanion(m3Store: M3Store) {
  const delivered: Array<{
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'
    summary: string
    text: string
    incrementUnread?: boolean
  }> = []

  return {
    delivered,
    deliverProactiveNotice: vi.fn(
      async (opts: {
        kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'
        summary: string
        text: string
        incrementUnread?: boolean
      }) => {
        delivered.push(opts)
        let unreadCount = m3Store.getProactivityState().unreadCount
        if (opts.incrementUnread !== false) {
          const updated = await m3Store.updateProactivityState((cur) => ({
            ...cur,
            unreadCount: cur.unreadCount + 1,
          }))
          unreadCount = updated.unreadCount
        }
        return { sessionId: 'cmp_test', unreadCount }
      },
    ),
  }
}

function makeCommitment(overrides: Partial<CommitmentItem> & { id: string }): CommitmentItem {
  const nowIso = '2026-12-24T10:00:00.000Z'
  return {
    actor: 'user_asked',
    statement: 'Watch crawler log errors',
    kind: 'watch_condition',
    state: 'active',
    actionPolicy: 'verify_readonly_then_notify',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
    triggerSpec: {
      conditionSummary: 'Alert on DB errors',
      ...overrides.triggerSpec,
    },
  }
}

describe('proactive daily token budget helpers', () => {
  it('computes thresholds using M3_DEFAULTS.proactiveDailyTokenCap (300_000) without mutating dafeiyu_v1', async () => {
    const tmp = await makeTempEnv()
    const legacyStore = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
    const m3Store = new M3Store(createInMemoryM3Domain())
    const date = '2026-12-24'

    expect(M3_DEFAULTS.proactiveDailyTokenCap).toBe(300_000)
    expect(getProactiveBudgetStatus(m3Store.getProactivityState(), date)).toEqual({
      date,
      usedTokens: 0,
      capTokens: 300_000,
      ratio: 0,
      highPriorityOnly: false,
      paused: false,
    })

    await recordProactiveTokens(m3Store, 240_000, date)
    const warn = getProactiveBudgetStatus(m3Store.getProactivityState(), date)
    expect(warn.usedTokens).toBe(240_000)
    expect(warn.ratio).toBeCloseTo(0.8)
    expect(warn.highPriorityOnly).toBe(true)
    expect(warn.paused).toBe(false)

    await recordProactiveTokens(m3Store, 60_000, date)
    const paused = getProactiveBudgetStatus(m3Store.getProactivityState(), date)
    expect(paused.usedTokens).toBe(300_000)
    expect(paused.ratio).toBe(1)
    expect(paused.highPriorityOnly).toBe(true)
    expect(paused.paused).toBe(true)

    expect(legacyStore.table('daily_budgets').list()).toHaveLength(0)
  })

  it('tracks isolated Tier 3 memoryDistillTokensByDate thresholds without mutating dafeiyu_v1', async () => {
    const tmp = await makeTempEnv()
    const legacyStore = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
    const m3Store = new M3Store(createInMemoryM3Domain())
    const date = '2026-12-25'

    expect(M3_DEFAULTS.memoryDistillDailyTokenCap).toBe(100_000)
    expect(getMemoryDistillBudgetStatus(m3Store.getProactivityState(), date)).toEqual({
      date,
      usedTokens: 0,
      capTokens: 100_000,
      ratio: 0,
      manualOnly: false,
      paused: false,
    })

    await recordMemoryDistillTokens(m3Store, 80_000, date)
    const warn = getMemoryDistillBudgetStatus(m3Store.getProactivityState(), date)
    expect(warn.usedTokens).toBe(80_000)
    expect(warn.ratio).toBeCloseTo(0.8)
    expect(warn.manualOnly).toBe(true)
    expect(warn.paused).toBe(false)

    await recordMemoryDistillTokens(m3Store, 20_000, date)
    const paused = getMemoryDistillBudgetStatus(m3Store.getProactivityState(), date)
    expect(paused.usedTokens).toBe(100_000)
    expect(paused.ratio).toBe(1)
    expect(paused.manualOnly).toBe(true)
    expect(paused.paused).toBe(true)

    expect(legacyStore.table('daily_budgets').list()).toHaveLength(0)
  })

  it('computes read-only global autonomous token usage across legacy, proactive, and distill buckets', () => {
    const date = '2026-12-25'
    expect(DEFAULTS.autonomousDailyTokenCap).toBe(2_000_000)

    const over = getGlobalAutonomousTokenUsage({
      legacyAutonomousTokens: 1_750_000,
      proactivityState: createDefaultProactivityState({
        proactiveTokensByDate: { [date]: 200_000 },
        memoryDistillTokensByDate: { [date]: 60_000 },
      }),
      date,
    })
    expect(over).toEqual({
      usedTokens: 2_010_000,
      capTokens: 2_000_000,
      paused: true,
    })

    const under = getGlobalAutonomousTokenUsage({
      legacyAutonomousTokens: 1_750_000,
      proactivityState: createDefaultProactivityState({
        proactiveTokensByDate: { [date]: 200_000 },
        memoryDistillTokensByDate: { [date]: 49_999 },
      }),
      date,
    })
    expect(under).toEqual({
      usedTokens: 1_999_999,
      capTokens: 2_000_000,
      paused: false,
    })
  })
})

describe('AutonomousTokenBudgetCoordinator atomic reservation and settlement', () => {
  const date = '2026-12-25'

  it('serializes concurrent reservations so racing calls never exceed bucket or global caps', async () => {
    const tmp = await makeTempEnv()
    const legacyStore = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
    const m3Store = new M3Store(createInMemoryM3Domain())
    await recordProactiveTokens(m3Store, 4_000, date)

    const bucketCoordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: () => 0,
    })

    const bucketResults = await Promise.all([
      bucketCoordinator.reserve({
        bucket: 'proactive',
        date,
        estimatedMaxTokens: 5_000,
        bucketCap: 10_000,
      }),
      bucketCoordinator.reserve({
        bucket: 'proactive',
        date,
        estimatedMaxTokens: 5_000,
        bucketCap: 10_000,
      }),
    ])
    const bucketAdmitted = bucketResults.filter((r) => r.ok)
    const bucketRejected = bucketResults.filter((r) => !r.ok)
    expect(bucketAdmitted).toHaveLength(1)
    expect(bucketRejected).toHaveLength(1)
    expect(bucketRejected[0]!.ok ? null : bucketRejected[0]!.reason).toBe('bucket_paused')
    if (bucketAdmitted[0]!.ok) {
      await bucketAdmitted[0]!.reservation.release()
    }

    // Cross-bucket race against globalCap = 2_000_000
    const globalCoordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: async () => 1_990_000,
    })
    const globalResults = await Promise.all([
      globalCoordinator.reserve({
        bucket: 'proactive',
        date,
        estimatedMaxTokens: 5_000,
        bucketCap: 300_000,
        globalCap: 2_000_000,
      }),
      globalCoordinator.reserve({
        bucket: 'memory_distill',
        date,
        estimatedMaxTokens: 5_000,
        bucketCap: 100_000,
        globalCap: 2_000_000,
      }),
    ])
    const globalAdmitted = globalResults.filter((r) => r.ok)
    const globalRejected = globalResults.filter((r) => !r.ok)
    expect(globalAdmitted).toHaveLength(1)
    expect(globalRejected).toHaveLength(1)
    expect(globalRejected[0]!.ok ? null : globalRejected[0]!.reason).toBe('global_cap_paused')

    expect(legacyStore.table('daily_budgets').list()).toHaveLength(0)
  })

  it('enforces 80% soft cap atomically using persisted + in-flight tokens except high-urgency proactive calls', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    await recordMemoryDistillTokens(m3Store, 78_000, date)
    await recordProactiveTokens(m3Store, 240_000, date)

    const coordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: () => 0,
    })

    // First distill call pushes persisted + in-flight to 80_000 (80% of 100_000) -> second blocked by soft cap
    const d1 = await coordinator.reserve({
      bucket: 'memory_distill',
      date,
      estimatedMaxTokens: 2_000,
      bucketCap: 100_000,
      requireBelowSoftCap: true,
    })
    expect(d1.ok).toBe(true)

    const d2 = await coordinator.reserve({
      bucket: 'memory_distill',
      date,
      estimatedMaxTokens: 1_000,
      bucketCap: 100_000,
      requireBelowSoftCap: true,
    })
    expect(d2).toEqual({ ok: false, reason: 'bucket_soft_cap' })

    // Proactive at 80%: normal urgency blocked, high urgency allowed
    const pNormal = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 5_000,
      bucketCap: 300_000,
      requireBelowSoftCap: true,
      urgency: 'normal',
    })
    expect(pNormal).toEqual({ ok: false, reason: 'bucket_soft_cap' })

    const pHigh = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 5_000,
      bucketCap: 300_000,
      requireBelowSoftCap: true,
      urgency: 'high',
    })
    expect(pHigh.ok).toBe(true)

    if (d1.ok) await d1.reservation.release()
    if (pHigh.ok) await pHigh.reservation.release()
  })

  it('settles actual usage, charges deterministic fallback when usage is missing, handles failure/abort idempotently, and never leaks in-flight on persist error', async () => {
    const tmp = await makeTempEnv()
    const legacyStore = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
    const m3Store = new M3Store(createInMemoryM3Domain())
    await recordProactiveTokens(m3Store, 3_000, date)

    const coordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: () => 0,
    })

    // 1. Normal settle frees unused headroom (3_000 + 1_200 = 4_200, freeing 3_800 so a 5_000 reserve fits in 10_000)
    const r1 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 5_000,
      bucketCap: 10_000,
    })
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    expect(r1.reservation.bucket).toBe('proactive')
    expect(r1.reservation.date).toBe(date)
    expect(r1.reservation.reservedTokens).toBe(5_000)

    const s1 = await r1.reservation.settle({ actualTokens: 1_200 })
    expect(s1).toEqual({ chargedTokens: 1_200, releasedTokens: 3_800 })
    expect(m3Store.getProactivityState().proactiveTokensByDate[date]).toBe(4_200)

    // Calling settle/release concurrently or again is strictly idempotent
    const [s1Dup, _relDup] = await Promise.all([
      r1.reservation.settle({ actualTokens: 9_999 }),
      r1.reservation.release(),
    ])
    expect(s1Dup).toEqual({ chargedTokens: 0, releasedTokens: 0 })
    expect(m3Store.getProactivityState().proactiveTokensByDate[date]).toBe(4_200)

    // Subsequent 5_000 reservation now succeeds (4_200 + 5_000 = 9_200 <= 10_000)
    const r2 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 5_000,
      bucketCap: 10_000,
    })
    expect(r2.ok).toBe(true)
    if (!r2.ok) return

    // 2. Missing usage on non-failed call charges deterministic fallbackEstimateTokens (never 0)
    const s2 = await r2.reservation.settle({
      actualTokens: undefined,
      fallbackEstimateTokens: 2_400,
      failed: false,
    })
    expect(s2).toEqual({ chargedTokens: 2_400, releasedTokens: 2_600 })
    expect(m3Store.getProactivityState().proactiveTokensByDate[date]).toBe(6_600)

    // 3. Zero/NaN usage with omitted fallback defaults to reservedTokens; explicit 0 fallback clamps >= 1
    const d1 = await coordinator.reserve({
      bucket: 'memory_distill',
      date,
      estimatedMaxTokens: 1_500,
      bucketCap: 100_000,
    })
    expect(d1.ok).toBe(true)
    if (!d1.ok) return
    expect(await d1.reservation.settle({ actualTokens: 0 })).toEqual({
      chargedTokens: 1_500,
      releasedTokens: 0,
    })

    const d2 = await coordinator.reserve({
      bucket: 'memory_distill',
      date,
      estimatedMaxTokens: 1_500,
      bucketCap: 100_000,
    })
    expect(d2.ok).toBe(true)
    if (!d2.ok) return
    expect(
      await d2.reservation.settle({ actualTokens: Number.NaN, fallbackEstimateTokens: 0 }),
    ).toEqual({ chargedTokens: 1, releasedTokens: 1_499 })
    expect(m3Store.getProactivityState().memoryDistillTokensByDate[date]).toBe(1_501)

    // 4. Failure charges only partialUsageTokens (or 0 when omitted) and releases full reservation
    const r3 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 3_000,
      bucketCap: 10_000,
    })
    expect(r3.ok).toBe(true)
    if (!r3.ok) return
    expect(await r3.reservation.settle({ failed: true })).toEqual({
      chargedTokens: 0,
      releasedTokens: 3_000,
    })
    expect(m3Store.getProactivityState().proactiveTokensByDate[date]).toBe(6_600)

    const r4 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 3_000,
      bucketCap: 10_000,
    })
    expect(r4.ok).toBe(true)
    if (!r4.ok) return
    expect(await r4.reservation.settle({ failed: true, partialUsageTokens: 400 })).toEqual({
      chargedTokens: 400,
      releasedTokens: 2_600,
    })
    expect(m3Store.getProactivityState().proactiveTokensByDate[date]).toBe(7_000)

    // 5. Persist error still releases in-flight tokens and keeps settlement idempotent
    const r5 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 3_000,
      bucketCap: 10_000,
    })
    expect(r5.ok).toBe(true)
    if (!r5.ok) return
    const updateSpy = vi
      .spyOn(m3Store, 'updateProactivityState')
      .mockRejectedValueOnce(new Error('disk full'))
    await expect(r5.reservation.settle({ actualTokens: 1_000 })).rejects.toThrow('disk full')
    await r5.reservation.release()
    updateSpy.mockRestore()

    // Full 3_000 headroom is still available because in-flight was released in finally
    const r6 = await coordinator.reserve({
      bucket: 'proactive',
      date,
      estimatedMaxTokens: 3_000,
      bucketCap: 10_000,
    })
    expect(r6.ok).toBe(true)
    if (r6.ok) await r6.reservation.release()

    expect(legacyStore.table('daily_budgets').list()).toHaveLength(0)
  })
})

describe('ProactivityEngine 0-token Stage 1+2 gating', () => {
  const baseNowMs = Date.parse('2026-12-24T04:00:00.000Z') // 12:00 Asia/Shanghai

  function makeGlobalSignal(): ActivityItem {
    return {
      id: 'act_1',
      sourceId: 'dsh',
      sourceRef: 'dsh:sess_1',
      timestamp: new Date(baseNowMs - 60_000).toISOString(),
      title: 'Refactored crawler batch writer',
      summary: 'Updated SQL insert batching',
    }
  }

  it('calls think() 0 times when there is no signal', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const think = vi.fn<() => Promise<ThinkOutput>>()
    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
      think,
    })

    const res = await engine.runCycle({ kind: 'heartbeat' })
    expect(res.outcome).toBe('silent')
    expect(res.reason).toBe('no_signal')
    expect(res.thinkCalled).toBe(false)
    expect(think).toHaveBeenCalledTimes(0)
  })

  it('calls think() 0 times when passive lease, inside quietHours (deferring urgent notice), user active, in cooldown, duplicate hash, or budget >= 100%', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      proactiveContactLevel: 'active',
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    const companion = makeFakeCompanion(m3Store)
    const think = vi.fn<() => Promise<ThinkOutput>>(async () => ({
      decision: 'notify',
      summary: 'ping',
      text: 'body',
      urgency: 'normal',
      tokensUsed: 100,
    }))
    const deferNotification = vi.fn(async () => {})
    let leaseOwner = false
    let userActive = false
    let currentNow = baseNowMs

    const collectConsentedSources = vi.fn(async () => ({
      items: [makeGlobalSignal()],
      bySource: { dsh: { collected: 1, written: 1, deduplicated: 0 } },
    }))

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => leaseOwner,
      isUserActive: () => userActive,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources,
      deferNotification,
      now: () => currentNow,
      think,
    })

    // 1. Passive lease
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('not_lease_owner')

    // 2. Quiet hours (01:00 Asia/Shanghai = 17:00Z prev day)
    leaseOwner = true
    currentNow = Date.parse('2026-12-23T17:00:00.000Z')
    const quietRes = await engine.runCycle({
      kind: 'task_event',
      cardId: 'tc_urgent',
      status: 'failed',
      summary: 'Critical deploy failure',
    })
    expect(quietRes.outcome).toBe('deferred')
    expect(quietRes.reason).toBe('quiet_hours')
    expect(deferNotification).toHaveBeenCalledTimes(1)
    expect(companion.delivered).toHaveLength(0)

    // 3. User active
    currentNow = baseNowMs
    userActive = true
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('user_active')

    // 4. Global cooldown (20m)
    userActive = false
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(baseNowMs - 5 * 60_000).toISOString(),
    }))
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('global_cooldown')

    // 5. Budget >= 100%
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(baseNowMs - 60 * 60_000).toISOString(),
      proactiveTokensByDate: { '2026-12-24': 300_000 },
    }))
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('budget_paused')

    // 6. Budget >= 80% drops normal-urgency global signals
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      proactiveTokensByDate: { '2026-12-24': 250_000 },
    }))
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('budget_high_priority_only')

    // 7. Duplicate 24h signal hash
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      proactiveTokensByDate: {},
    }))
    expect(think).toHaveBeenCalledTimes(0)
    const sent = await engine.runCycle({ kind: 'heartbeat' })
    expect(sent.outcome).toBe('notified')
    expect(think).toHaveBeenCalledTimes(1)

    currentNow = baseNowMs + 25 * 60_000 // past global cooldown
    const dup = await engine.runCycle({ kind: 'heartbeat' })
    expect(dup.outcome).toBe('silent')
    expect(dup.reason).toBe('duplicate_signal')
    expect(think).toHaveBeenCalledTimes(1)
  })
})

describe('ProactivityEngine isolation, security, verify_readonly, and circuit breaker', () => {
  const baseNowMs = Date.parse('2026-12-24T04:00:00.000Z')

  it('runs scoped workspace_file_tail commitment probe with globalBgProactiveEnabled=false without scanning global sources', async () => {
    const tmp = await makeTempEnv()
    const logFile = path.join(tmp.projectDir, 'logs', 'crawler.log')
    await fs.writeFile(logFile, 'INFO crawler started\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const collectConsentedSources = vi.fn(async () => ({ items: [], bySource: {} }))
    const think = vi.fn<() => Promise<ThinkOutput>>()

    const cmt = makeCommitment({
      id: 'cmt_crawler',
      targetWorkspace: tmp.projectDir,
      actionPolicy: 'verify_readonly_then_notify',
      triggerSpec: {
        conditionSummary: 'Watch crawler DB errors',
        keywords: ['Data too long'],
        probe: {
          kind: 'workspace_file_tail',
          targetWorkspace: tmp.projectDir,
          fileGlobs: ['logs/crawler.log'],
          maxBytesPerRead: 64 * 1024,
        },
      },
    })
    await m3Store.table('commitments').put(cmt.id, cmt)

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources,
      now: () => baseNowMs,
      think,
    })

    // Initial baseline check has no error line -> silent, offset recorded
    const first = await engine.runCycle({ kind: 'heartbeat' })
    expect(first.outcome).toBe('silent')
    expect(collectConsentedSources).toHaveBeenCalledTimes(0)
    expect(m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)

    // Append error line -> Stage 1 -> Stage 4 verify -> Stage 5 notify (0 LLM think calls!)
    await fs.appendFile(logFile, 'ERROR Data too long for column summary_text\n', 'utf8')
    const second = await engine.runCycle({ kind: 'heartbeat' })
    expect(second.outcome).toBe('notified')
    expect(second.thinkCalled).toBe(false)
    expect(think).toHaveBeenCalledTimes(0)
    expect(collectConsentedSources).toHaveBeenCalledTimes(0)
    expect(m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)
    expect(companion.delivered).toHaveLength(1)
    expect(companion.delivered[0]!.text).toContain('Data too long')
    expect(m3Store.getProactivityState().unreadCount).toBe(1)

    const updatedCmt = m3Store.table('commitments').get(cmt.id)!
    expect(updatedCmt.triggerSpec.probe?.lastByteOffset).toBeGreaterThan(0)
    expect(updatedCmt.lastCheckedAt).toBeDefined()
  })

  it('scans only consented global sources when globalBgProactiveEnabled=true, and only consented commitment activity_sources', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: false,
      sourceConsent: { dsh: true, codex: false, agy: true, github: false, folder: false },
    }))
    const companion = makeFakeCompanion(m3Store)
    const requestedBatches: string[][] = []
    const collectConsentedSources = vi.fn(async ({ sourceIds }: { sourceIds: readonly string[] }) => {
      requestedBatches.push([...sourceIds])
      return { items: [], bySource: {} }
    })

    await m3Store.table('commitments').put(
      'cmt_src',
      makeCommitment({
        id: 'cmt_src',
        triggerSpec: {
          conditionSummary: 'Watch dsh & codex',
          sourceIds: ['dsh', 'codex'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources,
      now: () => baseNowMs,
    })

    await engine.runCycle({ kind: 'heartbeat' })
    expect(requestedBatches).toEqual([['dsh']])

    requestedBatches.length = 0
    await m3Store.updateCompanionMeta((cur) => ({ ...cur, globalBgProactiveEnabled: true }))
    await engine.runCycle({ kind: 'heartbeat' })
    expect(requestedBatches).toEqual([['dsh'], ['dsh', 'agy']])
  })

  it('drops Stage 4 verify_readonly false alarms silently and blocks traversal/absolute/sensitive/symlink escapes', async () => {
    expect(validateProbeFileGlobs(['../secret.log']).ok).toBe(false)
    expect(validateProbeFileGlobs(['/etc/passwd']).ok).toBe(false)
    expect(validateProbeFileGlobs(['C:\\Windows\\system.ini']).ok).toBe(false)
    expect(validateProbeFileGlobs(['.env']).ok).toBe(false)
    expect(validateProbeFileGlobs(['logs/.env.local']).ok).toBe(false)
    expect(validateProbeFileGlobs(['.ssh/id_rsa']).ok).toBe(false)
    expect(validateProbeFileGlobs(['secrets.credentials']).ok).toBe(false)
    expect(validateProbeFileGlobs(['logs/*.log']).ok).toBe(true)

    expect(isAllowedReadonlyGitArgv(['git', 'status', '--porcelain'])).toBe(true)
    expect(isAllowedReadonlyGitArgv(['git', 'log', '-n', '5', '--oneline'])).toBe(true)
    expect(isAllowedReadonlyGitArgv(['git', 'diff', '--stat'])).toBe(true)
    expect(isAllowedReadonlyGitArgv(['git', 'push', 'origin', 'main'])).toBe(false)
    expect(isAllowedReadonlyGitArgv(['git', 'reset', '--hard'])).toBe(false)

    const tmp = await makeTempEnv()
    const envFile = path.join(tmp.projectDir, '.env')
    await fs.writeFile(envFile, 'ERROR SECRET_TOKEN=should_not_leak\n', 'utf8')
    const outsideLog = path.join(tmp.outsideDir, 'leak.log')
    await fs.writeFile(outsideLog, 'ERROR outside leak\n', 'utf8')
    const escapeLink = path.join(tmp.projectDir, 'logs', 'escape.log')
    let symlinkCreated = false
    try {
      await fs.symlink(outsideLog, escapeLink)
      symlinkCreated = true
    } catch {
      // Windows unprivileged symlink creation may fail; direct out-of-allowlist test below still runs.
    }

    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    await m3Store.table('commitments').put(
      'cmt_env',
      makeCommitment({
        id: 'cmt_env',
        targetWorkspace: tmp.projectDir,
        triggerSpec: {
          conditionSummary: 'Should block .env',
          probe: { kind: 'workspace_file_tail', targetWorkspace: tmp.projectDir, fileGlobs: ['.env'] },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_outside',
      makeCommitment({
        id: 'cmt_outside',
        targetWorkspace: tmp.outsideDir,
        triggerSpec: {
          conditionSummary: 'Should block outside workspace',
          probe: { kind: 'workspace_file_tail', targetWorkspace: tmp.outsideDir, fileGlobs: ['*.log'] },
        },
      }),
    )
    if (symlinkCreated) {
      await m3Store.table('commitments').put(
        'cmt_link',
        makeCommitment({
          id: 'cmt_link',
          targetWorkspace: tmp.projectDir,
          triggerSpec: {
            conditionSummary: 'Should block symlink escape',
            probe: {
              kind: 'workspace_file_tail',
              targetWorkspace: tmp.projectDir,
              fileGlobs: ['logs/escape.log'],
            },
          },
        }),
      )
    }

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
    })

    const blockedRes = await engine.runCycle({ kind: 'heartbeat' })
    expect(blockedRes.outcome).toBe('silent')
    expect(companion.delivered).toHaveLength(0)

    // False alarm in verify_readonly drops silently to 0 notifications
    const logFile = path.join(tmp.projectDir, 'logs', 'verify.log')
    await fs.writeFile(logFile, 'ERROR transient blip\n', 'utf8')
    await m3Store.table('commitments').put(
      'cmt_false',
      makeCommitment({
        id: 'cmt_false',
        targetWorkspace: tmp.projectDir,
        actionPolicy: 'verify_readonly_then_notify',
        triggerSpec: {
          conditionSummary: 'Verify before notify',
          keywords: ['ERROR'],
          probe: {
            kind: 'workspace_file_tail',
            targetWorkspace: tmp.projectDir,
            fileGlobs: ['logs/verify.log'],
          },
        },
      }),
    )
    const verifySpy = vi.fn(async () => ({ confirmed: false, evidence: 'recovered immediately' }))
    const runnerStub = { run: vi.fn() } as unknown as SubprocessRunner
    const verifyEngine = new ProactivityEngine({
      m3Store,
      companion,
      runner: runnerStub,
      verifyReadonly: verifySpy,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
    })

    const falseRes = await verifyEngine.runCycle({ kind: 'heartbeat' })
    expect(verifySpy).toHaveBeenCalledTimes(1)
    expect(falseRes.outcome).toBe('silent')
    expect(falseRes.reason).toBe('verify_false_alarm')
    expect(companion.delivered).toHaveLength(0)
    expect(m3Store.getProactivityState().unreadCount).toBe(0)
  })

  it('backs off thinkCooldownUntil on 5 consecutive silent think cycles (capped at 360m) without altering check cadence, resets on user turn, and adapts feedback cooldown/weights', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateProactivityState(() =>
      createDefaultProactivityState({ currentHeartbeatMinutes: 30 }),
    )
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      checkIntervalMinutes: 30,
      proactiveContactLevel: 'active',
      globalBgProactiveEnabled: true,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    const companion = makeFakeCompanion(m3Store)
    let seq = 0
    let currentNow = baseNowMs

    const think = vi.fn(async ({ contextText }: { contextText: string; signal: AbortSignal }) => {
      expect(contextText.length).toBeLessThanOrEqual(8000)
      return {
        decision: 'silent' as const,
        tokensUsed: 500,
      }
    })

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: `act_${++seq}`,
            sourceId: 'dsh',
            sourceRef: `dsh:ext_${seq}`,
            timestamp: new Date(currentNow).toISOString(),
            title: `Activity ${seq}`,
            summary: 'x'.repeat(2000),
          },
        ],
        bySource: {},
      }),
      now: () => currentNow,
      think,
    })

    for (let i = 0; i < 5; i += 1) {
      await engine.runCycle({ kind: 'heartbeat' })
      currentNow += 60_000
    }
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(5)
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(30)
    expect(m3Store.getCompanionMeta().checkIntervalMinutes).toBe(30)
    expect(m3Store.getProactivityState().thinkCooldownUntil).toBeDefined()
    expect(
      Date.parse(m3Store.getProactivityState().thinkCooldownUntil!) - (currentNow - 60_000),
    ).toBe(60 * 60_000)
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-24']).toBe(2500)

    // Verify thinkCooldownUntil cap at 360m without mutating checkIntervalMinutes or currentHeartbeatMinutes
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      consecutiveSilentCount: 19,
      thinkCooldownUntil: undefined,
    }))
    await engine.runCycle({ kind: 'heartbeat' })
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(20)
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(30)
    expect(m3Store.getCompanionMeta().checkIntervalMinutes).toBe(30)
    expect(Date.parse(m3Store.getProactivityState().thinkCooldownUntil!) - currentNow).toBe(
      360 * 60_000,
    )

    // User interactive turn resets silent counter & thinkCooldownUntil while leaving check cadence untouched
    await engine.onUserInteractiveTurn()
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(0)
    expect(m3Store.getProactivityState().thinkCooldownUntil).toBeUndefined()
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(30)
    expect(m3Store.getCompanionMeta().checkIntervalMinutes).toBe(30)

    // Feedback exponential cooldown: 2h -> 6h -> 24h
    await engine.recordFeedback('mtr_1', 'dismissed')
    const w1 = m3Store.getProactivityState().topicWeights.mtr_1!
    const c1 = Date.parse(m3Store.getProactivityState().matterCooldowns.mtr_1!) - currentNow
    expect(w1).toBeLessThan(1)
    expect(c1).toBe(2 * 60 * 60_000)

    await engine.recordFeedback('mtr_1', 'dismissed')
    const c2 = Date.parse(m3Store.getProactivityState().matterCooldowns.mtr_1!) - currentNow
    expect(c2).toBe(6 * 60 * 60_000)

    await engine.recordFeedback('mtr_1', 'dismissed')
    const c3 = Date.parse(m3Store.getProactivityState().matterCooldowns.mtr_1!) - currentNow
    expect(c3).toBe(24 * 60 * 60_000)

    // Matter in cooldown blocks non-fastPath signal
    const blockedThink = vi.fn(async () => ({ decision: 'notify' as const, summary: 's', text: 't' }))
    const cooldownEngine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => currentNow,
      think: blockedThink,
    })
    const gated = await cooldownEngine.runCycle({
      kind: 'manual_check',
      signals: [
        {
          id: 'sig_m1',
          kind: 'global_source',
          matterId: 'mtr_1',
          signalHash: 'hash_m1',
          title: 'Repeated',
          summary: 'Still waiting',
          urgency: 'normal',
          fastPath: false,
          observedAt: new Date(currentNow).toISOString(),
        } satisfies ObservedSignal,
      ],
    })
    expect(gated.reason).toBe('matter_cooldown')
    expect(blockedThink).toHaveBeenCalledTimes(0)

    const wBeforeAct = m3Store.getProactivityState().topicWeights.mtr_1!
    await engine.recordFeedback('mtr_1', 'acted')
    const wAfterAct = m3Store.getProactivityState().topicWeights.mtr_1!
    expect(wAfterAct).toBeCloseTo(wBeforeAct + 0.15)
    expect(m3Store.getProactivityState().matterCooldowns.mtr_1).toBeUndefined()

    await engine.recordFeedback('mtr_1', 'snoozed')
    const weightAfterSnooze = m3Store.getProactivityState().topicWeights.mtr_1!
    expect(m3Store.getProactivityState().matterCooldowns.mtr_1).toBeDefined()
    expect(weightAfterSnooze).toBeCloseTo(wAfterAct)

    await engine.recordFeedback('mtr_1', 'resolved')
    expect(m3Store.getProactivityState().matterCooldowns.mtr_1).toBeUndefined()
  })
})

describe('CatchupManager sleep/restart detection, checkpoint resume, and honesty invariant', () => {
  it('detects sleep clock drift (>= 3m) and cold-restart gap (>= 2m) and honors globalBgProactiveEnabled isolation', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    let nowMs = Date.parse('2026-12-24T04:00:00.000Z')
    const collectSpy = vi.fn(async () => ({ items: [], bySource: {} }))

    const manager = new CatchupManager({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: collectSpy,
      now: () => nowMs,
    })

    // Cold restart with no prior timestamp -> skipped
    const bootNoGap = await manager.checkRestartGapOnBoot()
    expect(bootNoGap.status).toBe('skipped_no_gap')

    // Gap < 2m -> skipped
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastCleanActiveAt: new Date(nowMs - 60_000).toISOString(),
    }))
    expect((await manager.checkRestartGapOnBoot()).status).toBe('skipped_no_gap')

    // Gap >= 2m -> triggers cold_restart, global sources skipped since globalBgProactiveEnabled === false
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastCleanActiveAt: new Date(nowMs - 2 * 60_000).toISOString(),
    }))
    const coldRes = await manager.checkRestartGapOnBoot()
    expect(coldRes.status).toBe('completed_silent')
    expect(coldRes.checkpoint?.reason).toBe('cold_restart')
    expect(coldRes.checkpoint?.completed).toBe(true)
    expect(coldRes.noticeText).toBeNull()
    expect(companion.delivered).toHaveLength(0)
    expect(collectSpy).toHaveBeenCalledTimes(0)

    // Sleep drift >= 3m triggers sleep_wake
    manager.startMonitor()
    nowMs += 3 * 60_000 + 1000
    const sleepRes = await manager.tickMonitor()
    expect(sleepRes?.checkpoint?.reason).toBe('sleep_wake')
    manager.stopMonitor()
  })

  it('persists checkpoint after each item, resumes strictly from pending items, and never claims all clear when incomplete/failed', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const nowMs = Date.parse('2026-12-24T04:00:00.000Z')
    const executedKeys: string[] = []
    const ac = new AbortController()

    const manager = new CatchupManager({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getSentinelEnv: () => tmp.env,
      now: () => nowMs,
      buildItems: () => [
        { key: 'item_1', kind: 'commitment_probe', label: 'crawler.log 检查', status: 'pending' },
        { key: 'item_2', kind: 'due_reminders', label: '到期提醒检查', status: 'pending' },
        { key: 'item_3', kind: 'deferred_notices', label: '静默通知汇总', status: 'pending' },
      ],
      executeItem: async (item) => {
        executedKeys.push(item.key)
        if (item.key === 'item_1') {
          ac.abort()
        }
        return { findings: [], cursor: { checked: item.key } }
      },
    })

    const firstRun = await manager.runOrResumeCatchup('cold_restart', { signal: ac.signal })
    expect(firstRun.status).toBe('interrupted')
    expect(executedKeys).toEqual(['item_1'])

    const persisted = m3Store.getProactivityState().activeCatchupCheckpoint!
    expect(persisted.completed).toBe(false)
    expect(persisted.items.map((i) => i.status)).toEqual(['done', 'pending', 'pending'])

    const partialSummary = formatCatchupSummary(persisted, [])
    expect(partialSummary).not.toBeNull()
    expect(partialSummary!).not.toMatch(/没有异常|无异常|一切正常|all clear/i)
    expect(partialSummary!).toContain('crawler.log 检查')
    expect(partialSummary!).toContain('到期提醒检查')
    expect(partialSummary!).toContain('静默通知汇总')

    // Resume: item_1 MUST NOT re-execute!
    const resumedRun = await manager.runOrResumeCatchup('cold_restart')
    expect(resumedRun.status).toBe('completed_silent')
    expect(executedKeys).toEqual(['item_1', 'item_2', 'item_3'])
    expect(resumedRun.noticeText).toBeNull()
    expect(companion.delivered).toHaveLength(0)

    const finalCp = m3Store.getProactivityState().activeCatchupCheckpoint!
    expect(finalCp.completed).toBe(true)
    expect(finalCp.items.every((i) => i.status === 'done')).toBe(true)
  })

  it('marks throwing item as failed, reports honestly without forbidden all-clear phrases, and delivers aggregated notice', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const nowMs = Date.parse('2026-12-24T04:00:00.000Z')

    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: undefined,
      recentSignalHashes: {
        stale_hash: new Date(nowMs - 25 * 60 * 60_000).toISOString(),
        fresh_hash: new Date(nowMs - 60_000).toISOString(),
      },
    }))

    const manager = new CatchupManager({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getSentinelEnv: () => tmp.env,
      now: () => nowMs,
      buildItems: () => [
        { key: 'ok_1', kind: 'commitment_probe', label: '日志检查', status: 'pending' },
        { key: 'fail_2', kind: 'global_source', label: 'DSH 源扫描', status: 'pending' },
      ],
      executeItem: async (item) => {
        if (item.key === 'fail_2') {
          throw new Error('disk timeout')
        }
        return {
          findings: [
            {
              key: 'finding_err_1',
              kind: 'commitment_probe',
              label: '日志检查',
              summary: 'ERROR [ERR-TEST-B2] summary_text overflow',
              urgency: 'high',
            },
          ],
          cursor: { ok: true },
        }
      },
    })

    const res = await manager.runOrResumeCatchup('sleep_wake')
    expect(res.status).toBe('completed_notified')
    expect(res.checkpoint?.items.map((i) => i.status)).toEqual(['done', 'failed'])
    expect(res.noticeText).not.toBeNull()
    expect(res.noticeText!).not.toMatch(/没有异常|无异常|一切正常|all clear/i)
    expect(res.noticeText!).toContain('日志检查')
    expect(res.noticeText!).toContain('DSH 源扫描')
    expect(res.noticeText!).toContain('disk timeout')
    expect(companion.delivered).toHaveLength(1)

    // Catch-up records lastProactiveAt and finding dedup hashes while pruning >24h entries
    const proStateAfter = m3Store.getProactivityState()
    expect(proStateAfter.lastProactiveAt).toBe(res.checkpoint!.updatedAt)
    expect(proStateAfter.recentSignalHashes.stale_hash).toBeUndefined()
    expect(proStateAfter.recentSignalHashes.fresh_hash).toBeDefined()
    expect(Object.keys(proStateAfter.recentSignalHashes).length).toBe(2)

    const skippedCp: CatchupCheckpoint = {
      runId: 'cp_skip',
      reason: 'cold_restart',
      startedAt: '2026-12-24T04:00:00.000Z',
      updatedAt: '2026-12-24T04:01:00.000Z',
      windowStart: '2026-12-24T03:00:00.000Z',
      windowEnd: '2026-12-24T04:00:00.000Z',
      completed: true,
      items: [
        { key: 'a', kind: 'k', label: '已查项目', status: 'done' },
        { key: 'b', kind: 'k', label: '跳过项目', status: 'skipped', error: 'unconsented' },
      ],
    }
    const skippedSummary = formatCatchupSummary(skippedCp, [] as CatchupFinding[])
    expect(skippedSummary).not.toBeNull()
    expect(skippedSummary!).not.toMatch(/没有异常|无异常|一切正常|all clear/i)
    expect(skippedSummary!).toContain('跳过项目')
  })

  it('wires MemoryEngine cleanly for memory_update_only think decisions without notifying', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const memory = new MemoryEngine({ m3Store })
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      proactiveContactLevel: 'active',
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    const companion = makeFakeCompanion(m3Store)
    const nowMs = Date.parse('2026-12-24T04:00:00.000Z')

    const engine = new ProactivityEngine({
      m3Store,
      memory,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => nowMs,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_mem_1',
            sourceId: 'dsh',
            sourceRef: 'dsh:s_mem_1',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Finished migration',
            summary: 'User already resolved issue in Codex',
          },
        ],
        bySource: {},
      }),
      think: async () => ({
        decision: 'memory_update_only',
        memoryNote: {
          title: 'Migration resolved',
          summary: 'Detected completion in session logs',
        },
        tokensUsed: 120,
      }),
    })

    const res = await engine.runCycle({ kind: 'heartbeat' })
    expect(res.outcome).toBe('memory_updated')
    expect(companion.delivered).toHaveLength(0)
    expect(m3Store.getProactivityState().unreadCount).toBe(0)
    const memories = await memory.listMemories({ layer: 'episodic', status: 'active' })
    expect(memories.some((m) => m.title === 'Migration resolved')).toBe(true)
  })

  it('executes whitelisted readonly git in Stage 4, rejects non-whitelisted git, times out think cleanly, and scopes catch-up global scans to consented sources (limit 50)', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const nowMs = Date.parse('2026-12-24T04:00:00.000Z')
    const runSpy = vi.fn(async () => ({
      exitCode: 0,
      signal: null,
      stdout: ' M src/crawler.ts\n',
      stderr: '',
      timedOut: false,
      aborted: false,
    }))
    const runner = { run: runSpy } as unknown as SubprocessRunner

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      runner,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => nowMs,
      thinkTimeoutMs: 25,
      think: async ({ signal }) =>
        new Promise<ThinkOutput>((resolve) => {
          const timer = setTimeout(() => resolve({ decision: 'notify', summary: 'late', text: 'late' }), 200)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            resolve({ decision: 'silent', tokensUsed: 0 })
          })
        }),
    })

    const okGit = await engine.verifyReadonly({
      id: 'sig_git_ok',
      kind: 'global_source',
      targetWorkspace: tmp.projectDir,
      verifyGitArgv: ['git', 'status', '--porcelain'],
      signalHash: 'h_git_ok',
      title: 'Check git',
      summary: 'Check working tree',
      urgency: 'normal',
      fastPath: false,
      observedAt: new Date(nowMs).toISOString(),
    })
    expect(okGit.confirmed).toBe(true)
    expect(okGit.evidence).toContain('src/crawler.ts')
    expect(runSpy).toHaveBeenCalledWith(
      expect.objectContaining({ argv: ['git', 'status', '--porcelain'] }),
    )

    runSpy.mockClear()
    const badGit = await engine.verifyReadonly({
      id: 'sig_git_bad',
      kind: 'global_source',
      targetWorkspace: tmp.projectDir,
      verifyGitArgv: ['git', 'push', 'origin', 'main'],
      signalHash: 'h_git_bad',
      title: 'Bad git',
      summary: 'Should fail',
      urgency: 'normal',
      fastPath: false,
      observedAt: new Date(nowMs).toISOString(),
    })
    expect(badGit.confirmed).toBe(false)
    expect(runSpy).not.toHaveBeenCalled()

    const timedOutRes = await engine.runCycle({
      kind: 'manual_check',
      signals: [
        {
          id: 'sig_timeout',
          kind: 'global_source',
          signalHash: 'h_timeout',
          title: 'Slow think',
          summary: 'Triggers timeout',
          urgency: 'normal',
          fastPath: false,
          observedAt: new Date(nowMs).toISOString(),
        },
      ],
    })
    expect(timedOutRes.outcome).toBe('silent')
    expect(timedOutRes.reason).toBe('think_error')
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(0)
    expect(Object.keys(m3Store.getProactivityState().recentSignalHashes)).toHaveLength(0)
    expect(companion.delivered).toHaveLength(0)

    // Fast-path task_event still delivers at budget >= 100% (0 LLM tokens!)
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      proactiveTokensByDate: { '2026-12-24': 300_000 },
    }))
    const taskRes = await engine.runCycle({
      kind: 'task_event',
      cardId: 'tc_done',
      status: 'completed',
      summary: 'Patch ready',
    })
    expect(taskRes.outcome).toBe('notified')
    expect(taskRes.thinkCalled).toBe(false)
    expect(taskRes.tokensUsed).toBe(0)

    // CatchupManager scans only consented global sources with limit 50 when globalBgProactiveEnabled=true
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      sourceConsent: { dsh: true, codex: false, agy: false, github: true, folder: false },
    }))
    const scanned: Array<{ sourceIds: readonly string[]; limit?: number }> = []
    const manager = new CatchupManager({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getSentinelEnv: () => tmp.env,
      now: () => nowMs,
      collectConsentedSources: async (opts) => {
        scanned.push({ sourceIds: opts.sourceIds, limit: opts.limit })
        return { items: [], bySource: {} }
      },
    })
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      activeCatchupCheckpoint: undefined,
      lastCleanActiveAt: new Date(nowMs - 5 * 60_000).toISOString(),
    }))
    const catchupRes = await manager.checkRestartGapOnBoot()
    expect(catchupRes.status).toBe('completed_silent')
    expect(scanned).toEqual([
      { sourceIds: ['dsh'], limit: 50 },
      { sourceIds: ['github'], limit: 50 },
    ])
  })
})

describe('Fix Round 1 regressions', () => {
  const baseNowMs = Date.parse('2026-12-24T04:00:00.000Z') // 12:00 Asia/Shanghai

  it('Fix #2a: defers workspace_file_tail cursor commit when blocked by isUserActive so errors are never lost', async () => {
    const tmp = await makeTempEnv()
    const logFile = path.join(tmp.projectDir, 'logs', 'active.log')
    await fs.writeFile(logFile, 'INFO boot ok\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    let userActive = false
    const cmt = makeCommitment({
      id: 'cmt_defer',
      targetWorkspace: tmp.projectDir,
      triggerSpec: {
        conditionSummary: 'Watch active.log errors',
        keywords: ['FATAL'],
        probe: { kind: 'workspace_file_tail', targetWorkspace: tmp.projectDir, fileGlobs: ['logs/active.log'] },
      },
    })
    await m3Store.table('commitments').put(cmt.id, cmt)

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => userActive,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
    })

    // Baseline clean scan advances cursor past 'INFO boot ok\n'
    expect((await engine.runCycle({ kind: 'heartbeat' })).reason).toBe('no_signal')
    const baselineOffset = m3Store.table('commitments').get(cmt.id)!.triggerSpec.probe!.lastByteOffset!

    // Append FATAL while user is actively typing -> blocked, cursor MUST NOT advance!
    userActive = true
    await fs.appendFile(logFile, 'FATAL db connection dropped\n', 'utf8')
    const blocked = await engine.runCycle({ kind: 'heartbeat' })
    expect(blocked.reason).toBe('user_active')
    expect(companion.delivered).toHaveLength(0)
    expect(m3Store.table('commitments').get(cmt.id)!.triggerSpec.probe!.lastByteOffset).toBe(baselineOffset)

    // User becomes idle -> next cycle re-reads the FATAL line, delivers notice, and advances cursor
    userActive = false
    const delivered = await engine.runCycle({ kind: 'heartbeat' })
    expect(delivered.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(1)
    expect(companion.delivered[0]!.text).toContain('FATAL')
    expect(m3Store.table('commitments').get(cmt.id)!.triggerSpec.probe!.lastByteOffset!).toBeGreaterThan(
      baselineOffset,
    )
  })

  it('Fix #2b: delivers all concurrent fast-path commitment alerts without dropping the 2nd', async () => {
    const tmp = await makeTempEnv()
    const log1 = path.join(tmp.projectDir, 'logs', 'one.log')
    const log2 = path.join(tmp.projectDir, 'logs', 'two.log')
    await fs.writeFile(log1, 'ERROR first failure\n', 'utf8')
    await fs.writeFile(log2, 'ERROR second failure\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    await m3Store.table('commitments').put(
      'cmt_fp_1',
      makeCommitment({
        id: 'cmt_fp_1',
        statement: 'Watch one.log',
        targetWorkspace: tmp.projectDir,
        triggerSpec: {
          conditionSummary: 'one.log errors',
          keywords: ['ERROR'],
          probe: { kind: 'workspace_file_tail', targetWorkspace: tmp.projectDir, fileGlobs: ['logs/one.log'] },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_fp_2',
      makeCommitment({
        id: 'cmt_fp_2',
        statement: 'Watch two.log',
        targetWorkspace: tmp.projectDir,
        triggerSpec: {
          conditionSummary: 'two.log errors',
          keywords: ['ERROR'],
          probe: { kind: 'workspace_file_tail', targetWorkspace: tmp.projectDir, fileGlobs: ['logs/two.log'] },
        },
      }),
    )

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
    })

    const res = await engine.runCycle({ kind: 'heartbeat' })
    expect(res.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(2)
    expect(companion.delivered.map((d) => d.text).join('\n')).toContain('first failure')
    expect(companion.delivered.map((d) => d.text).join('\n')).toContain('second failure')
    expect(m3Store.getProactivityState().unreadCount).toBe(2)
  })

  it('Fix #6: records recentSignalHashes when think() returns silent so identical signals do not re-burn tokens', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const think = vi.fn<() => Promise<ThinkOutput>>(async () => ({
      decision: 'silent',
      tokensUsed: 150,
    }))
    const signal: ObservedSignal = {
      id: 'sig_same',
      kind: 'global_source',
      signalHash: 'same_hash_1',
      title: 'Unchanged item',
      summary: 'Nothing new',
      urgency: 'normal',
      fastPath: false,
      observedAt: new Date(baseNowMs).toISOString(),
    }

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
      think,
    })

    expect((await engine.runCycle({ kind: 'manual_check', signals: [signal] })).reason).toBe('think_silent')
    expect(think).toHaveBeenCalledTimes(1)
    const second = await engine.runCycle({ kind: 'manual_check', signals: [signal] })
    expect(second.reason).toBe('duplicate_signal')
    expect(second.thinkCalled).toBe(false)
    expect(think).toHaveBeenCalledTimes(1)
  })

  it('Fix #8: deduplicates repeated quiet-hour deferNotification calls for the same signal', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const deferNotification = vi.fn(async () => {})
    const quietNowMs = Date.parse('2026-12-23T17:00:00.000Z') // 01:00 Asia/Shanghai

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      deferNotification,
      now: () => quietNowMs,
    })

    const trigger = {
      kind: 'task_event' as const,
      cardId: 'tc_q1',
      status: 'failed' as const,
      summary: 'Nightly build failed',
    }
    expect((await engine.runCycle(trigger)).outcome).toBe('deferred')
    expect((await engine.runCycle(trigger)).outcome).toBe('deferred')
    expect(deferNotification).toHaveBeenCalledTimes(1)
  })

  it('Fix #4 & #7: preserves checkpoint/deferred items when delivery fails, retries cleanly without re-running done items, and redacts secrets in findings and errors', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const companion = makeFakeCompanion(m3Store)
    const markDeferredDelivered = vi.fn(async () => {})
    let shouldFailDelivery = true
    companion.deliverProactiveNotice.mockImplementation(async (opts) => {
      if (shouldFailDelivery) {
        throw new Error('companion session not live')
      }
      companion.delivered.push(opts)
      return { sessionId: 'cmp_test', unreadCount: 1 }
    })

    const secretToken = 'sk-proj-1234567890abcdefghijklmnop'
    const runSpy = vi.fn(async () => ({
      findings: [],
      cursor: { done: true },
    }))

    const manager = new CatchupManager({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getSentinelEnv: () => tmp.env,
      now: () => baseNowMs,
      peekDeferredNotifications: () => [
        {
          id: 'dfn_1',
          kind: 'companion:task_event',
          title: 'Alert',
          summary: `Token leaked ${secretToken}`,
        },
      ],
      markDeferredDelivered,
      buildItems: () => [
        { key: 'deferred_1', kind: 'deferred_notices', label: '积压通知', status: 'pending' },
        { key: 'fail_1', kind: 'custom_err', label: '异常项', status: 'pending' },
      ],
      executeItem: async (item) => {
        if (item.key === 'deferred_1') {
          await runSpy()
          return {
            cursor: { deferredIds: ['dfn_1'] },
            findings: [
              {
                key: 'f_1',
                kind: 'deferred_notice',
                label: 'Alert',
                summary: `Detected secret ${secretToken}`,
              },
            ],
          }
        }
        throw new Error(`upstream rejected ${secretToken}`)
      },
    })

    await expect(manager.runOrResumeCatchup('cold_restart')).rejects.toThrow('companion session not live')
    expect(markDeferredDelivered).not.toHaveBeenCalled()
    const afterFail = m3Store.getProactivityState().activeCatchupCheckpoint!
    expect(afterFail.completed).toBe(false)
    expect(JSON.stringify(afterFail)).not.toContain(secretToken)
    expect(afterFail.items[1]!.error).not.toContain(secretToken)

    // Retry succeeds without re-running completed deferred_1 item
    shouldFailDelivery = false
    const retried = await manager.runOrResumeCatchup('cold_restart')
    expect(retried.status).toBe('completed_notified')
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(markDeferredDelivered).toHaveBeenCalledWith(['dfn_1'])
    expect(m3Store.getProactivityState().activeCatchupCheckpoint!.completed).toBe(true)
    expect(companion.delivered).toHaveLength(1)
    expect(companion.delivered[0]!.text).not.toContain(secretToken)
    expect(retried.noticeText).not.toContain(secretToken)
  })

  it('Fix #1, #3 & #5: wires companion heartbeat scheduler respecting currentHeartbeatMinutes, toggles cleanly on mode switch, and isolates M2/M3 events & deferred notifications', async () => {
    const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-m3-svc-'))
    tempDirs.push(tempHome)
    const dshHome = path.join(tempHome, '.dsh')
    await fs.mkdir(dshHome, { recursive: true })

    const makeMockStorageDomain = () => ({
      async open(spec: any) {
        const tables = new Map<string, Map<string, unknown>>()
        return {
          table(name: string) {
            let map = tables.get(name)
            if (!map) {
              map = new Map()
              tables.set(name, map)
            }
            const schema = spec.tables?.[name]?.valueSchema
            return {
              get: (k: string) => (map!.has(k) ? structuredClone(map!.get(k)) : undefined),
              entries: () => Array.from(map!.entries(), ([k, v]) => [k, structuredClone(v)]),
              async put(k: string, v: unknown) {
                const parsed = schema ? schema.parse(structuredClone(v)) : structuredClone(v)
                map!.set(k, structuredClone(parsed))
              },
              async update(k: string, fn: (cur: unknown) => unknown) {
                const cur = map!.get(k)
                if (cur === undefined) throw new Error(`Missing ${k}`)
                const next = fn(structuredClone(cur))
                const parsed = schema ? schema.parse(structuredClone(next)) : structuredClone(next)
                map!.set(k, structuredClone(parsed))
                return structuredClone(parsed)
              },
              async delete(k: string) {
                return map!.delete(k)
              },
            }
          },
          async close() {},
        }
      },
    })

    const ctx = new Context()
    const createdAgents = new Map<string, any>()
    const followups: Array<{ sessionId: string; msg: any }> = []
    ctx.provide('storageDomain', makeMockStorageDomain() as any)
    ctx.provide('homePaths', { resolveDshHome: () => dshHome } as any)
    ctx.provide('agents', {
      async create(opts: any) {
        const sessionId = opts.sessionId
        const agentCtx = new Context()
        const agent = {
          id: sessionId,
          status: 'idle',
          session: { id: sessionId, header: { origin: opts.meta?.origin, cwd: opts.meta?.cwd } },
          async followup(msg: any) {
            followups.push({ sessionId, msg })
          },
          async inject() {},
          async dispose() {},
        }
        createdAgents.set(sessionId, agent)
        await opts.setup?.(agentCtx)
        return { agent, dispose: async () => { createdAgents.delete(sessionId) } }
      },
      async resume(opts: any) {
        return this.create(opts)
      },
      get: (id: string) => createdAgents.get(id),
    } as any)

    const svc = new DafeiyuService(ctx)
    await (svc as any)[Symbol.for('cordis.init')]()
    try {
      // Activate a companion segment so companion runtime owns notifications
      const ensured = await svc.companion.ensureActiveSession()
      expect(ensured.segment).not.toBeNull()

      // Fix #1 (updated for M3.5): periodic heartbeat strictly honors meta.checkIntervalMinutes
      // (never stretched by proactivityState.currentHeartbeatMinutes silent backoff) & due commitments
      await svc.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        checkIntervalMinutes: 30,
      }))
      await svc.m3Store.updateProactivityState((cur) => ({
        ...cur,
        currentHeartbeatMinutes: 30,
      }))
      const dueCmt = makeCommitment({
        id: 'cmt_sched',
        statement: 'Check scheduled commitment',
        triggerSpec: {
          conditionSummary: 'Due now',
          checkIntervalMinutes: 5,
          dueAt: new Date(baseNowMs - 1000).toISOString(),
        },
      })
      await svc.m3Store.table('commitments').put(dueCmt.id, dueCmt)
      const cycleSpy = vi.spyOn(svc.proactivity, 'runCycle').mockResolvedValue({
        outcome: 'silent',
        reason: 'no_signal',
        thinkCalled: false,
        tokensUsed: 0,
        signalsObserved: 0,
        signalsPassedTriage: 0,
      })

      ;(svc as any).lastCompanionHeartbeatAt = baseNowMs
      await svc.tickCompanionProactivity(baseNowMs + 29 * 60_000)
      expect(cycleSpy).toHaveBeenCalledWith({ kind: 'commitment_check', commitmentId: 'cmt_sched' })
      expect(cycleSpy).not.toHaveBeenCalledWith({ kind: 'heartbeat' })

      cycleSpy.mockClear()
      await svc.tickCompanionProactivity(baseNowMs + 30 * 60_000)
      expect(cycleSpy).toHaveBeenCalledWith({ kind: 'heartbeat' })

      // Backoff in currentHeartbeatMinutes=60 must NOT stretch heartbeat cadence
      await svc.m3Store.updateProactivityState((cur) => ({
        ...cur,
        currentHeartbeatMinutes: 60,
      }))
      cycleSpy.mockClear()
      ;(svc as any).lastCompanionHeartbeatAt = baseNowMs
      await svc.tickCompanionProactivity(baseNowMs + 30 * 60_000)
      expect(cycleSpy).toHaveBeenCalledWith({ kind: 'heartbeat' })

      // Explicit meta.checkIntervalMinutes=60 delays +30m and triggers at +60m
      await svc.m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        checkIntervalMinutes: 60,
      }))
      cycleSpy.mockClear()
      ;(svc as any).lastCompanionHeartbeatAt = baseNowMs
      await svc.tickCompanionProactivity(baseNowMs + 30 * 60_000)
      expect(cycleSpy).not.toHaveBeenCalledWith({ kind: 'heartbeat' })
      await svc.tickCompanionProactivity(baseNowMs + 60 * 60_000)
      expect(cycleSpy).toHaveBeenCalledWith({ kind: 'heartbeat' })

      // Fix #3: Trigger skips dot-companion watcher in companion mode, routes to proactivity
      const launchSpy = vi.spyOn(svc as any, 'launchWatcherRun')
      await svc.watcherStore.update(SEEDED_WATCHER_IDS.dotCompanion, {
        mode: 'auto',
        triggers: ['agent_idle'],
      })
      await svc.updateSettings({ proactive: { enabled: true } })
      cycleSpy.mockClear()
      ;(svc as any).handleTriggerEvent({ kind: 'agent_idle', sourceId: 'dsh', refId: 'ext_1' })
      expect(cycleSpy).toHaveBeenCalledWith({
        kind: 'event',
        event: { kind: 'agent_idle', sourceId: 'dsh', refId: 'ext_1' },
      })
      expect(launchSpy).not.toHaveBeenCalled()

      // Fix #3: task.completed suppresses legacy panel sink in companion mode
      const sinkSpy = vi
        .spyOn(svc.sinkDispatcher, 'dispatch')
        .mockResolvedValue({ delivered: [], errors: [] })
      await (svc as any).handleTaskManagerEvent({
        kind: 'task.completed',
        card: {
          id: 'tc_iso',
          title: 'Iso Task',
          description: '',
          status: 'done',
          priority: 'normal',
          engine: 'dsh',
          origin: 'manual',
          isCandidate: false,
          followUpCount: 0,
          createdAt: new Date(baseNowMs).toISOString(),
          updatedAt: new Date(baseNowMs).toISOString(),
          tags: [],
        },
        run: { origin: 'user', resultSummary: 'ok' },
      })
      expect(sinkSpy).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'task.completed' }),
        expect.objectContaining({ includePanel: false }),
      )

      // Fix #3: flushDeferred skips companion-prefixed deferrals while draining legacy M2 deferrals
      const seg = await svc.segments.ensureActiveSegment()
      await svc.store.table('deferred_notifications').put('dfn_m3', {
        id: 'dfn_m3',
        kind: 'companion:task_event',
        title: 'M3 deferred',
        summary: 'Should stay for CatchupManager',
        wakeSteward: true,
        createdAt: new Date(baseNowMs).toISOString(),
      })
      await svc.store.table('deferred_notifications').put('dfn_m2', {
        id: 'dfn_m2',
        kind: 'task.completed',
        title: 'M2 deferred',
        summary: 'Legacy steward summary',
        wakeSteward: true,
        createdAt: new Date(baseNowMs).toISOString(),
      })
      await svc.flushDeferred()
      expect(svc.store.table('deferred_notifications').get('dfn_m3')!.deliveredAt).toBeUndefined()
      expect(svc.store.table('deferred_notifications').get('dfn_m2')!.deliveredAt).toBeDefined()
      expect(followups.some((f) => f.sessionId === seg.sessionId && JSON.stringify(f.msg).includes('M3 deferred'))).toBe(false)

      // Fix #5: setCompanionMode toggles catchup monitor & companion heartbeat timer
      const stopCatchupSpy = vi.spyOn(svc.catchup, 'stopMonitor')
      const startCatchupSpy = vi.spyOn(svc.catchup, 'startMonitor')
      await svc.setCompanionMode('legacy_m2')
      expect(stopCatchupSpy).toHaveBeenCalledTimes(1)
      expect((svc as any).companionHeartbeatTimer).toBeNull()
      cycleSpy.mockClear()
      await svc.tickCompanionProactivity(baseNowMs + 120 * 60_000)
      expect(cycleSpy).not.toHaveBeenCalled()

      await svc.setCompanionMode('companion')
      expect(startCatchupSpy).toHaveBeenCalledTimes(1)
      expect((svc as any).companionHeartbeatTimer).not.toBeNull()
    } finally {
      await svc.stop()
    }
  })

  it('Fix Round 2: does not record hashes, commit cursors, or increment silent streak on transient think() errors/timeouts, allowing clean retry', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    const companion = makeFakeCompanion(m3Store)
    const cmt = makeCommitment({
      id: 'cmt_retry_src',
      statement: 'Watch dsh updates',
      triggerSpec: {
        conditionSummary: 'Summarize non-keyword dsh items',
        sourceIds: ['dsh'],
        probe: { kind: 'activity_sources' },
      },
    })
    await m3Store.table('commitments').put(cmt.id, cmt)

    const collectConsentedSources = vi.fn(async () => ({
      items: [
        {
          id: 'act_retry_1',
          sourceId: 'dsh',
          sourceRef: 'dsh:retry_1',
          timestamp: new Date(baseNowMs).toISOString(),
          title: 'Important refactor ready',
          summary: 'Needs triage',
        },
      ],
      bySource: {},
    }))

    let attempt = 0
    const think = vi.fn(async (): Promise<ThinkOutput> => {
      attempt += 1
      if (attempt === 1) {
        throw new Error('429 rate limited')
      }
      return {
        decision: 'notify',
        summary: 'Refactored',
        text: 'Retry succeeded',
        tokensUsed: 90,
      }
    })

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources,
      now: () => baseNowMs,
      think,
    })

    const first = await engine.runCycle({ kind: 'heartbeat' })
    expect(first.outcome).toBe('silent')
    expect(first.reason).toBe('think_error')
    expect(first.thinkCalled).toBe(true)
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(0)
    expect(Object.keys(m3Store.getProactivityState().recentSignalHashes)).toHaveLength(0)
    expect(m3Store.table('commitments').get(cmt.id)!.lastCheckedAt).toBeUndefined()
    expect(companion.delivered).toHaveLength(0)

    const retry = await engine.runCycle({ kind: 'heartbeat' })
    expect(retry.outcome).toBe('notified')
    expect(retry.thinkCalled).toBe(true)
    expect(think).toHaveBeenCalledTimes(2)
    expect(companion.delivered).toHaveLength(1)
    expect(companion.delivered[0]!.text).toBe('Retry succeeded')
    expect(m3Store.table('commitments').get(cmt.id)!.lastCheckedAt).toBeDefined()
    expect(Object.keys(m3Store.getProactivityState().recentSignalHashes)).toHaveLength(1)
  })

  it('drains quiet-hour companion: deferred notifications after quiet hours end, redacts secrets, and keeps them undelivered on delivery error', async () => {
    const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-m3-qh-'))
    tempDirs.push(tempHome)
    const dshHome = path.join(tempHome, '.dsh')
    await fs.mkdir(dshHome, { recursive: true })

    const makeMockStorageDomain = () => ({
      async open(spec: any) {
        const tables = new Map<string, Map<string, unknown>>()
        return {
          table(name: string) {
            let map = tables.get(name)
            if (!map) {
              map = new Map()
              tables.set(name, map)
            }
            const schema = spec.tables?.[name]?.valueSchema
            return {
              get: (k: string) => (map!.has(k) ? structuredClone(map!.get(k)) : undefined),
              entries: () => Array.from(map!.entries(), ([k, v]) => [k, structuredClone(v)]),
              async put(k: string, v: unknown) {
                const parsed = schema ? schema.parse(structuredClone(v)) : structuredClone(v)
                map!.set(k, structuredClone(parsed))
              },
              async update(k: string, fn: (cur: unknown) => unknown) {
                const cur = map!.get(k)
                if (cur === undefined) throw new Error(`Missing ${k}`)
                const next = fn(structuredClone(cur))
                const parsed = schema ? schema.parse(structuredClone(next)) : structuredClone(next)
                map!.set(k, structuredClone(parsed))
                return structuredClone(parsed)
              },
              async delete(k: string) {
                return map!.delete(k)
              },
            }
          },
          async close() {},
        }
      },
    })

    const ctx = new Context()
    const createdAgents = new Map<string, any>()
    ctx.provide('storageDomain', makeMockStorageDomain() as any)
    ctx.provide('homePaths', { resolveDshHome: () => dshHome } as any)
    ctx.provide('agents', {
      async create(opts: any) {
        const sessionId = opts.sessionId
        const agentCtx = new Context()
        const agent = {
          id: sessionId,
          status: 'idle',
          session: { id: sessionId, header: { origin: opts.meta?.origin, cwd: opts.meta?.cwd } },
          async followup() {},
          async inject() {},
          async dispose() {},
        }
        createdAgents.set(sessionId, agent)
        await opts.setup?.(agentCtx)
        return { agent, dispose: async () => { createdAgents.delete(sessionId) } }
      },
      async resume(opts: any) {
        return this.create(opts)
      },
      get: (id: string) => createdAgents.get(id),
    } as any)

    const svc = new DafeiyuService(ctx)
    await (svc as any)[Symbol.for('cordis.init')]()

    try {
      await svc.companion.ensureActiveSession()
      await svc.updateSettings({
        timezone: 'Asia/Shanghai',
        quietHours: { start: '23:00', end: '08:00' },
        redactionPatterns: ['MY_CUSTOM_SECRET_[0-9]+'],
      })

      await svc.store.table('deferred_notifications').put('dfn_qh_1', {
        id: 'dfn_qh_1',
        kind: 'companion:task_event',
        title: 'Task finished',
        summary: 'Token MY_CUSTOM_SECRET_999 leaked',
        wakeSteward: true,
        createdAt: '2026-12-23T16:30:00.000Z',
      })
      await svc.store.table('deferred_notifications').put('dfn_qh_2', {
        id: 'dfn_qh_2',
        kind: 'companion:proactive',
        title: 'Follow-up ready',
        summary: 'Ready for review',
        wakeSteward: true,
        createdAt: '2026-12-23T17:00:00.000Z',
      })

      const deliverSpy = vi
        .spyOn(svc.companion, 'deliverProactiveNotice')
        .mockRejectedValueOnce(new Error('transient send failure'))
        .mockResolvedValueOnce({ sessionId: 'cmp_1', unreadCount: 1 })

      // 1) Inside quiet hours (01:00 Asia/Shanghai) -> must NOT drain
      const quietNowMs = Date.parse('2026-12-23T17:00:00.000Z')
      await svc.tickCompanionProactivity(quietNowMs)
      expect(deliverSpy).not.toHaveBeenCalled()
      expect(svc.store.table('deferred_notifications').get('dfn_qh_1')?.deliveredAt).toBeUndefined()
      expect(svc.store.table('deferred_notifications').get('dfn_qh_2')?.deliveredAt).toBeUndefined()

      // 2) Outside quiet hours (09:00 Asia/Shanghai), delivery throws -> MUST remain undelivered
      const awakeNowMs = Date.parse('2026-12-24T01:00:00.000Z')
      await svc.tickCompanionProactivity(awakeNowMs)
      expect(deliverSpy).toHaveBeenCalledTimes(1)
      expect(svc.store.table('deferred_notifications').get('dfn_qh_1')?.deliveredAt).toBeUndefined()
      expect(svc.store.table('deferred_notifications').get('dfn_qh_2')?.deliveredAt).toBeUndefined()

      // 3) Retry succeeds -> delivers ONE redacted notice and marks deliveredAt
      await svc.tickCompanionProactivity(awakeNowMs + 60_000)
      expect(deliverSpy).toHaveBeenCalledTimes(2)
      const callArg = deliverSpy.mock.calls[1]![0]
      expect(callArg.text).not.toContain('MY_CUSTOM_SECRET_999')
      expect(callArg.text).toContain('Task finished')
      expect(callArg.text).toContain('Follow-up ready')
      expect(svc.store.table('deferred_notifications').get('dfn_qh_1')?.deliveredAt).toBeDefined()
      expect(svc.store.table('deferred_notifications').get('dfn_qh_2')?.deliveredAt).toBeDefined()

      // 4) Subsequent tick does NOT re-deliver
      await svc.tickCompanionProactivity(awakeNowMs + 120_000)
      expect(deliverSpy).toHaveBeenCalledTimes(2)

      // Finding 6: createAndDispatchAttention passes includePanel: !companionActive
      const sinkSpy = vi
        .spyOn(svc.sinkDispatcher, 'dispatch')
        .mockResolvedValue({ delivered: [], errors: [] })

      await (svc as any).createAndDispatchAttention({
        kind: 'recovery_needed',
        title: 'Check needed',
        summary: 'Companion active',
      })
      expect(sinkSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'attention.opened', title: 'Check needed' }),
        expect.objectContaining({ includePanel: false }),
      )

      await svc.setCompanionMode('legacy_m2')
      await (svc as any).createAndDispatchAttention({
        kind: 'recovery_needed',
        title: 'Check needed legacy',
        summary: 'Companion inactive',
      })
      expect(sinkSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'attention.opened', title: 'Check needed legacy' }),
        expect.objectContaining({ includePanel: true }),
      )
    } finally {
      await svc.stop()
    }
  })

  it('scopes manual check think context to the target commitment and defines clear verify_readonly vs notify prompt policy', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { ...cur.sourceConsent, codex: true },
    }))
    const companion = makeFakeCompanion(m3Store)

    await m3Store.table('commitments').put(
      'cmt_log',
      makeCommitment({
        id: 'cmt_log',
        statement: '持续关注 cmcc-crawler 的 logs/crawler.log',
        targetWorkspace: tmp.projectDir,
        triggerSpec: {
          conditionSummary: 'logs/crawler.log 超长报错',
          probe: {
            kind: 'workspace_file_tail',
            targetWorkspace: tmp.projectDir,
            fileGlobs: ['logs/crawler.log'],
          },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_sources',
      makeCommitment({
        id: 'cmt_sources',
        statement: '长期关注 Codex 工作进展',
        triggerSpec: {
          conditionSummary: '出现反复报错或任务停滞时提醒',
          sourceIds: ['codex'],
          keywords: [],
          probe: { kind: 'activity_sources' },
        },
      }),
    )

    const seenContexts: string[] = []
    const seenCommitments: string[][] = []
    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_err',
            sourceId: 'codex',
            sourceRef: 'codex:err-1',
            timestamp: '2026-12-24T04:00:00.000Z',
            title: 'repeated_error',
            summary: '支付回调连续 4 次 ECONNRESET 落库失败',
          },
        ],
        bySource: {},
      }),
      think: async ({ contextText, commitments }) => {
        seenContexts.push(contextText)
        seenCommitments.push(commitments.map((c) => c.id))
        return {
          decision: 'notify',
          summary: '支付回调连续报错',
          text: '支付回调入库服务连续 4 次 ECONNRESET 报错，需尽快处理。',
          urgency: 'high',
          tokensUsed: 250,
        }
      },
      now: () => Date.parse('2026-12-24T04:05:00.000Z'),
    })

    const res = await engine.runManualCheck({ commitmentId: 'cmt_sources' })
    expect(res.findings).toHaveLength(1)
    expect(seenCommitments).toEqual([['cmt_sources']])
    expect(seenContexts[0]).toContain('长期关注 Codex 工作进展')
    expect(seenContexts[0]).not.toContain('logs/crawler.log')

    const sysPrompt = buildProactiveThinkSystemPrompt('balanced')
    expect(sysPrompt).toContain('verify_readonly')
    expect(sysPrompt).toContain('targetWorkspace')
    expect(sysPrompt).toContain('notify')
    expect(sysPrompt).toContain('silent')
  })

  it('marks all Stage 3 budgetCandidates in recentSignalHashes after multi-signal notify and logs quiet check on deduped second cycle', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      checkIntervalMinutes: 15,
      proactiveContactLevel: 'balanced',
      sourceConsent: { ...cur.sourceConsent, codex: true, agy: true },
    }))
    const companion = makeFakeCompanion(m3Store)
    let nowMs = Date.parse('2026-12-28T06:00:00.000Z')
    const thinkSpy = vi.fn(async () => ({
      decision: 'notify' as const,
      summary: '发现连续报错与停滞任务',
      text: '支付对账连续报错且订单归档任务停滞超 3 小时。',
      urgency: 'high' as const,
      tokensUsed: 380,
    }))

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_normal',
            sourceId: 'codex',
            sourceRef: 'codex:r11-normal',
            timestamp: '2026-12-28T05:55:00.000Z',
            title: '样式微调',
            summary: '按钮间距微调完成，单测全部通过。',
          },
          {
            id: 'act_err',
            sourceId: 'codex',
            sourceRef: 'codex:r11-err',
            timestamp: '2026-12-28T05:56:00.000Z',
            title: '支付对账重复报错',
            summary: '连续 5 次抛出 ETIMEDOUT 写入失败，阻塞结算。',
          },
          {
            id: 'act_stall',
            sourceId: 'agy',
            sourceRef: 'agy:r11-stall',
            timestamp: '2026-12-28T05:57:00.000Z',
            title: '归档迁移停滞',
            summary: '核心迁移脚本卡住停滞 3.5 小时无输出。',
          },
        ],
        bySource: {},
      }),
      think: thinkSpy,
      now: () => nowMs,
    })

    // Cycle 1: notifies once for BOTH urgent signals, marks BOTH hashes
    const c1 = await engine.runCycle({ kind: 'heartbeat' })
    expect(c1.outcome).toBe('notified')
    expect(c1.thinkCalled).toBe(true)
    expect(companion.delivered).toHaveLength(1)
    expect(Object.keys(m3Store.getProactivityState().recentSignalHashes)).toHaveLength(2)

    // Cycle 2 (after 25 min, even past global cooldown): BOTH signals are deduped -> 0 tokens, no duplicate push, quiet timeline logged
    nowMs += 25 * 60_000
    const c2 = await engine.runCycle({ kind: 'heartbeat' })
    expect(c2.outcome).toBe('silent')
    expect(c2.reason).toBe('below_contact_threshold') // only act_normal (low urgency) remains after act_err & act_stall dedup!
    expect(c2.thinkCalled).toBe(false)
    expect(c2.tokensUsed).toBe(0)
    expect(thinkSpy).toHaveBeenCalledTimes(1)
    expect(companion.delivered).toHaveLength(1)
    expect(m3Store.table('timeline_events').list().some((e) => e.kind === 'check_completed_quiet')).toBe(true)
  })
})
