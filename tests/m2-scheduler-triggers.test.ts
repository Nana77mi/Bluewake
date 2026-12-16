import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeNextRunAt,
  isInQuietHours,
  WatcherScheduler,
  type TriggerEvent,
} from '../src/host/scheduler.js'
import { EventTriggerMonitor } from '../src/host/triggers.js'
import {
  createDefaultSettings,
  type SettingsState,
  type WatcherInstance,
} from '../src/shared/schemas.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

async function makeTempDir(prefix = 'dafeiyu-m2-t4-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

function makeWatcher(overrides?: Partial<WatcherInstance>): WatcherInstance {
  return {
    id: 'w-test',
    name: 'Test Watcher',
    templateId: 'daily-recap',
    templateVersion: 1,
    description: 'Test',
    mode: 'observe',
    schedule: {
      kind: 'interval',
      expression: '2h',
      timezone: 'UTC',
      jitterPercent: 0,
    },
    sources: 'all-enabled',
    sinkBindings: [],
    budget: {
      maxWallMsPerRun: 180_000,
      maxDailyTokens: 500_000,
    },
    outputPolicy: {
      notifyOn: 'actionable',
      createCandidateCards: false,
    },
    consecutiveFailures: 0,
    ...overrides,
  }
}

function makeSettings(overrides?: Partial<SettingsState>): SettingsState {
  return createDefaultSettings({
    timezone: 'UTC',
    quietHours: { start: '23:00', end: '08:00' },
    enabledSources: { dsh: true, codex: true, agy: true },
    proactive: {
      enabled: true,
      wakeOnAgentIdle: true,
      wakeOnFileBurst: true,
      agentIdleDebounceSec: 45,
      fileBurstThreshold: 10,
      fileBurstWindowSec: 300,
      fileBurstDebounceSec: 45,
      cooldownMinutes: 20,
    },
    ...overrides,
  })
}

async function flushIo(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

async function waitForCondition(fn: () => boolean, maxTicks = 500): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (fn()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  throw new Error('Timed out waiting for condition')
}

describe('computeNextRunAt', () => {
  it('computes cron "0 22 * * *" in Asia/Shanghai', () => {
    // 2026-06-01 13:59:00 UTC = 2026-06-01 21:59:00 Asia/Shanghai
    const before = Date.parse('2026-06-01T13:59:00.000Z')
    const next1 = computeNextRunAt(
      { kind: 'cron', expression: '0 22 * * *', timezone: 'Asia/Shanghai' },
      before,
    )
    expect(next1).toBe('2026-06-01T14:00:00.000Z')

    // At exact 22:00:00 local, must advance to next day (strictly future)
    const exact = Date.parse('2026-06-01T14:00:00.000Z')
    const next2 = computeNextRunAt(
      { kind: 'cron', expression: '0 22 * * *', timezone: 'Asia/Shanghai' },
      exact,
    )
    expect(next2).toBe('2026-06-02T14:00:00.000Z')
  })

  it('computes cron "*/15 9-17 * * 1-5" skipping weekends and off-hours', () => {
    // Friday 2026-06-05 17:50:00 UTC -> next is Monday 2026-06-08 09:00:00 UTC
    const friEvening = Date.parse('2026-06-05T17:50:00.000Z')
    const nextMon = computeNextRunAt(
      { kind: 'cron', expression: '*/15 9-17 * * 1-5', timezone: 'UTC' },
      friEvening,
    )
    expect(nextMon).toBe('2026-06-08T09:00:00.000Z')

    const monMorning = Date.parse('2026-06-08T09:00:00.000Z')
    const nextQuarter = computeNextRunAt(
      { kind: 'cron', expression: '*/15 9-17 * * 1-5', timezone: 'UTC' },
      monMorning,
    )
    expect(nextQuarter).toBe('2026-06-08T09:15:00.000Z')
  })

  it('handles Vixie DOM/DOW OR semantics, leap day, and impossible dates', () => {
    // 2026-06-01 is Monday. "0 12 15 * 1" matches Mondays and 15th.
    const next = computeNextRunAt(
      { kind: 'cron', expression: '0 12 15 * 1', timezone: 'UTC' },
      Date.parse('2026-06-01T00:00:00.000Z'),
    )
    expect(next).toBe('2026-06-01T12:00:00.000Z')

    const leap = computeNextRunAt(
      { kind: 'cron', expression: '0 0 29 2 *', timezone: 'UTC' },
      Date.parse('2026-01-01T00:00:00.000Z'),
    )
    expect(leap).toBe('2028-02-29T00:00:00.000Z')

    const impossible = computeNextRunAt(
      { kind: 'cron', expression: '0 0 31 2 *', timezone: 'UTC' },
      Date.parse('2026-01-01T00:00:00.000Z'),
    )
    expect(impossible).toBeNull()
  })

  it('computes interval "2h" with ±10% jitter and clamps intervals >= 60_000ms', () => {
    const baseAfter = Date.parse('2026-06-01T00:00:00.000Z')
    const twoHoursMs = 2 * 60 * 60 * 1000

    const minJitter = computeNextRunAt(
      { kind: 'interval', expression: '2h', timezone: 'UTC', jitterPercent: 10 },
      baseAfter,
      () => 0,
    )
    expect(Date.parse(minJitter!) - baseAfter).toBe(Math.round(twoHoursMs * 0.9))

    const maxJitter = computeNextRunAt(
      { kind: 'interval', expression: '2h', timezone: 'UTC', jitterPercent: 10 },
      baseAfter,
      () => 1,
    )
    expect(Date.parse(maxJitter!) - baseAfter).toBe(Math.round(twoHoursMs * 1.1))

    const midDefaultJitter = computeNextRunAt(
      { kind: 'interval', expression: '2h', timezone: 'UTC' },
      baseAfter,
      () => 0.5,
    )
    expect(Date.parse(midDefaultJitter!) - baseAfter).toBe(twoHoursMs)

    const clamped = computeNextRunAt(
      { kind: 'interval', expression: '10s', timezone: 'UTC', jitterPercent: 10 },
      baseAfter,
      () => 0,
    )
    expect(Date.parse(clamped!) - baseAfter).toBe(60_000)
  })

  it('computes rrule weekly schedule and returns null when UNTIL is exhausted', () => {
    // 2026-06-01 is Monday 08:00 UTC -> next is 2026-06-01 09:30 UTC
    const monEarly = Date.parse('2026-06-01T08:00:00.000Z')
    const next1 = computeNextRunAt(
      {
        kind: 'rrule',
        expression: 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=30',
        timezone: 'UTC',
      },
      monEarly,
    )
    expect(next1).toBe('2026-06-01T09:30:00.000Z')

    // After Mon 09:30 -> Fri 2026-06-05 09:30 UTC
    const next2 = computeNextRunAt(
      {
        kind: 'rrule',
        expression: 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=30',
        timezone: 'UTC',
      },
      Date.parse(next1!),
    )
    expect(next2).toBe('2026-06-05T09:30:00.000Z')

    // UNTIL before next occurrence -> null
    const exhausted = computeNextRunAt(
      {
        kind: 'rrule',
        expression: 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=30;UNTIL=20260604T000000Z',
        timezone: 'UTC',
      },
      Date.parse(next1!),
    )
    expect(exhausted).toBeNull()

    // COUNT with dtstartMs exhausted -> null
    const dtstartMs = Date.parse('2026-06-01T09:00:00.000Z')
    const countDone = computeNextRunAt(
      {
        kind: 'rrule',
        expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=30;COUNT=2',
        timezone: 'UTC',
      },
      Date.parse('2026-06-02T09:30:00.000Z'),
      Math.random,
      { dtstartMs },
    )
    expect(countDone).toBeNull()

    // INTERVAL=2 DAILY
    const dailyEvery2 = computeNextRunAt(
      {
        kind: 'rrule',
        expression: 'FREQ=DAILY;INTERVAL=2;BYHOUR=10;BYMINUTE=0',
        timezone: 'UTC',
      },
      Date.parse('2026-06-01T10:00:00.000Z'),
    )
    expect(dailyEvery2).toBe('2026-06-03T10:00:00.000Z')
  })
})

describe('isInQuietHours', () => {
  it('handles overnight quiet hours 23:00-08:00 in Asia/Shanghai', () => {
    const qh = { start: '23:00', end: '08:00' }
    // 23:30 Asia/Shanghai = 15:30 UTC
    expect(isInQuietHours(qh, 'Asia/Shanghai', Date.parse('2026-06-01T15:30:00.000Z'))).toBe(true)
    // 07:59 Asia/Shanghai = 23:59 UTC prev day
    expect(isInQuietHours(qh, 'Asia/Shanghai', Date.parse('2026-06-01T23:59:00.000Z'))).toBe(true)
    // 08:00 Asia/Shanghai = 00:00 UTC
    expect(isInQuietHours(qh, 'Asia/Shanghai', Date.parse('2026-06-02T00:00:00.000Z'))).toBe(false)
    // 12:00 Asia/Shanghai = 04:00 UTC
    expect(isInQuietHours(qh, 'Asia/Shanghai', Date.parse('2026-06-02T04:00:00.000Z'))).toBe(false)
  })

  it('handles daytime quiet hours 12:00-13:00', () => {
    const qh = { start: '12:00', end: '13:00' }
    expect(isInQuietHours(qh, 'UTC', Date.parse('2026-06-01T11:59:00.000Z'))).toBe(false)
    expect(isInQuietHours(qh, 'UTC', Date.parse('2026-06-01T12:00:00.000Z'))).toBe(true)
    expect(isInQuietHours(qh, 'UTC', Date.parse('2026-06-01T12:59:00.000Z'))).toBe(true)
    expect(isInQuietHours(qh, 'UTC', Date.parse('2026-06-01T13:00:00.000Z'))).toBe(false)
  })
})

describe('WatcherScheduler', () => {
  it('executes at most 1 catch-up after 5 missed intervals and advances nextRunAt before running', async () => {
    let nowMs = Date.parse('2026-06-01T10:00:00.000Z')
    const store = new Map<string, WatcherInstance>([
      [
        'w1',
        makeWatcher({
          id: 'w1',
          schedule: { kind: 'interval', expression: '1h', timezone: 'UTC', jitterPercent: 0 },
          // Missed 5 intervals (05:00, 06:00, 07:00, 08:00, 09:00, 10:00)
          nextRunAt: '2026-06-01T05:00:00.000Z',
        }),
      ],
    ])

    let nextRunAtSeenDuringRun: string | undefined
    const runs: TriggerEvent[] = []
    const scheduler = new WatcherScheduler({
      listWatchers: () => [...store.values()],
      saveWatcher: async (w) => {
        store.set(w.id, w)
      },
      runWatcher: async (id, trigger) => {
        nextRunAtSeenDuringRun = store.get(id)?.nextRunAt
        runs.push(trigger)
      },
      isRunning: () => false,
      flushDeferred: async () => {},
      pruneActivity: async () => {},
      getSettings: () => makeSettings(),
      now: () => nowMs,
      rng: () => 0.5,
    })

    await scheduler.tick()
    expect(runs).toHaveLength(1)
    expect(runs[0]).toEqual({ kind: 'schedule' })
    expect(nextRunAtSeenDuringRun).toBe('2026-06-01T11:00:00.000Z')

    // Second tick at same time does NOT replay missed intervals
    await scheduler.tick()
    expect(runs).toHaveLength(1)
  })

  it('coalesces overlapping due runs into pendingCoalesced and triggers at most 1 follow-up on finish', async () => {
    const nowMs = Date.parse('2026-06-01T10:00:00.000Z')
    const store = new Map<string, WatcherInstance>([
      [
        'w1',
        makeWatcher({
          id: 'w1',
          schedule: { kind: 'interval', expression: '1h', timezone: 'UTC', jitterPercent: 0 },
          nextRunAt: '2026-06-01T09:55:00.000Z',
        }),
      ],
    ])

    let running = true
    const runs: TriggerEvent[] = []
    const scheduler = new WatcherScheduler({
      listWatchers: () => [...store.values()],
      saveWatcher: async (w) => {
        store.set(w.id, w)
      },
      runWatcher: async (_id, trigger) => {
        runs.push(trigger)
      },
      isRunning: () => running,
      flushDeferred: async () => {},
      pruneActivity: async () => {},
      getSettings: () => makeSettings(),
      now: () => nowMs,
      rng: () => 0.5,
    })

    await scheduler.tick()
    expect(runs).toHaveLength(0)
    expect(store.get('w1')?.pendingCoalesced).toBe(true)
    expect(store.get('w1')?.nextRunAt).toBe('2026-06-01T11:00:00.000Z')

    running = false
    await scheduler.notifyRunFinished('w1')
    expect(runs).toHaveLength(1)
    expect(store.get('w1')?.pendingCoalesced).toBe(false)

    // Calling notifyRunFinished again does not launch another follow-up
    await scheduler.notifyRunFinished('w1')
    expect(runs).toHaveLength(1)
  })

  it('skips dot-companion when proactive.enabled === false and flushes deferred once when exiting quietHours', async () => {
    let nowMs = Date.parse('2026-06-01T23:30:00.000Z') // inside 23:00-08:00
    let settings = makeSettings({
      proactive: { enabled: false },
    })

    const store = new Map<string, WatcherInstance>([
      [
        'dot-companion',
        makeWatcher({
          id: 'dot-companion',
          templateId: 'dot-companion',
          nextRunAt: '2026-06-01T23:00:00.000Z',
        }),
      ],
      [
        'daily-recap',
        makeWatcher({
          id: 'daily-recap',
          templateId: 'daily-recap',
          schedule: { kind: 'interval', expression: '24h', timezone: 'UTC', jitterPercent: 0 },
          nextRunAt: '2026-06-01T23:00:00.000Z',
        }),
      ],
    ])

    const ranIds: string[] = []
    let flushCount = 0
    let pruneCount = 0

    const scheduler = new WatcherScheduler({
      listWatchers: () => [...store.values()],
      saveWatcher: async (w) => {
        store.set(w.id, w)
      },
      runWatcher: async (id) => {
        ranIds.push(id)
      },
      isRunning: () => false,
      flushDeferred: async () => {
        flushCount += 1
      },
      pruneActivity: async () => {
        pruneCount += 1
      },
      getSettings: () => settings,
      now: () => nowMs,
      rng: () => 0.5,
    })

    // Inside quiet hours: flushDeferred not called; dot-companion skipped
    await scheduler.tick()
    expect(ranIds).toEqual(['daily-recap'])
    expect(flushCount).toBe(0)
    expect(pruneCount).toBe(1)

    // Exit quiet hours at 08:05 next morning -> flushDeferred called once, pruneActivity once for new day
    nowMs = Date.parse('2026-06-02T08:05:00.000Z')
    await scheduler.tick()
    expect(flushCount).toBe(1)
    expect(pruneCount).toBe(2)

    // Subsequent daytime ticks do not re-flush or re-prune same day
    nowMs = Date.parse('2026-06-02T08:15:00.000Z')
    await scheduler.tick()
    expect(flushCount).toBe(1)
    expect(pruneCount).toBe(2)

    // Enable proactive -> dot-companion runs on next tick
    settings = makeSettings({ proactive: { enabled: true } })
    await scheduler.tick()
    expect(ranIds).toEqual(['daily-recap', 'dot-companion'])
  })
})

describe('EventTriggerMonitor', () => {
  it('performs zero fs.watch and zero directory reads/timers when proactive.enabled === false', async () => {
    const tmp = await makeTempDir()
    const dafeiyuRoot = path.join(tmp, 'dafeiyu')
    const codexRoot = path.join(tmp, 'codex')
    const agyRoot = path.join(tmp, 'agy')
    const watchRoot = path.join(tmp, 'workspace')
    await fs.mkdir(watchRoot, { recursive: true })

    const watchFactory = vi.fn(() => {
      throw new Error('watchFactory must not be called when proactive.enabled is false')
    }) as unknown as typeof fsSync.watch
    const readdirSpy = vi.spyOn(fs, 'readdir')
    const triggers: TriggerEvent[] = []

    const settings = makeSettings({
      allowlistRoots: [watchRoot],
      proactive: { enabled: false },
      sourceConfigs: {
        codex: { rootDir: codexRoot },
        agy: { rootDir: agyRoot },
      },
    })

    const monitor = new EventTriggerMonitor({
      dafeiyuRoot,
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      watchFactory,
      platform: 'win32',
    })

    await monitor.start()
    monitor.handleDshSessionEvent('sess-1', 'turn/end')
    await monitor.pollExternalTranscripts()

    expect(watchFactory).not.toHaveBeenCalled()
    expect(readdirSpy).not.toHaveBeenCalled()
    expect(triggers).toHaveLength(0)

    readdirSpy.mockRestore()
    monitor.stop()
  })

  it('fires agent_idle for DSH after 45s debounce, resetting on turn/start and ignoring owned/excluded/disabled', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    let settings = makeSettings({
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot: path.join(tmp, 'dafeiyu'),
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(['ext-excluded']),
      getOwnedDshSessionIds: () => new Set(['dsh-owned']),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
    })

    await monitor.start()

    // Owned and excluded sessions are ignored
    monitor.handleDshSessionEvent('dsh-owned', 'turn/end')
    monitor.handleDshSessionEvent('ext-excluded', 'turn/end')
    await vi.advanceTimersByTimeAsync(50_000)
    expect(triggers).toHaveLength(0)

    // User DSH session: turn/end -> turn/start cancels -> turn/end fires after 45s
    monitor.handleDshSessionEvent('dsh-user-1', 'turn/end')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(triggers).toHaveLength(0)

    monitor.handleDshSessionEvent('dsh-user-1', 'turn/start')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(triggers).toHaveLength(0)

    monitor.handleDshSessionEvent('dsh-user-1', 'turn/end')
    await vi.advanceTimersByTimeAsync(44_999)
    expect(triggers).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(triggers).toEqual([{ kind: 'agent_idle', sourceId: 'dsh', refId: 'dsh-user-1' }])

    // Disabled dsh source ignores events
    settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      proactive: { enabled: true, wakeOnAgentIdle: true, wakeOnFileBurst: false, cooldownMinutes: 0 },
    })
    monitor.handleDshSessionEvent('dsh-user-2', 'turn/end')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(triggers).toHaveLength(1)

    monitor.stop()
  })

  it('ignores baseline Codex/AGY files, filters subagents/excluded, debounces 45s on growth and 15s on task_complete', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    const codexRoot = path.join(tmp, 'codex')
    const codexSessions = path.join(codexRoot, 'sessions', '2026', '06', '01')
    const agyRoot = path.join(tmp, 'agy')
    await fs.mkdir(codexSessions, { recursive: true })
    await fs.mkdir(agyRoot, { recursive: true })

    // Pre-existing baseline Codex file
    const baselineCodex = path.join(codexSessions, 'rollout-baseline.jsonl')
    await fs.writeFile(
      baselineCodex,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-base' } })}\n`,
      'utf8',
    )

    // Pre-existing baseline AGY file
    const baselineAgyDir = path.join(agyRoot, 'agy-base', '.system_generated', 'logs')
    await fs.mkdir(baselineAgyDir, { recursive: true })
    await fs.writeFile(
      path.join(baselineAgyDir, 'transcript.jsonl'),
      `${JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hi' })}\n`,
      'utf8',
    )

    const settings = makeSettings({
      enabledSources: { dsh: false, codex: true, agy: true },
      sourceConfigs: {
        codex: { rootDir: codexRoot },
        agy: { rootDir: agyRoot },
      },
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot: path.join(tmp, 'dafeiyu'),
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(['codex-excluded', 'agy-excluded']),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
      statPollMs: 60_000,
    })

    await monitor.start()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(triggers).toHaveLength(0)

    // Subagent Codex session (parent_thread_id) and excluded Codex session must be ignored
    const subagentCodex = path.join(codexSessions, 'rollout-sub.jsonl')
    await fs.writeFile(
      subagentCodex,
      `${JSON.stringify({
        type: 'session_meta',
        payload: { id: 'codex-sub', parent_thread_id: 'parent-1' },
      })}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`,
      'utf8',
    )
    const excludedCodex = path.join(codexSessions, 'rollout-excl.jsonl')
    await fs.writeFile(
      excludedCodex,
      `${JSON.stringify({
        type: 'session_meta',
        payload: { id: 'codex-excluded' },
      })}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`,
      'utf8',
    )

    // Subagent AGY (no USER_EXPLICIT) and excluded AGY must be ignored
    const subAgyDir = path.join(agyRoot, 'agy-sub', '.system_generated', 'logs')
    await fs.mkdir(subAgyDir, { recursive: true })
    await fs.writeFile(
      path.join(subAgyDir, 'transcript.jsonl'),
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'subagent output' })}\n`,
      'utf8',
    )
    const exclAgyDir = path.join(agyRoot, 'agy-excluded', '.system_generated', 'logs')
    await fs.mkdir(exclAgyDir, { recursive: true })
    await fs.writeFile(
      path.join(exclAgyDir, 'transcript.jsonl'),
      `${JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'excluded' })}\n`,
      'utf8',
    )

    await monitor.pollExternalTranscripts()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(triggers).toHaveLength(0)

    // New real Codex file without task_complete -> 45s debounce, resets when more bytes arrive
    const realCodex = path.join(codexSessions, 'rollout-real.jsonl')
    await fs.writeFile(
      realCodex,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-real-1' } })}\n`,
      'utf8',
    )
    await monitor.pollExternalTranscripts()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(triggers).toHaveLength(0)

    // Appending more activity resets 45s debounce
    await fs.appendFile(
      realCodex,
      `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'working' } })}\n`,
      'utf8',
    )
    await monitor.pollExternalTranscripts()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(triggers).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(triggers).toEqual([{ kind: 'agent_idle', sourceId: 'codex', refId: 'codex-real-1' }])

    // Appending task_complete triggers after 15s
    await fs.appendFile(
      realCodex,
      `${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`,
      'utf8',
    )
    await monitor.pollExternalTranscripts()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(triggers).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(triggers).toHaveLength(2)
    expect(triggers[1]).toEqual({ kind: 'agent_idle', sourceId: 'codex', refId: 'codex-real-1' })

    // Baseline AGY conversation grows with PLANNER_RESPONSE -> fires after 45s
    await fs.appendFile(
      path.join(baselineAgyDir, 'transcript.jsonl'),
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'done' })}\n`,
      'utf8',
    )
    await monitor.pollExternalTranscripts()
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toHaveLength(3)
    expect(triggers[2]).toEqual({ kind: 'agent_idle', sourceId: 'agy', refId: 'agy-base' })

    monitor.stop()
  })

  it('fires file_burst at >=10 distinct non-ignored files + 45s trailing debounce, ignoring dafeiyu/node_modules/.git/*.tmp/escaping symlinks', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    const dafeiyuRoot = path.join(tmp, 'dafeiyu')
    const watchRoot = path.join(tmp, 'workspace')
    const outsideDir = path.join(tmp, 'outside')
    await fs.mkdir(dafeiyuRoot, { recursive: true })
    await fs.mkdir(watchRoot, { recursive: true })
    await fs.mkdir(path.join(watchRoot, 'node_modules', 'pkg'), { recursive: true })
    await fs.mkdir(path.join(watchRoot, '.git', 'objects'), { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8')

    // Create symlink inside watchRoot pointing outside watchRoot
    const escapeLink = path.join(watchRoot, 'escape-link')
    let symlinkCreated = false
    try {
      await fs.symlink(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir')
      symlinkCreated = true
    } catch {
      symlinkCreated = false
    }

    const fakeWatchers: Array<{
      cb: fsSync.WatchListener<string>
      closed: boolean
    }> = []

    const watchFactory = vi.fn((_dir: fsSync.PathLike, _opts: unknown, cb: fsSync.WatchListener<string>) => {
      const entry = { cb, closed: false }
      fakeWatchers.push(entry)
      return {
        on: vi.fn().mockReturnThis(),
        close: vi.fn(() => {
          entry.closed = true
        }),
      } as unknown as fsSync.FSWatcher
    }) as unknown as typeof fsSync.watch

    const settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      allowlistRoots: [dafeiyuRoot, watchRoot],
      proactive: {
        enabled: true,
        wakeOnAgentIdle: false,
        wakeOnFileBurst: true,
        fileBurstThreshold: 10,
        fileBurstWindowSec: 300,
        fileBurstDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot,
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
      platform: 'win32',
      watchFactory,
    })

    await monitor.start()
    // dafeiyuRoot is excluded; only watchRoot gets an FSWatcher
    expect(watchFactory).toHaveBeenCalledTimes(1)
    const watcher = fakeWatchers[0]!

    // Emit ignored paths (node_modules, .git, *.tmp, and escaping symlink) -> none count
    await fs.writeFile(path.join(watchRoot, 'node_modules', 'pkg', 'a.js'), 'x', 'utf8')
    await fs.writeFile(path.join(watchRoot, '.git', 'objects', 'aa'), 'x', 'utf8')
    await fs.writeFile(path.join(watchRoot, 'scratch.tmp'), 'x', 'utf8')
    watcher.cb('change', 'node_modules/pkg/a.js')
    watcher.cb('change', '.git/objects/aa')
    watcher.cb('change', 'scratch.tmp')
    if (symlinkCreated) {
      watcher.cb('change', 'escape-link/secret.txt')
    }

    // Create 9 real distinct files (< 10 threshold) -> should NOT trigger
    for (let i = 1; i <= 9; i += 1) {
      const name = `src-${i}.ts`
      await fs.writeFile(path.join(watchRoot, name), `export const v = ${i}`, 'utf8')
      watcher.cb('rename', name)
    }
    await flushIo(30)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(triggers).toHaveLength(0)

    // 10th distinct file crosses threshold and starts 45s trailing debounce
    await fs.writeFile(path.join(watchRoot, 'src-10.ts'), 'export const v = 10', 'utf8')
    watcher.cb('rename', 'src-10.ts')
    await waitForCondition(() => vi.getTimerCount() >= 1)

    await vi.advanceTimersByTimeAsync(44_999)
    expect(triggers).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(triggers).toHaveLength(1)
    expect(triggers[0]).toMatchObject({
      kind: 'file_burst',
      fileCount: 10,
    })
    if (triggers[0]?.kind === 'file_burst') {
      expect(triggers[0].sampleFiles).toHaveLength(10)
    }

    // stop() closes all FSWatchers
    monitor.stop()
    expect(watcher.closed).toBe(true)
  })

  it('falls back to bounded fs.stat polling on Linux and enforces 20m cooldown coalescing pendingEvent', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    const dafeiyuRoot = path.join(tmp, 'dafeiyu')
    const watchRoot = path.join(tmp, 'linux-repo')
    await fs.mkdir(dafeiyuRoot, { recursive: true })
    await fs.mkdir(watchRoot, { recursive: true })
    // Pre-existing baseline files (12 files) must NOT fire on start
    for (let i = 1; i <= 12; i += 1) {
      await fs.writeFile(path.join(watchRoot, `pre-${i}.ts`), 'init', 'utf8')
    }

    const settings = makeSettings({
      enabledSources: { dsh: true, codex: false, agy: false },
      allowlistRoots: [watchRoot],
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: true,
        agentIdleDebounceSec: 45,
        fileBurstThreshold: 10,
        fileBurstWindowSec: 300,
        fileBurstDebounceSec: 45,
        cooldownMinutes: 20,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot,
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
      platform: 'linux',
      linuxPollMs: 30_000,
    })

    await monitor.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(triggers).toHaveLength(0)

    // 1) Fire first agent_idle -> emits immediately and starts 20m cooldown
    monitor.handleDshSessionEvent('s-1', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toEqual([{ kind: 'agent_idle', sourceId: 'dsh', refId: 's-1' }])

    // 2) Inside 20m cooldown: emit two more events -> coalesced into at most 1 pendingEvent (latest wins)
    monitor.handleDshSessionEvent('s-2', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toHaveLength(1)

    // Create 10 new files in linux-repo -> detected by 30s poll -> 45s debounce -> coalesced into pendingEvent
    for (let i = 1; i <= 10; i += 1) {
      await fs.writeFile(path.join(watchRoot, `new-${i}.ts`), 'updated', 'utf8')
    }
    await vi.advanceTimersByTimeAsync(30_000) // Linux poll runs
    await waitForCondition(() => vi.getTimerCount() >= 3)
    await vi.advanceTimersByTimeAsync(45_000) // file_burst trailing debounce fires inside cooldown
    expect(triggers).toHaveLength(1)

    // Advance remaining cooldown (20m total from first emit) -> single coalesced pendingEvent emits
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(triggers).toHaveLength(2)
    expect(triggers[1]?.kind).toBe('file_burst')

    // 3) stop() cancels pending timers so nothing fires afterward
    monitor.handleDshSessionEvent('s-3', 'turn/end')
    monitor.stop()
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(triggers).toHaveLength(2)
  })

  it('reconfigure() closes watchers on disable and excludes dafeiyuRoot when an ancestor is watched', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    const dafeiyuRoot = path.join(tmp, 'dafeiyu')
    await fs.mkdir(dafeiyuRoot, { recursive: true })

    const watchers: Array<{ cb: fsSync.WatchListener<string>; closed: boolean }> = []
    const watchFactory = vi.fn((_dir: fsSync.PathLike, _opts: unknown, cb: fsSync.WatchListener<string>) => {
      const entry = { cb, closed: false }
      watchers.push(entry)
      return {
        on: vi.fn().mockReturnThis(),
        close: vi.fn(() => {
          entry.closed = true
        }),
      } as unknown as fsSync.FSWatcher
    }) as unknown as typeof fsSync.watch

    let settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      allowlistRoots: [tmp], // ancestor of dafeiyuRoot
      proactive: {
        enabled: true,
        wakeOnAgentIdle: false,
        wakeOnFileBurst: true,
        fileBurstThreshold: 10,
        fileBurstWindowSec: 300,
        fileBurstDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot,
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
      platform: 'win32',
      watchFactory,
    })

    await monitor.start()
    expect(watchers).toHaveLength(1)

    // 12 files inside dafeiyuRoot must NOT trigger file_burst even though ancestor tmp is watched
    for (let i = 1; i <= 12; i += 1) {
      const name = `dafeiyu/activity-${i}.jsonl`
      await fs.writeFile(path.join(tmp, name), 'x', 'utf8')
      watchers[0]!.cb('change', name)
    }
    await flushIo()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(triggers).toHaveLength(0)

    // Disable via reconfigure() -> closes active FSWatcher
    settings = makeSettings({ proactive: { enabled: false } })
    await monitor.reconfigure()
    expect(watchers[0]!.closed).toBe(true)

    // Re-enable via reconfigure() -> arms a fresh FSWatcher
    settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      allowlistRoots: [tmp],
      proactive: { enabled: true, wakeOnAgentIdle: false, wakeOnFileBurst: true },
    })
    await monitor.reconfigure()
    expect(watchers).toHaveLength(2)

    monitor.stop()
    expect(watchers[1]!.closed).toBe(true)
  })

  it('re-validates coalesced pendingEvent on cooldown expiry and does not advance lastEmittedAt when discarded (Finding 1)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    let settings = makeSettings({
      enabledSources: { dsh: true, codex: false, agy: false },
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 20,
      },
    })
    const excluded = new Set<string>()
    const triggers: TriggerEvent[] = []

    const monitor = new EventTriggerMonitor({
      dafeiyuRoot: path.join(tmp, 'dafeiyu'),
      getSettings: () => settings,
      getExcludedExternalIds: () => excluded,
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
    })

    await monitor.start()

    // First event fires immediately and starts 20m cooldown
    monitor.handleDshSessionEvent('s-1', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toHaveLength(1)

    // Second event enters cooldown as pendingEvent
    monitor.handleDshSessionEvent('s-2', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toHaveLength(1)

    // Disable dsh source before cooldown expires -> pendingEvent must be discarded
    settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 20,
      },
    })
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(triggers).toHaveLength(1)

    // Re-enable dsh right after: because lastEmittedAt was NOT advanced by the discarded pendingEvent,
    // a new event fires immediately without waiting another 20m cooldown!
    settings = makeSettings({
      enabledSources: { dsh: true, codex: false, agy: false },
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 20,
      },
    })
    monitor.handleDshSessionEvent('s-3', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(triggers).toHaveLength(2)
    expect(triggers[1]).toEqual({ kind: 'agent_idle', sourceId: 'dsh', refId: 's-3' })

    // Also test notifyWatcherCooldownCleared() with excluded refId -> discarded cleanly
    monitor.handleDshSessionEvent('s-4', 'turn/end')
    await vi.advanceTimersByTimeAsync(45_000)
    excluded.add('s-4')
    monitor.notifyWatcherCooldownCleared()
    expect(triggers).toHaveLength(2)

    monitor.stop()
  })

  it('launches WatcherScheduler runWatcher non-blockingly and aborts stale ticks on stop()/start() (Finding 2)', async () => {
    let nowMs = Date.parse('2026-06-01T10:00:00.000Z')
    const store = new Map<string, WatcherInstance>([
      [
        'w1',
        makeWatcher({
          id: 'w1',
          schedule: { kind: 'interval', expression: '1h', timezone: 'UTC', jitterPercent: 0 },
          nextRunAt: '2026-06-01T09:50:00.000Z',
        }),
      ],
    ])

    const resolvers = new Map<string, () => void>()
    const runningIds = new Set<string>()
    const runStartedIds: string[] = []
    let releaseSave!: () => void
    let gateSave = false

    const scheduler = new WatcherScheduler({
      listWatchers: () => [...store.values()],
      saveWatcher: async (w) => {
        if (gateSave) {
          await new Promise<void>((r) => {
            releaseSave = r
          })
        }
        store.set(w.id, w)
      },
      runWatcher: async (id) => {
        runningIds.add(id)
        runStartedIds.push(id)
        await new Promise<void>((r) => {
          resolvers.set(id, r)
        })
        runningIds.delete(id)
      },
      isRunning: (id) => runningIds.has(id),
      flushDeferred: async () => {},
      pruneActivity: async () => {},
      getSettings: () => makeSettings(),
      now: () => nowMs,
      rng: () => 0.5,
    })

    // 1) tick() returns immediately without awaiting the full runWatcher promise
    await scheduler.tick()
    expect(runStartedIds).toEqual(['w1'])
    expect(runningIds.has('w1')).toBe(true)

    // Subsequent tick while w1 is still running observes isRunning() === true and sets pendingCoalesced
    nowMs = Date.parse('2026-06-01T11:05:00.000Z')
    await scheduler.tick()
    expect(store.get('w1')?.pendingCoalesced).toBe(true)
    resolvers.get('w1')?.()
    await flushIo(2)

    // 2) stop() -> start() while tick() is paused at saveWatcher aborts stale tick & allows new generation tick
    gateSave = true
    nowMs = Date.parse('2026-06-01T13:00:00.000Z')
    store.set('w1', {
      ...store.get('w1')!,
      nextRunAt: '2026-06-01T12:55:00.000Z',
      pendingCoalesced: false,
    })

    const staleTick = scheduler.tick()
    await flushIo(2)
    scheduler.stop()
    scheduler.start()

    // While staleTick is STILL paused, add w2 and verify fresh generation tick is NOT blocked
    store.set(
      'w2',
      makeWatcher({
        id: 'w2',
        schedule: { kind: 'interval', expression: '1h', timezone: 'UTC', jitterPercent: 0 },
        nextRunAt: '2026-06-01T12:55:00.000Z',
      }),
    )
    gateSave = false
    await scheduler.tick()
    expect(runStartedIds).toEqual(['w1', 'w1', 'w2'])
    resolvers.get('w1')?.()
    resolvers.get('w2')?.()
    await flushIo(2)

    // Unblock staleTick -> sees stale generation and aborts WITHOUT calling runWatcher again
    releaseSave()
    await staleTick
    expect(runStartedIds).toEqual(['w1', 'w1', 'w2'])
    scheduler.stop()
  })

  it('excludes non-existent dafeiyuRoot under a symlinked/junctioned ancestor (Finding 3) and ignores dangling symlinks (Finding 4)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const tmp = await makeTempDir()
    const realBase = path.join(tmp, 'real-base')
    const linkBase = path.join(tmp, 'link-base')
    await fs.mkdir(realBase, { recursive: true })

    let linkCreated = false
    try {
      await fs.symlink(realBase, linkBase, process.platform === 'win32' ? 'junction' : 'dir')
      linkCreated = true
    } catch {
      linkCreated = false
    }

    const effectiveWatchRoot = linkCreated ? realBase : tmp
    // dafeiyuRoot does NOT exist yet at start() time and sits under the symlinked/junctioned path
    const dafeiyuRoot = path.join(linkCreated ? linkBase : tmp, 'dafeiyu')

    const watchers: Array<{ cb: fsSync.WatchListener<string>; closed: boolean }> = []
    const watchFactory = vi.fn((_dir: fsSync.PathLike, _opts: unknown, cb: fsSync.WatchListener<string>) => {
      const entry = { cb, closed: false }
      watchers.push(entry)
      return {
        on: vi.fn().mockReturnThis(),
        close: vi.fn(() => {
          entry.closed = true
        }),
      } as unknown as fsSync.FSWatcher
    }) as unknown as typeof fsSync.watch

    const settings = makeSettings({
      enabledSources: { dsh: false, codex: false, agy: false },
      allowlistRoots: [effectiveWatchRoot],
      proactive: {
        enabled: true,
        wakeOnAgentIdle: false,
        wakeOnFileBurst: true,
        fileBurstThreshold: 10,
        fileBurstWindowSec: 300,
        fileBurstDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot,
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      now: () => Date.now(),
      platform: 'win32',
      watchFactory,
    })

    await monitor.start()
    expect(watchers).toHaveLength(1)

    // Create dafeiyuRoot AFTER start() and emit 10 events inside it -> must still be ignored
    await fs.mkdir(dafeiyuRoot, { recursive: true })
    for (let i = 1; i <= 10; i += 1) {
      const name = `dafeiyu/post-${i}.jsonl`
      await fs.writeFile(path.join(effectiveWatchRoot, name), 'x', 'utf8')
      watchers[0]!.cb('change', name)
    }

    // Also create 10 dangling symlinks inside effectiveWatchRoot -> must NOT count toward file_burst
    for (let i = 1; i <= 10; i += 1) {
      const linkPath = path.join(effectiveWatchRoot, `dangling-${i}.txt`)
      try {
        await fs.symlink(path.join(tmp, 'nonexistent-outside', `target-${i}.txt`), linkPath, 'file')
        watchers[0]!.cb('rename', `dangling-${i}.txt`)
      } catch {
        // Skip symlink creation if platform policy restricts file symlinks
      }
    }

    await flushIo(30)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(triggers).toHaveLength(0)

    monitor.stop()
  })

  it('single-flights concurrent pollExternalTranscripts() and discards stale results across stop()/start() (Finding 5)', async () => {
    const tmp = await makeTempDir()
    const codexRoot = path.join(tmp, 'codex')
    const codexSessions = path.join(codexRoot, 'sessions')
    await fs.mkdir(codexSessions, { recursive: true })

    const settings = makeSettings({
      enabledSources: { dsh: false, codex: true, agy: false },
      sourceConfigs: { codex: { rootDir: codexRoot } },
      proactive: {
        enabled: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: false,
        agentIdleDebounceSec: 45,
        cooldownMinutes: 0,
      },
    })

    const triggers: TriggerEvent[] = []
    const monitor = new EventTriggerMonitor({
      dafeiyuRoot: path.join(tmp, 'dafeiyu'),
      getSettings: () => settings,
      getExcludedExternalIds: () => new Set(),
      getOwnedDshSessionIds: () => new Set(),
      onTrigger: (evt) => triggers.push(evt),
      statPollMs: 60_000,
    })

    await monitor.start()

    // Create a new rollout file after baseline
    const rollout = path.join(codexSessions, 'rollout-1.jsonl')
    await fs.writeFile(
      rollout,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-sf-1' } })}\n`,
      'utf8',
    )

    // Two overlapping pollExternalTranscripts() calls share the single-flight promise
    const readdirSpy = vi.spyOn(fs, 'readdir')
    const p1 = monitor.pollExternalTranscripts()
    const p2 = monitor.pollExternalTranscripts()
    expect(p1).toBe(p2)
    await Promise.all([p1, p2])
    expect(readdirSpy).toHaveBeenCalledTimes(1)
    readdirSpy.mockRestore()

    // Stop and restart mid-poll -> stale poll must not leak triggers or corrupt fresh baseline
    const pStale = monitor.pollExternalTranscripts()
    monitor.stop()
    await monitor.start()
    await pStale
    expect(triggers).toHaveLength(0)

    monitor.stop()
  })
})
