import { describe, expect, it } from 'vitest'
import { M3_DEFAULTS } from '../src/shared/constants.js'
import type {
  CommitmentItem,
  CompanionCard,
  MatterItem,
  TimelineEvent,
} from '../src/shared/m3-schemas.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import {
  appendTimelineEvent,
  buildActivityView,
  computeNextCheckAt,
  ensureTimelineBackfilled,
} from '../src/host/activity-view.js'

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
