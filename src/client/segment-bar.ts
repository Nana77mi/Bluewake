import * as React from 'react'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'

const h = React.createElement

export interface SegmentSlotProps {
  sessionId?: string
}

/**
 * Minimal composer-dock notice for Steward sessions. Returns `null` during
 * normal active chatting, rendering only passive-lease, read-only archived,
 * error, in-progress rotation, or a one-click 0-turn proactive setup CTA.
 */
export function createSegmentBar(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function SegmentBar(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [takingOver, setTakingOver] = React.useState(false)
    const [enablingProactive, setEnablingProactive] = React.useState(false)
    const [dismissedInSession, setDismissedInSession] = React.useState(false)
    const [actionError, setActionError] = React.useState<string | null>(null)
    const mountedRef = React.useRef(true)

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [])

    React.useEffect(() => {
      if (props.sessionId && props.sessionId !== snap.activeSessionId) {
        store.setActiveSessionId(props.sessionId)
      }
    }, [props.sessionId, snap.activeSessionId])

    const targetSessionId = props.sessionId ?? snap.activeSessionId
    const segments = snap.bootstrap?.segments ?? []
    const displayedSegment = React.useMemo(
      () => segments.find((s) => s.sessionId === targetSessionId) ?? null,
      [segments, targetSessionId],
    )

    React.useEffect(() => {
      setActionError(null)
    }, [displayedSegment?.id])

    if (!snap.bootstrap || !displayedSegment) {
      return null
    }

    const activeSegment = snap.bootstrap.activeSegment
    const isOwner = snap.bootstrap.lease?.isOwner ?? false
    const isArchived =
      displayedSegment.status === 'archived' ||
      (activeSegment !== null && displayedSegment.id !== activeSegment.id)
    const isRotatingState = displayedSegment.status === 'rotating'

    const enabledSourceCount = Object.values(snap.bootstrap.settings?.enabledSources ?? {}).filter(
      Boolean,
    ).length
    const showProactiveCta =
      isOwner &&
      !isArchived &&
      !isRotatingState &&
      (displayedSegment.turnCount ?? 0) === 0 &&
      enabledSourceCount === 0 &&
      !dismissedInSession

    if (isOwner && !isArchived && !isRotatingState && !actionError && !showProactiveCta) {
      return null
    }

    async function handleTakeOver(): Promise<void> {
      if (takingOver) return
      setTakingOver(true)
      setActionError(null)
      try {
        await api.takeoverLease()
        await store.refresh({ force: true })
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setTakingOver(false)
        }
      }
    }

    async function handleEnableProactive(): Promise<void> {
      if (enablingProactive) return
      setEnablingProactive(true)
      setActionError(null)
      try {
        await api.enableProactive({ sources: ['dsh', 'agy', 'codex'], greet: true })
        await store.refresh({ force: true })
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

    return h(
      'div',
      { className: 'dfy-segment-dock', 'data-segment-id': displayedSegment.id },
      !isOwner
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'status' },
            h(
              'span',
              null,
              t('segmentBar.passiveBanner', { pid: snap.bootstrap.lease?.current?.pid ?? '?' }),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                disabled: takingOver,
                onClick: () => void handleTakeOver(),
              },
              t('settings.takeOver'),
            ),
          )
        : null,

      isArchived
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-archived', role: 'status' },
            h('span', null, t('segmentBar.archivedBanner')),
            activeSegment
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                    onClick: () => store.openStewardSession(activeSegment.sessionId),
                  },
                  t('segmentBar.backToActive'),
                )
              : null,
          )
        : null,

      showProactiveCta
        ? h(
            'div',
            {
              className: 'dfy-segment-bar dfy-cta-strip',
              role: 'region',
              'aria-label': t('segmentBar.proactiveCtaButton'),
            },
            h('span', { className: 'dfy-cta-text' }, t('segmentBar.proactiveCtaPrompt')),
            h(
              'div',
              { className: 'dfy-segment-right' },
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
                  : t('segmentBar.proactiveCtaButton'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-ghost dfy-btn-sm dfy-btn-quiet',
                  disabled: enablingProactive,
                  onClick: () => {
                    setActionError(null)
                    setDismissedInSession(true)
                  },
                },
                t('segmentBar.proactiveCtaDismiss'),
              ),
            ),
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

      isRotatingState
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('segmentBar.rotating') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,
    )
  }
}
