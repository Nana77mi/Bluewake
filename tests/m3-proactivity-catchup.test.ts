import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getProactiveBudgetStatus,
  recordProactiveTokens,
} from '../src/host/budget.js'
import {
  CatchupManager,
  formatCatchupSummary,
  type CatchupFinding,
} from '../src/host/catchup.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import {
  ProactivityEngine,
  isAllowedReadonlyGitArgv,
  validateProbeFileGlobs,
  type ObservedSignal,
  type ThinkOutput,
} from '../src/host/proactivity.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import type { SubprocessRunner } from '../src/host/subprocess.js'
import { M3_DEFAULTS } from '../src/shared/constants.js'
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

  it('doubles heartbeat on 5 consecutive silent think cycles (capped at 360m), resets on user turn, and adapts feedback cooldown/weights', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateProactivityState(() =>
      createDefaultProactivityState({ currentHeartbeatMinutes: 30 }),
    )
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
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
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(60)
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-24']).toBe(2500)

    // Verify cap at 360m
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      consecutiveSilentCount: 4,
      currentHeartbeatMinutes: 240,
    }))
    await engine.runCycle({ kind: 'heartbeat' })
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(360)

    // User interactive turn resets counter & heartbeat to 30m
    await engine.onUserInteractiveTurn()
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(0)
    expect(m3Store.getProactivityState().currentHeartbeatMinutes).toBe(30)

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
        return { findings: [], cursor: { ok: true } }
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
    expect(timedOutRes.reason).toBe('think_silent')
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
