import type {
  ExecutorAdapter,
  ExecutorProbeResult,
  ExecutorRunHandle,
  ExecutorRunRequest,
} from '../../shared/schemas.js'
import type { SubprocessRunner } from '../subprocess.js'
import { runSubagentExecution, type StartSubagentFn } from './codex-executor.js'

export interface AgyExecutorDeps {
  runner: SubprocessRunner
  getEnginePath: () => string | undefined
  startSubagent?: StartSubagentFn
  hasSubagentProvider: () => boolean
  trackExternalRef?: (id: string, active: boolean) => void
}

/**
 * Create the AGY executor adapter (`id: 'agy'`), gated strictly on the `@deepseek-ai/dsh-subagent-acp`
 * subagent provider (`acp`) and restricted to user-initiated turns.
 */
export function createAgyExecutor(deps: AgyExecutorDeps): ExecutorAdapter {
  const activeRuns = new Map<string, { cancel: () => Promise<void> | void }>()

  return {
    id: 'agy',
    label: 'AGY',
    supportsResume: false,

    async probe(): Promise<ExecutorProbeResult> {
      const hasAcp = deps.hasSubagentProvider()
      const cliBin = await deps.runner.resolveExecutable(['agy', 'antigravity'], deps.getEnginePath())

      if (!hasAcp) {
        if (cliBin) {
          return {
            available: false,
            reason: 'AGY CLI detected, but @deepseek-ai/dsh-subagent-acp provider is not enabled',
            setupHint:
              'Enable and configure @deepseek-ai/dsh-subagent-acp to dispatch AGY tasks. AGY history reading and DSH/Codex scheduling continue to work.',
          }
        }
        return {
          available: false,
          reason: 'ACP subagent provider not enabled',
          setupHint:
            'Enable @deepseek-ai/dsh-subagent-acp (and install AGY if needed). AGY history reading and DSH/Codex scheduling continue to work.',
        }
      }

      return {
        available: true,
        reason: 'via acp subagent provider',
      }
    },

    async start(req: ExecutorRunRequest): Promise<ExecutorRunHandle> {
      if (req.signal.aborted) {
        throw new Error(`Run "${req.runId}" aborted before start`)
      }

      if (req.origin === 'system') {
        throw new Error(
          'AGY executor cannot be invoked on system-initiated turns because ACP subagent permissions cannot be verified at runtime',
        )
      }

      if (!deps.hasSubagentProvider() || !deps.startSubagent) {
        throw new Error(
          'engine_unavailable: AGY requires the @deepseek-ai/dsh-subagent-acp provider. AGY history reading continues to work.',
        )
      }

      return runSubagentExecution({
        req,
        provider: 'acp',
        engineLabel: 'AGY',
        startSubagent: deps.startSubagent,
        activeRuns,
        trackExternalRef: deps.trackExternalRef,
      })
    },

    async cancel(runId: string): Promise<void> {
      const entry = activeRuns.get(runId)
      if (!entry) return
      await Promise.resolve(entry.cancel()).catch(() => {})
    },
  }
}
