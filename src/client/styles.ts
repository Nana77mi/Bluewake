const STYLE_ELEMENT_ID = 'dafeiyu-styles'

const DAFEIYU_CSS = `
@keyframes dfy-progress-indeterminate {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}

.dfy-root,
.dfy-onboarding,
.dfy-segment-bar,
.dfy-tasks-view,
.dfy-panel-section,
.dfy-settings {
  color: var(--dsw-alias-text-primary, CanvasText);
  font-family: var(--dsw-alias-font-sans, inherit);
  font-size: var(--dsw-alias-text-sm, 13px);
  line-height: 1.5;
  box-sizing: border-box;
}

.dfy-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--dsw-alias-accent-primary, Highlight);
  color: var(--dsw-alias-text-on-accent, HighlightText);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.dfy-progress {
  position: relative;
  width: 100%;
  height: 3px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--dsw-alias-bg-subtle, ButtonFace);
}

.dfy-progress-bar {
  position: absolute;
  top: 0;
  left: 0;
  width: 35%;
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-accent-primary, Highlight);
  animation: dfy-progress-indeterminate 1.2s ease-in-out infinite;
}

.dfy-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--dsw-alias-space-sm, 8px);
  padding: var(--dsw-alias-space-sm, 8px) var(--dsw-alias-space-md, 12px);
  border-radius: var(--dsw-alias-radius-md, 8px);
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-surface, Canvas));
}

.dfy-banner-passive {
  border-color: var(--dsw-alias-status-warning, currentColor);
  background: var(--dsw-alias-bg-subtle, Canvas);
}

.dfy-banner-archived {
  border-color: var(--dsw-alias-status-info, currentColor);
  background: var(--dsw-alias-bg-subtle, Canvas);
}

.dfy-banner-error {
  border-color: var(--dsw-alias-status-danger, currentColor);
  color: var(--dsw-alias-status-danger, CanvasText);
}

.dfy-onboarding {
  max-width: 680px;
  margin: 24px auto;
  padding: var(--dsw-alias-space-lg, 20px);
  display: flex;
  flex-direction: column;
  gap: var(--dsw-alias-space-md, 16px);
}

.dfy-brand-header {
  display: flex;
  align-items: center;
  gap: var(--dsw-alias-space-md, 12px);
}

.dfy-title {
  margin: 0;
  font-size: var(--dsw-alias-text-lg, 18px);
  font-weight: 600;
  color: var(--dsw-alias-text-primary, CanvasText);
}

.dfy-subtitle {
  margin: 2px 0 0;
  color: var(--dsw-alias-text-secondary, GrayText);
  font-size: var(--dsw-alias-text-sm, 13px);
}

.dfy-card {
  border: 1px solid var(--dsw-alias-border-subtle, var(--dsw-alias-border-default, currentColor));
  border-radius: var(--dsw-alias-radius-lg, 10px);
  background: var(--dsw-alias-bg-surface, Canvas);
  padding: var(--dsw-alias-space-md, 14px);
  display: flex;
  flex-direction: column;
  gap: var(--dsw-alias-space-sm, 10px);
}

.dfy-section-title {
  margin: 0;
  font-size: var(--dsw-alias-text-md, 14px);
  font-weight: 600;
  color: var(--dsw-alias-text-primary, CanvasText);
}

.dfy-muted {
  color: var(--dsw-alias-text-secondary, GrayText);
  font-size: var(--dsw-alias-text-xs, 12px);
}

.dfy-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--dsw-alias-space-sm, 8px);
}

.dfy-row-between {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--dsw-alias-space-sm, 8px);
}

.dfy-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--dsw-alias-space-sm, 10px);
}

.dfy-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 140px;
}

.dfy-label {
  font-size: var(--dsw-alias-text-xs, 12px);
  font-weight: 500;
  color: var(--dsw-alias-text-secondary, GrayText);
}

.dfy-input,
.dfy-textarea,
.dfy-select {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border-radius: var(--dsw-alias-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-surface, Canvas));
  color: var(--dsw-alias-text-primary, CanvasText);
  font: inherit;
}

.dfy-textarea {
  min-height: 68px;
  resize: vertical;
}

.dfy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--dsw-alias-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  background: var(--dsw-alias-bg-elevated, ButtonFace);
  color: var(--dsw-alias-text-primary, ButtonText);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}

.dfy-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, ButtonFace);
}

.dfy-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.dfy-btn-primary {
  border-color: var(--dsw-alias-accent-primary, Highlight);
  background: var(--dsw-alias-accent-primary, Highlight);
  color: var(--dsw-alias-text-on-accent, HighlightText);
}

.dfy-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-accent-primary, Highlight);
}

.dfy-btn-danger {
  border-color: var(--dsw-alias-status-danger, currentColor);
  color: var(--dsw-alias-status-danger, ButtonText);
}

.dfy-btn-ghost {
  background: transparent;
  border-color: transparent;
}

.dfy-btn-sm {
  padding: 4px 8px;
  font-size: var(--dsw-alias-text-xs, 12px);
}

.dfy-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dfy-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--dsw-alias-radius-sm, 6px);
  background: var(--dsw-alias-bg-subtle, Canvas);
  border: 1px solid var(--dsw-alias-border-subtle, var(--dsw-alias-border-default, currentColor));
}

.dfy-segment-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-subtle, var(--dsw-alias-border-default, currentColor));
  border-radius: var(--dsw-alias-radius-md, 8px);
  background: var(--dsw-alias-bg-surface, Canvas);
  margin-bottom: 6px;
}

.dfy-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-subtle, var(--dsw-alias-border-default, currentColor));
  background: var(--dsw-alias-bg-subtle, ButtonFace);
  color: var(--dsw-alias-text-secondary, CanvasText);
  font-size: 11px;
  font-weight: 500;
}

.dfy-pill-accent {
  border-color: var(--dsw-alias-accent-primary, Highlight);
  color: var(--dsw-alias-accent-primary, Highlight);
}

.dfy-pill-warning {
  border-color: var(--dsw-alias-status-warning, currentColor);
  color: var(--dsw-alias-status-warning, CanvasText);
}

.dfy-pill-danger {
  border-color: var(--dsw-alias-status-danger, currentColor);
  color: var(--dsw-alias-status-danger, CanvasText);
}

.dfy-pill-success {
  border-color: var(--dsw-alias-status-success, currentColor);
  color: var(--dsw-alias-status-success, CanvasText);
}

.dfy-handoff-pre,
.dfy-output-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-alias-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-subtle, var(--dsw-alias-border-default, currentColor));
  background: var(--dsw-alias-bg-base, Canvas);
  color: var(--dsw-alias-text-primary, CanvasText);
  font-family: var(--dsw-alias-font-mono, monospace);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 280px;
  overflow: auto;
}

.dfy-tasks-view {
  padding: var(--dsw-alias-space-md, 16px);
  display: flex;
  flex-direction: column;
  gap: var(--dsw-alias-space-md, 12px);
}

.dfy-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dfy-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  background: transparent;
  color: var(--dsw-alias-text-secondary, CanvasText);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dfy-chip-active {
  border-color: var(--dsw-alias-accent-primary, Highlight);
  background: var(--dsw-alias-accent-subtle, var(--dsw-alias-bg-active, ButtonFace));
  color: var(--dsw-alias-text-primary, CanvasText);
  font-weight: 600;
}

.dfy-task-card,
.dfy-attention-card {
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  border-radius: var(--dsw-alias-radius-md, 8px);
  background: var(--dsw-alias-bg-surface, Canvas);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-panel-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0;
}

.dfy-settings {
  display: flex;
  flex-direction: column;
  gap: var(--dsw-alias-space-md, 16px);
  padding: var(--dsw-alias-space-md, 16px);
  max-width: 720px;
}

.dfy-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 36px;
  height: 20px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-default, currentColor);
  background: var(--dsw-alias-bg-subtle, ButtonFace);
  cursor: pointer;
}

.dfy-switch[aria-checked="true"] {
  background: var(--dsw-alias-accent-primary, Highlight);
  border-color: var(--dsw-alias-accent-primary, Highlight);
}

.dfy-switch-thumb {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-surface, Canvas);
  transition: transform 0.15s ease;
}

.dfy-switch[aria-checked="true"] .dfy-switch-thumb {
  transform: translateX(16px);
}

.dfy-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--dsw-alias-bg-scrim, var(--dsw-alias-bg-subtle, Canvas));
  opacity: 0.98;
}

.dfy-modal {
  width: 100%;
  max-width: 720px;
  max-height: 85vh;
  overflow: auto;
  border-radius: var(--dsw-alias-radius-lg, 10px);
  border: 1px solid var(--dsw-alias-border-strong, var(--dsw-alias-border-default, currentColor));
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-surface, Canvas));
  box-shadow: var(--dsw-alias-shadow-md, none);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
`

let mountedStyleCount = 0

/**
 * Idempotently inject Dafeiyu `.dfy-*` theme styles into `document.head`
 * with ref-counted cleanup for plugin unload. No-ops safely without DOM.
 */
export function mountDafeiyuStyles(): () => void {
  if (typeof document === 'undefined' || !document.head) {
    return () => {}
  }

  let styleEl = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ELEMENT_ID
    styleEl.textContent = DAFEIYU_CSS
    document.head.appendChild(styleEl)
  }

  mountedStyleCount += 1
  let disposed = false

  return () => {
    if (disposed) return
    disposed = true
    mountedStyleCount = Math.max(0, mountedStyleCount - 1)
    if (mountedStyleCount === 0 && typeof document !== 'undefined') {
      const existing = document.getElementById(STYLE_ELEMENT_ID)
      existing?.remove()
    }
  }
}
