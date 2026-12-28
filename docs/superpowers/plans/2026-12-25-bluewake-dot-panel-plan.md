# Bluewake（大肥鱼）Dot 风格三栏伴侣面板、分级记忆治理与解耦主动调度 — 分阶段实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade `dsh-dafeiyu` (Bluewake / 大肥鱼) in DeepSeek Harness Desktop to a Dot-style 3-column resizable companion panel (`动态 / 记忆 / 自定义`), three-tier smart memory governance with host-verified natural-language override of locked memories and legacy dirty-data remediation, and fully decoupled check-frequency / proactive-contact scheduling with multi-commitment on-demand manual checks.

**Architecture:** Extract cohesive domain modules (`src/host/memory-governance.ts`, `src/host/activity-view.ts`, and `src/client/companion-{panel,activity-tab,memory-tab,custom-tab}.ts`) around the existing `dafeiyu_m3_v1` isolated storage domain and Harness embedded `conversation.content` slot. Host enforces every security, consent, token budget, single-flight, and user-lock invariant; client applies pure scoped CSS progressive enhancement on Harness `data-*` attributes so DOM changes degrade cleanly without errors or scroll regressions.

**Tech Stack:** TypeScript 5.9 (`tsc --noEmit`), esbuild 0.28 (`node scripts/build.mjs`), Zod 4, React 18 (`React.createElement` without JSX), Vitest 4, Node.js (`>=22.19.0`), DeepSeek Harness Desktop (`>=0.3.0-rc.1 <0.4.0`).

**Spec:** [2026-12-25-bluewake-dot-panel-design.md](file:///D:/projects/dshplugin/docs/superpowers/specs/2026-12-25-bluewake-dot-panel-design.md)

---

## Global Constraints

1. **Runtime & Engine Floors:** `engines.dsh` stays `>=0.3.0-rc.1 <0.4.0`; `engines.node` stays `^22.19.0 || >=24.0.0`; zero native C++ addons; zero runtime dependencies beyond `zod`.
2. **Package & Data Identity:** Never rename `dsh-dafeiyu`, plugin IDs, `dafeiyu_v1`, or `dafeiyu_m3_v1`; every new schema field MUST be `.optional()` or `.default(...)` so existing M3 records deserialize cleanly.
3. **Storage Domain Isolation:** M3 proactive tokens (`proactiveTokensByDate`) and Tier 3 distill tokens (`memoryDistillTokensByDate`) MUST write ONLY to `dafeiyu_m3_v1.proactivity_state` and NEVER mutate `dafeiyu_v1.daily_budgets`; global `autonomousDailyTokenCap = 2_000_000` is enforced by read-only summation across both domains.
4. **Third-Party Desktop Pet Hard Boundary:** Completely exclude the separate paid desktop pet plugin — ZERO code, styles, DOM selectors, event hooks, settings toggles, or reserved interfaces for hiding/controlling/linking it; ZERO floating pets or new sprites inside Bluewake; right-panel avatar uses ONLY Bluewake's own `logo-whale.png` (embedded as `data:image/webp;base64,` `<= 64 KiB` in `src/client/icons.ts`). *(Note: if implementing before PR #1 merges `logo-whale.png` to `main`, obtain `logo-whale.png` via `git show docs/bluewake-landing-page:logo-whale.png` and commit it in the implementation branch.)*
5. **Client Safety Invariants:** Zero `@deepseek-ai/*` or `node:*` imports in `src/client/`; zero `dangerouslySetInnerHTML`; zero literal hex/rgb colors in `src/client/styles.ts` (100% `--dsw-alias-*` + `color-mix()`); zero CSS-module hash class selectors (only stable Harness `data-*` attributes scoped inside `[data-dfy-companion-main]`).
6. **Scroll Contract:** Preserve `.dfy-companion-views { flex: 1 0 auto; min-height: auto; }` (locking only on `:has([data-conversation-composer-overlay])`) so `[data-conversation-scroll]` scrolls smoothly at all widths.
7. **Default Copy & Jargon Hygiene:** Default right-panel views (`动态 / 记忆 / 自定义`) and chat chrome MUST NOT display `0 Token`, `本地预筛`, `Stage`, `Tier`, `SHA-256`, `Jaccard`, `五层记忆`, `分段`, `Watcher`, `AgentKB`, or local user paths; place technical counters/codes exclusively inside expandable technical details (`查看技术详情` / `查看来源`二级折叠 / `高级设置`).
8. **4-Way Locale Parity & Sentence Case:** `locale/en.json`, `locale/zh.json`, `FALLBACK_EN`, and `FALLBACK_ZH` MUST have identical key sets and matching values; `locale/en.json` MUST satisfy the existing sentence-case check in `tests/build-manifest.test.ts`.
9. **Quiet Hours Semantics:** Quiet hours ONLY suppresses proactive notifications; low-cost checks MUST continue running on `checkIntervalMinutes` without deferral, recording telemetry and queueing high-urgency findings for post-quiet-hours summary.
10. **Host Trust Boundary:** NEVER trust LLM-supplied confirmation booleans to override `userLocked` memories or `tombstone` records; verify directly against host-captured `latestUserUtterance` on `turnOrigin === 'user'`, asking for clarification on ambiguity.
11. **Honest Runtime Boundary:** Never install hidden OS daemons or claim checks run after Harness exits or the OS sleeps.
12. **HTTP Security:** Every new/modified `/__dafeiyu/companion/*` write route MUST enforce `auth: 'required'`, `assertCsrf(req)` (`x-dafeiyu-csrf: 1`), `assertOwnerLease(service)`, and Zod body validation.

---

## Review Focus

1. **LLM-forged, ambiguous, or negative locked-memory overwrite:** Model calls `dafeiyu_memory_write` targeting a `userLocked: true` memory on a `system` turn, external session ingest, cross-turn residue after Turn 1 ended, or on a `user` turn containing negation (`别改我的称呼`), hypothetical (`如果以后改成…`), third-party quote (`同事让我改成…`), or matching multiple locked records — host MUST reject the overwrite, keep the locked record untouched, and return `{ action: 'needs_clarification', lockedCandidates }` (or `not_user_turn` / `no_explicit_edit_intent`) -> pinned by **Task 4** (`tests/m3-memory-governance.test.ts`), **Task 5** (`tests/m3-memory-engine.test.ts`), & **Task 8** (`tests/m3-companion-tools.test.ts`).
2. **Global vs per-commitment manual check & concurrent heartbeat race + atomic token budget reservation:** Concurrent LLM calls race near `proactiveDailyTokenCap` / `memoryDistill.dailyTokenCap` / global `2_000_000` cap (or fail/abort/omit token usage), OR user rapidly clicks global `立即检查` / single-commitment `立即检查` while another scope or background heartbeat is running — host MUST serialize budget reservation atomically and settle on completion/failure/missing usage, isolate check scopes (`global` vs `commitment:<id>` vs `heartbeat`) without leaking `commitment:A` results as `global`, skipping `commitment:B`, or double-charging Stage 3, and record `recentSignalHashes` so subsequent heartbeats do NOT duplicate-notify -> pinned by **Task 2** (`tests/m3-proactivity-catchup.test.ts`), **Task 7** (`tests/m3-proactivity-decoupled.test.ts`), & **Task 9** (`tests/m3-http-preferences.test.ts`).
3. **Mixed legacy `dafeiyu_m3_v1` migration & post-distill undo conflicts:** (a) Existing DB contains dirty `project:transcript-jsonl` (`Assistant: ...` + Windows path), a `userLocked: true` manual edit, and a `tombstone: true` forgotten record — startup `remediateLegacyDirtyMemories()` MUST clean/archive the dirty record idempotently (`memoryGovernanceVersion: 2`) while leaving locked and tombstone records bit-for-bit untouched; (b) After batch distill `apply`, user manually edits, locks, or forgets one record and then clicks `撤销` — `undoBatch(batchId)` MUST verify per-record version/state, skip conflicted records with structured conflict reasons, NEVER resurrect a forgotten tombstone, and still restore untouched records -> pinned by **Task 4** (`tests/m3-memory-governance.test.ts`), **Task 9** (`tests/m3-http-preferences.test.ts`), & **Task 12** (`tests/m3-companion-panel.test.ts`).
4. **Viewport resize across `820px` breakpoint & narrow-stage drag clamp:** User drags right panel to `460px` on a `1440px` window, then shrinks window to `900px` (panel clamps to `<= 480px` leaving `>= 420px` center stage) and further to `760px` (panel switches to slide-over drawer with transparent backdrop, `Esc` closes drawer before double-`Esc` cancel) -> pinned by **Task 10** (`tests/m3-companion-panel.test.ts`).
5. **Harness DOM attribute churn & active/error/approval visibility under `quiet-chrome`:** When `data-dfy-quiet-chrome="true"` is enabled, completed quiet `turn-process` and `[data-composer-stat]` collapse, while running `[data-chat-running]`, `[data-chat-flow-kind="turn-error"]`, `[data-conversation-composer-overlay]`, `[role="alert"]`, and L2/L3 approval cards remain 100% visible; if all Harness `data-*` attributes disappear, UI renders with zero thrown errors -> pinned by **Task 13** (`tests/m3-companion-client.test.ts`) & **Task 14** (`scripts/verify-desktop-m3.mjs`).

---

## File Structure Map

### New Focused Modules
| File | Responsibility |
| :--- | :--- |
| `src/host/memory-governance.ts` | Tier 1 0-Token cleaner, log-path blacklist, speaker attribution splitter/guard, SHA-256 content hasher, host-side `latestUserUtterance` locked-memory & tombstone verifier, idempotent legacy dirty-data remediator, and Tier 3 bounded batch distiller (`preview` / `apply` / `undo`). |
| `src/host/activity-view.ts` | Deterministic `Commitment` + `Matter` deduplication (`matterId`/`linkedCommitmentIds` + Jaccard `>= 0.65`), `computeNextCheckAt` (never deferred by quiet hours), `timeline_events` FIFO persistence + legacy backfill, and same-day routine quiet-check aggregation. |
| `src/client/companion-panel.ts` | Dot right-panel shell, `logo-whale.png` avatar + dynamic live status resolver (`resolveAvatarStatus`), centered pill tabs (`动态`/`记忆`/`自定义`), drag-resize (`280–480px`, `>= 420px` stage floor, double-click reset), narrow drawer (`<= 820px`), `localStorage` + `uiPrefs` sync. |
| `src/client/companion-activity-tab.ts` | `动态` tab: single-card expandable follow-ups, last/next check & natural-language silent reason, collapsible `<details>` technical details, per-item `reminderPolicy`, pause/resume/check-now/end + 5s undo toast, global check summary, aggregated timeline. |
| `src/client/companion-memory-tab.ts` | `记忆` tab: 4 natural sections (`关于你`/`你的偏好`/`你的项目`/`最近的经历`), lightweight hover/click `查看来源`/`纠正`/`忘记`, 2-level provenance fold, one-time legacy cleanup notice, 2-step `整理历史记忆` preview/apply/undo modal. |
| `src/client/companion-custom-tab.ts` | `自定义` tab: instant-save display name, reply style presets + custom note, decoupled check interval, proactive contact level, daily message cap, quiet hours, source consents, optional external Wiki config, Tier 3 default-off toggle + cap, `高级设置`. |
| `tests/m3-memory-governance.test.ts` | Unit + integration tests for Tier 1 cleaning, attribution guard, host-side locked-memory verification, tombstones, legacy remediation, Tier 3 preview/apply/undo + SHA-256 dedup + budget fallback. |
| `tests/m3-proactivity-decoupled.test.ts` | Unit + integration tests for 3-tier urgency, decoupled check frequency vs `quiet/balanced/active` contact level, Gate 7 `daily_message_cap`, quiet-hours continuous check, `activity-view` dedup & quiet aggregation, and global `runManualCheck` single-flight/debounce/Stage 3. |
| `tests/m3-http-preferences.test.ts` | HTTP route + cold-restart persistence tests for `PATCH /preferences`, `GET /activity-view`, `POST /check-now`, `PATCH /commitments/:id`, `POST /memories/distill` & `:batchId/undo`. |
| `tests/m3-companion-panel.test.ts` | Client tests for 3-column layout, drag-resize clamping, `820px` narrow breakpoint, dynamic avatar status, `动态`/`记忆`/`自定义` interactions, `commitment_receipt` jump, and zero default jargon. |

### Modified Existing Files
| File | Targeted Changes |
| :--- | :--- |
| `src/shared/constants.ts` | Add M3.5 budget, debounce, timeline retention, panel geometry, and contact-level cooldown/cap constants in `M3_DEFAULTS`. |
| `src/shared/m3-schemas.ts` | Backward-compatible Zod extensions to `MemoryRecord`, `CommitmentItem`, `CommitmentTriggerSpec`, `ProactivityState`, `CompanionMeta`, plus `timelineEventSchema` & preference/distill/activity DTO schemas. |
| `src/host/m3-storage.ts` | Register `timeline_events` table in `m3DomainSchemas`. |
| `src/host/budget.ts` | Add `getMemoryDistillBudgetStatus`, `recordMemoryDistillTokens`, and read-only `getGlobalAutonomousTokenUsage` without touching `dafeiyu_v1.daily_budgets`. |
| `src/host/sources/agy.ts`, `codex.ts`, `dsh.ts` | Emit structured `metadata.speakerSegments` and `metadata.workspacePath` separate from log file paths. |
| `src/host/memory-engine.ts` | Wire `memory-governance.ts` into `writeMemory`, `correctMemory`, `forgetMemory`, `ingestActivities`, `computeMetaSignature` (include `replyStyle`), and `remediateLegacyDirtyMemories`. |
| `src/host/prompts.ts` | Inject `replyStyle` preset + `customNote`, clean memory-writing rule, and locked-memory clarification rule into `buildCompanionSystemPrompt`. |
| `src/host/proactivity.ts` | 3-tier urgency, decoupled check interval vs contact level, Gate 7 `daily_message_cap`, post-notify `matterCooldowns`, quiet-hours continuous check, per-item `reminderPolicy`, check telemetry + timeline logging, `runManualCheck`. |
| `src/host/companion-runtime.ts` | Capture `latestUserUtterance` & turn index per interactive user turn; expose enriched `CompanionPublicState`. |
| `src/host/companion-tools.ts` | Stamp live-chat `dafeiyu_memory_write` as `companion_chat`, wire governance parameters + host-side `latestUserUtterance` lock check, emit turn-anchored `commitment_receipt` card on `dafeiyu_manage_commitment`. |
| `src/host/index.ts` | Wire startup legacy remediation, `updateCompanionPreferences` (atomic `quietHours` sync + heartbeat reschedule + prompt cache), `getActivityView`, `runManualCheckNow` (single-flight + 5s debounce), `distillMemories`, Tier 3 LLM adapter, contact-level proactive think prompt. |
| `src/host/http.ts` | Register new & extended `/__dafeiyu/companion/*` routes with CSRF + owner lease + Zod validation. |
| `src/client/api.ts` | Add typed client methods, reactive state slices, `checkingInFlight` lock, `localStorage` `dafeiyu.panel.ui.v1` sync, `commitment_receipt` card type, and `FALLBACK_EN`/`FALLBACK_ZH` updates. |
| `src/client/icons.ts` | Refresh `BRAND_ICON_DATA_URI` from `logo-whale.png` (`data:image/webp;base64,`, crisp `152×152` transparent WebP `<= 64 KiB`) while keeping `WhaleSidebarIcon` & existing props intact. |
| `src/client/companion-main.ts` | Replace 3-drawer header with Dot 3-column horizontal shell, slim 44px `···` menu + panel toggle, resizer, `CompanionPanel`, and `data-dfy-quiet-chrome`. Remove `src/client/companion-drawers.ts` once superseded. |
| `src/client/companion-cards.ts` | Add single-line clickable `commitment_receipt` pill; lighten `followup`/`workspace_confirm` buttons; preserve clear `l2_confirm`/`l3_confirm`/`kb_auth` cards. |
| `src/client/styles.ts` | Add zero-literal-color 3-column, resizer, Dot panel, tabs, timeline, scoped `[data-dfy-companion-main]` bubble/long-markdown rules, `data-dfy-quiet-chrome` safe folding, `prefers-reduced-motion`, preserving `.dfy-companion-views` scroll fix. |
| `locale/zh.json`, `locale/en.json` | Add all new bilingual strings with 4-way parity, English sentence case, and zero forbidden copy. |
| `scripts/verify-desktop-m3.mjs`, `scripts/mock-llm-m3.mjs` | Add M3.5 mock & real desktop E2E scenarios. |

---

## Phase 1: Schema, Storage & Isolated Token Budget Foundations

### Task 1: Extend M3.5 Constants, Zod Schemas & `timeline_events` Table

**Files:**
- Modify: `src/shared/constants.ts:62-84`
- Modify: `src/shared/m3-schemas.ts:48-358`
- Modify: `src/host/m3-storage.ts:1-40`
- Test: `tests/m3-storage-and-guards.test.ts`

**Interfaces:**
- Produces in `src/shared/constants.ts`: `M3_DEFAULTS` additions:
  - `memoryDistillDailyTokenCap = 100_000`
  - `memoryDistillMaxBatchItems = 8`
  - `memoryDistillMaxInputTokens = 4_000`
  - `memoryDistillMaxOutputTokens = 600`
  - `manualCheckDebounceMs = 5_000`
  - `timelineMaxEvents = 200`, `timelineRetentionDays = 30`
  - `panelWidthDefault = 340`, `panelWidthMin = 280`, `panelWidthMax = 480`, `stageMinWidthPx = 420`, `narrowBreakpointPx = 820`
  - `contactLevelCooldownMinutes = { quiet: 360, balanced: 120, active: 45 }`
  - `contactLevelDefaultCaps = { quiet: 2, balanced: 5, active: 12 }`
- Produces in `src/shared/m3-schemas.ts`:
  - `replyStylePresetSchema` (`'warm_concise' | 'direct_calm' | 'lively_companion'`)
  - `proactiveContactLevelSchema` (`'quiet' | 'balanced' | 'active'`)
  - `memoryDistillTierSchema` (`'raw' | 'rule_v1' | 'turn_inline' | 'model_v1'`)
  - `memorySpeakerAttributionSchema` (`'user_explicit' | 'observed_work' | 'assistant_inference'`)
  - `silentReasonSchema` (`'no_new_signals' | 'quiet_hours' | 'cooldown' | 'daily_message_cap' | 'below_contact_threshold' | 'false_alarm_verified' | 'budget_capped' | 'passive_lease'`)
  - `commitmentReminderPolicySchema` (`{ checkIntervalMinutes?: number; contactLevelOverride?: 'inherit' | 'priority'; bypassQuietHours?: boolean }`)
  - `timelineEventKindSchema`, `timelineEventSchema` (`TimelineEvent`)
  - Extended `memoryRecordSchema` (`distillTier`, `speakerAttribution`, `userLocked`, `distilledContentHash`, `tombstoneNormalizedTitle`, `tombstoneContentHashes`), `commitmentTriggerSpecSchema` (`reminderPolicy`), `commitmentItemSchema` (`lastCheckOutcome`, `lastSilentReason`), `proactivityStateSchema` (`memoryDistillTokensByDate`, `proactiveNotificationsByDate`, `distilledContentHashes`, `lastGlobalCheckAt`, `nextGlobalCheckAt`, `lastGlobalCheckOutcome`, `lastGlobalSilentReason`, `thinkCooldownUntil`), `companionMetaSchema` (`replyStyle`, `checkIntervalMinutes`, `proactiveContactLevel`, `dailyProactiveMessageCap`, `quietHoursEnabled`, `quietHours`, `memoryDistill`, `uiPrefs`, `memoryGovernanceVersion`).
- Produces in `src/host/m3-storage.ts`: `m3DomainSchemas.timeline_events` table handle.

- [ ] **Step 1: Write failing schema backward-compatibility & `timeline_events` tests in `tests/m3-storage-and-guards.test.ts`**

Add tests asserting:
1. Legacy minimal `CompanionMeta`, `ProactivityState`, `MemoryRecord`, and `CommitmentItem` payloads (without any M3.5 fields) parse cleanly with exact defaults: `replyStyle.preset === 'warm_concise'`, `checkIntervalMinutes === 60`, `proactiveContactLevel === 'balanced'`, `dailyProactiveMessageCap === 5`, `quietHoursEnabled === true`, `quietHours === { start: '23:00', end: '08:00' }`, `memoryDistill === { enabled: false, dailyTokenCap: 100_000 }`, `uiPrefs === { panelOpen: true, panelWidthPx: 340, showTechDetails: false }`, `memoryGovernanceVersion === 1`, `memoryDistillTokensByDate === {}`, `proactiveNotificationsByDate === {}`.
2. Out-of-bounds values (`checkIntervalMinutes: 4`, `dailyProactiveMessageCap: 31`, `uiPrefs.panelWidthPx: 200`, `memoryDistill.dailyTokenCap: 5_000`) fail Zod validation.
3. `createInMemoryM3Domain().table('timeline_events')` persists and retrieves a `TimelineEvent` with `silentReason: 'quiet_hours'` without touching `dafeiyu_v1`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-storage-and-guards.test.ts`
Expected: FAIL (`timelineEventSchema` / new fields / `timeline_events` table undefined).

- [ ] **Step 3: Implement constants, schema extensions, and `timeline_events` table registration**

Update `src/shared/constants.ts`, `src/shared/m3-schemas.ts` (including `createDefaultCompanionMeta` and `createDefaultProactivityState`), and `src/host/m3-storage.ts` (`m3DomainSchemas`). Keep every new field backward compatible via `.optional()` or `.default(...)`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-storage-and-guards.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/shared/constants.ts src/shared/m3-schemas.ts src/host/m3-storage.ts tests/m3-storage-and-guards.test.ts
git commit -m "feat(m3.5): extend M3 schemas, defaults, and timeline_events table"
```

---

### Task 2: Add Isolated Atomic Token Budget Reservation & Global Read-Only Cap Check

**Files:**
- Modify: `src/host/budget.ts:235-293`
- Test: `tests/m3-proactivity-catchup.test.ts`

**Interfaces:**
- Consumes: `ProactivityState.memoryDistillTokensByDate`, `ProactivityState.proactiveTokensByDate`, `M3Store`, `M3_DEFAULTS.memoryDistillDailyTokenCap`, `M3_DEFAULTS.proactiveDailyTokenCap`, `DEFAULTS.autonomousDailyTokenCap`.
- Produces in `src/host/budget.ts`:
  - `export interface MemoryDistillBudgetStatus { date: string; usedTokens: number; capTokens: number; ratio: number; manualOnly: boolean; paused: boolean }`
  - `export function getMemoryDistillBudgetStatus(state: ProactivityState, date: string, capTokens?: number): MemoryDistillBudgetStatus` (`manualOnly: ratio >= 0.8`, `paused: ratio >= 1`)
  - `export async function recordMemoryDistillTokens(m3Store: M3Store, tokens: number, date: string): Promise<ProactivityState>` (writes ONLY to `dafeiyu_m3_v1.proactivity_state.memoryDistillTokensByDate`)
  - `export function getGlobalAutonomousTokenUsage(opts: { legacyAutonomousTokens: number; proactivityState: ProactivityState; date: string; globalCap?: number }): { usedTokens: number; capTokens: number; paused: boolean }` (read-only summation of legacy + proactive + distill against `2_000_000`).
  - `export interface TokenBudgetReservation { readonly bucket: 'proactive' | 'memory_distill'; readonly date: string; readonly reservedTokens: number; settle(opts?: { actualTokens?: number; fallbackEstimateTokens?: number; failed?: boolean; partialUsageTokens?: number }): Promise<{ chargedTokens: number; releasedTokens: number }>; release(): Promise<void> }`
  - `export class AutonomousTokenBudgetCoordinator` — atomic check-and-reserve mutex serialized per process (strictly writes ONLY to `dafeiyu_m3_v1.proactivity_state`, reads `legacyAutonomousTokens` read-only via callback):
    - `reserve(opts: { bucket: 'proactive' | 'memory_distill'; date: string; estimatedMaxTokens: number; bucketCap: number; globalCap?: number; requireBelowSoftCap?: boolean; urgency?: 'low' | 'normal' | 'high' }): Promise<{ ok: true; reservation: TokenBudgetReservation } | { ok: false; reason: 'bucket_paused' | 'bucket_soft_cap' | 'global_cap_paused' }>`
    - Holds `inFlightReserved` per `(bucket, date)` inside the atomic mutex so two concurrent calls racing right below a cap can NEVER both pass!
    - On `settle(...)`: idempotent (calling twice is a no-op); releases `reservedTokens` from `inFlightReserved` and persists actual usage to `proactiveTokensByDate` or `memoryDistillTokensByDate`; when provider omits usage (`actualTokens === undefined` or `0` on non-failed call), charges deterministic `fallbackEstimateTokens` (clamped `>= 1`, defaulting to `reservedTokens`); when `failed === true` or `release()` is called on abort/exception, charges `partialUsageTokens ?? 0` and releases the full in-flight reservation cleanly.

- [ ] **Step 1: Write failing atomic budget reservation, settlement, failure, missing-usage, and isolation tests in `tests/m3-proactivity-catchup.test.ts`**

Add tests asserting:
1. `recordMemoryDistillTokens(m3Store, 80_000, '2026-12-25')` sets `manualOnly === true, paused === false` at 80% of `100_000`, and `paused === true` at `100_000`, while `dafeiyu_v1.daily_budgets` remains completely untouched.
2. `getGlobalAutonomousTokenUsage({ legacyAutonomousTokens: 1_750_000, proactivityState: { proactiveTokensByDate: { '2026-12-25': 200_000 }, memoryDistillTokensByDate: { '2026-12-25': 60_000 } }, date: '2026-12-25' })` returns `usedTokens === 2_010_000, paused === true`.
3. **Concurrent atomic reservation**: with `proactiveDailyTokenCap = 10_000` and `4_000` already used, two parallel `Promise.all([coordinator.reserve({ ..., estimatedMaxTokens: 5_000 }), coordinator.reserve({ ..., estimatedMaxTokens: 5_000 })])` calls admit **exactly one** (`ok: true`) and reject the second (`ok: false, reason: 'bucket_paused'`); same atomic race protection holds against `globalCap = 2_000_000`.
4. **Settlement & failure/abort/missing-usage**:
   - Normal settle with `actualTokens: 1_200` on a `5_000` reservation charges `1_200` and frees `3_800` so a subsequent `5_000` reservation succeeds.
   - Missing usage (`actualTokens: undefined`, `fallbackEstimateTokens: 2_400`, `failed: false`) charges `2_400` deterministically (never silently 0!).
   - Failure/abort (`release()` or `settle({ failed: true })`) releases full `5_000` reservation (or charges only `partialUsageTokens` if provided) and calling `settle`/`release` a second time is idempotent.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-proactivity-catchup.test.ts`
Expected: FAIL (`getMemoryDistillBudgetStatus` / `recordMemoryDistillTokens` / `getGlobalAutonomousTokenUsage` not exported).

- [ ] **Step 3: Implement isolated distill budget & global read-only summation in `src/host/budget.ts`**

Implement the three exported functions cleanly beside `getProactiveBudgetStatus` / `recordProactiveTokens`, strictly writing only to `m3Store`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-proactivity-catchup.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/budget.ts tests/m3-proactivity-catchup.test.ts
git commit -m "feat(m3.5): add isolated Tier 3 distill token budget and global read-only cap check"
```

---

## Phase 2: Three-Tier Memory Governance, Attribution Guard & Legacy Remediation

### Task 3: Emit Structured `speakerSegments` & `workspacePath` from External Sources

**Files:**
- Modify: `src/host/sources/agy.ts:150-233`
- Modify: `src/host/sources/codex.ts:210-327`
- Modify: `src/host/sources/dsh.ts` (inspect lines emitting `ActivityItem`)
- Test: `tests/m2-sources.test.ts`

**Interfaces:**
- Produces in `ActivityItem.metadata` (for `agy`, `codex`, `dsh` sources, preserving all existing fields):
  - `speakerSegments: Array<{ speaker: 'user' | 'assistant' | 'tool'; text: string }>` (capped to last 20 segments, each truncated cleanly)
  - `workspacePath?: string` (actual workspace dir when known — e.g. Codex `cwd`, DSH session workspace; NEVER set to `transcript.jsonl` or `rollout-*.jsonl` log paths!)
  - `isTranscriptLogPath: true` on `agy`/`codex` items where `urlOrPath` points to a transcript/rollout log file.
- Also in `agy.ts` & `codex.ts`: prefer the latest `user` text for `ActivityItem.summary` when available (falling back to assistant text only when no user text exists in the delta), so raw `Assistant:` replies stop dominating summaries.

- [ ] **Step 1: Write failing source-attribution metadata tests in `tests/m2-sources.test.ts`**

Add tests asserting:
1. `createAgySource` emits `metadata.speakerSegments` separating `USER_INPUT` (`speaker: 'user'`) and `PLANNER_RESPONSE` (`speaker: 'assistant'`), sets `metadata.isTranscriptLogPath === true`, does NOT set `workspacePath` to `transcript.jsonl`, and prefers user text over `Assistant:` in `summary`.
2. `createCodexSource` emits `metadata.speakerSegments` distinguishing `user` vs `assistant` vs `task_complete`, sets `metadata.workspacePath === cwd`, and sets `metadata.isTranscriptLogPath === true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m2-sources.test.ts`
Expected: FAIL (`speakerSegments` / `isTranscriptLogPath` missing).

- [ ] **Step 3: Update `src/host/sources/agy.ts`, `src/host/sources/codex.ts`, and `src/host/sources/dsh.ts`**

Populate `speakerSegments`, `workspacePath`, and `isTranscriptLogPath` in `metadata` while keeping all existing `ActivityItem` fields and cursor behavior backward compatible.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m2-sources.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/sources/agy.ts src/host/sources/codex.ts src/host/sources/dsh.ts tests/m2-sources.test.ts
git commit -m "feat(m3.5): emit speakerSegments and workspacePath metadata from session sources"
```

---

### Task 4: Build `src/host/memory-governance.ts` (Tier 1 Cleaner, Host User-Lock Verifier, Legacy Remediator & Tier 3 Distiller)

**Files:**
- Create: `src/host/memory-governance.ts`
- Test: `tests/m3-memory-governance.test.ts`

**Interfaces:**
- Consumes: `MemoryRecord`, `ActivityItem`, `M3Store`, `getMemoryDistillBudgetStatus`, `recordMemoryDistillTokens`, `getGlobalAutonomousTokenUsage`, `compileRedactor`.
- Produces in `src/host/memory-governance.ts`:
  - `export const NON_PROJECT_PATH_PATTERNS: readonly RegExp[]` (matches `transcript\.jsonl$`, `rollout-.*\.jsonl$`, `\.system_generated`, `\.codex[\\/]sessions`, `\.gemini[\\/]antigravity[\\/]brain`, `session\.v4\.jsonl`, generic names `src|logs|tmp|temp`, and files with log extensions)
  - `export function isNonProjectPathOrLabel(raw: string): boolean`
  - `export function computeNormalizedContentHash(text: string): string` (SHA-256 hex of whitespace/case-normalized text)
  - `export function stripRawArtifacts(text: string): string` (strips `User:`/`Assistant:` prefixes, fenced code blocks, Windows/POSIX absolute paths `C:\...`/`/Users/...`, UUIDs, long stack traces)
  - `export function classifyActivityForTier1(item: ActivityItem, ctx: { allowlistRoots: readonly string[]; existingProjects: readonly MemoryRecord[]; redactor: { redactText(s: string): string } }): Tier1MemoryCandidate | null` — resolves real project via strict 4-step precedence (allowlistRoots -> `workspacePath` -> existing project aliases -> `episodic` or `null`), isolates `user_utterance` / `other_ai_reply` / `tool_log`, NEVER produces `layer: 'user'`, keeps cleaned prose in `summary` and redacted excerpt in `content`.
  - `export function verifyNaturalLanguageLockedEdit(opts: { latestUserUtterance?: string; turnOrigin: 'user' | 'system'; lockedCandidates: readonly MemoryRecord[]; targetId?: string; targetLayer?: MemoryLayer; targetCategory?: string }): { allowed: true; target: MemoryRecord } | { allowed: false; reason: 'not_user_turn' | 'no_explicit_edit_intent' | 'ambiguous_locked_target'; lockedCandidates: Array<{ id: string; title: string; summary: string }> }` — **Review Focus #1**: strictly verifies explicit modification/correction intent in host-captured `latestUserUtterance` (e.g., `改叫|改成|换成|更正|别叫|别再.*改|改为|change.*to|call me.*instead|update.*preference`), explicitly rejects negations (`别改|不要改|别把.*改|don't change|do not change`), hypotheticals (`如果|假如|要是|会不会|what if|suppose`), and third-party quotes (`同事让我|别人让我|文档里写|他让我|someone told me|quoted`), AND verifies unambiguous match to a single locked record; NEVER accepts a model-supplied boolean override!
  - `export function verifyNaturalLanguageTombstoneOverride(opts: { latestUserUtterance?: string; turnOrigin: 'user' | 'system'; title: string; summary: string }): boolean`
  - `export async function remediateLegacyDirtyMemories(m3Store: M3Store, opts: { allowlistRoots: readonly string[]; redactor: { redactText(s: string): string }; nowIso: string }): Promise<{ ran: boolean; cleanedCount: number; archivedCount: number; skippedLockedCount: number; skippedTombstoneCount: number }>` — **Review Focus #3**: idempotent via `memoryGovernanceVersion: 2`; cleans/archives `transcript.jsonl` / raw-path / external-AI-polluted legacy records without ever mutating `userLocked: true` or `tombstone: true`.
  - `export interface DistillMemoriesRequest { mode: 'preview' | 'apply'; scope: 'dirty_only' | 'all_active'; useModel: boolean }`
  - `export interface DistillMemoriesResult { mode: 'preview' | 'apply'; batchId?: string; ruleCleanableCount: number; modelCandidateCount: number; skippedHashCount: number; skippedLockedCount: number; skippedTombstoneCount: number; estimatedMaxTokens: number; actualTokensUsed: number; fallbackReason?: string; diffs: Array<{ memoryId: string; beforeTitle: string; beforeSummary: string; afterTitle: string; afterSummary: string; action: 'clean' | 'archive' | 'polish' }> }`
  - `export interface UndoDistillConflict { memoryId: string; title: string; reason: 'user_edited' | 'user_locked' | 'forgotten_tombstone' | 'modified_after_batch' }`
  - `export interface UndoDistillResult { undone: boolean; restoredCount: number; skippedConflicts: UndoDistillConflict[] }`
  - `export class MemoryDistillCoordinator` (accepting `AutonomousTokenBudgetCoordinator`) with:
    - `runDistill(req: DistillMemoriesRequest): Promise<DistillMemoriesResult>` and `undoBatch(batchId: string): Promise<UndoDistillResult>` — `preview` ALWAYS uses 0 tokens and NEVER calls the LLM callback; `apply` reserves tokens atomically via `AutonomousTokenBudgetCoordinator` (`4_600` per batch, settled with actual/fallback usage, released on failure/abort), enforces SHA-256 idempotency, falls back to Tier 1 on error/cap, and stores per-record pre-distill snapshots + post-distill version markers (`expectedUpdatedAt`, `expectedHash`, bounded to last 5 batches). On `undoBatch(batchId)`, verifies every affected record against live state: **SKIPS** any record that was subsequently manually edited (`sourceKind === 'user_edit'`), newly locked (`userLocked === true`), forgotten (`status === 'forgotten'` / `tombstone === true` — NEVER resurrects a tombstone!), or modified after the batch (`updatedAt !== expectedUpdatedAt`), returning structured `skippedConflicts` while restoring non-conflicted records cleanly.
    - `flushAutoDistillQueue(candidates: readonly MemoryRecord[], opts: { date: string; signal?: AbortSignal }): Promise<{ processedCount: number; skippedHashCount: number; tokensUsed: number; pausedReason?: 'disabled' | 'manual_only_soft_cap' | 'budget_paused' }>` — runs ONLY when `memoryDistill.enabled === true`, reserves atomically with `requireBelowSoftCap: true` (pausing auto-distill at the 80% `manualOnly` soft cap while manual `runDistill` still works up to 100%), skips items with Tier 1 confidence `>= 0.7` or matching `distilledContentHash`, and caps each batch to `<= 8` items (`4,000` in / `600` out).

- [ ] **Step 1: Write comprehensive failing tests in `tests/m3-memory-governance.test.ts`**

Cover:
1. `classifyActivityForTier1` rejects `transcript.jsonl` / `rollout-*.jsonl` as project names, resolves real project via `allowlistRoots` / `workspacePath`, strips `Assistant:` & `C:\Users\demo\...` paths from `summary`, preserves redacted excerpt in `content`, and NEVER emits `layer: 'user'` even when `other_ai_reply` recommends user preferences.
2. **Review Focus #1 (`verifyNaturalLanguageLockedEdit` — positive + all 6 negative classes)**:
   - Rejects `turnOrigin: 'system'` (`not_user_turn`).
   - Rejects implicit user chat (`"今天真累啊"`) with no edit intent (`no_explicit_edit_intent`).
   - Rejects **negation** (`"别改我的称呼"` / `"不要把称呼改成小鲸"` / `"don't change my nickname"`).
   - Rejects **hypothetical** (`"如果以后改成小鲸会不会怪怪的？"` / `"what if I changed my name to X?"`).
   - Rejects **third-party quote** (`"同事让我把称呼改成经理，但我不想改"` / `"文档里写着「改叫管理员」"`).
   - Rejects **multiple similar locked records** (`ambiguous_locked_target` returning all matching `lockedCandidates`).
   - Allows explicit unambiguous utterance (`"以后改叫我小鲸，别叫少爷了"`) returning `{ allowed: true, target }`.
3. **Review Focus #3 (`remediateLegacyDirtyMemories` & `undoBatch` conflict protection)**:
   - Seeds `dafeiyu_m3_v1.memories` with `project:transcript-jsonl` (`Assistant: I have inspected C:\Users\demo\...`), a `userLocked: true` record, and a `tombstone: true` record.
   - First run cleans/archives dirty record, sets `memoryGovernanceVersion === 2`, leaves locked & tombstone records identical; second run is a no-op (`ran === false`).
   - After `runDistill({ mode: 'apply' })` cleans 3 records (`A`, `B`, `C`): user manually edits & locks `A`, user forgets `B` (tombstone), leaves `C` untouched -> `undoBatch(batchId)` restores `C` (`restoredCount === 1`), SKIPS `A` (`reason: 'user_locked'` or `'user_edited'`) and `B` (`reason: 'forgotten_tombstone'`), keeping `A`'s manual edit and `B`'s tombstone 100% intact!
4. `MemoryDistillCoordinator` + atomic budget:
   - `mode: 'preview'` with `useModel: true` NEVER invokes `callDistillLlm` (0 tokens) and returns accurate counts + `estimatedMaxTokens` + Tier 1 diffs.
   - `mode: 'apply'` with `useModel: true` reserves atomically via `AutonomousTokenBudgetCoordinator`, settles actual/fallback usage (and releases on LLM throw), records `distilledContentHash`, skips identical content on second run (`0` tokens, `skippedHashCount > 0`), and falls back cleanly to Tier 1 when over budget.
   - `flushAutoDistillQueue` is a 0-Token no-op when `memoryDistill.enabled === false` OR when usage reaches 80% (`manualOnly` soft cap), while manual `runDistill({ mode: 'apply', useModel: true })` remains permitted between 80% and 100% cap.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-memory-governance.test.ts`
Expected: FAIL (`Cannot find module '../src/host/memory-governance.js'`).

- [ ] **Step 3: Implement `src/host/memory-governance.ts`**

Implement all exported functions and `MemoryDistillCoordinator` cleanly with strict Zod parsing of Tier 3 LLM JSON output and strict `userLocked` / `tombstone` immutability.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-memory-governance.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/memory-governance.ts tests/m3-memory-governance.test.ts
git commit -m "feat(m3.5): add three-tier memory governance, host lock verification, and distill coordinator"
```

---

### Task 5: Integrate Governance & `replyStyle` into `MemoryEngine` and `prompts.ts`

**Files:**
- Modify: `src/host/memory-engine.ts:45-620` (and `correctMemory` / `forgetMemory` / `ingestActivities` sections)
- Modify: `src/host/prompts.ts:15-482`
- Test: `tests/m3-memory-engine.test.ts`

**Interfaces:**
- Consumes: `src/host/memory-governance.ts` (`classifyActivityForTier1`, `computeNormalizedContentHash`, `verifyNaturalLanguageLockedEdit`, `verifyNaturalLanguageTombstoneOverride`, `stripRawArtifacts`), `CompanionMeta.replyStyle`.
- Produces in `src/host/memory-engine.ts`:
  - Extended `WriteMemoryInput`: `speakerAttribution?`, `distillTier?`, `userLocked?`, `contradictsMemoryId?`, `latestUserUtterance?`, `turnOrigin?`
  - Extended `WriteMemoryResult`: `action` adds `'skipped_user_locked' | 'needs_clarification' | 'rejected_attribution'` and optional `lockedCandidates?: Array<{ id: string; title: string; summary: string }>`
  - `MemoryEngine.correctMemory(id, patch)` sets `userLocked: true` when `patch.sourceKind === 'user_edit'`, and preserves `userLocked: true` on superseded replacement when overriding via verified natural language (`turnOrigin === 'user'` + `latestUserUtterance`).
  - `MemoryEngine.forgetMemory(id)` records `tombstone: true`, `tombstoneNormalizedTitle`, and `tombstoneContentHashes` so future scans matching canonicalKey, normalized title, OR content hash return `rejected_tombstone`.
  - `MemoryEngine.computeMetaSignature()` includes `replyStyle.preset` and `replyStyle.customNote` so changing reply style invalidates the cached prompt immediately.
- Produces in `src/host/prompts.ts`:
  - `BuildCompanionSystemPromptOptions` adds `replyStyle?: { preset: 'warm_concise' | 'direct_calm' | 'lively_companion'; customNote?: string }`
  - `buildCompanionSystemPrompt` injects distinct, concrete Chinese/English tone guidance for each preset + sanitized `customNote`, clean memory-summary rule (no paths/filenames/JSON/prefixes), and clarification rule for locked memories.

- [ ] **Step 1: Write failing tests in `tests/m3-memory-engine.test.ts`**

Add tests asserting:
1. `ingestActivities` with an `agy` activity whose `urlOrPath` is `.../transcript.jsonl` and `summary` starts with `Assistant:` NEVER creates `project:transcript-jsonl` or any `user` layer record; it produces cleaned `project`/`episodic` prose and stores redacted excerpt in `content`.
2. `writeMemory` with `layer: 'user', speakerAttribution: 'assistant_inference'` returns `{ action: 'rejected_attribution', record: null }`.
3. UI `correctMemory(..., { sourceKind: 'user_edit' })` sets `userLocked: true`; subsequent automatic `writeMemory` with same `canonicalKey` returns `skipped_user_locked` without changing `title`/`summary`; verified natural-language `writeMemory` (`turnOrigin: 'user'`, explicit `latestUserUtterance`) creates a `superseded` chain preserving `userLocked: true` on the new active record; ambiguous `latestUserUtterance` returns `{ action: 'needs_clarification', lockedCandidates }`.
4. `forgetMemory` blocks re-creation by `canonicalKey`, `tombstoneNormalizedTitle`, AND `tombstoneContentHashes`; allows recreation ONLY on `turnOrigin: 'user'` with `allowOverrideTombstone: true` AND verified `latestUserUtterance` mention.
5. Changing `meta.replyStyle` immediately updates `memory.getCachedPromptSnapshot()` with preset tone + `customNote`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-memory-engine.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Update `src/host/prompts.ts` and `src/host/memory-engine.ts`**

Wire `replyStyle` into `buildCompanionSystemPrompt` & `computeMetaSignature()`, replace old `extractProjectFromActivity` with `classifyActivityForTier1`, and enforce attribution, user-lock, contradiction `superseded`, and multi-fingerprint tombstone guards inside `writeMemory` / `correctMemory` / `forgetMemory`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-memory-engine.test.ts tests/m3-memory-governance.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/prompts.ts src/host/memory-engine.ts tests/m3-memory-engine.test.ts
git commit -m "feat(m3.5): enforce memory governance invariants and replyStyle prompts in MemoryEngine"
```

---

## Phase 3: Decoupled Check Frequency, Contact Level, Quiet Hours, Timeline & Global Manual Check

### Task 6: Build `src/host/activity-view.ts` (Deduplicated Follow-Ups, Next Check & Aggregated Timeline)

**Files:**
- Create: `src/host/activity-view.ts`
- Test: `tests/m3-proactivity-decoupled.test.ts` (part 1 — activity view & timeline)

**Interfaces:**
- Consumes: `M3Store`, `CommitmentItem`, `MatterItem`, `TimelineEvent`, `CompanionMeta`, `ProactivityState`, `isInQuietHours`, `M3_DEFAULTS`.
- Produces in `src/host/activity-view.ts`:
  - `export interface FollowUpViewItem { id: string; kind: 'commitment' | 'matter'; linkedMatterId?: string; title: string; status: 'active' | 'paused' | 'waiting_external' | 'blocked' | 'snoozed'; checkIntervalMinutes: number; scopeLabel: string; conditionSummary: string; lastCheckedAt?: string; nextCheckAt?: string; nextCheckInQuietHours: boolean; lastCheckOutcome?: string; lastSilentReason?: SilentReason; reminderPolicy?: CommitmentReminderPolicy; technicalDetails?: { lastDurationMs?: number; thinkCalled?: boolean; tokensUsed?: number; gateCode?: string } }`
  - `export interface TimelineDisplayItem { id: string; kind: TimelineEvent['kind'] | 'quiet_check_aggregate'; title: string; detail?: string; sourceLabel: string; createdAt: string; notifiedUser: boolean; silentReason?: SilentReason; aggregatedCount?: number; aggregatedTimes?: string[] }`
  - `export interface ActivityViewPayload { followUps: FollowUpViewItem[]; standaloneMatters: FollowUpViewItem[]; globalCheck: { enabled: boolean; intervalMinutes: number; lastCheckedAt?: string; nextCheckAt?: string; nextCheckInQuietHours: boolean; lastOutcome?: string; lastSilentReason?: SilentReason; notifiedToday: number; dailyMessageCap: number }; timelineGroups: Array<{ dayKey: 'today' | 'yesterday' | 'earlier'; items: TimelineDisplayItem[] }> }`
  - `export function computeNextCheckAt(opts: { lastCheckedAt?: string; intervalMinutes: number; nowMs: number }): string` — strictly uses `intervalMinutes`; **NEVER defers for quiet hours**!
  - `export async function appendTimelineEvent(m3Store: M3Store, event: Omit<TimelineEvent, 'id'>, nowMs?: number): Promise<TimelineEvent>` — enforces FIFO pruning (`<= 200` events and `<= 30` days).
  - `export async function ensureTimelineBackfilled(m3Store: M3Store): Promise<number>` — idempotent one-time backfill from existing commitments/matters/cards when `timeline_events` is empty.
  - `export function buildActivityView(m3Store: M3Store, opts: { timezone: string; nowMs?: number; language?: 'zh' | 'en' }): ActivityViewPayload` — merges `Commitment` + linked `Matter` (`matterId` / `linkedCommitmentIds` + same `projectId`/`targetWorkspace` with Jaccard `>= 0.65` fallback) into a single item, separates standalone open matters, and aggregates same-day consecutive/multiple routine `check_completed_quiet` (`silentReason === 'no_new_signals'`) into a single collapsed summary item without hiding valuable events.

- [ ] **Step 1: Write failing tests in `tests/m3-proactivity-decoupled.test.ts`**

Test:
1. Linked `Commitment` + `Matter` (via `matterId`, via `linkedCommitmentIds`, AND via unlinked same-workspace Jaccard `>= 0.65`) merge into **1** `FollowUpViewItem` (never duplicated).
2. `computeNextCheckAt` during quiet hours (`23:30`, `quietHours: 23:00–08:00`, `intervalMinutes: 30`) returns `00:00` (30 minutes later, NOT `08:00`!), with `nextCheckInQuietHours: true`.
3. `buildActivityView` aggregates 6 same-day `check_completed_quiet` (`no_new_signals`) events into 1 `quiet_check_aggregate` entry (`aggregatedCount === 6`, `aggregatedTimes.length === 6`), while keeping `proactive_finding`, `proactive_deferred`, and `commitment_created` entries individually visible.
4. `appendTimelineEvent` prunes beyond 200 records / 30 days; `ensureTimelineBackfilled` populates timeline once from legacy commitments/matters.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-proactivity-decoupled.test.ts`
Expected: FAIL (`Cannot find module '../src/host/activity-view.js'`).

- [ ] **Step 3: Implement `src/host/activity-view.ts`**

Implement deduplication, `computeNextCheckAt`, `appendTimelineEvent`, `ensureTimelineBackfilled`, and `buildActivityView` with zero engineering jargon in default titles/source labels.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-proactivity-decoupled.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/activity-view.ts tests/m3-proactivity-decoupled.test.ts
git commit -m "feat(m3.5): add deduplicated activity view, timeline events, and routine check aggregation"
```

---

### Task 7: Refactor `ProactivityEngine` for Decoupled Scheduling, 3-Tier Urgency, Gate 7 Cap, Quiet-Hours Check & Multi-Commitment Manual Check

**Files:**
- Modify: `src/host/proactivity.ts:1-1659`
- Test: `tests/m3-proactivity-decoupled.test.ts` & `tests/m3-proactivity-catchup.test.ts`

**Interfaces:**
- Consumes: `CompanionMeta` (`checkIntervalMinutes`, `proactiveContactLevel`, `dailyProactiveMessageCap`, `quietHoursEnabled`, `quietHours`), `CommitmentTriggerSpec.reminderPolicy`, `appendTimelineEvent`, `computeNextCheckAt`, `getGlobalAutonomousTokenUsage`, `M3_DEFAULTS.contactLevelCooldownMinutes`.
- Produces in `src/host/proactivity.ts`:
  - Signal urgency classification: `low` (routine non-error `global_source` / `file_burst`), `normal` (non-keyword `commitment_source`, stalled `global_source`, post-error `agent_idle`), `high` (`commitment_due`, `commitment_file_tail` error hit, keyword-matched `commitment_source`, `task_event(failed | needs_input)`).
  - Stage 2 contact-level filter (`quiet` passes `high` + error/priority commitment signals; `balanced` passes `normal+`; `active` passes `low+`) AND Stage 3 final notify threshold (`quiet` requires `urgency === 'high'`; `balanced` requires `normal+`; `active` allows `low+`).
  - **Gate 7 (`daily_message_cap`)**: tracks non-user-triggered proactive notifications in `proactivity_state.proactiveNotificationsByDate[date]`; blocks excess notifications (recording `silentReason: 'daily_message_cap'` + timeline event) while NEVER blocking `task_event`, L2/L3 approvals, catchup digest, or `reminderPolicy.contactLevelOverride === 'priority'` when `urgency === 'high'`.
  - **Post-notify `matterCooldowns`**: writes `contactLevelCooldownMinutes[level]` (`6h` / `2h` / `45m`) on every proactive delivery.
  - **Decoupled silent backoff**: `recordSilentThinkCycle` sets `thinkCooldownUntil` for Stage 3 LLM cooldown ONLY — it NEVER mutates `checkIntervalMinutes` or stretches 0-Token check cadence.
  - **Quiet-hours continuous check**: when `quietHoursEnabled && isInQuietHours(...)`, Stage 1/2 check still runs, updates `lastCheckedAt / nextCheckAt / lastCheckOutcome / lastSilentReason: 'quiet_hours'`, logs `check_completed_quiet` or `proactive_deferred`, and defers high-urgency findings (unless `commitment.triggerSpec.reminderPolicy?.bypassQuietHours === true`).
  - `export interface ManualCheckResult { scope: 'global' | 'commitment'; checkedCommitmentIds: string[]; checkedGlobal: boolean; thinkCalled: boolean; tokensUsed: number; findings: Array<{ title: string; summary: string; commitmentId?: string; sourceLabel: string }>; silentReason?: SilentReason; debounced?: boolean; inFlightReused?: boolean }`
  - `ProactivityEngine.runManualCheck(opts?: { commitmentId?: string }): Promise<ManualCheckResult>` — **Review Focus #2 (Scope-Isolated Coordination + Atomic Budget)**:
    - Uses `AutonomousTokenBudgetCoordinator` for atomic reservation/settlement/release on Stage 3 Think calls (both scheduled and manual).
    - When `commitmentId` is omitted (`scope: 'global'`), checks ALL `active` commitments (plus consented global sources if enabled).
    - Bypasses cooldowns and quiet-hours execution limits; allows bounded Stage 3 LLM evaluation on demand when signals warrant it.
    - Strictly enforces `sourceConsent`, `allowlistRoots`, `proactiveDailyTokenCap`, and global `autonomousDailyTokenCap = 2_000_000`.
    - Returns results directly to caller (does NOT double-post a separate unsolicited notice), records `recentSignalHashes` so the next scheduled heartbeat won't repeat-notify the same finding, and logs a `timeline_events` entry.
    - **Scope-isolated single-flight & coordination**:
      1. Identical-scope rapid calls (`global`+`global` or `commitment:A`+`commitment:A`) reuse in-flight run / return `debounced: true` within `5s` (zero double-charge).
      2. Disjoint single-commitment calls (`commitment:A` while `commitment:B` is running) execute independently for their own target — NEVER reuse `B`'s result for `A` and NEVER drop `A`.
      3. `global` arriving while `commitment:A` is running awaits `A` and checks all remaining uncovered targets (`B`, `C`, global sources) without returning `A`-only results as global and without double-charging `A`!
      4. `commitment:A` arriving while `global` is running awaits `global` and returns `A`'s filtered slice (`inFlightReused: true`), avoiding duplicate Stage 3 charge.
      5. Background `heartbeat` serializes against active manual checks so cursors, `recentSignalHashes`, and Stage 3 token reservations never race.

- [ ] **Step 1: Write failing tests in `tests/m3-proactivity-decoupled.test.ts`**

Cover:
1. Decoupled frequency vs contact level: `checkIntervalMinutes: 15` + `proactiveContactLevel: 'quiet'` runs checks every 15m (updates `lastCheckedAt`/`nextCheckAt`), drops `low` signals at 0 Token with `lastSilentReason: 'below_contact_threshold'`, and after 5 consecutive silent Stage 3 cycles does NOT alter `checkIntervalMinutes`.
2. Gate 7 `daily_message_cap`: with `dailyProactiveMessageCap: 2`, 1st & 2nd proactive alerts deliver (`proactiveNotificationsByDate[date] === 2`), 3rd non-priority alert is silenced with `reason: 'daily_message_cap'` and logged to `timeline_events`, while a `task_event` completion and a `priority` high-urgency commitment still deliver.
3. Quiet hours: during `23:30` (`quietHoursEnabled: true`), scheduled check still executes, updates `lastCheckedAt` & `nextCheckAt` (`+checkIntervalMinutes`), records `lastSilentReason: 'quiet_hours'`, and defers high-urgency alert without sending live notification.
4. Post-notify cooldown writes `matterCooldowns` (`6h` for `quiet`, `2h` for `balanced`, `45m` for `active`).
5. **Review Focus #2 (`runManualCheck` scope isolation + atomic budget)**:
   - Calling `runManualCheck()` with no `commitmentId` checks BOTH active commitments (`cmt_1`, `cmt_2`) and skips paused ones (`cmt_paused`).
   - Runs during quiet hours & active cooldown, invokes Stage 3 on demand via atomic budget coordinator (settling actual usage, charging deterministic fallback if usage omitted, releasing on throw), honors unconsented source block & hard cap, writes `recentSignalHashes` so an immediate follow-up heartbeat returns `duplicate_signal` (zero duplicate notification).
   - Identical-scope rapid second call within `5s` reuses single-flight / returns `debounced: true` with `thinkCalled: false`.
   - `commitment:A` + `commitment:B` concurrent calls check BOTH `A` and `B` with separate scoped results (neither reuses the other's result).
   - `global` arriving while `commitment:A` is in-flight checks remaining `commitment:B` + global sources (zero missed targets, zero double-charge on `A`); `commitment:A` arriving while `global` is in-flight awaits `global` and returns `A`'s slice without extra Stage 3 call; concurrent `heartbeat` serializes cleanly behind manual check and observes its dedup hashes.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-proactivity-decoupled.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement refactored `src/host/proactivity.ts`**

Apply all decoupled scheduling, 3-tier urgency, Gate 7, quiet-hours telemetry, timeline logging, and `runManualCheck` logic while keeping existing `tests/m3-proactivity-catchup.test.ts` security & boundary tests green (updating only any old test assertion that explicitly tested heartbeat doubling if applicable — check first before touching existing tests!).

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-proactivity-decoupled.test.ts tests/m3-proactivity-catchup.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/proactivity.ts tests/m3-proactivity-decoupled.test.ts
git commit -m "feat(m3.5): decouple check frequency from proactive contact level and add multi-commitment manual check"
```

---

## Phase 4: Runtime Turn Capture, Tool Contracts, Service Orchestration & HTTP API

### Task 8: Wire Real `latestUserUtterance` Capture & Updated Companion Tool Contracts

**Files:**
- Modify: `src/host/companion-runtime.ts:1-500` (turn tracking & `getPublicState`)
- Modify: `src/host/companion-tools.ts:840-1080`
- Test: `tests/m3-companion-runtime.test.ts` & `tests/m3-companion-tools.test.ts`

**Interfaces:**
- Consumes: `MemoryEngine` (updated `writeMemory` / `correctMemory` returning `needs_clarification` / `skipped_user_locked` / `rejected_attribution`), `CompanionMeta` preferences, `ProactivityState` telemetry, `getProactiveBudgetStatus`, `getMemoryDistillBudgetStatus`.
- Produces in `src/host/companion-runtime.ts`:
  - `CompanionRuntime.getLatestUserUtterance(sessionId: string): string | undefined` (captured from real `user/message` / `turn/start` payload on `source.kind === 'user'`, cleared on turn end or segment clear — NEVER writable by tools/LLM!)
  - `CompanionRuntime.getCurrentTurnNumber(sessionId: string): number | undefined`
  - Extended `CompanionPublicState`: includes `replyStyle`, `checkIntervalMinutes`, `proactiveContactLevel`, `dailyProactiveMessageCap`, `quietHoursEnabled`, `quietHours`, `memoryDistill`, `uiPrefs`, `checkTelemetry` (`lastGlobalCheckAt`, `nextGlobalCheckAt`, `lastGlobalCheckOutcome`, `lastGlobalSilentReason`, `notifiedToday`, `activeChecking`), `budgetStatus` (`proactiveUsed`, `proactiveCap`, `distillUsed`, `distillCap`), and `legacyRemediationSummary` (for one-time Memory tab banner).
- Produces in `src/host/companion-tools.ts`:
  - `dafeiyu_memory_write`:
    - Live chat writes ALWAYS pass `sourceKind: 'companion_chat'` (NEVER `'user_edit'`).
    - Accepts optional `category`, `speakerAttribution`, `contradictsMemoryId`, `sourceExcerpt`, `allowOverrideTombstone` (still host-verified against `latestUserUtterance`).
    - Passes host-captured `latestUserUtterance: host.getLatestUserUtterance?.(caller.sessionId)` and `turnOrigin: caller.turnOrigin` into `host.memory.writeMemory` / `correctMemory`.
    - Returns `{ status: 'needs_clarification', action: 'needs_clarification', lockedCandidates }` when host rejects an ambiguous/implicit locked-memory edit.
  - `dafeiyu_manage_commitment`:
    - On `create` / `update`, emits a `companion_cards` record with `kind: 'commitment_receipt'`, `commitmentId`, `turn: host.getCurrentTurnNumber?.(caller.sessionId)`, `title`, and frequency summary, and appends a `commitment_created` timeline event.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-runtime.test.ts` & `tests/m3-companion-tools.test.ts`**

Cover:
1. `CompanionRuntime` captures `latestUserUtterance` only on user turns, clears it when the user turn ends, and returns the extended `CompanionPublicState` with `replyStyle`, `checkTelemetry`, and `budgetStatus`.
2. **Review Focus #1 (tool trust boundary & negative cases)**:
   - `dafeiyu_memory_write` in live chat writes `sourceKind: 'companion_chat'` (never `'user_edit'`).
   - Calling `dafeiyu_memory_write` to overwrite a `userLocked: true` memory rejects: (a) unrelated chat `"帮我看下报错"`, (b) negation `"别改我的称呼"`, (c) hypothetical `"如果改叫小鲸会怎样？"`, (d) quoted third-party instruction `"同事让我改叫经理"`, (e) **cross-turn residue** (Turn 1 user says `"以后改叫我小鲸"`, Turn 1 ends, Turn 2 user says `"今天天气不错"`, model attempts locked edit -> rejected because Turn 1 utterance was cleared!), and (f) `turnOrigin: 'system'`, returning `needs_clarification` / `not_user_turn` without mutating the locked record.
   - Calling `dafeiyu_memory_write` when `latestUserUtterance` is `"以后改叫我小鲸，别叫少爷了"` supersedes the locked memory and retains `userLocked: true` on the new record.
3. `dafeiyu_manage_commitment(create)` persists a turn-anchored `commitment_receipt` card and a `commitment_created` timeline event.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-companion-runtime.test.ts tests/m3-companion-tools.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement updates in `src/host/companion-runtime.ts` and `src/host/companion-tools.ts`**

Wire host-only `latestUserUtterance` capture, enriched `getPublicState()`, `companion_chat` attribution, and `commitment_receipt` emission.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-companion-runtime.test.ts tests/m3-companion-tools.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/companion-runtime.ts src/host/companion-tools.ts tests/m3-companion-runtime.test.ts tests/m3-companion-tools.test.ts
git commit -m "feat(m3.5): capture host latestUserUtterance, guard locked memory edits, and emit commitment receipts"
```

---

### Task 9: Wire Host Service Orchestration & All New/Extended Companion HTTP Routes

**Files:**
- Modify: `src/host/index.ts:550-720,1230-1360,3470-3600`
- Modify: `src/host/http.ts:1555-2196`
- Test: `tests/m3-http-preferences.test.ts`

**Interfaces:**
- Consumes: `remediateLegacyDirtyMemories`, `MemoryDistillCoordinator`, `buildActivityView`, `ensureTimelineBackfilled`, `ProactivityEngine.runManualCheck`, `CompanionRuntime.getLatestUserUtterance`.
- Produces on `DafeiyuService` (`src/host/index.ts`):
  - Startup owner-acquire step calls `remediateLegacyDirtyMemories()` and `ensureTimelineBackfilled()` idempotently.
  - `updateCompanionPreferences(patch)` — atomically updates `CompanionMeta` (`userDisplayName`, `replyStyle`, `checkIntervalMinutes`, `proactiveContactLevel`, `dailyProactiveMessageCap`, `quietHoursEnabled`, `quietHours`, `memoryDistill`, `uiPrefs`, `sourceConsent`, `globalBgProactiveEnabled`), mirrors `quietHours` to `dafeiyu_v1.settings.quietHours` when changed, reschedules companion heartbeat timer immediately (`rescheduleCompanionHeartbeat()`), updates `nextGlobalCheckAt`, and refreshes `memory.buildCachedPromptSnapshot()`.
  - `getCompanionActivityView()` — returns `ActivityViewPayload`.
  - `runCompanionCheckNow(opts?: { commitmentId?: string })` — calls `proactivity.runManualCheck(opts)` with active-check flag reflected in `CompanionPublicState`.
  - `updateCompanionCommitment(id, patch)` — updates `state` and/or `triggerSpec.reminderPolicy`; when ending (`cancelled`/`fulfilled`) cascades linked `Matter` to `done` (or restores on undo `active`), logging timeline event.
  - `distillCompanionMemories(req)` & `undoCompanionMemoryDistill(batchId)`, plus bounded `flushAutoDistillQueue` invocation after consented activity ingestion when `memoryDistill.enabled === true`.
  - `callProactiveThink` injects contact-level tone instructions (`quiet` / `balanced` / `active`) from spec §6.2 into the triage system prompt; heartbeat tick uses `meta.checkIntervalMinutes` directly (never stretched by silent backoff).
- Produces HTTP routes in `src/host/http.ts`:
  - `PATCH /__dafeiyu/companion/preferences` (CSRF + owner lease + Zod)
  - `GET /__dafeiyu/companion/activity-view` (auth required)
  - `POST /__dafeiyu/companion/check-now` (CSRF + owner lease + Zod `{ commitmentId?: string }`)
  - `PATCH /__dafeiyu/companion/commitments/:id` (extended: `{ state?, reminderPolicy?, cascadeLinkedMatter? }`)
  - `POST /__dafeiyu/companion/memories/distill` (CSRF + owner lease + Zod `{ mode, scope, useModel }`)
  - `POST /__dafeiyu/companion/memories/distill/:batchId/undo` (CSRF + owner lease)
  - Extended `GET /__dafeiyu/companion/memories` (includes `category`, `distillTier`, `userLocked`, `sourceExcerpt`, `legacyRemediationSummary`).

- [ ] **Step 1: Write failing HTTP & cold-restart persistence tests in `tests/m3-http-preferences.test.ts`**

Cover:
1. `PATCH /__dafeiyu/companion/preferences` requires CSRF + owner lease (rejects missing header with 403 and passive lease with 409), atomically persists `userDisplayName`, `replyStyle`, `checkIntervalMinutes: 15`, `proactiveContactLevel: 'quiet'`, `dailyProactiveMessageCap: 2`, `quietHours`, `memoryDistill`, and `uiPrefs`, refreshes prompt snapshot immediately, and survives simulated cold restart (re-opening store on same underlying tables).
2. `GET /__dafeiyu/companion/activity-view` returns deduplicated `followUps`, `globalCheck`, and aggregated `timelineGroups`.
3. **Review Focus #2**: `POST /__dafeiyu/companion/check-now` with `{}` checks all active commitments; immediate identical-scope POST within 5s returns `debounced: true, thinkCalled: false`; concurrent `{ commitmentId: 'cmt_a' }` + `{ commitmentId: 'cmt_b' }` return isolated results for each target without dropping either.
4. `PATCH /__dafeiyu/companion/commitments/:id` updates `reminderPolicy` and cascades end/restore to linked `Matter`.
5. **Review Focus #3**: `POST /__dafeiyu/companion/memories/distill` `preview` (0 tokens) -> `apply` -> user manually edits/forgets one affected record -> `POST .../undo` skips conflicted records (`skippedConflicts` returned with exact reasons, forgotten tombstone NOT resurrected) and restores untouched records.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-http-preferences.test.ts`
Expected: FAIL (404 on new routes).

- [ ] **Step 3: Wire service methods in `src/host/index.ts` and register routes in `src/host/http.ts`**

Also wire `getLatestUserUtterance` & `getCurrentTurnNumber` into `createCompanionToolsRegistrar`, and pass `collectConsentedSources` results into incremental Tier 1 `memory.ingestActivities` cleanly without blocking proactive checks.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-http-preferences.test.ts tests/http-tools.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/host/index.ts src/host/http.ts tests/m3-http-preferences.test.ts
git commit -m "feat(m3.5): wire companion preferences, activity-view, check-now, and memory distill routes"
```

---

## Phase 5: Dot 3-Column Companion Panel, Tabs & Safe Native Chat Styling

### Task 10: Client Store, High-DPI `logo-whale.png` Avatar & 3-Column Resizable Shell (`companion-panel.ts` + `companion-main.ts`)

**Files:**
- Modify: `src/client/api.ts` (companion types, API methods, `checkingInFlight`, `localStorage` `dafeiyu.panel.ui.v1`)
- Modify: `src/client/icons.ts` (embed crisp `152×152` transparent WebP generated from `logo-whale.png`, `<= 64 KiB`)
- Create: `src/client/companion-panel.ts`
- Modify: `src/client/companion-main.ts`
- Test: `tests/m3-companion-panel.test.ts` (part 1 — layout, resizer, narrow drawer, dynamic avatar status)

**Interfaces:**
- Produces in `src/client/api.ts`:
  - `export type CompanionPanelTab = 'activity' | 'memory' | 'custom'`
  - Snapshot fields: `activityView: ActivityViewPayload | null`, `checkingInFlight: boolean`, `panelOpen: boolean`, `panelWidthPx: number`, `activePanelTab: CompanionPanelTab`, `focusedCommitmentId: string | null`.
  - Store methods: `patchCompanionPreferences(patch)`, `refreshCompanionActivityView()`, `triggerCompanionCheckNow(commitmentId?)` (client-side single-flight guard setting `checkingInFlight: true`), `patchCompanionCommitment(id, patch)`, `distillCompanionMemories(req)`, `undoCompanionMemoryDistill(batchId)`, `setPanelOpen(open)`, `setPanelWidth(px)`, `setActivePanelTab(tab, focusCommitmentId?)`.
- Produces in `src/client/companion-panel.ts`:
  - `export function clampPanelWidth(desiredPx: number, containerWidthPx: number): number` — clamps into `[280, 480]` and guarantees `containerWidthPx - width >= 420` when `containerWidthPx > 820`.
  - `export function resolveAvatarStatus(opts: { sessionBusy: boolean; checkingInFlight: boolean; unreadCount: number; inQuietHours: boolean; isPassiveLease: boolean; hasActiveFollowUps: boolean; globalBgEnabled: boolean }): { tone: 'working' | 'unread' | 'watching' | 'quiet' | 'idle' | 'readonly'; labelKey: string; params?: Record<string, string | number> }` — dynamic live status (combining `snap.checkingInFlight || Boolean(snap.companionState?.checkTelemetry?.activeChecking)`) with ZERO static frequency strings!
  - `export function createCompanionPanel(store: DafeiyuClientStore, opts: { isSessionBusy: () => boolean; isNarrow: boolean; onClose: () => void }): React.FC` — renders `WhaleBrandIcon` (`size: 76`), display title, live status line, centered pill tabs (`动态` / `记忆` / `自定义` with `5px` dot on `动态` only when `unreadCount > 0`), and active tab content.
- Updates `src/client/companion-main.ts`:
  - Root `<div className="dfy-companion-main" data-dfy-companion-main="true" data-dfy-quiet-chrome={showTechDetails ? 'false' : 'true'}>` laid out horizontally (`.dfy-companion-stage` + `.dfy-companion-resizer` + `.dfy-companion-panel`).
  - Slim 44px `.dfy-companion-stage-bar` with `···` dropdown menu (`立即检查一次` / `暂停·恢复后台留意` / `显示·隐藏执行过程与用量` / `整理记忆` / `切换兼容视图 (M2)`) and right-panel toggle button.
  - `ResizeObserver` on `.dfy-companion-main` tracking `isNarrow = width <= 820` and clamping width dynamically; Pointer Capture drag on `.dfy-companion-resizer` + double-click reset to `340px`; `Escape` closes menu -> closes narrow drawer -> falls through to 400ms double-`Esc` cancel.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-panel.test.ts`**

Cover:
1. **Review Focus #4 (resize & narrow breakpoint)**:
   - `clampPanelWidth(460, 1440) === 460`, `clampPanelWidth(460, 860) === 440` (guarantees `>= 420px` stage), `clampPanelWidth(180, 1440) === 280`, `clampPanelWidth(600, 1440) === 480`.
   - When container width transitions `1440 -> 760` (`<= 820`), panel renders in drawer mode (`data-panel-mode="drawer"`) with transparent backdrop; pressing `Escape` closes drawer instead of cancelling session.
   - Panel width/open/tab persist to `localStorage['dafeiyu.panel.ui.v1']` and debounce-patch `uiPrefs`.
2. `resolveAvatarStatus` returns exact dynamic states for working, unread (`unreadCount: 2`), quiet hours, watching, idle, and passive readonly, and NEVER returns static frequency strings like `每 30 分钟`.
3. `···` menu `立即检查一次` calls `POST /__dafeiyu/companion/check-now` with `{}` and disables re-click while `checkingInFlight === true`.
4. `WhaleBrandIcon` remains a valid `data:image/webp;base64,` `<= 64 KiB` image matching `logo-whale.png` (zero third-party pet references).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts`
Expected: FAIL (`Cannot find module '../src/client/companion-panel.js'`).

- [ ] **Step 3: Implement `api.ts` extensions, `icons.ts` avatar refresh, `companion-panel.ts`, and `companion-main.ts` 3-column shell**

Ensure `createCompanionConversationSlot` continues passing exact `{ variant: 'embedded', phase: 'active', hero: false }` to `conversation.content` and keeps `markCompanionRead` focus/visibility guard intact.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts tests/build-manifest.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/client/api.ts src/client/icons.ts src/client/companion-panel.ts src/client/companion-main.ts tests/m3-companion-panel.test.ts
git commit -m "feat(m3.5): build Dot 3-column resizable shell, dynamic whale avatar status, and panel store"
```

---

### Task 11: Implement `动态` Tab (`companion-activity-tab.ts`) & Turn-Tail `commitment_receipt` Pill

**Files:**
- Create: `src/client/companion-activity-tab.ts`
- Modify: `src/client/companion-cards.ts:1-250`
- Test: `tests/m3-companion-panel.test.ts`

**Interfaces:**
- Consumes: `store` (`activityView`, `checkingInFlight`, `focusedCommitmentId`, `triggerCompanionCheckNow`, `patchCompanionCommitment`, `setActivePanelTab`).
- Produces in `src/client/companion-activity-tab.ts`:
  - `export function createCompanionActivityTab(store: DafeiyuClientStore): React.FC`
  - Renders deduplicated `followUps` (1 collapsed line by default, zero permanent action buttons; click expands scope, condition, last check + outcome, next check + quiet-hours note, natural-language silent reason, collapsed `<details>` `查看技术详情`, per-item `reminderPolicy` controls, and `暂停/恢复` · `立即检查` · `结束跟进` with 5s Undo toast), standalone open matters (hidden when empty), global background status strip when enabled, and grouped timeline (`今天`/`昨天`/`更早`) with expandable aggregated routine checks.
- Updates `src/client/companion-cards.ts`:
  - Adds `'commitment_receipt'` to `ACTIONABLE_CARD_KINDS`; renders a single-line soft pill (`◷ {title} · {interval} ›`) whose click calls `store.setActivePanelTab('activity', card.commitmentId)` and opens the right panel (0 Token, pure frontend navigation).
  - Keeps `l2_confirm`, `l3_confirm`, and `kb_auth` visually distinct with workspace/level badges and explicit confirm/reject controls.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-panel.test.ts`**

Cover:
1. `动态` tab displays merged follow-up once (zero duplicate matter card), hides action buttons until expanded, displays natural-language `lastSilentReason` and puts Token/gate telemetry exclusively inside collapsed `<details>` (`查看技术详情`), and renders aggregated routine check summary line (`今天已例行查看 6 次，均无异常`).
2. Clicking `结束跟进` calls `PATCH /companion/commitments/:id` (`state: 'cancelled', cascadeLinkedMatter: true`) and shows a 5s `撤销` button that restores `state: 'active'`.
3. Clicking `commitment_receipt` pill in `CompanionTurnTail` opens right panel on `'activity'` tab with `focusedCommitmentId === card.commitmentId` without making any network POST.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts`
Expected: FAIL (`Cannot find module '../src/client/companion-activity-tab.js'`).

- [ ] **Step 3: Implement `src/client/companion-activity-tab.ts` and update `src/client/companion-cards.ts`**

Wire tab into `companion-panel.ts`. Ensure zero forbidden engineering jargon in default visible text.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/client/companion-activity-tab.ts src/client/companion-cards.ts src/client/companion-panel.ts tests/m3-companion-panel.test.ts
git commit -m "feat(m3.5): implement deduplicated Activity tab, aggregated timeline, and commitment receipt pills"
```

---

### Task 12: Implement `记忆` Tab (`companion-memory-tab.ts`), `自定义` Tab (`companion-custom-tab.ts`) & Retire Legacy Drawers

**Files:**
- Create: `src/client/companion-memory-tab.ts`
- Create: `src/client/companion-custom-tab.ts`
- Delete: `src/client/companion-drawers.ts`
- Modify: `src/client/companion-panel.ts`
- Test: `tests/m3-companion-panel.test.ts`

**Interfaces:**
- Produces in `src/client/companion-memory-tab.ts`:
  - `export function createCompanionMemoryTab(store: DafeiyuClientStore): React.FC`
  - Groups active memories into 4 natural sections (`关于你` / `你的偏好` / `你的项目` / `最近的经历`, excluding `matter`/`commitment` layers).
  - Hover/click lightweight actions (`查看来源` / `纠正` / `忘记`); `查看来源` shows human-friendly source label + time +整理方式 (`对话记住`/`自动整理`/`深度整理`/`本人确认`) with a secondary `<details>` fold for redacted `sourceRef`/`content` and technical tier code.
  - One-time dismissible banner when `legacyRemediationSummary` reports cleaned legacy items.
  - 2-step `整理历史记忆` modal: Step 1 calls `distillCompanionMemories({ mode: 'preview', ... })` (displays free rule-clean count + optional model estimated cap inside details); Step 2 confirms `mode: 'apply'` and offers instant `撤销本次整理` (`undoCompanionMemoryDistill(batchId)`), surfacing any `skippedConflicts` (e.g. skipped manually edited/locked/forgotten records) clearly in the result toast.
- Produces in `src/client/companion-custom-tab.ts`:
  - `export function createCompanionCustomTab(store: DafeiyuClientStore): React.FC`
  - Instant-save system-settings rows (optimistic update + error rollback toast, 500ms/blur debounce for text inputs, zero redundant save buttons): `如何称呼你`, `性格与回复风格` (3 presets + `customNote`), `后台检查频率` (`15m`/`30m`/`1h`/自定义), `主动联系程度` (`安静`/`适中`/`积极`), `每日主动消息上限` (`1–30`), `免打扰时段` (toggle + start/end `HH:MM`), `数据来源授权`, `外部知识库`, `智能记忆提炼` (Tier 3 toggle default OFF + daily token cap), and collapsed `高级设置` (`显示执行过程与用量` toggle, technical budget breakdown, `遗留工作区可见性`, `切换兼容视图 (M2)`).

- [ ] **Step 1: Write failing tests in `tests/m3-companion-panel.test.ts`**

Cover:
1. `记忆` tab maps memories into the 4 human-friendly sections, excludes `matter`/`commitment`, never shows `transcript.jsonl` or `0 Token` in default view, saves inline `纠正` via `PATCH /companion/memories/:id`, forgets via `DELETE`, and runs 2-step `preview -> apply -> undo` distill flow.
2. `自定义` tab immediately issues `PATCH /companion/preferences` on preset/interval/contact-level/cap/quiet-hours/Tier-3 toggle changes, rolls back cleanly on API failure, and keeps technical token usage inside collapsed `高级设置`.
3. `src/client/companion-drawers.ts` is no longer imported anywhere.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts`
Expected: FAIL (`Cannot find module '../src/client/companion-memory-tab.js'`).

- [ ] **Step 3: Implement `companion-memory-tab.ts`, `companion-custom-tab.ts`, wire into `companion-panel.ts`, and remove `companion-drawers.ts`**

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run tests/m3-companion-panel.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/client/companion-memory-tab.ts src/client/companion-custom-tab.ts src/client/companion-panel.ts tests/m3-companion-panel.test.ts
git rm src/client/companion-drawers.ts
git commit -m "feat(m3.5): implement Memory and Custom tabs and replace legacy modal drawers"
```

---

### Task 13: Add Safe Native Chat CSS (`styles.ts`), 4-Way Bilingual Locales & Update Client Regression Suite

**Files:**
- Modify: `src/client/styles.ts:1185-1824`
- Modify: `locale/zh.json`, `locale/en.json`, `src/client/api.ts` (`FALLBACK_ZH`, `FALLBACK_EN`)
- Modify: `tests/m3-companion-client.test.ts`

**Interfaces:**
- Produces in `src/client/styles.ts`:
  - Zero literal colors (`#[0-9a-fA-F]` / `rgb(` / `hsl(` prohibited; 100% `--dsw-alias-*` & `color-mix()`).
  - 3-column horizontal `.dfy-companion-main`, `.dfy-companion-stage`, `.dfy-companion-resizer`, `.dfy-companion-panel` (`width: var(--dfy-panel-width, 340px)`), narrow drawer overlay (`[data-panel-mode="drawer"]`).
  - Preserved `.dfy-companion-views` scroll rule (`flex: 1 0 auto; min-height: auto;` + `:has([data-conversation-composer-overlay])`).
  - Scoped `[data-dfy-companion-main]` progressive enhancement:
    - User bubble: `[data-dfy-companion-main] [data-chat-flow-kind="user"] [data-message-bubble]` (`border-radius: 18px`)
    - Short assistant bubble: `[data-dfy-companion-main] [data-chat-group-part="response"]:not(:has(pre, table, ul, ol, h1, h2, h3, blockquote))`
    - Long technical response: untouched full-width native Markdown layout
    - Quiet chrome folding: `[data-dfy-quiet-chrome="true"] [data-composer-stat]` and `[data-dfy-quiet-chrome="true"] [data-chat-flow-kind="turn-process"]:not(:has([data-chat-running], [aria-expanded="true"], [data-chat-flow-kind="turn-error"], [data-chat-flow-kind="turn-max-tokens"], [data-conversation-composer-overlay], [role="alert"]))`
  - Subtle whale breathing keyframe wrapped with `@media (prefers-reduced-motion: reduce) { animation: none; }`.
- Updates `locale/zh.json`, `locale/en.json`, `FALLBACK_ZH`, `FALLBACK_EN` with full 4-way key parity, English sentence case, and zero `FORBIDDEN_COPY` in default UI keys.

- [ ] **Step 1: Write/update failing tests in `tests/m3-companion-client.test.ts`**

Cover:
1. **Review Focus #5 (CSS safety & degradation)**:
   - Assert `src/client/styles.ts` contains ZERO literal colors (`/#[0-9a-fA-F]{3,8}\b/` or `/\brgba?\(/`), ZERO Harness CSS-module hash classes (`/\.[A-Za-z0-9]{6}_/`), ZERO third-party desktop pet selectors/references.
   - Assert `.dfy-companion-views` preserves `flex: 1 0 auto` & `min-height: auto`.
   - Assert `data-dfy-quiet-chrome="true"` selector explicitly excludes `[data-chat-running]`, `[aria-expanded="true"]`, `[data-chat-flow-kind="turn-error"]`, `[data-chat-flow-kind="turn-max-tokens"]`, `[data-conversation-composer-overlay]`, and `[role="alert"]`.
   - Assert mounting `CompanionMainPanel` with a mock `conversation.content` containing NO `data-*` attributes renders cleanly with zero exceptions.
2. Update old drawer assertions in `tests/m3-companion-client.test.ts` (lines 854, 1048–1175) to assert against the new `CompanionPanel` (`动态` / `记忆` / `自定义`), verifying zero `FORBIDDEN_COPY` across all 3 default views and 4-way parity across `locale/en.json`, `locale/zh.json`, `FALLBACK_EN`, `FALLBACK_ZH`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-companion-client.test.ts tests/build-manifest.test.ts`
Expected: FAIL on missing CSS selectors / missing locale keys / updated panel queries.

- [ ] **Step 3: Implement `src/client/styles.ts` and 4-way bilingual locales**

- [ ] **Step 4: Run full typecheck, build, and unit/integration test suite**

Run: `pnpm check`
Expected: `tsc` 0 errors, `esbuild` builds `lib/{index,policy,client}.js`, Vitest passes 100% of test files with 0 failures.

- [ ] **Step 5: Commit**

```bash
git add src/client/styles.ts src/client/api.ts locale/zh.json locale/en.json tests/m3-companion-client.test.ts
git commit -m "feat(m3.5): add safe Dot panel and chat CSS with 4-way bilingual locale parity"
```

---

## Phase 6: Isolated Desktop E2E Regression & Real-Machine Verification

### Task 14: Extend Isolated Desktop Verification Harness (`verify-desktop-m3.mjs` & `mock-llm-m3.mjs`)

**Files:**
- Modify: `scripts/mock-llm-m3.mjs`
- Modify: `scripts/verify-desktop-m3.mjs`
- Test: `tests/m3-desktop-harness.test.ts`

**Interfaces:**
- Extends `scripts/mock-llm-m3.mjs` with deterministic fixtures for:
  - Reply-style echo verification (`warm_concise` vs `direct_calm`),
  - Natural-language locked-memory clarification + explicit override turn,
  - Bounded Stage 3 manual-check response and Tier 3 distill JSON response.
- Extends `scripts/verify-desktop-m3.mjs` (both `--mode mock` and `--mode real`, strictly honoring `assertIsolatedDshHome`) with automated CDP assertions for:
  1. 3-column layout without full-screen backdrop mask, drag-resize persistence across reload/restart, and vertical scroll verification (`scrollTop > 0` on `[data-conversation-scroll]`);
  2. Narrow viewport (`760px`) drawer fallback + `Esc` close;
  3. `动态` deduplicated follow-up card, global `立即检查` covering multiple commitments with anti-double-click lock, and routine quiet-check aggregation;
  4. `记忆` 4-section clean display (zero `transcript.jsonl` / `Assistant:` / `0 Token` in default DOM) + 2-step `整理历史记忆` preview/apply/undo;
  5. `自定义` instant-save preferences (`replyStyle`, `checkIntervalMinutes`, `proactiveContactLevel`, `dailyProactiveMessageCap`, `quietHours`) surviving full Desktop cold restart (`boot1 -> kill -> boot2`);
  6. **Review Focus #5**: active streaming (`[data-chat-running]`), error alert, and L2 approval card visible under default `data-dfy-quiet-chrome="true"`, plus `FORBIDDEN_COPY` sweep across all 3 default right-panel tabs.

- [ ] **Step 1: Write failing harness-contract test in `tests/m3-desktop-harness.test.ts`**

Assert that `mock-llm-m3.mjs` serves deterministic responses for the new M3.5 prompts and that `verify-desktop-m3.mjs` exports/registers the M3.5 scenario checks while still rejecting `~/.dsh` via `assertIsolatedDshHome`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/m3-desktop-harness.test.ts`
Expected: FAIL on missing M3.5 harness fixtures.

- [ ] **Step 3: Update `scripts/mock-llm-m3.mjs` and `scripts/verify-desktop-m3.mjs`**

- [ ] **Step 4: Run full verification (`pnpm check` + isolated mock Desktop E2E)**

Run: `pnpm check && pnpm verify:m3:mock`
Expected: `pnpm check` passes with 0 failures; `pnpm verify:m3:mock` passes all M3 + M3.5 assertions across `boot1` and `boot2` cold restart with 0 console errors.

- [ ] **Step 5: Commit**

```bash
git add scripts/mock-llm-m3.mjs scripts/verify-desktop-m3.mjs tests/m3-desktop-harness.test.ts
git commit -m "test(m3.5): add isolated Desktop E2E checks for Dot panel, memory governance, and decoupled scheduling"
```

---

## Complete Test Matrix

| Layer | Suite / Script | Key Scenarios Verified | Gate |
| :--- | :--- | :--- | :--- |
| **Schema & Storage** | `tests/m3-storage-and-guards.test.ts` | Legacy M3 backward-compatible defaults; Zod range bounds; `timeline_events` table isolation; `dafeiyu_v1` zero mutation | Automated (`pnpm test`) |
| **Token Budget Isolation & Concurrency** | `tests/m3-proactivity-catchup.test.ts` | `memoryDistillTokensByDate` 80% soft / 100% hard cap; `dafeiyu_v1.daily_budgets` untouched; read-only `2_000_000` global cap; atomic `AutonomousTokenBudgetCoordinator` concurrent reservation race, actual settlement, missing-usage fallback charge, and failure/abort release (**RF #2**) | Automated (`pnpm test`) |
| **Source Attribution** | `tests/m2-sources.test.ts` | `agy`/`codex`/`dsh` `speakerSegments` separation; `workspacePath` vs `isTranscriptLogPath`; user-first summary | Automated (`pnpm test`) |
| **3-Tier Memory Governance** | `tests/m3-memory-governance.test.ts` | Log-path blacklist (`transcript.jsonl`/`rollout-*.jsonl`); external AI `user`-layer block; host-side `latestUserUtterance` locked-memory edit + all 6 negative classes (negation, hypothetical, third-party quote, multiple similar records, cross-turn residue, non-user origin) (**RF #1**); multi-fingerprint tombstones; idempotent `memoryGovernanceVersion: 2` legacy cleanup + `undoBatch` version/conflict check never overwriting manual edits or resurrecting tombstones (**RF #3**); Tier 3 `preview` (0 Token) / `apply` (SHA-256 dedup & atomic budget fallback) / `undo` | Automated (`pnpm test`) |
| **Memory Engine & Prompt** | `tests/m3-memory-engine.test.ts` | End-to-end `ingestActivities` hygiene; `superseded` chain retaining `userLocked`; `replyStyle` instant prompt cache invalidation | Automated (`pnpm test`) |
| **Decoupled Proactivity & Activity View** | `tests/m3-proactivity-decoupled.test.ts` | 3-tier urgency; `checkIntervalMinutes` independent of silent backoff; `quiet`/`balanced`/`active` Stage 2+3 gating; Gate 7 `daily_message_cap`; post-notify `6h/2h/45m` cooldowns; continuous checks during quiet hours; `Commitment`+`Matter` dedup; quiet-check aggregation; scope-isolated `runManualCheck` (`global` vs `commitment:A` vs `commitment:B` vs `heartbeat`) + Stage 3 + anti-double-click + dedup hash (**RF #2**) | Automated (`pnpm test`) |
| **Runtime & Tool Security** | `tests/m3-companion-runtime.test.ts`, `tests/m3-companion-tools.test.ts` | Host-only `latestUserUtterance` capture & turn-end clear; live chat `sourceKind: 'companion_chat'`; LLM cannot forge locked override (**RF #1**); `commitment_receipt` turn-anchored card | Automated (`pnpm test`) |
| **HTTP API & Cold Restart** | `tests/m3-http-preferences.test.ts`, `tests/http-tools.test.ts` | CSRF + owner lease + Zod on all new/extended routes; `PATCH /preferences` atomic sync + restart retention; `POST /check-now` debounce; `PATCH /commitments/:id` cascade + undo; `distill` preview/apply/undo | Automated (`pnpm test`) |
| **Client Panel & CSS Degradation** | `tests/m3-companion-panel.test.ts`, `tests/m3-companion-client.test.ts`, `tests/build-manifest.test.ts` | 3-column drag-resize clamp + `820px` drawer (**RF #4**); dynamic avatar status; `动态`/`记忆`/`自定义` UX; `commitment_receipt` 0-Token jump; zero literal colors; `.dfy-companion-views` scroll contract; `quiet-chrome` excludes running/error/overlay/alert + missing `data-*` safe fallback (**RF #5**); 4-way locale parity & sentence case; `logo-whale.png` WebP `<= 64 KiB`; zero third-party pet references | Automated (`pnpm check`) |
| **Isolated Desktop E2E** | `pnpm verify:m3:mock` (`scripts/verify-desktop-m3.mjs`) | Real Electron DeepSeek Harness Desktop (`boot1 -> cold restart -> boot2`) against deterministic mock LLM in isolated `--work-dir` | Automated (CI / local pre-merge) |
| **Real Desktop Acceptance** | `pnpm verify:m3:real` + Manual Checklist below | Real DeepSeek Harness Desktop `0.3.0-rc.4` with real DeepSeek model in isolated `--work-dir` | Manual + Real E2E Gate |

---

## Real-Machine Desktop Acceptance Criteria (DeepSeek Harness `0.3.0-rc.4`)

Execute against a built `lib/{index,policy,client}.js` in an **isolated `--work-dir`** (never `~/.dsh`) on real DeepSeek Harness Desktop `0.3.0-rc.4` in both Light and Dark themes:

1. **三栏布局、拖拽与滚动回归验证**
   - `1440×900` 浅色/深色模式下打开「大肥鱼」：右栏默认展开（`340px`），**无全屏灰色遮罩**，中栏对话区可一边滚动聊天一边操作右栏。
   - 拖动中间拖拽柄调宽至 `440px`、双击重置回 `340px`、收起再展开：窗口缩放至 `1024px` 时中栏保持 `>= 420px` 无横向滚动条；缩窄至 `760px` 自动切换为侧滑抽屉，按一次 `Esc` 收起抽屉（不中断生成）。
   - 多轮长对话（> 2 屏内容）下，鼠标滚轮与触控板可流畅上下滚动，无卡死回归。
2. **原生能力融合与安全可见性**
   - 短问答呈轻量圆角气泡；含代码块、表格、多级列表的技术回答保持原生全宽排版，代码复制、附件粘贴、`/` 指令与 `@` 引用 100% 可用。
   - 默认折叠已完成执行条与底部 Token 统计条；在触发流式运行、人为制造工具报错、触发 L2 改代码确认卡时，**运行中 / 报错 / 等待审批全部清晰可见**；通过 `··· → 显示执行过程与用量` 可一键展开并还原。
3. **动态去重、时间线聚合与全局手动检查**
   - 用自然语言创建 2 条不同项目的长期跟进（含关联 Matter）：聊天区出现单行 `commitment_receipt` 胶囊（点击直接跳转并展开右栏对应项）；「动态」每项仅出现 **1 次**，无重复卡片。
   - 展开跟进项可见检查范围、提醒条件、上次实际检查、下次预计检查、自然语言未发提醒原因；默认界面中**无 `0 Token`、`本地预筛`、`Stage`、`SHA-256` 等工程术语**，点击「查看技术详情」后可见完整遥测。
   - 点击 `··· → 立即检查一次`：同时检查全部 2 条活跃跟进（跳过已暂停项）；连续快速双击时按钮锁定且后台仅触发 1 次检查；检查发现的问题直接反馈后，下一轮定时心跳不重复发同一条主动提醒。
   - 同一天多次无异常例行检查在时间线自动聚合为单行摘要，有价值的异常发现与委托变更清晰突出。
4. **动态头像状态与严格排除第三方桌宠**
   - 右栏顶部仅渲染 Bluewake 自身高清 `logo-whale.png` 头像；分别验证思考中（`正在查看…`/`排查中…`）、有新动态（`刚发现 N 条新动态`）、空闲留意（`正在安静留意`）、免打扰（`免打扰中 · 仅静默记录`）状态动态切换，且无固定频率文案。
   - 若本机装有第三方付费桌宠插件：运行期间该插件行为完全不受 Bluewake 任何影响，且仓库全局检索零第三方桌宠相关引用。
5. **三级记忆治理与自然语言修改已锁定记忆**
   - 在已授权来源中放入含 `transcript.jsonl`、Windows 绝对路径与 `Assistant:` 建议的隔离测试会话：扫描后「记忆」页 4 个分组均无 `transcript.jsonl`、无绝对路径、未把其他 AI 建议写入「你的偏好」；原始脱敏摘录收在「查看来源」内。
   - 在「记忆」页手工「纠正」称呼（触发锁定）；先发送模糊对话（如「帮我看看刚刚的进度」），确认锁定记忆未被改写；再发送明确自然语言（「以后改叫我小鲸，别叫少爷了」），确认走 `superseded` 链更新为「小鲸」且新记录仍保持锁定；若存在两条相似锁定偏好并发送含糊修改语句，大肥鱼主动追问确认而非直接覆盖。
   - 点击「忘记」某项目记忆后再次扫描同源记录，确认绝不复活。
   - 点击「整理历史记忆」：预览页零 Token 展示可清理数与预计上限 -> 应用清理 -> 点击「撤销」完整还原；默认状态下 Tier 3 独立模型提炼保持关闭。
6. **免打扰不中断检查 + 自定义全链路生效 + 冷重启持久化**
   - 在「自定义」修改称呼、`replyStyle`（冷静直接 + 自定义说明）、检查频率（`15 分钟`）、主动联系程度（`安静`）、每日消息上限（`2`）、免打扰时段（覆盖当前时间）：
     - 下一轮聊天立即体现新称呼与冷静直接语气；
     - 免打扰时段内等待或触发检查周期，确认低成本检查仍按时执行、更新 `lastCheckedAt` / `nextCheckAt` 并标注「免打扰时段内，仅静默记录」，且**不弹出夜间主动通知**；
     - 取消免打扰后发送超过上限的主动测试信号，第 3 条被上限拦截并记入时间线。
   - 完全退出并冷重启 DeepSeek Harness Desktop：重新打开「大肥鱼」，确认右侧面板宽度/展开态、全部自定义偏好、上次/下次检查时间、当日已发计数、去重跟进项、时间线与记忆锁/墓碑 **100% 完整保留**。
