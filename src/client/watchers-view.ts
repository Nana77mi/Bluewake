import * as React from 'react'
import type {
  SinkEventKind,
  TemplateDefinition,
  WatcherInstance,
} from '../shared/schemas.js'
import {
  DafeiyuApiError,
  formatApiError,
  useDafeiyuStore,
  type BudgetStatusResponse,
  type DafeiyuClientStore,
  type SinkConnectionView,
  type TranslateFn,
  type WatcherRunView,
  type WatcherSummary,
} from './api.js'
import type { SegmentSlotProps } from './segment-bar.js'

const h = React.createElement

type WatcherMode = WatcherInstance['mode']
type WatcherTriggerKind = 'schedule' | 'agent_idle' | 'file_burst'
type WatcherNotifyPolicy = WatcherInstance['outputPolicy']['notifyOn']

const WATCHER_MODES: readonly WatcherMode[] = ['off', 'observe', 'auto']
const TRIGGER_KINDS: readonly WatcherTriggerKind[] = ['schedule', 'agent_idle', 'file_burst']
const WATCHER_BINDABLE_EVENTS: readonly SinkEventKind[] = [
  'watcher.output',
  'recap.written',
  'attention.opened',
]
const SEEDED_PROTECTED_IDS = new Set(['daily-recap', 'dot-companion'])

interface WatcherFormDraft {
  templateId: string
  name: string
  description: string
  mode: WatcherMode
  scheduleKind: WatcherInstance['schedule']['kind']
  scheduleExpression: string
  scheduleTimezone: string
  jitterPercent: string
  triggers: WatcherTriggerKind[]
  cooldownMinutes: string
  notifyOn: WatcherNotifyPolicy
  createCandidateCards: boolean
  writeDailyRecap: boolean
  prompt: string
  habits: string
  sinkBindings: Array<{ connectionId: string; events: SinkEventKind[] }>
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError')
}

function watcherStatusTagClass(status: WatcherInstance['lastStatus']): string {
  switch (status) {
    case 'ok':
      return 'dfy-tag dfy-tag--success'
    case 'observed':
      return 'dfy-tag dfy-tag--accent'
    case 'error':
    case 'budget_tripped':
      return 'dfy-tag dfy-tag--danger'
    default:
      return 'dfy-tag'
  }
}

function formatTriggerLabel(trigger: unknown, t: TranslateFn): string {
  if (typeof trigger === 'string') {
    return t(`watchers.triggers.${trigger}`)
  }
  if (trigger && typeof trigger === 'object' && 'kind' in trigger) {
    const kind = String((trigger as { kind?: unknown }).kind ?? '')
    if (kind === 'schedule' || kind === 'agent_idle' || kind === 'file_burst') {
      return t(`watchers.triggers.${kind}`)
    }
    return kind || 'manual'
  }
  return 'manual'
}

function createDraftFromTemplate(
  tpl: TemplateDefinition | undefined,
  defaultTimezone: string,
): WatcherFormDraft {
  return {
    templateId: tpl?.id ?? 'blank-watcher',
    name: tpl?.name ?? '',
    description: tpl?.description ?? '',
    mode: 'observe',
    scheduleKind: tpl?.defaultSchedule?.kind ?? 'interval',
    scheduleExpression: tpl?.defaultSchedule?.expression ?? '60m',
    scheduleTimezone: tpl?.defaultSchedule?.timezone || defaultTimezone || 'UTC',
    jitterPercent:
      tpl?.defaultSchedule?.jitterPercent !== undefined
        ? String(tpl.defaultSchedule.jitterPercent)
        : '10',
    triggers: [...(tpl?.defaultTriggers ?? ['schedule'])],
    cooldownMinutes:
      tpl?.defaultCooldownMinutes !== undefined ? String(tpl.defaultCooldownMinutes) : '20',
    notifyOn: tpl?.defaultOutputPolicy?.notifyOn ?? 'actionable',
    createCandidateCards: tpl?.defaultOutputPolicy?.createCandidateCards ?? false,
    writeDailyRecap: tpl?.defaultOutputPolicy?.writeDailyRecap ?? false,
    prompt: tpl?.defaultPrompt ?? '',
    habits: '',
    sinkBindings: [],
  }
}

function createDraftFromWatcher(
  watcher: WatcherInstance,
  prompt: string,
  habits: string,
): WatcherFormDraft {
  return {
    templateId: watcher.templateId,
    name: watcher.name,
    description: watcher.description,
    mode: watcher.mode,
    scheduleKind: watcher.schedule.kind,
    scheduleExpression: watcher.schedule.expression,
    scheduleTimezone: watcher.schedule.timezone,
    jitterPercent:
      watcher.schedule.jitterPercent !== undefined ? String(watcher.schedule.jitterPercent) : '',
    triggers: [...(watcher.triggers ?? ['schedule'])],
    cooldownMinutes:
      watcher.cooldownMinutes !== undefined ? String(watcher.cooldownMinutes) : '0',
    notifyOn: watcher.outputPolicy.notifyOn,
    createCandidateCards: watcher.outputPolicy.createCandidateCards,
    writeDailyRecap: watcher.outputPolicy.writeDailyRecap ?? false,
    prompt,
    habits,
    sinkBindings: (watcher.sinkBindings ?? []).map((b) => ({
      connectionId: b.connectionId,
      events: [...b.events],
    })),
  }
}

function eventLabel(eventKind: SinkEventKind, t: TranslateFn): string {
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

function parseOptionalBoundedNumber(raw: string, min: number, max: number): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  if (!Number.isFinite(num)) return undefined
  return Math.min(max, Math.max(min, num))
}

function parseNonNegativeIntOrDefault(raw: string, fallback: number): number {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0) return fallback
  return Math.floor(num)
}

/**
 * Watchers management tab (`conversation.view`, `order: 30`): lists watchers,
 * tri-state `off`/`observe`/`auto` mode toggle, per-watcher daily budget meter,
 * run-now action, create/edit modals, and run history modal with `wouldDo`.
 */
export function createWatchersView(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function WatchersView(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [watchers, setWatchers] = React.useState<WatcherSummary[]>([])
    const [templates, setTemplates] = React.useState<TemplateDefinition[]>([])
    const [sinkConnections, setSinkConnections] = React.useState<SinkConnectionView[]>([])
    const [budget, setBudget] = React.useState<BudgetStatusResponse | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [loadError, setLoadError] = React.useState<string | null>(null)
    const [actionError, setActionError] = React.useState<string | null>(null)
    const [actionNotice, setActionNotice] = React.useState<string | null>(null)
    const [busyWatcherId, setBusyWatcherId] = React.useState<string | null>(null)
    const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null)

    const [showCreate, setShowCreate] = React.useState(false)
    const [createDraft, setCreateDraft] = React.useState<WatcherFormDraft>(() =>
      createDraftFromTemplate(undefined, 'UTC'),
    )
    const [submittingCreate, setSubmittingCreate] = React.useState(false)

    const [editingWatcherId, setEditingWatcherId] = React.useState<string | null>(null)
    const [editDraft, setEditDraft] = React.useState<WatcherFormDraft | null>(null)
    const [loadingEdit, setLoadingEdit] = React.useState(false)
    const [submittingEdit, setSubmittingEdit] = React.useState(false)

    const [runsModalWatcher, setRunsModalWatcher] = React.useState<WatcherSummary | null>(null)
    const [runsList, setRunsList] = React.useState<WatcherRunView[]>([])
    const [runsLoading, setRunsLoading] = React.useState(false)
    const [runsError, setRunsError] = React.useState<string | null>(null)

    const [reloadTick, setReloadTick] = React.useState(0)
    const mountedRef = React.useRef(true)
    const runsAbortRef = React.useRef<AbortController | null>(null)
    const editAbortRef = React.useRef<AbortController | null>(null)

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
        runsAbortRef.current?.abort()
        runsAbortRef.current = null
        editAbortRef.current?.abort()
        editAbortRef.current = null
      }
    }, [])

    React.useEffect(() => {
      if (props.sessionId && props.sessionId !== snap.activeSessionId) {
        store.setActiveSessionId(props.sessionId)
      }
    }, [props.sessionId, snap.activeSessionId])

    const targetSessionId = props.sessionId ?? snap.activeSessionId
    const segments = snap.bootstrap?.segments ?? []
    const isSteward = React.useMemo(
      () => Boolean(targetSessionId && segments.some((s) => s.sessionId === targetSessionId)),
      [segments, targetSessionId],
    )

    React.useEffect(() => {
      if (!isSteward) return undefined
      const ac = new AbortController()
      setLoading(true)

      Promise.all([
        api.listWatchers(ac.signal),
        api.listTemplates(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return { templates: [] as TemplateDefinition[] }
        }),
        api.listSinkConnections(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return { connections: [] as SinkConnectionView[] }
        }),
        api.getBudget(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return null
        }),
      ])
        .then(([wRes, tplRes, connRes, budgetRes]) => {
          if (ac.signal.aborted || !mountedRef.current) return
          setWatchers(Array.isArray(wRes?.watchers) ? wRes.watchers : [])
          setTemplates(Array.isArray(tplRes?.templates) ? tplRes.templates : [])
          setSinkConnections(Array.isArray(connRes?.connections) ? connRes.connections : [])
          setBudget(budgetRes && budgetRes.today && budgetRes.caps ? budgetRes : null)
          setLoadError(null)
          setLoading(false)
        })
        .catch((err) => {
          if (isAbortLikeError(err, ac.signal) || !mountedRef.current) return
          setLoadError(formatApiError(err))
          setLoading(false)
        })

      return () => ac.abort()
    }, [isSteward, snap.revision, reloadTick, api])

    const closeRunsModal = (): void => {
      runsAbortRef.current?.abort()
      runsAbortRef.current = null
      setRunsModalWatcher(null)
      setRunsError(null)
      setActionError(null)
    }

    const closeEditModal = (): void => {
      editAbortRef.current?.abort()
      editAbortRef.current = null
      setEditingWatcherId(null)
      setEditDraft(null)
      setLoadingEdit(false)
      setActionError(null)
    }

    const closeCreateModal = (): void => {
      setShowCreate(false)
      setActionError(null)
    }

    const isModalOpen = Boolean(showCreate || editingWatcherId || runsModalWatcher)

    React.useEffect(() => {
      if (!isModalOpen) return undefined
      if (typeof window === 'undefined') return undefined
      const onKeyDown = (evt: KeyboardEvent) => {
        if (evt.key === 'Escape') {
          if (!submittingCreate) closeCreateModal()
          if (!submittingEdit) closeEditModal()
          closeRunsModal()
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [isModalOpen, submittingCreate, submittingEdit])

    if (!isSteward) {
      return null
    }

    const isOwner = snap.bootstrap?.lease?.isOwner ?? false
    const defaultTimezone = snap.bootstrap?.settings?.timezone ?? 'UTC'

    function openCreateModal(): void {
      setActionError(null)
      const preferred =
        templates.find((tpl) => tpl.id === 'repo-watcher') ??
        templates[0]
      setCreateDraft(createDraftFromTemplate(preferred, defaultTimezone))
      setShowCreate(true)
    }

    async function openEditModal(w: WatcherSummary): Promise<void> {
      setActionError(null)
      editAbortRef.current?.abort()
      const ac = new AbortController()
      editAbortRef.current = ac
      setEditingWatcherId(w.id)
      setEditDraft(createDraftFromWatcher(w, w.prompt ?? '', ''))
      setLoadingEdit(true)
      try {
        const detail = await api.getWatcher(w.id, ac.signal)
        if (ac.signal.aborted || !mountedRef.current || editAbortRef.current !== ac) return
        if (detail?.watcher) {
          setEditDraft(
            createDraftFromWatcher(
              detail.watcher,
              detail.prompt ?? w.prompt ?? '',
              detail.habits ?? '',
            ),
          )
        }
      } catch (err) {
        if (isAbortLikeError(err, ac.signal) || !mountedRef.current || editAbortRef.current !== ac) {
          return
        }
        setActionError(formatApiError(err))
      } finally {
        if (editAbortRef.current === ac) {
          editAbortRef.current = null
          if (mountedRef.current) setLoadingEdit(false)
        }
      }
    }

    async function openRunsModal(w: WatcherSummary): Promise<void> {
      setActionError(null)
      runsAbortRef.current?.abort()
      const ac = new AbortController()
      runsAbortRef.current = ac
      setRunsModalWatcher(w)
      setRunsList([])
      setRunsError(null)
      setRunsLoading(true)
      try {
        const res = await api.listWatcherRuns(w.id, 20, ac.signal)
        if (ac.signal.aborted || !mountedRef.current || runsAbortRef.current !== ac) return
        setRunsList(Array.isArray(res?.runs) ? res.runs : [])
      } catch (err) {
        if (isAbortLikeError(err, ac.signal) || !mountedRef.current || runsAbortRef.current !== ac) {
          return
        }
        setRunsError(formatApiError(err))
      } finally {
        if (runsAbortRef.current === ac) {
          runsAbortRef.current = null
          if (mountedRef.current) setRunsLoading(false)
        }
      }
    }

    async function handleModeSwitch(w: WatcherSummary, mode: WatcherMode): Promise<void> {
      if (!isOwner || busyWatcherId || w.mode === mode) return
      setBusyWatcherId(w.id)
      setActionError(null)
      setActionNotice(null)
      try {
        const res = await api.updateWatcher(w.id, { mode })
        if (mountedRef.current && res?.pendingUpgradeAttentionId) {
          setActionNotice(t('watchers.upgradePending'))
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setBusyWatcherId(null)
        }
      }
    }

    async function handleRunNow(w: WatcherSummary): Promise<void> {
      if (!isOwner || busyWatcherId) return
      setBusyWatcherId(w.id)
      setActionError(null)
      setActionNotice(null)
      try {
        const res = await api.runWatcher(w.id)
        if (mountedRef.current && res?.envelope) {
          setActionNotice(
            t('watchers.runResult', {
              status: t(`watchers.status.${res.envelope.status}`),
              summary: res.envelope.summary,
            }),
          )
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          if (err instanceof DafeiyuApiError && err.code === 'watcher_already_running') {
            setActionError(t('watchers.alreadyRunning'))
          } else {
            setActionError(formatApiError(err))
          }
        }
      } finally {
        if (mountedRef.current) {
          setBusyWatcherId(null)
        }
      }
    }

    async function handleDelete(w: WatcherSummary): Promise<void> {
      if (!isOwner || busyWatcherId || SEEDED_PROTECTED_IDS.has(w.id)) return
      setBusyWatcherId(w.id)
      setActionError(null)
      setActionNotice(null)
      try {
        await api.deleteWatcher(w.id)
        if (mountedRef.current) {
          setConfirmDeleteId(null)
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setBusyWatcherId(null)
        }
      }
    }

    async function handleCreateSubmit(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      if (!isOwner || submittingCreate) return
      const name = createDraft.name.trim()
      if (!name) return
      setSubmittingCreate(true)
      setActionError(null)
      setActionNotice(null)
      try {
        const jitter = parseOptionalBoundedNumber(createDraft.jitterPercent, 0, 100)
        const res = await api.createWatcher({
          name,
          templateId: createDraft.templateId || 'blank-watcher',
          description: createDraft.description.trim(),
          mode: createDraft.mode,
          schedule: {
            kind: createDraft.scheduleKind,
            expression: createDraft.scheduleExpression.trim() || '60m',
            timezone: createDraft.scheduleTimezone.trim() || defaultTimezone,
            ...(jitter !== undefined ? { jitterPercent: jitter } : {}),
          },
          triggers: createDraft.triggers.length > 0 ? createDraft.triggers : ['schedule'],
          cooldownMinutes: parseNonNegativeIntOrDefault(createDraft.cooldownMinutes, 20),
          outputPolicy: {
            notifyOn: createDraft.notifyOn,
            createCandidateCards: createDraft.createCandidateCards,
            writeDailyRecap: createDraft.writeDailyRecap,
          },
          prompt: createDraft.prompt,
          sinkBindings: createDraft.sinkBindings.filter((b) => b.events.length > 0),
        })
        if (mountedRef.current) {
          setShowCreate(false)
          if (res?.pendingUpgradeAttentionId) {
            setActionNotice(t('watchers.upgradePending'))
          }
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setSubmittingCreate(false)
        }
      }
    }

    async function handleEditSubmit(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      if (!isOwner || submittingEdit || !editingWatcherId || !editDraft) return
      const name = editDraft.name.trim()
      if (!name) return
      setSubmittingEdit(true)
      setActionError(null)
      setActionNotice(null)
      try {
        const jitter = parseOptionalBoundedNumber(editDraft.jitterPercent, 0, 100)
        await api.updateWatcher(editingWatcherId, {
          name,
          description: editDraft.description.trim(),
          schedule: {
            kind: editDraft.scheduleKind,
            expression: editDraft.scheduleExpression.trim() || '60m',
            timezone: editDraft.scheduleTimezone.trim() || defaultTimezone,
            ...(jitter !== undefined ? { jitterPercent: jitter } : {}),
          },
          triggers: editDraft.triggers.length > 0 ? editDraft.triggers : ['schedule'],
          cooldownMinutes: parseNonNegativeIntOrDefault(editDraft.cooldownMinutes, 20),
          outputPolicy: {
            notifyOn: editDraft.notifyOn,
            createCandidateCards: editDraft.createCandidateCards,
            writeDailyRecap: editDraft.writeDailyRecap,
          },
          prompt: editDraft.prompt,
          sinkBindings: editDraft.sinkBindings.filter((b) => b.events.length > 0),
        })
        if (mountedRef.current) {
          closeEditModal()
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setSubmittingEdit(false)
        }
      }
    }

    const actionErrorBanner = actionError
      ? h(
          'div',
          { className: 'dfy-banner dfy-banner-error', role: 'alert' },
          h('span', null, `${t('common.errorPrefix')}${actionError}`),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              onClick: () => setActionError(null),
            },
            t('common.close'),
          ),
        )
      : null

    return h(
      'div',
      { className: 'dfy-view-shell' },

      h(
        'div',
        { className: 'dfy-row-between' },
        h(
          'div',
          null,
          h('h2', { className: 'dfy-title' }, t('watchers.title')),
          h('p', { className: 'dfy-subtitle' }, t('watchers.subtitle')),
        ),
        h(
          'div',
          { className: 'dfy-row' },
          h(
            'span',
            { className: 'dfy-tasks-count' },
            t('watchers.countSummary', { count: watchers.length }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              disabled: loading,
              onClick: () => setReloadTick((n) => n + 1),
            },
            t('common.refresh'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
              disabled: !isOwner,
              onClick: openCreateModal,
            },
            t('watchers.newWatcher'),
          ),
        ),
      ),

      loading || busyWatcherId !== null
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,

      !isModalOpen ? actionErrorBanner : null,

      loadError
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${loadError}`,
          )
        : null,

      actionNotice
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-success', role: 'status' },
            h('span', null, actionNotice),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                onClick: () => setActionNotice(null),
              },
              t('common.close'),
            ),
          )
        : null,

      watchers.length === 0 && !loading
        ? h('div', { className: 'dfy-card dfy-muted' }, t('watchers.empty'))
        : h(
            'div',
            { className: 'dfy-list' },
            ...watchers.map((w) => {
              const isBusy = busyWatcherId === w.id
              const usedTokens = budget?.today?.watcherTokens?.[w.id] ?? 0
              const dailyCap = w.budget?.maxDailyTokens ?? 0
              const pct =
                dailyCap > 0 ? Math.min(100, Math.round((usedTokens / dailyCap) * 100)) : 0
              const triggers = w.triggers && w.triggers.length > 0 ? w.triggers : ['schedule']
              const isProtected = SEEDED_PROTECTED_IDS.has(w.id)

              return h(
                'article',
                { key: w.id, className: 'dfy-card' },
                h(
                  'div',
                  { className: 'dfy-row-between' },
                  h(
                    'div',
                    { className: 'dfy-row' },
                    h('h3', { className: 'dfy-section-title' }, w.name),
                    h('span', { className: 'dfy-tag' }, w.templateId),
                    w.lastStatus
                      ? h(
                          'span',
                          { className: watcherStatusTagClass(w.lastStatus) },
                          t(`watchers.status.${w.lastStatus}`),
                        )
                      : null,
                    ...triggers.map((tr) =>
                      h('span', { key: tr, className: 'dfy-tag dfy-tag--accent' }, t(`watchers.triggers.${tr}`)),
                    ),
                  ),
                  h(
                    'div',
                    {
                      className: 'dfy-segmented',
                      role: 'group',
                      'aria-label': `${w.name} ${t('watchers.fields.mode')}`,
                    },
                    ...WATCHER_MODES.map((m) =>
                      h(
                        'button',
                        {
                          key: m,
                          type: 'button',
                          'aria-pressed': w.mode === m,
                          className:
                            w.mode === m
                              ? 'dfy-segmented-btn dfy-segmented-btn--active'
                              : 'dfy-segmented-btn',
                          disabled: !isOwner || isBusy,
                          onClick: () => void handleModeSwitch(w, m),
                        },
                        t(`watchers.mode.${m}`),
                      ),
                    ),
                  ),
                ),

                w.description ? h('p', { className: 'dfy-muted' }, w.description) : null,

                h(
                  'div',
                  { className: 'dfy-meta-grid' },
                  h(
                    'div',
                    null,
                    h('div', { className: 'dfy-label' }, t('watchers.fields.schedule')),
                    h(
                      'div',
                      { className: 'dfy-muted' },
                      `${w.schedule.kind}: ${w.schedule.expression} (${w.schedule.timezone})`,
                    ),
                  ),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dfy-label' }, t('watchers.fields.lastRun')),
                    h('div', { className: 'dfy-muted' }, w.lastRunAt ?? t('watchers.neverRun')),
                  ),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dfy-label' }, t('watchers.fields.nextRun')),
                    h('div', { className: 'dfy-muted' }, w.nextRunAt ?? '—'),
                  ),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dfy-label' }, t('watchers.fields.consecutiveFailures')),
                    h('div', { className: 'dfy-muted' }, String(w.consecutiveFailures ?? 0)),
                  ),
                ),

                w.lastError
                  ? h(
                      'div',
                      { className: 'dfy-banner dfy-banner-error', role: 'status' },
                      w.lastError,
                    )
                  : null,

                h(
                  'div',
                  { className: 'dfy-field' },
                  h(
                    'div',
                    { className: 'dfy-row-between' },
                    h('span', { className: 'dfy-label' }, t('watchers.fields.dailyBudget')),
                    h(
                      'span',
                      { className: 'dfy-muted' },
                      dailyCap > 0
                        ? `${usedTokens.toLocaleString()} / ${dailyCap.toLocaleString()}`
                        : `${usedTokens.toLocaleString()} / ${t('watchers.fields.unlimited')}`,
                    ),
                  ),
                  h(
                    'div',
                    {
                      className: 'dfy-progress dfy-progress--meter',
                      role: 'progressbar',
                      'aria-label': `${w.name} ${t('watchers.fields.dailyBudget')}`,
                      'aria-valuenow': usedTokens,
                      'aria-valuemin': 0,
                      ...(dailyCap > 0 ? { 'aria-valuemax': dailyCap } : {}),
                    },
                    h('div', {
                      className:
                        pct >= 100
                          ? 'dfy-progress-bar dfy-progress-bar--meter dfy-progress-bar--danger'
                          : pct >= 80
                            ? 'dfy-progress-bar dfy-progress-bar--meter dfy-progress-bar--warn'
                            : 'dfy-progress-bar dfy-progress-bar--meter',
                      style: { width: `${pct}%` },
                    }),
                  ),
                ),

                h(
                  'div',
                  { className: 'dfy-row' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-sm',
                      disabled: !isOwner || isBusy,
                      onClick: () => void handleRunNow(w),
                    },
                    isBusy ? t('watchers.actions.running') : t('watchers.actions.runNow'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      onClick: () => void openRunsModal(w),
                    },
                    t('watchers.actions.viewRuns'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled: !isOwner || isBusy,
                      onClick: () => void openEditModal(w),
                    },
                    t('watchers.actions.edit'),
                  ),
                  !isProtected
                    ? confirmDeleteId === w.id
                      ? h(
                          'div',
                          { className: 'dfy-row' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                              disabled: !isOwner || isBusy,
                              onClick: () => void handleDelete(w),
                            },
                            t('watchers.actions.deleteConfirm'),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                              disabled: isBusy,
                              onClick: () => setConfirmDeleteId(null),
                            },
                            t('common.cancel'),
                          ),
                        )
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                            disabled: !isOwner || isBusy,
                            onClick: () => setConfirmDeleteId(w.id),
                          },
                          t('watchers.actions.delete'),
                        )
                    : null,
                ),
              )
            }),
          ),

      // Create watcher modal
      showCreate
        ? renderWatcherFormModal({
            title: t('watchers.createTitle'),
            submitLabel: t('watchers.actions.create'),
            isCreate: true,
            draft: createDraft,
            setDraft: setCreateDraft,
            templates,
            sinkConnections,
            defaultTimezone,
            submitting: submittingCreate,
            loadingDetail: false,
            isOwner,
            actionErrorBanner,
            t,
            onClose: closeCreateModal,
            onSubmit: handleCreateSubmit,
          })
        : null,

      // Edit watcher modal
      editingWatcherId && editDraft
        ? renderWatcherFormModal({
            title: t('watchers.editTitle'),
            submitLabel: t('watchers.actions.save'),
            isCreate: false,
            draft: editDraft,
            setDraft: (updater) =>
              setEditDraft((prev) =>
                prev
                  ? typeof updater === 'function'
                    ? updater(prev)
                    : updater
                  : prev,
              ),
            templates,
            sinkConnections,
            defaultTimezone,
            submitting: submittingEdit,
            loadingDetail: loadingEdit,
            isOwner,
            actionErrorBanner,
            t,
            onClose: closeEditModal,
            onSubmit: handleEditSubmit,
          })
        : null,

      // Run history modal
      runsModalWatcher
        ? h(
            'div',
            {
              className: 'dfy-modal-backdrop',
              onClick: (e: React.MouseEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget) closeRunsModal()
              },
            },
            h(
              'div',
              {
                className: 'dfy-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': `${runsModalWatcher.name} — ${t('watchers.runsTitle')}`,
              },
              h(
                'div',
                { className: 'dfy-row-between' },
                h(
                  'h3',
                  { className: 'dfy-section-title' },
                  `${runsModalWatcher.name} — ${t('watchers.runsTitle')}`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    onClick: closeRunsModal,
                  },
                  t('common.close'),
                ),
              ),
              actionErrorBanner,
              runsError
                ? h(
                    'div',
                    { className: 'dfy-banner dfy-banner-error', role: 'alert' },
                    `${t('common.errorPrefix')}${runsError}`,
                  )
                : null,
              runsLoading
                ? h('div', { className: 'dfy-muted' }, t('common.loading'))
                : runsList.length === 0
                  ? h('div', { className: 'dfy-muted' }, t('watchers.runsEmpty'))
                  : h(
                      'div',
                      { className: 'dfy-list' },
                      ...runsList.map((run) =>
                        h(
                          'div',
                          { key: run.runId, className: 'dfy-card' },
                          h(
                            'div',
                            { className: 'dfy-row-between' },
                            h(
                              'div',
                              { className: 'dfy-row' },
                              h(
                                'span',
                                { className: watcherStatusTagClass(run.status) },
                                t(`watchers.status.${run.status}`),
                              ),
                              h('span', { className: 'dfy-tag' }, formatTriggerLabel(run.trigger, t)),
                              run.usage
                                ? h(
                                    'span',
                                    { className: 'dfy-muted' },
                                    `${run.usage.billableEquivalentTokens.toLocaleString()} tok`,
                                  )
                                : null,
                            ),
                            h('span', { className: 'dfy-muted' }, run.createdAt ?? run.runId),
                          ),
                          h('p', { className: 'dfy-muted' }, run.summary),
                          run.wouldDo && run.wouldDo.length > 0
                            ? h(
                                'div',
                                null,
                                h('div', { className: 'dfy-label' }, t('watchers.runsWouldDo')),
                                h(
                                  'ul',
                                  { className: 'dfy-list' },
                                  ...run.wouldDo.map((item, idx) =>
                                    h('li', { key: `${run.runId}_${idx}`, className: 'dfy-list-item' }, item),
                                  ),
                                ),
                              )
                            : null,
                        ),
                      ),
                    ),
            ),
          )
        : null,
    )
  }
}

interface WatcherFormModalProps {
  title: string
  submitLabel: string
  isCreate: boolean
  draft: WatcherFormDraft
  setDraft: React.Dispatch<React.SetStateAction<WatcherFormDraft>>
  templates: readonly TemplateDefinition[]
  sinkConnections: readonly SinkConnectionView[]
  defaultTimezone: string
  submitting: boolean
  loadingDetail: boolean
  isOwner: boolean
  actionErrorBanner: React.ReactElement | null
  t: TranslateFn
  onClose: () => void
  onSubmit: (evt: React.FormEvent) => Promise<void>
}

function renderWatcherFormModal(p: WatcherFormModalProps): React.ReactElement {
  const { draft, setDraft, t } = p

  function toggleTrigger(kind: WatcherTriggerKind): void {
    setDraft((prev) => {
      const has = prev.triggers.includes(kind)
      const next = has ? prev.triggers.filter((item) => item !== kind) : [...prev.triggers, kind]
      return { ...prev, triggers: next }
    })
  }

  function toggleSinkEvent(connectionId: string, eventKind: SinkEventKind, checked: boolean): void {
    setDraft((prev) => {
      const existing = prev.sinkBindings.find((b) => b.connectionId === connectionId)
      const rest = prev.sinkBindings.filter((b) => b.connectionId !== connectionId)
      const curEvents = existing?.events ?? []
      const nextEvents = checked
        ? Array.from(new Set([...curEvents, eventKind]))
        : curEvents.filter((ev) => ev !== eventKind)
      return {
        ...prev,
        sinkBindings:
          nextEvents.length > 0 ? [...rest, { connectionId, events: nextEvents }] : rest,
      }
    })
  }

  return h(
    'div',
    {
      className: 'dfy-modal-backdrop',
      onClick: (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget && !p.submitting) {
          p.onClose()
        }
      },
    },
    h(
      'form',
      {
        className: 'dfy-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': p.title,
        onSubmit: p.onSubmit,
      },
      h(
        'div',
        { className: 'dfy-row-between' },
        h('h3', { className: 'dfy-section-title' }, p.title),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
            disabled: p.submitting,
            onClick: p.onClose,
          },
          t('common.close'),
        ),
      ),

      p.actionErrorBanner,

      p.loadingDetail
        ? h('div', { className: 'dfy-muted' }, t('common.loading'))
        : null,

      p.isCreate
        ? h(
            'div',
            { className: 'dfy-form-grid' },
            h(
              'label',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('watchers.fields.template')),
              h(
                'select',
                {
                  className: 'dfy-select',
                  value: draft.templateId,
                  disabled: p.submitting,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                    const tpl = p.templates.find((item) => item.id === e.target.value)
                    setDraft(createDraftFromTemplate(tpl, p.defaultTimezone))
                  },
                },
                ...(p.templates.length > 0
                  ? p.templates.map((tpl) =>
                      h('option', { key: tpl.id, value: tpl.id }, tpl.name),
                    )
                  : [
                      h('option', { key: 'repo-watcher', value: 'repo-watcher' }, 'Repo Watcher'),
                      h('option', { key: 'blank-watcher', value: 'blank-watcher' }, 'Blank Watcher'),
                    ]),
              ),
            ),
            h(
              'label',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('watchers.fields.mode')),
              h(
                'select',
                {
                  className: 'dfy-select',
                  value: draft.mode,
                  disabled: p.submitting,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                    setDraft((prev) => ({ ...prev, mode: e.target.value as WatcherMode })),
                },
                ...WATCHER_MODES.map((m) =>
                  h('option', { key: m, value: m }, t(`watchers.mode.${m}`)),
                ),
              ),
            ),
          )
        : null,

      h(
        'label',
        { className: 'dfy-field' },
        h('span', { className: 'dfy-label' }, t('watchers.fields.name')),
        h('input', {
          type: 'text',
          className: 'dfy-input',
          required: true,
          value: draft.name,
          disabled: p.submitting,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
            setDraft((prev) => ({ ...prev, name: e.target.value })),
        }),
      ),

      h(
        'label',
        { className: 'dfy-field' },
        h('span', { className: 'dfy-label' }, t('watchers.fields.description')),
        h('input', {
          type: 'text',
          className: 'dfy-input',
          value: draft.description,
          disabled: p.submitting,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
            setDraft((prev) => ({ ...prev, description: e.target.value })),
        }),
      ),

      h(
        'div',
        { className: 'dfy-form-grid' },
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.scheduleKind')),
          h(
            'select',
            {
              className: 'dfy-select',
              value: draft.scheduleKind,
              disabled: p.submitting,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                setDraft((prev) => ({
                  ...prev,
                  scheduleKind: e.target.value as WatcherInstance['schedule']['kind'],
                })),
            },
            h('option', { value: 'interval' }, 'interval'),
            h('option', { value: 'cron' }, 'cron'),
            h('option', { value: 'rrule' }, 'rrule'),
          ),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.scheduleExpression')),
          h('input', {
            type: 'text',
            className: 'dfy-input',
            value: draft.scheduleExpression,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, scheduleExpression: e.target.value })),
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.scheduleTimezone')),
          h('input', {
            type: 'text',
            className: 'dfy-input',
            value: draft.scheduleTimezone,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, scheduleTimezone: e.target.value })),
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.jitterPercent')),
          h('input', {
            type: 'number',
            min: '0',
            max: '100',
            className: 'dfy-input',
            value: draft.jitterPercent,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, jitterPercent: e.target.value })),
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.cooldownMinutes')),
          h('input', {
            type: 'number',
            min: '0',
            className: 'dfy-input',
            value: draft.cooldownMinutes,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, cooldownMinutes: e.target.value })),
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('watchers.fields.notifyOn')),
          h(
            'select',
            {
              className: 'dfy-select',
              value: draft.notifyOn,
              disabled: p.submitting,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                setDraft((prev) => ({
                  ...prev,
                  notifyOn: e.target.value as WatcherNotifyPolicy,
                })),
            },
            h('option', { value: 'never' }, t('watchers.notifyOn.never')),
            h('option', { value: 'actionable' }, t('watchers.notifyOn.actionable')),
            h('option', { value: 'always' }, t('watchers.notifyOn.always')),
          ),
        ),
      ),

      h(
        'div',
        { className: 'dfy-field' },
        h('span', { className: 'dfy-label' }, t('watchers.fields.triggers')),
        h(
          'div',
          { className: 'dfy-row' },
          ...TRIGGER_KINDS.map((kind) =>
            h(
              'label',
              { key: kind, className: 'dfy-checkbox-row' },
              h('input', {
                type: 'checkbox',
                checked: draft.triggers.includes(kind),
                disabled: p.submitting,
                onChange: () => toggleTrigger(kind),
              }),
              h('span', null, t(`watchers.triggers.${kind}`)),
            ),
          ),
        ),
      ),

      h(
        'div',
        { className: 'dfy-row' },
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            checked: draft.createCandidateCards,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, createCandidateCards: e.target.checked })),
          }),
          h('span', null, t('watchers.fields.createCards')),
        ),
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            checked: draft.writeDailyRecap,
            disabled: p.submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              setDraft((prev) => ({ ...prev, writeDailyRecap: e.target.checked })),
          }),
          h('span', null, t('watchers.fields.writeRecap')),
        ),
      ),

      h(
        'label',
        { className: 'dfy-field' },
        h('span', { className: 'dfy-label' }, t('watchers.fields.prompt')),
        h('textarea', {
          className: 'dfy-code-editor',
          value: draft.prompt,
          disabled: p.submitting,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
            setDraft((prev) => ({ ...prev, prompt: e.target.value })),
        }),
      ),

      !p.isCreate && draft.habits.trim().length > 0
        ? h(
            'div',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('watchers.fields.habits')),
            h('pre', { className: 'dfy-output-pre' }, draft.habits),
          )
        : null,

      p.sinkConnections.length > 0
        ? h(
            'div',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('watchers.fields.sinks')),
            h(
              'div',
              { className: 'dfy-route-matrix' },
              ...p.sinkConnections.map((conn) => {
                const bound = draft.sinkBindings.find((b) => b.connectionId === conn.id)
                const boundEvents = bound?.events ?? []
                return h(
                  'div',
                  { key: conn.id, className: 'dfy-route-row' },
                  h(
                    'span',
                    null,
                    `${conn.label} (${conn.sinkId})`,
                  ),
                  h(
                    'div',
                    { className: 'dfy-row' },
                    ...WATCHER_BINDABLE_EVENTS.map((ev) =>
                      h(
                        'label',
                        { key: ev, className: 'dfy-checkbox-row' },
                        h('input', {
                          type: 'checkbox',
                          'data-sink-connection': conn.id,
                          'data-sink-event': ev,
                          checked: boundEvents.includes(ev),
                          disabled: p.submitting,
                          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                            toggleSinkEvent(conn.id, ev, e.target.checked),
                        }),
                        h('span', null, eventLabel(ev, t)),
                      ),
                    ),
                  ),
                )
              }),
            ),
          )
        : null,

      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          {
            type: 'submit',
            className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
            disabled: p.submitting || !p.isOwner || draft.name.trim().length === 0,
          },
          p.submitLabel,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            disabled: p.submitting,
            onClick: p.onClose,
          },
          t('common.cancel'),
        ),
      ),
    ),
  )
}
