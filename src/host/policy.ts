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
  type DshToolExecution,
  type DshToolsService,
} from './adapter.js'
import type { CompanionToolGuardOptions, Sentinel, SentinelEnv, SessionOwnership } from './sentinel.js'
import type { DafeiyuStore } from './storage.js'

export const name = 'dafeiyu-policy'
export const inject = ['dafeiyu']

export const Config = z.object({
  role: z.enum(['worker-readonly', 'worker-write']),
})
export type PolicyConfig = z.infer<typeof Config>

export interface PolicyServiceHost {
  readonly store: DafeiyuStore
  readonly sentinel: Sentinel
  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined
  getSentinelEnv(): { homeDir: string; dshHome: string; platform?: NodeJS.Platform }
  trackAgentDisposer(sessionId: string, disposer: () => void): void
  notifyWorkerApprovalNeeded?(attention: AttentionItem, ownership: SessionOwnership): Promise<void>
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

function matchesPolicyRole(_role: PolicyConfig['role'], ownershipRole: 'steward' | 'worker'): boolean {
  return ownershipRole === 'worker'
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
 * Policy subpath (`dsh-dafeiyu/policy`) mounted inside Dafeiyu Worker presets.
 * Non-owned sessions always pass through `guard`, `tools/pre-execute`, and `approval/request`
 * untouched.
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

  // 1. Worker tools guard
  let disposeToolsMount: (() => void) | null = null
  const mountTools = (toolsSvc: DshToolsService | undefined) => {
    if (disposeToolsMount) {
      disposeToolsMount()
      disposeToolsMount = null
    }
    if (!toolsSvc) return

    const disposer = toolsSvc.guard((exec: Readonly<DshToolExecution>) => {
      const sessionId = resolveExecSessionId(exec, ctx)
      if (!sessionId) return undefined
      if (scopedSessionId && sessionId !== scopedSessionId) return undefined

      const ownership = service.resolveOwnership(sessionId, exec.agent)
      if (!ownership || !matchesPolicyRole(config.role, ownership.role)) return undefined

      const args = normalizeToolArgs(exec.arguments ?? exec.args)
      const guard = service.sentinel.evaluateSyncGuard(
        ownership,
        exec.name,
        args,
        service.getSentinelEnv(),
      )
      return guard.allow ? undefined : (guard.reason ?? 'Blocked by Dafeiyu Sentinel guard')
    })

    let cleaned = false
    disposeToolsMount = () => {
      if (cleaned) return
      cleaned = true
      try {
        disposer()
      } catch {
        // Best-effort cleanup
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

  const offServiceWatch = ctx.on('internal/service', (svcName, value) => {
    if (svcName === 'tools') {
      mountTools(value as DshToolsService | undefined)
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
          ...(ownership.cwd ? { targetWorkspace: ownership.cwd } : {}),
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

      // Surface an inline companion approval card so worker-write approvals resolve interactively
      // instead of blocking silently until approvalTimeoutMs expires.
      void service.notifyWorkerApprovalNeeded?.(attention, ownership).catch(() => {})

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
}
