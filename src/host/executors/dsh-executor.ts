import { PRESET_WORKER_READONLY, PRESET_WORKER_WRITE } from '../../shared/constants.js'
import type {
  ExecutorAdapter,
  ExecutorProbeResult,
  ExecutorRunHandle,
  ExecutorRunRequest,
  ExecutorRunResult,
  PermissionTier,
  TaskRun,
  TurnOrigin,
} from '../../shared/schemas.js'

export interface DshSessionRunner {
  createWorkerSession(opts: {
    presetId: string
    cwd: string
    title: string
  }): Promise<{ sessionId: string }>
  sendAndWait(
    sessionId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<{ text: string; usage: TaskRun['usage']; sessionId: string }>
  cancelSession(sessionId: string): Promise<void>
  archiveOrDisposeSession(sessionId: string): Promise<void>
  probe?(): Promise<ExecutorProbeResult>
}

export interface DshExecutorOptions {
  onSessionStart?: (info: {
    sessionId: string
    runId: string
    taskCardId: string
    cwd: string
    permissionTier: PermissionTier
    verificationOnly?: boolean
    origin: TurnOrigin
  }) => void | Promise<void>
  onSessionEnd?: (sessionId: string) => void | Promise<void>
}

interface ActiveDshRun {
  abortController: AbortController
  sessionId?: string
  cancelled: boolean
}

const NEEDS_INPUT_LANG = 'dafeiyu-needs-input'

/**
 * Parse a trailing fenced `dafeiyu-needs-input` JSON block (`{ "question": "..." }`).
 * Only inspects the final fenced block at the end of the response; invalid or non-trailing
 * blocks fail closed to `null` so normal completion continues safely.
 */
export function parseNeedsInputBlock(text: string): string | null {
  const trimmed = text.trimEnd()
  if (!trimmed) return null

  const lines = trimmed.split(/\r?\n/)
  const closeMatch = lines[lines.length - 1]?.match(/^ {0,3}(`{3,})$/)
  if (!closeMatch) return null

  const closeTicks = closeMatch[1].length
  let openIdx = -1
  let infoString = ''

  for (let i = lines.length - 2; i >= 0; i -= 1) {
    const fenceMatch = lines[i]?.match(/^ {0,3}(`{3,})\s*(.*)$/)
    if (!fenceMatch) continue
    if (fenceMatch[1].length <= closeTicks) {
      openIdx = i
      infoString = fenceMatch[2].trim()
    }
    break
  }

  if (openIdx === -1 || infoString !== NEEDS_INPUT_LANG) {
    return null
  }

  const jsonBody = lines.slice(openIdx + 1, lines.length - 1).join('\n').trim()
  if (!jsonBody) return null

  try {
    const parsed = JSON.parse(jsonBody) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const question = (parsed as Record<string, unknown>).question
    if (typeof question !== 'string' || question.trim().length === 0) {
      return null
    }
    return question.trim()
  } catch {
    return null
  }
}

/** Create the built-in DSH worker executor backed by an injected `DshSessionRunner`. */
export function createDshExecutor(
  runner: DshSessionRunner,
  options?: DshExecutorOptions,
): ExecutorAdapter {
  const activeRuns = new Map<string, ActiveDshRun>()

  return {
    id: 'dsh',
    label: 'DSH',
    supportsResume: true,

    async probe(): Promise<ExecutorProbeResult> {
      if (runner.probe) {
        return runner.probe()
      }
      return { available: true }
    },

    async start(req: ExecutorRunRequest): Promise<ExecutorRunHandle> {
      if (req.signal.aborted) {
        throw new Error(`Run "${req.runId}" aborted before session creation`)
      }

      const verificationOnly = req.verificationOnly === true && req.permissionTier === 'readonly'
      const presetId =
        req.permissionTier === 'workspace-write' || verificationOnly
          ? PRESET_WORKER_WRITE
          : PRESET_WORKER_READONLY

      const abortController = new AbortController()
      const entry: ActiveDshRun = {
        abortController,
        cancelled: false,
      }
      activeRuns.set(req.runId, entry)

      const onParentAbort = () => {
        entry.cancelled = true
        abortController.abort(req.signal.reason ?? new Error('Run aborted'))
        if (entry.sessionId) {
          void runner.cancelSession(entry.sessionId).catch(() => {})
        }
      }
      req.signal.addEventListener('abort', onParentAbort, { once: true })

      let sessionId: string
      let sessionStartNotified = false

      try {
        const created = await runner.createWorkerSession({
          presetId,
          cwd: req.cwd,
          title: `Task ${req.taskCardId} (${req.runId})`,
        })
        sessionId = created.sessionId
        entry.sessionId = sessionId

        if (entry.cancelled || req.signal.aborted) {
          await runner.cancelSession(sessionId).catch(() => {})
          throw new Error(`Run "${req.runId}" cancelled during session creation`)
        }

        if (options?.onSessionStart) {
          await options.onSessionStart({
            sessionId,
            runId: req.runId,
            taskCardId: req.taskCardId,
            cwd: req.cwd,
            permissionTier: req.permissionTier,
            ...(verificationOnly ? { verificationOnly: true } : {}),
            origin: req.origin,
          })
          sessionStartNotified = true
        }

        if (entry.cancelled || req.signal.aborted) {
          await runner.cancelSession(sessionId).catch(() => {})
          throw new Error(`Run "${req.runId}" cancelled before execution`)
        }
      } catch (err) {
        req.signal.removeEventListener('abort', onParentAbort)
        activeRuns.delete(req.runId)
        if (sessionStartNotified && entry.sessionId) {
          try {
            await options?.onSessionEnd?.(entry.sessionId)
          } catch {
            // Best-effort cleanup hook
          }
        }
        throw err
      }

      const resultPromise = (async (): Promise<ExecutorRunResult> => {
        try {
          const response = await runner.sendAndWait(
            sessionId,
            req.prompt,
            abortController.signal,
          )
          if (entry.cancelled || abortController.signal.aborted) {
            throw new Error(`Run "${req.runId}" cancelled`)
          }

          const externalRef = response.sessionId || sessionId
          const outputText = typeof response.text === 'string' ? response.text : ''
          if (!outputText.trim()) {
            throw new Error(
              `DSH worker session "${externalRef}" finished with empty output (0 bytes); refusing to mark task succeeded`,
            )
          }
          const questionText = parseNeedsInputBlock(outputText)
          if (questionText !== null) {
            return {
              outcome: 'needs_input',
              text: outputText,
              questionText,
              usage: response.usage ?? null,
              externalRef,
            }
          }

          return {
            outcome: 'succeeded',
            text: outputText,
            usage: response.usage ?? null,
            externalRef,
          }
        } finally {
          req.signal.removeEventListener('abort', onParentAbort)
          activeRuns.delete(req.runId)
          try {
            await options?.onSessionEnd?.(sessionId)
          } catch {
            // Best-effort cleanup hook
          }
        }
      })()

      return {
        runId: req.runId,
        externalRef: sessionId,
        result: resultPromise,
      }
    },

    async cancel(runId: string): Promise<void> {
      const entry = activeRuns.get(runId)
      if (!entry) return
      entry.cancelled = true
      entry.abortController.abort(new Error(`Run "${runId}" cancelled`))
      if (entry.sessionId) {
        await runner.cancelSession(entry.sessionId)
      }
    },

    async pruneSession(externalRef: string): Promise<void> {
      if (!externalRef) return
      await runner.archiveOrDisposeSession(externalRef)
    },
  }
}
