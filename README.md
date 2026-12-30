<p align="right">
  <sub><strong>English</strong> &nbsp;·&nbsp; <a href="./README.zh-CN.md">简体中文</a></sub>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/hero.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/hero-light.svg">
  <img alt="Bluewake (大肥鱼) — Proactive AI Companion for DeepSeek Harness. The conversation ends. The work continues." src="./docs/assets/brand/hero.png" width="100%">
</picture>

<div align="center">
  <br />
  <p>
    <strong>Hi, I'm Bluewake (<em>大肥鱼</em>).</strong><br />
    I remember what matters, keep track of unfinished work, and check in when something<br />
    needs your attention — so you can get back to what you love doing.
  </p>

  <p>
    <a href="#getting-started"><img src="https://img.shields.io/badge/DeepSeek_Harness-0.3.x-508CF4?style=flat-square&labelColor=111B3B" alt="DeepSeek Harness 0.3.x" /></a>
    <a href="#getting-started"><img src="https://img.shields.io/badge/Node-%3E%3D22.19-3657B8?style=flat-square&labelColor=111B3B" alt="Node.js 22.19+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-508CF4?style=flat-square&labelColor=111B3B" alt="Apache-2.0 License" /></a>
  </p>

  <p>
    <a href="#see-it-in-action">See It in Action</a> &nbsp;·&nbsp;
    <a href="#a-day-with-bluewake">A Day with Bluewake</a> &nbsp;·&nbsp;
    <a href="#meet-bluewake">Meet Bluewake</a> &nbsp;·&nbsp;
    <a href="#one-companion-multiple-agents">Architecture</a> &nbsp;·&nbsp;
    <a href="#getting-started">Getting Started</a> &nbsp;·&nbsp;
    <a href="#privacy--control">Privacy &amp; Control</a>
  </p>

  <sub>Plugin package: <a href="./package.json"><code>dsh-dafeiyu</code></a> &nbsp;·&nbsp; Original artwork: <a href="./logo-whale.png"><code>logo-whale.png</code></a> &amp; <a href="./icon.png"><code>icon.png</code></a> &nbsp;·&nbsp; Static hero: <a href="./docs/assets/brand/hero-light.png">Day</a> / <a href="./docs/assets/brand/hero.png">Night</a></sub>
</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## See It in Action

Bluewake lives natively inside DeepSeek Harness as **one continuous conversation** paired with a **collapsible, resizable right-hand companion panel** (`Activity`, `Memory`, `Customize`). You keep the familiar native composer, Markdown streaming, attachments, model switcher, and approval flow — while she quietly tracks commitments, distills long-term memory, and runs background workers side by side without blocking the chat.

<p align="center">
  <img src="./docs/assets/demos/bluewake-walkthrough.gif" alt="Real DeepSeek Harness Desktop walkthrough showing Bluewake opt-in consent, natural-language delegation with the live three-column companion panel, unread badge while away, proactive follow-up beside the Activity timeline, distilled Memory tab, and Customize tab in Dark Mode" width="100%" />
</p>

<p align="center">
  <sub>Captured directly from an isolated DeepSeek Harness Desktop instance running <code>dsh-dafeiyu</code> (M3.5) with synthetic test workspace data (<code>ingestion-pipeline</code>) and zero personal records.</sub>
</p>

<details>
<summary><strong>Inspect individual high-resolution screens</strong> (4 real Desktop captures)</summary>
<br />

| Transparent Opt-In Consent | Proactive Follow-Up & Live Activity Panel |
| :---: | :---: |
| <img src="./docs/assets/screenshots/welcome-consent.png" alt="Bluewake welcome screen with transparent opt-in source selection where all sources start unchecked" width="100%" /> | <img src="./docs/assets/screenshots/proactive-followup.png" alt="Bluewake proactive follow-up message and inline action card beside the docked Activity companion panel" width="100%" /> |
| *Every tool source starts unchecked; background watching is a separate opt-in.* | *Read-only verification finishes in the background and syncs side by side with the Activity timeline.* |

| Distilled Local Memory Panel | Customize Panel & Dark Mode |
| :---: | :---: |
| <img src="./docs/assets/screenshots/memory-panel.png" alt="Bluewake Memory tab inside the right companion panel showing distilled About You, Preferences, Projects, and Recent Context sections without blocking the chat" width="100%" /> | <img src="./docs/assets/screenshots/customize-dark.png" alt="Bluewake Customize tab in Dark Mode showing persona, reply style, decoupled background check cadence, proactive contact level, daily message cap, and quiet hours" width="100%" /> |
| *Cleanly distilled memories organized by topic with source drill-down, lock/edit, and forget — zero modal overlay.* | *Tune persona, check cadence vs. contact level, daily limits, and quiet hours in light or dark mode.* |

</details>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## A Day with Bluewake

<sub>*Illustrative scenario grounded in Bluewake's implemented delegation, read-only verification, approval gates, and checkpointed catch-up workflow.*</sub>

<br />

| Time | What happens |
| :--- | :--- |
| <code>09:12&nbsp;AM</code> | **You:** *"Keep an eye on the ingestion pipeline. Let me know if anything breaks."*<br />Bluewake binds a scoped commitment to `ingestion-pipeline` without turning on global background scanning, and you head off to work on something else. |
| <code>11:38&nbsp;AM</code> | While you're deep in another workspace, a quiet blue badge (`1`) appears on her sidebar icon.<br />**Bluewake:** *"I noticed two failed inserts in `ingestion-pipeline`. The `summary_text` column appears to exceed its limit."* |
| <code>11:39&nbsp;AM</code> | **You:** *"Can you investigate?"*<br />Bluewake dispatches a read-only worker bound strictly to `ingestion-pipeline`. Your main chat stays completely responsive while she checks. |
| <code>11:42&nbsp;AM</code> | **Bluewake:** *"I found the relevant schema and write path (`src/writer.ts:28`, `VARCHAR(255)`). Would you like me to prepare a fix?"*<br />Before touching a single file, she surfaces an explicit `L2` confirmation card naming the target workspace and executor. |
| <code>Next&nbsp;morning</code> | After your laptop wakes and you reopen DeepSeek Harness, Bluewake runs a bounded, checkpointed catch-up.<br />**Bluewake:** *"Here's what changed while you were away — and one check I skipped because its source was offline."* |

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Meet Bluewake

Inspired by continuous personal assistants like OpenAI Dots, Bluewake swaps noisy dashboards for a thoughtful companion who keeps context rotation, log probes, scheduling, and guardrails quietly out of your way.

### What I remember

I keep my own **5-layer local memory** — *User*, *Project*, *Matter*, *Commitment*, and *Episodic* — complete with provenance tracking, deduplication, versioned corrections (`superseded`), and forget tombstones. Long threads roll over silently in the background with seamless upward history loading, and an optional Markdown wiki / **AgentKB** bridge lets you share confirmed notes across tools without ever depending on an external service.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/memory.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/memory-light.svg">
    <img alt="Bluewake five-layer local memory with stars, bubbles, and memory fragments: User, Project, Matter, Commitment, Episodic, and optional Wiki bridge" src="./docs/assets/illustrations/memory.svg" width="460">
  </picture>
</p>

### What I keep an eye on

Tell me in plain language — *"Keep an eye on the ingestion pipeline"*, *"Remind me to finish release notes before Wednesday"*, *"Stop watching that log"* — and I turn your words into scoped commitments, active matters, and workspace log probes automatically. Most background noise gets filtered locally at **zero tokens** through quiet hours, exponential cooldowns, deduplication, and daily token caps; when something real shows up, I verify read-only first and stay quiet if it's a false alarm.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/autonomy.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/autonomy-light.svg">
    <img alt="Bluewake quiet proactivity funnel with zero-token local gates for quiet hours, read-only verification, budget caps, and a gentle notification bell" src="./docs/assets/illustrations/autonomy.svg" width="460">
  </picture>
</p>

### What I can do for you

Investigations, local checks, and approved code changes dispatch to isolated background workers across **DeepSeek Harness**, **Codex**, and **Antigravity (ACP)**. Results flow straight back into our continuous thread with a subtle sidebar unread badge — your main chat never freezes while a worker runs.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/orchestration.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/orchestration-light.svg">
    <img alt="Bluewake background execution dispatching scoped tasks through Sentinel L0-L4 guardrails to DeepSeek Harness workers, Codex, and Antigravity" src="./docs/assets/illustrations/orchestration.svg" width="460">
  </picture>
</p>

### While you're away

While DeepSeek Harness is open, I keep watching your scoped commitments and leave a quiet unread badge if anything truly needs you. When Harness fully exits or your computer sleeps, background checks pause cleanly — no hidden system daemon running behind your back. The next time you open Harness, I run a bounded checkpointed catch-up (`<= 50` items/source, `<= 128 KiB` log tail) and honestly tell you if any check was skipped or failed rather than pretending everything is fine.

### You're always in control

Every local tool source starts **unchecked**. Creating a single-project watch never switches on global background observation. Every worker dispatch binds explicitly to an allowlisted workspace — asking instead of guessing when multiple projects match — and passes through **Sentinel L0–L4** guardrails that require your explicit confirmation for edits and Git actions even under permissive modes.

<br />

### Capability Status

Every line below matches the actual codebase on disk — distinguishing what works out of the box, what requires explicit opt-in or local tooling, and what is still planned.

| Capability | Status | Details |
| :--- | :---: | :--- |
| Dot-style three-column companion panel & continuous chat | **Implemented** | Resizable docked panel (`Activity` / `Memory` / `Customize`) with whale-girl live status, short-reply bubbles + full-width technical Markdown, zero-preset cold-restart resume, light/dark themes, and bilingual UI (`en` / `zh`) |
| 5-layer local memory & 3-tier governance | **Implemented** | Isolated `dafeiyu_m3_v1` storage with zero-token rule cleanup, turn-inline updates, opt-in budget-capped model distillation (preview / apply / conflict-safe undo), user-locked supersede chains, and forget tombstones |
| Natural-language delegation & 10 companion tools | **Implemented** | Deduplicated follow-ups, scoped commitments, workspace-tail log probes, background dispatch, paused-worker question forwarding, and deterministic inline cards |
| Natural-language daily work recap | **Implemented** | Schedule fixed-time daily summaries in chat (e.g. *"Summarize my work every night at 22:00"*); aggregates consented `DSH`/`Codex`/`AGY`/`GitHub` work once per day, delivers in chat, and saves local Markdown; lossless auto-migration preserves earlier `dafeiyu_v1` history on disk |
| Decoupled check cadence, contact level & checkpointed catch-up | **Implemented** | Independent background check frequency (`15m` / `30m` / `1h` / custom) vs. contact level (`Quiet` / `Balanced` / `Active`), daily proactive message cap, quiet hours, atomic token budget reservation, and sleep/restart catch-up |
| Custom persona & reply style | **Implemented** | Nickname, persona presets, and custom reply instructions injected into live runtime prompts and persisted across cold restarts |
| Sentinel L0–L4 security & single-owner lease | **Implemented** | Workspace allowlist, secret redaction, root-tool & `system`-turn write guards, multi-process `owner.lease` coordination |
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
  <img alt="Bluewake Architecture: You talk with the Bluewake whale-girl companion at the center, coordinating 5-Layer Local Memory and Optional Wiki, 5-Stage Proactivity and Checkpointed Catch-Up, and Workspace-Bound Execution across DeepSeek Harness, Codex, and Antigravity" src="./docs/assets/illustrations/architecture.svg" width="100%">
</picture>

<br />

- **Native Harness integration:** Bluewake mounts its own main panel (`SLOTS.main`) embedding Harness's official `conversation.content` factory (`variant: 'embedded', phase: 'active', hero: false`), preserving native streaming, attachments, `@` references, model selection, and approval overlays without polluting ordinary sessions.
- **Isolated storage domains:** Companion state lives in `dafeiyu_m3_v1` while earlier history and task records remain untouched on disk in `dafeiyu_v1` under `$DSH_HOME/dafeiyu/` for seamless read-only history continuity. A single-owner `owner.lease` lockfile keeps multi-window Harness instances safe, placing secondary windows into passive read-only mode until you explicitly take over.
- **Zero native C++ dependencies:** Pure TypeScript / Node.js ESM (`>=22.19`) compiled with `esbuild`, supporting Windows, macOS, and Linux.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Getting Started

### Requirements

- **DeepSeek Harness:** `>=0.3.0-rc.1 <0.5.0` *(verified on DeepSeek Harness Desktop `0.4.0-rc.1`)*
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
4. Click the whale-girl icon in the left sidebar to meet Bluewake.

**Option 2 — DeepSeek Harness CLI (`0.3.x` / `0.4.x`)**

```bash
dsh plugin add /path/to/Bluewake
```

### First Conversation

1. On your first visit, Bluewake says hello and asks whether you'd like her to inspect recent local tool history or start chatting right away.
2. **Every source starts unchecked.** Pick only what you're comfortable sharing — background watching is controlled by a separate opt-in toggle that defaults to **off**.
3. Add the project directories you want her to help with under **Customize → Advanced → Allowed workspace roots**, then delegate naturally:
   > *"Keep an eye on `my-service` logs for insert failures and let me know if they come back."*
   > *"Summarize my work every night at 22:00 — what I finished, what's still open, and what to prioritize tomorrow."*

### Optional Integrations

- **Codex execution:** Install the `codex` CLI on `PATH` (or configure a custom binary path in **Customize → Advanced**) to dispatch sandboxed Codex tasks.
- **Antigravity execution:** Enable `@deepseek-ai/dsh-subagent-acp` in DeepSeek Harness to delegate user-initiated tasks to Antigravity. Read-only Antigravity transcript indexing works independently when explicitly enabled.
- **GitHub activity source:** Authenticate the local `gh` CLI (`gh auth login`) and configure optional allow/deny repository filters in **Customize → Data source authorization**.
- **Local Markdown Wiki / AgentKB:** Point **Customize → External knowledge base** at any local Markdown vault structured with confirmed folders (`projects/`, `decisions/`, `lessons/`, `people/`, `knowledge/`). Starts read-only; writing to `candidates/` requires explicit first-time authorization.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Privacy & Control

Trust comes from narrow defaults and clear boundaries — never silent access.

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
- **Quiet hours:** Default quiet hours (`23:00–08:00`, configurable with your timezone) pause proactive notifications while low-cost observation continues quietly in the background, holding deferred updates for a calm morning summary instead of waking you overnight.
- **Model & token controls:** Local observation and 6-gate triage consume **0 tokens**. Bounded proactive thinking calls cap input at `8,000` tokens and output at `800` tokens, governed by a dedicated `proactiveDailyTokenCap` (`300,000` default) inside `autonomousDailyTokenCap` (`2,000,000` default). Five consecutive `silent` evaluations automatically back off LLM thinking cooldown (up to 6 hours) without altering your configured background check schedule.
- **Runtime limitations:** Bluewake runs inside the DeepSeek Harness host process. **When Harness fully exits or your computer sleeps, background monitoring pauses.** When you reopen Harness, Bluewake runs a bounded, checkpointed catch-up (`<= 50` items/source, `<= 128 KiB` log tail) and honestly reports any pending, skipped, or failed checks rather than claiming everything is clear.
- **External integrations disclosure:** External `codex` CLI subprocesses run under Codex's own sandbox (`--sandbox read-only` for L0, `workspace-write` for approved L2), and Sentinel cannot intercept reads inside an external subprocess. Antigravity ACP dispatches are restricted to user-initiated turns only. Optional Markdown wiki bridges never touch confirmed folders, never auto-promote candidates, and never run `git`.

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## Architecture & Documentation

Explore the design specifications, implementation plans, and ecosystem research maintained in this repository:

- **[M3.5 Dot Companion Panel & Governance Spec](./docs/superpowers/specs/2026-12-25-bluewake-dot-panel-design.md)** — Three-column companion panel, three-tier memory distillation & locking, decoupled check/contact proactivity, and persona persistence
- **[M3.5 Implementation Plan & Test Matrix](./docs/superpowers/plans/2026-12-25-bluewake-dot-panel-plan.md)** — Phased implementation tasks, concurrency & undo conflict invariants, and real-model acceptance matrix
- **[M3 Companion Design Spec](./docs/superpowers/specs/2026-12-21-dafeiyu-m3-companion-design.md)** — Native embedded companion architecture, 5-layer memory, 5-stage proactivity, L0–L4 guards, and Desktop verification notes
- **[M3 Implementation Plan](./docs/superpowers/plans/2026-12-24-dafeiyu-m3-companion-plan.md)** — Task-by-task module interfaces, review focus, and mock/real Desktop E2E acceptance suite
- **[M2 Multi-Source & Multi-Engine Spec (Historical)](./docs/superpowers/specs/2026-12-16-dafeiyu-m2-design.md)** — Activity pool, secret redaction, external executors, and daily token budgets *(legacy M2 workspace view, Webhook, and Markdown-export sinks have since been retired in favor of the unified companion experience)*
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
  <img alt="Bluewake peeking from the footer — daytime greeting: Let's get something done today! Nighttime reminder: It's getting late. Don't forget to rest." src="./docs/assets/brand/footer.svg" width="100%">
</picture>
