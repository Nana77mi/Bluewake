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
  'commitment_receipt',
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
  isLast?: boolean
  isLatest?: boolean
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

function parseCardCreatedAtMs(card: CompanionClientCard): number {
  if (typeof card.createdAt !== 'string' || !card.createdAt.trim()) return -Infinity
  const ms = Date.parse(card.createdAt)
  return Number.isFinite(ms) ? ms : -Infinity
}

/**
 * Filter pending actionable cards strictly for the active companion session and matching turn.
 * Cards without an explicit `turn` anchor render only on the single latest turn (`isLatestTurn`).
 * When the host omits `opts.turn`, all cards anchor to `isLatestTurn`, `commitment_receipt`
 * pills are constrained to `latestTurn` (when supplied) so stale pills never migrate onto later
 * unrelated turns, and duplicate pills for the same `commitmentId` collapse to the newest one.
 */
export function selectCompanionTurnTailCards(opts: {
  mode?: 'companion' | 'unavailable' | 'legacy_m2'
  activeSegmentId: string | null
  sessionId: string | undefined
  turn: number | undefined
  isLatestTurn?: boolean
  latestTurn?: number
  cards: readonly CompanionClientCard[]
}): CompanionClientCard[] {
  if (opts.mode && opts.mode !== 'companion') return []
  if (!opts.activeSegmentId || !opts.sessionId || opts.sessionId !== opts.activeSegmentId) {
    return []
  }
  const isLatest = opts.isLatestTurn ?? true
  const eligible = opts.cards.filter((card) => {
    if (card.sessionId !== opts.sessionId) return false
    if (!ACTIONABLE_CARD_KINDS.has(card.kind)) return false
    if (card.status !== undefined && card.status !== 'open') return false
    if (card.turn !== undefined && opts.turn !== undefined) {
      return card.turn === opts.turn
    }
    if (
      card.kind === 'commitment_receipt' &&
      opts.turn === undefined &&
      isLatest &&
      card.turn !== undefined &&
      opts.latestTurn !== undefined
    ) {
      return card.turn === opts.latestTurn
    }
    return isLatest
  })

  if (opts.turn !== undefined || !isLatest) {
    return eligible
  }

  let receipts = eligible.filter((card) => card.kind === 'commitment_receipt')
  if (receipts.length <= 1) {
    return eligible
  }

  const hasTurnedReceipt = receipts.some((r) => typeof r.turn === 'number' && Number.isFinite(r.turn))
  if (hasTurnedReceipt) {
    let maxTurn = -Infinity
    for (const r of receipts) {
      if (typeof r.turn === 'number' && Number.isFinite(r.turn) && r.turn > maxTurn) {
        maxTurn = r.turn
      }
    }
    receipts = receipts.filter(
      (r) => typeof r.turn === 'number' && Number.isFinite(r.turn) && r.turn === maxTurn,
    )
  }

  const winnerByCommitment = new Map<string, { card: CompanionClientCard; createdMs: number }>()
  const winningIds = new Set<string>()
  for (const card of receipts) {
    const cmtId =
      typeof card.commitmentId === 'string' && card.commitmentId.length > 0
        ? card.commitmentId
        : null
    if (!cmtId) {
      winningIds.add(card.id)
      continue
    }
    const createdMs = parseCardCreatedAtMs(card)
    const prev = winnerByCommitment.get(cmtId)
    if (!prev || createdMs >= prev.createdMs) {
      winnerByCommitment.set(cmtId, { card, createdMs })
    }
  }
  for (const entry of winnerByCommitment.values()) {
    winningIds.add(entry.card.id)
  }

  return eligible.filter((card) => card.kind !== 'commitment_receipt' || winningIds.has(card.id))
}

interface TurnTailSlotEntry {
  turn: number | undefined
  order: number
}

function createLatestTurnTailTracker() {
  let seq = 0
  const entriesBySession = new Map<string, Map<symbol, TurnTailSlotEntry>>()
  const winnerBySession = new Map<string, symbol | null>()
  const listenersBySession = new Map<string, Set<() => void>>()

  function recomputeWinner(sessionId: string): void {
    const entries = entriesBySession.get(sessionId)
    let nextWinner: symbol | null = null
    if (entries && entries.size > 0) {
      let best: { id: symbol; entry: TurnTailSlotEntry } | null = null
      for (const [id, entry] of entries) {
        if (!best) {
          best = { id, entry }
          continue
        }
        const curHasTurn = entry.turn !== undefined
        const bestHasTurn = best.entry.turn !== undefined
        if (curHasTurn && bestHasTurn) {
          if (
            entry.turn! > best.entry.turn! ||
            (entry.turn! === best.entry.turn! && entry.order > best.entry.order)
          ) {
            best = { id, entry }
          }
        } else if (curHasTurn && !bestHasTurn) {
          best = { id, entry }
        } else if (!curHasTurn && !bestHasTurn && entry.order > best.entry.order) {
          best = { id, entry }
        }
      }
      nextWinner = best?.id ?? null
    }

    const prevWinner = winnerBySession.get(sessionId) ?? null
    if (prevWinner !== nextWinner) {
      if (nextWinner === null) winnerBySession.delete(sessionId)
      else winnerBySession.set(sessionId, nextWinner)
      const listeners = listenersBySession.get(sessionId)
      if (listeners) {
        for (const fn of Array.from(listeners)) {
          fn()
        }
      }
    }
  }

  return {
    register(sessionId: string, instanceId: symbol, turn: number | undefined): void {
      let entries = entriesBySession.get(sessionId)
      if (!entries) {
        entries = new Map()
        entriesBySession.set(sessionId, entries)
      }
      const existing = entries.get(instanceId)
      if (existing && existing.turn === turn) return
      entries.set(instanceId, { turn, order: existing ? existing.order : ++seq })
      recomputeWinner(sessionId)
    },
    unregister(sessionId: string, instanceId: symbol): void {
      const entries = entriesBySession.get(sessionId)
      if (!entries || !entries.delete(instanceId)) return
      if (entries.size === 0) {
        entriesBySession.delete(sessionId)
      }
      recomputeWinner(sessionId)
    },
    isWinner(sessionId: string, instanceId: symbol): boolean {
      const winner = winnerBySession.get(sessionId)
      return winner !== undefined && winner === instanceId
    },
    subscribe(sessionId: string, listener: () => void): () => void {
      let listeners = listenersBySession.get(sessionId)
      if (!listeners) {
        listeners = new Set()
        listenersBySession.set(sessionId, listeners)
      }
      listeners.add(listener)
      return () => {
        const set = listenersBySession.get(sessionId)
        if (!set) return
        set.delete(listener)
        if (set.size === 0) {
          listenersBySession.delete(sessionId)
        }
      }
    },
  }
}

/**
 * Create the `conversation.chat.turnTail` renderer that displays restrained inline action cards
 * exclusively for pending decisions in the active companion session.
 */
export function createCompanionTurnTail(
  store: DafeiyuClientStore,
): React.FC<CompanionTurnTailProps> {
  const latestTracker = createLatestTurnTailTracker()

  return function CompanionTurnTail(props: CompanionTurnTailProps = {}): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const [busyIds, setBusyIds] = React.useState<Record<string, boolean>>({})
    const [errorById, setErrorById] = React.useState<Record<string, string>>({})
    const [, bumpLatest] = React.useState(0)
    const instanceIdRef = React.useRef<symbol>(Symbol('turnTail'))

    const sessionId = resolveTurnTailSessionId(props)
    const turn = resolveTurnNumber(props)
    const explicitLatest =
      props.isLast === true || props.isLatest === true
        ? true
        : props.isLast === false || props.isLatest === false
          ? false
          : undefined

    React.useEffect(() => {
      if (!sessionId || explicitLatest !== undefined) return
      const id = instanceIdRef.current
      const unsub = latestTracker.subscribe(sessionId, () => bumpLatest((n) => n + 1))
      latestTracker.register(sessionId, id, turn)
      return () => {
        unsub()
        latestTracker.unregister(sessionId, id)
      }
    }, [sessionId, turn, explicitLatest])

    const isLatestTurn =
      explicitLatest !== undefined
        ? explicitLatest
        : sessionId
          ? latestTracker.isWinner(sessionId, instanceIdRef.current)
          : true

    const cards = selectCompanionTurnTailCards({
      mode: snap.companionUnavailable ? 'unavailable' : 'companion',
      activeSegmentId: snap.companionState?.activeSegmentId ?? null,
      sessionId,
      turn,
      isLatestTurn,
      latestTurn: snap.companionState?.lastUserTurnNumber,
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
        if (card.kind === 'commitment_receipt') {
          const payloadDailyTime =
            typeof card.payload?.dailyTime === 'string' && card.payload.dailyTime.trim()
              ? card.payload.dailyTime.trim()
              : null
          const payloadMinutes = card.payload?.checkIntervalMinutes
          const fallbackInterval = payloadDailyTime
            ? t('companion.activity.intervalDailyAt', { time: payloadDailyTime })
            : typeof payloadMinutes === 'number' && Number.isFinite(payloadMinutes) && payloadMinutes > 0
              ? payloadMinutes === 60
                ? t('companion.activity.intervalHourly')
                : payloadMinutes === 1440
                  ? t('companion.activity.intervalDaily')
                  : payloadMinutes > 60 && payloadMinutes % 60 === 0
                    ? t('companion.activity.intervalHours', { hours: payloadMinutes / 60 })
                    : t('companion.activity.intervalMinutes', { minutes: Math.round(payloadMinutes) })
              : null
          const pillMeta = card.summary?.trim() || fallbackInterval
          return h(
            'button',
            {
              key: card.id,
              type: 'button',
              className: 'dfy-companion-receipt-pill',
              'data-card-id': card.id,
              'data-card-kind': 'commitment_receipt',
              onClick: () => {
                store.setPanelOpen(true)
                store.setActivePanelTab('activity', card.commitmentId ?? null)
              },
            },
            h('span', { className: 'dfy-companion-receipt-icon', 'aria-hidden': true }, '◷'),
            h('span', { className: 'dfy-companion-receipt-title' }, card.title),
            pillMeta
              ? h('span', { className: 'dfy-companion-receipt-meta' }, ` · ${pillMeta}`)
              : null,
            h('span', { className: 'dfy-companion-receipt-chevron', 'aria-hidden': true }, '›'),
          )
        }

        const isLightCard = card.kind === 'followup' || card.kind === 'workspace_confirm'
        const wsTag = formatWorkspaceTag(card.targetWorkspace)
        const kbVaultDir =
          card.kind === 'kb_auth'
            ? typeof card.payload?.vaultDir === 'string' && card.payload.vaultDir.trim()
              ? card.payload.vaultDir.trim()
              : card.targetWorkspace?.trim() || null
            : null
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
            className: isLightCard
              ? 'dfy-companion-turn-card dfy-companion-turn-card--light'
              : 'dfy-companion-turn-card',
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
          kbVaultDir
            ? h('div', { className: 'dfy-muted dfy-companion-turn-card-meta' }, kbVaultDir)
            : null,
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
