import { M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import {
  timelineEventSchema,
  type CommitmentItem,
  type CommitmentReminderPolicy,
  type CompanionCard,
  type MatterItem,
  type MatterState,
  type SilentReason,
  type TimelineEvent,
} from '../shared/m3-schemas.js'
import { formatDateInTimezone } from './budget.js'
import type { M3Store } from './m3-storage.js'
import { computeNextDailyOccurrenceMs, isInQuietHours } from './time-utils.js'

export interface FollowUpViewItem {
  id: string
  kind: 'commitment' | 'matter'
  linkedMatterId?: string
  title: string
  status: 'active' | 'paused' | 'waiting_external' | 'blocked' | 'snoozed'
  checkIntervalMinutes: number
  dailyTime?: string
  scopeLabel: string
  conditionSummary: string
  lastCheckedAt?: string
  nextCheckAt?: string
  nextCheckInQuietHours: boolean
  lastCheckOutcome?: string
  lastSilentReason?: SilentReason
  reminderPolicy?: CommitmentReminderPolicy
  technicalDetails?: {
    lastDurationMs?: number
    thinkCalled?: boolean
    tokensUsed?: number
    gateCode?: string
  }
}

export interface TimelineDisplayItem {
  id: string
  kind: TimelineEvent['kind'] | 'quiet_check_aggregate'
  title: string
  detail?: string
  sourceLabel: string
  createdAt: string
  notifiedUser: boolean
  silentReason?: SilentReason
  aggregatedCount?: number
  aggregatedTimes?: string[]
}

export interface ActivityViewPayload {
  followUps: FollowUpViewItem[]
  standaloneMatters: FollowUpViewItem[]
  globalCheck: {
    enabled: boolean
    intervalMinutes: number
    lastCheckedAt?: string
    nextCheckAt?: string
    nextCheckInQuietHours: boolean
    lastOutcome?: string
    lastSilentReason?: SilentReason
    notifiedToday: number
    dailyMessageCap: number
  }
  timelineGroups: Array<{
    dayKey: 'today' | 'yesterday' | 'earlier'
    items: TimelineDisplayItem[]
  }>
}

const MS_PER_MINUTE = 60_000
const MS_PER_DAY = 86_400_000
const FUZZY_MERGE_THRESHOLD = 0.65
const BACKFILL_MAX_EVENTS = 20

const HAN_RUN_RE = /\p{Script=Han}+/gu
const ASCII_TOKEN_RE = /[a-z0-9]+/g
const BANNED_JARGON_RE =
  /\b0\s*Tokens?\b|本地预筛|\bStage(?:\s*\d+)?\b|\bTier(?:\s*\d+)?\b|\bSHA-?256\b|\bJaccard\b|\bWatcher\b|\bAgentKB\b|五层记忆|分段/i

const OPEN_MATTER_STATES = new Set<MatterState>([
  'active',
  'waiting_external',
  'blocked',
  'snoozed',
])

const MATTER_STATE_PRIORITY: Record<MatterState, number> = {
  blocked: 0,
  active: 1,
  waiting_external: 2,
  snoozed: 3,
  done: 4,
  dropped: 5,
}

const storeWriteChains = new WeakMap<M3Store, Promise<void>>()

function runSerialized<T>(m3Store: M3Store, fn: () => Promise<T>): Promise<T> {
  const prev = storeWriteChains.get(m3Store) ?? Promise.resolve()
  const op = prev.then(fn, fn)
  storeWriteChains.set(
    m3Store,
    op.then(
      () => undefined,
      () => undefined,
    ),
  )
  return op
}

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

function containsJargon(text: string): boolean {
  return BANNED_JARGON_RE.test(text)
}

function naturalOutcomeForSilentReason(
  reason: SilentReason | undefined,
  language: 'zh' | 'en',
): string {
  switch (reason) {
    case 'quiet_hours':
      return language === 'en' ? 'Deferred during quiet hours' : '免打扰时段内已暂缓提醒'
    case 'daily_message_cap':
      return language === 'en' ? 'Daily notification limit reached' : '已达到今日提醒上限'
    case 'cooldown':
    case 'below_contact_threshold':
      return language === 'en' ? 'Checked quietly, no urgent updates' : '已查看，暂无需要打扰的变化'
    case 'false_alarm_verified':
      return language === 'en' ? 'Checked and verified no action needed' : '已核实，无需打扰'
    case 'budget_capped':
    case 'passive_lease':
      return language === 'en' ? 'Routine background check paused' : '后台检查已顺延'
    case 'no_new_signals':
    default:
      return language === 'en' ? 'Checked, no new issues found' : '例行查看，无异常变化'
  }
}

function sanitizeOutcome(
  raw: string | undefined,
  silentReason: SilentReason | undefined,
  language: 'zh' | 'en',
): string | undefined {
  if (!raw) return undefined
  const cleaned = cleanText(raw)
  if (!cleaned) return undefined
  if (containsJargon(cleaned)) {
    return naturalOutcomeForSilentReason(silentReason, language)
  }
  return cleaned
}

function sanitizeSourceLabel(raw: string | undefined, language: 'zh' | 'en'): string {
  const cleaned = raw ? cleanText(raw) : ''
  if (!cleaned || containsJargon(cleaned)) {
    return language === 'en' ? 'Background check' : '后台检查'
  }
  return cleaned
}

function sanitizeTimelineTitle(
  event: TimelineEvent,
  language: 'zh' | 'en',
): string {
  const cleaned = cleanText(event.title)
  if (cleaned && !containsJargon(cleaned)) {
    return cleaned
  }
  if (event.kind === 'check_completed_quiet') {
    return naturalOutcomeForSilentReason(event.silentReason, language)
  }
  if (event.kind === 'proactive_deferred') {
    return naturalOutcomeForSilentReason(event.silentReason ?? 'quiet_hours', language)
  }
  if (event.kind === 'proactive_finding') {
    return language === 'en' ? 'Found a new update' : '发现一条新动态'
  }
  return language === 'en' ? 'Background activity' : '后台动态'
}

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = new Set<string>()
  const lower = text.toLowerCase()

  for (const match of lower.matchAll(ASCII_TOKEN_RE)) {
    tokens.add(match[0])
  }

  for (const match of lower.matchAll(HAN_RUN_RE)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.add(run)
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2))
      }
    }
  }

  return tokens
}

function computeJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const tok of a) {
    if (b.has(tok)) intersection += 1
  }
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

function normalizeWorkspace(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const slashNorm = trimmed.replace(/\\/g, '/')
  const stripped = slashNorm.length > 1 ? slashNorm.replace(/\/+$/, '') : slashNorm
  return stripped.toLowerCase()
}

function sameProjectOrWorkspace(commitment: CommitmentItem, matter: MatterItem): boolean {
  const cProj = commitment.projectId?.trim().toLowerCase()
  const mProj = matter.projectId?.trim().toLowerCase()
  if (cProj && mProj && cProj === mProj) {
    return true
  }

  const cWs = normalizeWorkspace(
    commitment.targetWorkspace ?? commitment.triggerSpec.probe?.targetWorkspace,
  )
  const mWs = normalizeWorkspace(matter.targetWorkspace)
  return Boolean(cWs && mWs && cWs === mWs)
}

function commitmentMatterSimilarity(commitment: CommitmentItem, matter: MatterItem): number {
  const stmtTokens = tokenizeForSimilarity(commitment.statement)
  const titleTokens = tokenizeForSimilarity(matter.title)
  const combinedTokens = tokenizeForSimilarity(`${matter.title} ${matter.summary}`)
  return Math.max(
    computeJaccard(stmtTokens, titleTokens),
    computeJaccard(stmtTokens, combinedTokens),
  )
}

function extractWorkspaceName(raw?: string): string | undefined {
  if (!raw) return undefined
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!cleaned) return undefined
  const idx = cleaned.lastIndexOf('/')
  return idx >= 0 ? cleaned.slice(idx + 1) || cleaned : cleaned
}

function buildScopeLabel(
  opts: {
    targetWorkspace?: string
    projectId?: string
    fallbackWorkspace?: string
    fallbackProjectId?: string
  },
  language: 'zh' | 'en',
): string {
  const wsName =
    extractWorkspaceName(opts.targetWorkspace) ?? extractWorkspaceName(opts.fallbackWorkspace)
  if (wsName) return wsName
  const project = opts.projectId?.trim() || opts.fallbackProjectId?.trim()
  if (project) return project
  return language === 'en' ? 'Current workspace' : '当前工作区'
}

function previousCalendarDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  if (!y || !m || !d) return dateStr
  const prev = new Date(Date.UTC(y, m - 1, d) - MS_PER_DAY)
  const yyyy = String(prev.getUTCFullYear()).padStart(4, '0')
  const mm = String(prev.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(prev.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function isRoutineQuietCheck(event: TimelineEvent): boolean {
  return event.kind === 'check_completed_quiet' && event.silentReason === 'no_new_signals'
}

function isAggregateCandidate(event: TimelineEvent): boolean {
  return isRoutineQuietCheck(event)
}

function parseIsoMs(iso?: string): number {
  if (!iso) return Number.NaN
  return Date.parse(iso)
}

/**
 * Compute the next scheduled check timestamp strictly from `intervalMinutes`.
 * Quiet hours NEVER defer checks — callers surface `nextCheckInQuietHours` separately.
 */
export function computeNextCheckAt(opts: {
  lastCheckedAt?: string
  intervalMinutes: number
  nowMs: number
}): string {
  const safeIntervalMin =
    Number.isFinite(opts.intervalMinutes) && opts.intervalMinutes > 0
      ? opts.intervalMinutes
      : 60
  const intervalMs = Math.round(safeIntervalMin * MS_PER_MINUTE)
  const lastMs = parseIsoMs(opts.lastCheckedAt)
  if (Number.isFinite(lastMs) && lastMs + intervalMs > opts.nowMs) {
    return new Date(lastMs + intervalMs).toISOString()
  }
  return new Date(opts.nowMs + intervalMs).toISOString()
}

/**
 * Append a `TimelineEvent` and enforce FIFO pruning by retention age (`<= 30` days)
 * and total count (`<= 200` events).
 */
export function appendTimelineEvent(
  m3Store: M3Store,
  event: Omit<TimelineEvent, 'id'>,
  nowMs?: number,
): Promise<TimelineEvent> {
  return runSerialized(m3Store, async () => {
    const effectiveNowMs = nowMs ?? Date.now()
    const created: TimelineEvent = timelineEventSchema.parse({
      ...event,
      id: createId('evt', effectiveNowMs),
    })

    const table = m3Store.table('timeline_events')
    await table.put(created.id, created)

    const cutoffMs = effectiveNowMs - M3_DEFAULTS.timelineRetentionDays * MS_PER_DAY
    const all = table.list()
    const valid: Array<{ event: TimelineEvent; ts: number }> = []
    const toDelete: string[] = []

    for (const item of all) {
      const ts = parseIsoMs(item.createdAt)
      if (!Number.isFinite(ts) || ts < cutoffMs) {
        toDelete.push(item.id)
      } else {
        valid.push({ event: item, ts })
      }
    }

    if (valid.length > M3_DEFAULTS.timelineMaxEvents) {
      valid.sort((a, b) => {
        if (b.ts !== a.ts) return b.ts - a.ts
        return b.event.id.localeCompare(a.event.id)
      })
      for (const overflow of valid.slice(M3_DEFAULTS.timelineMaxEvents)) {
        toDelete.push(overflow.event.id)
      }
    }

    for (const id of toDelete) {
      await table.delete(id)
    }

    return created
  })
}

function buildCommitmentBackfillEvent(c: CommitmentItem): TimelineEvent {
  const statement = cleanText(c.statement)
  let kind: TimelineEvent['kind'] = 'commitment_created'
  let title = `已开始持续跟进：${statement}`
  let createdAt = c.createdAt

  if (c.state === 'paused') {
    kind = 'commitment_paused'
    title = `已暂停跟进：${statement}`
    createdAt = c.updatedAt
  } else if (c.state === 'fulfilled' || c.state === 'cancelled' || c.state === 'expired') {
    kind = 'commitment_ended'
    title = `已结束跟进：${statement}`
    createdAt = c.updatedAt
  }

  return timelineEventSchema.parse({
    id: `backfill_cmt_${c.id}`,
    kind,
    title: containsJargon(title) ? '持续跟进事项已更新' : title,
    sourceLabel: '来自这段对话',
    commitmentId: c.id,
    matterId: c.matterId,
    notifiedUser: true,
    createdAt,
  })
}

function buildMatterBackfillEvent(m: MatterItem): TimelineEvent {
  const titleText = cleanText(m.title)
  const isClosed = m.state === 'done' || m.state === 'dropped'
  const kind: TimelineEvent['kind'] = isClosed ? 'commitment_ended' : 'commitment_created'
  const title = isClosed ? `事项已结束：${titleText}` : `已记录跟进事项：${titleText}`

  return timelineEventSchema.parse({
    id: `backfill_mat_${m.id}`,
    kind,
    title: containsJargon(title) ? '跟进事项已记录' : title,
    detail: m.summary && !containsJargon(m.summary) ? cleanText(m.summary) : undefined,
    sourceLabel: '来自这段对话',
    matterId: m.id,
    notifiedUser: true,
    createdAt: isClosed ? m.updatedAt : m.createdAt,
  })
}

function buildCardBackfillEvent(card: CompanionCard): TimelineEvent {
  const isTask = Boolean(card.taskCardId || card.taskRunId || card.kind.includes('task'))
  const kind: TimelineEvent['kind'] = isTask
    ? card.status === 'resolved'
      ? 'task_finished'
      : 'task_dispatched'
    : 'proactive_finding'
  const rawTitle = cleanText(card.title)
  const rawDetail = cleanText(card.summary)

  return timelineEventSchema.parse({
    id: `backfill_card_${card.id}`,
    kind,
    title: rawTitle && !containsJargon(rawTitle) ? rawTitle : '收到一条新动态',
    detail: rawDetail && !containsJargon(rawDetail) ? rawDetail : undefined,
    sourceLabel: '后台检查',
    commitmentId: card.commitmentId,
    matterId: card.matterId,
    notifiedUser: true,
    createdAt: card.createdAt,
  })
}

/**
 * Deterministically backfill up to 20 recent timeline nodes from existing commitments,
 * unlinked matters, and companion cards when `timeline_events` is empty.
 */
export function ensureTimelineBackfilled(m3Store: M3Store): Promise<number> {
  return runSerialized(m3Store, async () => {
    const table = m3Store.table('timeline_events')
    if (table.list().length > 0) {
      return 0
    }

    const commitments = m3Store.table('commitments').list()
    const matters = m3Store.table('matters').list()
    const cards = m3Store.table('companion_cards').list()

    const coveredMatterIds = new Set<string>()
    for (const c of commitments) {
      if (c.matterId) coveredMatterIds.add(c.matterId)
    }

    const candidates: TimelineEvent[] = []
    for (const c of commitments) {
      candidates.push(buildCommitmentBackfillEvent(c))
    }
    for (const m of matters) {
      if (coveredMatterIds.has(m.id) || m.linkedCommitmentIds.length > 0) {
        continue
      }
      candidates.push(buildMatterBackfillEvent(m))
    }
    for (const card of cards) {
      candidates.push(buildCardBackfillEvent(card))
    }

    if (candidates.length === 0) {
      return 0
    }

    candidates.sort((a, b) => {
      const diff = parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt)
      if (Number.isFinite(diff) && diff !== 0) return diff
      return a.id.localeCompare(b.id)
    })

    const selected = candidates.slice(0, BACKFILL_MAX_EVENTS)
    for (const ev of selected) {
      await table.put(ev.id, ev)
    }

    return selected.length
  })
}

function resolveCommitmentLinks(
  activeCommitments: readonly CommitmentItem[],
  allMatters: readonly MatterItem[],
  openMatters: readonly MatterItem[],
): {
  linkedMatterMap: Map<string, MatterItem>
  consumedOpenMatterIds: Set<string>
} {
  const matterById = new Map(allMatters.map((m) => [m.id, m]))
  const linkedMatterMap = new Map<string, MatterItem>()
  const consumedOpenMatterIds = new Set<string>()

  // Pass 1: explicit links via commitment.matterId or matter.linkedCommitmentIds
  for (const c of activeCommitments) {
    let matched: MatterItem | undefined
    if (c.matterId) {
      matched = matterById.get(c.matterId)
    }
    if (!matched) {
      matched =
        openMatters.find(
          (m) => !consumedOpenMatterIds.has(m.id) && m.linkedCommitmentIds.includes(c.id),
        ) ?? openMatters.find((m) => m.linkedCommitmentIds.includes(c.id))
    }
    if (matched) {
      linkedMatterMap.set(c.id, matched)
      if (OPEN_MATTER_STATES.has(matched.state)) {
        consumedOpenMatterIds.add(matched.id)
      }
    }
  }

  const activeCommitmentIds = new Set(activeCommitments.map((c) => c.id))

  // Pass 2: fuzzy fallback within same projectId or normalized targetWorkspace
  for (const c of activeCommitments) {
    if (linkedMatterMap.has(c.id)) continue

    let bestMatter: MatterItem | undefined
    let bestScore = -1
    for (const m of openMatters) {
      if (consumedOpenMatterIds.has(m.id)) continue
      if (m.linkedCommitmentIds.some((id) => activeCommitmentIds.has(id))) continue
      if (!sameProjectOrWorkspace(c, m)) continue

      const score = commitmentMatterSimilarity(c, m)
      if (score >= FUZZY_MERGE_THRESHOLD && score > bestScore) {
        bestScore = score
        bestMatter = m
      }
    }

    if (bestMatter) {
      linkedMatterMap.set(c.id, bestMatter)
      consumedOpenMatterIds.add(bestMatter.id)
    }
  }

  return { linkedMatterMap, consumedOpenMatterIds }
}

function buildTimelineGroups(
  events: readonly TimelineEvent[],
  timezone: string,
  nowMs: number,
  language: 'zh' | 'en',
): ActivityViewPayload['timelineGroups'] {
  const todayStr = formatDateInTimezone(nowMs, timezone)
  const yesterdayStr = previousCalendarDate(todayStr)

  // Group by user-local calendar date first so routine quiet checks aggregate strictly per day.
  const eventsByDate = new Map<string, TimelineEvent[]>()
  for (const ev of events) {
    const ms = parseIsoMs(ev.createdAt)
    const dateStr = Number.isFinite(ms) ? formatDateInTimezone(ms, timezone) : 'earlier'
    const bucket = eventsByDate.get(dateStr)
    if (bucket) {
      bucket.push(ev)
    } else {
      eventsByDate.set(dateStr, [ev])
    }
  }

  const dayBuckets: Record<'today' | 'yesterday' | 'earlier', TimelineDisplayItem[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  }

  for (const [dateStr, dayEvents] of eventsByDate.entries()) {
    const dayKey: 'today' | 'yesterday' | 'earlier' =
      dateStr === todayStr ? 'today' : dateStr === yesterdayStr ? 'yesterday' : 'earlier'

    const routineQuiet = dayEvents.filter(isAggregateCandidate)
    const otherEvents = dayEvents.filter((ev) => !isAggregateCandidate(ev))

    const toDisplayItem = (ev: TimelineEvent): TimelineDisplayItem => ({
      id: ev.id,
      kind: ev.kind,
      title: sanitizeTimelineTitle(ev, language),
      ...(ev.detail && !containsJargon(ev.detail) ? { detail: cleanText(ev.detail) } : {}),
      sourceLabel: sanitizeSourceLabel(ev.sourceLabel, language),
      createdAt: ev.createdAt,
      notifiedUser: ev.notifiedUser,
      ...(ev.silentReason ? { silentReason: ev.silentReason } : {}),
    })

    for (const ev of otherEvents) {
      dayBuckets[dayKey].push(toDisplayItem(ev))
    }

    if (routineQuiet.length >= 2) {
      const sortedQuiet = [...routineQuiet].sort(
        (a, b) => parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt),
      )
      const count = sortedQuiet.length
      const latestAt = sortedQuiet[0]!.createdAt
      dayBuckets[dayKey].push({
        id: `quiet_agg_${dateStr}`,
        kind: 'quiet_check_aggregate',
        title:
          language === 'en'
            ? `Checked ${count} times, no issues found`
            : `已例行查看 ${count} 次，均无异常`,
        sourceLabel: language === 'en' ? 'Routine check' : '例行查看',
        createdAt: latestAt,
        notifiedUser: false,
        silentReason: 'no_new_signals',
        aggregatedCount: count,
        aggregatedTimes: sortedQuiet.map((ev) => ev.createdAt),
      })
    } else if (routineQuiet.length === 1) {
      dayBuckets[dayKey].push(toDisplayItem(routineQuiet[0]!))
    }
  }

  const groups: ActivityViewPayload['timelineGroups'] = []
  for (const dayKey of ['today', 'yesterday', 'earlier'] as const) {
    const items = dayBuckets[dayKey]
    if (items.length === 0) continue
    items.sort((a, b) => {
      const diff = parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt)
      return Number.isFinite(diff) ? diff : 0
    })
    groups.push({ dayKey, items })
  }
  return groups
}

/**
 * Build the deduplicated, jargon-free activity view payload from `M3Store`,
 * merging linked/similar Commitment + Matter pairs, computing quiet-hours-independent
 * next check times, and collapsing same-day routine quiet checks.
 */
export function buildActivityView(
  m3Store: M3Store,
  opts: { timezone: string; nowMs?: number; language?: 'zh' | 'en' },
): ActivityViewPayload {
  const nowMs = opts.nowMs ?? Date.now()
  const timezone = opts.timezone || 'UTC'
  const language = opts.language ?? 'zh'

  const meta = m3Store.getCompanionMeta()
  const proactivityState = m3Store.getProactivityState()
  const allMatters = m3Store.table('matters').list()
  const allCommitments = m3Store.table('commitments').list()
  const timelineEvents = m3Store.table('timeline_events').list()

  const isQuietAt = (iso: string): boolean => {
    if (!meta.quietHoursEnabled) return false
    const ms = parseIsoMs(iso)
    if (!Number.isFinite(ms)) return false
    return isInQuietHours(meta.quietHours, timezone, ms)
  }

  const activeCommitments = allCommitments
    .filter((c) => c.state === 'active' || c.state === 'paused')
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === 'active' ? -1 : 1
      return parseIsoMs(b.updatedAt) - parseIsoMs(a.updatedAt)
    })

  const openMatters = allMatters.filter((m) => OPEN_MATTER_STATES.has(m.state))
  const { linkedMatterMap, consumedOpenMatterIds } = resolveCommitmentLinks(
    activeCommitments,
    allMatters,
    openMatters,
  )

  const followUps: FollowUpViewItem[] = activeCommitments.map((c) => {
    const linkedMatter = linkedMatterMap.get(c.id)
    const dailyTime =
      c.triggerSpec.dailyTime ?? (c.kind === 'daily_recap' ? '22:00' : undefined)
    const intervalMinutes =
      c.triggerSpec.reminderPolicy?.checkIntervalMinutes ??
      c.triggerSpec.checkIntervalMinutes ??
      (dailyTime ? 1440 : meta.checkIntervalMinutes)

    const status: 'active' | 'paused' = c.state === 'paused' ? 'paused' : 'active'
    let nextCheckAt: string | undefined
    if (status === 'active') {
      if (dailyTime) {
        const nextDailyMs = computeNextDailyOccurrenceMs(dailyTime, timezone, nowMs, {
          lastTriggeredDate: c.triggerSpec.lastTriggeredDate,
        })
        if (nextDailyMs !== null) {
          nextCheckAt = new Date(nextDailyMs).toISOString()
        }
      } else {
        nextCheckAt = computeNextCheckAt({
          lastCheckedAt: c.lastCheckedAt,
          intervalMinutes,
          nowMs,
        })
      }
    }
    const nextCheckInQuietHours = nextCheckAt ? isQuietAt(nextCheckAt) : false

    const rawTitle = linkedMatter?.title?.trim() || c.statement
    const title = cleanText(rawTitle)
    const conditionSummary = cleanText(c.triggerSpec.conditionSummary || c.statement)
    const lastCheckOutcome = sanitizeOutcome(c.lastCheckOutcome, c.lastSilentReason, language)

    return {
      id: c.id,
      kind: 'commitment',
      ...(linkedMatter ? { linkedMatterId: linkedMatter.id } : c.matterId ? { linkedMatterId: c.matterId } : {}),
      title,
      status,
      checkIntervalMinutes: intervalMinutes,
      ...(dailyTime ? { dailyTime } : {}),
      scopeLabel: buildScopeLabel(
        {
          targetWorkspace: c.targetWorkspace ?? c.triggerSpec.probe?.targetWorkspace,
          projectId: c.projectId,
          fallbackWorkspace: linkedMatter?.targetWorkspace,
          fallbackProjectId: linkedMatter?.projectId,
        },
        language,
      ),
      conditionSummary,
      ...(c.lastCheckedAt ? { lastCheckedAt: c.lastCheckedAt } : {}),
      ...(nextCheckAt ? { nextCheckAt } : {}),
      nextCheckInQuietHours,
      ...(lastCheckOutcome ? { lastCheckOutcome } : {}),
      ...(c.lastSilentReason ? { lastSilentReason: c.lastSilentReason } : {}),
      ...(c.triggerSpec.reminderPolicy ? { reminderPolicy: c.triggerSpec.reminderPolicy } : {}),
    }
  })

  const standaloneMatters: FollowUpViewItem[] = openMatters
    .filter((m) => !consumedOpenMatterIds.has(m.id))
    .sort((a, b) => {
      const prioDiff = MATTER_STATE_PRIORITY[a.state] - MATTER_STATE_PRIORITY[b.state]
      if (prioDiff !== 0) return prioDiff
      return parseIsoMs(b.lastActivityAt) - parseIsoMs(a.lastActivityAt)
    })
    .map((m) => ({
      id: m.id,
      kind: 'matter',
      title: cleanText(m.title),
      status: m.state as FollowUpViewItem['status'],
      checkIntervalMinutes: meta.checkIntervalMinutes,
      scopeLabel: buildScopeLabel(
        {
          targetWorkspace: m.targetWorkspace,
          projectId: m.projectId,
        },
        language,
      ),
      conditionSummary: cleanText(m.nextStep || m.waitingOn || m.summary || m.title),
      ...(m.lastSurfacedAt ?? m.lastActivityAt
        ? { lastCheckedAt: m.lastSurfacedAt ?? m.lastActivityAt }
        : {}),
      nextCheckInQuietHours: false,
    }))

  const globalEnabled = Boolean(meta.globalBgProactiveEnabled)
  let globalNextCheckAt: string | undefined
  if (globalEnabled) {
    const computedNext = computeNextCheckAt({
      lastCheckedAt: proactivityState.lastGlobalCheckAt,
      intervalMinutes: meta.checkIntervalMinutes,
      nowMs,
    })
    const storedNextMs = parseIsoMs(proactivityState.nextGlobalCheckAt)
    const computedNextMs = parseIsoMs(computedNext)
    if (Number.isFinite(storedNextMs) && storedNextMs > nowMs && storedNextMs <= computedNextMs) {
      globalNextCheckAt = proactivityState.nextGlobalCheckAt
    } else {
      globalNextCheckAt = computedNext
    }
  }

  const todayStr = formatDateInTimezone(nowMs, timezone)
  const globalLastOutcome = sanitizeOutcome(
    proactivityState.lastGlobalCheckOutcome,
    proactivityState.lastGlobalSilentReason,
    language,
  )

  return {
    followUps,
    standaloneMatters,
    globalCheck: {
      enabled: globalEnabled,
      intervalMinutes: meta.checkIntervalMinutes,
      ...(proactivityState.lastGlobalCheckAt
        ? { lastCheckedAt: proactivityState.lastGlobalCheckAt }
        : {}),
      ...(globalNextCheckAt ? { nextCheckAt: globalNextCheckAt } : {}),
      nextCheckInQuietHours: globalNextCheckAt ? isQuietAt(globalNextCheckAt) : false,
      ...(globalLastOutcome ? { lastOutcome: globalLastOutcome } : {}),
      ...(proactivityState.lastGlobalSilentReason
        ? { lastSilentReason: proactivityState.lastGlobalSilentReason }
        : {}),
      notifiedToday: proactivityState.proactiveNotificationsByDate[todayStr] ?? 0,
      dailyMessageCap: meta.dailyProactiveMessageCap,
    },
    timelineGroups: buildTimelineGroups(timelineEvents, timezone, nowMs, language),
  }
}
