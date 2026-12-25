import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS, M3_DEFAULTS } from '../src/shared/constants.js'
import {
  createDefaultProactivityState,
  type CommitmentItem,
  type CompanionCard,
  type MatterItem,
  type TimelineEvent,
} from '../src/shared/m3-schemas.js'
import type { ActivityItem } from '../src/shared/schemas.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import {
  appendTimelineEvent,
  buildActivityView,
  computeNextCheckAt,
  ensureTimelineBackfilled,
} from '../src/host/activity-view.js'
import { AutonomousTokenBudgetCoordinator } from '../src/host/budget.js'
import {
  ProactivityEngine,
  type ObservedSignal,
  type ThinkOutput,
} from '../src/host/proactivity.js'

const BANNED_JARGON_RE =
  /\b0\s*Tokens?\b|本地预筛|\bStage(?:\s*\d+)?\b|\bTier(?:\s*\d+)?\b|\bSHA-?256\b|\bJaccard\b|\bWatcher\b|\bAgentKB\b|五层记忆|分段/i

function createStore(): M3Store {
  return new M3Store(createInMemoryM3Domain())
}

function makeCommitment(overrides: Partial<CommitmentItem> & { id: string }): CommitmentItem {
  const now = '2026-12-25T10:00:00.000Z'
  return {
    actor: 'user_asked',
    statement: '盯着 build.log 报错',
    kind: 'watch_condition',
    triggerSpec: {
      conditionSummary: '发现 error 或 panic 时通知我',
      checkIntervalMinutes: 30,
    },
    state: 'active',
    actionPolicy: 'notify_only',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function makeMatter(overrides: Partial<MatterItem> & { id: string }): MatterItem {
  const now = '2026-12-25T10:00:00.000Z'
  return {
    title: '盯着 build.log 报错',
    summary: '持续关注构建日志错误',
    state: 'active',
    linkedTaskCardIds: [],
    linkedCommitmentIds: [],
    linkedSourceRefs: [],
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('activity-view: follow-up deduplication', () => {
  it('merges Commitment + Matter linked via matterId, linkedCommitmentIds, and same-workspace Jaccard >= 0.65 into single FollowUpViewItem entries', async () => {
    const store = createStore()
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z')

    // 1. Primary link via commitment.matterId
    const m1 = makeMatter({
      id: 'mat_1',
      title: '关注 CI 构建失败',
      summary: '等待 CI 跑完并关注报错',
      projectId: 'proj-alpha',
    })
    const c1 = makeCommitment({
      id: 'cmt_1',
      matterId: 'mat_1',
      statement: '帮我盯着 CI 构建失败了提醒我',
      projectId: 'proj-alpha',
    })

    // 2. Primary link via matter.linkedCommitmentIds
    const m2 = makeMatter({
      id: 'mat_2',
      title: '等待上游 API 修复',
      summary: '第三方接口恢复后继续',
      linkedCommitmentIds: ['cmt_2'],
      state: 'waiting_external',
    })
    const c2 = makeCommitment({
      id: 'cmt_2',
      statement: '盯着上游 API 恢复情况',
      triggerSpec: {
        conditionSummary: '接口返回 200 后提醒',
        reminderPolicy: { checkIntervalMinutes: 15 },
      },
    })

    // 3. Unlinked fuzzy fallback: same normalized targetWorkspace + Jaccard >= 0.65
    const m3 = makeMatter({
      id: 'mat_3',
      title: '盯着 server.log 里的 error 报错',
      summary: '观察 server.log 是否出现 error',
      targetWorkspace: 'D:\\projects\\AppOne\\',
    })
    const c3 = makeCommitment({
      id: 'cmt_3',
      statement: '盯着 server.log 里的 error 报错',
      targetWorkspace: 'd:/projects/appone',
    })

    // 4. Standalone open matter in same workspace with dissimilar text (must stay standalone)
    const m4 = makeMatter({
      id: 'mat_4',
      title: '整理下周产品发布清单',
      summary: '梳理灰度发布步骤与回滚预案',
      targetWorkspace: 'd:/projects/appone',
      state: 'blocked',
    })

    // 5. Same title as c5, but DIFFERENT project/workspace -> must NOT fuzzy merge
    const m5 = makeMatter({
      id: 'mat_5',
      title: '盯着 test.log 错误输出',
      summary: '检查 test.log',
      projectId: 'proj-other',
    })
    const c5 = makeCommitment({
      id: 'cmt_5',
      statement: '盯着 test.log 错误输出',
      projectId: 'proj-alpha',
    })

    // 6. Closed matter & fulfilled commitment should not appear in active view
    const mDone = makeMatter({ id: 'mat_done', title: '已完成事项', state: 'done' })
    const cFulfilled = makeCommitment({ id: 'cmt_done', state: 'fulfilled' })

    for (const m of [m1, m2, m3, m4, m5, mDone]) {
      await store.table('matters').put(m.id, m)
    }
    for (const c of [c1, c2, c3, c5, cFulfilled]) {
      await store.table('commitments').put(c.id, c)
    }

    const view = buildActivityView(store, { timezone: 'Asia/Shanghai', nowMs, language: 'zh' })

    expect(view.followUps).toHaveLength(4)
    const byId = new Map(view.followUps.map((f) => [f.id, f]))

    expect(byId.get('cmt_1')?.linkedMatterId).toBe('mat_1')
    expect(byId.get('cmt_1')?.title).toBe('关注 CI 构建失败')

    expect(byId.get('cmt_2')?.linkedMatterId).toBe('mat_2')
    expect(byId.get('cmt_2')?.checkIntervalMinutes).toBe(15)

    expect(byId.get('cmt_3')?.linkedMatterId).toBe('mat_3')
    expect(byId.get('cmt_5')?.linkedMatterId).toBeUndefined()

    // m1, m2, m3 were consumed; only m4 and m5 remain standalone
    expect(view.standaloneMatters.map((m) => m.id).sort()).toEqual(['mat_4', 'mat_5'])
    expect(view.standaloneMatters.every((m) => m.kind === 'matter')).toBe(true)
  })

  it('enforces the 0.65 Jaccard boundary for unlinked same-workspace Commitment + Matter pairs', async () => {
    const store = createStore()
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z')

    // Above threshold (~0.67 >= 0.65, non-identical):
    // statement tokens: {app, log, 检查, 错误, 误日, 日志} (6)
    // title tokens:     {app, log, 检查, 错误} (4) -> 4/6 = 0.6667
    const mAbove = makeMatter({
      id: 'mat_above',
      title: '检查 app.log 错误',
      summary: '等待构建完成并核对错误',
      projectId: 'proj-boundary',
    })
    const cAbove = makeCommitment({
      id: 'cmt_above',
      statement: '检查 app.log 错误日志',
      projectId: 'proj-boundary',
    })

    // Below threshold (~0.57 < 0.65) in the same workspace:
    // statement tokens: {worker, log, 检查, 报错, 错和, 和重, 重试} (7)
    // title tokens:     {worker, log, 检查, 报错} (4) -> 4/7 = 0.5714
    const mBelow = makeMatter({
      id: 'mat_below',
      title: '检查 worker.log 报错',
      summary: '监控 worker.log 里的警告',
      projectId: 'proj-boundary',
    })
    const cBelow = makeCommitment({
      id: 'cmt_below',
      statement: '检查 worker.log 报错和重试',
      projectId: 'proj-boundary',
    })

    await store.table('matters').put(mAbove.id, mAbove)
    await store.table('matters').put(mBelow.id, mBelow)
    await store.table('commitments').put(cAbove.id, cAbove)
    await store.table('commitments').put(cBelow.id, cBelow)

    const view = buildActivityView(store, { timezone: 'Asia/Shanghai', nowMs, language: 'zh' })
    const byId = new Map(view.followUps.map((f) => [f.id, f]))

    expect(byId.get('cmt_above')?.linkedMatterId).toBe('mat_above')
    expect(byId.get('cmt_below')?.linkedMatterId).toBeUndefined()
    expect(view.standaloneMatters.map((m) => m.id)).toEqual(['mat_below'])
  })
})

describe('activity-view: computeNextCheckAt & quiet hours contract', () => {
  it('never defers nextCheckAt for quiet hours and marks nextCheckInQuietHours=true when due inside quiet hours', async () => {
    const store = createStore()
    // 2026-12-25 23:30:00 Asia/Shanghai (UTC+8) === 2026-12-25T15:30:00.000Z
    const nowMs = Date.parse('2026-12-25T15:30:00.000Z')

    // Direct function check: 23:30 + 30 min = 00:00 (2026-12-25T16:00:00.000Z), NOT 08:00!
    const nextIso = computeNextCheckAt({
      lastCheckedAt: '2026-12-25T15:30:00.000Z',
      intervalMinutes: 30,
      nowMs,
    })
    expect(nextIso).toBe('2026-12-25T16:00:00.000Z')

    // When lastCheckedAt is in the past beyond interval, schedules from nowMs + interval
    const nextFromStale = computeNextCheckAt({
      lastCheckedAt: '2026-12-25T14:00:00.000Z',
      intervalMinutes: 30,
      nowMs,
    })
    expect(nextFromStale).toBe('2026-12-25T16:00:00.000Z')

    // When lastCheckedAt + interval is still in the future, preserves cadence
    const nextFromRecent = computeNextCheckAt({
      lastCheckedAt: '2026-12-25T15:20:00.000Z',
      intervalMinutes: 30,
      nowMs,
    })
    expect(nextFromRecent).toBe('2026-12-25T15:50:00.000Z')

    await store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      checkIntervalMinutes: 30,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
    }))
    await store.updateProactivityState((cur) => ({
      ...cur,
      lastGlobalCheckAt: '2026-12-25T15:30:00.000Z',
    }))

    const cActive = makeCommitment({
      id: 'cmt_quiet',
      lastCheckedAt: '2026-12-25T15:30:00.000Z',
      triggerSpec: {
        conditionSummary: '发现异常提醒',
        checkIntervalMinutes: 30,
      },
    })
    const cPaused = makeCommitment({
      id: 'cmt_paused',
      state: 'paused',
      lastCheckedAt: '2026-12-25T15:30:00.000Z',
    })
    await store.table('commitments').put(cActive.id, cActive)
    await store.table('commitments').put(cPaused.id, cPaused)

    const view = buildActivityView(store, { timezone: 'Asia/Shanghai', nowMs })
    expect(view.globalCheck.nextCheckAt).toBe('2026-12-25T16:00:00.000Z')
    expect(view.globalCheck.nextCheckInQuietHours).toBe(true)

    const activeView = view.followUps.find((f) => f.id === 'cmt_quiet')
    expect(activeView?.nextCheckAt).toBe('2026-12-25T16:00:00.000Z')
    expect(activeView?.nextCheckInQuietHours).toBe(true)

    const pausedView = view.followUps.find((f) => f.id === 'cmt_paused')
    expect(pausedView?.nextCheckAt).toBeUndefined()
    expect(pausedView?.nextCheckInQuietHours).toBe(false)
  })
})

describe('activity-view: timeline aggregation and zero engineering jargon', () => {
  it('aggregates 6 same-day no_new_signals quiet checks into 1 quiet_check_aggregate while keeping valuable events visible and jargon-free', async () => {
    const store = createStore()
    // 2026-12-25 18:00:00 Asia/Shanghai
    const nowMs = Date.parse('2026-12-25T10:00:00.000Z')

    const quietTimes = [
      '2026-12-25T03:00:00.000Z',
      '2026-12-25T04:00:00.000Z',
      '2026-12-25T05:00:00.000Z',
      '2026-12-25T06:00:00.000Z',
      '2026-12-25T07:00:00.000Z',
      '2026-12-25T08:00:00.000Z',
    ]

    for (let i = 0; i < quietTimes.length; i += 1) {
      const ev: TimelineEvent = {
        id: `evt_q_${i}`,
        kind: 'check_completed_quiet',
        title: '0 Token 本地预筛 Stage 1 无信号',
        sourceLabel: 'Watcher 后台',
        silentReason: 'no_new_signals',
        notifiedUser: false,
        createdAt: quietTimes[i]!,
      }
      await store.table('timeline_events').put(ev.id, ev)
    }

    const valuableToday: TimelineEvent[] = [
      {
        id: 'evt_created',
        kind: 'commitment_created',
        title: '开始关注 build.log 异常',
        sourceLabel: '来自这段对话',
        notifiedUser: true,
        createdAt: '2026-12-25T02:30:00.000Z',
      },
      {
        id: 'evt_finding',
        kind: 'proactive_finding',
        title: '发现测试套件有一个用例失败',
        detail: 'tests/auth.test.ts 超时',
        sourceLabel: '后台检查',
        notifiedUser: true,
        createdAt: '2026-12-25T06:30:00.000Z',
      },
      {
        id: 'evt_deferred',
        kind: 'proactive_deferred',
        title: '有一条构想已暂缓，免打扰时段结束后再提醒',
        sourceLabel: '后台检查',
        silentReason: 'quiet_hours',
        notifiedUser: false,
        createdAt: '2026-12-25T07:30:00.000Z',
      },
      {
        id: 'evt_quiet_hours_check',
        kind: 'check_completed_quiet',
        title: '免打扰时段内已记录发现，稍后提醒',
        sourceLabel: '后台检查',
        silentReason: 'quiet_hours',
        notifiedUser: false,
        createdAt: '2026-12-25T08:30:00.000Z',
      },
    ]

    const yesterdayEvent: TimelineEvent = {
      id: 'evt_yday',
      kind: 'task_finished',
      title: '依赖检查任务已完成',
      sourceLabel: '后台任务',
      notifiedUser: true,
      createdAt: '2026-12-24T10:00:00.000Z',
    }

    for (const ev of [...valuableToday, yesterdayEvent]) {
      await store.table('timeline_events').put(ev.id, ev)
    }

    const cmt = makeCommitment({
      id: 'cmt_jargon',
      lastCheckOutcome: 'AgentKB Stage 2 Tier 1 SHA-256 0 Token 本地预筛无新变化',
      lastSilentReason: 'no_new_signals',
    })
    const cmtOrdinary = makeCommitment({
      id: 'cmt_ordinary',
      statement: 'Fix prettier config',
      lastCheckOutcome: 'Checked multistage build and staged files',
      lastSilentReason: 'no_new_signals',
    })
    await store.table('commitments').put(cmt.id, cmt)
    await store.table('commitments').put(cmtOrdinary.id, cmtOrdinary)

    await store.table('timeline_events').put('evt_agentkb', {
      id: 'evt_agentkb',
      kind: 'proactive_finding',
      title: 'AgentKB 索引已更新',
      detail: 'AgentKB 内部同步完成',
      sourceLabel: 'AgentKB',
      notifiedUser: true,
      createdAt: '2026-12-25T09:00:00.000Z',
    })
    await store.table('timeline_events').put('evt_ordinary_words', {
      id: 'evt_ordinary_words',
      kind: 'task_finished',
      title: 'Fix prettier config',
      detail: 'Check staged changes in frontier module',
      sourceLabel: 'backstage sync',
      notifiedUser: true,
      createdAt: '2026-12-25T09:15:00.000Z',
    })

    await store.updateProactivityState((cur) => ({
      ...cur,
      lastGlobalCheckOutcome: 'AgentKB Stage 1 0 Token 本地预筛无异常',
      lastGlobalSilentReason: 'no_new_signals',
    }))

    const viewZh = buildActivityView(store, {
      timezone: 'Asia/Shanghai',
      nowMs,
      language: 'zh',
    })

    const todayGroup = viewZh.timelineGroups.find((g) => g.dayKey === 'today')
    expect(todayGroup).toBeDefined()
    // 1 aggregated quiet check + 6 individual valuable events = 7 items
    expect(todayGroup!.items).toHaveLength(7)

    const agg = todayGroup!.items.find((item) => item.kind === 'quiet_check_aggregate')
    expect(agg).toBeDefined()
    expect(agg!.aggregatedCount).toBe(6)
    expect(agg!.aggregatedTimes).toHaveLength(6)
    expect(agg!.aggregatedTimes![0]).toBe('2026-12-25T08:00:00.000Z')
    expect(agg!.createdAt).toBe('2026-12-25T08:00:00.000Z')
    expect(agg!.title).toContain('6')

    expect(todayGroup!.items.some((item) => item.id === 'evt_finding')).toBe(true)
    expect(todayGroup!.items.some((item) => item.id === 'evt_deferred')).toBe(true)
    expect(todayGroup!.items.some((item) => item.id === 'evt_created')).toBe(true)
    expect(todayGroup!.items.some((item) => item.id === 'evt_quiet_hours_check')).toBe(true)

    const ydayGroup = viewZh.timelineGroups.find((g) => g.dayKey === 'yesterday')
    expect(ydayGroup?.items.map((i) => i.id)).toEqual(['evt_yday'])

    // Verify zero engineering jargon across all view outputs (including detail & globalCheck.lastOutcome)
    for (const group of viewZh.timelineGroups) {
      for (const item of group.items) {
        expect(item.title).not.toMatch(BANNED_JARGON_RE)
        expect(item.sourceLabel).not.toMatch(BANNED_JARGON_RE)
        if (item.detail) {
          expect(item.detail).not.toMatch(BANNED_JARGON_RE)
        }
      }
    }
    for (const followUp of viewZh.followUps) {
      if (followUp.lastCheckOutcome) {
        expect(followUp.lastCheckOutcome).not.toMatch(BANNED_JARGON_RE)
      }
    }
    if (viewZh.globalCheck.lastOutcome) {
      expect(viewZh.globalCheck.lastOutcome).not.toMatch(BANNED_JARGON_RE)
    }

    // Verify AgentKB event was sanitized and ordinary English words were preserved untouched
    const agentKbItem = todayGroup!.items.find((item) => item.id === 'evt_agentkb')
    expect(agentKbItem?.title).not.toContain('AgentKB')
    expect(agentKbItem?.detail).toBeUndefined()
    expect(agentKbItem?.sourceLabel).not.toContain('AgentKB')

    const ordinaryItem = todayGroup!.items.find((item) => item.id === 'evt_ordinary_words')
    expect(ordinaryItem?.title).toBe('Fix prettier config')
    expect(ordinaryItem?.detail).toBe('Check staged changes in frontier module')
    expect(ordinaryItem?.sourceLabel).toBe('backstage sync')

    const ordinaryFollowUp = viewZh.followUps.find((f) => f.id === 'cmt_ordinary')
    expect(ordinaryFollowUp?.title).toBe('Fix prettier config')
    expect(ordinaryFollowUp?.lastCheckOutcome).toBe('Checked multistage build and staged files')

    const viewEn = buildActivityView(store, {
      timezone: 'Asia/Shanghai',
      nowMs,
      language: 'en',
    })
    const aggEn = viewEn.timelineGroups
      .find((g) => g.dayKey === 'today')
      ?.items.find((i) => i.kind === 'quiet_check_aggregate')
    expect(aggEn?.title).toBe('Checked 6 times, no issues found')
  })
})

describe('activity-view: FIFO pruning and idempotent legacy backfill', () => {
  it('prunes events older than 30 days and caps total events at 200', async () => {
    const store = createStore()
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z')
    const dayMs = 86_400_000

    // Seed 2 events older than 30 days
    for (let i = 0; i < 2; i += 1) {
      await store.table('timeline_events').put(`old_${i}`, {
        id: `old_${i}`,
        kind: 'check_completed_quiet',
        title: `旧记录 ${i}`,
        sourceLabel: '后台检查',
        silentReason: 'no_new_signals',
        notifiedUser: false,
        createdAt: new Date(nowMs - (M3_DEFAULTS.timelineRetentionDays + 2 + i) * dayMs).toISOString(),
      })
    }

    // Seed 202 recent events within 30 days
    for (let i = 0; i < 202; i += 1) {
      await store.table('timeline_events').put(`rec_${i}`, {
        id: `rec_${i}`,
        kind: 'check_completed_quiet',
        title: `近期记录 ${i}`,
        sourceLabel: '后台检查',
        silentReason: 'no_new_signals',
        notifiedUser: false,
        createdAt: new Date(nowMs - (205 - i) * 60_000).toISOString(),
      })
    }

    const appended = await appendTimelineEvent(
      store,
      {
        kind: 'proactive_finding',
        title: '发现一条新动态',
        sourceLabel: '后台检查',
        notifiedUser: true,
        createdAt: new Date(nowMs).toISOString(),
      },
      nowMs,
    )

    const all = store.table('timeline_events').list()
    expect(all.length).toBe(M3_DEFAULTS.timelineMaxEvents)
    expect(all.some((e) => e.id === 'old_0' || e.id === 'old_1')).toBe(false)
    expect(all.some((e) => e.id === appended.id)).toBe(true)
    // Oldest of the 202 seeded recent events should have been evicted
    expect(all.some((e) => e.id === 'rec_0')).toBe(false)
    expect(all.some((e) => e.id === 'rec_1')).toBe(false)
    expect(all.some((e) => e.id === 'rec_2')).toBe(false)
    expect(all.some((e) => e.id === 'rec_201')).toBe(true)
  })

  it('backfills timeline idempotently once from legacy commitments, matters, and companion_cards', async () => {
    const store = createStore()

    await store.table('commitments').put(
      'cmt_legacy',
      makeCommitment({
        id: 'cmt_legacy',
        statement: '持续关注部署日志',
        matterId: 'mat_linked',
        createdAt: '2026-12-24T09:00:00.000Z',
        updatedAt: '2026-12-24T09:00:00.000Z',
      }),
    )
    await store.table('matters').put(
      'mat_linked',
      makeMatter({
        id: 'mat_linked',
        title: '持续关注部署日志',
        linkedCommitmentIds: ['cmt_legacy'],
        createdAt: '2026-12-24T09:00:00.000Z',
      }),
    )
    await store.table('matters').put(
      'mat_solo',
      makeMatter({
        id: 'mat_solo',
        title: '等待接口权限审批',
        state: 'waiting_external',
        createdAt: '2026-12-23T09:00:00.000Z',
      }),
    )
    const card: CompanionCard = {
      id: 'card_legacy',
      kind: 'proactive_notice',
      sessionId: 'seg_1',
      title: '提醒：构建日志出现警告',
      summary: '有 2 个依赖即将弃用',
      status: 'open',
      payload: {},
      createdAt: '2026-12-25T08:00:00.000Z',
    }
    await store.table('companion_cards').put(card.id, card)

    const insertedFirst = await ensureTimelineBackfilled(store)
    expect(insertedFirst).toBeGreaterThanOrEqual(3)
    expect(insertedFirst).toBeLessThanOrEqual(20)

    const eventsAfterFirst = store.table('timeline_events').list()
    expect(eventsAfterFirst.length).toBe(insertedFirst)
    for (const ev of eventsAfterFirst) {
      expect(ev.title).not.toMatch(BANNED_JARGON_RE)
      expect(ev.sourceLabel).not.toMatch(BANNED_JARGON_RE)
    }

    // Second call must be a no-op returning 0
    const insertedSecond = await ensureTimelineBackfilled(store)
    expect(insertedSecond).toBe(0)
    expect(store.table('timeline_events').list()).toHaveLength(insertedFirst)
  })
})

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function makeTempEnv() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-m35-proact-'))
  tempDirs.push(base)
  const homeDir = path.join(base, 'home')
  const dshHome = path.join(homeDir, '.dsh')
  const workspaceRoot = path.join(base, 'projects')
  const projectDir = path.join(workspaceRoot, 'bluewake')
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

function makeDecoupledCommitment(overrides: Partial<CommitmentItem> & { id: string }): CommitmentItem {
  const nowIso = '2026-12-25T04:00:00.000Z'
  return {
    actor: 'user_asked',
    statement: '跟进后台日志异常',
    kind: 'watch_condition',
    state: 'active',
    actionPolicy: 'notify_only',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
    triggerSpec: {
      conditionSummary: '发现异常时提醒',
      ...overrides.triggerSpec,
    },
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('ProactivityEngine decoupled scheduling, 3-tier urgency, and quiet hours', () => {
  const daytimeMs = Date.parse('2026-12-25T04:00:00.000Z') // 12:00 Asia/Shanghai
  const quietNightMs = Date.parse('2026-12-25T15:30:00.000Z') // 23:30 Asia/Shanghai

  it('decouples checkIntervalMinutes from proactiveContactLevel, drops low signals at 0 tokens, and backs off only thinkCooldownUntil after 5 silent Stage 3 cycles', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      checkIntervalMinutes: 15,
      proactiveContactLevel: 'quiet',
      globalBgProactiveEnabled: true,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    await m3Store.updateProactivityState(() =>
      createDefaultProactivityState({ currentHeartbeatMinutes: 15 }),
    )
    const companion = makeFakeCompanion(m3Store)
    let nowMs = daytimeMs
    let seq = 0

    const routineItems: ActivityItem[] = [
      {
        id: 'act_low_1',
        sourceId: 'dsh',
        sourceRef: 'dsh:low_1',
        timestamp: new Date(nowMs).toISOString(),
        title: 'Refactored helper formatting',
        summary: 'Minor cleanup in UI spacing',
      },
    ]

    const think = vi.fn<() => Promise<ThinkOutput>>(async () => ({
      decision: 'silent',
      tokensUsed: 120,
    }))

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
        items: routineItems,
        bySource: {},
      }),
      now: () => nowMs,
      think,
    })

    // 1. Routine non-error global_source is low urgency -> dropped at 0 Token under quiet
    const quietDrop = await engine.runCycle({ kind: 'heartbeat' })
    expect(quietDrop.outcome).toBe('silent')
    expect(quietDrop.reason).toBe('below_contact_threshold')
    expect(quietDrop.thinkCalled).toBe(false)
    expect(think).toHaveBeenCalledTimes(0)

    const afterDropState = m3Store.getProactivityState()
    expect(afterDropState.lastGlobalCheckAt).toBe(new Date(daytimeMs).toISOString())
    expect(afterDropState.nextGlobalCheckAt).toBe(
      new Date(daytimeMs + 15 * 60_000).toISOString(),
    )
    expect(afterDropState.lastGlobalSilentReason).toBe('below_contact_threshold')
    expect(afterDropState.lastGlobalCheckOutcome).toBeDefined()
    expect(afterDropState.lastGlobalCheckOutcome!).not.toMatch(BANNED_JARGON_RE)

    // 2. Under balanced, low signal is still dropped at 0 Token; stalled/error global_source passes as normal
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      proactiveContactLevel: 'balanced',
    }))
    const balancedLowDrop = await engine.runCycle({ kind: 'heartbeat' })
    expect(balancedLowDrop.reason).toBe('below_contact_threshold')
    expect(think).toHaveBeenCalledTimes(0)

    // 3. Under active, low signals pass Stage 2; 5 consecutive silent Stage 3 cycles back off thinkCooldownUntil
    //    WITHOUT ever mutating checkIntervalMinutes or currentHeartbeatMinutes
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      proactiveContactLevel: 'active',
    }))
    for (let i = 0; i < 5; i += 1) {
      nowMs += 15 * 60_000
      seq += 1
      routineItems.splice(0, routineItems.length, {
        id: `act_s_${seq}`,
        sourceId: 'dsh',
        sourceRef: `dsh:s_${seq}`,
        timestamp: new Date(nowMs).toISOString(),
        title: `Routine progress ${seq}`,
        summary: 'Working normally',
      })
      const cycle = await engine.runCycle({ kind: 'heartbeat' })
      expect(cycle.thinkCalled).toBe(true)
    }

    expect(think).toHaveBeenCalledTimes(5)
    const stateAfter5 = m3Store.getProactivityState()
    expect(stateAfter5.consecutiveSilentCount).toBe(5)
    expect(stateAfter5.thinkCooldownUntil).toBeDefined()
    expect(Date.parse(stateAfter5.thinkCooldownUntil!)).toBeGreaterThan(nowMs)
    expect(m3Store.getCompanionMeta().checkIntervalMinutes).toBe(15)
    expect(stateAfter5.currentHeartbeatMinutes).toBe(15)
    expect(stateAfter5.nextGlobalCheckAt).toBe(new Date(nowMs + 15 * 60_000).toISOString())

    // Next check 15m later still runs (updates lastGlobalCheckAt/nextGlobalCheckAt) but skips LLM during thinkCooldownUntil
    const checkDuringCooldownMs = nowMs + 15 * 60_000
    nowMs = checkDuringCooldownMs
    seq += 1
    routineItems.splice(0, routineItems.length, {
      id: `act_s_${seq}`,
      sourceId: 'dsh',
      sourceRef: `dsh:s_${seq}`,
      timestamp: new Date(nowMs).toISOString(),
      title: `Routine progress ${seq}`,
      summary: 'Still working normally',
    })
    const cooled = await engine.runCycle({ kind: 'heartbeat' })
    expect(cooled.thinkCalled).toBe(false)
    expect(cooled.outcome).toBe('silent')
    expect(m3Store.getProactivityState().lastGlobalCheckAt).toBe(
      new Date(checkDuringCooldownMs).toISOString(),
    )
    expect(m3Store.getProactivityState().nextGlobalCheckAt).toBe(
      new Date(checkDuringCooldownMs + 15 * 60_000).toISOString(),
    )

    // Stage 3 notify threshold: under quiet, a model-returned urgency:'normal' notify is silenced
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      proactiveContactLevel: 'quiet',
    }))
    await engine.onUserInteractiveTurn()
    expect(m3Store.getProactivityState().thinkCooldownUntil).toBeUndefined()
    expect(m3Store.getProactivityState().consecutiveSilentCount).toBe(0)

    await m3Store.table('commitments').put(
      'cmt_err_src',
      makeDecoupledCommitment({
        id: 'cmt_err_src',
        triggerSpec: {
          conditionSummary: '关注进展',
          sourceIds: ['dsh'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: false,
      sourceConsent: { ...cur.sourceConsent, dsh: true },
    }))
    routineItems.splice(0, routineItems.length, {
      id: 'act_cmt_err',
      sourceId: 'dsh',
      sourceRef: 'dsh:cmt_err',
      timestamp: new Date(nowMs).toISOString(),
      title: 'Build timeout detected',
      summary: 'Checking retry status',
    })
    think.mockResolvedValueOnce({
      decision: 'notify',
      summary: '构建超时提示',
      text: '检测到一次构建超时',
      urgency: 'normal',
      tokensUsed: 80,
    })
    const thresholdBlocked = await engine.runCycle({ kind: 'heartbeat' })
    expect(thresholdBlocked.thinkCalled).toBe(true)
    expect(thresholdBlocked.outcome).toBe('silent')
    expect(thresholdBlocked.reason).toBe('below_contact_threshold')
    expect(companion.delivered).toHaveLength(0)

    // Timeline entries are natural language without jargon
    const events = m3Store.table('timeline_events').list()
    expect(events.length).toBeGreaterThan(0)
    for (const ev of events) {
      expect(ev.title).not.toMatch(BANNED_JARGON_RE)
      expect(ev.sourceLabel).not.toMatch(BANNED_JARGON_RE)
    }
  })

  it('enforces Gate 7 daily_message_cap while never blocking task_event or high-urgency priority commitments', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      proactiveContactLevel: 'active',
      dailyProactiveMessageCap: 2,
    }))
    const companion = makeFakeCompanion(m3Store)
    let nowMs = daytimeMs

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      globalCooldownMinutes: 0,
      antiSpamFloorMs: 0,
      now: () => nowMs,
    })

    // 1st and 2nd due commitments deliver
    await m3Store.table('commitments').put(
      'cmt_cap_1',
      makeDecoupledCommitment({
        id: 'cmt_cap_1',
        statement: '提醒 1',
        triggerSpec: {
          conditionSummary: '到期 1',
          dueAt: new Date(nowMs - 1000).toISOString(),
        },
      }),
    )
    const r1 = await engine.runCycle({ kind: 'commitment_check', commitmentId: 'cmt_cap_1' })
    expect(r1.outcome).toBe('notified')
    expect(m3Store.getProactivityState().proactiveNotificationsByDate['2026-12-25']).toBe(1)

    nowMs += 60_000
    await m3Store.table('commitments').put(
      'cmt_cap_2',
      makeDecoupledCommitment({
        id: 'cmt_cap_2',
        statement: '提醒 2',
        triggerSpec: {
          conditionSummary: '到期 2',
          dueAt: new Date(nowMs - 1000).toISOString(),
        },
      }),
    )
    const r2 = await engine.runCycle({ kind: 'commitment_check', commitmentId: 'cmt_cap_2' })
    expect(r2.outcome).toBe('notified')
    expect(m3Store.getProactivityState().proactiveNotificationsByDate['2026-12-25']).toBe(2)

    // 3rd non-priority alert is blocked by daily_message_cap and logged to timeline_events
    nowMs += 60_000
    await m3Store.table('commitments').put(
      'cmt_cap_3',
      makeDecoupledCommitment({
        id: 'cmt_cap_3',
        statement: '提醒 3',
        triggerSpec: {
          conditionSummary: '到期 3',
          dueAt: new Date(nowMs - 1000).toISOString(),
        },
      }),
    )
    const r3 = await engine.runCycle({ kind: 'commitment_check', commitmentId: 'cmt_cap_3' })
    expect(r3.outcome).toBe('silent')
    expect(r3.reason).toBe('daily_message_cap')
    expect(m3Store.getProactivityState().proactiveNotificationsByDate['2026-12-25']).toBe(2)
    expect(m3Store.table('commitments').get('cmt_cap_3')?.lastSilentReason).toBe('daily_message_cap')
    expect(
      m3Store
        .table('timeline_events')
        .list()
        .some((e) => e.silentReason === 'daily_message_cap' && !e.notifiedUser),
    ).toBe(true)

    // task_event completion is NEVER blocked by daily_message_cap
    nowMs += 60_000
    const taskRes = await engine.runCycle({
      kind: 'task_event',
      cardId: 'tc_cap_ok',
      status: 'completed',
      summary: '构建已完成',
    })
    expect(taskRes.outcome).toBe('notified')

    // priority commitment with urgency === 'high' is NEVER blocked by daily_message_cap
    nowMs += 60_000
    await m3Store.table('commitments').put(
      'cmt_priority',
      makeDecoupledCommitment({
        id: 'cmt_priority',
        statement: '生产入库紧急告警',
        triggerSpec: {
          conditionSummary: '高优告警',
          dueAt: new Date(nowMs - 1000).toISOString(),
          reminderPolicy: { contactLevelOverride: 'priority' },
        },
      }),
    )
    const prioRes = await engine.runCycle({ kind: 'commitment_check', commitmentId: 'cmt_priority' })
    expect(prioRes.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(4)
  })

  it('continues checking during quiet hours (23:30), records quiet_hours + nextCheckAt, defers high-urgency alert, and allows bypassQuietHours commitments', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      checkIntervalMinutes: 15,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
    }))
    const companion = makeFakeCompanion(m3Store)
    const deferNotification = vi.fn(async () => {})

    await m3Store.table('commitments').put(
      'cmt_quiet_due',
      makeDecoupledCommitment({
        id: 'cmt_quiet_due',
        statement: '普通夜间到期提醒',
        triggerSpec: {
          conditionSummary: '夜间到期',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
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
      deferNotification,
      now: () => quietNightMs,
    })

    const res = await engine.runCycle({ kind: 'heartbeat' })
    expect(res.outcome).toBe('deferred')
    expect(res.reason).toBe('quiet_hours')
    expect(companion.delivered).toHaveLength(0)
    expect(deferNotification).toHaveBeenCalledTimes(1)

    const state = m3Store.getProactivityState()
    expect(state.lastGlobalCheckAt).toBe(new Date(quietNightMs).toISOString())
    expect(state.nextGlobalCheckAt).toBe(new Date(quietNightMs + 15 * 60_000).toISOString())
    expect(state.lastGlobalSilentReason).toBe('quiet_hours')

    const cmt = m3Store.table('commitments').get('cmt_quiet_due')!
    expect(cmt.lastCheckedAt).toBe(new Date(quietNightMs).toISOString())
    expect(cmt.lastSilentReason).toBe('quiet_hours')
    expect(
      m3Store
        .table('timeline_events')
        .list()
        .some(
          (e) =>
            (e.kind === 'proactive_deferred' || e.kind === 'check_completed_quiet') &&
            e.silentReason === 'quiet_hours',
        ),
    ).toBe(true)

    // bypassQuietHours: true allows delivering even inside quiet hours
    await m3Store.table('commitments').put(
      'cmt_bypass',
      makeDecoupledCommitment({
        id: 'cmt_bypass',
        statement: '线上宕机立即提醒',
        triggerSpec: {
          conditionSummary: '允许突破免打扰',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
          reminderPolicy: { bypassQuietHours: true },
        },
      }),
    )
    const bypassRes = await engine.runCycle({
      kind: 'commitment_check',
      commitmentId: 'cmt_bypass',
    })
    expect(bypassRes.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(1)

    // quietHoursEnabled: false disables quiet hours even when getQuietHours() returns a range
    await m3Store.updateCompanionMeta((cur) => ({ ...cur, quietHoursEnabled: false }))
    await m3Store.table('commitments').put(
      'cmt_no_qh',
      makeDecoupledCommitment({
        id: 'cmt_no_qh',
        statement: '关闭免打扰后提醒',
        triggerSpec: {
          conditionSummary: '到期',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
        },
      }),
    )
    const awakeEngine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      globalCooldownMinutes: 0,
      antiSpamFloorMs: 0,
      now: () => quietNightMs,
    })
    const noQhRes = await awakeEngine.runCycle({
      kind: 'commitment_check',
      commitmentId: 'cmt_no_qh',
    })
    expect(noQhRes.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(2)
  })

  it('writes post-notify matterCooldowns matching contactLevelCooldownMinutes (6h / 2h / 45m)', async () => {
    const cases = [
      { level: 'quiet' as const, minutes: 360 },
      { level: 'balanced' as const, minutes: 120 },
      { level: 'active' as const, minutes: 45 },
    ]

    for (const { level, minutes } of cases) {
      const tmp = await makeTempEnv()
      const m3Store = new M3Store(createInMemoryM3Domain())
      await m3Store.updateCompanionMeta((cur) => ({
        ...cur,
        proactiveContactLevel: level,
        dailyProactiveMessageCap: 10,
      }))
      const companion = makeFakeCompanion(m3Store)
      await m3Store.table('commitments').put(
        `cmt_${level}`,
        makeDecoupledCommitment({
          id: `cmt_${level}`,
          matterId: `mtr_${level}`,
          triggerSpec: {
            conditionSummary: '到期',
            dueAt: new Date(daytimeMs - 1000).toISOString(),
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
        now: () => daytimeMs,
      })

      const res = await engine.runCycle({
        kind: 'commitment_check',
        commitmentId: `cmt_${level}`,
      })
      expect(res.outcome).toBe('notified')
      const untilIso = m3Store.getProactivityState().matterCooldowns[`mtr_${level}`]
      expect(untilIso).toBeDefined()
      expect(Date.parse(untilIso!) - daytimeMs).toBe(minutes * 60_000)
      expect(M3_DEFAULTS.contactLevelCooldownMinutes[level]).toBe(minutes)
    }
  })
})

describe('ProactivityEngine.runManualCheck scope isolation & atomic budget (Review Focus #2)', () => {
  const quietNightMs = Date.parse('2026-12-25T15:30:00.000Z') // 23:30 Asia/Shanghai

  it('checks all active commitments (skipping paused), bypasses quiet hours & cooldowns, does not push proactive notice, writes dedup hashes, enforces consent/budget, and debounces identical-scope repeats within 5s', async () => {
    const tmp = await makeTempEnv()
    const log1 = path.join(tmp.projectDir, 'logs', 'one.log')
    const log2 = path.join(tmp.projectDir, 'logs', 'two.log')
    await fs.writeFile(log1, 'ERROR database connection lost\n', 'utf8')
    await fs.writeFile(log2, 'INFO healthy\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
      globalBgProactiveEnabled: true,
      sourceConsent: { dsh: true, codex: false, agy: false, github: false, folder: false },
    }))
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(quietNightMs - 60_000).toISOString(),
      matterCooldowns: { cmt_1: new Date(quietNightMs + 3_600_000).toISOString() },
    }))

    await m3Store.table('commitments').put(
      'cmt_1',
      makeDecoupledCommitment({
        id: 'cmt_1',
        statement: '检查 one.log',
        targetWorkspace: tmp.projectDir,
        triggerSpec: {
          conditionSummary: 'one.log 错误',
          keywords: ['ERROR'],
          probe: {
            kind: 'workspace_file_tail',
            targetWorkspace: tmp.projectDir,
            fileGlobs: ['logs/one.log'],
          },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_2',
      makeDecoupledCommitment({
        id: 'cmt_2',
        statement: '检查 codex 与 dsh 进展',
        triggerSpec: {
          conditionSummary: '来源进展',
          sourceIds: ['dsh', 'codex'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_paused',
      makeDecoupledCommitment({
        id: 'cmt_paused',
        state: 'paused',
        statement: '暂停事项',
        triggerSpec: {
          conditionSummary: '不应检查',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
        },
      }),
    )

    const requestedSources: string[][] = []
    const companion = makeFakeCompanion(m3Store)
    let nowMs = quietNightMs
    const think = vi.fn(async () => ({
      decision: 'notify' as const,
      summary: '发现一条新进展',
      text: 'dsh 会话有值得关注的变更',
      // Deliberately omit tokensUsed to verify deterministic fallback charging!
    }))

    const budgetCoordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: () => 0,
    })

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      budgetCoordinator,
      isLeaseOwner: () => true,
      isUserActive: () => true,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async ({ sourceIds }) => {
        requestedSources.push([...sourceIds])
        return {
          items: [
            {
              id: 'act_dsh_1',
              sourceId: 'dsh',
              sourceRef: 'dsh:s1',
              timestamp: new Date(nowMs).toISOString(),
              title: 'Build stalled on retry',
              summary: 'Waiting on lock',
            },
          ],
          bySource: {},
        }
      },
      now: () => nowMs,
      think,
    })

    const res = await engine.runManualCheck()
    expect(res.scope).toBe('global')
    expect(res.checkedCommitmentIds).toEqual(expect.arrayContaining(['cmt_1', 'cmt_2']))
    expect(res.checkedCommitmentIds).not.toContain('cmt_paused')
    expect(res.checkedGlobal).toBe(true)
    expect(res.thinkCalled).toBe(true)
    expect(res.tokensUsed).toBeGreaterThan(0)
    expect(res.findings.some((f) => f.commitmentId === 'cmt_1')).toBe(true)
    expect(res.findings.some((f) => f.commitmentId === 'cmt_2')).toBe(true)
    // Does NOT double-post unsolicited proactive notice
    expect(companion.delivered).toHaveLength(0)
    // Strict sourceConsent: codex was never queried
    expect(requestedSources.flat()).not.toContain('codex')
    // Fallback tokens were settled atomically in m3Store
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-25']).toBe(res.tokensUsed)

    // Repeat identical-scope call within 5s -> debounced, zero double-charge
    nowMs += 2_000
    const callCountBeforeDebounce = think.mock.calls.length
    const debounced = await engine.runManualCheck()
    expect(debounced.debounced).toBe(true)
    expect(debounced.thinkCalled).toBe(false)
    expect(debounced.tokensUsed).toBe(0)
    expect(think.mock.calls.length).toBe(callCountBeforeDebounce)

    // Immediate follow-up heartbeat (even outside quiet hours) sees recentSignalHashes -> duplicate_signal!
    await m3Store.updateCompanionMeta((cur) => ({ ...cur, quietHoursEnabled: false }))
    const hbEngine = new ProactivityEngine({
      m3Store,
      companion,
      budgetCoordinator,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_dsh_1',
            sourceId: 'dsh',
            sourceRef: 'dsh:s1',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Build stalled on retry',
            summary: 'Waiting on lock',
          },
        ],
        bySource: {},
      }),
      now: () => nowMs + 10_000,
      think,
    })
    const hbAfterManual = await hbEngine.runCycle({ kind: 'heartbeat' })
    expect(hbAfterManual.outcome).toBe('silent')
    expect(hbAfterManual.reason).toBe('duplicate_signal')
    expect(companion.delivered).toHaveLength(0)

    // Hard global autonomousDailyTokenCap blocks Stage 3 Think in manual check
    const cappedEngine = new ProactivityEngine({
      m3Store,
      companion,
      getLegacyAutonomousTokens: () => DEFAULTS.autonomousDailyTokenCap,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_dsh_new',
            sourceId: 'dsh',
            sourceRef: 'dsh:s_new',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Another stalled item',
            summary: 'Should hit cap',
          },
        ],
        bySource: {},
      }),
      now: () => nowMs + 20_000,
      think,
    })
    const callsBeforeCap = think.mock.calls.length
    const cappedRes = await cappedEngine.runManualCheck()
    expect(cappedRes.thinkCalled).toBe(false)
    expect(cappedRes.silentReason).toBe('budget_capped')
    expect(think.mock.calls.length).toBe(callsBeforeCap)
  })

  it('releases atomic token reservation when think() throws so headroom is never leaked', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: true, codex: false, agy: false, github: false, folder: false },
    }))
    await m3Store.table('commitments').put(
      'cmt_throw',
      makeDecoupledCommitment({
        id: 'cmt_throw',
        triggerSpec: {
          conditionSummary: '来源检查',
          sourceIds: ['dsh'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    const companion = makeFakeCompanion(m3Store)
    const budgetCoordinator = new AutonomousTokenBudgetCoordinator({
      m3Store,
      getLegacyAutonomousTokens: () => 0,
    })
    const nowMs = Date.parse('2026-12-25T04:00:00.000Z')
    const engine = new ProactivityEngine({
      m3Store,
      companion,
      budgetCoordinator,
      proactiveDailyTokenCap: 10_000, // fits one 8_800 reservation at a time
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_t1',
            sourceId: 'dsh',
            sourceRef: 'dsh:t1',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Retryable item',
            summary: 'Check me',
          },
        ],
        bySource: {},
      }),
      now: () => nowMs,
      think: vi
        .fn<() => Promise<ThinkOutput>>()
        .mockRejectedValueOnce(new Error('upstream 500'))
        .mockResolvedValueOnce({
          decision: 'notify',
          summary: '重试成功',
          text: '第二次调用成功',
          tokensUsed: 300,
        }),
    })

    const failRes = await engine.runManualCheck({ commitmentId: 'cmt_throw' })
    expect(failRes.thinkCalled).toBe(true)
    expect(failRes.tokensUsed).toBe(0)
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-25'] ?? 0).toBe(0)

    // Advance past 5s debounce; headroom was fully released so second 8_800 reserve succeeds!
    const engineRetry = new ProactivityEngine({
      m3Store,
      companion,
      budgetCoordinator,
      proactiveDailyTokenCap: 10_000,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_t1',
            sourceId: 'dsh',
            sourceRef: 'dsh:t1',
            timestamp: new Date(nowMs + 10_000).toISOString(),
            title: 'Retryable item',
            summary: 'Check me',
          },
        ],
        bySource: {},
      }),
      now: () => nowMs + 10_000,
      think: async () => ({
        decision: 'notify',
        summary: '重试成功',
        text: '第二次调用成功',
        tokensUsed: 300,
      }),
    })
    const okRes = await engineRetry.runManualCheck({ commitmentId: 'cmt_throw' })
    expect(okRes.findings).toHaveLength(1)
    expect(okRes.tokensUsed).toBe(300)
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-25']).toBe(300)
  })

  it('runs disjoint commitment:A and commitment:B independently without cross-reusing or dropping either target', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
    }))
    await m3Store.table('commitments').put(
      'cmt_A',
      makeDecoupledCommitment({
        id: 'cmt_A',
        statement: '跟进 A',
        triggerSpec: {
          conditionSummary: 'dsh',
          sourceIds: ['dsh'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_B',
      makeDecoupledCommitment({
        id: 'cmt_B',
        statement: '跟进 B',
        triggerSpec: {
          conditionSummary: 'codex',
          sourceIds: ['codex'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )

    const companion = makeFakeCompanion(m3Store)
    const nowMs = Date.parse('2026-12-25T04:00:00.000Z')
    const gateA = createDeferred<ThinkOutput>()
    const startedA = createDeferred<void>()
    const startedB = createDeferred<void>()
    const think = vi.fn(async ({ signals }: { signals: readonly ObservedSignal[] }) => {
      const cmtId = signals[0]?.commitmentId
      if (cmtId === 'cmt_A') {
        startedA.resolve()
        return gateA.promise
      }
      startedB.resolve()
      return {
        decision: 'notify' as const,
        summary: '发现 B',
        text: '来自 B 的进展',
        tokensUsed: 150,
      }
    })

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async ({ sourceIds }) => {
        if (sourceIds.includes('dsh')) {
          return {
            items: [
              {
                id: 'act_A',
                sourceId: 'dsh',
                sourceRef: 'dsh:A',
                timestamp: new Date(nowMs).toISOString(),
                title: 'Update A',
                summary: 'Item A',
              },
            ],
            bySource: {},
          }
        }
        return {
          items: [
            {
              id: 'act_B',
              sourceId: 'codex',
              sourceRef: 'codex:B',
              timestamp: new Date(nowMs).toISOString(),
              title: 'Update B',
              summary: 'Item B',
            },
          ],
          bySource: {},
        }
      },
      now: () => nowMs,
      think,
    })

    const promiseA = engine.runManualCheck({ commitmentId: 'cmt_A' })
    await startedA.promise

    // commitment:B MUST complete independently while commitment:A is still blocked!
    const promiseB = engine.runManualCheck({ commitmentId: 'cmt_B' })
    await startedB.promise
    const resB = await promiseB
    expect(resB.scope).toBe('commitment')
    expect(resB.checkedCommitmentIds).toEqual(['cmt_B'])
    expect(resB.findings).toHaveLength(1)
    expect(resB.findings[0]!.commitmentId).toBe('cmt_B')
    expect(resB.inFlightReused).toBeFalsy()

    gateA.resolve({
      decision: 'notify',
      summary: '发现 A',
      text: '来自 A 的进展',
      tokensUsed: 200,
    })
    const resA = await promiseA
    expect(resA.scope).toBe('commitment')
    expect(resA.checkedCommitmentIds).toEqual(['cmt_A'])
    expect(resA.findings).toHaveLength(1)
    expect(resA.findings[0]!.commitmentId).toBe('cmt_A')
    expect(resA.inFlightReused).toBeFalsy()
    expect(think).toHaveBeenCalledTimes(2)
    expect(m3Store.getProactivityState().proactiveTokensByDate['2026-12-25']).toBe(350)
  })

  it('coordinates global arriving during commitment:A (checks remaining B without double-charging A), commitment:A arriving during global (reuses filtered slice), and serializes heartbeat behind manual check', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      globalBgProactiveEnabled: true,
      sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
    }))
    await m3Store.table('commitments').put(
      'cmt_A',
      makeDecoupledCommitment({
        id: 'cmt_A',
        statement: '跟进 A',
        triggerSpec: {
          conditionSummary: 'dsh',
          sourceIds: ['dsh'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_B',
      makeDecoupledCommitment({
        id: 'cmt_B',
        statement: '跟进 B',
        triggerSpec: {
          conditionSummary: 'codex',
          sourceIds: ['codex'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )

    const companion = makeFakeCompanion(m3Store)
    let nowMs = Date.parse('2026-12-25T04:00:00.000Z')
    let gateA = createDeferred<ThinkOutput>()
    let startedA = createDeferred<void>()
    const thinkCalls: string[] = []

    const think = vi.fn(async ({ signals }: { signals: readonly ObservedSignal[] }) => {
      const tag = signals[0]?.commitmentId ?? 'global'
      thinkCalls.push(tag)
      if (tag === 'cmt_A') {
        startedA.resolve()
        return gateA.promise
      }
      return {
        decision: 'notify' as const,
        summary: `发现 ${tag}`,
        text: `来自 ${tag}`,
        tokensUsed: 100,
      }
    })

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async ({ sourceIds }) => {
        const items: ActivityItem[] = []
        if (sourceIds.includes('dsh')) {
          items.push({
            id: 'act_A1',
            sourceId: 'dsh',
            sourceRef: 'dsh:A1',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Stalled A',
            summary: 'Check A',
          })
        }
        if (sourceIds.includes('codex')) {
          items.push({
            id: 'act_B1',
            sourceId: 'codex',
            sourceRef: 'codex:B1',
            timestamp: new Date(nowMs).toISOString(),
            title: 'Stalled B',
            summary: 'Check B',
          })
        }
        return { items, bySource: {} }
      },
      now: () => nowMs,
      think,
    })

    // Case 1: global arrives while commitment:A is running -> awaits A, checks B + global, never double-charges A
    // Also enqueue a concurrent heartbeat -> must wait behind manual check and see committed dedup hashes!
    const pA = engine.runManualCheck({ commitmentId: 'cmt_A' })
    await startedA.promise
    const pGlobal = engine.runManualCheck()
    const pHeartbeat = engine.runCycle({ kind: 'heartbeat' })

    gateA.resolve({
      decision: 'notify',
      summary: '发现 cmt_A',
      text: '来自 cmt_A',
      tokensUsed: 120,
    })

    const [resA, resGlobal, resHb] = await Promise.all([pA, pGlobal, pHeartbeat])
    expect(resA.checkedCommitmentIds).toEqual(['cmt_A'])
    expect(resGlobal.scope).toBe('global')
    expect(resGlobal.checkedCommitmentIds).toEqual(expect.arrayContaining(['cmt_A', 'cmt_B']))
    expect(resGlobal.checkedGlobal).toBe(true)
    expect(resGlobal.inFlightReused).toBe(true)
    expect(resGlobal.findings.some((f) => f.commitmentId === 'cmt_A')).toBe(true)
    expect(resGlobal.findings.some((f) => f.commitmentId === 'cmt_B')).toBe(true)
    // cmt_A was invoked exactly ONCE in think()!
    expect(thinkCalls.filter((t) => t === 'cmt_A')).toHaveLength(1)
    expect(thinkCalls.filter((t) => t === 'cmt_B')).toHaveLength(1)
    // Heartbeat serialized behind manual check and saw committed dedup hashes (0 duplicate notifications!)
    expect(resHb.outcome).toBe('silent')
    expect(resHb.reason).toBe('duplicate_signal')
    expect(companion.delivered).toHaveLength(0)

    // Case 2: commitment:A arriving while global is running -> awaits global, returns A's filtered slice with inFlightReused: true
    nowMs += 10_000
    await m3Store.updateProactivityState((cur) => ({ ...cur, recentSignalHashes: {} }))
    await m3Store.table('commitments').update('cmt_A', (cur) => ({
      ...cur,
      lastCheckedAt: undefined,
    }))
    await m3Store.table('commitments').update('cmt_B', (cur) => ({
      ...cur,
      lastCheckedAt: undefined,
    }))
    gateA = createDeferred<ThinkOutput>()
    startedA = createDeferred<void>()
    thinkCalls.length = 0

    const pGlobal2 = engine.runManualCheck()
    await startedA.promise
    const pA2 = engine.runManualCheck({ commitmentId: 'cmt_A' })

    gateA.resolve({
      decision: 'notify',
      summary: '第二次 cmt_A',
      text: '来自第二次 cmt_A',
      tokensUsed: 110,
    })

    const [resGlobal2, resA2] = await Promise.all([pGlobal2, pA2])
    expect(resGlobal2.checkedCommitmentIds).toEqual(expect.arrayContaining(['cmt_A', 'cmt_B']))
    expect(resA2.scope).toBe('commitment')
    expect(resA2.checkedCommitmentIds).toEqual(['cmt_A'])
    expect(resA2.inFlightReused).toBe(true)
    expect(resA2.findings.every((f) => f.commitmentId === 'cmt_A')).toBe(true)
    expect(resA2.findings).toHaveLength(1)
    expect(resA2.thinkCalled).toBe(false)
    expect(resA2.tokensUsed).toBe(0)
    expect(thinkCalls.filter((t) => t === 'cmt_A')).toHaveLength(1)
  })
})

describe('Task 7 Fix Round 1 regressions', () => {
  const daytimeMs = Date.parse('2026-12-25T04:00:00.000Z') // 12:00 Asia/Shanghai
  const quietNightMs = Date.parse('2026-12-25T15:30:00.000Z') // 23:30 Asia/Shanghai

  it('delivers task_event(completed) during default 20m global cooldown and active matter cooldown, and defers it during quiet hours', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(daytimeMs - 10_000).toISOString(),
      matterCooldowns: { mtr_task: new Date(daytimeMs + 6 * 3_600_000).toISOString() },
    }))
    const companion = makeFakeCompanion(m3Store)
    const deferNotification = vi.fn(async () => {})
    let nowMs = daytimeMs

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      deferNotification,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      globalCooldownMinutes: 20,
      now: () => nowMs,
    })

    const deliveredRes = await engine.runCycle({
      kind: 'task_event',
      cardId: 'tc_completed_cd',
      status: 'completed',
      summary: '后台任务已完成',
      matterId: 'mtr_task',
    })
    expect(deliveredRes.outcome).toBe('notified')
    expect(companion.delivered).toHaveLength(1)
    expect(companion.delivered[0]!.kind).toBe('dafeiyu-task-result')

    // During quiet hours, task_event(completed) must be deferred (never silently dropped)
    nowMs = quietNightMs
    const quietRes = await engine.runCycle({
      kind: 'task_event',
      cardId: 'tc_completed_qh',
      status: 'completed',
      summary: '夜间任务已完成',
      matterId: 'mtr_task',
    })
    expect(quietRes.outcome).toBe('deferred')
    expect(quietRes.reason).toBe('quiet_hours')
    expect(deferNotification).toHaveBeenCalledTimes(1)
    expect(deferNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'task_event',
        summary: '夜间任务已完成',
      }),
    )
    expect(companion.delivered).toHaveLength(1)
  })

  it('retains both deferred quiet-hours dedup hashes and co-occurring bypassQuietHours hashes in the same cycle', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
      checkIntervalMinutes: 15,
    }))
    await m3Store.table('commitments').put(
      'cmt_defer_qh',
      makeDecoupledCommitment({
        id: 'cmt_defer_qh',
        statement: '夜间延后提醒',
        triggerSpec: {
          conditionSummary: '到期延后',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
        },
      }),
    )
    await m3Store.table('commitments').put(
      'cmt_bypass_qh',
      makeDecoupledCommitment({
        id: 'cmt_bypass_qh',
        statement: '夜间突破免打扰告警',
        triggerSpec: {
          conditionSummary: '立即提醒',
          dueAt: new Date(quietNightMs - 1000).toISOString(),
          reminderPolicy: { bypassQuietHours: true },
        },
      }),
    )

    const companion = makeFakeCompanion(m3Store)
    const deferNotification = vi.fn(async () => {})
    const engine = new ProactivityEngine({
      m3Store,
      companion,
      deferNotification,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => ({ start: '23:00', end: '08:00' }),
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      now: () => quietNightMs,
    })

    const first = await engine.runCycle({ kind: 'heartbeat' })
    expect(first.outcome).toBe('notified')
    expect(deferNotification).toHaveBeenCalledTimes(1)
    expect(companion.delivered).toHaveLength(1)

    const hashes = m3Store.getProactivityState().recentSignalHashes
    const keys = Object.keys(hashes)
    expect(keys.some((k) => k.startsWith('cmt_defer_qh::'))).toBe(true)
    expect(keys.some((k) => k.startsWith('cmt_bypass_qh::'))).toBe(true)

    // Repeat cycle must neither re-defer cmt_defer_qh nor re-notify cmt_bypass_qh
    const second = await engine.runCycle({ kind: 'heartbeat' })
    expect(second.outcome).toBe('silent')
    expect(second.reason).toBe('duplicate_signal')
    expect(deferNotification).toHaveBeenCalledTimes(1)
    expect(companion.delivered).toHaveLength(1)
  })

  it('updates check telemetry (lastCheckedAt, nextCheckAt, lastSilentReason: cooldown) on Gate 4 cooldown returns', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      checkIntervalMinutes: 15,
      globalBgProactiveEnabled: true,
      sourceConsent: { dsh: true, codex: false, agy: false, github: false, folder: false },
    }))
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(daytimeMs - 5 * 60_000).toISOString(),
    }))
    const companion = makeFakeCompanion(m3Store)

    const engine = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      globalCooldownMinutes: 20,
      collectConsentedSources: async () => ({
        items: [
          {
            id: 'act_cd_1',
            sourceId: 'dsh',
            sourceRef: 'dsh:cd_1',
            timestamp: new Date(daytimeMs).toISOString(),
            title: 'Build timeout detected',
            summary: 'Waiting on retry',
          },
        ],
        bySource: {},
      }),
      now: () => daytimeMs,
    })

    const res = await engine.runCycle({ kind: 'heartbeat' })
    expect(res.outcome).toBe('silent')
    expect(res.reason).toBe('global_cooldown')

    const state = m3Store.getProactivityState()
    expect(state.lastGlobalCheckAt).toBe(new Date(daytimeMs).toISOString())
    expect(state.nextGlobalCheckAt).toBe(new Date(daytimeMs + 15 * 60_000).toISOString())
    expect(state.lastGlobalSilentReason).toBe('cooldown')
    expect(state.lastGlobalCheckOutcome).toBeDefined()
    expect(state.lastGlobalCheckOutcome!).not.toMatch(BANNED_JARGON_RE)

    // Also verify matter_cooldown updates checked commitment telemetry
    await m3Store.table('commitments').put(
      'cmt_cd_m',
      makeDecoupledCommitment({
        id: 'cmt_cd_m',
        matterId: 'mtr_cd',
        triggerSpec: {
          conditionSummary: '到期',
          dueAt: new Date(daytimeMs - 1000).toISOString(),
        },
      }),
    )
    await m3Store.updateProactivityState((cur) => ({
      ...cur,
      lastProactiveAt: new Date(daytimeMs - 10_000).toISOString(), // within antiSpamFloorMs
      matterCooldowns: { mtr_cd: new Date(daytimeMs + 2 * 3_600_000).toISOString() },
    }))
    const cmtRes = await engine.runCycle({
      kind: 'commitment_check',
      commitmentId: 'cmt_cd_m',
    })
    expect(cmtRes.outcome).toBe('silent')
    const cmtAfter = m3Store.table('commitments').get('cmt_cd_m')!
    expect(cmtAfter.lastCheckedAt).toBe(new Date(daytimeMs).toISOString())
    expect(cmtAfter.lastSilentReason).toBe('cooldown')
  })

  it('does not exclude passive_lease priors in global manual check and runs newly created commitment:C independently when global misses it', async () => {
    const tmp = await makeTempEnv()
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
    }))
    await m3Store.table('commitments').put(
      'cmt_A',
      makeDecoupledCommitment({
        id: 'cmt_A',
        statement: '跟进 A',
        triggerSpec: {
          conditionSummary: 'dsh',
          sourceIds: ['dsh'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    const companion = makeFakeCompanion(m3Store)
    const nowMs = daytimeMs

    // Part 1: passive_lease prior must NOT be excluded when global runs
    const enginePassive = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async ({ sourceIds }) => {
        if (sourceIds.includes('dsh')) {
          return {
            items: [
              {
                id: 'act_A_p',
                sourceId: 'dsh',
                sourceRef: 'dsh:A_p',
                timestamp: new Date(nowMs).toISOString(),
                title: 'Stalled A',
                summary: 'Needs check',
              },
            ],
            bySource: {},
          }
        }
        return {
          items: [
            {
              id: 'act_C_n',
              sourceId: 'codex',
              sourceRef: 'codex:C_n',
              timestamp: new Date(nowMs).toISOString(),
              title: 'Stalled C',
              summary: 'Newly added',
            },
          ],
          bySource: {},
        }
      },
      now: () => nowMs,
      think: async ({ signals }) => ({
        decision: 'notify',
        summary: `发现 ${signals[0]?.commitmentId}`,
        text: `详情 ${signals[0]?.commitmentId}`,
        tokensUsed: 100,
      }),
    })

    const origExec = (enginePassive as any).executeManualCheck.bind(enginePassive)
    const gatePassive = createDeferred<{
      scope: 'commitment'
      checkedCommitmentIds: string[]
      checkedGlobal: boolean
      thinkCalled: boolean
      tokensUsed: number
      findings: []
      silentReason: 'passive_lease'
    }>()
    const execSpy = vi
      .spyOn(enginePassive as any, 'executeManualCheck')
      .mockImplementationOnce(() => gatePassive.promise)
      .mockImplementation((opts: unknown) => origExec(opts))

    const pPassiveA = enginePassive.runManualCheck({ commitmentId: 'cmt_A' })
    const pGlobalAfterPassive = enginePassive.runManualCheck()
    gatePassive.resolve({
      scope: 'commitment',
      checkedCommitmentIds: [],
      checkedGlobal: false,
      thinkCalled: false,
      tokensUsed: 0,
      findings: [],
      silentReason: 'passive_lease',
    })
    const [resPassiveA, resGlobalAfterPassive] = await Promise.all([
      pPassiveA,
      pGlobalAfterPassive,
    ])
    execSpy.mockRestore()
    expect(resPassiveA.silentReason).toBe('passive_lease')
    expect(resGlobalAfterPassive.checkedCommitmentIds).toContain('cmt_A')
    expect(resGlobalAfterPassive.inFlightReused).toBeFalsy()
    expect(resGlobalAfterPassive.findings.some((f) => f.commitmentId === 'cmt_A')).toBe(true)

    // Part 2: newly created commitment:C arriving mid-global runs independently instead of returning empty reused result
    await m3Store.updateProactivityState((cur) => ({ ...cur, recentSignalHashes: {} }))
    await m3Store.table('commitments').update('cmt_A', (cur) => ({
      ...cur,
      lastCheckedAt: undefined,
    }))
    const gateA = createDeferred<ThinkOutput>()
    const startedA = createDeferred<void>()
    const engineNew = new ProactivityEngine({
      m3Store,
      companion,
      isLeaseOwner: () => true,
      isUserActive: () => false,
      getAllowlistRoots: () => [tmp.workspaceRoot],
      getQuietHours: () => undefined,
      getTimezone: () => 'Asia/Shanghai',
      getSentinelEnv: () => tmp.env,
      collectConsentedSources: async ({ sourceIds }) => {
        if (sourceIds.includes('dsh')) {
          return {
            items: [
              {
                id: 'act_A_2',
                sourceId: 'dsh',
                sourceRef: 'dsh:A_2',
                timestamp: new Date(nowMs).toISOString(),
                title: 'Stalled A2',
                summary: 'Check A2',
              },
            ],
            bySource: {},
          }
        }
        return {
          items: [
            {
              id: 'act_C_2',
              sourceId: 'codex',
              sourceRef: 'codex:C_2',
              timestamp: new Date(nowMs).toISOString(),
              title: 'Stalled C2',
              summary: 'Check C2',
            },
          ],
          bySource: {},
        }
      },
      now: () => nowMs + 10_000,
      think: async ({ signals }) => {
        const cid = signals[0]?.commitmentId
        if (cid === 'cmt_A') {
          startedA.resolve()
          return gateA.promise
        }
        return {
          decision: 'notify',
          summary: `发现 ${cid}`,
          text: `详情 ${cid}`,
          tokensUsed: 90,
        }
      },
    })

    const pGlobal = engineNew.runManualCheck()
    await startedA.promise

    // Add cmt_C AFTER global already snapshotted active commitments
    await m3Store.table('commitments').put(
      'cmt_C',
      makeDecoupledCommitment({
        id: 'cmt_C',
        statement: '新添加跟进 C',
        triggerSpec: {
          conditionSummary: 'codex',
          sourceIds: ['codex'],
          probe: { kind: 'activity_sources' },
        },
      }),
    )
    const pC = engineNew.runManualCheck({ commitmentId: 'cmt_C' })
    gateA.resolve({
      decision: 'notify',
      summary: '发现 cmt_A',
      text: '详情 cmt_A',
      tokensUsed: 100,
    })

    const [resGlobal, resC] = await Promise.all([pGlobal, pC])
    expect(resGlobal.checkedCommitmentIds).toEqual(['cmt_A'])
    expect(resC.scope).toBe('commitment')
    expect(resC.checkedCommitmentIds).toEqual(['cmt_C'])
    expect(resC.inFlightReused).toBeFalsy()
    expect(resC.thinkCalled).toBe(true)
    expect(resC.findings).toHaveLength(1)
    expect(resC.findings[0]!.commitmentId).toBe('cmt_C')
  })
})
