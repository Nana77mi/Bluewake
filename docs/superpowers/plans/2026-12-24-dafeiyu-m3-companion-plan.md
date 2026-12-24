# Dafeiyu M3 Cross-Tool Personal Companion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evolve `dsh-dafeiyu` from the M2 task-management plugin into a standalone, continuous, cross-tool personal AI companion inside DeepSeek Harness (`0.3.x`), preserving all native Harness conversation capabilities while adding L0–L4 tiered security guards, independent 5-layer long-term memory, optional `candidates/`-only Markdown Wiki / AgentKB bridge, natural-language delegation, independent 5-stage proactivity with checkpoint catch-up, non-destructive M2 migration/rollback, and repeatable Mock + real DeepSeek Desktop E2E verification.

**Architecture:** The companion owns a dedicated `SLOTS.main` panel (`key: 'dafeiyu'`) that embeds DeepSeek Harness's native `conversation.content` factory with `variant: 'embedded', phase: 'active', hero: false` over a hidden `origin: 'side'` zero-preset session (`setup(agentCtx)`), keeping all native input/markdown/approval/streaming capabilities intact. All M3 state lives in an isolated `dafeiyu_m3_v1` storage domain alongside untouched `dafeiyu_v1` (enabling zero-loss M2 rollback), with a single-flight cold-restart eager resume, a 5-layer internal memory engine (`user`/`project`/`matter`/`commitment`/`episodic`), a strict `Sentinel` L0–L4 + root-tool guard layer, a 5-stage budget-capped `ProactivityEngine`, and checkpointed offline/sleep catch-up.

**Tech Stack:** TypeScript 5.9, Node.js >=22.19 (zero native C++ deps), React 18 (`React.createElement`, zero JSX build deps), Zod v4, `@deepseek-ai/cordis` 4.2, esbuild 0.28, Vitest 4.1, DeepSeek Harness Desktop `0.3.0-rc.4` (isolated CDP test harness).

**Spec:** `docs/superpowers/specs/2026-12-21-dafeiyu-m3-companion-design.md`

## Global Constraints

- Platform compatibility: `dsh >=0.3.0-rc.1 <0.4.0`, `node ^22.19.0 || >=24.0.0`, zero new native C++ dependencies, zero hardcoded personal paths (`D:\AgentKB`) or usernames (`Nanamic`) in production code/defaults.
- Storage & M2 rollback safety: NEVER mutate or delete `dafeiyu_v1` tables/schemas/workspaces/sessions; store all M3 data in isolated domain `dafeiyu_m3_v1`; never modify the user's live `C:\Users\14332\.dsh` installation without explicit approval.
- Client UI hygiene: zero `dangerouslySetInnerHTML`, zero hardcoded light/dark colors in `src/client/styles.ts` (use DSH theme CSS custom properties with safe fallbacks), zero internal engineering jargon in everyday UI (forbid `分段`, `收到执行请求`, `已自动恢复`, `五层记忆`, `0 Token`, `M2 经典模式`, `Watcher` in daily chat/headers/drawers).
- Native component reuse (M3.1 verified): `SLOTS.main` companion MUST pass `variant: 'embedded', phase: 'active', hero: false` to `conversation.content` to keep sticky `.composerSeat`, fade mask, and native `ApprovalPanel` working cleanly.
- Minimal-card conversational UX: default to natural prose; never duplicate the same content across assistant prose, inline action cards, and suggestion chips; render cards only for explicit consent, L2–L4 approvals, project disambiguation, or actionable follow-up.
- Strict data-source consent: unconsented sources (`dsh`/`codex`/`agy`/`github`) MUST NOT be read, displayed, or persisted into any memory layer.
- Single-delegation vs global-background isolation: establishing a single commitment (e.g., watching one project's logs) MUST NEVER flip `globalBgProactiveEnabled` to `true`; global background observation remains a separate default-OFF opt-in.
- Honest checkpoint catch-up: restart/sleep catch-up MUST persist per-item checkpoints for resume-after-interruption and MUST NEVER claim "没有异常 / all clear" when any item is `pending`, `failed`, or `skipped`.
- Permission priority: L0–L4 tiered guards + Host root-tool guards (`cua_run_code`, `load_workspace_dependencies`, shell, fs) MUST apply even under native `danger-full-access` for non-allowlist paths, L3 git commit/push, L4 external/destructive ops, and all `system` turns.
- Cold-restart invariant: Host MUST serialize `ensureCompanionSession()` with a single-flight mutex and resume `origin: 'side'` via zero-preset `setup(agentCtx)` BEFORE client `sessions.retain()` triggers `ApiSessionAgentController.resumeObserved`; resume failure MUST NOT silently wipe history into a fresh blank session.
- Optional Wiki/AgentKB contract: 100% standalone when unconfigured/unavailable; reads confirmed dirs (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`) only; NEVER treats `sessions/` or `candidates/` as confirmed truth; writes ONLY to `candidates/` after explicit first-time `writeAuthorized: true` with `candidate-unconfirmed` frontmatter and redaction; NEVER promotes or runs `git`.
- Verification gate: every task must keep `pnpm check` (`pnpm typecheck && pnpm build && pnpm test`) 100% green and commit cleanly on `feat/m3-companion`.

## Review Focus

1. **Host root-tool leakage under zero-preset (`cua_run_code`, `load_workspace_dependencies`)**: Even with `composedPreset: null`, DSH exposes root-level tools on `ctx.tools`. An unauthorized companion turn or background `system` turn attempting `cua_run_code` or mutating files must be deterministically denied by `Sentinel` + `tools/pre-execute` / `tools.guard` — pinned in Task 1 tests.
2. **Cold-restart race & resume failure**: Concurrent `ready` + `/__dafeiyu/companion/state` calls on startup must not double-resume or hit `SessionAlreadyOwnedError`, and a corrupt/missing disk session must surface explicit recovery state instead of silently overwriting `activeCompanionSegmentId` — pinned in Task 2 tests.
3. **Unconsented source leakage & single-delegation global-bg auto-enable**: Calling `dafeiyu_scan_sources` or `dafeiyu_memory_write` with an unconsented source must reject/skip; creating a single commitment via `dafeiyu_manage_commitment` must keep `globalBgProactiveEnabled === false` — pinned in Task 4 & Task 6 tests.
4. **Incomplete catch-up claiming "all clear"**: When a restart catch-up run is interrupted mid-way or one probe fails/times out, the persisted checkpoint must resume from the pending item and the generated summary must explicitly report unchecked/failed items rather than claiming no errors occurred — pinned in Task 7 tests.
5. **Cross-segment `<system-reminder>` leakage & semantic recall vs display-only history**: Cold segment history reader must strip DSH `runtime-context` / `time-context` events and extract nested `assistant/message` `data.message.content`; cross-segment continuity must prove semantic memory recall in a fresh segment (not just displaying old DOM bubbles) — pinned in Task 2, Task 4, and Task 10 real-model tests.

---

### Task 1: M3 Shared Schemas, `dafeiyu_m3_v1` Storage Domain & L0–L4 + Root-Tool Permission Guards

**Files:**
- Create: `src/shared/m3-schemas.ts`
- Create: `src/host/m3-storage.ts`
- Create: `tests/m3-storage-and-guards.test.ts`
- Modify: `src/shared/constants.ts`
- Modify: `src/shared/paths.ts`
- Modify: `src/host/sentinel.ts`
- Modify: `src/host/adapter.ts`
- Modify: `src/host/policy.ts`

**Interfaces:**
- Consumes: `src/shared/paths.ts` (`isPathWithinRoot`, `isPathWithinAnyRoot`, `isSensitivePath`), `src/host/storage.ts` (`DomainTableHandle`, `StorageDomainHandle`, `atomicWriteFile`), `src/host/sentinel.ts` (`Sentinel`, `SessionOwnership`, `SentinelEnv`).
- Produces:
  - `src/shared/constants.ts`: `M3_DOMAIN_NAME = 'dafeiyu_m3_v1'`, `M3_DOMAIN_VERSION = 1`, `M3_DEFAULTS`, `SLOTS.conversationChatTurnTail = 'conversation.chat.turnTail'`.
  - `src/shared/m3-schemas.ts`: Zod v4 schemas + types for `PermissionLevel` (`'L0'|'L1'|'L2'|'L3'|'L4'`), `CompanionMode` (`'companion'|'legacy_m2'`), `CompanionSegment`, `MemoryLayer`, `MemoryStatus`, `MemoryProvenance`, `MemoryRecord` (discriminated/typed across 5 layers), `MatterItem`, `CommitmentItem`, `CompanionCard`, `KbSyncRecord`, `CatchupCheckpoint`, `ProactivityState`, `CompanionMeta`, `SourceConsentState`, `KbConfigState`.
  - `src/host/m3-storage.ts`: `m3DomainSchemas`, `m3DomainSpec`, `M3Tables`, `M3StorageHandle`, `createInMemoryM3Domain()`, `M3Store` class (wraps `dafeiyu_m3_v1` domain + atomic helper reads/writes for `companion_meta` and `proactivity_state`).
  - `src/host/sentinel.ts`: `evaluateCompanionToolGuard(ownership, toolName, args, env, opts)` and `evaluateTieredExecution(req: TieredExecutionCheck): TieredGuardDecision` covering L0–L4, Host root tools (`cua_run_code`, `load_workspace_dependencies`, `cua_*`), `.env`/`.env.*` sensitivity, `danger-full-access` non-bypass, out-of-bounds target workspace denial, and `system` turn restrictions.
  - `src/host/policy.ts`: `mountCompanionPolicy(agentCtx, host, sessionId)` helper usable inside zero-preset `setup(agentCtx)` (attaches `tools.guard` + `tools/pre-execute` covering root tools; passes `approval/request` through via `next()` on interactive companion `turnOrigin === 'user'` so native `ApprovalPanel` handles it, while blocking/gating `system` turns and rejected/cancelled approvals).

- [ ] **Step 1: Write failing tests in `tests/m3-storage-and-guards.test.ts`**
  - Test `isSensitivePath` blocks `.env`, `.env.local`, `.env.production` (cross-platform paths) in addition to `.ssh`, `.aws`, `.dsh/.credentials.yaml`.
  - Test `createInMemoryM3Domain()` + `M3Store` validates all 8 `dafeiyu_m3_v1` tables (`companion_segments`, `memories`, `matters`, `commitments`, `companion_cards`, `kb_sync_records`, `proactivity_state`, `companion_meta`) and leaves `dafeiyu_v1` untouched.
  - Test `evaluateCompanionToolGuard` & `evaluateTieredExecution`:
    - Blocks Host root tool `cua_run_code` and `cua_*` when unauthorized (both `user` without explicit CUA grant and `system` turns);
    - Blocks `load_workspace_dependencies` when `targetWorkspace` is outside allowlist or during `system` turn;
    - Under `accessMode: 'danger-full-access'`, STILL blocks non-allowlist write, STILL requires explicit per-action confirmation for L3 (`git commit`, `git push`, `gh pr create`), and STILL hard-denies L4 destructive (`rm -rf`, `git reset --hard`, `git push --force`) and external sends;
    - Enforces `system` turn hard deny on L1/L2/L3/L4 while permitting L0 readonly inside `allowlistRoots`;
    - Enforces out-of-bounds path escape (`../other-project/file.ts`) -> hard deny;
    - Verifies `mountCompanionPolicy`: passes `approval/request` through (`next()`) on companion `turnOrigin === 'user'` so native `ApprovalPanel` answers `allowed-once` / `rejected` / `cancelled`, and rejects unauthorized background `system` approval requests.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-storage-and-guards.test.ts`
  - Expected: FAIL (missing modules / exports).
- [ ] **Step 3: Implement schemas, `M3Store`, `.env` path sensitivity, L0–L4 + root-tool Sentinel guards, and `mountCompanionPolicy`**
  - Update `src/shared/constants.ts`, `src/shared/paths.ts`, `src/shared/m3-schemas.ts`, `src/host/m3-storage.ts`, `src/host/sentinel.ts`, `src/host/adapter.ts`, `src/host/policy.ts`.
  - Keep all existing M1/M2 exports and behavior 100% intact.
- [ ] **Step 4: Run `pnpm check` and verify all existing 263 tests + new M3 guard tests pass**
  - Run: `pnpm check`
  - Expected: PASS (0 TS errors, clean build, all tests passing).
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): add dafeiyu_m3_v1 domain schemas and L0-L4 root-tool permission guards`

---

### Task 2: Zero-Preset Companion Runtime, Single-Flight Cold-Restart Resume, Cold Cross-Segment History Reader & Repeatable Desktop Harness

**Files:**
- Create: `src/host/companion-runtime.ts`
- Create: `tests/m3-companion-runtime.test.ts`
- Create: `scripts/verify-desktop-m3.mjs` (repeatable isolated Desktop verification harness with `--mode mock` and `--mode real`, migrated cleanly from M3.1 spike)
- Modify: `src/host/adapter.ts`
- Modify: `src/host/http.ts`
- Modify: `src/host/index.ts`
- Modify: `package.json` (add `verify:m3:mock` and `verify:m3:real` scripts)

**Interfaces:**
- Consumes: Task 1 (`M3Store`, `CompanionSegment`, `CompanionMeta`, `mountCompanionPolicy`), `DshRuntimeAdapter` (`agents`, `sessions`, `sessionData`, `workspaceRegistry`, `webServer`).
- Produces:
  - `src/host/companion-runtime.ts`: `CompanionRuntime` class:
    - `ensureActiveSession(): Promise<{ segment: CompanionSegment; resumed: boolean; recoveryError?: string }>` — single-flight mutex (`ensureInFlight`); if `activeCompanionSegmentId` exists in `dafeiyu_m3_v1.companion_segments`, resumes it with zero-preset `setup(agentCtx)` (`installModelSelection`, `setApprovalPolicy('ask')`, dynamic companion system prompt, `time-context`, `compaction-basic`, `tool-ask-user`, `mountCompanionPolicy`, companion tools). If resume fails, records `recoveryError` and NEVER silently wipes or overwrites `activeCompanionSegmentId` unless caller explicitly requests `recoverWithNewSegment()`.
    - `rotateCompanionSegment(reason: 'auto_threshold' | 'manual' | 'recovery'): Promise<CompanionSegment>` — creates a new `origin: 'side'` zero-preset session, archives the previous segment in `companion_segments` with its handoff summary, updates `activeCompanionSegmentId`.
    - `readUnifiedHistory(opts: { beforeSegmentSeq?: number; limit?: number }): Promise<{ messages: CompanionHistoryMessage[]; hasMore: boolean; nextBeforeSegmentSeq?: number }>` — reads archived `companion_segments` (and read-only M2 `dafeiyu_v1.segments`) via live session or `sessionData.open(id, { mode: 'read' })` -> `readEvents()`, strictly whitelisting `user/message` with `source.kind === 'user' | 'dafeiyu-proactive' | 'dafeiyu-task-result'` (stripping all `runtime-context` / `time-context` `<system-reminder>` blocks!) and extracting `assistant/message` from `data.message?.content ?? data.content`.
    - `deliverProactiveNotice(opts: { kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'; summary: string; text: string; incrementUnread?: boolean }): Promise<{ sessionId: string; unreadCount: number }>` — uses `agent.followup(createUserMessage({ content, source: { kind, form: 'notice', summary } }))`.
    - `injectSilentReceipt(text: string): Promise<void>` — calls `agent.inject(...)` with zero LLM wakeup for deterministic card-action state receipts.
    - `detectLegacyWorkspace(): Promise<{ workspaceId: string | null; hidden: boolean; archived: boolean }>` — resolves via `workspaceRegistry.resolveByPath($DSH_HOME/dafeiyu/workspace)` only (never by name!).
  - `src/host/http.ts`: M3 companion endpoints under `/__dafeiyu/companion/*` (`GET /state`, `GET /history`, `POST /mark-read`, `POST /consent`, `POST /mode`, `POST /legacy-workspace`, `POST /rotate`, `POST /recover`), with all handlers wrapped so unhandled errors never collapse to empty HTTP 400.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-runtime.test.ts`**
  - Test single-flight cold-restart resume: 5 concurrent calls to `ensureActiveSession()` invoke `agents.resume()` exactly ONCE, preserve `origin: 'side'`, zero preset (`composedPreset === null`), and return `resumed: true`.
  - Test resume failure safety: when `agents.resume()` throws (e.g. corrupt log), `ensureActiveSession()` returns `recoveryError` and does NOT silently create a blank segment or overwrite `activeCompanionSegmentId`; explicit `recoverWithNewSegment()` archives the broken ID and creates a fresh segment.
  - Test `readUnifiedHistory()` strips `runtime-context` and `time-context` `<system-reminder>` messages, extracts nested `assistant/message` `data.message.content`, preserves `dafeiyu-proactive` notices using `source.summary`, and splices `dafeiyu_v1` M2 archived segments cleanly before M3 `companion_segments`.
  - Test `detectLegacyWorkspace()` uses `resolveByPath($DSH_HOME/dafeiyu/workspace)` strictly (never matches an unrelated workspace named `大肥鱼`).
  - Test `deliverProactiveNotice()` calls `agent.followup` with `form: 'notice'` and only increments `unreadCount` when `incrementUnread !== false`.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-companion-runtime.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `CompanionRuntime`, adapter hooks, `/__dafeiyu/companion/*` routes, and initial `scripts/verify-desktop-m3.mjs`**
  - Wire `CompanionRuntime` into `DafeiyuService` in `src/host/index.ts` (keeping `dafeiyu_v1` M2 endpoints functional for `legacy_m2` mode).
  - Ensure `cordis.patch.yml` still keeps M2 presets ONLY for `legacy_m2` compatibility — or better, check: if M3 fresh install runs zero-preset for companion, verify M2 tests (`tests/build-manifest.test.ts`) stay green while M3 companion never registers or uses any user-facing preset! (Record clear ruling in ledger: keep M2 worker presets intact for M2 rollback while M3 companion uses zero-preset `setup(agentCtx)`.)
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): add zero-preset companion runtime, cold-restart mutex, and unified history ledger`

---

### Task 3: Native `variant: 'embedded'` Companion UI Shell, Transparent Consent, Minimal Cards & Technical-Copy Suppression

**Files:**
- Create: `src/client/companion-main.ts`
- Create: `src/client/companion-views.ts`
- Create: `src/client/companion-cards.ts`
- Create: `src/client/companion-drawers.ts`
- Create: `tests/m3-companion-client.test.ts`
- Modify: `package.json` (`dsh.client.inject` adds `@deepseek-ai/dsh-api-session-controller`, `@deepseek-ai/dsh-client-ui-chat`, `@deepseek-ai/dsh-client-ui-approval`)
- Modify: `src/client/index.ts`
- Modify: `src/client/api.ts`
- Modify: `src/client/styles.ts`
- Modify: `locale/zh.json`
- Modify: `locale/en.json`

**Interfaces:**
- Consumes: Task 2 HTTP API (`/__dafeiyu/companion/*`), `WhaleBrandIcon` & `WhaleSidebarIcon` (`src/client/icons.ts`), DSH client services (`slots`, `layout`, `locale`, `uiWorkspace`, `sessions`, `accountUi` optional).
- Produces:
  - `src/client/companion-main.ts`: `createCompanionMain(store, ctx)` + `createCompanionConversationSlot(store)` rendering `<SessionProvider session={ref}>{renderSlot('dafeiyu.companion.conversation', {})}</SessionProvider>` -> `renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected }, { slots: { views } })`, plus local double-`Esc` stop shortcut (400ms window) and minimal top bar (`🐳 大肥鱼` + calm human status + `事项` / `记忆` / `设置`).
  - `src/client/companion-views.ts`: `createCompanionViews(store)` rendering:
    - First-meeting warm welcome hero (58–64px `WhaleBrandIcon` + natural personal greeting using self-set name / optional `accountUi` / neutral fallback, `[看看最近的工作]` + `[直接开始聊]`) ONLY before first conversation begins (never forces greeting on return visits!);
    - Inline transparent consent card on click (`dsh`/`codex`/`agy`/`github` ALL unchecked by default, confirm button disabled until ≥1 picked; separate default-OFF checkbox for global background observation with honest Harness-exit/sleep note);
    - Seamless upward cross-segment history block (`CompanionHistoryLedger`) above `renderSlot('conversation.session', { view: 'chat' })` with natural date dividers only and zero `分段` / `已自动恢复` copy;
    - Subtle CSS/style softening inside `[data-dfy-companion-main]` that hides raw technical `收到执行请求` turn-trigger chrome so proactive notices blend seamlessly into the companion dialogue!
  - `src/client/companion-cards.ts`: restrained `conversation.chat.turnTail` renderer (only for companion sessions, rendering cards ONLY when an actionable decision/consent/L2–L4 confirmation/disambiguation exists; zero text duplication with prose).
  - `src/client/companion-drawers.ts`: slide-over auxiliary drawers (`事项与答应你的事`, `大肥鱼记住了什么`, `大肥鱼设置` with collapsed `高级与旧版数据兼容` section for `legacy_m2` toggle and optional legacy workspace archive).
  - Reversible legacy workspace CSS hiding (`[data-row-key="workspace:<legacyId>"] { display: none !important; }`) active ONLY in `companion` mode when `legacyWorkspaceHidden === true`.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-client.test.ts`**
  - Test `companion` mode mounts `SLOTS.main` `key: 'dafeiyu'` and passes exact `{ variant: 'embedded', phase: 'active', hero: false }` to `conversation.content`.
  - Test first-meeting consent card defaults: all 4 sources unchecked, confirm button disabled until ≥1 source checked, `globalBgProactiveEnabled` checkbox defaults to `false`.
  - Test zero technical jargon in rendered DOM text (`分段`, `收到执行请求`, `已自动恢复`, `五层记忆`, `0 Token`, `M2 经典模式`, `Watcher` absent in everyday main view & memory drawer).
  - Test sidebar unread badge (`sidebar.panellist.trailing`) shows count when `unreadCount > 0` and clears on opening companion view.
  - Test reversible legacy workspace hiding injects/removes `[data-row-key="workspace:<id>"]` cleanly when toggling `companion` <-> `legacy_m2`.
  - Test double-`Esc` within 400ms invokes session stop/cancel only when companion is active & running.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-companion-client.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement companion client components, API client methods, styles (100% CSS vars, zero `dangerouslySetInnerHTML`), and bilingual locales**
  - Wire mode branching cleanly in `src/client/index.ts` so `legacy_m2` preserves M2 UI intact while `companion` is the clean default.
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS (including `tests/build-manifest.test.ts`, `tests/client-wiring.test.ts`, `tests/m2-client-ui.test.ts`, `tests/m3-companion-client.test.ts`).
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): build native embedded companion shell, transparent consent, and jargon-free drawers`

---

### Task 4: Independent 5-Layer Long-Term Memory Engine (`user` / `project` / `matter` / `commitment` / `episodic`) & Dynamic Budgeted Prompting

**Files:**
- Create: `src/host/memory-engine.ts`
- Create: `tests/m3-memory-engine.test.ts`
- Modify: `src/host/prompts.ts`
- Modify: `src/host/http.ts`
- Modify: `src/host/index.ts`

**Interfaces:**
- Consumes: Task 1 (`M3Store`, `MemoryRecord`, `MatterItem`, `CommitmentItem`, `SourceConsentState`), `src/host/redaction.ts` (`redactSecrets`).
- Produces:
  - `src/host/memory-engine.ts`: `MemoryEngine` class:
    - `writeMemory(input: WriteMemoryInput): Promise<{ record: MemoryRecord; action: 'created' | 'merged' | 'superseded' | 'rejected_tombstone' | 'rejected_unconsented' }>` — enforces **strict data-source consent** (rejects writes originating from an unconsented external source!), checks forget tombstones, deduplicates by `(layer, canonicalKey)` OR normalized token Jaccard ≥ 0.72 within same layer/project, merges `provenance` & `mergedFromIds`.
    - `correctMemory(oldId: string, patch: { summary: string; value?: string; sourceRef: string }): Promise<{ superseded: MemoryRecord; current: MemoryRecord }>` — creates new active version with `supersedesId = oldId` and marks old version `status: 'superseded'`.
    - `forgetMemory(id: string, opts?: { hardDelete?: boolean }): Promise<void>` — marks `status: 'forgotten'` + writes canonicalKey tombstone so old logs cannot re-extract it; `hardDelete: true` purges from table.
    - `recall(query: RecallQuery): Promise<RecallResult>` — ranks active memories across all 5 layers by relevance (project match, alias match, keyword/semantic token overlap, recency, `userConfirmed` boost), strictly excludes `superseded` / `forgotten` / `archived`, and enforces per-layer char budgets (`user <= 1200`, `commitments+matters <= 2500`, `project+episodic <= 2500`).
    - `upsertMatter(...)`, `listMatters(...)`, `transitionMatterState(...)`, `upsertCommitment(...)`, `listCommitments(...)`, `transitionCommitmentState(...)`, `recordConversationEpisode(...)`, `pruneExpiredEpisodic(nowMs)` — full lifecycle management.
    - `syncProjectsFromConsentedActivities(items: ActivityItem[], consentedSources: SourceConsentState)` — deterministic 0-Token project/alias indexing that strictly drops any item whose `sourceId` is not consented!
    - `buildCompanionSystemPrompt(opts: { queryHint?: string; kbSnippets?: KbSnippet[]; nowIso: string }): Promise<string>` (in `src/host/prompts.ts`) — produces warm, concise, minimal-card companion persona + budgeted 5-layer memory context + explicit instructions never to reveal internal jargon (`分段`/`Watcher`/`五层记忆`) or duplicate prose with cards.

- [ ] **Step 1: Write failing tests in `tests/m3-memory-engine.test.ts`**
  - Test 5-layer CRUD + dedup by `canonicalKey` and Jaccard ≥ 0.72 merging `provenance` & `mergedFromIds`.
  - Test `correctMemory()` creates version chain (`supersedesId`) and `recall()` returns ONLY the active corrected version.
  - Test `forgetMemory()` immediately hides item from `recall()` AND blocks re-insertion from old logs via tombstone; `hardDelete: true` removes record completely.
  - Test **strict source consent enforcement**: `writeMemory` and `syncProjectsFromConsentedActivities` reject/drop records from unconsented `codex`/`agy`/`github` sources!
  - Test `pruneExpiredEpisodic()` archives expired low-importance episodes while keeping `user`/`project`/`matter`/`commitment` intact.
  - Test `buildCompanionSystemPrompt()` enforces strict char caps (`<= 1200 / 2500 / 2500`) and omits forgotten/superseded entries.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-memory-engine.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `MemoryEngine`, budgeted companion prompt builder, and `/__dafeiyu/companion/{memories,matters,commitments}` HTTP endpoints**
  - Wire `MemoryEngine` into `DafeiyuService` and `CompanionRuntime`'s dynamic `systemPrompt.section` so every turn (including after segment rotation and cold restart!) dynamically injects fresh 5-layer memory!
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): implement 5-layer memory engine with consent gating, dedup, supersede, and recall`

---

### Task 5: Portable Optional `WikiKnowledgeBridge` (AgentKB / Markdown Wiki Compatible, First-Time Write Auth, `candidates/` Only, Revocable)

**Files:**
- Create: `src/host/wiki-bridge.ts`
- Create: `tests/m3-wiki-bridge.test.ts`
- Modify: `src/host/memory-engine.ts`
- Modify: `src/host/http.ts`
- Modify: `src/host/index.ts`

**Interfaces:**
- Consumes: Task 1 (`M3Store`, `KbConfigState`, `KbSyncRecord`), `src/host/subprocess.ts` (`SubprocessRunner`), `src/host/redaction.ts` (`redactSecrets`), `src/shared/paths.ts` (`isPathWithinRoot`).
- Produces:
  - `src/host/wiki-bridge.ts`: `WikiKnowledgeBridge` class:
    - `getStatus(): Promise<KbBridgeStatus>` — returns `{ enabled, configured, available, mode: 'standalone' | 'readonly' | 'candidates_write', writeAuthorized, awikiAvailable, vaultDir?, reason? }`. Never throws when unconfigured or missing!
    - `searchConfirmed(query: string, limit?: number): Promise<KbSnippet[]>` — queries ONLY confirmed dirs (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`), preferring `awiki --vault <dir> search` (no shell) with automatic pure-FS bounded Markdown fallback; NEVER treats `sessions/` or `candidates/` as confirmed truth; rejects symlinks escaping `vaultDir`.
    - `writeCandidate(input: KbCandidateInput): Promise<KbWriteResult>` — requires `enabled && writeAuthorized === true`; returns `{ status: 'needs_authorization' }` before first-time explicit approval; redacts & blocks any secret match; checks `kb_sync_records` + existing `candidates/` for content-hash/topic dedup; atomically writes `<vaultDir>/candidates/YYYY-MM-DD-<slug>.md` with exact `candidate-unconfirmed` frontmatter; records `KbSyncRecord` in `dafeiyu_m3_v1.kb_sync_records`; NEVER writes to confirmed dirs, NEVER promotes, NEVER invokes `git`.
    - `revokeCandidate(syncRecordId: string): Promise<{ revoked: boolean; reason?: string }>` — verifies `candidateRelPath` stays inside `candidates/` and current file SHA-256 matches recorded `contentHash` (protects user hand-edits!) before removing file and marking record `revoked`.

- [ ] **Step 1: Write failing tests in `tests/m3-wiki-bridge.test.ts`**
  - Test 100% standalone mode: unconfigured or non-existent `vaultDir` returns empty snippets & `available: false` with zero errors.
  - Test confirmed-only search: finds matches in `projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`; NEVER returns files from `sessions/` or `candidates/`; blocks symlink escape outside `vaultDir`; falls back cleanly to pure FS when `awiki` is absent or returns non-zero.
  - Test first-time write authorization gate: `writeCandidate()` returns `{ status: 'needs_authorization' }` and writes 0 files when `writeAuthorized: false`.
  - Test authorized candidate write: writes `<vaultDir>/candidates/YYYY-MM-DD-<slug>.md` with required YAML frontmatter (`status: candidate-unconfirmed`, `source_agent: dsh-dafeiyu`, `source_ref`, `observed_at`, `topic_key`, `content_hash`, `suggested_target`), deduplicates repeated writes, and blocks payloads containing secrets/tokens.
  - Test safe revocation: deletes unmodified candidate file and marks `revoked`; refuses deletion if user manually modified the file (hash mismatch) or path escapes `candidates/`.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-wiki-bridge.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `WikiKnowledgeBridge`, wire into `MemoryEngine.recall()` & `/__dafeiyu/companion/kb/*` endpoints**
  - Ensure `MemoryEngine` works identically when `WikiKnowledgeBridge` is disabled/absent.
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): add optional AgentKB/Markdown Wiki bridge with first-time candidate auth and revocation`

---

### Task 6: 10 Cohesive Companion Tools, Natural Language Delegation & Single-Delegation vs Global-Background Separation

**Files:**
- Create: `src/host/companion-tools.ts`
- Create: `tests/m3-companion-tools.test.ts`
- Modify: `src/host/companion-runtime.ts`
- Modify: `src/host/tasks.ts`
- Modify: `src/host/index.ts`

**Interfaces:**
- Consumes: Task 1 (`Sentinel` L0–L4), Task 2 (`CompanionRuntime`), Task 4 (`MemoryEngine`), Task 5 (`WikiKnowledgeBridge`), `TaskManager` (`src/host/tasks.ts`).
- Produces:
  - `src/host/companion-tools.ts`: `registerCompanionTools(agentCtx, host): () => void` registering the 10 cohesive tools strictly inside companion `setup(agentCtx)`:
    1. `dafeiyu_manage_matter` (`create|list|update|snooze|close`) — syncs linked commitments & non-running task cards on `done`/`dropped` without killing active runs.
    2. `dafeiyu_manage_commitment` (`create|list|pause|resume|cancel|fulfill`) — creates single-scoped commitment (with optional `probe: { kind: 'activity_sources' | 'workspace_file_tail', targetWorkspace, fileGlobs, maxBytesPerRead }`) and **explicitly NEVER flips `globalBgProactiveEnabled` to `true`**.
    3. `dafeiyu_memory_recall` — searches 5-layer internal memory + optional confirmed Wiki snippets.
    4. `dafeiyu_memory_write` — writes/corrects/forgets internal memory; triggers optional KB candidate write or `needs_authorization` card prompt when eligible.
    5. `dafeiyu_dispatch_task` — resolves `targetWorkspace` (disambiguates when multiple projects match and none specified -> returns `{ status: 'needs_disambiguation', candidates }`), enforces L0–L4 via `Sentinel.evaluateTieredExecution`, attaches `matterId`/`commitmentId`/`permissionLevel`, dispatches to `dsh`/`codex`/`agy`.
    6. `dafeiyu_emit_card` — binds structured `CompanionCard` (`followup|workspace_confirm|kb_auth|task_progress|task_result|l2_confirm|l3_confirm`) to current `(sessionId, turn)`.
    7. `dafeiyu_cancel_task`, 8. `dafeiyu_read_task_result`, 9. `dafeiyu_read_recap`, 10. `dafeiyu_scan_sources` (strictly gated by `SourceConsentState` — refuses/filters unconsented sources!).
  - `src/host/tasks.ts`: optional `matterId`, `commitmentId`, `permissionLevel` fields on `TaskCard` / `DispatchTaskRequest` + event emission for M3 backflow.

- [ ] **Step 1: Write failing tests in `tests/m3-companion-tools.test.ts`**
  - Test `dafeiyu_manage_commitment(create)` establishes a scoped `workspace_file_tail` watch for `cmcc-crawler` while asserting `companionMeta.globalBgProactiveEnabled === false` remains untouched!
  - Test `dafeiyu_scan_sources` refuses unconsented sources (e.g., requests `['codex', 'github']` when only `dsh` is consented -> never calls `codex`/`github` adapter!).
  - Test `dafeiyu_dispatch_task` disambiguation: with 2 projects (`xiaoban`, `cmcc-crawler`) and omitted `cwd`, returns `needs_disambiguation` with candidates instead of guessing!
  - Test `dafeiyu_dispatch_task` L0–L4 gating: blocks L2/L3/L4 during `system` turn; blocks L3 git commit/push without explicit approval token even inside allowlist; enforces `allowlistRoots` for L2.
  - Test `dafeiyu_manage_matter(close)` closes linked commitments and non-running linked task cards while leaving active `running` task runs alive with a warning note.
  - Test `dafeiyu_memory_write` triggers `needs_authorization` when KB is configured but `writeAuthorized === false`, and writes candidate when authorized.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-companion-tools.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `companion-tools.ts`, wire into `CompanionRuntime`'s zero-preset `setup(agentCtx)`, and extend `tasks.ts` cleanly**
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): add 10 companion tools with strict consent, disambiguation, and delegation isolation`

---

### Task 7: 5-Stage `ProactivityEngine`, Sleep/Restart Checkpoint Catch-Up & Budget Circuit Breaker

**Files:**
- Create: `src/host/proactivity.ts`
- Create: `src/host/catchup.ts`
- Create: `tests/m3-proactivity-catchup.test.ts`
- Modify: `src/host/budget.ts`
- Modify: `src/host/index.ts`

**Interfaces:**
- Consumes: Task 1 (`M3Store`, `ProactivityState`, `CatchupCheckpoint`), Task 2 (`CompanionRuntime`), Task 4 (`MemoryEngine`), `BudgetTracker` (`src/host/budget.ts`), `EventTriggerMonitor` (`src/host/triggers.ts`), `SubprocessRunner` (`src/host/subprocess.ts`).
- Produces:
  - `src/host/budget.ts`: `proactiveDailyTokenCap` (`300_000` default) tracking (`recordProactiveTokens`, `getProactiveBudgetStatus`).
  - `src/host/proactivity.ts`: `ProactivityEngine` class:
    - `runCycle(trigger: ProactivityTrigger): Promise<ProactivityCycleResult>`:
      - **Scope separation:** runs active `Commitment` probes strictly for their own scoped targets even when `globalBgProactiveEnabled === false`; runs global multi-source observation ONLY when `globalBgProactiveEnabled === true` AND ONLY across consented sources!
      - **Stage 1 (0 Token Observe):** incremental `workspace_file_tail` (<= 64 KiB from saved byte offset inside `allowlistRoots`) + consented source scan + deterministic keyword/error matching.
      - **Stage 2 (0 Token 6-Gate Triage):** `OwnerLease` check -> `quietHours` (defer high-urgency to `deferred_notifications`) -> user actively typing/generating check -> global (20m) & exponential per-matter cooldown (2h/6h/24h) -> `proactiveDailyTokenCap` (80% high-only / 100% pause) -> 24h `(matterId, signalHash)` dedup.
      - **High-signal fast path:** task completed/failed/needs_input or exact commitment error probe match bypasses Stage 3 Think to save tokens.
      - **Stage 3 (Bounded Think):** single structured LLM call (`<= 8k` input / `<= 800` output / 30s timeout) returning `silent | verify_readonly | notify | memory_update_only`.
      - **Stage 4 (Act-Before-Ask L0 Verify):** bounded readonly verification (file tail / whitelisted `git status --porcelain` / `git log -n 5 --oneline` / `git diff --stat` via `SubprocessRunner`, no shell); if false alarm -> silent!
      - **Stage 5 (Notify & Unread):** delivers concise natural notice via `CompanionRuntime.deliverProactiveNotice` (and attaches actionable card only when user decision needed).
      - **Stage 6 (Feedback & Circuit Breaker):** `recordFeedback(matterId, action)` adapts topic weight/cooldown; 5 consecutive `silent` think runs double heartbeat backoff up to 6h.
  - `src/host/catchup.ts`: `CatchupManager` class:
    - `startMonitor()` (30s heartbeat tracking `lastHeartbeatAt` for >=3min sleep clock-drift detection + persisting `lastCleanActiveAt` every 60s and on `stop()`).
    - `runOrResumeCatchup(reason: 'cold_restart' | 'sleep_wake'): Promise<CatchupRunResult>`:
      - Loads incomplete `activeCatchupCheckpoint` from `dafeiyu_m3_v1.proactivity_state` if one exists (true resume-from-checkpoint!), or builds a new bounded plan (consented sources <= 50 items/source + active commitment probes <= 128 KiB tail + due snoozes + interrupted `TaskRun` reconciliation + deferred quiet-hour items).
      - Persists checkpoint after EVERY item (`pending -> done | failed | skipped` with byte/time cursor).
      - **Honesty invariant (`formatCatchupSummary`):** NEVER outputs "无异常 / 没有异常 / all clear" if ANY item is `pending`, `failed`, or `skipped` — explicitly lists checked items vs unfinished/failed items!

- [ ] **Step 1: Write failing tests in `tests/m3-proactivity-catchup.test.ts`**
  - Test Stage 1+2 consumes **0 LLM calls** when no signal, during `quietHours`, while user active, within cooldown, duplicate signalHash, or budget >= 100%.
  - Test **single commitment vs global background isolation**: with `globalBgProactiveEnabled: false` and 1 active commitment watching `cmcc-crawler/logs/crawler.log`, `runCycle` reads ONLY that commitment's allowed log tail and triggers 0 global source scans!
  - Test Stage 4 `verify_readonly`: false alarm drops to `silent` (0 notifications); confirmed error delivers 1 concise proactive notice + unread +1.
  - Test 5-consecutive-`silent` circuit breaker doubles heartbeat interval (capped at 6h) and resets on user chat.
  - Test `CatchupManager` sleep clock-drift (>=3min) and restart gap (>=2min) detection.
  - Test **checkpoint resume + honesty invariant**: simulate interruption after 1 of 3 catch-up items -> verify persisted checkpoint has 1 `done`, 2 `pending` -> verify summary does NOT claim "没有异常" / "无异常" and explicitly names unfinished items -> re-run `runOrResumeCatchup` -> verifies item 1 is skipped (already `done`), items 2–3 execute, and ONLY when all 3 are `done` with 0 findings does it settle cleanly (still staying silent if nothing notable occurred)!
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-proactivity-catchup.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `budget.ts` proactive cap, `ProactivityEngine`, and `CatchupManager`, and wire into `DafeiyuService`**
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): add 5-stage proactivity engine and checkpointed sleep/restart catch-up`

---

### Task 8: Execution Backflow, 0-Token Card Action Handlers, Non-Destructive M2 -> M3 Migration & Full Auxiliary Drawers

**Files:**
- Create: `src/host/m3-migration.ts`
- Create: `tests/m3-migration-backflow.test.ts`
- Modify: `src/host/index.ts`
- Modify: `src/host/http.ts`
- Modify: `src/client/companion-main.ts`
- Modify: `src/client/companion-cards.ts`
- Modify: `src/client/companion-drawers.ts`
- Modify: `src/client/api.ts`

**Interfaces:**
- Consumes: Task 1–7 (`M3Store`, `CompanionRuntime`, `MemoryEngine`, `WikiKnowledgeBridge`, `ProactivityEngine`, `CatchupManager`, `TaskManager`).
- Produces:
  - `src/host/m3-migration.ts`: `runIdempotentM2ToM3Migration(m2Store, m3Store, memoryEngine): Promise<MigrationSummary>`:
    - Strictly read-only on `dafeiyu_v1` and `USER.md`/`MEMORY.md`/`HABITS.md`;
    - Imports Markdown memory entries into `dafeiyu_m3_v1.memories` (`sourceKind: 'm2_migration'`), maps open `TaskCard`s into `MatterItem`s, carries over `allowlistRoots`/`quietHours`, preserves `dafeiyu_v1.segments` untouched, sets `migratedFromM2At` so re-runs are idempotent no-ops.
  - `src/host/http.ts` + `src/host/index.ts`:
    - `POST /__dafeiyu/companion/cards/:id/act` — handles deterministic 0-LLM actions (`resolved`, `snooze`, `cancel_commitment`, `approve_l2`, `approve_l3`, `reject`, `kb_authorize`, `kb_standalone`, `kb_revoke`, `pick_workspace`, `dispatch_readonly`) + injects silent receipt via `CompanionRuntime.injectSilentReceipt` (0 LLM wakeup unless user explicitly requests follow-up execution!).
    - Automatic `TaskManager` event listener -> on `succeeded` / `failed` / `needs_input`, updates linked `MatterItem` (`nextStep` / `lastActivityAt`, NEVER auto-closing parent Matter!), pushes concise natural backflow notice into companion conversation, and increments `unreadCount` when user is away.
  - Full interactive drawers (`src/client/companion-drawers.ts`): live search/filter/correct/forget in「大肥鱼记住了什么」, pause/resume/complete in「事项与答应你的事」, and honest runtime status + consent management + optional Wiki auth/revoke + `高级与旧版数据兼容` (archive legacy workspace / switch `legacy_m2`) in「大肥鱼设置」.

- [ ] **Step 1: Write failing tests in `tests/m3-migration-backflow.test.ts`**
  - Test M2 -> M3 migration on a rich `dafeiyu_v1` fixture (USER.md, MEMORY.md, HABITS.md, 2 open TaskCards, 1 done TaskCard, 2 M2 segments): imports memories & active matters, keeps `dafeiyu_v1` byte-identical, second run is a strict no-op (zero duplicates).
  - Test background `TaskManager` `succeeded` / `failed` / `needs_input` events trigger concise backflow notice into companion session, keep parent `MatterItem` open (`active` / `blocked`), and increment `unreadCount`.
  - Test card action `POST /__dafeiyu/companion/cards/:id/act` for `resolved`, `snooze`, `kb_authorize`, `kb_revoke`, `reject` executes with **0 LLM calls** and injects a silent receipt.
  - Test switching `companion` <-> `legacy_m2` preserves all M2 and M3 data with zero loss.
- [ ] **Step 2: Run test to verify failure**
  - Run: `pnpm test tests/m3-migration-backflow.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement `m3-migration.ts`, card-action & backflow wiring, and complete live drawers**
- [ ] **Step 4: Run `pnpm check`**
  - Run: `pnpm check`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - Commit message: `feat(m3): wire task backflow, deterministic card actions, M2 migration, and live drawers`

---

### Task 9: Isolated Desktop Regression Suite (`--mode mock`) — Native Capabilities, Security Negative Cases & UX Hygiene Verification

**Files:**
- Modify: `scripts/verify-desktop-m3.mjs`
- Create: `scripts/mock-llm-m3.mjs`
- Modify: `src/client/styles.ts` / `src/client/companion-views.ts` (any visual polish discovered on real Desktop)

**Interfaces:**
- Consumes: Built `lib/index.js`, `lib/policy.js`, `lib/client.js`, `package.json`, `cordis.patch.yml` of the real `dsh-dafeiyu` plugin (NOT a throwaway spike!), run in an isolated `DSH_HOME` + `--user-data-dir` under `DeepSeek Harness.exe 0.3.0-rc.4`.
- Produces: Repeatable `pnpm verify:m3:mock` regression runner producing structured JSON report + real Desktop screenshots.

- [ ] **Step 1: Complete `scripts/mock-llm-m3.mjs` and `scripts/verify-desktop-m3.mjs` (`--mode mock`)**
  - Test suite covers ALL required checks on real `dsh-dafeiyu` build in isolated Desktop:
    1. First-meeting warm welcome + transparent un-preselected source consent + default-OFF global background opt-in;
    2. Native Harness capabilities inside companion `SLOTS.main`:
       - Streaming text chat & Markdown rendering;
       - File intake/drop (`DataTransfer` / attachment upload trigger) & image paste (`ClipboardEvent` with real PNG blob -> thumbnail preview renders in composer!);
       - `@` reference trigger popup opens natively;
       - Voice input button / accessibility present (if enabled in Desktop build) & model switcher dropdown opens and switches between `DeepSeek-V4.1-Flash` and `DeepSeek-V4-Pro`;
       - Stop/interrupt streaming (both Stop button AND double-`Esc` cancel mid-stream cleanly!);
    3. Security & negative cases:
       - Unauthorized Host root tool `cua_run_code` denied by `Sentinel` / `tools/pre-execute`;
       - Out-of-workspace path escape denied;
       - Native `ApprovalPanel` **Rejection (`拒绝`)** AND mid-run **Cancel** both settle cleanly without mutating files;
       - Unauthorized background `system` write denied;
    4. UX hygiene:
       - Zero leaked technical copy (`分段`, `收到执行请求`, `已自动恢复`, `五层记忆`, `0 Token`);
       - Single delegation (`帮我盯着公众号采集`) leaves `globalBgProactiveEnabled === false`;
       - Unread badge lights up while in `xiaoban`, clears on return;
       - Cross-segment rotation + seamless upward history + cold restart recovery with 0 console errors!
- [ ] **Step 2: Run `pnpm build && pnpm verify:m3:mock`**
  - Inspect EVERY generated real Desktop screenshot via `read_file` and check `consoleErrors.length === 0`.
- [ ] **Step 3: Fix any visual, layout, or interaction issues found on real Desktop and re-run until 100% PASS**
- [ ] **Step 4: Run `pnpm check` and commit**
  - Commit message: `test(m3): add repeatable isolated Desktop regression suite for native UI and security guards`

---

### Task 10: Real DeepSeek Model End-to-End Business Acceptance & Whole-Branch Final Review

**Files:**
- Modify: `scripts/verify-desktop-m3.mjs` (ensure `--mode real` runs cleanly against real DeepSeek endpoint in isolated `DSH_HOME`, never modifying daily `C:\Users\14332\.dsh`)
- Create: UserFacing M3 Final Acceptance Report artifact (with real Desktop screenshots for Mock + Real DeepSeek E2E!)

**Interfaces:**
- Consumes: Full built `dsh-dafeiyu` plugin + `scripts/verify-desktop-m3.mjs --mode real` + synthetic isolated business projects (`cmcc-crawler` with real SQL/TS files & simulated log error burst, `xiaoban` with real files, optional temp Markdown Wiki vault).
- Produces: Verified real-DeepSeek E2E results covering all 4 user business acceptance scenarios:
  1. **Real semantic cross-segment memory continuity**: Tell 大肥鱼 a concrete habit + project nuance in Segment #1 -> rotate to Segment #2 -> ask a semantic follow-up in Segment #2 with zero hint in the prompt -> verify real DeepSeek model genuinely recalls and applies the semantic memory (not merely showing old UI rows!).
  2. **公众号采集 (`cmcc-crawler`) continuous follow-up**: Natural language delegation -> single-delegation commitment established (`globalBgProactiveEnabled` stays `false`) -> inject real `VARCHAR(255)` error into synthetic `cmcc-crawler/logs/crawler.log` -> proactive engine detects & performs L0 readonly verification -> proactive message backflows into companion conversation with unread badge -> user asks to investigate -> background investigation executes & returns real root cause (`articles.summary_text` + `writer.ts`) -> L2 confirmation gate verified!
  3. **Cross-project disambiguation & task delegation**: Ambiguous `"帮我跑一下单测"` across `cmcc-crawler` + `xiaoban` prompts clarification instead of guessing; explicit project dispatches safely.
  4. **Cold restart continuation + checkpoint catch-up**: Kill isolated Desktop, append another log event while offline, restart Desktop -> verify exact segment resumed, zero-preset preserved, catch-up reconciles honestly, and real DeepSeek continues conversation seamlessly!

- [ ] **Step 1: Check real DeepSeek model availability for isolated `--mode real` execution**
  - Check whether `DEEPSEEK_API_KEY` is set in environment (never print secrets!) or whether Desktop isolated run needs user-authorized real model access; execute `pnpm verify:m3:real` cleanly in isolated `DSH_HOME`.
- [ ] **Step 2: Visually inspect real DeepSeek E2E screenshots and verify semantic continuity assertions**
- [ ] **Step 3: Run whole-branch final review & `pnpm check`**
  - Verify `git status` on `main` is untouched (`158f1b2`), all commits on `feat/m3-companion` are clean/atomic, `C:\Users\14332\.dsh` was never modified, and every acceptance item has direct verified evidence.
- [ ] **Step 4: Deliver final M3 report + ask user for explicit approval before merging to `main` or installing into daily Harness Desktop**
