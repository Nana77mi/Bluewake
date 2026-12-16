import * as React from 'react'
import type { DailyRecap } from '../shared/schemas.js'
import {
  DafeiyuApiError,
  formatApiError,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type ReadRecapResponse,
  type SinkConnectionView,
} from './api.js'
import type { SegmentSlotProps } from './segment-bar.js'

const h = React.createElement

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError')
}

function formatTodayInTimezone(timezone: string | undefined): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date())
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    const day = parts.find((p) => p.type === 'day')?.value
    if (year && month && day) {
      return `${year}-${month}-${day}`
    }
  } catch {
    // Fallback to UTC ISO slice if Intl timezone is unsupported
  }
  return new Date().toISOString().slice(0, 10)
}

function sumRecapItems(recap: DailyRecap): number {
  return Object.values(recap.itemCounts ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
}

function buildSourceChips(recap: DailyRecap | null): string[] {
  if (!recap) return []
  const counts = recap.itemCounts ?? {}
  const sources = recap.sourcesUsed ?? Object.keys(counts)
  const seen = new Set<string>()
  const chips: string[] = []
  for (const src of sources) {
    if (seen.has(src)) continue
    seen.add(src)
    const count = counts[src]
    chips.push(count !== undefined ? `${src}: ${count}` : src)
  }
  return chips
}

/**
 * Daily recaps split-pane tab (`conversation.view`, `order: 40`): left date rail
 * with edited/observe indicators and item counts; right plain-text Markdown viewer/editor,
 * safe regeneration with `.snapshots/` overwrite confirmation, and markdown export.
 */
export function createRecapsView(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function RecapsView(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [recaps, setRecaps] = React.useState<DailyRecap[]>([])
    const [exportConnections, setExportConnections] = React.useState<SinkConnectionView[]>([])
    const [selectedDate, setSelectedDate] = React.useState<string | null>(null)
    const [selectedExportConnId, setSelectedExportConnId] = React.useState<string>('')
    const [detail, setDetail] = React.useState<ReadRecapResponse | null>(null)

    const [listLoading, setListLoading] = React.useState(true)
    const [detailLoading, setDetailLoading] = React.useState(false)
    const [loadError, setLoadError] = React.useState<string | null>(null)
    const [actionError, setActionError] = React.useState<string | null>(null)
    const [actionNotice, setActionNotice] = React.useState<string | null>(null)

    const [isEditing, setIsEditing] = React.useState(false)
    const [draftMarkdown, setDraftMarkdown] = React.useState('')
    const [savingEdit, setSavingEdit] = React.useState(false)
    const [regenerating, setRegenerating] = React.useState(false)
    const [exporting, setExporting] = React.useState(false)
    const [confirmOverwriteOpen, setConfirmOverwriteOpen] = React.useState(false)

    const [reloadTick, setReloadTick] = React.useState(0)
    const [detailReloadTick, setDetailReloadTick] = React.useState(0)
    const mountedRef = React.useRef(true)
    const readAbortRef = React.useRef<AbortController | null>(null)
    const selectedDateRef = React.useRef<string | null>(selectedDate)
    selectedDateRef.current = selectedDate

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
        readAbortRef.current?.abort()
        readAbortRef.current = null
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

    const todayDate = formatTodayInTimezone(snap.bootstrap?.settings?.timezone)

    React.useEffect(() => {
      if (!isSteward) return undefined
      const ac = new AbortController()
      setListLoading(true)

      Promise.all([
        api.listRecaps(ac.signal),
        api.listSinkConnections(ac.signal).catch((err) => {
          if (isAbortLikeError(err, ac.signal)) throw err
          return { connections: [] as SinkConnectionView[] }
        }),
      ])
        .then(([recapRes, connRes]) => {
          if (ac.signal.aborted || !mountedRef.current) return
          const loadedRecaps = Array.isArray(recapRes?.recaps) ? recapRes.recaps : []
          const mdConnections = (Array.isArray(connRes?.connections) ? connRes.connections : []).filter(
            (c) => c.sinkId === 'markdown-export' && c.enabled !== false,
          )
          setRecaps(loadedRecaps)
          setExportConnections(mdConnections)
          setSelectedExportConnId((prev) =>
            prev && mdConnections.some((c) => c.id === prev) ? prev : (mdConnections[0]?.id ?? ''),
          )
          setSelectedDate((prev) => prev ?? loadedRecaps[0]?.date ?? todayDate)
          setLoadError(null)
          setListLoading(false)
        })
        .catch((err) => {
          if (isAbortLikeError(err, ac.signal) || !mountedRef.current) return
          setLoadError(formatApiError(err))
          setListLoading(false)
        })

      return () => ac.abort()
    }, [isSteward, snap.revision, reloadTick, api, todayDate])

    React.useEffect(() => {
      if (!isSteward || !selectedDate) return undefined
      readAbortRef.current?.abort()
      const ac = new AbortController()
      readAbortRef.current = ac
      setDetailLoading(true)
      setIsEditing(false)
      setConfirmOverwriteOpen(false)

      api
        .readRecap(selectedDate, ac.signal)
        .then((res) => {
          if (ac.signal.aborted || !mountedRef.current || readAbortRef.current !== ac) return
          setDetail(res)
          setDraftMarkdown(res.markdown ?? '')
          setLoadError(null)
          setDetailLoading(false)
        })
        .catch((err) => {
          if (isAbortLikeError(err, ac.signal) || !mountedRef.current || readAbortRef.current !== ac) {
            return
          }
          setLoadError(formatApiError(err))
          setDetailLoading(false)
        })
        .finally(() => {
          if (readAbortRef.current === ac) {
            readAbortRef.current = null
          }
        })

      return () => ac.abort()
    }, [isSteward, selectedDate, detailReloadTick, api])

    React.useEffect(() => {
      if (!confirmOverwriteOpen) return undefined
      if (typeof window === 'undefined') return undefined
      const onKeyDown = (evt: KeyboardEvent) => {
        if (evt.key === 'Escape' && !regenerating) {
          setConfirmOverwriteOpen(false)
          setActionError(null)
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [confirmOverwriteOpen, regenerating])

    if (!isSteward) {
      return null
    }

    const isOwner = snap.bootstrap?.lease?.isOwner ?? false
    const isBusy = savingEdit || regenerating || exporting
    const hasTodayRecap = recaps.some((r) => r.date === todayDate)
    const activeDate = selectedDate ?? recaps[0]?.date ?? todayDate

    function selectDate(date: string): void {
      if (date === activeDate) return
      setActionError(null)
      setActionNotice(null)
      setIsEditing(false)
      setConfirmOverwriteOpen(false)
      setSelectedDate(date)
    }

    async function handleSaveEdit(): Promise<void> {
      if (!isOwner || isBusy || !activeDate) return
      setSavingEdit(true)
      setActionError(null)
      setActionNotice(null)
      try {
        const res = await api.saveRecapEdit(activeDate, draftMarkdown)
        if (mountedRef.current) {
          setIsEditing(false)
          setActionNotice(t('recaps.savedNotice', { diffPath: res.diffPath }))
        }
        setDetailReloadTick((n) => n + 1)
        setReloadTick((n) => n + 1)
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setSavingEdit(false)
        }
      }
    }

    async function executeRegenerate(date: string, confirmOverwrite: boolean): Promise<void> {
      if (!isOwner || isBusy) return
      setRegenerating(true)
      setActionError(null)
      setActionNotice(null)
      try {
        const res = await api.regenerateRecap(
          date,
          confirmOverwrite ? { confirmOverwrite: true } : undefined,
        )
        if (mountedRef.current) {
          setConfirmOverwriteOpen(false)
          setIsEditing(false)
          if (selectedDateRef.current === date || !selectedDateRef.current) {
            setSelectedDate(date)
            setDetail((prev) => ({
              date,
              recap: res.recap ?? prev?.recap ?? null,
              markdown: res.markdown ?? '',
              canRegenerate: prev?.canRegenerate ?? true,
            }))
            setDraftMarkdown(res.markdown ?? '')
          }
        }
        setReloadTick((n) => n + 1)
        setDetailReloadTick((n) => n + 1)
      } catch (err) {
        if (!mountedRef.current) return
        if (err instanceof DafeiyuApiError && err.status === 409 && err.code === 'recap_user_edited') {
          setConfirmOverwriteOpen(true)
        } else if (
          err instanceof DafeiyuApiError &&
          err.status === 409 &&
          err.code === 'activity_expired'
        ) {
          setConfirmOverwriteOpen(false)
          setActionError(t('recaps.conflictExpired'))
        } else {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setRegenerating(false)
        }
      }
    }

    function handleRegenerateClick(): void {
      if (!isOwner || isBusy || (detail !== null && !detail.canRegenerate)) return
      if (detail?.recap?.userEdited === true) {
        setActionError(null)
        setConfirmOverwriteOpen(true)
        return
      }
      void executeRegenerate(activeDate, false)
    }

    async function handleExport(): Promise<void> {
      if (!isOwner || isBusy || exportConnections.length === 0) return
      const connId = selectedExportConnId || exportConnections[0]?.id
      if (!connId) return
      setExporting(true)
      setActionError(null)
      setActionNotice(null)
      try {
        await api.exportRecap(activeDate, { connectionId: connId })
        if (mountedRef.current) {
          setActionNotice(t('recaps.exportedNotice', { date: activeDate }))
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setExporting(false)
        }
      }
    }

    const activeRecap = detail?.recap ?? recaps.find((r) => r.date === activeDate) ?? null
    const canRegenerate = detail ? detail.canRegenerate : activeDate === todayDate
    const sourceChips = buildSourceChips(activeRecap)
    const hasMarkdownOrRecap = Boolean(activeRecap || (detail?.markdown && detail.markdown.trim()))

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
          h('h2', { className: 'dfy-title' }, t('recaps.title')),
          h('p', { className: 'dfy-subtitle' }, t('recaps.subtitle')),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
            disabled: listLoading || detailLoading,
            onClick: () => {
              setReloadTick((n) => n + 1)
              setDetailReloadTick((n) => n + 1)
            },
          },
          t('common.refresh'),
        ),
      ),

      listLoading || detailLoading || isBusy
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,

      !confirmOverwriteOpen ? actionErrorBanner : null,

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

      h(
        'div',
        { className: 'dfy-split-pane' },

        // Left date rail
        h(
          'aside',
          { className: 'dfy-split-list', 'aria-label': t('recaps.selectDate') },
          !hasTodayRecap
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                  disabled: !isOwner || isBusy,
                  onClick: () => {
                    setSelectedDate(todayDate)
                    void executeRegenerate(todayDate, false)
                  },
                },
                t('recaps.actions.generateToday'),
              )
            : null,
          recaps.length === 0 && !listLoading
            ? h('div', { className: 'dfy-muted' }, t('recaps.empty'))
            : null,
          ...recaps.map((recap) => {
            const totalItems = sumRecapItems(recap)
            const isSelected = recap.date === activeDate
            return h(
              'button',
              {
                key: recap.date,
                type: 'button',
                'aria-current': isSelected ? 'date' : undefined,
                className: isSelected
                  ? 'dfy-list-row-btn dfy-list-row-btn--active'
                  : 'dfy-list-row-btn',
                onClick: () => selectDate(recap.date),
              },
              h(
                'div',
                { className: 'dfy-row-between' },
                h('strong', null, recap.date),
                h(
                  'span',
                  { className: 'dfy-muted' },
                  t('recaps.itemCountSummary', { count: totalItems }),
                ),
              ),
              recap.userEdited || recap.mode === 'observe'
                ? h(
                    'div',
                    { className: 'dfy-row' },
                    recap.userEdited
                      ? h('span', { className: 'dfy-tag dfy-tag--warn' }, t('recaps.badgeUserEdited'))
                      : null,
                    recap.mode === 'observe'
                      ? h('span', { className: 'dfy-tag dfy-tag--accent' }, t('watchers.mode.observe'))
                      : null,
                  )
                : null,
            )
          }),
        ),

        // Right detail pane
        h(
          'section',
          { className: 'dfy-split-detail' },
          h(
            'div',
            { className: 'dfy-card' },
            h(
              'div',
              { className: 'dfy-row-between' },
              h(
                'div',
                { className: 'dfy-row' },
                h('h3', { className: 'dfy-section-title' }, activeDate),
                activeRecap?.userEdited
                  ? h('span', { className: 'dfy-tag dfy-tag--warn' }, t('recaps.badgeUserEdited'))
                  : null,
                activeRecap?.mode === 'observe'
                  ? h('span', { className: 'dfy-tag dfy-tag--accent' }, t('watchers.mode.observe'))
                  : null,
              ),
              h(
                'div',
                { className: 'dfy-row' },
                !isEditing
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dfy-btn dfy-btn-sm',
                        disabled: !isOwner || isBusy,
                        onClick: () => {
                          setActionError(null)
                          setActionNotice(null)
                          setDraftMarkdown(detail?.markdown ?? '')
                          setIsEditing(true)
                        },
                      },
                      t('recaps.actions.edit'),
                    )
                  : h(
                      'div',
                      { className: 'dfy-row' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                          disabled: !isOwner || isBusy,
                          onClick: () => void handleSaveEdit(),
                        },
                        savingEdit ? t('recaps.actions.saving') : t('recaps.actions.saveEdit'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                          disabled: savingEdit,
                          onClick: () => {
                            setIsEditing(false)
                            setDraftMarkdown(detail?.markdown ?? '')
                          },
                        },
                        t('recaps.actions.cancelEdit'),
                      ),
                    ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    disabled: !isOwner || isBusy || !canRegenerate,
                    title: !canRegenerate ? t('recaps.conflictExpired') : undefined,
                    onClick: handleRegenerateClick,
                  },
                  regenerating
                    ? t('recaps.actions.regenerating')
                    : activeRecap
                      ? t('recaps.actions.regenerate')
                      : t('recaps.actions.generateNow'),
                ),
                exportConnections.length > 1
                  ? h(
                      'select',
                      {
                        className: 'dfy-select',
                        'aria-label': t('recaps.actions.export'),
                        value: selectedExportConnId,
                        disabled: !isOwner || isBusy,
                        onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                          setSelectedExportConnId(e.target.value),
                      },
                      ...exportConnections.map((conn) =>
                        h('option', { key: conn.id, value: conn.id }, conn.label),
                      ),
                    )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    disabled:
                      !isOwner || isBusy || exportConnections.length === 0 || !hasMarkdownOrRecap,
                    title: exportConnections.length === 0 ? t('recaps.noExportSink') : undefined,
                    onClick: () => void handleExport(),
                  },
                  exporting ? t('recaps.actions.exporting') : t('recaps.actions.export'),
                ),
              ),
            ),

            activeRecap
              ? h(
                  'div',
                  { className: 'dfy-row' },
                  h(
                    'span',
                    { className: 'dfy-muted' },
                    t('recaps.generatedAt', { time: activeRecap.generatedAt }),
                  ),
                  activeRecap.editedAt
                    ? h(
                        'span',
                        { className: 'dfy-muted' },
                        t('recaps.editedAt', { time: activeRecap.editedAt }),
                      )
                    : null,
                )
              : null,

            sourceChips.length > 0
              ? h(
                  'div',
                  { className: 'dfy-row' },
                  ...sourceChips.map((chip) => h('span', { key: chip, className: 'dfy-tag' }, chip)),
                )
              : null,

            !canRegenerate
              ? h('p', { className: 'dfy-muted' }, t('recaps.conflictExpired'))
              : null,

            exportConnections.length === 0
              ? h('p', { className: 'dfy-muted' }, t('recaps.noExportSink'))
              : null,
          ),

          detailLoading
            ? h('div', { className: 'dfy-card dfy-muted' }, t('recaps.loading'))
            : isEditing
              ? h('textarea', {
                  className: 'dfy-code-editor',
                  'aria-label': activeDate,
                  value: draftMarkdown,
                  disabled: savingEdit,
                  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setDraftMarkdown(e.target.value),
                })
              : detail?.markdown && detail.markdown.trim().length > 0
                ? h('pre', { className: 'dfy-output-pre' }, detail.markdown)
                : h('div', { className: 'dfy-card dfy-muted' }, t('recaps.emptyMarkdown')),
        ),
      ),

      // Overwrite confirmation modal when userEdited === true
      confirmOverwriteOpen
        ? h(
            'div',
            {
              className: 'dfy-modal-backdrop',
              onClick: (e: React.MouseEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget && !regenerating) {
                  setConfirmOverwriteOpen(false)
                }
              },
            },
            h(
              'div',
              {
                className: 'dfy-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('recaps.confirmOverwriteTitle'),
              },
              h(
                'div',
                { className: 'dfy-row-between' },
                h('h3', { className: 'dfy-section-title' }, t('recaps.confirmOverwriteTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    disabled: regenerating,
                    onClick: () => {
                      setConfirmOverwriteOpen(false)
                      setActionError(null)
                    },
                  },
                  t('common.close'),
                ),
              ),
              actionErrorBanner,
              h('p', { className: 'dfy-muted' }, t('recaps.conflictUserEdited')),
              h('p', { className: 'dfy-muted' }, t('recaps.confirmOverwriteBody')),
              h(
                'div',
                { className: 'dfy-row' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-danger dfy-btn-sm',
                    disabled: !isOwner || regenerating,
                    onClick: () => void executeRegenerate(activeDate, true),
                  },
                  regenerating
                    ? t('recaps.actions.regenerating')
                    : t('recaps.actions.confirmOverwrite'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    disabled: regenerating,
                    onClick: () => {
                      setConfirmOverwriteOpen(false)
                      setActionError(null)
                    },
                  },
                  t('common.cancel'),
                ),
              ),
            ),
          )
        : null,
    )
  }
}
