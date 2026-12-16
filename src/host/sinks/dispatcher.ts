import {
  resolveM2Settings,
  type SinkAdapter,
  type SinkEvent,
  type WatcherInstance,
} from '../../shared/schemas.js'
import type { CredentialHelper } from '../credentials.js'
import type { ExtensionRegistry } from '../registry.js'
import type { DafeiyuStore } from '../storage.js'
import { planPanelDelivery } from './panel.js'
import { scrubSecret } from './webhook.js'

export interface SinkDispatcherDeps {
  store: DafeiyuStore
  registry: ExtensionRegistry<SinkAdapter>
  credentials: CredentialHelper
  now?: () => number
}

export interface DispatchOptions {
  bindings?: WatcherInstance['sinkBindings']
  notifyOn?: WatcherInstance['outputPolicy']['notifyOn']
  quietHoursOverride?: { start: string; end: string }
  isDotCompanion?: boolean
  includePanel?: boolean
  isUserTaskCompletion?: boolean
}

export interface DispatchResult {
  delivered: string[]
  errors: Array<{ connectionId: string; error: string }>
}

/** Routes `SinkEvent`s to the built-in panel sink and configured external sink connections with failure isolation. */
export class SinkDispatcher {
  private readonly now: () => number

  constructor(private readonly deps: SinkDispatcherDeps) {
    this.now = deps.now ?? Date.now
  }

  private resolveTargetConnectionIds(event: SinkEvent, opts: DispatchOptions): string[] {
    let rawIds: string[]
    if (opts.bindings !== undefined) {
      rawIds = opts.bindings
        .filter((binding) => binding.events.includes(event.kind))
        .map((binding) => binding.connectionId)
    } else {
      const m2 = resolveM2Settings(this.deps.store.getSettings())
      rawIds = m2.globalEventRoutes[event.kind] ?? []
    }

    const seen = new Set<string>()
    const deduped: string[] = []
    for (const id of rawIds) {
      if (!seen.has(id)) {
        seen.add(id)
        deduped.push(id)
      }
    }
    return deduped
  }

  async dispatch(event: SinkEvent, opts: DispatchOptions = {}): Promise<DispatchResult> {
    const delivered: string[] = []
    const errors: Array<{ connectionId: string; error: string }> = []

    if (opts.includePanel !== false) {
      const panel = this.deps.registry.get('panel')
      if (panel) {
        try {
          await panel.deliver(event, {
            config: {
              isDotCompanion: opts.isDotCompanion,
              notifyOn: opts.notifyOn,
              quietHoursOverride: opts.quietHoursOverride,
              isUserTaskCompletion: opts.isUserTaskCompletion,
            },
          })
          delivered.push('panel')
        } catch (err) {
          errors.push({
            connectionId: 'panel',
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }

    for (const connectionId of this.resolveTargetConnectionIds(event, opts)) {
      const conn = this.deps.store.table('sink_connections').get(connectionId)
      if (!conn || conn.enabled === false) {
        continue
      }

      const adapter = this.deps.registry.get(conn.sinkId)
      if (!adapter) {
        errors.push({
          connectionId,
          error: `Unknown sink adapter: ${conn.sinkId}`,
        })
        continue
      }

      let credential: string | undefined
      try {
        if (conn.credentialRef) {
          credential = await this.deps.credentials.resolve(conn.credentialRef)
        }
        await adapter.deliver(event, {
          config: conn.config,
          credential,
        })
        delivered.push(connectionId)
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        errors.push({
          connectionId,
          error: scrubSecret(rawMsg, credential),
        })
      }
    }

    return { delivered, errors }
  }

  describeWouldDo(event: SinkEvent, opts: DispatchOptions = {}): string[] {
    const descriptions: string[] = []

    if (opts.includePanel !== false && this.deps.registry.get('panel')) {
      const plan = planPanelDelivery(
        event,
        {
          isDotCompanion: opts.isDotCompanion,
          notifyOn: opts.notifyOn,
          quietHoursOverride: opts.quietHoursOverride,
          isUserTaskCompletion: opts.isUserTaskCompletion,
        },
        this.deps.store.getSettings(),
        this.now(),
      )
      descriptions.push(...plan.descriptions)
    }

    for (const connectionId of this.resolveTargetConnectionIds(event, opts)) {
      const conn = this.deps.store.table('sink_connections').get(connectionId)
      if (!conn || conn.enabled === false) {
        continue
      }
      const adapter = this.deps.registry.get(conn.sinkId)
      if (!adapter) {
        descriptions.push(`sink:${conn.label} (${conn.sinkId}): missing adapter`)
        continue
      }
      descriptions.push(`sink:${conn.label} (${conn.sinkId}): deliver ${event.kind}`)
    }

    return descriptions
  }
}
