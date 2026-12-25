import * as React from 'react'
import { M3_DEFAULTS } from '../shared/constants.js'
import {
  useDafeiyuStore,
  type CompanionPanelTab,
  type DafeiyuClientStore,
} from './api.js'
import { createCompanionActivityTab } from './companion-activity-tab.js'
import { WhaleBrandIcon, type WhaleBrandIconProps } from './icons.js'

const h = React.createElement

export type AvatarStatusTone =
  | 'working'
  | 'unread'
  | 'watching'
  | 'quiet'
  | 'idle'
  | 'readonly'

export interface AvatarStatusState {
  tone: AvatarStatusTone
  labelKey: string
  params?: Record<string, string | number>
}

export interface CompanionPanelTabComponents {
  activity?: React.FC
  memory?: React.FC
  custom?: React.FC
}

export interface CompanionPanelProps {
  isNarrow?: boolean
  onClose?: () => void
}

export interface CreateCompanionPanelOptions {
  isSessionBusy: () => boolean
  isNarrow: boolean
  onClose: () => void
  tabs?: CompanionPanelTabComponents
}

const HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/

function parseMinutesOfDay(hhmm: string): number | null {
  const m = HH_MM_PATTERN.exec(hhmm.trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/**
 * Check whether `now` falls inside the configured local quiet-hours window (`HH:MM`–`HH:MM`).
 * Handles overnight wraparound (e.g., `23:00`–`08:00`) cleanly without importing host modules.
 */
export function isInQuietHoursNow(
  quietHours: { start: string; end: string } | undefined,
  enabled: boolean | undefined,
  now: Date = new Date(),
): boolean {
  if (!enabled || !quietHours) return false
  const startMin = parseMinutesOfDay(quietHours.start)
  const endMin = parseMinutesOfDay(quietHours.end)
  if (startMin === null || endMin === null || startMin === endMin) return false
  const currentMin = now.getHours() * 60 + now.getMinutes()
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin
  }
  return currentMin >= startMin || currentMin < endMin
}

/**
 * Clamp right companion panel width into `[280, 480]` while preserving at least
 * `420px` for the central conversation stage whenever `containerWidthPx > 820`.
 */
export function clampPanelWidth(desiredPx: number, containerWidthPx: number): number {
  const safeDesired = Number.isFinite(desiredPx) ? desiredPx : M3_DEFAULTS.panelWidthDefault
  const clamped = Math.min(
    M3_DEFAULTS.panelWidthMax,
    Math.max(M3_DEFAULTS.panelWidthMin, safeDesired),
  )
  if (
    Number.isFinite(containerWidthPx) &&
    containerWidthPx > M3_DEFAULTS.narrowBreakpointPx
  ) {
    const maxByStage = Math.max(
      M3_DEFAULTS.panelWidthMin,
      containerWidthPx - M3_DEFAULTS.stageMinWidthPx,
    )
    return Math.round(Math.min(clamped, maxByStage))
  }
  return Math.round(clamped)
}

/**
 * Resolve the dynamic live status line rendered beneath Bluewake's whale avatar.
 * Never returns static frequency copy (such as "every 30 minutes").
 */
export function resolveAvatarStatus(opts: {
  sessionBusy: boolean
  checkingInFlight: boolean
  unreadCount: number
  inQuietHours: boolean
  isPassiveLease: boolean
  hasActiveFollowUps: boolean
  globalBgEnabled: boolean
}): AvatarStatusState {
  if (opts.isPassiveLease) {
    return { tone: 'readonly', labelKey: 'companion.avatarStatus.readonly' }
  }
  if (opts.sessionBusy || opts.checkingInFlight) {
    return { tone: 'working', labelKey: 'companion.avatarStatus.working' }
  }
  if (opts.unreadCount > 0) {
    return {
      tone: 'unread',
      labelKey: 'companion.avatarStatus.unread',
      params: { count: opts.unreadCount },
    }
  }
  if (opts.inQuietHours) {
    return { tone: 'quiet', labelKey: 'companion.avatarStatus.quiet' }
  }
  if (opts.hasActiveFollowUps || opts.globalBgEnabled) {
    return { tone: 'watching', labelKey: 'companion.avatarStatus.watching' }
  }
  return { tone: 'idle', labelKey: 'companion.avatarStatus.idle' }
}

const PANEL_TABS: readonly { id: CompanionPanelTab; labelKey: string }[] = [
  { id: 'activity', labelKey: 'companion.panel.tabs.activity' },
  { id: 'memory', labelKey: 'companion.panel.tabs.memory' },
  { id: 'custom', labelKey: 'companion.panel.tabs.custom' },
]

function renderTransitionalPlaceholder(
  store: DafeiyuClientStore,
  tab: CompanionPanelTab,
): React.ReactElement {
  const { t } = store
  if (tab === 'memory') {
    return h(
      'div',
      { className: 'dfy-companion-panel-placeholder' },
      h('p', { className: 'dfy-companion-panel-empty' }, t('companion.panel.placeholderMemory')),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          'data-testid': 'dfy-open-drawer-memory',
          onClick: () => store.setActiveDrawer('memory'),
        },
        t('companion.nav.memory'),
      ),
    )
  }
  if (tab === 'custom') {
    return h(
      'div',
      { className: 'dfy-companion-panel-placeholder' },
      h('p', { className: 'dfy-companion-panel-empty' }, t('companion.panel.placeholderCustom')),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          'data-testid': 'dfy-open-drawer-settings',
          onClick: () => store.setActiveDrawer('settings'),
        },
        t('companion.nav.settings'),
      ),
    )
  }
  return h(
    'div',
    { className: 'dfy-companion-panel-placeholder' },
    h('p', { className: 'dfy-companion-panel-empty' }, t('companion.panel.placeholderActivity')),
    h(
      'div',
      { className: 'dfy-companion-panel-bridge' },
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          'data-testid': 'dfy-open-drawer-matters',
          onClick: () => store.setActiveDrawer('matters'),
        },
        t('companion.nav.matters'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          'data-testid': 'dfy-open-drawer-memory',
          onClick: () => store.setActiveDrawer('memory'),
        },
        t('companion.nav.memory'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
          'data-testid': 'dfy-open-drawer-settings',
          onClick: () => store.setActiveDrawer('settings'),
        },
        t('companion.nav.settings'),
      ),
    ),
  )
}

/**
 * Create the Dot-style right companion panel with Bluewake's high-DPI whale avatar,
 * live status resolver, centered pill tabs (`动态` / `记忆` / `自定义`), and pluggable tab views.
 */
export function createCompanionPanel(
  store: DafeiyuClientStore,
  opts: CreateCompanionPanelOptions,
): React.FC<CompanionPanelProps> {
  const defaultActivityTab = createCompanionActivityTab(store)

  return function CompanionPanel(props: CompanionPanelProps = {}): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const state = snap.companionState
    const isNarrow = props.isNarrow ?? opts.isNarrow
    const onClose = props.onClose ?? opts.onClose

    const unreadCount = state?.unreadCount ?? 0
    const checkingInFlight =
      snap.checkingInFlight || Boolean(state?.checkTelemetry?.activeChecking)
    const isPassiveLease = snap.bootstrap?.lease ? !snap.bootstrap.lease.isOwner : false
    const hasActiveFollowUps = Boolean(
      snap.activityView?.followUps?.some((item) => item.status === 'active'),
    )
    const globalBgEnabled = Boolean(state?.globalBgProactiveEnabled)
    const inQuietHours = isInQuietHoursNow(state?.quietHours, state?.quietHoursEnabled)

    const status = resolveAvatarStatus({
      sessionBusy: opts.isSessionBusy(),
      checkingInFlight,
      unreadCount,
      inQuietHours,
      isPassiveLease,
      hasActiveFollowUps,
      globalBgEnabled,
    })

    const activeTab = snap.activePanelTab
    const ActiveTabComponent =
      activeTab === 'activity'
        ? (opts.tabs?.activity ?? defaultActivityTab)
        : opts.tabs?.[activeTab]

    return h(
      'aside',
      {
        className: 'dfy-companion-panel',
        'data-panel-mode': isNarrow ? 'drawer' : 'docked',
        'aria-label': t('companion.title'),
      },
      h(
        'div',
        { className: 'dfy-companion-panel-head' },
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-companion-panel-close',
            'data-testid': 'dfy-panel-close',
            'aria-label': t('companion.panel.closeDrawer'),
            onClick: onClose,
          },
          '×',
        ),
        h(
          'div',
          {
            className: 'dfy-companion-avatar',
            'data-status-tone': status.tone,
          },
          h(WhaleBrandIcon as React.FC<WhaleBrandIconProps>, {
            size: 76,
            className: 'dfy-companion-avatar-img',
            'aria-hidden': true,
          }),
        ),
        h('h2', { className: 'dfy-companion-panel-title' }, t('companion.title')),
        h(
          'div',
          {
            className: 'dfy-companion-panel-status',
            'data-status-tone': status.tone,
            role: 'status',
          },
          h('span', {
            className: 'dfy-companion-panel-status-dot',
            'aria-hidden': true,
          }),
          h('span', null, t(status.labelKey, status.params)),
        ),
      ),
      h(
        'div',
        {
          className: 'dfy-companion-tabs',
          role: 'tablist',
          'aria-label': t('companion.title'),
        },
        ...PANEL_TABS.map((tab) => {
          const isActive = activeTab === tab.id
          return h(
            'button',
            {
              key: tab.id,
              type: 'button',
              role: 'tab',
              'aria-selected': isActive,
              'data-tab': tab.id,
              className: isActive
                ? 'dfy-companion-tab dfy-companion-tab--active'
                : 'dfy-companion-tab',
              onClick: () => store.setActivePanelTab(tab.id),
            },
            t(tab.labelKey),
            tab.id === 'activity' && unreadCount > 0
              ? h('span', {
                  className: 'dfy-companion-tab-dot',
                  'aria-hidden': true,
                })
              : null,
          )
        }),
      ),
      h(
        'div',
        {
          className: 'dfy-companion-panel-body',
          role: 'tabpanel',
          'data-active-tab': activeTab,
        },
        ActiveTabComponent
          ? h(ActiveTabComponent, null)
          : renderTransitionalPlaceholder(store, activeTab),
      ),
    )
  }
}
