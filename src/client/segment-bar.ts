import * as React from 'react'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'

const h = React.createElement

export interface SegmentSlotProps {
  sessionId?: string
}

/**
 * Minimal composer-dock notice for Steward sessions. Returns `null` during
 * normal active chatting (historical segments are browsed directly inside the
 * Dafeiyu workspace in DSH's sidebar, and rotation stays automatic), rendering
 * only passive-lease, read-only archived, error, or in-progress rotation notices.
 */
export function createSegmentBar(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function SegmentBar(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [takingOver, setTakingOver] = React.useState(false)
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

    if (isOwner && !isArchived && !isRotatingState && !actionError) {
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

      actionError
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${actionError}`,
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
