import * as React from 'react'
import { M3_DEFAULTS } from '../shared/constants.js'
import { useDafeiyuStore, type DafeiyuClientStore } from './api.js'
import {
  clampPanelWidth,
  createCompanionPanel,
  type CompanionPanelTabComponents,
} from './companion-panel.js'
import { createCompanionViews, type CompanionOptionalContext } from './companion-views.js'

const h = React.createElement

export const COMPANION_CONVERSATION_SLOT = 'dafeiyu.companion.conversation'

export interface RetainedSessionHandleLike {
  id?: string
  sessionId?: string
  isRunning?: boolean
  running?: boolean
  busy?: boolean
  streaming?: boolean
  status?: string
  getSnapshot?: () => {
    status?: string
    phase?: string
    running?: boolean
    isRunning?: boolean
    streaming?: boolean
    busy?: boolean
  }
  cancel?: () => unknown
  abort?: () => unknown
  stop?: () => unknown
  release?: () => void
  dispose?: () => void
}

export interface CompanionSessionsServiceLike {
  list?: {
    getSnapshot?: () => { byId?: Record<string, unknown> } | unknown[]
    subscribe?: (listener: () => void) => (() => void) | void
  }
  retain?: (
    sessionId: string,
    opts?: { source: string; facets?: { conversation?: boolean } },
  ) => RetainedSessionHandleLike | (() => void) | undefined
  cancel?: (sessionId: string) => unknown
  abort?: (sessionId: string) => unknown
  stop?: (sessionId: string) => unknown
}

export interface CompanionMainSlotProps {
  SessionProvider?: React.ComponentType<{ session: unknown; children?: React.ReactNode }>
  renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode
  renderFactorySlot?: (
    name: string,
    props: Record<string, unknown>,
    opts?: Record<string, unknown>,
  ) => React.ReactNode
}

export interface CompanionConversationSlotProps {
  openWorkspace?: (target?: string) => void
  renderFactorySlot?: (
    name: string,
    props: Record<string, unknown>,
    opts?: Record<string, unknown>,
  ) => React.ReactNode
}

const INTERACTIVE_OVERLAY_SELECTOR =
  '[role="dialog"], [role="menu"], [role="listbox"], .dfy-modal-backdrop'

function isTargetInsideOverlay(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { closest?: (sel: string) => unknown }
  if (typeof el.closest !== 'function') return false
  try {
    return Boolean(el.closest(INTERACTIVE_OVERLAY_SELECTOR))
  } catch {
    return false
  }
}

export function isDocumentVisibleAndFocused(): boolean {
  if (typeof document === 'undefined') return true
  if (document.hidden) return false
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false
  return true
}

export function isCompanionSessionBusy(handle: RetainedSessionHandleLike | null): boolean {
  if (!handle) return false
  if (handle.isRunning || handle.running || handle.busy || handle.streaming) return true
  if (handle.status === 'running' || handle.status === 'streaming') return true
  if (typeof handle.getSnapshot === 'function') {
    const snap = handle.getSnapshot()
    if (snap?.isRunning || snap?.running || snap?.busy || snap?.streaming) return true
    if (
      snap?.status === 'running' ||
      snap?.status === 'streaming' ||
      snap?.phase === 'running' ||
      snap?.phase === 'streaming'
    ) {
      return true
    }
  }
  return false
}

function findActiveStopButton(root: unknown): { click: () => void } | null {
  if (!root || typeof root !== 'object') return null
  const container = root as {
    querySelectorAll?: (sel: string) => ArrayLike<{
      disabled?: boolean
      textContent?: string | null
      getAttribute?: (name: string) => string | null
      click?: () => void
    }>
  }
  if (typeof container.querySelectorAll !== 'function') return null
  const buttons = container.querySelectorAll('[data-composer-seat] button')
  for (let i = 0; i < buttons.length; i += 1) {
    const btn = buttons[i]
    if (!btn || btn.disabled || typeof btn.click !== 'function') continue
    const label = [
      btn.getAttribute?.('aria-label') ?? '',
      btn.getAttribute?.('title') ?? '',
      btn.textContent ?? '',
    ].join(' ')
    if (/停止生成|stop generating|停止输出|stop response|^停止$|^stop$/i.test(label.trim())) {
      return { click: () => btn.click!() }
    }
  }
  return null
}

function hasRunningDomMarker(root: unknown): boolean {
  if (!root || typeof root !== 'object') return false
  const el = root as { querySelector?: (sel: string) => unknown }
  if (typeof el.querySelector === 'function') {
    try {
      if (el.querySelector('[data-chat-running]')) return true
    } catch {
      // Ignore selector errors on synthetic test nodes
    }
  }
  return Boolean(findActiveStopButton(root))
}

function isSessionListEntryBusy(
  list: CompanionSessionsServiceLike['list'],
  sessionId: string | null,
): boolean {
  if (!sessionId || typeof list?.getSnapshot !== 'function') return false
  const snap = list.getSnapshot()
  if (!snap) return false
  let entry: unknown
  if (Array.isArray(snap)) {
    entry = snap.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        ((item as { id?: unknown }).id === sessionId ||
          (item as { sessionId?: unknown }).sessionId === sessionId),
    )
  } else if (snap.byId && typeof snap.byId === 'object') {
    entry = snap.byId[sessionId]
  }
  if (!entry || typeof entry !== 'object') return false
  return isCompanionSessionBusy(entry as RetainedSessionHandleLike)
}

function cancelRetainedSession(
  handle: RetainedSessionHandleLike | null,
  sessions: CompanionSessionsServiceLike | undefined,
  sessionId: string | null,
): boolean {
  if (typeof handle?.cancel === 'function') {
    handle.cancel()
    return true
  }
  if (typeof handle?.abort === 'function') {
    handle.abort()
    return true
  }
  if (typeof handle?.stop === 'function') {
    handle.stop()
    return true
  }
  if (sessionId) {
    if (typeof sessions?.cancel === 'function') {
      sessions.cancel(sessionId)
      return true
    }
    if (typeof sessions?.abort === 'function') {
      sessions.abort(sessionId)
      return true
    }
    if (typeof sessions?.stop === 'function') {
      sessions.stop(sessionId)
      return true
    }
  }
  return false
}

export type DoubleEscHandler = ((evt: {
  key: string
  defaultPrevented?: boolean
  repeat?: boolean
  target?: unknown
  preventDefault?: () => void
}) => void) & {
  reset: () => void
}

/**
 * Create a debounced double-`Escape` listener that cancels only when two `Escape` presses arrive
 * within `windowMs` (default 400ms) while the companion session is actively running.
 */
export function createDoubleEscHandler(opts: {
  windowMs?: number
  isBlocked?: (target: unknown) => boolean
  isBusy: () => boolean
  onCancel: () => void
  now?: () => number
}): DoubleEscHandler {
  const windowMs = opts.windowMs ?? M3_DEFAULTS.doubleEscWindowMs
  const now = opts.now ?? (() => Date.now())
  let lastEscAt = -Infinity

  const handler: DoubleEscHandler = (evt) => {
    if (evt.key !== 'Escape' || evt.defaultPrevented || evt.repeat) return
    if (opts.isBlocked?.(evt.target)) {
      lastEscAt = -Infinity
      return
    }
    if (!opts.isBusy()) {
      lastEscAt = -Infinity
      return
    }
    const ts = now()
    if (ts - lastEscAt <= windowMs) {
      lastEscAt = -Infinity
      evt.preventDefault?.()
      opts.onCancel()
    } else {
      lastEscAt = ts
    }
  }
  handler.reset = () => {
    lastEscAt = -Infinity
  }
  return handler
}

/**
 * Create the child slot component registered at `dafeiyu.companion.conversation`.
 * Always calls `renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false, ... })`.
 */
export function createCompanionConversationSlot(
  store: DafeiyuClientStore,
  ctx?: CompanionOptionalContext,
): React.FC<CompanionConversationSlotProps> {
  const CompanionViews = createCompanionViews(store, ctx)

  return function CompanionConversationSlot(
    props: CompanionConversationSlotProps = {},
  ): React.ReactElement | null {
    if (typeof props.renderFactorySlot !== 'function') {
      return null
    }
    const rendered = props.renderFactorySlot(
      'conversation.content',
      {
        variant: 'embedded',
        phase: 'active',
        hero: false,
        onWorkspaceSelected: props.openWorkspace,
      },
      {
        slots: {
          views: CompanionViews,
        },
      },
    )
    return h(React.Fragment, null, rendered)
  }
}

export interface CreateCompanionMainOptions {
  panelTabs?: CompanionPanelTabComponents
}

function getInitialContainerWidth(): number {
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
    return window.innerWidth
  }
  return 1280
}

/**
 * Create the M3.5 Dot 3-column companion `SLOTS.main` (`key: 'dafeiyu'`) shell with slim stage bar,
 * `···` menu, drag-resizable companion panel (`280–480px`), narrow drawer mode (`<= 820px`),
 * calm connection recovery banner, session retention via `SessionProvider`, local double-`Esc`
 * cancellation, unread clear-on-open, and transitional drawer support.
 */
export function createCompanionMain(
  store: DafeiyuClientStore,
  ctx: CompanionOptionalContext,
  opts?: CreateCompanionMainOptions,
): React.FC<CompanionMainSlotProps> {
  return function CompanionMainPanel(props: CompanionMainSlotProps = {}): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const state = snap.companionState
    const activeSegmentId = state?.activeSegmentId ?? null
    const unreadCount = state?.unreadCount ?? 0
    const recoveryError = state?.recoveryError
    const bgActive = Boolean(state?.globalBgProactiveEnabled)
    const showTechDetails = Boolean(state?.uiPrefs?.showTechDetails)
    const isPassiveLease = snap.bootstrap?.lease ? !snap.bootstrap.lease.isOwner : false
    const checkBusy = snap.checkingInFlight || Boolean(state?.checkTelemetry?.activeChecking)

    const [retainedSession, setRetainedSession] = React.useState<RetainedSessionHandleLike | null>(
      null,
    )
    const [recovering, setRecovering] = React.useState(false)
    const [recoveryFailed, setRecoveryFailed] = React.useState(false)
    const [retryingConnection, setRetryingConnection] = React.useState(false)
    const [takingOverLease, setTakingOverLease] = React.useState(false)
    const [takeoverError, setTakeoverError] = React.useState<string | null>(null)
    const [retainExhausted, setRetainExhausted] = React.useState(false)
    const [retainAttemptSeq, setRetainAttemptSeq] = React.useState(0)
    const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false)
    const [diagnosticsCopied, setDiagnosticsCopied] = React.useState(false)
    const [menuOpen, setMenuOpen] = React.useState(false)
    const [containerWidth, setContainerWidth] = React.useState<number>(getInitialContainerWidth)
    const [narrowDrawerOpen, setNarrowDrawerOpen] = React.useState(false)
    const [dragging, setDragging] = React.useState(false)

    const rootRef = React.useRef<HTMLDivElement | null>(null)
    const menuRef = React.useRef<HTMLDivElement | null>(null)
    const retainedRef = React.useRef<RetainedSessionHandleLike | null>(null)
    const activeSegIdRef = React.useRef<string | null>(activeSegmentId)
    const unreadCountRef = React.useRef<number>(unreadCount)
    const containerWidthRef = React.useRef<number>(containerWidth)
    const menuOpenRef = React.useRef<boolean>(menuOpen)
    const isNarrow = containerWidth <= M3_DEFAULTS.narrowBreakpointPx
    const effectivePanelOpen = isNarrow ? narrowDrawerOpen : snap.panelOpen
    const panelOpenRef = React.useRef<boolean>(effectivePanelOpen)
    const isNarrowRef = React.useRef<boolean>(isNarrow)
    const prevIsNarrowRef = React.useRef<boolean>(isNarrow)
    const prevOpenSignalSeqRef = React.useRef<number>(snap.panelOpenSignalSeq)
    const wasBusyRef = React.useRef<boolean>(false)
    const dragStateRef = React.useRef<{
      pointerId: number
      startX: number
      startWidth: number
    } | null>(null)

    activeSegIdRef.current = activeSegmentId
    unreadCountRef.current = unreadCount
    containerWidthRef.current = containerWidth
    menuOpenRef.current = menuOpen
    panelOpenRef.current = effectivePanelOpen
    isNarrowRef.current = isNarrow

    const effectivePanelWidth = clampPanelWidth(snap.panelWidthPx, containerWidth)

    const sessions = ctx.getOptionalService<CompanionSessionsServiceLike>('sessions')
    const sessionsRef = React.useRef(sessions)
    sessionsRef.current = sessions

    const closePanel = React.useMemo(
      () => () => {
        if (isNarrowRef.current) {
          setNarrowDrawerOpen(false)
        } else {
          store.setPanelOpen(false)
        }
      },
      [store],
    )

    const CompanionPanel = React.useMemo(
      () =>
        createCompanionPanel(store, {
          isSessionBusy: () =>
            isCompanionSessionBusy(retainedRef.current) ||
            Boolean(findActiveStopButton(rootRef.current)),
          isNarrow: false,
          onClose: closePanel,
          ...(opts?.panelTabs ? { tabs: opts.panelTabs } : {}),
        }),
      [store, closePanel, opts?.panelTabs],
    )

    React.useEffect(() => {
      if (isNarrow !== prevIsNarrowRef.current) {
        setNarrowDrawerOpen(false)
      }
      prevIsNarrowRef.current = isNarrow
    }, [isNarrow])

    React.useEffect(() => {
      if (snap.panelOpenSignalSeq !== prevOpenSignalSeqRef.current) {
        prevOpenSignalSeqRef.current = snap.panelOpenSignalSeq
        if (isNarrow) {
          setNarrowDrawerOpen(true)
        }
      }
    }, [isNarrow, snap.panelOpenSignalSeq])

    React.useEffect(() => {
      if (!recoveryError) {
        setRecoveryFailed(false)
      }
    }, [recoveryError])

    React.useEffect(() => {
      void store.refreshCompanionState()
      void store.refreshCompanionCards()
      void store.refreshCompanionActivityView()
    }, [store])

    React.useEffect(() => {
      const el = rootRef.current
      if (!el) return
      const applyWidth = (w: number) => {
        if (Number.isFinite(w) && w > 0) {
          setContainerWidth(w)
        }
      }
      if (typeof el.getBoundingClientRect === 'function') {
        applyWidth(el.getBoundingClientRect().width)
      }
      if (typeof ResizeObserver !== 'function') return
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width
        if (typeof width === 'number') {
          applyWidth(width)
        }
      })
      observer.observe(el)
      return () => {
        observer.disconnect()
      }
    }, [])

    React.useEffect(() => {
      if (!menuOpen) return
      const hasDocEvents =
        typeof document !== 'undefined' && typeof document.addEventListener === 'function'
      if (!hasDocEvents) return
      const onPointerDown = (evt: Event) => {
        const menuEl = menuRef.current
        const target = evt.target as Node | null
        if (menuEl && target && typeof menuEl.contains === 'function' && menuEl.contains(target)) {
          return
        }
        setMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      return () => {
        if (typeof document.removeEventListener === 'function') {
          document.removeEventListener('pointerdown', onPointerDown)
        }
      }
    }, [menuOpen])

    React.useEffect(() => {
      function maybeMarkRead(): void {
        if (unreadCountRef.current > 0 && isDocumentVisibleAndFocused()) {
          void store.markCompanionRead()
        }
      }

      maybeMarkRead()

      const hasDocEvents =
        typeof document !== 'undefined' && typeof document.addEventListener === 'function'
      const hasWinEvents =
        typeof window !== 'undefined' && typeof window.addEventListener === 'function'

      if (hasDocEvents) {
        document.addEventListener('visibilitychange', maybeMarkRead)
      }
      if (hasWinEvents) {
        window.addEventListener('focus', maybeMarkRead)
      }

      return () => {
        if (hasDocEvents && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', maybeMarkRead)
        }
        if (hasWinEvents && typeof window.removeEventListener === 'function') {
          window.removeEventListener('focus', maybeMarkRead)
        }
      }
    }, [unreadCount])

    React.useEffect(() => {
      setRetainExhausted(false)
      if (!activeSegmentId || typeof sessions?.retain !== 'function') {
        retainedRef.current = null
        setRetainedSession(null)
        return
      }

      let disposed = false
      let retaining = false
      let currentRetained: RetainedSessionHandleLike | (() => void) | undefined
      let currentHandle: RetainedSessionHandleLike | null = null
      let retryTimer: ReturnType<typeof globalThis.setTimeout> | null = null
      let listUnsub: (() => void) | null = null
      let attempts = 0
      const MAX_RETRIES = 20

      const clearRetry = () => {
        if (retryTimer !== null) {
          globalThis.clearTimeout(retryTimer)
          retryTimer = null
        }
      }

      const detachList = () => {
        if (listUnsub) {
          try {
            listUnsub()
          } catch {
            // Best-effort unsubscribe
          }
          listUnsub = null
        }
      }

      const tryRetain = (): boolean => {
        if (disposed || retaining || currentRetained) return true
        retaining = true
        try {
          const retained = sessions.retain!(activeSegmentId, {
            source: 'dafeiyuCompanion',
            facets: { conversation: true },
          })
          currentRetained = retained
          currentHandle =
            retained && typeof retained === 'object' ? (retained as RetainedSessionHandleLike) : null
          retainedRef.current = currentHandle
          setRetainedSession(currentHandle)
          setRetainExhausted(false)
          clearRetry()
          detachList()
          return true
        } catch {
          // Host session list sync may trail GET /companion/state on first boot or rotation.
          return false
        } finally {
          retaining = false
        }
      }

      const scheduleRetry = (immediate = false) => {
        if (disposed || currentRetained || retryTimer !== null) {
          return
        }
        if (!immediate && attempts >= MAX_RETRIES) {
          setRetainExhausted(true)
          return
        }
        const delayMs = immediate ? 0 : Math.min(1000, 150 * Math.pow(1.4, attempts))
        if (!immediate) attempts += 1
        retryTimer = globalThis.setTimeout(() => {
          retryTimer = null
          if (!tryRetain()) {
            scheduleRetry()
          }
        }, delayMs)
      }

      if (!tryRetain()) {
        retainedRef.current = null
        setRetainedSession(null)
        if (typeof sessions.list?.subscribe === 'function') {
          const unsub = sessions.list.subscribe(() => {
            if (!disposed && !currentRetained) {
              scheduleRetry(true)
            }
          })
          if (typeof unsub === 'function') listUnsub = unsub
        }
        scheduleRetry()
      }

      return () => {
        disposed = true
        clearRetry()
        detachList()
        if (retainedRef.current === currentHandle) {
          retainedRef.current = null
        }
        if (typeof currentRetained === 'function') {
          currentRetained()
        } else if (typeof currentHandle?.release === 'function') {
          currentHandle.release()
        } else if (typeof currentHandle?.dispose === 'function') {
          currentHandle.dispose()
        }
      }
    }, [activeSegmentId, sessions, retainAttemptSeq])

    React.useEffect(() => {
      let disposed = false
      let refreshTimer: ReturnType<typeof globalThis.setTimeout> | null = null
      let listUnsub: (() => void) | null = null
      let observer: MutationObserver | null = null

      const clearRefreshTimer = () => {
        if (refreshTimer !== null) {
          globalThis.clearTimeout(refreshTimer)
          refreshTimer = null
        }
      }

      const computeBusy = () =>
        isCompanionSessionBusy(retainedRef.current) ||
        isSessionListEntryBusy(sessions?.list, activeSegIdRef.current) ||
        hasRunningDomMarker(rootRef.current)

      wasBusyRef.current = computeBusy()

      const evaluateBusyTransition = () => {
        if (disposed) return
        const nowBusy = computeBusy()
        if (nowBusy) {
          wasBusyRef.current = true
          clearRefreshTimer()
          return
        }
        if (wasBusyRef.current) {
          wasBusyRef.current = false
          clearRefreshTimer()
          refreshTimer = globalThis.setTimeout(() => {
            refreshTimer = null
            if (disposed) return
            void store.refreshCompanionCards()
            void store.refreshCompanionActivityView()
            void store.refreshCompanionState()
            store.notifyMemoriesDirty()
          }, 150)
        }
      }

      if (typeof sessions?.list?.subscribe === 'function') {
        const unsub = sessions.list.subscribe(evaluateBusyTransition)
        if (typeof unsub === 'function') {
          listUnsub = unsub
        }
      }

      const el = rootRef.current
      if (typeof MutationObserver === 'function' && el) {
        try {
          observer = new MutationObserver(evaluateBusyTransition)
          observer.observe(el, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-chat-running'],
          })
        } catch {
          observer = null
        }
      }

      return () => {
        disposed = true
        clearRefreshTimer()
        if (listUnsub) {
          try {
            listUnsub()
          } catch {
            // Best-effort unsubscribe
          }
          listUnsub = null
        }
        observer?.disconnect()
      }
    }, [activeSegmentId, sessions, store])

    const doubleEscHandler = React.useMemo(
      () =>
        createDoubleEscHandler({
          windowMs: M3_DEFAULTS.doubleEscWindowMs,
          isBlocked: (target) => isTargetInsideOverlay(target),
          isBusy: () =>
            isCompanionSessionBusy(retainedRef.current) ||
            Boolean(findActiveStopButton(rootRef.current)),
          onCancel: () => {
            const called = cancelRetainedSession(
              retainedRef.current,
              sessionsRef.current,
              activeSegIdRef.current,
            )
            if (!called) {
              findActiveStopButton(rootRef.current)?.click()
            }
          },
        }),
      [store],
    )

    const handleKeyDown = React.useMemo(
      () =>
        (evt: {
          key: string
          defaultPrevented?: boolean
          repeat?: boolean
          target?: unknown
          preventDefault?: () => void
        }) => {
          if (evt.key === 'Escape' && !evt.defaultPrevented && !evt.repeat) {
            if (menuOpenRef.current) {
              evt.preventDefault?.()
              doubleEscHandler.reset()
              setMenuOpen(false)
              return
            }
            if (isTargetInsideOverlay(evt.target)) {
              doubleEscHandler.reset()
              return
            }
            if (isNarrowRef.current && panelOpenRef.current) {
              evt.preventDefault?.()
              doubleEscHandler.reset()
              setNarrowDrawerOpen(false)
              return
            }
          }
          doubleEscHandler(evt)
        },
      [doubleEscHandler, store],
    )

    function handleResizerPointerDown(evt: {
      pointerId: number
      clientX: number
      currentTarget?: { setPointerCapture?: (id: number) => void }
      preventDefault?: () => void
    }): void {
      evt.preventDefault?.()
      dragStateRef.current = {
        pointerId: evt.pointerId,
        startX: evt.clientX,
        startWidth: effectivePanelWidth,
      }
      setDragging(true)
      try {
        evt.currentTarget?.setPointerCapture?.(evt.pointerId)
      } catch {
        // Ignore pointer capture errors on synthetic test events
      }
    }

    function handleResizerPointerMove(evt: { pointerId: number; clientX: number }): void {
      const drag = dragStateRef.current
      if (!drag || drag.pointerId !== evt.pointerId) return
      const deltaX = drag.startX - evt.clientX
      store.setPanelWidth(clampPanelWidth(drag.startWidth + deltaX, containerWidthRef.current))
    }

    function handleResizerPointerEnd(evt: {
      pointerId: number
      currentTarget?: { releasePointerCapture?: (id: number) => void }
    }): void {
      const drag = dragStateRef.current
      if (!drag || drag.pointerId !== evt.pointerId) return
      dragStateRef.current = null
      setDragging(false)
      try {
        evt.currentTarget?.releasePointerCapture?.(evt.pointerId)
      } catch {
        // Ignore pointer capture release errors on synthetic test events
      }
    }

    async function handleRecover(): Promise<void> {
      if (recovering) return
      setRecovering(true)
      setRecoveryFailed(false)
      try {
        const ok = await store.recoverCompanionSession()
        if (!ok) {
          setRecoveryFailed(true)
        } else {
          setRetainExhausted(false)
          setRetainAttemptSeq((n) => n + 1)
        }
      } catch {
        setRecoveryFailed(true)
      } finally {
        setRecovering(false)
      }
    }

    async function handleRetryConnection(): Promise<void> {
      if (retryingConnection) return
      setRetryingConnection(true)
      setRecoveryFailed(false)
      setRetainExhausted(false)
      try {
        await Promise.allSettled([
          store.refresh({ force: true }),
          store.refreshCompanionState({ force: true }),
        ])
        setRetainAttemptSeq((n) => n + 1)
      } finally {
        setRetryingConnection(false)
      }
    }

    async function handleTakeoverLease(): Promise<void> {
      if (takingOverLease) return
      setTakingOverLease(true)
      setTakeoverError(null)
      try {
        const ok = await store.takeoverLease()
        if (!ok) {
          setTakeoverError(t('companion.takeoverFailed'))
        } else {
          setRetainExhausted(false)
          setRetainAttemptSeq((n) => n + 1)
        }
      } catch (err) {
        setTakeoverError(err instanceof Error ? err.message : t('companion.takeoverFailed'))
      } finally {
        setTakingOverLease(false)
      }
    }

    const leaseInfo = snap.bootstrap?.lease
    const diagnosticsLines: string[] = [
      `state: ${snap.companionUnavailable ? 'unavailable' : state ? 'loaded' : 'loading'}`,
      `activeSegmentId: ${activeSegmentId ?? 'none'}`,
      `leaseOwner: ${leaseInfo ? (leaseInfo.isOwner ? 'yes' : `no (pid=${leaseInfo.current?.pid ?? '?'})`) : 'unknown'}`,
      ...(snap.companionErrorStatus ? [`httpStatus: ${snap.companionErrorStatus}`] : []),
      ...(snap.companionErrorCode ? [`errorCode: ${snap.companionErrorCode}`] : []),
      ...(snap.companionError ? [`error: ${snap.companionError}`] : []),
      ...(recoveryError ? [`recoveryError: ${recoveryError}`] : []),
      ...(retainExhausted ? ['sessionAttach: retry_exhausted'] : []),
      ...(snap.lastCompanionSyncAt ? [`lastSyncAt: ${snap.lastCompanionSyncAt}`] : []),
    ]
    const diagnosticsText = diagnosticsLines.join('\n')

    function handleCopyDiagnostics(): void {
      try {
        const nav = (globalThis as { navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } } }).navigator
        if (typeof nav?.clipboard?.writeText === 'function') {
          void nav.clipboard.writeText(diagnosticsText).catch(() => {})
        }
        setDiagnosticsCopied(true)
        globalThis.setTimeout(() => setDiagnosticsCopied(false), 1800)
      } catch {
        // Ignore clipboard unavailability in non-secure test environments
      }
    }

    const SessionProvider = props.SessionProvider
    const canMountConversation =
      Boolean(SessionProvider) &&
      typeof props.renderSlot === 'function' &&
      Boolean(retainedSession)

    const isUnavailable = Boolean(snap.companionUnavailable || (!state && snap.companionError))
    const isSessionAttachFailed =
      !isUnavailable &&
      Boolean(state) &&
      !canMountConversation &&
      (retainExhausted || !activeSegmentId)

    let bodyContent: React.ReactElement
    if (canMountConversation && !isUnavailable) {
      bodyContent = h(
        SessionProvider!,
        { session: retainedSession },
        props.renderSlot!(COMPANION_CONVERSATION_SLOT, {}),
      )
    } else if (isUnavailable || isSessionAttachFailed) {
      bodyContent = h(
        'div',
        {
          className: 'dfy-companion-error-card',
          'data-testid': 'dfy-companion-error-card',
          role: 'alert',
        },
        h(
          'h3',
          { className: 'dfy-companion-error-title' },
          isUnavailable
            ? t('companion.unavailableTitle')
            : t('companion.sessionConnectFailedTitle'),
        ),
        h(
          'p',
          { className: 'dfy-companion-error-body' },
          isUnavailable
            ? t('companion.unavailableBody')
            : t('companion.sessionConnectFailedBody'),
        ),
        recoveryFailed
          ? h(
              'p',
              { className: 'dfy-companion-recovery-error', role: 'alert' },
              t('companion.recoveryFailed'),
            )
          : null,
        h(
          'div',
          { className: 'dfy-companion-error-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
              'data-testid': 'dfy-companion-retry-btn',
              disabled: retryingConnection || snap.companionLoading,
              onClick: () => void handleRetryConnection(),
            },
            retryingConnection || snap.companionLoading
              ? t('companion.retrying')
              : t('companion.retryAction'),
          ),
          !isPassiveLease
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  'data-testid': 'dfy-companion-recover-btn',
                  disabled: recovering,
                  onClick: () => void handleRecover(),
                },
                recovering ? t('companion.reconnecting') : t('companion.recoveryAction'),
              )
            : null,
          isPassiveLease
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  'data-testid': 'dfy-companion-takeover-btn',
                  disabled: takingOverLease,
                  onClick: () => void handleTakeoverLease(),
                },
                takingOverLease ? t('companion.takingOver') : t('companion.takeoverAction'),
              )
            : null,
        ),
        h(
          'div',
          {
            className: 'dfy-companion-diagnostics',
            'data-testid': 'dfy-companion-diagnostics',
          },
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'data-testid': 'dfy-companion-diagnostics-toggle',
              'aria-expanded': diagnosticsOpen,
              onClick: () => setDiagnosticsOpen((prev) => !prev),
            },
            t('companion.diagnosticsToggle'),
          ),
          diagnosticsOpen
            ? h(
                React.Fragment,
                null,
                h('pre', { className: 'dfy-companion-diagnostics-pre' }, diagnosticsText),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    'data-testid': 'dfy-companion-copy-diagnostics',
                    onClick: handleCopyDiagnostics,
                  },
                  diagnosticsCopied
                    ? t('companion.diagnosticsCopied')
                    : t('companion.diagnosticsCopy'),
                ),
              )
            : null,
        ),
      )
    } else {
      bodyContent = h('div', { className: 'dfy-companion-loading' }, t('companion.loading'))
    }

    const stageBar = h(
      'header',
      { className: 'dfy-companion-stage-bar' },
      h('div', { className: 'dfy-companion-stage-spacer', 'aria-hidden': true }),
      h(
        'div',
        { className: 'dfy-companion-stage-actions', ref: menuRef },
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-companion-more-btn',
            'data-testid': 'dfy-stage-more-btn',
            'aria-label': t('companion.panel.moreMenu'),
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen,
            onClick: () => setMenuOpen((prev) => !prev),
          },
          '···',
        ),
        menuOpen
          ? h(
              'div',
              {
                className: 'dfy-companion-menu',
                role: 'menu',
                'data-testid': 'dfy-stage-menu',
              },
              h(
                'button',
                {
                  type: 'button',
                  role: 'menuitem',
                  className: 'dfy-companion-menu-item',
                  'data-testid': 'dfy-menu-check-now',
                  disabled: checkBusy || isPassiveLease,
                  onClick: () => {
                    if (checkBusy || isPassiveLease) return
                    setMenuOpen(false)
                    void store.triggerCompanionCheckNow().catch(() => {})
                  },
                },
                checkBusy ? t('companion.menu.checkingNow') : t('companion.menu.checkNow'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'menuitem',
                  className: 'dfy-companion-menu-item',
                  'data-testid': 'dfy-menu-toggle-bg',
                  disabled: isPassiveLease,
                  onClick: () => {
                    setMenuOpen(false)
                    void store
                      .patchCompanionPreferences({
                        globalBgProactiveEnabled: !bgActive,
                      })
                      .catch(() => {})
                  },
                },
                bgActive ? t('companion.menu.pauseBgWatch') : t('companion.menu.resumeBgWatch'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'menuitem',
                  className: 'dfy-companion-menu-item',
                  'data-testid': 'dfy-menu-toggle-tech',
                  disabled: isPassiveLease,
                  onClick: () => {
                    setMenuOpen(false)
                    void store
                      .patchCompanionPreferences({
                        uiPrefs: { showTechDetails: !showTechDetails },
                      })
                      .catch(() => {})
                  },
                },
                showTechDetails
                  ? t('companion.menu.hideTechDetails')
                  : t('companion.menu.showTechDetails'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'menuitem',
                  className: 'dfy-companion-menu-item',
                  'data-testid': 'dfy-menu-open-memory',
                  onClick: () => {
                    setMenuOpen(false)
                    if (isNarrow) {
                      setNarrowDrawerOpen(true)
                    } else if (!snap.panelOpen) {
                      store.setPanelOpen(true)
                    }
                    store.setActivePanelTab('memory')
                  },
                },
                t('companion.menu.organizeMemory'),
              ),
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-companion-panel-toggle',
            'data-testid': 'dfy-panel-toggle',
            'aria-label': effectivePanelOpen
              ? t('companion.panel.toggleClose')
              : t('companion.panel.toggleOpen'),
            'aria-expanded': effectivePanelOpen,
            onClick: () => {
              if (isNarrow) {
                setNarrowDrawerOpen((prev) => !prev)
              } else {
                store.setPanelOpen(!snap.panelOpen)
              }
            },
          },
          effectivePanelOpen ? '⟩' : '⟨',
          !effectivePanelOpen && unreadCount > 0
            ? h('span', { className: 'dfy-companion-toggle-dot', 'aria-hidden': true })
            : null,
        ),
      ),
    )

    return h(
      'div',
      {
        ref: rootRef,
        className: 'dfy-companion-main',
        'data-dfy-companion-main': 'true',
        'data-dfy-quiet-chrome': showTechDetails ? 'false' : 'true',
        'data-panel-mode': isNarrow ? 'drawer' : 'docked',
        style: { '--dfy-panel-width': `${effectivePanelWidth}px` } as React.CSSProperties,
        tabIndex: -1,
        onKeyDown: handleKeyDown,
      },
      h(
        'div',
        { className: 'dfy-companion-stage' },
        stageBar,
        isPassiveLease && !isUnavailable
          ? h(
              'div',
              {
                className: 'dfy-companion-passive-bar',
                'data-testid': 'dfy-companion-passive-bar',
                role: 'status',
              },
              h(
                'div',
                { className: 'dfy-companion-recovery-text' },
                h(
                  'span',
                  null,
                  t('companion.passiveBanner', { pid: leaseInfo?.current?.pid ?? '?' }),
                ),
                takeoverError
                  ? h(
                      'span',
                      { className: 'dfy-companion-recovery-error', role: 'alert' },
                      takeoverError,
                    )
                  : null,
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-sm',
                  'data-testid': 'dfy-companion-takeover-btn',
                  disabled: takingOverLease,
                  onClick: () => void handleTakeoverLease(),
                },
                takingOverLease ? t('companion.takingOver') : t('companion.takeoverAction'),
              ),
            )
          : null,
        recoveryError
          ? h(
              'div',
              { className: 'dfy-companion-recovery', role: 'status' },
              h(
                'div',
                { className: 'dfy-companion-recovery-text' },
                h('span', null, t('companion.recoveryMessage')),
                recoveryFailed
                  ? h(
                      'span',
                      { className: 'dfy-companion-recovery-error', role: 'alert' },
                      t('companion.recoveryFailed'),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dfy-companion-diagnostics dfy-companion-diagnostics--inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      'data-testid': 'dfy-companion-recovery-diagnostics-toggle',
                      'aria-expanded': diagnosticsOpen,
                      onClick: () => setDiagnosticsOpen((prev) => !prev),
                    },
                    t('companion.diagnosticsToggle'),
                  ),
                  diagnosticsOpen
                    ? h('pre', { className: 'dfy-companion-diagnostics-pre' }, diagnosticsText)
                    : null,
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                  disabled: recovering,
                  onClick: () => void handleRecover(),
                },
                recovering ? t('companion.reconnecting') : t('companion.recoveryAction'),
              ),
            )
          : null,
        h('main', { className: 'dfy-companion-body' }, bodyContent),
      ),
      effectivePanelOpen && !isNarrow
        ? h('div', {
            className: dragging
              ? 'dfy-companion-resizer dfy-companion-resizer--dragging'
              : 'dfy-companion-resizer',
            'data-testid': 'dfy-panel-resizer',
            role: 'separator',
            'aria-orientation': 'vertical',
            'aria-label': t('companion.panel.resizerLabel'),
            'aria-valuemin': M3_DEFAULTS.panelWidthMin,
            'aria-valuemax': M3_DEFAULTS.panelWidthMax,
            'aria-valuenow': effectivePanelWidth,
            onPointerDown: handleResizerPointerDown,
            onPointerMove: handleResizerPointerMove,
            onPointerUp: handleResizerPointerEnd,
            onPointerCancel: handleResizerPointerEnd,
            onDoubleClick: () => store.setPanelWidth(M3_DEFAULTS.panelWidthDefault),
          })
        : null,
      effectivePanelOpen && isNarrow
        ? h('div', {
            className: 'dfy-companion-drawer-backdrop',
            'data-testid': 'dfy-panel-backdrop',
            'aria-hidden': true,
            onClick: () => setNarrowDrawerOpen(false),
          })
        : null,
      effectivePanelOpen
        ? h(CompanionPanel, {
            isNarrow,
            onClose: closePanel,
          })
        : null,
    )
  }
}
