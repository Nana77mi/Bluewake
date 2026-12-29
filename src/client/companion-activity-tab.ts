import * as React from 'react'
import {
  useDafeiyuStore,
  type CommitmentReminderPolicy,
  type DafeiyuClientStore,
  type FollowUpViewItem,
  type SilentReason,
  type TimelineDisplayItem,
  type TranslateFn,
} from './api.js'

const h = React.createElement

const UNDO_TIMEOUT_MS = 5000
const INTERVAL_PRESETS = [15, 30, 60, 120, 240, 1440] as const

const KNOWN_SILENT_REASONS: ReadonlySet<SilentReason> = new Set([
  'no_new_signals',
  'quiet_hours',
  'cooldown',
  'daily_message_cap',
  'below_contact_threshold',
  'false_alarm_verified',
  'budget_capped',
  'passive_lease',
])

interface PolicyDraft {
  checkIntervalMinutes: number
  contactLevelOverride: 'inherit' | 'priority'
  bypassQuietHours: boolean
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDateTimeShort(iso: string | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatTimeShort(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatInterval(minutes: number, t: TranslateFn): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return t('companion.activity.intervalHourly')
  }
  if (minutes === 60) return t('companion.activity.intervalHourly')
  if (minutes === 1440) return t('companion.activity.intervalDaily')
  if (minutes > 60 && minutes % 60 === 0) {
    return t('companion.activity.intervalHours', { hours: minutes / 60 })
  }
  return t('companion.activity.intervalMinutes', { minutes: Math.round(minutes) })
}

function formatSilentReason(reason: SilentReason | undefined, t: TranslateFn): string | null {
  if (!reason || !KNOWN_SILENT_REASONS.has(reason)) return null
  return t(`companion.activity.silent.${reason}`)
}

function statusLabelForItem(status: FollowUpViewItem['status'], t: TranslateFn): string {
  switch (status) {
    case 'paused':
      return t('companion.activity.statusPaused')
    case 'waiting_external':
      return t('companion.activity.statusWaitingExternal')
    case 'blocked':
      return t('companion.activity.statusBlocked')
    case 'snoozed':
      return t('companion.activity.statusSnoozed')
    default:
      return t('companion.activity.statusActive')
  }
}

function dayHeadingForKey(dayKey: 'today' | 'yesterday' | 'earlier', t: TranslateFn): string {
  switch (dayKey) {
    case 'today':
      return t('companion.activity.dayToday')
    case 'yesterday':
      return t('companion.activity.dayYesterday')
    default:
      return t('companion.activity.dayEarlier')
  }
}

function formatAggregateTitle(
  dayKey: 'today' | 'yesterday' | 'earlier',
  item: TimelineDisplayItem,
  t: TranslateFn,
): string {
  if (typeof item.aggregatedCount !== 'number') {
    return item.title
  }
  if (/^(今天|昨天|today|yesterday)/i.test(item.title.trim())) {
    return item.title
  }
  if (dayKey === 'today') {
    return t('companion.activity.quietAggregateToday', { count: item.aggregatedCount })
  }
  if (dayKey === 'yesterday') {
    return t('companion.activity.quietAggregateYesterday', { count: item.aggregatedCount })
  }
  return t('companion.activity.quietAggregateEarlier', { count: item.aggregatedCount })
}

function initialPolicyDraft(item: FollowUpViewItem): PolicyDraft {
  return {
    checkIntervalMinutes:
      item.reminderPolicy?.checkIntervalMinutes ?? item.checkIntervalMinutes ?? 60,
    contactLevelOverride: item.reminderPolicy?.contactLevelOverride ?? 'inherit',
    bypassQuietHours: Boolean(item.reminderPolicy?.bypassQuietHours),
  }
}

function buildIntervalOptions(currentMinutes: number): number[] {
  const values = new Set<number>(INTERVAL_PRESETS)
  if (Number.isFinite(currentMinutes) && currentMinutes > 0) {
    values.add(Math.round(currentMinutes))
  }
  return Array.from(values).sort((a, b) => a - b)
}

/**
 * Create the Dot-style `动态` (`Activity`) tab component rendered inside the right companion panel.
 * Displays deduplicated single-line follow-ups (zero permanent action buttons until expanded),
 * natural-language silent reasons, collapsed `<details>` technical telemetry, per-item reminder
 * policy controls, 5s Undo toast on end follow-up, optional standalone matters, global check strip,
 * and day-grouped timeline with expandable aggregated routine checks.
 */
export function createCompanionActivityTab(store: DafeiyuClientStore): React.FC {
  return function CompanionActivityTab(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const view = snap.activityView
    const isPassiveLease = Boolean(snap.bootstrap?.lease && !snap.bootstrap.lease.isOwner)
    const checkBusy =
      snap.checkingInFlight || Boolean(snap.companionState?.checkTelemetry?.activeChecking)

    const [expandedIds, setExpandedIds] = React.useState<Record<string, boolean>>({})
    const [policyOpenIds, setPolicyOpenIds] = React.useState<Record<string, boolean>>({})
    const [policyDrafts, setPolicyDrafts] = React.useState<Record<string, PolicyDraft>>({})
    const [policySavingById, setPolicySavingById] = React.useState<Record<string, boolean>>({})
    const [policySavedId, setPolicySavedId] = React.useState<string | null>(null)
    const [rowBusyById, setRowBusyById] = React.useState<Record<string, boolean>>({})
    const [rowErrorById, setRowErrorById] = React.useState<Record<string, string>>({})
    const [expandedAggIds, setExpandedAggIds] = React.useState<Record<string, boolean>>({})
    const [undoToast, setUndoToast] = React.useState<{
      commitmentId: string
      title: string
    } | null>(null)
    const [undoBusy, setUndoBusy] = React.useState(false)
    const [undoError, setUndoError] = React.useState<string | null>(null)

    const undoTimerRef = React.useRef<ReturnType<typeof globalThis.setTimeout> | null>(null)

    function clearUndoTimer(): void {
      if (undoTimerRef.current !== null) {
        globalThis.clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
    }

    React.useEffect(() => {
      if (!store.getSnapshot().activityView) {
        void store.refreshCompanionActivityView()
      }
    }, [store])

    React.useEffect(() => {
      const targetId = snap.focusedCommitmentId
      if (!targetId) return
      setExpandedIds((prev) => (prev[targetId] ? prev : { ...prev, [targetId]: true }))
    }, [snap.focusedCommitmentId])

    React.useEffect(() => {
      return () => {
        clearUndoTimer()
      }
    }, [])

    function setRowError(id: string, message: string | null): void {
      setRowErrorById((prev) => {
        if (message === null) {
          if (!(id in prev)) return prev
          const next = { ...prev }
          delete next[id]
          return next
        }
        return { ...prev, [id]: message }
      })
    }

    function toggleExpanded(id: string): void {
      setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
    }

    function togglePolicyOpen(item: FollowUpViewItem): void {
      const nextOpen = !policyOpenIds[item.id]
      setPolicyOpenIds((prev) => ({ ...prev, [item.id]: nextOpen }))
      if (nextOpen && !policyDrafts[item.id]) {
        setPolicyDrafts((prev) => ({ ...prev, [item.id]: initialPolicyDraft(item) }))
      }
      if (policySavedId === item.id) {
        setPolicySavedId(null)
      }
    }

    function updatePolicyDraft(item: FollowUpViewItem, patch: Partial<PolicyDraft>): void {
      setPolicySavedId((prev) => (prev === item.id ? null : prev))
      setPolicyDrafts((prev) => ({
        ...prev,
        [item.id]: {
          ...(prev[item.id] ?? initialPolicyDraft(item)),
          ...patch,
        },
      }))
    }

    function setBusyKey(
      setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
      id: string,
      busy: boolean,
    ): void {
      setter((prev) => {
        if (busy) {
          return prev[id] ? prev : { ...prev, [id]: true }
        }
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }

    async function handleSavePolicy(item: FollowUpViewItem): Promise<void> {
      if (isPassiveLease || policySavingById[item.id]) return
      const draft = policyDrafts[item.id] ?? initialPolicyDraft(item)
      const reminderPolicy: CommitmentReminderPolicy = {
        checkIntervalMinutes: draft.checkIntervalMinutes,
        contactLevelOverride: draft.contactLevelOverride,
        bypassQuietHours: draft.bypassQuietHours,
      }
      setBusyKey(setPolicySavingById, item.id, true)
      setPolicySavedId(null)
      setRowError(item.id, null)
      try {
        await store.patchCompanionCommitment(item.id, { reminderPolicy })
        setPolicySavedId(item.id)
      } catch {
        setRowError(item.id, t('companion.activity.actionError'))
      } finally {
        setBusyKey(setPolicySavingById, item.id, false)
      }
    }

    async function handleTogglePause(item: FollowUpViewItem): Promise<void> {
      if (isPassiveLease || rowBusyById[item.id]) return
      const nextState = item.status === 'paused' ? 'active' : 'paused'
      setBusyKey(setRowBusyById, item.id, true)
      setRowError(item.id, null)
      try {
        await store.patchCompanionCommitment(item.id, { state: nextState })
      } catch {
        setRowError(item.id, t('companion.activity.actionError'))
      } finally {
        setBusyKey(setRowBusyById, item.id, false)
      }
    }

    async function handleCheckItem(item: FollowUpViewItem): Promise<void> {
      if (isPassiveLease || checkBusy || rowBusyById[item.id]) return
      setBusyKey(setRowBusyById, item.id, true)
      setRowError(item.id, null)
      try {
        await store.triggerCompanionCheckNow(item.id)
      } catch {
        setRowError(item.id, t('companion.activity.actionError'))
      } finally {
        setBusyKey(setRowBusyById, item.id, false)
      }
    }

    async function handleEndFollowUp(item: FollowUpViewItem): Promise<void> {
      if (isPassiveLease || rowBusyById[item.id]) return
      setBusyKey(setRowBusyById, item.id, true)
      setRowError(item.id, null)
      setUndoError(null)
      try {
        await store.patchCompanionCommitment(item.id, {
          state: 'cancelled',
          cascadeLinkedMatter: true,
        })
        clearUndoTimer()
        setUndoToast({ commitmentId: item.id, title: item.title })
        undoTimerRef.current = globalThis.setTimeout(() => {
          undoTimerRef.current = null
          setUndoToast((prev) => (prev?.commitmentId === item.id ? null : prev))
        }, UNDO_TIMEOUT_MS)
      } catch {
        setRowError(item.id, t('companion.activity.actionError'))
      } finally {
        setBusyKey(setRowBusyById, item.id, false)
      }
    }

    async function handleUndoEnd(): Promise<void> {
      if (!undoToast || undoBusy || isPassiveLease) return
      const targetId = undoToast.commitmentId
      clearUndoTimer()
      setUndoBusy(true)
      setUndoError(null)
      try {
        await store.patchCompanionCommitment(targetId, {
          state: 'active',
          cascadeLinkedMatter: true,
        })
        setUndoToast((prev) => (prev?.commitmentId === targetId ? null : prev))
      } catch {
        setUndoError(t('companion.activity.actionError'))
      } finally {
        setUndoBusy(false)
      }
    }

    function renderDetailRow(label: string, value: React.ReactNode): React.ReactElement {
      return h(
        'div',
        { className: 'dfy-activity-detail-row' },
        h('span', { className: 'dfy-activity-detail-label' }, label),
        h('span', { className: 'dfy-activity-detail-value' }, value),
      )
    }

    function renderFollowUpRow(item: FollowUpViewItem, isCommitment: boolean): React.ReactElement {
      const isExpanded = Boolean(expandedIds[item.id])
      const isPolicyOpen = Boolean(policyOpenIds[item.id])
      const isBusy = Boolean(rowBusyById[item.id])
      const isPolicySaving = Boolean(policySavingById[item.id])
      const draft = policyDrafts[item.id] ?? initialPolicyDraft(item)
      const intervalOptions = buildIntervalOptions(draft.checkIntervalMinutes)
      const silentText = formatSilentReason(item.lastSilentReason, t)
      const rowError = rowErrorById[item.id]
      const metaText =
        item.status === 'paused' || !isCommitment
          ? statusLabelForItem(item.status, t)
          : item.dailyTime
            ? t('companion.activity.intervalDailyAt', { time: item.dailyTime })
            : formatInterval(item.checkIntervalMinutes, t)

      const lastCheckValue = item.lastCheckedAt
        ? item.lastCheckOutcome
          ? `${formatDateTimeShort(item.lastCheckedAt)} · ${item.lastCheckOutcome}`
          : formatDateTimeShort(item.lastCheckedAt)
        : t('companion.activity.neverChecked')

      const nextCheckValue = item.nextCheckAt
        ? item.nextCheckInQuietHours
          ? `${formatDateTimeShort(item.nextCheckAt)} · ${t('companion.activity.quietHoursNote')}`
          : formatDateTimeShort(item.nextCheckAt)
        : null

      const tech = item.technicalDetails

      return h(
        'div',
        {
          key: item.id,
          className: isExpanded
            ? 'dfy-activity-row dfy-activity-row--expanded'
            : 'dfy-activity-row',
          'data-followup-id': item.id,
          'data-expanded': isExpanded ? 'true' : 'false',
        },
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-activity-row-head',
            'aria-expanded': isExpanded,
            'aria-label': `${item.title} · ${isExpanded ? t('companion.activity.collapseDetails') : t('companion.activity.expandDetails')}`,
            onClick: () => toggleExpanded(item.id),
          },
          h('span', { className: 'dfy-activity-row-icon', 'aria-hidden': true }, '◷'),
          h('span', { className: 'dfy-activity-row-title' }, item.title),
          h(
            'span',
            { className: 'dfy-activity-row-meta' },
            h('span', {
              className: 'dfy-activity-status-dot',
              'data-status': item.status,
              'aria-hidden': true,
            }),
            h('span', null, metaText),
          ),
          h(
            'span',
            { className: 'dfy-activity-row-chevron', 'aria-hidden': true },
            isExpanded ? '⌃' : '⌄',
          ),
        ),
        isExpanded
          ? h(
              'div',
              { className: 'dfy-activity-row-body' },
              renderDetailRow(t('companion.activity.fieldScope'), item.scopeLabel),
              renderDetailRow(t('companion.activity.fieldCondition'), item.conditionSummary),
              renderDetailRow(t('companion.activity.fieldLastCheck'), lastCheckValue),
              nextCheckValue
                ? renderDetailRow(t('companion.activity.fieldNextCheck'), nextCheckValue)
                : null,
              silentText
                ? renderDetailRow(t('companion.activity.fieldSilentReason'), silentText)
                : null,
              tech
                ? h(
                    'details',
                    {
                      className: 'dfy-activity-tech-details',
                      'data-testid': 'dfy-tech-details',
                    },
                    h(
                      'summary',
                      { className: 'dfy-activity-tech-summary' },
                      t('companion.activity.techDetailsSummary'),
                    ),
                    h(
                      'div',
                      { className: 'dfy-activity-tech-body' },
                      tech.lastDurationMs !== undefined
                        ? renderDetailRow(
                            t('companion.activity.techDuration'),
                            `${tech.lastDurationMs} ms`,
                          )
                        : null,
                      tech.thinkCalled !== undefined
                        ? renderDetailRow(
                            t('companion.activity.techThinkCalled'),
                            tech.thinkCalled
                              ? t('companion.activity.yes')
                              : t('companion.activity.no'),
                          )
                        : null,
                      tech.tokensUsed !== undefined
                        ? renderDetailRow(
                            t('companion.activity.techTokensUsed'),
                            String(tech.tokensUsed),
                          )
                        : null,
                      tech.gateCode
                        ? renderDetailRow(t('companion.activity.techGateCode'), tech.gateCode)
                        : null,
                    ),
                  )
                : null,
              rowError
                ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, rowError)
                : null,
              isCommitment
                ? h(
                    'div',
                    { className: 'dfy-activity-policy-wrap' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                        'data-testid': `dfy-policy-toggle-${item.id}`,
                        'aria-expanded': isPolicyOpen,
                        onClick: () => togglePolicyOpen(item),
                      },
                      t('companion.activity.policyToggle'),
                    ),
                    isPolicyOpen
                      ? h(
                          'div',
                          {
                            className: 'dfy-activity-policy-editor',
                            'data-testid': `dfy-policy-editor-${item.id}`,
                          },
                          h(
                            'label',
                            { className: 'dfy-activity-policy-field' },
                            h('span', null, t('companion.activity.policyIntervalLabel')),
                            h(
                              'select',
                              {
                                className: 'dfy-select',
                                'data-testid': `dfy-policy-interval-${item.id}`,
                                value: String(draft.checkIntervalMinutes),
                                disabled: isPassiveLease || isPolicySaving,
                                onChange: (evt: { target: { value: string } }) =>
                                  updatePolicyDraft(item, {
                                    checkIntervalMinutes: Number(evt.target.value),
                                  }),
                              },
                              ...intervalOptions.map((mins) =>
                                h(
                                  'option',
                                  { key: String(mins), value: String(mins) },
                                  formatInterval(mins, t),
                                ),
                              ),
                            ),
                          ),
                          h(
                            'label',
                            { className: 'dfy-activity-policy-field' },
                            h('span', null, t('companion.activity.policyContactLabel')),
                            h(
                              'select',
                              {
                                className: 'dfy-select',
                                'data-testid': `dfy-policy-contact-${item.id}`,
                                value: draft.contactLevelOverride,
                                disabled: isPassiveLease || isPolicySaving,
                                onChange: (evt: { target: { value: string } }) =>
                                  updatePolicyDraft(item, {
                                    contactLevelOverride:
                                      evt.target.value === 'priority' ? 'priority' : 'inherit',
                                  }),
                              },
                              h(
                                'option',
                                { value: 'inherit' },
                                t('companion.activity.policyContactInherit'),
                              ),
                              h(
                                'option',
                                { value: 'priority' },
                                t('companion.activity.policyContactPriority'),
                              ),
                            ),
                          ),
                          h(
                            'label',
                            { className: 'dfy-checkbox-row' },
                            h('input', {
                              type: 'checkbox',
                              'data-testid': `dfy-policy-bypass-${item.id}`,
                              checked: draft.bypassQuietHours,
                              disabled: isPassiveLease || isPolicySaving,
                              onChange: (evt: { target: { checked: boolean } }) =>
                                updatePolicyDraft(item, {
                                  bypassQuietHours: Boolean(evt.target.checked),
                                }),
                            }),
                            h('span', null, t('companion.activity.policyBypassQuiet')),
                          ),
                          h(
                            'div',
                            { className: 'dfy-activity-policy-actions' },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                                'data-testid': `dfy-policy-save-${item.id}`,
                                disabled: isPassiveLease || isPolicySaving,
                                onClick: () => {
                                  void handleSavePolicy(item)
                                },
                              },
                              isPolicySaving
                                ? t('companion.activity.policySaving')
                                : t('companion.activity.policySave'),
                            ),
                            policySavedId === item.id
                              ? h(
                                  'span',
                                  { className: 'dfy-activity-saved-note', role: 'status' },
                                  t('companion.activity.policySaved'),
                                )
                              : null,
                          ),
                        )
                      : null,
                  )
                : null,
              isCommitment
                ? h(
                    'div',
                    { className: 'dfy-activity-row-actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                        'data-testid': `dfy-followup-toggle-pause-${item.id}`,
                        disabled: isPassiveLease || isBusy,
                        onClick: () => {
                          void handleTogglePause(item)
                        },
                      },
                      item.status === 'paused'
                        ? t('companion.activity.actionResume')
                        : t('companion.activity.actionPause'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                        'data-testid': `dfy-followup-check-${item.id}`,
                        disabled: isPassiveLease || checkBusy || isBusy,
                        onClick: () => {
                          void handleCheckItem(item)
                        },
                      },
                      checkBusy
                        ? t('companion.activity.actionChecking')
                        : t('companion.activity.actionCheckNow'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                        'data-testid': `dfy-followup-end-${item.id}`,
                        disabled: isPassiveLease || isBusy,
                        onClick: () => {
                          void handleEndFollowUp(item)
                        },
                      },
                      t('companion.activity.actionEnd'),
                    ),
                  )
                : null,
            )
          : null,
      )
    }

    const followUps = view?.followUps ?? []
    const standaloneMatters = view?.standaloneMatters ?? []
    const globalCheck = view?.globalCheck
    const timelineGroups = view?.timelineGroups ?? []
    const globalSilentText = formatSilentReason(globalCheck?.lastSilentReason, t)

    return h(
      'div',
      { className: 'dfy-activity-tab', 'data-testid': 'dfy-activity-tab' },
      undoToast
        ? h(
            'div',
            {
              className: 'dfy-activity-undo-toast',
              role: 'status',
              'data-testid': 'dfy-activity-undo-toast',
            },
            h('span', null, t('companion.activity.undoEnded', { title: undoToast.title })),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                'data-testid': 'dfy-activity-undo-btn',
                disabled: undoBusy || isPassiveLease,
                onClick: () => {
                  void handleUndoEnd()
                },
              },
              t('companion.activity.undoAction'),
            ),
            undoError
              ? h('span', { className: 'dfy-activity-undo-error', role: 'alert' }, undoError)
              : null,
          )
        : null,
      h(
        'section',
        { className: 'dfy-activity-section', 'data-testid': 'dfy-activity-followups' },
        h('h3', { className: 'dfy-activity-section-title' }, t('companion.activity.followUpsTitle')),
        followUps.length === 0
          ? h('p', { className: 'dfy-companion-panel-empty' }, t('companion.activity.followUpsEmpty'))
          : h(
              'div',
              { className: 'dfy-activity-list' },
              ...followUps.map((item) => renderFollowUpRow(item, item.kind === 'commitment')),
            ),
      ),
      standaloneMatters.length > 0
        ? h(
            'section',
            {
              className: 'dfy-activity-section',
              'data-testid': 'dfy-activity-standalone-matters',
            },
            h(
              'h3',
              { className: 'dfy-activity-section-title' },
              t('companion.activity.standaloneMattersTitle'),
            ),
            h(
              'div',
              { className: 'dfy-activity-list' },
              ...standaloneMatters.map((item) => renderFollowUpRow(item, false)),
            ),
          )
        : null,
      globalCheck?.enabled
        ? h(
            'section',
            {
              className: 'dfy-activity-global-strip',
              'data-testid': 'dfy-activity-global-check',
            },
            h(
              'div',
              { className: 'dfy-activity-global-head' },
              h('span', { className: 'dfy-activity-global-title' }, t('companion.activity.globalCheckTitle')),
              h(
                'span',
                { className: 'dfy-activity-global-meta' },
                `${t('companion.activity.fieldNotifiedToday')} ${globalCheck.notifiedToday}/${globalCheck.dailyMessageCap}`,
              ),
            ),
            h(
              'div',
              { className: 'dfy-activity-global-details' },
              globalCheck.lastCheckedAt
                ? renderDetailRow(
                    t('companion.activity.fieldLastCheck'),
                    globalCheck.lastOutcome
                      ? `${formatDateTimeShort(globalCheck.lastCheckedAt)} · ${globalCheck.lastOutcome}`
                      : formatDateTimeShort(globalCheck.lastCheckedAt),
                  )
                : null,
              globalCheck.nextCheckAt
                ? renderDetailRow(
                    t('companion.activity.fieldNextCheck'),
                    globalCheck.nextCheckInQuietHours
                      ? `${formatDateTimeShort(globalCheck.nextCheckAt)} · ${t('companion.activity.quietHoursNote')}`
                      : formatDateTimeShort(globalCheck.nextCheckAt),
                  )
                : null,
              globalSilentText
                ? renderDetailRow(t('companion.activity.fieldSilentReason'), globalSilentText)
                : null,
            ),
          )
        : null,
      h(
        'section',
        { className: 'dfy-activity-section', 'data-testid': 'dfy-activity-timeline' },
        h('h3', { className: 'dfy-activity-section-title' }, t('companion.activity.timelineTitle')),
        timelineGroups.length === 0
          ? h('p', { className: 'dfy-companion-panel-empty' }, t('companion.activity.timelineEmpty'))
          : h(
              'div',
              { className: 'dfy-activity-timeline-groups' },
              ...timelineGroups.map((group) =>
                h(
                  'div',
                  {
                    key: group.dayKey,
                    className: 'dfy-activity-timeline-group',
                    'data-day-key': group.dayKey,
                  },
                  h(
                    'div',
                    { className: 'dfy-activity-day-heading' },
                    dayHeadingForKey(group.dayKey, t),
                  ),
                  ...group.items.map((item) => {
                    if (item.kind === 'quiet_check_aggregate') {
                      const isAggOpen = Boolean(expandedAggIds[item.id])
                      const times = item.aggregatedTimes ?? []
                      return h(
                        'div',
                        {
                          key: item.id,
                          className: 'dfy-activity-timeline-agg',
                          'data-timeline-kind': item.kind,
                        },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dfy-activity-timeline-agg-btn',
                            'data-testid': `dfy-timeline-agg-${item.id}`,
                            'aria-expanded': isAggOpen,
                            onClick: () =>
                              setExpandedAggIds((prev) => ({ ...prev, [item.id]: !prev[item.id] })),
                          },
                          h('span', null, formatAggregateTitle(group.dayKey, item, t)),
                          h(
                            'span',
                            { className: 'dfy-activity-row-chevron', 'aria-hidden': true },
                            isAggOpen ? '⌃' : '⌄',
                          ),
                        ),
                        isAggOpen && times.length > 0
                          ? h(
                              'div',
                              {
                                className: 'dfy-activity-timeline-agg-times',
                                'data-testid': `dfy-timeline-agg-times-${item.id}`,
                              },
                              ...times.map((ts, idx) =>
                                h(
                                  'span',
                                  { key: `${item.id}_${idx}`, className: 'dfy-activity-timeline-time' },
                                  formatTimeShort(ts),
                                ),
                              ),
                            )
                          : null,
                      )
                    }

                    const itemSilentText = formatSilentReason(item.silentReason, t)
                    return h(
                      'div',
                      {
                        key: item.id,
                        className: 'dfy-activity-timeline-item',
                        'data-timeline-kind': item.kind,
                      },
                      h(
                        'div',
                        { className: 'dfy-activity-timeline-head' },
                        h('span', { className: 'dfy-activity-timeline-title' }, item.title),
                        h(
                          'span',
                          { className: 'dfy-activity-timeline-time' },
                          formatTimeShort(item.createdAt),
                        ),
                      ),
                      item.detail
                        ? h('p', { className: 'dfy-activity-timeline-detail' }, item.detail)
                        : null,
                      itemSilentText
                        ? h('div', { className: 'dfy-activity-timeline-meta' }, itemSilentText)
                        : null,
                      h('div', { className: 'dfy-activity-timeline-meta' }, item.sourceLabel),
                    )
                  }),
                ),
              ),
            ),
      ),
    )
  }
}
