import * as React from 'react'
import { DEFAULTS } from '../shared/constants.js'
import type { SettingsState } from '../shared/schemas.js'
import { formatApiError, useDafeiyuStore, type DafeiyuClientStore } from './api.js'

const h = React.createElement

export interface SettingsDraft {
  language: 'zh' | 'en'
  allowlistRoots: string[]
  compactThresholdRatio: string
  rotateAfterCompactRatio: string
  maxCompactionsPerSegment: string
  minTurnsForDailyRotate: string
  quietStart: string
  quietEnd: string
  timezone: string
  activityDays: string
  taskSessionDays: string
  segmentDays: string
  rejectCooldownDays: string
  stewardFallbackEnabled: boolean
}

export function createSettingsDraft(settings?: SettingsState): SettingsDraft {
  return {
    language: settings?.language ?? 'zh',
    allowlistRoots: [...(settings?.allowlistRoots ?? [])],
    compactThresholdRatio: String(
      settings?.compactThresholdRatio ?? DEFAULTS.compactThresholdRatio,
    ),
    rotateAfterCompactRatio: String(
      settings?.rotateAfterCompactRatio ?? DEFAULTS.rotateAfterCompactRatio,
    ),
    maxCompactionsPerSegment: String(
      settings?.maxCompactionsPerSegment ?? DEFAULTS.maxCompactionsPerSegment,
    ),
    minTurnsForDailyRotate: String(
      settings?.minTurnsForDailyRotate ?? DEFAULTS.minTurnsForDailyRotate,
    ),
    quietStart: settings?.quietHours?.start ?? DEFAULTS.quietHours.start,
    quietEnd: settings?.quietHours?.end ?? DEFAULTS.quietHours.end,
    timezone: settings?.timezone ?? 'UTC',
    activityDays: String(settings?.retentionDays?.activity ?? DEFAULTS.retentionDays.activity),
    taskSessionDays: String(
      settings?.retentionDays?.taskSessions ?? DEFAULTS.retentionDays.taskSessions,
    ),
    segmentDays: String(settings?.retentionDays?.segments ?? DEFAULTS.retentionDays.segments),
    rejectCooldownDays: String(
      settings?.retentionDays?.rejectCooldown ?? DEFAULTS.retentionDays.rejectCooldown,
    ),
    stewardFallbackEnabled: settings?.stewardFallbackEnabled ?? true,
  }
}

function parseNumericField(raw: string | number, label: string): number {
  const text = typeof raw === 'number' ? String(raw) : raw.trim()
  if (text.length === 0) {
    throw new Error(`${label} cannot be empty`)
  }
  const num = Number(text)
  if (!Number.isFinite(num)) {
    throw new Error(`${label} must be a valid number`)
  }
  return num
}

function parseRatioField(raw: string | number, label: string): number {
  const num = parseNumericField(raw, label)
  if (num < 0.1 || num > 0.95) {
    throw new Error(`${label} must be between 0.1 and 0.95`)
  }
  return num
}

function parsePositiveIntField(raw: string | number, label: string): number {
  const num = parseNumericField(raw, label)
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`${label} must be an integer >= 1`)
  }
  return num
}

export function buildSettingsPatch(draft: SettingsDraft): Partial<SettingsState> {
  return {
    language: draft.language,
    allowlistRoots: [...draft.allowlistRoots],
    compactThresholdRatio: parseRatioField(draft.compactThresholdRatio, 'Auto-compact threshold'),
    rotateAfterCompactRatio: parseRatioField(
      draft.rotateAfterCompactRatio,
      'Post-compact rotate threshold',
    ),
    maxCompactionsPerSegment: parsePositiveIntField(
      draft.maxCompactionsPerSegment,
      'Max compactions per segment',
    ),
    minTurnsForDailyRotate: parsePositiveIntField(
      draft.minTurnsForDailyRotate,
      'Minimum turns for daily rotate',
    ),
    quietHours: {
      start: draft.quietStart.trim() || DEFAULTS.quietHours.start,
      end: draft.quietEnd.trim() || DEFAULTS.quietHours.end,
    },
    timezone: draft.timezone.trim() || 'UTC',
    retentionDays: {
      activity: parsePositiveIntField(draft.activityDays, 'Activity pool retention days'),
      taskSessions: parsePositiveIntField(draft.taskSessionDays, 'Task sessions retention days'),
      segments: parsePositiveIntField(draft.segmentDays, 'Archived segments retention days'),
      rejectCooldown: parsePositiveIntField(draft.rejectCooldownDays, 'Reject cooldown days'),
    },
    stewardFallbackEnabled: draft.stewardFallbackEnabled,
  }
}

export function serializeSettingsSnapshot(settings: SettingsState | undefined): string | null {
  return settings ? JSON.stringify(settings) : null
}

export function shouldSyncSettingsDraft(opts: {
  dirty: boolean
  nextSettings: SettingsState | undefined
  lastSyncedSerialized: string | null
}): boolean {
  if (opts.dirty || !opts.nextSettings) return false
  return serializeSettingsSnapshot(opts.nextSettings) !== opts.lastSyncedSerialized
}

export function createSettingsSection(store: DafeiyuClientStore): React.FC {
  return function SettingsSection(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t, api } = store

    const [draft, setDraft] = React.useState<SettingsDraft>(() =>
      createSettingsDraft(snap.bootstrap?.settings),
    )
    const [dirty, setDirty] = React.useState(false)
    const [newRoot, setNewRoot] = React.useState('')
    const [saving, setSaving] = React.useState(false)
    const [takingOver, setTakingOver] = React.useState(false)
    const [savedNotice, setSavedNotice] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    const lastSyncedSerializedRef = React.useRef<string | null>(
      serializeSettingsSnapshot(snap.bootstrap?.settings),
    )
    const mountedRef = React.useRef(true)

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [])

    React.useEffect(() => {
      if (!snap.bootstrap && !snap.loading) {
        const ac = new AbortController()
        void store.refresh(ac.signal)
        return () => ac.abort()
      }
      return undefined
    }, [snap.bootstrap, snap.loading])

    React.useEffect(() => {
      const nextSettings = snap.bootstrap?.settings
      if (
        shouldSyncSettingsDraft({
          dirty,
          nextSettings,
          lastSyncedSerialized: lastSyncedSerializedRef.current,
        })
      ) {
        lastSyncedSerializedRef.current = serializeSettingsSnapshot(nextSettings)
        setDraft(createSettingsDraft(nextSettings))
      }
    }, [snap.bootstrap?.settings, dirty])

    const lease = snap.bootstrap?.lease
    const isOwner = lease?.isOwner ?? false

    function updateDraft(updater: (prev: SettingsDraft) => SettingsDraft): void {
      setDirty(true)
      setSavedNotice(false)
      setDraft(updater)
    }

    function handleAddRoot(): void {
      const trimmed = newRoot.trim()
      if (!trimmed) return
      updateDraft((prev) => ({
        ...prev,
        allowlistRoots: prev.allowlistRoots.includes(trimmed)
          ? prev.allowlistRoots
          : [...prev.allowlistRoots, trimmed],
      }))
      setNewRoot('')
    }

    function handleRemoveRoot(root: string): void {
      updateDraft((prev) => ({
        ...prev,
        allowlistRoots: prev.allowlistRoots.filter((item) => item !== root),
      }))
    }

    async function handleSave(evt: React.FormEvent): Promise<void> {
      evt.preventDefault()
      if (!isOwner || saving) return
      setSaving(true)
      setError(null)
      setSavedNotice(false)
      try {
        const patch = buildSettingsPatch(draft)
        const res = await api.patchSettings(patch)
        if (res?.settings) {
          if (mountedRef.current) {
            lastSyncedSerializedRef.current = serializeSettingsSnapshot(res.settings)
            setDraft(createSettingsDraft(res.settings))
          }
          const latestSnap = store.getSnapshot()
          if (latestSnap.bootstrap) {
            store.applyBootstrap({
              ...latestSnap.bootstrap,
              settings: res.settings,
            })
          }
        }
        await store.refresh({ force: true })
        if (mountedRef.current) {
          setDirty(false)
          setSavedNotice(true)
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setSaving(false)
        }
      }
    }

    async function handleTakeOver(): Promise<void> {
      if (!lease || isOwner || takingOver) return
      setTakingOver(true)
      setError(null)
      setSavedNotice(false)
      try {
        await api.takeoverLease()
        await store.refresh({ force: true })
      } catch (err) {
        if (mountedRef.current) {
          setError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setTakingOver(false)
        }
      }
    }

    const leaseLabel = !lease
      ? t('settings.leaseUnknown')
      : lease.isOwner
        ? t('settings.leaseOwner', {
            pid: lease.current?.pid ?? '?',
            hostKind: lease.current?.hostKind ?? 'dsh',
          })
        : lease.current
          ? t('settings.leasePassive', { pid: lease.current.pid })
          : t('settings.leaseUnknown')

    return h(
      'form',
      { className: 'dfy-settings', onSubmit: handleSave },
      h(
        'div',
        null,
        h('h2', { className: 'dfy-title' }, t('settings.title')),
        h('p', { className: 'dfy-subtitle' }, t('settings.subtitle')),
      ),

      !isOwner && snap.bootstrap
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'status' },
            h('span', null, t('settings.passiveWarning')),
          )
        : null,

      saving || takingOver || snap.loading
        ? h(
            'div',
            { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('common.loading') },
            h('div', { className: 'dfy-progress-bar' }),
          )
        : null,

      error
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${error}`,
          )
        : null,

      savedNotice
        ? h('div', { className: 'dfy-banner', role: 'status' }, t('settings.saved'))
        : null,

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.leaseTitle')),
        h(
          'div',
          { className: 'dfy-row-between' },
          h('span', null, leaseLabel),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: !lease || isOwner || takingOver,
              onClick: () => void handleTakeOver(),
            },
            t('settings.takeOver'),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.allowlistTitle')),
        h(
          'div',
          { className: 'dfy-row' },
          h('input', {
            type: 'text',
            className: 'dfy-input',
            style: { flex: 1 },
            value: newRoot,
            placeholder: t('settings.addPathPlaceholder'),
            disabled: !isOwner || saving,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setNewRoot(e.target.value),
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
              className: 'dfy-btn dfy-btn-sm',
              disabled: !isOwner || saving || newRoot.trim().length === 0,
              onClick: handleAddRoot,
            },
            t('settings.addButton'),
          ),
        ),
        draft.allowlistRoots.length === 0
          ? h('p', { className: 'dfy-muted' }, t('settings.allowlistEmpty'))
          : h(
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
                      disabled: !isOwner || saving,
                      onClick: () => handleRemoveRoot(root),
                    },
                    t('settings.removeButton'),
                  ),
                ),
              ),
            ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.thresholdsTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.compactThreshold')),
            h('input', {
              type: 'number',
              step: '0.05',
              min: '0.1',
              max: '0.95',
              className: 'dfy-input',
              value: draft.compactThresholdRatio,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, compactThresholdRatio: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.rotateThreshold')),
            h('input', {
              type: 'number',
              step: '0.05',
              min: '0.1',
              max: '0.95',
              className: 'dfy-input',
              value: draft.rotateAfterCompactRatio,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, rotateAfterCompactRatio: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.maxCompactions')),
            h('input', {
              type: 'number',
              min: '1',
              className: 'dfy-input',
              value: draft.maxCompactionsPerSegment,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, maxCompactionsPerSegment: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.minTurnsDailyRotate')),
            h('input', {
              type: 'number',
              min: '1',
              className: 'dfy-input',
              value: draft.minTurnsForDailyRotate,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, minTurnsForDailyRotate: e.target.value })),
            }),
          ),
        ),
        h(
          'div',
          { className: 'dfy-row-between' },
          h('span', null, t('settings.fallbackSwitchLabel')),
          h(
            'button',
            {
              type: 'button',
              role: 'switch',
              'aria-label': t('settings.fallbackSwitchLabel'),
              'aria-checked': draft.stewardFallbackEnabled,
              className: 'dfy-switch',
              disabled: !isOwner || saving,
              onClick: () =>
                updateDraft((p) => ({ ...p, stewardFallbackEnabled: !p.stewardFallbackEnabled })),
            },
            h('span', { className: 'dfy-switch-thumb' }),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.quietHoursTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.quietStart')),
            h('input', {
              type: 'text',
              className: 'dfy-input',
              value: draft.quietStart,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, quietStart: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.quietEnd')),
            h('input', {
              type: 'text',
              className: 'dfy-input',
              value: draft.quietEnd,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, quietEnd: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.timezone')),
            h('input', {
              type: 'text',
              className: 'dfy-input',
              value: draft.timezone,
              disabled: !isOwner || saving,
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
                value: draft.language,
                disabled: !isOwner || saving,
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                  updateDraft((p) => ({ ...p, language: e.target.value === 'en' ? 'en' : 'zh' })),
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
        h('h3', { className: 'dfy-section-title' }, t('settings.retentionTitle')),
        h(
          'div',
          { className: 'dfy-grid-2' },
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.activityDays')),
            h('input', {
              type: 'number',
              min: '1',
              className: 'dfy-input',
              value: draft.activityDays,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, activityDays: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.taskSessionDays')),
            h('input', {
              type: 'number',
              min: '1',
              className: 'dfy-input',
              value: draft.taskSessionDays,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, taskSessionDays: e.target.value })),
            }),
          ),
          h(
            'label',
            { className: 'dfy-field' },
            h('span', { className: 'dfy-label' }, t('settings.segmentDays')),
            h('input', {
              type: 'number',
              min: '1',
              className: 'dfy-input',
              value: draft.segmentDays,
              disabled: !isOwner || saving,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                updateDraft((p) => ({ ...p, segmentDays: e.target.value })),
            }),
          ),
        ),
      ),

      h(
        'section',
        { className: 'dfy-card' },
        h('h3', { className: 'dfy-section-title' }, t('settings.m2NoteTitle')),
        h('p', { className: 'dfy-muted' }, t('settings.m2NoteBody')),
      ),

      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          {
            type: 'submit',
            className: 'dfy-btn dfy-btn-primary',
            disabled: !isOwner || saving,
          },
          t('settings.save'),
        ),
      ),
    )
  }
}
