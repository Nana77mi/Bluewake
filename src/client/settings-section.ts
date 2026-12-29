import * as React from 'react'
import type { SettingsState } from '../shared/schemas.js'
import {
  formatApiError,
  useDafeiyuStore,
  type DafeiyuClientStore,
  type EngineStatusView,
  type TranslateFn,
} from './api.js'

const h = React.createElement

const BUILTIN_ENGINE_IDS = ['dsh', 'codex', 'agy'] as const

export interface SettingsDraft {
  language: 'zh' | 'en'
  allowlistRoots: string[]
  timezone: string
  redactionPatternsText: string
  enginePaths: Record<string, string>
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function settingsToDraft(settings: SettingsState): SettingsDraft {
  const enginePaths: Record<string, string> = {}
  for (const id of BUILTIN_ENGINE_IDS) {
    enginePaths[id] = settings.enginePaths?.[id] ?? ''
  }
  return {
    language: settings.language,
    allowlistRoots: [...settings.allowlistRoots],
    timezone: settings.timezone,
    redactionPatternsText: (settings.redactionPatterns ?? []).join('\n'),
    enginePaths,
  }
}

export function buildSettingsPatchFromDraft(
  draft: SettingsDraft,
  t: TranslateFn,
): { ok: true; patch: Record<string, unknown> } | { ok: false; error: string } {
  const tz = draft.timezone.trim()
  if (!tz) {
    return { ok: false, error: t('settings.timezone') }
  }

  const redactionPatterns = parseLines(draft.redactionPatternsText)
  for (const pattern of redactionPatterns) {
    try {
      new RegExp(pattern)
    } catch {
      return { ok: false, error: t('settings.invalidRedactionRegex', { pattern }) }
    }
  }

  const enginePaths: Record<string, string> = {}
  for (const [id, rawPath] of Object.entries(draft.enginePaths)) {
    const trimmed = rawPath.trim()
    if (trimmed) enginePaths[id] = trimmed
  }

  return {
    ok: true,
    patch: {
      language: draft.language,
      allowlistRoots: [...draft.allowlistRoots],
      timezone: tz,
      redactionPatterns,
      enginePaths,
    },
  }
}

/**
 * Minimal Companion Global Settings panel mounted in `SLOTS.settingsSection`.
 * Covers host-level settings that complement the companion Customize tab:
 * owner lease takeover, workspace allowlist roots, timezone/language,
 * external execution engine paths, and custom secret redaction patterns.
 */
export function createSettingsSection(store: DafeiyuClientStore): React.FC {
  return function SettingsSection(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t, api } = store
    const settings = snap.bootstrap?.settings
    const lease = snap.bootstrap?.lease
    const isOwner = lease?.isOwner ?? false

    const [draft, setDraft] = React.useState<SettingsDraft | null>(() =>
      settings ? settingsToDraft(settings) : null,
    )
    const [rootInput, setRootInput] = React.useState('')
    const [saving, setSaving] = React.useState(false)
    const [takingOver, setTakingOver] = React.useState(false)
    const [saveMessage, setSaveMessage] = React.useState<string | null>(null)
    const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
    const [engines, setEngines] = React.useState<EngineStatusView[]>([])
    const [probingEngines, setProbingEngines] = React.useState(false)
    const dirtyRef = React.useRef(false)
    const lastSyncedRef = React.useRef<string | null>(
      settings ? JSON.stringify(settings) : null,
    )

    React.useEffect(() => {
      if (!snap.bootstrap && !snap.loading) {
        const ac = new AbortController()
        void store.refresh(ac.signal)
        return () => ac.abort()
      }
      return undefined
    }, [snap.bootstrap, snap.loading])

    React.useEffect(() => {
      if (!settings || dirtyRef.current) return
      const serialized = JSON.stringify(settings)
      if (serialized === lastSyncedRef.current) return
      lastSyncedRef.current = serialized
      setDraft(settingsToDraft(settings))
    }, [settings])

    async function loadEngines(): Promise<void> {
      if (typeof api.listEngines !== 'function') return
      setProbingEngines(true)
      try {
        const res = await api.listEngines()
        setEngines(Array.isArray(res?.engines) ? res.engines : [])
      } catch {
        // Non-fatal probe error
      } finally {
        setProbingEngines(false)
      }
    }

    React.useEffect(() => {
      void loadEngines()
    }, [api])

    function updateDraft(fn: (prev: SettingsDraft) => SettingsDraft): void {
      dirtyRef.current = true
      setSaveMessage(null)
      setErrorMessage(null)
      setDraft((prev) => (prev ? fn(prev) : prev))
    }

    function handleAddRoot(): void {
      const trimmed = rootInput.trim()
      if (!trimmed) return
      updateDraft((prev) =>
        prev.allowlistRoots.includes(trimmed)
          ? prev
          : { ...prev, allowlistRoots: [...prev.allowlistRoots, trimmed] },
      )
      setRootInput('')
    }

    function handleRemoveRoot(target: string): void {
      updateDraft((prev) => ({
        ...prev,
        allowlistRoots: prev.allowlistRoots.filter((r) => r !== target),
      }))
    }

    async function handleSave(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      if (!draft || saving || !isOwner) return
      const built = buildSettingsPatchFromDraft(draft, t)
      if (!built.ok) {
        setErrorMessage(built.error)
        return
      }
      setSaving(true)
      setSaveMessage(null)
      setErrorMessage(null)
      try {
        const res = await api.patchSettings(built.patch)
        dirtyRef.current = false
        lastSyncedRef.current = JSON.stringify(res.settings)
        setDraft(settingsToDraft(res.settings))
        store.applySettings(res.settings)
        setSaveMessage(t('settings.saved'))
        void loadEngines()
      } catch (err) {
        setErrorMessage(formatApiError(err))
      } finally {
        setSaving(false)
      }
    }

    async function handleTakeOver(): Promise<void> {
      if (takingOver) return
      setTakingOver(true)
      setErrorMessage(null)
      try {
        await api.takeoverLease()
        await store.refresh({ force: true })
        await store.refreshCompanionState()
      } catch (err) {
        setErrorMessage(formatApiError(err))
      } finally {
        setTakingOver(false)
      }
    }

    if (!draft) {
      return h(
        'div',
        { className: 'dfy-settings', 'data-testid': 'dfy-settings-section' },
        h('h2', { className: 'dfy-title' }, t('settings.title')),
        h('p', { className: 'dfy-muted' }, t('common.loading')),
      )
    }

    const disabled = saving || !isOwner

    return h(
      'form',
      {
        className: 'dfy-settings',
        'data-testid': 'dfy-settings-section',
        onSubmit: handleSave,
      },
      h('h2', { className: 'dfy-title' }, t('settings.title')),
      h('p', { className: 'dfy-muted' }, t('settings.companionPanelHint')),

      !isOwner
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'status' },
            h(
              'span',
              null,
              t('settings.leasePassive', { pid: lease?.current?.pid ?? '?' }),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                'data-testid': 'dfy-settings-takeover-lease',
                disabled: takingOver,
                onClick: () => void handleTakeOver(),
              },
              takingOver ? t('companion.takingOver') : t('settings.takeOver'),
            ),
          )
        : null,

      errorMessage
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${errorMessage}`,
          )
        : null,

      saveMessage
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-success', role: 'status' },
            saveMessage,
          )
        : null,

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.allowlistTitle')),
        h('p', { className: 'dfy-muted' }, t('settings.allowlistHint')),
        h(
          'div',
          { className: 'dfy-row' },
          h('input', {
            type: 'text',
            className: 'dfy-input',
            'data-testid': 'dfy-settings-allowlist-input',
            style: { flex: 1 },
            value: rootInput,
            placeholder: t('settings.addPathPlaceholder'),
            disabled,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setRootInput(e.target.value),
            onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleAddRoot()
              }
            },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn',
              disabled: disabled || rootInput.trim().length === 0,
              onClick: handleAddRoot,
            },
            t('settings.addButton'),
          ),
        ),
        draft.allowlistRoots.length > 0
          ? h(
              'ul',
              { className: 'dfy-list' },
              ...draft.allowlistRoots.map((root) =>
                h(
                  'li',
                  { key: root, className: 'dfy-list-item' },
                  h('code', null, root),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled,
                      onClick: () => handleRemoveRoot(root),
                    },
                    t('settings.removeButton'),
                  ),
                ),
              ),
            )
          : h('p', { className: 'dfy-muted' }, t('settings.allowlistEmpty')),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.localeSectionTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.timezone')),
            h('input', {
              type: 'text',
              className: 'dfy-input',
              'data-testid': 'dfy-settings-timezone',
              value: draft.timezone,
              disabled,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, timezone: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.languageLabel')),
            h(
              'select',
              {
                className: 'dfy-select',
                'data-testid': 'dfy-settings-language',
                value: draft.language,
                disabled,
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                  updateDraft((p) => ({
                    ...p,
                    language: e.target.value === 'en' ? 'en' : 'zh',
                  })),
              },
              h('option', { value: 'zh' }, '中文'),
              h('option', { value: 'en' }, 'English'),
            ),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h(
          'div',
          { className: 'dfy-row-between' },
          h('h3', { className: 'dfy-section-title' }, t('settings.enginesTitle')),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: probingEngines,
              onClick: () => void loadEngines(),
            },
            t('settings.enginesReprobe'),
          ),
        ),
        h('p', { className: 'dfy-muted' }, t('settings.enginesHint')),
        h(
          'div',
          { className: 'dfy-list' },
          ...BUILTIN_ENGINE_IDS.map((id) => {
            const info = engines.find((e) => e.id === id)
            const statusText = info
              ? info.available
                ? info.version
                  ? t('settings.engineVersion', { version: info.version })
                  : t('settings.engineAvailable')
                : info.reason
                  ? `${t('settings.engineUnavailable')}: ${info.reason}`
                  : t('settings.engineUnavailable')
              : ''
            return h(
              'div',
              { key: id, className: 'dfy-field' },
              h(
                'div',
                { className: 'dfy-row-between' },
                h('span', { className: 'dfy-label' }, id.toUpperCase()),
                statusText ? h('span', { className: 'dfy-muted' }, statusText) : null,
              ),
              id !== 'dsh'
                ? h('input', {
                    type: 'text',
                    className: 'dfy-input',
                    value: draft.enginePaths[id] ?? '',
                    placeholder: t('settings.enginePathPlaceholder'),
                    disabled,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      updateDraft((p) => ({
                        ...p,
                        enginePaths: { ...p.enginePaths, [id]: e.target.value },
                      })),
                  })
                : null,
            )
          }),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.redactionTitle')),
        h('p', { className: 'dfy-muted' }, t('settings.redactionHint')),
        h('textarea', {
          className: 'dfy-textarea',
          rows: 3,
          value: draft.redactionPatternsText,
          placeholder: t('settings.redactionPlaceholder'),
          disabled,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
            updateDraft((p) => ({ ...p, redactionPatternsText: e.target.value })),
        }),
      ),

      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          {
            type: 'submit',
            className: 'dfy-btn dfy-btn-primary',
            'data-testid': 'dfy-settings-save',
            disabled,
          },
          t('settings.save'),
        ),
      ),
    )
  }
}
