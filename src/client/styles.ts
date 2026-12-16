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
  padding-bottom: 140px;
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

@media (prefers-reduced-motion: reduce) {
  .dfy-progress-bar,
  .dfy-dot-running,
  .dfy-handoff-panel,
  .dfy-modal-backdrop {
    animation: none;
  }
}
`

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
