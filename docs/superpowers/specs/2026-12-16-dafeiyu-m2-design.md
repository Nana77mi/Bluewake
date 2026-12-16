# dsh-dafeiyu (大肥鱼) — M2 完整设计：Dot 式主动搭子、跨源采集、事件唤醒与多引擎调度

**Date:** 2026-12-16  
**Status:** Approved  
**Target Platform:** DeepSeek Harness (`dsh`) `>=0.3.0-rc.1 <0.4.0` (verified against `0.3.0-rc.2`), `@deepseek-ai/cordis` `4.2.0`, Node.js `^22.19.0 || >=24.0.0` (Windows / macOS / Linux, **零原生 C++ 编译依赖**)  
**Parent Spec:** [2026-12-15-dafeiyu-design.md](./2026-12-15-dafeiyu-design.md)  
**Pre-M1 Upstream Spike:** [2026-12-15-pre-m1-spike.md](../plans/2026-12-15-pre-m1-spike.md)  
**Baseline Commit:** `133baa9` on `main` (M1 骨架 + `大肥鱼` 工作区可见分段 + 精简分段栏 + 主题令牌对齐 + 头像更新均已落地)

---

## 1. 意图与背景（Why）

M1 跑通了单主租约、连续 `Steward` 会话、自动压缩/分段轮换、DSH 隔离任务卡片与 `Sentinel` 门禁，但在真实使用中仍像一个「被动等用户先开口的空对话」：
1. 点开侧栏「大肥鱼」进入的是 0 轮空白「探索未至之境」，DSH 隐藏了顶部的 `对话 | 轨迹 | 任务卡片` 标签栏；
2. 大肥鱼还看不到用户在 DSH / AGY / Codex / GitHub / 本地目录里最近做了什么，也不能像 **Dot** 一样主动醒来问进展（「最近 XX 进展到哪了，要不要推进 YYY？」）；
3. 当**其他 Agent 的活跃对话刚停下来**或**工作区发生大量文件变更**时，大肥鱼没有即时感知与唤醒能力；
4. `任务卡片` 视图目前是单列常规卡片，缺少类似 DSH 内置「刷过的视频」那种清爽的顶部筛选胶囊 + 总数 + 次级筛选 + 多列无重边框网格排版；
5. `Codex` / `AGY` 执行器、每日复盘官、内部持久化调度器与外部 `Sink` 尚未接入。

M2 的目标是把大肥鱼升级为**真正「活着」的跨工具个人总管**：点开即进入正在进行的对话（借助 DSH 原生 `ChatView` 分页与自动分段，只展示最近一小段记录，不塞满全史、也不面对空白墙），在非免打扰时段结合**低频定时 + 事件触发（Agent 停下 / 大量文件变更）**主动巡检与跟进，同时完整交付原定 M2 的五源采集、活动池、脱敏、`Watcher` 管线、每日复盘官、三内置 `Sink` 与 `Codex`/`AGY` 调度能力。

---

## 2. 目标、非目标与反目标

### Goals（本阶段必达）
1. **Dot 式开场与连续体验**：开启数据源（或自动新开分段）后，大肥鱼主动发出一条简洁自然的开场/接力消息，退出 DSH 空白 `hero` 阶段，立即露出顶部标签栏；尚未开启任何源的空白态则展示大肥鱼专属品牌图标与标题。
2. **五源只读采集 + 强制本地脱敏 + 30 天活动池**：内置 `dsh` / `agy` / `codex` / `github` / `folder` 五个只读 `SourceAdapter`（**全部默认关闭**），增量游标持久化至 `source_cursors`，去重写入 `$DSH_HOME/dafeiyu/activity/YYYY-MM-DD.jsonl`（默认保留 30 天），确保 15:00 手动扫描不会吞掉 22:00 每日复盘数据。
3. **混合唤醒（低频定时 + 事件触发，零 LLM 空轮询）**：
   - 内部持久化调度器支持 `cron`（5 段 Vixie）、`rrule`（常用子集）与 `interval`（含 `±jitterPercent` 抖动），带 IANA 时区、单次错过补跑、防重叠合并与免打扰延迟缓冲。
   - 新增两个零 LLM 本地事件检测器：**其他 Agent 活跃对话停下**（`agent_idle`）与**白名单目录大量文件变更**（`file_burst`），带去抖、滑动窗口与全局/单源冷却。
4. **Watcher `1A` 无工具管线 + 每日复盘官 + 模板管理**：独立 2 槽并发池；单次结构化输出 `ctx.llm.prepareCall` + `prepared.stream`（含 1 次 schema 修复重试、回退模型链、3 次连续失败或 1 次 `auth`/`quota` 失败自动降级 `observe`）；严格 `observe`（`2A`：`wouldDo` 审计、零外部输出/唤醒）与 `auto` 语义；内置 `daily-recap`（每日复盘官）与 `dot-companion`（大肥鱼主动巡检）以及可新建的 `repo-watcher` / `blank-watcher` 模板。
5. **三内置 `Sink` 与命名连接**：`panel`、`markdown-export`（同日复盘原子覆盖）、`webhook`（`10s` 超时、2 次短重试、敏感鉴权头存 `ctx.credentials`），配置与全局事件路由集中在设置页。
6. **跨引擎调度（`CodexExecutor` & `AgyExecutor`）**：统一 `ExecutorAdapter` 注册，带 `probe()` / 缺失降级 `setupHint`（不阻断历史读取与 DSH 调度）、自定义 `enginePaths`、UI「外部沙箱」标识、`autonomous` 缺失 `usage` 运行次数统计。
7. **UI 升级**：
   - `任务卡片` Tab 重做为「刷过的视频」风格（主筛选胶囊 + `共 N 条` + 次级筛选 + 清爽多列无重边框卡片网格 + 弹窗详情/操作 + 底部悬浮输入框留白 + 未开数据源时的一键开启引导条）。
   - 新增 `全天候分身` Tab（列表、三态开关、触发器标识、立即运行、新建/编辑 `PROMPT.md` 与触发配置、运行日志与 `wouldDo` 弹窗）。
   - 新增 `复盘` Tab（左侧日期列表、右侧 Markdown 展示/编辑保存并写 diff、来源统计、立即生成/覆盖确认重生成、超 30 天置灰、导出）。
   - `设置` 扩展（数据源开关/路径/排除/脱敏正则、主动唤醒与事件触发参数、引擎探测与路径、命名 Sink 连接与路由、今日 `autonomous`/`interactive` 预算展示）。
   - `引导页` 增加可选的数据源一键勾选（默认不勾选）。
8. **Steward 工具补齐与提示词清理**：注册 `dafeiyu_list_watchers`、`dafeiyu_run_watcher`、`dafeiyu_set_watcher_mode`、`dafeiyu_scan_history`、`dafeiyu_read_recap`；移除 [prompts.ts](../../../src/host/prompts.ts) 中指向未注册 `dafeiyu_propose_habit` 的提示词；补齐 `system` 轮次防提权（禁止 `dafeiyu_set_watcher_mode(-> auto)`）。

### Non-Goals（明确留给 M3 或后续）
- **可审查习惯演化**：`HabitProposal` 生成/diff 审阅/采纳/14 天冷却、`dafeiyu_propose_habit`、记忆文件在线编辑器与 `snapshots/` 回退（M3）。
- **自定义 Sentinel 规则编辑器**与 **Git `checkpoint` safety ref** 写入前自动快照（M3）。
- **便携式 `.dafeiyu-template.json` 脱敏导入/导出 UI**（M3；M2 先落盘 `watchers/<id>/watcher.json` + `PROMPT.md` + `HABITS.md` + `runs/` 目录结构）。
- **完整双桶熔断扩展**（M2 实现 `daily_budgets` 计数、`autonomous` 80% 软告警与 100% 暂停自动 Watcher/扫描，以及 `autonomousMissingUsageRunCap` 计数熔断；回退模型链按 `settings.models.fallbacks` 接入 Watcher 与交接摘要；图形化成本图表留待后续）。
- **手写完整 ACP JSON-RPC 客户端**：`AgyExecutor` 复用宿主 `@deepseek-ai/dsh-subagent-acp`（详见 §6.8）。
- **微信（非企微）采集**（v1 明确不做）。

### Anti-Goals（绝不能发生）
- **零隐私偷跑**：全局 `enabledSources[id] !== true` 时，任何 Watcher、事件监听器或手动扫描均不得读取对应目录/日志或调用 `gh`。
- **零自回声与死循环**：大肥鱼自己的 `StewardSegment`、`TaskRun` 会话不进入 `dsh` 采集或 `agent_idle`；`$DSH_HOME/dafeiyu/` 目录不进入 `file_burst`；`Watcher` 运行严禁挂载工具或创建会话。
- **零无意义空耗与刷屏**：无新增活动时 `Watcher` 消耗 0 token；重启/休眠错过多次定时仅补跑 1 次；大文件重构或连发消息经去抖与冷却合并为最多 1 次唤醒；`system` 唤醒即使在完全访问模式下也**绝不**自动派发 `workspace-write` 任务或升级 Watcher 到 `auto`。
- **零原生依赖与零破坏性迁移**：不引入需要 `node-gyp` 编译的包（目标：**0 新增 npm 依赖**）；现有 M1 的 `dafeiyu_v1.json` 无需手工迁移即可直接通过 Zod 校验打开。
- **零个人路径/密钥泄漏**：代码、测试与模板中不含硬编码个人目录、账号或密钥；`webhook` 凭据绝不回传前端或写入日志。

---

## 3. 备选方案对比（Approaches）

| 方案 | 概要 | 优点 | 缺点 / 取舍 |
|---|---|---|---|
| **方案 1：Dot 轻量主动巡检** | 仅做 3 源（DSH/AGY/Codex）+ 混合唤醒 + 卡片页重做，暂不做通用 Watcher 模板、每日复盘官、Sink 与 Codex/AGY 执行器 | 体量小、最快看到 Dot 聊天效果 | 缺少每日复盘、GitHub/目录源、Webhook/Markdown 导出与 Codex/AGY 调度，后续仍需二次拆改 |
| **方案 2：完整 M2 + Dot 体验（已选）** | 一次性交付完整 M2（5 源 + 活动池 + 脱敏 + 调度器 + `Watcher` `1A` 管线 + 每日复盘官 + 3 内置 `Sink` + `Codex/AGY` 执行器 + 设置页），并将 Dot 主动巡检、`agent_idle` / `file_burst` 作为内置 Watcher 模板与触发器纳入，同时升级「刷过的视频」风格卡片页 | 架构一次成型、扩展点（`sources`/`sinks`/`templates`/`executors`）全部真实打通，无需临时过渡层 | 改动面约为方案 1 的 3 倍；且当前开发机 `PATH` 未安装 `codex`/`agy` CLI，执行器需依赖单元/契约测试验证，待配置 CLI 后做实机联调 |
| **方案 3：纯被动看板** | 后台采集但只在卡片页与红点更新，不主动在主会话发消息 | 最不打扰 | 违背用户「像 Dot 一样主动开口问进展、要不要推进」的核心诉求 |

**用户决策：** 选定 **方案 2**，并明确要求在「常驻低频定时 + 有变动才开口」基础上，支持**其他 Agent 活跃对话停止**与**大量文件变更**两类自动唤醒，且任务卡片在会话顶部标签栏按「刷过的视频」风格展示。

---

## 4. 关键约束与已核实上游契约

沿用 M1 全部硬约束（MIT 协议、数据根目录固定 `$DSH_HOME/dafeiyu/`、不修改 `$DSH_HOME/profiles/<p>/*`、客户端纯 `.ts` + `React.createElement` 仅 external `react`、零 `dangerouslySetInnerHTML`/`dsh-client-ui-primitives`/`zod`/`node:`、`styles.ts` 零字面量颜色、`ctx.get()` 读取可选 Cordis 服务、所有 `/__dafeiyu/*` 路由 `auth: 'required'` + Mutation `X-Dafeiyu-CSRF: 1` + 非 Owner 返回 `409 passive_mode`）。

本次新增依赖的 DSH `0.3.0-rc.2` 上游契约（均已逐一源码核实，**全部作为可选服务通过 `ctx.get(...)` 读取**）：
- **`ctx.sessionQuery`**：`filterSessions(filters, signal?) => Promise<SessionRecord[]>`（传 `[]` 列全部）、`readSession(sessionId) => Promise<{ session: SessionHeader, inheritedEventCount: number, events: SessionEvent[] }>`、`readTitle(sessionId)`。`events` 含 `seq` / `time`（Unix ms） / `type`；若 `sessionQuery` 未挂载，回退 `ctx.sessionPersistence.list()` 仅做元数据扫描（不手解 `.v4.jsonl.zstd`）。
- **`ctx.credentials`**：`CredentialRef` 为 **POSIX 环境变量风格命名**（**非** `scope/id` 路径；本插件统一使用 `DAFEIYU_SINK_${id.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`），提供 `resolve(ref) => Promise<{ value: string } | undefined>`、`describe(ref) => Promise<{ configured: boolean }>`、`set(ref, value)`、`unset(ref)`。
- **`ctx.subprocess`**：`spawn({ argv, cwd, stdio: { stdin: 'ignore' | 'pipe' | { data: string }, stdout: 'pipe' | 'inherit' | ..., stderr: 'pipe' | 'inherit' | ... }, env?, signal? })`（不经 shell 解释），返回 `SubprocessHandle`（`stdin`/`stdout`/`stderr` 为 Node `Writable`/`Readable` 流；`done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>`；`terminate(): void`；`waitForExit(signal?): Promise<boolean>`）。未挂载时回退 `node:child_process.spawn(..., { shell: false })`；Windows 仅当目标扩展名为 `.cmd`/`.bat` 时经 `cmd.exe /d /s /c` 并严格拒绝换行与控制字符。
- **`ctx.subagents`**：`getProvider(name) => SubagentProvider | undefined`（仅暴露 `{ name, capabilities, continuable? }`，**不暴露**运行时 `permissionMode` / `permission`）、`startActivation({ provider, label, cwd, prompt, parent, signal, delivery: 'caller' }) => Promise<{ childId, result, dispose }>`（需传入活跃 `parent: Agent`）。**生命周期约束**：`DshRuntimeAdapter` 按 `parentSessionId` 跟踪在途 `subagents` activation 计数；分段轮换归档旧段时，若该旧段仍有在途外部 activation，延迟调用 `handle.dispose()` 至其全部 settle，避免误杀正在运行的 `codex`/`agy` 任务。
- **`ctx.llm` & `ctx.agentDefaultModel`**：`prepareCall({ provider, model, reasoningEffort, maxTokens }, signal)` + `prepared.stream(...)`；流中通过 `{ type: 'usage', usage: { inputTokens, outputTokens, totalTokens?, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? } }` 产出用量（映射到 `cachedTokens = cacheReadTokens ?? 0`）；终端 `finish` 块检查 `reason.kind`（非 `stop`/`max-tokens` 视为错误）。`ctx.agentDefaultModel?.currentSelection?.()` 为**同步**调用（见上游 `webhook/src/session.ts`），返回 `{ provider, model, ... }`。
- **本机已核实日志格式（纯 JSONL，零 SQLite）**：
  - **AGY**：`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`；顶层用户会话必含 `type === 'USER_INPUT' && source === 'USER_EXPLICIT'`（子代理仅以 `SYSTEM_MESSAGE` 开场）；助手最终回复为 `type === 'PLANNER_RESPONSE' && typeof content === 'string' && !tool_calls`。
  - **Codex**：`~/.codex/session_index.jsonl`（`{ id, thread_name, updated_at }`）+ `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`；`type === 'session_meta'` 含 `payload.{ id, session_id, cwd, parent_thread_id, forked_from_id, timestamp }`（`parent_thread_id` 非空为子代理，跳过）；`type === 'response_item'` 且 `payload.type === 'message'` 且 `payload.role` 为 `'user' | 'assistant'` 含 `payload.content: Array<{ type, text }>`；`type === 'event_msg'` 含 `payload.type === 'task_started' | 'task_complete'`（`last_agent_message`, `completed_at`）。
- **Client 英雄区插槽**（无需新增 `dsh.client.inject`，`@deepseek-ai/dsh-client-ui-conversation` 已在列；注意 `ui-slots` 按 `priority` **升序**取首项遮蔽，`priority: -10` 优于默认 `0`）：
  - `conversation.hero.brand.mark`（`single`, `scope: 'root'`, `priority: -10`）：组件接收 `{ size }`，渲染 `WhaleBrandIcon`。
  - `conversation.hero.headline`（`hoc`, `scope: 'root'`, `inline: true`, `priority: -10`）：组件接收 `{ children }`，**省略 `children`** 即替换为「大肥鱼」（DSH 自身的预览徽章保留在其后）。
  - 两者均由 `syncDynamicSlots()` 仅在当前会话为大肥鱼 `StewardSegment` 时动态注册并随时撤销。

---

## 5. 数据模型与向后兼容（`dafeiyu_v1` 保持 `version: 1`）

### 5.1 存储布局（不改动现有 14 张表）
- `dafeiyu_v1` 现有 14 张表（`meta`、`segments`、`task_cards`、`task_runs`、`source_cursors`、`dismissed_refs`、`recaps`、`habit_proposals`、`attention_items`、`daily_budgets`、`feedback_events`、`sink_connections`、`sentinel_rules`、`deferred_notifications`）保持不变，避免 `version` 升级或表集合变更。
- **`WatcherInstance` 落盘目录**（`[我们的决定]`：使用 JSON 而非 YAML，零额外依赖，且天然符合 §5.10 便携目录结构）：
  ```text
  $DSH_HOME/dafeiyu/watchers/<watcherId>/
    watcher.json        # watcherInstanceSchema 校验，原子写入
    PROMPT.md           # 可编辑提示词，原子写入
    HABITS.md           # 预留分身习惯文件（空骨架）
    runs/
      YYYY-MM-DD-<runId>.json
  ```
- **复盘辅助目录**（按需 `mkdir`）：`$DSH_HOME/dafeiyu/recaps/.diffs/`、`recaps/.snapshots/`。
- **活动池**：`$DSH_HOME/dafeiyu/activity/YYYY-MM-DD.jsonl`（每行一条脱敏后 `ActivityItem` JSON）。

### 5.2 Zod Schema 增量扩展（全部 `.optional()` 以兼容旧 `dafeiyu_v1.json`）
1. **`settingsStateSchema` 新增可选字段**（通过 `resolveM2Settings(settings)` 补齐运行时默认值）：
   - `sourceConfigs?: Record<string, Record<string, unknown>>`
   - `redactionPatterns?: string[]`
   - `proactive?: { enabled?: boolean; intervalMinutes?: number; agentIdleDebounceSec?: number; fileBurstThreshold?: number; fileBurstWindowSec?: number; fileBurstDebounceSec?: number; cooldownMinutes?: number; greetOnFirstEnable?: boolean; wakeOnAgentIdle?: boolean; wakeOnFileBurst?: boolean; watchedRoots?: string[]; ignorePatterns?: string[] }`
     - 默认值 `[我们的决定]`：**`enabled: false`**（严格零偷跑：用户显式开启前不启动 `fs.watch`、不跑 `dot-companion` 定时任务、零后台 LLM 消耗；手动预览仍可运行）、`intervalMinutes: 120`、`agentIdleDebounceSec: 45`、`fileBurstThreshold: 10`、`fileBurstWindowSec: 300`、`fileBurstDebounceSec: 45`、`cooldownMinutes: 20`、`greetOnFirstEnable: true`、`wakeOnAgentIdle: true`、`wakeOnFileBurst: true`；`watchedRoots` 缺省等于 `allowlistRoots` 去除 `$DSH_HOME/dafeiyu` 及其子目录。
   - **配置单一事实源** `[我们的决定]`：`watcher.json` 是每个分身的唯一运行期事实源。用户在 `设置` 页修改便捷项（`dailyRecapTime`、`timezone`、`proactive.{intervalMinutes, cooldownMinutes, wakeOnAgentIdle, wakeOnFileBurst}`）时，`PATCH /settings` 会**单向同步写入**对应种子分身（`daily-recap` / `dot-companion`）的 `watcher.json` 并重算 `nextRunAt`；在 `全天候分身` Tab 编辑则直接改 `watcher.json`，避免双写脑裂。
   - `globalEventRoutes?: Record<string, string[]>`（`SinkEventKind -> connectionId[]`）。
   - `dailyRecapTime?: string`（`HH:MM`，默认 `'22:00'`）。
2. **`watcherInstanceSchema`（`z.strictObject`）新增可选字段**：
   - `triggers?: Array<'schedule' | 'agent_idle' | 'file_burst'>`（缺省 `['schedule']`）
   - `cooldownMinutes?: number`（非负整数）
   - `lastNotifiedAt?: string`
   - `allowEmptyRun?: boolean`
   - `lastError?: string`
3. **`watcherLlmOutputSchema` 独立于 `watcherEnvelopeSchema`**：`watcherEnvelopeSchema` 继续用于持久化运行记录（`runs/*.json`），新增独立的 `watcherLlmOutputSchema`（`status: 'noop' | 'digest' | 'actionable'`, `headline?`, `markdown?`, `candidateCards?`）校验单次 LLM JSON 输出。
4. **`attentionKindSchema` 增量扩展**（向后兼容）：新增 `'watcher_actionable'` 与 `'recap_conflict'`。
5. **`ExecutorRunRequest` / `ExecutorProbeResult` / `activityItemSchema` 扩展**：`ExecutorRunRequest` 新增可选 `accessMode?: SessionAccessMode`；`ExecutorProbeResult` 新增可选 `setupHint?: string`；`activityItemSchema` 新增可选 `rawExcerpt?: string`、`urlOrPath?: string`、`actor?: string`、`contentHash?: string`；`DafeiyuApiClient` 补齐 `put()` 与 `delete()` 方法。
6. **`SourceAdapter` 接口向后兼容扩展**：
   - 新增可选 `detect?(config?: Record<string, unknown>): Promise<{ available: boolean; path?: string; reason?: string; setupHint?: string }>`
   - `collect` 参数新增可选 `since?: string`、`signal?: AbortSignal`。
7. **`TemplateDefinition` 新增可选字段**：`defaultSources?: WatcherInstance['sources']`、`defaultTriggers?: Array<'schedule' | 'agent_idle' | 'file_burst'>`、`defaultCooldownMinutes?: number`。

---

## 6. 核心模块设计

### 6.1 脱敏管道与 30 天活动池（`src/host/redaction.ts`, `src/host/activity-pool.ts`）
- **脱敏**：在**写盘与入 LLM 前**对 `ActivityItem` 的 `title`、`summary`、`rawExcerpt` 及 `metadata` 中所有字符串值递归脱敏。内置规则：PEM 私钥块、`sk-*`、`gh[pousr]_*`、`AKIA*`、`AIza*`、`xox[baprs]-*`、`Authorization: Bearer ...`、`Basic ...`、常见敏感键值赋值（`password`/`passwd`/`secret`/`api_key`/`access_token`/`refresh_token`/`client_secret`/`cookie`/`private_key`）。替换值统一为 `[REDACTED]`。
- **用户自定义正则安全护栏**：长度 `<= 200`，拒绝明显嵌套量词（如 `(a+)+`），保存设置时校验，运行期 `try/catch` 兜底。
- **排除规则**：支持按会话 ID 精确匹配、规范化路径前缀、仓库名 `owner/repo` 与轻量 glob（`*` / `**` / `?`）。
- **活动池去重与保留**：按配置 IANA 时区将 `item.timestamp` 映射到 `YYYY-MM-DD.jsonl`；计算 `contentHash = sha256Hex(`${title}\n${summary}\n${rawExcerpt ?? ''}`)`；去重键 `${sourceRef}|${timestamp}|${contentHash}`。按日期文件串行化写入（读现有键集 → 追加未出现行 → 临时文件原子替换或逐行安全追加）。维护定时任务清理早于 `retentionDays.activity`（默认 30 天）的 `YYYY-MM-DD.jsonl` 文件。
- **硬隐私总闸 `collectSources()`**：
  - 仅执行 `settings.enabledSources[sourceId] === true` 的源；关闭的源直接跳过（不读盘、不启进程、不改游标）。
  - 共享采集（手动扫描、`dot-companion`、`daily-recap` 及所有 `sources: 'all-enabled'` 分身）统一使用 `scopeKey = 'global'` 写入活动池（避免重复解析同一份日志）；**消费水位解耦** `[我们的决定]`：每个非 `daily-recap` 的 `all-enabled` 分身在 `source_cursors` 中维护独立的活动池消费水位 `pool:watcher:<id>`（`{ lastDate, seenKeys: 最近 2000 条, updatedAt }`），运行时先触发一次 `global` 增量采集，再从活动池读取本分身尚未消费的条目——因此手动扫描或 `daily-recap` 推进 `global` 游标**绝不会**饿死 `dot-companion`（即便在 `agent_idle` 下）。
  - `POST /__dafeiyu/sources/scan` 与 `dafeiyu_scan_history` **严格为 0-token 快速采集**（只写活动池并返回各源 `{ collected, deduplicated, error? }`，不调 LLM、不建卡片）；`任务卡片` Tab 提供「立即扫描」（0-token）与「立即巡检」（调用 `dot-companion` 提炼候选卡片）或扫描后在提示条提供一键「运行巡检」。
  - 游标 key 为 `${sourceId}:${scopeKey}`；单源异常仅写 `lastError`、不推进游标、不阻断其他源。

### 6.2 五个内置只读 `SourceAdapter`（`src/host/sources/`）
1. **`dsh.ts`**：通过 `ctx.sessionQuery`（回退 `ctx.sessionPersistence`）列举最近会话（默认 `limit = 20`）；跳过所有 `segments` 表中的 `sessionId`、`task_runs` 中的 `externalRef`，以及 `origin === 'subagent' | 'side'`。游标 `Record<sessionId, { lastSeq: number; updatedAt: string }>`。读取 `seq > lastSeq` 的用户/助手文本事件（单会话摘录上限 `1200` 字符）。
2. **`agy.ts`**：根目录默认 `~/.gemini/antigravity/brain`（可由 `sourceConfigs.agy.rootDir` 覆盖）。按目录 `mtime` 降序扫描前 `limit`（默认 20）个子目录，跳过无 `.system_generated/logs/transcript.jsonl` 者及任何匹配 `task_runs.externalRef`（含在途外部运行集合）的会话 ID（防自回声）。按**字节偏移**增量读取（若文件变小则归零重读），以第一条 `USER_INPUT`（`source === 'USER_EXPLICIT'`）确认非子代理并取首行作标题；仅采集 `USER_INPUT.content` 与 `!tool_calls && typeof content === 'string'` 的 `PLANNER_RESPONSE.content`。绝不读取 `.db` 文件。
3. **`codex.ts`**：根目录默认 `~/.codex`（可由 `sourceConfigs.codex.rootDir` 覆盖）。读取 `session_index.jsonl` 建立 `id -> thread_name` 映射；递归扫描 `sessions/**/*.jsonl` 按 `mtime` 降序取前 `limit`（默认 20）个文件，按字节偏移增量读取。读 `session_meta` 跳过 `parent_thread_id` 非空的子代理，以及 `id`/`session_id` 命中 `task_runs.externalRef`（含在途外部运行集合）的大肥鱼自有 Codex 任务（防自回声）；提取 `response_item(type='message', role='user'|'assistant')` 文本块及 `event_msg(task_started/task_complete)`（附 `last_agent_message`）。
4. **`github.ts`**：经 `SubprocessRunner` 调用已登录的 `gh` CLI（支持 `sourceConfigs.github.ghPath`），**仅允许只读命令**（`gh auth status`、`gh api` GET 端点，如 `user`、`users/{login}/events`、`search/issues` 拉取 PR/Issue/Review）。支持 `allowRepos` / `denyRepos`。可选 `includeLocalUnpushed: true`（在 `allowlistRoots` 的 Git 目录下执行 `git log --branches --not --remotes --oneline -n 20`）。未登录或未装 `gh` 时 `detect()` 返回 `setupHint: 'Run gh auth login'`，`collect()` 温和报错不中断其他源。
5. **`folder.ts`**：递归扫描 `sourceConfigs.folder.dirs`（最大深度默认 4，忽略 `.git`/`node_modules`/`dist`/`lib`/`coverage`），仅读 `.md`/`.txt`/`.jsonl`（单文件上限 `512 KiB`）。游标 `Record<absPath, { mtimeMs, size, hash }>`，仅当内容 `sha256` 变更时产出新 `ActivityItem`。

### 6.3 事件触发检测器（`src/host/triggers.ts`）
仅在 Owner 持有租约期间运行；失去租约或 `stop()` 时立即关闭所有 `FSWatcher` 与定时器。
- **`agent_idle`（其他 Agent 活跃对话停下）**：
  - `dsh`（需 `enabledSources.dsh === true`）：监听 `session/event`；当非大肥鱼会话出现 `turn/end` 时，为其启动 `agentIdleDebounceSec`（默认 `45s`）定时器（若期间收到 `turn/start` 则重置/取消），到期触发 `{ kind: 'agent_idle', sourceId: 'dsh', refId: sessionId }`。
  - `codex`（需 `enabledSources.codex === true`）：每 `15s` 对最近 5 个 `rollout-*.jsonl` 执行 `fs.stat`（启动首轮只记录基线 `size`/`mtimeMs`，避免历史旧会话误报）。发现 `size` 增长时标记为活跃并仅读新增尾部：若看到 `task_complete` 则 `15s` 后触发；否则当连续 `agentIdleDebounceSec`（`45s`）不再增长时触发（跳过子代理）。
  - `agy`（需 `enabledSources.agy === true`）：同样每 `15s` `fs.stat` 最近 5 个 `transcript.jsonl`（跳过基线与子代理）；发现增长后在停止增长满 `agentIdleDebounceSec`（`45s`）时触发。
- **`file_burst`（工作区大量文件变更）**：
  - 监听目录为 `proactive.watchedRoots ?? allowlistRoots`，强制剔除 `$DSH_HOME/dafeiyu` 及其子路径。
  - Windows / macOS 使用 Node 22 原生 `fs.watch(root, { recursive: true })`；Linux 或 `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` 回退每 `30s` 轻量 `fs.stat` 扫描（深度 `≤ 5`，单根上限 `5000` 条）。
  - 忽略列表：`.git`、`node_modules`、`dist`、`lib`、`build`、`coverage`、`.next`、`.turbo`、`.cache`、`target`、`*.tmp`、`*.log`、`*.swp` 及用户追加项。
  - 在 `fileBurstWindowSec`（`300s`）滑动窗口内累计去重相对路径；数量 `>= fileBurstThreshold`（`10`）时启动/重置 `fileBurstDebounceSec`（`45s`）尾随去抖定时器；到期触发 `{ kind: 'file_burst', root, fileCount, sampleFiles: 前 12 个路径 }` 并清空该根计数。
  - 若 `file_burst` 触发时用户未启用任何聊天源，仍允许仅携带 `{ root, fileCount, sampleFiles }` 摘要唤醒订阅了 `file_burst` 的分身（不读取任何未开启源的对话）。
- **冷却与合并** `[我们的决定]`：`cooldownMinutes`（默认 `20m`）**仅作用于事件触发（`agent_idle` / `file_burst`）**，**不**延迟定时 `cron`/`rrule`/`interval` 任务（避免 21:55 的 `dot-companion` 挡住 22:00 的 `daily-recap`）；冷却门控**整个事件触发运行**（省掉 LLM 调用而非仅静音通知），冷却期内新事件最多保留 1 条 `pendingEvent` 于冷却结束后合并触发。`agent_idle` 同样排除 `task_runs.externalRef` 与在途外部运行 ID。免打扰时段内不唤醒 `Steward`，仅入 `deferred_notifications`（待出免打扰后合并汇报）。

### 6.4 内部持久化调度器（`src/host/scheduler.ts`）
- 纯 JS 实现（零外部依赖）：
  - `interval`：支持 `30m` / `2h` / `1d` / `60s` 或纯毫秒数字字符串（下限 `60_000ms`），支持 `±jitterPercent`（默认 `10%`）。
  - `cron`：5 段 Vixie（分 时 日 月 周），支持 `*`、`,`、`-`、`*/n`，基于 `Intl.DateTimeFormat` 在指定 IANA 时区逐分/跳跃推进求解下一个未来时间点。
  - `rrule`：RFC 5545 常用子集（`FREQ=HOURLY|DAILY|WEEKLY`、`INTERVAL`、`BYDAY`、`BYHOUR`、`BYMINUTE`、`UNTIL`、`COUNT`）。
- 每 `15s`（`unref()`）检查一次所有 `mode !== 'off'` 且含 `'schedule'` 触发器的分身：
  - 若 `now >= nextRunAt`：先推进并持久化下一个严格未来的 `nextRunAt`（保证重启后**最多补跑 1 次**），再提交给 `WatcherRunner`。
  - 若该分身正在运行：置 `pendingCoalesced = true` 跳过并发；运行结束后最多合并补跑 1 次。
- 同时负责在脱离 `quietHours` 时将 `deferred_notifications` 中未投递项合并为 1 条简洁消息投递并标记 `deliveredAt`，以及定时清理过期 `activity/*.jsonl`。

### 6.5 Watcher `1A` 管线与内置模板（`src/host/watchers.ts`, `src/host/templates.ts`）
- **独立并发池**：最多 **2** 个 `Watcher` 并发，与 `TaskManager`（`3+1`）完全隔离。
- **执行步骤**：
  1. 校验租约、`!stopped`、模式（手动触发 `off` 时临时以 `observe` 预览执行，不改持久化 `mode`）、预算（自动触发时检查 `autonomous` 桶及 `watcher.budget.maxDailyTokens` 与 `autonomousDailyTokenCap`；手动触发允许通过但标记超额）。
  2. 收集输入：若为 `writeDailyRecap`（如 `daily-recap`），默认 `date` 取配置时区的**当天**；若 `date === today` 先做一次 `global` 增量采集，再读取 `activity/YYYY-MM-DD.jsonl`（历史日期无文件则返回 `409 activity_expired`）；若为其他 `sources: 'all-enabled'` 分身，先触发一次 `global` 增量采集再按该分身 `pool:watcher:<id>` 水位读取未消费条目（附加 `file_burst` 载荷）；若为带自定义 `config`/`exclude` 的分身，走 `scopeKey = 'watcher:<id>'` 独立 `collectSources()`。
  3. **零 LLM 短路**：无新活动条目、无 `file_burst` 载荷、且非 `force` / `allowEmptyRun` → 记 `lastStatus: 'noop'`、消耗 0 token、结束。
  4. 单次结构化 LLM 调用（`ctx.llm.prepareCall` + `prepared.stream`，模型解析顺序：`watcher.model` → `settings.models.handoff` → `settings.models.primary` → `ctx.agentDefaultModel?.currentSelection?.()`，失败按 `settings.models.fallbacks` 轮试），超时 `watcher.budget.maxWallMsPerRun`（默认 `180_000ms`）。解析严格 JSON 信封：
     `{ status: 'noop' | 'digest' | 'actionable', headline?, markdown?, candidateCards?: Array<{ title, description, priority?, sourceRef?, suggestedEngine?, tags? }> }`；解析失败重试 1 次 schema 修复提示。
  5. 记账与熔断（`daily_budgets`）`[我们的决定]`：
     - `autonomousTokens` 计入所有自动与手动 `Watcher` 运行（含 `watcherTokens[id]`）及后台交接摘要；达 `80%` 设 `softWarned`、达 `100%`（`cap > 0`）设 `tripped` 并开 `AttentionItem(kind='budget_tripped')`，暂停**自动定时 Watcher、事件触发 Watcher 及 `system` 发起的 `readonly` `TaskRun`**（用户对话、用户派活、手动「立即运行/扫描/重生成」仍可用并展示提示条）。
     - `interactiveTokens` 计入用户发起的 `TaskRun`（及 `turn/end` 若携带 `usage` 时的交互式 Steward 轮次；仅统计展示，不熔断）。
     - `autonomousMissingUsageRuns`（与 `budget.tripped` **独立**）计入 `origin === 'system'` 且 `usage === null` 的 `TaskRun`（如本地 `codex` CLI `readonly`）；达上限（默认 `20`）时仅阻止新的此类 `system` `TaskRun`，不影响有真实 `TokenUsage` 的 Watcher。
     - 回退链耗尽后记失败：`consecutiveFailures >= 3` 或明确 `auth`/`quota` 错误 `1` 次 → 若为 `auto` 自动降级为 `observe` 并开 `AttentionItem(kind='watcher_demoted')`。成功则清零 `consecutiveFailures`。
  6. 落盘产物：
     - 写 `watchers/<id>/runs/YYYY-MM-DD-<runId>.json`。
     - `writeDailyRecap` 且有 `markdown`：自动运行遇到 `userEdited === true` 的同日复盘时**不覆盖**（记 `wouldDo` 与 `AttentionItem(kind='recap_conflict')`）；手动重生成未传 `confirmOverwrite: true` 返回 `409 recap_user_edited`，传入后先备份到 `recaps/.snapshots/YYYY-MM-DD-<ts>.md`。原子写 `recaps/YYYY-MM-DD.md` 并更新 `recaps` 表。
     - `createCandidateCards`：跳过 `dismissed_refs` 中已忽略的 `sourceRef` 及已有未终结 `TaskCard.sourceRef`，创建 `status: 'candidate', isCandidate: true, origin: 'watcher'` 卡片。
  7. **`2A` 输出**：`observe`（含 `off` 手动预览）不触发 `Sink` 与唤醒，写入 `wouldDo` 并设 `lastStatus: 'observed'`；`auto` 经 `SinkDispatcher` 投递并设 `lastStatus: 'ok'`。
- **内置模板**：
  1. `daily-recap`（每日复盘官）：`cron: '0 22 * * *'`，`sources: 'all-enabled'`，`triggers: ['schedule']`，`writeDailyRecap: true`，`createCandidateCards: true`，`notifyOn: 'actionable'`。首次 M2 启动自动种子实例化为 `mode: 'observe'`。
  2. `dot-companion`（大肥鱼主动巡检）：`interval: '2h'`，`sources: 'all-enabled'`，`triggers: ['schedule', 'agent_idle', 'file_burst']`，`cooldownMinutes: 20`，`createCandidateCards: true`，`notifyOn: 'actionable'`。Prompt 采用 Dot 风格（温暖、简短、只挑 1–3 件具体事项问进展与「要不要推进 XXX」，绝不堆砌日志）。首次 M2 启动自动种子实例化为 `mode: 'observe'`。
  3. `repo-watcher`（仓库/目录观察员）：`interval: '60m'`，供用户从模板新建。
  4. `blank-watcher`（空白全天候模板）：`interval: '60m'`，供用户自定义。
- **一键开启主动搭子（`POST /__dafeiyu/sources/enable-proactive`）与引导联动**：
  - 用户显式点击（或在引导页勾选 ≥ 1 个数据源完成 `POST /__dafeiyu/onboard`）后：开启所选 `sources`（默认 `['dsh', 'agy', 'codex']`）、设 `proactive.enabled = true`、将 `dot-companion` 升为 `auto`（记审计）、若当前活跃 `StewardSegment` 为 0 轮空白且 `greetOnFirstEnable` 为真，则异步发起一次首次扫描并调用 `greetSteward({ scan: true, force: true })` 发出 Dot 式开场问候（离开空白 `hero` 页，直接露出顶部标签栏）。
  - **0 轮已引导用户的入口** `[我们的决定]`：当 `isOwner && !isArchived && displayedSegment.turnCount === 0 && enabledSourceCount === 0 && !dismissedInSession` 时，`conversation.input.dock`（`SegmentBar`）渲染一行克制的「开启 DSH / AGY / Codex 主动巡检」引导条；一旦开启或发出第 1 条消息即永久隐藏，正常聊天时仍返回 `null`。
  - **`POST /__dafeiyu/steward/greet`**：请求 `{ scan?: boolean, force?: boolean }`，返回 `{ status: 'sent' | 'skipped_busy' | 'skipped_quiet_hours' | 'no_active_segment' }`。非 `force` 时遵守 `quietHours` 及最近轮次冷却；`scan !== false` 时先执行一次 0-token `global` 采集；经 `deliverMessage(..., { origin: 'system', wake: true })` 发送近期摘要与 Dot 问候提示词（无活跃段或正在生成时分别返回对应状态）。
  - **自动分段轮换接力** `[我们的决定]`：因 `agent.inject()` 为 `role: 'user'` 且可能缓存在内存队列中，切段到 `#N+1` 后若 `proactive.enabled` 且带 `handoffMarkdown`，在非免打扰时段 best-effort 发起一次简短 `deliverMessage(..., { origin: 'system', wake: true })`（要求用 1–2 句自然衔接 `handoff.oneLine`）；失败不阻塞轮换，回退到大肥鱼专属空白欢迎头。

### 6.6 三个内置 `SinkAdapter`（`src/host/sinks/`）与免打扰语义
- **`panel.ts`**：
  - `digest`：仅更新面板/柔和浅点（**不唤醒** Steward，**不**写入 `deferred_notifications`）。
  - `actionable` / `task.failed` / `attention.opened`：对于 **`dot-companion`** 的 `actionable`，直接唤醒 Steward 并在 `任务卡片` 生成 `candidate` 卡片，**不**额外创建常驻 `AttentionItem`（避免每次友好问候都挂一条需手动关闭的侧栏小红点）`[我们的决定]`；其他分身的 `actionable` 创建 `AttentionItem(kind='watcher_actionable')`。当 `notifyOn === 'always'` 或 `actionable` 匹配时：非免打扰时段经 `enqueueInput(..., { wake: true, origin: 'system' })` 唤醒；**处于 `quietHours` 时不立即调用 `enqueueInput`**，改为写入 `deferred_notifications`（`wakeSteward: true`），待出免打扰后由调度器合并为 1 条消息唤醒并标 `deliveredAt`。
  - `task.completed`：统一迁入 `SinkDispatcher`——`origin === 'user'` 时唤醒（免打扰时入 `deferred_notifications(wakeSteward: true)` 且不立即投递）；**日间非唤醒事件**（如 `system` `task.completed`）仅立即 `enqueueInput(..., { wake: false, origin: 'system' })`，**不**写入 `deferred_notifications`（彻底消除重复投递；同步更新 `tests/http-tools.test.ts:1014-1035` 原 M1 断言）。
  - `quietHours` 范围：仅延迟 Steward 唤醒与 `panel` 通知（`recaps/`、`markdown-export`、`webhook` 仍按时执行）；单分身 `schedule.quietHours` 若配置则**覆盖**全局 `settings.quietHours`。
- **`markdown-export.ts`**：校验 `config.targetDir` 为绝对路径且不指向 `$DSH_HOME` 配置/敏感根目录；`recap.written` 原子覆盖 `<targetDir>/YYYY-MM-DD.md`；`watcher.output` 原子写 `<targetDir>/watchers/<watcherId>/YYYY-MM-DD-<runId>.md`。
- **`webhook.ts`**：校验 `config.url` 仅允许 `http:`/`https:`；若有 `credentialRef`，经 `ctx.credentials.resolve(ref)` 注入 `config.headerName ?? 'Authorization'` 请求头；`POST` JSON `SinkEvent`，`10s` 超时，对网络错 / `429` / `5xx` 最多重试 2 次（`500ms` / `1500ms`）。凭据绝不打印或返回客户端。
- **`dispatcher.ts`**：按 `watcher.sinkBindings`（或非分身事件的 `settings.globalEventRoutes`）分发；内置 `panel` 始终参与分身/任务 UI 通知；单 `Sink` 失败记录错误，不阻断其他 `Sink`。

### 6.7 跨引擎执行器（`src/host/executors/`）
- 复用 `TaskManager` 现有 `3+1` 并发池与 `ExecutorAdapter` 注册表，启动时在 `DafeiyuService` 同时注册 `dsh`、`codex`、`agy`。
- **`codex-executor.ts`**：
  - `probe()`：优先检查 `settings.enginePaths.codex` 或 `PATH` 中的 `codex`（`--version`，`5s` 超时）；若无则检查 `ctx.subagents?.getProvider?.('codex')`。缺失时返回带 `setupHint` 的 `{ available: false }`。
  - `start(req)`：
    - 有本地 CLI 时经 `SubprocessRunner` 非交互调用 **`['codex', 'exec', '--json', '--sandbox', tier === 'workspace-write' ? 'workspace-write' : 'read-only', '--cd', req.cwd, '-']`**（prompt 经 `stdin` 写入并关闭，绝不经 shell 拼接）；解析 JSONL 事件流提取 `thread_id` 存入 `task_runs.externalRef`（并登记到内存 in-flight 集合供 `codex.ts` / `agent_idle` 实时去重防自回声），拼接最终回复文本（若自定义 shim 未输出 JSONL 则回退纯文本 stdout）。
    - 无本地 CLI 但 `ctx.subagents.getProvider('codex')` 存在时：因 `SubagentProvider` 不暴露运行时 `permissionMode`，为防权限提升 `[我们的决定]`，**禁止** `system` 轮次与 `readonly` 降级调用；仅当 `req.origin === 'user' && req.accessMode === 'danger-full-access'` 时允许经 `startActivation({ delivery: 'caller' })` 执行。
    - 其余情况返回 `engine_unavailable` + `setupHint`。输出落盘 `runs/<id>.md`，`usage: null`（`system` 轮次计入 `autonomousMissingUsageRuns`）。
- **`agy-executor.ts`** `[我们的决定]`：
  - `probe()`：**`available` 仅当 `ctx.subagents?.getProvider?.('acp')` 存在时为 `true`**（确保 `probe()` 与 `start()` 严格一致）；同时辅助探测 `settings.enginePaths.agy` / `PATH` `agy` 以在 `reason` / `setupHint` 中给出精确指引（例如「检测到 CLI 但未启用 `@deepseek-ai/dsh-subagent-acp`」），并注明「不影响 AGY 历史对话读取与 DSH/Codex 调度」。
  - `start(req)`：M2 **不手写独立 ACP JSON-RPC 客户端**——仅经 `ctx.subagents.startActivation({ provider: 'acp', delivery: 'caller', ... })` 执行，且因无法在运行时验证 `acp` 插件的 `permission` 配置，**禁止 `system` 轮次调用**；移除 `src/host/tasks.ts:490` 中 M1 遗留的 `agy` 硬拦截。
  - 权限门禁：在 `TaskManager.dispatchTask` 中，非完全访问模式下 `agy` 的 `workspace-write` 需先经 `AttentionItem(kind='approval')` 作为显式确认/审计门禁（实际写权限仍受宿主 `dsh-subagent-acp` 的 `permission` 配置约束）；`codex`/`agy` 派发前均先 `probe()`，不可用时开 `AttentionItem(kind='engine_unavailable')`。

### 6.8 Steward 工具与 HTTP API
- **新增 5 个 Steward 工具**（[tools.ts](../../../src/host/tools.ts)，仅对活跃 `StewardSegment` 可用）：
  - `dafeiyu_list_watchers`（只读，`system` 允许）
  - `dafeiyu_read_recap`（只读，`system` 允许）
  - `dafeiyu_scan_history`（0-token 只读采集，`system` 允许）
  - `dafeiyu_run_watcher`（`system` 轮次在 `Sentinel` `tools/pre-execute` 中**硬拒绝**，防间接注入引发唤醒死循环或外部 Webhook 滥用 `[我们的决定]`）
  - `dafeiyu_set_watcher_mode`（`system` 轮次**硬拒绝**升为 `auto`；`user` 轮次在非完全访问模式下升为 `auto` 创建 `AttentionItem(kind='watcher_auto_upgrade')`，用户批准该 `AttentionItem` 后实际翻转为 `auto`）
  - `POST /__dafeiyu/watchers` 新建分身若请求 `mode: 'auto'`：非完全访问模式下先以 `mode: 'observe'` 创建并自动开 `AttentionItem(kind='watcher_auto_upgrade')`（返回 `{ watcher, pendingUpgradeAttentionId }`）；完全访问模式下直接允许 `auto`。
  - 从 [prompts.ts](../../../src/host/prompts.ts) 移除 `dafeiyu_propose_habit` 引用，并补充 Dot 风格主动跟进说明（简短自然、一次只问 1–3 件、尊重忽略记录）。
- **新增 HTTP 路由**（[http.ts](../../../src/host/http.ts)，统一 `auth: 'required'`，变更类校验 `X-Dafeiyu-CSRF: 1` 与 Owner 租约；注：`POST /__dafeiyu/tasks/:id/accept` 与 `dismiss` 在 M1 已存在，`http.ts:646-656`，直接复用）：
  - `/__dafeiyu/sources`（`GET`）、`/__dafeiyu/sources/scan`（`POST`）、`/__dafeiyu/sources/enable-proactive`（`POST`）
  - `/__dafeiyu/engines`（`GET`）
  - `/__dafeiyu/templates`（`GET`）
  - `/__dafeiyu/watchers`（`GET`/`POST`）、`/__dafeiyu/watchers/:id`（`PATCH`/`DELETE`）、`/__dafeiyu/watchers/:id/run`（`POST`）、`/__dafeiyu/watchers/:id/runs`（`GET`）
  - `/__dafeiyu/recaps`（`GET`）、`/__dafeiyu/recaps/:date`（`GET`/`PUT`）、`/__dafeiyu/recaps/:date/regenerate`（`POST`）、`/__dafeiyu/recaps/:date/export`（`POST`）
  - `/__dafeiyu/sinks`（`GET`）、`/__dafeiyu/sinks/connections`（`GET`/`POST`）、`/__dafeiyu/sinks/connections/:id`（`PATCH`/`DELETE`）
  - `/__dafeiyu/budget`（`GET`）
  - `/__dafeiyu/steward/greet`（`POST`）

### 6.9 客户端 UI 升级（`src/client/`）
所有动态 `conversation.view` Tab 仍仅在当前会话为大肥鱼 `StewardSegment` 时注册（普通会话零污染）：
1. **`任务卡片`（`order: 20`，重做为「刷过的视频」风格）**（[tasks-view.ts](../../../src/client/tasks-view.ts) + [styles.ts](../../../src/client/styles.ts)）：
   - 顶部第 1 行：主筛选胶囊（`全部` / `候选` / `进行中` / `待拍板` / `已完成`，选中态细描边加粗），紧跟淡色 `共 N 条`，右侧轻按钮「立即扫描」（0-token）、「立即巡检」、「新建卡片」。
   - 顶部第 2 行：柔和无边框次级文本筛选（来源/引擎：`全部 / DSH / AGY / Codex / 手动`；优先级：`高 / 中 / 低`）。
   - 若所有数据源均未开启，在 `任务卡片` 页（以及 0 轮空白会话的 `conversation.input.dock`）展示一条克制的一键引导横条「开启 DSH / AGY / Codex 主动巡检」。
   - 主体：自适应多列轻网格（`repeat(auto-fill, minmax(260px, 1fr))`，宽松行列间距，底部预留 `140px` 给原生悬浮输入框）。卡片常态无重边框、悬停柔和抬升底色；展示加粗 2 行截断标题、可选 1 行进度摘要、单行淡色元信息 `YYYY-MM-DD · 来源/引擎 · 状态` + 柔和 `color-mix()` 色块小标签（`codex`/`agy` 附「外部沙箱」小标）。
   - 点击卡片打开 `.dfy-modal` 详情弹窗，展示完整描述、最新执行输出、待答问题回复框与操作按钮（候选：`采纳` / `忽略且不再提示`；常规：`派发` / `重试` / `取消` / `标为完成` / `设跟进时间`）。
2. **`全天候分身`（`order: 30`）**（`src/client/watchers-view.ts`）：展示 `每日复盘官`、`大肥鱼主动巡检` 及新建分身；支持三态切换 `关闭 / 试运行 / 自动`（非完全访问升级 `auto` 时提示待确认 `AttentionItem`）、立即运行、新建（从模板）、编辑（定时表达式、`triggers` 勾选、冷却、`PROMPT.md`、`sinkBindings`）、查看运行记录与 `wouldDo`。
3. **`复盘`（`order: 40`）**（`src/client/recaps-view.ts`）：左栏日期列表（带已编辑标记与条数）、右栏 Markdown 文本与来源统计胶囊、编辑/保存（后端写 diff）、立即生成/重生成（`userEdited` 弹确认框，超 30 天置灰提示）、导出到指定 `markdown-export` 连接。
4. **`设置`（[settings-section.ts](../../../src/client/settings-section.ts)）**：新增数据源（开关/路径/排除/自定义脱敏正则/检测/立即扫描）、主动唤醒与事件触发参数、引擎探测与 `enginePaths`、命名 Sink 连接与全局事件路由、今日预算只读条。
5. **`引导页`（[onboarding.ts](../../../src/client/onboarding.ts)）**：增加可选的 DSH / AGY / Codex 只读数据源复选框（默认不勾选）。
6. **大肥鱼专属空白欢迎头**：仅在 `isSteward` 时动态注册 `conversation.hero.brand.mark`（渲染 `WhaleBrandIcon`）与 `conversation.hero.headline`（替换为「大肥鱼」）。
7. **双语齐备**：`locale/en.json`、`locale/zh.json` 与 `src/client/api.ts` `FALLBACK_EN`/`FALLBACK_ZH` 保持 key 100% 一致；全部样式沿用 DSH `0.3.0-rc.2` 真实 `--dsw-*` / `--dsh-*` 令牌。

---

## 7. 验收标准与验证计划

1. **类型、构建与卫生**：`pnpm check` 退出码 `0`；`lib/client.js` 不含 `dangerouslySetInnerHTML`、`dsh-client-ui-primitives`、`zod`、`node:`；`styles.ts` 零字面量颜色与旧版系统色；`pnpm-lock.yaml` 零原生 C++ 编译依赖；`npm pack --dry-run` 仅包含发布文件。
2. **向后兼容**：现有 M1 结构的 `dafeiyu_v1.json` 无需修改即可通过 `pluginMetaSchema` 校验并启动，自动种子出 `daily-recap` 与 `dot-companion`（均为 `mode: 'observe'`）。
3. **隐私与脱敏**：全部 5 个源默认关闭时，`collectSources()` 与事件触发器零读取；开启后样本 PEM / `sk-*` / `ghp_*` / `Bearer` / `api_key=` / 自定义正则在落盘 `activity/*.jsonl` 与送入 LLM 前 100% 脱敏；15:00 手动扫描不吞掉 22:00 `daily-recap` 数据。
4. **事件唤醒与防刷屏**：
   - `dsh` / `codex` / `agy` 模拟活跃→停止后按去抖触发 `agent_idle`（启动基线旧文件、子代理、大肥鱼自身会话均不误报）。
   - `file_burst` 在窗口内累计 `>= 10` 个非忽略文件且静默 `45s` 后触发（忽略 `node_modules`/`.git`/`$DSH_HOME/dafeiyu`）；冷却期内合并为最多 1 次；免打扰时段进入 `deferred_notifications` 并在结束后合并投递。
5. **调度器与 `Watcher` `1A`/`2A`**：`cron`/`interval`/`rrule` 正确计算 IANA 时区下次时间；错过多次仅补跑 1 次；并发重入合并最多 1 次；无新活动时零 LLM 调用（`noop`）；`observe` 下外部 `Sink` 与唤醒零触发且记入 `wouldDo`；连续 3 次失败或 1 次 `auth`/`quota` 失败自动降级 `observe`；`system` 轮次无法将 Watcher 升为 `auto` 或派发 `workspace-write`。
6. **复盘与 Sink**：`PUT /recaps/:date` 写 diff 并标 `userEdited: true`；再次重生成未带 `confirmOverwrite: true` 返回 `409`，带上后先写 `.snapshots/` 再覆盖；超 30 天无活动文件禁用重生成；`markdown-export` 同日原子覆盖；`webhook` 从 `ctx.credentials` 注入鉴权头且超时重试，不泄露密钥。
7. **跨引擎降级**：未安装 `codex`/`agy` CLI 或未挂载 `acp` subagent 时，`probe()` 返回友好 `setupHint` 且不阻断历史读取与 DSH 调度；`codex` 本地 CLI mock 验证按 `readonly`/`workspace-write` 传正确 `--sandbox` 参数并通过 stdin 传 prompt。
8. **Dot 体验与 UI 验收**：一键开启后发出首条开场消息并露出 `对话 | 轨迹 | 任务卡片 | 全天候分身 | 复盘`；`任务卡片` 呈现「刷过的视频」风格多列网格与筛选（在无头 Chrome 中目视检查深浅模式，最终实机渲染需用户在 DSH Desktop 中确认）。

---

## 8. 交由实现者决定的细节（Left to the Builder）

- 内部模块拆分粒度与纯 JS 辅助函数细节（如 `cron`/`rrule` 解析器内部实现、简洁 unified diff 文本生成、glob 转正则）。
- `daily-recap` / `dot-companion` / `repo-watcher` / `blank-watcher` 默认 `PROMPT.md` 的具体中英文措辞（需满足 §6.5 结构化 JSON 信封与 Dot 风格约束）。
- 卡片网格细节间距、动画时长与响应式断点微调（须严格使用 DSH `0.3.0-rc.2` 真实 `--dsw-*` / `--dsh-*` token）。
