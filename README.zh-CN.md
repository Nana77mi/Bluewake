<p align="right">
  <sub><a href="./README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong></sub>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/hero.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/hero-light.svg">
  <img alt="Bluewake（大肥鱼）— 运行在 DeepSeek Harness 中的主动式个人 AI 伴侣。对话结束，工作仍在继续。" src="./docs/assets/brand/hero.png" width="100%">
</picture>

<div align="center">
  <br />
  <p>
    <strong>你好，我是 Bluewake（大肥鱼）。</strong><br />
    我会记住对你重要的事，替你守着还没做完的工作，在真正需要你的时候轻声提醒——<br />
    让你安心去做更热爱的事。<br />
    <sub><em>The conversation ends. The work continues.</em></sub>
  </p>

  <p>
    <a href="#快速开始"><img src="https://img.shields.io/badge/DeepSeek_Harness-0.3.x-508CF4?style=flat-square&labelColor=111B3B" alt="DeepSeek Harness 0.3.x" /></a>
    <a href="#快速开始"><img src="https://img.shields.io/badge/Node-%3E%3D22.19-3657B8?style=flat-square&labelColor=111B3B" alt="Node.js 22.19+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-508CF4?style=flat-square&labelColor=111B3B" alt="Apache-2.0 许可证" /></a>
  </p>

  <p>
    <a href="#真实体验预览">真实体验预览</a> &nbsp;·&nbsp;
    <a href="#与-bluewake-相处的一天">相处的一天</a> &nbsp;·&nbsp;
    <a href="#认识大肥鱼">认识大肥鱼</a> &nbsp;·&nbsp;
    <a href="#一个伴侣多引擎协同">系统架构</a> &nbsp;·&nbsp;
    <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
    <a href="#隐私与可控边界">隐私与边界</a>
  </p>

  <sub>以 DeepSeek Harness 插件 <a href="./package.json"><code>dsh-dafeiyu</code></a> 发布 &nbsp;·&nbsp; 原创鲸鱼娘形象：<a href="./logo-whale.png"><code>logo-whale.png</code></a> 与 <a href="./icon.png"><code>icon.png</code></a> &nbsp;·&nbsp; 静态头图：<a href="./docs/assets/brand/hero-light.png">白天</a> / <a href="./docs/assets/brand/hero.png">夜晚</a></sub>
</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 真实体验预览

Bluewake 以**一段连续对话**搭配**可收起、可拖拽调整宽度的右侧常驻伴侣面板**（`动态` / `记忆` / `自定义`）原生嵌入 DeepSeek Harness，完整保留原生输入框、Markdown 与工具流渲染、附件、模型切换与审批体验；同时在右侧同步展示跟进状态、提炼记忆与偏好设置，不遮挡聊天。

<p align="center">
  <img src="./docs/assets/demos/bluewake-walkthrough.gif" alt="在隔离的 DeepSeek Harness Desktop 中运行的 Bluewake M3.5 真实演示：透明授权、自然语言委托与三栏常驻面板联动、离开后的未读提示、主动跟进与动态时间线、提炼式记忆标签页，以及深色模式下的自定义设置" width="100%" />
</p>

<p align="center">
  <sub>以上画面直接采集自隔离环境下的真实 DeepSeek Harness Desktop（运行 M3.5 <code>dsh-dafeiyu</code> 与合成测试工作区 <code>ingestion-pipeline</code>，不含任何个人隐私或真实业务数据）。</sub>
</p>

<details>
<summary><strong>展开查看 4 张高清真实桌面端截图</strong></summary>
<br />

| 透明授权（全部来源默认关闭） | 主动跟进与常驻动态面板 |
| :---: | :---: |
| <img src="./docs/assets/screenshots/welcome-consent.png" alt="Bluewake 初次见面与透明授权卡片，所有本地工具来源默认不勾选" width="100%" /> | <img src="./docs/assets/screenshots/proactive-followup.png" alt="后台只读排查完成后，结果自然回流到同一段连续对话，并与右侧动态时间线同步展示" width="100%" /> |
| *所有工具来源默认不勾选，后台持续留意需单独显式开启。* | *后台只读核查完成后直接回到同一段对话，右侧常驻动态面板同步跟进，无需遮罩抽屉。* |

| 提炼式本地记忆面板 | 自定义设置与深色模式 |
| :---: | :---: |
| <img src="./docs/assets/screenshots/memory-panel.png" alt="右侧伴侣面板的记忆标签页，清晰呈现关于你、你的偏好、你的项目与最近的经历，并支持查看来源、纠正与遗忘" width="100%" /> | <img src="./docs/assets/screenshots/customize-dark.png" alt="深色模式下的右侧自定义标签页，支持昵称、性格与回复风格、独立的后台检查频率、主动联系程度、每日消息上限与免打扰时段" width="100%" /> |
| *按主题自动提炼的本地记忆，支持查看来源、锁定纠正与遗忘，与聊天并排展示。* | *支持浅色 / 深色主题，随时微调性格、检查频率、主动联系程度与免打扰时段。* |

</details>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 与 Bluewake 相处的一天

<sub>*以下为基于当前已实现的委托跟踪、只读先查、分级审批与断点补查流程编写的示例场景。*</sub>

<br />

| 时间 | 发生的事 |
| :--- | :--- |
| <code>09:12&nbsp;AM</code> | **你**：「帮我盯着 `ingestion-pipeline` 的入库流程，有异常告诉我。」<br />大肥鱼仅针对该委托建立定向跟踪（不会擅自开启全局后台扫描），你随即切回其他项目继续开发。 |
| <code>11:38&nbsp;AM</code> | 当你在另一个工作区专注开发时，左侧鲸鱼娘图标亮起克制的蓝色未读数 `1`。<br />**Bluewake**：「刚发现 `ingestion-pipeline` 出现了两次写入失败，看起来是 `summary_text` 字段长度超限。」 |
| <code>11:39&nbsp;AM</code> | **你**：「帮我排查一下。」<br />Bluewake 派发一个严格绑定到 `ingestion-pipeline` 的只读后台 Worker；排查期间你可以继续和她聊别的事。 |
| <code>11:42&nbsp;AM</code> | **Bluewake**：「已经定位到表结构与写入路径（`src/writer.ts:28`，`VARCHAR(255)`）。要不要我准备修复补丁？」<br />在真正修改任何代码前，她会给出写明目标目录与执行器的 `L2` 显式确认卡。 |
| <code>次日早晨</code> | 电脑唤醒并重新打开 DeepSeek Harness 后，Bluewake 执行有界断点补查。<br />**Bluewake**：「这是你离开期间的变化汇总——另外有一项外部来源因当时离线已跳过，稍后可继续检查。」 |

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 认识大肥鱼

受 OpenAI Dots 等连续式个人助理启发，大肥鱼希望用安静、克制的陪伴替代喧闹的控制面板——把分段轮换、探针、调度与安全守卫都藏在幕后，把清爽的对话留给你。

### 我会记住的事

我内置了独立可用的**五层本地记忆**——用户偏好（`User`）、项目背景（`Project`）、推进中事项（`Matter`）、承诺与盯办（`Commitment`）以及近期情景（`Episodic`），支持来源追溯、自动去重、纠错版本链（`superseded`）与遗忘墓碑。长对话在后台静默轮换并支持无缝向上回翻；不依赖外部工具也能完整工作，也支持按需桥接本地 Markdown 知识库或 **AgentKB**。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/memory.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/memory-light.svg">
    <img alt="五层持久本地记忆结构图：星星、气泡与记忆碎片（User、Project、Matter、Commitment、Episodic 及可选 Wiki 桥接）" src="./docs/assets/illustrations/memory.svg" width="460">
  </picture>
</p>

### 我会替你留意的事

直接用自然语言告诉我——「帮我盯着入库流程」「周三前提醒我补发布说明」「不用再盯这个日志了」——我会自动把它们整理成定向承诺、活跃事项与工作区日志探针。绝大多数后台变动会先在本地以 **0 Token** 经过静默时段、指数冷却、去重与每日预算六道门控；遇到真正可疑的异常时先做只读核实，确认是虚惊就安静消化，真正重要时才轻声摇响小铃铛。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/autonomy.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/autonomy-light.svg">
    <img alt="五阶段主动决策引擎：零 Token 本地预筛门控、静默时段、只读核实、每日预算上限与克制的提醒铃铛" src="./docs/assets/illustrations/autonomy.svg" width="460">
  </picture>
</p>

### 我能帮你推进的事

耗时排查、本地验证与获批的代码改动会交由隔离的后台执行器完成，支持协同调度 **DeepSeek Harness**、**Codex** 与 **Antigravity（ACP）**。完成后结果自动回到同一段连续对话，并在侧边栏点亮轻柔的未读数，全程不打断你继续聊天。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/orchestration.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/orchestration-light.svg">
    <img alt="纸飞机与小鱼任务轨迹：经由 Sentinel L0-L4 守卫向 DeepSeek Harness、Codex 与 Antigravity 派发工作区绑定任务" src="./docs/assets/illustrations/orchestration.svg" width="460">
  </picture>
</p>

### 当你暂时离开时

只要 DeepSeek Harness 保持开启，我就会继续留意你托付的定向事项，有重要进展时在侧边栏静静留一个未读提示。当 Harness 完全退出或电脑进入休眠时，后台检查会如实暂停——绝不偷偷在系统里装常驻后台进程。等你下次重新打开 Harness，我会执行有界断点补查（每源 ≤ 50 条、日志尾读 ≤ 128 KiB）；如果某些检查当时离线或跳过，也会如实告诉你，绝不假装一切正常。

### 主导权始终在你手里

所有本地工具来源默认**不勾选**；单次定向委托绝不会擅自打开全局后台扫描。每次派发强制绑定白名单内的目标工作区（多项目存在歧义时先问你绝不盲猜），并经由 **Sentinel L0–L4** 分级守卫保护——即便开启宽松模式，改代码与 Git 提交/推送也必须经由你明确确认。

<br />

### 能力实现状态一览

以下状态严格对应当前仓库实际代码，清晰区分开箱即用能力、需手动开启/配置的集成，以及明确的运行边界：

| 能力模块 | 当前状态 | 实际实现说明 |
| :--- | :---: | :--- |
| Dot 风格三栏常驻伴侣面板与连续对话 | **已实现** | 可收起、可拖拽宽度的右侧伴侣面板（`动态` / `记忆` / `自定义`）与鲸鱼娘实时状态、短消息气泡与长篇技术排版兼顾、冷重启单飞恢复、浅/深色主题与中英双语界面 |
| 五层本地记忆与三级智能治理 | **已实现** | 独立 `dafeiyu_m3_v1` 存储，覆盖 0 Token 规则清洗、对话顺带更新、默认关闭且带预算上限的独立模型提炼（预览 / 应用 / 冲突保护撤销）、用户锁定版本链与遗忘隔离 |
| 自然语言委托与 10 个伴侣工具 | **已实现** | 去重长期跟进项、定向承诺、工作区日志增量尾读探针、后台任务派发、暂停任务问答续跑与确定性行内行动卡 |
| 自然语言每日工作回顾 | **已实现** | 直接在对话中设定固定时间每日回顾（如「每天晚上十点帮我总结今天的工作」），每日一次汇总已授权的 `DSH` / `Codex` / `AGY` / `GitHub` 进展并在对话中呈报、同步保存本地回顾文件；无损自动接管旧版历史记录 |
| 检查频率与联系程度解耦 + 断点补查 | **已实现** | 后台检查频率（`15分钟` / `30分钟` / `1小时` / 自定义）与主动联系程度（`安静` / `适中` / `积极`）独立可配，支持每日主动消息上限、免打扰时段、原子 Token 预算预留与休眠/重启补查 |
| 个性化称呼、性格与回复风格 | **已实现** | 昵称、性格预设与补充表达偏好实时注入运行时 Prompt，并在冷重启后持续生效 |
| Sentinel L0–L4 安全守卫与单主租约 | **已实现** | 工作区白名单、密钥脱敏、宿主根工具与 `system` 轮次写拦截、多进程 `owner.lease` 互斥 |
| 跨工具活动源（`DSH` / `Codex` / `AGY` / `GitHub` / `Folder`） | **需显式开启** | 全部 5 个数据源默认**关闭**，均为只读本地采集（`GitHub` 依赖本机 `gh` CLI 并支持仓库白/黑名单） |
| 外部执行器（`Codex` / `Antigravity`） | **需环境配置** | `Codex` 需本机 `codex` CLI 或子代理；`Antigravity` 需启用 `@deepseek-ai/dsh-subagent-acp`（仅限用户主动轮次） |
| Markdown 知识库 / `AgentKB` 桥接 | **可选配置** | 默认关闭；仅读取已确认目录（`projects/`、`decisions/`、`lessons/`、`people/`、`knowledge/`）；经首次显式授权后仅写入 `candidates/`，支持哈希校验撤销 |
| Harness 退出后的独立后台守护进程 | **未来规划** | 当前不安装系统级守护进程；应用退出或电脑休眠时暂停，下次打开自动补查（后续规划对接 `@deepseek-ai/dsh-headless`） |

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 一个伴侣，多引擎协同

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/illustrations/architecture.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/illustrations/architecture-light.svg">
  <img alt="Bluewake 架构图：可爱的鲸鱼娘作为中央智能伴侣，连接你与五层本地记忆/可选 Wiki、五阶段主动决策与断点补查，以及绑定目标工作区的 DeepSeek Harness、Codex 与 Antigravity 执行器" src="./docs/assets/illustrations/architecture.svg" width="100%">
</picture>

<br />

- **零污染原生融入**：通过 `SLOTS.main` 独立面板内嵌 Harness 官方 `conversation.content`（`variant: 'embedded', phase: 'active', hero: false`），完整继承流式工具流、附件、`/` 指令、`@` 引用与审批弹窗，不向普通工作区或日常会话注入多余元素。
- **隔离存储与单主租约**：伴侣数据独立存放在 `dafeiyu_m3_v1`，早期历史对话与任务记录仍无损保留在本地 `dafeiyu_v1` 并支持无缝回溯；`$DSH_HOME/dafeiyu/owner.lease` 协调多窗口单主写入，其余窗口自动进入只读被动模式。
- **零原生 C++ 依赖**：纯 TypeScript / Node.js ESM（`>=22.19`）加 `esbuild` 打包，原生跨 Windows、macOS 与 Linux。

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 快速开始

### 环境要求

- **DeepSeek Harness**：`>=0.3.0-rc.1 <0.5.0` *（已在 DeepSeek Harness Desktop `0.4.0-rc.1` 上实测验证）*
- **Node.js**：`^22.19.0` 或 `>=24.0.0`
- **包管理器**：`pnpm`
- **操作系统**：Windows、macOS、Linux *（无需 C++ 编译环境）*

### 从源码构建

当前尚未发布预编译 Release 压缩包，请直接克隆仓库并在本地构建：

```bash
git clone https://github.com/Nana77mi/Bluewake.git
cd Bluewake
pnpm install
pnpm build
```

构建产物将生成于 `./lib/` 目录。

### 安装并启用插件

**方式一：DeepSeek Harness Desktop**

1. 打开 **DeepSeek Harness Desktop → 插件 → 添加插件**。
2. 选择刚刚构建完成的本地 `Bluewake` 目录（包含 `package.json` 与 `lib/`）。
3. 启用 **大肥鱼（`dsh-dafeiyu`）**。
4. 点击左侧边栏中的鲸鱼娘图标即可和大肥鱼见面。

**方式二：DeepSeek Harness CLI（`0.3.x` / `0.4.x`）**

```bash
dsh plugin add /path/to/Bluewake
```

### 第一次对话

1. 首次进入时，大肥鱼会温和地向你打招呼，并询问是否查看近期本地工作记录或直接开聊。
2. **所有工具数据源默认均未勾选**，仅按需勾选你愿意授权读取的来源；「后台持续留意」为独立开关且默认关闭。
3. 在 **自定义 → 高级设置 → 允许的工作区目录** 中添加希望她协助的项目根目录，即可直接用自然语言委托任务：
   > 「帮我盯着 `my-service` 的日志，如果再次出现写入报错告诉我。」
   > 「每天晚上十点帮我总结今天的工作：完成了什么、还有什么没收尾、明天优先处理什么。」

### 可选集成配置

- **Codex 执行器**：在 `PATH` 中安装 `codex` CLI（或在 **自定义 → 高级设置** 指定可执行文件路径），即可派发沙箱化的 Codex 任务。
- **Antigravity 执行器**：在 DeepSeek Harness 中启用 `@deepseek-ai/dsh-subagent-acp` 提供方即可调度用户发起的 Antigravity 子代理任务；只读历史读取可独立启用。
- **GitHub 活动源**：在本机完成 `gh auth login` 后，可在 **自定义 → 数据来源授权** 中开启并配置允许/屏蔽的仓库清单。
- **本地 Markdown 知识库 / AgentKB**：在 **自定义 → 外部知识库** 指向包含已确认目录（`projects/`、`decisions/`、`lessons/`、`people/`、`knowledge/`）的本地目录；默认只读，写入 `candidates/` 须经首次显式授权。

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 隐私与可控边界

信任来自克制的默认设置与清晰的边界，绝非静默越权。

### 执行权限分级（`Sentinel L0–L4`）

| 级别 | 操作范围 | 后台自主唤醒（`system`） | 用户对话（白名单工作区） | 非白名单或目标有歧义 |
| :---: | :--- | :---: | :---: | :---: |
| **`L0`** | 只读排查、日志尾读、`git status/log/diff` | 允许（有界限） | 允许 | 先确认目标目录 |
| **`L1`** | 本地非破坏验证（`pnpm test`、`tsc`、lint） | 禁止 | 用户当轮明确要求时允许 | 先确认目标目录 |
| **`L2`** | 修改项目源码或配置文件 | **硬禁止** | 显式确认（列明目录与执行器） | 双重确认（白名单 + 改码） |
| **`L3`** | `git commit`、`git push`、建 PR、打 Tag | **硬禁止** | **每次逐次显式确认**（不自动放行） | **硬拒绝** |
| **`L4`** | 对外发送、破坏性命令（`rm -rf`、`reset --hard`） | **硬禁止** | **硬拒绝 / 显式闸门** | **硬拒绝** |

### 关键保障与真实边界

- **严格的数据源授权隔离**：`DSH`、`Codex`、`Antigravity`、`GitHub` 与 `Folder` 默认全部关闭；未获明确勾选授权的来源严禁读取、展示或写入记忆。建立单项定向委托不会擅自开启全局后台关注。
- **工作区边界保护**：伴侣主对话本身不挂载跨项目写工具；所有执行器任务均强制校验目标工作区白名单、路径穿越拦截及敏感路径黑名单（`.env*`、`.ssh`、`.aws`、`.credentials.yaml`）；多项目歧义时主动追问确认而非猜测执行。
- **人类最终审批权**：用户交互轮次保留 Harness 原生审批流；即便在 Harness 中开启了 `danger-full-access`，Sentinel 依然拦截非白名单写入、未授权的宿主根级 CUA 工具、未逐次审批的 L3 Git 操作、L4 高危命令及所有 `system` 轮次写操作。插件 HTTP 路由（`/__dafeiyu/*`）强制鉴权、同源校验与 CSRF 校验头。
- **本地存储与模型数据流向说明**：记忆、事项、承诺、运行日志与日报保存在本机 `$DSH_HOME/dafeiyu/` 及独立存储域（`dafeiyu_m3_v1` / `dafeiyu_v1`），入库与写候选前均执行密钥脱敏。**需如实说明**：对话消息、召回的记忆上下文及主动思考提示词会发送至你在 DeepSeek Harness 中配置的模型服务商，调用远端模型 API 时数据并不会“永远不离开本机”。
- **静默时段**：默认 `23:00–08:00`（可按所在时区自定义），静默时段仅暂停主动消息打扰，低成本后台观察照常安静记录，待静默结束后再汇总呈报。
- **模型与 Token 成本控制**：阶段 1 观察与阶段 2 六道预筛均消耗 **0 Token**；主动思考单次硬上限 `8,000` 输入 / `800` 输出 Token；默认每日主动上限 `proactiveDailyTokenCap = 300,000`（归入 `autonomousDailyTokenCap = 2,000,000`）；连续 5 次思考结果为 `silent` 自动按 2× 退避模型思考冷却（最高 6 小时），不影响已配置的低成本后台检查节奏。
- **运行边界（重要）**：Bluewake 运行在 DeepSeek Harness 宿主进程内。**当 Harness 完全退出或电脑进入休眠时，后台监听与主动提醒随之暂停。** 重新打开 Harness 后，插件会执行有界断点补查（每源 ≤ 50 条、日志尾读 ≤ 128 KiB），若存在未完成、失败或跳过的检查项，会如实告知而绝不声称「没有异常」。
- **外部集成边界披露**：外部 `codex` 子进程依赖 Codex 自身沙箱（L0 强制 `--sandbox read-only`，批准 L2 后使用 `workspace-write`），Sentinel 无法拦截外部子进程内部读取；Antigravity ACP 派发仅限用户主动轮次；可选外部 Wiki 桥接永不修改已确认目录、永不自动 promote、永不执行 `git`。

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/divider.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/divider-light.svg">
  <img alt="" src="./docs/assets/brand/divider.svg" width="100%">
</picture>

## 技术架构与文档索引

如需深入了解模块设计与演进脉络，可直接查阅仓库内文档：

- **[M3.5 Dot 伴侣面板与智能治理设计方案](./docs/superpowers/specs/2026-12-25-bluewake-dot-panel-design.md)** — 三栏常驻伴侣面板、三级记忆治理与锁定版本链、检查/联系解耦与个性化持久化
- **[M3.5 分阶段实现计划与测试矩阵](./docs/superpowers/plans/2026-12-25-bluewake-dot-panel-plan.md)** — 14 项实现任务、预算并发与撤销冲突护栏、真机验收矩阵
- **[M3 跨工具常驻个人伴侣设计方案](./docs/superpowers/specs/2026-12-21-dafeiyu-m3-companion-design.md)** — 原生内嵌伴侣架构、五层记忆、五阶段主动决策、L0–L4 守卫与桌面端实测记录
- **[M3 实现计划与验收套件](./docs/superpowers/plans/2026-12-24-dafeiyu-m3-companion-plan.md)** — 分阶段任务契约、Review 重点与隔离桌面端 E2E 回归验证
- **[M2 多源采集与多引擎设计（历史演进文档）](./docs/superpowers/specs/2026-12-16-dafeiyu-m2-design.md)** — 活动池、脱敏管线、外部执行器与每日预算控制 *（旧版 M2 兼容视图、Webhook 与 Markdown 自动导出 Sink 已退役并统一为伴侣体验）*
- **[M1 总管生命周期与哨兵基线](./docs/superpowers/specs/2026-12-15-dafeiyu-design.md)** — 分段轮换、`owner.lease` 协调与基础安全边界
- **[常驻个人代理生态调研](./docs/research/2026-12-15-always-on-dsh-plugin-research.md)** — 个人常驻代理架构调研与取舍分析

### 开发者验证命令

```bash
pnpm typecheck      # 检查宿主 (tsconfig.json) 与客户端 (tsconfig.client.json) 类型
pnpm build          # 打包 lib/index.js、lib/policy.js 与 lib/client.js
pnpm test           # 运行 Vitest 单元测试 (tests/)
pnpm check          # 一键执行 typecheck、build 与全部测试
pnpm verify:m3:mock # 在隔离桌面环境中运行 Mock 端到端回归套件
```

<br />

## 参与贡献

欢迎提交 Issue、使用反馈与 Pull Request：

1. Fork 本仓库并基于 `main` 创建独立功能分支。
2. 保持零新增原生 C++ 依赖，避免在代码中硬编码个人本机路径或凭据。
3. 提交前确保 `pnpm check` 全部通过（类型检查、构建与单测零失败）。
4. 涉及界面改动时，请同时验证浅色与深色主题，并保持 `locale/en.json` 与 `locale/zh.json` 键位一致。

<br />

## 开源许可

本项目采用 **[Apache License 2.0](./LICENSE)** 开源协议。

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/footer.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/footer-light.svg">
  <img alt="从页面底部探头的鲸鱼娘——白天：Let's get something done today! 夜晚：It's getting late. Don't forget to rest." src="./docs/assets/brand/footer.svg" width="100%">
</picture>
