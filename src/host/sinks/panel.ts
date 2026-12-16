import { createId } from '../../shared/ids.js'
import type {
  AttentionItem,
  DeferredNotification,
  SettingsState,
  SinkAdapter,
  SinkEvent,
  WatcherInstance,
} from '../../shared/schemas.js'
import { isInQuietHours } from '../scheduler.js'
import type { DafeiyuStore } from '../storage.js'

export interface CreateAttentionInput {
  kind: AttentionItem['kind']
  title: string
  summary: string
  relatedId?: string
  payload?: Record<string, unknown>
  expiresAt?: string
}

export interface PanelSinkDeps {
  store: DafeiyuStore
  getSettings: () => SettingsState
  wakeSteward: (text: string, opts: { wake: boolean }) => Promise<void>
  createAttention: (input: CreateAttentionInput) => Promise<AttentionItem>
  now?: () => number
}

export interface PanelDispatchConfig {
  isDotCompanion?: boolean
  notifyOn?: WatcherInstance['outputPolicy']['notifyOn']
  quietHoursOverride?: { start: string; end: string }
  isUserTaskCompletion?: boolean
}

export interface PanelDeliveryPlan {
  createAttention: boolean
  mode: 'noop' | 'soft_only' | 'wake' | 'defer'
  wakeSteward: boolean
  relatedId?: string
  descriptions: string[]
}

function parseQuietHoursOverride(raw: unknown): { start: string; end: string } | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.start === 'string' && typeof obj.end === 'string') {
    return { start: obj.start, end: obj.end }
  }
  return undefined
}

export function extractPanelConfig(rawConfig?: Record<string, unknown>): PanelDispatchConfig {
  if (!rawConfig) return {}
  const notifyOn =
    rawConfig.notifyOn === 'never' ||
    rawConfig.notifyOn === 'actionable' ||
    rawConfig.notifyOn === 'always'
      ? rawConfig.notifyOn
      : undefined
  return {
    isDotCompanion:
      typeof rawConfig.isDotCompanion === 'boolean' ? rawConfig.isDotCompanion : undefined,
    notifyOn,
    quietHoursOverride: parseQuietHoursOverride(rawConfig.quietHoursOverride),
    isUserTaskCompletion:
      typeof rawConfig.isUserTaskCompletion === 'boolean'
        ? rawConfig.isUserTaskCompletion
        : undefined,
  }
}

/** Format a `SinkEvent` into a concise Steward input message. */
export function formatStewardNotice(event: SinkEvent): string {
  const header = `[${event.kind}] ${event.title}`
  return event.summary && event.summary !== event.title
    ? `${header}\n${event.summary}`
    : header
}

/** Compute the side-effect-free panel delivery plan shared by `deliver` and `describeWouldDo`. */
export function planPanelDelivery(
  event: SinkEvent,
  config: PanelDispatchConfig,
  settings: SettingsState,
  nowMs: number,
): PanelDeliveryPlan {
  const inQuietHours = isInQuietHours(
    config.quietHoursOverride ?? settings.quietHours,
    settings.timezone,
    nowMs,
  )

  switch (event.kind) {
    case 'watcher.output': {
      const status = event.metadata?.status
      if (status === 'noop' || status === 'digest' || config.notifyOn === 'never') {
        return {
          createAttention: false,
          mode: 'soft_only',
          wakeSteward: false,
          descriptions: ['panel: update panel indicator only (no Steward wake)'],
        }
      }

      const shouldNotify =
        status === 'actionable' ||
        (config.notifyOn === 'always' && status !== 'digest' && status !== 'noop')
      if (!shouldNotify) {
        return {
          createAttention: false,
          mode: 'noop',
          wakeSteward: false,
          descriptions: [],
        }
      }

      const isDotCompanion = Boolean(config.isDotCompanion ?? event.metadata?.isDotCompanion)
      const createAttention = !isDotCompanion && status === 'actionable'
      const descriptions: string[] = []
      if (createAttention) {
        descriptions.push('panel: create AttentionItem (watcher_actionable)')
      }
      descriptions.push(
        inQuietHours
          ? 'panel: defer notification (quiet hours)'
          : 'panel: wake Steward (watcher.output)',
      )

      return {
        createAttention,
        mode: inQuietHours ? 'defer' : 'wake',
        wakeSteward: true,
        relatedId: event.watcherId,
        descriptions,
      }
    }

    case 'task.completed': {
      const isUser = config.isUserTaskCompletion === true
      if (isUser) {
        return {
          createAttention: false,
          mode: inQuietHours ? 'defer' : 'wake',
          wakeSteward: true,
          relatedId: event.taskCardId,
          descriptions: [
            inQuietHours
              ? 'panel: defer notification (quiet hours)'
              : 'panel: wake Steward (task.completed)',
          ],
        }
      }

      return {
        createAttention: false,
        mode: inQuietHours ? 'defer' : 'wake',
        wakeSteward: false,
        relatedId: event.taskCardId,
        descriptions: [
          inQuietHours
            ? 'panel: defer non-waking notification (quiet hours)'
            : 'panel: notify Steward silently (task.completed)',
        ],
      }
    }

    case 'task.failed':
    case 'attention.opened': {
      const relatedId = event.taskCardId ?? event.attentionId ?? event.watcherId
      return {
        createAttention: false,
        mode: inQuietHours ? 'defer' : 'wake',
        wakeSteward: true,
        relatedId,
        descriptions: [
          inQuietHours
            ? 'panel: defer notification (quiet hours)'
            : `panel: wake Steward (${event.kind})`,
        ],
      }
    }

    case 'recap.written':
    case 'habit.proposed':
      return {
        createAttention: false,
        mode: 'noop',
        wakeSteward: false,
        descriptions: [],
      }
  }
}

/** Create the built-in `panel` sink adapter handling Steward wakes, quiet-hours deferral, and AttentionItems. */
export function createPanelSink(deps: PanelSinkDeps): SinkAdapter {
  const now = deps.now ?? Date.now

  return {
    id: 'panel',
    label: 'Panel',

    async deliver(event, opts) {
      const nowMs = now()
      const settings = deps.getSettings()
      const config = extractPanelConfig(opts.config)
      const plan = planPanelDelivery(event, config, settings, nowMs)

      if (plan.createAttention) {
        await deps.createAttention({
          kind: 'watcher_actionable',
          title: event.title,
          summary: event.summary ?? event.title,
          relatedId: event.watcherId,
          payload: {
            watcherId: event.watcherId,
            runId: event.metadata?.runId,
          },
        })
      }

      if (plan.mode === 'defer') {
        const deferred: DeferredNotification = {
          id: createId('def', nowMs),
          kind: event.kind,
          title: event.title,
          summary: event.summary ?? event.title,
          relatedId: plan.relatedId,
          wakeSteward: plan.wakeSteward,
          createdAt: new Date(nowMs).toISOString(),
        }
        await deps.store.table('deferred_notifications').put(deferred.id, deferred)
        return
      }

      if (plan.mode === 'wake') {
        await deps.wakeSteward(formatStewardNotice(event), { wake: plan.wakeSteward })
      }
    },
  }
}
