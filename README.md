<p align="right">
  <sub><strong>English</strong> &nbsp;·&nbsp; <a href="./README.zh-CN.md">简体中文</a></sub>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/hero.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/hero-light.svg">
  <img alt="Bluewake — A proactive AI companion for DeepSeek Harness. The conversation ends. The work continues." src="./docs/assets/brand/hero.svg" width="100%">
</picture>

<div align="center">
  <br />
  <p>
    <strong>A proactive AI companion for DeepSeek Harness.</strong><br />
    Persistent local memory, scoped follow-ups, and workspace-bound background agents<br />
    that keep your work moving between conversations.
  </p>

  <p>
    <a href="#getting-started"><img src="https://img.shields.io/badge/DeepSeek_Harness-0.3.x-4D6BFE?style=flat-square&labelColor=0D1B38" alt="DeepSeek Harness 0.3.x" /></a>
    <a href="#getting-started"><img src="https://img.shields.io/badge/Node-%3E%3D22.19-0891B2?style=flat-square&labelColor=0D1B38" alt="Node.js 22.19+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-2563EB?style=flat-square&labelColor=0D1B38" alt="Apache-2.0 License" /></a>
  </p>

  <p>
    <a href="#see-it-in-action">See It in Action</a> &nbsp;·&nbsp;
    <a href="#a-day-with-bluewake">A Day with Bluewake</a> &nbsp;·&nbsp;
    <a href="#what-makes-bluewake-different">Capabilities</a> &nbsp;·&nbsp;
    <a href="#one-companion-multiple-agents">Architecture</a> &nbsp;·&nbsp;
    <a href="#getting-started">Getting Started</a> &nbsp;·&nbsp;
    <a href="#privacy--control">Privacy &amp; Control</a>
  </p>

  <sub>Bluewake (<em>大肥鱼 / Dafeiyu</em>) ships as the DeepSeek Harness plugin <a href="./package.json"><code>dsh-dafeiyu</code></a> with the original companion icon <a href="./icon.png"><code>icon.png</code></a>.</sub>
</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## See It in Action

Bluewake lives natively inside DeepSeek Harness as a single continuous conversation — keeping the native composer, Markdown rendering, attachments, model switcher, and approval flow intact while tracking commitments, memory, and background runs behind the scenes.

<p align="center">
  <img src="./docs/assets/demos/bluewake-walkthrough.gif" alt="Real DeepSeek Harness Desktop walkthrough showing Bluewake opt-in consent, natural-language delegation, unread badge while away, proactive follow-up card, matters drawer, and local memory drawer" width="100%" />
</p>

<p align="center">
  <sub>Captured directly from an isolated DeepSeek Harness Desktop instance running <code>dsh-dafeiyu</code> with synthetic test workspace data (<code>ingestion-pipeline</code>) and zero personal records.</sub>
</p>

<details>
<summary><strong>Inspect individual high-resolution screens</strong> (4 real Desktop captures)</summary>
<br />

| Transparent Opt-In Consent | Proactive Follow-Up & Inline Action Card |
| :---: | :---: |
| <img src="./docs/assets/screenshots/welcome-consent.png" alt="Bluewake welcome screen with transparent opt-in source selection where all sources start unchecked" width="100%" /> | <img src="./docs/assets/screenshots/proactive-followup.png" alt="Bluewake proactive follow-up message and inline action card inside the continuous conversation" width="100%" /> |
| *Every tool source starts unchecked; background watching is a separate opt-in.* | *Read-only verification completes in the background and lands back in the same thread.* |

| Matters & Promises Drawer | Persistent Local Memory Drawer |
| :---: | :---: |
| <img src="./docs/assets/screenshots/matters-drawer.png" alt="Bluewake Matters and Promises slide-over drawer showing tracked commitment and active matter" width="100%" /> | <img src="./docs/assets/screenshots/memory-drawer.png" alt="Bluewake Memory drawer showing editable user preferences, project context, and standalone local storage status" width="100%" /> |
| *Delegated watches and active threads stay synchronized without manual dashboards.* | *Inspect, edit, or forget any saved memory; works completely standalone without external wikis.* |

</details>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## A Day with Bluewake

<sub>*Illustrative scenario based on Bluewake's implemented delegation, read-only verification, approval gates, and checkpointed catch-up workflow.*</sub>

<br />

| Time | What happens |
| :--- | :--- |
| <code>09:12&nbsp;AM</code> | **You:** *"Keep an eye on the ingestion pipeline. Let me know if anything breaks."*<br />Bluewake binds a scoped commitment to `ingestion-pipeline` without turning on global background scanning, and you move on to another project. |
| <code>11:38&nbsp;AM</code> | While you work in a different workspace, a quiet blue badge (`1`) lights up on Bluewake's sidebar icon.<br />**Bluewake:** *"I noticed two failed inserts in `ingestion-pipeline`. The `summary_text` column appears to exceed its limit."* |
| <code>11:39&nbsp;AM</code> | **You:** *"Can you investigate?"*<br />Bluewake dispatches a read-only worker bound strictly to `ingestion-pipeline`. Your main chat stays responsive while it works. |
| <code>11:42&nbsp;AM</code> | **Bluewake:** *"I found the relevant schema and write path (`src/writer.ts:28`, `VARCHAR(255)`). Would you like me to prepare a fix?"*<br />Before touching any code, it surfaces an explicit `L2` confirmation naming the target workspace and executor. |
| <code>Next&nbsp;morning</code> | After your laptop wakes and you reopen DeepSeek Harness, Bluewake runs a bounded, checkpointed catch-up.<br />**Bluewake:** *"Here's what changed while you were away — and one check that was skipped because its source was offline."* |

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## What Makes Bluewake Different

Bluewake is built around quiet presence instead of noisy dashboards. Inspired by continuous personal assistants like OpenAI Dots, it keeps technical machinery behind the curtain so your workspace stays a calm conversation.

### It remembers.

Bluewake maintains an independent **5-layer local memory engine** — *User*, *Project*, *Matter*, *Commitment*, and *Episodic* — with provenance tracking, deduplication, versioned corrections (`superseded`), and forget tombstones. Context rotation runs silently in the background with seamless upward history loading, and an optional Markdown wiki / **AgentKB** bridge lets you share confirmed project knowledge across tools without ever relying on an external service.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/memory.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/memory-light.svg">
    <img alt="Five-layer persistent local memory diagram: User, Project, Matter, Commitment, and Episodic with optional Wiki bridge" src="./docs/assets/illustrations/memory.svg" width="460">
  </picture>
</p>

### It follows through.

Delegate in plain language — *"Keep an eye on the ingestion pipeline"*, *"Remind me to finish release notes before Wednesday"*, *"Stop watching that log"* — and Bluewake maps your intent to internal commitments, active matters, and scoped workspace log probes automatically. A single-project watch stays scoped to that request without ever turning on global background scanning.

### It knows when to speak.

Most background activity is noise. Bluewake's **5-stage proactivity engine** observes and triages locally at **zero tokens** across quiet hours, exponential cooldowns, signal deduplication, and daily token caps. When a real anomaly appears, it runs a bounded read-only verification first and stays quiet if the alert turns out to be a false alarm.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/autonomy.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/autonomy-light.svg">
    <img alt="Five-stage proactivity funnel with zero-token local gates for quiet hours, read-only verification, and budget caps" src="./docs/assets/illustrations/autonomy.svg" width="460">
  </picture>
</p>

### It works in the background.

Investigations, test runs, and approved edits dispatch to isolated background workers across **DeepSeek Harness**, **Codex**, and **Antigravity (ACP)** — streaming results back into the same continuous thread with a subtle sidebar unread badge while your main conversation stays unblocked.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/orchestration.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/orchestration-light.svg">
    <img alt="Workspace-scoped orchestration through Sentinel L0-L4 guardrails to DeepSeek Harness workers, Codex, and Antigravity" src="./docs/assets/illustrations/orchestration.svg" width="460">
  </picture>
</p>

### You stay in control.

Every local tool source starts **unchecked**. Every worker dispatch binds explicitly to an allowlisted target workspace — asking rather than guessing when multiple projects match — and passes through **Sentinel L0–L4** guardrails that require human confirmation for code changes and Git actions even under permissive modes.

<br />

### Capability Status

Every capability below reflects the current codebase on disk — distinguishing what works out of the box, what requires explicit opt-in or external tooling, and current boundaries.

| Capability | Status | Details |
| :--- | :---: | :--- |
| Continuous native companion & upward history | **Implemented** | Embedded `conversation.content` shell, hidden `origin: 'side'` continuity, zero-preset cold-restart resume, bilingual UI (`en` / `zh`) |
| 5-layer local memory (`user` / `project` / `matter` / `commitment` / `episodic`) | **Implemented** | Local-first in isolated `dafeiyu_m3_v1` storage with search, edit, supersede history, and forget tombstones |
| Natural-language delegation & 10 companion tools | **Implemented** | Matters, scoped commitments, workspace-tail log probes, background dispatch, and deterministic inline cards |
| 5-stage proactivity & checkpointed catch-up | **Implemented** | Zero-token local triage, quiet hours, daily token caps, sleep/restart checkpoint resume, and honest incomplete-check reporting |
| Sentinel L0–L4 security & single-owner lease | **Implemented** | Workspace allowlist, secret redaction, root-tool & `system`-turn write guards, multi-process `owner.lease` coordination |
| Legacy M2 workspace mode & daily recaps | **Implemented** | Non-destructive migration from `dafeiyu_v1`; reversible toggle in Settings → Advanced; built-in `panel`, `markdown-export`, and `webhook` sinks |
| Cross-tool activity sources (`DSH`, `Codex`, `AGY`, `GitHub`, `Folder`) | **Opt-in** | All 5 sources start **off**; read-only local indexing (`GitHub` uses local `gh` CLI with allow/deny repo filters) |
| External executors (`Codex`, `Antigravity`) | **Requires setup** | `Codex` uses `codex` CLI or subagent provider; `Antigravity` requires `@deepseek-ai/dsh-subagent-acp` (user-initiated turns only) |
| Markdown Wiki / `AgentKB` bridge | **Optional** | Off by default; reads confirmed dirs only (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`); writes only to `candidates/` after first-time approval, with hash-verified undo |
| Headless always-on daemon after Harness exits | **Planned** | Not installed by default; background tasks pause when Harness exits or sleeps, and catch up on reopen (future `@deepseek-ai/dsh-headless` integration) |

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## One Companion. Multiple Agents.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/architecture.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/architecture-light.svg">
  <img alt="Bluewake Architecture: You converse with Bluewake, which coordinates Local-First 5-Layer Memory and Optional Wiki, 5-Stage Proactivity and Checkpointed Catch-Up, and Workspace-Bound Execution across DeepSeek Harness, Codex, and Antigravity" src="./docs/assets/illustrations/architecture.svg" width="100%">
</picture>

<br />

- **Native Harness integration:** Bluewake mounts its own main panel (`SLOTS.main`) embedding Harness's official `conversation.content` factory (`variant: 'embedded', phase: 'active', hero: false`), preserving native streaming, attachments, `@` references, model selection, and approval overlays without polluting ordinary sessions.
- **Isolated storage domains:** Companion state lives in `dafeiyu_m3_v1` while legacy M1/M2 records remain untouched in `dafeiyu_v1` under `$DSH_HOME/dafeiyu/`. A single-owner `owner.lease` lockfile keeps multi-window Harness instances safe, placing secondary windows into passive read-only mode until you explicitly take over.
- **Zero native C++ dependencies:** Pure TypeScript / Node.js ESM (`>=22.19`) compiled with `esbuild`, supporting Windows, macOS, and Linux.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Getting Started

### Requirements

- **DeepSeek Harness:** `>=0.3.0-rc.1 <0.4.0` *(verified on DeepSeek Harness Desktop `0.3.0-rc.4`)*
- **Node.js:** `^22.19.0` or `>=24.0.0`
- **Package manager:** `pnpm`
- **Platforms:** Windows, macOS, and Linux *(no native C++ toolchain needed)*

### Build from Source

Prebuilt release archives are not published yet; build the plugin directly from source:

```bash
git clone https://github.com/Nana77mi/Bluewake.git
cd Bluewake
pnpm install
pnpm build
```

This compiles the host, policy, and client bundles into `./lib/`.

### Install & Enable the Plugin

**Option 1 — DeepSeek Harness Desktop**

1. Open **DeepSeek Harness Desktop → Plugins → Add plugin**.
2. Select your local `Bluewake` directory *(the folder containing `package.json` and built `lib/`)*.
3. Enable **Dafeiyu (`dsh-dafeiyu`)**.
4. Click the whale icon in the left sidebar to open Bluewake.

**Option 2 — DeepSeek Harness CLI (`0.3.x`)**

```bash
dsh plugin add /path/to/Bluewake
```

### First Conversation

1. On your first visit, Bluewake greets you cleanly and asks whether to inspect recent local tool history or start chatting immediately.
2. **Every source starts unchecked.** Select only what you want Bluewake to read — background watching is controlled by a separate opt-in toggle that defaults to **off**.
3. Add the project directories you want Bluewake to work in under **Settings → Allowed workspace roots**, then delegate naturally:
   > *"Keep an eye on `my-service` logs for insert failures and let me know if they come back."*

### Optional Integrations

- **Codex execution:** Install the `codex` CLI on `PATH` (or configure a custom binary path in Settings) to dispatch sandboxed Codex tasks.
- **Antigravity execution:** Enable `@deepseek-ai/dsh-subagent-acp` in DeepSeek Harness to delegate user-initiated tasks to Antigravity. Read-only Antigravity transcript indexing works independently when explicitly enabled.
- **GitHub activity source:** Authenticate the local `gh` CLI (`gh auth login`) and configure optional allow/deny repository filters in Settings.
- **Local Markdown Wiki / AgentKB:** Point **Settings → Optional external knowledge base** at any local Markdown vault structured with confirmed folders (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`). Starts read-only; writing to `candidates/` requires explicit first-time authorization.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Privacy & Control

Bluewake is designed to earn trust through narrow defaults and explicit boundaries — never silent access.

### Permission Levels (`Sentinel L0–L4`)

| Tier | Scope | Background (`system`) turn | User conversation (allowlisted workspace) | Outside allowlist / ambiguous target |
| :---: | :--- | :---: | :---: | :---: |
| **`L0`** | Read-only inspection, log tailing, `git status/log/diff` | Allowed *(bounded)* | Allowed | Ask to confirm target |
| **`L1`** | Local non-destructive checks (`pnpm test`, `tsc`, lint) | Denied | Allowed when explicitly requested | Confirm workspace first |
| **`L2`** | Editing workspace source or config files | **Hard denied** | Explicit confirmation naming directory & engine | Double confirm (allowlist + edit) |
| **`L3`** | `git commit`, `git push`, PR creation, tags | **Hard denied** | **Per-action explicit approval** *(never auto-bypassed)* | **Hard denied** |
| **`L4`** | External sends, destructive commands (`rm -rf`, `reset --hard`) | **Hard denied** | **Hard denied / explicit gate** | **Hard denied** |

### Core Safeguards & Honest Boundaries

- **Explicit source authorization:** `DSH`, `Codex`, `Antigravity`, `GitHub`, and `Folder` sources are all disabled by default. Unconsented sources are never scanned, displayed, or persisted into memory. Creating a single-project watch never flips on global background observation.
- **Workspace boundaries:** The companion conversation itself holds no direct cross-project write tools. All file operations run inside target-bound workers validated against your allowlist, with path-traversal protection and sensitive-file blocks (`.env*`, `.ssh`, `.aws`, `.credentials.yaml`). If a request is ambiguous across multiple projects, Bluewake asks instead of guessing.
- **Human-in-the-loop approvals:** Interactive turns preserve Harness's native approval flow. Even if you enable `danger-full-access` in Harness, Sentinel still blocks non-allowlist writes, Host root CUA tools unless authorized, L3 Git mutations without per-action approval, L4 destructive operations, and all background `system`-turn writes. Plugin HTTP routes (`/__dafeiyu/*`) require authentication, same-origin checks, and CSRF headers.
- **Local storage & model transmission:** Memory, matters, commitments, logs, and recaps are stored locally under `$DSH_HOME/dafeiyu/` and isolated Harness storage domains (`dafeiyu_m3_v1` / `dafeiyu_v1`), with secret redaction applied before activity indexing or wiki candidate writes. **Note:** Conversation turns, recalled memory context, and proactive reasoning prompts are sent to whatever LLM provider you configure in DeepSeek Harness — Bluewake does not claim data never leaves your machine when calling remote model APIs.
- **Quiet hours:** Default quiet hours (`23:00–08:00`, configurable with your timezone) hold non-urgent nudges and defer urgent items into a calm catch-up summary instead of waking you overnight.
- **Model & token controls:** Local observation and 6-gate triage consume **0 tokens**. Bounded proactive thinking calls cap input at `8,000` tokens and output at `800` tokens, governed by a dedicated `proactiveDailyTokenCap` (`300,000` default) inside `autonomousDailyTokenCap` (`2,000,000` default). Five consecutive `silent` evaluations automatically double the heartbeat backoff (up to 6 hours).
- **Runtime limitations:** Bluewake runs inside the DeepSeek Harness host process. **When Harness fully exits or your computer sleeps, background monitoring pauses.** When you reopen Harness, Bluewake runs a bounded, checkpointed catch-up (`<= 50` items/source, `<= 128 KiB` log tail) and honestly reports any pending, skipped, or failed checks rather than claiming everything is clear.
- **External integrations disclosure:** External `codex` CLI subprocesses run under Codex's own sandbox (`--sandbox read-only` for L0, `workspace-write` for approved L2), and Sentinel cannot intercept reads inside an external subprocess. Antigravity ACP dispatches are restricted to user-initiated turns only. Optional Markdown wiki bridges never touch confirmed folders, never auto-promote candidates, and never run `git`.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Architecture & Documentation

Dive into the design specifications, implementation plans, and ecosystem research maintained in this repository:

- **[M3 Companion Design Spec](./docs/superpowers/specs/2026-12-21-dafeiyu-m3-companion-design.md)** — Native embedded companion architecture, 5-layer memory, 5-stage proactivity, L0–L4 guards, and Desktop verification notes
- **[M3 Implementation Plan](./docs/superpowers/plans/2026-12-24-dafeiyu-m3-companion-plan.md)** — Task-by-task module interfaces, review focus, and mock/real Desktop E2E acceptance suite
- **[M2 Multi-Source & Multi-Engine Spec](./docs/superpowers/specs/2026-12-16-dafeiyu-m2-design.md)** — Activity pool, secret redaction, external executors, sinks, and daily token budgets
- **[M1 Core Steward & Sentinel Spec](./docs/superpowers/specs/2026-12-15-dafeiyu-design.md)** — Segmented lifecycle, `owner.lease` coordination, and baseline security boundaries
- **[Always-On Harness Plugin Research](./docs/research/2026-12-15-always-on-dsh-plugin-research.md)** — Background architecture survey across personal agent ecosystems

### Developer Verification

```bash
pnpm typecheck      # Type-check host (tsconfig.json) and client (tsconfig.client.json)
pnpm build          # Bundle lib/index.js, lib/policy.js, and lib/client.js
pnpm test           # Run Vitest suite (tests/)
pnpm check          # Run typecheck, build, and tests together
pnpm verify:m3:mock # Run isolated Desktop regression suite with mock SSE server
```

<br />

## Contributing

Contributions, bug reports, and design improvements are warmly welcome.

1. Fork the repository and create a focused branch from `main`.
2. Keep changes self-contained with zero new native C++ dependencies and zero hardcoded personal paths or credentials.
3. Run `pnpm check` before opening a pull request and confirm type-checking, build, and all tests pass.
4. For UI changes, verify both light and dark DeepSeek Harness themes and keep `locale/en.json` and `locale/zh.json` keys in parity.

<br />

## License

Licensed under the **[Apache License 2.0](./LICENSE)**.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/footer.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/footer-light.svg">
  <img alt="Somewhere beneath the surface, Bluewake keeps the thread. Quiet intelligence, persistent presence, thoughtful autonomy." src="./docs/assets/brand/footer.svg" width="100%">
</picture>
