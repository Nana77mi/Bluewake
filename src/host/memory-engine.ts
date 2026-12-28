import { M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import {
  type CommitmentActionPolicy,
  type CommitmentActor,
  type CommitmentItem,
  type CommitmentKind,
  type CommitmentState,
  type CommitmentTriggerSpec,
  type MatterItem,
  type MatterState,
  type MemoryDistillTier,
  type MemoryKeyDecision,
  type MemoryKnownPitfall,
  type MemoryLayer,
  type MemoryProvenance,
  type MemoryRecord,
  type MemorySourceKind,
  type MemorySpeakerAttribution,
  type MemoryStatus,
  type SourceConsentState,
} from '../shared/m3-schemas.js'
import type { ActivityItem } from '../shared/schemas.js'
import type { M3Store } from './m3-storage.js'
import {
  classifyActivityForTier1,
  computeNormalizedContentHash,
  detectAmbiguousLockedShadowWrite,
  isNonProjectPathOrLabel,
  verifyNaturalLanguageLockedEdit,
  verifyNaturalLanguageTombstoneOverride,
} from './memory-governance.js'
import {
  buildCompanionSystemPrompt,
  formatBudgetedMattersCommitments,
  formatBudgetedProjectEpisodic,
  formatBudgetedUserMemories,
  formatBudgetedWikiSnippets,
} from './prompts.js'
import { compileRedactor } from './redaction.js'

export interface WikiSnippet {
  docPath: string
  title: string
  excerpt: string
  target?: string
}

export interface WikiBridgeLike {
  searchConfirmed(query: string, limit?: number): Promise<WikiSnippet[]>
}

export interface MemoryEngineOptions {
  m3Store: M3Store
  wikiBridge?: WikiBridgeLike
  getLanguage?: () => 'zh' | 'en'
  getTimezone?: () => string
  getAllowlistRoots?: () => readonly string[]
  customRedactionPatterns?: readonly string[]
  getCustomRedactionPatterns?: () => readonly string[] | undefined
  now?: () => number
}

/** Raised when an operation requires an `active` memory record but encounters another status. */
export class MemoryConflictError extends Error {
  readonly code: string

  constructor(message: string, code: string = 'memory_not_active') {
    super(message)
    this.name = 'MemoryConflictError'
    this.code = code
  }
}

/** Raised when a non-`user_edit` correction attempts to resurrect tombstoned memory content. */
export class MemoryTombstoneError extends MemoryConflictError {
  readonly action = 'rejected_tombstone' as const

  constructor(message: string) {
    super(message, 'memory_tombstoned')
    this.name = 'MemoryTombstoneError'
  }
}

export interface LockedMemoryCandidate {
  id: string
  title: string
  summary: string
}

/** Raised when `correctMemory` targets a `userLocked` record without host-verified override. */
export class MemoryLockedError extends Error {
  readonly code: 'needs_clarification' | 'skipped_user_locked'
  readonly action: 'needs_clarification' | 'skipped_user_locked'
  readonly lockedCandidates: LockedMemoryCandidate[]

  constructor(
    action: 'needs_clarification' | 'skipped_user_locked',
    message: string,
    lockedCandidates: LockedMemoryCandidate[] = [],
  ) {
    super(message)
    this.name = 'MemoryLockedError'
    this.code = action
    this.action = action
    this.lockedCandidates = lockedCandidates
  }
}

export interface WriteMemoryInput {
  id?: string
  layer: MemoryLayer
  canonicalKey?: string
  title: string
  summary: string
  content?: string
  category?: string
  projectId?: string
  aliases?: string[]
  rootPaths?: string[]
  keyDecisions?: MemoryKeyDecision[]
  knownPitfalls?: MemoryKnownPitfall[]
  kbDocRefs?: string[]
  importance?: 'low' | 'normal' | 'high'
  lastConversationThread?: string
  expiresAt?: string
  sourceKind: MemorySourceKind
  sourceRef: string
  observedAt?: string
  confidence?: number
  userConfirmed?: boolean
  allowOverrideTombstone?: boolean
  speakerAttribution?: MemorySpeakerAttribution
  distillTier?: MemoryDistillTier
  userLocked?: boolean
  contradictsMemoryId?: string
  latestUserUtterance?: string
  turnOrigin?: 'user' | 'system'
}

export interface WriteMemoryResult {
  action:
    | 'created'
    | 'merged'
    | 'superseded'
    | 'rejected_tombstone'
    | 'rejected_unconsented'
    | 'skipped_user_locked'
    | 'needs_clarification'
    | 'rejected_attribution'
  record: MemoryRecord | null
  lockedCandidates?: LockedMemoryCandidate[]
}

export interface ListMemoriesFilter {
  layer?: MemoryLayer
  status?: MemoryStatus
  projectId?: string
  query?: string
  limit?: number
}

export interface RecallQuery {
  text?: string
  projectId?: string
  layers?: MemoryLayer[]
  limit?: number
  includeWiki?: boolean
}

export interface RecallResult {
  memories: MemoryRecord[]
  byLayer: Record<MemoryLayer, MemoryRecord[]>
  matters: MatterItem[]
  commitments: CommitmentItem[]
  wikiSnippets: WikiSnippet[]
  budgeted: {
    user: string
    mattersCommitments: string
    projectEpisodic: string
    kb: string
  }
}

export interface UpsertMatterInput {
  id?: string
  title: string
  summary: string
  projectId?: string
  targetWorkspace?: string
  state?: MatterState
  waitingOn?: string
  nextStep?: string
  snoozeUntil?: string
  linkedTaskCardIds?: string[]
  linkedCommitmentIds?: string[]
  linkedSourceRefs?: string[]
  lastActivityAt?: string
  lastSurfacedAt?: string
}

export interface ListMattersFilter {
  state?: MatterState | MatterState[]
  projectId?: string
  limit?: number
}

export interface UpsertCommitmentInput {
  id?: string
  actor: CommitmentActor
  statement: string
  kind: CommitmentKind
  projectId?: string
  targetWorkspace?: string
  matterId?: string
  triggerSpec: CommitmentTriggerSpec
  state?: CommitmentState
  actionPolicy?: CommitmentActionPolicy
  lastCheckedAt?: string
}

export interface ListCommitmentsFilter {
  state?: CommitmentState | CommitmentState[]
  projectId?: string
  matterId?: string
  limit?: number
}

const EPISODIC_HIGH_DECAY_DAYS = 90
const MS_PER_DAY = 86_400_000
const DEFAULT_WIKI_LIMIT = 3
const DEFAULT_PER_LAYER_LIMITS: Record<MemoryLayer, number> = {
  user: 30,
  project: 30,
  matter: 20,
  commitment: 20,
  episodic: 20,
}
const PROMPT_LAYERS: MemoryLayer[] = ['user', 'project', 'episodic']
const ACTIVE_MATTER_STATES = new Set<MatterState>(['active', 'waiting_external', 'blocked', 'snoozed'])
const ACTIVE_COMMITMENT_STATES = new Set<CommitmentState>(['active', 'paused'])
const ABS_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\|^\//
const HAN_RUN_RE = /\p{Script=Han}+/gu
const ASCII_TOKEN_RE = /[a-z0-9]+/g
const MATTER_STATE_PRIORITY: Record<MatterState, number> = {
  blocked: 0,
  active: 1,
  waiting_external: 2,
  snoozed: 3,
  done: 4,
  dropped: 5,
}

const EXTERNAL_SESSION_SOURCE_KINDS = new Set<MemorySourceKind>([
  'codex_session',
  'agy_session',
  'dsh_session',
])

/**
 * Return true when an unlocked, unconfirmed memory derives solely from external session sources
 * whose explicit consent flag is currently revoked (`false`).
 */
export function isRevokedExternalOnlyMemory(
  record: MemoryRecord,
  sourceConsent: SourceConsentState,
): boolean {
  if (record.userLocked === true) return false
  if (!record.provenance || record.provenance.length === 0) return false
  if (record.provenance.some((p) => p.userConfirmed === true)) return false
  if (record.provenance.some((p) => !EXTERNAL_SESSION_SOURCE_KINDS.has(p.sourceKind))) {
    return false
  }
  return !record.provenance.some((p) => isSourceKindConsented(p.sourceKind, sourceConsent))
}

/** Check whether a `MemorySourceKind` is permitted under the user's explicit source consent. */
export function isSourceKindConsented(
  sourceKind: MemorySourceKind,
  consent: SourceConsentState,
): boolean {
  switch (sourceKind) {
    case 'dsh_session':
      return consent.dsh === true
    case 'codex_session':
      return consent.codex === true
    case 'agy_session':
      return consent.agy === true
    case 'github':
      return consent.github === true
    case 'companion_chat':
    case 'user_edit':
    case 'kb_import':
    case 'm2_migration':
      return true
  }
}

function mapActivitySourceToConsent(
  sourceId: string,
  consent: SourceConsentState,
): { consented: boolean; sourceKind: MemorySourceKind } {
  switch (sourceId) {
    case 'dsh':
      return { consented: consent.dsh === true, sourceKind: 'dsh_session' }
    case 'codex':
      return { consented: consent.codex === true, sourceKind: 'codex_session' }
    case 'agy':
      return { consented: consent.agy === true, sourceKind: 'agy_session' }
    case 'github':
      return { consented: consent.github === true, sourceKind: 'github' }
    case 'folder':
      return { consented: consent.folder === true, sourceKind: 'user_edit' }
    default:
      // Fail closed for unknown external sources.
      return { consented: false, sourceKind: 'user_edit' }
  }
}

/** Normalize a deduplication key cleanly without stripping CJK characters or colons. */
function normalizeCanonicalKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '-')
}

function slugifyProjectOrTitle(raw: string): string {
  const lowered = raw.trim().toLowerCase()
  const cleaned = lowered
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/[^a-z0-9\p{Script=Han}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || 'item'
}

/** Tokenize mixed ASCII + CJK text into lowercase word tokens and overlapping Han bigrams. */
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

function dedupeStrings(existing?: readonly string[], incoming?: readonly string[]): string[] | undefined {
  const set = new Set<string>()
  for (const val of existing ?? []) {
    const t = val.trim()
    if (t) set.add(t)
  }
  for (const val of incoming ?? []) {
    const t = val.trim()
    if (t) set.add(t)
  }
  return set.size > 0 ? Array.from(set) : undefined
}

function mergeProvenance(
  existing: readonly MemoryProvenance[],
  incoming: MemoryProvenance,
): { merged: MemoryProvenance[]; addedNewRef: boolean } {
  const keyOf = (p: MemoryProvenance) => `${p.sourceKind}::${p.sourceRef}`
  const incomingKey = keyOf(incoming)
  const out: MemoryProvenance[] = []
  let found = false

  for (const prev of existing) {
    if (keyOf(prev) === incomingKey) {
      found = true
      out.push({
        sourceKind: prev.sourceKind,
        sourceRef: prev.sourceRef,
        observedAt: prev.observedAt >= incoming.observedAt ? prev.observedAt : incoming.observedAt,
        confidence: Math.max(prev.confidence, incoming.confidence),
        userConfirmed: prev.userConfirmed || incoming.userConfirmed,
      })
    } else {
      out.push(prev)
    }
  }

  if (!found) {
    out.push(incoming)
  }
  return { merged: out, addedNewRef: !found }
}

function mergeById<T extends { id: string }>(
  existing?: readonly T[],
  incoming?: readonly T[],
): T[] | undefined {
  const map = new Map<string, T>()
  for (const item of existing ?? []) map.set(item.id, item)
  for (const item of incoming ?? []) map.set(item.id, item)
  return map.size > 0 ? Array.from(map.values()) : undefined
}

function emptyByLayer(): Record<MemoryLayer, MemoryRecord[]> {
  return {
    user: [],
    project: [],
    matter: [],
    commitment: [],
    episodic: [],
  }
}

function normalizeTitleForFingerprint(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ')
}

function computeRecordContentHashes(fields: {
  title: string
  summary: string
  content: string
}): string[] {
  const hashes = new Set<string>()
  for (const raw of [fields.title, fields.summary, fields.content]) {
    if (raw.trim().length > 0) {
      hashes.add(computeNormalizedContentHash(raw))
    }
  }
  return Array.from(hashes)
}

function findMatchingTombstones(
  allRecords: readonly MemoryRecord[],
  layer: MemoryLayer,
  incoming: {
    canonicalKeys: ReadonlySet<string>
    title: string
    summary: string
    content: string
  },
): MemoryRecord[] {
  const normalizedTitle = normalizeTitleForFingerprint(incoming.title)
  const contentHashSet = new Set(
    computeRecordContentHashes({
      title: incoming.title,
      summary: incoming.summary,
      content: incoming.content,
    }),
  )
  return allRecords.filter((rec) => {
    if (rec.status !== 'forgotten' || rec.tombstone !== true || rec.layer !== layer) {
      return false
    }
    if (incoming.canonicalKeys.has(rec.canonicalKey)) return true
    if (rec.tombstoneNormalizedTitle && rec.tombstoneNormalizedTitle === normalizedTitle) {
      return true
    }
    if (rec.tombstoneContentHashes?.some((h) => contentHashSet.has(h))) {
      return true
    }
    return false
  })
}

function projectLockedCandidate(rec: MemoryRecord): LockedMemoryCandidate {
  return { id: rec.id, title: rec.title, summary: rec.summary }
}

function narrowLockedCandidatesForTarget(
  target: MemoryRecord,
  allLockedInLayer: readonly MemoryRecord[],
): LockedMemoryCandidate[] {
  const targetCategory = target.category?.trim().toLowerCase()
  if (targetCategory) {
    return allLockedInLayer
      .filter((rec) => (rec.category?.trim().toLowerCase() ?? '') === targetCategory)
      .map(projectLockedCandidate)
  }
  return [projectLockedCandidate(target)]
}

function normalizeActivityForTier1(item: ActivityItem): ActivityItem {
  const rawProject = item.project?.trim() ?? ''
  const hasWorkspacePath =
    typeof item.metadata?.workspacePath === 'string' && item.metadata.workspacePath.trim().length > 0
  if (
    !hasWorkspacePath &&
    rawProject &&
    ABS_PATH_RE.test(rawProject) &&
    !isNonProjectPathOrLabel(rawProject) &&
    item.metadata?.isTranscriptLogPath !== true
  ) {
    return {
      ...item,
      metadata: {
        ...item.metadata,
        workspacePath: rawProject,
      },
    }
  }
  return item
}

/**
 * Standalone 5-layer long-term memory engine backed strictly by `dafeiyu_m3_v1`.
 * Enforces explicit data-source consent, secret redaction, exact + Jaccard deduplication,
 * supersede chains, tombstone forgetting, episodic decay, and dynamic budgeted prompt snapshots.
 */
export class MemoryEngine {
  private readonly m3Store: M3Store
  private readonly wikiBridge?: WikiBridgeLike
  private readonly getLanguage: () => 'zh' | 'en'
  private readonly getTimezone: () => string
  private readonly getAllowlistRoots?: () => readonly string[]
  private readonly now: () => number
  private readonly staticCustomRedactionPatterns?: readonly string[]
  private readonly getCustomRedactionPatterns?: () => readonly string[] | undefined
  private cachedPatternsKey: string | null = null
  private redactor: { redactText(input: string): string }
  private cachedWikiSnippets: WikiSnippet[] = []
  private wikiCacheEpoch = 0
  private cachedPromptSnapshot: string | null = null
  private cachedMetaSignature: string | null = null

  constructor(opts: MemoryEngineOptions) {
    this.m3Store = opts.m3Store
    this.wikiBridge = opts.wikiBridge
    this.getLanguage = opts.getLanguage ?? (() => 'zh')
    this.getTimezone = opts.getTimezone ?? (() => 'UTC')
    this.getAllowlistRoots = opts.getAllowlistRoots
    this.now = opts.now ?? (() => Date.now())
    this.staticCustomRedactionPatterns = opts.customRedactionPatterns
    this.getCustomRedactionPatterns = opts.getCustomRedactionPatterns
    this.redactor = compileRedactor(opts.customRedactionPatterns)
  }

  private getRedactor(): { redactText(input: string): string } {
    const patterns =
      this.getCustomRedactionPatterns?.() ?? this.staticCustomRedactionPatterns ?? []
    const key = JSON.stringify(patterns)
    if (key !== this.cachedPatternsKey) {
      this.redactor = compileRedactor(patterns)
      this.cachedPatternsKey = key
    }
    return this.redactor
  }

  private redactOptional(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    return this.getRedactor().redactText(value)
  }

  private computeMetaSignature(): string {
    const meta = this.m3Store.getCompanionMeta()
    const rootsSig = (this.getAllowlistRoots?.() ?? []).join('|')
    const stylePreset = meta.replyStyle?.preset ?? 'warm_concise'
    const styleNote = meta.replyStyle?.customNote ?? ''
    const c = meta.sourceConsent
    const consentSig = `${c.dsh ? 1 : 0}${c.codex ? 1 : 0}${c.agy ? 1 : 0}${c.github ? 1 : 0}${c.folder ? 1 : 0}`
    return `${meta.userDisplayName ?? ''}\0${this.getLanguage()}\0${this.getTimezone()}\0${rootsSig}\0${stylePreset}\0${styleNote}\0${consentSig}`
  }

  private buildSnapshotSync(opts?: {
    queryText?: string
    projectId?: string
    wikiSnippets?: WikiSnippet[]
  }): string {
    const meta = this.m3Store.getCompanionMeta()
    const language = this.getLanguage()
    const timezone = this.getTimezone()
    const allowlistRoots = this.getAllowlistRoots?.() ?? []
    const wikiSnippets = opts?.wikiSnippets ?? this.cachedWikiSnippets
    const replyStyle = meta.replyStyle

    const { byLayer, matters, commitments } = this.rankActiveRecords({
      text: opts?.queryText,
      projectId: opts?.projectId,
      layers: PROMPT_LAYERS,
    })

    const prompt = buildCompanionSystemPrompt({
      userDisplayName: meta.userDisplayName,
      language,
      timezone,
      replyStyle,
      userMemories: byLayer.user,
      matters,
      commitments,
      projectMemories: byLayer.project,
      episodicMemories: byLayer.episodic,
      allowlistRoots,
      wikiSnippets,
    })

    this.cachedPromptSnapshot = prompt
    this.cachedMetaSignature = this.computeMetaSignature()
    return prompt
  }

  private refreshPromptCacheSync(): void {
    this.buildSnapshotSync()
  }

  /** Write or deduplicate a memory record after enforcing source consent, redaction, and tombstones. */
  async writeMemory(input: WriteMemoryInput): Promise<WriteMemoryResult> {
    const consent = this.m3Store.getCompanionMeta().sourceConsent
    return this.writeMemoryWithConsent(input, consent)
  }

  private async writeMemoryWithConsent(
    input: WriteMemoryInput,
    consent: SourceConsentState,
    internalOpts?: { trustedUserEdit?: boolean },
  ): Promise<WriteMemoryResult> {
    if (!isSourceKindConsented(input.sourceKind, consent)) {
      return { action: 'rejected_unconsented', record: null }
    }

    if (input.layer === 'user' && input.speakerAttribution === 'assistant_inference') {
      return { action: 'rejected_attribution', record: null }
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()

    const redactor = this.getRedactor()
    const title = redactor.redactText(input.title.trim())
    const summary = redactor.redactText(input.summary.trim())
    const content = redactor.redactText((input.content ?? input.summary).trim())

    const canonicalKey = input.canonicalKey
      ? normalizeCanonicalKey(input.canonicalKey)
      : normalizeCanonicalKey(
          `${input.layer}:${input.projectId ? `${input.projectId}:` : ''}${slugifyProjectOrTitle(title)}`,
        )

    const allRecords = this.m3Store.table('memories').list()

    const rawContradicts = input.contradictsMemoryId
      ? allRecords.find((rec) => rec.id === input.contradictsMemoryId && rec.status === 'active')
      : undefined
    if (rawContradicts && rawContradicts.layer !== input.layer) {
      return { action: 'rejected_attribution', record: null }
    }
    const contradictsTarget = rawContradicts

    // Only direct UI/API calls carry trusted `user_edit` authority; automated ingestion passes false.
    const isUserEdit = (internalOpts?.trustedUserEdit ?? true) && input.sourceKind === 'user_edit'
    const canonicalKeysToCheck = new Set<string>([canonicalKey])
    if (contradictsTarget) {
      canonicalKeysToCheck.add(contradictsTarget.canonicalKey)
    }
    const matchingTombstones = findMatchingTombstones(allRecords, input.layer, {
      canonicalKeys: canonicalKeysToCheck,
      title,
      summary,
      content,
    })
    const canOverrideTombstone =
      input.allowOverrideTombstone === true &&
      (isUserEdit ||
        (input.turnOrigin === 'user' &&
          verifyNaturalLanguageTombstoneOverride({
            latestUserUtterance: input.latestUserUtterance,
            turnOrigin: input.turnOrigin,
            title,
            summary,
          })))
    if (matchingTombstones.length > 0 && !canOverrideTombstone) {
      return { action: 'rejected_tombstone', record: null }
    }

    const incomingProv: MemoryProvenance = {
      sourceKind: input.sourceKind,
      sourceRef: input.sourceRef,
      observedAt: input.observedAt ?? nowIso,
      confidence: Math.min(1, Math.max(0, input.confidence ?? (isUserEdit ? 1 : 0.7))),
      userConfirmed: input.userConfirmed ?? isUserEdit,
    }
    const effectiveAttribution: MemorySpeakerAttribution | undefined =
      input.speakerAttribution ?? (isUserEdit ? 'user_explicit' : undefined)

    const redactedDecisions = input.keyDecisions?.map((d) => ({
      ...d,
      summary: redactor.redactText(d.summary),
    }))
    const redactedPitfalls = input.knownPitfalls?.map((p) => ({
      ...p,
      summary: redactor.redactText(p.summary),
    }))
    const redactedThread = this.redactOptional(input.lastConversationThread)

    const clearOverriddenTombstones = async () => {
      if (matchingTombstones.length === 0 || !canOverrideTombstone) return
      for (const tomb of matchingTombstones) {
        await this.m3Store.table('memories').update(tomb.id, (cur) => ({
          ...cur,
          tombstone: false,
          updatedAt: nowIso,
        }))
      }
    }

    const supersedeAndCreate = async (
      target: MemoryRecord,
      opts: { preserveLock: boolean; confirmProvenance: boolean },
    ): Promise<MemoryRecord> => {
      await this.m3Store.table('memories').update(target.id, (cur) => ({
        ...cur,
        status: 'superseded',
        updatedAt: nowIso,
      }))

      const nextUserLocked = opts.preserveLock
        ? true
        : input.userLocked !== undefined
          ? input.userLocked
          : isUserEdit
            ? true
            : target.userLocked
      const prov: MemoryProvenance = opts.confirmProvenance
        ? { ...incomingProv, userConfirmed: true }
        : incomingProv
      const attribution =
        effectiveAttribution ?? (opts.confirmProvenance ? 'user_explicit' : target.speakerAttribution)
      const nextAliases = dedupeStrings(target.aliases, input.aliases)
      const nextRoots = dedupeStrings(target.rootPaths, input.rootPaths)
      const nextDecisions = redactedDecisions
        ? mergeById(target.keyDecisions, redactedDecisions)
        : target.keyDecisions
      const nextPitfalls = redactedPitfalls
        ? mergeById(target.knownPitfalls, redactedPitfalls)
        : target.knownPitfalls
      const nextKbRefs = dedupeStrings(target.kbDocRefs, input.kbDocRefs)
      const nextCategory = input.category ?? target.category
      const nextProjectId = input.projectId ?? target.projectId
      const nextImportance = input.importance ?? target.importance
      const nextThread =
        redactedThread !== undefined ? redactedThread : target.lastConversationThread
      const nextExpiresAt = input.expiresAt ?? target.expiresAt
      const nextDistillTier = input.distillTier ?? target.distillTier

      const replacement: MemoryRecord = {
        id: input.id?.trim() && input.id.trim() !== target.id ? input.id.trim() : createId('mem', nowMs),
        layer: target.layer,
        canonicalKey: target.canonicalKey,
        status: 'active',
        supersedesId: target.id,
        provenance: [prov],
        createdAt: nowIso,
        updatedAt: nowIso,
        title: title || target.title,
        summary: summary || target.summary,
        content: input.content !== undefined && content ? content : content || target.content,
        ...(nextCategory !== undefined ? { category: nextCategory } : {}),
        ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
        ...(nextAliases ? { aliases: nextAliases } : {}),
        ...(nextRoots ? { rootPaths: nextRoots } : {}),
        ...(nextDecisions ? { keyDecisions: nextDecisions } : {}),
        ...(nextPitfalls ? { knownPitfalls: nextPitfalls } : {}),
        ...(nextKbRefs ? { kbDocRefs: nextKbRefs } : {}),
        ...(nextImportance !== undefined ? { importance: nextImportance } : {}),
        ...(nextThread !== undefined ? { lastConversationThread: nextThread } : {}),
        ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
        ...(nextDistillTier !== undefined ? { distillTier: nextDistillTier } : {}),
        ...(attribution !== undefined ? { speakerAttribution: attribution } : {}),
        ...(nextUserLocked !== undefined ? { userLocked: nextUserLocked } : {}),
      }

      await this.m3Store.table('memories').put(replacement.id, replacement)
      await clearOverriddenTombstones()
      this.refreshPromptCacheSync()
      return replacement
    }

    const activeSameLayer = allRecords.filter(
      (rec) => rec.status === 'active' && rec.layer === input.layer,
    )

    let duplicate = contradictsTarget
      ? undefined
      : activeSameLayer.find((rec) => rec.canonicalKey === canonicalKey)
    if (!contradictsTarget && !duplicate && !isUserEdit) {
      const incomingTokens = tokenizeForSimilarity(title)
      const incomingProject = input.projectId ?? ''
      let bestScore = 0
      for (const candidate of activeSameLayer) {
        if ((candidate.projectId ?? '') !== incomingProject) continue
        const score = computeJaccard(incomingTokens, tokenizeForSimilarity(candidate.title))
        if (score >= M3_DEFAULTS.jaccardDedupThreshold && score > bestScore) {
          bestScore = score
          duplicate = candidate
        }
      }
    }

    const hit = contradictsTarget ?? duplicate
    if (!hit && input.sourceKind === 'companion_chat' && (input.turnOrigin ?? 'system') === 'user') {
      const lockedCandidates = allRecords.filter(
        (rec) => rec.status === 'active' && rec.userLocked === true && rec.layer === input.layer,
      )
      const shadowCheck = detectAmbiguousLockedShadowWrite({
        latestUserUtterance: input.latestUserUtterance,
        turnOrigin: input.turnOrigin ?? 'system',
        lockedCandidates,
        incomingTitle: title,
        incomingSummary: summary,
        targetLayer: input.layer,
        targetCategory: input.category,
      })
      if (shadowCheck.ambiguous) {
        return {
          action: 'needs_clarification',
          record: null,
          lockedCandidates: shadowCheck.lockedCandidates,
        }
      }
    }
    if (hit && hit.userLocked === true) {
      if (isUserEdit) {
        if (contradictsTarget) {
          const replacement = await supersedeAndCreate(contradictsTarget, {
            preserveLock: input.userLocked !== false,
            confirmProvenance: true,
          })
          return { action: 'superseded', record: replacement }
        }
        // UI edit merging onto a locked record falls through to update below while keeping the lock.
      } else if (input.sourceKind === 'companion_chat') {
        const lockedCandidates = allRecords.filter(
          (rec) => rec.status === 'active' && rec.userLocked === true && rec.layer === hit.layer,
        )
        const verification = verifyNaturalLanguageLockedEdit({
          latestUserUtterance: input.latestUserUtterance,
          turnOrigin: input.turnOrigin ?? 'system',
          lockedCandidates,
          targetId: input.contradictsMemoryId ?? hit.id,
          targetLayer: input.layer,
          targetCategory: input.category ?? hit.category,
        })
        if (verification.allowed) {
          const replacement = await supersedeAndCreate(verification.target, {
            preserveLock: true,
            confirmProvenance: true,
          })
          return { action: 'superseded', record: replacement }
        }
        if (verification.reason === 'ambiguous_locked_target') {
          return {
            action: 'needs_clarification',
            record: null,
            lockedCandidates: verification.lockedCandidates,
          }
        }
        if (
          (input.turnOrigin ?? 'system') === 'user' &&
          verification.reason === 'no_explicit_edit_intent'
        ) {
          return {
            action: 'needs_clarification',
            record: null,
            lockedCandidates: narrowLockedCandidatesForTarget(hit, lockedCandidates),
          }
        }
        return { action: 'skipped_user_locked', record: null }
      } else {
        const { merged: mergedProv, addedNewRef } = mergeProvenance(hit.provenance, incomingProv)
        const untouched = addedNewRef
          ? await this.m3Store.table('memories').update(hit.id, (cur) => ({
              ...cur,
              provenance: mergedProv,
            }))
          : hit
        return { action: 'skipped_user_locked', record: untouched }
      }
    }

    if (contradictsTarget) {
      const replacement = await supersedeAndCreate(contradictsTarget, {
        preserveLock: false,
        confirmProvenance: isUserEdit,
      })
      return { action: 'superseded', record: replacement }
    }

    if (duplicate) {
      const { merged: mergedProv, addedNewRef } = mergeProvenance(duplicate.provenance, incomingProv)
      const explicitDistinctId = input.id?.trim() && input.id.trim() !== duplicate.id ? input.id.trim() : undefined
      const mergedIdToAdd = explicitDistinctId ?? (addedNewRef ? createId('mem', nowMs) : undefined)
      const nextMergedFromIds = mergedIdToAdd
        ? dedupeStrings(duplicate.mergedFromIds, [mergedIdToAdd])
        : duplicate.mergedFromIds

      const updated = await this.m3Store.table('memories').update(duplicate.id, (cur) => ({
        ...cur,
        provenance: mergedProv,
        ...(nextMergedFromIds ? { mergedFromIds: nextMergedFromIds } : {}),
        summary: summary || cur.summary,
        content: input.content !== undefined && content ? content : cur.content || summary,
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.aliases ? { aliases: dedupeStrings(cur.aliases, input.aliases) } : {}),
        ...(input.rootPaths ? { rootPaths: dedupeStrings(cur.rootPaths, input.rootPaths) } : {}),
        ...(redactedDecisions ? { keyDecisions: mergeById(cur.keyDecisions, redactedDecisions) } : {}),
        ...(redactedPitfalls ? { knownPitfalls: mergeById(cur.knownPitfalls, redactedPitfalls) } : {}),
        ...(input.kbDocRefs ? { kbDocRefs: dedupeStrings(cur.kbDocRefs, input.kbDocRefs) } : {}),
        ...(input.importance !== undefined ? { importance: input.importance } : {}),
        ...(redactedThread !== undefined ? { lastConversationThread: redactedThread } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        ...(input.distillTier !== undefined ? { distillTier: input.distillTier } : {}),
        ...(effectiveAttribution !== undefined ? { speakerAttribution: effectiveAttribution } : {}),
        ...(input.userLocked !== undefined
          ? { userLocked: input.userLocked }
          : isUserEdit
            ? { userLocked: true }
            : {}),
        updatedAt: nowIso,
      }))

      await clearOverriddenTombstones()
      this.refreshPromptCacheSync()
      return { action: 'merged', record: updated }
    }

    const initialUserLocked = input.userLocked !== undefined ? input.userLocked : isUserEdit ? true : undefined
    const record: MemoryRecord = {
      id: input.id?.trim() || createId('mem', nowMs),
      layer: input.layer,
      canonicalKey,
      status: 'active',
      provenance: [incomingProv],
      createdAt: nowIso,
      updatedAt: nowIso,
      title,
      summary,
      content,
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.aliases ? { aliases: dedupeStrings(input.aliases) } : {}),
      ...(input.rootPaths ? { rootPaths: dedupeStrings(input.rootPaths) } : {}),
      ...(redactedDecisions ? { keyDecisions: redactedDecisions } : {}),
      ...(redactedPitfalls ? { knownPitfalls: redactedPitfalls } : {}),
      ...(input.kbDocRefs ? { kbDocRefs: dedupeStrings(input.kbDocRefs) } : {}),
      ...(input.importance !== undefined ? { importance: input.importance } : {}),
      ...(redactedThread !== undefined ? { lastConversationThread: redactedThread } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      ...(input.distillTier !== undefined ? { distillTier: input.distillTier } : {}),
      ...(effectiveAttribution !== undefined ? { speakerAttribution: effectiveAttribution } : {}),
      ...(initialUserLocked !== undefined ? { userLocked: initialUserLocked } : {}),
    }

    await this.m3Store.table('memories').put(record.id, record)
    await clearOverriddenTombstones()
    this.refreshPromptCacheSync()
    return { action: 'created', record }
  }

  /** Supersede an existing memory record with a user-confirmed corrected version. */
  async correctMemory(
    oldId: string,
    patch: {
      title?: string
      summary: string
      content?: string
      sourceRef?: string
      sourceKind?: MemorySourceKind
      userLocked?: boolean
      speakerAttribution?: MemorySpeakerAttribution
      distillTier?: MemoryDistillTier
      allowOverrideTombstone?: boolean
      latestUserUtterance?: string
      turnOrigin?: 'user' | 'system'
    },
  ): Promise<{ superseded: MemoryRecord; current: MemoryRecord }> {
    const old = this.m3Store.table('memories').get(oldId)
    if (!old) {
      throw new Error(`Memory "${oldId}" not found`)
    }
    if (old.status !== 'active') {
      throw new MemoryConflictError(
        `Cannot correct ${old.status} memory "${oldId}"; only active records can be corrected`,
      )
    }

    const sourceKind: MemorySourceKind = patch.sourceKind ?? 'user_edit'
    if (!isSourceKindConsented(sourceKind, this.m3Store.getCompanionMeta().sourceConsent)) {
      throw new Error(`Source "${sourceKind}" is not consented`)
    }
    if (old.layer === 'user' && patch.speakerAttribution === 'assistant_inference') {
      throw new MemoryConflictError('Cannot write assistant_inference into the user memory layer')
    }

    const redactor = this.getRedactor()
    const nextTitle = redactor.redactText((patch.title ?? old.title).trim())
    const nextSummary = redactor.redactText(patch.summary.trim())
    const nextContent = redactor.redactText((patch.content ?? patch.summary).trim())

    const allRecords = this.m3Store.table('memories').list()
    const isUserEdit = sourceKind === 'user_edit'
    if (old.userLocked === true && !isUserEdit) {
      if (sourceKind === 'companion_chat') {
        const lockedCandidates = allRecords.filter(
          (rec) => rec.status === 'active' && rec.userLocked === true && rec.layer === old.layer,
        )
        const verification = verifyNaturalLanguageLockedEdit({
          latestUserUtterance: patch.latestUserUtterance,
          turnOrigin: patch.turnOrigin ?? 'system',
          lockedCandidates,
          targetId: old.id,
          targetLayer: old.layer,
          targetCategory: old.category,
        })
        if (!verification.allowed) {
          const isAmbiguous = verification.reason === 'ambiguous_locked_target'
          const isImplicitUserTurn =
            (patch.turnOrigin ?? 'system') === 'user' &&
            verification.reason === 'no_explicit_edit_intent'
          const action = isAmbiguous || isImplicitUserTurn ? 'needs_clarification' : 'skipped_user_locked'
          const candidates = isImplicitUserTurn
            ? narrowLockedCandidatesForTarget(old, lockedCandidates)
            : verification.lockedCandidates
          throw new MemoryLockedError(
            action,
            `Locked memory "${oldId}" cannot be overwritten without verified user intent (${verification.reason})`,
            candidates,
          )
        }
      } else {
        throw new MemoryLockedError(
          'skipped_user_locked',
          `Locked memory "${oldId}" cannot be overwritten by "${sourceKind}"`,
        )
      }
    }

    const matchingTombstones = isUserEdit
      ? []
      : findMatchingTombstones(allRecords, old.layer, {
          canonicalKeys: new Set([old.canonicalKey]),
          title: nextTitle,
          summary: nextSummary,
          content: nextContent,
        })
    const canOverrideTombstone =
      patch.allowOverrideTombstone === true &&
      patch.turnOrigin === 'user' &&
      verifyNaturalLanguageTombstoneOverride({
        latestUserUtterance: patch.latestUserUtterance,
        turnOrigin: patch.turnOrigin,
        title: nextTitle,
        summary: nextSummary,
      })
    if (matchingTombstones.length > 0 && !canOverrideTombstone) {
      throw new MemoryTombstoneError(
        `Cannot write tombstoned memory content onto "${oldId}" without verified user override`,
      )
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()

    const superseded = await this.m3Store.table('memories').update(oldId, (cur) => ({
      ...cur,
      status: 'superseded',
      updatedAt: nowIso,
    }))

    const nextUserLocked =
      old.userLocked === true && !isUserEdit
        ? true
        : patch.userLocked !== undefined
          ? patch.userLocked
          : isUserEdit
            ? true
            : old.userLocked
    const nextAttribution =
      patch.speakerAttribution ?? (isUserEdit || old.userLocked === true ? 'user_explicit' : old.speakerAttribution)
    const nextDistillTier = patch.distillTier ?? old.distillTier

    const current: MemoryRecord = {
      id: createId('mem', nowMs),
      layer: old.layer,
      canonicalKey: old.canonicalKey,
      status: 'active',
      supersedesId: old.id,
      provenance: [
        {
          sourceKind,
          sourceRef: patch.sourceRef ?? `correction:${old.id}`,
          observedAt: nowIso,
          confidence: 1,
          userConfirmed: isUserEdit || old.userLocked === true || patch.turnOrigin === 'user',
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      title: nextTitle,
      summary: nextSummary,
      content: nextContent,
      ...(old.category !== undefined ? { category: old.category } : {}),
      ...(old.projectId !== undefined ? { projectId: old.projectId } : {}),
      ...(old.aliases ? { aliases: [...old.aliases] } : {}),
      ...(old.rootPaths ? { rootPaths: [...old.rootPaths] } : {}),
      ...(old.keyDecisions ? { keyDecisions: [...old.keyDecisions] } : {}),
      ...(old.knownPitfalls ? { knownPitfalls: [...old.knownPitfalls] } : {}),
      ...(old.kbDocRefs ? { kbDocRefs: [...old.kbDocRefs] } : {}),
      ...(old.importance !== undefined ? { importance: old.importance } : {}),
      ...(old.lastConversationThread !== undefined
        ? { lastConversationThread: old.lastConversationThread }
        : {}),
      ...(old.expiresAt !== undefined ? { expiresAt: old.expiresAt } : {}),
      ...(nextDistillTier !== undefined ? { distillTier: nextDistillTier } : {}),
      ...(nextAttribution !== undefined ? { speakerAttribution: nextAttribution } : {}),
      ...(nextUserLocked !== undefined ? { userLocked: nextUserLocked } : {}),
    }

    await this.m3Store.table('memories').put(current.id, current)
    if (matchingTombstones.length > 0 && canOverrideTombstone) {
      for (const tomb of matchingTombstones) {
        await this.m3Store.table('memories').update(tomb.id, (cur) => ({
          ...cur,
          tombstone: false,
          updatedAt: nowIso,
        }))
      }
    }
    this.refreshPromptCacheSync()
    return { superseded, current }
  }

  /** Forget a memory via multi-fingerprint tombstone (default) or purge permanently when `hardDelete: true`. */
  async forgetMemory(id: string, opts?: { hardDelete?: boolean }): Promise<{ forgotten: boolean }> {
    const existing = this.m3Store.table('memories').get(id)
    if (!existing) {
      return { forgotten: false }
    }

    if (opts?.hardDelete) {
      await this.m3Store.table('memories').delete(id)
    } else {
      const nowIso = new Date(this.now()).toISOString()
      const tombstoneNormalizedTitle = normalizeTitleForFingerprint(existing.title)
      const tombstoneContentHashes = computeRecordContentHashes({
        title: existing.title,
        summary: existing.summary,
        content: existing.content,
      })
      await this.m3Store.table('memories').update(id, (cur) => ({
        ...cur,
        status: 'forgotten',
        tombstone: true,
        tombstoneNormalizedTitle,
        tombstoneContentHashes,
        updatedAt: nowIso,
      }))
    }

    this.refreshPromptCacheSync()
    return { forgotten: true }
  }

  /** List memory records, defaulting to `status: 'active'` when omitted. */
  async listMemories(filter?: ListMemoriesFilter): Promise<MemoryRecord[]> {
    const targetStatus: MemoryStatus = filter?.status ?? 'active'
    const queryLower = filter?.query?.trim().toLowerCase() ?? ''

    let items = this.m3Store
      .table('memories')
      .list()
      .filter((rec) => {
        if (rec.status !== targetStatus) return false
        if (filter?.layer && rec.layer !== filter.layer) return false
        if (filter?.projectId && rec.projectId !== filter.projectId) return false
        if (queryLower) {
          const haystack = [
            rec.title,
            rec.summary,
            rec.content,
            rec.canonicalKey,
            rec.projectId ?? '',
            ...(rec.aliases ?? []),
            ...(rec.rootPaths ?? []),
          ]
            .join('\n')
            .toLowerCase()
          if (!haystack.includes(queryLower)) return false
        }
        return true
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0) {
      items = items.slice(0, Math.floor(filter.limit))
    }

    return items
  }

  private rankActiveRecords(query?: {
    text?: string
    projectId?: string
    layers?: MemoryLayer[]
    limit?: number
  }): {
    memories: MemoryRecord[]
    byLayer: Record<MemoryLayer, MemoryRecord[]>
    matters: MatterItem[]
    commitments: CommitmentItem[]
  } {
    const nowMs = this.now()
    const queryText = query?.text?.trim() ?? ''
    const queryLower = queryText.toLowerCase()
    const queryTokens = queryText ? tokenizeForSimilarity(queryText) : new Set<string>()
    const layerFilter = query?.layers && query.layers.length > 0 ? new Set(query.layers) : null

    const sourceConsent = this.m3Store.getCompanionMeta().sourceConsent

    const scored = this.m3Store
      .table('memories')
      .list()
      .filter(
        (rec) =>
          rec.status === 'active' &&
          (!layerFilter || layerFilter.has(rec.layer)) &&
          !isRevokedExternalOnlyMemory(rec, sourceConsent),
      )
      .map((rec) => {
        let score = 0
        if (query?.projectId && rec.projectId === query.projectId) {
          score += 5
        }
        if (queryLower) {
          const identifierHaystack = [
            rec.projectId ?? '',
            ...(rec.aliases ?? []),
            ...(rec.rootPaths ?? []),
          ]
            .filter(Boolean)
            .map((v) => v.toLowerCase())
          if (identifierHaystack.some((v) => queryLower.includes(v) || v.includes(queryLower))) {
            score += 3
          }

          if (queryTokens.size > 0) {
            const docText = `${rec.title} ${rec.summary} ${rec.content} ${(rec.aliases ?? []).join(' ')}`
            const docTokens = tokenizeForSimilarity(docText)
            let overlap = 0
            for (const tok of queryTokens) {
              if (docTokens.has(tok)) overlap += 1
            }
            if (overlap > 0) {
              score += (overlap / queryTokens.size) * 4 + Math.min(2, overlap * 0.5)
            }
          }
        }
        if (rec.provenance.some((p) => p.userConfirmed)) {
          score += 1
        }
        const updatedMs = Date.parse(rec.updatedAt)
        if (Number.isFinite(updatedMs)) {
          const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY)
          score += 1.5 * Math.exp(-ageDays / 30)
        }
        return { rec, score }
      })
      .sort((a, b) => b.score - a.score || b.rec.updatedAt.localeCompare(a.rec.updatedAt))

    const explicitLimit =
      query?.limit !== undefined && Number.isFinite(query.limit) && query.limit > 0
        ? Math.floor(query.limit)
        : undefined

    const byLayerScored = new Map<MemoryLayer, typeof scored>()
    for (const entry of scored) {
      const list = byLayerScored.get(entry.rec.layer)
      if (list) {
        list.push(entry)
      } else {
        byLayerScored.set(entry.rec.layer, [entry])
      }
    }

    // Select independently per layer first so high-volume episodic notes never evict user/project memories.
    const byLayer = emptyByLayer()
    const selectedScored: typeof scored = []
    for (const layer of Object.keys(DEFAULT_PER_LAYER_LIMITS) as MemoryLayer[]) {
      const layerEntries = byLayerScored.get(layer) ?? []
      const layerCap =
        explicitLimit !== undefined
          ? Math.min(DEFAULT_PER_LAYER_LIMITS[layer], explicitLimit)
          : DEFAULT_PER_LAYER_LIMITS[layer]
      const chosen = layerEntries.slice(0, layerCap)
      byLayer[layer] = chosen.map((s) => s.rec)
      selectedScored.push(...chosen)
    }

    selectedScored.sort((a, b) => b.score - a.score || b.rec.updatedAt.localeCompare(a.rec.updatedAt))
    const memories = (explicitLimit !== undefined ? selectedScored.slice(0, explicitLimit) : selectedScored).map(
      (s) => s.rec,
    )

    const matters = this.m3Store
      .table('matters')
      .list()
      .filter((m) => ACTIVE_MATTER_STATES.has(m.state))
      .filter((m) => !query?.projectId || m.projectId === query.projectId)
      .sort((a, b) => {
        const pDiff = MATTER_STATE_PRIORITY[a.state] - MATTER_STATE_PRIORITY[b.state]
        if (pDiff !== 0) return pDiff
        return b.lastActivityAt.localeCompare(a.lastActivityAt)
      })

    const commitments = this.m3Store
      .table('commitments')
      .list()
      .filter((c) => ACTIVE_COMMITMENT_STATES.has(c.state))
      .filter((c) => !query?.projectId || c.projectId === query.projectId)
      .sort((a, b) => {
        if (a.state !== b.state) return a.state === 'active' ? -1 : 1
        return b.updatedAt.localeCompare(a.updatedAt)
      })

    return { memories, byLayer, matters, commitments }
  }

  /**
   * Rank active memories across all 5 layers, active matters/commitments, and optional confirmed
   * Wiki snippets (gracefully degraded on error), returning strictly budgeted prompt blocks.
   */
  async recall(query?: RecallQuery): Promise<RecallResult> {
    const ranked = this.rankActiveRecords(query)

    let wikiSnippets: WikiSnippet[] = []
    if (this.wikiBridge && query?.includeWiki !== false && query?.text?.trim()) {
      try {
        const raw = await this.wikiBridge.searchConfirmed(query.text.trim(), DEFAULT_WIKI_LIMIT)
        if (Array.isArray(raw)) {
          wikiSnippets = raw.slice(0, DEFAULT_WIKI_LIMIT)
        }
      } catch {
        // Standalone operation must never fail when external Wiki bridge errors or is offline.
        wikiSnippets = []
      }
    }

    const language = this.getLanguage()
    return {
      memories: ranked.memories,
      byLayer: ranked.byLayer,
      matters: ranked.matters,
      commitments: ranked.commitments,
      wikiSnippets,
      budgeted: {
        user: formatBudgetedUserMemories(
          ranked.byLayer.user,
          M3_DEFAULTS.promptBudgets.userChars,
          language,
        ),
        mattersCommitments: formatBudgetedMattersCommitments(
          ranked.matters,
          ranked.commitments,
          M3_DEFAULTS.promptBudgets.mattersCommitmentsChars,
          language,
        ),
        projectEpisodic: formatBudgetedProjectEpisodic(
          ranked.byLayer.project,
          ranked.byLayer.episodic,
          M3_DEFAULTS.promptBudgets.projectEpisodicChars,
          language,
        ),
        kb:
          wikiSnippets.length > 0
            ? formatBudgetedWikiSnippets(wikiSnippets, M3_DEFAULTS.promptBudgets.kbChars, language)
            : '',
      },
    }
  }

  /** Create or update a `MatterItem` and refresh the cached companion prompt. */
  async upsertMatter(input: UpsertMatterInput): Promise<MatterItem> {
    const nowIso = new Date(this.now()).toISOString()
    const redactor = this.getRedactor()
    const title = redactor.redactText(input.title.trim())
    const summary = redactor.redactText(input.summary.trim())
    const waitingOn = this.redactOptional(input.waitingOn)
    const nextStep = this.redactOptional(input.nextStep)

    const existingId = input.id?.trim()
    const existing = existingId ? this.m3Store.table('matters').get(existingId) : undefined

    let item: MatterItem
    if (existing) {
      item = await this.m3Store.table('matters').update(existing.id, (cur) => ({
        ...cur,
        title,
        summary,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.targetWorkspace !== undefined ? { targetWorkspace: input.targetWorkspace } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(waitingOn !== undefined ? { waitingOn } : {}),
        ...(nextStep !== undefined ? { nextStep } : {}),
        ...(input.snoozeUntil !== undefined ? { snoozeUntil: input.snoozeUntil } : {}),
        linkedTaskCardIds: dedupeStrings(cur.linkedTaskCardIds, input.linkedTaskCardIds) ?? [],
        linkedCommitmentIds: dedupeStrings(cur.linkedCommitmentIds, input.linkedCommitmentIds) ?? [],
        linkedSourceRefs: dedupeStrings(cur.linkedSourceRefs, input.linkedSourceRefs) ?? [],
        lastActivityAt: input.lastActivityAt ?? nowIso,
        ...(input.lastSurfacedAt !== undefined ? { lastSurfacedAt: input.lastSurfacedAt } : {}),
        updatedAt: nowIso,
      }))
    } else {
      item = {
        id: existingId || createId('mtr', this.now()),
        title,
        summary,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.targetWorkspace !== undefined ? { targetWorkspace: input.targetWorkspace } : {}),
        state: input.state ?? 'active',
        ...(waitingOn !== undefined ? { waitingOn } : {}),
        ...(nextStep !== undefined ? { nextStep } : {}),
        ...(input.snoozeUntil !== undefined ? { snoozeUntil: input.snoozeUntil } : {}),
        linkedTaskCardIds: dedupeStrings(input.linkedTaskCardIds) ?? [],
        linkedCommitmentIds: dedupeStrings(input.linkedCommitmentIds) ?? [],
        linkedSourceRefs: dedupeStrings(input.linkedSourceRefs) ?? [],
        lastActivityAt: input.lastActivityAt ?? nowIso,
        ...(input.lastSurfacedAt !== undefined ? { lastSurfacedAt: input.lastSurfacedAt } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      await this.m3Store.table('matters').put(item.id, item)
    }

    this.refreshPromptCacheSync()
    return item
  }

  /** List `MatterItem` records filtered by state(s) and/or `projectId`. */
  async listMatters(filter?: ListMattersFilter): Promise<MatterItem[]> {
    const allowedStates =
      filter?.state === undefined
        ? null
        : new Set(Array.isArray(filter.state) ? filter.state : [filter.state])

    let items = this.m3Store
      .table('matters')
      .list()
      .filter((m) => {
        if (allowedStates && !allowedStates.has(m.state)) return false
        if (filter?.projectId && m.projectId !== filter.projectId) return false
        return true
      })
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))

    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0) {
      items = items.slice(0, Math.floor(filter.limit))
    }

    return items
  }

  /** Transition a `MatterItem` state and optionally patch `waitingOn`/`nextStep`/`snoozeUntil`/`summary`. */
  async transitionMatterState(
    id: string,
    state: MatterState,
    patch?: { waitingOn?: string; nextStep?: string; snoozeUntil?: string; summary?: string },
  ): Promise<MatterItem | null> {
    const existing = this.m3Store.table('matters').get(id)
    if (!existing) return null

    const nowIso = new Date(this.now()).toISOString()
    const redactor = this.getRedactor()
    const updated = await this.m3Store.table('matters').update(id, (cur) => {
      const next: MatterItem = {
        ...cur,
        state,
        ...(patch?.summary !== undefined ? { summary: redactor.redactText(patch.summary.trim()) } : {}),
        ...(patch?.waitingOn !== undefined ? { waitingOn: redactor.redactText(patch.waitingOn.trim()) } : {}),
        ...(patch?.nextStep !== undefined ? { nextStep: redactor.redactText(patch.nextStep.trim()) } : {}),
        updatedAt: nowIso,
      }
      if (patch?.snoozeUntil !== undefined) {
        next.snoozeUntil = patch.snoozeUntil
      } else if (state !== 'snoozed') {
        delete next.snoozeUntil
      }
      return next
    })

    this.refreshPromptCacheSync()
    return updated
  }

  /** Create or update a `CommitmentItem` and refresh the cached companion prompt. */
  async upsertCommitment(input: UpsertCommitmentInput): Promise<CommitmentItem> {
    const nowIso = new Date(this.now()).toISOString()
    const redactor = this.getRedactor()
    const statement = redactor.redactText(input.statement.trim())
    const triggerSpec: CommitmentTriggerSpec = {
      ...input.triggerSpec,
      conditionSummary: redactor.redactText(input.triggerSpec.conditionSummary.trim()),
    }

    const existingId = input.id?.trim()
    const existing = existingId ? this.m3Store.table('commitments').get(existingId) : undefined

    let item: CommitmentItem
    if (existing) {
      item = await this.m3Store.table('commitments').update(existing.id, (cur) => ({
        ...cur,
        actor: input.actor,
        statement,
        kind: input.kind,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.targetWorkspace !== undefined ? { targetWorkspace: input.targetWorkspace } : {}),
        ...(input.matterId !== undefined ? { matterId: input.matterId } : {}),
        triggerSpec,
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(input.actionPolicy !== undefined ? { actionPolicy: input.actionPolicy } : {}),
        ...(input.lastCheckedAt !== undefined ? { lastCheckedAt: input.lastCheckedAt } : {}),
        updatedAt: nowIso,
      }))
    } else {
      item = {
        id: existingId || createId('cmt', this.now()),
        actor: input.actor,
        statement,
        kind: input.kind,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.targetWorkspace !== undefined ? { targetWorkspace: input.targetWorkspace } : {}),
        ...(input.matterId !== undefined ? { matterId: input.matterId } : {}),
        triggerSpec,
        state: input.state ?? 'active',
        actionPolicy: input.actionPolicy ?? 'verify_readonly_then_notify',
        ...(input.lastCheckedAt !== undefined ? { lastCheckedAt: input.lastCheckedAt } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      await this.m3Store.table('commitments').put(item.id, item)
    }

    this.refreshPromptCacheSync()
    return item
  }

  /** List `CommitmentItem` records filtered by state(s), `projectId`, and/or `matterId`. */
  async listCommitments(filter?: ListCommitmentsFilter): Promise<CommitmentItem[]> {
    const allowedStates =
      filter?.state === undefined
        ? null
        : new Set(Array.isArray(filter.state) ? filter.state : [filter.state])

    let items = this.m3Store
      .table('commitments')
      .list()
      .filter((c) => {
        if (allowedStates && !allowedStates.has(c.state)) return false
        if (filter?.projectId && c.projectId !== filter.projectId) return false
        if (filter?.matterId && c.matterId !== filter.matterId) return false
        return true
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0) {
      items = items.slice(0, Math.floor(filter.limit))
    }

    return items
  }

  /** Transition a `CommitmentItem` state and refresh the cached companion prompt. */
  async transitionCommitmentState(
    id: string,
    state: CommitmentState,
  ): Promise<CommitmentItem | null> {
    const existing = this.m3Store.table('commitments').get(id)
    if (!existing) return null

    const nowIso = new Date(this.now()).toISOString()
    const updated = await this.m3Store.table('commitments').update(id, (cur) => ({
      ...cur,
      state,
      updatedAt: nowIso,
    }))

    this.refreshPromptCacheSync()
    return updated
  }

  /** Record a conversation episode with automatic TTL decay based on `importance`. */
  async recordConversationEpisode(input: {
    title: string
    summary: string
    content?: string
    projectId?: string
    importance?: 'low' | 'normal' | 'high'
    lastConversationThread?: string
    sourceRef: string
  }): Promise<WriteMemoryResult> {
    const importance = input.importance ?? 'normal'
    const ttlDays =
      importance === 'low'
        ? M3_DEFAULTS.episodicDecayDays.low
        : importance === 'high'
          ? EPISODIC_HIGH_DECAY_DAYS
          : M3_DEFAULTS.episodicDecayDays.normal
    const expiresAt = new Date(this.now() + ttlDays * MS_PER_DAY).toISOString()

    return this.writeMemory({
      layer: 'episodic',
      canonicalKey: `episodic:${slugifyProjectOrTitle(input.sourceRef)}`,
      title: input.title,
      summary: input.summary,
      content: input.content,
      projectId: input.projectId,
      importance,
      lastConversationThread: input.lastConversationThread,
      expiresAt,
      sourceKind: 'companion_chat',
      sourceRef: input.sourceRef,
      confidence: 0.9,
      userConfirmed: false,
    })
  }

  /** Archive expired active `episodic` memories without touching any other layer. */
  async pruneExpiredEpisodic(nowMs: number = this.now()): Promise<number> {
    const nowIso = new Date(nowMs).toISOString()
    const records = this.m3Store.table('memories').list()
    let archived = 0

    for (const rec of records) {
      if (rec.layer !== 'episodic' || rec.status !== 'active' || !rec.expiresAt) continue
      const expiresMs = Date.parse(rec.expiresAt)
      if (!Number.isFinite(expiresMs) || expiresMs > nowMs) continue

      await this.m3Store.table('memories').update(rec.id, (cur) => ({
        ...cur,
        status: 'archived',
        updatedAt: nowIso,
      }))
      archived += 1
    }

    if (archived > 0) {
      this.refreshPromptCacheSync()
    }
    return archived
  }

  /**
   * Deterministically ingest `ActivityItem`s through Tier 1 governance (`classifyActivityForTier1`),
   * enforcing explicit source consent, stripping raw artifacts from summaries, preserving redacted
   * excerpts in `content`, and never creating `project:transcript-jsonl` or external `user` memories.
   */
  async ingestActivities(
    items: ActivityItem[],
    consentedSources?: SourceConsentState,
  ): Promise<{
    indexed: number
    skippedUnconsented: number
    skippedLocked: number
    skippedTombstone: number
  }> {
    return this.ingestActivitiesInternal(items, consentedSources, { mode: 'all' })
  }

  /**
   * Deterministically index project roots and aliases from `ActivityItem`s while strictly
   * dropping any item whose `sourceId` lacks explicit consent.
   */
  async syncProjectsFromConsentedActivities(
    items: ActivityItem[],
    consentedSources?: SourceConsentState,
  ): Promise<{ indexed: number; skippedUnconsented: number }> {
    const res = await this.ingestActivitiesInternal(items, consentedSources, {
      mode: 'projects_only',
    })
    return {
      indexed: res.indexed,
      skippedUnconsented: res.skippedUnconsented,
    }
  }

  private async ingestActivitiesInternal(
    items: ActivityItem[],
    consentedSources: SourceConsentState | undefined,
    opts: { mode: 'all' | 'projects_only' },
  ): Promise<{
    indexed: number
    skippedUnconsented: number
    skippedLocked: number
    skippedTombstone: number
  }> {
    const consent = consentedSources ?? this.m3Store.getCompanionMeta().sourceConsent
    const allowlistRoots = this.getAllowlistRoots?.() ?? []
    const redactor = this.getRedactor()
    let indexed = 0
    let skippedUnconsented = 0
    let skippedLocked = 0
    let skippedTombstone = 0

    for (const item of items) {
      const mapping = mapActivitySourceToConsent(item.sourceId, consent)
      if (!mapping.consented) {
        skippedUnconsented += 1
        continue
      }

      const existingProjects = this.m3Store
        .table('memories')
        .list()
        .filter((rec) => rec.layer === 'project' && rec.status === 'active')

      const candidate = classifyActivityForTier1(normalizeActivityForTier1(item), {
        allowlistRoots,
        existingProjects,
        redactor,
      })
      if (!candidate) continue

      const rawProjectLabel = item.project?.trim() ?? ''
      const cleanProjectLabel =
        rawProjectLabel &&
        !ABS_PATH_RE.test(rawProjectLabel) &&
        !isNonProjectPathOrLabel(rawProjectLabel) &&
        item.metadata?.isTranscriptLogPath !== true
          ? redactor.redactText(rawProjectLabel)
          : undefined

      let writeInput: WriteMemoryInput
      if (opts.mode === 'projects_only') {
        if (candidate.projectId) {
          const projectTitle = candidate.aliases?.[0] ?? candidate.projectId
          writeInput = {
            layer: 'project',
            canonicalKey: `project:${candidate.projectId}`,
            projectId: candidate.projectId,
            title: projectTitle,
            summary: candidate.summary,
            content: candidate.content,
            aliases: candidate.aliases,
            rootPaths: candidate.rootPaths,
            distillTier: candidate.distillTier,
            speakerAttribution: candidate.speakerAttribution,
            sourceKind: mapping.sourceKind,
            sourceRef: candidate.sourceRef,
            observedAt: candidate.observedAt,
            confidence: candidate.confidence,
            userConfirmed: false,
          }
        } else if (cleanProjectLabel) {
          const projectId = slugifyProjectOrTitle(cleanProjectLabel)
          writeInput = {
            layer: 'project',
            canonicalKey: `project:${projectId}`,
            projectId,
            title: cleanProjectLabel,
            summary: candidate.summary,
            content: candidate.content,
            aliases: [cleanProjectLabel],
            distillTier: candidate.distillTier,
            speakerAttribution: candidate.speakerAttribution,
            sourceKind: mapping.sourceKind,
            sourceRef: candidate.sourceRef,
            observedAt: candidate.observedAt,
            confidence: candidate.confidence,
            userConfirmed: false,
          }
        } else {
          continue
        }
      } else {
        writeInput = {
          layer: candidate.layer,
          canonicalKey: candidate.canonicalKey,
          ...(candidate.projectId !== undefined ? { projectId: candidate.projectId } : {}),
          title: candidate.title,
          summary: candidate.summary,
          content: candidate.content,
          ...(candidate.aliases ? { aliases: candidate.aliases } : {}),
          ...(candidate.rootPaths ? { rootPaths: candidate.rootPaths } : {}),
          distillTier: candidate.distillTier,
          speakerAttribution: candidate.speakerAttribution,
          sourceKind: mapping.sourceKind,
          sourceRef: candidate.sourceRef,
          observedAt: candidate.observedAt,
          confidence: candidate.confidence,
          userConfirmed: false,
        }
      }

      const res = await this.writeMemoryWithConsent(writeInput, consent, {
        trustedUserEdit: false,
      })
      if (res.action === 'created' || res.action === 'merged' || res.action === 'superseded') {
        indexed += 1
      } else if (res.action === 'skipped_user_locked') {
        skippedLocked += 1
      } else if (res.action === 'rejected_tombstone') {
        skippedTombstone += 1
      }
    }

    return { indexed, skippedUnconsented, skippedLocked, skippedTombstone }
  }

  /** Clear cached external Wiki snippets so disabling the bridge takes effect immediately. */
  clearWikiCache(): void {
    this.wikiCacheEpoch += 1
    this.cachedWikiSnippets = []
    this.cachedPromptSnapshot = null
  }

  /** Refresh and cache the companion system prompt snapshot (optionally enriching with Wiki). */
  async buildCachedPromptSnapshot(opts?: { queryHint?: string }): Promise<string> {
    if (!this.m3Store.getCompanionMeta().kbConfig.enabled) {
      this.cachedWikiSnippets = []
    } else if (this.wikiBridge && opts?.queryHint !== undefined) {
      const hint = opts.queryHint.trim()
      if (!hint) {
        this.cachedWikiSnippets = []
      } else {
        const epoch = this.wikiCacheEpoch
        try {
          const snippets = await this.wikiBridge.searchConfirmed(hint, DEFAULT_WIKI_LIMIT)
          if (epoch === this.wikiCacheEpoch && this.m3Store.getCompanionMeta().kbConfig.enabled === true) {
            this.cachedWikiSnippets = Array.isArray(snippets)
              ? snippets.slice(0, DEFAULT_WIKI_LIMIT)
              : []
          }
        } catch {
          if (epoch === this.wikiCacheEpoch) {
            this.cachedWikiSnippets = []
          }
        }
      }
    }

    return this.buildSnapshotSync({ queryText: opts?.queryHint })
  }

  /** Synchronously return the latest cached companion system prompt for live per-turn injection. */
  getCachedPromptSnapshot(): string {
    if (
      this.cachedPromptSnapshot === null ||
      this.cachedMetaSignature !== this.computeMetaSignature()
    ) {
      return this.buildSnapshotSync()
    }
    return this.cachedPromptSnapshot
  }
}
