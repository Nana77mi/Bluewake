# Bluewake（大肥鱼）Dot 风格三栏伴侣面板、分级记忆治理与解耦主动调度技术设计方案

- **日期**：2026-12-25
- **状态**：已审阅修订（Approved — Ready for Implementation Plan）
- **所属模块**：`dsh-dafeiyu`（Bluewake / 大肥鱼 M3.5 交互与体验升级）
- **目标基线**：DeepSeek Harness Desktop `0.3.0-rc.4`（兼容 `>=0.3.0-rc.1 <0.4.0`），基于 M3 已验收实现与 `fix/companion-chat-scroll` 滚动修复
- **交付边界**：本阶段仅交付设计文档、高保真可交互原型、多视口/深浅色截图、新旧界面对比、脱敏治理示例与 Token 预算模型；**在获得设计审批与实施计划确认前，不修改正式产品代码**。

---

## 0. 背景、意图与严格边界

### 0.1 为什么要做这次升级（Why）
当前 M3 已打通原生内嵌连续对话、五层记忆、五阶段主动决策与 Sentinel L0–L4 安全守卫，但在真实桌面端高频使用中暴露出四个影响陪伴感的核心痛点：

1. **三抽屉割裂与遮罩阻断对话**：顶栏的「事项」「记忆」「设置」打开全屏半透明遮罩抽屉（`position: fixed; z-index: 950`），看动态或查记忆时无法同步聊天，也无法边聊边确认跟进状态。
2. **委托展示重复且缺乏“活着”的可观测性**：[companion-drawers.ts](file:///D:/projects/dshplugin/src/client/companion-drawers.ts) 将 `CommitmentItem`（答应你盯着的事）与关联 `MatterItem`（正在推进）平铺成两份卡片，同一委托重复出现两次；同时用户看不到上次何时检查、下次何时检查、以及“没发消息是因为没异常、在免打扰还是达上限”。
3. **记忆污染（原始路径与他方 AI 回复直出）**：[agy.ts](file:///D:/projects/dshplugin/src/host/sources/agy.ts) 将 `urlOrPath` 设为 `.../transcript.jsonl` 且 `summary` 取末行（多为 `Assistant: ...`），而 [memory-engine.ts](file:///D:/projects/dshplugin/src/host/memory-engine.ts) 的 `extractProjectFromActivity` 直接取 `basename(urlOrPath)` 并将原始 `item.summary` 写入 `MemoryRecord.summary`，导致记忆页出现 `transcript.jsonl`、本地绝对路径与原始 AI 回复。
4. **后台检查频率与打扰频率耦合、自定义设置不足**：用户希望“勤快检查、克制打扰”，并能在轻量界面里即时调整称呼、回复风格、检查周期、主动程度、每日消息上限、免打扰时段与数据源授权，且重启后真实生效。

### 0.2 设计目标（Goals）
- **Dot 风格三栏伴侣交互**：原生左栏 + 中间连续对话 + 右侧可收起/可拖拽调宽的常驻伴侣面板（`280px–480px`，默认 `340px`，记忆展开状态与宽度），桌面端无遮罩、对话区自动缩放，窄屏优雅退化为抽屉。
- **保留 Harness 原生能力 + 克制的聊天质感**：短消息轻量气泡化，含代码块/表格/多段列表的长技术回答保持原生舒展排版；默认折叠已完成的执行过程与底部 Token 统计条，但**执行中、失败、等待审批**必须始终清晰可见；原生 DOM 属性变更时安全降级。
- **动态去重 + 检查过程透明化**：单委托单卡片（合并关联 Commitment 与 Matter），展开可见检查范围、提醒条件、上次实际检查、下次预计检查、检查结果、未发送提醒原因、单事项自定义提醒规则及暂停/恢复/结束操作，下方配按天分组时间线。
- **三级智能记忆治理（新增 + 历史脏数据）**：本地规则清洗（0 Token）+ 现有模型轮次顺带提炼（0 额外轮次）+ 默认关闭且带独立预算与内容哈希去重的独立模型提炼；严格区分用户表达 / 其他 AI 回复 / 工具执行记录；最高优先保护用户手工编辑，永久防止遗忘墓碑回流。
- **检查频率与主动联系程度彻底解耦并全链路生效**：所有自定义配置即时持久化到 `dafeiyu_m3_v1` 并真实接入 Prompt、心跳调度器、主动六门控与每日消息上限，冷重启后完全保持。

### 0.3 明确非目标与边界（Non-Goals & Anti-Goals）
- **绝不涉及第三方桌宠插件**：用户桌面右下角的桌宠属于另一个独立付费插件，与 Bluewake 无关。**不修改、不隐藏、不控制、不联动该插件，也不预留任何联动接口。**
- **绝不在 Bluewake 内新增悬浮桌宠、独立立绘或桌宠交互**：右侧面板顶部仅使用仓库已有的原始高清 [logo-whale.png](file:///D:/projects/dshplugin/logo-whale.png) 作为伴侣头像（可配极轻量的 CSS 状态点与呼吸动效）。
- **绝不重写 Harness 原生聊天渲染器**：不脱离 `conversation.content`（`variant: 'embedded'`），完整保留原生 Markdown、代码块、工具流、附件与审批流。
- **绝不照搬当前未具备的功能**：不做语音通话、独立内置浏览器等与 Harness 插件定位无关的功能。
- **绝不静默消耗 Token**：独立模型提炼默认关闭，且必须受独立每日预算与内容哈希去重保护；禁止在未经授权的情况下扫描任何外部数据源。
- **诚实运行边界不变**：不在 Harness 退出或系统休眠后安装隐蔽常驻守护进程，界面与文案诚实说明退出/休眠暂停、打开后补查。

---

## 1. 备选架构方案对比与最终选型

| 维度 | 方案 1：原生三栏 + 轻量增量 + 0-Token 规则清洗 | **方案 2（选定）：方案 1 + 受控三级智能记忆提炼** | 方案 3：纯前端改版 |
| :--- | :--- | :--- | :--- |
| 三栏布局与原生能力保留 | 完整保留 Harness `conversation.content` + `ResizeObserver` 自适应 | 同方案 1 | 同方案 1 |
| 动态去重与真实检查可观测 | 新增 `timeline_events` 表与检查遥测，重启完整保留 | 同方案 1 | 仅客户端临时拼装，重启缺失未发提醒原因 |
| 记忆语义质量与历史治理 | 仅规则清洗（0 Token），能清脏路径但复杂跨工具语段提炼偏机械 | **三级治理**：0-Token 规则清洗 + 现有轮次顺带提炼 + 默认关闭的受控独立提炼（含历史批治理） | 仅前端遮盖展示，脏文本仍污染底层 Prompt |
| 检查频率 vs 主动联系解耦 | 全链路接入调度器与六门控 | 同方案 1，并细化独立检查周期、三档联系程度、每日消息上限与单事项规则 | 无法持久化新偏好 |
| Token 成本控制 | 零额外记忆提炼成本 | **默认零额外成本**；独立提炼默认关闭，开启后受独立日上限与 SHA-256 哈希去重约束 | 零额外成本 |

**选型结论**：采用 **方案 2**。它在保持默认零额外后台 Token 消耗的前提下，从源头彻底解决跨工具脏记忆与历史数据治理问题，同时让检查频率、主动打扰程度、人设风格与动态可观测性真正打通后端全链路。

---

## 2. Dot 风格三栏布局与右侧伴侣面板设计

### 2.1 整体三栏结构与响应式断点

```text
┌───────────────────┬─────────────────────────────────────────┬──┬──────────────────────────────┐
│ Harness 原生左栏   │  [状态轻标]                 [···] [≡]  │⋮ │                         [×]  │
│                   │─────────────────────────────────────────│⋮ │             🐳               │
│  + 新会话          │              今天  10:53                │⋮ │           大肥鱼              │
│  [🐳 大肥鱼]       │                                         │⋮ │       ● 正在帮你留意           │
│  自动化任务        │       ┌─────────────────────────────┐  │⋮ │                              │
│                   │       │ 帮我留意三个工具的工作进展...  │  │⋮ │    (动态)   记忆   自定义     │
│  工作区            │       └─────────────────────────────┘  │⋮ │                              │
│  · Bluewake       │  ┌────────────────────────────────┐     │⋮ │  长期跟进                     │
│  · xiaoban        │  │ 好，少爷。我每小时看一次...      │     │⋮ │  ◷ 工作进展               ⌄  │
│  · 公众号采集      │  └────────────────────────────────┘     │⋮ │    ● 跟进中 · 每小时          │
│                   │  (◷ 工作进展 · 每小时查看 ›)             │⋮ │  ─────────────────────────── │
│                   │                                         │⋮ │  今天                         │
│                   │  [原生 Markdown / 代码块 / 工具审批]     │⋮ │  ● 公众号采集再次超时         │
│                   │                                         │⋮ │  │ 11:54 · Codex              │
│                   │  ┌───────────────────────────────────┐  │⋮ │  ● 开始留意三个工具的工作进展  │
│                   │  │ 原生 Composer（默认折叠下方统计条） │  │⋮ │    10:54 · 来自这段对话       │
│                   │  └───────────────────────────────────┘  │⋮ │                              │
└───────────────────┴─────────────────────────────────────────┴──┴──────────────────────────────┘
  Harness 原生管理       中间连续对话区 (flex: 1; min-width: 0)  拖拽柄  右侧常驻伴侣面板 (280–480px)
```

#### 布局与尺寸规则
1. **桌面宽屏（`> 820px` 容器宽度）**：
   - `.dfy-companion-main` 改为**横向 Flex 容器**（`display: flex; flex-direction: row; width: 100%; height: 100%; overflow: hidden;`）。
   - **中栏（`.dfy-companion-stage`）**：`flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column;`。顶部精简为无边框极轻操作条（`height: 44px`）：仅在右侧保留 `···` 更多菜单按钮与伴侣面板开关按钮（面板收起时显示未读蓝点或轻态提示）；展开右栏时中栏自动平滑收缩，Harness 内部的 `ConversationWidthControls`（`ResizeObserver`）自动重算 `--dsh-conversation-column-width`，**无灰色全屏遮罩**。
   - **拖拽调宽手柄（`.dfy-companion-resizer`）**：位于中栏与右栏交界处，`width: 6px`（视觉 1px 分隔线，悬停/拖拽时高亮 2px 主题色），支持 Pointer Capture 连续拖拽，范围钳制在 **`280px – 480px`**（默认 `340px`），同时保证中栏最小剩余宽度 `>= 420px`（容器缩小时右栏自动按 `min(savedWidth, containerWidth - 420px)` 让步）。双击手柄重置为 `340px`。
   - **右栏（`.dfy-companion-panel`）**：`flex: none; width: var(--dfy-panel-width, 340px); border-left: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);`（不使用厚重卡片嵌套，与主界面呼吸感统一）。
2. **中窄屏 / 窄窗口（`<= 820px` 容器宽度，基于 `@container` 或 `ResizeObserver` 检测 `.dfy-companion-main` 实际宽度）**：
   - 为避免把对话区挤压得过窄，右栏切换为**滑出式侧面板**（`position: absolute; inset: 0 0 0 auto; width: min(340px, 92%); z-index: 40; box-shadow: var(--dsw-elevation-prominent);`）配极轻透明点击层（点击中栏即可收起，不再使用压抑的重黑遮罩）。
   - `Escape` 键优先级不变：若存在下拉菜单则先关菜单 -> 若窄屏面板展开则收起面板 -> 若会话运行中仍走双击 `Esc`（400ms）取消。
3. **面板状态持久化**：
   - 右栏是否展开（`panelOpen`，桌面首次默认 `true`，窄屏默认 `false`）、当前宽度（`panelWidthPx`，默认 `340`）、上次选中标签（`activeTab`: `'activity' | 'memory' | 'custom'`）同步写入 `localStorage`（零延迟防闪烁，键名 `dafeiyu.panel.ui.v1`）并异步节流同步至 `CompanionMeta.uiPrefs`（确保重启或换端口后状态一致）。

### 2.2 右侧面板头部与鲸鱼娘头像表现
- **视觉资产**：直接使用仓库原始高清 [logo-whale.png](file:///D:/projects/dshplugin/logo-whale.png)（通过构建时内联优化 WebP/PNG 资源接入 `WhaleAvatar` 组件，尺寸 `76×76px` 无硬边框，保留透明轮廓自然悬浮感），**严格不引入任何第三方桌宠、独立立绘或悬浮挂件**。
- **状态指示（动态反映实时运行状态，减少静态配置文案）**：
  - 头像下方展示名称「大肥鱼」（或英文 `Bluewake`）与单行动态运行状态（不堆叠「每 30 分钟」等静态配置数字，频率配置归属「动态」展开项与「自定义」）：
    - `● 正在查看工作进展…` / `● 排查中…`（柔蓝脉冲点，会话运行、手动检查或后台 Worker 执行中）
    - `● 刚发现 N 条新动态`（主题蓝点，存在未读主动发现）
    - `● 正在安静留意`（绿点，空闲中且有活跃跟进或已开启后台留意）
    - `● 免打扰中 · 仅静默记录`（柔和灰蓝点，当前处于免打扰时段，低成本检查照常运行但不打扰）
    - `● 随时可以聊`（静息灰点，未开启后台留意且无活跃盯办）
    - `● 只读模式（另一窗口接管中）`（橙点，多窗口被动只读模式）
  - 头像本体仅保留极克制的 CSS 呼吸微动（`prefers-reduced-motion` 自动关闭），绝不旋转、弹跳或破坏原图比例。
- **右栏语言克制规范（默认隐藏工程术语）**：
  - 右侧面板默认视图（`动态 / 记忆 / 自定义`）**隐藏 Token、预筛、Stage/Tier、SHA-256 等内部工程术语**，统一使用自然日常表达（如「未发现新异常」「例行查看」「自动整理」「对话记住」）。
  - 精确 Token 用量、预筛/门控命中原因、提炼层级与内容哈希跳过数统一收进**可展开的「技术与用量详情」**（位于单条动态展开区底部、记忆「查看来源」、整理历史记忆弹窗及「自定义 → 高级设置」中）。
- **顶部标签栏**：居中胶囊式三标签 **`动态` · `记忆` · `自定义`**（参考 Dot 截图：选中态为柔和灰/浅蓝圆角胶囊，未选中为无底色柔和文字，零多余红点轰炸；仅当存在未查看的主动新动态时在「动态」旁显示 `5px` 小蓝点）。

### 2.3 中栏右上角 `···` 更多菜单
点击 `···` 展开极简悬浮菜单（取代旧版顶栏堆砌按钮）：
- `立即检查一次`（手动触发覆盖**全部适用活跃委托**及已授权全局源的按需有界检查：绕过检查冷却与免打扰的执行限制，允许按需调用 Stage 3 模型评估，严格受数据授权范围与 Token 硬预算约束；结果直接反馈给用户并标记已处理防止重复主动通知，且前后端双向防连点单飞保护）
- `暂停 / 恢复后台留意`（仅切换全局 `globalBgProactiveEnabled`，不连带破坏已建立的单项目定向跟进；单项跟进在「动态」页单独暂停/恢复）
- `显示 / 隐藏执行过程与用量`（切换聊天区已完成技术信息的可见性）
- `导出或整理记忆`（直达「记忆」页）
- `切换兼容视图 (M2)`（保留可逆回退入口，低存在感放置于菜单底部）

---

## 3. 原生融合聊天体验与安全降级规范

### 3.1 保留 Harness 原生核心能力
- 继续通过 `renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false }, { slots: { views } })` 挂载 Harness 原生对话。
- **强制保留已验证的滚动修复**：`.dfy-companion-views` 维持 `flex: 1 0 auto; min-height: auto;`（仅 `:has([data-conversation-composer-overlay])` 时 `flex: 1 1 0; min-height: 0; overflow: hidden;`），确保外层 `[data-conversation-scroll]` 永远顺滑上下滚动。
- 原生流式输出、Markdown 渲染、代码高亮/复制、文件拖拽附件、`/` 命令、`@` 引用、模型切换与原生权限弹窗 **100% 不受破坏**。

### 3.2 短消息气泡化 vs 长技术回答舒展排版
仅在 `[data-dfy-companion-main]` 作用域内，基于 Harness 已验证的语义属性做渐进增强（零 JS DOM 篡改，零 CSS-module 哈希依赖）：

| 消息形态 | 目标选择器（限定在 `[data-dfy-companion-main]` 内） | 视觉处理 |
| :--- | :--- | :--- |
| 用户消息 | `[data-chat-flow-kind="user"] [data-message-bubble]` | 柔和主题蓝/浅蓝圆角气泡（`border-radius: 18px`，浅色与深色均读取 `--dsw-alias-*` 语义色或品牌强调色），右对齐，最大宽度 `80%` |
| 短助手回复（日常伴侣对话） | `[data-chat-group-part="response"]:not(:has(pre, table, ul, ol, h1, h2, h3, blockquote))` | 轻量灰/次表层圆角气泡（`background: var(--dsw-alias-bg-module-platform); border-radius: 18px; padding: 11px 16px; width: fit-content; max-width: 82%;`） |
| 长技术回答（含代码/列表/表格/标题） | `[data-chat-group-part="response"]:has(pre, table, ul, ol, h1, h2, h3, blockquote)` | **保持 Harness 原生无气泡全宽舒展排版**，不压缩代码块宽度与表格阅读空间 |
| 行内回执与快捷决策 | `SLOTS.conversationChatTurnTail`（[companion-cards.ts](file:///D:/projects/dshplugin/src/client/companion-cards.ts)） | 1）`dafeiyu_manage_commitment` 创建/更新跟进时自动写入绑定当前 `turn` 序号的 `commitment_receipt` 轻回执卡，渲染为单行柔和蓝胶囊（如 `◷ 工作进展 · 每小时查看 ›`），跨轮次稳定锚定在原消息下方，点击直达右栏 `动态` 并展开该项（纯前端导航，0 Token）；<br>2）现有 `followup / workspace_confirm` 确定性动作按钮重塑为无边框轻按钮组（保留既有 `POST /companion/cards/:id/act` 白名单协议，不引入任意自由文本代发）；<br>3）`L2/L3` 写代码或 Git 审批保留清晰边界卡（展示目标目录、权限级别与确认/拒绝按钮） |

### 3.3 技术执行信息的默认折叠与关键状态强制可见规则
**严格红线：只折叠“已经静默完成”的技术过程，绝不隐藏任何需要用户感知或介入的状态！**

当 `showTechDetails === false`（默认值，可在 `···` 菜单或 `自定义 → 高级设置` 一键开启）时，给 `.dfy-companion-main` 添加 `data-dfy-quiet-chrome="true"`：
1. **默认收起**：
   - 底部 Token / 速率 / 上下文统计条：`[data-dfy-quiet-chrome="true"] [data-composer-stat]` 折叠隐藏。
   - **已完成且无异常**的执行过程条（如「已完成，用时 1 分 6 秒」）：仅在同时满足**非运行中**、**非展开状态**且**不含失败/审批/等待输入节点**时折叠弱化：
     ```css
     [data-dfy-quiet-chrome="true"]
       [data-chat-flow-kind="turn-process"]:not(:has(
         [data-chat-running],
         [aria-expanded="true"],
         [data-chat-flow-kind="turn-error"],
         [data-conversation-composer-overlay],
         [role="alert"]
       )) {
       /* 弱化为低存在感极简入口或折叠，点击/开启“显示执行详情”可即时还原 */
     }
     ```
2. **强制始终清晰可见（永不隐藏）**：
   - **执行中**：任何带 `[data-chat-running]` 或流式生成中的工具步骤。
   - **失败 / 截断**：`[data-chat-flow-kind="turn-error"]`、`[data-chat-flow-kind="turn-max-tokens"]`、`[role="alert"]`。
   - **等待审批 / 人类决策**：Harness 原生审批弹窗/覆盖层（`[data-conversation-composer-overlay]`）及 Bluewake 的 `L2 / L3 / workspace_confirm / kb_auth` 确认卡。
3. **安全降级保证（Safe Degradation Contract）**：
   - 所有上述增强**全部为纯 CSS 渐进增强**，不依赖任何 Harness CSS Module 混淆类名（绝不写 `.V4vHZW_*` 或 `.an3WzG_*`）。
   - 若未来 Harness 升级改名或移除了某个 `data-*` 属性，对应规则自动空匹配失效，聊天区无缝回退为 Harness 原生视觉，**零脚本报错、零白屏、零滚动回归、零审批阻断**。

---

## 4. `动态` 标签设计：委托去重、检查可观测性与时间线

### 4.1 彻底消除重复：Commitment + Matter 统一视图模型
当前抽屉重复展示的根因是 `openCommitments` 与 `openMatters` 各自成块。新版在后端提供统一聚合端点 `GET /__dafeiyu/companion/activity-view`（同时保持原 `/matters` 与 `/commitments` API 向后兼容），按以下确定性规则合并为 `FollowUpViewItem[]`：

1. **主合并键（一对一 / 多对一关联）**：
   - 若 `commitment.matterId` 指向一个存在的 `MatterItem`，或 `matter.linkedCommitmentIds` 包含 `commitment.id`，则二者合并为**同一条 `FollowUpViewItem`**（`id: commitment.id`，携带 `linkedMatterId: matter.id`）。
   - 展示标题优先取简短人类可读标题（`matter.title` 或提炼后的 `commitment.statement`），绝不同时渲染两张卡。
2. **模糊去重兜底（防止旧数据漏链）**：
   - 对未显式关联的活跃 `Commitment` 与 `Matter`，若同属同一 `projectId`（或相同归一化 `targetWorkspace`）且标题/陈述的 Jaccard 相似度 `>= 0.65`，自动归并展示并在下一次状态变更时补齐 `matterId` 链接。
3. **独立项归类**：
   - 无关联 `Matter` 的纯定时承诺 -> 归入「长期跟进」。
   - 无关联 `Commitment` 的纯待办事项（例如等待外部反馈的一次性任务）-> 同样以单条轻项归入「进行中事项」（仅在存在时显示分组标题，空分组不占位）。
4. **生命周期联动**：
   - 用户在面板点击「结束跟进」时，同时将 `Commitment` 置为 `cancelled`（或 `fulfilled`）并将关联 `Matter` 置为 `done`（支持 5 秒内 Toast「撤销」恢复）；点击「暂停 / 恢复」同步切换 `Commitment.state`（`paused` ↔ `active`），且保留其单独提醒规则不丢失。

### 4.2 展开详情与检查可观测性（解决“不知道她到底有没有在工作”）
每条长期跟进默认只展示一行极简摘要（图标 + 标题 + 状态绿/灰点 · 频率 + 折叠箭头 `⌄`），**零常驻按钮**。点击展开后清晰展示：

| 字段 | 数据来源 | 展示示例 |
| :--- | :--- | :--- |
| **查看范围** | `commitment.triggerSpec.sourceIds`（仅显示已授权来源）或目标工作区名 | `Codex、Antigravity、Harness` |
| **提醒条件** | `commitment.triggerSpec.conditionSummary` | `任务停滞、问题反复出现，或有明确下一步` |
| **上次实际检查** | `commitment.lastCheckedAt` + `lastCheckOutcome` | `12:05 · 未发现新异常` 或 `11:54 · 发现公众号采集超时` |
| **下次预计检查** | `computeNextCheckAt(commitment, meta, proactivityState)` | `12:35`（严格按有效检查周期精确计算；**免打扰时段不顺延检查**，若处于免打扰内仅注明「免打扰内静默查看」） |
| **未发送提醒原因** | `lastSilentReason`（当上次检查未推送消息时显式展示；默认展示自然口语，技术细项收进「技术详情」） | `未发现新异常` / `免打扰时段内，仅静默记录` / `同类提醒冷却中` / `已达今日提醒上限（5/5）` / `本次变化较轻，按「安静」设置暂不打扰` |
| **技术详情（默认折叠）** | 可选折叠区 `<details>` | 展开才展示本次检查耗时、是否调用模型、消耗 Token 与命中的具体门控码 |
| **单独提醒规则** | `commitment.triggerSpec.reminderPolicy`（可选覆盖全局） | 可展开单独设置该项的检查频率（如每 15 分钟）与联系级别（如高优直达 / 遵循全局） |
| **操作** | 仅在展开区底部出现 | `暂停 / 恢复` · `立即检查` · `结束跟进` |

此外，在「动态」顶部（或长期跟进区下方）若开启了全局后台留意但暂无定向委托，也展示一行极轻的「后台检查状态」摘要（上次检查时间、下次预计时间、结果与未发提醒原因），彻底消除黑盒感。

### 4.3 持久化活动时间线（`timeline_events`）
在 `dafeiyu_m3_v1` 新增轻量表 `timeline_events`（保留最近 200 条或 30 天，超限自动 FIFO 裁剪）：

```ts
export const timelineEventKindSchema = z.enum([
  'commitment_created',     // 开始留意某项工作
  'commitment_paused',      // 暂停跟进
  'commitment_resumed',     // 恢复跟进
  'commitment_ended',       // 结束跟进
  'check_completed_quiet',  // 检查完成但未发提醒（带 silentReason，供可观测）
  'proactive_finding',      // 发现异常并主动提醒
  'proactive_deferred',     // 发现异常但因免打扰/达上限暂缓发送
  'task_dispatched',        // 派发后台排查/任务
  'task_finished',          // 后台任务完成/失败
  'catchup_completed',      // 休眠/重启后完成补查
])

export const timelineEventSchema = z.object({
  id: z.string(),
  kind: timelineEventKindSchema,
  title: z.string(),              // 人类可读的一行结论，如「公众号采集再次超时」
  detail: z.string().optional(),  // 展开可见的补充细节
  sourceLabel: z.string(),        // 如「Codex」「来自这段对话」「后台检查」
  commitmentId: z.string().optional(),
  matterId: z.string().optional(),
  silentReason: z.enum([
    'no_new_signals',
    'quiet_hours',
    'cooldown',
    'daily_message_cap',
    'below_contact_threshold',
    'false_alarm_verified',
    'budget_capped',
    'passive_lease',
  ]).optional(),
  notifiedUser: z.boolean(),
  createdAt: z.string(),
})
```

- **时间线智能聚合与去噪**：
  - 按用户本地时区自动分为 `今天`、`昨天`、`更早`。
  - **自动聚合无异常例行检查**：同一天内连续或多次无异常的 `check_completed_quiet`（`silentReason === 'no_new_signals'`）在 `GET /__dafeiyu/companion/activity-view` 聚合为**单条极简折叠汇总**（如「今天已例行查看 6 次，均无异常 · 最近一次 12:15」，点击可按需展开历次时间点），绝不刷屏淹没真正有价值的事件（新异常发现、委托建立/暂停/结束、任务完成、免打扰暂缓记录、重启补查结论）。
  - 主时间线文案不出现「0 Token」「Stage 2」「预筛」等工程词，所有来源标签使用自然表述（如「Codex」「来自这段对话」「例行查看」「手动检查」）。
- **升级兼容回填**：首次加载若 `timeline_events` 为空，自动从现有 `commitments`、`matters` 与 `companion_cards` 确定性回填最近 20 条关键节点，避免老用户升级后时间线空白。

---

## 5. 三级智能记忆治理与 `记忆` 标签设计

### 5.1 记忆展示模型（面向“她对你的了解”）
彻底告别技术分层术语（`user / project / matter / commitment / episodic`），前端统一映射为 **4 个有温度的自然分组**（仍复用底层 `dafeiyu_m3_v1.memories` 存储域，零破坏迁移）：

| 界面分组 | 底层映射 (`layer` + `category`) | 呈现规范 |
| :--- | :--- | :--- |
| **关于你** | `layer: 'user'` 且 `category: 'identity'`（含 `userDisplayName` / 角色 / 称呼） | 简短第一人称认识，如「喜欢被称呼为少爷。」 |
| **你的偏好** | `layer: 'user'` 且 `category !== 'identity'`（习惯、沟通风格、提醒偏好、工具偏好） | 仅收录**用户本人明确表达**或**用户确认**的偏好 |
| **你的项目** | `layer: 'project'` | 清晰项目名 + 一句话现状/别名（不含绝对路径和日志文件名） |
| **最近的经历** | `layer: 'episodic'` | 提炼后的近期关注主题（带 TTL 自动衰减） |

- `layer: 'matter'` 与 `layer: 'commitment'` 的记录不再混入「记忆」页重复展示（它们统一归属「动态」页）。
- 每条记忆默认仅展示极简文本（无外框嵌套卡片），悬停或点击后轻显操作：`查看来源` · `纠正` · `忘记`。
- **「查看来源」折叠区**：按需展开展示来源类型（如「来自这段对话」「来自 Antigravity 会话」）、观察时间与整理方式（默认口语化：`对话记住` / `自动整理` / `深度整理` / `本人确认`），并可在其内二级折叠查看脱敏后的原始引用（`sourceRef`、`rawExcerpt` 与内部提炼标识，绝不裸露在主文案中）。

### 5.2 三级处理管线（Three-Tier Memory Processing）

```text
原始输入（聊天 / 任务完成 / 主动分析 / DSH·Codex·AGY·GitHub 活动）
   │
   ▼
┌──────────────────────────────────────────────────────────┐
│ Tier 1：本地规则清洗与归属分类（全量执行 · 0 Token）        │
│ · 剔除日志文件名 (transcript.jsonl/rollout-*.jsonl) 与路径 │
│ · 角色切分：user_utterance / other_ai_reply / tool_log    │
│ · 敏感密钥脱敏 + 遗忘墓碑拦截 + 用户锁保护                 │
└───────────────┬───────────────────────┬──────────────────┘
                │                       │
      正常聊天/任务/主动思考       高价值复杂记录 / 用户点「整理历史记忆」
                │                       │ (仅在用户显式开启 Tier 3 且未超预算时)
                ▼                       ▼
┌────────────────────────────┐ ┌──────────────────────────────────────┐
│ Tier 2：现有轮次顺带提炼     │ │ Tier 3：独立模型提炼（默认关闭）       │
│ · 0 额外模型轮次            │ │ · SHA-256 内容哈希去重（同内容不重跑） │
│ · 工具参数强制标注归属/矛盾  │ │ · 独立每日 Token 预算上限             │
│ · 直接输出自然人话摘要       │ │ · 失败/离线/超预算自动回退 Tier 1      │
└───────────────┬────────────┘ └───────────────┬──────────────────────┘
                └──────────────┬───────────────┘
                               ▼
          统一写入守卫（去重合并 · 矛盾 supersede · 用户锁 · 墓碑拦截）
```

#### Tier 1：本地规则清洗与语义归属分类（0 额外 Token，所有原始记录必经）
1. **源头修复（根治 `transcript.jsonl` 泄漏）**：
   - 在 [agy.ts](file:///D:/projects/dshplugin/src/host/sources/agy.ts)、[codex.ts](file:///D:/projects/dshplugin/src/host/sources/codex.ts) 与 `dsh.ts` 产出的 `ActivityItem` 中保留结构化元数据字段（`speakerSegments?: Array<{ speaker: 'user' | 'assistant' | 'tool'; text: string }>`、`workspacePath?: string`），明确区分**工作区目录**与**日志文件路径（`transcriptPath`）**——绝不把 `.system_generated/logs/transcript.jsonl`、`rollout-*.jsonl` 或 `session.v4.jsonl.zstd` 填入项目名或 `rootPaths`！
   - 在 `extractProjectFromActivity` 中增加**非项目路径黑名单**：匹配 `transcript\.jsonl$`、`rollout-.*\.jsonl$`、`\.system_generated`、`\.codex[\\/]sessions`、`\.gemini[\\/]antigravity[\\/]brain`、临时目录或带文件扩展名的日志文件路径时，禁止取 `basename` 作为项目名；优先按以下顺序解析真实项目名：
     1. 匹配用户已配置 `allowlistRoots` 中的目录名；
     2. 显式 `cwd` / `workspacePath` 的目录名（剔除无意义通用名如 `src` / `logs` / `tmp`）；
     3. 已有 `project` 记忆的 `aliases` 命中匹配；
     4. 若均无法确定真实项目，仅归为 `episodic` 线索或丢弃，**绝不伪造文件名项目**。
2. **说话人归属隔离（Speaker Attribution Guard）**：
   - 规则切分每条跨工具记录中的三类片段：
     - `user_utterance`（如 `User: ...`、用户显式提问与指令）
     - `other_ai_reply`（如 `Assistant: ...`、`PLANNER_RESPONSE`、Codex/AGY 代理输出）
     - `tool_log`（如命令输出、报错堆栈、JSON 结构、工具调用结果）
   - **硬规则**：
     - **Tier 1（0-Token 本地规则）绝不从外部 Codex / AGY / DSH 转写记录自动创建 `user` 层（「关于你 / 你的偏好」）记忆！** 跨工具活动经 Tier 1 仅产出脱敏清洗后的 `project` 与 `episodic` 记忆；`user` 层记忆严格只来源于 **Tier 2（主对话中用户本人对大肥鱼的明确表达）**、**记忆页手工编辑**，或 **用户显式开启的 Tier 3 且限定基于 `user_utterance` 片段提炼**。
     - **触发时机**：每当已授权外部来源经 `collectConsentedSources()` 采集到新活动（含心跳、委托检查、补查）或调用 `dafeiyu_scan_sources` 时，自动执行增量 Tier 1 清洗（0 Token，按游标不重复处理）；若用户显式开启 Tier 3，仅将高价值复杂条目（多轮讨论且 Tier 1 置信度 `< 0.7`）推入有界待提炼队列，每个心跳批最多合并处理 8 条。
     - `summary` 字段生成时，优先提取用户意图短句（去除 `User:` / `Assistant:` 前缀、Markdown 围栏、绝对盘符路径 `C:\...` / `/Users/...`、UUID 与长日志），将原始完整片段与路径统一存入 `content` 和 `provenance[].sourceRef`（供「查看来源」查看）。
     - 若整条跨工具活动仅包含工具日志或 AI 内部推理、无可读用户主题，则仅保留于 `activity_pool` 供主动排查检索，**不污染长期记忆表**。

#### Tier 2：现有模型轮次顺带提炼（0 额外轮次）
- 正常聊天、任务完成总结、主动思考轮次中，扩展现有 `dafeiyu_memory_write` 工具入参：
  - `category?: 'identity' | 'preference' | 'project' | 'experience'`
  - `speakerAttribution: 'user_explicit' | 'observed_work' | 'assistant_inference'`（默认拒绝将 `assistant_inference` 写入 `user` 层，防误归因）
  - `contradictsMemoryId?: string`（明确标记替代旧矛盾记忆，走 `superseded` 版本链）
  - `sourceExcerpt?: string`（可选原始依据，存入 `content` 供「查看来源」，与自然语言 `summary` 分离）
- 在系统 Prompt 中明确规定：写入记忆时必须用一句简洁自然的中文/英文概括核心事实，不包含路径、文件名、JSON 或「用户说：」前缀。

#### Tier 3：独立模型提炼（默认关闭 + 独立预算 + 内容哈希幂等）
- **开启条件**：`CompanionMeta.memoryDistill.enabled === true`（**默认 `false`**），且用户在「自定义 → 智能记忆提炼」中可见并调整独立每日预算（默认 `100_000` Token/天，计入全局 `autonomousDailyTokenCap = 2_000_000` 内，但独立于 `proactiveDailyTokenCap = 300_000` 互不挤占）。
- **两大使用场景**：
  1. **高价值复杂记录自动提炼**（开启后）：当跨工具活动或长会话交接满足高价值判定（跨多轮讨论、含多个项目决策或长度超过阈值且 Tier 1 规则摘要置信度 `< 0.7`）时，批量合并（最多每批 8 条，单次输入上限 `4,000` Token、输出上限 `600` Token）调用一次受控结构化提炼，产出干净的 `category / title / summary / contradictsId`。
  2. **用户手动「整理历史记忆」**（两步无隐形扣费流：即使自动提炼关闭也可手动执行）：
     - **Step 1 预览（`mode: 'preview'`，严格 0 Token）**：计算并返回「本地规则可免费清理 N 条（0 Token）」「SHA-256 哈希命中跳过 K 条」「受用户锁/墓碑保护跳过 P 条」、Tier 1 规则前后 diff 样本，以及若勾选大模型深度润色（`useModel: true`）的**预计最高 Token 消耗上限**；预览阶段绝不调用 LLM。
     - **Step 2 应用与可撤销（`mode: 'apply'`）**：仅在用户明确确认后执行（规则清理或规则 + Tier 3 批润色），保存应用前快照并生成 `batchId`，支持一键 `POST /memories/distill/:batchId/undo` 整批回滚。
- **内容哈希防重复提炼（Idempotency）**：
  - 对每条待提炼内容的规范化文本计算 `SHA-256` 存入 `MemoryRecord.distilledContentHash`（以及 `distill_hashes` 集合）；只要内容哈希未变化，**永不重复提交给 Tier 3 模型**。
- **优雅降级**：关闭、无凭据、离线或达到今日独立提炼上限时，直接跳过 Tier 3 并无缝沿用 Tier 1 规则清洗结果，绝不阻塞任何流程。

### 5.3 语义质量核心不变量（5 条铁律）
1. **用户手工修改最高优先级（User-Edit Lock 与宿主侧意图校验）**：
   - 将来源身份彻底分开：对话中 `dafeiyu_memory_write` 统一写入 `sourceKind: 'companion_chat'`（不再伪装成 `user_edit`）；仅用户在「记忆」页手工「纠正」保存的记录标记 `sourceKind: 'user_edit', userLocked: true, userConfirmed: true`。
   - 后续任何自动流程（Tier 1 扫描、Tier 3 批量提炼、以及后台/非用户显式要求的 Tier 2 写入）命中同一 `canonicalKey` 或高相似条目时，**硬拦截禁止覆盖 `title / summary / category`**，仅可追加 `provenance` 观测时间戳。
   - **自然语言显式修改已锁定记忆（防模型伪造确认）**：
     - 允许用户在主对话中用自然语言明确要求修改某条已锁定记忆（如「以后改叫我小鲸，别叫少爷了」），更新时必须走 `superseded` 版本链并在新记录上**继承保留 `userLocked: true`**。
     - **宿主侧强制校验（禁止仅凭模型生成的布尔确认参数覆盖）**：工具层（[companion-tools.ts](file:///D:/projects/dshplugin/src/host/companion-tools.ts)）与 [memory-engine.ts](file:///D:/projects/dshplugin/src/host/memory-engine.ts) 必须直接比对本轮**宿主持有的真实用户原文（`latestUserUtterance`）**：
       1. 必须是实时用户轮（`turnOrigin === 'user'`）；
       2. 用户原文必须同时包含**明确修改/更正意图**（如「改叫 / 改成 / 换成 / 更正 / 别再…改为…」等显式指令模式）及与目标锁定记忆高度匹配的实体或类别；
       3. 目标命中必须**唯一且无歧义**（若命中多条锁定记忆，或仅隐含提及而无明确修改指令，宿主必须拒绝覆盖并返回 `{ action: 'needs_clarification', lockedCandidates: [...] }`，引导大肥鱼用自然语言追问用户确认后再执行）。
2. **遗忘墓碑永久防复活（Anti-Resurrection Tombstone）**：
   - 用户点击「忘记」后，记录转为 `status: 'forgotten', tombstone: true`，同时持久化其 `canonicalKey`、`normalizedTitle` 及 `sourceContentHashes[]`。
   - 后续任何跨工具扫描、历史批治理或模型提炼命中任一墓碑指纹时，**直接静默拒绝（`rejected_tombstone`）**。
   - 仅在实时用户对话轮（`turnOrigin === 'user'`）中，`dafeiyu_memory_write` 显式传入 `allowOverrideTombstone: true` **且宿主校验本轮用户原文确实提及该主题/关键词**（防模型幻觉误复活）时，才允许重新记住。
3. **自动合并重复记忆**：
   - 维持精确 `canonicalKey` 命中 + 跨条目 Jaccard（`>= 0.72`）与同 `projectId` / `aliases` 合并，保留最高置信度摘要并合并 `provenance` 数组。
4. **过期衰减与矛盾裁决**：
   - `episodic` 层按重要度自动 TTL 归档（low 14 天 / normal 45 天 / high 90 天）；
   - 新记忆与现有同 `category/projectId` 记忆语义冲突时（如称呼从「大老板」改为「少爷」、偏好从「每天汇总」改为「有异常再提醒」），旧记录自动转为 `status: 'superseded'` 并由新记录 `supersedesId` 指向它，不留两条互相打架的活跃记忆。
5. **历史脏数据治理（Backward Remediation）**：
   - 升级首次启动时执行**幂等、非破坏的 Tier 1 历史治理任务**（`remediateLegacyDirtyMemories`，标记版本 `memoryGovernanceVersion: 2`）：
     - 将 `title` 或 `projectId` 命中日志文件名（`transcript.jsonl`、`rollout-*.jsonl` 等）或裸路径的旧记录：若其 `content` 中可识别真实项目/用户主题，则原地清洗并剥离原始文本到 `content`，标记 `distillTier: 'rule_v1'`；若纯属无意义日志碎片或他方 AI 误入 `user` 层的脏条目，则安全归档为 `status: 'archived'`（绝不硬删，且永不触碰 `userLocked: true` 与 `tombstone: true` 记录）。
     - 在「记忆」页提供一次性轻量提示条（可关闭）：「已帮你清理了 N 条早期原始日志记录 · 如需更自然整理可点此深度润色」。

---

## 6. 检查频率与主动联系程度解耦 + `自定义` 全链路生效

### 6.1 解耦模型：两套独立控制面

| 配置项 | 可选值与默认值 | 实际控制的后端模块 | 行为语义 |
| :--- | :--- | :--- | :--- |
| **后台检查频率** (`checkIntervalMinutes`) | `15` / `30`（默认）/ `60` / 自定义（`5–1440` 分钟） | `CompanionHeartbeatScheduler`（心跳调度器） | 严格决定 Stage 1 观察与 Stage 2 零 Token 预筛的**实际检查间隔**；每次检查无论是否发消息都更新 `lastCheckedAt / nextCheckAt / lastCheckOutcome / lastSilentReason` |
| **主动联系程度** (`proactiveContactLevel`) | `quiet`（安静） / `balanced`（适中，默认） / `active`（积极） | `ProactivityEngine` Stage 2 六门控 + Stage 3 思考 Prompt 阈值 | 决定**多重要才开口发消息**（见下表 6.2） |
| **每日主动消息上限** (`dailyProactiveMessageCap`) | 默认随档位建议（安静 `2` / 适中 `5` / 积极 `12`），用户可独立自定义 `1–30` | `ProactivityEngine` 新增硬门控 `Gate 7: daily_message_cap` | 按用户本地时区日期统计当日已发**非用户主动提问触发**的主动消息条数；达上限后检查继续跑、发现继续记入「动态」时间线并注明「已达今日提醒上限」，不再发消息打扰（用户主动派发任务的完成结果与 L2/L3 审批不受此上限阻断） |
| **免打扰时段** (`quietHours`) | 默认 `23:00–08:00`，支持自定义起止时间与开关 | `isInQuietHours` + 延后通知队列 + 晨间合并汇总 | **仅限制主动发消息通知，绝不暂停或顺延低成本检查**；免打扰期间继续按 `checkIntervalMinutes` 准点运行 0-Token 观察与检查，记录结果并标明 `quiet_hours`，发现的异常暂存并在免打扰结束后合并汇总提醒 |
| **重要事项单独提醒规则** (`CommitmentTriggerSpec.reminderPolicy`) | 每条跟进可单独配置：`checkIntervalMinutes`（覆盖全局）、`contactLevelOverride`（`inherit` / `priority`）、`bypassQuietHours`（默认 `false`） | `ProactivityEngine` 按项独立调度与门控判定 | 例如全局设「每小时检查 + 安静」，但把「生产入库异常」单独设为「每 15 分钟检查 + 优先提醒」 |

### 6.2 信号分级重定义与三档「主动联系程度」精准门控矩阵

针对现有 `proactivity.ts` 中 `fastPath` 全为 `high`、非 `fastPath` 全为 `normal`、无 `low` 的问题，统一明确三档信号紧急度与门控契约：

- **`urgency: 'low'`**：常规无报错跨工具变动（普通 `global_source` 进展、无报错 `file_burst`）。
- **`urgency: 'normal'`**：无关键词的定向承诺信号（如「工作进展」`commitment_source`）、带停滞/失败线索的 `global_source`、报错后的 `agent_idle`。
- **`urgency: 'high'`**：明确 `commitment_due`、`commitment_file_tail` 报错命中、关键词命中的 `commitment_source`，以及 `task_event(failed | needs_input)`。

| 门控参数 | `quiet`（安静） | `balanced`（适中 · 默认） | `active`（积极） |
| :--- | :--- | :--- | :--- |
| Stage 2 零 Token 放行条件 | 放行 `high` 及定向承诺中有报错/停滞线索（或设 `priority` 覆盖）的信号；常规 `low` 直接 0 Token 静默 | 放行 `normal` 及以上信号；常规 `low` 0 Token 静默 | 放行 `low` 及以上全部有效信号 |
| Stage 3 思考最终发消息门槛 | 仅模型判定 `urgency === 'high'`（明确报错 / 阻塞 / 到期）才发消息，其余记录静默原因 | `normal` 及以上发消息 | `low` 及以上可轻声同步 |
| 通知后同事项冷却时间（`matterCooldowns`） | `6 小时`（每次主动提醒后写入，与 20m 全局冷却及用户忽略退避叠加生效） | `2 小时` | `45 分钟` |
| `dailyProactiveMessageCap` 适用范围 | 约束所有**非用户当轮触发的主动提醒**（含 `global_source / commitment_source / commitment_file_tail / commitment_due` 及晨间延后汇总）；**不阻断**用户主动派发任务的完成/失败回报、`L2/L3` 审批，以及冷重启/休眠补查单条合并摘要；单事项 `priority` 仅在 `urgency === 'high'` 时可突破上限 | 同左 | 同左 |
| 连续 `silent` 退避行为 | 不修改用户手设的检查频率，仅在无异常时跳过 LLM（始终保持 0 Token 准点检查） | 同左 | 同左 |
| 思考 Prompt 语气指令 | 「除非确有重要异常、阻塞或到期承诺，否则保持静默」 | 「有明确进展、反复问题或值得推进的下一步时简短提醒」 | 「遇到有价值的进展线索、待收尾事项或可优化点可主动轻声同步」 |

> **关键设计修正**：旧版 M3 在连续 5 次 `silent` 后会把 `currentHeartbeatMinutes` 自动翻倍（最长拉到 6 小时），这会直接违背用户显式选择的「每 15 分钟 / 30 分钟检查」！新版将二者解耦：**Stage 1/2 检查严格按用户设定的 `checkIntervalMinutes` 准点执行（0 Token）**，而连续 `silent` 退避仅作用于 **Stage 3 LLM 主动思考的调用冷却**（不改变检查节奏，也不改变 UI 显示的下次检查时间）。

### 6.3 性格与回复风格 + 全部自定义项的真实接线
在 `CompanionMeta`（[m3-schemas.ts](file:///D:/projects/dshplugin/src/shared/m3-schemas.ts)）新增向后兼容字段（全部带安全默认值）：

```ts
export const replyStylePresetSchema = z.enum([
  'warm_concise',     // 温暖简练（默认）
  'direct_calm',      // 冷静直接
  'lively_companion', // 活泼陪伴
])

export const proactiveContactLevelSchema = z.enum(['quiet', 'balanced', 'active'])

// 新增至 companionMetaSchema：
replyStyle: z.object({
  preset: replyStylePresetSchema.default('warm_concise'),
  customNote: z.string().max(240).optional(), // 如「少用客套话，先给结论」
}).default({ preset: 'warm_concise' }),
checkIntervalMinutes: z.number().int().min(5).max(1440).default(60),
proactiveContactLevel: proactiveContactLevelSchema.default('balanced'),
dailyProactiveMessageCap: z.number().int().min(1).max(30).default(5),
quietHoursEnabled: z.boolean().default(true),
quietHours: z.object({
  start: z.string().default('23:00'),
  end: z.string().default('08:00'),
}).default({ start: '23:00', end: '08:00' }),
memoryDistill: z.object({
  enabled: z.boolean().default(false),                // Tier 3 默认关闭
  dailyTokenCap: z.number().int().min(10_000).max(500_000).default(100_000),
}).default({ enabled: false, dailyTokenCap: 100_000 }),
uiPrefs: z.object({
  panelOpen: z.boolean().default(true),
  panelWidthPx: z.number().int().min(280).max(480).default(340),
  showTechDetails: z.boolean().default(false),
}).default({ panelOpen: true, panelWidthPx: 340, showTechDetails: false }),
memoryGovernanceVersion: z.number().int().nonnegative().default(1),
```

**端到端生效路径与重启持久化**：
1. **称呼（`userDisplayName`） & 性格回复风格（`replyStyle`）**：更新 `CompanionMeta` -> 立即变更 `computeMetaSignature()` -> `MemoryEngine.getCachedPromptSnapshot()` 与 `buildCompanionSystemPrompt()` 即刻生效（下一轮对话立即按新称呼与语气回复）。
2. **后台检查频率（`checkIntervalMinutes`）**：更新 `CompanionMeta` -> 触发 `companionHeartbeat.reschedule(checkIntervalMinutes)` 立即重排定时器，同时更新 `ProactivityState.nextCheckAt` 并推送给「动态」页。
3. **主动联系程度 / 每日消息上限 / 免打扰时段**：更新 `CompanionMeta`（免打扰同步写入 `settings.quietHours` 保持全局一致）-> 下一次检查与门控判定立即读取最新配置。
4. **数据来源授权 & 外部知识库**：复用现有 `sourceConsent` 与 `kbConfig` 即时保存逻辑；取消某个来源授权时立即停止索引与检索。
5. **即时保存交互**：开关、胶囊选择器、步进器在操作后立即 `PATCH /__dafeiyu/companion/preferences`（乐观更新 + 失败自动回滚并 Toast 提示）；文本输入框（称呼、自定义风格说明、外部知识库路径）采用失焦或 `500ms` 防抖自动保存并展示轻巧「已保存」微标，彻底消除成排的「保存设置」按钮。
6. **重启持久化验证**：冷重启 DeepSeek Harness 后，`GET /__dafeiyu/companion/state` 从 `dafeiyu_m3_v1.companion_meta` 与 `proactivity_state` 完整恢复所有偏好、上次/下次检查时间、当日已发消息计数、面板宽度与展开态。

---

## 7. 记忆与委托治理前后的真实脱敏数据示例

以下 5 组示例基于当前仓库真实 `ActivityItem`、[agy.ts](file:///D:/projects/dshplugin/src/host/sources/agy.ts)、[memory-engine.ts](file:///D:/projects/dshplugin/src/host/memory-engine.ts) 与 [companion-drawers.ts](file:///D:/projects/dshplugin/src/client/companion-drawers.ts) 数据结构构造（已完全脱敏，不含任何个人隐私或真实业务密钥）。

### 示例 1：`transcript.jsonl` + 绝对路径 + 原始 Assistant 回复污染（Tier 1 零 Token 治理）

**治理前（当前代码真实写入结果）**：
```json
{
  "id": "mem_old_001",
  "layer": "project",
  "canonicalKey": "project:transcript-jsonl",
  "projectId": "transcript-jsonl",
  "title": "transcript.jsonl",
  "summary": "Assistant: I have inspected C:\\Users\\demo\\.gemini\\antigravity\\brain\\9f12a8\\logs\\transcript.jsonl and updated tsconfig.json with 0 errors. Next I recommend switching to pnpm.",
  "rootPaths": ["C:/Users/demo/.gemini/antigravity/brain/9f12a8/.system_generated/logs/transcript.jsonl"],
  "provenance": [{ "sourceKind": "agy_session", "sourceRef": "agy:9f12a8" }]
}
```
> 界面展示灾难：项目名显示为 **`transcript.jsonl`**，正文是一整段英文 `Assistant: I have inspected C:\Users\...` 原始回复。

**治理后（Tier 1 规则清洗 + 结构拆分；可选 Tier 3 润色）**：
```json
{
  "id": "mem_new_001",
  "layer": "episodic",
  "category": "experience",
  "canonicalKey": "episodic:agy-9f12a8",
  "projectId": "bluewake",
  "title": "Harness 插件配置与构建排查",
  "summary": "最近在研究 Harness 插件的 TypeScript 配置与构建流程。",
  "content": "[脱敏原始摘录] User: 帮我看看 dshplugin 的构建配置为什么报类型错 | Workspace: bluewake",
  "distillTier": "rule_v1",
  "speakerAttribution": "observed_work",
  "provenance": [{ "sourceKind": "agy_session", "sourceRef": "agy:9f12a8", "observedAt": "2026-12-25T02:18:00Z", "confidence": 0.78, "userConfirmed": false }]
}
```
> 界面展示（`记忆 → 最近的经历`）：
> **最近在研究 Harness 插件的 TypeScript 配置与构建流程。**
> 点击「查看来源」才展开：`来自 Antigravity 会话 · 10:18 · 自动整理` + 脱敏摘录（二级折叠内含内部标识）。

---

### 示例 2：区分「其他 AI 的判断」与「用户本人偏好」（防误归因）

**原始输入（来自 Codex 会话摘录）**：
- `User:` 帮我把公众号采集任务的超时时间先调到 30 秒试试。
- `Assistant (Codex):` 我建议你长期都使用严格静音模式，而且最好改用 Python 重写整个采集器。

**治理前风险**：把 `Assistant` 说的「最好改用 Python」「长期严格静音」误写为 `user` 层偏好。

**治理后（Speaker Attribution Guard 严格隔离）**：
- **拒绝**将 Codex 的建议写入 `user` 层（`speakerAttribution: 'assistant_inference'` 被写入守卫拦截）。
- 仅基于用户本人的操作上下文在 `project` 层记录：`公众号采集 — 近期在排查采集超时问题（尝试调整超时阈值）。`

---

### 示例 3：用户明确修改优先级 + 矛盾记忆自动 `superseded`

- **已有记忆**：`mem_pref_01`（`user / preference`）：`每天晚上 10 点给我发一份完整日报。`
- **用户对话新表达**：`以后不用每天发长日报了，有卡住或报错再提醒我就行。`
- **处理结果**：
  - `mem_pref_01` 转为 `status: 'superseded'`（界面隐藏，保留审计链）；
  - 新建 `mem_pref_02`（`supersedesId: 'mem_pref_01'`）：`有重要进展或异常时再提醒，不喜欢频繁打扰。`
- **若用户在「记忆」页手动点「纠正」改为** `只在高优故障时提醒我`：
  - `mem_pref_02` 标记 `userLocked: true, sourceKind: 'user_edit', userConfirmed: true`。
  - 后续任何自动扫描/提炼尝试写入同一偏好 key 时直接跳过覆盖（返回 `skipped_user_locked`）。

---

### 示例 4：用户遗忘后的墓碑防复活（Tombstone Protection）

- 用户在「记忆」页对「旧测试项目 `temp-demo`」点击**忘记**。
- 系统将其标记为 `status: 'forgotten', tombstone: true`，并在墓碑索引登记 `canonicalKey: 'project:temp-demo'`、`normalizedTitle: 'temp-demo'` 及 `sourceContentHashes`。
- 1 小时后后台定时扫描再次在本地目录/历史记录里读到 `temp-demo` -> 写入守卫命中墓碑指纹 -> 返回 `rejected_tombstone`，**绝不再次出现在记忆页或 Prompt 中**。

---

### 示例 5：委托重复卡片合并 + 未发提醒可观测（`动态` 页）

**治理前**：
- 「答应你盯着的事」卡片：`持续关注 Codex、Antigravity 和 Harness 的工作进展`（状态：盯着中）
- 「正在推进」卡片：`三个工具的工作进展跟进`（状态：推进中）
- 两张卡片说的是**同一件事**，且都看不到上次何时检查过。

**治理后（统一为 1 条可展开项）**：
```json
{
  "id": "cmt_progress_01",
  "linkedMatterId": "mtr_progress_01",
  "title": "工作进展",
  "status": "active",
  "checkIntervalMinutes": 60,
  "scopeLabel": "Codex、Antigravity、Harness",
  "conditionSummary": "任务停滞、问题反复出现，或有明确下一步",
  "lastCheckedAt": "2026-12-25T11:54:00+08:00",
  "nextCheckAt": "2026-12-25T12:54:00+08:00",
  "lastCheckOutcome": "发现 1 条可跟进异常（公众号采集超时）",
  "lastSilentReason": null,
  "notifiedToday": 1,
  "dailyMessageCap": 5
}
```
若下一小时 `12:54` 检查未发现新异常，同一条目展开后自动更新为：
- 上次实际检查：`12:54 · 已检查 3 个来源`
- 下次预计检查：`13:54`
- 未发送提醒原因：`未发现新异常`（展开底部「查看技术详情」可见 `0 Token · 本地预筛`）

---

## 8. Token 消耗策略与定量预算说明

### 8.1 全链路分层 Token 策略（预算层级隔离与 `dafeiyu_v1` 只读协同）

> **存储隔离不变量**：M3 主动思考用量（`proactivity_state.proactiveTokensByDate`）与 Tier 3 独立记忆提炼用量（`proactivity_state.memoryDistillTokensByDate`）继续**只写入 `dafeiyu_m3_v1`，绝不修改 `dafeiyu_v1.daily_budgets`**；全局安全兜底 `autonomousDailyTokenCap = 2,000,000` 通过**只读加总**（`dafeiyu_v1.daily_budgets[date].autonomousTokens + proactiveTokens + memoryDistillTokens`）强制校验，完整保持 M3/M2 存储域隔离。

```text
全局自主总上限 autonomousDailyTokenCap = 2,000,000 tokens / 天（只读汇总兜底）
 ├── 主动思考专享上限 proactiveDailyTokenCap = 300,000 tokens / 天
 │    ├── Stage 1 观察（数据源增量读 + 日志尾读 ≤ 64 KiB）      → 0 tokens
 │    ├── Stage 2 七道本地门控（静默/冷却/去重/消息上限/档位）   → 0 tokens
 │    ├── Stage 3 有界主动思考（仅信号过门控时触发）             → ≤ 8,000 in / 800 out
 │    └── Stage 4 L0 只读核实（命令/日志读取）                   → 0 tokens（纯子进程）
 │
 └── 独立记忆提炼专享上限 memoryDistill.dailyTokenCap = 100,000 tokens / 天（默认关闭！）
      ├── Tier 1 本地规则清洗与归属分类（全量）                  → 0 tokens
      ├── Tier 2 现有聊天/任务/主动轮次顺带写入                  → 0 额外轮次
      └── Tier 3 独立批提炼（开启后 / 手动整理历史记忆）         → ≤ 4,000 in / 600 out / 批
                                                                  且 SHA-256 同内容不重复跑
```

### 8.2 预算熔断与降级规则
1. **80% 软阈**：
   - `proactiveDailyTokenCap` 达到 80%（`240,000`）时，仅允许 `urgency === 'high'` 信号进入 Stage 3 思考；
   - `memoryDistill.dailyTokenCap` 达到 80%（`80,000`）时，暂停自动 Tier 3 提炼，仅保留手动触发。
2. **100% 硬熔断**：
   - 主动思考暂停至次日 00:00（本地时区），但 **Stage 1/2 零 Token 检查仍可运行并记录明确日志告警**，在「动态」展示 `未发送提醒原因：已达今日预算上限`。
   - Tier 3 暂停并自动降级为 Tier 1 规则清洗，零数据丢失。
3. **检查频率与 Token 成本的真实关系（为什么高频检查依然省钱）**：
   - 检查频率从 `1 小时` 调高到 `15 分钟`（每天 96 次检查），若其中 90 次无新信号或未过门控，这 90 次检查**消耗 0 Token**！
   - 真正消耗 Token 的次数取决于「有效异动次数 × 联系档位门控 × 每日消息上限」。

### 8.3 典型日均 Token 估算表（假设每次有效 Stage 3 思考平均消耗 ~3,500 tokens）

| 组合配置（检查频率 × 主动联系程度） | 每日 24h 本地检查次数* | 典型触发思考次数/天 | 主动思考日耗估算 | Tier 3 独立提炼日耗（默认关 / 开启后） | 总日耗占 `proactiveCap` 比例 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `1 小时` × `安静`（上限 2 条） | 24 次 | 0–2 次 | `0 – 7,000` | `0` / `~4,000` | `< 2.5%` |
| `30 分钟` × `适中`（上限 5 条 · 推荐） | 48 次 | 2–5 次 | `7,000 – 17,500` | `0` / `~8,000` | `2% – 6%` |
| `15 分钟` × `适中`（上限 5 条） | 96 次 | 3–6 次 | `10,500 – 21,000` | `0` / `~10,000` | `3.5% – 7%` |
| `15 分钟` × `积极`（上限 12 条） | 96 次 | 6–12 次 | `21,000 – 42,000` | `0` / `~18,000` | `7% – 14%` |
| 极端高噪音场景（硬上限封顶） | 任意 | 受冷却 + 上限封顶 | `<= 300,000`（硬封顶） | `0` / `<= 100,000`（硬封顶） | `<= 100%` |

*\*注：按 Harness 全天开启估算；夜间免打扰时段（默认 `23:00–08:00`）低成本本地检查照常按周期运行（0 Token），但不主动推送夜间通知（仅在免打扰结束时最多合并一次晨间汇总）。若应用退出或电脑休眠，检查与消耗均随之暂停。*

---

## 9. HTTP 接口与存储变更清单（向后兼容）

所有 `/__dafeiyu/*` 路由继续强制鉴权、同源检查与 `x-dafeiyu-csrf: 1` 请求头。

| 接口 | 方法 | 用途 |
| :--- | :---: | :--- |
| `/__dafeiyu/companion/state` | `GET` | 扩展返回 `replyStyle`、`checkIntervalMinutes`、`proactiveContactLevel`、`dailyProactiveMessageCap`、`quietHours`、`quietHoursEnabled`、`memoryDistill`、`uiPrefs`、`checkTelemetry`（上次/下次检查、结果、未发提醒原因、今日已发条数）与今日预算状态 |
| `/__dafeiyu/companion/preferences` | `PATCH` | 统一的「自定义」即时保存接口（支持局部字段 patch，原子更新 `CompanionMeta` + 同步 `quietHours` + 重排心跳定时器 + 刷新 Prompt 缓存） |
| `/__dafeiyu/companion/activity-view` | `GET` | 返回去重合并后的 `followUps[]`（含关联 `Matter`、检查可观测字段与单事项提醒规则）及分组 `timeline[]` |
| `/__dafeiyu/companion/check-now` | `POST` | 支持 `{ commitmentId?: string }`；未传 `commitmentId` 时覆盖**全部适用的活跃委托**及已授权全局源；绕过检查冷却与免打扰的执行限制，允许按需调用 Stage 3 模型评估，严格受授权范围与 Token 硬预算约束；结果直接返回给前端反馈给用户并记入信号去重哈希（避免下一次定时心跳重复发主动通知），且提供宿主单飞锁与短防抖（默认 `5s`）防止连续点击重复触发模型调用 |
| `/__dafeiyu/companion/commitments/:id` | `PATCH` | 扩展支持更新单事项 `reminderPolicy`（自定义检查周期/联系覆盖/免打扰覆盖）及联动结束关联 `Matter` |
| `/__dafeiyu/companion/memories` | `GET` | 扩展返回 `category`、`distillTier`、`userLocked`、`sourceExcerpt`（供「查看来源」）及历史治理摘要 |
| `/__dafeiyu/companion/memories/distill` | `POST` | 支持 `{ mode: 'preview' \| 'apply', scope: 'dirty_only' \| 'all_active', useModel: boolean }`，返回预计/实际 Token、跳过（哈希命中/用户锁/墓碑）数、变更前后 diff 与 `batchId`（支持撤销） |
| `/__dafeiyu/companion/memories/distill/:batchId/undo` | `POST` | 一键撤销某次批量记忆整理 |

**存储兼容性**：
- 新增表 `timeline_events` 加入 `m3DomainSchemas`（`dafeiyu_m3_v1`）；所有已有表的字段扩展均带 Zod `.default(...)` 或 `.optional()`，老数据零报错直接读取。
- `dafeiyu_v1` 历史数据与 M2 兼容模式开关完全不受影响。

---

## 10. 验收标准与测试计划（后续实施阶段基准）

1. **布局与滚动**：
   - 桌面宽屏（`1440px` / `1280px` / `1024px`）展开/收起/拖拽右栏（`280px–480px`）时，中栏对话区无遮罩、无横向溢出、外层 `[data-conversation-scroll]` 正常上下滚动，宽度与开关状态重启保留。
   - 窄窗（`<= 820px`）自动切换侧滑抽屉，无挤压裁切。
2. **原生能力与安全降级**：
   - 短回复呈现轻气泡，代码块/表格/多级列表保持舒展排版；
   - 默认折叠已完成执行条与底部 Token 条，但**执行中 / 报错 / 等待审批 / L2·L3 确认卡**在所有测试中均清晰可见；
   - 移除模拟 DOM `data-*` 属性后界面无报错且自然回退。
3. **动态去重与可观测**：
   - 创建带关联 `Matter` 的 `Commitment` 后，「动态」仅显示 1 条合并项；
   - 执行静默检查（无异常 / 免打扰 / 冷却 / 达每日消息上限）后，「动态」准确显示上次检查时间、下次预计时间与对应未发送原因。
4. **三级记忆治理**：
   - 灌入含 `transcript.jsonl`、Windows 绝对路径、`Assistant:` 建议的原始活动后，Tier 1 清洗零 Token 消除脏标题且不把其他 AI 建议写入 `user` 层；
   - 用户编辑后的记忆锁定不可被自动覆盖；用户遗忘后的记忆重新扫描绝不复活；
   - Tier 3 默认关闭；开启后相同内容二次触发哈希命中消耗 0 Token，超预算自动降级 Tier 1。
5. **自定义全链路生效与重启持久化**：
   - 修改称呼、风格、检查频率（15m）、主动程度（安静）、每日消息上限（2）、免打扰时段 -> 立即验证 Prompt 文本变化、调度器间隔变化、第 3 条主动消息被上限拦截且记录静默原因 -> 模拟冷重启验证全部配置与计数完整保留。
6. **边界红线**：
   - 全代码库零第三方桌宠相关引用、样式覆盖或事件钩子；右侧面板头像仅使用原始 `logo-whale.png`。
