import * as React from 'react'
import { M3_DEFAULTS } from '../shared/constants.js'
import { useDafeiyuStore, type DafeiyuClientStore } from './api.js'
import { createCompanionDrawers } from './companion-drawers.js'
import { createCompanionViews, type CompanionOptionalContext } from './companion-views.js'
import { WhaleSidebarIcon, type WhaleIconProps } from './icons.js'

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
  '[role="dialog"], [role="menu"], [role="listbox"], .dfy-modal-backdrop, .dfy-companion-drawer'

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
}): (evt: {
  key: string
  defaultPrevented?: boolean
  repeat?: boolean
  target?: unknown
  preventDefault?: () => void
}) => void {
  const windowMs = opts.windowMs ?? M3_DEFAULTS.doubleEscWindowMs
  const now = opts.now ?? (() => Date.now())
  let lastEscAt = -Infinity

  return (evt) => {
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

/**
 * Create the M3 companion `SLOTS.main` (`key: 'dafeiyu'`) shell with minimal top bar,
 * calm connection recovery banner, session retention via `SessionProvider`, local double-`Esc`
 * cancellation, unread clear-on-open, and slide-over auxiliary drawers.
 */
export function createCompanionMain(
  store: DafeiyuClientStore,
  ctx: CompanionOptionalContext,
): React.FC<CompanionMainSlotProps> {
  const CompanionDrawers = createCompanionDrawers(store)

  return function CompanionMainPanel(props: CompanionMainSlotProps = {}): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const state = snap.companionState
    const activeSegmentId = state?.activeSegmentId ?? null
    const unreadCount = state?.unreadCount ?? 0
    const recoveryError = state?.recoveryError
    const bgActive = Boolean(state?.globalBgProactiveEnabled)

    const [retainedSession, setRetainedSession] = React.useState<RetainedSessionHandleLike | null>(
      null,
    )
    const [recovering, setRecovering] = React.useState(false)
    const [recoveryFailed, setRecoveryFailed] = React.useState(false)
    const rootRef = React.useRef<HTMLDivElement | null>(null)
    const retainedRef = React.useRef<RetainedSessionHandleLike | null>(null)
    const activeSegIdRef = React.useRef<string | null>(activeSegmentId)
    const unreadCountRef = React.useRef<number>(unreadCount)
    activeSegIdRef.current = activeSegmentId
    unreadCountRef.current = unreadCount

    const sessions = ctx.getOptionalService<CompanionSessionsServiceLike>('sessions')
    const sessionsRef = React.useRef(sessions)
    sessionsRef.current = sessions

    React.useEffect(() => {
      if (!recoveryError) {
        setRecoveryFailed(false)
      }
    }, [recoveryError])

    React.useEffect(() => {
      void store.refreshCompanionState()
      void store.refreshCompanionCards()
    }, [store])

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
        if (disposed || currentRetained || retryTimer !== null || (!immediate && attempts >= MAX_RETRIES)) {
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
    }, [activeSegmentId, sessions])

    const handleKeyDown = React.useMemo(
      () =>
        createDoubleEscHandler({
          windowMs: M3_DEFAULTS.doubleEscWindowMs,
          isBlocked: (target) =>
            store.getSnapshot().activeDrawer !== null || isTargetInsideOverlay(target),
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

    async function handleRecover(): Promise<void> {
      if (recovering) return
      setRecovering(true)
      setRecoveryFailed(false)
      try {
        const ok = await store.recoverCompanionSession()
        if (!ok) {
          setRecoveryFailed(true)
        }
      } catch {
        setRecoveryFailed(true)
      } finally {
        setRecovering(false)
      }
    }

    const activeDrawer = snap.activeDrawer
    const SessionProvider = props.SessionProvider
    const canMountConversation =
      Boolean(SessionProvider) &&
      typeof props.renderSlot === 'function' &&
      Boolean(retainedSession)

    const bodyContent = canMountConversation
      ? h(
          SessionProvider!,
          { session: retainedSession },
          props.renderSlot!(COMPANION_CONVERSATION_SLOT, {}),
        )
      : h('div', { className: 'dfy-companion-loading' }, t('companion.loading'))

    return h(
      'div',
      {
        ref: rootRef,
        className: 'dfy-companion-main',
        'data-dfy-companion-main': 'true',
        tabIndex: -1,
        onKeyDown: handleKeyDown,
      },
      h(
        'header',
        { className: 'dfy-companion-header' },
        h(
          'div',
          { className: 'dfy-companion-brand' },
          h(WhaleSidebarIcon as React.FC<WhaleIconProps>, { size: 18, 'aria-hidden': true }),
          h('h1', { className: 'dfy-companion-title' }, t('companion.title')),
          h(
            'span',
            { className: 'dfy-companion-status' },
            h('span', {
              className: bgActive
                ? 'dfy-companion-status-dot dfy-companion-status-dot--active'
                : 'dfy-companion-status-dot',
              'aria-hidden': true,
            }),
            bgActive ? t('companion.statusWatching') : t('companion.statusListening'),
          ),
        ),
        h(
          'nav',
          { className: 'dfy-companion-actions', 'aria-label': t('companion.title') },
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'aria-expanded': activeDrawer === 'matters',
              onClick: () => store.setActiveDrawer(activeDrawer === 'matters' ? null : 'matters'),
            },
            t('companion.nav.matters'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'aria-expanded': activeDrawer === 'memory',
              onClick: () => store.setActiveDrawer(activeDrawer === 'memory' ? null : 'memory'),
            },
            t('companion.nav.memory'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'aria-expanded': activeDrawer === 'settings',
              onClick: () => store.setActiveDrawer(activeDrawer === 'settings' ? null : 'settings'),
            },
            t('companion.nav.settings'),
          ),
        ),
      ),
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
      h(CompanionDrawers, null),
    )
  }
}
