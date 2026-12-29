import type { SourceCursor } from '../shared/schemas.js'

export interface SourceStatusInfo {
  id: string
  label: string
  enabled: boolean
  config: Record<string, unknown>
  detect: {
    available: boolean
    path?: string
    reason?: string
    setupHint?: string
  }
  cursor: SourceCursor | null
}

export interface EngineStatusInfo {
  id: string
  label: string
  available: boolean
  version?: string
  reason?: string
  setupHint?: string
  path?: string
}
