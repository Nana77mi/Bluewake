import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type CompanionHistoryMessage,
  type DafeiyuClientStore,
  type TranslateFn,
} from './api.js'
import { WhaleBrandIcon, type WhaleBrandIconProps } from './icons.js'

const h = React.createElement
const BrandIcon: React.FC<WhaleBrandIconProps> = WhaleBrandIcon

const CONSENT_SOURCES: ReadonlyArray<{
  id: 'dsh' | 'codex' | 'agy' | 'github'
  labelKey: string
}> = [
  { id: 'dsh', labelKey: 'companion.consentSourceDsh' },
  { id: 'codex', labelKey: 'companion.consentSourceCodex' },
  { id: 'agy', labelKey: 'companion.consentSourceAgy' },
  { id: 'github', labelKey: 'companion.consentSourceGithub' },
]

export interface AccountProfileLike {
  displayName?: string
  name?: string
  nickname?: string
}

export interface AccountUiLike {
  details?: {
    profile?: AccountProfileLike
  }
  getSnapshot?: () => {
    profile?: AccountProfileLike
  }
}

export interface CompanionOptionalContext {
  getOptionalService<T>(name: string): T | undefined
}

export interface CompanionViewsProps {
  renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode
  hasMessages?: boolean
  isEmpty?: boolean
  messageCount?: number
}

/**
 * Resolve greeting name strictly from user-set preference or optional host `accountUi` profile.
 * Returns `null` when unavailable so greetings stay neutral with zero hardcoded personal names.
 */
export function resolveCompanionDisplayName(
  store: DafeiyuClientStore,
  accountUi?: AccountUiLike,
): string | null {
  const saved = store.getSnapshot().companionState?.userDisplayName?.trim()
  if (saved) return saved

  const profile =
    accountUi?.details?.profile ??
    (typeof accountUi?.getSnapshot === 'function' ? accountUi.getSnapshot()?.profile : undefined)
  const candidate = (profile?.displayName ?? profile?.nickname ?? profile?.name ?? '').trim()
  return candidate.length > 0 ? candidate : null
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * Format natural date dividers (`今天` / `昨天` / `前天` / `M月D日`) with zero segment jargon.
 */
export function formatHistoryDateLabel(
  isoTime: string | undefined,
  t: TranslateFn,
  now: Date = new Date(),
): string | null {
  if (!isoTime) return null
  const parsed = new Date(isoTime)
  if (Number.isNaN(parsed.getTime())) return null

  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(parsed)) / 86_400_000)
  if (diffDays === 0) return t('companion.historyToday')
  if (diffDays === 1) return t('companion.historyYesterday')
  if (diffDays === 2) return t('companion.historyTwoDaysAgo')

  const month = parsed.getMonth() + 1
  const day = parsed.getDate()
  return t('companion.historyToday') === '今天'
    ? `${month}月${day}日`
    : `${parsed.toLocaleString('en', { month: 'short' })} ${day}`
}

function renderHistoryLedger(
  store: DafeiyuClientStore,
  messages: readonly CompanionHistoryMessage[],
  hasMore: boolean,
  loading: boolean,
): React.ReactElement | null {
  if (messages.length === 0 && !hasMore) return null
  const { t } = store

  const nodes: React.ReactNode[] = []
  if (hasMore) {
    nodes.push(
      h(
        'button',
        {
          key: 'load-more',
          type: 'button',
          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm dfy-companion-history-toggle',
          disabled: loading,
          onClick: () => {
            void store.loadCompanionHistory({ expand: true })
          },
        },
        loading ? t('companion.historyLoading') : `↑ ${t('companion.historyLoadMore')}`,
      ),
    )
  }

  let lastDateLabel: string | null = null
  for (const msg of messages) {
    const label = formatHistoryDateLabel(msg.time, t)
    if (label && label !== lastDateLabel) {
      lastDateLabel = label
      nodes.push(
        h(
          'div',
          { key: `date-${msg.id}`, className: 'dfy-companion-date-divider', role: 'separator' },
          label,
        ),
      )
    }

    const roleClass =
      msg.role === 'user'
        ? 'dfy-companion-history-msg dfy-companion-history-msg--user'
        : msg.role === 'notice'
          ? 'dfy-companion-history-msg dfy-companion-history-msg--notice'
          : 'dfy-companion-history-msg dfy-companion-history-msg--assistant'

    nodes.push(
      h(
        'div',
        { key: msg.id, className: roleClass, 'data-history-role': msg.role },
        msg.role === 'notice'
          ? h('span', { className: 'dfy-companion-notice-label' }, t('companion.historyNoticeLabel'))
          : null,
        msg.text,
      ),
    )
  }

  return h('section', { className: 'dfy-companion-history', 'data-testid': 'dfy-history-ledger' }, ...nodes)
}

/**
 * Create the `views` slot factory passed into `conversation.content` (`variant: 'embedded'`).
 * Renders the first-meeting welcome hero + transparent consent card before onboarding,
 * seamless cross-segment upward history ledger, and the native `conversation.session` chat view.
 */
export function createCompanionViews(
  store: DafeiyuClientStore,
  ctx?: CompanionOptionalContext,
): React.FC<CompanionViewsProps> {
  return function CompanionViews(props: CompanionViewsProps = {}): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store

    const [showConsent, setShowConsent] = React.useState(false)
    const [selectedSources, setSelectedSources] = React.useState({
      dsh: false,
      codex: false,
      agy: false,
      github: false,
    })
    const [globalBg, setGlobalBg] = React.useState(false)
    const [submitting, setSubmitting] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)

    const hasLiveMessages =
      props.hasMessages === true ||
      props.isEmpty === false ||
      (typeof props.messageCount === 'number' && props.messageCount > 0)
    const showWelcome =
      snap.companionState?.onboarded === false &&
      snap.companionHistory.length === 0 &&
      !hasLiveMessages

    const accountUi = ctx?.getOptionalService<AccountUiLike>('accountUi')
    const displayName = resolveCompanionDisplayName(store, accountUi)
    const greeting = displayName
      ? t('companion.welcomeGreetingNamed', { name: displayName })
      : t('companion.welcomeGreetingNeutral')

    const anySourceChecked =
      selectedSources.dsh || selectedSources.codex || selectedSources.agy || selectedSources.github

    async function completeWithConsent(opts: {
      sources: { dsh: boolean; codex: boolean; agy: boolean; github: boolean }
      globalBgProactiveEnabled: boolean
    }): Promise<void> {
      if (submitting) return
      setSubmitting(true)
      setError(null)
      try {
        await store.updateCompanionConsent({
          sources: opts.sources,
          globalBgProactiveEnabled: opts.globalBgProactiveEnabled,
          onboarded: true,
        })
      } catch (err) {
        setError(formatApiError(err))
      } finally {
        setSubmitting(false)
      }
    }

    const welcomeNode = showWelcome
      ? h(
          'section',
          {
            className: 'dfy-companion-welcome',
            'data-testid': 'dfy-companion-welcome',
          },
          h(
            'div',
            { className: 'dfy-companion-welcome-avatar' },
            h(BrandIcon, { size: 60, 'aria-hidden': true }),
          ),
          h('h1', { className: 'dfy-companion-welcome-title' }, greeting),
          h('p', { className: 'dfy-companion-welcome-body' }, t('companion.welcomeBody')),
          !showConsent
            ? h(
                'div',
                { className: 'dfy-companion-welcome-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-primary',
                    disabled: submitting,
                    onClick: () => setShowConsent(true),
                  },
                  t('companion.welcomeExplore'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn',
                    disabled: submitting,
                    onClick: () =>
                      void completeWithConsent({
                        sources: { dsh: false, codex: false, agy: false, github: false },
                        globalBgProactiveEnabled: false,
                      }),
                  },
                  t('companion.welcomeStartChat'),
                ),
              )
            : h(
                'div',
                {
                  className: 'dfy-companion-consent',
                  'data-testid': 'dfy-companion-consent-card',
                },
                h('h2', { className: 'dfy-companion-consent-title' }, t('companion.consentTitle')),
                h('p', { className: 'dfy-muted' }, t('companion.consentHint')),
                error
                  ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error)
                  : null,
                h(
                  'div',
                  { className: 'dfy-companion-consent-list' },
                  ...CONSENT_SOURCES.map((src) =>
                    h(
                      'label',
                      { key: src.id, className: 'dfy-checkbox-row' },
                      h('input', {
                        type: 'checkbox',
                        'data-source-id': src.id,
                        checked: selectedSources[src.id],
                        onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                          const checked = Boolean(evt.target.checked)
                          setSelectedSources((prev) => ({ ...prev, [src.id]: checked }))
                        },
                      }),
                      h('span', null, t(src.labelKey)),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dfy-companion-consent-bg' },
                  h(
                    'label',
                    { className: 'dfy-checkbox-row' },
                    h('input', {
                      type: 'checkbox',
                      'data-testid': 'dfy-consent-bg-toggle',
                      checked: globalBg,
                      onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                        setGlobalBg(Boolean(evt.target.checked))
                      },
                    }),
                    h('span', null, t('companion.consentBgToggle')),
                  ),
                  h('p', { className: 'dfy-muted' }, t('companion.consentBgNote')),
                ),
                h(
                  'div',
                  { className: 'dfy-companion-consent-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled: submitting,
                      onClick: () =>
                        void completeWithConsent({
                          sources: { dsh: false, codex: false, agy: false, github: false },
                          globalBgProactiveEnabled: false,
                        }),
                    },
                    t('companion.consentSkip'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                      'data-testid': 'dfy-consent-confirm',
                      disabled: !anySourceChecked || submitting,
                      onClick: () =>
                        void completeWithConsent({
                          sources: { ...selectedSources },
                          globalBgProactiveEnabled: globalBg,
                        }),
                    },
                    t('companion.consentConfirm'),
                  ),
                ),
              ),
          error && !showConsent
            ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error)
            : null,
        )
      : null

    const ledgerNode = showWelcome
      ? null
      : renderHistoryLedger(
          store,
          snap.companionHistory,
          snap.companionHistoryHasMore,
          snap.companionHistoryLoading,
        )

    const nativeChatNode =
      typeof props.renderSlot === 'function'
        ? props.renderSlot('conversation.session', { view: 'chat' })
        : null

    return h('div', { className: 'dfy-companion-views' }, welcomeNode, ledgerNode, nativeChatNode)
  }
}
