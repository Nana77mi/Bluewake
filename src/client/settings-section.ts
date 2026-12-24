import * as React from 'react'
import { DEFAULTS, M2_DEFAULTS } from '../shared/constants.js'
import type { SettingsState, SinkEventKind } from '../shared/schemas.js'
import {
  DafeiyuApiError,
  formatApiError,
  useDafeiyuStore,
  type BudgetStatusResponse,
  type DafeiyuClientStore,
  type EngineStatusView,
  type SinkConnectionView,
  type SourceStatusView,
  type TranslateFn,
} from './api.js'

const h = React.createElement

const BUILTIN_SOURCE_IDS = ['dsh', 'agy', 'codex', 'github', 'folder'] as const
const BUILTIN_ENGINE_IDS = ['dsh', 'codex', 'agy'] as const
const GLOBAL_ROUTE_EVENTS: readonly SinkEventKind[] = [
  'watcher.output',
  'recap.written',
  'task.completed',
  'task.failed',
  'attention.opened',
]
const DAILY_RECAP_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export interface SettingsDraft {
  language: 'zh' | 'en'
  allowlistRoots: string[]
  compactThresholdRatio: string
  rotateAfterCompactRatio: string
  maxCompactionsPerSegment: string
  minTurnsForDailyRotate: string
  quietStart: string
  quietEnd: string
  timezone: string
  activityDays: string
  taskSessionDays: string
  segmentDays: string
  rejectCooldownDays: string
  stewardFallbackEnabled: boolean
  enabledSources: Record<string, boolean>
  baseSourceConfigs: Record<string, Record<string, unknown>>
  sourceExcludes: Record<string, string>
  agyRootDir: string
  codexRootDir: string
  githubGhPath: string
  githubAllowReposText: string
  githubDenyReposText: string
  githubIncludeLocalUnpushed: boolean
  folderDirsText: string
  folderMaxDepth: string
  redactionPatternsText: string
  dailyRecapTime: string
  proactiveEnabled: boolean
  proactiveGreetOnFirstEnable: boolean
  proactiveIntervalMinutes: string
  proactiveCooldownMinutes: string
  proactiveWakeOnAgentIdle: boolean
  proactiveAgentIdleDebounceSec: string
  proactiveWakeOnFileBurst: boolean
  proactiveFileBurstThreshold: string
  proactiveFileBurstWindowSec: string
  proactiveFileBurstDebounceSec: string
  proactiveWatchedRootsText: string
  hadProactiveWatchedRoots: boolean
  proactiveIgnorePatternsText: string
  enginePaths: Record<string, string>
  globalEventRoutes: Record<string, string[]>
  autonomousDailyTokenCap: string
  watcherDailyTokenCap: string
  autonomousMissingUsageRunCap: string
}

function toStringLines(val: unknown): string {
  if (!Array.isArray(val)) return ''
  return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join('\n')
}

function splitLinesTrimmed(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function splitReposList(raw: string): string[] {
  return raw
    .split(/[\r\n,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

function cloneSourceConfigs(
  raw: SettingsState['sourceConfigs'] | undefined,
): Record<string, Record<string, unknown>> {
  if (!raw) return {}
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v && typeof v === 'object' ? { ...v } : {}]),
  )
}

export function createSettingsDraft(settings?: SettingsState): SettingsDraft {
  const sourceConfigs = cloneSourceConfigs(settings?.sourceConfigs)
  const sourceExcludes: Record<string, string> = {}
  for (const id of BUILTIN_SOURCE_IDS) {
    sourceExcludes[id] = toStringLines(sourceConfigs[id]?.exclude)
  }
  for (const [id, cfg] of Object.entries(sourceConfigs)) {
    if (!(id in sourceExcludes)) {
      sourceExcludes[id] = toStringLines(cfg.exclude)
    }
  }

  const agyCfg = sourceConfigs.agy ?? {}
  const codexCfg = sourceConfigs.codex ?? {}
  const ghCfg = sourceConfigs.github ?? {}
  const folderCfg = sourceConfigs.folder ?? {}
  const proactive = settings?.proactive

  const globalEventRoutes: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(settings?.globalEventRoutes ?? {})) {
    globalEventRoutes[k] = Array.isArray(v) ? [...v] : []
  }

  return {
    language: settings?.language ?? 'zh',
    allowlistRoots: [...(settings?.allowlistRoots ?? [])],
    compactThresholdRatio: String(
      settings?.compactThresholdRatio ?? DEFAULTS.compactThresholdRatio,
    ),
    rotateAfterCompactRatio: String(
      settings?.rotateAfterCompactRatio ?? DEFAULTS.rotateAfterCompactRatio,
    ),
    maxCompactionsPerSegment: String(
      settings?.maxCompactionsPerSegment ?? DEFAULTS.maxCompactionsPerSegment,
    ),
    minTurnsForDailyRotate: String(
      settings?.minTurnsForDailyRotate ?? DEFAULTS.minTurnsForDailyRotate,
    ),
    quietStart: settings?.quietHours?.start ?? DEFAULTS.quietHours.start,
    quietEnd: settings?.quietHours?.end ?? DEFAULTS.quietHours.end,
    timezone: settings?.timezone ?? 'UTC',
    activityDays: String(settings?.retentionDays?.activity ?? DEFAULTS.retentionDays.activity),
    taskSessionDays: String(
      settings?.retentionDays?.taskSessions ?? DEFAULTS.retentionDays.taskSessions,
    ),
    segmentDays: String(settings?.retentionDays?.segments ?? DEFAULTS.retentionDays.segments),
    rejectCooldownDays: String(
      settings?.retentionDays?.rejectCooldown ?? DEFAULTS.retentionDays.rejectCooldown,
    ),
    stewardFallbackEnabled: settings?.stewardFallbackEnabled ?? true,
    enabledSources: { ...(settings?.enabledSources ?? {}) },
    baseSourceConfigs: sourceConfigs,
    sourceExcludes,
    agyRootDir: typeof agyCfg.rootDir === 'string' ? agyCfg.rootDir : '',
    codexRootDir: typeof codexCfg.rootDir === 'string' ? codexCfg.rootDir : '',
    githubGhPath: typeof ghCfg.ghPath === 'string' ? ghCfg.ghPath : '',
    githubAllowReposText: toStringLines(ghCfg.allowRepos),
    githubDenyReposText: toStringLines(ghCfg.denyRepos),
    githubIncludeLocalUnpushed: ghCfg.includeLocalUnpushed === true,
    folderDirsText: toStringLines(folderCfg.dirs),
    folderMaxDepth:
      typeof folderCfg.maxDepth === 'number' && Number.isFinite(folderCfg.maxDepth)
        ? String(folderCfg.maxDepth)
        : '',
    redactionPatternsText: (settings?.redactionPatterns ?? []).join('\n'),
    dailyRecapTime: settings?.dailyRecapTime || M2_DEFAULTS.dailyRecapTime,
    proactiveEnabled: proactive?.enabled ?? false,
    proactiveGreetOnFirstEnable: proactive?.greetOnFirstEnable ?? true,
    proactiveIntervalMinutes: String(
      proactive?.intervalMinutes ?? M2_DEFAULTS.proactiveIntervalMinutes,
    ),
    proactiveCooldownMinutes: String(
      proactive?.cooldownMinutes ?? M2_DEFAULTS.cooldownMinutes,
    ),
    proactiveWakeOnAgentIdle: proactive?.wakeOnAgentIdle ?? true,
    proactiveAgentIdleDebounceSec: String(
      proactive?.agentIdleDebounceSec ?? M2_DEFAULTS.agentIdleDebounceSec,
    ),
    proactiveWakeOnFileBurst: proactive?.wakeOnFileBurst ?? true,
    proactiveFileBurstThreshold: String(
      proactive?.fileBurstThreshold ?? M2_DEFAULTS.fileBurstThreshold,
    ),
    proactiveFileBurstWindowSec: String(
      proactive?.fileBurstWindowSec ?? M2_DEFAULTS.fileBurstWindowSec,
    ),
    proactiveFileBurstDebounceSec: String(
      proactive?.fileBurstDebounceSec ?? M2_DEFAULTS.fileBurstDebounceSec,
    ),
    proactiveWatchedRootsText: toStringLines(proactive?.watchedRoots),
    hadProactiveWatchedRoots: Array.isArray(proactive?.watchedRoots),
    proactiveIgnorePatternsText: toStringLines(proactive?.ignorePatterns),
    enginePaths: { ...(settings?.enginePaths ?? {}) },
    globalEventRoutes,
    autonomousDailyTokenCap: String(
      settings?.autonomousDailyTokenCap ?? DEFAULTS.autonomousDailyTokenCap,
    ),
    watcherDailyTokenCap: String(
      settings?.watcherDailyTokenCap ?? DEFAULTS.watcherDailyTokenCap,
    ),
    autonomousMissingUsageRunCap: String(
      settings?.autonomousMissingUsageRunCap ?? DEFAULTS.autonomousMissingUsageRunCap,
    ),
  }
}

function parseNumericField(raw: string | number, label: string): number {
  const text = typeof raw === 'number' ? String(raw) : raw.trim()
  if (text.length === 0) {
    throw new Error(`${label} cannot be empty`)
  }
  const num = Number(text)
  if (!Number.isFinite(num)) {
    throw new Error(`${label} must be a valid number`)
  }
  return num
}

function parseRatioField(raw: string | number, label: string): number {
  const num = parseNumericField(raw, label)
  if (num < 0.1 || num > 0.95) {
    throw new Error(`${label} must be between 0.1 and 0.95`)
  }
  return num
}

function parsePositiveIntField(raw: string | number, label: string): number {
  const num = parseNumericField(raw, label)
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`${label} must be an integer >= 1`)
  }
  return num
}

function parseNonNegativeIntField(raw: string | number, label: string): number {
  const num = parseNumericField(raw, label)
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${label} must be an integer >= 0`)
  }
  return num
}

function buildSourceConfigsPatch(draft: SettingsDraft): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  const allIds = Array.from(
    new Set([
      ...BUILTIN_SOURCE_IDS,
      ...Object.keys(draft.baseSourceConfigs),
      ...Object.keys(draft.sourceExcludes),
    ]),
  )

  for (const id of allIds) {
    const cfg: Record<string, unknown> = { ...(draft.baseSourceConfigs[id] ?? {}) }
    const excludes = splitLinesTrimmed(draft.sourceExcludes[id] ?? '')
    if (excludes.length > 0) cfg.exclude = excludes
    else delete cfg.exclude

    if (id === 'agy') {
      const rootDir = draft.agyRootDir.trim()
      if (rootDir) cfg.rootDir = rootDir
      else delete cfg.rootDir
    } else if (id === 'codex') {
      const rootDir = draft.codexRootDir.trim()
      if (rootDir) cfg.rootDir = rootDir
      else delete cfg.rootDir
    } else if (id === 'github') {
      const ghPath = draft.githubGhPath.trim()
      if (ghPath) cfg.ghPath = ghPath
      else delete cfg.ghPath
      const allowRepos = splitReposList(draft.githubAllowReposText)
      if (allowRepos.length > 0) cfg.allowRepos = allowRepos
      else delete cfg.allowRepos
      const denyRepos = splitReposList(draft.githubDenyReposText)
      if (denyRepos.length > 0) cfg.denyRepos = denyRepos
      else delete cfg.denyRepos
      if (draft.githubIncludeLocalUnpushed) cfg.includeLocalUnpushed = true
      else delete cfg.includeLocalUnpushed
    } else if (id === 'folder') {
      const dirs = splitLinesTrimmed(draft.folderDirsText)
      if (dirs.length > 0) cfg.dirs = dirs
      else delete cfg.dirs
      const rawDepth = draft.folderMaxDepth.trim()
      if (rawDepth) cfg.maxDepth = parseNonNegativeIntField(rawDepth, 'Folder max depth')
      else delete cfg.maxDepth
    }

    if (Object.keys(cfg).length > 0) {
      out[id] = cfg
    }
  }

  return out
}

export function buildSettingsPatch(draft: SettingsDraft): Partial<SettingsState> {
  const dailyRecapTime = draft.dailyRecapTime.trim() || M2_DEFAULTS.dailyRecapTime
  if (!DAILY_RECAP_TIME_RE.test(dailyRecapTime)) {
    throw new Error('Daily recap time must match HH:MM (24h)')
  }

  const watchedRoots = splitLinesTrimmed(draft.proactiveWatchedRootsText)
  const ignorePatterns = splitLinesTrimmed(draft.proactiveIgnorePatternsText)

  const enginePaths: Record<string, string> = {}
  for (const [id, rawPath] of Object.entries(draft.enginePaths)) {
    const trimmed = rawPath.trim()
    if (trimmed) enginePaths[id] = trimmed
  }

  const globalEventRoutes: Record<string, string[]> = {}
  for (const [ev, ids] of Object.entries(draft.globalEventRoutes)) {
    if (ids.length > 0) globalEventRoutes[ev] = [...ids]
  }

  return {
    language: draft.language,
    allowlistRoots: [...draft.allowlistRoots],
    compactThresholdRatio: parseRatioField(draft.compactThresholdRatio, 'Auto-compact threshold'),
    rotateAfterCompactRatio: parseRatioField(
      draft.rotateAfterCompactRatio,
      'Post-compact rotate threshold',
    ),
    maxCompactionsPerSegment: parsePositiveIntField(
      draft.maxCompactionsPerSegment,
      'Max compactions per segment',
    ),
    minTurnsForDailyRotate: parsePositiveIntField(
      draft.minTurnsForDailyRotate,
      'Minimum turns for daily rotate',
    ),
    quietHours: {
      start: draft.quietStart.trim() || DEFAULTS.quietHours.start,
      end: draft.quietEnd.trim() || DEFAULTS.quietHours.end,
    },
    timezone: draft.timezone.trim() || 'UTC',
    retentionDays: {
      activity: parsePositiveIntField(draft.activityDays, 'Activity pool retention days'),
      taskSessions: parsePositiveIntField(draft.taskSessionDays, 'Task sessions retention days'),
      segments: parsePositiveIntField(draft.segmentDays, 'Archived segments retention days'),
      rejectCooldown: parsePositiveIntField(draft.rejectCooldownDays, 'Reject cooldown days'),
    },
    stewardFallbackEnabled: draft.stewardFallbackEnabled,
    enabledSources: { ...draft.enabledSources },
    sourceConfigs: buildSourceConfigsPatch(draft),
    redactionPatterns: splitLinesTrimmed(draft.redactionPatternsText),
    dailyRecapTime,
    proactive: {
      enabled: draft.proactiveEnabled,
      greetOnFirstEnable: draft.proactiveGreetOnFirstEnable,
      intervalMinutes: parsePositiveIntField(
        draft.proactiveIntervalMinutes,
        'Proactive inspection interval',
      ),
      cooldownMinutes: parseNonNegativeIntField(
        draft.proactiveCooldownMinutes,
        'Proactive cooldown',
      ),
      wakeOnAgentIdle: draft.proactiveWakeOnAgentIdle,
      agentIdleDebounceSec: parseNonNegativeIntField(
        draft.proactiveAgentIdleDebounceSec,
        'Agent idle debounce',
      ),
      wakeOnFileBurst: draft.proactiveWakeOnFileBurst,
      fileBurstThreshold: parsePositiveIntField(
        draft.proactiveFileBurstThreshold,
        'File burst threshold',
      ),
      fileBurstWindowSec: parsePositiveIntField(
        draft.proactiveFileBurstWindowSec,
        'File burst window',
      ),
      fileBurstDebounceSec: parseNonNegativeIntField(
        draft.proactiveFileBurstDebounceSec,
        'File burst debounce',
      ),
      ...(watchedRoots.length > 0 || draft.hadProactiveWatchedRoots ? { watchedRoots } : {}),
      ignorePatterns,
    },
    enginePaths,
    globalEventRoutes,
    autonomousDailyTokenCap: parseNonNegativeIntField(
      draft.autonomousDailyTokenCap,
      'Autonomous daily token cap',
    ),
    watcherDailyTokenCap: parseNonNegativeIntField(
      draft.watcherDailyTokenCap,
      'Watcher daily token cap',
    ),
    autonomousMissingUsageRunCap: parseNonNegativeIntField(
      draft.autonomousMissingUsageRunCap,
      'Missing-usage run cap',
    ),
  }
}

export function serializeSettingsSnapshot(settings: SettingsState | undefined): string | null {
  return settings ? JSON.stringify(settings) : null
}

export function shouldSyncSettingsDraft(opts: {
  dirty: boolean
  nextSettings: SettingsState | undefined
  lastSyncedSerialized: string | null
}): boolean {
  if (opts.dirty || !opts.nextSettings) return false
  return serializeSettingsSnapshot(opts.nextSettings) !== opts.lastSyncedSerialized
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError')
}

function defaultSourceLabel(id: string): string {
  switch (id) {
    case 'dsh':
      return 'DSH'
    case 'agy':
      return 'Antigravity'
    case 'codex':
      return 'Codex'
    case 'github':
      return 'GitHub'
    case 'folder':
      return 'Local Folder'
    default:
      return id
  }
}

function defaultEngineLabel(id: string): string {
  switch (id) {
    case 'dsh':
      return 'DSH'
    case 'codex':
      return 'Codex CLI'
    case 'agy':
      return 'Antigravity'
    default:
      return id
  }
}

function routeEventLabel(eventKind: SinkEventKind, t: TranslateFn): string {
  switch (eventKind) {
    case 'watcher.output':
      return t('settings.sinkEventWatcherOutput')
    case 'recap.written':
      return t('settings.sinkEventRecapWritten')
    case 'task.completed':
      return t('settings.sinkEventTaskCompleted')
    case 'task.failed':
      return t('settings.sinkEventTaskFailed')
    case 'attention.opened':
      return t('settings.sinkEventAttentionOpened')
    default:
      return eventKind
  }
}

function renderSwitchRow(opts: {
  label: string
  checked: boolean
  disabled: boolean
  onToggle: () => void
}): React.ReactElement {
  return h(
    'div',
    { className: 'dfy-row-between' },
    h('span', null, opts.label),
    h(
      'button',
      {
        type: 'button',
        role: 'switch',
        'aria-label': opts.label,
        'aria-checked': opts.checked,
        className: 'dfy-switch',
        disabled: opts.disabled,
        onClick: opts.onToggle,
      },
      h('span', { className: 'dfy-switch-thumb' }),
    ),
  )
}

function renderInputField(opts: {
  label: string
  type: 'text' | 'number' | 'time' | 'url' | 'password'
  value: string
  disabled: boolean
  onChange: (value: string) => void
  placeholder?: string
  hint?: string
  min?: string
  max?: string
  step?: string
  autoComplete?: string
  testId?: string
  onEnter?: () => void
}): React.ReactElement {
  return h(
    'label',
    { className: 'dfy-field' },
    h('span', { className: 'dfy-label' }, opts.label),
    h('input', {
      type: opts.type,
      className: 'dfy-input',
      value: opts.value,
      disabled: opts.disabled,
      ...(opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {}),
      ...(opts.min !== undefined ? { min: opts.min } : {}),
      ...(opts.max !== undefined ? { max: opts.max } : {}),
      ...(opts.step !== undefined ? { step: opts.step } : {}),
      ...(opts.autoComplete !== undefined ? { autoComplete: opts.autoComplete } : {}),
      ...(opts.testId !== undefined ? { 'data-testid': opts.testId } : {}),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => opts.onChange(e.target.value),
      ...(opts.onEnter
        ? {
            onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                opts.onEnter!()
              }
            },
          }
        : {}),
    }),
    opts.hint ? h('span', { className: 'dfy-muted' }, opts.hint) : null,
  )
}

function renderTextareaField(opts: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
  placeholder?: string
  hint?: string
}): React.ReactElement {
  return h(
    'label',
    { className: 'dfy-field' },
    h('span', { className: 'dfy-label' }, opts.label),
    h('textarea', {
      className: 'dfy-textarea',
      value: opts.value,
      disabled: opts.disabled,
      ...(opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {}),
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => opts.onChange(e.target.value),
    }),
    opts.hint ? h('span', { className: 'dfy-muted' }, opts.hint) : null,
  )
}

function renderBudgetMeter(opts: {
  label: string
  used: number
  cap: number
  unlimitedLabel: string
  softWarned?: boolean
  tripped?: boolean
}): React.ReactElement {
  const pct = opts.cap > 0 ? Math.min(100, Math.round((opts.used / opts.cap) * 100)) : 0
  const barClass =
    opts.tripped || pct >= 100
      ? 'dfy-progress-bar dfy-progress-bar--meter dfy-progress-bar--danger'
      : opts.softWarned || pct >= 80
        ? 'dfy-progress-bar dfy-progress-bar--meter dfy-progress-bar--warn'
        : 'dfy-progress-bar dfy-progress-bar--meter'

  return h(
    'div',
    { className: 'dfy-field' },
    h(
      'div',
      { className: 'dfy-row-between' },
      h('span', { className: 'dfy-label' }, opts.label),
      h(
        'span',
        { className: 'dfy-muted' },
        opts.cap > 0
          ? `${opts.used.toLocaleString()} / ${opts.cap.toLocaleString()}`
          : `${opts.used.toLocaleString()} / ${opts.unlimitedLabel}`,
      ),
    ),
    h(
      'div',
      {
        className: 'dfy-progress dfy-progress--meter',
        role: 'progressbar',
        'aria-label': opts.label,
        'aria-valuenow': opts.used,
        'aria-valuemin': 0,
        ...(opts.cap > 0 ? { 'aria-valuemax': opts.cap } : {}),
      },
      h('div', { className: barClass, style: { width: `${pct}%` } }),
    ),
  )
}

export function createSettingsSection(store: DafeiyuClientStore): React.FC {
  return function SettingsSection(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [draft, setDraft] = React.useState<SettingsDraft>(() =>
      createSettingsDraft(snap.bootstrap?.settings),
    )
    const [dirty, setDirty] = React.useState(false)
    const [newRoot, setNewRoot] = React.useState('')
    const [saving, setSaving] = React.useState(false)
    const [takingOver, setTakingOver] = React.useState(false)
    const [savedNotice, setSavedNotice] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)

    const [sourcesStatus, setSourcesStatus] = React.useState<SourceStatusView[]>([])
    const [enginesStatus, setEnginesStatus] = React.useState<EngineStatusView[]>([])
    const [sinkConnections, setSinkConnections] = React.useState<SinkConnectionView[]>([])
    const [budgetStatus, setBudgetStatus] = React.useState<BudgetStatusResponse | null>(null)

    const [scanningSources, setScanningSources] = React.useState(false)
    const [scanNotice, setScanNotice] = React.useState<string | null>(null)
    const [probingEngines, setProbingEngines] = React.useState(false)
    const [refreshingBudget, setRefreshingBudget] = React.useState(false)

    // Write-only SinkConnection editor state (never caches or echoes secrets)
    const [editingConnId, setEditingConnId] = React.useState<string | null>(null)
    const [editingConnCredConfigured, setEditingConnCredConfigured] = React.useState(false)
    const [sinkType, setSinkType] = React.useState<'markdown-export' | 'webhook'>('markdown-export')
    const [sinkLabel, setSinkLabel] = React.useState('')
    const [sinkEnabled, setSinkEnabled] = React.useState(true)
    const [sinkTargetDir, setSinkTargetDir] = React.useState('')
    const [sinkWebhookUrl, setSinkWebhookUrl] = React.useState('')
    const [sinkWebhookHeader, setSinkWebhookHeader] = React.useState('Authorization')
    const [sinkSecret, setSinkSecret] = React.useState('')
    const [clearSinkSecret, setClearSinkSecret] = React.useState(false)
    const [sinkBusy, setSinkBusy] = React.useState(false)
    const [sinkError, setSinkError] = React.useState<string | null>(null)

    const lastSyncedSerializedRef = React.useRef<string | null>(
      serializeSettingsSnapshot(snap.bootstrap?.settings),
    )
    const mountedRef = React.useRef(true)

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [])

    React.useEffect(() => {
      if (!snap.bootstrap && !snap.loading) {
        const ac = new AbortController()
        void store.refresh(ac.signal)
        return () => ac.abort()
      }
      return undefined
    }, [snap.bootstrap, snap.loading])

    React.useEffect(() => {
      const ac = new AbortController()
      Promise.all([
        api.listSources(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return null
        }),
        api.listEngines(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return null
        }),
        api.listSinkConnections(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return null
        }),
        api.getBudget(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return null
        }),
      ])
        .then(([srcRes, engRes, connRes, budRes]) => {
          if (ac.signal.aborted || !mountedRef.current) return
          if (Array.isArray(srcRes?.sources)) setSourcesStatus(srcRes.sources)
          if (Array.isArray(engRes?.engines)) setEnginesStatus(engRes.engines)
          if (Array.isArray(connRes?.connections)) setSinkConnections(connRes.connections)
          if (budRes?.today && budRes?.caps) setBudgetStatus(budRes)
        })
        .catch(() => {
          // Aborted or unavailable during initial load
        })

      return () => ac.abort()
    }, [api])

    React.useEffect(() => {
      const nextSettings = snap.bootstrap?.settings
      if (
        shouldSyncSettingsDraft({
          dirty,
          nextSettings,
          lastSyncedSerialized: lastSyncedSerializedRef.current,
        })
      ) {
        lastSyncedSerializedRef.current = serializeSettingsSnapshot(nextSettings)
        setDraft(createSettingsDraft(nextSettings))
      }
    }, [snap.bootstrap?.settings, dirty])

    const lease = snap.bootstrap?.lease
    const isOwner = lease?.isOwner ?? false
    const disabled = !isOwner || saving

    function updateDraft(updater: (prev: SettingsDraft) => SettingsDraft): void {
      setDirty(true)
      setSavedNotice(false)
      setDraft(updater)
    }

    function handleAddRoot(): void {
      const trimmed = newRoot.trim()
      if (!trimmed) return
      updateDraft((prev) => ({
        ...prev,
        allowlistRoots: prev.allowlistRoots.includes(trimmed)
          ? prev.allowlistRoots
          : [...prev.allowlistRoots, trimmed],
      }))
      setNewRoot('')
    }

    function handleRemoveRoot(root: string): void {
      updateDraft((prev) => ({
        ...prev,
        allowlistRoots: prev.allowlistRoots.filter((item) => item !== root),
      }))
    }

    async function refreshSourcesMeta(): Promise<void> {
      try {
        const res = await api.listSources()
        if (mountedRef.current && Array.isArray(res?.sources)) {
          setSourcesStatus(res.sources)
        }
      } catch {
        // Non-fatal metadata refresh failure
      }
    }

    async function handleScanSourcesNow(): Promise<void> {
      if (!isOwner || scanningSources) return
      setScanningSources(true)
      setError(null)
      setScanNotice(null)
      try {
        const res = await api.scanSources()
        if (mountedRef.current) {
          setScanNotice(t('settings.sourcesScanSummary', { count: res?.count ?? 0 }))
        }
        await refreshSourcesMeta()
      } catch (err) {
        if (mountedRef.current) setError(formatApiError(err))
      } finally {
        if (mountedRef.current) setScanningSources(false)
      }
    }

    async function handleReprobeEngines(): Promise<void> {
      if (probingEngines) return
      setProbingEngines(true)
      try {
        const res = await api.listEngines()
        if (mountedRef.current && Array.isArray(res?.engines)) {
          setEnginesStatus(res.engines)
        }
      } catch (err) {
        if (mountedRef.current) setError(formatApiError(err))
      } finally {
        if (mountedRef.current) setProbingEngines(false)
      }
    }

    async function handleRefreshBudget(): Promise<void> {
      if (refreshingBudget) return
      setRefreshingBudget(true)
      try {
        const res = await api.getBudget()
        if (mountedRef.current && res?.today && res?.caps) {
          setBudgetStatus(res)
        }
      } catch (err) {
        if (mountedRef.current) setError(formatApiError(err))
      } finally {
        if (mountedRef.current) setRefreshingBudget(false)
      }
    }

    function resetSinkEditor(): void {
      setEditingConnId(null)
      setEditingConnCredConfigured(false)
      setSinkType('markdown-export')
      setSinkLabel('')
      setSinkEnabled(true)
      setSinkTargetDir('')
      setSinkWebhookUrl('')
      setSinkWebhookHeader('Authorization')
      setSinkSecret('')
      setClearSinkSecret(false)
    }

    function beginEditConnection(conn: SinkConnectionView): void {
      setSinkError(null)
      setEditingConnId(conn.id)
      setEditingConnCredConfigured(conn.credentialConfigured)
      setSinkType(conn.sinkId === 'webhook' ? 'webhook' : 'markdown-export')
      setSinkLabel(conn.label)
      setSinkEnabled(conn.enabled !== false)
      setSinkTargetDir(typeof conn.config?.targetDir === 'string' ? conn.config.targetDir : '')
      setSinkWebhookUrl(typeof conn.config?.url === 'string' ? conn.config.url : '')
      setSinkWebhookHeader(
        typeof conn.config?.headerName === 'string' ? conn.config.headerName : 'Authorization',
      )
      setSinkSecret('')
      setClearSinkSecret(false)
    }

    async function refreshSinkConnectionsList(): Promise<void> {
      const res = await api.listSinkConnections()
      if (mountedRef.current && Array.isArray(res?.connections)) {
        setSinkConnections(res.connections)
      }
    }

    async function handleSaveSinkConnection(): Promise<void> {
      if (!isOwner || sinkBusy) return
      const label = sinkLabel.trim()
      if (!label) return
      setSinkBusy(true)
      setSinkError(null)
      try {
        const config: Record<string, unknown> =
          sinkType === 'markdown-export'
            ? { targetDir: sinkTargetDir.trim() }
            : {
                url: sinkWebhookUrl.trim(),
                ...(sinkWebhookHeader.trim() ? { headerName: sinkWebhookHeader.trim() } : {}),
              }

        if (editingConnId) {
          await api.updateSinkConnection(editingConnId, {
            label,
            config,
            enabled: sinkEnabled,
            ...(sinkType === 'webhook'
              ? clearSinkSecret
                ? { secret: null }
                : sinkSecret.length > 0
                  ? { secret: sinkSecret }
                  : {}
              : {}),
          })
        } else {
          await api.createSinkConnection({
            sinkId: sinkType,
            label,
            config,
            enabled: sinkEnabled,
            ...(sinkType === 'webhook' && sinkSecret.length > 0 ? { secret: sinkSecret } : {}),
          })
        }

        if (mountedRef.current) resetSinkEditor()
        await refreshSinkConnectionsList()
      } catch (err) {
        if (mountedRef.current) {
          if (
            err instanceof DafeiyuApiError &&
            (err.status === 503 || err.code === 'credentials_unavailable')
          ) {
            setSinkError(t('settings.sinkCredentialsUnavailable'))
          } else {
            setSinkError(formatApiError(err))
          }
        }
      } finally {
        if (mountedRef.current) setSinkBusy(false)
      }
    }

    async function handleToggleSinkConnection(conn: SinkConnectionView): Promise<void> {
      if (!isOwner || sinkBusy) return
      setSinkBusy(true)
      setSinkError(null)
      try {
        await api.updateSinkConnection(conn.id, { enabled: conn.enabled === false })
        await refreshSinkConnectionsList()
      } catch (err) {
        if (mountedRef.current) setSinkError(formatApiError(err))
      } finally {
        if (mountedRef.current) setSinkBusy(false)
      }
    }

    async function handleDeleteSinkConnection(connId: string): Promise<void> {
      if (!isOwner || sinkBusy) return
      setSinkBusy(true)
      setSinkError(null)
      try {
        await api.deleteSinkConnection(connId)
        if (mountedRef.current && editingConnId === connId) resetSinkEditor()
        await refreshSinkConnectionsList()
      } catch (err) {
        if (mountedRef.current) setSinkError(formatApiError(err))
      } finally {
        if (mountedRef.current) setSinkBusy(false)
      }
    }

    async function handleSave(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      if (!isOwner || saving) return
      setSaving(true)
      setError(null)
      setSavedNotice(false)
      try {
        const patch = buildSettingsPatch(draft)
        const res = await api.patchSettings(patch)
        if (res?.settings) {
          if (mountedRef.current) {
            lastSyncedSerializedRef.current = serializeSettingsSnapshot(res.settings)
            setDraft(createSettingsDraft(res.settings))
          }
          const latestSnap = store.getSnapshot()
          if (latestSnap.bootstrap) {
            store.applyBootstrap({
              ...latestSnap.bootstrap,
              settings: res.settings,
            })
          }
        }
        await store.refresh({ force: true })
        await Promise.all([refreshSourcesMeta(), handleRefreshBudget()])
        if (mountedRef.current) {
          setDirty(false)
          setSavedNotice(true)
        }
      } catch (err) {
        if (mountedRef.current) setError(formatApiError(err))
      } finally {
        if (mountedRef.current) setSaving(false)
      }
    }

    async function handleTakeOver(): Promise<void> {
      if (!lease || isOwner || takingOver) return
      setTakingOver(true)
      setError(null)
      setSavedNotice(false)
      try {
        await api.takeoverLease()
        await store.refresh({ force: true })
      } catch (err) {
        if (mountedRef.current) setError(formatApiError(err))
      } finally {
        if (mountedRef.current) setTakingOver(false)
      }
    }

    const leaseLabel = !lease
      ? t('settings.leaseUnknown')
      : lease.isOwner
        ? t('settings.leaseOwner', {
            pid: lease.current?.pid ?? '?',
            hostKind: lease.current?.hostKind ?? 'dsh',
          })
        : lease.current
          ? t('settings.leasePassive', { pid: lease.current.pid })
          : t('settings.leaseUnknown')

    const sourceRows = (() => {
      const byId = new Map(sourcesStatus.map((s) => [s.id, s]))
      return Array.from(new Set([...BUILTIN_SOURCE_IDS, ...byId.keys()])).map((id) => ({
        id,
        label: byId.get(id)?.label ?? defaultSourceLabel(id),
        status: byId.get(id),
      }))
    })()

    const engineRows = (() => {
      const byId = new Map(enginesStatus.map((e) => [e.id, e]))
      return Array.from(new Set([...BUILTIN_ENGINE_IDS, ...byId.keys()])).map((id) => ({
        id,
        label: byId.get(id)?.label ?? defaultEngineLabel(id),
        status: byId.get(id),
      }))
    })()

    return h(
      'form',
      { className: 'dfy-settings', onSubmit: handleSave },
      h(
        'div',
        null,
        h('h2', { className: 'dfy-title' }, t('settings.title')),
        h('p', { className: 'dfy-subtitle' }, t('settings.subtitle')),
      ),

      !isOwner && snap.bootstrap
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'status' },
            h('span', null, t('settings.passiveWarning')),
          )
        : null,

      saving || takingOver || snap.loading
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,

      error
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${error}`,
          )
        : null,

      savedNotice
        ? h('div', { className: 'dfy-banner dfy-banner-success', role: 'status' }, t('settings.saved'))
        : null,

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.leaseTitle')),
        h(
          'div',
          { className: 'dfy-row-between' },
          h('span', null, leaseLabel),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: !lease || isOwner || takingOver,
              onClick: () => void handleTakeOver(),
            },
            t('settings.takeOver'),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.allowlistTitle')),
        h(
          'div',
          { className: 'dfy-row' },
          h('input', {
            type: 'text',
            className: 'dfy-input',
            style: { flex: 1 },
            value: newRoot,
            placeholder: t('settings.addPathPlaceholder'),
            disabled,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setNewRoot(e.target.value),
            onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleAddRoot()
              }
            },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: disabled || newRoot.trim().length === 0,
              onClick: handleAddRoot,
            },
            t('settings.addButton'),
          ),
        ),
        draft.allowlistRoots.length === 0
          ? h('p', { className: 'dfy-muted' }, t('settings.allowlistEmpty'))
          : h(
              'ul',
              { className: 'dfy-list' },
              ...draft.allowlistRoots.map((root) =>
                h(
                  'li',
                  { key: root, className: 'dfy-list-item' },
                  h('code', null, root),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled,
                      onClick: () => handleRemoveRoot(root),
                    },
                    t('settings.removeButton'),
                  ),
                ),
              ),
            ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.thresholdsTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          renderInputField({
            label: t('settings.compactThreshold'),
            type: 'number',
            step: '0.05',
            min: '0.1',
            max: '0.95',
            value: draft.compactThresholdRatio,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, compactThresholdRatio: v })),
          }),
          renderInputField({
            label: t('settings.rotateThreshold'),
            type: 'number',
            step: '0.05',
            min: '0.1',
            max: '0.95',
            value: draft.rotateAfterCompactRatio,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, rotateAfterCompactRatio: v })),
          }),
          renderInputField({
            label: t('settings.maxCompactions'),
            type: 'number',
            min: '1',
            value: draft.maxCompactionsPerSegment,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, maxCompactionsPerSegment: v })),
          }),
          renderInputField({
            label: t('settings.minTurnsDailyRotate'),
            type: 'number',
            min: '1',
            value: draft.minTurnsForDailyRotate,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, minTurnsForDailyRotate: v })),
          }),
        ),
        renderSwitchRow({
          label: t('settings.fallbackSwitchLabel'),
          checked: draft.stewardFallbackEnabled,
          disabled,
          onToggle: () =>
            updateDraft((p) => ({ ...p, stewardFallbackEnabled: !p.stewardFallbackEnabled })),
        }),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.quietHoursTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          renderInputField({
            label: t('settings.quietStart'),
            type: 'text',
            value: draft.quietStart,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, quietStart: v })),
          }),
          renderInputField({
            label: t('settings.quietEnd'),
            type: 'text',
            value: draft.quietEnd,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, quietEnd: v })),
          }),
          renderInputField({
            label: t('settings.timezone'),
            type: 'text',
            value: draft.timezone,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, timezone: v })),
          }),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.languageLabel')),
            h(
              'select',
              {
                className: 'dfy-select',
                value: draft.language,
                disabled,
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                  updateDraft((p) => ({ ...p, language: e.target.value === 'en' ? 'en' : 'zh' })),
              },
              h('option', { value: 'zh' }, '中文'),
              h('option', { value: 'en' }, 'English'),
            ),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.retentionTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          renderInputField({
            label: t('settings.activityDays'),
            type: 'number',
            min: '1',
            value: draft.activityDays,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, activityDays: v })),
          }),
          renderInputField({
            label: t('settings.taskSessionDays'),
            type: 'number',
            min: '1',
            value: draft.taskSessionDays,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, taskSessionDays: v })),
          }),
          renderInputField({
            label: t('settings.segmentDays'),
            type: 'number',
            min: '1',
            value: draft.segmentDays,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, segmentDays: v })),
          }),
          renderInputField({
            label: t('settings.rejectCooldownDays'),
            type: 'number',
            min: '1',
            value: draft.rejectCooldownDays,
            disabled,
            onChange: (v) => updateDraft((p) => ({ ...p, rejectCooldownDays: v })),
          }),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.m2NoteTitle')),
        h('p', { className: 'dfy-muted' }, t('settings.m2NoteBody')),
      ),

      renderSourcesSection({
        t,
        draft,
        updateDraft,
        sourceRows,
        isOwner,
        disabled,
        scanningSources,
        scanNotice,
        onScanNow: () => void handleScanSourcesNow(),
        onRefreshSources: () => void refreshSourcesMeta(),
      }),

      renderProactiveSection({ t, draft, updateDraft, disabled }),

      renderEnginesSection({
        t,
        draft,
        updateDraft,
        engineRows,
        disabled,
        probingEngines,
        onReprobe: () => void handleReprobeEngines(),
      }),

      renderSinksSection({
        t,
        draft,
        updateDraft,
        isOwner,
        disabled,
        sinkConnections,
        sinkError,
        sinkBusy,
        editingConnId,
        editingConnCredConfigured,
        sinkType,
        setSinkType,
        sinkLabel,
        setSinkLabel,
        sinkEnabled,
        setSinkEnabled,
        sinkTargetDir,
        setSinkTargetDir,
        sinkWebhookUrl,
        setSinkWebhookUrl,
        sinkWebhookHeader,
        setSinkWebhookHeader,
        sinkSecret,
        setSinkSecret,
        clearSinkSecret,
        setClearSinkSecret,
        onSaveConnection: () => void handleSaveSinkConnection(),
        onResetEditor: resetSinkEditor,
        onBeginEdit: beginEditConnection,
        onToggleConnection: (conn) => void handleToggleSinkConnection(conn),
        onDeleteConnection: (id) => void handleDeleteSinkConnection(id),
      }),

      renderBudgetSection({
        t,
        draft,
        updateDraft,
        disabled,
        budgetStatus,
        refreshingBudget,
        onRefreshBudget: () => void handleRefreshBudget(),
      }),

      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          { type: 'submit', className: 'dfy-btn dfy-btn-primary', disabled },
          t('settings.save'),
        ),
      ),

      snap.companionState
        ? h(
            'details',
            { className: 'dfy-companion-details' },
            h('summary', null, t('companion.drawers.advancedTitle')),
            h(
              'div',
              { className: 'dfy-companion-details-body' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  'data-testid': 'dfy-settings-mode-toggle',
                  onClick: () => {
                    const nextMode =
                      snap.companionState?.mode === 'legacy_m2' ? 'companion' : 'legacy_m2'
                    void store.setCompanionMode(nextMode)
                  },
                },
                snap.companionState.mode === 'legacy_m2'
                  ? t('companion.drawers.switchToCompanion')
                  : t('companion.drawers.switchToLegacy'),
              ),
              h('p', { className: 'dfy-muted' }, t('companion.drawers.modeHint')),
            ),
          )
        : null,
    )
  }
}

function renderSourcesSection(p: {
  t: TranslateFn
  draft: SettingsDraft
  updateDraft: (fn: (prev: SettingsDraft) => SettingsDraft) => void
  sourceRows: Array<{ id: string; label: string; status?: SourceStatusView }>
  isOwner: boolean
  disabled: boolean
  scanningSources: boolean
  scanNotice: string | null
  onScanNow: () => void
  onRefreshSources: () => void
}): React.ReactElement {
  const { t, draft, updateDraft } = p
  return h(
    'section',
    { className: 'dfy-card' },
    h(
      'div',
      { className: 'dfy-row-between' },
      h('h3', { className: 'dfy-section-title' }, t('settings.sourcesTitle')),
      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            disabled: !p.isOwner || p.scanningSources,
            onClick: p.onScanNow,
          },
          p.scanningSources ? t('settings.sourcesScanning') : t('settings.sourcesScanNow'),
        ),
        h(
          'button',
          { type: 'button', className: 'dfy-btn dfy-btn-ghost dfy-btn-sm', onClick: p.onRefreshSources },
          t('settings.sourcesRefresh'),
        ),
      ),
    ),
    h('p', { className: 'dfy-muted' }, t('settings.sourcesHint')),
    p.scanNotice
      ? h('div', { className: 'dfy-banner dfy-banner-success', role: 'status' }, p.scanNotice)
      : null,
    h(
      'div',
      { className: 'dfy-list' },
      ...p.sourceRows.map(({ id, label, status }) => {
        const enabled = draft.enabledSources[id] === true
        const detect = status?.detect
        const cursor = status?.cursor

        return h(
          'div',
          { key: id, className: 'dfy-card' },
          h(
            'div',
            { className: 'dfy-row-between' },
            h(
              'div',
              { className: 'dfy-row' },
              h('strong', null, label),
              h('span', { className: 'dfy-tag' }, id),
              detect
                ? h(
                    'span',
                    { className: detect.available ? 'dfy-tag dfy-tag--success' : 'dfy-tag dfy-tag--warn' },
                    detect.available ? t('settings.sourceAvailable') : t('settings.sourceUnavailable'),
                  )
                : null,
              cursor
                ? h('span', { className: 'dfy-muted' }, t('settings.sourceLastCount', { count: cursor.lastItemCount }))
                : null,
            ),
            h(
              'button',
              {
                type: 'button',
                role: 'switch',
                'aria-label': `${label} (${id})`,
                'aria-checked': enabled,
                className: 'dfy-switch',
                disabled: p.disabled,
                onClick: () =>
                  updateDraft((prev) => ({
                    ...prev,
                    enabledSources: { ...prev.enabledSources, [id]: !enabled },
                  })),
              },
              h('span', { className: 'dfy-switch-thumb' }),
            ),
          ),
          detect?.path ? h('div', { className: 'dfy-muted' }, detect.path) : null,
          detect?.reason ? h('div', { className: 'dfy-muted' }, detect.reason) : null,
          detect?.setupHint ? h('div', { className: 'dfy-muted' }, detect.setupHint) : null,
          cursor?.lastError ? h('div', { className: 'dfy-banner dfy-banner-error' }, cursor.lastError) : null,
          id === 'agy'
            ? renderInputField({
                label: t('settings.sourceRootDir'),
                type: 'text',
                value: draft.agyRootDir,
                disabled: p.disabled,
                onChange: (v) => updateDraft((prev) => ({ ...prev, agyRootDir: v })),
              })
            : null,
          id === 'codex'
            ? renderInputField({
                label: t('settings.sourceRootDir'),
                type: 'text',
                value: draft.codexRootDir,
                disabled: p.disabled,
                onChange: (v) => updateDraft((prev) => ({ ...prev, codexRootDir: v })),
              })
            : null,
          id === 'github'
            ? h(
                'div',
                { className: 'dfy-list' },
                renderInputField({
                  label: t('settings.sourceGhPath'),
                  type: 'text',
                  value: draft.githubGhPath,
                  disabled: p.disabled,
                  onChange: (v) => updateDraft((prev) => ({ ...prev, githubGhPath: v })),
                }),
                h(
                  'div',
                  { className: 'dfy-grid-2' },
                  renderTextareaField({
                    label: t('settings.sourceAllowRepos'),
                    value: draft.githubAllowReposText,
                    disabled: p.disabled,
                    onChange: (v) => updateDraft((prev) => ({ ...prev, githubAllowReposText: v })),
                  }),
                  renderTextareaField({
                    label: t('settings.sourceDenyRepos'),
                    value: draft.githubDenyReposText,
                    disabled: p.disabled,
                    onChange: (v) => updateDraft((prev) => ({ ...prev, githubDenyReposText: v })),
                  }),
                ),
                h(
                  'label',
                  { className: 'dfy-checkbox-row' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.githubIncludeLocalUnpushed,
                    disabled: p.disabled,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      updateDraft((prev) => ({ ...prev, githubIncludeLocalUnpushed: e.target.checked })),
                  }),
                  h('span', null, t('settings.sourceIncludeLocalUnpushed')),
                ),
              )
            : null,
          id === 'folder'
            ? h(
                'div',
                { className: 'dfy-grid-2' },
                renderTextareaField({
                  label: t('settings.sourceFolderDirs'),
                  value: draft.folderDirsText,
                  disabled: p.disabled,
                  onChange: (v) => updateDraft((prev) => ({ ...prev, folderDirsText: v })),
                }),
                renderInputField({
                  label: t('settings.sourceFolderMaxDepth'),
                  type: 'number',
                  min: '0',
                  value: draft.folderMaxDepth,
                  disabled: p.disabled,
                  onChange: (v) => updateDraft((prev) => ({ ...prev, folderMaxDepth: v })),
                }),
              )
            : null,
          renderTextareaField({
            label: t('settings.sourceExcludeLabel'),
            value: draft.sourceExcludes[id] ?? '',
            disabled: p.disabled,
            onChange: (v) =>
              updateDraft((prev) => ({
                ...prev,
                sourceExcludes: { ...prev.sourceExcludes, [id]: v },
              })),
          }),
        )
      }),
    ),
    h(
      'div',
      { className: 'dfy-grid-2' },
      renderTextareaField({
        label: t('settings.redactionTitle'),
        value: draft.redactionPatternsText,
        placeholder: t('settings.redactionPlaceholder'),
        hint: t('settings.redactionHint'),
        disabled: p.disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, redactionPatternsText: v })),
      }),
      renderInputField({
        label: t('settings.dailyRecapTime'),
        type: 'time',
        value: draft.dailyRecapTime,
        disabled: p.disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, dailyRecapTime: v })),
      }),
    ),
  )
}

function renderProactiveSection(p: {
  t: TranslateFn
  draft: SettingsDraft
  updateDraft: (fn: (prev: SettingsDraft) => SettingsDraft) => void
  disabled: boolean
}): React.ReactElement {
  const { t, draft, updateDraft, disabled } = p
  return h(
    'section',
    { className: 'dfy-card' },
    h('h3', { className: 'dfy-section-title' }, t('settings.proactiveTitle')),
    renderSwitchRow({
      label: t('settings.proactiveEnabled'),
      checked: draft.proactiveEnabled,
      disabled,
      onToggle: () => updateDraft((prev) => ({ ...prev, proactiveEnabled: !prev.proactiveEnabled })),
    }),
    renderSwitchRow({
      label: t('settings.proactiveGreetOnFirstEnable'),
      checked: draft.proactiveGreetOnFirstEnable,
      disabled,
      onToggle: () =>
        updateDraft((prev) => ({
          ...prev,
          proactiveGreetOnFirstEnable: !prev.proactiveGreetOnFirstEnable,
        })),
    }),
    renderSwitchRow({
      label: t('settings.proactiveWakeOnIdle'),
      checked: draft.proactiveWakeOnAgentIdle,
      disabled,
      onToggle: () =>
        updateDraft((prev) => ({ ...prev, proactiveWakeOnAgentIdle: !prev.proactiveWakeOnAgentIdle })),
    }),
    renderSwitchRow({
      label: t('settings.proactiveWakeOnBurst'),
      checked: draft.proactiveWakeOnFileBurst,
      disabled,
      onToggle: () =>
        updateDraft((prev) => ({ ...prev, proactiveWakeOnFileBurst: !prev.proactiveWakeOnFileBurst })),
    }),
    h(
      'div',
      { className: 'dfy-grid-2' },
      renderInputField({
        label: t('settings.proactiveInterval'),
        type: 'number',
        min: '1',
        value: draft.proactiveIntervalMinutes,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveIntervalMinutes: v })),
      }),
      renderInputField({
        label: t('settings.proactiveCooldown'),
        type: 'number',
        min: '0',
        value: draft.proactiveCooldownMinutes,
        hint: t('settings.proactiveCooldownHint'),
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveCooldownMinutes: v })),
      }),
      renderInputField({
        label: t('settings.proactiveIdleDebounce'),
        type: 'number',
        min: '0',
        value: draft.proactiveAgentIdleDebounceSec,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveAgentIdleDebounceSec: v })),
      }),
      renderInputField({
        label: t('settings.proactiveBurstThreshold'),
        type: 'number',
        min: '1',
        value: draft.proactiveFileBurstThreshold,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveFileBurstThreshold: v })),
      }),
      renderInputField({
        label: t('settings.proactiveBurstWindow'),
        type: 'number',
        min: '1',
        value: draft.proactiveFileBurstWindowSec,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveFileBurstWindowSec: v })),
      }),
      renderInputField({
        label: t('settings.proactiveBurstDebounce'),
        type: 'number',
        min: '0',
        value: draft.proactiveFileBurstDebounceSec,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveFileBurstDebounceSec: v })),
      }),
      renderTextareaField({
        label: t('settings.proactiveWatchedRoots'),
        value: draft.proactiveWatchedRootsText,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveWatchedRootsText: v })),
      }),
      renderTextareaField({
        label: t('settings.proactiveIgnorePatterns'),
        value: draft.proactiveIgnorePatternsText,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, proactiveIgnorePatternsText: v })),
      }),
    ),
  )
}

function renderEnginesSection(p: {
  t: TranslateFn
  draft: SettingsDraft
  updateDraft: (fn: (prev: SettingsDraft) => SettingsDraft) => void
  engineRows: Array<{ id: string; label: string; status?: EngineStatusView }>
  disabled: boolean
  probingEngines: boolean
  onReprobe: () => void
}): React.ReactElement {
  const { t, draft, updateDraft } = p
  return h(
    'section',
    { className: 'dfy-card' },
    h(
      'div',
      { className: 'dfy-row-between' },
      h('h3', { className: 'dfy-section-title' }, t('settings.enginesTitle')),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          disabled: p.probingEngines,
          onClick: p.onReprobe,
        },
        t('settings.enginesReprobe'),
      ),
    ),
    h(
      'div',
      { className: 'dfy-list' },
      ...p.engineRows.map(({ id, label, status }) =>
        h(
          'div',
          { key: id, className: 'dfy-card' },
          h(
            'div',
            { className: 'dfy-row' },
            h('strong', null, label),
            h('span', { className: 'dfy-tag' }, id),
            id === 'codex' || id === 'agy'
              ? h('span', { className: 'dfy-tag dfy-tag--sandbox' }, t('settings.enginesExternalSandbox'))
              : null,
            status
              ? h(
                  'span',
                  { className: status.available ? 'dfy-tag dfy-tag--success' : 'dfy-tag dfy-tag--warn' },
                  status.available ? t('settings.engineAvailable') : t('settings.engineUnavailable'),
                )
              : null,
            status?.version
              ? h('span', { className: 'dfy-muted' }, t('settings.engineVersion', { version: status.version }))
              : null,
          ),
          status?.reason ? h('div', { className: 'dfy-muted' }, status.reason) : null,
          status?.setupHint ? h('div', { className: 'dfy-muted' }, status.setupHint) : null,
          id !== 'dsh'
            ? renderInputField({
                label: t('settings.sourcePathLabel'),
                type: 'text',
                value: draft.enginePaths[id] ?? '',
                placeholder: t('settings.enginePathPlaceholder'),
                disabled: p.disabled,
                onChange: (v) =>
                  updateDraft((prev) => ({
                    ...prev,
                    enginePaths: { ...prev.enginePaths, [id]: v },
                  })),
              })
            : null,
        ),
      ),
    ),
  )
}

function renderSinksSection(p: {
  t: TranslateFn
  draft: SettingsDraft
  updateDraft: (fn: (prev: SettingsDraft) => SettingsDraft) => void
  isOwner: boolean
  disabled: boolean
  sinkConnections: SinkConnectionView[]
  sinkError: string | null
  sinkBusy: boolean
  editingConnId: string | null
  editingConnCredConfigured: boolean
  sinkType: 'markdown-export' | 'webhook'
  setSinkType: (v: 'markdown-export' | 'webhook') => void
  sinkLabel: string
  setSinkLabel: (v: string) => void
  sinkEnabled: boolean
  setSinkEnabled: (v: boolean) => void
  sinkTargetDir: string
  setSinkTargetDir: (v: string) => void
  sinkWebhookUrl: string
  setSinkWebhookUrl: (v: string) => void
  sinkWebhookHeader: string
  setSinkWebhookHeader: (v: string) => void
  sinkSecret: string
  setSinkSecret: (v: string) => void
  clearSinkSecret: boolean
  setClearSinkSecret: (v: boolean) => void
  onSaveConnection: () => void
  onResetEditor: () => void
  onBeginEdit: (conn: SinkConnectionView) => void
  onToggleConnection: (conn: SinkConnectionView) => void
  onDeleteConnection: (id: string) => void
}): React.ReactElement {
  const { t, draft, updateDraft } = p
  const connDisabled = !p.isOwner || p.sinkBusy

  return h(
    'section',
    { className: 'dfy-card' },
    h('h3', { className: 'dfy-section-title' }, t('settings.sinksTitle')),

    p.sinkError
      ? h(
          'div',
          { className: 'dfy-banner dfy-banner-error', role: 'alert' },
          `${t('common.errorPrefix')}${p.sinkError}`,
        )
      : null,

    p.sinkConnections.length === 0
      ? h('p', { className: 'dfy-muted' }, t('settings.sinksEmpty'))
      : h(
          'div',
          { className: 'dfy-list' },
          ...p.sinkConnections.map((conn) => {
            const summary =
              conn.sinkId === 'markdown-export'
                ? String(conn.config?.targetDir ?? '')
                : String(conn.config?.url ?? '')
            return h(
              'div',
              { key: conn.id, className: 'dfy-route-row' },
              h(
                'div',
                { className: 'dfy-row' },
                h('strong', null, conn.label),
                h('span', { className: 'dfy-tag' }, conn.sinkId),
                conn.sinkId === 'webhook'
                  ? h(
                      'span',
                      { className: conn.credentialConfigured ? 'dfy-tag dfy-tag--success' : 'dfy-tag' },
                      conn.credentialConfigured
                        ? t('settings.sinkSecretConfigured')
                        : t('settings.sinkSecretNotConfigured'),
                    )
                  : null,
                summary ? h('code', { className: 'dfy-muted' }, summary) : null,
              ),
              h(
                'div',
                { className: 'dfy-row' },
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'switch',
                    'aria-label': `${conn.label} ${t('settings.sinkEnabled')}`,
                    'aria-checked': conn.enabled !== false,
                    className: 'dfy-switch',
                    disabled: connDisabled,
                    onClick: () => p.onToggleConnection(conn),
                  },
                  h('span', { className: 'dfy-switch-thumb' }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    'data-sink-edit': conn.id,
                    disabled: connDisabled,
                    onClick: () => p.onBeginEdit(conn),
                  },
                  t('settings.sinkEditButton'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                    disabled: connDisabled,
                    onClick: () => p.onDeleteConnection(conn.id),
                  },
                  t('settings.sinkDeleteButton'),
                ),
              ),
            )
          }),
        ),

    h(
      'div',
      { className: 'dfy-card' },
      h(
        'div',
        { className: 'dfy-row-between' },
        h(
          'h4',
          { className: 'dfy-section-title' },
          p.editingConnId ? t('settings.sinkEditTitle') : t('settings.sinkNewTitle'),
        ),
        p.editingConnId
          ? h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                disabled: p.sinkBusy,
                onClick: p.onResetEditor,
              },
              t('common.cancel'),
            )
          : null,
      ),
      h(
        'div',
        { className: 'dfy-grid-2' },
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('settings.sinkTypeLabel')),
          h(
            'select',
            {
              className: 'dfy-select',
              'data-testid': 'dfy-sink-type',
              value: p.sinkType,
              disabled: connDisabled || Boolean(p.editingConnId),
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                p.setSinkType(e.target.value === 'webhook' ? 'webhook' : 'markdown-export'),
            },
            h('option', { value: 'markdown-export' }, 'markdown-export'),
            h('option', { value: 'webhook' }, 'webhook'),
          ),
        ),
        renderInputField({
          label: t('settings.sinkLabelField'),
          type: 'text',
          value: p.sinkLabel,
          disabled: connDisabled,
          testId: 'dfy-sink-label',
          onChange: p.setSinkLabel,
          onEnter: p.onSaveConnection,
        }),
      ),
      p.sinkType === 'markdown-export'
        ? renderInputField({
            label: t('settings.sinkExportDir'),
            type: 'text',
            value: p.sinkTargetDir,
            hint: t('settings.sinkExportDirHint'),
            disabled: connDisabled,
            testId: 'dfy-sink-target-dir',
            onChange: p.setSinkTargetDir,
            onEnter: p.onSaveConnection,
          })
        : h(
            'div',
            { className: 'dfy-grid-2' },
            renderInputField({
              label: t('settings.sinkWebhookUrl'),
              type: 'url',
              value: p.sinkWebhookUrl,
              disabled: connDisabled,
              testId: 'dfy-sink-url',
              onChange: p.setSinkWebhookUrl,
              onEnter: p.onSaveConnection,
            }),
            renderInputField({
              label: t('settings.sinkWebhookHeader'),
              type: 'text',
              value: p.sinkWebhookHeader,
              disabled: connDisabled,
              testId: 'dfy-sink-header',
              onChange: p.setSinkWebhookHeader,
              onEnter: p.onSaveConnection,
            }),
            renderInputField({
              label: t('settings.sinkSecretField'),
              type: 'password',
              autoComplete: 'new-password',
              value: p.sinkSecret,
              placeholder: p.editingConnId ? t('settings.sinkSecretKeepPlaceholder') : '',
              disabled: connDisabled,
              onChange: p.setSinkSecret,
              onEnter: p.onSaveConnection,
            }),
            p.editingConnId && p.editingConnCredConfigured
              ? h(
                  'label',
                  { className: 'dfy-checkbox-row' },
                  h('input', {
                    type: 'checkbox',
                    'data-testid': 'dfy-sink-clear-secret',
                    checked: p.clearSinkSecret,
                    disabled: connDisabled,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      p.setClearSinkSecret(e.target.checked),
                  }),
                  h('span', null, t('settings.sinkSecretClear')),
                )
              : null,
          ),
      h(
        'div',
        { className: 'dfy-row-between' },
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            checked: p.sinkEnabled,
            disabled: connDisabled,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              p.setSinkEnabled(e.target.checked),
          }),
          h('span', null, t('settings.sinkEnabled')),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            disabled: connDisabled || p.sinkLabel.trim().length === 0,
            onClick: p.onSaveConnection,
          },
          p.editingConnId ? t('settings.sinkSaveButton') : t('settings.sinkAddButton'),
        ),
      ),
    ),

    h('h4', { className: 'dfy-section-title' }, t('settings.globalRoutesTitle')),
    p.sinkConnections.length === 0
      ? h('p', { className: 'dfy-muted' }, t('settings.sinksEmpty'))
      : h(
          'div',
          { className: 'dfy-route-matrix' },
          ...GLOBAL_ROUTE_EVENTS.map((ev) => {
            const selectedIds = draft.globalEventRoutes[ev] ?? []
            return h(
              'div',
              { key: ev, className: 'dfy-route-row' },
              h('span', { className: 'dfy-label' }, routeEventLabel(ev, t)),
              h(
                'div',
                { className: 'dfy-row' },
                ...p.sinkConnections.map((conn) =>
                  h(
                    'label',
                    { key: `${ev}:${conn.id}`, className: 'dfy-checkbox-row' },
                    h('input', {
                      type: 'checkbox',
                      'data-route-key': `${ev}:${conn.id}`,
                      checked: selectedIds.includes(conn.id),
                      disabled: p.disabled,
                      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                        const checked = e.target.checked
                        updateDraft((prev) => {
                          const prevIds = prev.globalEventRoutes[ev] ?? []
                          const nextIds = checked
                            ? Array.from(new Set([...prevIds, conn.id]))
                            : prevIds.filter((id) => id !== conn.id)
                          return {
                            ...prev,
                            globalEventRoutes: {
                              ...prev.globalEventRoutes,
                              [ev]: nextIds,
                            },
                          }
                        })
                      },
                    }),
                    h('span', null, conn.label),
                  ),
                ),
              ),
            )
          }),
        ),
  )
}

function renderBudgetSection(p: {
  t: TranslateFn
  draft: SettingsDraft
  updateDraft: (fn: (prev: SettingsDraft) => SettingsDraft) => void
  disabled: boolean
  budgetStatus: BudgetStatusResponse | null
  refreshingBudget: boolean
  onRefreshBudget: () => void
}): React.ReactElement {
  const { t, draft, updateDraft, budgetStatus, disabled } = p
  const autoTokens = budgetStatus?.today?.autonomousTokens ?? 0
  const autoCap =
    budgetStatus?.caps?.autonomousDailyTokenCap ??
    (Number(draft.autonomousDailyTokenCap) || DEFAULTS.autonomousDailyTokenCap)
  const missingRuns = budgetStatus?.today?.autonomousMissingUsageRuns ?? 0
  const missingCap =
    budgetStatus?.caps?.autonomousMissingUsageRunCap ??
    (Number(draft.autonomousMissingUsageRunCap) || DEFAULTS.autonomousMissingUsageRunCap)
  const interactiveTokens = budgetStatus?.today?.interactiveTokens ?? 0

  return h(
    'section',
    { className: 'dfy-card' },
    h(
      'div',
      { className: 'dfy-row-between' },
      h('h3', { className: 'dfy-section-title' }, t('settings.budgetTitle')),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          disabled: p.refreshingBudget,
          onClick: p.onRefreshBudget,
        },
        t('settings.budgetRefresh'),
      ),
    ),
    budgetStatus?.today?.tripped
      ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'status' }, t('settings.budgetTripped'))
      : budgetStatus?.today?.softWarned
        ? h('div', { className: 'dfy-banner dfy-banner-passive', role: 'status' }, t('settings.budgetSoftWarned'))
        : null,
    renderBudgetMeter({
      label: t('settings.budgetAutonomous'),
      used: autoTokens,
      cap: autoCap,
      unlimitedLabel: t('settings.budgetUnlimited'),
      softWarned: budgetStatus?.today?.softWarned,
      tripped: budgetStatus?.today?.tripped,
    }),
    renderBudgetMeter({
      label: t('settings.budgetMissingRuns'),
      used: missingRuns,
      cap: missingCap,
      unlimitedLabel: t('settings.budgetUnlimited'),
    }),
    h(
      'div',
      { className: 'dfy-row-between' },
      h('span', { className: 'dfy-label' }, t('settings.budgetInteractive')),
      h('span', { className: 'dfy-muted' }, interactiveTokens.toLocaleString()),
    ),
    h(
      'div',
      { className: 'dfy-grid-2' },
      renderInputField({
        label: t('settings.autonomousDailyTokenCap'),
        type: 'number',
        min: '0',
        value: draft.autonomousDailyTokenCap,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, autonomousDailyTokenCap: v })),
      }),
      renderInputField({
        label: t('settings.watcherDailyTokenCap'),
        type: 'number',
        min: '0',
        value: draft.watcherDailyTokenCap,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, watcherDailyTokenCap: v })),
      }),
      renderInputField({
        label: t('settings.autonomousMissingUsageRunCap'),
        type: 'number',
        min: '0',
        value: draft.autonomousMissingUsageRunCap,
        disabled,
        onChange: (v) => updateDraft((prev) => ({ ...prev, autonomousMissingUsageRunCap: v })),
      }),
    ),
  )
}
