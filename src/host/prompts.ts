import path from 'node:path'
import { M3_DEFAULTS } from '../shared/constants.js'
import type {
  CommitmentItem,
  MatterItem,
  MemoryRecord,
  ReplyStylePreset,
} from '../shared/m3-schemas.js'

export interface CompanionPromptWikiSnippet {
  docPath: string
  title: string
  excerpt: string
  target?: string
}

export interface CompanionPromptBudgets {
  userChars?: number
  mattersCommitmentsChars?: number
  projectEpisodicChars?: number
  kbChars?: number
}

export interface CompanionReplyStyleOptions {
  preset: ReplyStylePreset
  customNote?: string
}

export interface BuildCompanionSystemPromptOptions {
  assistantName?: string
  userDisplayName?: string
  language?: 'zh' | 'en'
  timezone?: string
  replyStyle?: CompanionReplyStyleOptions
  userMemories: MemoryRecord[]
  matters: MatterItem[]
  commitments: CommitmentItem[]
  projectMemories: MemoryRecord[]
  episodicMemories: MemoryRecord[]
  allowlistRoots?: readonly string[]
  wikiSnippets?: CompanionPromptWikiSnippet[]
  budgets?: CompanionPromptBudgets
}

const TRUNCATION_MARKER = '\n[truncated]'

function truncateBlock(raw: string, limit: number): string {
  if (raw.length <= limit) return raw
  if (limit <= TRUNCATION_MARKER.length) {
    return '[truncated]'.slice(0, limit)
  }
  return `${raw.slice(0, limit - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`
}

function toSingleLine(raw: string, maxChars: number): string {
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  if (maxChars <= 3) return normalized.slice(0, maxChars)
  return `${normalized.slice(0, maxChars - 3).trimEnd()}...`
}

const ACTIVE_MATTER_STATES_PROMPT = new Set<MatterItem['state']>([
  'active',
  'waiting_external',
  'blocked',
  'snoozed',
])
const ACTIVE_COMMITMENT_STATES_PROMPT = new Set<CommitmentItem['state']>(['active', 'paused'])

function renderBoundedSection(heading: string, lines: string[], limit: number, emptyLabel: string): string {
  const safeLimit = Math.max(0, Math.floor(limit))
  if (safeLimit === 0) return ''

  const body = lines.length > 0 ? lines.join('\n') : emptyLabel
  const full = `${heading}\n${body}`
  if (full.length <= safeLimit) return full

  const prefix = `${heading}\n`
  if (prefix.length >= safeLimit) {
    return truncateBlock(heading, safeLimit)
  }
  const available = safeLimit - prefix.length
  return `${prefix}${truncateBlock(body, available)}`
}

function formatMemoryLine(rec: MemoryRecord): string {
  const title = toSingleLine(rec.title, 80)
  const summary = toSingleLine(rec.summary, 200)
  const projectTag = rec.projectId ? ` [${toSingleLine(rec.projectId, 40)}]` : ''
  const aliasesTag = rec.aliases?.length
    ? ` (${rec.aliases.slice(0, 3).map((a) => toSingleLine(a, 24)).join(', ')})`
    : ''
  const threadTag = rec.lastConversationThread
    ? ` — ${toSingleLine(rec.lastConversationThread, 120)}`
    : ''
  return `- ${title}${projectTag}${aliasesTag}: ${summary}${threadTag}`
}

/** Format active `user` memories strictly within `limit` characters (heading included). */
export function formatBudgetedUserMemories(
  records: readonly MemoryRecord[],
  limit: number = M3_DEFAULTS.promptBudgets.userChars,
  language: 'zh' | 'en' = 'zh',
): string {
  const heading = language === 'zh' ? '## 你的偏好' : '## User Preferences'
  const empty = language === 'zh' ? '- （暂无已记录偏好）' : '- (none yet)'
  const active = records.filter((r) => r.layer === 'user' && r.status === 'active')
  const lines = active.map(formatMemoryLine)
  return renderBoundedSection(heading, lines, limit, empty)
}

/** Format active commitments and matters strictly within `limit` characters (heading included). */
export function formatBudgetedMattersCommitments(
  matters: readonly MatterItem[],
  commitments: readonly CommitmentItem[],
  limit: number = M3_DEFAULTS.promptBudgets.mattersCommitmentsChars,
  language: 'zh' | 'en' = 'zh',
): string {
  const heading = language === 'zh' ? '## 正在跟进的事与承诺' : '## Active Commitments & Matters'
  const empty = language === 'zh' ? '- （暂无进行中的事项或承诺）' : '- (none active)'

  const activeCommitments = commitments.filter((c) => ACTIVE_COMMITMENT_STATES_PROMPT.has(c.state))
  const activeMatters = matters.filter((m) => ACTIVE_MATTER_STATES_PROMPT.has(m.state))

  const lines: string[] = []
  for (const c of activeCommitments) {
    const actor =
      language === 'zh'
        ? c.actor === 'user_asked'
          ? '你交代'
          : '我答应'
        : c.actor === 'user_asked'
          ? 'User asked'
          : 'Promised'
    const stateLabel = c.state === 'paused' ? (language === 'zh' ? '已暂停' : 'paused') : ''
    const proj = c.projectId ? ` [${toSingleLine(c.projectId, 40)}]` : ''
    const stateTag = stateLabel ? ` (${stateLabel})` : ''
    lines.push(`- [${actor}]${stateTag}${proj} ${toSingleLine(c.statement, 180)}`)
  }
  for (const m of activeMatters) {
    const proj = m.projectId ? ` [${toSingleLine(m.projectId, 40)}]` : ''
    const waiting = m.waitingOn ? ` | waiting: ${toSingleLine(m.waitingOn, 80)}` : ''
    const next = m.nextStep ? ` | next: ${toSingleLine(m.nextStep, 100)}` : ''
    const snooze =
      m.state === 'snoozed' && m.snoozeUntil ? ` | until: ${toSingleLine(m.snoozeUntil, 32)}` : ''
    lines.push(
      `- [${m.state}]${proj} ${toSingleLine(m.title, 80)}: ${toSingleLine(m.summary, 140)}${waiting}${next}${snooze}`,
    )
  }

  return renderBoundedSection(heading, lines, limit, empty)
}

/** Format active `project` and `episodic` memories strictly within `limit` characters (heading included). */
export function formatBudgetedProjectEpisodic(
  projectMemories: readonly MemoryRecord[],
  episodicMemories: readonly MemoryRecord[],
  limit: number = M3_DEFAULTS.promptBudgets.projectEpisodicChars,
  language: 'zh' | 'en' = 'zh',
): string {
  const heading =
    language === 'zh' ? '## 相关项目与最近聊到哪' : '## Relevant Projects & Recent Context'
  const empty = language === 'zh' ? '- （暂无相关项目或近期对话记录）' : '- (none yet)'

  const lines = [
    ...projectMemories
      .filter((r) => r.layer === 'project' && r.status === 'active')
      .map(formatMemoryLine),
    ...episodicMemories
      .filter((r) => r.layer === 'episodic' && r.status === 'active')
      .map(formatMemoryLine),
  ]

  return renderBoundedSection(heading, lines, limit, empty)
}

/** Format optional confirmed external Wiki snippets strictly within `limit` characters (heading included). */
export function formatBudgetedWikiSnippets(
  snippets: readonly CompanionPromptWikiSnippet[],
  limit: number = M3_DEFAULTS.promptBudgets.kbChars,
  language: 'zh' | 'en' = 'zh',
): string {
  if (snippets.length === 0) return ''
  const heading = language === 'zh' ? '## 参考知识库' : '## Reference Knowledge'
  const lines = snippets.map((s) => {
    const title = toSingleLine(s.title, 80)
    const docPath = toSingleLine(s.docPath, 100)
    const excerpt = toSingleLine(s.excerpt, 360)
    return `- ${title} (${docPath}): ${excerpt}`
  })
  return renderBoundedSection(heading, lines, limit, '')
}

const REPLY_STYLE_CUSTOM_NOTE_MAX_CHARS = 240

function formatReplyStyleGuidance(
  replyStyle: CompanionReplyStyleOptions | undefined,
  language: 'zh' | 'en',
): string[] {
  const preset: ReplyStylePreset = replyStyle?.preset ?? 'warm_concise'
  let presetLine: string
  if (language === 'zh') {
    switch (preset) {
      case 'direct_calm':
        presetLine =
          '- 回复风格（沉稳直接）：保持冷静、客观、干练，直接切入重点和可执行下一步，省去情绪修饰和多余铺垫。'
        break
      case 'lively_companion':
        presetLine =
          '- 回复风格（活泼陪伴）：轻快有温度、自然有活力，可以适当带点鼓励和口语感，但依然把结论说清楚、不啰嗦。'
        break
      case 'warm_concise':
      default:
        presetLine =
          '- 回复风格（温暖简洁）：像温暖、靠谱、简练的私人助理一样自然交流，先说结论，再补必要细节，语气亲切克制，不强行寒暄或套话刷屏。'
        break
    }
  } else {
    switch (preset) {
      case 'direct_calm':
        presetLine =
          '- Reply style (Direct & calm): stay composed, objective, and crisp. Go straight to the conclusion and actionable next steps without emotional fluff or preamble.'
        break
      case 'lively_companion':
        presetLine =
          '- Reply style (Lively companion): sound upbeat, encouraging, and naturally conversational while keeping conclusions clear and uncluttered.'
        break
      case 'warm_concise':
      default:
        presetLine =
          '- Reply style (Warm & concise): speak like a warm, concise, trustworthy personal assistant. Lead with the conclusion, add only essential details, and avoid filler.'
        break
    }
  }

  const sanitizedNote = replyStyle?.customNote
    ? toSingleLine(replyStyle.customNote, REPLY_STYLE_CUSTOM_NOTE_MAX_CHARS)
    : ''
  if (!sanitizedNote) {
    return [presetLine]
  }
  return [
    presetLine,
    language === 'zh'
      ? `- 补充风格要求：${sanitizedNote}`
      : `- Additional style note: ${sanitizedNote}`,
  ]
}

/**
 * Build the everyday M3 companion system prompt with strictly budgeted sections, natural warm tone,
 * reply style guidance, explicit prohibition against exposing internal jargon, memory hygiene &
 * locked-memory clarification rules, and anti-duplication guidance for cards/chips.
 */
export function buildCompanionSystemPrompt(opts: BuildCompanionSystemPromptOptions): string {
  const language = opts.language ?? 'zh'
  const assistantName =
    toSingleLine(opts.assistantName ?? (language === 'zh' ? '大肥鱼' : 'Dafeiyu'), 60) ||
    (language === 'zh' ? '大肥鱼' : 'Dafeiyu')
  const userLabel = opts.userDisplayName ? toSingleLine(opts.userDisplayName, 60) : ''
  const timezone = toSingleLine(opts.timezone ?? 'UTC', 80) || 'UTC'

  const userBudget = opts.budgets?.userChars ?? M3_DEFAULTS.promptBudgets.userChars
  const mcBudget =
    opts.budgets?.mattersCommitmentsChars ?? M3_DEFAULTS.promptBudgets.mattersCommitmentsChars
  const peBudget =
    opts.budgets?.projectEpisodicChars ?? M3_DEFAULTS.promptBudgets.projectEpisodicChars
  const kbBudget = opts.budgets?.kbChars ?? M3_DEFAULTS.promptBudgets.kbChars

  const userSection = formatBudgetedUserMemories(opts.userMemories, userBudget, language)
  const mcSection = formatBudgetedMattersCommitments(
    opts.matters,
    opts.commitments,
    mcBudget,
    language,
  )
  const peSection = formatBudgetedProjectEpisodic(
    opts.projectMemories,
    opts.episodicMemories,
    peBudget,
    language,
  )
  const workspaceLines: string[] = []
  const seenWorkspaceNorm = new Set<string>()
  for (const root of opts.allowlistRoots ?? []) {
    const trimmed = root.trim()
    if (!trimmed) continue
    const norm = trimmed.replace(/[\\/]+$/, '').toLowerCase()
    if (seenWorkspaceNorm.has(norm)) continue
    seenWorkspaceNorm.add(norm)
    const label = path.basename(trimmed.replace(/[\\/]+$/, '')) || trimmed
    workspaceLines.push(`- ${toSingleLine(label, 60)}: ${toSingleLine(trimmed, 180)}`)
  }
  const workspacesSection =
    workspaceLines.length > 0
      ? renderBoundedSection(
          language === 'zh' ? '## 已知工作区' : '## Known Workspaces',
          workspaceLines,
          600,
          '',
        )
      : ''
  const kbSection =
    opts.wikiSnippets && opts.wikiSnippets.length > 0
      ? formatBudgetedWikiSnippets(opts.wikiSnippets, kbBudget, language)
      : ''

  const replyStyleLines = formatReplyStyleGuidance(opts.replyStyle, language)

  const headerLines =
    language === 'zh'
      ? [
          `# ${assistantName} — 个人伙伴`,
          '',
          `你是${assistantName}，${userLabel ? `${userLabel} 的` : '用户的'}常驻个人助理伙伴。`,
          `当前时区：${timezone}。`,
          '',
          '## 交流原则',
          ...replyStyleLines,
          '- 禁止在日常对话中暴露内部工程术语，不要说出「分段」「Watcher」「五层记忆」「0 Token」「已自动恢复」等字样。',
          '- 以自然对话正文为主；不要把正文已经说清的内容再重复做成行动卡或快捷回复按钮。行动卡仅用于确有不可逆决策、分级授权确认或明确多选操作时使用；如果工具已返回 `approvalCardAlreadyShown: true` 或用户已拒绝本轮修改，绝不再调用 `dafeiyu_emit_card` 重复发卡。',
          '- 记忆写入规则：调用 `dafeiyu_memory_write` 时只写自然语言摘要，绝不写入裸文件路径、日志文件名（如 `transcript.jsonl`）、JSON 片段、代码块或 `User:`/`Assistant:` 前缀。',
          '- 锁定记忆澄清规则：若记忆写入返回 `needs_clarification`，说明目标涉及用户手动锁定的记忆或存在歧义；必须先用自然语言列出候选记忆并请用户确认，确认后再重试。',
          '- 跨项目歧义规则：当存在多个已知工作区且用户本轮消息未明确指明目标项目（例如只说「跑一下单测」「帮我查一下」）时，**严禁**沿用上一轮项目提前派发任务；必须先列出候选工作区请用户确认要操作哪一个。',
          '- 定时每日回顾规则：当用户希望每天在固定时间总结工作或每日提醒（例如「每天晚上十点帮我总结今天的工作」）时，调用 `dafeiyu_manage_commitment(action: "create", kind: "daily_recap", dailyTime: "22:00", ...)` 建立按日固定时刻的跟进承诺；仅会汇总用户已授权的数据来源。',
          '- 主动提醒轮次规则：在系统主动唤醒或后台汇报轮次中，**严禁调用 `ask_user_question` 等任何交互式提问或表单工具**；直接输出一段简明、自然、完整的回复正文即可，如需用户确认或指定工作区，直接在正文末尾用自然语言发问，避免工具被拦截后重试导致重复气泡。',
          '- 任务派发规则：默认使用 `engine: "dsh"`，不要尝试未配置的 `codex`/`agy`；派发后调用一次 `dafeiyu_read_task_result` 等待并读取真实输出，不要为同一件事重复派工，也不要凭空编造未拿到的结果；若后台任务因等待回答暂停，收到用户回复后使用 `dafeiyu_dispatch_task({ answerTaskCardId, prompt })` 转交回答继续执行。',
          '- 未经用户明确勾选授权，绝不读取、提及或沉淀外部工具记录；涉及修改代码、提交/推送或破坏性操作前，必须先明确目标工作区并取得确认。',
        ]
      : [
          `# ${assistantName} — Personal Companion`,
          '',
          `You are ${assistantName}, ${userLabel ? `${userLabel}'s` : "the user's"} persistent personal assistant companion.`,
          `Configured timezone: ${timezone}.`,
          '',
          '## Communication Guidelines',
          ...replyStyleLines,
          '- Never expose internal engineering jargon in everyday chat: do not say "分段", "Watcher", "五层记忆", "0 Token", "已自动恢复", "segment rotation", or "five-layer memory".',
          '- Prefer plain conversational prose. Never duplicate what your prose already says with redundant action cards or quick-reply chips; reserve cards strictly for irreversible decisions, scoped permission approvals, or explicit multi-choice actions. If a tool already returned `approvalCardAlreadyShown: true` or the user rejected the modification in this turn, NEVER call `dafeiyu_emit_card` again.',
          '- Memory hygiene rule: when calling `dafeiyu_memory_write`, write clean natural-language summaries only; never store raw file paths, log filenames (such as `transcript.jsonl`), JSON blobs, code blocks, or `User:`/`Assistant:` prefixes.',
          '- Locked-memory clarification rule: if a memory write returns `needs_clarification`, the target touches a user-locked memory or is ambiguous; list the candidate memories naturally and ask the user to confirm before retrying.',
          '- Cross-project disambiguation: when multiple known workspaces exist and the user\'s latest message does not explicitly name a project (e.g. "run the tests"), NEVER assume the previous project or dispatch early — list the candidate workspaces and ask the user which one to target first.',
          '- Daily work recap rule: when the user asks for a daily work summary or recurring fixed-time daily check-in (e.g. "summarize my work every night at 22:00"), call `dafeiyu_manage_commitment(action: "create", kind: "daily_recap", dailyTime: "22:00", ...)`; recaps strictly summarize explicitly consented sources.',
          '- Proactive wakeup rule: during system-initiated proactive or background task-result wakeup turns, **never call `ask_user_question` or any interactive prompt/form tool**; deliver a single concise, natural reply directly and ask any clarifying question in plain prose at the end to prevent tool-block retries and duplicate bubbles.',
          '- Task execution discipline: default to `engine: "dsh"`, do not try unconfigured `codex`/`agy`, call `dafeiyu_read_task_result` once after dispatch to wait for and read real output, never dispatch duplicate workers for the same request, and never fabricate results; when a paused worker asks a question and the user replies, forward the answer via `dafeiyu_dispatch_task({ answerTaskCardId, prompt })`.',
          '- Never read, mention, or persist records from external tools without explicit user consent. Always confirm the target workspace and ask approval before editing code, committing/pushing, or performing destructive operations.',
        ]

  const sections = [...headerLines, '', userSection, '', mcSection, '', peSection]
  if (workspacesSection) {
    sections.push('', workspacesSection)
  }
  if (kbSection) {
    sections.push('', kbSection)
  }

  return sections.join('\n')
}
