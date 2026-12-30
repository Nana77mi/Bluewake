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
import { WhaleSidebarIcon, type WhaleIconProps } from './icons.js'
import { createSettingsSection } from './settings-section.js'
import { mountDafeiyuStyles, syncLegacyWorkspaceHideStyle } from './styles.js'

const h = React.createElement

const REFRESH_INTERVAL_MS = 15_000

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
  }
  get?(name: string): unknown
  effect(fn: () => (() => void) | void): () => void
}

export const name = 'dafeiyu-client'
export const inject = ['slots', 'layout', 'locale', 'uiWorkspace']

function getOptionalService<T>(ctx: DafeiyuClientContext, serviceName: string): T | undefined {
  if (typeof ctx.get === 'function') {
    const svc = ctx.get(serviceName)
    if (svc !== undefined) return svc as T
  }
  const direct = (ctx as unknown as Record<string, unknown>)[serviceName]
  return direct as T | undefined
}

function createSidebarTrailingBadge(store: DafeiyuClientStore): React.FC {
  return function SidebarTrailingBadge(): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const count = snap.companionState?.unreadCount ?? 0
    if (count <= 0) {
      return null
    }
    const text = count > 99 ? '99+' : String(count)
    return h(
      'span',
      {
        className: 'dfy-badge',
        title: store.t('companion.unreadBadge', { count }),
        'aria-label': store.t('companion.unreadBadge', { count }),
      },
      text,
    )
  }
}

export function apply(ctx: DafeiyuClientContext): void {
  const api = new DafeiyuApiClient()

  const store = createDafeiyuClientStore({
    api,
    locale: ctx.locale,
  })

  const optionalCtx = {
    getOptionalService: <T,>(serviceName: string): T | undefined =>
      getOptionalService<T>(ctx, serviceName),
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

  const CompanionMainPanel = createCompanionMain(store, optionalCtx)
  const CompanionConversationSlot = createCompanionConversationSlot(store, optionalCtx)
  const CompanionTurnTail = createCompanionTurnTail(store)
  const SidebarTrailingBadge = createSidebarTrailingBadge(store)
  const SettingsSection = createSettingsSection(store)

  function MainSlotComponent(props: Record<string, unknown> = {}): React.ReactElement {
    return h(CompanionMainPanel, props)
  }

  function SidebarIcon(props: { size?: number } = {}): React.ReactElement {
    return h(WhaleSidebarIcon as React.FC<WhaleIconProps>, {
      size: props.size ?? 18,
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

  let disposed = false

  function syncLegacyWorkspaceCss(): void {
    if (disposed) return
    const ws = store.getSnapshot().companionState?.legacyWorkspace
    syncLegacyWorkspaceHideStyle({
      enabled: Boolean(ws?.workspaceId) && ws?.hidden === true,
      workspaceId: ws?.workspaceId ?? null,
    })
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

    cleanups.push(store.subscribe(syncLegacyWorkspaceCss))

    void store.refresh()
    void store.refreshCompanionState()
    const timer = globalThis.setInterval(() => {
      if (!disposed) {
        void store.refresh()
        void store.refreshCompanionState()
      }
    }, REFRESH_INTERVAL_MS)
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      ;(timer as { unref: () => void }).unref()
    }

    return () => {
      disposed = true
      globalThis.clearInterval(timer)
      syncLegacyWorkspaceHideStyle({ enabled: false, workspaceId: null })
      store.dispose()
      while (cleanups.length > 0) {
        const fn = cleanups.pop()!
        try {
          fn()
        } catch {
          // Best-effort unload cleanup
        }
      }
    }
  })
}

export default { name, inject, apply }
