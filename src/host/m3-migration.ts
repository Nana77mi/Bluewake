import { sha256Hex } from '../shared/ids.js'
import type { MatterState, MemoryLayer } from '../shared/m3-schemas.js'
import type { TaskCardStatus } from '../shared/schemas.js'
import type { M3Store } from './m3-storage.js'
import type { MemoryEngine } from './memory-engine.js'
import type { DafeiyuStore } from './storage.js'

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
