import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type CompanionActionableCardKind,
  type CompanionCardActPayload,
  type CompanionCardAction,
  type CompanionClientCard,
  type DafeiyuClientStore,
  type TranslateFn,
} from './api.js'

const h = React.createElement

export const ACTIONABLE_CARD_KINDS: ReadonlySet<CompanionActionableCardKind> = new Set([
  'consent',
  'followup',
  'l2_confirm',
  'l3_confirm',
  'workspace_confirm',
  'kb_auth',
  'task_progress',
  'task_result',
])

export interface CompanionTurnTailProps {
  sessionId?: string
  session?: { id?: string }
  turn?: number
  turnIndex?: number
}

function resolveTurnTailSessionId(props: CompanionTurnTailProps): string | undefined {
  if (typeof props.sessionId === 'string' && props.sessionId.length > 0) return props.sessionId
  if (typeof props.session?.id === 'string' && props.session.id.length > 0) return props.session.id
  return undefined
}

function resolveTurnNumber(props: CompanionTurnTailProps): number | undefined {
  if (typeof props.turn === 'number' && Number.isFinite(props.turn)) return props.turn
  if (typeof props.turnIndex === 'number' && Number.isFinite(props.turnIndex)) return props.turnIndex
  return undefined
}

function buttonClassForAction(action: CompanionCardAction): string {
  switch (action.variant) {
    case 'primary':
      return 'dfy-btn dfy-btn-primary dfy-btn-sm'
    case 'danger':
      return 'dfy-btn dfy-btn-danger dfy-btn-sm'
    case 'ghost':
      return 'dfy-btn dfy-btn-ghost dfy-btn-sm'
    default:
      return 'dfy-btn dfy-btn-sm'
  }
}

function formatWorkspaceTag(targetWorkspace: string | undefined): string | null {
  if (!targetWorkspace) return null
  const parts = targetWorkspace.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : targetWorkspace
}

function buildServerCardActions(
  card: CompanionClientCard,
  t: TranslateFn,
  dispatch: (payload: CompanionCardActPayload) => Promise<void>,
  busy: boolean,
): CompanionCardAction[] {
  const actions: CompanionCardAction[] = []

  if (card.kind === 'l2_confirm') {
    actions.push({
      id: 'approve_l2',
      label: t('companion.cards.approveL2'),
      variant: 'primary',
      disabled: busy,
      onClick: () => dispatch({ action: 'approve_l2' }),
    })
    actions.push({
      id: 'reject',
      label: t('companion.cards.reject'),
      variant: 'ghost',
      disabled: busy,
      onClick: () => dispatch({ action: 'reject' }),
    })
    return actions
  }

  if (card.kind === 'l3_confirm') {
    actions.push({
      id: 'approve_l3',
      label: t('companion.cards.approveL3'),
      variant: 'danger',
      disabled: busy,
      onClick: () => dispatch({ action: 'approve_l3' }),
    })
    actions.push({
      id: 'reject',
      label: t('companion.cards.reject'),
      variant: 'ghost',
      disabled: busy,
      onClick: () => dispatch({ action: 'reject' }),
    })
    return actions
  }

  if (card.kind === 'kb_auth') {
    actions.push({
      id: 'kb_authorize',
      label: t('companion.cards.kbAuthorize'),
      variant: 'primary',
      disabled: busy,
      onClick: () => dispatch({ action: 'kb_authorize' }),
    })
    actions.push({
      id: 'kb_standalone',
      label: t('companion.cards.kbStandalone'),
      variant: 'default',
      disabled: busy,
      onClick: () => dispatch({ action: 'kb_standalone' }),
    })
    return actions
  }

  if (card.kind === 'workspace_confirm') {
    const rawCandidates = card.payload?.candidates
    const candidatePaths: Array<{ label: string; cwd: string }> = []
    if (Array.isArray(rawCandidates)) {
      for (const item of rawCandidates) {
        if (typeof item === 'string' && item.trim()) {
          candidatePaths.push({ label: formatWorkspaceTag(item) ?? item, cwd: item.trim() })
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          const cwd = typeof rec.cwd === 'string' ? rec.cwd.trim() : ''
          if (cwd) {
            const label =
              typeof rec.label === 'string' && rec.label.trim()
                ? rec.label.trim()
                : formatWorkspaceTag(cwd) ?? cwd
            candidatePaths.push({ label, cwd })
          }
        }
      }
    }
    if (candidatePaths.length > 0) {
      for (const c of candidatePaths.slice(0, 4)) {
        actions.push({
          id: `pick:${c.cwd}`,
          label: c.label,
          variant: 'primary',
          disabled: busy,
          onClick: () => dispatch({ action: 'pick_workspace', targetWorkspace: c.cwd }),
        })
      }
    } else if (card.targetWorkspace) {
      actions.push({
        id: 'pick_workspace',
        label: t('companion.cards.pickWorkspace'),
        variant: 'primary',
        disabled: busy,
        onClick: () => dispatch({ action: 'pick_workspace', targetWorkspace: card.targetWorkspace }),
      })
    }
    actions.push({
      id: 'reject',
      label: t('companion.cards.reject'),
      variant: 'ghost',
      disabled: busy,
      onClick: () => dispatch({ action: 'reject' }),
    })
    return actions
  }

  // followup / task_result / task_progress
  actions.push({
    id: 'resolved',
    label: t('companion.cards.markDone'),
    variant: 'primary',
    disabled: busy,
    onClick: () => dispatch({ action: 'resolved' }),
  })
  actions.push({
    id: 'snooze',
    label: t('companion.cards.snooze'),
    variant: 'default',
    disabled: busy,
    onClick: () => dispatch({ action: 'snooze' }),
  })
  if (card.commitmentId && card.kind === 'followup') {
    actions.push({
      id: 'cancel_commitment',
      label: t('companion.cards.cancelCommitment'),
      variant: 'ghost',
      disabled: busy,
      onClick: () => dispatch({ action: 'cancel_commitment' }),
    })
  }
  if (card.kbSyncId) {
    actions.push({
      id: 'kb_revoke',
      label: t('companion.cards.kbRevoke'),
      variant: 'ghost',
      disabled: busy,
      onClick: () => dispatch({ action: 'kb_revoke' }),
    })
  }
  actions.push({
    id: 'reject',
    label: t('companion.cards.dismiss'),
    variant: 'ghost',
    disabled: busy,
    onClick: () => dispatch({ action: 'reject' }),
  })
  return actions
}

/**
 * Filter pending actionable cards strictly for the active companion session and matching turn.
 */
export function selectCompanionTurnTailCards(opts: {
  mode: 'companion' | 'legacy_m2'
  activeSegmentId: string | null
  sessionId: string | undefined
  turn: number | undefined
  cards: readonly CompanionClientCard[]
}): CompanionClientCard[] {
  if (opts.mode !== 'companion') return []
  if (!opts.activeSegmentId || !opts.sessionId || opts.sessionId !== opts.activeSegmentId) {
    return []
  }
  return opts.cards.filter((card) => {
    if (card.sessionId !== opts.sessionId) return false
    if (!ACTIONABLE_CARD_KINDS.has(card.kind)) return false
    if (card.status !== undefined && card.status !== 'open') return false
    if (card.turn !== undefined && opts.turn !== undefined && card.turn !== opts.turn) {
      return false
    }
    return true
  })
}

/**
 * Create the `conversation.chat.turnTail` renderer that displays restrained inline action cards
 * exclusively for pending decisions in the active companion session.
 */
export function createCompanionTurnTail(
  store: DafeiyuClientStore,
): React.FC<CompanionTurnTailProps> {
  return function CompanionTurnTail(props: CompanionTurnTailProps = {}): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const [busyIds, setBusyIds] = React.useState<Record<string, boolean>>({})
    const [errorById, setErrorById] = React.useState<Record<string, string>>({})

    const cards = selectCompanionTurnTailCards({
      mode: store.getEffectiveMode(),
      activeSegmentId: snap.companionState?.activeSegmentId ?? null,
      sessionId: resolveTurnTailSessionId(props),
      turn: resolveTurnNumber(props),
      cards: snap.companionCards,
    })

    if (cards.length === 0) {
      return null
    }

    async function handleServerCardAction(
      cardId: string,
      payload: CompanionCardActPayload,
    ): Promise<void> {
      if (busyIds[cardId]) return
      setBusyIds((prev) => ({ ...prev, [cardId]: true }))
      setErrorById((prev) => {
        if (!(cardId in prev)) return prev
        const next = { ...prev }
        delete next[cardId]
        return next
      })
      try {
        await store.actOnCompanionCard(cardId, payload)
      } catch (err) {
        setErrorById((prev) => ({ ...prev, [cardId]: formatApiError(err) }))
      } finally {
        setBusyIds((prev) => {
          const next = { ...prev }
          delete next[cardId]
          return next
        })
      }
    }

    return h(
      'div',
      { className: 'dfy-companion-turn-cards' },
      ...cards.map((card) => {
        const wsTag = formatWorkspaceTag(card.targetWorkspace)
        const levelTag =
          card.permissionLevel && card.permissionLevel !== 'L0' ? card.permissionLevel : null
        const busy = Boolean(busyIds[card.id])
        const cardError = errorById[card.id]
        const actions =
          card.actions && card.actions.length > 0
            ? card.actions
            : buildServerCardActions(
                card,
                t,
                (payload) => handleServerCardAction(card.id, payload),
                busy,
              )

        return h(
          'div',
          {
            key: card.id,
            className: 'dfy-companion-turn-card',
            'data-card-id': card.id,
            'data-card-kind': card.kind,
          },
          h(
            'div',
            { className: 'dfy-companion-turn-card-head' },
            h('strong', { className: 'dfy-companion-turn-card-title' }, card.title),
            levelTag || wsTag
              ? h(
                  'div',
                  { className: 'dfy-row' },
                  levelTag ? h('span', { className: 'dfy-tag dfy-tag--warn' }, levelTag) : null,
                  wsTag ? h('span', { className: 'dfy-tag' }, wsTag) : null,
                )
              : null,
          ),
          card.summary ? h('p', { className: 'dfy-companion-turn-card-summary' }, card.summary) : null,
          cardError
            ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, cardError)
            : null,
          actions.length > 0
            ? h(
                'div',
                { className: 'dfy-companion-turn-card-actions' },
                ...actions.map((action) =>
                  h(
                    'button',
                    {
                      key: action.id,
                      type: 'button',
                      className: buttonClassForAction(action),
                      disabled: Boolean(action.disabled) || busy,
                      onClick: () => {
                        void action.onClick?.()
                      },
                    },
                    action.label,
                  ),
                ),
              )
            : null,
        )
      }),
    )
  }
}
