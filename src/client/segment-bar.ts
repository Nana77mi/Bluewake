import * as React from 'react'
import type { StewardSegment } from '../shared/schemas.js'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'
import { WhaleSidebarIcon, type WhaleIconProps } from './icons.js'

const h = React.createElement
const SidebarGlyph = WhaleSidebarIcon as React.FC<WhaleIconProps>

function ChevronDownIcon(): React.ReactElement {
  return h(
    'svg',
    {
      width: 12,
      height: 12,
      viewBox: '0 0 12 12',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
    h('path', { d: 'M 3 4.5 L 6 7.5 L 9 4.5' }),
  )
}

export interface SegmentSlotProps {
  sessionId?: string
}

export function resolveHandoffTargetSegment(
  displayedSegment: StewardSegment | null,
  sortedSegmentsDesc: readonly StewardSegment[],
): StewardSegment | null {
  if (!displayedSegment) return null
  if (displayedSegment.handoffFile) return displayedSegment
  return (
    sortedSegmentsDesc.find((s) => s.seq < displayedSegment.seq && Boolean(s.handoffFile)) ?? null
  )
}

export function createSegmentBar(store: DafeiyuClientStore): React.FC<SegmentSlotProps> {
  return function SegmentBar(props: SegmentSlotProps): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [handoffOpen, setHandoffOpen] = React.useState(false)
    const [handoffText, setHandoffText] = React.useState<string | null>(null)
    const [handoffLoading, setHandoffLoading] = React.useState(false)
    const [handoffError, setHandoffError] = React.useState<string | null>(null)
    const [rotating, setRotating] = React.useState(false)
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
    const sortedSegments = React.useMemo(
      () => [...segments].sort((a, b) => b.seq - a.seq),
      [segments],
    )
    const handoffTarget = React.useMemo(
      () => resolveHandoffTargetSegment(displayedSegment, sortedSegments),
      [displayedSegment, sortedSegments],
    )

    React.useEffect(() => {
      setHandoffOpen(false)
      setHandoffText(null)
      setHandoffError(null)
    }, [displayedSegment?.id])

    React.useEffect(() => {
      if (!handoffOpen) return undefined
      if (!handoffTarget) {
        setHandoffLoading(false)
        setHandoffError(null)
        setHandoffText('')
        return undefined
      }
      const ac = new AbortController()
      setHandoffLoading(true)
      setHandoffError(null)
      api
        .getSegmentHandoff(handoffTarget.id, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return
          setHandoffText(res.markdown)
          setHandoffLoading(false)
        })
        .catch((err) => {
          if (ac.signal.aborted || (err as Error)?.name === 'AbortError') return
          if ((err as { status?: number })?.status === 404) {
            setHandoffText('')
          } else {
            setHandoffError(formatApiError(err))
          }
          setHandoffLoading(false)
        })
      return () => ac.abort()
    }, [handoffOpen, handoffTarget?.id, api])

    if (!snap.bootstrap || !displayedSegment) {
      return null
    }

    const activeSegment = snap.bootstrap.activeSegment
    const isOwner = snap.bootstrap.lease?.isOwner ?? false
    const isArchived =
      displayedSegment.status === 'archived' ||
      (activeSegment !== null && displayedSegment.id !== activeSegment.id)
    const isRotatingState = rotating || displayedSegment.status === 'rotating'
    const runningTasks = snap.bootstrap.counts?.runningTasks ?? 0
    const openAttention = snap.bootstrap.counts?.openAttention ?? 0

    async function handleRotateSegment(): Promise<void> {
      if (!isOwner || isRotatingState) return
      setRotating(true)
      setActionError(null)
      try {
        const res = await api.rotateSegment('manual')
        const latestSnap = store.getSnapshot()
        if (res.segment && latestSnap.bootstrap) {
          const prevSegments = latestSnap.bootstrap.segments ?? []
          const hasSeg = prevSegments.some((s) => s.id === res.segment.id)
          const nextSegments = hasSeg
            ? prevSegments.map((s) =>
                s.id === res.segment.id
                  ? res.segment
                  : s.status === 'active'
                    ? { ...s, status: 'archived' as const }
                    : s,
              )
            : [
                ...prevSegments.map((s) =>
                  s.status === 'active' ? { ...s, status: 'archived' as const } : s,
                ),
                res.segment,
              ]
          store.applyBootstrap({
            ...latestSnap.bootstrap,
            activeSegment: res.segment,
            segments: nextSegments,
          })
        }
        await store.refresh({ force: true })
        if (res.segment?.sessionId) {
          store.openStewardSession(res.segment.sessionId)
        }
      } catch (err) {
        if (mountedRef.current) {
          setActionError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setRotating(false)
        }
      }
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

      handoffOpen
        ? h(
            'div',
            { className: 'dfy-handoff-panel' },
            handoffError
              ? h(
                  'div',
                  { className: 'dfy-banner dfy-banner-error', role: 'alert' },
                  `${t('common.errorPrefix')}${handoffError}`,
                )
              : h(
                  'pre',
                  { className: 'dfy-handoff-pre' },
                  handoffText && handoffText.trim().length > 0
                    ? handoffText
                    : t('segmentBar.handoffEmpty'),
                ),
          )
        : null,

      h(
        'div',
        { className: 'dfy-segment-bar' },
        h(
          'div',
          { className: 'dfy-segment-left' },
          h(
            'span',
            { className: 'dfy-segment-glyph' },
            h(SidebarGlyph, { size: 15, 'aria-hidden': true }),
          ),
          h(
            'span',
            { className: 'dfy-select-inline-wrap' },
            h(
              'select',
              {
                className: 'dfy-select-inline',
                'aria-label': t('segmentBar.segmentSelectLabel'),
                value: displayedSegment.sessionId,
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                  const nextSessionId = e.target.value
                  if (nextSessionId) {
                    store.openStewardSession(nextSessionId)
                  }
                },
              },
              ...sortedSegments.map((seg) =>
                h(
                  'option',
                  { key: seg.id, value: seg.sessionId },
                  `${t('segmentBar.segmentLabel', { seq: seg.seq })}${
                    seg.status === 'archived' ? t('segmentBar.archivedOptionSuffix') : ''
                  }`,
                ),
              ),
            ),
            h('span', { className: 'dfy-select-inline-chevron' }, h(ChevronDownIcon)),
          ),
          runningTasks > 0
            ? h(
                'span',
                { className: 'dfy-pill dfy-pill-accent' },
                h('span', { className: 'dfy-dot dfy-dot-running', 'aria-hidden': true }),
                t('segmentBar.runningTasks', { count: runningTasks }),
              )
            : null,
          openAttention > 0
            ? h(
                'span',
                { className: 'dfy-pill dfy-pill-warning' },
                h('span', { className: 'dfy-dot', 'aria-hidden': true }),
                t('segmentBar.openAttention', { count: openAttention }),
              )
            : null,
        ),
        h(
          'div',
          { className: 'dfy-segment-right' },
          h(
            'button',
            {
              type: 'button',
              className: handoffTarget
                ? 'dfy-btn dfy-btn-ghost dfy-btn-sm'
                : 'dfy-btn dfy-btn-ghost dfy-btn-quiet dfy-btn-sm',
              'aria-expanded': handoffOpen,
              onClick: () => setHandoffOpen((prev) => !prev),
            },
            t('segmentBar.handoffToggle'),
          ),
          h('span', { className: 'dfy-divider-v', 'aria-hidden': true }),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              disabled: !isOwner || isRotatingState,
              onClick: () => void handleRotateSegment(),
            },
            isRotatingState ? t('segmentBar.rotating') : t('segmentBar.startNewSegment'),
          ),
        ),
      ),

      isRotatingState || handoffLoading
        ? h(
            'div',
            {
              className: 'dfy-progress',
              role: 'progressbar',
              'aria-label': isRotatingState ? t('segmentBar.rotating') : t('common.loading'),
            },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,
    )
  }
}
