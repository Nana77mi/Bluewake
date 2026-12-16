import * as React from 'react'
import type { PermissionTier, TaskCard, TaskRun } from '../shared/schemas.js'
import {
  DafeiyuApiError,
  formatApiError,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type TranslateFn,
} from './api.js'
import type { SegmentSlotProps } from './segment-bar.js'

const h = React.createElement

export type TaskFilterKey =
  | 'all'
  | 'candidate'
  | 'active'
  | 'waitingHuman'
  | 'waitingWatch'
  | 'completed'

export type TaskGridStatusKey = 'all' | 'candidate' | 'active' | 'attention' | 'completed'
export type TaskSourceFilterKey = 'all' | 'dsh' | 'agy' | 'codex' | 'manual'
export type TaskPriorityFilterKey = 'high' | 'normal' | 'low' | null

const ACTIVE_FILTER_STATUSES = new Set(['todo', 'running', 'blocked', 'review'])
const GRID_ACTIVE_STATUSES = new Set(['todo', 'running', 'waiting_watch'])
const GRID_ATTENTION_STATUSES = new Set(['waiting_human', 'blocked', 'review'])
const COMPLETED_FILTER_STATUSES = new Set(['done', 'failed', 'cancelled'])
const TERMINAL_CARD_STATUSES = new Set(['done', 'failed', 'cancelled'])

export function filterTaskCards(cards: readonly TaskCard[], filter: TaskFilterKey): TaskCard[] {
  switch (filter) {
    case 'all':
      return [...cards]
    case 'candidate':
      return cards.filter((c) => c.status === 'candidate')
    case 'active':
      return cards.filter((c) => ACTIVE_FILTER_STATUSES.has(c.status))
    case 'waitingHuman':
      return cards.filter((c) => c.status === 'waiting_human')
    case 'waitingWatch':
      return cards.filter((c) => c.status === 'waiting_watch')
    case 'completed':
      return cards.filter((c) => COMPLETED_FILTER_STATUSES.has(c.status))
  }
}

function matchesGridStatus(card: TaskCard, status: TaskGridStatusKey): boolean {
  switch (status) {
    case 'all':
      return true
    case 'candidate':
      return card.status === 'candidate' || card.isCandidate
    case 'active':
      return GRID_ACTIVE_STATUSES.has(card.status)
    case 'attention':
      return GRID_ATTENTION_STATUSES.has(card.status)
    case 'completed':
      return COMPLETED_FILTER_STATUSES.has(card.status)
  }
}

function matchesSourceFilter(card: TaskCard, source: TaskSourceFilterKey): boolean {
  switch (source) {
    case 'all':
      return true
    case 'dsh':
      return Boolean(card.sourceRef?.startsWith('dsh:')) || card.engine === 'dsh'
    case 'agy':
      return Boolean(card.sourceRef?.startsWith('agy:')) || card.engine === 'agy'
    case 'codex':
      return Boolean(card.sourceRef?.startsWith('codex:')) || card.engine === 'codex'
    case 'manual':
      return card.origin === 'manual' || card.engine === 'manual'
  }
}

export function filterGridTaskCards(
  cards: readonly TaskCard[],
  filters: {
    status: TaskGridStatusKey
    source: TaskSourceFilterKey
    priority: TaskPriorityFilterKey
  },
): TaskCard[] {
  return cards.filter(
    (card) =>
      matchesGridStatus(card, filters.status) &&
      matchesSourceFilter(card, filters.source) &&
      (filters.priority === null || card.priority === filters.priority),
  )
}

export function resolveDispatchOutcomeError(res: {
  status: string
  reason?: string
}): string | null {
  if (res.status !== 'rejected') return null
  return res.reason?.trim() || 'Task dispatch rejected'
}

function statusTagClass(status: TaskCard['status']): string {
  switch (status) {
    case 'running':
      return 'dfy-tag dfy-tag--accent'
    case 'waiting_human':
    case 'blocked':
    case 'review':
      return 'dfy-tag dfy-tag--warn'
    case 'failed':
      return 'dfy-tag dfy-tag--danger'
    case 'done':
      return 'dfy-tag dfy-tag--success'
    default:
      return 'dfy-tag'
  }
}

function priorityTagClass(priority: TaskCard['priority']): string {
  if (priority === 'high') return 'dfy-tag dfy-tag--danger'
  return 'dfy-tag'
}

function formatCardDate(iso: string | undefined): string {
  if (!iso) return ''
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10)
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toISOString().slice(0, 10)
}

function formatEngineLabel(engine: TaskCard['engine'], t: TranslateFn): string {
  switch (engine) {
    case 'dsh':
      return 'DSH'
    case 'agy':
      return 'AGY'
    case 'codex':
      return 'Codex'
    case 'manual':
      return t('tasks.engine.manual')
  }
}

interface DetailOutputState {
  loading: boolean
  error: string | null
  run: TaskRun | null
  output: string
  loadedKey: string | null
}

const INITIAL_DETAIL_OUTPUT: DetailOutputState = {
  loading: false,
  error: null,
  run: null,
  output: '',
  loadedKey: null,
}

export function createTasksView(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function TasksView(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [cards, setCards] = React.useState<TaskCard[]>([])
    const [runsByCardId, setRunsByCardId] = React.useState<Record<string, TaskRun[]>>({})
    const [loading, setLoading] = React.useState(true)
    const [loadError, setLoadError] = React.useState<string | null>(null)
    const [actionError, setActionError] = React.useState<string | null>(null)
    const [scanNotice, setScanNotice] = React.useState<{ written: number; deduped: number } | null>(
      null,
    )
    const [inspectNotice, setInspectNotice] = React.useState<string | null>(null)

    const [statusFilter, setStatusFilter] = React.useState<TaskGridStatusKey>('all')
    const [sourceFilter, setSourceFilter] = React.useState<TaskSourceFilterKey>('all')
    const [priorityFilter, setPriorityFilter] = React.useState<TaskPriorityFilterKey>(null)

    const [showCreate, setShowCreate] = React.useState(false)
    const [newTitle, setNewTitle] = React.useState('')
    const [newDesc, setNewDesc] = React.useState('')
    const [newPriority, setNewPriority] = React.useState<'low' | 'normal' | 'high'>('normal')
    const [newEngine, setNewEngine] = React.useState<'dsh' | 'codex' | 'agy' | 'manual'>('dsh')
    const [newCwd, setNewCwd] = React.useState(
      () => snap.bootstrap?.settings?.allowlistRoots?.[0] ?? '',
    )
    const [creating, setCreating] = React.useState(false)

    const [scanning, setScanning] = React.useState(false)
    const [inspecting, setInspecting] = React.useState(false)
    const [enablingProactive, setEnablingProactive] = React.useState(false)
    const [busyCardId, setBusyCardId] = React.useState<string | null>(null)

    const [selectedCardId, setSelectedCardId] = React.useState<string | null>(null)
    const [dismissReason, setDismissReason] = React.useState('')
    const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({})
    const [dispatchEngine, setDispatchEngine] = React.useState<'dsh' | 'codex' | 'agy'>('dsh')
    const [dispatchTier, setDispatchTier] = React.useState<PermissionTier>('readonly')
    const [dispatchCwd, setDispatchCwd] = React.useState('')
    const [dispatchPrompt, setDispatchPrompt] = React.useState('')
    const [followUpDraft, setFollowUpDraft] = React.useState('')
    const [detailOutput, setDetailOutput] = React.useState<DetailOutputState>(INITIAL_DETAIL_OUTPUT)

    const [reloadTick, setReloadTick] = React.useState(0)
    const outputAbortRef = React.useRef<AbortController | null>(null)
    const mountedRef = React.useRef(true)

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
        outputAbortRef.current?.abort()
        outputAbortRef.current = null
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

      api
        .listTasks(undefined, ac.signal)
        .then(async (res) => {
          if (ac.signal.aborted) return
          const loadedCards = res.tasks ?? []
          setCards(loadedCards)
          setLoadError(null)
          setLoading(false)

          const dshRunCards = loadedCards.filter((c) => c.engine === 'dsh' && Boolean(c.latestRunId))
          if (dshRunCards.length === 0) {
            setRunsByCardId({})
            return
          }
          const runEntries = await Promise.all(
            dshRunCards.map(async (c) => {
              try {
                const runRes = await api.listTaskRuns(c.id, ac.signal)
                return [c.id, runRes.runs ?? []] as const
              } catch {
                return [c.id, []] as const
              }
            }),
          )
          if (!ac.signal.aborted) {
            setRunsByCardId(Object.fromEntries(runEntries))
          }
        })
        .catch((err) => {
          if ((err as Error)?.name === 'AbortError') return
          setLoadError(formatApiError(err))
          setLoading(false)
        })

      return () => ac.abort()
    }, [isSteward, snap.revision, reloadTick, api])

    const selectedCard = React.useMemo(
      () => (selectedCardId ? cards.find((c) => c.id === selectedCardId) ?? null : null),
      [cards, selectedCardId],
    )

    function abortDetailOutput(): void {
      outputAbortRef.current?.abort()
      outputAbortRef.current = null
    }

    function closeDetailModal(): void {
      abortDetailOutput()
      setSelectedCardId(null)
    }

    React.useEffect(() => {
      if (selectedCardId && !loading && !selectedCard) {
        closeDetailModal()
      }
    }, [selectedCardId, loading, selectedCard])

    React.useEffect(() => {
      if (!selectedCard && !showCreate) return undefined
      if (typeof window === 'undefined') return undefined
      const onKeyDown = (evt: KeyboardEvent) => {
        if (evt.key === 'Escape') {
          closeDetailModal()
          setShowCreate(false)
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [selectedCard, showCreate])

    const visibleCards = React.useMemo(
      () =>
        filterGridTaskCards(cards, {
          status: statusFilter,
          source: sourceFilter,
          priority: priorityFilter,
        }),
      [cards, statusFilter, sourceFilter, priorityFilter],
    )

    if (!isSteward) {
      return null
    }

    const isOwner = snap.bootstrap?.lease?.isOwner ?? false
    const hasRunningCard = cards.some((c) => c.status === 'running')
    const enabledSourceCount = Object.values(snap.bootstrap?.settings?.enabledSources ?? {}).filter(
      Boolean,
    ).length

    async function loadDetailRunOutput(card: TaskCard): Promise<void> {
      const cacheKey = `${card.id}:${card.latestRunId ?? 'none'}`
      abortDetailOutput()
      const ac = new AbortController()
      outputAbortRef.current = ac
      setDetailOutput({
        loading: true,
        error: null,
        run: null,
        output: '',
        loadedKey: cacheKey,
      })
      try {
        let runId = card.latestRunId
        if (!runId) {
          const runsRes = await api.listTaskRuns(card.id, ac.signal)
          if (ac.signal.aborted || !mountedRef.current || outputAbortRef.current !== ac) return
          if (runsRes.runs?.length) {
            setRunsByCardId((prev) => ({ ...prev, [card.id]: runsRes.runs }))
            runId = runsRes.runs[runsRes.runs.length - 1]?.id
          }
        }
        if (ac.signal.aborted || !mountedRef.current || outputAbortRef.current !== ac) return
        if (!runId) {
          setDetailOutput({
            loading: false,
            error: null,
            run: null,
            output: '',
            loadedKey: cacheKey,
          })
          return
        }
        const out = await api.getRunOutput(runId, ac.signal)
        if (ac.signal.aborted || !mountedRef.current || outputAbortRef.current !== ac) return
        setDetailOutput({
          loading: false,
          error: null,
          run: out.run,
          output: out.output,
          loadedKey: cacheKey,
        })
      } catch (err) {
        if (
          (err as Error)?.name === 'AbortError' ||
          ac.signal.aborted ||
          !mountedRef.current ||
          outputAbortRef.current !== ac
        ) {
          return
        }
        setDetailOutput({
          loading: false,
          error: formatApiError(err),
          run: null,
          output: '',
          loadedKey: cacheKey,
        })
      } finally {
        if (outputAbortRef.current === ac) {
          outputAbortRef.current = null
        }
      }
    }

    function openDetailModal(card: TaskCard): void {
      abortDetailOutput()
      setSelectedCardId(card.id)
      setDismissReason('')
      setDispatchEngine(card.engine === 'manual' ? 'dsh' : card.engine)
      setDispatchTier('readonly')
      setDispatchCwd(card.cwd ?? snap.bootstrap?.settings?.allowlistRoots?.[0] ?? '')
      setDispatchPrompt('')
      setFollowUpDraft(card.followUpAt ?? '')
      if (card.latestRunId || card.origin !== 'manual' || card.status !== 'candidate') {
        void loadDetailRunOutput(card)
      } else {
        setDetailOutput(INITIAL_DETAIL_OUTPUT)
      }
    }

    async function runCardAction(
      cardId: string,
      fn: () => Promise<string | null | void>,
    ): Promise<void> {
      setBusyCardId(cardId)
      setActionError(null)
      try {
        const outcomeError = await fn()
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
          if (outcomeError) {
            setActionError(outcomeError)
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setBusyCardId(null)
        }
      }
    }

    async function handleCreateSubmit(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      const title = newTitle.trim()
      if (!title || creating || !isOwner) return
      setCreating(true)
      setActionError(null)
      try {
        await api.createTask({
          title,
          ...(newDesc.trim() ? { description: newDesc.trim() } : {}),
          priority: newPriority,
          engine: newEngine,
          ...(newCwd.trim() ? { cwd: newCwd.trim() } : {}),
        })
        if (mountedRef.current) {
          setNewTitle('')
          setNewDesc('')
          setShowCreate(false)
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
          setCreating(false)
        }
      }
    }

    async function handleScanNow(): Promise<void> {
      if (!isOwner || scanning) return
      setScanning(true)
      setActionError(null)
      setInspectNotice(null)
      try {
        const res = await api.scanSources()
        const entries = Object.values(res.bySource ?? {})
        const written = entries.reduce((sum, entry) => sum + (entry.written ?? 0), 0)
        const deduped = entries.reduce((sum, entry) => sum + (entry.deduplicated ?? 0), 0)
        if (mountedRef.current) {
          setScanNotice({ written, deduped })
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
          setScanning(false)
        }
      }
    }

    async function handleInspectNow(): Promise<void> {
      if (!isOwner || inspecting) return
      setInspecting(true)
      setActionError(null)
      try {
        const res = await api.runWatcher('dot-companion')
        if (mountedRef.current) {
          const msg =
            res.envelope.status === 'noop'
              ? t('tasks.inspectNoop')
              : t('tasks.inspectDone', { status: t(`watchers.status.${res.envelope.status}`) })
          setInspectNotice(msg)
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setReloadTick((n) => n + 1)
        }
      } catch (err) {
        if (mountedRef.current) {
          if (err instanceof DafeiyuApiError && err.code === 'watcher_already_running') {
            setActionError(t('tasks.inspectAlreadyRunning'))
          } else {
            setActionError(formatApiError(err))
          }
        }
      } finally {
        if (mountedRef.current) {
          setInspecting(false)
        }
      }
    }

    async function handleEnableProactive(): Promise<void> {
      if (!isOwner || enablingProactive) return
      setEnablingProactive(true)
      setActionError(null)
      try {
        await api.enableProactive({ sources: ['dsh', 'agy', 'codex'], greet: true })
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
          setEnablingProactive(false)
        }
      }
    }

    const primaryFilters: Array<{ key: TaskGridStatusKey; label: string }> = [
      { key: 'all', label: t('tasks.filters.all') },
      { key: 'candidate', label: t('tasks.filters.candidate') },
      { key: 'active', label: t('tasks.filters.active') },
      { key: 'attention', label: t('tasks.filters.attention') },
      { key: 'completed', label: t('tasks.filters.completed') },
    ]

    const sourceFilters: Array<{ key: TaskSourceFilterKey; label: string }> = [
      { key: 'all', label: t('tasks.filters.sourceAll') },
      { key: 'dsh', label: t('tasks.filters.sourceDsh') },
      { key: 'agy', label: labelForSource('agy', t) },
      { key: 'codex', label: labelForSource('codex', t) },
      { key: 'manual', label: t('tasks.filters.sourceManual') },
    ]

    const priorityFilters: Array<{ key: Exclude<TaskPriorityFilterKey, null>; label: string }> = [
      { key: 'high', label: t('tasks.priority.high') },
      { key: 'normal', label: t('tasks.priority.normal') },
      { key: 'low', label: t('tasks.priority.low') },
    ]

    const selectedCardRuns = selectedCard ? (runsByCardId[selectedCard.id] ?? []) : []
    const selectedLatestRun = selectedCard
      ? (selectedCardRuns.find((r) => r.id === selectedCard.latestRunId) ??
        selectedCardRuns[selectedCardRuns.length - 1] ??
        detailOutput.run)
      : null
    const canOpenDshSession = Boolean(
      selectedCard &&
        selectedCard.engine === 'dsh' &&
        selectedLatestRun &&
        selectedLatestRun.engine === 'dsh' &&
        selectedLatestRun.externalRef &&
        !selectedLatestRun.sessionPruned,
    )

    const isModalOpen = Boolean(selectedCard || showCreate)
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
      { className: 'dfy-tasks-view dfy-view-shell' },

      // Row 1: primary status pills + count + right-aligned quiet actions
      h(
        'div',
        { className: 'dfy-pill-row' },
        h(
          'div',
          { className: 'dfy-filter-bar', role: 'tablist', 'aria-label': t('tasks.title') },
          ...primaryFilters.map((opt) =>
            h(
              'button',
              {
                key: opt.key,
                type: 'button',
                role: 'tab',
                'aria-selected': statusFilter === opt.key,
                className:
                  statusFilter === opt.key
                    ? 'dfy-filter-pill dfy-filter-pill--active'
                    : 'dfy-filter-pill',
                onClick: () => setStatusFilter(opt.key),
              },
              opt.label,
            ),
          ),
        ),
        h(
          'span',
          { className: 'dfy-tasks-count' },
          t('tasks.countSummary', { count: visibleCards.length }),
        ),
        h(
          'div',
          { className: 'dfy-tasks-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              disabled: !isOwner || scanning || inspecting,
              onClick: () => void handleScanNow(),
            },
            scanning ? t('tasks.actions.scanning') : t('tasks.actions.scanNow'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              disabled: !isOwner || inspecting,
              onClick: () => void handleInspectNow(),
            },
            inspecting ? t('tasks.actions.inspecting') : t('tasks.actions.inspectNow'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: !isOwner,
              onClick: () => setShowCreate(true),
            },
            t('tasks.newCard'),
          ),
        ),
      ),

      // Row 2: quiet borderless secondary source & priority filters
      h(
        'div',
        { className: 'dfy-subfilter-row' },
        h(
          'div',
          {
            className: 'dfy-subfilter-group',
            role: 'group',
            'aria-label': t('tasks.filters.sourceGroup'),
          },
          ...sourceFilters.map((opt) =>
            h(
              'button',
              {
                key: opt.key,
                type: 'button',
                'aria-pressed': sourceFilter === opt.key,
                className:
                  sourceFilter === opt.key
                    ? 'dfy-subfilter dfy-subfilter--active'
                    : 'dfy-subfilter',
                onClick: () => setSourceFilter(opt.key),
              },
              opt.label,
            ),
          ),
        ),
        h('span', { className: 'dfy-subfilter-divider', 'aria-hidden': true }),
        h(
          'div',
          {
            className: 'dfy-subfilter-group',
            role: 'group',
            'aria-label': t('tasks.filters.priorityGroup'),
          },
          ...priorityFilters.map((opt) =>
            h(
              'button',
              {
                key: opt.key,
                type: 'button',
                'aria-pressed': priorityFilter === opt.key,
                className:
                  priorityFilter === opt.key
                    ? 'dfy-subfilter dfy-subfilter--active'
                    : 'dfy-subfilter',
                onClick: () =>
                  setPriorityFilter((prev) => (prev === opt.key ? null : opt.key)),
              },
              opt.label,
            ),
          ),
        ),
      ),

      loading || creating || scanning || inspecting || enablingProactive || hasRunningCard || busyCardId !== null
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

      scanNotice
        ? h(
            'div',
            { className: 'dfy-cta-strip', role: 'status' },
            h(
              'span',
              null,
              t('tasks.scanSummary', {
                written: scanNotice.written,
                deduped: scanNotice.deduped,
              }),
            ),
            h(
              'div',
              { className: 'dfy-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  disabled: !isOwner || inspecting,
                  onClick: () => void handleInspectNow(),
                },
                t('tasks.actions.inspectNow'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                  onClick: () => setScanNotice(null),
                },
                t('common.close'),
              ),
            ),
          )
        : null,

      inspectNotice
        ? h(
            'div',
            { className: 'dfy-banner', role: 'status' },
            h('span', null, inspectNotice),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                onClick: () => setInspectNotice(null),
              },
              t('common.close'),
            ),
          )
        : null,

      isOwner && enabledSourceCount === 0
        ? h(
            'div',
            { className: 'dfy-cta-strip', role: 'region' },
            h('span', { className: 'dfy-muted' }, t('tasks.proactiveCtaNote')),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                disabled: enablingProactive,
                onClick: () => void handleEnableProactive(),
              },
              enablingProactive
                ? t('segmentBar.proactiveCtaEnabling')
                : t('tasks.actions.enableProactive'),
            ),
          )
        : null,

      // Grid body
      visibleCards.length === 0
        ? h('div', { className: 'dfy-card dfy-muted' }, t('tasks.empty'))
        : h(
            'div',
            { className: 'dfy-task-grid' },
            ...visibleCards.map((card) => {
              const subtitle = card.progressNote?.trim() || card.description?.trim() || ''
              const isExternalSandbox = card.engine === 'codex' || card.engine === 'agy'
              const dateLabel = formatCardDate(card.updatedAt || card.createdAt)
              const engineLabel = formatEngineLabel(card.engine, t)

              return h(
                'article',
                {
                  key: card.id,
                  className: 'dfy-task-card',
                  role: 'button',
                  tabIndex: 0,
                  onClick: () => openDetailModal(card),
                  onKeyDown: (e: React.KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openDetailModal(card)
                    }
                  },
                },
                h('div', { className: 'dfy-task-card-title' }, card.title),
                subtitle ? h('div', { className: 'dfy-task-card-note' }, subtitle) : null,
                h(
                  'div',
                  { className: 'dfy-task-card-meta' },
                  dateLabel ? h('span', null, dateLabel) : null,
                  dateLabel ? h('span', { 'aria-hidden': true }, '·') : null,
                  h('span', null, engineLabel),
                  h('span', { 'aria-hidden': true }, '·'),
                  h('span', { className: statusTagClass(card.status) }, t(`tasks.status.${card.status}`)),
                  card.priority !== 'normal'
                    ? h(
                        'span',
                        { className: priorityTagClass(card.priority) },
                        t(`tasks.priority.${card.priority}`),
                      )
                    : null,
                  isExternalSandbox
                    ? h('span', { className: 'dfy-tag dfy-tag--sandbox' }, t('tasks.externalSandboxBadge'))
                    : null,
                ),
              )
            }),
          ),

      // Create task modal
      showCreate
        ? h(
            'div',
            {
              className: 'dfy-modal-backdrop',
              onClick: (e: React.MouseEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget && !creating) {
                  setShowCreate(false)
                }
              },
            },
            h(
              'form',
              {
                className: 'dfy-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('tasks.newCard'),
                onSubmit: handleCreateSubmit,
              },
              h(
                'div',
                { className: 'dfy-row-between' },
                h('h3', { className: 'dfy-section-title' }, t('tasks.newCard')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    disabled: creating,
                    onClick: () => setShowCreate(false),
                  },
                  t('tasks.closeModal'),
                ),
              ),
              actionErrorBanner,
              h(
                'label',
                { className: 'dfy-field' },
                h('span', { className: 'dfy-label' }, t('tasks.cardTitleLabel')),
                h('input', {
                  type: 'text',
                  className: 'dfy-input',
                  required: true,
                  value: newTitle,
                  placeholder: t('tasks.cardTitlePlaceholder'),
                  disabled: creating,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) => setNewTitle(e.target.value),
                }),
              ),
              h(
                'label',
                { className: 'dfy-field' },
                h('span', { className: 'dfy-label' }, t('tasks.cardDescriptionLabel')),
                h('textarea', {
                  className: 'dfy-textarea',
                  value: newDesc,
                  placeholder: t('tasks.cardDescriptionPlaceholder'),
                  disabled: creating,
                  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setNewDesc(e.target.value),
                }),
              ),
              h(
                'div',
                { className: 'dfy-form-grid' },
                h(
                  'label',
                  { className: 'dfy-field' },
                  h('span', { className: 'dfy-label' }, t('tasks.cardPriorityLabel')),
                  h(
                    'select',
                    {
                      className: 'dfy-select',
                      value: newPriority,
                      disabled: creating,
                      onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                        setNewPriority(e.target.value as 'low' | 'normal' | 'high'),
                    },
                    h('option', { value: 'low' }, t('tasks.priority.low')),
                    h('option', { value: 'normal' }, t('tasks.priority.normal')),
                    h('option', { value: 'high' }, t('tasks.priority.high')),
                  ),
                ),
                h(
                  'label',
                  { className: 'dfy-field' },
                  h('span', { className: 'dfy-label' }, t('tasks.cardEngineLabel')),
                  h(
                    'select',
                    {
                      className: 'dfy-select',
                      value: newEngine,
                      disabled: creating,
                      onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                        setNewEngine(e.target.value as 'dsh' | 'codex' | 'agy' | 'manual'),
                    },
                    h('option', { value: 'dsh' }, 'dsh'),
                    h('option', { value: 'codex' }, 'codex'),
                    h('option', { value: 'agy' }, 'agy'),
                    h('option', { value: 'manual' }, 'manual'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dfy-field' },
                  h('span', { className: 'dfy-label' }, t('tasks.cardCwdLabel')),
                  h('input', {
                    type: 'text',
                    className: 'dfy-input',
                    value: newCwd,
                    placeholder: t('tasks.cardCwdPlaceholder'),
                    disabled: creating,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setNewCwd(e.target.value),
                  }),
                ),
              ),
              h(
                'div',
                { className: 'dfy-row' },
                h(
                  'button',
                  {
                    type: 'submit',
                    className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                    disabled: creating || !isOwner || newTitle.trim().length === 0,
                  },
                  t('tasks.createSubmit'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    disabled: creating,
                    onClick: () => setShowCreate(false),
                  },
                  t('tasks.cancel'),
                ),
              ),
            ),
          )
        : null,

      // Click-to-open card detail modal
      selectedCard
        ? renderDetailModal({
            card: selectedCard,
            isOwner,
            isBusy: busyCardId === selectedCard.id,
            t,
            dismissReason,
            setDismissReason,
            replyDraft: replyDrafts[selectedCard.id] ?? '',
            setReplyDraft: (val) =>
              setReplyDrafts((prev) => ({ ...prev, [selectedCard.id]: val })),
            dispatchEngine,
            setDispatchEngine,
            dispatchTier,
            setDispatchTier,
            dispatchCwd,
            setDispatchCwd,
            dispatchPrompt,
            setDispatchPrompt,
            followUpDraft,
            setFollowUpDraft,
            detailOutput,
            actionErrorBanner,
            canOpenDshSession,
            latestRun: selectedLatestRun,
            onClose: closeDetailModal,
            onAccept: () =>
              void runCardAction(selectedCard.id, async () => {
                await api.acceptCandidate(selectedCard.id)
              }),
            onDismiss: () =>
              void runCardAction(selectedCard.id, async () => {
                await api.dismissCandidate(selectedCard.id, dismissReason)
                if (mountedRef.current) {
                  closeDetailModal()
                  setDismissReason('')
                }
              }),
            onReply: (answer) =>
              void runCardAction(selectedCard.id, async () => {
                await api.answerTaskQuestion(selectedCard.id, answer)
                if (mountedRef.current) {
                  setReplyDrafts((prev) => ({ ...prev, [selectedCard.id]: '' }))
                }
              }),
            onDispatch: () =>
              void runCardAction(selectedCard.id, async () => {
                const res = await api.dispatchTask(selectedCard.id, {
                  engine: dispatchEngine,
                  permissionTier: dispatchTier,
                  ...(dispatchCwd.trim() ? { cwd: dispatchCwd.trim() } : {}),
                  ...(dispatchPrompt.trim() ? { prompt: dispatchPrompt.trim() } : {}),
                })
                const outcomeErr = resolveDispatchOutcomeError(res)
                if (
                  !outcomeErr &&
                  (res.status === 'running' || res.status === 'queued' || Boolean(res.run?.id))
                ) {
                  const updatedCard: TaskCard = {
                    ...selectedCard,
                    ...(res.card ?? {}),
                    latestRunId: res.run?.id ?? res.card?.latestRunId ?? selectedCard.latestRunId,
                  }
                  void loadDetailRunOutput(updatedCard)
                }
                return outcomeErr
              }),
            onMarkDone: () =>
              void runCardAction(selectedCard.id, async () => {
                await api.patchTask(selectedCard.id, { status: 'done' })
              }),
            onCancel: () =>
              void runCardAction(selectedCard.id, async () => {
                await api.cancelTask(selectedCard.id)
              }),
            onScheduleFollowUp: () =>
              void runCardAction(selectedCard.id, async () => {
                if (!followUpDraft.trim()) return
                await api.patchTask(selectedCard.id, { followUpAt: followUpDraft.trim() })
              }),
            onOpenSession: () => {
              if (selectedLatestRun?.externalRef) {
                store.openStewardSession(selectedLatestRun.externalRef)
              }
            },
          })
        : null,
    )
  }
}

function labelForSource(key: 'agy' | 'codex', t: TranslateFn): string {
  return key === 'agy' ? t('tasks.filters.sourceAgy') : t('tasks.filters.sourceCodex')
}

interface DetailModalProps {
  card: TaskCard
  isOwner: boolean
  isBusy: boolean
  t: TranslateFn
  dismissReason: string
  setDismissReason: (val: string) => void
  replyDraft: string
  setReplyDraft: (val: string) => void
  dispatchEngine: 'dsh' | 'codex' | 'agy'
  setDispatchEngine: (val: 'dsh' | 'codex' | 'agy') => void
  dispatchTier: PermissionTier
  setDispatchTier: (val: PermissionTier) => void
  dispatchCwd: string
  setDispatchCwd: (val: string) => void
  dispatchPrompt: string
  setDispatchPrompt: (val: string) => void
  followUpDraft: string
  setFollowUpDraft: (val: string) => void
  detailOutput: DetailOutputState
  actionErrorBanner: React.ReactElement | null
  canOpenDshSession: boolean
  latestRun: TaskRun | null
  onClose: () => void
  onAccept: () => void
  onDismiss: () => void
  onReply: (answer: string) => void
  onDispatch: () => void
  onMarkDone: () => void
  onCancel: () => void
  onScheduleFollowUp: () => void
  onOpenSession: () => void
}

function renderDetailModal(p: DetailModalProps): React.ReactElement {
  const { card, t, isOwner, isBusy } = p
  const isCandidate = card.status === 'candidate'
  const isExternalSandbox = card.engine === 'codex' || card.engine === 'agy'
  const canDispatch =
    card.status === 'todo' ||
    card.status === 'blocked' ||
    card.status === 'failed' ||
    card.status === 'review'
  const canCancel =
    card.status === 'todo' ||
    card.status === 'running' ||
    card.status === 'waiting_human' ||
    card.status === 'waiting_watch' ||
    card.status === 'blocked' ||
    card.status === 'review'
  const canMarkDone =
    card.status === 'todo' ||
    card.status === 'waiting_human' ||
    card.status === 'waiting_watch' ||
    card.status === 'blocked' ||
    card.status === 'review'
  const isTerminal = TERMINAL_CARD_STATUSES.has(card.status)

  return h(
    'div',
    {
      className: 'dfy-modal-backdrop',
      onClick: (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget) {
          p.onClose()
        }
      },
    },
    h(
      'div',
      {
        className: 'dfy-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': card.title || t('tasks.detailModalTitle'),
      },
      h(
        'div',
        { className: 'dfy-row-between' },
        h('h3', { className: 'dfy-section-title' }, card.title),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
            onClick: p.onClose,
          },
          t('tasks.closeModal'),
        ),
      ),

      p.actionErrorBanner,

      h(
        'div',
        { className: 'dfy-row' },
        h('span', { className: statusTagClass(card.status) }, t(`tasks.status.${card.status}`)),
        h('span', { className: priorityTagClass(card.priority) }, t(`tasks.priority.${card.priority}`)),
        h('span', { className: 'dfy-tag' }, formatEngineLabel(card.engine, t)),
        isExternalSandbox
          ? h('span', { className: 'dfy-tag dfy-tag--sandbox' }, t('tasks.externalSandboxBadge'))
          : null,
      ),

      isExternalSandbox
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'note' },
            t('tasks.externalSandboxNotice', { engine: formatEngineLabel(card.engine, t) }),
          )
        : null,

      h(
        'div',
        { className: 'dfy-card' },
        h('div', null, card.description?.trim() ? card.description : t('tasks.noDescription')),
        card.progressNote ? h('div', { className: 'dfy-muted' }, card.progressNote) : null,
      ),

      h(
        'div',
        { className: 'dfy-meta-grid' },
        h(
          'div',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('tasks.originLabel')),
          h('span', { className: 'dfy-muted' }, t(`tasks.origin.${card.origin}`)),
        ),
        card.cwd
          ? h(
              'div',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('tasks.cardCwdLabel')),
              h('code', { className: 'dfy-muted' }, card.cwd),
            )
          : null,
        card.followUpAt
          ? h(
              'div',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('tasks.followUpLabel')),
              h('span', { className: 'dfy-muted' }, card.followUpAt),
            )
          : null,
      ),

      card.status === 'waiting_human' && card.pendingQuestion?.question
        ? h(
            'div',
            { className: 'dfy-card' },
            h(
              'div',
              null,
              `${t('tasks.pendingQuestionPrefix')}${card.pendingQuestion.question}`,
            ),
            h(
              'div',
              { className: 'dfy-row' },
              h('input', {
                type: 'text',
                className: 'dfy-input',
                style: { flex: 1 },
                value: p.replyDraft,
                placeholder: t('tasks.replyPlaceholder'),
                disabled: !isOwner || isBusy,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                  p.setReplyDraft(e.target.value),
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                  disabled: !isOwner || isBusy || p.replyDraft.trim().length === 0,
                  onClick: () => p.onReply(p.replyDraft.trim()),
                },
                t('tasks.sendReply'),
              ),
            ),
          )
        : null,

      isCandidate
        ? h(
            'div',
            { className: 'dfy-card' },
            h(
              'label',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('tasks.dismissReasonLabel')),
              h('input', {
                type: 'text',
                className: 'dfy-input',
                value: p.dismissReason,
                placeholder: t('tasks.dismissReasonPlaceholder'),
                disabled: !isOwner || isBusy,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                  p.setDismissReason(e.target.value),
              }),
            ),
            h(
              'div',
              { className: 'dfy-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                  disabled: !isOwner || isBusy,
                  onClick: p.onAccept,
                },
                t('tasks.actions.acceptCandidate'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  disabled: !isOwner || isBusy,
                  onClick: p.onDismiss,
                },
                t('tasks.actions.dismissWithReason'),
              ),
            ),
          )
        : null,

      !isCandidate && canDispatch
        ? h(
            'div',
            { className: 'dfy-card' },
            h(
              'div',
              { className: 'dfy-form-grid' },
              h(
                'label',
                { className: 'dfy-field' },
                h('span', { className: 'dfy-label' }, t('tasks.dispatchEngineLabel')),
                h(
                  'select',
                  {
                    className: 'dfy-select',
                    value: p.dispatchEngine,
                    disabled: !isOwner || isBusy,
                    onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                      p.setDispatchEngine(e.target.value as 'dsh' | 'codex' | 'agy'),
                  },
                  h('option', { value: 'dsh' }, 'dsh'),
                  h('option', { value: 'codex' }, 'codex'),
                  h('option', { value: 'agy' }, 'agy'),
                ),
              ),
              h(
                'label',
                { className: 'dfy-field' },
                h('span', { className: 'dfy-label' }, t('tasks.dispatchTierLabel')),
                h(
                  'select',
                  {
                    className: 'dfy-select',
                    value: p.dispatchTier,
                    disabled: !isOwner || isBusy,
                    onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                      p.setDispatchTier(e.target.value as PermissionTier),
                  },
                  h('option', { value: 'readonly' }, t('tasks.dispatchTierReadonly')),
                  h('option', { value: 'workspace-write' }, t('tasks.dispatchTierWrite')),
                ),
              ),
              h(
                'label',
                { className: 'dfy-field' },
                h('span', { className: 'dfy-label' }, t('tasks.cardCwdLabel')),
                h('input', {
                  type: 'text',
                  className: 'dfy-input',
                  value: p.dispatchCwd,
                  placeholder: t('tasks.cardCwdPlaceholder'),
                  disabled: !isOwner || isBusy,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                    p.setDispatchCwd(e.target.value),
                }),
              ),
            ),
            h(
              'label',
              { className: 'dfy-field' },
              h('span', { className: 'dfy-label' }, t('tasks.dispatchPromptLabel')),
              h('textarea', {
                className: 'dfy-textarea',
                value: p.dispatchPrompt,
                placeholder: t('tasks.dispatchPromptPlaceholder'),
                disabled: !isOwner || isBusy,
                onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
                  p.setDispatchPrompt(e.target.value),
              }),
            ),
            h(
              'div',
              { className: 'dfy-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                  disabled: !isOwner || isBusy,
                  onClick: p.onDispatch,
                },
                card.status === 'failed'
                  ? t('tasks.actions.retry')
                  : t('tasks.actions.dispatch'),
              ),
            ),
          )
        : null,

      !isCandidate && (canMarkDone || canCancel || p.canOpenDshSession)
        ? h(
            'div',
            { className: 'dfy-row' },
            canMarkDone
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    disabled: !isOwner || isBusy,
                    onClick: p.onMarkDone,
                  },
                  t('tasks.actions.markDone'),
                )
              : null,
            canCancel
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                    disabled: !isOwner || isBusy,
                    onClick: p.onCancel,
                  },
                  t('tasks.actions.cancel'),
                )
              : null,
            p.canOpenDshSession
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    onClick: p.onOpenSession,
                  },
                  t('tasks.actions.openSession'),
                )
              : null,
          )
        : null,

      !isCandidate && !isTerminal
        ? h(
            'div',
            { className: 'dfy-row' },
            h('input', {
              type: 'text',
              className: 'dfy-input',
              style: { flex: 1 },
              value: p.followUpDraft,
              placeholder: '2026-12-17T09:00:00Z',
              'aria-label': t('tasks.followUpLabel'),
              disabled: !isOwner || isBusy,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                p.setFollowUpDraft(e.target.value),
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                disabled: !isOwner || isBusy || p.followUpDraft.trim().length === 0,
                onClick: p.onScheduleFollowUp,
              },
              t('tasks.actions.scheduleFollowUp'),
            ),
          )
        : null,

      // Run output section
      h(
        'div',
        { className: 'dfy-field' },
        h('span', { className: 'dfy-label' }, t('tasks.latestRunOutput')),
        p.detailOutput.loading
          ? h(
              'div',
              { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
              h('div', { className: 'dfy-progress-bar' }),
            )
          : null,
        p.detailOutput.run
          ? h(
              'div',
              { className: 'dfy-muted' },
              t('tasks.runsSummary', {
                runId: p.detailOutput.run.id,
                engine: p.detailOutput.run.engine,
                status: p.detailOutput.run.status,
              }),
            )
          : null,
        p.detailOutput.error
          ? h(
              'div',
              { className: 'dfy-banner dfy-banner-error', role: 'alert' },
              `${t('common.errorPrefix')}${p.detailOutput.error}`,
            )
          : null,
        !p.detailOutput.loading && !p.detailOutput.error
          ? h(
              'pre',
              { className: 'dfy-output-pre' },
              p.detailOutput.output && p.detailOutput.output.trim().length > 0
                ? p.detailOutput.output
                : t('tasks.outputEmpty'),
            )
          : null,
      ),
    ),
  )
}
