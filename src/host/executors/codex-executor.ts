import os from 'node:os'
import {
  computeBillableEquivalentTokens,
  type ExecutorAdapter,
  type ExecutorProbeResult,
  type ExecutorRunHandle,
  type ExecutorRunRequest,
  type ExecutorRunResult,
  type TaskRun,
} from '../../shared/schemas.js'
import type { SubprocessRunner } from '../subprocess.js'

export interface SubagentActivationHandle {
  childId: string
  result: Promise<unknown>
  dispose: () => Promise<void> | void
}

export type StartSubagentFn = (opts: {
  provider: string
  label: string
  cwd: string
  prompt: string
  signal: AbortSignal
}) => Promise<SubagentActivationHandle>

export interface CodexExecutorDeps {
  runner: SubprocessRunner
  getEnginePath: () => string | undefined
  startSubagent?: StartSubagentFn
  hasSubagentProvider: () => boolean
  trackExternalRef: (id: string, active: boolean) => void
}

interface ActiveCodexRun {
  cancel: () => Promise<void> | void
}

const NON_MESSAGE_ITEM_TYPES = new Set([
  'reasoning',
  'command_execution',
  'file_change',
  'mcp_tool_call',
  'web_search',
  'error',
  'todo_list',
])

const PROBE_TIMEOUT_MS = 5_000
const STDERR_SNIPPET_CHARS = 500

function extractTextFromValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
          return (item as Record<string, unknown>).text as string
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  const rec = value as Record<string, unknown>
  if (typeof rec.text === 'string') return rec.text
  if (typeof rec.outputText === 'string') return rec.outputText
  if (typeof rec.finalText === 'string') return rec.finalText
  if (typeof rec.output === 'string') return rec.output
  if (typeof rec.result === 'string') return rec.result
  if (typeof rec.message === 'string') return rec.message
  if (rec.content !== undefined) return extractTextFromValue(rec.content)
  if (rec.message && typeof rec.message === 'object') return extractTextFromValue(rec.message)
  return ''
}

function normalizeUsageOrNull(raw: unknown): TaskRun['usage'] {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const inputTokens = Number(r.inputTokens ?? r.promptTokens ?? r.input_tokens ?? 0)
  const cachedTokens = Number(r.cachedTokens ?? r.cacheReadTokens ?? r.cached_tokens ?? 0)
  const outputTokens = Number(r.outputTokens ?? r.completionTokens ?? r.output_tokens ?? 0)
  if (!Number.isFinite(inputTokens) || !Number.isFinite(cachedTokens) || !Number.isFinite(outputTokens)) {
    return null
  }
  if (inputTokens === 0 && cachedTokens === 0 && outputTokens === 0) {
    return null
  }
  const safeIn = Math.max(0, inputTokens)
  const safeCached = Math.max(0, cachedTokens)
  const safeOut = Math.max(0, outputTokens)
  return {
    inputTokens: safeIn,
    cachedTokens: safeCached,
    outputTokens: safeOut,
    billableEquivalentTokens: computeBillableEquivalentTokens({
      inputTokens: safeIn,
      cachedTokens: safeCached,
      outputTokens: safeOut,
    }),
  }
}

function extractThreadIdFromRecord(obj: Record<string, unknown>): string | undefined {
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : undefined
  const thread =
    obj.thread && typeof obj.thread === 'object'
      ? (obj.thread as Record<string, unknown>)
      : undefined

  const candidates = [
    obj.thread_id,
    obj.session_id,
    payload?.thread_id,
    payload?.session_id,
    thread?.id,
    obj.type === 'session_meta' ? payload?.id : undefined,
  ]
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim().length > 0) {
      return cand.trim()
    }
  }
  return undefined
}

function parseCodexJsonLine(line: string): {
  threadId?: string
  itemText?: string
  lastAgentMessage?: string
} | null {
  const trimmed = line.trim()
  if (!trimmed || !trimmed.startsWith('{')) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }

  const obj = parsed as Record<string, unknown>
  const threadId = extractThreadIdFromRecord(obj)
  let itemText: string | undefined
  let lastAgentMessage: string | undefined

  if (obj.type === 'item.completed') {
    const item =
      obj.item && typeof obj.item === 'object'
        ? (obj.item as Record<string, unknown>)
        : undefined
    if (item) {
      const itemType = typeof item.type === 'string' ? item.type : undefined
      if (!itemType || !NON_MESSAGE_ITEM_TYPES.has(itemType)) {
        const text = extractTextFromValue(item).trim()
        if (text) itemText = text
      }
    } else {
      const text = extractTextFromValue(obj.text ?? obj.message).trim()
      if (text) itemText = text
    }
  } else if (obj.type === 'turn.completed' || obj.type === 'task_complete') {
    const payload =
      obj.payload && typeof obj.payload === 'object'
        ? (obj.payload as Record<string, unknown>)
        : undefined
    const msg =
      typeof obj.last_agent_message === 'string'
        ? obj.last_agent_message
        : typeof payload?.last_agent_message === 'string'
          ? payload.last_agent_message
          : undefined
    if (msg && msg.trim()) {
      lastAgentMessage = msg.trim()
    }
  } else if (obj.type === 'response_item') {
    const payload =
      obj.payload && typeof obj.payload === 'object'
        ? (obj.payload as Record<string, unknown>)
        : undefined
    if (payload?.type === 'message' && payload.role === 'assistant') {
      const text = extractTextFromValue(payload.content ?? payload.text).trim()
      if (text) itemText = text
    }
  }

  return { threadId, itemText, lastAgentMessage }
}

export async function runSubagentExecution(opts: {
  req: ExecutorRunRequest
  provider: string
  engineLabel: string
  startSubagent: StartSubagentFn
  activeRuns: Map<string, { cancel: () => Promise<void> | void }>
  trackExternalRef?: (id: string, active: boolean) => void
}): Promise<ExecutorRunHandle> {
  const { req, provider, engineLabel, startSubagent, activeRuns, trackExternalRef } = opts
  if (req.signal.aborted) {
    throw new Error(`${engineLabel} run "${req.runId}" aborted before subagent start`)
  }

  const ac = new AbortController()
  let cancelled = false
  const onAbort = () => {
    cancelled = true
    ac.abort(req.signal.reason ?? new Error(`Run "${req.runId}" aborted`))
  }
  req.signal.addEventListener('abort', onAbort, { once: true })

  let activation: SubagentActivationHandle
  try {
    activation = await startSubagent({
      provider,
      label: `dafeiyu:${req.runId}`,
      cwd: req.cwd,
      prompt: req.prompt,
      signal: ac.signal,
    })
  } catch (err) {
    req.signal.removeEventListener('abort', onAbort)
    throw err
  }

  if (cancelled || req.signal.aborted) {
    req.signal.removeEventListener('abort', onAbort)
    Promise.resolve(activation.result).catch(() => {})
    await Promise.resolve(activation.dispose()).catch(() => {})
    throw new Error(`${engineLabel} run "${req.runId}" cancelled during subagent start`)
  }

  trackExternalRef?.(activation.childId, true)
  req.onExternalRef?.(activation.childId)
  activeRuns.set(req.runId, {
    cancel: async () => {
      cancelled = true
      ac.abort(new Error(`Run "${req.runId}" cancelled`))
      await Promise.resolve(activation.dispose()).catch(() => {})
    },
  })

  const resultPromise = (async (): Promise<ExecutorRunResult> => {
    try {
      const raw = await activation.result
      if (cancelled || ac.signal.aborted) {
        throw new Error(`${engineLabel} run "${req.runId}" aborted`)
      }
      const extracted = extractTextFromValue(raw)
      const text =
        extracted ||
        (raw === undefined || raw === null ? '' : JSON.stringify(raw))
      const usage =
        raw && typeof raw === 'object'
          ? normalizeUsageOrNull((raw as Record<string, unknown>).usage)
          : null
      return {
        outcome: 'succeeded',
        text,
        usage,
        externalRef: activation.childId,
      }
    } finally {
      req.signal.removeEventListener('abort', onAbort)
      activeRuns.delete(req.runId)
      trackExternalRef?.(activation.childId, false)
      await Promise.resolve(activation.dispose()).catch(() => {})
    }
  })()

  return {
    runId: req.runId,
    externalRef: activation.childId,
    result: resultPromise,
  }
}

/**
 * Create the Codex executor adapter (`id: 'codex'`), preferring local `codex exec --json` CLI
 * and falling back to the `codex` subagent provider ONLY for user `danger-full-access` writes.
 */
export function createCodexExecutor(deps: CodexExecutorDeps): ExecutorAdapter {
  const activeRuns = new Map<string, ActiveCodexRun>()

  return {
    id: 'codex',
    label: 'Codex',
    supportsResume: false,

    async probe(): Promise<ExecutorProbeResult> {
      const bin = await deps.runner.resolveExecutable(['codex'], deps.getEnginePath())
      if (bin) {
        try {
          const res = await deps.runner.run({
            argv: [bin, '--version'],
            cwd: os.tmpdir(),
            timeoutMs: PROBE_TIMEOUT_MS,
          })
          if (res.exitCode === 0 && !res.timedOut && !res.aborted) {
            const version = res.stdout.trim() || res.stderr.trim() || undefined
            return {
              available: true,
              ...(version ? { version } : {}),
            }
          }
        } catch {
          // Fall through to subagent provider check
        }
      }

      if (deps.hasSubagentProvider()) {
        return {
          available: true,
          reason: 'via subagent (user danger-full-access only)',
        }
      }

      return {
        available: false,
        reason: 'Codex CLI not found and no codex subagent provider is available',
        setupHint:
          'Install the Codex CLI (or configure enginePaths.codex in Settings), or enable the codex subagent provider. History reading and DSH scheduling continue to work.',
      }
    },

    async start(req: ExecutorRunRequest): Promise<ExecutorRunHandle> {
      if (req.signal.aborted) {
        throw new Error(`Run "${req.runId}" aborted before start`)
      }

      const bin = await deps.runner.resolveExecutable(['codex'], deps.getEnginePath())
      if (req.signal.aborted) {
        throw new Error(`Run "${req.runId}" aborted before start`)
      }
      if (bin) {
        return startCliRun(req, bin)
      }

      if (deps.hasSubagentProvider() && deps.startSubagent) {
        if (
          req.origin === 'system' ||
          req.permissionTier === 'readonly' ||
          req.accessMode !== 'danger-full-access'
        ) {
          throw new Error(
            'Codex subagent fallback is only allowed for user-initiated non-readonly turns in danger-full-access mode',
          )
        }
        return runSubagentExecution({
          req,
          provider: 'codex',
          engineLabel: 'Codex',
          startSubagent: deps.startSubagent,
          activeRuns,
          trackExternalRef: deps.trackExternalRef,
        })
      }

      throw new Error(
        'engine_unavailable: Codex CLI not found and no codex subagent provider is enabled. History reading and DSH scheduling continue to work.',
      )
    },

    async cancel(runId: string): Promise<void> {
      const entry = activeRuns.get(runId)
      if (!entry) return
      await Promise.resolve(entry.cancel()).catch(() => {})
    },
  }

  function startCliRun(req: ExecutorRunRequest, bin: string): ExecutorRunHandle {
    if (req.signal.aborted) {
      throw new Error(`Run "${req.runId}" aborted before start`)
    }

    const ac = new AbortController()
    let cancelled = false
    const onAbort = () => {
      cancelled = true
      ac.abort(req.signal.reason ?? new Error(`Run "${req.runId}" aborted`))
    }
    req.signal.addEventListener('abort', onAbort, { once: true })

    activeRuns.set(req.runId, {
      cancel: () => {
        cancelled = true
        ac.abort(new Error(`Run "${req.runId}" cancelled`))
      },
    })

    const sandbox = req.permissionTier === 'workspace-write' ? 'workspace-write' : 'read-only'
    const argv = [bin, 'exec', '--json', '--sandbox', sandbox, '--cd', req.cwd, '-']

    const handle: ExecutorRunHandle = {
      runId: req.runId,
      result: Promise.resolve({ outcome: 'succeeded', text: '', usage: null }),
    }

    let externalRef: string | undefined
    const agentMessages: string[] = []
    let lastAgentMessage: string | undefined

    handle.result = (async (): Promise<ExecutorRunResult> => {
      try {
        const res = await deps.runner.run({
          argv,
          cwd: req.cwd,
          stdinText: req.prompt,
          signal: ac.signal,
          ...(req.maxWallMs ? { timeoutMs: req.maxWallMs } : {}),
          onStdoutLine: (line) => {
            const parsed = parseCodexJsonLine(line)
            if (!parsed) return
            if (parsed.threadId && !externalRef) {
              externalRef = parsed.threadId
              handle.externalRef = externalRef
              deps.trackExternalRef(externalRef, true)
              req.onExternalRef?.(externalRef)
            }
            if (parsed.itemText) {
              agentMessages.push(parsed.itemText)
            }
            if (parsed.lastAgentMessage) {
              lastAgentMessage = parsed.lastAgentMessage
            }
          },
        })

        if (cancelled || res.aborted || req.signal.aborted) {
          throw new Error(`Codex run "${req.runId}" aborted`)
        }
        if (res.timedOut) {
          throw new Error(`Codex run "${req.runId}" timed out`)
        }
        if (res.exitCode !== 0) {
          const stderrSnippet = res.stderr.trim().slice(0, STDERR_SNIPPET_CHARS)
          throw new Error(
            `Codex CLI exited with code ${String(res.exitCode)}${stderrSnippet ? `: ${stderrSnippet}` : ''}`,
          )
        }

        const extractedText =
          agentMessages.length > 0
            ? agentMessages.join('\n\n').trim()
            : (lastAgentMessage ?? '')
        const text = extractedText || res.stdout.trim()

        return {
          outcome: 'succeeded',
          text,
          usage: null,
          ...(externalRef ? { externalRef } : {}),
        }
      } finally {
        req.signal.removeEventListener('abort', onAbort)
        activeRuns.delete(req.runId)
        if (externalRef) {
          deps.trackExternalRef(externalRef, false)
        }
      }
    })()

    return handle
  }
}
