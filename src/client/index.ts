import * as React from 'react'
import { SLOTS } from '../shared/constants.js'
import {
  DafeiyuApiClient,
  createDafeiyuClientStore,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type LocaleLike,
} from './api.js'
import { WhaleSidebarIcon } from './icons.js'
import { createMainDafeiyuView } from './onboarding.js'
import { createPanelSection } from './panel-section.js'
import { createSegmentBar } from './segment-bar.js'
import { createSettingsSection } from './settings-section.js'
import { mountDafeiyuStyles } from './styles.js'
import { createTasksView } from './tasks-view.js'

const h = React.createElement

const REFRESH_INTERVAL_MS = 15_000
const ACTIVITY_ID = 'dafeiyu-tasks'

export interface ClientSlotDeclaration {
  name: string
  id?: string
  key?: string
  order?: number
  label?: string | (() => string)
  locale?: string
}

export interface DafeiyuClientContext {
  slots: {
    register(decl: ClientSlotDeclaration, component: React.ComponentType<any>): () => void
    inject?(ownerKey: string, factory: () => () => void): () => void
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
    list?(): Array<{ id?: string; sessionId?: string; retainedBy?: Record<string, number> }>
    entries?(): Iterable<[string, { id?: string; sessionId?: string; retainedBy?: Record<string, number> }]>
    values?(): Iterable<{ id?: string; sessionId?: string; retainedBy?: Record<string, number> }>
    getSnapshot?(): Array<{ id?: string; sessionId?: string; retainedBy?: Record<string, number> }>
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

function readActiveSessionFromCtx(ctx: DafeiyuClientContext): string | null | undefined {
  const sessions = getOptionalService<NonNullable<DafeiyuClientContext['sessions']>>(ctx, 'sessions')
  if (sessions) {
    if (typeof sessions.getCurrentSessionId === 'function') {
      const id = sessions.getCurrentSessionId()
      if (id !== undefined) return id ?? null
    }
    if (sessions.currentSessionId !== undefined) return sessions.currentSessionId ?? null
    if (sessions.activeSessionId !== undefined) return sessions.activeSessionId ?? null

    const rawItems =
      sessions.list?.() ??
      sessions.getSnapshot?.() ??
      (sessions.values ? Array.from(sessions.values()) : undefined) ??
      (sessions.entries
        ? Array.from(sessions.entries(), ([k, v]) => ({ ...v, id: v.id ?? k }))
        : undefined)

    if (Array.isArray(rawItems)) {
      const mainSession = rawItems.find((s) => (s?.retainedBy?.mainView ?? 0) > 0)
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
  openAttention: number,
): React.ReactElement | null {
  if (openAttention <= 0) {
    return null
  }
  const text = openAttention > 99 ? '99+' : String(openAttention)
  return h(
    'span',
    {
      className: 'dfy-badge',
      title: store.t('sidebar.attentionBadge', { count: openAttention }),
      'aria-label': store.t('sidebar.attentionBadge', { count: openAttention }),
    },
    text,
  )
}

function createSidebarTrailingBadge(store: DafeiyuClientStore): React.FC {
  return function SidebarTrailingBadge(): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const openAttention = snap.bootstrap?.counts?.openAttention ?? 0
    return renderTrailingBadgeContent(store, openAttention)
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

  const MainDafeiyuView = createMainDafeiyuView(store)
  const SidebarTrailingBadge = createSidebarTrailingBadge(store)
  const SegmentBar = createSegmentBar(store)
  const TasksView = createTasksView(store)
  const PanelSection = createPanelSection(store)
  const SettingsSection = createSettingsSection(store)

  function registerDynamicSlot(
    decl: ClientSlotDeclaration,
    component: React.ComponentType<any>,
  ): () => void {
    if (typeof ctx.slots.inject === 'function') {
      return ctx.slots.inject(decl.name, () => ctx.slots.register(decl, component))
    }
    return ctx.slots.register(decl, component)
  }

  let dynamicDisposers: Array<() => void> = []
  let mountedForSteward = false
  let activityDisposer: (() => void) | null = null
  let lastActivityCount: number | null = null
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

  function clearSessionPanelActivity(): void {
    if (activityDisposer) {
      try {
        activityDisposer()
      } catch {
        // Ignore cleanup errors
      }
      activityDisposer = null
    }
    const activities = getOptionalService<{ delete?: (id: string) => void }>(
      ctx,
      'sessionPanelActivities',
    )
    if (lastActivityCount !== null && typeof activities?.delete === 'function') {
      try {
        activities.delete(ACTIVITY_ID)
      } catch {
        // Ignore optional service errors
      }
    }
    lastActivityCount = null
  }

  function syncSessionPanelActivity(isSteward: boolean, runningTasks: number): void {
    const activities = getOptionalService<{
      set?: (id: string, payload: unknown) => void
      delete?: (id: string) => void
      register?: (payload: unknown) => (() => void) | void
      publish?: (id: string, payload: unknown) => (() => void) | void
    }>(ctx, 'sessionPanelActivities')
    if (!activities) return

    if (!isSteward || runningTasks <= 0) {
      clearSessionPanelActivity()
      return
    }

    if (lastActivityCount === runningTasks) {
      return
    }

    clearSessionPanelActivity()
    const payload = {
      id: ACTIVITY_ID,
      order: 20,
      count: runningTasks,
      label: store.t('panelSection.activeTasks'),
    }

    try {
      if (typeof activities.set === 'function') {
        activities.set(ACTIVITY_ID, payload)
        lastActivityCount = runningTasks
      } else if (typeof activities.publish === 'function') {
        const ret = activities.publish(ACTIVITY_ID, payload)
        if (typeof ret === 'function') activityDisposer = ret
        lastActivityCount = runningTasks
      } else if (typeof activities.register === 'function') {
        const ret = activities.register(payload)
        if (typeof ret === 'function') activityDisposer = ret
        lastActivityCount = runningTasks
      }
    } catch {
      // Optional activity service errors must never disrupt UI
    }
  }

  function syncDynamicSlots(): void {
    if (disposed) return
    const snap = store.getSnapshot()
    const activeId = snap.activeSessionId
    const isSteward = Boolean(
      activeId && snap.bootstrap?.segments.some((s) => s.sessionId === activeId),
    )

    if (isSteward && !mountedForSteward) {
      mountedForSteward = true
      dynamicDisposers = [
        registerDynamicSlot(
          {
            name: SLOTS.conversationInputDock,
            id: 'dafeiyu-segment-bar',
            order: 10,
          },
          SegmentBar,
        ),
        registerDynamicSlot(
          {
            name: SLOTS.conversationView,
            id: 'dafeiyu-tasks',
            order: 20,
            label: () => store.t('tabs.taskCards'),
            locale: 'dafeiyu',
          },
          TasksView,
        ),
        registerDynamicSlot(
          {
            name: SLOTS.sessionPanelSection,
            id: 'dafeiyu-panel',
            order: 20,
          },
          PanelSection,
        ),
      ]
    } else if (!isSteward && mountedForSteward) {
      disposeDynamicSlots()
    }

    const runningTasks = snap.bootstrap?.counts?.runningTasks ?? 0
    syncSessionPanelActivity(isSteward, runningTasks)
  }

  function syncSessionFromServices(): void {
    const detected = readActiveSessionFromCtx(ctx)
    if (detected !== undefined) {
      store.setActiveSessionId(detected)
    }
  }

  ctx.effect(() => {
    const cleanups: Array<() => void> = []

    cleanups.push(mountDafeiyuStyles())

    cleanups.push(
      ctx.slots.register(
        {
          name: SLOTS.sidebarPanellist,
          id: 'dafeiyu',
          order: 5,
          label: () => store.t('panel'),
          locale: 'dafeiyu',
        },
        WhaleSidebarIcon,
      ),
    )

    cleanups.push(
      ctx.slots.register(
        {
          name: SLOTS.sidebarPanellistTrailing,
          id: 'dafeiyu',
        },
        SidebarTrailingBadge,
      ),
    )

    cleanups.push(
      ctx.slots.register(
        {
          name: SLOTS.main,
          id: 'dafeiyu',
          key: 'dafeiyu',
        },
        MainDafeiyuView,
      ),
    )

    cleanups.push(
      ctx.slots.register(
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

    cleanups.push(store.subscribe(syncDynamicSlots))

    const sessions = getOptionalService<NonNullable<DafeiyuClientContext['sessions']>>(ctx, 'sessions')
    if (typeof sessions?.subscribe === 'function') {
      const unsub = sessions.subscribe(syncSessionFromServices)
      if (typeof unsub === 'function') cleanups.push(unsub)
    } else if (typeof sessions?.on === 'function') {
      const unsub = sessions.on('change', syncSessionFromServices)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }

    const ws =
      ctx.uiWorkspace ??
      getOptionalService<NonNullable<DafeiyuClientContext['uiWorkspace']>>(ctx, 'uiWorkspace')
    if (typeof ws?.subscribe === 'function') {
      const unsub = ws.subscribe(syncSessionFromServices)
      if (typeof unsub === 'function') cleanups.push(unsub)
    } else if (typeof ws?.on === 'function') {
      const unsub = ws.on('change', syncSessionFromServices)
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
          } else {
            syncSessionFromServices()
          }
        })
        if (typeof unsub === 'function') cleanups.push(unsub)
      }
    }

    syncSessionFromServices()
    syncDynamicSlots()

    const initAbort = new AbortController()
    void store.refresh(initAbort.signal)

    const pollTimer = globalThis.setInterval(() => {
      if (!disposed) {
        void store.refresh()
      }
    }, REFRESH_INTERVAL_MS)
    ;(pollTimer as { unref?: () => void }).unref?.()

    return () => {
      disposed = true
      initAbort.abort()
      store.dispose()
      globalThis.clearInterval(pollTimer)
      clearSessionPanelActivity()
      disposeDynamicSlots()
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
