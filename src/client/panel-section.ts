import * as React from 'react'
import type { AttentionItem, TaskCard } from '../shared/schemas.js'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'
import type { SegmentSlotProps } from './segment-bar.js'

const h = React.createElement

export function shouldRenderPanelSection(
  activeCards: readonly TaskCard[],
  attentionItems: readonly AttentionItem[],
): boolean {
  return activeCards.length > 0 || attentionItems.length > 0
}

export function createPanelSection(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function PanelSection(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [activeCards, setActiveCards] = React.useState<TaskCard[]>([])
    const [attention, setAttention] = React.useState<AttentionItem[]>([])
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState<string | null>(null)
    const [busyId, setBusyId] = React.useState<string | null>(null)
    const [answers, setAnswers] = React.useState<Record<string, string>>({})
    const [reloadTick, setReloadTick] = React.useState(0)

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
        api.listTasks({ status: ['running', 'waiting_human', 'blocked'] }, ac.signal),
        api.listAttention('open', ac.signal),
      ])
        .then(([taskRes, attRes]) => {
          if (ac.signal.aborted) return
          setActiveCards(taskRes.tasks ?? [])
          setAttention(attRes.items ?? [])
          setError(null)
          setLoading(false)
        })
        .catch((err) => {
          if ((err as Error)?.name === 'AbortError') return
          setError(formatApiError(err))
          setLoading(false)
        })

      return () => ac.abort()
    }, [isSteward, snap.revision, reloadTick, api])

    if (!isSteward || (!loading && !shouldRenderPanelSection(activeCards, attention))) {
      return null
    }

    if (loading && !shouldRenderPanelSection(activeCards, attention)) {
      return null
    }

    const isOwner = snap.bootstrap?.lease?.isOwner ?? false
    const hasRunning = activeCards.some((c) => c.status === 'running')

    async function resolveItem(
      item: AttentionItem,
      decision: 'allow_once' | 'allow_and_add' | 'deny' | 'dismiss' | 'answer',
      answer?: string,
    ): Promise<void> {
      setBusyId(item.id)
      setError(null)
      try {
        await api.resolveAttention(item.id, {
          decision,
          ...(answer !== undefined ? { answer } : {}),
        })
        if (decision === 'answer') {
          setAnswers((prev) => ({ ...prev, [item.id]: '' }))
        }
        await store.refresh({ force: true })
        setReloadTick((n) => n + 1)
      } catch (err) {
        setError(formatApiError(err))
      } finally {
        setBusyId(null)
      }
    }

    async function cancelCard(cardId: string): Promise<void> {
      setBusyId(cardId)
      setError(null)
      try {
        await api.cancelTask(cardId)
        await store.refresh({ force: true })
        setReloadTick((n) => n + 1)
      } catch (err) {
        setError(formatApiError(err))
      } finally {
        setBusyId(null)
      }
    }

    return h(
      'section',
      { className: 'dfy-panel-section', 'aria-label': t('panelSection.title') },

      hasRunning || busyId !== null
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

      activeCards.length > 0
        ? h(
            'div',
            { className: 'dfy-list' },
            h('div', { className: 'dfy-label' }, t('panelSection.activeTasks')),
            ...activeCards.map((card) =>
              h(
                'div',
                { key: card.id, className: 'dfy-attention-card' },
                h(
                  'div',
                  { className: 'dfy-row-between' },
                  h('strong', null, card.title),
                  h('span', { className: 'dfy-pill' }, t(`tasks.status.${card.status}`)),
                ),
                h(
                  'div',
                  { className: 'dfy-row' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                      disabled: !isOwner || busyId === card.id,
                      onClick: () => void cancelCard(card.id),
                    },
                    t('tasks.actions.cancel'),
                  ),
                ),
              ),
            ),
          )
        : null,

      attention.length > 0
        ? h(
            'div',
            { className: 'dfy-list' },
            h('div', { className: 'dfy-label' }, t('panelSection.pendingItems')),
            ...attention.map((item) => {
              const isBusy = busyId === item.id
              const answerDraft = answers[item.id] ?? ''

              return h(
                'div',
                { key: item.id, className: 'dfy-attention-card' },
                h('strong', null, item.title),
                item.summary ? h('div', { className: 'dfy-muted' }, item.summary) : null,

                item.kind === 'approval'
                  ? h(
                      'div',
                      { className: 'dfy-row' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'allow_once'),
                        },
                        t('panelSection.allowOnce'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'deny'),
                        },
                        t('panelSection.deny'),
                      ),
                    )
                  : null,

                item.kind === 'cwd_allowlist'
                  ? h(
                      'div',
                      { className: 'dfy-row' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'allow_once'),
                        },
                        t('panelSection.allowOnce'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'allow_and_add'),
                        },
                        t('panelSection.allowAndAdd'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'deny'),
                        },
                        t('panelSection.deny'),
                      ),
                    )
                  : null,

                item.kind === 'question'
                  ? h(
                      'div',
                      { className: 'dfy-list' },
                      h('input', {
                        type: 'text',
                        className: 'dfy-input',
                        value: answerDraft,
                        placeholder: t('panelSection.answerPlaceholder'),
                        disabled: !isOwner || isBusy,
                        onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                          setAnswers((prev) => ({ ...prev, [item.id]: e.target.value })),
                      }),
                      h(
                        'div',
                        { className: 'dfy-row' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                            disabled: !isOwner || isBusy || answerDraft.trim().length === 0,
                            onClick: () => void resolveItem(item, 'answer', answerDraft.trim()),
                          },
                          t('panelSection.sendReply'),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dfy-btn dfy-btn-sm',
                            disabled: !isOwner || isBusy,
                            onClick: () => void resolveItem(item, 'dismiss'),
                          },
                          t('panelSection.dismiss'),
                        ),
                      ),
                    )
                  : null,

                item.kind === 'watcher_auto_upgrade'
                  ? h(
                      'div',
                      { className: 'dfy-row' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'allow_once'),
                        },
                        t('panelSection.approveUpgrade'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'deny'),
                        },
                        t('panelSection.denyUpgrade'),
                      ),
                    )
                  : null,

                item.kind !== 'approval' &&
                item.kind !== 'cwd_allowlist' &&
                item.kind !== 'question' &&
                item.kind !== 'watcher_auto_upgrade'
                  ? h(
                      'div',
                      { className: 'dfy-row' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void resolveItem(item, 'dismiss'),
                        },
                        t('panelSection.dismiss'),
                      ),
                    )
                  : null,
              )
            }),
          )
        : null,
    )
  }
}
