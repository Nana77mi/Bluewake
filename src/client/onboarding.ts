import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type BootstrapState,
  type DafeiyuClientStore,
} from './api.js'
import { WhaleBrandIcon, type WhaleBrandIconProps } from './icons.js'

const h = React.createElement
const BrandIcon: React.FC<WhaleBrandIconProps> = WhaleBrandIcon

export interface OnboardingViewProps {
  store: DafeiyuClientStore
  bootstrap: BootstrapState
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function OnboardingView({ store, bootstrap }: OnboardingViewProps): React.ReactElement {
  const { t, api } = store
  const settings = bootstrap.settings
  const isOwner = bootstrap.lease?.isOwner ?? false
  const ownerPid = bootstrap.lease?.current?.pid

  const [allowlistRoots, setAllowlistRoots] = React.useState<string[]>(
    () => [...(settings?.allowlistRoots ?? [])],
  )
  const [rootInput, setRootInput] = React.useState('')
  const [quietStart, setQuietStart] = React.useState(() => settings?.quietHours?.start ?? '23:00')
  const [quietEnd, setQuietEnd] = React.useState(() => settings?.quietHours?.end ?? '08:00')
  const [timezone, setTimezone] = React.useState(() => settings?.timezone ?? defaultTimezone())
  const [language, setLanguage] = React.useState<'zh' | 'en'>(() => settings?.language ?? 'zh')
  const [selectedSources, setSelectedSources] = React.useState<{
    dsh: boolean
    agy: boolean
    codex: boolean
  }>({
    dsh: false,
    agy: false,
    codex: false,
  })
  const [submitting, setSubmitting] = React.useState(false)
  const [takingOver, setTakingOver] = React.useState(false)
  const [actionError, setActionError] = React.useState<string | null>(null)
  const initializedRef = React.useRef(Boolean(settings))
  const rootsInitializedRef = React.useRef(settings?.allowlistRoots !== undefined)
  const rootsDirtyRef = React.useRef(false)
  const step2DirtyRef = React.useRef(false)

  React.useEffect(() => {
    if (!rootsInitializedRef.current && !rootsDirtyRef.current && settings?.allowlistRoots !== undefined) {
      rootsInitializedRef.current = true
      setAllowlistRoots([...settings.allowlistRoots])
    }
    if (!initializedRef.current && !step2DirtyRef.current && settings) {
      initializedRef.current = true
      setQuietStart(settings.quietHours?.start ?? '23:00')
      setQuietEnd(settings.quietHours?.end ?? '08:00')
      setTimezone(settings.timezone || defaultTimezone())
      setLanguage(settings.language ?? 'zh')
    }
  }, [settings])

  function handleAddRoot(): void {
    const trimmed = rootInput.trim()
    if (!trimmed) return
    rootsDirtyRef.current = true
    setAllowlistRoots((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]))
    setRootInput('')
  }

  function handleRemoveRoot(target: string): void {
    rootsDirtyRef.current = true
    setAllowlistRoots((prev) => prev.filter((item) => item !== target))
  }

  async function handleTakeOver(): Promise<void> {
    if (takingOver) return
    setTakingOver(true)
    setActionError(null)
    try {
      await api.takeoverLease()
      await store.refresh({ force: true })
    } catch (err) {
      setActionError(formatApiError(err))
    } finally {
      setTakingOver(false)
    }
  }

  async function handleSubmit(evt: React.FormEvent): Promise<void> {
    evt.preventDefault()
    if (submitting || !isOwner) return
    setSubmitting(true)
    setActionError(null)
    try {
      const enabledSources: Record<string, boolean> = {}
      if (selectedSources.dsh) enabledSources.dsh = true
      if (selectedSources.agy) enabledSources.agy = true
      if (selectedSources.codex) enabledSources.codex = true

      const res = await api.completeOnboarding({
        allowlistRoots,
        quietHours: {
          start: quietStart.trim() || '23:00',
          end: quietEnd.trim() || '08:00',
        },
        timezone: timezone.trim() || defaultTimezone(),
        language,
        ...(Object.keys(enabledSources).length > 0 ? { enabledSources } : {}),
      })
      store.applyBootstrap(res.state)
      const targetSessionId = res.activeSegment?.sessionId ?? res.state.activeSegment?.sessionId
      if (targetSessionId) {
        store.openStewardSession(targetSessionId)
      }
    } catch (err) {
      setActionError(formatApiError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return h(
    'form',
    { className: 'dfy-onboarding', onSubmit: handleSubmit },
    h(
      'div',
      { className: 'dfy-brand-header' },
      h('div', { className: 'dfy-brand-mark' }, h(BrandIcon, { size: 44 })),
      h(
        'div',
        null,
        h('h1', { className: 'dfy-title' }, t('onboarding.title')),
        h('p', { className: 'dfy-subtitle' }, t('onboarding.subtitle')),
      ),
    ),

    !isOwner
      ? h(
          'div',
          { className: 'dfy-banner dfy-banner-passive', role: 'status' },
          h('span', null, t('onboarding.passiveNotice', { pid: ownerPid ?? '?' })),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              disabled: takingOver,
              onClick: () => void handleTakeOver(),
            },
            t('onboarding.takeOverButton'),
          ),
        )
      : null,

    actionError
      ? h(
          'div',
          { className: 'dfy-banner dfy-banner-error', role: 'alert' },
          `${t('common.errorPrefix')}${actionError}`,
        )
      : null,

    submitting || takingOver
      ? h(
          'div',
          { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('onboarding.starting') },
          h('div', { className: 'dfy-progress-bar' }),
        )
      : null,

    h(
      'section',
      { className: 'dfy-card' },
      h('h2', { className: 'dfy-section-title' }, t('onboarding.step1Title')),
      h('p', { className: 'dfy-muted' }, t('onboarding.step1Hint')),
      h(
        'div',
        { className: 'dfy-row' },
        h('input', {
          type: 'text',
          className: 'dfy-input',
          style: { flex: 1 },
          value: rootInput,
          placeholder: t('onboarding.addRootPlaceholder'),
          disabled: submitting,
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
            disabled: submitting || rootInput.trim().length === 0,
            onClick: handleAddRoot,
          },
          t('onboarding.addRootButton'),
        ),
      ),
      allowlistRoots.length > 0
        ? h(
            'ul',
            { className: 'dfy-list' },
            ...allowlistRoots.map((root) =>
              h(
                'li',
                { key: root, className: 'dfy-list-item' },
                h('code', null, root),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    disabled: submitting,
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
      h('h2', { className: 'dfy-section-title' }, t('onboarding.step2Title')),
      h(
        'div',
        { className: 'dfy-grid-2' },
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('onboarding.quietStartLabel')),
          h('input', {
            type: 'text',
            className: 'dfy-input',
            value: quietStart,
            disabled: submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              step2DirtyRef.current = true
              setQuietStart(e.target.value)
            },
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('onboarding.quietEndLabel')),
          h('input', {
            type: 'text',
            className: 'dfy-input',
            value: quietEnd,
            disabled: submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              step2DirtyRef.current = true
              setQuietEnd(e.target.value)
            },
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('onboarding.timezoneLabel')),
          h('input', {
            type: 'text',
            className: 'dfy-input',
            value: timezone,
            disabled: submitting,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              step2DirtyRef.current = true
              setTimezone(e.target.value)
            },
          }),
        ),
        h(
          'label',
          { className: 'dfy-field' },
          h('span', { className: 'dfy-label' }, t('onboarding.languageLabel')),
          h(
            'select',
            {
              className: 'dfy-select',
              value: language,
              disabled: submitting,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                step2DirtyRef.current = true
                setLanguage(e.target.value === 'en' ? 'en' : 'zh')
              },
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
      h('h2', { className: 'dfy-section-title' }, t('onboarding.sourcesTitle')),
      h('p', { className: 'dfy-muted' }, t('onboarding.sourcesHint')),
      h(
        'div',
        { className: 'dfy-list' },
        ...(
          [
            { id: 'dsh', labelKey: 'onboarding.sourceDsh' },
            { id: 'agy', labelKey: 'onboarding.sourceAgy' },
            { id: 'codex', labelKey: 'onboarding.sourceCodex' },
          ] as const
        ).map((src) =>
          h(
            'label',
            { key: src.id, className: 'dfy-checkbox-row' },
            h('input', {
              type: 'checkbox',
              checked: selectedSources[src.id],
              disabled: submitting,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                const checked = e.target.checked
                setSelectedSources((prev) => ({ ...prev, [src.id]: checked }))
              },
            }),
            h('span', null, t(src.labelKey)),
          ),
        ),
      ),
    ),

    h(
      'section',
      { className: 'dfy-card' },
      h('h2', { className: 'dfy-section-title' }, t('onboarding.step3Title')),
      h('p', { className: 'dfy-muted' }, t('onboarding.step3Body')),
      h(
        'div',
        { className: 'dfy-row' },
        h(
          'button',
          {
            type: 'submit',
            className: 'dfy-btn dfy-btn-primary',
            disabled: submitting || !isOwner,
          },
          submitting ? t('onboarding.starting') : t('onboarding.startButton'),
        ),
      ),
    ),
  )
}

export function createMainDafeiyuView(store: DafeiyuClientStore): React.FC {
  return function MainDafeiyuView(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const redirectedSessionRef = React.useRef<string | null>(null)
    const [takingOver, setTakingOver] = React.useState(false)
    const [actionError, setActionError] = React.useState<string | null>(null)

    React.useEffect(() => {
      if (!snap.bootstrap && !snap.loading) {
        const ac = new AbortController()
        void store.refresh(ac.signal)
        return () => ac.abort()
      }
      return undefined
    }, [snap.bootstrap, snap.loading])

    React.useEffect(() => {
      const activeSessionId = snap.bootstrap?.activeSegment?.sessionId
      if (snap.bootstrap?.onboarded && activeSessionId) {
        if (redirectedSessionRef.current !== activeSessionId) {
          redirectedSessionRef.current = activeSessionId
          store.openStewardSession(activeSessionId)
        }
      } else {
        redirectedSessionRef.current = null
      }
    }, [snap.bootstrap?.onboarded, snap.bootstrap?.activeSegment?.sessionId])

    if (!snap.bootstrap && snap.loading) {
      return h(
        'div',
        { className: 'dfy-onboarding' },
        h(
          'div',
          { className: 'dfy-brand-header' },
          h(BrandIcon, { size: 36 }),
          h('span', null, t('onboarding.loading')),
        ),
        h(
          'div',
          { className: 'dfy-progress', role: 'progressbar', 'aria-label': t('onboarding.loading') },
          h('div', { className: 'dfy-progress-bar' }),
        ),
      )
    }

    if (!snap.bootstrap) {
      return h(
        'div',
        { className: 'dfy-onboarding' },
        h(
          'div',
          { className: 'dfy-banner dfy-banner-error', role: 'alert' },
          h('span', null, `${t('common.errorPrefix')}${snap.error ?? t('common.loading')}`),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              onClick: () => void store.refresh({ force: true }),
            },
            t('onboarding.retryButton'),
          ),
        ),
      )
    }

    if (!snap.bootstrap.onboarded) {
      return h(OnboardingView, { store, bootstrap: snap.bootstrap })
    }

    const activeSegment = snap.bootstrap.activeSegment
    const isOwner = snap.bootstrap.lease?.isOwner ?? false

    async function handleTakeOver(): Promise<void> {
      setTakingOver(true)
      setActionError(null)
      try {
        await store.api.takeoverLease()
        await store.refresh({ force: true })
      } catch (err) {
        setActionError(formatApiError(err))
      } finally {
        setTakingOver(false)
      }
    }

    return h(
      'div',
      { className: 'dfy-onboarding' },
      h(
        'div',
        { className: 'dfy-brand-header' },
        h(BrandIcon, { size: 36 }),
        h(
          'div',
          null,
          h('h1', { className: 'dfy-title' }, t('meta.title')),
          h(
            'p',
            { className: 'dfy-subtitle' },
            activeSegment
              ? t('segmentBar.segmentLabel', { seq: activeSegment.seq })
              : t('onboarding.noActiveSegment'),
          ),
        ),
      ),
      !isOwner
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-passive', role: 'status' },
            h(
              'span',
              null,
              t('onboarding.passiveNotice', { pid: snap.bootstrap.lease?.current?.pid ?? '?' }),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                disabled: takingOver,
                onClick: () => void handleTakeOver(),
              },
              t('onboarding.takeOverButton'),
            ),
          )
        : null,
      actionError
        ? h(
            'div',
            { className: 'dfy-banner dfy-banner-error', role: 'alert' },
            `${t('common.errorPrefix')}${actionError}`,
          )
        : null,
      activeSegment
        ? h(
            'div',
            { className: 'dfy-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-primary',
                onClick: () => store.openStewardSession(activeSegment.sessionId),
              },
              t('onboarding.openActiveSegment'),
            ),
          )
        : h(
            'div',
            { className: 'dfy-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn',
                onClick: () => void store.refresh({ force: true }),
              },
              t('onboarding.retryButton'),
            ),
          ),
    )
  }
}
