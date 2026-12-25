<p align="left">
  <img src="./icon.png" width="48" height="48" alt="Dafeiyu icon" />
</p>

# dsh-dafeiyu (大肥鱼)

Continuous personal steward, segmented context lifecycle, and isolated background task orchestration plugin for **DeepSeek Harness (DSH) `0.3.x`**.

> **Status:** Milestone 1 (M1) — core steward lifecycle, DSH-native task cards, security sentinel, and bilingual UI (`en` / `zh`). See [Roadmap](#roadmap-not-yet-shipped-in-m1) for M2/M3 features that are **not yet shipped**.

---

## Requirements

- **DeepSeek Harness:** `>=0.3.0-rc.1 <0.4.0`
- **Node.js:** `^22.19.0 || >=24.0.0`
- **Platforms:** Windows, macOS, and Linux (zero native C++ build dependencies)
- **License:** Apache-2.0 ([`LICENSE`](./LICENSE))

---

## Installation

### Option 1: DSH Desktop (Recommended)

1. Build the plugin locally if installing from source (`pnpm install && pnpm build`), or use a packaged release directory.
2. Open **DSH Desktop → Plugins → Add plugin** and select `/path/to/dsh-dafeiyu`.
3. Enable **Dafeiyu (`大肥鱼`)**, then click the whale-girl **Dafeiyu** icon in the left sidebar to complete the 3-step onboarding wizard (workspace root allowlist, quiet hours/timezone, start steward).

### Option 2: DSH CLI (`0.3.x`)

```bash
dsh plugin add /path/to/dsh-dafeiyu
```

Or invoke the matching `0.3.x` CLI explicitly (for example if an older global `dsh` binary is on `PATH`):

```bash
npx @deepseek-ai/dsh@0.3.0-rc.2 plugin add /path/to/dsh-dafeiyu
```

> **Note:** Dafeiyu registers its presets (`dafeiyu-steward`, `dafeiyu-worker-readonly`, `dafeiyu-worker-write`) via `cordis.patch.yml` and never mutates `$DSH_HOME/profiles/<profile>/package.json` or `cordis.patch.yml` from plugin code.

---

## Implemented in M1

- **Continuous Steward & Segmented Context (`SegmentBar`)**
  - Dedicated `dafeiyu-steward` preset with automatic compaction/rotation thresholds and manual **Start new segment** (`开启新分段`) rotation.
  - Generates collapsible `HANDOFF.md` summaries across segments and keeps previous segments accessible as read-only archives.
- **DSH-Native Task Cards & Isolated Workers**
  - Dispatches bounded tasks to isolated DSH sessions using `dafeiyu-worker-readonly` or `dafeiyu-worker-write` presets, returning immediately with live `TaskCard` / `TaskRun` tracking and an output viewer modal.
  - Steward tool suite: `dafeiyu_list_tasks`, `dafeiyu_create_task`, `dafeiyu_update_task`, `dafeiyu_dispatch_task`, `dafeiyu_cancel_task`, `dafeiyu_read_task_result`, `dafeiyu_schedule_followup`, and `dafeiyu_search_memory`.
- **Attention Panel & Lifecycle Settings**
  - Right-hand **Dafeiyu attention** session panel section for pending decisions (approve once, allow and add to allowlist, deny, reply to pending questions).
  - Settings page for workspace root allowlist, compaction/rotation thresholds, quiet hours & timezone, retention days, language (`en` / `zh`), and lease diagnostics.
- **Zero Pollution of Ordinary Sessions**
  - Conversation tabs and panel sections mount **only** when the active session is a registered Dafeiyu steward segment; ordinary DSH sessions remain untouched.

---

## Architecture & Security Defaults

### Fixed Data Directory (`$DSH_HOME/dafeiyu/`)

All plugin filesystem state lives under the fixed, non-relocatable directory `$DSH_HOME/dafeiyu/`:

- `$DSH_HOME/dafeiyu/owner.lease` — single-owner process lease lockfile
- `$DSH_HOME/dafeiyu/memory/` — `USER.md`, `MEMORY.md`, `HABITS.md`, and `snapshots/`
- `$DSH_HOME/dafeiyu/segments/` — per-segment handoff files (`handoff-XXXX.md`, shown as `HANDOFF.md` in UI) and rotation artifacts
- `$DSH_HOME/dafeiyu/runs/` — worker run logs/outputs
- `$DSH_HOME/dafeiyu/activity/`, `recaps/`, `watchers/`, `workspace/` — structured plugin directories

Structured relational state is stored in DSH's `dafeiyu_v1` `storageDomain`. The plugin never appends custom event types to DSH's session log.

### Single-Owner `owner.lease` Coordination

- Only one DSH process holds the active `owner.lease` (30s TTL, 10s renewal interval) for a given `$DSH_HOME`.
- Additional DSH processes sharing the same `$DSH_HOME` start in **passive read-only mode**, displaying a passive banner and returning `409` on mutating requests until the user explicitly triggers **Take over lease**.

### Sentinel & `turnOrigin` Safety Boundaries

- **Workspace Allowlist & Write-Only Sandbox:** Worker dispatches normalize paths consistently across platforms and reject path-traversal or prefix-collision escapes outside configured workspace roots. Workspace-write workers run under DSH's sandboxed shell/filesystem tools.
- **`turnOrigin` Prompt-Injection Guard:** When a turn is triggered by `turnOrigin === 'system'` (async task completion callbacks or scheduled follow-ups), `Sentinel` hard-blocks `dafeiyu_dispatch_task` in `workspace-write` mode and auto-watcher upgrades—even if the session preset uses `danger-full-access`—and resets to `'user'` on the next human turn.
- **User-Only Authority:** Approving permissions, adding workspace roots to the allowlist, answering human questions, and taking over the owner lease remain strictly user-triggered actions.
- **Authenticated HTTP Routes:** All `/__dafeiyu/*` endpoints require authentication (`auth: 'required'`) and validate same-origin `Origin` headers on mutating requests.

---

## Roadmap (Not Yet Shipped in M1)

The following capabilities are planned for future milestones and are **not runnable in M1**:

- **M2 (Planned):** Read-only history collectors (DSH, AGY, Codex, GitHub, local folders), external Codex / AGY task dispatch, always-on **Watchers**, and **Daily Recap** (`Always-on watchers` and `Recap and habits` views).
- **M3 (Planned):** Template workshop, habit evolution (`HABITS.md` proposals), and expanded contributor guides.

---

## Development

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
pnpm check
```

- `pnpm typecheck` — runs `tsc --noEmit` on both host (`tsconfig.json`) and client (`tsconfig.client.json`) builds.
- `pnpm build` — bundles `lib/index.js`, `lib/policy.js`, and `lib/client.js` via `scripts/build.mjs`.
- `pnpm test` — runs the Vitest suite under `tests/`.
- `pnpm check` — runs `typecheck && build && test`.

---

## License

[Apache-2.0](./LICENSE)
