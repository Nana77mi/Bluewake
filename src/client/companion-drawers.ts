import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type SourceConsentState,
} from './api.js'

const h = React.createElement

const CONSENT_SOURCE_KEYS: ReadonlyArray<{
  id: 'dsh' | 'codex' | 'agy' | 'github'
  labelKey: string
}> = [
  { id: 'dsh', labelKey: 'companion.consentSourceDsh' },
  { id: 'codex', labelKey: 'companion.consentSourceCodex' },
  { id: 'agy', labelKey: 'companion.consentSourceAgy' },
  { id: 'github', labelKey: 'companion.consentSourceGithub' },
]

function renderMattersDrawerBody(store: DafeiyuClientStore): React.ReactElement {
  const { t } = store
  return h(
    React.Fragment,
    null,
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersPromised')),
      h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty')),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersActive')),
      h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty')),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersDone')),
      h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty')),
    ),
  )
}

function renderMemoryDrawerBody(store: DafeiyuClientStore): React.ReactElement {
  const { t } = store
  const kbConfig = store.getSnapshot().companionState?.kbConfig
  const kbLabel = !kbConfig?.enabled
    ? t('companion.drawers.memoryKbStandalone')
    : kbConfig.writeAuthorized
      ? t('companion.drawers.memoryKbCandidates')
      : t('companion.drawers.memoryKbConnected')

  const categories = [
    t('companion.drawers.memoryPreferences'),
    t('companion.drawers.memoryProjects'),
    t('companion.drawers.memoryMatters'),
    t('companion.drawers.memoryPromises'),
    t('companion.drawers.memoryRecent'),
  ]

  return h(
    React.Fragment,
    null,
    ...categories.map((title) =>
      h(
        'section',
        { key: title, className: 'dfy-companion-drawer-section' },
        h('h3', { className: 'dfy-section-title' }, title),
        h('p', { className: 'dfy-muted' }, t('companion.drawers.memoryEmpty')),
      ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.memoryKbTitle')),
      h('p', { className: 'dfy-muted' }, kbLabel),
    ),
  )
}

function CompanionSettingsDrawerBody({
  store,
}: {
  store: DafeiyuClientStore
}): React.ReactElement {
  const snap = useDafeiyuStore(store)
  const { t } = store
  const state = snap.companionState

  const [displayName, setDisplayName] = React.useState(() => state?.userDisplayName ?? '')
  const [sources, setSources] = React.useState<Pick<SourceConsentState, 'dsh' | 'codex' | 'agy' | 'github'>>(
    () => ({
      dsh: Boolean(state?.sourceConsent?.dsh),
      codex: Boolean(state?.sourceConsent?.codex),
      agy: Boolean(state?.sourceConsent?.agy),
      github: Boolean(state?.sourceConsent?.github),
    }),
  )
  const [bgEnabled, setBgEnabled] = React.useState(() => Boolean(state?.globalBgProactiveEnabled))
  const [saving, setSaving] = React.useState(false)
  const [savedNotice, setSavedNotice] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [legacyBusy, setLegacyBusy] = React.useState(false)
  const dirtyRef = React.useRef(false)

  React.useEffect(() => {
    if (!state || dirtyRef.current) return
    setDisplayName(state.userDisplayName ?? '')
    setSources({
      dsh: Boolean(state.sourceConsent?.dsh),
      codex: Boolean(state.sourceConsent?.codex),
      agy: Boolean(state.sourceConsent?.agy),
      github: Boolean(state.sourceConsent?.github),
    })
    setBgEnabled(Boolean(state.globalBgProactiveEnabled))
  }, [state])

  async function handleSave(): Promise<void> {
    if (saving) return
    setSaving(true)
    setSavedNotice(false)
    setError(null)
    try {
      const trimmedName = displayName.trim()
      await store.updateCompanionConsent({
        ...(trimmedName ? { userDisplayName: trimmedName } : {}),
        sources,
        globalBgProactiveEnabled: bgEnabled,
      })
      dirtyRef.current = false
      setSavedNotice(true)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleToggleLegacyWorkspaceHidden(): Promise<void> {
    if (legacyBusy || !state?.legacyWorkspace) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.updateLegacyWorkspace({ hidden: !state.legacyWorkspace.hidden })
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  async function handleArchiveLegacyWorkspace(): Promise<void> {
    if (legacyBusy || !state?.legacyWorkspace || state.legacyWorkspace.archived) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.updateLegacyWorkspace({ archived: true, hidden: true })
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  async function handleSwitchToLegacyMode(): Promise<void> {
    if (legacyBusy) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.setCompanionMode('legacy_m2')
      store.setActiveDrawer(null)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  const legacyWs = state?.legacyWorkspace

  return h(
    React.Fragment,
    null,
    error ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error) : null,
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('label', { className: 'dfy-label' }, t('companion.drawers.displayNameLabel')),
      h('input', {
        type: 'text',
        className: 'dfy-input',
        value: displayName,
        placeholder: t('companion.drawers.displayNamePlaceholder'),
        onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
          dirtyRef.current = true
          setSavedNotice(false)
          setDisplayName(evt.target.value)
        },
      }),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.sourcesTitle')),
      h(
        'div',
        { className: 'dfy-companion-consent-list' },
        ...CONSENT_SOURCE_KEYS.map((item) =>
          h(
            'label',
            { key: item.id, className: 'dfy-checkbox-row' },
            h('input', {
              type: 'checkbox',
              'data-source-id': item.id,
              checked: Boolean(sources[item.id]),
              onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                dirtyRef.current = true
                setSavedNotice(false)
                const checked = Boolean(evt.target.checked)
                setSources((prev) => ({ ...prev, [item.id]: checked }))
              },
            }),
            h('span', null, t(item.labelKey)),
          ),
        ),
      ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.bgWatchTitle')),
      h(
        'label',
        { className: 'dfy-checkbox-row' },
        h('input', {
          type: 'checkbox',
          'data-testid': 'dfy-settings-bg-toggle',
          checked: bgEnabled,
          onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
            dirtyRef.current = true
            setSavedNotice(false)
            setBgEnabled(Boolean(evt.target.checked))
          },
        }),
        h('span', null, t('companion.consentBgToggle')),
      ),
      h('p', { className: 'dfy-muted' }, t('companion.consentBgNote')),
    ),
    h(
      'div',
      { className: 'dfy-row-between' },
      savedNotice ? h('span', { className: 'dfy-muted' }, t('companion.drawers.saved')) : h('span', null),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
          disabled: saving,
          onClick: () => void handleSave(),
        },
        saving ? t('companion.drawers.saving') : t('companion.drawers.saveButton'),
      ),
    ),
    h(
      'details',
      { className: 'dfy-companion-details' },
      h('summary', null, t('companion.drawers.advancedTitle')),
      h(
        'div',
        { className: 'dfy-companion-details-body' },
        legacyWs?.workspaceId
          ? h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                'data-testid': 'dfy-legacy-ws-toggle',
                disabled: legacyBusy,
                onClick: () => void handleToggleLegacyWorkspaceHidden(),
              },
              legacyWs.hidden
                ? t('companion.drawers.legacyWorkspaceShow')
                : t('companion.drawers.legacyWorkspaceHide'),
            )
          : null,
        legacyWs?.workspaceId
          ? h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                'data-testid': 'dfy-legacy-ws-archive',
                disabled: legacyBusy || legacyWs.archived,
                onClick: () => void handleArchiveLegacyWorkspace(),
              },
              legacyWs.archived
                ? t('companion.drawers.legacyWorkspaceArchived')
                : t('companion.drawers.legacyWorkspaceArchive'),
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            'data-testid': 'dfy-switch-legacy-mode',
            disabled: legacyBusy,
            onClick: () => void handleSwitchToLegacyMode(),
          },
          t('companion.drawers.switchToLegacy'),
        ),
        h('p', { className: 'dfy-muted' }, t('companion.drawers.modeHint')),
      ),
    ),
  )
}

/**
 * Slide-over auxiliary drawers for the M3 companion shell (`matters`, `memory`, `settings`).
 */
export function createCompanionDrawers(store: DafeiyuClientStore): React.FC {
  return function CompanionDrawers(): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const activeDrawer = snap.activeDrawer
    if (!activeDrawer) return null

    const { t } = store
    const title =
      activeDrawer === 'matters'
        ? t('companion.drawers.mattersTitle')
        : activeDrawer === 'memory'
          ? t('companion.drawers.memoryTitle')
          : t('companion.drawers.settingsTitle')

    const body =
      activeDrawer === 'matters'
        ? renderMattersDrawerBody(store)
        : activeDrawer === 'memory'
          ? renderMemoryDrawerBody(store)
          : h(CompanionSettingsDrawerBody, { store })

    return h(
      'div',
      {
        className: 'dfy-companion-drawer-backdrop',
        onClick: (evt: React.MouseEvent<HTMLDivElement>) => {
          if (evt.target === evt.currentTarget) {
            store.setActiveDrawer(null)
          }
        },
        onKeyDown: (evt: React.KeyboardEvent<HTMLDivElement>) => {
          if (evt.key === 'Escape') {
            evt.stopPropagation()
            store.setActiveDrawer(null)
          }
        },
      },
      h(
        'aside',
        {
          className: 'dfy-companion-drawer',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': title,
        },
        h(
          'div',
          { className: 'dfy-companion-drawer-header' },
          h('h2', { className: 'dfy-companion-drawer-title' }, title),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              onClick: () => store.setActiveDrawer(null),
            },
            t('companion.drawers.close'),
          ),
        ),
        h('div', { className: 'dfy-companion-drawer-body' }, body),
      ),
    )
  }
}
