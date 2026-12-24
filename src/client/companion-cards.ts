import * as React from 'react'
import {
  useDafeiyuStore,
  type CompanionActionableCardKind,
  type CompanionCardAction,
  type CompanionClientCard,
  type DafeiyuClientStore,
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

    return h(
      'div',
      { className: 'dfy-companion-turn-cards' },
      ...cards.map((card) => {
        const wsTag = formatWorkspaceTag(card.targetWorkspace)
        const levelTag =
          card.permissionLevel && card.permissionLevel !== 'L0' ? card.permissionLevel : null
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
          card.actions && card.actions.length > 0
            ? h(
                'div',
                { className: 'dfy-companion-turn-card-actions' },
                ...card.actions.map((action) =>
                  h(
                    'button',
                    {
                      key: action.id,
                      type: 'button',
                      className: buttonClassForAction(action),
                      disabled: Boolean(action.disabled),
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
