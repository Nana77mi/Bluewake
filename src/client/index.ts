import * as React from 'react'
import { SLOTS } from '../shared/constants.js'
import {
  DafeiyuApiClient,
  FALLBACK_EN,
  FALLBACK_ZH,
  createDafeiyuClientStore,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type LocaleLike,
} from './api.js'
import { createCompanionTurnTail } from './companion-cards.js'
import {
  COMPANION_CONVERSATION_SLOT,
  createCompanionConversationSlot,
  createCompanionMain,
} from './companion-main.js'
import {
  WhaleBrandIcon,
  WhaleSidebarIcon,
  type WhaleBrandIconProps,
  type WhaleIconProps,
} from './icons.js'
import { OnboardingView, createMainDafeiyuView } from './onboarding.js'
import { createPanelSection } from './panel-section.js'
import { createRecapsView } from './recaps-view.js'
import { createSegmentBar } from './segment-bar.js'
import { createSettingsSection } from './settings-section.js'
import { mountDafeiyuStyles, syncLegacyWorkspaceHideStyle } from './styles.js'
import { createTasksView } from './tasks-view.js'
import { createWatchersView } from './watchers-view.js'

const h = React.createElement

const REFRESH_INTERVAL_MS = 15_000
const ACTIVITY_ID = 'dafeiyu-tasks'

interface ObservableSnapshotLike<T> {
  getSnapshot(): T
  subscribe(listener: () => void): (() => void) | void
}

interface SessionListEntryLike {
  id?: string
  sessionId?: string
  retainedBy?: Record<string, number>
}

interface SessionListSnapshotLike {
  byId?: Record<string, SessionListEntryLike>
}

interface SessionPanelActivityItemLike {
  readonly id: string
  readonly status: 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'
  readonly text: string
}

interface SessionPanelActivityLike {
  readonly id: string
  readonly title: () => string
  readonly order?: number
  readonly observe: (
    sessionId: string,
  ) => ObservableSnapshotLike<readonly SessionPanelActivityItemLike[]>
}

const EMPTY_ACTIVITY_ITEMS: readonly SessionPanelActivityItemLike[] = Object.freeze([])

export interface ClientSlotChildDeclaration {
  kind: 'single' | 'list' | 'factory'
  scope?: 'root' | 'session'
  inject?: Record<string, unknown>
}

export interface ClientSlotDeclaration {
  name: string
  id?: string
  key?: string
  order?: number
  priority?: number
  label?: string | (() => string)
  locale?: string
  children?: Record<string, ClientSlotChildDeclaration>
}

export interface DafeiyuClientContext {
  slots: {
    register(decl: ClientSlotDeclaration, component: React.ComponentType<any>): () => void
    inject?(ownerKey: string, factory: () => () => void): (() => void) | void
  }
  layout: {
    selectPanel(id: string | null): void
  }
  locale?: LocaleLike
  uiWorkspace?: {
    openSession?(target: string): void
    currentSessionId?: string | null
    activeSessionId?: string | null
    selectedSessionId?: string | null
    currentTarget?: string | { sessionId?: string } | null
    getCurrentSessionId?(): string | null | undefined
    subscribe?(listener: () => void): () => void
    on?(event: string, listener: (...args: any[]) => void): () => void
  }
  sessions?: {
    // DSH 0.3.0-rc.2 ISessions exposes `list` as a SnapshotStore<{ byId }>, not a function.
    list?:
      | ObservableSnapshotLike<SessionListSnapshotLike | SessionListEntryLike[]>
      | (() => SessionListEntryLike[])
    retainInfo?(
      sessionId: string,
    ): ObservableSnapshotLike<{ retainedBy?: Record<string, number> }>
    entries?(): Iterable<[string, SessionListEntryLike]>
    values?(): Iterable<SessionListEntryLike>
    getSnapshot?(): SessionListSnapshotLike | SessionListEntryLike[]
    currentSessionId?: string | null
    activeSessionId?: string | null
    getCurrentSessionId?(): string | null | undefined
    subscribe?(listener: () => void): () => void
    on?(event: string, listener: (...args: any[]) => void): () => void
  }
  get?(name: string): unknown
  on?(event: string, listener: (...args: any[]) => void): () => void
  effect(fn: () => (() => void) | void, label?: string): void
}

export const inject = ['slots', 'layout', 'locale', 'uiWorkspace'] as const

function extractSessionIdFromArg(arg: unknown): string | null | undefined {
  if (typeof arg === 'string') return arg
  if (!arg || typeof arg !== 'object') return undefined
  const obj = arg as Record<string, unknown>
  if (typeof obj.sessionId === 'string') return obj.sessionId
  if (typeof obj.id === 'string') return obj.id
  return undefined
}

function getOptionalService<T>(ctx: DafeiyuClientContext, name: string): T | undefined {
  if (typeof ctx.get === 'function') {
    return ctx.get(name) as T | undefined
  }
  return (ctx as unknown as Record<string, unknown>)[name] as T | undefined
}

function extractSessionEntries(raw: unknown): SessionListEntryLike[] | undefined {
  if (Array.isArray(raw)) return raw as SessionListEntryLike[]
  if (raw && typeof raw === 'object') {
    const byId = (raw as SessionListSnapshotLike).byId
    if (byId && typeof byId === 'object') {
      return Object.entries(byId).map(([key, entry]) =>
        entry && typeof entry === 'object'
          ? { ...entry, id: entry.id ?? key }
          : { id: key },
      )
    }
  }
  return undefined
}

function readActiveSessionFromCtx(ctx: DafeiyuClientContext): string | null | undefined {
  const uiSession = getOptionalService<{
    adapter?: {
      current?: ObservableSnapshotLike<{ key?: unknown }>
    }
  }>(ctx, 'uiSession')
  if (typeof uiSession?.adapter?.current?.getSnapshot === 'function') {
    const binding = uiSession.adapter.current.getSnapshot()
    if (typeof binding?.key === 'string' && binding.key.length > 0) {
      return binding.key
    }
  }

  const sessions = getOptionalService<NonNullable<DafeiyuClientContext['sessions']>>(ctx, 'sessions')
  if (sessions) {
    if (typeof sessions.getCurrentSessionId === 'function') {
      const id = sessions.getCurrentSessionId()
      if (id !== undefined) return id ?? null
    }
    if (sessions.currentSessionId !== undefined) return sessions.currentSessionId ?? null
    if (sessions.activeSessionId !== undefined) return sessions.activeSessionId ?? null

    let rawItems: SessionListEntryLike[] | undefined
    if (typeof sessions.list === 'function') {
      rawItems = extractSessionEntries(sessions.list())
    } else if (sessions.list && typeof sessions.list.getSnapshot === 'function') {
      rawItems = extractSessionEntries(sessions.list.getSnapshot())
    } else if (typeof sessions.getSnapshot === 'function') {
      rawItems = extractSessionEntries(sessions.getSnapshot())
    } else if (typeof sessions.values === 'function') {
      rawItems = Array.from(sessions.values())
    } else if (typeof sessions.entries === 'function') {
      rawItems = Array.from(sessions.entries(), ([k, v]) => ({ ...v, id: v.id ?? k }))
    }

    if (Array.isArray(rawItems)) {
      const mainSession = rawItems.find((s) => {
        if ((s?.retainedBy?.mainView ?? 0) > 0) return true
        const candidateId = s?.id ?? s?.sessionId
        if (!s?.retainedBy && candidateId && typeof sessions.retainInfo === 'function') {
          try {
            const info = sessions.retainInfo(candidateId)
            const snap = typeof info?.getSnapshot === 'function' ? info.getSnapshot() : undefined
            return (snap?.retainedBy?.mainView ?? 0) > 0
          } catch {
            return false
          }
        }
        return false
      })
      if (mainSession) {
        return mainSession.id ?? mainSession.sessionId ?? null
      }
      return null
    }
  }

  const ws =
    ctx.uiWorkspace ??
    getOptionalService<NonNullable<DafeiyuClientContext['uiWorkspace']>>(ctx, 'uiWorkspace')
  if (ws) {
    if (typeof ws.getCurrentSessionId === 'function') {
      const id = ws.getCurrentSessionId()
      if (id !== undefined) return id ?? null
    }
    if (ws.currentSessionId !== undefined) return ws.currentSessionId ?? null
    if (ws.activeSessionId !== undefined) return ws.activeSessionId ?? null
    if (ws.selectedSessionId !== undefined) return ws.selectedSessionId ?? null
    const fromTarget = extractSessionIdFromArg(ws.currentTarget)
    if (fromTarget !== undefined) return fromTarget
  }

  if (typeof globalThis.localStorage !== 'undefined') {
    try {
      const stored = globalThis.localStorage.getItem('dsh.sessions.current')
      if (stored) return stored
    } catch {
      // Ignore storage read restrictions
    }
  }

  return undefined
}

export function renderTrailingBadgeContent(
  store: DafeiyuClientStore,
  count: number,
  labelKey = 'sidebar.attentionBadge',
): React.ReactElement | null {
  if (count <= 0) {
    return null
  }
  const text = count > 99 ? '99+' : String(count)
  return h(
    'span',
    {
      className: 'dfy-badge',
      title: store.t(labelKey, { count }),
      'aria-label': store.t(labelKey, { count }),
    },
    text,
  )
}

function createSidebarTrailingBadge(store: DafeiyuClientStore): React.FC {
  return function SidebarTrailingBadge(): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    if (store.getEffectiveMode() === 'companion') {
      const unread = snap.companionState?.unreadCount ?? 0
      return renderTrailingBadgeContent(store, unread, 'companion.unreadBadge')
    }
    const openAttention = snap.bootstrap?.counts?.openAttention ?? 0
    return renderTrailingBadgeContent(store, openAttention, 'sidebar.attentionBadge')
  }
}

function createHeroHeadline(store: DafeiyuClientStore): React.FC<{ children?: React.ReactNode }> {
  return function HeroHeadline(_props: { children?: React.ReactNode } = {}): React.ReactElement {
    useDafeiyuStore(store)
    return h('span', { className: 'dfy-hero-headline' }, store.t('meta.title'))
  }
}

export function apply(ctx: DafeiyuClientContext): void {
  const api = new DafeiyuApiClient()
  const initialSessionId = readActiveSessionFromCtx(ctx) ?? null

  const store = createDafeiyuClientStore({
    api,
    locale: ctx.locale,
    initialSessionId,
    openSession: (sessionId) => {
      const ws =
        ctx.uiWorkspace ??
        getOptionalService<NonNullable<DafeiyuClientContext['uiWorkspace']>>(ctx, 'uiWorkspace')
      if (typeof ws?.openSession === 'function') {
        ws.openSession(sessionId)
      } else {
        ctx.layout.selectPanel(null)
      }
    },
  })

  const optionalCtx = {
    getOptionalService: <T,>(name: string): T | undefined => getOptionalService<T>(ctx, name),
  }

  const openWorkspace = (target?: string): void => {
    const ws =
      ctx.uiWorkspace ??
      getOptionalService<NonNullable<DafeiyuClientContext['uiWorkspace']>>(ctx, 'uiWorkspace')
    if (target && typeof ws?.openSession === 'function') {
      ws.openSession(target)
      return
    }
    ctx.layout.selectPanel(null)
  }

  const MainDafeiyuView = createMainDafeiyuView(store)
  const CompanionMainPanel = createCompanionMain(store, optionalCtx)
  const CompanionConversationSlot = createCompanionConversationSlot(store, optionalCtx)
  const CompanionTurnTail = createCompanionTurnTail(store)
  const SidebarTrailingBadge = createSidebarTrailingBadge(store)
  const SegmentBar = createSegmentBar(store)
  const TasksView = createTasksView(store)
  const WatchersView = createWatchersView(store)
  const RecapsView = createRecapsView(store)
  const PanelSection = createPanelSection(store)
  const SettingsSection = createSettingsSection(store)
  const HeroHeadline = createHeroHeadline(store)

  function MainSlotComponent(props: Record<string, unknown> = {}): React.ReactElement {
    const snap = useDafeiyuStore(store)
    if (store.getEffectiveMode() === 'companion') {
      return h(CompanionMainPanel, props)
    }
    if (snap.bootstrap && !snap.bootstrap.onboarded) {
      return h(OnboardingView, { store, bootstrap: snap.bootstrap })
    }
    return h(MainDafeiyuView, props)
  }

  function SidebarIcon(props: { size?: number } = {}): React.ReactElement {
    return h(WhaleSidebarIcon as React.FC<WhaleIconProps>, {
      size: props.size ?? 18,
      'aria-hidden': true,
    })
  }

  function HeroBrandMark(props: { size?: number } = {}): React.ReactElement {
    return h(WhaleBrandIcon as React.FC<WhaleBrandIconProps>, {
      size: props.size ?? 44,
      className: 'dfy-hero-brand-mark',
      'aria-hidden': true,
    })
  }

  function registerSlot(
    decl: ClientSlotDeclaration,
    component: React.ComponentType<any>,
  ): () => void {
    if (typeof ctx.slots.inject === 'function') {
      const dispose = ctx.slots.inject(decl.name, () => ctx.slots.register(decl, component))
      return typeof dispose === 'function' ? dispose : () => {}
    }
    return ctx.slots.register(decl, component)
  }

  let dynamicDisposers: Array<() => void> = []
  let mountedForSteward = false
  let disposed = false

  function disposeDynamicSlots(): void {
    while (dynamicDisposers.length > 0) {
      const fn = dynamicDisposers.pop()!
      try {
        fn()
      } catch {
        // Best-effort cleanup on session switch or unload
      }
    }
    mountedForSteward = false
  }

  function registerSessionPanelActivity(): (() => void) | null {
    const activities = getOptionalService<{
      register?: (activity: SessionPanelActivityLike) => (() => void) | void
    }>(ctx, 'sessionPanelActivities')
    if (typeof activities?.register !== 'function') return null

    const activity: SessionPanelActivityLike = {
      id: ACTIVITY_ID,
      title: () => store.t('panelSection.activeTasks'),
      order: 20,
      observe: (sessionId: string) => {
        let cachedKey = ''
        let cachedItems: readonly SessionPanelActivityItemLike[] = EMPTY_ACTIVITY_ITEMS
        return {
          getSnapshot: () => {
            if (store.getEffectiveMode() === 'companion') {
              cachedKey = ''
              cachedItems = EMPTY_ACTIVITY_ITEMS
              return EMPTY_ACTIVITY_ITEMS
            }
            const snap = store.getSnapshot()
            const isSteward = Boolean(
              snap.bootstrap?.segments.some((s) => s.sessionId === sessionId),
            )
            const running = snap.bootstrap?.counts?.runningTasks ?? 0
            if (!isSteward || running <= 0) {
              cachedKey = ''
              cachedItems = EMPTY_ACTIVITY_ITEMS
              return EMPTY_ACTIVITY_ITEMS
            }
            const text = store.t('segmentBar.runningTasks', { count: running })
            const key = `${running}:${text}`
            if (key !== cachedKey) {
              cachedKey = key
              cachedItems = Object.freeze([
                { id: 'running-summary', status: 'running', text },
              ])
            }
            return cachedItems
          },
          subscribe: (listener: () => void) => store.subscribe(listener),
        }
      },
    }

    try {
      const dispose = activities.register(activity)
      return typeof dispose === 'function' ? dispose : null
    } catch {
      // Optional activity service errors must never disrupt UI
      return null
    }
  }

  function syncLegacyWorkspaceCss(): void {
    if (disposed) return
    const snap = store.getSnapshot()
    const ws = snap.companionState?.legacyWorkspace
    const enabled =
      store.getEffectiveMode() === 'companion' && Boolean(ws?.workspaceId) && ws?.hidden === true
    syncLegacyWorkspaceHideStyle({
      enabled,
      workspaceId: ws?.workspaceId ?? null,
    })
  }

  function syncDynamicSlots(): void {
    if (disposed) return
    syncLegacyWorkspaceCss()
    const snap = store.getSnapshot()
    const activeId = snap.activeSessionId
    const isSteward =
      store.getEffectiveMode() === 'legacy_m2' &&
      Boolean(activeId && snap.bootstrap?.segments.some((s) => s.sessionId === activeId))

    if (isSteward && !mountedForSteward) {
      mountedForSteward = true
      dynamicDisposers = [
        registerSlot(
          {
            name: SLOTS.conversationInputDock,
            id: 'dafeiyu-segment-bar',
            order: 10,
          },
          SegmentBar,
        ),
        registerSlot(
          {
            name: SLOTS.conversationHeroBrandMark,
            id: 'dafeiyu-hero-brand-mark',
            priority: -10,
          },
          HeroBrandMark,
        ),
        registerSlot(
          {
            name: SLOTS.conversationHeroHeadline,
            id: 'dafeiyu-hero-headline',
            priority: -10,
          },
          HeroHeadline,
        ),
        registerSlot(
          {
            name: SLOTS.conversationView,
            id: 'dafeiyu-tasks',
            order: 20,
            label: () => store.t('tabs.taskCards'),
            locale: 'dafeiyu',
          },
          TasksView,
        ),
        registerSlot(
          {
            name: SLOTS.conversationView,
            id: 'dafeiyu-watchers',
            order: 30,
            label: () => store.t('tabs.watchers'),
            locale: 'dafeiyu',
          },
          WatchersView,
        ),
        registerSlot(
          {
            name: SLOTS.conversationView,
            id: 'dafeiyu-recaps',
            order: 40,
            label: () => store.t('tabs.recaps'),
            locale: 'dafeiyu',
          },
          RecapsView,
        ),
        registerSlot(
          {
            name: SLOTS.sessionPanelSection,
            id: 'dafeiyu-panel',
            order: 20,
            label: () => store.t('panelSection.title'),
            locale: 'dafeiyu',
          },
          PanelSection,
        ),
      ]
    } else if (!isSteward && mountedForSteward) {
      disposeDynamicSlots()
    }
  }

  function syncSessionFromServices(): void {
    const detected = readActiveSessionFromCtx(ctx)
    if (detected !== undefined) {
      store.setActiveSessionId(detected)
    }
  }

  ctx.effect(() => {
    const cleanups: Array<() => void> = []

    if (typeof ctx.locale?.register === 'function') {
      try {
        const disposeLocale = ctx.locale.register('dafeiyu', {
          en: FALLBACK_EN,
          zh: FALLBACK_ZH,
        })
        if (typeof disposeLocale === 'function') cleanups.push(disposeLocale)
      } catch {
        // Ignore if host already registered the 'dafeiyu' locale namespace
      }
    }

    cleanups.push(mountDafeiyuStyles())

    cleanups.push(
      registerSlot(
        {
          name: SLOTS.sidebarPanellist,
          id: 'dafeiyu',
          order: 5,
          label: () => store.t('panel'),
          locale: 'dafeiyu',
        },
        SidebarIcon,
      ),
    )

    cleanups.push(
      registerSlot(
        {
          name: SLOTS.sidebarPanellistTrailing,
          id: 'dafeiyu',
        },
        SidebarTrailingBadge,
      ),
    )

    cleanups.push(
      registerSlot(
        {
          name: SLOTS.main,
          key: 'dafeiyu',
          children: {
            [COMPANION_CONVERSATION_SLOT]: {
              kind: 'single',
              scope: 'session',
              inject: { openWorkspace },
            },
          },
        },
        MainSlotComponent,
      ),
    )

    cleanups.push(
      registerSlot(
        {
          name: COMPANION_CONVERSATION_SLOT,
        },
        CompanionConversationSlot,
      ),
    )

    cleanups.push(
      registerSlot(
        {
          name: SLOTS.conversationChatTurnTail,
          id: 'dafeiyu-companion-cards',
          order: 20,
        },
        CompanionTurnTail,
      ),
    )

    cleanups.push(
      registerSlot(
        {
          name: SLOTS.settingsSection,
          id: 'dafeiyu-settings',
          order: 50,
          label: () => store.t('settings.title'),
          locale: 'dafeiyu',
        },
        SettingsSection,
      ),
    )

    const disposeActivity = registerSessionPanelActivity()
    if (disposeActivity) cleanups.push(disposeActivity)

    cleanups.push(store.subscribe(syncDynamicSlots))

    let retainUnsub: (() => void) | null = null
    let watchedRetainId: string | null = null
    const sessions = getOptionalService<NonNullable<DafeiyuClientContext['sessions']>>(ctx, 'sessions')

    function syncRetainWatcher(currentId: string | null): void {
      if (typeof sessions?.retainInfo !== 'function') return
      if (currentId === watchedRetainId) return
      if (retainUnsub) {
        try {
          retainUnsub()
        } catch {
          // Ignore retainInfo unsubscribe errors
        }
        retainUnsub = null
      }
      watchedRetainId = currentId
      if (currentId) {
        try {
          const info = sessions.retainInfo(currentId)
          if (typeof info?.subscribe === 'function') {
            const unsub = info.subscribe(onSessionChange)
            if (typeof unsub === 'function') retainUnsub = unsub
          }
        } catch {
          // Ignore unknown session retainInfo lookup
        }
      }
    }

    function onSessionChange(): void {
      syncSessionFromServices()
      syncRetainWatcher(store.getSnapshot().activeSessionId)
    }

    const uiSession = getOptionalService<{
      adapter?: {
        current?: ObservableSnapshotLike<{ key?: unknown }>
      }
    }>(ctx, 'uiSession')
    if (typeof uiSession?.adapter?.current?.subscribe === 'function') {
      const unsub = uiSession.adapter.current.subscribe(onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }

    if (sessions?.list && typeof sessions.list !== 'function' && typeof sessions.list.subscribe === 'function') {
      const unsub = sessions.list.subscribe(onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }
    if (typeof sessions?.subscribe === 'function') {
      const unsub = sessions.subscribe(onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    } else if (typeof sessions?.on === 'function') {
      const unsub = sessions.on('change', onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }

    const ws =
      ctx.uiWorkspace ??
      getOptionalService<NonNullable<DafeiyuClientContext['uiWorkspace']>>(ctx, 'uiWorkspace')
    if (typeof ws?.subscribe === 'function') {
      const unsub = ws.subscribe(onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    } else if (typeof ws?.on === 'function') {
      const unsub = ws.on('change', onSessionChange)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }

    if (typeof ctx.on === 'function') {
      const sessionEvents = [
        'session/opened',
        'session/selected',
        'session/changed',
        'ui/session-changed',
        'workspace/session-changed',
      ]
      for (const evtName of sessionEvents) {
        const unsub = ctx.on(evtName, (arg: unknown) => {
          const nextId = extractSessionIdFromArg(arg)
          if (nextId !== undefined) {
            store.setActiveSessionId(nextId)
            syncRetainWatcher(nextId)
          } else {
            onSessionChange()
          }
        })
        if (typeof unsub === 'function') cleanups.push(unsub)
      }
    }

    onSessionChange()
    syncDynamicSlots()

    const initAbort = new AbortController()
    void store.refresh(initAbort.signal)
    void store.refreshCompanionState(initAbort.signal)

    const pollTimer = globalThis.setInterval(() => {
      if (!disposed) {
        void store.refresh()
        void store.refreshCompanionState()
      }
    }, REFRESH_INTERVAL_MS)
    ;(pollTimer as { unref?: () => void }).unref?.()

    return () => {
      disposed = true
      initAbort.abort()
      store.dispose()
      globalThis.clearInterval(pollTimer)
      if (retainUnsub) {
        try {
          retainUnsub()
        } catch {
          // Ignore retainInfo unsubscribe errors
        }
        retainUnsub = null
      }
      disposeDynamicSlots()
      syncLegacyWorkspaceHideStyle({ enabled: false, workspaceId: null })
      while (cleanups.length > 0) {
        const fn = cleanups.pop()!
        try {
          fn()
        } catch {
          // Best-effort disposer cleanup
        }
      }
    }
  }, 'dafeiyu-client:lifecycle')
}
