import { DEFAULTS } from '../shared/constants.js'
import type { AttentionItem, TaskCard } from '../shared/schemas.js'

export interface StewardMemorySnapshot {
  user: string
  memory: string
  habits: string
}

export interface BuildStewardFrozenPromptOptions {
  memory: StewardMemorySnapshot
  handoffMarkdown?: string
  displayName: string
  timezone: string
}

export interface BuildDeterministicHandoffOptions {
  segmentSeq: number
  activeCards: TaskCard[]
  openAttention: AttentionItem[]
  recentConclusions: string[]
}

export interface DeterministicHandoffResult {
  markdown: string
  oneLine: string
}

const TRUNCATION_MARKER = '\n[truncated]'
const HANDOFF_MAX_CHARS = 8000
const MAX_HANDOFF_CARDS = 50
const MAX_HANDOFF_ATTENTION = 50
const MAX_HANDOFF_CONCLUSIONS = 8
const MAX_HANDOFF_QUESTIONS = 16
const ONE_LINE_MAX_CHARS = 200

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

function renderMemorySection(filename: string, rawContent: string, limit: number): string {
  const bounded = truncateBlock(rawContent.trim(), limit)
  return [`## ${filename}`, bounded || '(empty)'].join('\n')
}

/**
 * Build the deterministic, cache-friendly frozen prefix injected once at Steward segment creation.
 * Never embeds wall-clock timestamps so KV prompt caching stays intact across turns.
 */
export function buildStewardFrozenPrompt(opts: BuildStewardFrozenPromptOptions): string {
  const displayName = toSingleLine(opts.displayName, 80) || 'Dafeiyu'
  const timezone = toSingleLine(opts.timezone, 80) || 'UTC'

  const sections = [
    `# ${displayName} — Continuous Personal Steward`,
    '',
    `You are ${displayName}, the user's continuous personal assistant (Steward).`,
    `Configured timezone: ${timezone}.`,
    '',
    '## Core Operating Rules',
    '- Answer simple questions, card status updates, and habit discussions directly and concisely.',
    '- Auto-split and delegate tasks that read/edit files, run shell commands, search the web, take >15s, target Codex/AGY, or combine multiple sub-goals by creating TaskCards and calling `dafeiyu_dispatch_task`. Reply in 1-3 sentences summarizing what was dispatched and return the turn to the user.',
    '- `USER.md`, `MEMORY.md`, and `HABITS.md` are read-only context and cannot be edited directly by the Steward.',
    '- On `system`-initiated wakeups (task completion, follow-up reminder, watcher alert), only summarize outcomes, update card notes/follow-ups, or open `AttentionItem`/`candidate` records; never attempt permission escalation.',
    '- On proactive follow-ups and greetings, stay warm and brief, ask about only 1-3 concrete items (progress and whether to push forward), and respect dismissed items.',
    '',
    renderMemorySection('USER.md', opts.memory.user, DEFAULTS.memoryCharLimits.user),
    '',
    renderMemorySection('MEMORY.md', opts.memory.memory, DEFAULTS.memoryCharLimits.memory),
    '',
    renderMemorySection('HABITS.md', opts.memory.habits, DEFAULTS.memoryCharLimits.habits),
  ]

  const trimmedHandoff = opts.handoffMarkdown?.trim()
  if (trimmedHandoff) {
    sections.push(
      '',
      '## Previous Segment Handoff (HANDOFF.md)',
      truncateBlock(trimmedHandoff, HANDOFF_MAX_CHARS),
    )
  }

  return sections.join('\n')
}

/**
 * Build the deterministic 5-section `HANDOFF.md` payload per spec §5.3.
 * Used as the primary structured template and guaranteed fallback when LLM summarization fails.
 */
export function buildDeterministicHandoff(
  opts: BuildDeterministicHandoffOptions,
): DeterministicHandoffResult {
  const seqLabel = String(Math.max(1, Math.floor(opts.segmentSeq))).padStart(4, '0')

  const cardLines: string[] = []
  const boundedCards = opts.activeCards.slice(0, MAX_HANDOFF_CARDS)
  for (const card of boundedCards) {
    const title = toSingleLine(card.title, 120) || 'Untitled task'
    const progress = card.progressNote ? ` — ${toSingleLine(card.progressNote, 160)}` : ''
    const followUp = card.followUpAt ? ` [followUpAt=${toSingleLine(card.followUpAt, 40)}]` : ''
    cardLines.push(`- [${card.id}] (${card.status}, engine=${card.engine}) ${title}${progress}${followUp}`)
  }
  if (opts.activeCards.length > MAX_HANDOFF_CARDS) {
    cardLines.push(`- ... and ${opts.activeCards.length - MAX_HANDOFF_CARDS} more task card(s).`)
  }
  if (cardLines.length === 0) {
    cardLines.push('- None.')
  }

  const attentionLines: string[] = []
  const boundedAttention = opts.openAttention.slice(0, MAX_HANDOFF_ATTENTION)
  for (const item of boundedAttention) {
    const title = toSingleLine(item.title, 120) || item.kind
    const summary = toSingleLine(item.summary, 180)
    attentionLines.push(`- [${item.id}] (${item.kind}) ${title}${summary ? `: ${summary}` : ''}`)
  }
  if (opts.openAttention.length > MAX_HANDOFF_ATTENTION) {
    attentionLines.push(
      `- ... and ${opts.openAttention.length - MAX_HANDOFF_ATTENTION} more open attention item(s).`,
    )
  }
  if (attentionLines.length === 0) {
    attentionLines.push('- None.')
  }

  const normalizedConclusions = opts.recentConclusions
    .map((line) => toSingleLine(line, 240))
    .filter((line) => line.length > 0)
    .slice(-MAX_HANDOFF_CONCLUSIONS)
  const conclusionLines =
    normalizedConclusions.length > 0
      ? normalizedConclusions.map((line) => `- ${line}`)
      : ['- None.']

  const seenQuestionKeys = new Set<string>()
  const questionLines: string[] = []
  for (const card of opts.activeCards) {
    const q = card.pendingQuestion?.question ? toSingleLine(card.pendingQuestion.question, 200) : ''
    if (!q) continue
    seenQuestionKeys.add(`card:${card.id}`)
    questionLines.push(`- [${card.id}] ${q}`)
    if (questionLines.length >= MAX_HANDOFF_QUESTIONS) break
  }
  if (questionLines.length < MAX_HANDOFF_QUESTIONS) {
    for (const item of opts.openAttention) {
      if (item.kind !== 'question') continue
      const relatedCardId =
        (typeof item.payload?.taskCardId === 'string' ? item.payload.taskCardId : undefined) ??
        item.relatedId
      if (relatedCardId && seenQuestionKeys.has(`card:${relatedCardId}`)) continue
      const q = toSingleLine(item.summary || item.title, 200)
      if (!q) continue
      questionLines.push(`- [${item.id}] ${q}`)
      if (questionLines.length >= MAX_HANDOFF_QUESTIONS) break
    }
  }
  if (questionLines.length === 0) {
    questionLines.push('- None.')
  }

  const lastConclusion = normalizedConclusions[normalizedConclusions.length - 1]
  const baseSummary = `Segment #${Math.max(1, Math.floor(opts.segmentSeq))}: ${opts.activeCards.length} active task(s), ${opts.openAttention.length} open attention item(s)`
  const oneLine = toSingleLine(
    lastConclusion ? `${baseSummary}; latest: ${lastConclusion}` : `${baseSummary}.`,
    ONE_LINE_MAX_CHARS,
  )

  const markdown = [
    `# Steward Segment Handoff (Segment #${seqLabel})`,
    '',
    '## 1. Active & Waiting Task Cards',
    ...cardLines,
    '',
    '## 2. Open Attention Items',
    ...attentionLines,
    '',
    '## 3. Key Conclusions & Decisions',
    ...conclusionLines,
    '',
    '## 4. Open Questions',
    ...questionLines,
    '',
    '## 5. One-Line Summary',
    oneLine,
  ].join('\n')

  return { markdown, oneLine }
}

/** Build a bounded prompt instructing an LLM summarizer to generate the 5-section handoff note. */
export function buildHandoffPrompt(opts: {
  segmentSeq: number
  activeCards: TaskCard[]
  openAttention: AttentionItem[]
}): string {
  const baseline = buildDeterministicHandoff({
    segmentSeq: opts.segmentSeq,
    activeCards: opts.activeCards,
    openAttention: opts.openAttention,
    recentConclusions: [],
  })

  return [
    `Summarize Steward Segment #${Math.max(1, Math.floor(opts.segmentSeq))} for handoff into the next segment.`,
    'Keep the exact 5-section structure below, fill Section 3 with <= 8 key conclusions/decisions from the conversation, update Section 4 with any unresolved questions, and write Section 5 as a concise one-line summary.',
    '',
    baseline.markdown,
  ].join('\n')
}
