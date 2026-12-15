# 「大肥鱼（dsh-dafeiyu）」设计文档

> **文档状态**：已完成独立 Builder Check 审阅与修订（待用户最终批准）  
> **日期**：2026-12-15  
> **体量评估**：完整项目（分 M1 / M2 / M3 三个可独立交付的里程碑）  
> **前置调研**：[2026-12-15-always-on-dsh-plugin-research.md](../../research/2026-12-15-always-on-dsh-plugin-research.md)  
> **标记约定**：凡标注 **`[提案默认值]`** 的条目，代表用户未显式指定、由设计阶段做出的默认工程决断，审阅时可直接调整；其余核心方向均已由用户确认。

---

## 1. 意图与背景（Intent & Why）

DeepSeek Harness（`dsh`）拥有极强的插件化架构与 1.5 万+ 社区插件生态，但默认仍是一个**被动、多会话碎片化**的交互工具：用户要同时盯多个 DSH 会话、Antigravity（AGY）、Codex 和 GitHub 仓库，很难回答「今天到底干了什么、哪些事还没收尾、哪些后台任务需要我拍板」。与此同时，2026 年落地的闭源云端全天候产品（OpenAI Dots、Meta Muse、Claude Duet、Google Gemini Agent）虽然验证了「单一常驻入口 + 后台主动巡检 + 分级审批 + 长期记忆」的体验，却存在生态锁定、黑盒不可删记忆、共享额度消耗快、隐私争议以及无法触达本地私密开发环境的痛点。

**「大肥鱼（`dsh-dafeiyu`）」**是一款面向社区开源推广的 **DSH `0.3.x` 原生全天候个人助理插件**。它在 DSH 左侧栏提供一个温暖、直观的统一入口，用一条自动压缩、自动分段轮换的连续主会话承担**总管（Steward）**角色——同时充当**模板驱动的全天候分身（Watcher）工厂**与**跨引擎任务看板（DSH / AGY / Codex）**，在尊重隐私与预算底线的前提下，逐步根据用户喜好演化自身习惯。

核心设计哲学继承自 DeepSeek `dsh-superagent-prototype`：

> **占用最少人类注意力，提供最大价值；默认克制试运行，有事才敲门，一切记忆与变更均可查、可改、可回退。**

---

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）

1. **统一常驻入口**：在 DSH 左侧栏全局导航区新增「大肥鱼」入口（配原创可爱鲸鱼娘矢量 SVG 图标），复用 DSH 原生对话界面，无需用户手动管理碎片化主会话。
2. **连续主会话生命周期**：主会话支持**自动拆分**（复杂/长耗时/跨引擎任务异步后台化，不阻塞对话）、**自动压缩**与**自动 new 分段轮换**（携带结构化交接快照，可随时翻看历史分段）。
3. **跨引擎调度与任务卡片管理**：通过统一抽象调度 **DSH / Codex / AGY** 任务，持久化为**任务卡片（TaskCard）**，追踪状态、结果、错误与主动跟进。
4. **本地多源历史只读采集与每日复盘**：在 Host 侧确定性读取（并脱敏）**AGY / Codex / DSH / GitHub**（及通用本地目录），自动提炼候选任务卡片，并生成可编辑的每日总结（`DailyRecap`）。
5. **通用模板化的多全天候分身**：内置「每日复盘官」「仓库/目录观察员」「空白模板」，支持用户按统一模板自定义多个独立全天候分身（`Watcher`），各自配置数据源、作息、模型、预算与输出路由，并支持模板导入导出。
6. **可审查的习惯演化**：基于显式纠正、日报手动修改与卡片/提案反馈，通过独立的周期习惯复盘任务生成面向 `HABITS.md` / `USER.md` / `MEMORY.md` 或 `watcher.yaml` 安全字段的 diff 提案，经用户确认后生效并支持一键回退。
7. **开源、零强耦合、安全可推广**：完全自包含，不硬编码个人目录或绑定私有知识库/特定 IM；提供清晰的 Cordis 扩展注册表（`Source` / `Sink` / `Template` / `Executor`）；默认 `observe` 试运行与 `Sentinel` 门禁。

### 2.2 非目标（Non-Goals · v1 明确不做）

1. **不做微信接入（v1）**：个人微信 iLink 或导出接入留待后续通过标准 `Source`/`Sink` 扩展实现；且本插件**永不**内置任何进程注入、内存读取或本地加密数据库解密代码。
2. **不强耦合任何私有知识库或特定 IM**：不绑定 `awiki` / Obsidian / 飞书 / 微信 / Telegram；仅提供通用 `markdown-export` 目录出口与 `webhook` 出口，供用户按需对接。
3. **不做后台自主改文件/跑命令的分身（v1）**：`Watcher` 严格限定为「Host 只读采集 → 单次结构化 LLM 分析 → Host 落盘/输出」；若发现需要动手的事项，只生成**候选任务卡片**交由用户/大肥鱼拍板后再派发执行。
4. **不做声明式外部事件订阅引擎（v1）**：`TaskCard` 的 `waiting_watch` 仅基于定时 `followUpAt` 唤醒重查（如「等 PR 合并自动唤醒」留待 v1.1+）。
5. **不做独立桌面壳 / 独立后台 Daemon CLI**：不 fork DSH，不单独打包 Electron/Tauri 应用，也不脱离 DSH 重写独立常驻守护进程（OS 级自启/Docker 模板仅作为后续可选文档或配套能力）。
6. **不做自绘聊天前端**：不重造 DSH 的输入框、Markdown 渲染、附件、审批弹窗或语音组件。
7. **不做拟人化陪伴/养成/好感度系统**：保持可爱、有亲和力的鲸鱼娘视觉与可自定义语气，但产品核心是严肃可信赖的事务统筹与全天候代理。
8. **不做多 Bot 自由群聊组织**：采用「1 个大肥鱼总管 + N 个后台模板分身」的星型结构，不重造 `DS-Bot` 的 Slack 式多 Bot 群聊。
9. **不强绑外部向量数据库或云端服务**：所有状态纯本地可离线检查。

### 2.3 反目标（Anti-Goals · 即使技术跑通也视为失败）

1. **静默偷扫磁盘**：未经用户显式勾选开启，擅自读取 AGY / Codex / DSH / GitHub / 本地目录。
2. **垃圾刷屏**：无事可报的心跳或巡检向用户发送「一切正常」的通知或往主会话灌水。
3. **账单刺客**：无人值守陷入死循环、高频重试 429 或不断破坏 KV cache 导致费用失控。
4. **会话膨胀拖垮宿主**：高频 `Watcher` 巡检每次新建孤立 Session，污染侧栏并触发 DSH 内存泄漏与启动扫盘退化（见第 3 节 `C26`/`C27`）。
5. **跨任务上下文串扰与虚假安全**：让两个不同仓库的任务共享同一未隔离会话；或仅靠 prompt 嘱咐后台代理「别乱改/别乱读」而不做宿主层门禁。
6. **审批挂死或静默放行**：后台任务遇到 `ask` 审批时永久阻塞无提示，或超时后自动 `allow`；以及系统自动唤醒时因间接 Prompt Injection 自动派发写任务。
7. **静默修改习惯/越权自改**：未经用户确认篡改 `HABITS.md` / `MEMORY.md`，或通过习惯提案自我放宽权限/提高预算/切至 `auto`/新增外部出口。
8. **污染普通会话**：在用户自己新建的普通 DSH 会话中注入大肥鱼专属工具、提示词或顶部 Tab。

---

## 3. 约束与已核实的 DSH 平台事实

以下约束基于 2026-12-15 对 `deepseek-ai/deepseek-harness`（`v0.3.0-rc.2`）源码/文档及社区实测的核验：

| 类别 | 事实 / 约束 | 对设计的硬性影响 |
|---|---|---|
| **目标版本** | DSH `>=0.3.0-rc.1 <0.4.0` `[提案默认值]`，Node `>=22.19.0`（Desktop `0.3.0-rc.2` 内置 Node `24.22.3`），pnpm，ESM，MIT 协议。 | 全部宿主交互封装在单一 `dsh-adapter` 层，按运行时能力探测（feature detection）调用，显式声明 `engines.dsh` 与 `peerDependencies`。 |
| **宿主生命周期** | DSH Desktop 关闭窗口默认隐藏到系统托盘并继续运行 Host；`dsh web` 在进程存活期间运行。 | 不承诺「电脑关机也能跑」；依赖宿主存活 + 开机/重启补跑最近一次 + 崩溃状态对账。 |
| **单 `$DSH_HOME` 独占** | Desktop 与 CLI `dsh` 共享 `$DSH_HOME` 数据，但插件激活独立；`dsh-session-auto-resume`、`dsh-im-bundle` 与 `dsh-schedule` 均在每个共享 `$DSH_HOME` 的进程内独立运行，双进程会争抢锁或重复触发。 | 必须实现带 TTL 的**单主租约（`owner.lease`）**；从属进程进入 passive 模式，不跑调度、采集与派活。**所有定时调度由大肥鱼内部持久化调度器托管（仅在 Owner 进程运行）**，不镜像写入 `dsh-schedule`。 |
| **沙箱只限写、不限读** | DSH 默认 `workspace-write` 沙箱与 `headless` 预设不限制读取 `$DSH_HOME/sessions/**` 与用户主目录；`subagent` / `workflow-ptc` / `skill` / 沙箱外 MCP 可构成越权通道。 | **Host 侧确定性 TS 代码负责全部跨工具历史读取与脱敏**；`Watcher` 不持有任何文件/命令工具；`dsh` Worker 使用白名单专用 Preset 并经 `Sentinel` 拦截越界读。 |
| **长跑泄漏与启动扫盘** | 社区 `DS-Bot` 让步总账（2026-11-30，`C26`/`C27`）指出：`session-controller` 归档会话不释放内存中的 live Agent 实例（`agent/disposed` 不触发），且 `dsh-workspace` 启动期对含归档在内的全量磁盘 Session 串行 `realpath`/`stat`。 | **高频 `Watcher` 改为无 Session 模式**（直接调用 `ctx.llm` 完成单次结构化推理），从根上消灭 95% 的会话创建；低频 `TaskRun` 采用独立隔离 `subagent`/`side` 会话（隔离优先于盲目池化）+ 30 天归档清理策略；Pre-M1 spike 实测 `0.3.0-rc.2` 的 `dispose` 与 `ctx.llm` 能力。 |
| **HTTP 鉴权策略** | DSH `v0.2.2-rc.3+` 将注册到 `webServer` 的路由默认设为 `WebAuthPolicy: required`。 | 所有插件 HTTP 路由必须显式声明鉴权策略（数据与变更路由保持 `required` + 同源/CSRF 校验；不暴露匿名读写接口）。 |
| **Preset 可见性** | `@deepseek-ai/dsh-agent-preset` 仅暴露 `id` / `plugins` / `name` / `description` / `order`，无公开的「从选择器隐藏」字段。 | 专用 Preset 名称与描述需明确标注「大肥鱼内部专用，请勿手动选择」，并在工具/插件侧通过「是否属于大肥鱼登记 Session ID」进行强门禁，而非仅靠 Preset ID。 |
| **跨引擎子代理语义** | 官方 `@deepseek-ai/dsh-subagent-codex`（内置 native Codex payload，读 `~/.codex` 登录态）与 `@deepseek-ai/dsh-subagent-acp`（启动外部 ACP 子进程）均为**一次性文本任务（one-shot）**，运行在 DSH 进程外（不经过 `tools/pre-execute` / `approval/request`）。 | `CodexExecutor` 与 `AgyExecutor` 须在启动期探测可用性并优雅降级；多轮跟进通过携带上轮摘要的新 `TaskRun` 实现；外部引擎**明确不受 DSH 逐工具拦截**，依靠派发前门禁、可选 Git 快照与引擎自身沙箱兜底（UI 需清晰标注）。 |
| **UI 插槽与隔离** | 已核实插槽：`sidebar.panellist`、`sidebar.panel.trailing`、`main`、`conversation.view`、`conversation.header`、`conversation.input.dock`、`conversation.session.panel.section`、`settings.section`；`conversation.view` 可按当前激活会话动态注册与撤销；`ui-workspace` 会自动隐藏 `subagent` 与 `side` origin 会话。 | `conversation.view` 与 `conversation.session.panel.section` 仅在当前会话属于大肥鱼时动态挂载；退出到普通会话即撤销。 |
| **品牌与开源合规** | 侧栏及展示图标将以 MIT 开源发布。 | 鲸鱼娘图标必须为**完全原创矢量 SVG**（仅借鉴呆毛、荷叶边发箍、侧鱼鳍耳、圆眼等通用萌系元素风格），不得复制/描摹第三方受版权保护的插画或 `dsh-whale-widget` 原图。 |

---

## 4. 候选方案与已定决策（Approaches）

| 决策维度 | 备选方案 | 最终选择 | 核心理由 |
|---|---|---|---|
| **插件整体形态** | 1. 单包 DSH 原生 Bundle（Host 内核 + 侧栏控制面 + Cordis 注册表）<br>2. 独立后台 Daemon CLI + DSH 展示壳<br>3. 方案 1 内核 + 独立 `/app` 消息式 PWA | **方案 1**（用户选定；内核与 UI 严格解耦，保留后续叠加 `/app` PWA 的可能） | 安装门槛最低（插件市场/一条命令）、完整复用 DSH `0.3.0` 原语与模型池、安全边界最可控，且避开与 `DS-Bot` / `LobsterAI` / `OpenClaw` 正面冲突。 |
| **主会话 UI 实现** | A. 复用 DSH 原生对话 + 顶部 `conversation.view` Tab<br>B. 自绘独立 `main` 双栏聊天流 | **选项 A**（用户选定） | 100% 复用 DSH 原生输入框、流式渲染、模型切换、语音、附件与第三方输入插件；抗上游升级；代码体量可控。代价是翻看旧分段需点一下切换。 |
| **Watcher 运行模型** | A. Host 只读采集 → 单次结构化 LLM 分析 → Host 落盘/输出（无文件/命令工具）<br>B. 完整多步自主 Agent（可直接读写文件/跑命令） | **选项 A**（用户选定 `1A`） | 兼顾安全、省钱与零会话泄漏（无 Session 化）；发现需动手的活通过候选任务卡片交给用户/大肥鱼统一派发。 |
| **`observe` 试运行语义** | A. 照常写本地产物（日报 + 候选卡片），只拦截对外输出（外部 `Sink`/通知/自动唤醒）<br>B. 严格空跑，只写 `runs/*.json` 的 `wouldDo` | **选项 A**（用户选定 `2A`） | 用户第一天装完即可在「复盘与习惯」与「任务卡片」看到真实效果，同时对外零副作用、零打扰。 |
| **派发目录与审批边界** | A. 跟随会话权限设置（默认工作区白名单 + 新目录确认；会话为完全访问则跳过 `ask`）；用户发起的 `DSH`/`Codex` 直接派发，系统自动唤醒一律禁止自动派发写任务<br>B. 每次派发一律强弹确认卡片 | **选项 A**（用户选定） | 尊重 DSH 自身权限心智，不打断日常流畅对话，同时用「系统唤醒只读降权」彻底防住间接 Prompt Injection。 |
| **定时调度器** | 1. 内部持久化调度器（`storageDomain` 存 `nextRunAt`，仅 Owner 运行）<br>2. 镜像注册到 `@deepseek-ai/dsh-schedule` | **方案 1** `[提案默认值]` | `dsh-schedule` 面向 Session 投递（会触发 LLM）、无原生带抖动 `interval`、多进程共享 `$DSH_HOME` 会双重触发；内部调度器支持零 LLM 空轮询、单源真相与严格租约隔离。 |
| **Worker 会话策略** | 1. `Watcher` 无 Session；`TaskRun` 每次独立 `subagent`/`side` 会话 + 30 天清理<br>2. 全部共享按 `permissionTier` 分桶的会话池 | **方案 1** `[提案默认值]` | 严格隔离优先于盲目池化，避免跨仓库上下文泄漏并保留「跳转原会话」；高频 `Watcher` 无 Session 化已消除 `C26`/`C27` 主因。 |
| **主助理与多 Agent 关系** | 1. 1 个「大肥鱼」常驻总管 + N 个挂在其下的模板化后台分身<br>2. 左侧栏为每个自定义 Agent 平铺独立入口 | **方案 1** `[提案默认值]` | 保持左侧栏极简、避免多头打扰，所有分身产出与待拍板统一由大肥鱼汇总。 |
| **数据存储与知识库关系** | A. 固定存 `$DSH_HOME/dafeiyu/` + 可选通用 `markdown-export` 出口<br>B. 允许迁出数据目录或强绑定 `D:\AgentKB` | **方案 A**（用户选定零耦合；固定路径 `[提案默认值]`） | 零强耦合、适合开源推广；固定在 `$DSH_HOME/dafeiyu/` 保证 `owner.lease`、Markdown 文件与 `storageDomain` 同域无脑裂。 |

---

## 5. 产品与功能设计（What Gets Built）

### 5.1 侧栏入口、图标与首次引导

- **位置**：注册到 `sidebar.panellist`，通过 `order` 排在「插件」与「自动化任务」附近（精确 `order` 在 Pre-M1 spike 中对齐）。若 `sidebar.panellist` 点击固定激活 `main['dafeiyu']`，则 `main['dafeiyu']` 作为透明路由组件立即选中当前活跃分段并切回 `main.conversation`，同时提供首次引导/加载中/Passive/错误兜底态。
- **名称**：中文 `大肥鱼` / 英文 `Dafeiyu`（支持在设置中自定义称呼 `[提案默认值]`）。
- **右侧徽章**（`sidebar.panel.trailing`）：仅当存在未处理的 `AttentionItem` 时显示紧凑数字圆点；存在待审 `HabitProposal` 且无 `AttentionItem` 时仅显示柔和浅点；全部空闲健康时不渲染任何徽章。
- **原创矢量 SVG 图标**（两套）：
  1. `icon-sidebar.svg`（`viewBox="0 0 24 24"`，渲染于 16–20px）：单色 `currentColor`、统一 `stroke-width="1.75"` 线条风，呈现原创萌系鲸鱼娘轮廓（圆润 Q 版头型 + 顶部一根翘起呆毛 + 简约荷叶边发箍弧线 + 左右小鲸鱼鳍耳 + 一对圆点/微笑眼），与 `插件` / `自动化任务` / `更多` 图标视觉一致，自动适配明暗主题。
  2. `icon-brand.svg`（彩色版）：用于首次引导页、空态、插件市场卡片与 README（柔和海蓝主色 + 奶白发箍 + 深海蓝小领结 + 腮红点缀）。
- **点击入口的状态行为**：
  - **首次使用（未完成初始化）**：展示轻量化 3 步引导卡片：
    1. 确认语言与**默认允许派活的工作区根目录白名单**（默认预填 DSH 已登记工作区 + `$DSH_HOME/dafeiyu/workspace/`），以及可选的外部 `markdown-export` 导出目录（注：插件自身数据目录固定在 `$DSH_HOME/dafeiyu/`，不提供迁移以免与 `storageDomain`/`owner.lease` 脑裂）；
    2. **显式勾选**要开启的本地历史源（全部默认关闭，显示本机是否检测到路径）；
    3. 确认是否启用默认「每日复盘官（22:00，默认 `observe` 模式：会生成本地日报与候选卡片，不对外推送）」。  
    点「唤醒大肥鱼」即创建首个 `StewardSegment` 并进入对话。
  - **正常使用**：直接切换到当前活跃 `StewardSegment` 的原生对话视图。
  - **正在执行自动分段轮换**：短暂显示「正在交接至新分段…」，轮换提交后自动切入新段。
  - **从属（Passive）进程**：仍可查看只读对话、卡片、复盘与提案；顶部展示紧凑横幅提示「当前由另一 DSH 进程托管（PID xxx），后台调度与写操作处于只读模式」。

### 5.2 核心领域模型与状态机

整个插件围绕 **8 个持久化实体** 构建，全部带稳定 ULID/UUID 与 schema 版本号：

1. **`StewardSegment`（主会话分段）**
   - 字段：`id`, `seq`（从 1 递增）, `sessionId`（底层 DSH Session ID）, `status`（`active` | `rotating` | `archived`）, `createdAt`, `rotatedAt?`, `rotateReason?`（`overflow` | `compaction_cap` | `daily_rollover` | `manual`）, `compactionCount`, `handoffFile?`（相对路径，如 `segments/seg-0012-handoff.md`）, `summaryOneLine?`。
   - 不变量：同一时刻**至多 1 个** `active` 分段。
2. **`TaskCard`（任务卡片）**
   - 字段：`id`, `title`, `description`, `status`（见下表）, `priority`（`low` | `normal` | `high`）, `engine`（`dsh` | `codex` | `agy` | `manual`）, `cwd?`, `origin`（`steward_split` | `history_extracted` | `watcher` | `manual`）, `sourceRef?`（用于去重，如 `agy:<convId>` / `codex:<sessionId>` / `github:<owner/repo>#<num>`）, `isCandidate`（与 `status === 'candidate'` 同步的便捷标识）, `latestRunId?`, `followUpAt?`（下次定时跟进时间戳）, `followUpCount`（已自动提醒次数，上限 3）, `progressNote?`, `pendingQuestion?`（当 `status === 'waiting_human'` 且为提问类时的结构化问题）, `createdAt`, `updatedAt`, `tags[]`。
   - 状态机：
     ```text
     candidate ──(确认)──▶ todo ──(派发)──▶ running ──(成功：需验收/直接完成)──▶ review / done
        │                   ▲                │   │                                  │
     (忽略并记              │   (超时/错误)  │   └──(审批/需提问)──▶ waiting_human  │
      fingerprint)          └──(重试/回复)───┼──▶ blocked / failed        │         │
                                             └──(等定时 followUpAt)──▶ waiting_watch ▼
     任意非终态 ──(用户取消)──▶ cancelled                                     (确认完成) done
     ```
3. **`TaskRun`（单次执行记录）**
   - 字段：`id`, `taskCardId`, `engine`（`dsh` | `codex` | `agy`）, `prompt`, `cwd`, `permissionTier`（`readonly` | `workspace-write`）, `origin`（`user` | `system`）, `status`（`queued` | `running` | `succeeded` | `needs_input` | `failed` | `cancelled` | `interrupted` | `timed_out`）, `externalRef?`（DSH Session ID 或外部运行 ID）, `sessionPruned?`（`boolean`）, `checkpointRef?`（如 `refs/dafeiyu/checkpoints/<runId>-<ts>`）, `startedAt?`, `endedAt?`, `resultSummary?`, `resultFile?`, `questionText?`, `errorRaw?`, `usage?`（`{ inputTokens, cachedTokens, outputTokens, billableEquivalentTokens, estimatedCostUsd? } | null`）。
   - 不变量：一个 `TaskCard` 同一时刻至多 1 个 `queued` / `running` 的 `TaskRun`。
4. **`WatcherInstance`（全天候分身实例，严格 `1A` 无工具管线）**
   - 字段（存 `watchers/<id>/watcher.yaml`）：`id`, `name`, `templateId`, `templateVersion`, `description`, `mode`（`off` | `observe` | `auto`）, `schedule`（`{ kind: 'cron' | 'rrule' | 'interval', expression, timezone, jitterPercent?, quietHours?: { start, end } }`), `sources`（`'all-enabled'` | `Array<{ sourceId, config?, exclude? }>`）, `sinkBindings[]`（`Array<{ connectionId, events: SinkEventKind[] }>`）, `model?`（`{ provider, model, reasoningEffort? }`), `budget`（`{ maxWallMsPerRun, maxDailyTokens }`), `outputPolicy`（`{ notifyOn: 'never' | 'actionable' | 'always', createCandidateCards: boolean, writeDailyRecap?: boolean }`), `nextRunAt?`, `pendingCoalesced?`, `consecutiveFailures`, `lastRunAt?`, `lastSuccessAt?`, `lastStatus?`（`noop` | `ok` | `observed` | `error` | `budget_tripped`）。
   - 同目录配套文件：`PROMPT.md`（职责、过滤规则与输出要求）、`HABITS.md`（该分身专属习惯，叠加在全局 `HABITS.md` 之上）、`runs/YYYY-MM-DD-<runId>.json`（运行审计，含 `observe` 模式的 `wouldDo` 记录）。
5. **`SourceCursor`（增量采集游标）**
   - 字段：`sourceId`, `scopeKey`（共享每日活动池用 `'global'`；自定义过滤的独立分身用 `'watcher:<id>'`）, `cursor`（opaque JSON）, `updatedAt`, `lastItemCount`, `lastError?`。
   - 另存 **`DismissedSourceRef`** 集合：记录被用户忽略/删除的 `sourceRef` 指纹，防止重复提炼同一张候选卡片。
6. **`DailyRecap`（每日复盘）**
   - 文件：`recaps/YYYY-MM-DD.md`（带 YAML frontmatter：`date`, `generatedAt`, `editedAt?`, `watcherId`, `mode`, `sourcesUsed[]`, `itemCounts`, `contentHash`）。
   - 索引表存 `date`, `filePath`, `generatedAt`, `userEdited`, `lastDiffRef?`（每次手动保存编辑时，把与上一版的 unified diff 写入 `recaps/.diffs/` 供习惯复盘使用）。
7. **`HabitProposal`（习惯变更提案）**
   - 字段：`id`, `scope`（`global` | `watcher:<id>`）, `topicKey`（归一化主题键，用于拒绝冷却去重）, `targetKind`（`habits_md` | `user_md` | `memory_md` | `watcher_safe_config`）, `targetPath`, `title`, `rationale`, `evidenceRefs[]`（引用某日 recap diff、某次对话/卡片反馈）, `unifiedDiff`, `proposedPatch`（文本/结构化补丁）, `baseHash`（生成时目标文件 SHA-256，防止并发覆盖）, `status`（`pending` | `accepted` | `edited_accepted` | `rejected` | `superseded`）, `rejectReason?`, `cooldownUntil?`, `snapshotId?`（采纳前备份 ID）, `createdAt`, `decidedAt?`。
8. **`AttentionItem`（待人介入项）**
   - 字段：`id`, `kind`（`approval` | `cwd_allowlist` | `watcher_auto_upgrade` | `question` | `task_review` | `task_failed` | `budget_tripped` | `watcher_demoted` | `recovery_needed` | `engine_unavailable`）, `title`, `summary`, `relatedId?`（`TaskCard` / `WatcherInstance` / `ApprovalRequestId`）, `payload?`（如待加入白名单的目录路径、待审批动作摘要）, `status`（`open` | `resolved` | `dismissed` | `expired`）, `expiresAt?`（审批/提问类默认 `30` 分钟超时；状态提醒类可不过期）, `createdAt`, `resolvedAt?`, `resolution?`。

### 5.3 「大肥鱼」连续主会话：自动拆分、自动压缩、自动 new

- **专用 Preset（`dafeiyu-steward`）**：
  - **不包含** `tool-fs`、`tool-fs-search`、`tool-bash`/`tool-pwsh`、`tool-web`、`tool-subagent`（官方通用子代理）、`tool-plugin-manager`、`tool-schedule`、`workflow-ptc`。
  - **仅挂载**大肥鱼专属的轻量协调工具（均校验当前 Session 必须是活跃 `StewardSegment`）：
    - `dafeiyu_list_tasks` / `dafeiyu_create_task` / `dafeiyu_update_task`
    - `dafeiyu_dispatch_task`（异步派发到 `dsh` / `codex` / `agy`，**立即返回** `TaskCard` 与 `TaskRun` ID，绝不阻塞主会话）
    - `dafeiyu_cancel_task` / `dafeiyu_read_task_result`
    - `dafeiyu_list_watchers` / `dafeiyu_run_watcher` / `dafeiyu_set_watcher_mode`
    - `dafeiyu_scan_history`（触发一次有界 Host 侧历史采集并返回摘要）
    - `dafeiyu_read_recap`（按日期读取 `DailyRecap`）
    - `dafeiyu_search_memory`（搜索 `USER.md` / `MEMORY.md` / `HABITS.md` / 历史 `HANDOFF.md` / `DailyRecap`）
    - `dafeiyu_propose_habit`（提交一条 `HabitProposal`，**不能**直接改写记忆/习惯文件）
    - `dafeiyu_schedule_followup`（为某 `TaskCard` 设定定时 `followUpAt`）
- **回合来源追踪与防提权（`turnOrigin: 'user' | 'system'`）**：
  - Host 在每次 `StewardSegment` 开轮时记录本轮是**用户发起（`user`）**还是**系统自动唤醒（`system`：如后台 `TaskRun` 完成、`followUpAt` 触发、`Watcher` 唤醒）**。
  - **`system` 轮次无论当前会话是否处于完全访问模式，均被硬性降权**：仅允许总结、创建 `candidate` `TaskCard`、更新 `progressNote`、设 `followUpAt`、提交 `HabitProposal` 与创建 `AttentionItem`；在 `tools/pre-execute` 中**硬拒绝** `dafeiyu_dispatch_task(workspace-write)` 与 `dafeiyu_set_watcher_mode(-> auto)`，彻底阻断外部不可信输出引发的间接 Prompt Injection。
  - **`user` 轮次的 `dafeiyu_set_watcher_mode`**：降级（`auto` → `observe` → `off`）立即生效；升级到 `auto` 在非完全访问模式下需经 `AttentionItem(kind='watcher_auto_upgrade')` 确认，在用户显式设为完全访问模式下直接生效并记审计。
- **冻结快照注入（保 Prompt Cache）**：
  - 每个 `StewardSegment` 创建时，将 `USER.md`、`MEMORY.md`、`HABITS.md`（建议上限 `2000 / 4000 / 3000` 字符 `[提案默认值]`）与上段 `HANDOFF.md` 渲染为**不可变的段首冻结上下文**，整个分段生命周期内不改写系统提示前缀。
  - 动态通知（如后台任务完成、刚采纳了习惯提案）通过后续消息事件追加，不破坏已有 KV cache。
- **自动拆分（Auto-Split）**：
  - 凡满足「需要读/改代码或文件」「需要跑命令/联网调研」「预计耗时 > 15 秒」「需要调用 Codex/AGY」「一句话包含多个独立子目标」的请求，主会话拆分为 1 个或多个 `TaskCard` 并调用 `dafeiyu_dispatch_task`，随后用 1–3 句话确认「拆出什么、交给哪个引擎、完成后汇报」，立刻把输入权还给用户。
  - 简单问答、改卡片状态、讨论习惯提案直接在主会话 1 轮完成。
- **自动压缩（Auto-Compact）**：
  - 每次 `turn/end`（且无活跃流/待决交互）后，通过 `ctx.tokenMeter` 读取 `totalTokens` 与路由上下文窗口 `contextWindow`。
  - 当 `totalTokens / contextWindow >= 0.65` `[提案默认值]` 且距离上次压缩已过至少 2 轮时，调用 `ctx.compaction` 执行压缩，并将 `compactionCount + 1`。若上游 `compaction` 失败（如无压缩后端或切换小窗口模型），记录日志并直接触发自动分段轮换作为兜底。
- **自动 new / 分段轮换（Auto-New）**：
  - **触发条件**（满足任一即可，且仅在当前分段**空闲、无活跃 turn** 时执行；若正在生成则延后至本轮 `turn/end`）：
    1. 刚完成压缩后，`surfaceTokens / contextWindow` 仍 `>= 0.55` `[提案默认值]`；
    2. `compactionCount >= 3` `[提案默认值]`；
    3. 按配置时区跨越自然日且本段已累计 `>= 6` 轮对话 `[提案默认值]`（在当天首次用户消息到达前或凌晨空闲时执行）；
    4. 用户手动点击顶部「开启新段」。
  - **原子交接协议（绝不丢消息）**：
    1. 将当前分段标记为 `rotating`，在切换期间暂存新到达的异步通知与用户输入（`session/before-prompt` 若可用则排队拦截，否则在 UI/Controller 层短暂锁住提交）。
    2. 使用廉价/主力模型生成（失败时降级为确定性模板拼装）`segments/seg-XXXX-handoff.md`，固定包含 5 节：*当前活跃/等待中 TaskCard 列表（含 ID 与进度）*、*未处理 AttentionItem*、*本段关键结论与已做决策（≤ 8 条）*、*未决问题*、*一句话概括*。
    3. 创建新底层 DSH Session（挂载 `dafeiyu-steward` Preset，写入冻结记忆快照 + 新 `handoff.md`）。
    4. 在 `storageDomain` 中原子更新：旧段 → `archived`，新段 → `active`。
    5. 卸载大肥鱼挂在旧段上的 per-session 监听器与缓存并触发 DSH 归档，将暂存输入投递到新段，通知 UI 无缝切到新 `sessionId`。
    6. **失败回滚**：步骤 2–4 任一步失败，旧段保持 `active`，不丢失任何对话，记录告警并指数退避。
- **历史卫生与主动跟进**：
  - 归档 `StewardSegment` 默认保留 **90 天**（超期前提示用户确认是否导出并清理）；已结束的 `TaskRun` 底层 DSH Session 默认保留 **30 天** `[提案默认值]`（清理后置 `sessionPruned: true`，输出仍保留在 `runs/<taskRunId>.md`）。
  - 后台 `TaskRun` 结束（`succeeded` / `needs_input` / `failed` / `timed_out`）时更新 `TaskCard`；按 `panel` 路由规则（见 §5.11）在非免打扰时段唤醒 `Steward`（以 `turnOrigin: 'system'`）或仅挂 `AttentionItem`。
  - 到达 `TaskCard.followUpAt` 且卡片仍处于 `waiting_watch` / `waiting_human` / `blocked` 时，唤醒 `Steward`（`system` 轮次）重查或提醒，最多按指数退避提醒 **3 次**，随后停止自动打扰。

### 5.4 UI 结构与 DSH `0.3.0` 插槽契约（选项 A）

- **左侧栏**：`sidebar.panellist`（「大肥鱼」+ `icon-sidebar.svg`）与 `sidebar.panel.trailing`（徽章）。
- **会话范围门禁**：客户端监听当前选中 `sessionId`，仅当其属于大肥鱼的 `StewardSegment` 列表时，才动态注册以下 `conversation.*` 扩展；切换到任意普通会话时立即撤销。
- **顶部视图标签页（`conversation.view`）**（新增 3 个 Tab，紧跟原生 `对话` / `轨迹` 之后）：
  1. **`对话`（原生）**：顶部紧凑状态条（`conversation.header` / `conversation.input.dock`）含分段选择器 `[分段 #12 ▾]`（查看旧段时显示「只读历史分段 · 返回当前段」）、**「开启新段」**按钮、可折叠「上段交接摘要」、以及待拍板/进行中快链计数。
  2. **`任务卡片`**：筛选条（全部 / 待确认候选 / 进行中 / 待拍板 / 等待中 / 已完成；按引擎过滤）+「新建卡片」+「立即扫描历史」。卡片展示标题、状态胶囊、引擎徽章（`codex`/`agy` 带「外部沙箱」提示标）、优先级、进度摘要、耗时/token、操作（派发/重试、回复待回答问题、催办/设跟进时间、查看执行输出 `runs/<id>.md`、**跳转原会话** [仅 `dsh` 且 `!sessionPruned`]、取消、确认完成；候选卡片提供「采纳」/「忽略且不再提示」）。
  3. **`全天候分身`**：展示每个 `WatcherInstance`（名称、模板来源、模式三态开关 `关闭 / 试运行 / 自动`、下次执行时间、今日用量/预算条、最近状态 `无事 / 已观察 / 已输出 / 异常`）。操作：「从模板新建」「编辑（表单 + `PROMPT.md`）」「立即运行一次」「查看运行记录（含 `wouldDo`）」「导出脱敏模板包」「导入模板」。
  4. **`复盘与习惯`** `[提案默认值]`（双子页，避免顶部 Tab 过多溢出折叠）：
     - **每日复盘**：左侧日期列表，右侧 Markdown 渲染 + 「编辑 / 保存」（保存自动写 diff 到 `recaps/.diffs/`）+ 来源统计徽章 +「立即生成 / 重生成」（若 `userEdited === true` 先弹窗确认并存快照到 `recaps/.snapshots/`；超过活动池保留天数则置灰并提示）+「导出」。
     - **习惯提案**：待审 `HabitProposal` 列表（理由、证据引用、before/after unified diff、「采纳」「编辑后采纳」「拒绝并选填原因」）+「立即生成习惯提案」按钮 + **「记忆与习惯文件」**抽屉（直接编辑 `USER.md` / `MEMORY.md` / `HABITS.md` 及各分身 `HABITS.md`，并列出 `snapshots/` 支持一键回退）。
- **右侧会话面板（`conversation.session.panel.section`）**：仅在存在 `running` / `waiting_human` / `blocked` 卡片或 `open` 的 `AttentionItem` 时显示，支持直接点选审批（允许一次 / 拒绝）、批准新工作区目录、直接回复 `question` 并触发续跑；同步上报活跃任务到 `sessionPanelActivities`。
- **全局设置（`settings.section`）**：
  - 数据源总开关与路径配置（AGY / Codex / DSH / GitHub / 本地目录，默认全关，带检测/测试按钮与排除规则）；
  - 允许派活的工作区根目录白名单；
  - 调度引擎探测与配置（`DSH` / `Codex` / `AGY`，显示 `已就绪 / 未安装 / 路径未配置`，支持自定义 CLI 路径与一键测试）；
  - 模型分层配置（`Steward 主控` / `廉价摘要与 Triage` / `默认 Worker` / `可选回退模型` 及「Steward 交互是否启用回退」开关）；
  - 预算与作息（`autonomous` 全局/单分身日 token 上限与 `interactive` 统计展示、默认时区、免打扰时段、分段轮换阈值、活动池/任务会话/归档分段保留天数）；
  - **Sentinel 自定义规则**（M3：有序的额外 `allow` / `ask` / `deny` 规则表，明确标注内置 `deny` 底线不可覆盖）；
  - **命名 Sink 连接与事件路由**（配置全局 `markdown-export` 目录连接、`webhook` 连接 [敏感 header 存 `ctx.credentials`]，以及非分身事件如 `task.failed` / `attention.opened` 的默认路由）；
  - 周期习惯复盘调度设置（开关与时间，默认每日 `22:30` 有反馈时 + 每周日 `21:00`）；
  - 运行状态与诊断（当前 `owner.lease` 持有进程、主动/从属状态、一键接管 [仅 owner 已死]、导出脱敏诊断信息）。

### 5.5 跨引擎任务调度（`ExecutorAdapter`）

统一接口：`id`, `probe() => Promise<{ available, version?, reason?, setupHint? }>`, `start(req: ExecutorRunRequest, signal: AbortSignal) => Promise<ExecutorRunHandle>`, `cancel(runId)`。

**并发与队列 `[提案默认值]`**：
- **全局 `TaskRun` 并发池**：`3` 个通用槽 + `1` 个**用户发起（`origin === 'user'`）专用优先槽**，跨 `dsh` / `codex` / `agy` 统一计数，保证后台重跑或队列任务不会饿死用户正在等待的指令。
- **`Watcher` 独立并发池**：`2` 槽，与 `TaskRun` 完全隔离，避免长耗时编码任务阻塞 22:00 的每日复盘。

**派发前目录与确认规则（遵循 DSH 会话默认权限）**：
- 仅限 `user` 发起的 `Steward` 轮次（或用户直接在 UI 点击派发/重试）可启动 `workspace-write` `TaskRun`。
- 当 `Steward` 会话处于常规/`workspace-write` 权限时：
  - 目标 `cwd` 必须位于白名单根目录下；若为用户在对话中首次提及的新目录，暂不派发，创建 `AttentionItem(kind='cwd_allowlist')` 请用户点「本次允许 / 允许并加入白名单 / 拒绝」。
  - `dsh` 与 `codex` 在 `cwd` 命中白名单后**直接派发**，不追加额外的派发前确认卡片；`agy` 默认以 `permission: 'reject'` 运行，若任务需要写权限则弹一次 `AttentionItem(kind='approval')` 确认。
- 当用户已显式将 `Steward` 会话（或 DSH 默认预设）设为**完全访问（`danger-full-access`）**时：
  - 用户发起的派发**跳过** `cwd_allowlist`、派发前确认以及任务内 `Sentinel` `ask` 审批弹窗（与 DSH 原生「完全访问就不审批」保持一致）；`agy` 可直接以 `permission: 'allow'` 派发并记录审计。
  - **注意**：`system` 自动唤醒轮次仍**无条件**禁止自动派发写任务，不受完全访问模式影响。

三个内置实现：

| 引擎 | 底层实现 | 会话与提问语义 | 权限与安全边界 |
|---|---|---|---|
| **`dsh`** | 通过 `ctx.sessionController` / `ctx.agents` 为每次 `TaskRun` 创建独立 `subagent`/`side` 会话，挂载 `dafeiyu-worker-readonly` 或 `dafeiyu-worker-write` Preset（5 秒前台命令自动转后台 job）。 | 独立会话，无跨仓库串扰；**不挂载 `dsh-tool-ask-user`**（避免阻塞并发槽），若需用户回答则结束本轮返回 `needs_input` + `questionText`，待用户回复后以新 `TaskRun` 续跑。 | 受 `Sentinel` 四档规则逐工具拦截；`readonly` 仅含只读工具与搜索；`workspace-write` 限定 `cwd`。 |
| **`codex`** | 优先调用已挂载的官方 `@deepseek-ai/dsh-subagent-codex`（通过 `ctx.subagents`）；若未启用但用户配置了本地 `codex` CLI 路径，则经 `ctx.subprocess` 非交互调用；均不可用时返回 `setupHint`。 | One-shot 文本任务；多轮跟进通过携带上轮摘要的新 `TaskRun` 实现；输出存 `runs/<id>.md`。 | 映射 `readonly` / `workspace-write` 到 Codex 非交互 sandbox 参数；**外部进程不受 DSH 逐工具拦截**，若为 Git 目录写入则先由 Host 打 `checkpoint` 快照 ref。 |
| **`agy`** | 调用 `@deepseek-ai/dsh-subagent-acp`（默认 `command: 'agy'`, `args: ['acp']`，支持设置覆盖可执行文件路径）。 | One-shot ACP 文本任务；未检测到 `agy` CLI 时优雅提示，不阻断 AGY 历史读取与 DSH/Codex 调度。 | 按上文规则映射 `permission: 'reject' | 'allow'`；**外部进程不受 DSH 逐工具拦截**，UI 明确标注。 |

### 5.6 Host 侧确定性历史采集与脱敏（`SourceAdapter`）

统一接口：`id`, `detect()`, `poll({ cursor, since?, limit, config, signal }) => Promise<{ items: ActivityItem[]; nextCursor }>`, `validateConfig(config)`。

标准 `ActivityItem`：`{ sourceId, sourceRef, timestamp, kind ('conversation'|'commit'|'pr'|'issue'|'review'|'file'|'note'), title, summary, rawExcerpt, workspaceOrRepo?, actor?, participants?, urlOrPath?, metadata }`。

- **全局总开关（隐私硬熔断）**：设置页中每个 Source 的开关是**硬总闸**——某源在全局关闭时，**任何** `Watcher`（包括自定义分身）与「立即扫描历史」均不得读取该源。全部 Source 默认关闭。
- **强制脱敏管道**（写入磁盘或送入 LLM 前执行）：替换 PEM 私钥块、`sk-*` / `gh[pousr]_*` / 常见云密钥前缀、`Authorization: Bearer ...`、`password|passwd|secret|api_key|access_token|refresh_token|cookie` 赋值，外加用户自定义正则与按会话 ID/路径/仓库/glob 的排除规则。
- **30 天脱敏活动池（解决游标吞数据与「重生成」）** `[提案默认值]`：
  - 共享采集（`daily-recap` 与手动「立即扫描历史」）统一使用 `scopeKey = 'global'` 写入每日 NDJSON 文件 `$DSH_HOME/dafeiyu/activity/YYYY-MM-DD.jsonl`（按 `sourceRef + timestamp + contentHash` 去重，默认保留 **30 天**并自动清理）。因此 15:00 手动扫描不会「吞掉」22:00 `daily-recap` 的数据。
  - 自定义分身若带专属过滤/独立目录配置，使用 `scopeKey = 'watcher:<id>'` 独立游标。
  - 「重生成」某日复盘时，直接读取 `activity/YYYY-MM-DD.jsonl`（若为当天则先补做一次增量 poll），**不要求** `SourceAdapter` 实现任意历史时间窗无状态回放；超过 30 天无活动文件的历史日期禁用「重生成」。
- **五个内置 Source（v1）**：
  1. **`dsh`**：通过 `ctx.sessionQuery` 读取本机 DSH 会话；**默认自动排除大肥鱼自身的 `StewardSegment` 与 `TaskRun` 会话**，防止自回声。
  2. **`agy`**：自动探测 `~/.gemini/antigravity/brain/`（可改路径），按 mtime/行偏移增量读取各会话 `.system_generated/logs/transcript.jsonl`（解析 `step_index`, `source`, `type`, `status`, `created_at`, `content`，仅保留用户/助手核心文本，跳过冗长二进制/工具大块）。
  3. **`codex`**：自动探测 `~/.codex/`（可改路径），读取 `session_index.jsonl`（`id`, `thread_name`, `updated_at`）定位变更会话，再增量解析对应 `sessions/**` 下的对话文本与标题。
  4. **`github`**：通过 `ctx.subprocess` 调用已登录的 `gh` CLI（仅执行**只读**命令），拉取配置账号在时间窗内的 commits、PRs、issues、reviews（支持仓库白/黑名单）；可选扫描指定本地目录下的未推送 Git 提交。未登录时提示 `gh auth login`。
  5. **`folder`**：通用只读目录采集器，扫描用户配置目录下的 `.md` / `.txt` / `.jsonl`（按 mtime + hash 增量），用于无耦合接入外部导出记录。

### 5.7 通用模板、内部调度器与全天候分身（`Watcher`）

- **运行管线（严格 `1A` 无工具、无 Session）**：
  1. 内部调度器到点（或手动触发）→ 校验 `owner.lease`、防重叠、预算（自动触发时）；
  2. Host TS 逐一调用该分身绑定的 `SourceAdapter.poll()`（并经过脱敏管道）；
  3. **零 LLM 短路**：若本次无任何新增 `ActivityItem`（且非强制「重生成」或显式「无新增也总结」），直接记录 `lastStatus: 'noop'` 结束，**消耗 0 token、零通知**；
  4. 调用单次结构化输出 LLM（直接经 `ctx.llm`；若 Pre-M1 spike 确认 `ctx.llm` 需会话上下文，则降级复用单一轻量只读 `side` 会话；解析失败最多重试 1 次 schema 修复），返回信封：
     ```ts
     type WatcherEnvelope = {
       status: 'noop' | 'digest' | 'actionable'
       headline?: string
       markdown?: string
       candidateTasks?: Array<{ title: string; description: string; priority?: 'low'|'normal'|'high'; sourceRef?: string; suggestedEngine?: 'dsh'|'codex'|'agy' }>
       habitHints?: Array<{ topicKey: string; note: string }>
     }
     ```
  5. Host 落盘本地产物：若 `status === 'noop'` 则静默收尾；若为 `digest` / `actionable`，写入 `runs/YYYY-MM-DD-<runId>.json`；若 `writeDailyRecap: true` 则写入 `recaps/YYYY-MM-DD.md`；若 `createCandidateCards: true` 则按 `sourceRef`（及 `DismissedSourceRef`）去重创建 `candidate` `TaskCard`。
  6. **按模式处理对外输出（`2A`）**：
     - **`observe`**：**不**触发任何外部 `Sink`、**不**弹 OS 通知、**不**唤醒 `Steward`；将本应投递的 `SinkEvent` 列表记入 `runs/*.json` 的 `wouldDo` 字段，`lastStatus: 'observed'`。
     - **`auto`**：按 `sinkBindings`、全局路由与 `quietHours` 投递 `SinkEvent`，`lastStatus: 'ok'`。
     - **手动触发**：`auto` 下正常执行含 `Sink`；`observe` 下按 `observe` 执行（写本地产物、抑制外部 `Sink` 并提示）；`off` 下执行一次 `observe` 预览且不改变其 `off` 状态。
- **内部持久化调度器** `[提案默认值]`：
  - 仅在持有 `owner.lease` 的进程运行；把每个分身的 `nextRunAt` 与每张卡片的 `followUpAt`、以及周期习惯复盘的 `nextRunAt` 持久化在 `dafeiyu_v1`。
  - 支持 5 段 Vixie `cron`、RFC 5545 `rrule`（纯 JS 解析）与 `interval`（附带默认 `±10%` 随机抖动），均带 IANA 时区。
  - **错过补跑**：宿主重启/休眠唤醒后若 `now > nextRunAt`，**仅补跑最近 1 次**并立刻推进到下一个未来 `nextRunAt`，绝不连环补发。
  - **免打扰时段**（默认 `23:00–08:00` `[提案默认值]`）：落入免打扰的通知/唤醒进入延迟缓冲队列，顺延至次日 `08:00` 合并投递（采集与本地日报写入本身仍可按时进行）。
  - **防重叠**：同一分身上次运行未结束时，设置 `pendingCoalesced: true` 并跳过本次并发，待结束最多合并补跑 1 次。
- **便携式目录与模板导入导出**（`$DSH_HOME/dafeiyu/watchers/<id>/` 含 `watcher.yaml` / `PROMPT.md` / `HABITS.md` / `runs/`）：导出为 `.dafeiyu-template.json` 时自动剔除本机目录路径、账号/仓库名、所有 `sinkBindings`、`nextRunAt` 与运行统计，保留占位符说明；导入时强制以 `mode: 'observe'` 起步并引导补齐绑定。
- **三个内置模板**：
  1. **`daily-recap`（每日复盘官）**：默认每日 `22:00`，`sources: 'all-enabled'`，`writeDailyRecap: true`，`createCandidateCards: true`；按项目/主题生成 *今天完成了什么 / 关键决策与产出 / 卡点与未完事项 / 明日建议优先项 / 数据来源索引*。
  2. **`repo-watcher`（仓库/目录观察员）**：默认每 `60` 分钟（含抖动、避开免打扰），检查指定 `github` 或 `folder` 源；无变化直接 `noop`，有值得关注变更生成 `digest` / 候选卡片。
  3. **`blank-watcher`（空白全天候模板）**：最小可编辑骨架，供用户自定义任意盯梢/定时巡检分身。

### 5.8 Sentinel 安全门禁与预算熔断

1. **四档权限阶梯（仅作用于大肥鱼登记的 `dsh` Session）**：
   - 在 Host 侧以 `{ prepend: true }` 挂载 `tools/pre-execute` 与 `approval/request` waterfall；首行检查 `if (!registry.isOwnedSession(sessionId)) return next()`。
   - **默认分类表**（`dafeiyu-worker-readonly` / `dafeiyu-worker-write`）：

     | 动作类别 | `readonly` | `workspace-write` |
     |---|---|---|
     | `cwd` 内读/搜、只读白名单命令（`git status`/`diff`/`log`/`ls`/`rg`）、`tool-web` 搜索 | `allow` | `allow` |
     | `cwd` 内测试命令（如 `npm test`/`pnpm test`/`vitest`/`pytest`，可配置） | `deny` | `allow` `[提案默认值]` |
     | `cwd` 内文件写/编辑（`tool-fs` write/edit） | `deny` | `checkpoint` |
     | `cwd` 外读取（非敏感路径）、`tool-web` 抓取任意 URL、未知/变更型 shell（`npm install`/`git commit`/`rm`）、`git push` | `ask`（写命令 `deny`） | `ask` |
     | 内置高危黑名单（系统目录删改/格式化、磁盘/启动项/注册表/服务修改、`git push --force`/`reset --hard`、`curl\|bash`/`iwr\|iex`、提权 `sudo`/`runas`、读凭据目录 `~/.ssh`/`~/.aws`/`$DSH_HOME/.credentials.yaml`、改 `$DSH_HOME` 配置） | `deny`（不可覆盖） | `deny`（不可覆盖） |

   - **完全访问模式覆盖**：当发起该 `TaskRun` 的 `Steward` 会话处于用户显式开启的**完全访问（`danger-full-access`）**且 `origin === 'user'` 时，所有 `ask` 与非 Git `checkpoint` 升级均自动跳过审批弹窗（与用户「默认会话完全访问就不审批」一致）；但 `system` 轮次始终不受此豁免，且内置 `deny` 底线在常规/`workspace-write` 与所有 `system` 轮次中**不可覆盖**。
   - **`checkpoint` 实现**：对 Git `cwd` 执行 `git stash create` + `git update-ref refs/dafeiyu/checkpoints/<runId>-<ts>`（每次 `TaskRun` 首次写入前节流执行，不改动工作区与常规提交历史），并在 `TaskRun` 详情展示还原命令（v1 不做图形化 Git 还原器 `[提案默认值]`）。若 `cwd` **不是 Git 仓库**，`checkpoint` 升级为 `ask` 并提示「无法自动创建 Git 回退快照」（完全访问模式下降级为记录警告后放行）。
   - **`ask` 超时**：创建 `AttentionItem(kind='approval', expiresAt=+30m)`；超时自动返回拒绝（**fail-closed**，绝不默许放行）。同时遵守 DSH `ctx.approval` 的 `never` 优先语义。
2. **三层预算与熔断**：
   - **单次上限** `[提案默认值]`：`Watcher` 最大墙钟 `3` 分钟；`TaskRun` 最大步数 `30` 步（仅 `dsh` 可计数）、最大墙钟 `15` 分钟。
   - **双桶每日预算** `[提案默认值]`：
     - `autonomous` 桶：计入 `Watcher`、自动历史扫描、周期习惯复盘、后台自动压缩与分段交接。默认全局上限 **`2,000,000`** 计费等效 token/日，单分身 **`500,000`**（`0` 表示不限）。
     - `interactive` 桶：计入用户发起的 `Steward` 对话与用户派发的 `TaskRun`。**仅做统计展示，不触发自动暂停**（避免日常重度编码把 22:00 每日复盘挤停）。
     - **计费等效 token 公式**：存储原始 `inputTokens`、`cachedTokens`、`outputTokens`；等效值 = `max(0, inputTokens - cachedTokens) + outputTokens + Math.ceil(cachedTokens * 0.1)`（UI 同时展示原始明细）。
     - **缺失 `usage` 的外部引擎**（`codex`/`agy`）：`usage` 记为 `null`（token 计 0），另设独立 `autonomous` 每日运行次数上限（默认 `20` 次/日）。
     - **阈值动作**：`autonomous` 达 **80%** 软告警；达 **100%** 暂停自动 `Watcher` 与自动历史扫描，发 1 条 `AttentionItem(kind='budget_tripped')`；**用户手动对话、手动派活、手动「立即运行/生成」仍可使用**（顶部显示超额提示条）。
   - **回退模型与失败熔断**：`Watcher` 与后台压缩/交接遇到 `429` / `5xx` / `timeout`（短退避重试后）或 `quota` 错误时，**先按配置的回退模型链尝试**；仅当回退链全部耗尽（或 `auth` 失败且无独立有效回退）才计入失败：同一 `Watcher` 连续失败 `3` 次（或明确额度耗尽/鉴权失败 `1` 次），自动降级为 `observe` 并创建 `AttentionItem(kind='watcher_demoted')`。

### 5.9 记忆与可审查习惯演化

- **透明 Markdown 文件**（`$DSH_HOME/dafeiyu/memory/`）：`USER.md`（建议 ≤ 2,000 字符）、`MEMORY.md`（建议 ≤ 4,000 字符）、`HABITS.md`（建议 ≤ 3,000 字符）、`snapshots/`（采纳前时间戳备份）。
- **独立周期习惯复盘任务** `[提案默认值]`：与 `daily-recap` 解耦，作为内置独立调度任务运行（默认每日 `22:30` 仅当当天存在新反馈事件或日报编辑 diff 时运行，加每周日 `21:00` 一次，另支持在「习惯提案」子页点击「立即生成习惯提案」）。
- **反馈信号**：① 主会话显式纠正（`dafeiyu_propose_habit`）；② 用户手动编辑 `DailyRecap` 保存时产生的 unified diff；③ 忽略候选卡片、给分身点「太吵/有用」、拒绝提案并附原因。
- **提案安全边界**：仅允许修改 `HABITS.md`、`USER.md`、`MEMORY.md` 及 `watcher.yaml` 白名单安全字段（`schedule`、`quietHours`、来源过滤/排除、`outputPolicy.notifyOn`、`outputPolicy.createCandidateCards`）。**严禁**提议修改 `mode`（升级到 `auto`）、`budget`、`sinkBindings` 或安全规则（Host 硬拒绝）。
- **并发与防骚扰**：采纳前校验 `baseHash`（不匹配标 `superseded`）；拒绝的提案按 `topicKey` 写入 **14 天冷却期** `[提案默认值]`；采纳前强制写入 `snapshots/` 并原子替换目标文件。

### 5.10 存储布局、单主租约与崩溃恢复

```text
$DSH_HOME/dafeiyu/
  owner.lease                   # 单主租约 { instanceId, pid, hostKind, acquiredAt, expiresAt }
  memory/                       # USER.md, MEMORY.md, HABITS.md, snapshots/
  activity/                     # YYYY-MM-DD.jsonl（脱敏活动池，默认保留 30 天）
  segments/                     # seg-0001-handoff.md ...
  recaps/                       # YYYY-MM-DD.md, .diffs/, .snapshots/
  watchers/<id>/                # watcher.yaml, PROMPT.md, HABITS.md, runs/
  runs/<taskRunId>.md           # 长任务完整输出归档
  workspace/                    # 大肥鱼专用隔离默认工作目录
```

- **结构化状态**：通过 `@deepseek-ai/dsh-storage-domain` 注册 zod 校验领域 `dafeiyu_v1`（表：`meta`、`segments`、`task_cards`、`task_runs`、`source_cursors`、`dismissed_refs`、`recaps`、`habit_proposals`、`attention_items`、`daily_budgets`、`feedback_events`、`sink_connections`、`sentinel_rules`、`deferred_notifications`）。所有长文本与活动流落盘为上述文件，避免塞爆 `storageDomain` 全量内存。
- **单主租约（`owner.lease`）**：TTL `30s`，每 `10s` 续约，原子写（临时文件 + rename）。无租约、已过期或 `pid` 不存活时抢占为 **Owner**；否则进入 **Passive** 模式并每 `10s` 监听接管。退出时先比对 `instanceId` 再删除租约。
- **崩溃与重启恢复**：成为 Owner 时扫描 `queued`/`running` 的 `TaskRun`：`readonly` 标回 `queued` 重跑；`workspace-write` 或外部引擎 `codex`/`agy` 标为 `interrupted`、卡片标 `blocked` 并创建 `AttentionItem(kind='recovery_needed')`，由用户决定重试或标为完成，绝不盲目重复执行有副作用的任务。同时与官方 `@deepseek-ai/dsh-session-auto-resume` 兼容（`TaskRun` 使用 `subagent`/`side` origin 不被其自动标记）。

### 5.11 `SinkAdapter` 契约、Cordis 扩展注册表与开源包装

**`SinkAdapter` 统一契约**：
```ts
type SinkEventKind =
  | 'watcher.output'   // payload.kind: 'digest' | 'actionable' | 'observed'
  | 'recap.written'
  | 'task.completed'
  | 'task.failed'
  | 'attention.opened'
  | 'habit.proposed'

interface SinkEvent {
  id: string
  kind: SinkEventKind
  timestamp: string
  title: string
  summary?: string
  markdown?: string
  watcherId?: string
  taskCardId?: string
  attentionId?: string
  recapDate?: string
  filePath?: string
  metadata?: Record<string, unknown>
}
```

- **命名全局连接**：Settings 管理 `sink_connections`（`{ id, sinkId, label, config, credentialRef? }`，敏感值如 Webhook auth header 存 `ctx.credentials`）。分身在 `sinkBindings` 中按 `connectionId + events[]` 引用；非分身事件（`task.*`、`attention.opened`、`habit.proposed`）走全局事件路由表。
- **三个内置 `Sink`**：
  1. **`panel`**：`digest` 仅更新界面/柔和浅点（**不唤醒 `Steward`**）；`actionable` / `task.failed` / `attention.opened` 创建或点亮 `AttentionItem` 数字徽章，并在非免打扰时段仅当 `notifyOn === 'always'`（或用户显式发起的 `TaskRun` 完成）时以 `turnOrigin: 'system'` 唤醒 `Steward` 汇报。
  2. **`markdown-export`**：`recap.written` 原子**覆盖**写入 `<targetDir>/YYYY-MM-DD.md`（同日重生成/编辑不留重复副本）；若订阅了 `watcher.output`，写入 `<targetDir>/watchers/<watcherId>/YYYY-MM-DD-<runId>.md`。
  3. **`webhook`**：POST JSON `SinkEvent` 到配置 URL（带可选 `credentialRef` 注入鉴权头、超时 `10s`、短重试 2 次）。
- **对外 Cordis 服务 `ctx.dafeiyu`**（全部返回幂等 disposer，遵循 `B.2`）：`sources.register`、`sinks.register`、`templates.register`、`executors.register`。
- **开源包装**：单一 npm 包 `dsh-dafeiyu`（MIT，自带 `dsh.bundle.patch` 与 `exports["./client"]`），双语 `zh-CN` / `en-US`，**零**硬编码个人路径/账号/私有知识库依赖，附隐私边界与扩展贡献文档。

---

## 6. 分期交付里程碑与验收标准

### Pre-M1 极小验证（Spike，实施计划第一步）

先用最小脚手架在本地 DSH `0.3.0-rc.2` 实测确认 4 个上游细节（并查阅 DSH 内置 `dsh-doc` 参考）：
1. `sidebar.panellist` 点击切入 `main.conversation` 并选中指定 `sessionId` 的精确方式，以及排在 `插件` 与 `自动化任务` 附近的 `order` 值。
2. `StewardSegment` 与 `TaskRun` 会话使用何种 `origin` / `workspace` 既不刷屏 `sidebar.workspaces` 又能正常对话，同时实测 `0.3.0-rc.2` 是否存在 `C26` 归档不释放问题及是否暴露 `dispose`。
3. `ctx.llm` 在无 Session 情况下按 `{ provider, model, reasoningEffort }` 发起单次结构化推理的精确 API（若不支持则验证单轻量 `side` 会话降级路径）。
4. `@deepseek-ai/dsh-subagent-codex` 与 `@deepseek-ai/dsh-subagent-acp` 在 `0.3.0-rc.2` 下经 `ctx.subagents` 调用的精确请求/响应签名。

### M1：大肥鱼核心骨架（入口 + 连续主会话 + DSH 任务卡片）

- **交付**：包骨架与双语 locale；两套原创鲸鱼娘 SVG 图标；侧栏「大肥鱼」入口 + 徽章 + 3 步首次引导；`owner.lease` 单主租约；`storageDomain` `dafeiyu_v1`；`dafeiyu-steward` 与 `dafeiyu-worker-*` Preset（无 `dsh-tool-ask-user`）；`turnOrigin` 追踪与系统唤醒防提权；自动拆分、自动压缩、自动 new 分段轮换（含 `HANDOFF.md` 与历史分段只读回看）；`DshExecutor`（独立 `subagent`/`side` 会话 + 5s 转后台 + 全局 `3+1` 队列 + `needs_input` 提问续跑）；白名单 `cwd` 与会话权限联动（完全访问跳过 `ask`）；「任务卡片」Tab + 右侧面板活跃区；定时 `followUpAt` 主动跟进与崩溃对账；基础 `Sentinel` 门禁。
- **验收**：点侧栏进入专属主会话且普通会话零污染；耗时任务自动拆分异步执行不阻塞闲聊；压缩/自动 new 不丢消息且可回看旧段；`system` 唤醒无法自动派发写任务；同 `$DSH_HOME` 第二进程自动进入 passive 模式。

### M2：跨引擎调度 + 本地历史采集 + 「每日复盘官」

- **交付**：Host 侧强制脱敏管道 + 30 天 `activity/YYYY-MM-DD.jsonl` 活动池 + 增量 `SourceCursor` + `DismissedSourceRef`；5 个内置 `Source`（`dsh` / `agy` / `codex` / `github` / `folder`，全部默认关）；`CodexExecutor` 与 `AgyExecutor`（含探测与缺失降级）；内部持久化调度器（`cron`/`rrule`/`interval`+抖动+免打扰+单次补跑+防重叠）；`Watcher` `1A` 无工具管线（零 LLM 空轮询 + `observe` `2A` 语义）；内置「每日复盘官」模板与「复盘与习惯 → 每日复盘」子页（含编辑 diff、确认覆盖重生成）；`SinkAdapter` 与 3 个内置 `Sink`（`panel` / `markdown-export` / `webhook`）及命名连接设置页。
- **验收**：显式勾选开启源后在 `observe` 下运行「每日复盘官」，生成本地 `recaps/YYYY-MM-DD.md`（测试密钥 100% 脱敏）与去重候选卡片，且外部 `Sink` 零触发（记入 `wouldDo`）；15:00 手动扫描不影响 22:00 复盘与「重生成」；未配 `agy` CLI 时优雅提示且读历史正常；连续空转 72 小时零垃圾推送、零新增孤立会话。

### M3：通用模板工厂 + 完整 Sentinel 预算 + 可审查习惯演化

- **交付**：「全天候分身」Tab（从模板新建、编辑 `PROMPT.md`、导入/导出脱敏模板包、查看运行与 `wouldDo` 审计）；补齐「仓库/目录观察员」「空白模板」；完整 `Sentinel`（四档分类表、`checkpoint` Git safety ref 与非 Git 升级 `ask`、30 分钟审批超时 fail-closed、M3 自定义规则编辑器、双桶预算 80%/100% 熔断、缺失 `usage` 运行次数上限、回退模型链与连续失败降级）；独立周期习惯复盘任务与「习惯提案」子页（unified diff 审阅、采纳/编辑采纳/14 天拒绝冷却、记忆与习惯 Markdown 编辑器、快照一键回退）；完整中英文 README 与贡献者文档。
- **验收**：新建/导入分身默认 `observe`；黑名单危险命令在 `readonly`/`workspace-write` 与所有 `system` 轮次 100% 拦截；`ask` 超时 30 分钟自动拒绝；`interactive` 编码消耗不触发 `autonomous` 预算暂停；显式纠正或手动改稿生成 `HabitProposal` diff，采纳可快照回退，越权提案（改 `mode`/`budget`/`sinkBindings`）被 Host 硬拒绝。

---

## 7. 交由实现者决定的细节（Left to the Builder）

- 仓库内部目录组织（单包 `src/{host,client,shared}` 分层）、`tsdown` / `tsconfig` / `vitest` / linter 配置。
- 内部 TypeScript 类型与 zod schema 具体命名、HTTP 路由精确前缀（如 `/__dafeiyu/*`）与响应分页字段（均须遵守 `WebAuthPolicy`）。
- React 组件拆分、CSS 变量/样式复用（跟随 DSH 原生主题 token）与 unified diff / cron / rrule 纯 JS 库选型（需保证 Windows/macOS/Linux 免 C++ 编译安装）。
- `dafeiyu_search_memory` 底层实现（纯 JS 关键词检索或无需原生编译的索引）。
- 原创鲸鱼娘 SVG 的具体 Bézier 路径坐标（须符合 §5.1 视觉风格与尺寸约束）。
- `dafeiyu-steward`、`daily-recap` 与 `HabitReviewer` 的具体 Prompt 措辞（须满足 §5.3 / §5.7 / §5.9 契约）。

---

## 8. 提案默认值速览（供审阅核对）

| 项 | 默认值 `[提案默认值]` | 说明 |
|---|---|---|
| 目标 DSH 版本 | `>=0.3.0-rc.1 <0.4.0` | 可在 `package.json` 调整 |
| 数据目录 | 固定 `$DSH_HOME/dafeiyu/` | 避免与 `storageDomain`/`owner.lease` 脑裂 |
| 定时调度器 | 内部持久化调度器（不镜像 `dsh-schedule`） | 仅 Owner 运行，支持抖动与零 LLM 空轮询 |
| Worker 会话策略 | `Watcher` 无 Session；`TaskRun` 每次独立会话 | 隔离优先，保留「跳转原会话」 |
| 并发槽位 | `TaskRun` 全局 `3` 后台 + `1` 人类优先；`Watcher` 独立 `2` 槽 | 互不饿死 |
| `TaskRun` 提问方式 | 禁用阻塞 `ask_user`，结束返回 `needs_input` 后新跑续接 | 避免占死并发槽 |
| `checkpoint` 实现 | Git safety ref `refs/dafeiyu/checkpoints/*`，非 Git 升级 `ask` | 不污染 commit 历史；v1 仅展示还原命令 |
| 预算双桶与上限 | 仅 `autonomous` 受 100% 硬限（全局 `2M` / 单分身 `500K` 等效 token/日）；缺失 `usage` 限 `20` 次/日 | `interactive` 仅统计；缓存 token 按 `0.1×` 折算 |
| 顶部新增 Tab | 3 个（`任务卡片` / `全天候分身` / `复盘与习惯`） | 避免顶部栏溢出 |
| 压缩 / 分段轮换 | 压缩 `0.65`；压后仍 `>= 0.55` 或满 `3` 次压缩或跨日且 `>= 6` 轮 | 设置页可调 |
| 免打扰 / 审批超时 | `23:00–08:00`；`ask` 超时 `30` 分钟自动拒绝 | 设置页可调 |
| 保留期 | 活动池 `30` 天 / 任务会话 `30` 天 / 归档分段 `90` 天 / 拒绝冷却 `14` 天 | 设置页可调 |
| 周期习惯复盘 | 独立内部任务（每日 `22:30` 有反馈时 + 每周日 `21:00`） | 不与 `daily-recap` 强绑 |
| v1 输出出口 | `panel` + `markdown-export`（同日覆盖）+ `webhook` | 不含 IM 适配器，经 `Sink` 注册表扩展 |
