const STYLE_ELEMENT_ID = 'dafeiyu-styles'

/**
 * Dafeiyu UI styles aligned directly with DeepSeek Harness 0.3.0-rc.2's
 * design tokens (`ui-theme` `design-platform.css` & `base.css`) and native
 * primitive specs (`Button`, `Input`, `Pill`, `Tag`, `Switch`, `Modal`,
 * `GoalBar`, `GeneralSection`, `TaskManagerPage`). Zero literal colors.
 */
const DAFEIYU_CSS = `
@keyframes dfy-progress-indeterminate {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}

@keyframes dfy-pulse-dot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}

@keyframes dfy-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.dfy-root,
.dfy-onboarding,
.dfy-segment-dock,
.dfy-tasks-view,
.dfy-view-shell,
.dfy-panel-section,
.dfy-settings,
.dfy-modal-backdrop {
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
  -webkit-font-smoothing: antialiased;
}

.dfy-root *,
.dfy-onboarding *,
.dfy-segment-dock *,
.dfy-tasks-view *,
.dfy-view-shell *,
.dfy-panel-section *,
.dfy-settings *,
.dfy-modal-backdrop * {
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
  background: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-label-on-color);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.dfy-progress {
  position: relative;
  width: 100%;
  height: 2px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--dsw-alias-border-l1);
}

.dfy-progress-bar {
  position: absolute;
  top: 0;
  left: 0;
  width: 32%;
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary);
  animation: dfy-progress-indeterminate 1.2s var(--ds-ease-in-out, ease-in-out) infinite;
}

.dfy-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  border: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
}

.dfy-banner-passive {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
  color: var(--dsw-alias-state-warn-label);
}

.dfy-banner-archived {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary-dimmed);
}

.dfy-banner-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

/* ---- Onboarding page ---- */

.dfy-onboarding {
  width: 100%;
  max-width: 620px;
  margin: 0 auto;
  padding: 40px 24px 56px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.dfy-brand-header {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 4px;
}

.dfy-brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-card-fill);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l2);
}

.dfy-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  letter-spacing: -0.01em;
}

.dfy-subtitle {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}

/* Matches DSH GeneralSection .card */
.dfy-card {
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl, 20px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2));
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dfy-section-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-muted {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.dfy-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dfy-row-between {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.dfy-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.dfy-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-width: 140px;
}

.dfy-label {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

/* Matches DSH Input.module.css */
.dfy-input,
.dfy-textarea,
.dfy-select {
  width: 100%;
  min-width: 0;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-md, 12px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  outline: none;
  transition: border-color var(--ds-transition-duration-fast, 0.1s) ease,
    background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-input,
.dfy-select {
  height: 34px;
}

.dfy-input::placeholder,
.dfy-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.dfy-input:focus,
.dfy-textarea:focus,
.dfy-select:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.dfy-textarea {
  min-height: 76px;
  padding: 8px 10px;
  resize: vertical;
}

/* Matches DSH Button.module.css (outline default, primary, ghost, danger) */
.dfy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 34px;
  padding: 0 14px;
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease,
    opacity var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.dfy-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.dfy-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.dfy-btn-primary {
  box-shadow: none;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.dfy-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.dfy-btn-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

.dfy-btn-danger:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-danger);
}

.dfy-btn-ghost {
  box-shadow: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-weight: 400;
}

.dfy-btn-ghost:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-btn-ghost[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}

.dfy-btn-quiet {
  color: var(--dsw-alias-label-tertiary);
}

.dfy-btn-sm {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 12px;
  line-height: 18px;
}

.dfy-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dfy-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 36px;
  padding: 6px 8px 6px 12px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-card-fill);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l1);
}

.dfy-list-item code {
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 12px;
  color: var(--dsw-alias-label-primary-dimmed);
  word-break: break-all;
}

/* ---- SegmentBar (aligned with DSH GoalBar / composer context stack) ---- */

.dfy-segment-dock {
  width: calc(
    100% -
    var(--dsh-composer-side-clearance, 16px) * 2 -
    var(--dsh-composer-dock-inset, 8px) * 4
  );
  max-width: calc(
    var(--dsh-composer-card-max-width, 768px) -
    4 * var(--dsh-composer-dock-inset, 8px)
  );
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dfy-segment-bar {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 4px 6px 4px 10px;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-panel, inset 0 0 0 0.5px var(--dsw-alias-border-l2));
}

.dfy-segment-bar::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  pointer-events: none;
}

.dfy-segment-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.dfy-segment-right {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.dfy-segment-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-select-inline-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 28px;
  border-radius: var(--dsw-radius-sm, 8px);
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-select-inline-wrap:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-select-inline-wrap:focus-within {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dfy-select-inline {
  appearance: none;
  -webkit-appearance: none;
  height: 28px;
  padding: 0 22px 0 8px;
  border: none;
  border-radius: inherit;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
}

.dfy-select option,
.dfy-select-inline option {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}

.dfy-select-inline-chevron {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  pointer-events: none;
}

.dfy-divider-v {
  width: 1px;
  height: 12px;
  margin: 0 2px;
  background: var(--dsw-alias-border-l2);
  flex: none;
}

.dfy-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

.dfy-dot-running {
  animation: dfy-pulse-dot 1.4s ease-in-out infinite;
}

.dfy-handoff-panel {
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-soft, inset 0 0 0 0.5px var(--dsw-alias-border-l2));
  overflow: hidden;
  animation: dfy-fade-in 0.12s ease-out;
}

/* ---- Status pills (matches DSH Tag.module.css borderless tinted capsules) ---- */

.dfy-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 17px;
  font-weight: 500;
  white-space: nowrap;
}

.dfy-pill-accent {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
}

.dfy-pill-warning {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
  color: var(--dsw-alias-state-warn-label);
}

.dfy-pill-danger {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

.dfy-pill-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  color: var(--dsw-alias-state-success-primary);
}

.dfy-handoff-pre,
.dfy-output-pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  border: none;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-primary-dimmed);
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 280px;
  overflow: auto;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.dfy-output-pre {
  max-height: 55vh;
}

/* ---- Tasks view (airy multi-column card grid + shared M2 view primitives) ---- */

.dfy-view-shell,
.dfy-tasks-view {
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px clamp(20px, 4vw, 40px) 140px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dfy-pill-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.dfy-tasks-actions {
  margin-left: auto;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dfy-tasks-count {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
}

.dfy-filter-pill {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 13px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-filter-pill:hover:not(.dfy-filter-pill--active) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-filter-pill--active {
  background: var(--dsw-alias-button-ghost-active-fill);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dfy-subfilter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 0 2px;
}

.dfy-subfilter-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
}

.dfy-subfilter-divider {
  width: 1px;
  height: 12px;
  background: var(--dsw-alias-border-l2);
  flex: none;
}

.dfy-subfilter {
  border: none;
  padding: 2px 4px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
  transition: color var(--ds-transition-duration-fast, 0.1s) ease,
    background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-subfilter:hover:not(.dfy-subfilter--active) {
  color: var(--dsw-alias-label-primary);
}

.dfy-subfilter--active {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dfy-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Matches DSH Pill.module.css */
.dfy-chip {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: none;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-chip:hover:not(.dfy-chip-active) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-chip-active {
  background: var(--dsw-alias-button-ghost-active-fill);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dfy-task-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  column-gap: 28px;
  row-gap: 32px;
}

.dfy-task-card {
  border: none;
  border-radius: 10px;
  background: transparent;
  box-shadow: none;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-task-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-task-card:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.dfy-task-card-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.dfy-task-card-note {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dfy-task-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  margin-top: auto;
}

.dfy-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 14%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
}

.dfy-tag--accent {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);
  color: var(--dsw-alias-state-business-primary);
}

.dfy-tag--warn,
.dfy-tag--sandbox {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
  color: var(--dsw-alias-state-warn-label);
}

.dfy-tag--danger {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

.dfy-tag--success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary);
}

.dfy-cta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.dfy-cta-text {
  color: var(--dsw-alias-label-primary-dimmed);
  font-size: 12px;
  line-height: 18px;
}

.dfy-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.dfy-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px 14px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-card-fill);
}

.dfy-checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

.dfy-checkbox-row input[type="checkbox"] {
  width: 15px;
  height: 15px;
  accent-color: var(--dsw-alias-state-business-primary);
  cursor: pointer;
}

.dfy-split-pane {
  display: grid;
  grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

.dfy-split-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-split-detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.dfy-list-row-btn {
  width: 100%;
  text-align: left;
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  padding: 10px 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-list-row-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-list-row-btn--active {
  background: var(--dsw-alias-button-ghost-active-fill);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
}

.dfy-code-editor {
  width: 100%;
  min-height: 240px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}

.dfy-code-editor:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.dfy-hero-brand-mark {
  display: block;
  object-fit: contain;
}

.dfy-hero-headline {
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

@media (max-width: 760px) {
  .dfy-split-pane {
    grid-template-columns: 1fr;
  }
}

.dfy-attention-card {
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-card-fill);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l2);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-attention-card strong {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

/* ---- Session panel section ---- */

.dfy-panel-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 0 8px;
}

/* ---- Settings section (matches DSH GeneralSection) ---- */

.dfy-settings {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  max-width: 720px;
  padding: 8px 0 32px;
}

.dfy-settings .dfy-title {
  font-size: 18px;
  line-height: 28px;
}

/* Matches DSH Switch.module.css */
.dfy-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  width: 36px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  cursor: pointer;
  transition: background-color 120ms ease;
}

.dfy-switch[aria-checked="true"] {
  background: var(--dsw-alias-brand-primary);
}

.dfy-switch:disabled {
  opacity: 0.5;
  cursor: default;
}

.dfy-switch:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.dfy-switch-thumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-switch-thumb);
  transition: transform 120ms ease;
}

.dfy-switch[aria-checked="true"] .dfy-switch-thumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(16px);
}

/* Matches DSH Modal.module.css */
.dfy-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: var(--dsw-mask-blur, none);
  animation: dfy-fade-in var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease-in-out);
}

.dfy-modal {
  width: min(720px, 100%);
  max-height: 85vh;
  overflow: auto;
  border: 0;
  border-radius: var(--dsw-radius-panel, 28px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-elevation-panel));
  padding: 22px 24px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* ---- Watchers / Recaps / M2 Settings helpers ---- */

.dfy-progress--meter {
  height: 6px;
}

.dfy-progress-bar--meter {
  position: static;
  animation: none;
  transition: width 160ms ease;
}

.dfy-progress-bar--warn {
  background: var(--dsw-alias-state-warn-primary);
}

.dfy-progress-bar--danger {
  background: var(--dsw-alias-state-error-primary);
}

.dfy-banner-success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent);
  color: var(--dsw-alias-state-success-primary);
}

.dfy-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l2);
}

.dfy-segmented-btn {
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-segmented-btn:hover:not(:disabled):not(.dfy-segmented-btn--active) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-segmented-btn--active {
  background: var(--dsw-alias-button-ghost-active-fill);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dfy-segmented-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dfy-route-matrix {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-route-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-card-fill);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l1);
}

/* ---- Companion shell (M3.5 Dot 3-column layout & embedded conversation) ---- */

@keyframes dfy-whale-breathe {
  0%, 100% { transform: translateY(0) scale(1); }
  50% { transform: translateY(-2.5px) scale(1.015); }
}

.dfy-companion-main,
.dfy-companion-drawer-backdrop,
.dfy-companion-turn-cards,
.dfy-memory-distill-backdrop {
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
  -webkit-font-smoothing: antialiased;
}

.dfy-companion-main *,
.dfy-companion-drawer-backdrop *,
.dfy-companion-turn-cards *,
.dfy-memory-distill-backdrop * {
  box-sizing: border-box;
}

.dfy-companion-main {
  position: relative;
  display: flex;
  flex-direction: row;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
  outline: none;
}

.dfy-companion-stage {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.dfy-companion-stage-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: none;
  height: 44px;
  padding: 0 14px;
  background: var(--dsw-alias-bg-layer-1);
  z-index: 15;
}

.dfy-companion-stage-spacer {
  flex: 1 1 auto;
  min-width: 0;
}

.dfy-companion-stage-actions {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.dfy-companion-more-btn,
.dfy-companion-panel-toggle,
.dfy-companion-panel-close {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.12s) ease,
    color var(--ds-transition-duration-fast, 0.12s) ease;
}

.dfy-companion-more-btn:hover,
.dfy-companion-panel-toggle:hover,
.dfy-companion-panel-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-more-btn:focus-visible,
.dfy-companion-panel-toggle:focus-visible,
.dfy-companion-panel-close:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dfy-companion-toggle-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
  pointer-events: none;
}

.dfy-companion-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  width: 220px;
  padding: 6px;
  border-radius: var(--dsw-radius-lg, 14px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-elevation-panel));
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: dfy-fade-in 0.12s ease-out;
}

.dfy-companion-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 8px 11px;
  border: none;
  border-radius: var(--dsw-radius-sm, 9px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-companion-menu-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-companion-menu-item:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}

.dfy-companion-menu-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dfy-companion-menu-item--subtle {
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-menu-divider {
  height: var(--dsh-hairline-width, 0.5px);
  margin: 4px 6px;
  background: var(--dsw-alias-border-l1);
}

.dfy-companion-resizer {
  position: relative;
  flex: none;
  width: 6px;
  margin: 0 -3px;
  z-index: 20;
  cursor: col-resize;
  touch-action: none;
}

.dfy-companion-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2.5px;
  width: 1px;
  background: var(--dsw-alias-border-l1);
  transition: background-color var(--ds-transition-duration-fast, 0.14s) ease,
    width var(--ds-transition-duration-fast, 0.14s) ease,
    left var(--ds-transition-duration-fast, 0.14s) ease;
}

.dfy-companion-resizer:hover::after,
.dfy-companion-resizer--dragging::after,
.dfy-companion-resizer[data-dragging="true"]::after {
  left: 2px;
  width: 2px;
  background: var(--dsw-alias-state-business-primary);
}

.dfy-companion-drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 35;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 48%, transparent);
  backdrop-filter: blur(2px);
}

.dfy-companion-panel {
  position: relative;
  flex: none;
  width: var(--dfy-panel-width, 340px);
  height: 100%;
  display: flex;
  flex-direction: column;
  border-left: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

[data-panel-mode="drawer"] .dfy-companion-panel {
  position: absolute;
  inset: 0 0 0 auto;
  width: min(340px, 92%);
  z-index: 40;
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-elevation-panel));
  border-left: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

[data-panel-mode="drawer"] .dfy-companion-panel:has(.dfy-memory-distill-backdrop) {
  z-index: 1000;
}

.dfy-companion-panel-head {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  flex: none;
  padding: 20px 20px 14px;
}

.dfy-companion-panel-close {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 30px;
  height: 30px;
  font-size: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-companion-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 76px;
  height: 76px;
  margin-bottom: 6px;
  user-select: none;
}

.dfy-companion-avatar-img {
  display: block;
  width: 76px;
  height: 76px;
  object-fit: contain;
  animation: dfy-whale-breathe 5.5s ease-in-out infinite;
  user-select: none;
}

.dfy-companion-panel-title {
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-panel-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 4px;
  max-width: 100%;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dfy-companion-panel-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--dsw-alias-label-tertiary);
}

.dfy-companion-panel-status[data-status-tone="working"] .dfy-companion-panel-status-dot {
  background: var(--dsw-alias-state-business-primary);
  animation: dfy-pulse-dot 1.4s ease-in-out infinite;
}

.dfy-companion-panel-status[data-status-tone="unread"] .dfy-companion-panel-status-dot {
  background: var(--dsw-alias-state-business-primary);
}

.dfy-companion-panel-status[data-status-tone="watching"] .dfy-companion-panel-status-dot {
  background: var(--dsw-alias-state-success-primary);
}

.dfy-companion-panel-status[data-status-tone="quiet"] .dfy-companion-panel-status-dot {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 35%, var(--dsw-alias-label-tertiary));
}

.dfy-companion-panel-status[data-status-tone="idle"] .dfy-companion-panel-status-dot {
  background: var(--dsw-alias-label-tertiary);
}

.dfy-companion-panel-status[data-status-tone="readonly"] .dfy-companion-panel-status-dot {
  background: var(--dsw-alias-state-warn-primary);
}

.dfy-companion-tabs {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  padding: 0 18px 14px;
}

.dfy-companion-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.12s) ease,
    color var(--ds-transition-duration-fast, 0.12s) ease;
}

.dfy-companion-tab:hover:not(.dfy-companion-tab--active) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-tab:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dfy-companion-tab--active {
  background: var(--dsw-alias-bg-module-platform);
  box-shadow: none;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}

.dfy-companion-tab-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--dsw-alias-state-business-primary);
}

.dfy-companion-panel-body {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 20px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.dfy-companion-panel-empty {
  margin: 4px 0;
  font-size: 12.5px;
  line-height: 19px;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-companion-recovery {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex: none;
  margin: 6px 16px 0;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 19px;
}

.dfy-companion-recovery-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 220px;
}

.dfy-companion-recovery-error {
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-state-error-primary);
}

.dfy-companion-body {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.dfy-companion-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  padding: 32px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}

/* Mounted inside DSH's [data-conversation-scroll], where ChatView disables
   inner scroll and expects vertical growth; match DSH's active viewArea flex contract. */
.dfy-companion-views {
  display: flex;
  flex-direction: column;
  flex: 1 0 auto;
  min-height: auto;
  width: 100%;
}

.dfy-companion-views:has([data-conversation-composer-overlay]) {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
}

.dfy-companion-welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  flex: 1 1 auto;
  min-height: 0;
  max-height: 100%;
  overflow-y: auto;
  gap: 16px;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
  padding: clamp(24px, 6vh, 56px) 24px 28px;
  text-align: center;
}

.dfy-companion-welcome-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 76px;
  height: 76px;
}

.dfy-companion-welcome-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-welcome-body {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-welcome-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 4px;
}

.dfy-companion-consent {
  width: 100%;
  max-width: 480px;
  flex-shrink: 0;
  margin-top: 6px;
  padding: 16px 18px;
  border-radius: var(--dsw-radius-lg, 16px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 12px;
  animation: dfy-fade-in 0.14s ease-out;
}

.dfy-companion-consent-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-consent-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-companion-consent-bg {
  padding-top: 10px;
  border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-companion-consent-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.dfy-companion-history {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-height: 0;
  max-height: min(40vh, 320px);
  overflow-y: auto;
  gap: 10px;
  width: 100%;
  max-width: 768px;
  margin: 0 auto;
  padding: 16px 20px 8px;
}

.dfy-companion-history-toggle {
  align-self: center;
}

.dfy-companion-date-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 6px 0 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}

.dfy-companion-date-divider::before,
.dfy-companion-date-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--dsw-alias-border-l1);
}

.dfy-companion-history-msg {
  padding: 9px 14px;
  border-radius: 18px;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.dfy-companion-history-msg--user {
  align-self: flex-end;
  max-width: 80%;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-history-msg--assistant {
  align-self: flex-start;
  max-width: 88%;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  padding-left: 4px;
  padding-right: 4px;
}

.dfy-companion-history-msg--notice {
  align-self: flex-start;
  max-width: 90%;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-notice-label {
  display: block;
  margin-bottom: 2px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

/* ---- Inline turn cards & commitment receipt pill ---- */

.dfy-companion-turn-cards {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
}

.dfy-companion-receipt-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 6px 12px;
  border: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 18px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.12s) ease;
}

.dfy-companion-receipt-pill:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
}

.dfy-companion-receipt-pill:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.dfy-companion-receipt-icon {
  flex: none;
  font-size: 12px;
}

.dfy-companion-receipt-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dfy-companion-receipt-meta {
  flex: none;
  color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 82%, var(--dsw-alias-label-secondary));
  font-weight: 400;
}

.dfy-companion-receipt-chevron {
  flex: none;
  font-size: 14px;
  line-height: 1;
  opacity: 0.78;
}

.dfy-companion-turn-card {
  width: min(100%, 520px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 14px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
}

.dfy-companion-turn-card--light {
  padding: 4px 2px;
  border-color: transparent;
  background: transparent;
  gap: 6px;
}

.dfy-companion-turn-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
}

.dfy-companion-turn-card-title {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-turn-card-meta {
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11.5px;
  word-break: break-all;
}

.dfy-companion-turn-card-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-turn-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* ---- Activity tab (hairline follow-ups + blue-dot timeline) ---- */

.dfy-activity-tab {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.dfy-activity-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dfy-activity-section-title {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-activity-list {
  display: flex;
  flex-direction: column;
}

.dfy-activity-row {
  border-bottom: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
}

.dfy-activity-row:last-child {
  border-bottom: none;
}

.dfy-activity-row-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 2px;
  border: none;
  border-radius: var(--dsw-radius-sm, 9px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-activity-row-head:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dfy-activity-row-head:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}

.dfy-activity-row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
  font-size: 13px;
}

.dfy-activity-row-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13.5px;
  line-height: 19px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dfy-activity-row-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}

.dfy-activity-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--dsw-alias-label-tertiary);
}

.dfy-activity-status-dot[data-status="active"] {
  background: var(--dsw-alias-state-success-primary);
}

.dfy-activity-status-dot[data-status="paused"] {
  background: var(--dsw-alias-state-warn-primary);
}

.dfy-activity-row-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1;
  padding-left: 2px;
}

.dfy-activity-row-body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 2px 4px 12px 39px;
  font-size: 12.5px;
  line-height: 18px;
}

.dfy-activity-detail-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.dfy-activity-detail-label {
  flex: none;
  min-width: 96px;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.dfy-activity-detail-value {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  word-break: break-word;
}

.dfy-activity-tech-details {
  margin-top: 2px;
  padding: 4px 0;
}

.dfy-activity-tech-summary {
  cursor: pointer;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}

.dfy-activity-tech-summary:hover {
  color: var(--dsw-alias-label-secondary);
}

.dfy-activity-tech-body {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-module-platform);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11.5px;
}

.dfy-activity-policy-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin-top: 2px;
}

.dfy-activity-policy-editor {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-activity-policy-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-activity-policy-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 2px;
}

.dfy-activity-saved-note {
  font-size: 12px;
  color: var(--dsw-alias-state-success-primary);
}

.dfy-activity-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding-top: 2px;
}

.dfy-activity-global-strip {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
}

.dfy-activity-global-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dfy-activity-global-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-activity-global-meta {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.dfy-activity-global-details {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}

.dfy-activity-timeline-groups {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dfy-activity-timeline-group {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-left: 4px;
  padding-left: 16px;
  border-left: 1px solid var(--dsw-alias-border-l1);
}

.dfy-activity-day-heading {
  margin-left: -20px;
  padding: 0 0 2px;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-activity-timeline-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dfy-activity-timeline-item::before {
  content: '';
  position: absolute;
  left: -20px;
  top: 6px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 3px var(--dsw-alias-bg-layer-1);
}

.dfy-activity-timeline-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.dfy-activity-timeline-title {
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}

.dfy-activity-timeline-time {
  flex: none;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.dfy-activity-timeline-detail {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-secondary);
  word-break: break-word;
}

.dfy-activity-timeline-meta {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-activity-timeline-agg {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-activity-timeline-agg::before {
  content: '';
  position: absolute;
  left: -20px;
  top: 8px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-border-l3);
  box-shadow: 0 0 0 3px var(--dsw-alias-bg-layer-1);
}

.dfy-activity-timeline-agg-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 4px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.dfy-activity-timeline-agg-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

.dfy-activity-timeline-agg-times {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 2px 4px 4px;
}

.dfy-activity-undo-toast {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-soft, none);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  line-height: 18px;
}

.dfy-activity-undo-error {
  width: 100%;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}

/* ---- Memory tab (clean editorial 4-group layout & distill modal) ---- */

.dfy-memory-tab {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.dfy-memory-toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 24%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  line-height: 18px;
}

.dfy-memory-toast--warn {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
  color: var(--dsw-alias-state-warn-label);
}

.dfy-memory-toast--error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

.dfy-memory-remediation-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.dfy-memory-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dfy-memory-search {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  border-radius: var(--dsw-radius-sm, 10px);
  border-color: transparent;
  background: var(--dsw-alias-bg-module-platform);
  font-size: 12.5px;
}

.dfy-memory-search:focus {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-bg-layer-1);
}

.dfy-memory-distill-trigger {
  flex: none;
  color: var(--dsw-alias-state-business-primary);
}

.dfy-memory-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-memory-section-title {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-memory-section-empty {
  margin: 2px 0 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-memory-list {
  display: flex;
  flex-direction: column;
}

.dfy-memory-row {
  padding: 10px 0;
  border-bottom: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-memory-row:last-child {
  border-bottom: none;
}

.dfy-memory-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dfy-memory-row-title {
  font-size: 13.5px;
  line-height: 19px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}

.dfy-memory-lock-badge {
  flex: none;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-state-success-primary);
  white-space: nowrap;
}

.dfy-memory-row-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  word-break: break-word;
}

.dfy-memory-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  opacity: 0.5;
  transition: opacity var(--ds-transition-duration-fast, 0.12s) ease;
}

.dfy-memory-row:hover .dfy-memory-row-actions,
.dfy-memory-row:focus-within .dfy-memory-row-actions,
.dfy-memory-row:has(.dfy-memory-source-panel) .dfy-memory-row-actions {
  opacity: 1;
}

.dfy-memory-row-actions .dfy-btn-sm {
  height: 24px;
  padding: 0 7px;
  font-size: 11.5px;
}

@media (hover: none) {
  .dfy-memory-row-actions {
    opacity: 1;
  }
}

.dfy-memory-edit-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-memory-edit-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.dfy-memory-source-panel {
  margin-top: 4px;
  padding: 9px 11px;
  border-radius: var(--dsw-radius-sm, 9px);
  background: var(--dsw-alias-bg-module-platform);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  line-height: 17px;
}

.dfy-memory-source-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.dfy-memory-source-label {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-memory-source-code {
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  word-break: break-all;
}

.dfy-memory-source-excerpt {
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.dfy-memory-source-details {
  margin-top: 2px;
}

.dfy-memory-source-details-summary {
  cursor: pointer;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}

.dfy-memory-source-details-body {
  margin-top: 5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-memory-distill-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: var(--dsw-mask-blur, none);
  animation: dfy-fade-in 0.14s ease-out;
}

.dfy-memory-distill-modal {
  width: min(520px, 100%);
  max-height: 84vh;
  overflow-y: auto;
  padding: 20px 22px;
  border-radius: var(--dsw-radius-xl, 18px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-elevation-panel));
  display: flex;
  flex-direction: column;
  gap: 14px;
  outline: none;
}

.dfy-memory-distill-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dfy-memory-distill-title {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dfy-memory-distill-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dfy-memory-distill-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-memory-distill-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-memory-distill-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
}

.dfy-memory-distill-highlight {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dfy-memory-distill-details {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-memory-distill-details > summary {
  cursor: pointer;
  user-select: none;
}

.dfy-memory-distill-details-body {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-module-platform);
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dfy-memory-distill-diffs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dfy-memory-distill-diff {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
  font-size: 12.5px;
}

.dfy-memory-distill-diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-memory-distill-diff-before {
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
  text-decoration: line-through;
  word-break: break-word;
}

.dfy-memory-distill-diff-after {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  word-break: break-word;
}

.dfy-memory-distill-applied-banner {
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  color: var(--dsw-alias-state-success-primary);
  font-size: 13px;
  font-weight: 500;
}

.dfy-memory-distill-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

/* ---- Custom tab (lightweight macOS-style system settings rows) ---- */

.dfy-custom-tab {
  display: flex;
  flex-direction: column;
}

.dfy-custom-toast {
  margin-bottom: 10px;
}

.dfy-custom-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
  border-bottom: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
}

.dfy-custom-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dfy-custom-label {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dfy-custom-hint {
  font-size: 12px;
  line-height: 17px;
}

.dfy-custom-saved-badge {
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-state-success-primary);
  animation: dfy-fade-in 0.14s ease-out;
}

.dfy-custom-pills {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  align-self: flex-start;
  padding: 3px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
}

.dfy-custom-pill {
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: var(--dsw-radius-sm, 7px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration-fast, 0.1s) ease,
    color var(--ds-transition-duration-fast, 0.1s) ease;
}

.dfy-custom-pill:hover:not(:disabled):not(.dfy-custom-pill--active) {
  color: var(--dsw-alias-label-primary);
}

.dfy-custom-pill:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dfy-custom-pill--active {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: var(--dsw-elevation-soft, inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l2));
}

.dfy-custom-pill:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dfy-custom-inline-field {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dfy-custom-num-input {
  width: 84px;
  height: 30px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.dfy-custom-stepper {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 4px;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
}

.dfy-custom-stepper:focus-within {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-state-business-primary),
    0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);
}

.dfy-custom-stepper .dfy-custom-num-input {
  width: 56px;
  height: 26px;
  border-color: transparent;
  background: transparent;
}

.dfy-custom-time-range {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.dfy-custom-time-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.dfy-custom-time-field .dfy-input {
  width: auto;
  height: 30px;
  padding: 4px 8px;
  font-variant-numeric: tabular-nums;
}

.dfy-custom-consent-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-left: 2px;
}

.dfy-custom-kb-fields {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.dfy-custom-kb-history {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}

.dfy-custom-kb-record {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-module-platform);
  font-size: 12px;
}

.dfy-custom-kb-path {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--ds-font-family-code, ui-monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dfy-custom-advanced {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform);
}

.dfy-custom-advanced-summary {
  cursor: pointer;
  font-size: 12.5px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  user-select: none;
}

.dfy-custom-advanced[open] .dfy-custom-advanced-summary {
  margin-bottom: 10px;
  color: var(--dsw-alias-label-primary);
}

.dfy-custom-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dfy-custom-budget-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1);
}

.dfy-custom-budget-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

.dfy-custom-budget-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}

.dfy-companion-passive-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 20px 8px;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}

.dfy-companion-error-card {
  max-width: 460px;
  margin: 56px auto 0;
  padding: 22px 24px;
  border-radius: var(--dsw-radius-lg, 16px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--dsw-alias-label-primary);
}

.dfy-companion-error-title {
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
}

.dfy-companion-error-body {
  margin: 0;
  font-size: 13.5px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-error-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.dfy-companion-diagnostics {
  margin-top: 4px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform);
  padding: 8px 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-diagnostics--inline {
  margin-top: 6px;
}

.dfy-companion-diagnostics > summary {
  cursor: pointer;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.dfy-companion-diagnostics-pre {
  margin: 8px 0;
  padding: 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer, var(--dsw-alias-bg-base));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 16px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--dsw-alias-label-primary);
}

/* ---- Scoped native chat progressive enhancement (M3.5 safe selectors) ---- */

[data-dfy-companion-main] [data-chat-flow-kind="user"] [data-message-bubble] {
  border-radius: 18px;
  max-width: 100%;
}

[data-dfy-companion-main] [data-chat-group-part="response"]:not(:has(pre, table, ul, ol, h1, h2, h3, blockquote, p + p + p)) {
  background: var(--dsw-alias-bg-module-platform);
  border-radius: 18px;
  padding: 11px 16px;
  width: fit-content;
  max-width: 82%;
}

[data-dfy-quiet-chrome="true"] [data-composer-stat] {
  display: none;
}

[data-dfy-quiet-chrome="true"] [data-chat-flow-kind="turn-process"]:not(:has([data-chat-running], [aria-expanded="true"], [data-chat-flow-kind="turn-error"], [data-chat-flow-kind="turn-max-tokens"], [data-conversation-composer-overlay], [role="alert"])):not([data-chat-running], [aria-expanded="true"], [role="alert"], [data-chat-flow-kind="turn-error"], [data-chat-flow-kind="turn-max-tokens"], [data-conversation-composer-overlay]) {
  display: none;
}

/* Suppress raw technical turn-trigger headers and reminder wrappers inside companion view */
[data-dfy-companion-main] [data-source-form="reminder"],
[data-dfy-companion-main] [data-form="reminder"],
[data-dfy-companion-main] .dfy-reminder-hidden {
  display: none !important;
}

[data-dfy-companion-main] [data-turn-trigger="true"],
[data-dfy-companion-main] [data-source-kind="dafeiyu-proactive"] [data-role="turn-trigger-label"],
[data-dfy-companion-main] [data-source-kind="dafeiyu-task-result"] [data-role="turn-trigger-label"],
[data-dfy-companion-main] [data-turn-trigger-kind="dafeiyu-proactive"] .turn-trigger-label,
[data-dfy-companion-main] [data-turn-trigger-kind="dafeiyu-task-result"] .turn-trigger-label {
  display: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .dfy-progress-bar,
  .dfy-dot-running,
  .dfy-handoff-panel,
  .dfy-modal-backdrop,
  .dfy-companion-menu,
  .dfy-companion-avatar-img,
  .dfy-companion-panel-status-dot,
  .dfy-companion-panel-status[data-status-tone="working"] .dfy-companion-panel-status-dot,
  .dfy-companion-consent,
  .dfy-memory-distill-backdrop,
  .dfy-custom-saved-badge {
    animation: none;
  }
}
`

export const LEGACY_WORKSPACE_STYLE_ID = 'dfy-legacy-ws-hide'

function escapeCssAttributeValue(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r\f]/g, ' ')
}

/**
 * Toggle reversible CSS hiding for the legacy M2 workspace sidebar row.
 * Removes the `<style id="dfy-legacy-ws-hide">` element immediately when disabled.
 */
export function syncLegacyWorkspaceHideStyle(opts: {
  enabled: boolean
  workspaceId: string | null
}): void {
  if (typeof document === 'undefined' || !document.head) {
    return
  }

  const existing = document.getElementById(LEGACY_WORKSPACE_STYLE_ID)
  if (!opts.enabled || !opts.workspaceId) {
    existing?.remove()
    return
  }

  const escaped = escapeCssAttributeValue(opts.workspaceId)
  const css = `[data-row-key="workspace:${escaped}"] { display: none !important; }`
  if (existing) {
    if (existing.textContent !== css) {
      existing.textContent = css
    }
    return
  }

  const styleEl = document.createElement('style')
  styleEl.id = LEGACY_WORKSPACE_STYLE_ID
  styleEl.textContent = css
  document.head.appendChild(styleEl)
}

let mountedStyleCount = 0

/**
 * Idempotently inject Dafeiyu `.dfy-*` theme styles into `document.head`
 * with ref-counted cleanup for plugin unload. Refreshes content if an older
 * style element is present (e.g. after hot-sync). No-ops safely without DOM.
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
  } else if (styleEl.textContent !== DAFEIYU_CSS) {
    styleEl.textContent = DAFEIYU_CSS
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
