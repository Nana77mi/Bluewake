export const PLUGIN_ID = 'dsh-dafeiyu'
export const DOMAIN_NAME = 'dafeiyu_v1'
export const DOMAIN_VERSION = 1
export const M3_DOMAIN_NAME = 'dafeiyu_m3_v1'
export const M3_DOMAIN_VERSION = 1
export const API_PREFIX = '/__dafeiyu'

export const PRESET_STEWARD = 'dafeiyu-steward'
export const PRESET_WORKER_READONLY = 'dafeiyu-worker-readonly'
export const PRESET_WORKER_WRITE = 'dafeiyu-worker-write'

export const SLOTS = {
  sidebarPanellist: 'sidebar.panellist',
  sidebarPanellistTrailing: 'sidebar.panellist.trailing',
  main: 'main',
  conversationHeader: 'conversation.header',
  conversationView: 'conversation.view',
  conversationChatTurnTail: 'conversation.chat.turnTail',
  conversationInputDock: 'conversation.input.dock',
  conversationHeroBrandMark: 'conversation.hero.brand.mark',
  conversationHeroHeadline: 'conversation.hero.headline',
  sessionPanelSection: 'conversation.session.panel.section',
  settingsSection: 'settings.section',
} as const

export const DEFAULTS = {
  compactThresholdRatio: 0.65,
  compactCooldownTurns: 2,
  rotateAfterCompactRatio: 0.55,
  maxCompactionsPerSegment: 3,
  minTurnsForDailyRotate: 6,
  quietHours: { start: '23:00', end: '08:00' },
  approvalTimeoutMs: 30 * 60 * 1000,
  leaseTtlMs: 30_000,
  leaseRenewMs: 10_000,
  taskConcurrencyBg: 3,
  taskConcurrencyUserReserve: 1,
  watcherConcurrency: 2,
  taskMaxSteps: 30,
  taskMaxWallMs: 15 * 60 * 1000,
  watcherMaxWallMs: 3 * 60 * 1000,
  followUpMaxReminders: 3,
  followUpBaseDelayMs: 60 * 60 * 1000,
  memoryCharLimits: { user: 2000, memory: 4000, habits: 3000 },
  autonomousDailyTokenCap: 2_000_000,
  watcherDailyTokenCap: 500_000,
  autonomousMissingUsageRunCap: 20,
  retentionDays: { activity: 30, taskSessions: 30, segments: 90, rejectCooldown: 14 },
} as const

export const M2_DEFAULTS = {
  proactiveIntervalMinutes: 120,
  agentIdleDebounceSec: 45,
  fileBurstThreshold: 10,
  fileBurstWindowSec: 300,
  fileBurstDebounceSec: 45,
  cooldownMinutes: 20,
  dailyRecapTime: '22:00',
  watcherMaxWallMs: DEFAULTS.watcherMaxWallMs,
  schedulerTickMs: 15_000,
  sourcePollStatMs: 15_000,
  linuxWatchPollMs: 30_000,
  webhookTimeoutMs: 10_000,
  webhookRetries: 2,
  folderMaxDepth: 4,
  folderMaxFileBytes: 512 * 1024,
  maxRedactionPatternLen: 200,
  poolSeenKeyLimit: 2000,
} as const

export const M3_DEFAULTS = {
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
} as const
