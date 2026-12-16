import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS } from '../src/shared/constants.js'
import type { AttentionItem, StewardSegment, TaskCard, TurnOrigin } from '../src/shared/schemas.js'
import { buildDeterministicHandoff, buildStewardFrozenPrompt } from '../src/host/prompts.js'
import { SegmentManager, isWithinQuietHours, type SegmentHostBridge } from '../src/host/segments.js'
import type { SessionOwnership } from '../src/host/sentinel.js'
import { createTestStore } from './setup.js'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushAsync(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

interface FakeBridgeOptions {
  measureTokens?: SegmentHostBridge['measureTokens']
  compactSession?: SegmentHostBridge['compactSession']
  summarizeForHandoff?: SegmentHostBridge['summarizeForHandoff']
  createStewardSession?: SegmentHostBridge['createStewardSession']
  archiveSession?: SegmentHostBridge['archiveSession']
}

function createFakeBridge(overrides?: FakeBridgeOptions) {
  let nextSid = 1
  const createdSessions: Array<{ sessionId: string; cwd: string; title: string; frozenPrompt: string }> = []
  const compactedSessions: string[] = []
  const summarizedSessions: string[] = []
  const archivedSessions: string[] = []
  const detachedSessions: string[] = []
  const activeChanged: StewardSegment[] = []
  const deliveredMessages: Array<{
    sessionId: string
    text: string
    opts: { wake: boolean; origin: TurnOrigin }
  }> = []

  const bridge: SegmentHostBridge = {
    createStewardSession: async (opts) => {
      if (overrides?.createStewardSession) {
        return overrides.createStewardSession(opts)
      }
      const sessionId = `steward-sess-${nextSid++}`
      createdSessions.push({ sessionId, ...opts })
      return { sessionId }
    },
    measureTokens: async (sessionId) => {
      if (overrides?.measureTokens) {
        return overrides.measureTokens(sessionId)
      }
      return { totalTokens: 100, surfaceTokens: 100, contextWindow: 1000 }
    },
    compactSession: async (sessionId) => {
      compactedSessions.push(sessionId)
      if (overrides?.compactSession) {
        return overrides.compactSession(sessionId)
      }
      return { ok: true }
    },
    summarizeForHandoff: async (sessionId) => {
      summarizedSessions.push(sessionId)
      if (overrides?.summarizeForHandoff) {
        return overrides.summarizeForHandoff(sessionId)
      }
      return {
        markdown: `# Handoff from ${sessionId}\n\n## 1. Active & Waiting Task Cards\n- None.\n\n## 2. Open Attention Items\n- None.\n\n## 3. Key Conclusions & Decisions\n- Wrapped up initial exploration.\n\n## 4. Open Questions\n- None.\n\n## 5. One-Line Summary\nClean handoff from ${sessionId}.`,
        oneLine: `Clean handoff from ${sessionId}.`,
      }
    },
    archiveSession: async (sessionId) => {
      archivedSessions.push(sessionId)
      if (overrides?.archiveSession) {
        return overrides.archiveSession(sessionId)
      }
    },
    deliverMessage: async (sessionId, text, opts) => {
      deliveredMessages.push({ sessionId, text, opts })
    },
    detachSessionListeners: (sessionId) => {
      detachedSessions.push(sessionId)
    },
    onActiveSegmentChanged: (seg) => {
      activeChanged.push(seg)
    },
  }

  return {
    bridge,
    createdSessions,
    compactedSessions,
    summarizedSessions,
    archivedSessions,
    detachedSessions,
    activeChanged,
    deliveredMessages,
  }
}

describe('prompts & SegmentManager', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  it('buildStewardFrozenPrompt and buildDeterministicHandoff produce deterministic bounded sections', () => {
    const prompt1 = buildStewardFrozenPrompt({
      memory: {
        user: 'Prefers concise technical summaries.',
        memory: 'Working on dsh-dafeiyu plugin.',
        habits: 'Runs tests before committing.',
      },
      handoffMarkdown: '## 5. One-Line Summary\nPrevious segment finished Task 5.',
      displayName: 'Dafeiyu',
      timezone: 'Asia/Shanghai',
    })
    const prompt2 = buildStewardFrozenPrompt({
      memory: {
        user: 'Prefers concise technical summaries.',
        memory: 'Working on dsh-dafeiyu plugin.',
        habits: 'Runs tests before committing.',
      },
      handoffMarkdown: '## 5. One-Line Summary\nPrevious segment finished Task 5.',
      displayName: 'Dafeiyu',
      timezone: 'Asia/Shanghai',
    })

    expect(prompt1).toBe(prompt2)
    expect(prompt1).toContain('Dafeiyu')
    expect(prompt1).toContain('Asia/Shanghai')
    expect(prompt1).toContain('USER.md')
    expect(prompt1).toContain('Prefers concise technical summaries.')
    expect(prompt1).toContain('MEMORY.md')
    expect(prompt1).toContain('Working on dsh-dafeiyu plugin.')
    expect(prompt1).toContain('HABITS.md')
    expect(prompt1).toContain('Runs tests before committing.')
    expect(prompt1).toContain('Previous segment finished Task 5.')

    const cards: TaskCard[] = [
      {
        id: 'tc_01',
        title: 'Refactor auth handler',
        description: 'Extract JWT verifier',
        status: 'waiting_human',
        priority: 'high',
        engine: 'codex',
        origin: 'steward_split',
        isCandidate: false,
        followUpCount: 0,
        progressNote: 'Waiting on key rotation decision',
        pendingQuestion: { question: 'Use RS256 or EdDSA?' },
        createdAt: '2026-12-15T01:00:00.000Z',
        updatedAt: '2026-12-15T01:05:00.000Z',
        tags: [],
      },
    ]
    const attention: AttentionItem[] = [
      {
        id: 'att_01',
        kind: 'cwd_allowlist',
        title: 'Allow CWD',
        summary: 'Allow D:/projects/app for worker',
        relatedId: 'tc_01',
        status: 'open',
        createdAt: '2026-12-15T01:05:00.000Z',
      },
    ]
    const conclusions = Array.from({ length: 10 }, (_, idx) => `Decision #${idx + 1}`)

    const handoff = buildDeterministicHandoff({
      segmentSeq: 2,
      activeCards: cards,
      openAttention: attention,
      recentConclusions: conclusions,
    })

    const sectionHeadings = handoff.markdown.match(/^## \d+\./gm) ?? []
    expect(sectionHeadings).toHaveLength(5)
    expect(handoff.markdown).toContain('tc_01')
    expect(handoff.markdown).toContain('Waiting on key rotation decision')
    expect(handoff.markdown).toContain('att_01')
    expect(handoff.markdown).toContain('Use RS256 or EdDSA?')
    expect(handoff.markdown).not.toContain('Decision #1\n')
    expect(handoff.markdown).not.toContain('Decision #2\n')
    expect(handoff.markdown).toContain('Decision #3')
    expect(handoff.markdown).toContain('Decision #10')
    expect(handoff.oneLine).not.toContain('\n')
    expect(handoff.oneLine.length).toBeGreaterThan(0)
  })

  it('ensureActiveSegment creates seq 1 with frozen memory prompt and enforces single-active invariant', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await fs.writeFile(ctx.paths.memoryFile('user'), 'User profile content', 'utf8')
    await fs.writeFile(ctx.paths.memoryFile('memory'), 'Long-term memory content', 'utf8')
    await fs.writeFile(ctx.paths.memoryFile('habits'), 'Habits content', 'utf8')
    await ctx.store.updateSettings({ displayName: 'Dafeiyu', timezone: 'Asia/Shanghai' })

    const ownershipMap = new Map<string, SessionOwnership>()
    const ownershipRegistry = {
      register: (sid: string, ownership: SessionOwnership) => ownershipMap.set(sid, ownership),
      unregister: (sid: string) => ownershipMap.delete(sid),
    }
    const fake = createFakeBridge()
    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry,
      now: () => Date.parse('2026-12-15T08:00:00.000Z'),
    })

    const [segA, segB] = await Promise.all([
      manager.ensureActiveSegment(),
      manager.ensureActiveSegment(),
    ])
    const segC = await manager.ensureActiveSegment()

    expect(segA.seq).toBe(1)
    expect(segA.status).toBe('active')
    expect(segB.id).toBe(segA.id)
    expect(segC.id).toBe(segA.id)
    expect(fake.createdSessions).toHaveLength(1)

    const frozenPrompt = fake.createdSessions[0]!.frozenPrompt
    expect(frozenPrompt).toContain('USER.md')
    expect(frozenPrompt).toContain('User profile content')
    expect(frozenPrompt).toContain('MEMORY.md')
    expect(frozenPrompt).toContain('Long-term memory content')
    expect(frozenPrompt).toContain('HABITS.md')
    expect(frozenPrompt).toContain('Habits content')

    expect(manager.getActiveSegment()?.id).toBe(segA.id)
    expect(manager.isStewardSession(segA.sessionId)).toBe(true)
    expect(manager.isStewardSession('ordinary-dsh-session')).toBe(false)
    expect(ownershipMap.get(segA.sessionId)?.role).toBe('steward')
    expect(ctx.store.getMeta().activeSegmentId).toBe(segA.id)
  })

  it('auto-compacts at >= 0.65 token ratio and enforces 2-turn cooldown', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    let measureQueue: Array<{ totalTokens: number; surfaceTokens: number; contextWindow: number }> = [
      { totalTokens: 649, surfaceTokens: 400, contextWindow: 1000 }, // Turn 1: below 0.65
      { totalTokens: 650, surfaceTokens: 400, contextWindow: 1000 }, // Turn 2: triggers compact
      { totalTokens: 200, surfaceTokens: 200, contextWindow: 1000 }, // Post-compact: below 0.55
      { totalTokens: 800, surfaceTokens: 400, contextWindow: 1000 }, // Turn 3: in 2-turn cooldown -> skip!
      { totalTokens: 700, surfaceTokens: 400, contextWindow: 1000 }, // Turn 4: 4 - 2 = 2 >= 2 -> compact!
      { totalTokens: 250, surfaceTokens: 250, contextWindow: 1000 }, // Post-compact: below 0.55
    ]

    const fake = createFakeBridge({
      measureTokens: async () => measureQueue.shift() ?? { totalTokens: 100, surfaceTokens: 100, contextWindow: 1000 },
    })
    let nowMs = Date.parse('2026-12-15T10:00:00.000Z')
    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      now: () => nowMs,
    })

    const seg = await manager.ensureActiveSegment()

    // Turn 1: 0.649 -> none
    manager.markTurnStart(seg.sessionId, 'user')
    const r1 = await manager.onTurnEnd(seg.sessionId, { nowMs: (nowMs += 1000) })
    expect(r1.action).toBe('none')
    expect(r1.segment.compactionCount).toBe(0)

    // Turn 2: 0.650 -> compacted
    manager.markTurnStart(seg.sessionId, 'user')
    const r2 = await manager.onTurnEnd(seg.sessionId, { nowMs: (nowMs += 1000) })
    expect(r2.action).toBe('compacted')
    expect(r2.segment.compactionCount).toBe(1)
    expect(fake.compactedSessions).toHaveLength(1)

    // Turn 3: 0.800, but 1 turn since compaction -> cooldown blocks re-trigger
    manager.markTurnStart(seg.sessionId, 'user')
    const r3 = await manager.onTurnEnd(seg.sessionId, { nowMs: (nowMs += 1000) })
    expect(r3.action).toBe('none')
    expect(r3.segment.compactionCount).toBe(1)
    expect(fake.compactedSessions).toHaveLength(1)

    // Turn 4: 0.700, 2 turns since compaction -> compacts again
    manager.markTurnStart(seg.sessionId, 'user')
    const r4 = await manager.onTurnEnd(seg.sessionId, { nowMs: (nowMs += 1000) })
    expect(r4.action).toBe('compacted')
    expect(r4.segment.compactionCount).toBe(2)
    expect(fake.compactedSessions).toHaveLength(2)
  })

  it('auto-rotates on post-compact surfaceTokens >= 0.55, compactionCount >= 3, compaction failure, daily rollover (>= 6 turns in Asia/Shanghai), and manual rotation', async () => {
    // (a) Post-compact surfaceTokens / contextWindow >= 0.55 -> overflow
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      let calls = 0
      const fake = createFakeBridge({
        measureTokens: async () => {
          calls += 1
          return calls === 1
            ? { totalTokens: 700, surfaceTokens: 600, contextWindow: 1000 }
            : { totalTokens: 550, surfaceTokens: 550, contextWindow: 1000 }
        },
      })
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })
      const seg1 = await manager.ensureActiveSegment()
      const res = await manager.onTurnEnd(seg1.sessionId)
      expect(res.action).toBe('rotated')
      expect(res.segment.seq).toBe(2)
      const all = manager.listSegments()
      expect(all[0]!.status).toBe('archived')
      expect(all[0]!.rotateReason).toBe('overflow')
    }

    // (b) compactionCount >= 3 -> compaction_cap
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const fake = createFakeBridge({
        measureTokens: async () => ({ totalTokens: 700, surfaceTokens: 200, contextWindow: 1000 }),
      })
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })
      const seg1 = await manager.ensureActiveSegment()
      await ctx.store.table('segments').update(seg1.id, (cur) => ({
        ...cur,
        compactionCount: DEFAULTS.maxCompactionsPerSegment - 1,
      }))
      const res = await manager.onTurnEnd(seg1.sessionId)
      expect(res.action).toBe('rotated')
      expect(res.segment.seq).toBe(2)
      expect(manager.listSegments()[0]!.rotateReason).toBe('compaction_cap')
    }

    // (c) compaction fails -> overflow fallback rotation
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const fake = createFakeBridge({
        measureTokens: async () => ({ totalTokens: 750, surfaceTokens: 300, contextWindow: 1000 }),
        compactSession: async () => ({ ok: false, error: 'no compactor backend' }),
      })
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })
      const seg1 = await manager.ensureActiveSegment()
      const res = await manager.onTurnEnd(seg1.sessionId)
      expect(res.action).toBe('rotated')
      expect(res.segment.seq).toBe(2)
      expect(manager.listSegments()[0]!.rotateReason).toBe('overflow')
    }

    // (d) calendar day rollover in Asia/Shanghai: < 6 turns skips, >= 6 turns rotates
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      await ctx.store.updateSettings({ timezone: 'Asia/Shanghai' })
      // 2026-12-15 23:50 Asia/Shanghai == 2026-12-15T15:50:00Z
      let nowMs = Date.parse('2026-12-15T15:50:00.000Z')
      const fake = createFakeBridge()
      const manager = new SegmentManager({
        store: ctx.store,
        bridge: fake.bridge,
        now: () => nowMs,
      })
      const seg1 = await manager.ensureActiveSegment()

      // Run 5 turns (< 6)
      for (let i = 0; i < 5; i += 1) {
        await manager.onTurnEnd(seg1.sessionId, { nowMs: (nowMs += 60_000) })
      }
      // Now 2026-12-15 23:55 Asia/Shanghai -> same day
      expect(await manager.maybeDailyRollover(nowMs)).toBe(false)

      // Advance 10 min -> 2026-12-16 00:05 Asia/Shanghai (still 2026-12-15 in UTC!)
      const nextDayShanghaiMs = Date.parse('2026-12-15T16:05:00.000Z')
      expect(await manager.maybeDailyRollover(nextDayShanghaiMs)).toBe(false) // turnCount is 5 < 6

      // 6th turn completes -> now turnCount === 6
      await manager.onTurnEnd(seg1.sessionId, { nowMs: nextDayShanghaiMs })
      expect(await manager.maybeDailyRollover(nextDayShanghaiMs + 1000)).toBe(true)

      const segments = manager.listSegments()
      expect(segments).toHaveLength(2)
      expect(segments[0]!.rotateReason).toBe('daily_rollover')
      expect(segments[1]!.status).toBe('active')
      // Same day second check does not re-rotate
      expect(await manager.maybeDailyRollover(nextDayShanghaiMs + 60_000)).toBe(false)
    }

    // (e) manual rotation + archived segment registered read-only in ownershipRegistry
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const ownershipMap = new Map<string, SessionOwnership>()
      const ownershipRegistry = {
        register: (sid: string, ownership: SessionOwnership) => ownershipMap.set(sid, ownership),
        unregister: (sid: string) => ownershipMap.delete(sid),
      }
      const fake = createFakeBridge()
      const manager = new SegmentManager({
        store: ctx.store,
        bridge: fake.bridge,
        ownershipRegistry,
      })

      const seg1 = await manager.ensureActiveSegment()
      const seg2 = await manager.rotateSegment('manual')

      expect(seg2.seq).toBe(2)
      expect(seg2.status).toBe('active')
      expect(manager.listSegments()[0]!.status).toBe('archived')
      expect(manager.listSegments()[0]!.rotateReason).toBe('manual')
      expect(fake.detachedSessions).toEqual([seg1.sessionId])
      expect(fake.archivedSessions).toEqual([seg1.sessionId])
      expect(fake.activeChanged.map((s) => s.id)).toEqual([seg1.id, seg2.id])

      expect(ownershipMap.get(seg1.sessionId)?.accessMode).toBe('readonly')
      expect(ownershipMap.get(seg1.sessionId)?.permissionTier).toBe('readonly')
      expect(ownershipMap.get(seg2.sessionId)?.role).toBe('steward')
      expect(manager.isStewardSession(seg1.sessionId)).toBe(true)
      expect(manager.isStewardSession(seg2.sessionId)).toBe(true)
    }
  })

  it('[Review Focus #3] buffers concurrent inputs during rotation, handles new inputs while flushing, falls back to deterministic HANDOFF.md, rolls back create failure, and recovers stuck rotating segment', async () => {
    // Part A: Single-flight rotation + buffering + input arriving while flushing + deterministic handoff fallback
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      await ctx.store.table('task_cards').put('tc_active', {
        id: 'tc_active',
        title: 'Investigate flaky worker',
        description: 'Check logs',
        status: 'running',
        priority: 'high',
        engine: 'dsh',
        origin: 'steward_split',
        isCandidate: false,
        followUpCount: 0,
        progressNote: 'Step 2 running',
        createdAt: '2026-12-15T01:00:00.000Z',
        updatedAt: '2026-12-15T01:02:00.000Z',
        tags: [],
      })
      await ctx.store.table('attention_items').put('att_open', {
        id: 'att_open',
        kind: 'approval',
        title: 'Approve test command',
        summary: 'Allow vitest run',
        relatedId: 'tc_active',
        status: 'open',
        createdAt: '2026-12-15T01:02:00.000Z',
      })

      const handoffStarted = createDeferred<void>()
      const handoffContinue = createDeferred<void>()
      const deliverFirstGate = createDeferred<void>()
      const delivered: Array<{ sessionId: string; text: string; wake: boolean; origin: TurnOrigin }> = []

      let nextSid = 1
      const created: Array<{ sessionId: string; frozenPrompt: string }> = []
      const bridge: SegmentHostBridge = {
        createStewardSession: async (opts) => {
          const sessionId = `sess-${nextSid++}`
          created.push({ sessionId, frozenPrompt: opts.frozenPrompt })
          return { sessionId }
        },
        measureTokens: async () => null,
        compactSession: async () => ({ ok: true }),
        summarizeForHandoff: async () => {
          handoffStarted.resolve()
          await handoffContinue.promise
          throw new Error('LLM summarizer offline')
        },
        archiveSession: async () => {},
        deliverMessage: async (sessionId, text, opts) => {
          delivered.push({ sessionId, text, wake: opts.wake, origin: opts.origin })
          if (text === 'msg-1') {
            await deliverFirstGate.promise
          }
        },
        detachSessionListeners: () => {},
      }

      const manager = new SegmentManager({ store: ctx.store, bridge })
      const seg1 = await manager.ensureActiveSegment()

      // Trigger two overlapping rotations concurrently -> single-flight
      const rot1 = manager.rotateSegment('manual')
      const rot2 = manager.rotateSegment('manual')
      await handoffStarted.promise

      // Segment is in 'rotating' while awaiting summarizeForHandoff
      expect(ctx.store.table('segments').get(seg1.id)?.status).toBe('rotating')

      // Concurrent user message + async system completion arrive mid-rotation
      await manager.enqueueInput('msg-1', { wake: true, origin: 'user' })
      await manager.enqueueInput('msg-2', { wake: true, origin: 'system' })
      expect(delivered).toEqual([])

      // Complete handoff (fails -> deterministic fallback) & swap
      handoffContinue.resolve()
      await flushAsync()

      // msg-1 is currently mid-delivery; enqueue msg-3 while flushing!
      await manager.enqueueInput('msg-3', { wake: false, origin: 'system' })
      deliverFirstGate.resolve()

      const [res1, res2] = await Promise.all([rot1, rot2])
      expect(res1.id).toBe(res2.id)
      expect(res1.seq).toBe(2)

      // All 3 messages delivered ONCE in strict order to the NEW sessionId
      expect(delivered).toEqual([
        { sessionId: res1.sessionId, text: 'msg-1', wake: true, origin: 'user' },
        { sessionId: res1.sessionId, text: 'msg-2', wake: true, origin: 'system' },
        { sessionId: res1.sessionId, text: 'msg-3', wake: false, origin: 'system' },
      ])

      // Deterministic 5-section HANDOFF.md written & injected into new segment frozen prompt
      const handoffRel = ctx.store.table('segments').get(seg1.id)?.handoffFile
      expect(handoffRel).toBe('segments/handoff-0001.md')
      const handoffContent = await fs.readFile(path.join(ctx.paths.root, handoffRel!), 'utf8')
      expect(handoffContent.match(/^## \d+\./gm)).toHaveLength(5)
      expect(handoffContent).toContain('tc_active')
      expect(handoffContent).toContain('att_open')
      expect(created[1]!.frozenPrompt).toContain('tc_active')
    }

    // Part B: createStewardSession throws -> rollback old segment to 'active' and deliver buffered messages to old segment
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      const createStarted = createDeferred<void>()
      const createFailGate = createDeferred<void>()
      let sessionCount = 0
      const fake = createFakeBridge({
        createStewardSession: async () => {
          sessionCount += 1
          if (sessionCount === 1) {
            return { sessionId: 'sess-old' }
          }
          createStarted.resolve()
          await createFailGate.promise
          throw new Error('DSH createStewardSession failed')
        },
      })
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })
      const seg1 = await manager.ensureActiveSegment()

      const rotPromise = manager.rotateSegment('manual')
      await createStarted.promise
      await manager.enqueueInput('buffered-during-fail', { wake: true, origin: 'user' })
      expect(fake.deliveredMessages).toEqual([])

      createFailGate.resolve()
      await expect(rotPromise).rejects.toThrow('DSH createStewardSession failed')

      const restored = ctx.store.table('segments').get(seg1.id)!
      expect(restored.status).toBe('active')
      expect(restored.rotatedAt).toBeUndefined()
      expect(manager.getActiveSegment()?.id).toBe(seg1.id)
      expect(ctx.store.getMeta().activeSegmentId).toBe(seg1.id)
      expect(fake.deliveredMessages).toEqual([
        {
          sessionId: 'sess-old',
          text: 'buffered-during-fail',
          opts: { wake: true, origin: 'user' },
        },
      ])
    }

    // Part C: Second SegmentManager starts with segment stuck in 'rotating' -> recoverOnOwnerStart() restores it to 'active'
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      await ctx.store.table('segments').put('seg_stuck', {
        id: 'seg_stuck',
        seq: 1,
        sessionId: 'sess-stuck',
        status: 'rotating',
        createdAt: '2026-12-15T01:00:00.000Z',
        compactionCount: 1,
        turnCount: 4,
      })

      const ownershipMap = new Map<string, SessionOwnership>()
      const ownershipRegistry = {
        register: (sid: string, ownership: SessionOwnership) => ownershipMap.set(sid, ownership),
        unregister: (sid: string) => ownershipMap.delete(sid),
      }
      const fake = createFakeBridge()
      const manager2 = new SegmentManager({
        store: ctx.store,
        bridge: fake.bridge,
        ownershipRegistry,
      })

      await manager2.recoverOnOwnerStart()

      const recovered = ctx.store.table('segments').get('seg_stuck')!
      expect(recovered.status).toBe('active')
      expect(manager2.getActiveSegment()?.id).toBe('seg_stuck')
      expect(ctx.store.getMeta().activeSegmentId).toBe('seg_stuck')
      expect(ownershipMap.get('sess-stuck')?.role).toBe('steward')
    }
  })

  it('defers manual rotation mid-turn until onTurnEnd and resets turnOrigin to user on turn end', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const ownershipMap = new Map<string, SessionOwnership>()
    const ownershipRegistry = {
      register: (sid: string, ownership: SessionOwnership) => ownershipMap.set(sid, ownership),
      unregister: (sid: string) => ownershipMap.delete(sid),
    }
    const fake = createFakeBridge()
    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry,
    })

    const seg1 = await manager.ensureActiveSegment()
    expect(manager.getTurnOrigin(seg1.sessionId)).toBe('user')

    manager.markTurnStart(seg1.sessionId, 'system')
    expect(manager.getTurnOrigin(seg1.sessionId)).toBe('system')
    expect(ownershipMap.get(seg1.sessionId)?.turnOrigin).toBe('system')

    // Calling rotateSegment('manual') mid-turn defers until onTurnEnd
    const deferredRotate = manager.rotateSegment('manual')
    await flushAsync()
    expect(fake.summarizedSessions).toEqual([])
    expect(manager.getActiveSegment()?.id).toBe(seg1.id)

    const endRes = await manager.onTurnEnd(seg1.sessionId)
    const seg2 = await deferredRotate

    expect(manager.getTurnOrigin(seg1.sessionId)).toBe('user')
    expect(endRes.action).toBe('rotated')
    expect(endRes.segment.id).toBe(seg2.id)
    expect(seg2.seq).toBe(2)
    expect(fake.summarizedSessions).toEqual([seg1.sessionId])
  })

  it('evaluates overnight and daytime quiet hours accurately in configured IANA timezone', () => {
    const overnight = { start: '23:00', end: '08:00' }
    // 23:30 Asia/Shanghai == 15:30 UTC
    expect(isWithinQuietHours(Date.parse('2026-12-15T15:30:00.000Z'), 'Asia/Shanghai', overnight)).toBe(true)
    // 07:59 Asia/Shanghai == 23:59 UTC prev day
    expect(isWithinQuietHours(Date.parse('2026-12-15T23:59:00.000Z'), 'Asia/Shanghai', overnight)).toBe(true)
    // 08:00 Asia/Shanghai == 00:00 UTC
    expect(isWithinQuietHours(Date.parse('2026-12-16T00:00:00.000Z'), 'Asia/Shanghai', overnight)).toBe(false)
    // 14:00 Asia/Shanghai == 06:00 UTC
    expect(isWithinQuietHours(Date.parse('2026-12-16T06:00:00.000Z'), 'Asia/Shanghai', overnight)).toBe(false)
  })

  it('handles idle FIFO enqueueInput, empty LLM handoff fallback, compactSession throw, mid-Step-4 crash recovery, and accessMode isolation', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const ownershipMap = new Map<string, SessionOwnership>()
    const ownershipRegistry = {
      register: (sid: string, ownership: SessionOwnership) => ownershipMap.set(sid, ownership),
      unregister: (sid: string) => ownershipMap.delete(sid),
    }

    const fake = createFakeBridge({
      measureTokens: async () => ({ totalTokens: 700, surfaceTokens: 300, contextWindow: 1000 }),
      compactSession: async () => {
        throw new Error('compaction backend crashed')
      },
      summarizeForHandoff: async () => ({ markdown: '   ', oneLine: '' }),
    })

    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry,
    })

    const seg1 = await manager.ensureActiveSegment()
    manager.recordConclusion(seg1.id, 'Keep worker logs bounded to 400 chars.')

    // Idle FIFO enqueueInput delivers in order
    await Promise.all([
      manager.enqueueInput('idle-1', { wake: true, origin: 'user' }),
      manager.enqueueInput('idle-2', { wake: false, origin: 'system' }),
    ])
    expect(fake.deliveredMessages.map((m) => m.text)).toEqual(['idle-1', 'idle-2'])

    // compactSession throwing triggers overflow rotation + empty LLM handoff falls back to deterministic 5-section HANDOFF.md
    const endRes = await manager.onTurnEnd(seg1.sessionId)
    expect(endRes.action).toBe('rotated')
    const seg2 = endRes.segment
    expect(seg2.seq).toBe(2)
    const seg1Stored = ctx.store.table('segments').get(seg1.id)!
    const handoffText = await fs.readFile(path.join(ctx.paths.root, seg1Stored.handoffFile!), 'utf8')
    expect(handoffText).toContain('Keep worker logs bounded to 400 chars.')
    expect(handoffText.match(/^## \d+\./gm)).toHaveLength(5)

    // Archived segment cannot be promoted from readonly via setSessionAccessMode
    manager.setSessionAccessMode(seg1.sessionId, 'danger-full-access')
    expect(ownershipMap.get(seg1.sessionId)?.accessMode).toBe('readonly')
    manager.setSessionAccessMode(seg2.sessionId, 'danger-full-access')
    expect(ownershipMap.get(seg2.sessionId)?.accessMode).toBe('danger-full-access')

    // Simulate mid-Step-4 crash (uncommitted active seg_orphan + rotating seg2) + leftover .tmp file
    await fs.writeFile(path.join(ctx.paths.segmentsDir, 'handoff-0002.md.123.tmp'), 'partial', 'utf8')
    await ctx.store.table('segments').update(seg2.id, (cur) => ({ ...cur, status: 'rotating' }))
    await ctx.store.table('segments').put('seg_orphan', {
      id: 'seg_orphan',
      seq: 3,
      sessionId: 'sess-orphan',
      status: 'active',
      createdAt: '2026-12-15T12:00:00.000Z',
      compactionCount: 0,
    })

    const manager2 = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry,
    })
    await manager2.recoverOnOwnerStart()

    expect(ctx.store.table('segments').get('seg_orphan')).toBeUndefined()
    expect(manager2.getActiveSegment()?.id).toBe(seg2.id)
    expect(fake.archivedSessions).toContain('sess-orphan')
    const segFiles = await fs.readdir(ctx.paths.segmentsDir)
    expect(segFiles.some((f) => f.endsWith('.tmp'))).toBe(false)

    manager2.dispose()
  })

  it('[Fix Round 1 / Critical #1] does not strand inputs arriving in the post-flush microtask continuation on success or rollback', async () => {
    // Success path: enqueue triggered from a continuation attached to the last buffered delivery
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      const handoffGate = createDeferred<void>()
      const deliverGate = createDeferred<void>()
      const delivered: Array<{ sessionId: string; text: string }> = []
      let manager!: SegmentManager
      let nextSid = 1

      const bridge: SegmentHostBridge = {
        createStewardSession: async () => ({ sessionId: `s-${nextSid++}` }),
        measureTokens: async () => null,
        compactSession: async () => ({ ok: true }),
        summarizeForHandoff: async () => {
          await handoffGate.promise
          return { markdown: '## 1. Active\n- None\n## 2. Attention\n- None\n## 3. Conclusions\n- None\n## 4. Questions\n- None\n## 5. Summary\nDone.', oneLine: 'Done.' }
        },
        archiveSession: async () => {},
        deliverMessage: async (sessionId, text) => {
          delivered.push({ sessionId, text })
          if (text === 'buffered-last') {
            await deliverGate.promise
          }
        },
        detachSessionListeners: () => {},
      }

      manager = new SegmentManager({ store: ctx.store, bridge })
      await manager.ensureActiveSegment()

      const rotPromise = manager.rotateSegment('manual')
      await flushAsync()
      await manager.enqueueInput('buffered-last', { wake: true, origin: 'user' })
      handoffGate.resolve()
      await flushAsync()

      // Attach continuation after await deliverMessage registered its .then so it runs
      // in the exact microtask right after drainBufferAndClearRotation resumes.
      void deliverGate.promise.then(() => {
        void manager.enqueueInput('post-flush-microtask', { wake: true, origin: 'user' })
      })
      deliverGate.resolve()

      const seg2 = await rotPromise
      await flushAsync()

      expect(delivered).toEqual([
        { sessionId: seg2.sessionId, text: 'buffered-last' },
        { sessionId: seg2.sessionId, text: 'post-flush-microtask' },
      ])
    }

    // Rollback path: enqueue triggered right after buffered delivery during rollback
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      const createGate = createDeferred<void>()
      const deliverRollbackGate = createDeferred<void>()
      const delivered: Array<{ sessionId: string; text: string }> = []
      let manager!: SegmentManager
      let calls = 0

      const bridge: SegmentHostBridge = {
        createStewardSession: async () => {
          calls += 1
          if (calls === 1) return { sessionId: 's-old' }
          await createGate.promise
          throw new Error('create failed')
        },
        measureTokens: async () => null,
        compactSession: async () => ({ ok: true }),
        summarizeForHandoff: async () => ({ markdown: '', oneLine: '' }),
        archiveSession: async () => {},
        deliverMessage: async (sessionId, text) => {
          delivered.push({ sessionId, text })
          if (text === 'buffered-rollback') {
            await deliverRollbackGate.promise
          }
        },
        detachSessionListeners: () => {},
      }

      manager = new SegmentManager({ store: ctx.store, bridge })
      await manager.ensureActiveSegment()

      const rotPromise = manager.rotateSegment('manual')
      const rotFailure = rotPromise.catch((err) => err as Error)
      await flushAsync()
      await manager.enqueueInput('buffered-rollback', { wake: true, origin: 'user' })
      createGate.resolve()
      await flushAsync()

      void deliverRollbackGate.promise.then(() => {
        void manager.enqueueInput('post-rollback-microtask', { wake: true, origin: 'user' })
      })
      deliverRollbackGate.resolve()

      const err = await rotFailure
      expect(err).toBeInstanceOf(Error)
      if (!(err instanceof Error)) throw new Error('Expected rotation error')
      expect(err.message).toBe('create failed')
      await flushAsync()

      expect(delivered).toEqual([
        { sessionId: 's-old', text: 'buffered-rollback' },
        { sessionId: 's-old', text: 'post-rollback-microtask' },
      ])
    }

    // Per-item delivery error during flush does not drop subsequent buffered messages or lose origin
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      const handoffGate = createDeferred<void>()
      const delivered: Array<{ sessionId: string; text: string; origin: TurnOrigin }> = []
      let nextSid = 1
      const bridge: SegmentHostBridge = {
        createStewardSession: async () => ({ sessionId: `s-${nextSid++}` }),
        measureTokens: async () => null,
        compactSession: async () => ({ ok: true }),
        summarizeForHandoff: async () => {
          await handoffGate.promise
          return { markdown: '## 5. Summary\nOK', oneLine: 'OK' }
        },
        archiveSession: async () => {},
        deliverMessage: async (sessionId, text, opts) => {
          if (text === 'bad-msg') {
            throw new Error('transient delivery failure')
          }
          delivered.push({ sessionId, text, origin: opts.origin })
        },
        detachSessionListeners: () => {},
      }

      const manager = new SegmentManager({ store: ctx.store, bridge })
      await manager.ensureActiveSegment()

      const rotPromise = manager.rotateSegment('manual')
      await flushAsync()
      await manager.enqueueInput('bad-msg', { wake: true, origin: 'user' })
      await manager.enqueueInput('good-msg', { wake: false, origin: 'system' })
      handoffGate.resolve()

      const seg2 = await rotPromise
      expect(delivered).toEqual([{ sessionId: seg2.sessionId, text: 'good-msg', origin: 'system' }])
    }
  })

  it('[Fix Round 1 / Important #1] isolates post-commit onActiveSegmentChanged failure from Step 2-4 rollback', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    let throwOnSecondNotify = false
    let notifyCount = 0
    const fake = createFakeBridge()
    const bridge: SegmentHostBridge = {
      ...fake.bridge,
      onActiveSegmentChanged: (seg) => {
        notifyCount += 1
        fake.bridge.onActiveSegmentChanged?.(seg)
        if (throwOnSecondNotify && notifyCount === 2) {
          throw new Error('UI callback failed')
        }
      },
    }

    const handoffGate = createDeferred<void>()
    bridge.summarizeForHandoff = async (sid) => {
      fake.summarizedSessions.push(sid)
      await handoffGate.promise
      return { markdown: '## 5. Summary\nHandoff OK', oneLine: 'Handoff OK' }
    }

    const manager = new SegmentManager({ store: ctx.store, bridge })
    const seg1 = await manager.ensureActiveSegment()
    throwOnSecondNotify = true

    const rotPromise = manager.rotateSegment('manual')
    await flushAsync()
    await manager.enqueueInput('after-commit-msg', { wake: true, origin: 'user' })
    handoffGate.resolve()

    const seg2 = await rotPromise
    expect(seg2.seq).toBe(2)
    expect(seg2.status).toBe('active')
    expect(ctx.store.table('segments').get(seg1.id)?.status).toBe('archived')
    expect(ctx.store.getMeta().activeSegmentId).toBe(seg2.id)
    expect(fake.deliveredMessages).toEqual([
      { sessionId: seg2.sessionId, text: 'after-commit-msg', opts: { wake: true, origin: 'user' } },
    ])
    const handoffRel = ctx.store.table('segments').get(seg1.id)?.handoffFile!
    expect(await fs.readFile(path.join(ctx.paths.root, handoffRel), 'utf8')).toContain('Handoff OK')
  })

  it('[Fix Round 1 / Important #2] settles deferred pendingRotation when onTurnEnd throws and does not wedge future rotations', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const measureStarted = createDeferred<void>()
    const measureGate = createDeferred<never>()
    let failMeasure = true

    const fake = createFakeBridge({
      measureTokens: async () => {
        if (failMeasure) {
          measureStarted.resolve()
          return measureGate.promise
        }
        return { totalTokens: 100, surfaceTokens: 100, contextWindow: 1000 }
      },
    })

    const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })
    const seg1 = await manager.ensureActiveSegment()

    manager.markTurnStart(seg1.sessionId, 'user')
    const endPromise = manager.onTurnEnd(seg1.sessionId)
    await measureStarted.promise

    // Request rotation while onTurnEnd is mid-evaluation
    const deferredRot = manager.rotateSegment('manual')

    failMeasure = false
    measureGate.reject(new Error('token meter boom'))

    await expect(endPromise).rejects.toThrow('token meter boom')
    await expect(deferredRot).rejects.toThrow('token meter boom')

    // Subsequent manual rotation is NOT wedged and rotates cleanly
    const seg2 = await manager.rotateSegment('manual')
    expect(seg2.seq).toBe(2)
    expect(manager.getActiveSegment()?.id).toBe(seg2.id)
  })

  it('[Fix Round 1 / Important #3] getActiveSegment hides orphan active records while rotating, and ensureActiveSegment/rotateSegment recover stuck state on cold start', async () => {
    // Case A: ensureActiveSegment() recovers stuck rotating + discards uncommitted orphan active
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      await ctx.store.table('segments').put('seg_rot', {
        id: 'seg_rot',
        seq: 1,
        sessionId: 'sess-rot',
        status: 'rotating',
        createdAt: '2026-12-15T01:00:00.000Z',
        compactionCount: 0,
      })
      await ctx.store.table('segments').put('seg_orphan', {
        id: 'seg_orphan',
        seq: 2,
        sessionId: 'sess-orphan',
        status: 'active',
        createdAt: '2026-12-15T01:01:00.000Z',
        compactionCount: 0,
      })
      const meta = ctx.store.getMeta()
      await ctx.store.saveMeta({ ...meta, activeSegmentId: 'seg_rot' })

      const fake = createFakeBridge()
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })

      expect(manager.getActiveSegment()).toBeUndefined()

      const active = await manager.ensureActiveSegment()
      expect(active.id).toBe('seg_rot')
      expect(active.status).toBe('active')
      expect(ctx.store.table('segments').get('seg_orphan')).toBeUndefined()
      expect(fake.archivedSessions).toContain('sess-orphan')
    }

    // Case B: cold-start rotateSegment('manual') recovers stuck rotating segment and rotates cleanly
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)

      await ctx.store.table('segments').put('seg_rot', {
        id: 'seg_rot',
        seq: 1,
        sessionId: 'sess-rot',
        status: 'rotating',
        createdAt: '2026-12-15T01:00:00.000Z',
        compactionCount: 0,
      })
      const meta = ctx.store.getMeta()
      await ctx.store.saveMeta({ ...meta, activeSegmentId: 'seg_rot' })

      const fake = createFakeBridge()
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })

      const nextSeg = await manager.rotateSegment('manual')
      expect(nextSeg.seq).toBe(2)
      expect(nextSeg.status).toBe('active')
      expect(ctx.store.table('segments').get('seg_rot')?.status).toBe('archived')
    }
  })

  it('[Fix Round 1 / Important #4] dispose during ensureActiveSegment cleans up created DSH session without mutating store or notifying listeners', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const createStarted = createDeferred<void>()
    const createGate = createDeferred<{ sessionId: string }>()
    const fake = createFakeBridge({
      createStewardSession: async () => {
        createStarted.resolve()
        return createGate.promise
      },
    })
    const ownershipMap = new Map<string, SessionOwnership>()
    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry: {
        register: (sid, o) => ownershipMap.set(sid, o),
        unregister: (sid) => ownershipMap.delete(sid),
      },
    })

    const ensurePromise = manager.ensureActiveSegment()
    await createStarted.promise

    manager.dispose()
    createGate.resolve({ sessionId: 'orphan-created-sess' })

    await expect(ensurePromise).rejects.toThrow('SegmentManager is disposed')
    expect(ctx.store.table('segments').list()).toEqual([])
    expect(ctx.store.getMeta().activeSegmentId).toBeUndefined()
    expect(fake.detachedSessions).toEqual(['orphan-created-sess'])
    expect(fake.archivedSessions).toEqual(['orphan-created-sess'])
    expect(fake.activeChanged).toEqual([])
    expect(ownershipMap.size).toBe(0)
  })

  it('[Fix Round 1 / Important #5] serializes in-flight idle enqueueInput delivery before rotation summarizes/archives old segment', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const idleStarted = createDeferred<void>()
    const idleGate = createDeferred<void>()
    const events: string[] = []
    let manager!: SegmentManager
    let nextSid = 1

    const bridge: SegmentHostBridge = {
      createStewardSession: async () => ({ sessionId: `s-${nextSid++}` }),
      measureTokens: async () => null,
      compactSession: async () => ({ ok: true }),
      summarizeForHandoff: async (sid) => {
        events.push(`summarize:${sid}`)
        return { markdown: '## 5. Summary\nDone', oneLine: 'Done' }
      },
      archiveSession: async (sid) => {
        events.push(`archive:${sid}`)
      },
      deliverMessage: async (sid, text) => {
        events.push(`deliver-start:${sid}:${text}`)
        if (text === 'idle-inflight') {
          idleStarted.resolve()
          await idleGate.promise
          // Nested enqueueInput while old segment is already marked rotating must buffer without deadlocking
          await manager.enqueueInput('nested-during-idle', { wake: false, origin: 'system' })
        }
        events.push(`deliver-end:${sid}:${text}`)
      },
      detachSessionListeners: () => {},
    }

    manager = new SegmentManager({ store: ctx.store, bridge })
    const seg1 = await manager.ensureActiveSegment()

    const idlePromise = manager.enqueueInput('idle-inflight', { wake: true, origin: 'user' })
    await idleStarted.promise

    const rotPromise = manager.rotateSegment('manual')
    await flushAsync()
    // summarizeForHandoff must NOT run until in-flight idle delivery finishes
    expect(events).toEqual([`deliver-start:${seg1.sessionId}:idle-inflight`])

    await manager.enqueueInput('mid-rot-msg', { wake: true, origin: 'user' })
    idleGate.resolve()

    await idlePromise
    const seg2 = await rotPromise

    expect(events).toEqual([
      `deliver-start:${seg1.sessionId}:idle-inflight`,
      `deliver-end:${seg1.sessionId}:idle-inflight`,
      `summarize:${seg1.sessionId}`,
      `archive:${seg1.sessionId}`,
      `deliver-start:${seg2.sessionId}:mid-rot-msg`,
      `deliver-end:${seg2.sessionId}:mid-rot-msg`,
      `deliver-start:${seg2.sessionId}:nested-during-idle`,
      `deliver-end:${seg2.sessionId}:nested-during-idle`,
    ])
  })

  it('[Task 7 Fix Round 1 / Critical #1] getTurnState and rollbackTurnStart restore openTurns and protect active system turns', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    const ownershipMap = new Map<string, SessionOwnership>()
    const fake = createFakeBridge()

    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry: {
        register: (sid, o) => ownershipMap.set(sid, o),
        unregister: (sid) => ownershipMap.delete(sid),
      },
    })

    const seg = await manager.ensureActiveSegment()

    // Case 1: Wake failed from idle state -> openTurns cleared and turnOrigin restored to 'user'
    const idleSnap = manager.markTurnStart(seg.sessionId, 'system')
    expect(idleSnap).toMatchObject({
      hadTurnOrigin: false,
      turnOrigin: undefined,
      wasOpen: false,
      mutated: true,
    })
    expect(idleSnap.expectedEpoch).toBeGreaterThan(0)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('system')
    manager.rollbackTurnStart(seg.sessionId, idleSnap)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('user')
    expect(ownershipMap.get(seg.sessionId)?.turnOrigin).toBe('user')
    // Must not block rotation since openTurns was rolled back
    const rotated = await manager.rotateSegment('manual')
    expect(rotated.seq).toBe(2)

    // Case 2: Active system turn already in progress -> rollback restores openTurns and 'system'
    manager.markTurnStart(rotated.sessionId, 'system')
    const userSnap = manager.markTurnStart(rotated.sessionId, 'user')
    expect(userSnap).toMatchObject({
      hadTurnOrigin: true,
      turnOrigin: 'system',
      wasOpen: true,
      mutated: true,
    })
    manager.rollbackTurnStart(rotated.sessionId, userSnap)
    expect(manager.getTurnOrigin(rotated.sessionId)).toBe('system')
    expect(ownershipMap.get(rotated.sessionId)?.turnOrigin).toBe('system')
    expect(manager.getTurnState(rotated.sessionId).wasOpen).toBe(true)
  })

  it('[Task 7 Fix Round 2 / Important #1] rollbackTurnStart ignores mutated:false, stale turn epochs (onTurnEnd / cleanupSessionState), and disposed managers', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)
    const ownershipMap = new Map<string, SessionOwnership>()
    const fake = createFakeBridge()

    const manager = new SegmentManager({
      store: ctx.store,
      bridge: fake.bridge,
      ownershipRegistry: {
        register: (sid, o) => ownershipMap.set(sid, o),
        unregister: (sid) => ownershipMap.delete(sid),
      },
    })

    const seg = await manager.ensureActiveSegment()

    // 1. mutated: false is a strict no-op (even if turn state changed since snapshot)
    manager.markTurnStart(seg.sessionId, 'system')
    const noOpSnap = { ...manager.getTurnState(seg.sessionId), mutated: false }
    await manager.onTurnEnd(seg.sessionId)
    expect(manager.getTurnState(seg.sessionId).wasOpen).toBe(false)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('user')
    manager.rollbackTurnStart(seg.sessionId, noOpSnap)
    expect(manager.getTurnState(seg.sessionId).wasOpen).toBe(false)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('user')

    // 2. Stale epoch after onTurnEnd -> rollback must NOT re-open turn or restore 'system'
    const sysSnap = manager.markTurnStart(seg.sessionId, 'system')
    expect(sysSnap.mutated).toBe(true)
    await manager.onTurnEnd(seg.sessionId)
    expect(manager.getTurnState(seg.sessionId).wasOpen).toBe(false)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('user')
    manager.rollbackTurnStart(seg.sessionId, sysSnap)
    expect(manager.getTurnState(seg.sessionId).wasOpen).toBe(false)
    expect(manager.getTurnOrigin(seg.sessionId)).toBe('user')

    // Rotation succeeds immediately because openTurns remained clear
    const seg2 = await manager.rotateSegment('manual')
    expect(seg2.seq).toBe(2)

    // 3. Stale epoch after cleanupSessionState (rotation) -> rollback on archived session is a no-op
    const sysSnap2 = manager.markTurnStart(seg2.sessionId, 'system')
    await manager.onTurnEnd(seg2.sessionId)
    const seg3 = await manager.rotateSegment('manual')
    expect(seg3.seq).toBe(3)
    expect(ownershipMap.get(seg2.sessionId)?.accessMode).toBe('readonly')
    expect(ownershipMap.get(seg2.sessionId)?.turnOrigin).toBe('user')
    manager.rollbackTurnStart(seg2.sessionId, sysSnap2)
    expect(manager.getTurnState(seg2.sessionId).wasOpen).toBe(false)
    expect(ownershipMap.get(seg2.sessionId)?.accessMode).toBe('readonly')
    expect(ownershipMap.get(seg2.sessionId)?.turnOrigin).toBe('user')

    // 4. Disposed manager -> rollback is a strict no-op
    const seg3Snap = manager.markTurnStart(seg3.sessionId, 'system')
    await manager.dispose()
    // Should not throw or mutate after dispose
    manager.rollbackTurnStart(seg3.sessionId, seg3Snap)
  })

  it('preserves concurrent updateSettings writes across SegmentManager rotation and creation/rollback', async () => {
    // Part A: Concurrent updateSettings + rotateSegment across async meta.put() delay
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const fake = createFakeBridge()
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })

      const seg1 = await manager.ensureActiveSegment()
      const customRoot = path.join(ctx.dshHome, 'custom-project')

      const origTable = ctx.domain.table.bind(ctx.domain)
      let delayNextMetaPut = true
      const metaPutStarted = createDeferred<void>()
      const metaPutGate = createDeferred<void>()

      const tableSpy = vi.spyOn(ctx.domain, 'table').mockImplementation(((name: any) => {
        const handle = origTable(name)
        if (name !== 'meta') return handle
        const origPut = handle.put.bind(handle)
        return {
          ...handle,
          put: async (key: string, val: any) => {
            if (delayNextMetaPut) {
              delayNextMetaPut = false
              metaPutStarted.resolve()
              await metaPutGate.promise
            }
            return origPut(key, val)
          },
        }
      }) as typeof ctx.domain.table)

      try {
        const rotatePromise = manager.rotateSegment('manual')
        await metaPutStarted.promise

        // Concurrent settings update arrives while SegmentManager is in-flight updating meta
        const settingsPromise = ctx.store.updateSettings({
          onboarded: true,
          allowlistRoots: [ctx.paths.workspaceDir, customRoot],
        })

        metaPutGate.resolve()
        const [seg2, updatedSettings] = await Promise.all([rotatePromise, settingsPromise])
        expect(seg2.id).not.toBe(seg1.id)
        expect(updatedSettings.onboarded).toBe(true)
        expect(updatedSettings.allowlistRoots).toEqual([ctx.paths.workspaceDir, customRoot])
        expect(ctx.store.getMeta().activeSegmentId).toBe(seg2.id)
        expect(ctx.store.getMeta().onboarded).toBe(true)
        expect(ctx.store.getMeta().settings.allowlistRoots).toEqual([ctx.paths.workspaceDir, customRoot])
      } finally {
        tableSpy.mockRestore()
      }
    }

    // Part B: Failed segments.put in createInitialOrRecoveredSegment does NOT persist a synthetic default meta record
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const fake = createFakeBridge()
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })

      const origTable = ctx.domain.table.bind(ctx.domain)
      const tableSpy = vi.spyOn(ctx.domain, 'table').mockImplementation(((name: any) => {
        const handle = origTable(name)
        if (name === 'segments') {
          return {
            ...handle,
            put: async () => {
              throw new Error('Simulated segment put failure')
            },
          }
        }
        return handle
      }) as typeof ctx.domain.table)

      try {
        await expect(manager.ensureActiveSegment()).rejects.toThrow('Simulated segment put failure')
        expect(origTable('meta').get('plugin')).toBeUndefined()
      } finally {
        tableSpy.mockRestore()
      }
    }

    // Part C: Dispose after meta update during createInitialOrRecoveredSegment rolls back activeSegmentId while preserving concurrent updateSettings
    {
      const ctx = await createTestStore()
      cleanups.push(ctx.cleanup)
      const fake = createFakeBridge()
      const manager = new SegmentManager({ store: ctx.store, bridge: fake.bridge })

      const origTable = ctx.domain.table.bind(ctx.domain)
      let delayNextMetaPut = true
      const metaPutStarted = createDeferred<void>()
      const metaPutGate = createDeferred<void>()

      const tableSpy = vi.spyOn(ctx.domain, 'table').mockImplementation(((name: any) => {
        const handle = origTable(name)
        if (name !== 'meta') return handle
        const origPut = handle.put.bind(handle)
        return {
          ...handle,
          put: async (key: string, val: any) => {
            if (delayNextMetaPut) {
              delayNextMetaPut = false
              metaPutStarted.resolve()
              await metaPutGate.promise
            }
            return origPut(key, val)
          },
        }
      }) as typeof ctx.domain.table)

      try {
        const ensurePromise = manager.ensureActiveSegment()
        await metaPutStarted.promise

        // Dispose while initial meta.put() is in flight, AND queue concurrent updateSettings
        manager.dispose()
        const concurrentSettingsPromise = ctx.store.updateSettings({
          onboarded: true,
          displayName: 'PreservedDuringRollback',
        })
        metaPutGate.resolve()

        await expect(ensurePromise).rejects.toThrow('SegmentManager is disposed')
        await concurrentSettingsPromise
        expect(ctx.store.getMeta().activeSegmentId).toBeUndefined()
        expect(ctx.store.getMeta().onboarded).toBe(true)
        expect(ctx.store.getMeta().settings.displayName).toBe('PreservedDuringRollback')
      } finally {
        tableSpy.mockRestore()
      }
    }
  })
})
