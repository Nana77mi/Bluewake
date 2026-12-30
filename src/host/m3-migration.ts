import fs from 'node:fs/promises'
import path from 'node:path'
import { sha256Hex } from '../shared/ids.js'
import type { MatterState, MemoryLayer } from '../shared/m3-schemas.js'
import type { TaskCardStatus } from '../shared/schemas.js'
import { appendTimelineEvent } from './activity-view.js'
import type { M3Store } from './m3-storage.js'
import type { MemoryEngine } from './memory-engine.js'
import type { DafeiyuStore } from './storage.js'
import { normalizeDailyTime, parseDailyTimeFromCron } from './time-utils.js'

export interface MigrationSummary {
  skipped: boolean
  importedMemories: number
  importedMatters: number
  carriedAllowlistCount: number
  m2SegmentsPreserved: number
}

export interface M2MarkdownContents {
  user?: string
  memory?: string
  habits?: string
}

export interface RunM2ToM3MigrationOptions {
  m2Store: DafeiyuStore
  m3Store: M3Store
  memoryEngine: MemoryEngine
  readM2MarkdownFiles?: () => Promise<M2MarkdownContents>
  now?: () => number
}

interface ParsedMarkdownEntry {
  text: string
  section?: string
}

const STARTER_HEADINGS = new Set([
  'user profile',
  'long-term memory',
  'user habits',
])

const BULLET_PREFIX_RE = /^(?:[-*•]|\d+[.)])\s+/
const HORIZONTAL_RULE_RE = /^[-*_]{3,}$/
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const MAX_TITLE_CHARS = 60
const MAX_SUMMARY_CHARS = 500
const SAFE_ID_CHAR_RE = /[^a-zA-Z0-9_-]/g

function mapTaskStatusToMatterState(status: TaskCardStatus): MatterState {
  if (status === 'blocked' || status === 'failed') return 'blocked'
  if (status === 'waiting_human' || status === 'waiting_watch') return 'waiting_external'
  return 'active'
}

function clipTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= MAX_TITLE_CHARS) return oneLine
  return `${oneLine.slice(0, MAX_TITLE_CHARS - 3).trimEnd()}...`
}

function clipSummary(text: string): string {
  const clean = text.trim()
  if (clean.length <= MAX_SUMMARY_CHARS) return clean
  return `${clean.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd()}...`
}

/**
 * Parse non-empty bullet and prose entries from an M2 Markdown memory file
 * while ignoring empty lines, horizontal rules, HTML comments, and starter headings.
 */
export function parseM2MarkdownEntries(markdown: string | undefined): ParsedMarkdownEntry[] {
  if (!markdown || !markdown.trim()) return []
  const stripped = markdown.replace(HTML_COMMENT_RE, '')
  const lines = stripped.split(/\r?\n/)
  const entries: ParsedMarkdownEntry[] = []
  let currentSection: string | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || HORIZONTAL_RULE_RE.test(trimmed)) continue

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/)
    if (headingMatch?.[1]) {
      const headingText = headingMatch[1].trim()
      if (STARTER_HEADINGS.has(headingText.toLowerCase())) {
        currentSection = undefined
      } else {
        currentSection = headingText
      }
      continue
    }

    const withoutBullet = BULLET_PREFIX_RE.test(trimmed)
      ? trimmed.replace(BULLET_PREFIX_RE, '').trim()
      : trimmed
    if (!withoutBullet) continue

    entries.push({
      text: withoutBullet,
      ...(currentSection ? { section: currentSection } : {}),
    })
  }

  return entries
}

/**
 * Check read-only whether any legacy M2 state or non-empty M2 Markdown memory exists.
 */
export async function hasLegacyM2State(m2Store: DafeiyuStore): Promise<boolean> {
  if (m2Store.getMeta().onboarded) return true
  if (m2Store.table('segments').list().length > 0) return true
  if (m2Store.table('task_cards').list().length > 0) return true

  const files = await Promise.all([
    m2Store.readRelativeFile('memory/USER.md').catch(() => null),
    m2Store.readRelativeFile('memory/MEMORY.md').catch(() => null),
    m2Store.readRelativeFile('memory/HABITS.md').catch(() => null),
  ])
  return files.some((content) => parseM2MarkdownEntries(content ?? undefined).length > 0)
}

/**
 * Strictly read-only, one-shot, idempotent M2 -> M3 migration.
 * Never modifies or deletes any `dafeiyu_v1` record or M2 Markdown file.
 */
export async function runIdempotentM2ToM3Migration(
  opts: RunM2ToM3MigrationOptions,
): Promise<MigrationSummary> {
  const m2SegmentsPreserved = opts.m2Store.table('segments').list().length
  const meta = opts.m3Store.getCompanionMeta()
  if (meta.migratedFromM2At) {
    return {
      skipped: true,
      importedMemories: 0,
      importedMatters: 0,
      carriedAllowlistCount: 0,
      m2SegmentsPreserved,
    }
  }

  const nowMs = (opts.now ?? (() => Date.now()))()
  const nowIso = new Date(nowMs).toISOString()

  const readFiles =
    opts.readM2MarkdownFiles ??
    (async (): Promise<M2MarkdownContents> => {
      const [user, memory, habits] = await Promise.all([
        opts.m2Store.readRelativeFile('memory/USER.md').catch(() => null),
        opts.m2Store.readRelativeFile('memory/MEMORY.md').catch(() => null),
        opts.m2Store.readRelativeFile('memory/HABITS.md').catch(() => null),
      ])
      return {
        ...(user !== null ? { user } : {}),
        ...(memory !== null ? { memory } : {}),
        ...(habits !== null ? { habits } : {}),
      }
    })

  const md = await readFiles()
  const sources: Array<{
    key: 'user' | 'memory' | 'habits'
    layer: MemoryLayer
    defaultCategory: string
    sourceRef: string
    content: string | undefined
  }> = [
    {
      key: 'user',
      layer: 'user',
      defaultCategory: 'preference',
      sourceRef: 'm2:USER.md',
      content: md.user,
    },
    {
      key: 'habits',
      layer: 'user',
      defaultCategory: 'habit',
      sourceRef: 'm2:HABITS.md',
      content: md.habits,
    },
    {
      key: 'memory',
      layer: 'project',
      defaultCategory: 'memory',
      sourceRef: 'm2:MEMORY.md',
      content: md.memory,
    },
  ]

  let importedMemories = 0
  for (const src of sources) {
    const entries = parseM2MarkdownEntries(src.content)
    for (const entry of entries) {
      const digest = sha256Hex(`${src.key}:${entry.section ?? ''}:${entry.text.toLowerCase()}`).slice(0, 12)
      const res = await opts.memoryEngine.writeMemory({
        layer: src.layer,
        canonicalKey: `m2:${src.key}:${digest}`,
        title: clipTitle(entry.text),
        summary: clipSummary(entry.text),
        content: entry.text,
        category: entry.section ?? src.defaultCategory,
        sourceKind: 'm2_migration',
        sourceRef: src.sourceRef,
        observedAt: nowIso,
        confidence: 0.9,
        userConfirmed: true,
      })
      if (res.action === 'created') {
        importedMemories += 1
      }
    }
  }

  const existingMatters = opts.m3Store.table('matters').list()
  const linkedCardIds = new Set<string>()
  for (const m of existingMatters) {
    for (const cardId of m.linkedTaskCardIds) {
      linkedCardIds.add(cardId)
    }
  }

  let importedMatters = 0
  const m2Cards = opts.m2Store
    .table('task_cards')
    .list()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  for (const card of m2Cards) {
    if (card.status === 'done' || card.status === 'cancelled') continue
    if (linkedCardIds.has(card.id)) continue

    const safeCardId = card.id.replace(SAFE_ID_CHAR_RE, '_')
    const matterId = `mtr_m2_${safeCardId}`
    if (opts.m3Store.table('matters').get(matterId)) {
      linkedCardIds.add(card.id)
      continue
    }

    await opts.memoryEngine.upsertMatter({
      id: matterId,
      title: card.title,
      summary: card.description?.trim() || card.progressNote?.trim() || card.title,
      state: mapTaskStatusToMatterState(card.status),
      ...(card.cwd ? { targetWorkspace: card.cwd } : {}),
      ...(card.progressNote?.trim() ? { nextStep: card.progressNote.trim() } : {}),
      linkedTaskCardIds: [card.id],
      linkedSourceRefs: [card.sourceRef || 'm2:task_card'],
      lastActivityAt: card.updatedAt || card.createdAt || nowIso,
    })
    linkedCardIds.add(card.id)
    importedMatters += 1
  }

  const carriedAllowlistCount = opts.m2Store.getSettings().allowlistRoots.length

  await opts.m3Store.updateCompanionMeta((cur) => ({
    ...cur,
    migratedFromM2At: nowIso,
  }))

  return {
    skipped: false,
    importedMemories,
    importedMatters,
    carriedAllowlistCount,
    m2SegmentsPreserved,
  }
}

export interface LegacyWatcherFileSummary {
  id: string
  name: string
  mode: 'off' | 'observe' | 'auto'
  templateId?: string
  scheduleKind?: string
  scheduleExpression?: string
}

export interface LegacyWatchersAndSinksAuditResult {
  skipped: boolean
  migratedDailyRecapCommitmentId?: string
  migratedDailyRecapState?: 'active' | 'paused'
  detectedWatchers: LegacyWatcherFileSummary[]
  detectedSinkConnections: Array<{ id: string; sinkId: string; label: string; enabled: boolean }>
  noticeRecorded: boolean
}

export interface AuditLegacyWatchersAndSinksOptions {
  m2Store: DafeiyuStore
  m3Store: M3Store
  memoryEngine: MemoryEngine
  language?: 'zh' | 'en'
  now?: () => number
}

async function readLegacyWatcherSummaries(watchersDir: string): Promise<LegacyWatcherFileSummary[]> {
  let entries: Array<{ name: string; isDirectory(): boolean }>
  try {
    entries = await fs.readdir(watchersDir, { withFileTypes: true })
  } catch {
    return []
  }

  const out: LegacyWatcherFileSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const cfgPath = path.join(watchersDir, entry.name, 'watcher.json')
    try {
      const raw = await fs.readFile(cfgPath, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : entry.name
      const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : id
      const mode =
        parsed.mode === 'auto' || parsed.mode === 'observe' || parsed.mode === 'off'
          ? parsed.mode
          : 'off'
      const schedule =
        parsed.schedule && typeof parsed.schedule === 'object'
          ? (parsed.schedule as Record<string, unknown>)
          : undefined
      out.push({
        id,
        name,
        mode,
        ...(typeof parsed.templateId === 'string' ? { templateId: parsed.templateId } : {}),
        ...(typeof schedule?.kind === 'string' ? { scheduleKind: schedule.kind } : {}),
        ...(typeof schedule?.expression === 'string'
          ? { scheduleExpression: schedule.expression }
          : {}),
      })
    } catch {
      // Ignore unreadable or non-JSON legacy watcher entries without modifying disk.
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Strictly read-only, one-shot, idempotent audit & explicit migration of legacy on-disk
 * `$DSH_HOME/dafeiyu/watchers/*\/watcher.json` and `dafeiyu_v1.sink_connections`.
 *
 * Policy:
 * - Never deletes or mutates legacy watcher files or `dafeiyu_v1` records.
 * - Migrates `daily-recap` (`mode: 'auto'` -> `'active'`, `mode: 'observe'` -> `'paused'`)
 *   into a native `daily_recap` commitment so user-expected daily summaries are preserved
 *   without ever silently activating an observe-only or unauthorized schedule.
 * - Emits one jargon-free Timeline notice whenever non-off legacy watchers or sink connections
 *   (e.g. Webhook / Markdown Export) are detected so retired integrations never silently vanish.
 */
export async function auditAndMigrateLegacyWatchersAndSinks(
  opts: AuditLegacyWatchersAndSinksOptions,
): Promise<LegacyWatchersAndSinksAuditResult> {
  const meta = opts.m3Store.getCompanionMeta()
  if (meta.legacyWatchersNoticedAt) {
    return {
      skipped: true,
      detectedWatchers: [],
      detectedSinkConnections: [],
      noticeRecorded: false,
    }
  }

  const nowMs = (opts.now ?? (() => Date.now()))()
  const nowIso = new Date(nowMs).toISOString()
  const lang = opts.language ?? opts.m2Store.getSettings().language ?? 'zh'

  const detectedWatchers = await readLegacyWatcherSummaries(opts.m2Store.paths.watchersDir)
  const detectedSinkConnections = opts.m2Store
    .table('sink_connections')
    .list()
    .map((s) => ({
      id: s.id,
      sinkId: s.sinkId,
      label: s.label,
      enabled: s.enabled !== false,
    }))

  const activeOrObserveWatchers = detectedWatchers.filter((w) => w.mode !== 'off')
  let migratedDailyRecapCommitmentId: string | undefined
  let migratedDailyRecapState: 'active' | 'paused' | undefined
  const detailParts: string[] = []

  const dailyWatcher = activeOrObserveWatchers.find(
    (w) => w.id === 'daily-recap' || w.templateId === 'daily-recap',
  )
  if (dailyWatcher) {
    const dailyTime =
      parseDailyTimeFromCron(dailyWatcher.scheduleExpression) ??
      normalizeDailyTime(opts.m2Store.getSettings().dailyRecapTime) ??
      '22:00'
    const desiredState: 'active' | 'paused' = dailyWatcher.mode === 'auto' ? 'active' : 'paused'
    const existingDaily = opts.m3Store
      .table('commitments')
      .list()
      .find(
        (c) =>
          (c.state === 'active' || c.state === 'paused') &&
          (c.kind === 'daily_recap' || c.triggerSpec.linkedWatcherId === 'daily-recap'),
      )

    if (!existingDaily) {
      const statement =
        lang === 'en'
          ? `Summarize today's work every day at ${dailyTime}`
          : `每天 ${dailyTime} 帮我总结今天的工作`
      const conditionSummary =
        lang === 'en'
          ? `Daily work recap at ${dailyTime} across consented tools`
          : `每天 ${dailyTime} 汇总已授权工具里的当日工作进展与待办`
      const created = await opts.memoryEngine.upsertCommitment({
        id: 'cmt_m2_daily_recap',
        actor: 'user_asked',
        statement,
        kind: 'daily_recap',
        state: desiredState,
        actionPolicy: 'notify_only',
        triggerSpec: {
          conditionSummary,
          dailyTime,
          linkedWatcherId: dailyWatcher.id,
        },
      })
      migratedDailyRecapCommitmentId = created.id
      migratedDailyRecapState = desiredState
    } else {
      migratedDailyRecapCommitmentId = existingDaily.id
      migratedDailyRecapState = existingDaily.state === 'active' ? 'active' : 'paused'
    }

    detailParts.push(
      desiredState === 'active'
        ? lang === 'en'
          ? `Migrated your daily ${dailyTime} work recap into an active follow-up.`
          : `已将原有每天 ${dailyTime} 的每日回顾保留为自动跟进。`
        : lang === 'en'
          ? `Found a daily ${dailyTime} recap config (observe-only) and kept it paused — resume anytime or ask in chat.`
          : `检测到原有每天 ${dailyTime} 的每日回顾配置（原为观察模式），已保留为暂停状态，随时可点击恢复或在对话中重新开启。`,
    )
  }

  const dotWatcher = activeOrObserveWatchers.find(
    (w) => w.id === 'dot-companion' || w.templateId === 'dot-companion',
  )
  if (dotWatcher) {
    detailParts.push(
      lang === 'en'
        ? 'Background companion checks are now managed directly in Customize.'
        : '原有的定时伴侣留意规则现已统一由「自定义」里的后台持续留意控制。',
    )
  }

  const otherWatchers = activeOrObserveWatchers.filter(
    (w) => w !== dailyWatcher && w !== dotWatcher,
  )
  if (otherWatchers.length > 0) {
    const names = otherWatchers.map((w) => w.name).join('、')
    detailParts.push(
      lang === 'en'
        ? `Legacy custom watch rules (${names}) no longer auto-run; ask me in chat to recreate any ongoing follow-ups (original files remain on disk).`
        : `旧版自定义关注规则（${names}）不再自动运行，需要继续跟进可直接用自然语言告诉我（原文件均已完整保留）。`,
    )
  }

  const retiredSinks = detectedSinkConnections.filter(
    (s) => s.enabled && (s.sinkId === 'webhook' || s.sinkId === 'markdown-export'),
  )
  if (retiredSinks.length > 0) {
    const labels = retiredSinks.map((s) => `${s.label} (${s.sinkId})`).join('、')
    detailParts.push(
      lang === 'en'
        ? `Retired external export/push targets (${labels}) are no longer executed automatically; configure the optional local Markdown knowledge base in Customize if needed.`
        : `已退役的外部推送或自动导出配置（${labels}）不再自动执行；如需沉淀本地笔记可在「自定义 → 外部知识库」中按需配置。`,
    )
  }

  let noticeRecorded = false
  if (detailParts.length > 0) {
    await appendTimelineEvent(
      opts.m3Store,
      {
        kind: 'catchup_completed',
        title:
          lang === 'en'
            ? 'Previous scheduled configurations reviewed'
            : '已完成原有定时配置的无损整理',
        detail: detailParts.join(' '),
        sourceLabel: lang === 'en' ? 'Config migration' : '配置迁移',
        ...(migratedDailyRecapCommitmentId
          ? { commitmentId: migratedDailyRecapCommitmentId }
          : {}),
        notifiedUser: false,
        createdAt: nowIso,
      },
      nowMs,
    )
    noticeRecorded = true
  }

  await opts.m3Store.updateCompanionMeta((cur) => ({
    ...cur,
    legacyWatchersNoticedAt: nowIso,
  }))

  return {
    skipped: false,
    ...(migratedDailyRecapCommitmentId ? { migratedDailyRecapCommitmentId } : {}),
    ...(migratedDailyRecapState ? { migratedDailyRecapState } : {}),
    detectedWatchers,
    detectedSinkConnections,
    noticeRecorded,
  }
}
