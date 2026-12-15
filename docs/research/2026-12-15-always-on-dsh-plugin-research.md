# DeepSeek Harness 全天候运行插件：竞品调研、生态考察与产品定义（v0.1）

> **调研日期**：2026-12-15  
> **目标**：为构建一款让 DeepSeek Harness（`dsh`）具备类似 OpenAI Dots / Meta Muse / Claude Duet 全天候（Always-On）运行能力的插件提供一手事实依据、竞品对照、社区方案评估与产品定义草案。  
> **状态**：草案（待确认产品定位与 MVP 边界；尚未编写业务代码）。  
> **事实口径**：GitHub Star 数、最近提交日期、npm 版本与 `deepseek-harness` 源码结构均于 2026-12-15 实时核验；商业闭源产品的未公开内部机制已明确标注为「社区/第三方观察」。

---

## 一、核心结论（Executive Summary）

1. **市场已进入「Always-On Agent」爆发期，但本地自托管与云端巨头存在明显结构性断层。**  
   2026 年 9–12 月，Meta Muse（9 月 8 日）、OpenAI Dots（9 月 29 日发布、12 月 2 日全球扩面）、Anthropic Claude Duet（10 月 21 日预览、12 月 10 日全面开放）以及 Google Gemini Agent 密集落地，把交互范式从「响应式对话框」推进到「云端专用 VM + 后台主动巡检 + 审批卡片/行动门禁 + 长期记忆」。它们的共同痛点是：**生态锁定、黑盒不可编辑记忆（Dots 尤甚）、共享额度消耗极快（Duet/Dots）、隐私与地域限制、无法触达本地私密环境与中文 IM 生态**。
2. **不要把 DSH 当成 `0.1.x` 来重造轮子——DSH `0.3.0-rc.2` 已经内置了大量「常驻底座原语」。**  
   官方仓库（295.3k★，2026-12-14 更新）已提供 `dsh-schedule`（宿主级持久化定时提醒）、`dsh-session-auto-resume`（重启/崩溃自动续跑）、`dsh-im-bundle`（基于 Satori 的飞书/QQ 宿主级 IM）、`dsh-webhook`、`dsh-connector-*`（飞书/钉钉/企微/Notion/Linear/腾讯文档/腾讯会议）、`dsh-action-cards`、`dsh-user-approval`（可插拔 waterfall 审批）、`dsh-exec-host`（远程执行守护进程）以及 Desktop 关窗驻留托盘。
3. **DSH 生态（`awesome-dsh-plugin` 收录 15,717 个插件）呈现「两端极重、中间极碎」的格局，真正的高价值空白在「原生插件形态的 Always-On 控制面」。**
   - **重壳/独立 App 端**已有强势项目：`DS-Bot`（10.5k★，长期多 Bot 群聊团队，但锁定 `0.2.2-rc.5` 并走向独立 App）、`LobsterAI`（6.7k★，网易有道开源全栈桌面+原生移动 App，内置 DSH）。
   - **垂直方向**已有代表：`dsh-superagent-prototype`（25.5k★，官方单仓库 GitHub+飞书研发代理原型，`danger-full-access`，停留在 `2026-11-03`）、`dsh-world`（647★，陪伴/养成向「数字生命」）。
   - **生产力/个人全天候插件端极度碎片化**：闹钟（`dsh-proactive` 18★）、条件哨兵（`fuhefei/dsh-sentinel` 25★）、事件门铃（`dsh-event-gate` 1★）、守护进程（`dsh-daemon` 11★）、断线续跑（`dsh-continue` 8★）、自动权限分类器（`dsh-auto-classifier` 1★）、移动端 PWA（`dsh-duet` 0★）、记忆梦境（`dsh-dreaming` 1★）全部分散在 0–36★ 的单点插件里。
4. **真正的工程壁垒不在「写个 cron 或接个飞书」，而在六个没人统一打通的硬骨头：**
   - **统一的全天候内核与注意力预算**（把定时、事件、心跳、IM、人工指令收口为一套状态机，静默回收无事唤醒，绝不刷屏）。
   - **无人值守安全边界与权限阶梯**（DSH 沙箱默认只限「写」不限「读」，且 `subagent`/`workflow-ptc`/外部 MCP 可绕开限制；需要把 `dsh-superagent` 的 `observe` 试运行 + `Mandate`、Dots 的 Custom Rules、Muse 的 Sentinel 门禁结合到宿主层）。
   - **离机/跨渠道闭环审批**（`dsh-im-bundle` 默认只在本地界面等审批；人不在电脑前时，要么挂死，要么被迫开 `danger-full-access`）。
   - **长跑卫生与 DSH 上游限制治理**（规避归档会话不释放内存 `C26`、大量历史会话拖慢启动 `C27`、心跳污染上下文、死循环烧 token 账单）。
   - **单宿主租约与 24/7 保活协同**（Desktop 与 `dsh web` 共享 `$DSH_HOME` 但 `im-bundle`/`schedule`/`session-auto-resume` 要求单进程独占；Windows 关机/重启/休眠恢复与跨平台保活）。
   - **可透明编辑的分层记忆 + 睡眠整理（Dreaming）**（默认轻量透明 Markdown/SQLite，同时可桥接 `EverOS`/`OpenViking`/`MemOS` 等社区记忆层）。
5. **推荐定位（待用户拍板）**：**不做另一个独立 Desktop App、不重造 10 个 IM 协议、不做拟人陪伴宠物**，而是做一款 **DSH `0.3.x` 原生可组合的「全天候代理内核 + 注意力收件箱」插件包（暂称 `dsh-sentinel-core` / `dsh-alwayson`）**——默认先提供**单助手 + 后台异步 Worker + 无人值守安全门禁 + 统一唤醒/静默回收 + 透明记忆/夜间整理 + 外部 IM/移动审批桥接**，既能「装进现有 DSH 开箱即用」，也能「复用 `xmanrui/dsh-im` / 官方 `dsh-im` / `dsh-Go` / 任意记忆插件」。

---

## 二、商业全天候产品深度对比（Dots / Muse / Duet / Gemini Agent）

> **什么是「全天候 Agent」？** 与传统聊天机器人不同，它具备 6 个共同特征：① **跨会话持久存在**（关掉页面/手机继续跑）；② **主动触发**（定时、事件、后台心跳，不等人类发问）；③ **独立执行环境**（带文件系统/浏览器/工具的长生命周期沙箱或宿主）；④ **长期记忆与后台整理**（跨天/跨周记住偏好与未竟事项）；⑤ **有分寸的打扰**（只汇报结果、阻塞或需拍板事项）；⑥ **分级权限与外带审批**（只读自主、有副作用拦截）。

### 2.1 四大云端产品横向矩阵

| 维度 | OpenAI Dots | Meta Muse（代号 Hatch） | Anthropic Claude Duet | Google Gemini Agent |
|---|---|---|---|---|
| **发布与节奏** | 2026-09-29 发布；2026-12-02 扩至全球（含 EEA/UK/CH） | 2026-09-08 美国首发；2026-12 扩至欧盟 | 2026-10-21 预览；2026-12-10 放开 150+ 国家 | 2026 年改版上线（美/加/澳/韩等） |
| **定位人群** | 通用职场 / 跨应用协作 / 企业 | 消费级个人生活 / 交易跑腿 / 小微商家 | 知识工作者 / 自由职业 / 小企业主 | Google Workspace & Android 重度用户 |
| **底层模型** | GPT-6 Astra / GPT-6.1 Terra | Muse Spark（主力/免费）/ Muse Wonder（付费旗舰） | Claude Opus 5.5 | Gemini 前沿系列 + Gemini Live |
| **定价与计费** | 含于 ChatGPT Plus / Pro / Business / Enterprise（Plus 有日限额） | 免费版 + Power \$20/月 + Maximum \$100/月 | 含于 Pro（\$20）/ Max（\$100–\$200）/ Ultra / Team（**与普通聊天共享额度**） | 个人账号免费层逐步开放 |
| **执行环境** | 专属云端电脑 + 完整浏览器（支持委派本地 Codex 等） | 专属 Cloud Hypervisor microVM（2 vCPU / 8 GiB RAM）+ `systemd-nspawn` Cell（Rust 引擎 Hatch） | 专属云端 VM + 远程浏览器；可联动 Claude Code（Routines / Channels / self-hosted-runner） | Google Cloud Agent Compute Engine 隔离 VM |
| **交互入口** | ChatGPT（Web/桌面/移动）、Slack、Teams、语音 | 独立 iOS/Android/Web、WhatsApp、Mac 桌面端（及硬件） | Claude（iOS/Android/Mac/Web）、实时语音 | Gemini App 单一连续对话标签页、Gemini Live（挂断后继续执行） |
| **生态连接** | 4,000+ 第三方应用集成 | 消费类连接器（邮件/日历/购物/健康/Stripe Link/Meta 商家） | 继承 Claude 已有连接器、Skills、MCP | 原生打通 Gmail / Calendar / Drive / Docs / Sheets / 电话拨号 |
| **主动性与调度** | 后台只读巡检、定时任务、Scheduled & Activity 面板；*（社区观察：含 Heartbeat Dreamers 后台抽样更新）* | 长期计划跟踪、日常摘要、定时/日程；后台跑腿后推送 | 晨报（Morning Brief）、主动先发消息、后台监控；Claude Code 侧有 Routines（cron/webhook/GitHub）与 Channels（推流） | 连续线程异步执行、后台网页办事、挂断语音后继续 |
| **安全与审批模型** | **Custom Rules 权限阶梯**（自主 / 预审 / 必确认 / 禁止），不可覆盖系统底线 | **Sentinel 进程外门禁** + `hatch-authd` **凭证代持**（容器内只见替身 token）+ eBPF/LSM **污点追踪**拦截敏感外发 | **Action Cards 硬拦截**（发送、付款、签署、删除必须人工点确认） | Google Password Manager / Google Pay 最终确认弹窗 |
| **记忆模型** | 个人记忆 + Dot 独立后台笔记（双流） | 跨会话持久化记忆与偏好档案 | 继承 Claude 账户记忆与 Skills | 单一永不重置的连续线程上下文 + Google 个人数据 |
| **核心痛点 / 公开批评** | 1. **单条 Dot 记忆无法查看/编辑/删除**，只能删整个 Dot<br>2. 偶发过度主动打扰团队<br>3. 隐私「行为影子」担忧<br>4. 重度使用易撞额度上限 | 1. 偏消费场景，复杂工程/研发弱<br>2. 第三方媒体（ZDNET/CNET 等）曝光桌面端过度同步个人消息的隐私争议<br>3. 安全审计（NebuSec）指出早期 `GET`/`HEAD` 出站分类边界缺口 | 1. **后台巡检快速榨干共享聊天额度**（Pro 用户易被限流）<br>2. 暂不支持 EEA / UK / 瑞士<br>3. 实时接管云端浏览器体验弱于竞品 | 1. 强绑定 Google 生态<br>2. 开放地域有限<br>3. 不适合本地代码库/私有内网 |

> 注：Meta 同时有面向开发者的终端编码框架 **Muse Code**（事件日志 append-only、后台 worktree 并行子代理），与消费级全天候个人代理 **Meta Muse** 需区分。OpenAI Dots 的「Heartbeat Dreamers / Tier A-C」来自社区逆向与第三方分析，非 OpenAI 官方文档术语；Meta Muse 的 `2 vCPU / 8 GiB`、`UID 131072` 映射、`hatch-authd` 与出站审计来自 NebuSec / CSA 等第三方技术分析。

### 2.2 四个最值得 DSH 插件直接「偷师」的设计

1. **Meta Muse 的「权限分离（Cell vs. Sentinel）」**：永远不要让阅读不可信外部数据的 LLM 进程自己掌握审批权和明文凭证。在 DSH 上应落为「宿主层确定性策略引擎 + 凭证只存 `dsh-credentials` / 窄口代理 + 读/写/外发分级能力预设」。
2. **OpenAI Dots 的「Custom Rules 四档权限阶梯」+「Activity 视图」**：把「行为风格（Prompt）」与「动作权限（自主 / 预审 / 必确认 / 禁止）」严格拆开；后台干了什么都在可追溯的 Activity 面板里一眼可见。同时**反向吸取 Dots 的教训**：每条记忆必须可查、可改、可删、可溯源，绝不做黑盒记忆。
3. **Claude Duet 的「Action Cards + 晨报/摘要 + 独立预算意识」**：高风险动作统一收束为结构化待审批卡片；把低紧急度信息打包为固定时段简报（如早报），而不是全天叮咚推送；**反向吸取 Duet 的教训**：后台任务必须有独立预算上限与便宜模型路由，绝不偷偷刷爆主账号额度。
4. **Google Gemini Agent 的「单一连续主线程」**：用户不需要在几十个碎片化的 cron 历史会话里找「我的助理刚才干了什么」。前台保持稳定、连续的沟通入口（主线或按主题分频道），后台隔离执行具体任务。

---

## 三、通用开源全天候 Agent 框架考察

在看 DSH 生态前，先看 2026 年主流通用开源方案（以下均为 2026-12-15 GitHub API 实测数据）：

| 项目 | Stars | 协议 | 最近提交 | 语言 | 核心哲学 / 架构亮点 | 局限与与 DSH 的关系 |
|---|---|---|---|---|---|---|
| [openclaw/openclaw](https://github.com/openclaw/openclaw) | **396.2k** | MIT | 2026-12-15 | TypeScript | **「围绕消息网关包装 Agent」**：常驻 Gateway 守护进程接入 20+ IM；`SOUL.md` / `MEMORY.md` / `memory/YYYY-MM-DD.md` + 混合检索；`HEARTBEAT.md` 轻量巡检清单 + `cron` | 代码体量庞大、配置较重、历史上安全面广；社区已有 ClawHub 插件把 DSH 嵌入 OpenClaw，但用户希望留在 DSH 生态内 |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | **272.4k** | NOASSERTION* | 2026-12-15 | Python | **「围绕学习型 Agent 包装网关」**：从历史任务自动沉淀可复用 Skill；`MEMORY.md` + 按用户隔离 `USER.md`（冻结快照注入保 KV cache）；支持 Docker/Modal/Daytona 执行后端 | 持续反思与多轮循环 token 消耗偏高；其「冻结快照记忆 + 技能沉淀」非常值得借鉴 |
| [zeroclaw-labs/zeroclaw](https://github.com/zeroclaw-labs/zeroclaw) | **33.8k** | Apache-2.0 | 2026-12-15 | Rust | **极致轻量/边缘设备**：单二进制、低内存（<5MB）、亚 10ms 启动，适配树莓派/ESP32 | 缺少 DSH 的桌面/Web 工作台与庞大插件生态 |
| [qwibitai/nanoclaw](https://github.com/qwibitai/nanoclaw) | **31.3k** | MIT | 2026-12-14 | TypeScript | **极简容器强隔离**：代码极小易审计；每个聊天群/会话映射到独立 OS 容器（Linux/Apple Containers），凭证存外部金库 | 功能面窄，但「单聊单容器 + 外部凭证金库」是自托管安全标杆 |
| [letta-ai/letta](https://github.com/letta-ai/letta) | **25.7k** | Apache-2.0 | 2026-10-18 | Python/TS | **虚拟上下文与 Sleep-time 记忆**：OS 风格分层自编辑记忆、Git-backed 上下文仓库、跨模型迁移状态 | 偏记忆引擎与开发框架，不是开箱即用的多渠道个人助理 |
| [RightNow-AI/openfang](https://github.com/RightNow-AI/openfang) | **18.3k** | Apache-2.0 | 2026-07-02 | Rust | **Agent OS**：自主后台定时「Hands」、WASM 沙箱、Merkle 审计链、40+ 渠道 | 近期提交停滞在 2026-07，生态活跃度不及 OpenClaw/Hermes/DSH |

> `*` GitHub API `license.spdx_id` 返回 `NOASSERTION`（通常为自定义或多协议 LICENSE），如需商用/引用请查阅其仓库 `LICENSE` 原文。

**一句话总结通用开源启示**：OpenClaw 证明了 **Gateway + 透明 Markdown + `HEARTBEAT.md` + `cron`** 是用户最容易理解的心智模型；Hermes 证明了 **冻结快照（保 prompt cache）+ 经验沉淀** 是长跑降本增效的关键；NanoClaw 证明了 **容器级隔离 + 外部凭证** 是无人值守的终极防线。

---

## 四、DeepSeek Harness (`0.3.0-rc.2`) 原生底座与真实限制

DeepSeek Harness（[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，**295.3k★**，MIT，2026-08-13 创建，2026-12-14 更新至 `0.3.0-rc.2`）基于 **Cordis**（源自 Koishi 的时空可组合插件内核），**没有特权核心，万物皆插件**。

### 4.1 `0.3.0-rc.2` 已内置的关键原语（直接复用，切勿重造）

| 能力域 | 官方包 | 现状 | 核心能力与关键约束（源自官方 README / subsystem docs） |
|---|---|---|---|
| **定时调度** | `@deepseek-ai/dsh-schedule` + `tool-schedule` + `ui-schedule` | 已内置于 `web-app` | 支持一次性、5 段 Vixie cron、RFC 5545 RRULE（含时区）；投递到 `session` / `new_once` / `new`；重启保留任务且仅补发最近一次错过。<br>**限制**：**宿主必须运行**；启动时全量加载任务与历史到内存；无失败重试循环；`flush` 与 `ack` 分离（at-least-once）；回执只证明进入收件箱，不证明执行完成；`new` 目标最小间隔 60s；无任务级鉴权。 |
| **重启自愈** | `@deepseek-ai/dsh-session-auto-resume` | 实验包（默认关） | 标记运行中的普通 Session；正常重启自动续跑，崩溃循环（`settleMs` 60s 内退出）改为右上角恢复卡片询问；支持并发度与 Web 报告。<br>**限制**：仅标记普通会话（不含 subagent）；**单 `$DSH_HOME` 单宿主**（双进程争抢报 `session/writer-held`）；超过 `settleMs` 后的晚崩溃按 settled 处理。 |
| **IM 宿主** | `@deepseek-ai/dsh-im-bundle`（含 `dsh-im`、`cordis-plugin-im-core`、Lark/QQ、`im-session-commands`） | 实验包（需手动安装） | 基于 Satori 协议；支持飞书/QQ 扫码建 Bot；`ctx.im.sources` 准入表；持久化收件箱与外发回执；支持 `steer` / `followup` / `inject`（不唤醒空闲会话！）三种投递；内置 `/stop` `/clear` `/new` `/status` `/compact`。<br>**限制**：仅 WebSocket 长连接（无 webhook 入站与历史回补）；**单 `$DSH_HOME` 单进程独占**；**审批请求挂在宿主自身审批界面**（不会自动推到 IM）。 |
| **Webhook** | `@deepseek-ai/dsh-webhook` + `webhook-github` | 实验包 | 提供 `ctx.webhookRuntime` 注册可信规则，将外部事件转为新 Session（`source.kind: "webhook"`）；支持信号取消。<br>**限制**：仅内置「新建根会话」一种动作；不等待空闲、不检查回复、不做去重（重复 `deliveryId` 会重复触发）。 |
| **审批与交互** | `dsh-user-approval`、`dsh-user-questions`、`dsh-action-cards`、`dsh-permission-presets` | 核心内置 | `ctx.approval` 提供 `approval/request` **waterfall 拦截器**与 `approval/asked` / `approval/decided` 审计日志（`never` 策略在 waterfall 前强制执行，`prepend` 不可绕过）；`action-cards` 支持模型在回复末尾输出 `action-card` 卡片，经 `reconcile` 对账后由用户点击触发。 |
| **多代理与长期目标** | `dsh-goal`、`dsh-subagent`（含 `subagent-oar` 调 Codex/Claude Code）、`dsh-agent-team`、`dsh-worktree`、`tool-ralph` | 核心/实验 | `goal` 提供同会话事件溯源目标循环；`agent-team` 提供共享任务 DAG；`subagent-oar` 可一键委派本地 Claude Code / Codex；`worktree` 支持 Git 隔离工作树。 |
| **连接器与远程执行** | `packages/connector/{feishu,dingtalk,wecom,linear,notion,tencent-docs,tencent-meeting}`、`dsh-exec-host`（local/ssh）、`dsh-device-hub`、`dsh-credentials`、`dsh-authorization` | 核心/实验 | 已有主流办公连接器；`exec-host` 允许工具在远端机器守护进程上运行；`credentials` 提供 `CredentialRef`（配置不落明文）；`device-hub` 管理已认证设备与在线状态。 |
| **桌面常驻** | `apps/desktop` | 稳定 | 关闭主窗口默认隐藏到系统托盘（Windows/macOS 均保持页面与 Host 运行、任务继续）。<br>**限制**：与 CLI `dsh` 共享 `$DSH_HOME` 数据，但**插件激活与 lockfile 独立**；进程崩溃或系统重启不会自动拉起。 |
| **浏览器与桌面操控** | `dsh-browser-use`、`dsh-computer-use`（`cua-windows` / `cua-macos` / `app-cast`） | 内置 | 已支持每会话独立浏览器所有权与 Windows/macOS 原生桌面操作。 |
| **明确缺失的官方能力** | — | **无** | **无官方 `packages/memory`**（仅有 `session-query` 检索与 `compaction` 压缩）；**无官方 `daemon`（OS 级自启/看门狗）**；**无官方 `heartbeat` / 静默回收**；**无官方跨渠道审批桥接**；**无官方无人值守预算/熔断器**。 |

### 4.2 必须在架构期规避的 5 个 DSH 真实硬坑

以下全部来自上游源码、社区实测与 `Fei-Craft/DS-Bot` 的《DSH 让步总账》（2026-11-30 更新）：

1. **长跑内存泄漏（`DS-Bot` C26）**：`dsh-api-session-controller` 调用 `ctx.agents.resume()` 时丢弃了 `dispose` 句柄，归档 Session 仅通过 `ArchivedSessionGate` 拦截，不释放内存中的 live Agent/Session，也不触发 `agent/disposed`。**后果**：如果定时/心跳每次新建一个 Session，7×24 运行会持续泄漏内存。
2. **启动扫盘线性退化（`DS-Bot` C27）**：`dsh-workspace` 启动期对磁盘**全部** Session（含已归档）串行执行 `realpath(cwd)` + `stat()`。**后果**：长期积累数千个一次性 cron/heartbeat 会话会让宿主重启越来越慢。
3. **沙箱只限「写」、不限「读」**：DSH 默认 `workspace-write` 沙箱与 `headless` 预设不限制读取 `$DSH_HOME/sessions/**` 或用户主目录，且 `subagent` / `workflow-ptc` / `skill` / 沙箱外 MCP 均可成为越权或外发通道。无人值守场景必须用**白名单式专用 preset** + `tools/pre-execute` 拦截，或配合独立 OS 账户 / Docker / `exec-host` 隔离。
4. **单 `$DSH_HOME` 单进程冲突与 Windows 细节**：同时开启 Desktop 与后台 `dsh web` 会导致 `im-bundle` 抢事件、`session-auto-resume` 报 `session/writer-held`、`schedule` 双重触发。必须通过「单主租约文件（如 `fuhefei/dsh-sentinel` 的 lease 模式）」「独立 profile + 独立 `DSH_HOME`」或「Desktop/Web 作为远端客户端连接常驻 daemon」解决。此外，DSH `v0.2.2-rc.3+` 将注册 HTTP 路由默认改为 `WebAuthPolicy: required`（探活路由需显式 `auth: 'anonymous'`，变更路由必须鉴权 + 同源/CSRF 校验）；Windows 上 `pnpm.ps1` 不能经 `shell: true` 交给 `cmd` 执行。
5. **官方插件 `dsh-superagent-prototype` 的版本代差**：DSH 迭代极快（`0.1.x` → `0.2.x` 改了 `shell.run` → `shell.execute` 等，`0.2.1-rc.2` 要求 Node 24+，现已到 `0.3.0-rc.2`）。`DS-Bot` 采用的「运行时能力探测 + 双模适配器（`D1` 零唤醒注记 `appendNote`、`D2` 幂等投递键、`D3` `session/before-prompt` 门禁、`D4` `exec.yieldTurn`）」是应对上游 API 演进的成熟模式。

---

## 五、DSH 社区开源生态全景考察

截至 2026-12-15，[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（26.7k★）共收录 **15,717** 个插件（其中 `Workflow & Automation` 1,015 个、`Development & Runtime` 841 个、`Usage & Billing` 831 个、`Memory` 650 个、`Notifications & Integrations` 491 个、`Remote & Mobile` 432 个、`Security & Permissions` 399 个、`AGI Architecture Exploration` 134 个）。

### 5.1 必须重点研究的 5 个标杆项目

| 项目 | Stars | 协议 | 最近提交 | 形态 | 定位与核心设计 | 与我们要做的插件的差异/启示 |
|---|---|---|---|---|---|---|
| [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) | **25.5k** | MIT | 2026-11-03 | DSH Bundle（研究原型，锁 `^0.2.1-alpha.2`） | 官方团队级单仓库主动研发代理（GitHub + 飞书）。核心哲学：**「占用最少人类注意力，提供最大价值」**。领域模型：`Source → Trigger → Thread → Eval(Gate+Assessment) → Mandate → Ticket → Assignment → Executor`。 | **设计理念满分，但工程形态不适合个人通用全天候**：单 GitHub 仓库、强依赖 `tmux`/`gh`/`lark-cli`、双 preset 均以 `danger-full-access` 跑在宿主机、无定时/心跳 Source、无长期记忆、已停止更新。**其 `observe` 试运行模式、`Mandate` 版本化授权、`Attention` 面板、5 秒命令转后台、人类插队预留 +1 槽位值得直接继承。** |
| [Fei-Craft/DS-Bot](https://github.com/Fei-Craft/DS-Bot) | **10.5k** | Apache-2.0 | 2026-12-15 | 独立桌面 App + DSH 插件 + Docker（锁 `0.2.2-rc.5`） | **长期多 Bot 群聊团队**（类似 Slack/飞书里养一支 AI 团队）。每个 Bot 单一连续对话（上下文满自动分段续接）、独立工作目录与浏览器、公私分层记忆、群聊协作、定时任务、IM/手机/本地 API 网关。 | **最强的生态直接竞争者（也是最好的工程老师）**。差异点：它偏向「多 Bot 群聊组织」且主动走向独立 App（锁定旧版 DSH 减少妥协）。如果用户想留在原版 DSH `0.3.x` 内、要一个轻量专注的「个人全天候控制面（Dots/Muse/Duet 体验）」而非「重型多 Bot 独立壳」，仍有清晰生态位。 |
| [netease-youdao/LobsterAI](https://github.com/netease-youdao/LobsterAI) | **6.7k** | MIT | 2026-12-15 | 全栈桌面 + 原生 iOS/Android App | 网易有道开源本地优先桌面 Agent，内置 DSH 运行时；带侧栏实时成果共编、原生移动端审批/语音、SQLite 调度器、7+ IM 渠道。 | 大厂全栈打包 App，不是装进原版 DSH 的插件；证明了「DSH + 移动端审批 + SQLite 调度 + IM」是主流正确组合。 |
| [chenkezhen480/dsh-world](https://github.com/chenkezhen480/dsh-world) | **647** | MIT | 2026-12-14 | 原生 DSH 插件 | **陪伴/养成向全天候世界**（「给鲸鲸一个会记得、会生活的世界」）。自唤醒世界线、日记/自述、只留对话的压缩、微信/QQ、独立 Edge 与学到的操作、Windows 任务栏/通知信箱、世界控制台（含花费/作息/额度）。 | **原生插件形态 Star 最高（除工具类外）**。验证了纯靠 DSH 公开接口完全可以实现高质量 24/7 运行；但其心智是「虚拟生命/陪伴养成」，而非「严肃的个人/工作事务托管」。其「别处的动静（只告知条数与时间，不强行唤醒）」是非常克制的注意力设计。 |
| [GnaneshKunal/dsh-duet](https://github.com/GnaneshKunal/dsh-duet) | **0** | MIT | 2026-12-14 | 原生 DSH 插件（`0.3.0-alpha.1`） | 明确对标 **Claude Duet** 的 `/duet` 消息风格 PWA：主线程「Everything」+ 频道、异步 Tasks、`made/` 交付物、Routines、线程内审批卡片、VAPID Web Push、Tailscale 扫码连手机、语音模式、离线缓存。 | 2026-12-06 新建，Star 虽为 0 但产品品味极佳：**「只加 DSH 没有的概念（频道、任务列表、屏幕），其余全部复用 DSH」**。局限：无 OS 级 daemon 保活、无无人值守安全分类/权限阶梯、无夜间记忆整理、无事件驱动哨兵、偏 macOS 语音栈。 |

### 5.2 按能力层拆解社区高复用组件（避免重造轮子）

| 能力层 | 代表项目（Stars / 协议） | 现状评估 | 建议策略（复用 / 借鉴 / 自建） |
|---|---|---|---|
| **IM 接入** | [xmanrui/dsh-im](https://github.com/xmanrui/dsh-im)（4.1k★, MIT, 官方赞助）、官方 `dsh-im-bundle`、[harryzhz/dsh-lark-bridge](https://github.com/harryzhz/dsh-lark-bridge)（7★, MIT） | `xmanrui/dsh-im` 已覆盖微信/飞书/钉钉/企微/QQ/Slack/TG/Discord/WhatsApp/iMessage 10 渠道；官方 `dsh-im-bundle` 原生支持 Satori（飞书/QQ） | **绝不重造 10 个 IM 适配器**！面向抽象 Channel 接口（优先对接官方 `dsh-im` / `xmanrui/dsh-im` 桥接，另提供轻量 Webhook/Push/飞书卡片适配） |
| **移动端远程访问** | [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)（55.0k★, AGPL-3.0）、[liguobao/ds-harness-remote](https://github.com/liguobao/ds-harness-remote)（4.7k★, MIT）、[shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket)（3.3k★） | 手机遥控 DSH 已经非常卷且成熟 | **不写原生 iOS/Android App**！通过 **IM 交互卡片** + 可选 **轻量响应式 Web/PWA 控制台**（配合 Tailscale / `ds-harness-remote` / `dsh-Go`）触达手机 |
| **长期记忆** | [volcengine/OpenViking](https://github.com/volcengine/OpenViking)（43.7k★）、[EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)（14.1k★）、[MemTensor/MemOS](https://github.com/MemTensor/MemOS)（12.6k★）、[zilliztech/memsearch](https://github.com/zilliztech/memsearch)（3.1k★）、`dearbld/dsh-living-memory`（4★）、`natgurlain/dsh-dreaming`（1★） | 通用记忆插件多达 650 个，但与「全天候唤醒 + 夜间整理 + 可编辑 UI」无缝集成的少 | **内置极简默认实现**（人类可读 Markdown：`USER.md` / `MEMORY.md` / `memory/YYYY-MM-DD.md` + SQLite FTS5，支持冻结快照与逐条增删改），并暴露 **Memory Provider 契约**以便外挂 EverOS/OpenViking |
| **主动唤醒（闹钟/门铃/哨兵）** | [fuhefei/dsh-sentinel](https://github.com/fuhefei/dsh-sentinel)（25★, BSD-3-Clause）、[john-walks-slow/dsh-proactive](https://github.com/john-walks-slow/dsh-proactive)（18★）、[Kanadego/dsh-heartbeat](https://github.com/Kanadego/dsh-heartbeat)（36★, MIT）、[Willmylife/dsh-event-gate](https://github.com/Willmylife/dsh-event-gate)（1★, MIT） | `dsh-proactive` 的 `proactive_reclaim`（无事静默折叠为墓碑）与 `fuhefei/dsh-sentinel` 的 `sentinel.lease` 单主租约 + 5s 共享探针 + JSONL 侧车非常干净 | **自建统一 Trigger/Wake 引擎**（作为产品内核）：底层定时复用 `dsh-schedule`，整合「周期心跳 + 条件哨兵（文件/HTTP/命令/Webhook）+ IM/外部事件」，吸收 `proactive_reclaim` 与 `sentinel.lease` 机制 |
| **进程保活 / 看门狗** | [chenkai2/dsh-daemon](https://github.com/chenkai2/dsh-daemon)（11★, MIT）、[herenfor/dsh-sentinel](https://github.com/herenfor/dsh-sentinel)（0★, MIT, Win/WSL2） | `dsh-daemon` 踩遍了 macOS launchd TCC、Windows `pnpm.ps1`、`WebAuthPolicy` 401 重启风暴、单飞锁与 PID 复用坑 | **可选配套 CLI / 安装器**（`systemd` / `launchd` / Windows Task Scheduler 或托盘保活），同时优先兼容 **Docker / VPS 部署** 与 **DSH Desktop 托盘驻留**；**明确避免双进程冲突** |
| **故障自愈与韧性** | [weibaohui/dsh-continue](https://github.com/weibaohui/dsh-continue)（8★, MIT）、`SISCHOI/daruma`、`T-splines/dsh-llm-resilience` | 有序规则表按 429/额度/上下文超限/截断/崩溃路由续跑或换模型 | **复用官方 `session-auto-resume` 叠加轻量预算/熔断规则**（区分「可重试瞬断」与「额度耗尽/鉴权失败/连续空转死循环」，避免无限烧钱） |
| **安全门禁与审批** | [PAKIKNOWLEDGE/dsh-auto-classifier](https://github.com/PAKIKNOWLEDGE/dsh-auto-classifier)（1★）、[kenryu42/cc-safety-net](https://github.com/kenryu42/cc-safety-net)（2.2k★） | 通过 `tools/pre-execute` + `approval/request` waterfall 实现规则表 + LLM 语义判定 + git 快照 | **自建核心 Sentinel Gate**（这是 Dots/Muse 安全感的关键）：确定性规则表优先 + `Custom Rules` 四档阶梯 + `observe` 试运行 + 专用受限 Worker Preset + **跨渠道外带审批桥接**（IM/PWA 卡片回复直接 resolve `ctx.approval`） |
| **前台指挥台** | `StarsHarryZhu/dsh-assistant`（1★）、`Arrosam/dsh-fishball`（6★）、`geyonder/dsh-superagent-fleet`（5★）、`yingrui96/dsh-attention-board`（0★） | 验证了「Parent/Assistant 只管沟通与派活 + Worker 后台隔离执行」与「Attention 徽章」在 DSH 上非常顺手 | **自建轻量控制面（Attention Inbox + Activity + Rules + Routines + Memory + Budget）**，保持「健康状态不占空间」 |

---

## 六、产品定位选择（三条候选路线）

在动手设计前，必须明确产品形态——不同路线对应的工作量、护城河与竞争对手完全不同：

| 维度 | 路线 A：**薄壳 Always-On 内核插件**（推荐） | 路线 B：**对标 Dots/Duet 的独立消息式前端 + 内核** | 路线 C：**重型「云/容器一体化」个人 Agent 发行版** |
|---|---|---|---|
| **核心形态** | 原生 DSH `0.3.x` 插件包（Bundle），直接长在 DSH Desktop / Web 的侧栏与设置里；对外以标准化接口对接已有 IM/远程插件 | 在 DSH Web 上挂载 `/app`（类似 `dsh-duet`），提供完整的连续对话/频道/任务/交付物/审批/语音 PWA + 配套后台内核 | 独立打包 Docker Compose / 桌面壳（类 `DS-Bot` / `LobsterAI`），自带容器沙箱、凭证代理、Daemon、前端与精选插件 |
| **核心卖点** | **「装一个插件，把你的 DSH 变成 24/7 可信赖的 Dots/Muse」**；零侵入、复用用户全部现有插件与模型、紧跟 DSH `0.3.x` | 极致的消费者级 UX（像发微信/用 Duet 一样用 DSH），摆脱「一堆 Session 列表」的开发者心智 | 真正接近 Meta Muse 的强隔离与零配置体验，关掉笔记本也能在 VPS/NAS 24/7 跑 |
| **直接对手** | 无头部霸主（全是 0–36★ 单点插件，唯 `dsh-world` 647★ 偏陪伴） | `dsh-duet`（0★）、`DS-Bot`（10.5k★） | `DS-Bot`（10.5k★）、`LobsterAI`（6.7k★）、`OpenClaw`（396k★） |
| **MVP 复杂度** | **低–中**（聚焦控制面内核 + 精简 DSH 内嵌面板） | 中–高（额外承担整套聊天/PWA/语音/推送前端维护） | **极高**（安全/容器/打包/更新/跨平台客户端） |
| **最大风险** | DSH 原生 UI 限制（如多 Session 心智仍在）；需适配上游 `0.3.x` 变动 | 与 `dsh-duet` / `DS-Bot` / `dsh-Go` 正面撞前端；DSH 宿主更新易破 UI | 与大厂（网易有道）和 10k★ 社区团队正面硬刚，维护成本爆炸 |
| **演进路径** | **可自然演进**：v1 做内核 + DSH 内嵌面板 → v2 可选叠加轻量 `/inbox` 移动 PWA 或 Docker 部署包 | 起点较重，不易反向瘦身 | 起点最重 |

**推荐结论：优先走「路线 A（DSH 原生 Always-On 内核插件）」，并把前后端彻底解耦**（内核全部通过 Cordis 服务与认证 HTTP/Typert RPC 暴露）。这样：
- v1 就能快速在原版 DSH `0.3.x`（Desktop 托盘 / `dsh web` / VPS Docker）里跑出真正好用的全天候闭环；
- 手机端在 v1 先通过 **IM 卡片（对接官方 `dsh-im` / `xmanrui/dsh-im`）** 和 **现有远程客户端（`dsh-Go` / `ds-harness-remote`）** 闭环；
- v2 如果确实发现 DSH 原生前端限制了「单一连续对话 / 移动推送」体验，再无缝挂一个极简移动端 PWA（路线 B 的子集），或提供官方 Docker 模板（路线 C 的最小子集）。

---

## 七、产品定义草案（v0.1 · 基于路线 A）

> 以下为**提案（Proposal）**，所有标注 `[待确认]` 的条目将作为后续设计讨论的决策点。

### 7.1 产品愿景与一句话定位

- **一句话定位**：**DeepSeek Harness 的原生全天候运行时与注意力网关**——把被动的「聊天会话工具」升级为「**7×24 自主巡检、有事才敲门、权限可分级、记忆可编辑、预算有上限、数据留在自己手里**」的个人常驻代理。
- **目标用户**：已经在使用 DSH（本地电脑/Mini-PC 或自建 VPS/NAS），希望拥有 Dots / Muse / Duet 的全天候托付体验，但拒绝闭源锁定、黑盒记忆、高额共享订阅费或数据上云的开发者与重度效率用户。
- **核心价值公式（与 Dots/Muse 对比）**：
  - 像 **OpenAI Dots**：有专属后台巡检、四档权限阶梯（Custom Rules）、定时与事件自动化、清晰的活动流水；**胜在**记忆完全透明可编辑、可触达本地/私有环境、支持低成本国产/多模型分层路由。
  - 像 **Meta Muse**：有「执行体 vs. 门禁」权限分离、外带审批、面向真实事务的持续跟进；**胜在**开源可审计、零隐私黑盒同步、支持深度工程与知识工作。
  - 像 **Claude Duet**：有「晨报/摘要 + Action Cards 硬拦截 + 连续主线程感」；**胜在**独立预算熔断不爆主额度、无地域封锁、原生复用 DSH 1.5 万+ 插件。
  - 像 **dsh-superagent**：有「注意力最小化 + `observe` 试运行 + 授权 `Mandate` + 主控/执行分离」；**胜在**面向个人与多事务场景、不限于单 GitHub 仓库、安全默认收敛（非 `danger-full-access`）、内置记忆与定时/心跳/事件。

### 7.2 明确的非目标（Non-Goals）与反目标（Anti-Goals）

**Non-Goals（坚决不做）**：
1. 不做独立打包的 Electron/Tauri 桌面应用，不 fork DSH。
2. 不重造 10 个 IM 协议适配器（复用 `dsh-im` / `xmanrui/dsh-im` / 开放 Channel 适配接口）。
3. 不重造原生 iOS/Android App（复用 IM 卡片 + 可选 Web/PWA + `dsh-Go`）。
4. 不做拟人化陪伴/养成/好感度/虚拟小屋系统（那是 `dsh-world` 的赛道）。
5. 不在 v1 做多 Bot 复杂群聊组织（那是 `DS-Bot` 的赛道）。
6. 不强绑定单一外部向量库或记忆产品。

**Anti-Goals（即使技术跑通也算失败）**：
1. **垃圾推送**：每隔 15 分钟发一条「我刚看了一眼，一切正常」。
2. **账单刺客**：半夜陷入死循环或反复心跳重传大上下文，一觉醒来烧光额度。
3. **会话污染**：跑一周后 DSH 侧栏多出 500 个死掉的 `heartbeat-xxx` 会话，且把宿主内存/启动速度拖垮。
4. **虚假安全**：嘴上写着「请不要读取敏感文件」，实际给无人值守轮开了 `tool-fs` + `tool-pwsh` + `danger-full-access`。
5. **无人值守挂死**：触发一条需审批的操作后，因为没打开本地浏览器而永远卡死，既不通知也不超时降级。
6. **静默丢活**：宿主重启或 Windows 休眠唤醒后，进行到一半的长期任务悄无声息消失。

### 7.3 核心领域模型（8 个极简概念）

汲取 `dsh-superagent` 的克制抽象与 `OpenClaw`/`Dots` 的直观心智，整个内核只保留 8 个概念：

```text
[Sources: 定时 / 心跳 / 事件哨兵 / IM / Webhook / 人工]
                        │
                        ▼  (去重 / 防抖 / 幂等键)
                    [Trigger]
                        │
                        ▼
       [Triage & Policy Gate（先确定性规则，再廉价模型研判）]
          ├── ignore / record (observe 模式「本应接单」)
          ├── buffer  (入简报池，等晨报/晚报统一汇总)
          └── wake / accept ──▶ 签发版本化 [Mandate]
                                        │
                                        ▼
                            [Steward 主控（连续主线程）]
                             │   (只负责沟通/拆解/汇报/审批转达)
                             ▼  dispatch（按并发槽位，人类消息 +1 优先槽）
                            [Job / Ticket 异步工作项] ──▶ [Worker（复用/隔离的受限 Session）]
                             │                                   │
                             │  (遇到敏感动作/越界)                ▼
                             ▼                          [Sentinel Gate（tools/pre-execute & approval/request）]
                     [Attention 队列] ◀──── 需人工拍板 ─── allow / pre-check / ask / deny
                             │
                             ▼  (外带推送：DSH 面板 + IM 卡片 + 系统通知)
                          [人类决策]
```

1. **Steward（主控代理）**：一个（或按主题可扩展的少量）**单一连续**主线程。只挂载轻量沟通、查询、记忆、派活工具，**不挂载重型阻塞工具**，保证随时能秒回用户；上下文到达阈值时自动分段轮换，历史连续可读。
2. **Watch / Routine（触发源规则）**：统一管理两类主动来源：
   - **闹钟型（Routine / Heartbeat）**：复用 `dsh-schedule`（固定 cron/RRULE）+ 自适应心跳（支持抖动 jitter、免打扰时段 quiet hours、空转自动退避）。
   - **门铃型（Watch / Signal）**：文件目录变化（防抖合并）、HTTP/命令探针、本地 Webhook（复用/包装 `dsh-webhook` 并加幂等去重）、IM 入站消息。
3. **Rule & Mandate（权限规则与授权凭证）**：
   - 支持 **Dots 式四档权限阶梯**：`allow`（自主执行）、`checkpoint`（先记快照/低风险复核后执行）、`ask`（挂起并推外带审批）、`deny`（硬拒绝）。
   - 支持 **Superagent 式全局运行模式**：`off` / `observe`（只记录「本应做什么」，绝不真执行，新规则默认此模式！）/ `auto`。
   - 每次接单签发带版本号的不可变 `Mandate`（来源、强度、范围、规则版本），后续上下文消息不自动提权。
4. **Job（长期工作项）**：独立于 DSH Session 的持久化状态机（`queued` → `working` → `waiting_human` → `waiting_watch` → `ready` → `done` / `failed` / `stopped`）。跨重启存活；一个 Job 可在多轮/多个 Worker Session 上接力。
5. **Worker（执行体）**：受限的专用 DSH Preset（按任务分档：`readonly` / `workspace-write` / `scoped-tool` / `delegated-cli`）。命令超 5 秒自动转后台 job（保证随时接收新消息/停止指令）；**核心卫生机制**：采用**有限 Worker 会话池复用 + 定时 `proactive_reclaim` 静默墓碑折叠**，避免无限新建 Session 触发 `C26`/`C27`。
6. **Sentinel（守护门禁与预算熔断器）**：
   - 通过 `tools/pre-execute` 与 `approval/request`（`prepend: true`）拦截高危调用与越界读写；写操作默认自动打 git/文件快照（可选）。
   - **三层预算**：单次唤醒步数/时间上限、单日 token/费用上限、连续失败/429 熔断（达上限自动降级为 `observe` 并发出一条告警）。
   - **分级模型路由**：心跳/Triage/夜间整理默认走便宜快模型（如 Flash），复杂 Worker 执行走主力强模型，支持失败回退链。
7. **Attention & Digest（注意力收件箱与简报）**：
   - **Attention**：只展示「必须人介入」的条目（待审批、待回答问题、待验收结果、失败/预算告警）。支持超时自动降级（如 30 分钟未审批则安全取消/挂起，绝不默许放行）。
   - **Digest**：低优先级发现写入简报缓冲，按用户设定时段（如早 08:30 / 晚 21:00）合并推送；若缓冲为空则**完全静默**。
8. **Memory & Dreaming（透明记忆与夜间整理）**：
   - 默认存储为**用户完全可读、可编辑、可 Git 备份的本地 Markdown**（`USER.md`、`MEMORY.md`、`HEARTBEAT.md`、`memory/YYYY-MM-DD.md`）+ SQLite FTS5 索引（中文友好分词）。
   - 采用**冻结快照注入**（单轮/单段内不改写前缀，最大化 Prompt Cache 命中率，降低 24/7 成本）。
   - **Dreaming（睡眠整理）**：每日空闲/凌晨执行一次只读复盘，去重合并当日片段、提炼候选长期规则与未竟待办，**默认以可审查 diff / 候选列表呈现**（绝不静默篡改不可删黑盒记忆）。

### 7.4 分阶段路线图（MVP → v1.0 → v1.5）

| 阶段 | 目标 | 核心交付物 | 验收标准（示例） |
|---|---|---|---|
| **MVP（v0.2）** | 跑通**安全、省钱、不刷屏、不泄内存**的最小 24/7 单机闭环 | 1. 单主租约（防止 Desktop 与 `dsh web` 冲突）+ 持久化状态库（SQLite/`storageDomain`）<br>2. 统一 `Routine`（复用 `dsh-schedule`）+ `Heartbeat`（含 quiet hours、抖动、`proactive_reclaim` 静默回收）<br>3. `Steward` 主控 + 受限 `Worker` 异步派活（复用会话池 + 5s 转后台 + 人类 +1 槽位）<br>4. `Sentinel` 基础版（`observe`/`auto`、四档规则表、预算上限/熔断、分层模型配置）<br>5. DSH 侧栏 **Attention / Activity / Rules / Routines** 极简面板（严格遵循 `WebAuthPolicy`） | 连续空转运行 72 小时：无新发现时**零打扰消息**；侧栏无垃圾会话堆积；内存增长平稳；人为注入危险命令（如越界删文件/外发）100% 被 `Sentinel` 拦截并进入 Attention。 |
| **v0.5** | 补齐**离机闭环 + 事件门铃 + 透明记忆** | 1. **Channel 桥接层**：优先对接 `xmanrui/dsh-im` / 官方 `dsh-im-bundle`（飞书/微信/QQ/Telegram 等）<br>2. **外带审批回写**：手机 IM 收到审批卡片，回复/点击即可 resolve DSH 的 `ctx.approval` 与 `user-questions`<br>3. **Digest 简报缓冲**（早/晚报）+ **事件哨兵**（目录变化、HTTP/命令探针、去重 Webhook）<br>4. **透明记忆 + Dreaming 夜间整理**（含 UI 逐条查看/编辑/删除与溯源）<br>5. 联动 `session-auto-resume` 与崩溃/休眠恢复 | 手机离开电脑期间：触发一个需审批的后台任务 → 10 秒内在飞书/IM 收到卡片 → 点击批准 → 电脑端继续执行并回传结果；断电/重启后未完成 Job 自动恢复。 |
| **v1.0** | **真正 7×24 部署韧性 + 生态开放** | 1. OS 级保活安装器（Windows Task Scheduler / macOS `launchd` / Linux `systemd`）与 **Docker Compose 模板**（面向 VPS/NAS，配合 `dsh-exec-host` 遥控本地）<br>2. 开放 `Source` / `Channel` / `Memory` / `Policy` 四个 Cordis 扩展点（让社区插件接入）<br>3. 上游 DSH 能力探测适配层（参考 `DS-Bot` D1–D4）<br>4. 可选：极简 **移动端 `/inbox` PWA**（VAPID 推送 + 审批 + 简报）+ 轻量 LLM 语义权限复核（高风险二审） | 笔记本合盖休眠后，VPS 上常驻实例持续运行并通过 IM 推送晨报；Windows 台式机重启后自动拉起无重启风暴；1000 次周期唤醒后重启耗时无明显恶化。 |

### 7.5 关键技术风险与缓解

| 风险 | 严重度 | 缓解策略 |
|---|---|---|
| DSH 沙箱「只限写不限读」，无人值守遭 Prompt Injection 窃取凭证/历史会话 | 高 | 无人值守默认白名单式窄 Preset（禁用 `tool-fs`/`shell`/`subagent`/`workflow-ptc`，除非任务显式授权）；外部输入带不可信标签；敏感读/外发经 `tools/pre-execute` 拦截；文档提供独立 OS 用户/Docker 强隔离指南。 |
| DSH `0.3.x` → `1.0` API 破坏性变更 | 中高 | 全部宿主交互封装在单一 `dsh-adapter` 层，按运行时能力探测（feature detection）调用；显式声明 `engines.dsh`；仅用公开 Cordis/Typert/HTTP 接口，不依赖私有 DOM 类名。 |
| 长跑内存泄漏与启动扫盘变慢（`C26`/`C27`） | 高 | 心跳/定时不每次新建 Session：采用「固定池复用 + 静默墓碑折叠 + 按日/按大小归档轮转」；定期提示/可选物理归档压缩旧工作会话。 |
| Desktop 与 `dsh web` 双进程同时占用 `$DSH_HOME` | 高 | 借鉴 `fuhefei/dsh-sentinel` 实现带 TTL 的单主租约（lease）；从属实例自动进入 passive 只读/代理模式，不重复跑调度与探针，并在 UI 清晰提示当前 Owner 进程。 |
| 后台 24/7 费用失控 | 中高 | 强制配置日预算软/硬上限；心跳/Triage 强制推荐廉价模型；冻结前缀快照保 KV cache；连续空转指数退避；连续 429/额度耗尽立即止损而非死循环重试。 |

### 7.6 待确认的开放决策（Open Decisions）

以下问题会直接改变后续设计与 MVP 范围，需在进入架构设计前逐一拍板：

1. **首要使用场景与主运行形态 `[待确认]`**：你是想先解决**（A）个人效率/信息与工作流托管**（监控、调研、早报、日程/消息整理、跨项目开发跟进），还是**（B）编程/研发值守**（像升级版 `dsh-superagent`），还是**（C）通用平台/社区开源插件**（给其他 DSH 用户装）？
2. **主承载环境 `[待确认]`**：你的 24/7 主要跑在 **本地 Windows 桌面（DSH Desktop 托盘 / `dsh web`）**、**常开 Mini-PC / NAS**，还是 **Linux VPS / Docker（+ 远程遥控本地）**？
3. **手机/离机触达的首选渠道 `[待确认]`**：优先 **飞书 / 微信 / QQ / Telegram**（通过现有 IM 插件），还是 **独立移动端 Web/PWA**（类似 `dsh-duet`）？
4. **前台交互心智 `[待确认]`**：在 MVP 阶段，是采用 **路线 A（嵌在 DSH 原生界面里的侧栏面板 + 连续主控会话）**，还是直接做 **路线 B（类似 Dots/Duet 的 `/app` 消息式新页面）**？
5. **与 `DS-Bot` / `dsh-superagent` / `xmanrui/dsh-im` 的关系 `[待确认]`**：明确是否以 `xmanrui/dsh-im` 或官方 `dsh-im-bundle` 作为首批 IM 后端，以及是否需要在 MVP 就支持多独立 Agent（类似多个 Dot / `DS-Bot`），还是先做好单个 `Steward` + 多异步 `Worker`。

---

## 八、参考来源（Sources）

### 一手官方与源码仓库（2026-12-15 核验）
- DeepSeek Harness 官方仓库与文档（`v0.3.0-rc.2`）：https://github.com/deepseek-ai/deepseek-harness
  - `packages/schedule/schedule/README.md`
  - `packages/experimental/session-auto-resume/README.md`
  - `packages/experimental/im-bundle/README.md` & `packages/experimental/im/README.md`
  - `packages/experimental/webhook/README.md`
  - `packages/interaction/action-cards/README.md`
  - `docs/subsystems/approval.md`
  - `apps/desktop/README.md`
  - `docs/core-guidelines/README.md`
- DeepSeek Super-agent 官方研究原型：https://github.com/deepseek-ai/dsh-superagent-prototype （`README.md`, `docs/000-philosophy.md`, `001-domain.md`, `002-authorization.md`, `003-execution.md`, `006-deployment.md`, `cordis.patch.yml`）
- Awesome DSH Plugin（15,717 条目快照）：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
- DS Bot（含《DSH 让步总账》`docs/plans/2026-10-13-dsh-concessions.md`）：https://github.com/Fei-Craft/DS-Bot
- LobsterAI（网易有道）：https://github.com/netease-youdao/LobsterAI
- DSH 社区代表插件：
  - `dsh-Go`：https://github.com/ccch1mneyyy/dsh-Go
  - `ds-harness-remote`：https://github.com/liguobao/ds-harness-remote
  - `xmanrui/dsh-im`：https://github.com/xmanrui/dsh-im
  - `dsh-world`：https://github.com/chenkezhen480/dsh-world
  - `dsh-heartbeat`：https://github.com/Kanadego/dsh-heartbeat
  - `fuhefei/dsh-sentinel`：https://github.com/fuhefei/dsh-sentinel
  - `john-walks-slow/dsh-proactive`：https://github.com/john-walks-slow/dsh-proactive
  - `chenkai2/dsh-daemon`：https://github.com/chenkai2/dsh-daemon
  - `weibaohui/dsh-continue`：https://github.com/weibaohui/dsh-continue
  - `harryzhz/dsh-lark-bridge`：https://github.com/harryzhz/dsh-lark-bridge
  - `Arrosam/dsh-fishball`：https://github.com/Arrosam/dsh-fishball
  - `StarsHarryZhu/dsh-assistant`：https://github.com/StarsHarryZhu/dsh-assistant
  - `GnaneshKunal/dsh-duet`：https://github.com/GnaneshKunal/dsh-duet
  - `AlexisVon/dsh-living`：https://github.com/AlexisVon/dsh-living
  - `Willmylife/dsh-event-gate`：https://github.com/Willmylife/dsh-event-gate
  - `herenfor/dsh-sentinel`：https://github.com/herenfor/dsh-sentinel
  - `PAKIKNOWLEDGE/dsh-auto-classifier`：https://github.com/PAKIKNOWLEDGE/dsh-auto-classifier
- 通用开源 Agent 框架：
  - OpenClaw：https://github.com/openclaw/openclaw
  - Hermes Agent：https://github.com/NousResearch/hermes-agent
  - ZeroClaw：https://github.com/zeroclaw-labs/zeroclaw
  - NanoClaw：https://github.com/qwibitai/nanoclaw
  - Letta：https://github.com/letta-ai/letta
  - OpenFang：https://github.com/RightNow-AI/openfang

### 商业产品公开信息与第三方技术分析（2026-09 至 2026-12）
- OpenAI Dots：openai.com 与 chatgpt.com 公开说明（发布 2026-09-29、全球扩面 2026-12-02、Custom Rules、计划额度）；第三方评测与社区讨论（Reddit / maximem.ai / medium.com，标注为社区观察部分）。
- Meta Muse：meta.com / meta.ai 公开介绍（2026-09-08 发布，Muse Spark / Muse Wonder）；第三方安全与架构分析（NebuSec、Cloud Security Alliance 等，关于 Cloud Hypervisor VM / `systemd-nspawn` Cell / Sentinel / `hatch-authd`）；媒体隐私报道（ZDNET、CNET 等）。
- Anthropic Claude Duet & Claude Code：claude.com 公开说明（2026-10-21 预览、2026-12-10 放开、Managed Agents、self-hosted-runner）；第三方评测（Every / Reddit / 媒体关于额度共享与区域限制）。
- Google Gemini Agent：公开产品发布与行业横评（Agent Compute Engine、Gemini Live、Workspace 集成与首批开放区域）。
