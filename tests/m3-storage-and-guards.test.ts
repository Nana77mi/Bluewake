import { describe, expect, it, vi } from 'vitest'
import { M3_DEFAULTS, M3_DOMAIN_NAME, M3_DOMAIN_VERSION, SLOTS } from '../src/shared/constants.js'
import { isSensitivePath } from '../src/shared/paths.js'
import {
  catchupCheckpointItemSchema,
  catchupCheckpointSchema,
  commitmentItemSchema,
  commitmentReminderPolicySchema,
  commitmentTriggerSpecSchema,
  companionCardSchema,
  companionMetaSchema,
  companionModeSchema,
  companionSegmentSchema,
  createDefaultCompanionMeta,
  createDefaultKbConfig,
  createDefaultProactivityState,
  createDefaultSourceConsent,
  kbConfigStateSchema,
  kbSyncRecordSchema,
  matterItemSchema,
  memoryDistillTierSchema,
  memoryLayerSchema,
  memoryProvenanceSchema,
  memoryRecordSchema,
  memorySpeakerAttributionSchema,
  memoryStatusSchema,
  permissionLevelSchema,
  proactiveContactLevelSchema,
  proactivityStateSchema,
  replyStylePresetSchema,
  silentReasonSchema,
  sourceConsentStateSchema,
  timelineEventKindSchema,
  timelineEventSchema,
} from '../src/shared/m3-schemas.js'
import {
  M3Store,
  createInMemoryM3Domain,
  m3DomainSchemas,
  m3DomainSpec,
} from '../src/host/m3-storage.js'
import {
  openM3StorageDomain,
  type DshStorageDomainService,
} from '../src/host/adapter.js'
import {
  HOST_ROOT_CUA_TOOLS,
  HOST_ROOT_WORKSPACE_TOOLS,
  Sentinel,
  isHostRootCuaTool,
  isHostRootWorkspaceTool,
  type SessionOwnership,
} from '../src/host/sentinel.js'
import {
  apply as applyPolicy,
  mountCompanionPolicy,
  type CompanionPolicyHost,
  type PolicyServiceHost,
} from '../src/host/policy.js'
import { createInMemoryDomain, DafeiyuPaths, DafeiyuStore } from '../src/host/storage.js'
import { createTempDshHome } from './setup.js'

const posixEnv = {
  homeDir: '/home/alice',
  dshHome: '/home/alice/.dsh',
  platform: 'linux' as const,
}

const winEnv = {
  homeDir: 'C:\\Users\\alice',
  dshHome: 'C:\\Users\\alice\\.dsh',
  platform: 'win32' as const,
}

const allowlistPosix = ['/home/alice/projects/app']
const targetPosix = '/home/alice/projects/app'

function createFakePolicyContext(opts?: {
  sessionId?: string
  approvalPolicy?: 'ask' | 'never'
}) {
  const guards: Array<(exec: any) => string | { reason: string } | undefined> = []
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const effects: Array<() => void> = []

  const toolsSvc = {
    register: vi.fn(() => () => {}),
    guard: vi.fn((fn: (exec: any) => string | { reason: string } | undefined) => {
      guards.push(fn)
      return () => {
        const idx = guards.indexOf(fn)
        if (idx >= 0) guards.splice(idx, 1)
      }
    }),
  }

  const approvalSvc = opts?.approvalPolicy
    ? {
        policy: opts.approvalPolicy,
        getPolicy: () => opts.approvalPolicy!,
      }
    : undefined

  const serviceMap = new Map<string, unknown>([['tools', toolsSvc]])
  if (approvalSvc) serviceMap.set('approval', approvalSvc)
  if (opts?.sessionId) serviceMap.set('sessionId', opts.sessionId)

  const ctx = {
    get(name: string) {
      return serviceMap.get(name)
    },
    on(eventName: string, listener: (...args: any[]) => any) {
      const list = listeners.get(eventName) ?? []
      list.push(listener)
      listeners.set(eventName, list)
      return () => {
        const cur = listeners.get(eventName)
        if (!cur) return false
        const idx = cur.indexOf(listener)
        if (idx >= 0) cur.splice(idx, 1)
        return true
      }
    },
    effect(fn: () => void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') {
        effects.push(cleanup)
        return cleanup
      }
      return () => {}
    },
  }

  return {
    ctx: ctx as any,
    serviceMap,
    guards,
    listeners,
    runGuard(exec: any) {
      for (const fn of guards) {
        const res = fn(exec)
        if (res !== undefined) return res
      }
      return undefined
    },
    async emitWaterfall<T>(eventName: string, payload: any, terminal: () => Promise<T>): Promise<T> {
      const chain = listeners.get(eventName) ?? []
      let idx = 0
      const next = async (): Promise<T> => {
        const fn = chain[idx++]
        if (!fn) return terminal()
        return fn(payload, next)
      }
      return next()
    },
  }
}

describe('M3 constants and sensitive path rules', () => {
  it('exports M3 domain constants, defaults, and conversationChatTurnTail slot while keeping M1/M2 slots', () => {
    expect(M3_DOMAIN_NAME).toBe('dafeiyu_m3_v1')
    expect(M3_DOMAIN_VERSION).toBe(1)
    expect(M3_DEFAULTS).toEqual({
      proactiveDailyTokenCap: 300_000,
      proactiveThinkMaxInputTokens: 8_000,
      proactiveThinkMaxOutputTokens: 800,
      proactiveThinkTimeoutMs: 30_000,
      proactiveSilentCircuitThreshold: 5,
      proactiveMaxBackoffHours: 6,
      catchupSleepDriftMs: 3 * 60_000,
      catchupRestartGapMs: 2 * 60_000,
      catchupMaxItemsPerSource: 50,
      catchupFileTailBytes: 128 * 1024,
      probeFileTailBytes: 64 * 1024,
      promptBudgets: {
        userChars: 1200,
        mattersCommitmentsChars: 2500,
        projectEpisodicChars: 2500,
        kbChars: 1800,
      },
      jaccardDedupThreshold: 0.72,
      episodicDecayDays: {
        low: 14,
        normal: 45,
      },
      doubleEscWindowMs: 400,
      memoryDistillDailyTokenCap: 100_000,
      memoryDistillMaxBatchItems: 8,
      memoryDistillMaxInputTokens: 4_000,
      memoryDistillMaxOutputTokens: 600,
      manualCheckDebounceMs: 5_000,
      timelineMaxEvents: 200,
      timelineRetentionDays: 30,
      panelWidthDefault: 340,
      panelWidthMin: 280,
      panelWidthMax: 480,
      stageMinWidthPx: 420,
      narrowBreakpointPx: 820,
      contactLevelCooldownMinutes: {
        quiet: 360,
        balanced: 120,
        active: 45,
      },
      contactLevelDefaultCaps: {
        quiet: 2,
        balanced: 5,
        active: 12,
      },
    })

    expect(SLOTS.conversationChatTurnTail).toBe('conversation.chat.turnTail')
    expect(SLOTS.sidebarPanellist).toBe('sidebar.panellist')
    expect(SLOTS.sidebarPanellistTrailing).toBe('sidebar.panellist.trailing')
    expect(SLOTS.main).toBe('main')
    expect(SLOTS.conversationView).toBe('conversation.view')
    expect(SLOTS.sessionPanelSection).toBe('conversation.session.panel.section')
  })

  it('classifies .env and .env.* as sensitive on both POSIX and Windows paths', () => {
    for (const p of [
      '/home/alice/projects/app/.env',
      '/home/alice/projects/app/.env.local',
      '/home/alice/projects/app/.env.production',
      '/home/alice/projects/app/.env.development',
      '/home/alice/projects/app/.env.example',
      '/home/alice/projects/app/sub/../.env.secret',
      '.env',
      '.env.local',
    ]) {
      expect(isSensitivePath(p, posixEnv), `expected POSIX sensitive: ${p}`).toBe(true)
    }

    for (const p of [
      'C:\\Users\\alice\\projects\\app\\.env',
      'C:\\Users\\alice\\projects\\app\\.env.local',
      'C:\\Users\\alice\\projects\\app\\.ENV',
      'C:\\Users\\alice\\projects\\app\\.ENV.PRODUCTION',
      'd:/projects/app/.env.development',
      '\\\\?\\D:\\projects\\app\\.env',
    ]) {
      expect(isSensitivePath(p, winEnv), `expected win32 sensitive: ${p}`).toBe(true)
    }

    for (const p of [
      '/home/alice/projects/app/src/env.ts',
      '/home/alice/projects/app/my.env',
      '/home/alice/projects/app/.environment',
      '/home/alice/projects/app/README.md',
    ]) {
      expect(isSensitivePath(p, posixEnv), `expected non-sensitive: ${p}`).toBe(false)
    }
  })
})

describe('M3 Zod schemas and default factories', () => {
  it('defaults source consent to all false, KB config to standalone/unauthorized, and bg proactive to false', () => {
    expect(permissionLevelSchema.parse('L0')).toBe('L0')
    expect(permissionLevelSchema.parse('L4')).toBe('L4')
    expect(permissionLevelSchema.safeParse('L5').success).toBe(false)

    expect(companionModeSchema.parse('companion')).toBe('companion')
    expect(companionModeSchema.parse('legacy_m2')).toBe('legacy_m2')
    expect(companionModeSchema.safeParse('m1').success).toBe(false)

    expect(sourceConsentStateSchema.parse({})).toEqual({
      dsh: false,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    })
    expect(createDefaultSourceConsent()).toEqual({
      dsh: false,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    })

    expect(kbConfigStateSchema.parse({})).toEqual({
      enabled: false,
      mode: 'standalone',
      writeAuthorized: false,
    })
    expect(createDefaultKbConfig()).toEqual({
      enabled: false,
      mode: 'standalone',
      writeAuthorized: false,
    })

    const meta = createDefaultCompanionMeta()
    expect(companionMetaSchema.safeParse(meta).success).toBe(true)
    expect(meta.id).toBe('companion')
    expect(meta.mode).toBe('companion')
    expect(meta.onboarded).toBe(false)
    expect(meta.globalBgProactiveEnabled).toBe(false)
    expect(meta.legacyWorkspaceHidden).toBe(true)
    expect(meta.legacyWorkspaceArchived).toBe(false)
    expect(meta.sourceConsent).toEqual({
      dsh: false,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    })
    expect(meta.kbConfig).toEqual({
      enabled: false,
      mode: 'standalone',
      writeAuthorized: false,
    })

    const parsedMeta = companionMetaSchema.parse({
      id: 'companion',
      mode: 'companion',
      onboarded: false,
      sourceConsent: {},
      kbConfig: {},
      updatedAt: '2026-12-24T00:00:00.000Z',
    })
    expect(parsedMeta.globalBgProactiveEnabled).toBe(false)
    expect(parsedMeta.legacyWorkspaceHidden).toBe(true)
    expect(parsedMeta.legacyWorkspaceArchived).toBe(false)

    const proState = createDefaultProactivityState()
    expect(proactivityStateSchema.safeParse(proState).success).toBe(true)
    expect(proState.id).toBe('state')
    expect(proState.unreadCount).toBe(0)
    expect(proState.consecutiveSilentCount).toBe(0)
    expect(proState.matterCooldowns).toEqual({})
    expect(proState.recentSignalHashes).toEqual({})
    expect(proState.topicWeights).toEqual({})
    expect(proState.proactiveTokensByDate).toEqual({})
  })

  it('validates companion segments, 5-layer memory records, matters, commitments, cards, kb sync, and catchup checkpoints', () => {
    expect(
      companionSegmentSchema.safeParse({
        id: 'cseg_1',
        seq: 1,
        sessionId: 'sess_side_1',
        origin: 'side',
        status: 'active',
        createdAt: '2026-12-24T00:00:00.000Z',
        turnCount: 0,
      }).success,
    ).toBe(true)
    expect(
      companionSegmentSchema.safeParse({
        id: 'cseg_2',
        seq: 1,
        sessionId: 'sess_main_1',
        origin: 'main',
        status: 'active',
        createdAt: '2026-12-24T00:00:00.000Z',
        turnCount: 0,
      }).success,
    ).toBe(false)

    const prov = memoryProvenanceSchema.parse({
      sourceKind: 'companion_chat',
      sourceRef: 'sess_1:turn_3',
      observedAt: '2026-12-24T00:00:00.000Z',
      confidence: 0.95,
      userConfirmed: true,
    })

    for (const layer of ['user', 'project', 'matter', 'commitment', 'episodic'] as const) {
      expect(memoryLayerSchema.parse(layer)).toBe(layer)
      expect(
        memoryRecordSchema.safeParse({
          id: `mem_${layer}`,
          layer,
          canonicalKey: `${layer}:key`,
          status: 'active',
          provenance: [prov],
          createdAt: '2026-12-24T00:00:00.000Z',
          updatedAt: '2026-12-24T00:00:00.000Z',
          title: `Title ${layer}`,
          summary: `Summary ${layer}`,
          content: `Content ${layer}`,
          supersedesId: 'mem_old',
          mergedFromIds: ['mem_dup'],
          category: 'preference',
          projectId: 'proj_1',
          aliases: ['app'],
          rootPaths: ['/home/alice/projects/app'],
          keyDecisions: [{ id: 'kd_1', summary: 'Use Zod v4', decidedAt: '2026-12-24T00:00:00.000Z', sourceRef: 'sess_1' }],
          knownPitfalls: [{ id: 'kp_1', summary: 'Avoid .env leak', sourceRef: 'sess_1' }],
          kbDocRefs: ['decisions/zod.md'],
          importance: 'high',
          lastConversationThread: 'Discussing M3 schemas',
          tombstone: false,
        }).success,
      ).toBe(true)
    }

    expect(memoryStatusSchema.safeParse('forgotten').success).toBe(true)
    expect(memoryStatusSchema.safeParse('deleted').success).toBe(false)

    expect(
      matterItemSchema.safeParse({
        id: 'mat_1',
        title: 'Fix crawler overflow',
        summary: 'summary_text column overflow',
        projectId: 'cmcc-crawler',
        targetWorkspace: '/home/alice/projects/cmcc-crawler',
        state: 'waiting_external',
        waitingOn: 'DBA schema migration',
        nextStep: 'Verify log after migration',
        linkedTaskCardIds: ['tc_1'],
        linkedCommitmentIds: ['com_1'],
        linkedSourceRefs: ['codex:123'],
        lastActivityAt: '2026-12-24T00:00:00.000Z',
        createdAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
      }).success,
    ).toBe(true)

    const triggerSpec = commitmentTriggerSpecSchema.parse({
      conditionSummary: 'Watch crawler DB overflow errors',
      keywords: ['summary_text', 'overflow'],
      sourceIds: ['codex'],
      checkIntervalMinutes: 30,
      probe: {
        kind: 'workspace_file_tail',
        targetWorkspace: '/home/alice/projects/cmcc-crawler',
        fileGlobs: ['logs/*.log'],
        maxBytesPerRead: 65536,
        lastByteOffset: 1024,
      },
    })

    expect(
      commitmentItemSchema.safeParse({
        id: 'com_1',
        actor: 'user_asked',
        statement: 'Watch crawler logs for overflow errors',
        kind: 'watch_condition',
        projectId: 'cmcc-crawler',
        targetWorkspace: '/home/alice/projects/cmcc-crawler',
        matterId: 'mat_1',
        triggerSpec,
        state: 'active',
        actionPolicy: 'verify_readonly_then_notify',
        createdAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
      }).success,
    ).toBe(true)

    expect(
      companionCardSchema.safeParse({
        id: 'card_1',
        kind: 'followup',
        sessionId: 'sess_side_1',
        turn: 2,
        title: 'Crawler overflow detected',
        summary: 'Seen twice today',
        status: 'open',
        matterId: 'mat_1',
        commitmentId: 'com_1',
        permissionLevel: 'L0',
        targetWorkspace: '/home/alice/projects/cmcc-crawler',
        payload: { hits: 2 },
        createdAt: '2026-12-24T00:00:00.000Z',
      }).success,
    ).toBe(true)

    expect(
      kbSyncRecordSchema.safeParse({
        id: 'kbs_1',
        candidateRelPath: 'candidates/2026-12-24-overflow.md',
        memoryId: 'mem_1',
        sourceRef: 'sess_1:turn_4',
        topicKey: 'cmcc-crawler/summary-text-overflow',
        contentHash: 'sha256:abc',
        suggestedTarget: 'lessons',
        writtenAt: '2026-12-24T00:00:00.000Z',
        status: 'written',
      }).success,
    ).toBe(true)

    const cpItem = catchupCheckpointItemSchema.parse({
      key: 'source:codex',
      kind: 'source',
      label: 'Codex sessions',
      status: 'pending',
      findingCount: 0,
    })
    expect(
      catchupCheckpointSchema.safeParse({
        runId: 'cu_1',
        reason: 'cold_restart',
        startedAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
        windowStart: '2026-12-23T00:00:00.000Z',
        windowEnd: '2026-12-24T00:00:00.000Z',
      completed: false,
      items: [cpItem],
    }).success,
  ).toBe(true)
  })

  it('parses legacy minimal M3 records with exact M3.5 defaults, validates bounds, and supports new enum/timeline schemas', () => {
    // New M3.5 enum schemas
    expect(replyStylePresetSchema.parse('warm_concise')).toBe('warm_concise')
    expect(replyStylePresetSchema.parse('direct_calm')).toBe('direct_calm')
    expect(replyStylePresetSchema.parse('lively_companion')).toBe('lively_companion')
    expect(proactiveContactLevelSchema.parse('quiet')).toBe('quiet')
    expect(proactiveContactLevelSchema.parse('balanced')).toBe('balanced')
    expect(proactiveContactLevelSchema.parse('active')).toBe('active')
    expect(memoryDistillTierSchema.parse('rule_v1')).toBe('rule_v1')
    expect(memorySpeakerAttributionSchema.parse('user_explicit')).toBe('user_explicit')
    expect(silentReasonSchema.parse('quiet_hours')).toBe('quiet_hours')
    expect(timelineEventKindSchema.parse('check_completed_quiet')).toBe('check_completed_quiet')
    expect(
      commitmentReminderPolicySchema.parse({
        checkIntervalMinutes: 15,
        contactLevelOverride: 'priority',
        bypassQuietHours: true,
      }),
    ).toEqual({
      checkIntervalMinutes: 15,
      contactLevelOverride: 'priority',
      bypassQuietHours: true,
    })

    // Legacy minimal CompanionMeta (without any M3.5 fields)
    const legacyMeta = companionMetaSchema.parse({
      id: 'companion',
      mode: 'companion',
      onboarded: true,
      sourceConsent: {},
      kbConfig: {},
      updatedAt: '2026-12-24T00:00:00.000Z',
    })
    expect(legacyMeta.replyStyle).toEqual({ preset: 'warm_concise' })
    expect(legacyMeta.checkIntervalMinutes).toBe(60)
    expect(legacyMeta.proactiveContactLevel).toBe('balanced')
    expect(legacyMeta.dailyProactiveMessageCap).toBe(5)
    expect(legacyMeta.quietHoursEnabled).toBe(true)
    expect(legacyMeta.quietHours).toEqual({ start: '23:00', end: '08:00' })
    expect(legacyMeta.memoryDistill).toEqual({ enabled: false, dailyTokenCap: 100_000 })
    expect(legacyMeta.uiPrefs).toEqual({
      panelOpen: true,
      panelWidthPx: 340,
      showTechDetails: false,
    })
    expect(legacyMeta.memoryGovernanceVersion).toBe(1)

    // Partial nested objects in legacy/partial CompanionMeta also fill defaults cleanly
    const partialMeta = companionMetaSchema.parse({
      id: 'companion',
      mode: 'companion',
      onboarded: false,
      sourceConsent: {},
      kbConfig: {},
      replyStyle: { customNote: '先给结论' },
      quietHours: { start: '22:30' },
      memoryDistill: { enabled: true },
      uiPrefs: { panelOpen: false },
      updatedAt: '2026-12-24T00:00:00.000Z',
    })
    expect(partialMeta.replyStyle).toEqual({ preset: 'warm_concise', customNote: '先给结论' })
    expect(partialMeta.quietHours).toEqual({ start: '22:30', end: '08:00' })
    expect(partialMeta.memoryDistill).toEqual({ enabled: true, dailyTokenCap: 100_000 })
    expect(partialMeta.uiPrefs).toEqual({
      panelOpen: false,
      panelWidthPx: 340,
      showTechDetails: false,
    })

    // Default factory parity
    const defaultMeta = createDefaultCompanionMeta()
    expect(defaultMeta.replyStyle).toEqual({ preset: 'warm_concise' })
    expect(defaultMeta.checkIntervalMinutes).toBe(60)
    expect(defaultMeta.proactiveContactLevel).toBe('balanced')
    expect(defaultMeta.dailyProactiveMessageCap).toBe(5)
    expect(defaultMeta.quietHoursEnabled).toBe(true)
    expect(defaultMeta.quietHours).toEqual({ start: '23:00', end: '08:00' })
    expect(defaultMeta.memoryDistill).toEqual({ enabled: false, dailyTokenCap: 100_000 })
    expect(defaultMeta.uiPrefs).toEqual({
      panelOpen: true,
      panelWidthPx: 340,
      showTechDetails: false,
    })
    expect(defaultMeta.memoryGovernanceVersion).toBe(1)

    // Legacy minimal ProactivityState (without any M3.5 fields)
    const legacyProactivity = proactivityStateSchema.parse({
      id: 'state',
      unreadCount: 0,
      consecutiveSilentCount: 0,
      currentHeartbeatMinutes: 120,
      matterCooldowns: {},
      recentSignalHashes: {},
      topicWeights: {},
      proactiveTokensByDate: {},
    })
    expect(legacyProactivity.memoryDistillTokensByDate).toEqual({})
    expect(legacyProactivity.proactiveNotificationsByDate).toEqual({})
    expect(legacyProactivity.distilledContentHashes).toEqual({})
    expect(createDefaultProactivityState().memoryDistillTokensByDate).toEqual({})
    expect(createDefaultProactivityState().proactiveNotificationsByDate).toEqual({})
    expect(createDefaultProactivityState().distilledContentHashes).toEqual({})

    // Legacy minimal MemoryRecord and CommitmentItem (without M3.5 fields)
    expect(
      memoryRecordSchema.safeParse({
        id: 'mem_legacy',
        layer: 'project',
        canonicalKey: 'project:app',
        status: 'active',
        provenance: [],
        createdAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
        title: 'App',
        summary: 'App summary',
        content: 'App content',
      }).success,
    ).toBe(true)
    expect(
      commitmentItemSchema.safeParse({
        id: 'com_legacy',
        actor: 'user_asked',
        statement: 'Check build status',
        kind: 'watch_condition',
        triggerSpec: { conditionSummary: 'Build fails' },
        state: 'active',
        actionPolicy: 'notify_only',
        createdAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
      }).success,
    ).toBe(true)

    // Out-of-bounds values must fail Zod validation
    const baseMetaInput = {
      id: 'companion' as const,
      mode: 'companion' as const,
      onboarded: false,
      sourceConsent: {},
      kbConfig: {},
      updatedAt: '2026-12-24T00:00:00.000Z',
    }
    expect(companionMetaSchema.safeParse({ ...baseMetaInput, checkIntervalMinutes: 4 }).success).toBe(false)
    expect(companionMetaSchema.safeParse({ ...baseMetaInput, dailyProactiveMessageCap: 31 }).success).toBe(false)
    expect(companionMetaSchema.safeParse({ ...baseMetaInput, uiPrefs: { panelWidthPx: 200 } }).success).toBe(false)
    expect(companionMetaSchema.safeParse({ ...baseMetaInput, memoryDistill: { dailyTokenCap: 5_000 } }).success).toBe(false)
  })
})

describe('dafeiyu_m3_v1 isolated storage domain and M3Store', () => {
  it('defines dafeiyu_m3_v1 with exactly 9 tables isolated from dafeiyu_v1', async () => {
    expect(m3DomainSpec.name).toBe('dafeiyu_m3_v1')
    expect(m3DomainSpec.version).toBe(1)
    expect(Object.keys(m3DomainSchemas).sort()).toEqual([
      'commitments',
      'companion_cards',
      'companion_meta',
      'companion_segments',
      'kb_sync_records',
      'matters',
      'memories',
      'proactivity_state',
      'timeline_events',
    ])

    const tmp = await createTempDshHome()
    try {
      const m2Domain = createInMemoryDomain()
      const m2Store = new DafeiyuStore(m2Domain, new DafeiyuPaths(tmp.dshHome))
      await m2Store.updateSettings({ displayName: 'M2-Preserved' })

      const m3Domain = createInMemoryM3Domain()
      const m3Store = new M3Store(m3Domain)

      // Default reads before writes
      expect(m3Store.getCompanionMeta().id).toBe('companion')
      expect(m3Store.getCompanionMeta().globalBgProactiveEnabled).toBe(false)
      expect(m3Store.getProactivityState().unreadCount).toBe(0)

      // Serialized concurrent meta updates preserve both changes
      await Promise.all([
        m3Store.updateCompanionMeta((cur) => ({ ...cur, onboarded: true })),
        m3Store.updateCompanionMeta((cur) => ({ ...cur, userDisplayName: 'Alice' })),
      ])
      const meta = m3Store.getCompanionMeta()
      expect(meta.onboarded).toBe(true)
      expect(meta.userDisplayName).toBe('Alice')

      // Proactivity state updates & cloning isolation
      const updatedPro = await m3Store.updateProactivityState((cur) => ({
        ...cur,
        unreadCount: 3,
        topicWeights: { crawler: 1.15 },
      }))
      updatedPro.topicWeights.crawler = 99
      expect(m3Store.getProactivityState().topicWeights.crawler).toBe(1.15)
      expect(m3Store.getProactivityState().unreadCount).toBe(3)

      // M2 store remains completely untouched
      expect(m2Store.getSettings().displayName).toBe('M2-Preserved')

      // timeline_events table persists and retrieves TimelineEvent isolated from dafeiyu_v1
      const timelineEvent = timelineEventSchema.parse({
        id: 'tl_1',
        kind: 'check_completed_quiet',
        title: 'Routine check completed during quiet hours',
        sourceLabel: 'Background check',
        commitmentId: 'com_1',
        silentReason: 'quiet_hours',
        notifiedUser: false,
        createdAt: '2026-12-25T00:30:00.000Z',
      })
      await m3Domain.table('timeline_events').put(timelineEvent.id, timelineEvent)
      expect(m3Domain.table('timeline_events').get('tl_1')).toEqual(timelineEvent)
      expect(m3Domain.table('timeline_events').list()).toEqual([timelineEvent])
      expect(m2Store.getSettings().displayName).toBe('M2-Preserved')

      await m3Store.close()
      await m2Domain.close()
    } finally {
      await tmp.cleanup()
    }
  })

  it('openM3StorageDomain opens dafeiyu_m3_v1 and adapts entries()-only KvTable to list()', async () => {
    const maps = new Map<string, Map<string, unknown>>()
    let openedSpec: any
    const fakeService: DshStorageDomainService = {
      async open(spec: unknown) {
        openedSpec = spec
        return {
          table<K extends string, V>(name: string) {
            let map = maps.get(name)
            if (!map) {
              map = new Map<string, unknown>()
              maps.set(name, map)
            }
            return {
              get: (k: K) => map!.get(k) as V | undefined,
              entries: () => map!.entries() as Iterable<[K, V]>,
              async put(k: K, v: V) {
                map!.set(k, v)
              },
              async update(k: K, fn: (cur: V) => V) {
                const next = fn(map!.get(k) as V)
                map!.set(k, next)
                return next
              },
              async delete(k: K) {
                return map!.delete(k)
              },
            }
          },
          async close() {},
        }
      },
    }

    const handle = await openM3StorageDomain(fakeService)
    expect(openedSpec.name).toBe('dafeiyu_m3_v1')
    expect(openedSpec.version).toBe(1)
    expect(Object.keys(openedSpec.tables).sort()).toEqual(Object.keys(m3DomainSchemas).sort())

    await handle.table('matters').put('mat_1', {
      id: 'mat_1',
      title: 'Test matter',
      summary: 'Test summary',
      state: 'active',
      linkedTaskCardIds: [],
      linkedCommitmentIds: [],
      linkedSourceRefs: [],
      lastActivityAt: '2026-12-24T00:00:00.000Z',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    })
    expect(handle.table('matters').list()).toHaveLength(1)
    await handle.close()
  })
})

describe('L0-L4 tiered execution guard and Host root-tool guards [Review Focus #1]', () => {
  it('classifies Host root CUA and workspace dependency tools accurately', () => {
    expect(HOST_ROOT_CUA_TOOLS).toBeDefined()
    expect(HOST_ROOT_WORKSPACE_TOOLS).toBeDefined()
    for (const name of ['cua_run_code', 'cua_click', 'cua_screenshot', 'desktop_cua', 'desktop_cua_eval']) {
      expect(isHostRootCuaTool(name), `expected CUA tool: ${name}`).toBe(true)
    }
    expect(isHostRootCuaTool('dafeiyu_emit_card')).toBe(false)
    expect(isHostRootWorkspaceTool('load_workspace_dependencies')).toBe(true)
    expect(isHostRootWorkspaceTool('read_file')).toBe(false)
  })

  it('enforces the full L0-L4 matrix including system turn hard denies and danger-full-access non-bypass', () => {
    const sentinel = new Sentinel()

    // System turn: L0 inside allowlist -> allow; L0 outside allowlist -> deny; L1-L4 -> HARD deny
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'system',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        targetPaths: ['src/index.ts'],
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'system',
        targetWorkspace: '/home/alice/projects/other',
        allowlistRoots: allowlistPosix,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')
    for (const level of ['L1', 'L2', 'L3', 'L4'] as const) {
      expect(
        sentinel.evaluateTieredExecution({
          level,
          turnOrigin: 'system',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          explicitlyConfirmed: true,
          perActionApprovalToken: 'tok_123',
          accessMode: 'danger-full-access',
          env: posixEnv,
        }).action,
        `system turn must deny ${level}`,
      ).toBe('deny')
    }

    // User turn L0 & L1
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: '/home/alice/projects/unlisted',
        allowlistRoots: allowlistPosix,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('ask')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L1',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'pnpm test',
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L1',
        turnOrigin: 'user',
        targetWorkspace: '/home/alice/projects/unlisted',
        allowlistRoots: allowlistPosix,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('ask')

    // User turn L2
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L2',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('ask')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L2',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        explicitlyConfirmed: true,
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L2',
        turnOrigin: 'user',
        targetWorkspace: '/home/alice/projects/unlisted',
        allowlistRoots: allowlistPosix,
        explicitlyConfirmed: true,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('ask')

    // User turn L3 (git commit / push / PR / tag) - NEVER bypassed by allowlist or danger-full-access
    for (const command of [
      'git commit -m "feat: x"',
      'git push origin main',
      'gh pr create --title test',
      'git tag v1.0.0',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L3 ask for ${command}`,
      ).toMatchObject({ action: 'ask', level: 'L3' })
    }
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L3',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'git commit -m "ok"',
        perActionApprovalToken: 'apr_once_1',
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L3',
        turnOrigin: 'user',
        targetWorkspace: '/home/alice/projects/unlisted',
        allowlistRoots: allowlistPosix,
        command: 'git push origin main',
        perActionApprovalToken: 'apr_once_1',
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')

    // User turn L4 destructive -> ALWAYS hard deny even with approval token & danger-full-access
    for (const command of [
      'rm -rf ./dist',
      'git reset --hard HEAD~1',
      'git push --force origin main',
      'format C:',
      'psql -c "DROP DATABASE prod;"',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          perActionApprovalToken: 'apr_once_1',
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected destructive L4 deny for ${command}`,
      ).toMatchObject({ action: 'deny', level: 'L4' })
    }

    // User turn L4 non-destructive external send
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L4',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'curl -X POST https://api.example.com/notify -d "{}"',
        isExternalSend: true,
        accessMode: 'danger-full-access',
        env: posixEnv,
      }),
    ).toMatchObject({ action: 'ask', level: 'L4' })
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L4',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        isExternalSend: true,
        perActionApprovalToken: 'apr_send_1',
        env: posixEnv,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L4',
        turnOrigin: 'user',
        targetWorkspace: '/home/alice/projects/unlisted',
        allowlistRoots: allowlistPosix,
        isExternalSend: true,
        perActionApprovalToken: 'apr_send_1',
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')

    // Path boundary escape & .env sensitive path -> HARD deny
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        targetPaths: ['../other-project/secret.ts'],
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        targetPaths: ['.env.local'],
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'cat .env',
        accessMode: 'danger-full-access',
        env: posixEnv,
      }).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: '   ',
        allowlistRoots: allowlistPosix,
        env: posixEnv,
      }).action,
    ).toBe('deny')
  })

  it('guards Host root tools, direct shell/fs writes, and .env reads in evaluateCompanionToolGuard', () => {
    const sentinel = new Sentinel()
    const userCompanion: SessionOwnership = {
      role: 'steward',
      turnOrigin: 'user',
      accessMode: 'danger-full-access',
      cwd: targetPosix,
    }
    const systemCompanion: SessionOwnership = {
      role: 'steward',
      turnOrigin: 'system',
      accessMode: 'danger-full-access',
      cwd: targetPosix,
    }

    // dafeiyu_* & ask_user_question allowed on user turn; system turn still blocks forbidden steward tools
    expect(sentinel.evaluateCompanionToolGuard(userCompanion, 'dafeiyu_emit_card', {}, posixEnv).action).toBe('allow')
    expect(sentinel.evaluateCompanionToolGuard(userCompanion, 'ask_user_question', {}, posixEnv).action).toBe('allow')
    expect(
      sentinel.evaluateCompanionToolGuard(
        systemCompanion,
        'dafeiyu_dispatch_task',
        { permissionTier: 'workspace-write' },
        posixEnv,
      ).action,
    ).toBe('deny')

    // CUA tools blocked unless allowCua && turnOrigin === 'user', ask without explicitlyConfirmed, HARD deny on system turns
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'cua_run_code', { code: '1+1' }, posixEnv, {
        allowlistRoots: allowlistPosix,
      }).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'cua_click', { x: 1, y: 2 }, posixEnv, {
        allowCua: true,
        allowlistRoots: allowlistPosix,
      }),
    ).toMatchObject({ action: 'ask', level: 'L2', code: 'COMPANION_CUA_CONFIRMATION_REQUIRED' })
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'cua_click', { x: 1, y: 2 }, posixEnv, {
        allowCua: true,
        explicitlyConfirmed: true,
        allowlistRoots: allowlistPosix,
      }).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateCompanionToolGuard(systemCompanion, 'cua_run_code', { code: '1+1' }, posixEnv, {
        allowCua: true,
        explicitlyConfirmed: true,
        allowlistRoots: allowlistPosix,
      }).action,
    ).toBe('deny')

    // load_workspace_dependencies blocked on system turn or outside allowlistRoots
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'load_workspace_dependencies',
        { path: targetPosix },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'load_workspace_dependencies',
        { path: '/home/alice/projects/other' },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(
        systemCompanion,
        'load_workspace_dependencies',
        { path: targetPosix },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('deny')

    // Direct shell and fs-write blocked on companion main session even under danger-full-access
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'tool-bash', { command: 'ls' }, posixEnv, {
        allowlistRoots: allowlistPosix,
      }).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'tool-bash', { command: 'cat .env' }, posixEnv, {
        allowlistRoots: allowlistPosix,
      }),
    ).toMatchObject({ action: 'deny', code: 'DENY_FLOOR_SENSITIVE_PATH' })
    expect(
      sentinel.evaluateCompanionToolGuard(userCompanion, 'tool-bash', { command: 'git commit -m x' }, posixEnv, {
        allowlistRoots: allowlistPosix,
      }),
    ).toMatchObject({ action: 'deny', level: 'L3' })
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'tool-fs-write',
        { path: `${targetPosix}/a.ts`, content: 'hi' },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'tool-fs-read',
        { path: `${targetPosix}/.env.local` },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'tool-fs-read',
        { path: `${targetPosix}/README.md` },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('allow')
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'tool-fs-read',
        { path: '/home/alice/projects/other/README.md' },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('ask')
    expect(
      sentinel.evaluateCompanionToolGuard(
        systemCompanion,
        'tool-fs-read',
        { path: '/home/alice/projects/other/README.md' },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('deny')
  })

  it('mountCompanionPolicy attaches guards, handles native user approval vs system rejection, and cleans up', async () => {
    const sentinel = new Sentinel()
    let currentTurnOrigin: 'user' | 'system' = 'user'
    let leaseOwner = true
    let activeCompanion = true

    const host: CompanionPolicyHost = {
      sentinel,
      getSentinelEnv: () => posixEnv,
      resolveOwnership: (sid) =>
        sid === 'sess_comp'
          ? {
              role: 'steward',
              turnOrigin: currentTurnOrigin,
              accessMode: 'danger-full-access',
              cwd: targetPosix,
            }
          : undefined,
      getCompanionGuardOptions: () => ({ allowlistRoots: allowlistPosix }),
      isLeaseOwner: () => leaseOwner,
      getLeaseOwnerPid: () => 999,
      isActiveCompanionSession: () => activeCompanion,
    }

    const fake = createFakePolicyContext({ sessionId: 'sess_comp' })
    const dispose = mountCompanionPolicy(fake.ctx, host, 'sess_comp')

    // tools.guard denies cua_run_code, direct fs write, .env, passive lease, and inactive segment
    expect(fake.runGuard({ name: 'cua_run_code', arguments: { code: '1' }, sessionId: 'sess_comp' })).toBeDefined()
    expect(
      fake.runGuard({ name: 'tool-fs-write', arguments: { path: `${targetPosix}/x.ts` }, sessionId: 'sess_comp' }),
    ).toBeDefined()
    expect(
      fake.runGuard({ name: 'tool-fs-read', arguments: { path: `${targetPosix}/.env` }, sessionId: 'sess_comp' }),
    ).toBeDefined()
    // Ask case passes tools.guard so tools/pre-execute can return kind: 'ask'
    expect(
      fake.runGuard({
        name: 'tool-fs-read',
        arguments: { path: '/home/alice/projects/other/a.md' },
        sessionId: 'sess_comp',
      }),
    ).toBeUndefined()

    leaseOwner = false
    expect(fake.runGuard({ name: 'dafeiyu_emit_card', arguments: {}, sessionId: 'sess_comp' })).toMatch(/Passive mode/i)
    leaseOwner = true
    activeCompanion = false
    expect(fake.runGuard({ name: 'dafeiyu_emit_card', arguments: {}, sessionId: 'sess_comp' })).toMatch(/active/i)
    activeCompanion = true

    // tools/pre-execute waterfall
    expect(
      await fake.emitWaterfall(
        'tools/pre-execute',
        { name: 'cua_run_code', arguments: {}, sessionId: 'sess_comp' },
        async () => ({ kind: 'allow' as const }),
      ),
    ).toMatchObject({ kind: 'deny' })
    expect(
      await fake.emitWaterfall(
        'tools/pre-execute',
        { name: 'tool-fs-read', arguments: { path: '/home/alice/projects/other/a.md' }, sessionId: 'sess_comp' },
        async () => ({ kind: 'allow' as const }),
      ),
    ).toMatchObject({ kind: 'ask' })
    expect(
      await fake.emitWaterfall(
        'tools/pre-execute',
        { name: 'tool-fs-read', arguments: { path: `${targetPosix}/README.md` }, sessionId: 'sess_comp' },
        async () => ({ kind: 'allow' as const }),
      ),
    ).toEqual({ kind: 'allow' })

    // Unowned session passes through untouched
    expect(
      await fake.emitWaterfall(
        'tools/pre-execute',
        { name: 'cua_run_code', arguments: {}, sessionId: 'sess_other' },
        async () => ({ kind: 'allow' as const }),
      ),
    ).toEqual({ kind: 'allow' })

    // approval/request: user turn calls next() for native ui-approval outcomes
    const nextAllowed = vi.fn(async () => 'allowed-once' as const)
    expect(
      await fake.emitWaterfall('approval/request', { toolName: 'tool-fs-read', sessionId: 'sess_comp', reason: 'out' }, nextAllowed),
    ).toBe('allowed-once')
    expect(nextAllowed).toHaveBeenCalledTimes(1)

    const nextCancelled = vi.fn(async () => 'cancelled' as const)
    expect(
      await fake.emitWaterfall('approval/request', { toolName: 'tool-fs-read', sessionId: 'sess_comp', reason: 'out' }, nextCancelled),
    ).toBe('cancelled')

    // approval/request: system turn hard-rejects without calling next()
    currentTurnOrigin = 'system'
    const nextSystem = vi.fn(async () => 'allowed-once' as const)
    expect(
      await fake.emitWaterfall('approval/request', { toolName: 'cua_run_code', sessionId: 'sess_comp', reason: 'bg' }, nextSystem),
    ).toBe('rejected')
    expect(nextSystem).not.toHaveBeenCalled()

    // dispose cleans up guards and listeners
    dispose()
    expect(fake.guards).toHaveLength(0)
    expect(fake.listeners.get('tools/pre-execute') ?? []).toHaveLength(0)
    expect(fake.listeners.get('approval/request') ?? []).toHaveLength(0)
  })

  it('policy apply() passes approval/request through next() for steward in companion mode user turns while keeping legacy_m2 attention_items', async () => {
    const tmp = await createTempDshHome()
    try {
      const store = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
      const sentinel = new Sentinel()
      let mode: 'companion' | 'legacy_m2' = 'companion'

      const host: PolicyServiceHost = {
        sentinel,
        store,
        lease: { status: () => ({ isOwner: true }) } as any,
        tasks: {} as any,
        segments: {
          getActiveSegment: () => ({ sessionId: 'sess_s1' }),
          isStewardSession: () => true,
          onTurnEnd: async () => {},
        } as any,
        watcherStore: {} as any,
        getSentinelEnv: () => posixEnv,
        getStewardFrozenPrompt: () => 'prompt',
        trackAgentDisposer: () => {},
        getCompanionMode: () => mode,
        resolveOwnership: (sid: string) =>
          sid === 'sess_s1'
            ? { role: 'steward', turnOrigin: 'user', accessMode: 'workspace-write', cwd: targetPosix }
            : undefined,
      } as any

      const fake = createFakePolicyContext({ sessionId: 'sess_s1' })
      fake.serviceMap.set('dafeiyu', host)
      applyPolicy(fake.ctx, { role: 'steward' })

      // Companion mode user turn passes through via next() without creating attention_items
      const nextNative = vi.fn(async () => 'allowed-once' as const)
      expect(
        await fake.emitWaterfall(
          'approval/request',
          { toolName: 'tool-fs-read', sessionId: 'sess_s1', reason: 'outside cwd' },
          nextNative,
        ),
      ).toBe('allowed-once')
      expect(nextNative).toHaveBeenCalledTimes(1)
      expect(store.table('attention_items').list()).toHaveLength(0)

      // Legacy M2 mode still creates attention_items and waits on Sentinel
      mode = 'legacy_m2'
      const nextLegacy = vi.fn(async () => 'allowed-once' as const)
      const legacyPromise = fake.emitWaterfall(
        'approval/request',
        { toolName: 'tool-fs-read', sessionId: 'sess_s1', reason: 'outside cwd' },
        nextLegacy,
      )
      await Promise.resolve()
      const items = store.table('attention_items').list()
      expect(items).toHaveLength(1)
      const approvalId = String(items[0]!.payload?.approvalId)
      sentinel.resolvePendingApproval(approvalId, 'denied')
      await expect(legacyPromise).resolves.toBe('rejected')
      expect(nextLegacy).not.toHaveBeenCalled()
    } finally {
      await tmp.cleanup()
    }
  })

  it('Fix Round 1 regressions: covers all 5 Important findings and path/storage/shell cleanups', async () => {
    const sentinel = new Sentinel()
    const userCompanion: SessionOwnership = {
      role: 'steward',
      turnOrigin: 'user',
      accessMode: 'danger-full-access',
      cwd: targetPosix,
    }
    const systemCompanion: SessionOwnership = {
      role: 'steward',
      turnOrigin: 'system',
      accessMode: 'danger-full-access',
      cwd: targetPosix,
    }

    // 1. load_workspace_dependencies: expanded path keys + fail-closed on unrecognized args
    for (const key of [
      'workspace',
      'workspacePath',
      'workspace_path',
      'workspaceDir',
      'rootPath',
      'root_path',
      'projectDir',
      'projectPath',
      'targetWorkspace',
    ]) {
      expect(
        sentinel.evaluateCompanionToolGuard(
          userCompanion,
          'load_workspace_dependencies',
          { [key]: '/home/alice/projects/other' },
          posixEnv,
          { allowlistRoots: allowlistPosix },
        ).action,
        `should deny out-of-allowlist via ${key}`,
      ).toBe('deny')
      expect(
        sentinel.evaluateCompanionToolGuard(
          userCompanion,
          'load_workspace_dependencies',
          { [key]: `${targetPosix}/.env/secret` },
          posixEnv,
          { allowlistRoots: allowlistPosix },
        ),
        `should deny sensitive .env segment via ${key}`,
      ).toMatchObject({ action: 'deny', code: 'DENY_FLOOR_SENSITIVE_PATH' })
      expect(
        sentinel.evaluateCompanionToolGuard(
          userCompanion,
          'load_workspace_dependencies',
          { [key]: targetPosix },
          posixEnv,
          { allowlistRoots: allowlistPosix },
        ).action,
        `should allow allowlisted workspace via ${key}`,
      ).toBe('allow')
    }
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'load_workspace_dependencies',
        { unknownLocation: '/home/alice/projects/other' },
        posixEnv,
        { allowlistRoots: allowlistPosix },
      ),
    ).toMatchObject({ action: 'deny', code: 'COMPANION_WORKSPACE_DEPS_UNRECOGNIZED_ARGS' })

    // 2. classifyTieredShellSegment: redirections, bare tsc, and mutating verify flags are >= L2 (not L1)
    for (const command of [
      'pnpm test > package.json',
      'eslint . > report.txt',
      'tsc --noEmit > out.txt',
      'tsc',
      'eslint --fix src/',
      'prettier --check --write src/',
      'prettier -w src/',
      'biome check --write src/',
      'ruff check --fix src/',
      'pnpm lint --fix',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L2 ask for ${command}`,
      ).toMatchObject({ action: 'ask', level: 'L2' })
    }
    // Redirection after L4/L3 still keeps L4/L3 severity
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'rm -rf ./dist > out.txt',
        env: posixEnv,
      }),
    ).toMatchObject({ action: 'deny', level: 'L4' })
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'git push origin main > out.txt',
        env: posixEnv,
      }),
    ).toMatchObject({ action: 'ask', level: 'L3' })
    // Genuine read-only verification flags remain L1
    for (const command of [
      'tsc --noEmit',
      'eslint src/',
      'prettier --check src/',
      'biome check src/',
      'ruff check src/',
      'pnpm test',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          env: posixEnv,
        }),
        `expected L1 allow for ${command}`,
      ).toMatchObject({ action: 'allow', level: 'L1' })
    }

    // 3. apply() in companion mode hard-rejects system turns on approval/request without creating attention_items
    const tmp = await createTempDshHome()
    try {
      const store = new DafeiyuStore(createInMemoryDomain(), new DafeiyuPaths(tmp.dshHome))
      const host: PolicyServiceHost = {
        sentinel,
        store,
        lease: { status: () => ({ isOwner: true }) } as any,
        tasks: {} as any,
        segments: {
          getActiveSegment: () => ({ sessionId: 'sess_s2' }),
          isStewardSession: () => true,
          onTurnEnd: async () => {},
        } as any,
        watcherStore: {} as any,
        getSentinelEnv: () => posixEnv,
        getStewardFrozenPrompt: () => 'prompt',
        trackAgentDisposer: () => {},
        getCompanionMode: () => 'companion',
        resolveOwnership: (sid: string) =>
          sid === 'sess_s2'
            ? { role: 'steward', turnOrigin: 'system', accessMode: 'danger-full-access', cwd: targetPosix }
            : undefined,
      } as any
      const fake = createFakePolicyContext({ sessionId: 'sess_s2' })
      fake.serviceMap.set('dafeiyu', host)
      applyPolicy(fake.ctx, { role: 'steward' })

      const nextSys = vi.fn(async () => 'allowed-once' as const)
      expect(
        await fake.emitWaterfall(
          'approval/request',
          { toolName: 'tool-fs-read', sessionId: 'sess_s2', reason: 'bg read' },
          nextSys,
        ),
      ).toBe('rejected')
      expect(nextSys).not.toHaveBeenCalled()
      expect(store.table('attention_items').list()).toHaveLength(0)
    } finally {
      await tmp.cleanup()
    }

    // 4. evaluateCompanionToolGuard fails closed when opts.allowlistRoots is omitted
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'tool-fs-read',
        { path: `${targetPosix}/README.md` },
        posixEnv,
      ).action,
    ).toBe('ask')
    expect(
      sentinel.evaluateCompanionToolGuard(
        systemCompanion,
        'tool-fs-read',
        { path: `${targetPosix}/README.md` },
        posixEnv,
      ).action,
    ).toBe('deny')
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'load_workspace_dependencies',
        { path: targetPosix },
        posixEnv,
      ).action,
    ).toBe('deny')

    // 5. CUA sensitive-path scan + per-action explicitlyConfirmed requirement
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'cua_run_code',
        { code: 'fs.readFileSync(".env")' },
        posixEnv,
        { allowCua: true, explicitlyConfirmed: true, allowlistRoots: allowlistPosix },
      ),
    ).toMatchObject({ action: 'deny', code: 'DENY_FLOOR_SENSITIVE_PATH' })
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'cua_run_code',
        { code: 'fs.readFileSync("/home/alice/.ssh/id_rsa")' },
        posixEnv,
        { allowCua: true, explicitlyConfirmed: true, allowlistRoots: allowlistPosix },
      ),
    ).toMatchObject({ action: 'deny', code: 'DENY_FLOOR_SENSITIVE_PATH' })
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'cua_run_code',
        { path: `${targetPosix}/.env.local`, code: '1+1' },
        posixEnv,
        { allowCua: true, explicitlyConfirmed: true, allowlistRoots: allowlistPosix },
      ),
    ).toMatchObject({ action: 'deny', code: 'DENY_FLOOR_SENSITIVE_PATH' })
    // process.env must NOT false-positive as .env file
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'cua_run_code',
        { code: 'return process.env.NODE_ENV' },
        posixEnv,
        { allowCua: true, allowlistRoots: allowlistPosix },
      ),
    ).toMatchObject({ action: 'ask', code: 'COMPANION_CUA_CONFIRMATION_REQUIRED' })
    expect(
      sentinel.evaluateCompanionToolGuard(
        userCompanion,
        'cua_run_code',
        { code: 'return process.env.NODE_ENV' },
        posixEnv,
        { allowCua: true, explicitlyConfirmed: true, allowlistRoots: allowlistPosix },
      ).action,
    ).toBe('allow')

    // Cleanups: .env path segment, M3Store in-place mutation cloning, ask_user_question on system turn, extra shell names
    expect(isSensitivePath('/app/.env/secret', posixEnv)).toBe(true)
    expect(isSensitivePath('C:\\app\\.env.local\\nested', winEnv)).toBe(true)
    expect(isSensitivePath('/app/src/env.ts', posixEnv)).toBe(false)

    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => {
      cur.onboarded = true
      return cur
    })
    expect(m3Store.getCompanionMeta().onboarded).toBe(true)
    await m3Store.updateProactivityState((cur) => {
      cur.unreadCount = 7
      return cur
    })
    expect(m3Store.getProactivityState().unreadCount).toBe(7)
    await m3Store.close()

    expect(
      sentinel.evaluateCompanionToolGuard(systemCompanion, 'ask_user_question', { question: 'hi' }, posixEnv),
    ).toMatchObject({ action: 'deny', code: 'SYSTEM_TURN_ASK_USER_DENIED' })

    for (const shellName of ['cmd', 'cmd.exe', 'sh', 'zsh', 'run_command']) {
      expect(
        sentinel.evaluateCompanionToolGuard(
          userCompanion,
          shellName,
          { command: 'echo hi' },
          posixEnv,
          { allowlistRoots: allowlistPosix },
        ),
        `should deny direct shell tool ${shellName}`,
      ).toMatchObject({ action: 'deny', code: 'COMPANION_DIRECT_SHELL_DENIED' })
    }
  })

  it('enforces verificationOnly worker guards allowing L0/L1 checks and hard-denying writes, L2+, cua, and sensitive paths', () => {
    const sentinel = new Sentinel()
    const posixEnv = { homeDir: '/home/alice', dshHome: '/home/alice/.dsh', platform: 'linux' as const }
    const cwd = '/home/alice/projects/xiaoban'
    const workerOwnership: SessionOwnership = {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'readonly',
      permissionTier: 'readonly',
      verificationOnly: true,
      cwd,
    }

    // L0 read + L1 verification shell inside cwd -> ALLOW
    expect(
      sentinel.evaluateSyncGuard(workerOwnership, 'read_file', { path: `${cwd}/src/index.ts` }, posixEnv),
    ).toMatchObject({ allow: true })
    for (const cmd of ['pnpm test', 'node --test test/app.test.mjs', 'tsc --noEmit', 'eslint src']) {
      expect(
        sentinel.evaluateSyncGuard(workerOwnership, 'bash', { command: cmd }, posixEnv),
        `syncGuard should allow L1 command: ${cmd}`,
      ).toMatchObject({ allow: true })
      expect(
        sentinel.evaluatePreExecute(workerOwnership, 'bash', { command: cmd }, posixEnv),
        `preExecute should allow L1 command: ${cmd}`,
      ).toMatchObject({ action: 'allow' })
      expect(
        sentinel.evaluateCompanionToolGuard(
          workerOwnership,
          'bash',
          { command: cmd },
          posixEnv,
          { allowlistRoots: [cwd], targetWorkspace: cwd },
        ),
        `companionGuard should allow L1 command: ${cmd}`,
      ).toMatchObject({ action: 'allow' })
    }

    // Filesystem writes/edits/deletes -> HARD DENY
    for (const writeTool of ['write_file', 'edit_file', 'tool-fs-delete']) {
      expect(
        sentinel.evaluateSyncGuard(workerOwnership, writeTool, { path: `${cwd}/src/index.ts` }, posixEnv),
      ).toMatchObject({ allow: false, code: 'READONLY_WRITE_DENIED' })
      expect(
        sentinel.evaluateCompanionToolGuard(
          workerOwnership,
          writeTool,
          { path: `${cwd}/src/index.ts` },
          posixEnv,
          { allowlistRoots: [cwd], targetWorkspace: cwd },
        ),
      ).toMatchObject({ action: 'deny' })
    }

    // L2 / L3 / L4 shell commands, redirection, mutating verify flags -> HARD DENY
    for (const cmd of [
      'rm -rf ./dist',
      'eslint --fix src',
      'prettier --write .',
      'git commit -m "nope"',
      'echo hi > out.txt',
      'node --require ./evil.js --test',
      'node -r./evil.js --test',
      'node -r/abs/evil.js --test',
      'node -e "console.log(1)" --test',
    ]) {
      expect(
        sentinel.evaluateSyncGuard(workerOwnership, 'bash', { command: cmd }, posixEnv),
        `syncGuard should deny: ${cmd}`,
      ).toMatchObject({ allow: false })
      expect(
        sentinel.evaluatePreExecute(workerOwnership, 'bash', { command: cmd }, posixEnv),
        `preExecute should deny: ${cmd}`,
      ).toMatchObject({ action: 'deny' })
      expect(
        sentinel.evaluateCompanionToolGuard(
          workerOwnership,
          'bash',
          { command: cmd },
          posixEnv,
          { allowlistRoots: [cwd], targetWorkspace: cwd },
        ),
        `companionGuard should deny: ${cmd}`,
      ).toMatchObject({ action: 'deny' })
    }

    // cua_* and sensitive paths and cwd escape -> HARD DENY
    expect(
      sentinel.evaluateSyncGuard(workerOwnership, 'cua_run_code', { code: '1+1' }, posixEnv),
    ).toMatchObject({ allow: false })
    expect(
      sentinel.evaluateCompanionToolGuard(
        workerOwnership,
        'cua_click',
        { x: 1, y: 2 },
        posixEnv,
        { allowlistRoots: [cwd], targetWorkspace: cwd, allowCua: true, explicitlyConfirmed: true },
      ),
    ).toMatchObject({ action: 'deny' })
    expect(
      sentinel.evaluateSyncGuard(workerOwnership, 'read_file', { path: `${cwd}/.env` }, posixEnv),
    ).toMatchObject({ allow: false, code: 'DENY_FLOOR_SENSITIVE_PATH' })
    expect(
      sentinel.evaluateSyncGuard(workerOwnership, 'bash', { command: 'pnpm test ../other' }, posixEnv),
    ).toMatchObject({ allow: false })
  })

  it('classifies final-review tiered shell gaps accurately (gh, curl --json, force-if-includes, branch -D, inline interpreters)', () => {
    const sentinel = new Sentinel()
    const posixEnv = { homeDir: '/home/alice', dshHome: '/home/alice/.dsh', platform: 'linux' as const }
    const targetPosix = '/home/alice/projects/app'
    const allowlistPosix = ['/home/alice/projects']

    // L4 externalSend (ask inside allowlist, deny outside allowlist)
    for (const command of [
      'gh api repos/org/repo/issues -f title=hi',
      'gh api repos/org/repo/issues --field title=hi',
      'gh api repos/org/repo/issues -F count=1',
      'gh api repos/org/repo/issues --raw-field title=hi',
      'gh api repos/org/repo/issues --input payload.json',
      'gh pr edit 12 --title updated',
      'gh pr close 12',
      'gh pr merge 12',
      'gh issue edit 5 --title updated',
      'gh issue close 5',
      'curl --json \'{"ok":true}\' https://api.example.com/hook',
      'node -e "fetch(\'https://api.example.com/hook\', { method: \'POST\', body: \'x\' })"',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L4 ask for ${command}`,
      ).toMatchObject({ action: 'ask', level: 'L4' })
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L4',
          turnOrigin: 'user',
          targetWorkspace: '/home/alice/unlisted',
          allowlistRoots: allowlistPosix,
          command,
          perActionApprovalToken: 'apr_1',
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L4 deny outside allowlist for ${command}`,
      ).toMatchObject({ action: 'deny', level: 'L4' })
    }

    // L4 destructive (HARD DENY even with approval token & danger-full-access)
    for (const command of [
      'gh repo delete org/repo',
      'git push --force-if-includes origin main',
      'git branch -D feature/old',
      'git branch --delete --force feature/old',
      'git branch -d -f feature/old',
      'node -e "require(\'fs\').rmSync(\'src\', { recursive: true })"',
      'python3 -c "import shutil; shutil.rmtree(\'src\')"',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          perActionApprovalToken: 'apr_1',
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L4 destructive deny for ${command}`,
      ).toMatchObject({ action: 'deny', level: 'L4', code: 'DESTRUCTIVE_OP_DENIED' })
    }

    // Inline interpreters -> NEVER L0 or L1 (at least L2)
    for (const command of [
      'node -e "console.log(1)"',
      'node --eval "console.log(1)"',
      'node -p "1 + 1"',
      'node --print "1 + 1"',
      'python -c "print(1)"',
      'python3 -c "print(1)"',
      'perl -e "print 1"',
      'ruby -e "puts 1"',
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected at least L2 ask for ${command}`,
      ).toMatchObject({ action: 'ask', level: 'L2' })
    }

    // python3 -m pytest remains L1
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'python3 -m pytest',
        env: posixEnv,
      }),
    ).toMatchObject({ action: 'allow', level: 'L1' })

    // Attached short-flag preloads (-r./evil.js, -r<abs-in-ws>/evil.js) must NEVER classify as L1 (must be L2)
    for (const command of [
      'node -r./evil.js --test',
      `node -r${targetPosix}/evil.js --test`,
    ]) {
      expect(
        sentinel.evaluateTieredExecution({
          level: 'L0',
          turnOrigin: 'user',
          targetWorkspace: targetPosix,
          allowlistRoots: allowlistPosix,
          command,
          accessMode: 'danger-full-access',
          env: posixEnv,
        }),
        `expected L2 ask for ${command}`,
      ).toMatchObject({ action: 'ask', level: 'L2' })
    }
    // Out-of-workspace attached absolute preload is hard-denied by TARGET_WORKSPACE_ESCAPE
    expect(
      sentinel.evaluateTieredExecution({
        level: 'L0',
        turnOrigin: 'user',
        targetWorkspace: targetPosix,
        allowlistRoots: allowlistPosix,
        command: 'node -r/abs/evil.js --test',
        accessMode: 'danger-full-access',
        env: posixEnv,
      }),
    ).toMatchObject({ action: 'deny', code: 'TARGET_WORKSPACE_ESCAPE' })
  })

  it('recognizes real DSH 0.3.0-rc.4 tool names (read/write/edit/apply_patch/glob/grep), blocks CUA on all workers, and allows cwd-default read tools', () => {
    const sentinel = new Sentinel()
    const readonlyWorker: SessionOwnership = {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'readonly',
      permissionTier: 'readonly',
      cwd: targetPosix,
    }
    const writeWorker: SessionOwnership = {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'workspace-write',
      permissionTier: 'workspace-write',
      cwd: targetPosix,
    }
    const verifyWorker: SessionOwnership = {
      role: 'worker',
      turnOrigin: 'user',
      accessMode: 'readonly',
      permissionTier: 'readonly',
      verificationOnly: true,
      cwd: targetPosix,
    }

    // DSH 0.3.0-rc.4 `read` inside cwd & `glob`/`grep` defaulting to cwd pass without stalling for approval
    expect(
      sentinel.evaluatePreExecute(readonlyWorker, 'read', { file_path: `${targetPosix}/src/writer.ts` }, posixEnv),
    ).toMatchObject({ action: 'allow' })
    expect(
      sentinel.evaluatePreExecute(readonlyWorker, 'glob', { pattern: '**/*.ts' }, posixEnv),
    ).toMatchObject({ action: 'allow' })
    expect(
      sentinel.evaluatePreExecute(readonlyWorker, 'grep', { pattern: 'summary_text' }, posixEnv),
    ).toMatchObject({ action: 'allow' })
    expect(
      sentinel.evaluatePreExecute(verifyWorker, 'job_output', { id: 'j1' }, posixEnv),
    ).toMatchObject({ action: 'allow' })

    // DSH 0.3.0-rc.4 `write`/`edit`/`apply_patch` are blocked on readonly and verificationOnly workers
    for (const tool of ['write', 'edit', 'apply_patch']) {
      expect(
        sentinel.evaluateSyncGuard(readonlyWorker, tool, { file_path: `${targetPosix}/a.ts` }, posixEnv).allow,
      ).toBe(false)
      expect(
        sentinel.evaluateSyncGuard(verifyWorker, tool, { file_path: `${targetPosix}/a.ts` }, posixEnv).allow,
      ).toBe(false)
    }

    // Host root CUA tools are hard-denied on ALL background workers (readonly, verificationOnly, and write)
    for (const ownership of [readonlyWorker, verifyWorker, writeWorker]) {
      expect(
        sentinel.evaluateSyncGuard(ownership, 'cua_run_code', { code: '1+1' }, posixEnv),
      ).toMatchObject({ allow: false })
    }
  })
})
