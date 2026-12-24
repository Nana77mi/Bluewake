# 大肥鱼（dsh-dafeiyu）M3 设计方案：跨工具常驻个人伴侣重构

- **日期**：2026-12-21
- **状态**：架构方向原则批准；当前仅允许推进「高保真连续交互原型修订」与「M3.1 原生组件复用最小技术验证」，全面实施待新版原型审阅通过后启动
- **目标平台**：DeepSeek Harness（`dsh >=0.3.0-rc.1 <0.4.0`，桌面端/Web 端统一适配；0 新增原生 C++ 依赖）
- **基线版本**：`main` @ `158f1b2`（M1 + M2 已完整合并并通过 263/263 测试）
- **选定方案**：方案 1（原生内嵌伴侣架构）+ B1（独立五层记忆 + 可选知识库经首次授权后写入 `candidates/`）

---

## 1. 背景、定位与核心原则

### 1.1 为什么重构（M2 的根本问题）

M2 已具备完整的后台基础设施（连续分段、多源采集、事件唤醒、定时调度、多引擎执行器、安全哨兵），但在产品体验上仍是「带主动巡检能力的任务管理插件」，而非用户期望的「持续陪伴工作的个人 AI 助理（Dot 式体验）」：

1. **身份割裂**：大肥鱼同时以侧边栏入口、`📁 大肥鱼` 工作区、`大肥鱼总管` Agent 预设与右下角外部挂件四种形态出现，点进去仍是 Harness 的「探索未至之境」。
2. **首次见面工具感过重**：一上来要求开启「DSH / AGY / Codex 主动巡检」，而不是先建立伴侣关系、再按需授权。
3. **缺少真正的持续推进感**：M2 仅扫描昨今最近 10 条活动记录生成问候，缺少独立于聊天记录的长期事项、承诺与项目记忆，容易沦为「每天翻记录找话题的机器人」。
4. **技术概念外露**：用户被迫感知分段、Watcher、巡检周期与执行器，而非自然语言直接委托。

### 1.2 M3 产品定位

> **大肥鱼是你在 DeepSeek Harness 里的统一、常驻、独立个人助理。**
> 它拥有自己的五层长期记忆、主动决策节奏与跟进清单，独立于单个项目工作区存在；Harness 是它的原生运行环境，Codex、Antigravity（AGY）、Harness 子代理是它可以调度的执行助手，本地知识库（如 AgentKB）是它可选的外部共享知识库。

```text
                       你（自然语言交互）
                             │
                        🐳 大肥鱼
               独立长期对话 · 主动思考与沉默
               五层内部记忆 · 承诺与事项跟进
                             │
          ┌──────────────────┼──────────────────┐
          │                  │                  │
     长期记忆层          主动决策引擎         跨工具执行层
          │                  │                  │
   大肥鱼五层内部记忆     事件监听 / 心跳       Harness 子代理
   （完全独立可用）       零 Token 预筛        Codex CLI
          │              先自查再询问          Antigravity（ACP 子代理）
   可选外部 Wiki 桥接    预算 & 反馈自适配     （严格绑定目标工作区）
   （AgentKB / Markdown）
```

### 1.3 Goals / Non-Goals / Anti-Goals

- **Goals（必须达成）**
  - **唯一身份**：侧边栏仅有一个 `🐳 大肥鱼` 入口（附带原生未读数徽标），不再新建可见工作区、不再展示「探索未至之境」。
  - **最大化保留 Harness 原生能力**：通过复用官方 `conversation.content` 工厂保留原生输入框、Markdown/工具流、审批流、附件/图片/语音/模型选择与上下文管理（以 M3.1 Desktop 真机验证为硬门槛）。
  - **真正连续的永续对话**：上下文压缩与段轮换彻底后台化，支持无缝向上加载跨段历史，用户不感知「新会话 / 切换分段」。
  - **独立可用的五层长期记忆 + 可选 AgentKB 协同**：未安装、未配置或不可用 AgentKB 时 100% 正常工作；接入后读已确认目录，经用户首次显式授权后可将沉淀的长期项目决策/教训写入 `candidates/`，支持追溯、去重、撤销与关闭，禁止自动 promote / git commit。
  - **独立主动决策机制**：明确区分观察、预筛、思考、先查后问、通知与沉默，具备反馈自适应与严格 Token 成本护栏。
  - **自然语言为中心**：口头委托（如「帮我盯着公众号采集，以后落库失败了告诉我」）、取消、延期、追问、纠错全自动落到内部跟踪机制，无需用户配 Watcher / Cron。
  - **跨项目上下文 + 严格目标工作区执行隔离**：读上下文可跨授权项目，任何执行与写操作必须显式绑定目标工作区并过白名单与权限护栏。
  - **零破坏迁移与可回退**：保留 M2 `dafeiyu_v1` 数据、既有工作区、历史会话与预设，支持一键回退至 M2 经典模式。
- **Non-Goals（本阶段不做）**
  - 不做微信（非企微）本地读取。
  - 不重复实现右下角鲸鱼娘挂件（保留用户已安装的 `dsh-whale-widget`；可在设计预留轻量只读状态查询接口供外部挂件未来可选消费，但不耦合其内部实现）。
  - 不做重型多栏看板 / BI 仪表盘工作台；任务、记忆、日报、设置统一降级为克制的辅助抽屉。
  - 不在开源代码中硬编码任何个人路径（如 `D:\AgentKB`）、个人用户名（如 `Nanamic`）或私有环境假设。
- **Anti-Goals（即使功能可用也视为产品失败）**
  - 每次打开大肥鱼都强行发一条打招呼消息。
  - 为了自绘伴侣感而阉割 Harness 原生输入框的 `@` 引用、附件、图片、语音、流式工具过程或权限审批。
  - 无事可说时仍定时制造噪声提醒，或被拒绝的事项反复打扰。
  - 在未明确目标工作区时对错误项目执行命令或修改文件。
  - 静默篡改用户既有 `AgentKB` 已确认文档，或未经授权自动写入/提交 Git。

---

## 2. 架构方案对比与选型

| 方案 | 核心思路 | 关键取舍 | 结论 |
|---|---|---|---|
| **方案 1（已选）：原生内嵌伴侣架构** | 独立 `SLOTS.main`（`key: 'dafeiyu'`）内嵌 DSH 官方 `conversation.content` 工厂（`hero: false, phase: 'active'`），用 `<SessionProvider session={ref}>` 绑定隐藏的 `origin: 'side'` 伴侣会话；`conversation.chat.turnTail` 渲染对话内行动卡；`sidebar.panellist.trailing` 渲染未读徽标；仅自绘 4 处克制轻壳（顶部伴侣栏、冷启动与向上跨段历史区、对话内行动卡、辅助抽屉）。 | **优势**：最大程度继承 Harness 原生对话与输入生态，同时彻底脱离「工作区 / 新会话」心智；现有 M2 后台模块高复用。<br>**风险**：需在 M3.1 通过 Desktop 真机验证 `origin: 'side'` 附件/引用与快捷键表现，并准备明确回退方案。 | **采用** |
| 方案 2：纯自绘 `SLOTS.main` 聊天页 + SSE | 自建编辑器、Markdown/工具渲染、附件上传与审批弹窗。 | 视觉控制最彻底，但直接丧失或被迫重写 Harness 全部原生能力，且随 DSH 版本持续脱节。 | 否决 |
| 方案 3：留在 `main.conversation` 靠 Slot 改壳 | 沿用 M2 思路把大肥鱼留在主会话槽与工作区体系，用 CSS/Slot 局部隐藏元素。 | 无法摆脱「工作区 + 新会话」结构，难以形成全局独立个人助理身份。 | 否决 |

---

## 3. Harness `0.3.0-rc.2` 原生组件复用调研与真机验证门槛

### 3.1 源码级核实结果（基于 `deepseek-ai/deepseek-harness@dsh-v0.3.0-rc.2`）

| 原生能力 | 核实依据（DSH `0.3.0-rc.2` 源码） | 复用方式 | 已知边界 / 替代策略 |
|---|---|---|---|
| **对话主体 & 输入框容器** | `ui-conversation/src/client/apply.ts` 注册 `SlotFactoryMap['conversation.content']`；一等公民范例：`ui-subagent/src/client/sidebar-chat/index.tsx:242-279` | 在 `SLOTS.main`（`key: 'dafeiyu'`）下声明 `children: { 'dafeiyu.companion.conversation': { kind: 'single', scope: 'session' } }`；通过 `ctx.sessions.retain(id, { source: 'dafeiyuCompanion', facets: { conversation: true } })` 拿到 `SessionReference` 传入 `<SessionProvider session={ref}>`，在子槽调用 `renderFactorySlot('conversation.content', { variant: 'main', phase: 'active', hero: false, ... }, { slots: { views } })`。 | `variant: 'main'` 与 `'embedded'` 的滚动容器宽度差异需在 M3.1 真机确认（以主栏舒适阅读宽度为目标，必要时切 `'embedded'` + 容器样式）。 |
| **解锁无工作区输入** | `ConversationContent.tsx:174`: `inert = sessionId === undefined \|\| (hero && chipTitle === undefined)` | 始终传 `hero: false, phase: 'active'`，即使伴侣会话未挂任何用户工作区，`InputBar` 仍完全可用；同时自然屏蔽 `HeroShell`（探索未至之境）与 `heroWorkspaceRow`（工作区/预设选择行）。 | 若会话尚未就绪（初始化瞬间），显示轻量骨架态而非「选择工作区」禁用态。 |
| **编辑/附件/图片/@引用/语音/模型/权限/上下文条** | `InputBar.tsx` + `conversation.composer` 链（`overlay: true`） | 由 `conversation.content` 原生承载，零自绘。 | 需 M3.1 Desktop 真机验证 `origin: 'side'` 且 `cwd = $DSH_HOME/dafeiyu/workspace` 时文件拖放、图片粘贴与 `@` 文件/对话补全行为（见 §3.2 回退预案）。 |
| **Markdown / 代码块 / 推理 / 工具调用过程 / 流式输出** | `ui-chat` 在 `conversation.session`（`view: 'chat'`）中渲染 | 在自定义 `views` 工厂槽位中：冷启动空白会话显示关系式欢迎语；有消息后渲染向上历史区 + 原生 `renderSlot('conversation.session', { view: 'chat' })`。 | 历史已归档分段不在当前 `Session` 日志内，由插件侧轻量历史块在原生 `ChatView` 顶部无缝拼接（§4.3）。 |
| **停止生成与快捷键** | `InputBar.tsx` 停止按钮直接调 `stop(sessionId)`；全局 `Esc Esc`（`installStopShortcut`）绑定在 `mainView` 持有关系上 | 界面停止按钮原生可用；在大肥鱼面板根容器增加局部双 `Esc` 监听（防抖 400ms）调用当前伴侣会话 `cancel()` 补齐快捷键体验。 | 仅在焦点位于大肥鱼面板且伴侣正在生成时拦截，不干扰弹窗关闭。 |
| **隐藏内部会话与工作区** | `ui-workspace/src/client/tree.ts:3535` 过滤 `origin === 'subagent' \|\| origin === 'side'`；`core/session/src/validation.ts` 与 `api/session-controller/src/agent.ts` 证实 `origin: 'side'` 不强制 `parentSession` 且不走 subagent 路由限制 | 新建 M3 伴侣段使用 `meta: { cwd: $DSH_HOME/dafeiyu/workspace, origin: 'side' }`，**不调用** `workspaceRegistry.create` / `attachSession`。 | 不删除 M2 已有的 `📁 大肥鱼` 工作区，仅不再自动创建和附加新段。 |
| **会话冷重启恢复、预设与审批路由** | `api/session-controller/src/agent.ts` 在前端先发消息时会按会话头 `agentPreset` 自动 `agents.resume()`；现存 `cordis.patch.yml` 的 `dafeiyu-steward` 未挂载 `tool-ask-user` 与 `compaction-basic`，且 `src/host/policy.ts:322-414` 无条件拦截 `approval/request` | **技术裁决（保留单预设 + 模式分支）**：<br>1. 保留 `cordis.patch.yml` 的 3 个既有预设以确保 M2 历史回放与回退零故障，并向 `dafeiyu-steward` 增量挂载 `@deepseek-ai/dsh-tool-ask-user` 与 `@deepseek-ai/dsh-compaction-basic`（继续**不挂载** `tool-fs`/`tool-bash`/`tool-pwsh`，从源头防止跨项目误写）；<br>2. M3 伴侣段头记录 `agentPreset: 'dafeiyu-steward'`，保证冷重启由 `session-controller` 自动恢复时零遗漏、零重复注册；<br>3. `src/host/policy.ts` 按当前模式（`companion` vs `legacy_m2`）分支：`companion` 模式下注入 M3 动态五层记忆提示词与 M3 伴侣工具集，且当伴侣会话处于用户交互轮次（`turnOrigin === 'user'`）时在 `approval/request` 中调用 `return next()` 放行给 DSH 原生 `conversation.composer` 审批接管；后台 Worker 与 `system` 自主轮次继续走 `attention_items` / 行内确认卡。 | 在伴侣独立页（`SLOTS.main` `key: 'dafeiyu'`）内因 `hero: false` 与非 `mainView` 持有关系，用户界面不暴露预设选择器。 |
| **宿主主动消息进入原生 ChatView 与行动卡绑定** | `ui-chat/src/client/conversation-nodes/message.ts` 对 `user/message` 当 `source.kind !== 'user'` 时自动投射为 `'turn-trigger'`（非用户气泡）；`ui-chat/src/client/contract/slots.ts:1135` 提供 `conversation.chat.turnTail`（`kind: 'list', scope: 'session'`） | **技术裁决（官方 notice 触发 + 零重复回执）**：<br>1. 主动提醒与后台任务完成/失败通过 `agent.followup()` 投递携带 `source: { kind: 'dafeiyu-proactive' \| 'dafeiyu-task-result', form: 'notice', summary }` 的精简事实触发消息（原生 ChatView 不渲染为用户气泡），由伴侣发出真实、入库、进上下文的助手回复；<br>2. 确定性高信号事件（任务完成/失败、精确承诺报错命中）跳过 Stage 3 思考直达 Stage 5，总计仅 **1 次** LLM 调用；<br>3. 宿主在唤醒前预挂 `CompanionCard`（或由模型在轮次内调 `dafeiyu_emit_card`），并在 `turn/start` / `turn/end` 将其绑定至精确的 `(sessionId, turn)`，由插件自有 `conversation.chat.turnTail` 槽位（仅伴侣会话生效）渲染 1～3 张行内行动卡；<br>4. 点击行动卡按钮时：`[我已解决]` / `[稍后提醒]` / `[取消跟踪]` / `[撤销写入]` / `[允许写候选]` 走**确定性宿主落库 + 静默 `agent.inject(..., { wake: false })`**（0 LLM 消耗、即时变更状态，模型在下次对话自动看到回执）；`[继续排查]` 经目标工作区与权限校验后直接派发后台执行器并就地切为运行进度卡（同样 0 额外对话轮次，待任务结束再自然回流）。 | 若桌面端实测发现某版本 DSH 对自定义 `source.kind` 渲染出过多提示文字，可在 `conversation.chat.user.before` 或样式层收敛其外观。 |
| **侧边栏未读徽标** | `ui-sidebar/src/client/contract/slots.ts:1363` `sidebar.panellist.trailing`（展开栏与收起窄条均支持） | 沿用并升级现有 `sidebar.panellist.trailing` 注册（`id: 'dafeiyu'`），仅在有未读主动消息/完成回传/待决策阻塞时显示数字（展开态数字胶囊、收起态角标红点/数字），遵守非交互规范。 | 面板打开且窗口聚焦时自动清零未读计数，但不销毁未处理的行动卡。 |
| **用户称呼获取** | `ui-settings-account/src/client/index.ts:2004` 提供可选服务 `accountUi`（`details.profile`） | 优先读取用户记忆中自设称呼 -> 其次可选读 `accountUi` 昵称 -> 兜底中性称呼（「早安」/「你好」），绝不硬编码任何用户名。 | 客户端获取后仅作展示与首次称呼建议，不自动落盘敏感账号信息。 |

### 3.2 M3.1 强制前置：Desktop 真机技术验证闸门（7 项必测）

源码分析仅证明架构可行，不代表 Desktop 运行时零意外。**M3.1 在大规模改造前必须先交付一个最小可运行竖切片，在真实 DSH Desktop 上逐项通过以下 7 项验证并留存结论：**

1. **基础对话与输入**：大肥鱼独立页内打字、中文 IME 组合输入、Enter/Shift+Enter、`/` 指令菜单、模型切换、上下文用量条（`ContextMeter`）全部正常。
2. **附件与引用**：在 `origin: 'side'` 无可见工作区会话下，测试拖拽文件、粘贴截图、上传图片、输入 `@` 触发文件/对话引用补全。
   - **回退预案**：若真机发现 `@file` 补全或附件上传强制依赖某条 Workspace 记录或非 `side` origin，则在进入 M3.1 主体开发前先定案：采用「按目标项目路径显式切换/补全」或验证具体限制点后再定自绘边界，**绝不带病盲写**。
3. **权限审批与提问接管**：在伴侣会话中触发一次原生审批 / `ask_user` 交互，确认 `conversation.composer` 链的 `overlay: true` 接管卡片正常弹出、操作后输入框恢复且草稿不丢失。
4. **冷重启恢复**：关闭并重启 DSH Desktop，直接点开大肥鱼发一条消息，验证无需插件提前手动 `create`，伴侣仍自动具备完整五层记忆提示词、工具集与安全哨兵。
5. **后台消息实时回流**：在用户处于其他工作区聊天时，触发一次后台主动提醒与一次后台任务完成回传，验证：
   - 侧边栏 `🐳 大肥鱼` 实时出现未读数；
   - 切入大肥鱼后消息与行内行动卡已就位，流式输出无卡死/重复。
6. **跨段无缝连续性**：人为触发一次后台段轮换（保留上一分段最后 2 轮消息），验证界面不闪白、不跳出「探索未至之境」、不出现「新会话」割裂感，且向上滚动可连续加载旧段对话。
7. **中断生成**：生成中点击原生停止按钮 + 按两次 `Esc`，验证均可稳定中断流式输出。

---

## 4. 产品交互设计与 6 个核心场景

### 4.1 界面总体骨架（克制优先）

```text
┌───────────────────┬────────────────────────────────────────────────────┐
│  ＋ 新会话         │  🐳 大肥鱼   ● 正在帮你留意工作进展    事项  记忆  设置 │
│                   ├────────────────────────────────────────────────────┤
│  🐳 大肥鱼      2 │                                                    │
│  ◇ 插件           │                  ─── 昨天 18:40 ───                 │
│  ◷ 自动化任务      │   [向上滚可无缝加载更早的历史对话，不暴露任何分段概念]    │
│  ⋯ 更多           │                                                    │
│  ───────────────  │                  ─── 今天 09:32 ───                 │
│  工作区            │   🐳 早安，Nanamic。昨天有两件事值得继续跟进：         │
│  📁 xiaoban       │                                                    │
│  📁 dsh           │   ┌──────────────────────────────────────────────┐ │
│  📁 cmcc          │   │ 公众号采集落库异常  ·  cmcc-crawler            │ │
│                   │   │ 刚查过今天日志，同款超长列报错又出现 2 次，     │ │
│  (不再新建         │   │ 定位在 summary_text 字段。要不要我接着修？     │ │
│   📁 大肥鱼)       │   │ [继续排查]   [我已解决]   [稍后提醒]           │ │
│                   │   └──────────────────────────────────────────────┘ │
│                   │                                                    │
│                   │   另外，xiaoban 侧边栏样式分支昨晚已合并，我先替你   │
│                   │   标记成待观察，若无回归明天自动归档。               │
│                   ├────────────────────────────────────────────────────┤
│                   │  ┌──────────────────────────────────────────────┐  │
│                   │  │ 跟大肥鱼说点什么…（原生 Harness 输入框）         │  │
│  👤 账号           │  │ ＋  权限  ...         模型选择 ▾  🎤   ↑      │  │
│                   │  └──────────────────────────────────────────────┘  │
└───────────────────┴────────────────────────────────────────────────────┘
```

**界面克制与去技术术语约束**：
- **顶部栏极简**：左为 `🐳 大肥鱼` + 一句自然状态（如 `● 正在留意进展`、`● 正在排查 · cmcc-crawler`、`○ 仅在对话时响应`）；右仅 3 个低噪音文字按钮：`事项`、`记忆`、`设置`。
- **前台零开发术语**：日常对话、卡片与抽屉中**禁止出现**「五层记忆」「原生 Harness 输入框复用」「0 Token」「分段」「Watcher」「M2 经典模式」等工程/架构词。用户只看到平实人话（例如记忆抽屉标题为「**大肥鱼记住了什么**」，分类为「你的偏好」「项目与背景」「正在跟的事」「答应你的事」「最近聊到哪」；预算与高级兼容开关折叠在设置底层「高级」区）。
- **无常驻大横幅、无多栏看板、无卡片墙**：主视觉 90%+ 面积永远是对话流。
- **不强行问候**：每次打开大肥鱼，若没有新事件且距上次对话不久，直接静静接着上次聊，**绝不刷屏式打招呼**。
- **共存外部挂件**：保留用户现有的 `dsh-whale-widget`，大肥鱼插件不在右下角重复绘制第二个形象。

### 4.2 一条完整的连续相处体验（覆盖 6 大核心环节）

6 个核心场景不是割裂的独立页面，而是发生在**同一段永续对话**中的自然演进：

1. **环节 1 · 初次见面（温暖有个性，大头像仪式感）**
   - 首次进入空白对话时，居中呈现较大尺寸的大肥鱼彩色头像（56–64px）与柔和克制的自然开场（非功能说明书，首次对话开始后平滑收敛为常规对话布局）：
     > **上午好，{称呼}。**
     >
     > 我是大肥鱼，以后就和你一起工作啦。
     > 你可以随时把事情交给我，也可以让我帮你留意那些忙起来容易忘记的事。
     >
     > 要不要先认识一下你最近在做的事情？
   - 紧跟两个轻选项：`[看看最近的工作]` `[直接开始聊]`。
   - **严格透明授权（绝不跳过确认、持续关注默认关闭）**：
     - 无论用户点击 `[看看最近的工作]` 还是主动要求查看近期记录，大肥鱼都先在对话内递出一张简洁的访问确认小卡，让用户**主动勾选**允许查看的工具来源（DSH / Codex / Antigravity / GitHub，**默认不静默全选**）；
     - **将「只看这一次」与「以后也在后台帮我安静留意」明确拆开**：后台持续关注**默认关闭**，需用户单独打开，并在开关旁诚实说明「仅在 Harness 运行期间留意；关闭应用或电脑休眠时暂停，下次打开会自动补查」。
2. **环节 2 · 日常对话与自然语言委托（同一段对话延续）**
   - 用户像对真人助理一样直接说：「帮我盯着公众号采集，以后落库失败了告诉我。」
   - 大肥鱼确认目标项目（若项目路径明确直接绑定，若跨项目存在歧义则自然追问一句确认哪个目录），调用内部工具建立 `Commitment` 与轻量监控绑定，回话简洁自然：「好，我会留意 `cmcc-crawler` 的公众号采集，有异常再来找你。」
   - 若用户此时仍未开启「后台持续关注」，大肥鱼温和附一句确认开关「需要我同时开启后台留意吗？（仅在 Harness 运行期间生效）」，一键打开即可。
   - 向上滚动无缝加载更早的历史对话，仅展示自然日期分隔线（`昨天`、`前天`），永不暴露「分段 #1 / #2」。
3. **环节 3 · 切离项目后的主动联系（先自查、有事才开口）**
   - 用户切回 `xiaoban` 等工作区正常干活；2 小时后后台捕捉到异常并先做只读核查，确认真有问题才向同一段永续对话发出消息，左侧 `🐳 大肥鱼` 亮起未读数字 `1`。
   - 点回大肥鱼，未读徽标清零，刚才委托的对话下方自然接上新消息：
     > 「刚刚又出现了一次落库失败。我看了下日志，和昨天的问题很像，像是 `summary_text` 列超长。要我继续排查吗？」
   - 附简洁行内行动卡：`[继续排查]` `[我已解决]` `[稍后提醒 ▾]`（也可直接口头回复「查一下吧」）。
4. **环节 4 · 后台执行（目标工作区清晰 + 全程不阻塞对话）**
   - 用户回复「查一下吧」或点击 `[继续排查]`，大肥鱼锁定目标工作区 `cmcc-crawler`（L0 只读排查）后台派发 Codex，回一句「好，我去看看，你先忙。」并附一张安静的可折叠进度小卡。
   - 排查期间主对话完全归还，用户直接在下方继续和它聊别的事（如「顺便帮我记一下，下周三前要给 xiaoban 补发布说明」）。
5. **环节 5 · 结果回流、分级改码授权与可选知识沉淀**
   - 后台排查结束，结果自动落回同一段对话底部：用 3 条清晰结论讲清根因与修改建议。
   - 若下一步涉及 **L2 修改代码**，卡片清晰标明 `修改代码（L2） · 目标目录 cmcc-crawler · Codex` 让用户显式确认，与只读排查泾渭分明。
   - 若排查沉淀出值得跨工具留档的踩坑经验，且外部知识库已连接但尚未首次授权写入，对话底部出现一次性的温和征询卡片；授权后仅写入 `candidates/`，支持来源追溯与一键撤销；若未配置知识库，则安静存入大肥鱼自身记忆，零报错、零打扰。
6. **环节 6 · 事项与「大肥鱼记住了什么」（克制辅助抽屉）**
   - 点右上角 `事项`：展示「答应你盯着的事」「正在推进 / 等待外部」「近期完成」及日报入口，状态与刚才对话中产生的事项实时同步。
   - 点右上角 `记忆`（标题：**「大肥鱼记住了什么」**）：以自然分类（偏好 / 项目 / 正在跟的事 / 答应你的事 / 最近聊到哪）展示可搜索、可溯源、可纠错、可遗忘的记录，并在底部安静显示可选外部知识库连接状态与撤销入口。

### 4.3 真正连续的永续对话（向上连续加载设计）

为落实你的第 4 条要求（「上下文轮换属于内部实现，用户不应感知新建会话、切换分段、重新认识大肥鱼」）：

1. **双段无感交接**：
   - 当 `SegmentManager` 在后台触发段轮换（达到上下文阈值或压缩上限）时，不再发送「已切换至新对话段」这类机械系统提示，而是将「五层记忆摘要 + 当前活跃事项/承诺 + 上一段最后 6～10 轮原始关键对话摘要」静默注入新段的系统上下文。
   - 前端收到 `segment.rotated` 通知后，把上一旧段当前已渲染的最后若干条消息保留在**向上历史拼接区**，然后把 `<SessionProvider>` 平滑切换到新段 `SessionReference`；保持用户当前滚动锚点不动，绝不闪白或清空屏幕。
2. **向上连续加载历史（跨段统一时间轴）**：
   - 新增只读接口 `GET /__dafeiyu/companion/history?beforeSegmentSeq=<n>&beforeSeq=<m>&limit=20`。
   - 宿主通过 `sessionPersistence` / DSH JSONL 会话日志读取已归档旧段的用户与助手对话消息（跳过内部系统注入与工具中间噪声，保留完整 Markdown 文本、时间戳与关联行动卡快照），按时间倒序分页返回。
   - 前端自定义 `views` 组件在原生 `ChatView` 上方挂载 `CompanionHistoryLedger`：
     - 默认加载上一旧段最近 4～6 轮（仅在当前活段消息较少、不足一屏时自动补齐，避免冷打开一片空白！）；
     - 滚动至顶部（`IntersectionObserver`）或点击轻量 `加载更早的对话` 触发向上分页，无缝跨越所有历史分段，界面只展示自然日期分隔线（`昨天`、`12月18日`），永不暴露「分段 #1 / #2」。

---

## 5. 五层长期记忆架构与可选 AgentKB 协同

### 5.1 核心原则：大肥鱼内部记忆完全自足

> **不安装、不配置、或暂时断联 AgentKB 时，大肥鱼依然拥有完整的五层长期记忆、主动跟进、自然语言委托与跨工具执行能力。**

两者职责清晰解耦（采纳你的划分表）：

| 记忆内容 | 大肥鱼内部记忆（必选，自足） | 外部知识库 / AgentKB（可选桥接） |
|---|:---:|:---:|
| 用户习惯、称呼、沟通与打扰偏好 | ✅ 主存（User 层） | 可选只读参考 |
| 项目背景、路径映射、架构与技术决策 | ✅ 活跃工作视图（Project 层） | ✅ 跨工具共享沉淀（confirmed 读 / `candidates/` 写） |
| 当前工作进度、分支与多工具动态 | ✅ 主存（Matter + Episodic 层） | 不写入（避免污染知识库） |
| 尚未完成的承诺与持续盯办条件 | ✅ 主存（Commitment 层） | 不写入 |
| 主动提醒状态、冷却与用户反馈校准 | ✅ 主存（Proactivity / Commitment 层） | 不写入 |
| 历史经验与踩坑记录 | ✅ 内部索引（Project / Episodic 层） | ✅ 跨工具共享沉淀（confirmed 读 / `candidates/` 写） |
| 对话关系、上次聊到哪、短期个人情境 | ✅ 主存（Episodic 层） | 不写入 |

### 5.2 五层记忆数据模型

所有内部记忆记录共享统一的治理元数据（`MemoryProvenance` & `MemoryLifecycle`）：

```ts
export type MemoryLayer = 'user' | 'project' | 'matter' | 'commitment' | 'episodic'
export type MemoryStatus = 'active' | 'superseded' | 'forgotten' | 'archived'

export interface MemoryProvenance {
  sourceKind: 'companion_chat' | 'dsh_session' | 'codex_session' | 'agy_session' | 'github' | 'user_edit' | 'kb_import' | 'm2_migration'
  sourceRef: string            // 精确到会话 ID / turn / commit / 文件路径
  observedAt: string           // ISO-8601
  confidence: number           // 0.0 - 1.0
  userConfirmed: boolean       // 用户显式确认/直接交代为 true
}

export interface BaseMemoryRecord {
  id: string
  layer: MemoryLayer
  canonicalKey: string         // 规范化去重键（如 "project:cmcc-crawler" / "user:quiet-preference"）
  status: MemoryStatus
  supersedesId?: string        // 纠错/更新链：指向被替代的旧版本 ID
  mergedFromIds?: string[]     // 去重合并来源追溯
  provenance: MemoryProvenance[]
  createdAt: string
  updatedAt: string
  lastAccessedAt?: string
  expiresAt?: string           // 遗忘/衰减周期（主要用于 episodic）
}
```

五层各自的专用字段：

1. **用户记忆（`UserMemoryItem`）**：
   - `category`: `'identity' | 'preference' | 'habit' | 'communication_style' | 'proactivity_preference'`
   - `key`, `value`, `summary`（如：称呼、偏好直接给结论还是展开细节、对夜间提醒的容忍度、常用引擎偏好）。
2. **项目记忆（`ProjectMemoryItem`）**：
   - `projectId`, `name`, `aliases: string[]`（支持口语简称匹配，如「晓伴」-> `D:\projects\xiaoban`）
   - `rootPaths: string[]`（规范化绝对路径，供跨项目执行权限校验）
   - `background`, `currentFocus`, `keyDecisions: Array<{ id, summary, decidedAt, sourceRef }>`, `knownPitfalls: Array<{ id, summary, sourceRef }>`
   - `kbDocRefs?: string[]`（若接入 AgentKB，记录关联的只读文档相对路径）。
3. **事项记忆（`MatterItem`）**：
   - `title`, `summary`, `projectId?`, `targetWorkspace?`
   - `state`: `'active' | 'waiting_external' | 'blocked' | 'snoozed' | 'done' | 'dropped'`
   - `waitingOn?: string`（明确「正在等谁 / 等什么条件」）
   - `nextStep?: string`, `snoozeUntil?: string`
   - `linkedTaskCardIds: string[]`, `linkedCommitmentIds: string[]`, `linkedSourceRefs: string[]`
   - `lastActivityAt`, `lastSurfacedAt`（避免重复追问）。
4. **承诺记忆（`CommitmentItem`）**：
   - `actor`: `'user_asked' | 'companion_promised'`（区分「你交代我盯着/做的」与「大肥鱼上次答应帮你的」）
   - `statement`: 自然语言承诺原文（如「盯着公众号采集，落库失败了告诉我」）
   - `kind`: `'watch_condition' | 'follow_up_reminder' | 'deferred_action' | 'recurring_check'`
   - `projectId?`, `targetWorkspace?`, `matterId?`
   - `triggerSpec`:
     ```ts
     {
       conditionSummary: string
       keywords?: string[]
       sourceIds?: string[]
       checkIntervalMinutes?: number
       dueAt?: string
       linkedWatcherId?: string
       probe?: {
         kind: 'activity_sources' | 'workspace_file_tail'
         targetWorkspace?: string     // workspace_file_tail 必须位于 allowlistRoots 内
         fileGlobs?: string[]         // 允许显式指定 *.log / *.txt / *.jsonl（不影响全局 file_burst 忽略 *.log）
         maxBytesPerRead?: number     // 默认每次仅增量读尾部 ≤ 64 KiB
       }
     }
     ```
   - `state`: `'active' | 'paused' | 'fulfilled' | 'cancelled' | 'expired'`
   - `actionPolicy`: `'notify_only' | 'verify_readonly_then_notify'`（默认先只读核实再通知，绝不越权写）。
5. **情景记忆（`EpisodicMemoryItem`）**：
   - `date`, `headline`, `summary`, `projectIds: string[]`, `matterIds: string[]`
   - `lastConversationThread?: string`（记录「上次聊到了哪里、未说完的上下文」）
   - `importance`: `'low' | 'normal' | 'high'`
   - `decayAt`: 自动衰减时间（低重要性 14 天、普通 45 天、高重要性转入 Project/Matter 后归档）。

### 5.3 更新、纠错、遗忘、去重、自动沉淀与检索机制

- **两级低成本沉淀管线（普通对话零额外 LLM 抽税）**：
  1. **零 Token 确定性索引**：每次 `sources/` 采集自动把观测到的项目目录、仓库名与会话 `cwd` 同步为 `ProjectMemory`（`rootPaths` / `aliases`）；每轮伴侣对话结束确定性更新 `EpisodicMemory.lastConversationThread` 游标。
  2. **搭车写入（零额外轮次）**：在用户正常对话轮次、后台任务完成回流轮次（场景 5）以及 `ProactivityEngine` 思考轮次（`memory_update_only`）中，由伴侣模型直接调用 `dafeiyu_memory_write` 写入新偏好、纠错、项目决策或可复用踩坑教训；若该写入命中长期项目决策/经验且外部知识库已配置，即场按 B1 授权状态触发写入 `candidates/` 或弹出一次性 `kb_auth` 征询卡。
  3. **低频归整**：仅在后台段轮换或每日日报生成时顺带做一次情景摘要合并与过期衰减（归入 `autonomousDailyTokenCap`）。
- **去重（Dedup）**：写入前按 `(layer, canonicalKey)` 精确匹配 + 同项目/同类别标题规范化 Token Jaccard 相似度（≥ 0.72）检查；命中时合并 `provenance`、提升 `confidence`、记录 `mergedFromIds`，不产生重复条目。
- **纠错与版本链（Correct & Supersede）**：用户说「不对，我现在已经不用 MySQL 改 PostgreSQL 了」或「那个问题不是晓伴的，是 cmcc 的」时，不直接覆写抹迹，而是创建新记录并将旧记录标为 `status: 'superseded'`、`new.supersedesId = old.id`，检索只召回 `active` 记录，且抽屉可追溯变更历史。
- **遗忘（Forget）**：
  - 显式遗忘：用户说「忘掉我刚才说的那个习惯」或在记忆抽屉点「遗忘」-> 立即标 `status: 'forgotten'`（检索与提示词注入立即隔离），同时写入短期墓碑防重新从旧历史提取；提供「彻底删除」从磁盘永久清除。
  - 自然衰减：`episodic` 超出 `decayAt` 且长期未命中访问时自动降级为 `archived`，保持提示词精简。
- **分层检索与提示词预算（Token 友好）**：
  - 每次大肥鱼对话组装提示词时，不再一股脑塞全文，而是严格按预算拼装：
    - `User` 活跃核心条目（≤ 1200 chars）
    - 当前活跃 `Commitments` + Top-8 `Matters`（≤ 2500 chars）
    - 按本轮话题/项目相关性召回的 `Project` + 最近 `Episodic`（≤ 2500 chars）
    - 若外部知识库已连接且本轮涉及具体项目/问题：按需检索 Top-3 已确认片段（≤ 1800 chars），也可由大肥鱼主动调 `dafeiyu_memory_recall` 深查。

### 5.4 可选外部知识库桥接（`WikiKnowledgeBridge` / AgentKB 兼容）

为保证开源通用性且完全尊重你的 `AgentKB` 规范与要求 1、2：

- **可配置、零硬编码与兼容契约**：插件默认 `knowledgeBase.enabled = false`、`vaultDir = undefined`（独立运行）。用户可在设置中指向任意兼容 Markdown Wiki 目录（如本机 `AgentKB` 路径），协议适配器名为 `markdown-wiki`：
  - **读取路径**：优先特性探测本机 `awiki` CLI（可执行 `awiki --vault <vaultDir> search "<keywords>"` 与 `awiki --vault <vaultDir> show <vault-relative-path>`，通过 `SubprocessRunner` 无 shell 参数数组调用、容错解析纯文本输出）；若 `awiki` 未安装或返回非零退出码，自动无缝降级为纯 Node.js 文件系统有界 Markdown 检索（零外部依赖）。
  - **写入路径（便携 `candidates/` 规范）**：统一由纯文件系统原子写入 `<vaultDir>/candidates/YYYY-MM-DD-<slug>.md`（不强依赖特定版本的 `awiki ingest` 子命令，开源跨平台通用），文件头严格携带标准 YAML Frontmatter：
    ```yaml
    ---
    status: candidate-unconfirmed
    source_agent: dsh-dafeiyu
    source_ref: "<sessionId / runId>"
    observed_at: "2026-12-21T09:36:00+08:00"
    topic_key: "cmcc-crawler/summary-text-overflow"
    content_hash: "sha256:..."
    suggested_target: lessons   # projects | decisions | lessons | people | knowledge
    ---
    ```
    （后续用户可沿用既有 `candidate_review.py list/promote --confirmed` 或人工审阅。）
- **读取契约**：
  - **只把已确认目录视为有效知识**：`projects/`、`decisions/`、`lessons/`、`people/`、`knowledge/`。
  - **绝不把 `sessions/` 或 `candidates/` 当作已确认事实**：`sessions/` 仅作需核验的证据线索，`candidates/` 仅作去重参考以防重复写候选。
  - 读取路径严格受 `vaultDir` 边界校验（`isPathWithinRoot` + 拒绝符号链接越界），不可用/目录不存在时静默降级为内部记忆运行，不阻塞对话。
- **B1 候选写入授权与安全护栏（要求 2 逐条落实）**：
  1. **首次显式授权闸门**：即使采用 B1 策略，配置完知识库目录后默认先处于 `mode: 'readonly', writeAuthorized: false`。首次出现值得沉淀的候选知识（项目决策 / 踩坑教训 / 用户说「记住这个」），或用户在设置里切换开启时，必须先获得用户**显式确认**才将 `writeAuthorized` 置为 `true` 并记录 `writeAuthorizedAt`。
  2. **仅写 `candidates/`**：写入格式严格遵守 `candidate-unconfirmed` 元数据规范（含 `status: candidate-unconfirmed`、`source_agent: dsh-dafeiyu`、`source_ref`、`observed_at`、`topic_key`、`content_hash`）。**绝对禁止写入 confirmed 目录、绝对禁止调用 promote、绝对禁止执行 `git commit` / `git push`。**
  3. **脱敏与去重**：写入前必须经过 `redaction.ts`（剥离密钥/Token/Cookie/密码，命中敏感凭据直接拒绝写入）；写入前检查 `kb_sync_records` 与现有 `candidates/` 哈希/标题，避免重复刷候选文件。
  4. **来源追溯、撤销与一键关闭**：每次写入都在内部 `kb_sync_records` 记录 `{ id, candidateRelPath, memoryId, sourceRef, contentHash, writtenAt, status: 'written' | 'revoked' }`；用户在对话卡片或记忆抽屉点**「撤销」**时，仅校验 `candidateRelPath` 仍在 `candidates/` 下且内容哈希一致（防误删用户手改文件）后安全删除该候选文件并标记 `revoked`；设置中随时可一键切回「纯只读」或断开知识库。

---

## 6. 独立主动决策机制与 Token 成本控制（要求 5）

M3 将 M2 的「定时扫记录 + 问 1～3 个问题」升级为独立的 **5 阶段主动决策引擎（`ProactivityEngine`）**，清晰界定何时观察、何时思考、何时自查、何时通知、何时保持沉默。

```mermaid
flowchart LR
  S1["1. 观察 Observe (0 Token)"] --> S2["2. 门控与预筛 Triage (0 Token)"]
  S2 -->|无显著信号 / 静默 / 冷却 / 预算满| SILENT["保持沉默 (0 Token)"]
  S2 -->|命中高价值信号| S3["3. 决策思考 Think (有界小预算)"]
  S3 -->|nothing_worthy| SILENT2["安静退出 + 记录降噪"]
  S3 -->|verify_readonly| S4["4. 授权内只读自查 Act-Before-Ask"]
  S4 -->|证实虚惊或已解决| SILENT2
  S4 -->|证实异常/需拍板| S5["5. 发消息+行动卡 Notify & Unread"]
  S3 -->|notify_direct| S5
  S5 --> S6["6. 反馈校准 Learn & Adapt"]
```

### 6.1 五阶段精确规则

1. **阶段 1 · 观察（Observe — 0 Token）**：
   - 事件驱动优先（复用 `triggers.ts`）：其他 Agent（Codex / AGY / DSH）活跃会话刚结束、授权项目出现集中文件变更、后台任务结束/失败/需输入、某条 `Commitment` 检查到期、低频心跳（默认每 90–120 分钟）。
   - 增量采集授权数据源（`sources/`），并按到期周期运行 Commitment 绑定的轻量只读探针（`activity_sources` 匹配或允许目录内的 `workspace_file_tail` 增量尾读 ≤ 64 KiB），与活跃 `Matters` / `Commitments` 做确定性本地匹配（错误关键字、路径命中、状态变化、阻塞超时）。
   - **高信号直通路径**：后台任务完成/失败/需输入，以及 Commitment 精确错误探针命中，直接跳过阶段 3 思考进入阶段 4/5，避免双重 LLM 开销。
2. **阶段 2 · 门控与预筛（Triage & Gate — 0 Token）**：
   - 依次过 6 道零成本硬门控：
     1. 伴侣主动模式是否启用 & 当前 Host 是否持有 `OwnerLease`；
     2. 是否处于 `quietHours`（默认 `23:00-08:00`，紧急 P0 仅记入 `deferred_notifications` 待次日汇总，绝不半夜弹窗）；
     3. 用户此刻是否正在大肥鱼里活跃输入/生成中（避免抢话）；
     4. 全局与分主题冷却期（默认全局冷却 20 分钟；同一 `Matter`/`Commitment` 若上次已被忽略或延后，按指数退避冷却：2h -> 6h -> 24h）；
     5. 每日主动 Token 预算是否已达阈值；
     6. 信号去重：与已 `dismissed`、`resolved` 或近 24h 已通报的 `(matterId, signalHash)` 完全一致则直接丢弃。
   - **任意门控未过或无新信号，立即 0 Token 安静退出。**
3. **阶段 3 · 决策思考（Think — 严格有界预算）**：
   - 仅当阶段 2 筛选出候选信号时，调用一次结构化决策（优先使用轻量/配置模型 `models.proactive ?? models.primary`，单次硬上限 `maxInputTokens <= 8,000`、`maxOutputTokens <= 800`）。
   - 输入：本轮候选信号 + 相关活跃 `Matters` / `Commitments` + 用户打扰偏好（`UserMemory` + `ProactivityProfile`）。
   - 输出严格 JSON 决策：
     - `silent`（不值得打扰）
     - `verify_readonly`（信息尚不足以打扰用户，需先在已授权目标工作区做一次快速只读核查，例如查最近日志尾或 `git status`）
     - `notify`（值得联系用户，给出 1～3 个具体事项、推荐动作按钮与紧迫度 `low | normal | high`）
     - `memory_update_only`（静默更新 `Matter`/`Episodic` 进度，不发消息不涨未读数！例如注意到用户自己已经在 Codex 里修完了昨天的问题 -> 静默把事项标为「疑似已解决，待顺便确认」或更新进度笔记）。
4. **阶段 4 · 先查后问（Act-Before-Ask，严守只读与工作区边界）**：
   - 当决策为 `verify_readonly` 时，仅允许在 `allowlistRoots` 内的目标工作区执行受限只读核查（超时 ≤ 45s、步数 ≤ 6）：
     - 文件与日志检查：由 `dafeiyu-worker-readonly`（保持**无 Shell 工具**的纯文件读/搜安全姿态，绝不削弱 M2 只读沙箱）或内置 `workspace_file_tail` 完成；
     - 仓库状态检查（如 `git status` / `git log`）：通过内置只读 Git 探针（`SubprocessRunner` 无 shell 参数数组，硬白名单仅限 `git status --porcelain` / `git log -n 5 --oneline` / `git diff --stat`）或在可用时调用 `CodexExecutor`（`--sandbox read-only`）完成。
   - 核查若证实为虚惊或问题已自行消失 -> 静默消化（`silent`），**不打扰用户**。
   - 核查若定位到明确根因（如「确认报错在 `summary_text` 列超长，今天已复现 2 次」）-> 带着已验证结论与 `[继续排查]` / `[我已解决]` / `[稍后提醒]` 行动卡联系用户。
5. **阶段 5 · 通知、沉默与反馈自适应（Notify & Learn）**：
   - 只有真正发送 `notify` 或后台任务完成/阻塞时，才向永续对话投递消息并使侧边栏未读数 +1。
   - 反馈校准表（持久化于 `proactivity_profile`，可在「记忆 / 设置」中查看与重置）：
     - 用户点 `[继续排查]` / 回复跟进 -> 该主题权重 +0.15，冷却维持基准；
     - 用户点 `[稍后提醒]` -> 严格静默至指定时间，不降权；
     - 用户点 `[我已解决]` -> 立刻关闭对应 Matter/Commitment，停止后续相关触发；
     - 用户点「不用再提醒这类事」或连续 2 次忽略同类主动提醒 -> 该主题/来源冷却翻倍，并在偏好中建议降低该类主动频率。

### 6.2 Token 成本控制硬约束

| 控制维度 | 默认上限（可配置） | 超限行为 |
|---|---|---|
| 零信号运行成本 | `0 Token`（阶段 1+2 全本地规则过滤） | 直接退出，不调用任何 LLM |
| 主动决策单次调用 | 输入 ≤ 8k tokens / 输出 ≤ 800 tokens / 超时 30s | 强制截断并降级为本地规则或跳过 |
| 每日主动决策专用预算 | `proactiveDailyTokenCap = 300,000`（计入总 `autonomousDailyTokenCap = 2,000,000`） | 达到 80% 仅允许高优先级 Commitment 与任务回传；达到 100% 暂停主动思考（仅保留显式用户触发与任务结果通知），次日重置 |
| 连续无产出自熔断 | 连续 5 次 LLM 思考结果均为 `silent` | 自动将心跳周期退避 2×（上限 6 小时），直至用户发新消息或出现高信号事件时恢复 |
| 模型分层 | 支持可选配置 `models.proactive`（轻量快速模型）与 `models.primary`（对话主模型）分离 | 未单独配置时回退至当前默认模型 |

### 6.3 Harness 退出、电脑休眠、离线与重启后的运行机制及补偿策略

1. **运行边界诚实透明（绝不制造「关机也在运行」的错觉）**：
   - 作为 DeepSeek Harness 原生插件，大肥鱼的宿主生命周期绑定于 DSH 进程。**当 Harness 完全退出、系统关机或电脑进入休眠时，后台监听与主动提醒随之暂停。**
   - 在用户首次授权开启「后台留意」时，以及设置页状态说明中，必须以清晰人话明示：**「仅在 Harness 运行期间为你后台留意；退出应用或电脑休眠时暂停，下次打开时会自动补查错过的事情。」**
2. **离线 / 休眠恢复检测与有界补查（Catch-up Reconciliation）**：
   - **休眠/息屏唤醒检测**：宿主每 30 秒记录内存态 `lastHeartbeatAt`；若单次 tick 观测到 `Date.now() - lastHeartbeatAt >= 3 * 60_000`，判定为系统休眠恢复，触发补查。
   - **冷重启/离线恢复检测**：在 `dafeiyu_m3_v1.proactivity_state` 持久化 `lastCleanActiveAt`（每分钟及优雅退出 `dispose()` 时更新）；重启获取 `OwnerLease` 后若 `now - lastCleanActiveAt >= 2 * 60_000`，触发一次有界启动补查。
   - **四项合并补偿动作（严格控成本、绝不刷屏轰炸）**：
     1. **增量源补扫**：按既有游标拉取离线期间积压的 DSH / Codex / AGY / GitHub 活动，硬上限每源 50 条（防离线多日爆扫）；
     2. **承诺与日志尾合并补查**：对离线期间错过的 `Commitment` 检查（`workspace_file_tail` 从上次偏移增量读 ≤ 128 KiB）及已到期的 `snoozeUntil` / `dueAt` 提醒做**单次去重合并评估**（同类报错离线复现 10 次也只合为 1 条摘要）；
     3. **中断任务收敛**：重启前处于 `running` 的 `TaskRun` 标记为 `interrupted`（先按 `externalRef` 探活确认）；若属于用户刚托付的重要排查/修改任务，在对话里温和告知并附 `[重新运行]` 按钮；
     4. **离线/静默消息合并回流**：把离线或 `quietHours` 积压的 `deferred_notifications` 合并为最多 1 条克制的回归简报；若离线期间没有任何高价值变化，则**保持安静、不刷问候**。
3. **关于可选独立后台服务（Daemon）的明确边界**：
   - **M3 核心版本不暗装系统级常驻服务 / 开机自启守护进程**，以保证开源插件零系统侵入、一键安装卸载与纯 Node 零原生依赖。
   - **可选全天候演进路径**：用户若需要关闭桌面窗口后仍持续运行，推荐优先使用 DSH Desktop 最小化托盘运行；此外，由于大肥鱼全部后台引擎已解耦为纯宿主服务并通过 `OwnerLease` 互斥，后续版本（M4 可选）可直接对接官方 `@deepseek-ai/dsh-headless` 常驻模式共用 `$DSH_HOME` 数据与租约，架构无需推倒重做。

---

## 7. 跨项目上下文与目标工作区执行权限隔离（要求 6）

大肥鱼必须同时做到「**看得见全局**」与「**绝不改错项目**」，架构上硬拆为两套独立权限面：

1. **跨项目上下文读取面（Read-Only Context Scope）**：
   - 可读取：五层内部记忆、用户显式开启的本地数据源（`dsh` / `agy` / `codex` / `github`）、已授权的可选 `AgentKB` 目录。
   - 每个被识别或登记的项目都在 `ProjectMemory` 中维护规范化根路径与别名（如 `xiaoban -> D:\projects\xiaoban`、`cmcc-crawler -> D:\projects\cmcc-crawler`），用于将零散对话、提交与报错自动归类到正确项目。
2. **任务执行与写操作面（Explicit Target-Workspace Execution Scope）**：
   - **大肥鱼主会话本身不直接持有跨项目写工具**，所有涉及代码检索、命令运行、代码修改的任务统一通过绑定了**显式 `targetWorkspace`** 的后台执行器（`DshExecutor` / `CodexExecutor` / `AgyExecutor`）完成。
   - **强制目标工作区解析规则**：
     1. 执行请求必须提供规范化绝对路径 `targetWorkspace`（不可默认落到 `$DSH_HOME/dafeiyu/workspace` 去改代码）。
     2. 解析顺序：用户本轮显式指定路径/项目名 -> 当前行动卡/Matter/Commitment 已绑定的 `targetWorkspace` -> 仅当所有活跃项目仅唯一匹配 1 个项目时自动填入并在回执中显式写明路径。
     3. **歧义阻断**：若同时存在多个候选项目且本轮未指定目标（例如用户只说「帮我跑一下单测」），大肥鱼**禁止猜测执行**，必须用一句自然追问或按钮卡让用户点选目标项目。
   - **跨项目执行权限严格分级（L0–L4，绝不靠项目白名单一刀切放行）**：

     | 权限级别 | 操作类别 | 典型动作 | 自主唤醒（`system` 轮次） | 白名单项目内（用户对话发起） | 非白名单项目 / 目标有歧义 |
     |---|---|---|---|---|---|
     | **L0 · 只读排查** | 跨项目读文件、查日志、搜代码、只读 Git 状态 | 日志定位、代码分析、`git status/log/diff` | ✅ 允许（限白名单 + 步数/超时上限） | ✅ 直接执行（回执标注目标目录） | 🟡 先确认目标目录或一次性只读授权 |
     | **L1 · 本地非破坏验证** | 运行测试、类型检查、Lint、本地构建 | `pnpm test`、`tsc --noEmit`、`pytest` | ❌ 禁止（须先问用户） | ✅ 用户当轮显式要求时直接执行；行动卡触发须点按钮 | 🟡 必弹目标工作区确认卡 |
     | **L2 · 修改工作区代码** | 编辑/新建/删除项目源码、配置或迁移脚本 | 生成修复补丁、修改文件 | ❌ 硬禁止 | 🟡 须由用户显式确认（点击写明 `修改代码(L2) + 目标目录 + 执行器` 的行动卡，或用户当轮明确指定「去 X 项目改 Y」且目标唯一；完成后必附 `git diff --stat`） | 🟡 必弹白名单 + 修改代码双确认卡 |
     | **L3 · Git 提交与远端推送** | `git commit`、`git push`、创建/合并 PR、Tag | 提交代码、推送远端分支 | ❌ 硬禁止 | 🔴 **每次必逐次显式确认**（绝不因白名单或原生「完全权限」跳过！确认卡列出分支、改动文件数与远端名） | 🔴 硬拒绝，须先加白名单再逐次审批 |
     | **L4 · 对外发送与破坏性操作** | 外部通知/邮件/Webhook、操作生产库、`rm -rf` / `reset --hard` / 强推 | 对外发送、不可逆删除、生产变更 | ❌ 硬禁止（外部 Sink 仅限用户事先绑定的只读日报路由） | 🔴 **每次必逐次显式确认**（不可永久放行；高危破坏命令 `Sentinel` 默认硬拒绝） | 🔴 硬拒绝 |

   - **防「完全权限」误穿透与各执行器真实沙箱边界**：
     - 即使 Harness 原生输入框开启了 `danger-full-access`，**跨项目派发的非白名单目录、L3 提交/推送、L4 对外/破坏性操作依然强制走上述分级守卫**，绝不因全局完全权限而静默穿透；
     - **`DshExecutor`**：由 `Sentinel`（`tools/pre-execute` + `tools.guard`）实时拦截，并在 M3 补强：将 `.env` / `.env.*` 纳入 `isSensitivePath` 敏感路径清单，且对越出 `targetWorkspace` 的写操作与未审批 L3/L4 指令直接硬 `deny`（不再仅 `ask`）；
     - **`CodexExecutor`**：派发前按 L0–L4 校验（L0 强制 `--sandbox read-only`；L2 才给 `--sandbox workspace-write` 并约束禁止 `git push`/外网发送；L3/L4 须先逐次审批），并如实披露 `Sentinel` 无法拦截外部 `codex` 子进程内部读取；
     - **`AgyExecutor`**：经 DSH `subagents`（`dsh-subagent-acp`）派发，派发前经 L0–L4 显式确认卡 + `cwd` 绑定。

---

## 8. 自然语言委托工具集与后台执行回流

用户全程用自然语言交流，内部由大肥鱼在 `companion` 模式下通过 **10 个高内聚伴侣工具**落地（6 个 M3 核心工具 + 4 个保留的 M2 运行操作工具；`dafeiyu_list_tasks` 收拢进 `dafeiyu_manage_matter(action: 'list')`，Watcher/Cron 底层工具退居 `legacy_m2` 模式，不再污染伴侣对话）：

| 工具名 | 典型自然语言触发 | 内部行为 |
|---|---|---|
| `dafeiyu_manage_matter` | 「这个我已经修好了」「先搁置到下周」「记一下我在等后端给接口」「我还有哪些事没完？」 | 创建/列出/更新/延期/关闭 `MatterItem`（唯一真相源）。 |
| `dafeiyu_manage_commitment` | 「帮我盯着公众号采集，落库失败告诉我」「不用再盯这个了」 | 创建/列出/暂停/取消 `CommitmentItem`；持续监控类自动绑定内部探针与调度，用户无感。 |
| `dafeiyu_memory_recall` | 「上次我们讨论鉴权方案定了啥？」「晓伴之前踩过什么坑？」 | 联合检索五层内部记忆 + 可选 `AgentKB` confirmed 文档，返回带来源引用的精炼片段。 |
| `dafeiyu_memory_write` | 「记住我周报喜欢按项目分」「改一下，我现在主力用 Codex」 | 写入/纠错/遗忘五层内部记忆；若涉及长期项目决策或经验且 B1 写入已授权，额外写入 `AgentKB/candidates/` 并登记可撤销记录。 |
| `dafeiyu_dispatch_task`（增强 M2） | 「让 Codex 去 cmcc 查下超长列并给补丁」 | 强制校验 `targetWorkspace` + 白名单 + 权限级别，创建执行用 `TaskCard` 并派发给 `dsh` / `codex` / `agy`，绑定 `matterId` 与行内进度卡。 |
| `dafeiyu_emit_card` | 主动联系或需要用户拍板时 | 在当前轮次的 `conversation.chat.turnTail` 挂载结构化行内行动卡（`followup` / `workspace_confirm` / `kb_auth` / `task_progress` / `task_result`）。 |
| `dafeiyu_cancel_task`（保留 M2） | 「停掉刚才那个排查任务」 | 中止指定后台 `TaskRun` 并回写进度卡状态。 |
| `dafeiyu_read_task_result`（保留 M2） | 「把刚才 Codex 排查的完整输出给我看看」 | 读取后台运行结果全文片段。 |
| `dafeiyu_read_recap`（保留 M2） | 「昨天我都干了啥？」 | 读取指定日期的每日工作回顾 Markdown。 |
| `dafeiyu_scan_sources`（保留 M2） | 「再帮我看看今天 Codex 和 AGY 有什么新进展」 | 手动触发一次授权数据源只读扫描。 |

**`MatterItem` 与 `TaskCard` 真相源及状态同步契约**：
- 伴侣模式下 **`MatterItem` + `CommitmentItem` 是唯一用户态真相源**，`ProactivityEngine` 不再创建 `candidate` 类型的 `TaskCard`（避免抽屉出现重复条目）。
- `TaskCard` 降级为**纯后台执行支撑记录**（仅在真正调用 `dafeiyu_dispatch_task` 派发运行、或兼容展示 M2 遗留卡时存在）。
- **状态同步规则**：
  - 将 `MatterItem` 标为 `done` / `dropped`：自动关闭/暂停关联的 `CommitmentItem`；若关联的 `TaskCard` 存在**正在运行**的 `TaskRun`，不强行静默杀死（提示用户可点 `[中止]`），对其余非运行态关联 `TaskCard` 同步标为 `done` / `cancelled`。
  - 关联的 `TaskRun` 成功结束（`succeeded`）：**不自动关闭**父 `MatterItem`（排查完成 ≠ 事务闭环），仅更新 `nextStep` 与 `lastActivityAt` 并回传结果卡由用户决定下一步；若运行 `needs_input` / `failed`，则同步更新阻塞状态并在对话中提醒用户。

**后台执行自动回流链路**：
1. 派发任务后立即在当前对话流展示轻量运行卡（状态实时通过现有 SSE/轮询推送：`queued -> running -> needs_input / succeeded / failed`）。
2. 当任务进入 `needs_input` / `succeeded` / `failed` 时，复用 `TaskManager` 事件总线向伴侣永续对话投递一条简洁自然的结果消息 + 结果行动卡；若用户当前不在大肥鱼页面，同步递增 `unreadCount` 点亮侧边栏徽标。

---

## 9. 存储架构与 M2 无损迁移 / 回退方案（要求 8）

### 9.1 存储隔离原则（保证随时可回退 M2）

- **完全保留现有 `dafeiyu_v1`（14 张表，`version: 1`）**：不删表、不改现有字段的强约束、不破坏 `dafeiyu_v1.json` 既有结构。
- **M3 新增数据存入独立域 `dafeiyu_m3_v1`（遵循现有 `openDafeiyuStorageDomain` 模式）**：
  - `companion_segments`（M3 专属隐藏 `origin: 'side'` 伴侣分段链，与 `dafeiyu_v1.segments` 彻底隔离，防止切回 `legacy_m2` 或代码降级后活跃段因 `origin: 'side'` 在侧边栏不可见！）
  - `memories`（五层记忆记录，按 `layer` 建索引）
  - `matters`（长期事项）
  - `commitments`（承诺与自然语言盯办）
  - `companion_cards`（绑定 `(sessionId, turn)` 的行内行动卡状态与决策记录）
  - `kb_sync_records`（外部知识库 `candidates/` 写入台账与撤销凭证）
  - `proactivity_state`（未读游标、冷却记录、主题自适应权重、连续 silent 计数、主动预算追踪）
  - `companion_meta`（M3 迁移标记、当前模式 `companion | legacy_m2`、活跃伴侣段 ID `activeCompanionSegmentId`、首次见面完成状态、外部知识库配置与授权记录）
- **为什么分域**：若用户因任何原因降级回 M2 代码版本，M2 打开 `dafeiyu_v1` 时**不会遇到任何未知表或 Zod Schema 校验失败**，历史任务卡、分段、日报、Watcher 与配置 100% 完整可用。

### 9.2 从 M2 升级的非破坏迁移策略

插件启动首次检测到存在 `dafeiyu_v1` 且尚未完成 M3 迁移时，执行**幂等、只读源数据、仅增写 M3 域**的平滑迁移：

1. **工作区与会话零删除 + 伴侣模式下精准隐藏旧入口**：
   - **零删除保障**：绝不自动删除用户的 `📁 大肥鱼` 工作区、绝不删除任何已有 DSH 会话文件、绝不破坏旧数据。
   - **隐藏旧 `📁 大肥鱼` 工作区（零破坏、可逆）**：宿主通过 `workspaceRegistry.resolveByPath($DSH_HOME/dafeiyu/workspace)` 拿到精确的 `legacyWorkspaceId`（绝不按名称误伤其他目录），伴侣模式下客户端按 DSH 官方行属性 `[data-row-key="workspace:<legacyWorkspaceId>"]` 及其旧段会话行 `[data-row-key="session:<sid>"]` 做视觉折叠隐藏；旧段对话仍通过 `CompanionHistoryLedger` 无缝向上回翻，一旦切回兼容旧模式立即原样显现。设置高级区另提供需二次确认的「手动移除旧工作区」按钮（可选）。
   - **旧 Agent 预设（`dafeiyu-steward` / `dafeiyu-worker-*`）的隐藏与两步演进**：
     - 核实 `dsh-agent-preset-registry@0.3.0-rc.2` 无原生 `hidden` 字段，且 `PresetPicker` 直接渲染 `remoteExportList()`；
     - **兼容阶段**：在伴侣主页面内因 `hero: false` 与非 `mainView` 持有，用户界面本身不展示预设选择器；同时在 M3.1 真机验证中检验「将 M3 新伴侣与新 Worker 改为 `agents.create({ setup(agentCtx) })` + `agent/created` 零预设动态挂载」的可行性——验证通过后，全新安装默认不再向普通会话下拉框暴露大肥鱼预设，而存量老用户保留兼容预设并在确认不再需要回退时可于设置中一键隐藏/停用。
2. **既有分段无缝衔接与无冲突回退**：
   - M3 首次在 `companion` 模式启用时，在独立表 `dafeiyu_m3_v1.companion_segments` 中创建首个隐藏 `origin: 'side'` 伴侣段（若存在既有 M2 活跃段，则只读继承其交接摘要与最近 4～6 轮情景作为初始衔接，**不修改** `dafeiyu_v1.segments` 与 `dafeiyu_v1.meta.activeSegmentId`）；
   - `CompanionHistoryLedger` 向上加载时按时间顺次无缝拼接 `companion_segments`（新）与 `dafeiyu_v1.segments`（只读历史），既避免 `🐳 大肥鱼` 与 `📁 大肥鱼` 同时持有同一活段的双视图冲突，又保证一键切回 `legacy_m2` 或降级至 M2 时原工作区活跃会话 100% 可见、零损恢复。
3. **Markdown 记忆导入**：将现有 `USER.md`、`MEMORY.md`、`HABITS.md` 解析为初始 `user` / `project` 记忆条目（标 `sourceKind: 'm2_migration'`），保留原 `.md` 文件不删除，并保留只读导出/同步能力。
4. **任务卡与 Watcher 映射**：现有未关闭的 `TaskCard` 自动映射为关联 `MatterItem`；现有活跃的 `WatcherInstance` 保留后台运行（`daily-recap` 继续生成日报，`dot-companion` 升级由 `ProactivityEngine` 统筹，自定义 Watcher 仍可在「设置 -> 高级」中查看与管理）。
5. **一键回退开关**：设置页提供「**界面模式：伴侣模式（M3）/ 经典工作区模式（M2 兼容）**」，切换不丢失任何数据。

---

## 10. 现有 M2 模块复用清单（不做大规模重写）

| 现有模块 | M3 处置 | 具体演进 |
|---|---|---|
| [segments.ts](file:///d:/projects/dshplugin/src/host/segments.ts) | **核心保留** | 增加 `origin: 'side'` 伴侣会话创建选项、去掉机械「分段交接」提示词、发射平滑轮换事件供前端无缝拼接。 |
| [sources/](file:///d:/projects/dshplugin/src/host/sources/index.ts) & [activity-pool.ts](file:///d:/projects/dshplugin/src/host/activity-pool.ts) | **核心保留** | 继续作为跨工具观察层（DSH / AGY / Codex / GitHub / Folder），输出进入 `ProactivityEngine` 阶段 1。 |
| [triggers.ts](file:///d:/projects/dshplugin/src/host/triggers.ts) & [scheduler.ts](file:///d:/projects/dshplugin/src/host/scheduler.ts) | **核心保留** | 统一驱动 `ProactivityEngine` 与 `Commitment` 检查，不再要求用户手配。 |
| [executors/](file:///d:/projects/dshplugin/src/host/executors/index.ts) & [tasks.ts](file:///d:/projects/dshplugin/src/host/tasks.ts) | **核心保留 + 增强** | 强化 `targetWorkspace` 强校验与 `matterId` 关联，执行进度/结果自动发往伴侣对话与行动卡。 |
| [sentinel.ts](file:///d:/projects/dshplugin/src/host/sentinel.ts) & [redaction.ts](file:///d:/projects/dshplugin/src/host/redaction.ts) | **核心保留 + 增强** | 增加跨项目写隔离守卫与 `AgentKB` 候选写入脱敏守卫。 |
| [budget.ts](file:///d:/projects/dshplugin/src/host/budget.ts) & [recaps.ts](file:///d:/projects/dshplugin/src/host/recaps.ts) & [sinks/](file:///d:/projects/dshplugin/src/host/sinks/index.ts) | **保留复用** | `budget.ts` 增加 `proactiveDailyTokenCap` 细分追踪；日报与导出能力退居辅助抽屉/设置。 |
| [segment-bar.ts](file:///d:/projects/dshplugin/src/client/segment-bar.ts) & [onboarding.ts](file:///d:/projects/dshplugin/src/client/onboarding.ts) | **替换为伴侣壳** | 经典模式下仍可按需回退；默认伴侣模式下由 `CompanionMain` + `CompanionViews` + `CompanionCards` 取代。 |
| [tasks-view.ts](file:///d:/projects/dshplugin/src/client/tasks-view.ts) / [watchers-view.ts](file:///d:/projects/dshplugin/src/client/watchers-view.ts) | **降级重构为抽屉** | 收敛为顶部栏后的「事项」「记忆」「设置」轻量抽屉；自定义 Watcher 退入设置高级区。 |

---

## 11. 分阶段实施里程碑与验收标准

M3 拆分为 4 个清晰里程碑（加当前 M3.0 原型确认），每个里程碑独立可编译、可测试、可验证，最终以完整伴侣体验统一验收：

### M3.0（当前阶段）：设计修订 + 连续体验高保真原型审阅
- **交付物**：修订后的本设计文档 + 可独立在 Chrome 打开、支持 6 环节全流程连续操作的单对话高保真 HTML 原型。
- **准出标准**：用户打开独立原型亲自跑完「初次见面 → 透明授权 → 自然委托 → 切离项目 → 主动联系 → 后台排查与边等边聊 → 结果回流与分级确认 → 事项与记忆抽屉」连续闭环并确认体验；**在此之前不启动全面产品代码重构**。

### M3.1：Desktop 原生复用最小技术验证（获准先行）→ 审阅通过后再建伴侣主壳
- **第一步（最小验证 Spike — 已获原则批准可先开展，不改动现有主架构）**：在隔离实验分支或最小验证探针上完成 §3.2 全部 7 项 Desktop 真机验证 + 零预设 `setup(agentCtx)` 可行性核验，输出真机验证报告。
- **第二步（待新版原型批准全面实施后推进）**：
  - `SLOTS.main`（`key: 'dafeiyu'`）内嵌 `conversation.content`（`hero: false, phase: 'active'`）+ 局部双 `Esc` 停止；
  - 新伴侣段在 `dafeiyu_m3_v1.companion_segments` 使用 `origin: 'side'` 隐藏会话，精准折叠隐藏旧 `📁 大肥鱼` 工作区；
  - 温暖仪式感初次见面 + 透明分离授权卡（默认关闭后台主动关注）；
  - `CompanionHistoryLedger` 实现无缝跨段向上连续加载；
  - `sidebar.panellist.trailing` 未读计数、`conversation.chat.turnTail` 对话内行动卡、极简伴侣顶部栏与辅助抽屉壳。
- **验收标准**：
  - 全界面仅 1 个大肥鱼侧边栏入口，无「探索未至之境」、无新工作区泄漏、无强制每次打开问候；
  - 原生输入框、Markdown、工具过程、审批、模型选择、上下文条在 Desktop 真机实测通过；
  - 触发段轮换后界面不闪白，向上滚动可连续翻阅旧段对话。

### M3.2：独立五层长期记忆引擎 + 可选 AgentKB 桥接
- **主体内容**：
  - `dafeiyu_m3_v1` 独立存储域与五层记忆（User / Project / Matter / Commitment / Episodic）CRUD、去重、纠错版本链、遗忘与衰减；
  - 分层相关性检索与 Token 预算化提示词注入；
  - 便携 `WikiKnowledgeBridge`（`awiki` + Markdown 文件回退），默认关闭、无 AgentKB 100% 独立可用；
  - B1 候选写入首次授权流、敏感信息脱敏、去重、`kb_sync_records` 来源追溯与一键撤销；
  - 「记忆」与「事项」抽屉完整交互。
- **验收标准**：
  - 在无 AgentKB 环境下完成记忆写入、跨轮召回、纠错、遗忘、去重与来源查看全流程单测与真机验证；
  - 配置临时测试 Wiki 目录后验证：未授权绝不写入 -> 授权后仅写 `candidates/` 且带 `candidate-unconfirmed` -> 绝不碰 confirmed 目录/不执行 git -> 撤销后候选文件干净移除 -> 切只读后零写入。

### M3.3：自然语言委托、独立主动决策引擎与跨项目执行隔离
- **主体内容**：
  - 伴侣工具集（`dafeiyu_manage_matter` / `dafeiyu_manage_commitment` / `dafeiyu_memory_recall` / `dafeiyu_memory_write` / `dafeiyu_emit_card`）；
  - 自然语言委托自动绑定隐式后台监控与跟进（取消、延期、追问、纠错全覆盖）；
  - 5 阶段 `ProactivityEngine`（0 Token 观察与门控 -> 有界思考 -> 授权内只读自查 -> 发卡/沉默 -> 反馈自适配）；
  - `proactiveDailyTokenCap` 预算控制与连续 `silent` 退避熔断；
  - 跨项目 `targetWorkspace` 显式解析、歧义追问与 `Sentinel` 写隔离增强。
- **验收标准**：
  - 口头说「帮我盯着 xx，出错告诉我」无需手配任何 Watcher 即可建立跟踪并在触发模拟错误时回到对话发行动卡；
  - 无新事件或静默时段 0 Token 消耗；被标记「已解决」或「不用再提醒」的事项不再重复打扰；
  - 多项目并存且指令未明说项目时，大肥鱼主动确认目标工作区而不误派发；自主唤醒轮次尝试写操作被 `Sentinel` 确定性拦截。

### M3.4：后台执行结果回流、M2 无损迁移与整体验收
- **主体内容**：
  - 行动卡 `[继续排查]` / `[我已解决]` / `[稍后提醒]` 与后台执行器（DSH / Codex / AGY）全链路打通，运行状态与结果自动回传永续对话并联动未读数；
  - M2 -> M3 幂等无损迁移（保留既有工作区、会话、预设、日报与 `dafeiyu_v1`）+ 设置页「经典 M2 模式回退开关」；
  - 全量单测、打包体积与客户端卫生检查（`pnpm check`、0 拟色/硬编码色、0 `dangerouslySetInnerHTML`、0 新增原生依赖）+ Desktop 6 场景端到端验收。
- **验收标准**：
  - 端到端跑通 6 大场景（首次见面、日常对话委托、主动联系与自查、跨项目后台执行、结果回流与候选知识沉淀/撤销、事项与五层记忆管理）；
  - 真实 M2 `dafeiyu_v1.json` 副本迁移零报错，切回经典模式或回退至 M2 commit 数据完整无损。

---

## 12. 留给实施阶段的合理自主权（Builder Decisions）

以下实现细节不在设计期过度锁死，交由计划与实施阶段按仓库规范决定：
- `dafeiyu_m3_v1` 表的精确内部文件序列化布局与索引缓存细节（只要满足原子写、Schema 校验、与 `dafeiyu_v1` 隔离即可）；
- `ProactivityEngine` 的具体启发式打分权重系数与提示词措辞微调；
- `CompanionHistoryLedger` 的分页条数默认值（建议 20 条/页）与虚拟滚动优化阈值；
- 抽屉与行内行动卡的具体 CSS 变量选用（须严格遵守现有 `src/client/styles.ts` 零硬编码色与 DSH 主题变量规范）。

---

## 13. M3.1 Desktop 真机最小验证结论与正式实施补充约束（2026-12-24 实测补录）

### 13.1 用户补充的产品硬约束（正式实施必须遵守）
1. **减少卡片、以自然对话为主**：日常交流以干净自然的对话正文为主，禁止消息正文、行内行动卡、底部快捷回复三处重复表达相同内容；行动卡仅用于确有不可逆决策、分级授权确认或明确多选操作时出现。
2. **严格数据源授权隔离**：未获用户明确勾选授权的数据源（DSH / Codex / Antigravity / GitHub 等），严禁读取其记录、严禁在界面展示、严禁写入或沉淀任何相关记忆。
3. **单项委托与全局主动关注严格分离**：不得因用户触发某个场景（如建立一条单项委托盯办、或查看某次历史）而自动打开「全局后台主动关注」。单项委托只针对该具体委托生效，全局后台关注保持独立开关且默认关闭。
4. **重启补查支持断点续查且诚实汇报**：Harness 退出/休眠后重启补查必须记录每项检查的断点游标（`checkpoint`），支持中断后断点续查；**尚未完成全部待查项时，严禁向用户声称「没有异常」**，须如实告知已查范围与仍在进行/跳过项。

### 13.2 M3.1 真机验证实测结论（`@deepseek-ai/dsh-desktop 0.3.0-rc.4`，隔离环境）
在独立 `DSH_HOME` + 独立 Electron `--user-data-dir` + 本地确定性 Anthropic Messages SSE 桩服务下，7 项核心技术验证全部 **PASS（0 控制台报错）**，同时确认以下必须写入 M3 正式实施的 6 条真实宿主约束：

1. **独立 `SLOTS.main` 挂载 `conversation.content` 必须使用 `variant: 'embedded'`**
   - 实测 `variant: 'main'` 因外层不含 `ConversationMainPanel` 私有 `.root[data-phase='active']` 类，会导致 `.composerSeat` 失去 `position: sticky; bottom: 0`、失去顶部渐隐背景（审批面板透字）且在展开历史时漂移到页面中部；
   - 改为 `variant: 'embedded'` 后，`.embeddedBody[data-content-phase='active']` 原生生效，输入框稳固吸底、审批面板零透字，且保留全部原生 `InputBar` 能力（附件/`/`/`@`/权限/模型选择/流式/状态栏）。
2. **冷重启零预设恢复必须单飞串行且抢先于前端 `sessions.retain()`**
   - 实测若 `ready` 回调与前端状态接口并发调用 `agents.resume()`，会触发写入锁竞争；且若前端先于插件调用 `sessions.retain()`，`ApiSessionAgentController.resumeObserved()` 会把零预设会话劫持回默认预设。
   - 正式实施必须：① 在 Host 插件内用单飞互斥锁串行执行 `agents.resume({ resumeSessionId, setup })`；② `/__dafeiyu/state` 等待 `ensureCompanionAgent()` 完成后再返回 `activeSegmentId`；③ `resume` 失败严禁静默新建空白会话。
3. **旧 `📁 大肥鱼` 工作区隐藏存在「新会话选择器」边界**
   - CSS `[data-row-key="workspace:<id>"] { display: none !important; }` 可 100% 可逆隐藏左侧工作区行且不删数据；
   - 但真机截图暴露：只要旧 `大肥鱼` 工作区仍留在 `workspaceRegistry` 且排在默认/最近位置，打开「新会话」时中心 `WorkspacePicker` 仍可能回显 `📁 大肥鱼 ▾`。
   - 正式实施对策：全新 M3 安装不再创建该工作区；对 M2 升级用户在设置中提供显式「归档旧工作区（保留本地历史文件，从工作区列表移除）」操作，并避免自动将其设为默认工作区。
4. **零预设会话仍继承 Host 根级工具，必须挂 `tools/pre-execute` 守卫**
   - 实测 `composedPreset: null`（无任何 `dafeiyu-*` 预设注册、`systemPrompt`/`timeContext`/`compactionBasic`/`toolAskUser` 均在 `setup(agentCtx)` 内直装成功）时，Host 根级工具（如 `cua_run_code`、`load_workspace_dependencies`）仍出现在模型工具列表中。
   - 正式实施必须在 `setup(agentCtx)` 内为伴侣会话挂 `tools/pre-execute` 权限守卫（强制落实 L0–L4 分级，未获授权不得调用根级 CUA/文件修改工具）。
5. **跨分段冷历史读取必须白名单过滤并解析嵌套助手结构**
   - `sessionData.open(id, { mode: 'read' })` -> `readEvents()` 可在冷重启后稳定读取旧段 `session.v4.jsonl.zstd`；
   - 必须严格过滤 `user/message`（仅放行 `source.kind === 'user'` 与 `source.kind === 'dafeiyu-proactive'`，剔除 `runtime-context`/`time-context` 的 `<system-reminder>`），同时兼容 `assistant/message` 的 `data.message.content` 结构并接入 Markdown 渲染。
6. **主动消息回流与原生未读角标**
   - `sidebar.panellist.trailing` 原生未读角标与 `agent.followup(createUserMessage({ source: { kind: 'dafeiyu-proactive', form: 'notice', summary } }))` 全部实测通过（非用户气泡渲染）；
   - 原生 `TurnTriggerNodeView` 对 `form: 'notice'` 默认文案显示为「收到执行请求」，M3 正式实施可通过 `ui-conversation` 的 context producer 注册自定义更贴合伴侣语境的标题（如「主动留意」）。
   - `dsh-host-webserver` 路由须使用插件专属前缀 `/__dafeiyu/*` 并监听 `internal/service` 动态挂载 `webServer`，路由处理器内部须自行捕获所有异常（未捕获异常会被折叠为空体 400）。
