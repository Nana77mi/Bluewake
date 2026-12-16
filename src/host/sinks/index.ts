import type { SinkAdapter } from '../../shared/schemas.js'
import { createMarkdownExportSink, type MarkdownExportSinkDeps } from './markdown-export.js'
import { createPanelSink, type PanelSinkDeps } from './panel.js'
import { createWebhookSink, type WebhookSinkDeps } from './webhook.js'

export {
  SinkDispatcher,
  type DispatchOptions,
  type DispatchResult,
  type SinkDispatcherDeps,
} from './dispatcher.js'
export {
  createMarkdownExportSink,
  validateExportTargetDir,
  type MarkdownExportSinkDeps,
} from './markdown-export.js'
export {
  createPanelSink,
  extractPanelConfig,
  formatStewardNotice,
  planPanelDelivery,
  type CreateAttentionInput,
  type PanelDeliveryPlan,
  type PanelDispatchConfig,
  type PanelSinkDeps,
} from './panel.js'
export {
  createWebhookSink,
  scrubSecret,
  validateWebhookUrl,
  type WebhookSinkDeps,
} from './webhook.js'

/** Instantiate the three built-in `dsh-dafeiyu` sink adapters (`panel`, `markdown-export`, `webhook`). */
export function createBuiltinSinks(deps: {
  panel: PanelSinkDeps
  markdownExport: MarkdownExportSinkDeps
  webhook?: WebhookSinkDeps
}): SinkAdapter[] {
  return [
    createPanelSink(deps.panel),
    createMarkdownExportSink(deps.markdownExport),
    createWebhookSink(deps.webhook),
  ]
}
