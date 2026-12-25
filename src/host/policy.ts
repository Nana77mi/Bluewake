import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type { AttentionItem } from '../shared/schemas.js'
import {
  getActiveSessionId,
  getOptionalService,
  type DshAgent,
  type DshApprovalOutcome,
  type DshApprovalRequest,
  type DshApprovalService,
  type DshPreToolDecision,
  type DshSystemPromptService,
  type DshToolExecution,
  type DshToolsService,
} from './adapter.js'
import type { CompanionToolGuardOptions, Sentinel, SentinelEnv, SessionOwnership } from './sentinel.js'
import type { CompanionMode } from '../shared/m3-schemas.js'
import type { DafeiyuServiceApi } from './tools.js'
import { registerStewardTools } from './tools.js'

export const name = 'dafeiyu-policy'
export const inject = ['dafeiyu']

export const Config = z.object({
  role: z.enum(['steward', 'worker-readonly', 'worker-write']),
})
export type PolicyConfig = z.infer<typeof Config>

export interface PolicyServiceHost extends DafeiyuServiceApi {
  readonly sentinel: Sentinel
  getSentinelEnv(): { homeDir: string; dshHome: string; platform?: NodeJS.Platform }
  getStewardFrozenPrompt(sessionId: string): string | undefined
  ensureStewardFrozenPrompt?(sessionId: string): Promise<string | undefined>
  trackAgentDisposer(sessionId: string, disposer: () => void): void
  getCompanionMode?(): CompanionMode
}

export interface CompanionPolicyHost {
  readonly sentinel: Sentinel
  getSentinelEnv(): SentinelEnv
  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined
  getCompanionGuardOptions?(
    sessionId: string,
    exec?: { name: string; args: Record<string, unknown> },
  ): CompanionToolGuardOptions
  isLeaseOwner?(): boolean
  getLeaseOwnerPid?(): number | undefined
  isActiveCompanionSession?(sessionId: string): boolean
  trackAgentDisposer?(sessionId: string, disposer: () => void): void
}

interface TurnDedupState {
  objects: WeakSet<object>
  keys: Set<string>
}

const turnDedupByService = new WeakMap<object, TurnDedupState>()
const MAX_TURN_DEDUP_KEYS = 256

function getTurnDedupState(service: object): TurnDedupState {
  let state = turnDedupByService.get(service)
  if (!state) {
    state = { objects: new WeakSet<object>(), keys: new Set<string>() }
    turnDedupByService.set(service, state)
  }
  return state
}

function buildTurnDedupKey(sessionId: string, eventObj: unknown): string | null {
  if (!eventObj || typeof eventObj !== 'object') return null
  const rec = eventObj as Record<string, unknown>
  const idPart = rec.eventId ?? rec.id ?? rec.turnId
  if (typeof idPart === 'string' || typeof idPart === 'number') {
    return `${sessionId}:id:${String(idPart)}`
  }
  if (typeof rec.turn === 'number' || typeof rec.turn === 'string') {
    return `${sessionId}:turn:${String(rec.turn)}`
  }
  if (typeof rec.seq === 'number' || typeof rec.seq === 'string') {
    return `${sessionId}:seq:${String(rec.seq)}`
  }
  return null
}

function isDuplicateTurnEnd(service: object, sessionId: string, eventObj: unknown): boolean {
  const state = getTurnDedupState(service)
  if (eventObj && typeof eventObj === 'object') {
    if (state.objects.has(eventObj)) return true
    state.objects.add(eventObj)
  }
  const key = buildTurnDedupKey(sessionId, eventObj)
  if (!key) return false
  if (state.keys.has(key)) return true
  if (state.keys.size >= MAX_TURN_DEDUP_KEYS) {
    const oldest = state.keys.values().next().value
    if (oldest !== undefined) state.keys.delete(oldest)
  }
  state.keys.add(key)
  return false
}

function matchesPolicyRole(role: PolicyConfig['role'], ownershipRole: 'steward' | 'worker'): boolean {
  return role === 'steward' ? ownershipRole === 'steward' : ownershipRole === 'worker'
}

function resolveExecSessionId(
  exec: { agent?: DshAgent; session?: { id?: string }; sessionId?: string } | undefined,
  ctx: Context,
): string | undefined {
  return exec?.agent?.session?.id ?? exec?.session?.id ?? exec?.sessionId ?? getActiveSessionId(ctx)
}

function normalizeToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

function resolveApprovalPolicy(ctx: Context, agent?: DshAgent): 'ask' | 'never' | undefined {
  const approval = getOptionalService<DshApprovalService>(ctx, 'approval')
  const svcPolicy = approval?.getPolicy?.(agent) ?? approval?.policy
  if (svcPolicy === 'never' || svcPolicy === 'ask') {
    return svcPolicy
  }
  const hdrPolicy = agent?.session?.header?.approval
  if (hdrPolicy === 'never' || hdrPolicy === 'ask') {
    return hdrPolicy
  }
  return undefined
}

const PREFERRED_LOCALE_KEYS = ['zh', 'zh-CN', 'zh_CN', 'en', 'en-US', 'en_US'] as const

/**
 * Coerce a DSH approval reason / displayReason (which may be a plain string or an i18n
 * dictionary `{ en, zh, ... }` in DSH 0.3.x) into a plain string safe for `AttentionItem.summary`.
 */
export function normalizeLocalizedText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : fallback
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>
    for (const key of PREFERRED_LOCALE_KEYS) {
      const candidate = rec[key]
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim()
      }
    }
    for (const candidate of Object.values(rec)) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim()
      }
    }
  }
  return fallback
}

function isSandboxEscalationText(text: string): boolean {
  return /\bdanger-full-access\b|escalat(?:e|ing|ion)\s+sandbox/i.test(text)
}

function extractTurnSummary(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') return undefined
  const rec = event as Record<string, unknown>
  if (typeof rec.summary === 'string' && rec.summary.trim()) return rec.summary.trim()
  if (typeof rec.text === 'string' && rec.text.trim()) return rec.text.trim()
  return undefined
}

/**
 * Mount zero-preset M3 companion guards directly inside `setup(agentCtx)`:
 * - `tools.guard` + `tools/pre-execute` (`{ prepend: true }`) covering ALL tools including
 *   inherited Host root tools (`cua_run_code`, `load_workspace_dependencies`).
 * - `approval/request` (`{ prepend: true }`) passing interactive `user` turns through via
 *   `next()` to DSH native `ui-approval`, while hard-rejecting autonomous `system` turns.
 */
export function mountCompanionPolicy(
  agentCtx: Context,
  host: CompanionPolicyHost,
  sessionId: string,
): () => void {
  let disposeToolsGuard: (() => void) | null = null

  const mountTools = (toolsSvc: DshToolsService | undefined) => {
    if (disposeToolsGuard) {
      disposeToolsGuard()
      disposeToolsGuard = null
    }
    if (!toolsSvc) return

    disposeToolsGuard = toolsSvc.guard((exec: Readonly<DshToolExecution>) => {
      const execSessionId = resolveExecSessionId(exec, agentCtx)
      if (!execSessionId || execSessionId !== sessionId) return undefined

      const ownership = host.resolveOwnership(execSessionId, exec.agent)
      if (!ownership) return undefined

      if (exec.name.startsWith('dafeiyu_')) {
        if (host.isLeaseOwner && !host.isLeaseOwner()) {
          return `Passive mode: host PID ${host.getLeaseOwnerPid?.() ?? 'unknown'} holds owner lease`
        }
        if (host.isActiveCompanionSession && !host.isActiveCompanionSession(execSessionId)) {
          return 'Companion tool denied: session is not the active companion segment'
        }
      }

      const args = normalizeToolArgs(exec.arguments ?? exec.args)
      const guardOpts = host.getCompanionGuardOptions?.(execSessionId, { name: exec.name, args })
      const decision = host.sentinel.evaluateCompanionToolGuard(
        ownership,
        exec.name,
        args,
        host.getSentinelEnv(),
        guardOpts,
      )
      return decision.action === 'deny'
        ? (decision.reason ?? 'Blocked by Dafeiyu Companion guard')
        : undefined
    })
  }

  mountTools(getOptionalService<DshToolsService>(agentCtx, 'tools'))

  const offServiceWatch = agentCtx.on('internal/service', (svcName, value) => {
    if (svcName === 'tools') {
      mountTools(value as DshToolsService | undefined)
    }
  })

  const onEvent = agentCtx.on.bind(agentCtx) as (
    eventName: string,
    listener: (...args: any[]) => any,
    options?: { prepend?: boolean; global?: boolean },
  ) => () => boolean

  const offPreExec = onEvent(
    'tools/pre-execute',
    async (exec: DshToolExecution, next: () => Promise<DshPreToolDecision>): Promise<DshPreToolDecision> => {
      const execSessionId = resolveExecSessionId(exec, agentCtx)
      if (!execSessionId || execSessionId !== sessionId) return next()

      const ownership = host.resolveOwnership(execSessionId, exec.agent)
      if (!ownership) return next()

      const args = normalizeToolArgs(exec.arguments ?? exec.args)
      const guardOpts = host.getCompanionGuardOptions?.(execSessionId, { name: exec.name, args })
      const decision = host.sentinel.evaluateCompanionToolGuard(
        ownership,
        exec.name,
        args,
        host.getSentinelEnv(),
        guardOpts,
      )

      if (decision.action === 'allow') {
        return next()
      }
      if (decision.action === 'deny') {
        return {
          kind: 'deny',
          reason: decision.reason ?? 'Denied by Dafeiyu Companion guard',
        }
      }

      if (resolveApprovalPolicy(agentCtx, exec.agent) === 'never') {
        return {
          kind: 'deny',
          reason: decision.reason ?? 'Approval required but DSH approval policy is never',
        }
      }

      return {
        kind: 'ask',
        reason: decision.reason ?? `Approval required for "${exec.name}"`,
        displayReason: decision.reason,
      }
    },
    { prepend: true },
  )

  const offApproval = onEvent(
    'approval/request',
    async (
      req: DshApprovalRequest,
      next: () => Promise<DshApprovalOutcome>,
    ): Promise<DshApprovalOutcome> => {
      const execSessionId = resolveExecSessionId(req, agentCtx)
      if (!execSessionId || execSessionId !== sessionId) return next()

      const ownership = host.resolveOwnership(execSessionId, req.agent)
      if (!ownership) return next()

      if (ownership.turnOrigin === 'system') {
        return 'rejected'
      }
      if (resolveApprovalPolicy(agentCtx, req.agent) === 'never') {
        return 'rejected'
      }
      return next()
    },
    { prepend: true },
  )

  let cleaned = false
  const dispose = () => {
    if (cleaned) return
    cleaned = true
    try {
      disposeToolsGuard?.()
    } catch {
      // Best-effort cleanup
    }
    disposeToolsGuard = null
    for (const off of [offServiceWatch, offPreExec, offApproval]) {
      try {
        off()
      } catch {
        // Best-effort cleanup
      }
    }
  }

  host.trackAgentDisposer?.(sessionId, dispose)
  return dispose
}

/**
 * Policy subpath (`dsh-dafeiyu/policy`) mounted inside Dafeiyu Steward and Worker presets.
 * Non-owned sessions always pass through `guard`, `tools/pre-execute`, `approval/request`,
 * `turn/end`, and `systemPrompt.section` untouched.
 */
export function apply(ctx: Context, rawConfig: PolicyConfig): void {
  const config = Config.parse(rawConfig)
  const service = getOptionalService<PolicyServiceHost>(ctx, 'dafeiyu')
  if (!service) return

  const scopedSessionId = getActiveSessionId(ctx)
  const registerEffect = (disposer: () => void, label: string) => {
    const wrapped = ctx.effect(() => disposer, label)
    if (scopedSessionId) {
      service.trackAgentDisposer(scopedSessionId, () => {
        void wrapped()
      })
    }
    return wrapped
  }

  // 1. Tools guard + Steward-only tool registration
  let disposeToolsMount: (() => void) | null = null
  const mountTools = (toolsSvc: DshToolsService | undefined) => {
    if (disposeToolsMount) {
      disposeToolsMount()
      disposeToolsMount = null
    }
    if (!toolsSvc) return

    const disposers: Array<() => void> = []
    disposers.push(
      toolsSvc.guard((exec: Readonly<DshToolExecution>) => {
        const sessionId = resolveExecSessionId(exec, ctx)
        if (!sessionId) return undefined
        if (scopedSessionId && sessionId !== scopedSessionId) return undefined

        const ownership = service.resolveOwnership(sessionId, exec.agent)
        if (!ownership || !matchesPolicyRole(config.role, ownership.role)) return undefined

        if (ownership.role === 'steward' && exec.name.startsWith('dafeiyu_')) {
          const leaseStatus = service.lease.status()
          if (!leaseStatus.isOwner) {
            return `Passive mode: host PID ${leaseStatus.current?.pid ?? 'unknown'} holds owner lease`
          }
          if (service.segments.getActiveSegment()?.sessionId !== sessionId) {
            return 'Steward tool denied: session is not the active Steward segment'
          }
        }

        const args = normalizeToolArgs(exec.arguments ?? exec.args)
        const guard = service.sentinel.evaluateSyncGuard(
          ownership,
          exec.name,
          args,
          service.getSentinelEnv(),
        )
        return guard.allow ? undefined : (guard.reason ?? 'Blocked by Dafeiyu Sentinel guard')
      }),
    )

    if (config.role === 'steward') {
      disposers.push(registerStewardTools(ctx, service))
    }

    let cleaned = false
    disposeToolsMount = () => {
      if (cleaned) return
      cleaned = true
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        try {
          disposers[i]!()
        } catch {
          // Best-effort cleanup
        }
      }
    }
  }

  mountTools(getOptionalService<DshToolsService>(ctx, 'tools'))
  registerEffect(
    () => {
      disposeToolsMount?.()
      disposeToolsMount = null
    },
    'dafeiyu-policy:tools',
  )

  // 2. Steward frozen system prompt section (only for role === 'steward')
  let disposePromptMount: (() => void) | null = null
  const mountSystemPrompt = (sysPrompt: DshSystemPromptService | undefined) => {
    if (disposePromptMount) {
      disposePromptMount()
      disposePromptMount = null
    }
    if (!sysPrompt || config.role !== 'steward') return

    disposePromptMount = sysPrompt.section({
      name: 'dafeiyu-steward-frozen',
      order: 20,
      interpolate: false,
      text: () => {
        const targetId = scopedSessionId ?? service.segments.getActiveSegment()?.sessionId
        if (!targetId || !service.segments.isStewardSession(targetId)) {
          return ''
        }
        const cached = service.getStewardFrozenPrompt(targetId)
        if (cached !== undefined) {
          return cached
        }
        void service.ensureStewardFrozenPrompt?.(targetId).catch(() => {})
        return ''
      },
    })
    if (scopedSessionId && service.segments.isStewardSession(scopedSessionId)) {
      void service.ensureStewardFrozenPrompt?.(scopedSessionId).catch(() => {})
    }
  }

  mountSystemPrompt(getOptionalService<DshSystemPromptService>(ctx, 'systemPrompt'))
  registerEffect(
    () => {
      disposePromptMount?.()
      disposePromptMount = null
    },
    'dafeiyu-policy:system-prompt',
  )

  const offServiceWatch = ctx.on('internal/service', (svcName, value) => {
    if (svcName === 'tools') {
      mountTools(value as DshToolsService | undefined)
    } else if (svcName === 'systemPrompt') {
      mountSystemPrompt(value as DshSystemPromptService | undefined)
    }
  })
  if (scopedSessionId) {
    service.trackAgentDisposer(scopedSessionId, offServiceWatch)
  }

  // 3. tools/pre-execute waterfall ({ prepend: true })
  const onEvent = ctx.on.bind(ctx) as (
    eventName: string,
    listener: (...args: any[]) => any,
    options?: { prepend?: boolean; global?: boolean },
  ) => () => boolean

  const offPreExec = onEvent(
    'tools/pre-execute',
    async (exec: DshToolExecution, next: () => Promise<DshPreToolDecision>): Promise<DshPreToolDecision> => {
      const sessionId = resolveExecSessionId(exec, ctx)
      if (!sessionId) return next()
      if (scopedSessionId && sessionId !== scopedSessionId) return next()

      const ownership = service.resolveOwnership(sessionId, exec.agent)
      if (!ownership || !matchesPolicyRole(config.role, ownership.role)) return next()

      const args = normalizeToolArgs(exec.arguments ?? exec.args)
      const decision = service.sentinel.evaluatePreExecute(
        ownership,
        exec.name,
        args,
        service.getSentinelEnv(),
      )

      if (decision.action === 'pass' || decision.action === 'allow') {
        return next()
      }
      if (decision.action === 'deny') {
        return {
          kind: 'deny',
          reason: decision.reason ?? 'Denied by Dafeiyu Sentinel',
        }
      }

      // action === 'ask': respect DSH approval policy 'never'-precedence before requesting approval
      if (resolveApprovalPolicy(ctx, exec.agent) === 'never') {
        return {
          kind: 'deny',
          reason: decision.reason ?? 'Approval required but DSH approval policy is never',
        }
      }

      return {
        kind: 'ask',
        reason: decision.reason ?? `Approval required for "${exec.name}"`,
        displayReason: decision.reason,
      }
    },
    { prepend: true },
  )
  if (scopedSessionId) {
    service.trackAgentDisposer(scopedSessionId, offPreExec)
  }

  // 4. approval/request waterfall ({ prepend: true })
  const offApproval = onEvent(
    'approval/request',
    async (
      req: DshApprovalRequest,
      next: () => Promise<DshApprovalOutcome>,
    ): Promise<DshApprovalOutcome> => {
      const sessionId = resolveExecSessionId(req, ctx)
      if (!sessionId) return next()
      if (scopedSessionId && sessionId !== scopedSessionId) return next()

      const ownership = service.resolveOwnership(sessionId, req.agent)
      if (!ownership || !matchesPolicyRole(config.role, ownership.role)) return next()

      if (resolveApprovalPolicy(ctx, req.agent) === 'never') {
        return 'rejected'
      }

      if (config.role === 'steward' && service.getCompanionMode?.() === 'companion') {
        if (ownership.turnOrigin === 'system') {
          return 'rejected'
        }
        return next()
      }

      const reasonText = normalizeLocalizedText(
        req.reason,
        `Approval required for ${req.toolName}`,
      )
      const summaryText = normalizeLocalizedText(req.displayReason, reasonText)

      // Background readonly / verification-only / system workers and ANY worker sandbox
      // escalation requests must fail closed immediately instead of stalling 30 minutes
      // on an interactive approval card that belongs to foreground user turns.
      if (
        ownership.role === 'worker' &&
        (ownership.verificationOnly === true ||
          ownership.permissionTier === 'readonly' ||
          ownership.turnOrigin === 'system' ||
          isSandboxEscalationText(reasonText) ||
          isSandboxEscalationText(summaryText))
      ) {
        return 'rejected'
      }

      const approvalId = createId('apr')
      const nowMs = Date.now()
      const timeoutMs = service.store.getSettings().approvalTimeoutMs ?? DEFAULTS.approvalTimeoutMs
      const attention: AttentionItem = {
        id: createId('att', nowMs),
        kind: 'approval',
        title: `Approve ${req.toolName}`,
        summary: summaryText,
        relatedId: ownership.taskCardId ?? sessionId,
        payload: {
          approvalId,
          sessionId,
          toolName: req.toolName,
          ...(req.callId ? { callId: req.callId } : {}),
          reason: reasonText,
          ...(ownership.taskCardId ? { taskCardId: ownership.taskCardId } : {}),
          ...(ownership.taskRunId ? { taskRunId: ownership.taskRunId } : {}),
        },
        status: 'open',
        expiresAt: new Date(nowMs + timeoutMs).toISOString(),
        createdAt: new Date(nowMs).toISOString(),
      }

      const pendingPromise = service.sentinel.createPendingApproval(approvalId, timeoutMs, () => {
        void service.store
          .table('attention_items')
          .update(attention.id, (cur) =>
            cur.status === 'open'
              ? { ...cur, status: 'expired', resolvedAt: new Date().toISOString() }
              : cur,
          )
          .catch(() => {})
      })

      try {
        await service.store.table('attention_items').put(attention.id, attention)
      } catch (err) {
        service.sentinel.resolvePendingApproval(approvalId, 'denied')
        throw err
      }

      let abortedBySignal = false
      const onSignalAbort = () => {
        abortedBySignal = true
        service.sentinel.resolvePendingApproval(approvalId, 'denied')
        void service.store
          .table('attention_items')
          .update(attention.id, (cur) =>
            cur.status === 'open'
              ? {
                  ...cur,
                  status: 'dismissed',
                  resolvedAt: new Date().toISOString(),
                  resolution: 'cancelled',
                }
              : cur,
          )
          .catch(() => {})
      }

      if (req.signal?.aborted) {
        onSignalAbort()
      } else {
        req.signal?.addEventListener('abort', onSignalAbort, { once: true })
      }

      try {
        const outcome = await pendingPromise
        if (abortedBySignal) return 'cancelled'
        return outcome === 'allowed-once' ? 'allowed-once' : 'rejected'
      } finally {
        req.signal?.removeEventListener('abort', onSignalAbort)
      }
    },
    { prepend: true },
  )
  if (scopedSessionId) {
    service.trackAgentDisposer(scopedSessionId, offApproval)
  }

  // 5. turn/end lifecycle hook (Steward-only; handles both direct 'turn/end' and DSH 'session/event')
  if (config.role === 'steward') {
    const handleTurnEnd = (sessionId: string | undefined, eventObj: unknown) => {
      if (!sessionId) return
      if (scopedSessionId && sessionId !== scopedSessionId) return
      if (!service.segments.isStewardSession(sessionId)) return
      if (!service.lease.status().isOwner) return
      if (isDuplicateTurnEnd(service, sessionId, eventObj)) return
      const summary = extractTurnSummary(eventObj)
      void service.segments.onTurnEnd(sessionId, summary ? { summary } : undefined).catch(() => {})
    }

    const offSessionEvt = onEvent('session/event', (session: { id?: string } | undefined, evt: any) => {
      if (evt?.type !== 'turn/end') return
      handleTurnEnd(session?.id ?? scopedSessionId, evt)
    })
    const offTurnEnd = onEvent('turn/end', (arg0: any, arg1: any) => {
      const sessionId =
        typeof arg0 === 'string'
          ? arg0
          : (arg0?.session?.id ?? arg0?.agent?.session?.id ?? arg0?.id ?? scopedSessionId)
      handleTurnEnd(sessionId, arg1 ?? arg0)
    })

    if (scopedSessionId) {
      service.trackAgentDisposer(scopedSessionId, offSessionEvt)
      service.trackAgentDisposer(scopedSessionId, offTurnEnd)
    }
  }
}
