import * as React from 'react'
import type { TaskCard, TaskRun } from '../shared/schemas.js'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'
import type { SegmentSlotProps } from './segment-bar.js'

const h = React.createElement

export type TaskFilterKey =
  | 'all'
  | 'candidate'
  | 'active'
  | 'waitingHuman'
  | 'waitingWatch'
  | 'completed'

const ACTIVE_FILTER_STATUSES = new Set(['todo', 'running', 'blocked', 'review'])
const COMPLETED_FILTER_STATUSES = new Set(['done', 'failed', 'cancelled'])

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

export function resolveDispatchOutcomeError(res: {
  status: string
  reason?: string
}): string | null {
  if (res.status !== 'rejected') return null
  return res.reason?.trim() || 'Task dispatch rejected'
}

function statusPillClass(status: TaskCard['status']): string {
  switch (status) {
    case 'running':
      return 'dfy-pill dfy-pill-accent'
    case 'waiting_human':
    case 'blocked':
    case 'review':
      return 'dfy-pill dfy-pill-warning'
    case 'failed':
      return 'dfy-pill dfy-pill-danger'
    case 'done':
      return 'dfy-pill dfy-pill-success'
    default:
      return 'dfy-pill'
  }
}

interface OutputModalState {
  open: boolean
  loading: boolean
  error: string | null
  run: TaskRun | null
  output: string
}

const INITIAL_MODAL_STATE: OutputModalState = {
  open: false,
  loading: false,
  error: null,
  run: null,
  output: '',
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
    const [filter, setFilter] = React.useState<TaskFilterKey>('all')
    const [showCreate, setShowCreate] = React.useState(false)
    const [newTitle, setNewTitle] = React.useState('')
    const [newDesc, setNewDesc] = React.useState('')
    const [newPriority, setNewPriority] = React.useState<'low' | 'normal' | 'high'>('normal')
    const [newEngine, setNewEngine] = React.useState<'dsh' | 'codex' | 'agy' | 'manual'>('dsh')
    const [newCwd, setNewCwd] = React.useState(
      () => snap.bootstrap?.settings?.allowlistRoots?.[0] ?? '',
    )
    const [creating, setCreating] = React.useState(false)
    const [busyCardId, setBusyCardId] = React.useState<string | null>(null)
    const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({})
    const [outputModal, setOutputModal] = React.useState<OutputModalState>(INITIAL_MODAL_STATE)
    const [reloadTick, setReloadTick] = React.useState(0)
    const outputAbortRef = React.useRef<AbortController | null>(null)

    React.useEffect(() => {
      return () => {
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

    React.useEffect(() => {
      if (!outputModal.open || typeof window === 'undefined') return undefined
      const onKeyDown = (evt: KeyboardEvent) => {
        if (evt.key === 'Escape') {
          setOutputModal(INITIAL_MODAL_STATE)
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [outputModal.open])

    const visibleCards = React.useMemo(() => filterTaskCards(cards, filter), [cards, filter])

    if (!isSteward) {
      return null
    }

    const isOwner = snap.bootstrap?.lease?.isOwner ?? false
    const hasRunningCard = cards.some((c) => c.status === 'running')

    async function runCardAction(
      cardId: string,
      fn: () => Promise<string | null | void>,
    ): Promise<void> {
      setBusyCardId(cardId)
      setActionError(null)
      try {
        const outcomeError = await fn()
        await store.refresh({ force: true })
        setReloadTick((n) => n + 1)
        if (outcomeError) {
          setActionError(outcomeError)
        }
      } catch (err) {
        setActionError(formatApiError(err))
      } finally {
        setBusyCardId(null)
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
        setNewTitle('')
        setNewDesc('')
        setShowCreate(false)
        await store.refresh({ force: true })
        setReloadTick((n) => n + 1)
      } catch (err) {
        setActionError(formatApiError(err))
      } finally {
        setCreating(false)
      }
    }

    async function handleViewOutput(card: TaskCard): Promise<void> {
      outputAbortRef.current?.abort()
      const ac = new AbortController()
      outputAbortRef.current = ac
      setOutputModal({
        open: true,
        loading: true,
        error: null,
        run: null,
        output: '',
      })
      try {
        let runId = card.latestRunId
        if (!runId) {
          const runsRes = await api.listTaskRuns(card.id, ac.signal)
          const latest = runsRes.runs[runsRes.runs.length - 1]
          runId = latest?.id
        }
        if (ac.signal.aborted) return
        if (!runId) {
          setOutputModal({
            open: true,
            loading: false,
            error: null,
            run: null,
            output: '',
          })
          return
        }
        const out = await api.getRunOutput(runId, ac.signal)
        if (ac.signal.aborted) return
        setOutputModal({
          open: true,
          loading: false,
          error: null,
          run: out.run,
          output: out.output,
        })
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || ac.signal.aborted) return
        setOutputModal({
          open: true,
          loading: false,
          error: formatApiError(err),
          run: null,
          output: '',
        })
      }
    }

    const filterOptions: Array<{ key: TaskFilterKey; label: string }> = [
      { key: 'all', label: t('tasks.filters.all') },
      { key: 'candidate', label: t('tasks.filters.candidate') },
      { key: 'active', label: t('tasks.filters.active') },
      { key: 'waitingHuman', label: t('tasks.filters.waitingHuman') },
      { key: 'waitingWatch', label: t('tasks.filters.waitingWatch') },
      { key: 'completed', label: t('tasks.filters.completed') },
    ]

    return h(
      'div',
      { className: 'dfy-tasks-view' },
      h(
        'div',
        { className: 'dfy-row-between' },
        h('h2', { className: 'dfy-title' }, t('tasks.title')),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
            disabled: !isOwner,
            onClick: () => setShowCreate((prev) => !prev),
          },
          showCreate ? t('tasks.cancel') : t('tasks.newCard'),
        ),
      ),

      loading || creating || hasRunningCard || busyCardId !== null
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,

      actionError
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
        : null,

      loadError
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${loadError}`,
          )
        : null,

      showCreate
        ? h(
            'form',
            { className: 'dfy-card', onSubmit: handleCreateSubmit },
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
              { className: 'dfy-grid-2' },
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
          )
        : null,

      h(
        'div',
        { className: 'dfy-filter-bar', role: 'tablist', 'aria-label': t('tasks.title') },
        ...filterOptions.map((opt) =>
          h(
            'button',
            {
              key: opt.key,
              type: 'button',
              role: 'tab',
              'aria-selected': filter === opt.key,
              className: filter === opt.key ? 'dfy-chip dfy-chip-active' : 'dfy-chip',
              onClick: () => setFilter(opt.key),
            },
            opt.label,
          ),
        ),
      ),

      visibleCards.length === 0
        ? h('div', { className: 'dfy-card dfy-muted' }, t('tasks.empty'))
        : h(
            'div',
            { className: 'dfy-list' },
            ...visibleCards.map((card) => {
              const cardRuns = runsByCardId[card.id] ?? []
              const latestRun =
                cardRuns.find((r) => r.id === card.latestRunId) ?? cardRuns[cardRuns.length - 1]
              const canOpenDshSession = Boolean(
                card.engine === 'dsh' &&
                  latestRun &&
                  latestRun.engine === 'dsh' &&
                  latestRun.externalRef &&
                  !latestRun.sessionPruned,
              )
              const isBusy = busyCardId === card.id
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
              const isExternalSandbox = card.engine === 'codex' || card.engine === 'agy'
              const draft = replyDrafts[card.id] ?? ''

              return h(
                'article',
                { key: card.id, className: 'dfy-task-card' },
                h(
                  'div',
                  { className: 'dfy-row-between' },
                  h('strong', null, card.title),
                  h(
                    'div',
                    { className: 'dfy-row' },
                    h('span', { className: statusPillClass(card.status) }, t(`tasks.status.${card.status}`)),
                    h('span', { className: 'dfy-pill' }, t(`tasks.priority.${card.priority}`)),
                    h('span', { className: 'dfy-pill' }, card.engine),
                    isExternalSandbox
                      ? h('span', { className: 'dfy-pill dfy-pill-warning' }, t('tasks.externalSandboxBadge'))
                      : null,
                  ),
                ),

                card.description
                  ? h('div', { className: 'dfy-muted' }, card.description)
                  : null,

                card.cwd
                  ? h('div', { className: 'dfy-muted' }, h('code', null, card.cwd))
                  : null,

                card.progressNote
                  ? h('div', { className: 'dfy-muted' }, card.progressNote)
                  : null,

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
                          value: draft,
                          placeholder: t('tasks.replyPlaceholder'),
                          disabled: !isOwner || isBusy,
                          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                            setReplyDrafts((prev) => ({ ...prev, [card.id]: e.target.value })),
                        }),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                            disabled: !isOwner || isBusy || draft.trim().length === 0,
                            onClick: () =>
                              void runCardAction(card.id, async () => {
                                await api.answerTaskQuestion(card.id, draft.trim())
                                setReplyDrafts((prev) => ({ ...prev, [card.id]: '' }))
                              }),
                          },
                          t('tasks.sendReply'),
                        ),
                      ),
                    )
                  : null,

                h(
                  'div',
                  { className: 'dfy-row' },
                  card.status === 'candidate'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () =>
                            void runCardAction(card.id, async () => {
                              await api.acceptCandidate(card.id)
                            }),
                        },
                        t('tasks.actions.acceptCandidate'),
                      )
                    : null,
                  card.status === 'candidate'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () =>
                            void runCardAction(card.id, async () => {
                              await api.dismissCandidate(card.id)
                            }),
                        },
                        t('tasks.actions.dismissCandidate'),
                      )
                    : null,
                  canDispatch
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () =>
                            void runCardAction(card.id, async () => {
                              const res = await api.dispatchTask(card.id)
                              return resolveDispatchOutcomeError(res)
                            }),
                        },
                        card.status === 'failed'
                          ? t('tasks.actions.retry')
                          : t('tasks.actions.dispatch'),
                      )
                    : null,
                  canMarkDone
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () =>
                            void runCardAction(card.id, async () => {
                              await api.patchTask(card.id, { status: 'done' })
                            }),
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
                          onClick: () =>
                            void runCardAction(card.id, async () => {
                              await api.cancelTask(card.id)
                            }),
                        },
                        t('tasks.actions.cancel'),
                      )
                    : null,
                  card.latestRunId
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          onClick: () => void handleViewOutput(card),
                        },
                        t('tasks.actions.viewOutput'),
                      )
                    : null,
                  canOpenDshSession && latestRun?.externalRef
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          onClick: () => store.openStewardSession(latestRun.externalRef!),
                        },
                        t('tasks.actions.openSession'),
                      )
                    : null,
                ),
              )
            }),
          ),

      outputModal.open
        ? h(
            'div',
            {
              className: 'dfy-modal-backdrop',
              onClick: (e: React.MouseEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget) {
                  setOutputModal(INITIAL_MODAL_STATE)
                }
              },
            },
            h(
              'div',
              {
                className: 'dfy-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('tasks.outputModalTitle'),
              },
              h(
                'div',
                { className: 'dfy-row-between' },
                h('h3', { className: 'dfy-section-title' }, t('tasks.outputModalTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    onClick: () => setOutputModal(INITIAL_MODAL_STATE),
                  },
                  t('tasks.closeModal'),
                ),
              ),
              outputModal.loading
                ? h(
                    'div',
                    { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
                    h('div', { className: 'dfy-progress-bar' }),
                  )
                : null,
              outputModal.run
                ? h(
                    'div',
                    { className: 'dfy-muted' },
                    t('tasks.runsSummary', {
                      runId: outputModal.run.id,
                      engine: outputModal.run.engine,
                      status: outputModal.run.status,
                    }),
                  )
                : null,
              outputModal.error
                ? h(
                    'div',
                    { className: 'dfy-banner dfy-banner-error', role: 'alert' },
                    `${t('common.errorPrefix')}${outputModal.error}`,
                  )
                : null,
              !outputModal.loading && !outputModal.error
                ? h(
                    'pre',
                    { className: 'dfy-output-pre' },
                    outputModal.output && outputModal.output.trim().length > 0
                      ? outputModal.output
                      : t('tasks.outputEmpty'),
                  )
                : null,
            ),
          )
        : null,
    )
  }
}
