import { M3_DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import type { CatchupCheckpoint, CatchupCheckpointItem } from '../shared/m3-schemas.js'
import type { CollectSourcesResult } from './activity-pool.js'
import { isSourceIdConsented } from './companion-tools.js'
import type { M3Store } from './m3-storage.js'
import {
  hashSignal,
  pruneRecentHashes,
  type CompanionNoticeSink,
  type ProactivityEngine,
} from './proactivity.js'
import { compileRedactor } from './redaction.js'
import type { SentinelEnv } from './sentinel.js'

export interface CatchupFinding {
  key: string
  kind: string
  label: string
  summary: string
  urgency?: 'low' | 'normal' | 'high'
}

export interface CatchupItemExecutionResult {
  findings: CatchupFinding[]
  cursor?: unknown
  skippedReason?: string
}

export interface InterruptedRunInfo {
  id: string
  taskCardId: string
  title?: string
  status: string
}

export interface DeferredNoticeInfo {
  id: string
  kind: string
  title: string
  summary: string
}

export interface CatchupRunResult {
  status:
    | 'skipped_no_gap'
    | 'skipped_not_owner'
    | 'completed_silent'
    | 'completed_notified'
    | 'interrupted'
  checkpoint: CatchupCheckpoint | null
  findings: CatchupFinding[]
  noticeText: string | null
}

export interface CatchupManagerDeps {
  m3Store: M3Store
  companion: CompanionNoticeSink
  proactivity?: ProactivityEngine
  isLeaseOwner: () => boolean
  getAllowlistRoots: () => readonly string[]
  getSentinelEnv: () => SentinelEnv
  getCustomRedactionPatterns?: () => readonly string[] | undefined
  collectConsentedSources?: (opts: {
    sourceIds: readonly string[]
    since?: string
    limit?: number
  }) => Promise<CollectSourcesResult>
  listInterruptedRuns?: (windowStartIso: string) => InterruptedRunInfo[]
  peekDeferredNotifications?: () => DeferredNoticeInfo[]
  markDeferredDelivered?: (ids: readonly string[]) => Promise<void>
  buildItems?: (ctx: {
    reason: 'cold_restart' | 'sleep_wake'
    windowStart: string
    windowEnd: string
  }) => CatchupCheckpointItem[] | Promise<CatchupCheckpointItem[]>
  executeItem?: (
    item: CatchupCheckpointItem,
    ctx: { windowStart: string; windowEnd: string; signal?: AbortSignal },
  ) => Promise<CatchupItemExecutionResult>
  now?: () => number
  monitorTickMs?: number
  cleanActivePersistMs?: number
}

const GLOBAL_BG_SOURCES = ['dsh', 'codex', 'agy', 'github'] as const
const DEFAULT_MONITOR_TICK_MS = 30_000
const DEFAULT_CLEAN_ACTIVE_PERSIST_MS = 60_000

/**
 * Format an honest catch-up summary notice.
 * - Returns `null` ONLY when every single item is `'done'` and `findings.length === 0`.
 * - NEVER emits "没有异常", "无异常", "一切正常", or "all clear" when ANY item is
 *   `'pending'`, `'failed'`, or `'skipped'`.
 */
export function formatCatchupSummary(
  checkpoint: CatchupCheckpoint,
  findings: readonly CatchupFinding[],
): string | null {
  const doneItems = checkpoint.items.filter((i) => i.status === 'done')
  const pendingItems = checkpoint.items.filter((i) => i.status === 'pending')
  const failedItems = checkpoint.items.filter((i) => i.status === 'failed')
  const skippedItems = checkpoint.items.filter((i) => i.status === 'skipped')
  const incomplete = pendingItems.length > 0 || failedItems.length > 0 || skippedItems.length > 0

  if (!incomplete && findings.length === 0) {
    return null
  }

  const lines: string[] = []
  const reasonLabel = checkpoint.reason === 'sleep_wake' ? '休眠恢复' : '重启恢复'

  if (incomplete) {
    lines.push(`${reasonLabel}补查未全部完成，尚不能确认所有检查项均已覆盖：`)
    if (doneItems.length > 0) {
      lines.push(`- 已检查：${doneItems.map((i) => i.label).join('、')}`)
    } else {
      lines.push('- 已检查：暂无完成项')
    }
    if (pendingItems.length > 0) {
      lines.push(`- 待继续检查：${pendingItems.map((i) => i.label).join('、')}`)
    }
    if (failedItems.length > 0) {
      lines.push(
        `- 检查失败：${failedItems.map((i) => (i.error ? `${i.label}（${i.error}）` : i.label)).join('、')}`,
      )
    }
    if (skippedItems.length > 0) {
      lines.push(
        `- 已跳过：${skippedItems.map((i) => (i.error ? `${i.label}（${i.error}）` : i.label)).join('、')}`,
      )
    }
  } else {
    lines.push(`${reasonLabel}补查发现 ${findings.length} 条需要留意的事项：`)
  }

  if (findings.length > 0) {
    lines.push(...findings.slice(0, 8).map((f) => `- [${f.label}] ${f.summary}`))
    if (findings.length > 8) {
      lines.push(`- 其余 ${findings.length - 8} 条已折叠`)
    }
  }

  return lines.join('\n')
}

function extractStoredFindings(checkpoint: CatchupCheckpoint): CatchupFinding[] {
  const out: CatchupFinding[] = []
  for (const item of checkpoint.items) {
    if (
      item.status === 'done' &&
      item.cursor &&
      typeof item.cursor === 'object' &&
      Array.isArray((item.cursor as { findings?: unknown }).findings)
    ) {
      for (const raw of (item.cursor as { findings: CatchupFinding[] }).findings) {
        if (raw && typeof raw.summary === 'string' && typeof raw.label === 'string') {
          out.push(raw)
        }
      }
    }
  }
  return out
}

function extractStoredDeferredIds(checkpoint: CatchupCheckpoint): string[] {
  const ids = new Set<string>()
  for (const item of checkpoint.items) {
    if (
      item.kind === 'deferred_notices' &&
      item.status === 'done' &&
      item.cursor &&
      typeof item.cursor === 'object' &&
      Array.isArray((item.cursor as { deferredIds?: unknown }).deferredIds)
    ) {
      for (const raw of (item.cursor as { deferredIds: unknown[] }).deferredIds) {
        if (typeof raw === 'string' && raw.length > 0) ids.add(raw)
      }
    }
  }
  return Array.from(ids)
}

/**
 * Manages sleep/wake wall-clock drift detection, cold-restart gap detection,
 * per-item persisted checkpoint resumption, and honest aggregated catch-up reporting.
 */
export class CatchupManager {
  private readonly deps: CatchupManagerDeps
  private readonly now: () => number
  private monitorTimer: ReturnType<typeof setInterval> | null = null
  private lastHeartbeatAt: number | null = null
  private lastPersistedCleanAt: number | null = null
  private inFlight: Promise<CatchupRunResult> | null = null
  private stopped = false

  constructor(deps: CatchupManagerDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
  }

  private getRedactor() {
    const custom = this.deps.getCustomRedactionPatterns?.()
    return compileRedactor(custom ? [...custom] : undefined)
  }

  /** Start 30s sleep/wake wall-clock drift monitoring and 60s `lastCleanActiveAt` heartbeats. */
  startMonitor(): void {
    this.stopMonitorTimerOnly()
    this.stopped = false
    const current = this.now()
    this.lastHeartbeatAt = current
    this.lastPersistedCleanAt = current
    const tickMs = Math.max(1000, this.deps.monitorTickMs ?? DEFAULT_MONITOR_TICK_MS)

    this.monitorTimer = setInterval(() => {
      void this.tickMonitor().catch(() => {})
    }, tickMs)
    this.monitorTimer.unref?.()
  }

  private stopMonitorTimerOnly(): void {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer)
      this.monitorTimer = null
    }
  }

  /** Stop monitoring and persist `lastCleanActiveAt` if currently lease owner. */
  stopMonitor(): void {
    this.stopped = true
    this.stopMonitorTimerOnly()
    this.lastHeartbeatAt = null
    if (this.deps.isLeaseOwner()) {
      const cleanIso = new Date(this.now()).toISOString()
      void this.deps.m3Store
        .updateProactivityState((cur) => ({
          ...cur,
          lastCleanActiveAt: cleanIso,
        }))
        .catch(() => {})
    }
  }

  /** Execute one wall-clock drift check tick (also invoked directly by deterministic tests). */
  async tickMonitor(): Promise<CatchupRunResult | null> {
    if (this.stopped || !this.deps.isLeaseOwner()) {
      return null
    }
    const current = this.now()
    const priorHeartbeat = this.lastHeartbeatAt
    this.lastHeartbeatAt = current

    if (
      priorHeartbeat !== null &&
      current - priorHeartbeat >= M3_DEFAULTS.catchupSleepDriftMs
    ) {
      const res = await this.runOrResumeCatchup('sleep_wake')
      this.lastPersistedCleanAt = this.now()
      return res
    }

    const persistInterval = this.deps.cleanActivePersistMs ?? DEFAULT_CLEAN_ACTIVE_PERSIST_MS
    if (
      this.lastPersistedCleanAt === null ||
      current - this.lastPersistedCleanAt >= persistInterval
    ) {
      this.lastPersistedCleanAt = current
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        lastCleanActiveAt: new Date(current).toISOString(),
      }))
    }

    return null
  }

  /** Check on owner boot whether an incomplete checkpoint must resume or a cold-restart gap occurred. */
  async checkRestartGapOnBoot(opts?: { signal?: AbortSignal }): Promise<CatchupRunResult> {
    if (!this.deps.isLeaseOwner()) {
      return {
        status: 'skipped_not_owner',
        checkpoint: null,
        findings: [],
        noticeText: null,
      }
    }

    const state = this.deps.m3Store.getProactivityState()
    if (state.activeCatchupCheckpoint && !state.activeCatchupCheckpoint.completed) {
      return this.runOrResumeCatchup(state.activeCatchupCheckpoint.reason, opts)
    }

    if (state.lastCleanActiveAt) {
      const lastMs = Date.parse(state.lastCleanActiveAt)
      if (Number.isFinite(lastMs) && this.now() - lastMs >= M3_DEFAULTS.catchupRestartGapMs) {
        return this.runOrResumeCatchup('cold_restart', opts)
      }
    }

    return {
      status: 'skipped_no_gap',
      checkpoint: null,
      findings: [],
      noticeText: null,
    }
  }

  /** Run a bounded catch-up pass or resume strictly from `pending` items of an incomplete checkpoint. */
  runOrResumeCatchup(
    reason: 'cold_restart' | 'sleep_wake',
    opts?: { signal?: AbortSignal },
  ): Promise<CatchupRunResult> {
    if (this.inFlight) {
      return this.inFlight
    }
    const op = this.runOrResumeCatchupImpl(reason, opts).finally(() => {
      if (this.inFlight === op) {
        this.inFlight = null
      }
    })
    this.inFlight = op
    return op
  }

  private async runOrResumeCatchupImpl(
    reason: 'cold_restart' | 'sleep_wake',
    opts?: { signal?: AbortSignal },
  ): Promise<CatchupRunResult> {
    if (!this.deps.isLeaseOwner()) {
      return {
        status: 'skipped_not_owner',
        checkpoint: null,
        findings: [],
        noticeText: null,
      }
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const state = this.deps.m3Store.getProactivityState()

    let checkpoint: CatchupCheckpoint
    if (state.activeCatchupCheckpoint && !state.activeCatchupCheckpoint.completed) {
      checkpoint = structuredClone(state.activeCatchupCheckpoint)
    } else {
      const windowStart = state.lastCleanActiveAt ?? new Date(nowMs - M3_DEFAULTS.catchupRestartGapMs).toISOString()
      const items = this.deps.buildItems
        ? await this.deps.buildItems({ reason, windowStart, windowEnd: nowIso })
        : this.buildDefaultItems(windowStart, nowIso)
      checkpoint = {
        runId: createId('cp', nowMs),
        reason,
        startedAt: nowIso,
        updatedAt: nowIso,
        windowStart,
        windowEnd: nowIso,
        completed: false,
        items: items.map((i) => ({ ...i })),
      }
      await this.persistCheckpoint(checkpoint)
    }

    const redactor = this.getRedactor()
    const findings: CatchupFinding[] = extractStoredFindings(checkpoint).map((f) => ({
      ...f,
      label: redactor.redactText(f.label),
      summary: redactor.redactText(f.summary),
    }))
    let interrupted = false

    for (let i = 0; i < checkpoint.items.length; i += 1) {
      const item = checkpoint.items[i]!
      if (item.status !== 'pending') {
        continue
      }
      if (opts?.signal?.aborted || this.stopped) {
        interrupted = true
        break
      }

      try {
        const res = this.deps.executeItem
          ? await this.deps.executeItem(item, {
              windowStart: checkpoint.windowStart,
              windowEnd: checkpoint.windowEnd,
              signal: opts?.signal,
            })
          : await this.executeDefaultItem(item, checkpoint.windowStart, checkpoint.windowEnd)

        if (res.skippedReason) {
          checkpoint.items[i] = {
            ...item,
            status: 'skipped',
            error: redactor.redactText(res.skippedReason),
            findingCount: 0,
          }
        } else {
          const redactedFindings = res.findings.map((f) => ({
            ...f,
            label: redactor.redactText(f.label),
            summary: redactor.redactText(f.summary),
          }))
          if (redactedFindings.length > 0) {
            findings.push(...redactedFindings)
          }
          const cursorObj =
            redactedFindings.length > 0
              ? {
                  ...(res.cursor && typeof res.cursor === 'object' ? res.cursor : { value: res.cursor }),
                  findings: redactedFindings,
                }
              : res.cursor
          checkpoint.items[i] = {
            ...item,
            status: 'done',
            cursor: cursorObj,
            findingCount: redactedFindings.length,
          }
        }
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : String(err)
        checkpoint.items[i] = {
          ...item,
          status: 'failed',
          error: redactor.redactText(rawMessage),
        }
      }

      checkpoint.updatedAt = new Date(this.now()).toISOString()
      await this.persistCheckpoint(checkpoint)

      if (opts?.signal?.aborted || this.stopped) {
        const hasMorePending = checkpoint.items.some((entry) => entry.status === 'pending')
        if (hasMorePending) {
          interrupted = true
          break
        }
      }
    }

    const hasPending = checkpoint.items.some((entry) => entry.status === 'pending')
    if (interrupted || hasPending) {
      checkpoint.completed = false
      checkpoint.updatedAt = new Date(this.now()).toISOString()
      await this.persistCheckpoint(checkpoint)
      const rawNotice = formatCatchupSummary(checkpoint, findings)
      const noticeText = rawNotice !== null ? redactor.redactText(rawNotice) : null
      return {
        status: 'interrupted',
        checkpoint,
        findings,
        noticeText,
      }
    }

    const rawNotice = formatCatchupSummary(checkpoint, findings)
    const noticeText = rawNotice !== null ? redactor.redactText(rawNotice) : null
    const deferredIds = extractStoredDeferredIds(checkpoint)

    if (noticeText === null) {
      if (deferredIds.length > 0) {
        await this.deps.markDeferredDelivered?.(deferredIds)
      }
      checkpoint.completed = true
      checkpoint.updatedAt = new Date(this.now()).toISOString()
      await this.deps.m3Store.updateProactivityState((cur) => ({
        ...cur,
        activeCatchupCheckpoint: checkpoint,
        lastCleanActiveAt: checkpoint.updatedAt,
      }))
      return {
        status: 'completed_silent',
        checkpoint,
        findings,
        noticeText: null,
      }
    }

    const summary =
      checkpoint.items.some((i) => i.status === 'failed' || i.status === 'skipped')
        ? '补查部分未完成'
        : `补查发现 ${findings.length} 项更新`

    // Deliver BEFORE marking checkpoint completed or deferred notifications delivered,
    // so delivery failures preserve the checkpoint and undelivered items for retry.
    await this.deps.companion.deliverProactiveNotice({
      kind: 'dafeiyu-proactive',
      summary,
      text: noticeText,
      incrementUnread: true,
    })

    if (deferredIds.length > 0) {
      await this.deps.markDeferredDelivered?.(deferredIds)
    }

    checkpoint.completed = true
    checkpoint.updatedAt = new Date(this.now()).toISOString()
    const updatedMs = Date.parse(checkpoint.updatedAt)
    await this.deps.m3Store.updateProactivityState((cur) => {
      const nextHashes = pruneRecentHashes(cur.recentSignalHashes, updatedMs)
      for (const finding of findings) {
        nextHashes[hashSignal(`catchup:${finding.key}:${finding.summary}`)] = checkpoint.updatedAt
      }
      return {
        ...cur,
        activeCatchupCheckpoint: checkpoint,
        lastCleanActiveAt: checkpoint.updatedAt,
        lastProactiveAt: checkpoint.updatedAt,
        recentSignalHashes: nextHashes,
      }
    })

    return {
      status: 'completed_notified',
      checkpoint,
      findings,
      noticeText,
    }
  }

  private async persistCheckpoint(checkpoint: CatchupCheckpoint): Promise<void> {
    const copy = structuredClone(checkpoint)
    await this.deps.m3Store.updateProactivityState((cur) => ({
      ...cur,
      activeCatchupCheckpoint: copy,
    }))
  }

  private buildDefaultItems(windowStart: string, windowEnd: string): CatchupCheckpointItem[] {
    const items: CatchupCheckpointItem[] = []
    const meta = this.deps.m3Store.getCompanionMeta()

    // 1. Active commitment probes (scoped; run even when globalBgProactiveEnabled === false)
    const activeCommitments = this.deps.m3Store
      .table('commitments')
      .list()
      .filter((c) => c.state === 'active')
    for (const cmt of activeCommitments) {
      if (cmt.triggerSpec.probe?.kind === 'workspace_file_tail') {
        items.push({
          key: `commitment:${cmt.id}`,
          kind: 'commitment_probe',
          label: `委托监控 ${cmt.statement.slice(0, 40)}`,
          status: 'pending',
          cursor: { commitmentId: cmt.id, lastByteOffset: cmt.triggerSpec.probe.lastByteOffset ?? 0 },
        })
      } else if (
        cmt.triggerSpec.probe?.kind === 'activity_sources' ||
        (cmt.triggerSpec.sourceIds?.length ?? 0) > 0
      ) {
        items.push({
          key: `commitment_src:${cmt.id}`,
          kind: 'commitment_source',
          label: `委托来源检查 ${cmt.statement.slice(0, 40)}`,
          status: 'pending',
          cursor: { commitmentId: cmt.id, since: cmt.lastCheckedAt ?? windowStart },
        })
      }
    }

    // 2. Due snoozes / due reminders
    const endMs = Date.parse(windowEnd)
    const dueMatters = this.deps.m3Store
      .table('matters')
      .list()
      .filter((m) => m.state === 'snoozed' && m.snoozeUntil && Date.parse(m.snoozeUntil) <= endMs)
    const dueCommitments = this.deps.m3Store
      .table('commitments')
      .list()
      .filter((c) => c.state === 'active' && c.triggerSpec.dueAt && Date.parse(c.triggerSpec.dueAt) <= endMs)
    if (dueMatters.length > 0 || dueCommitments.length > 0) {
      items.push({
        key: 'due_reminders',
        kind: 'due_reminders',
        label: '到期提醒与延后事项',
        status: 'pending',
      })
    }

    // 3. Interrupted TaskRun reconciliation
    const interruptedRuns = this.deps.listInterruptedRuns?.(windowStart) ?? []
    if (interruptedRuns.length > 0) {
      items.push({
        key: 'interrupted_runs',
        kind: 'interrupted_runs',
        label: '中断后台任务对账',
        status: 'pending',
      })
    }

    // 4. Deferred quiet-hour items
    const deferred = this.deps.peekDeferredNotifications?.() ?? []
    if (deferred.length > 0) {
      items.push({
        key: 'deferred_notices',
        kind: 'deferred_notices',
        label: '静默时段积压通知',
        status: 'pending',
      })
    }

    // 5. Consented global sources ONLY when globalBgProactiveEnabled === true
    if (meta.globalBgProactiveEnabled === true && this.deps.collectConsentedSources) {
      for (const src of GLOBAL_BG_SOURCES) {
        if (!isSourceIdConsented(src, meta.sourceConsent)) continue
        items.push({
          key: `source:${src}`,
          kind: 'global_source',
          label: `${src} 增量活动补扫`,
          status: 'pending',
        })
      }
    }

    return items
  }

  private async executeDefaultItem(
    item: CatchupCheckpointItem,
    windowStart: string,
    windowEnd: string,
  ): Promise<CatchupItemExecutionResult> {
    if (item.kind === 'commitment_probe') {
      const commitmentId = item.key.slice('commitment:'.length)
      const cmt = this.deps.m3Store.table('commitments').get(commitmentId)
      if (!cmt || cmt.state !== 'active') {
        return { findings: [], skippedReason: '委托已非活跃状态' }
      }
      if (!this.deps.proactivity) {
        return { findings: [], skippedReason: 'proactivity engine unavailable' }
      }
      const sig = await this.deps.proactivity.probeCommitmentFileTail(
        cmt,
        windowEnd,
        M3_DEFAULTS.catchupFileTailBytes,
      )
      const updated = this.deps.m3Store.table('commitments').get(commitmentId)
      const cursor = { lastByteOffset: updated?.triggerSpec.probe?.lastByteOffset ?? 0 }
      if (!sig) {
        return { findings: [], cursor }
      }
      return {
        cursor,
        findings: [
          {
            key: sig.id,
            kind: 'commitment_probe',
            label: item.label,
            summary: sig.matchedEvidence ? `${sig.summary}：${sig.matchedEvidence.slice(0, 200)}` : sig.summary,
            urgency: 'high',
          },
        ],
      }
    }

    if (item.kind === 'commitment_source') {
      const commitmentId = item.key.slice('commitment_src:'.length)
      const cmt = this.deps.m3Store.table('commitments').get(commitmentId)
      if (!cmt || cmt.state !== 'active') {
        return { findings: [], skippedReason: '委托已非活跃状态' }
      }
      if (!this.deps.collectConsentedSources) {
        return { findings: [], skippedReason: 'collectConsentedSources unavailable' }
      }
      const consent = this.deps.m3Store.getCompanionMeta().sourceConsent
      const allowed = Array.from(new Set(cmt.triggerSpec.sourceIds ?? [])).filter((id) =>
        isSourceIdConsented(id, consent),
      )
      if (allowed.length === 0) {
        return { findings: [], skippedReason: '委托指定的数据源均未授权' }
      }
      const res = await this.deps.collectConsentedSources({
        sourceIds: allowed,
        since: cmt.lastCheckedAt ?? windowStart,
        limit: M3_DEFAULTS.catchupMaxItemsPerSource,
      })
      const keywords = (cmt.triggerSpec.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
      const matched = res.items.filter((entry) => {
        if (keywords.length === 0) return true
        const hay = `${entry.title}\n${entry.summary}`.toLowerCase()
        return keywords.some((kw) => hay.includes(kw))
      })
      await this.deps.m3Store.table('commitments').update(cmt.id, (cur) => ({
        ...cur,
        lastCheckedAt: windowEnd,
        updatedAt: windowEnd,
      }))
      return {
        cursor: { since: windowEnd, count: matched.length },
        findings: matched.slice(0, 5).map((entry) => ({
          key: `cmt_src:${cmt.id}:${entry.sourceRef}`,
          kind: 'commitment_source',
          label: item.label,
          summary: `${entry.title}${entry.summary && entry.summary !== entry.title ? `：${entry.summary.slice(0, 120)}` : ''}`,
          urgency: keywords.length > 0 ? 'high' : 'normal',
        })),
      }
    }

    if (item.kind === 'due_reminders') {
      const endMs = Date.parse(windowEnd)
      const findings: CatchupFinding[] = []
      for (const m of this.deps.m3Store.table('matters').list()) {
        if (m.state === 'snoozed' && m.snoozeUntil && Date.parse(m.snoozeUntil) <= endMs) {
          findings.push({
            key: `matter:${m.id}`,
            kind: 'due_matter',
            label: m.title,
            summary: `已到延后提醒时间（${m.snoozeUntil}）`,
            urgency: 'normal',
          })
        }
      }
      for (const c of this.deps.m3Store.table('commitments').list()) {
        if (c.state === 'active' && c.triggerSpec.dueAt && Date.parse(c.triggerSpec.dueAt) <= endMs) {
          findings.push({
            key: `commitment:${c.id}`,
            kind: 'due_commitment',
            label: c.statement,
            summary: `承诺检查已到期（${c.triggerSpec.dueAt}）`,
            urgency: 'high',
          })
        }
      }
      return { findings }
    }

    if (item.kind === 'interrupted_runs') {
      const runs = this.deps.listInterruptedRuns?.(windowStart) ?? []
      return {
        findings: runs.map((r) => ({
          key: `run:${r.id}`,
          kind: 'interrupted_run',
          label: r.title ?? r.taskCardId,
          summary: `后台任务在离线/重启期间中断（状态：${r.status}），如需继续可重新运行。`,
          urgency: 'high',
        })),
      }
    }

    if (item.kind === 'deferred_notices') {
      const notices = this.deps.peekDeferredNotifications?.() ?? []
      if (notices.length === 0) return { findings: [] }
      const redactor = this.getRedactor()
      return {
        cursor: { deferredIds: notices.map((n) => n.id) },
        findings: notices.map((n) => ({
          key: `deferred:${n.id}`,
          kind: 'deferred_notice',
          label: redactor.redactText(n.title),
          summary: redactor.redactText(n.summary).slice(0, 200),
          urgency: 'normal',
        })),
      }
    }

    if (item.kind === 'global_source') {
      const meta = this.deps.m3Store.getCompanionMeta()
      const src = item.key.slice('source:'.length)
      if (!meta.globalBgProactiveEnabled || !isSourceIdConsented(src, meta.sourceConsent)) {
        return { findings: [], skippedReason: '未开启全局关注或数据源未授权' }
      }
      if (!this.deps.collectConsentedSources) {
        return { findings: [], skippedReason: 'collectConsentedSources unavailable' }
      }
      const res = await this.deps.collectConsentedSources({
        sourceIds: [src],
        since: windowStart,
        limit: M3_DEFAULTS.catchupMaxItemsPerSource,
      })
      return {
        cursor: { since: windowEnd, count: res.items.length },
        findings: res.items.slice(0, 5).map((entry) => ({
          key: `src:${src}:${entry.sourceRef}`,
          kind: 'global_source',
          label: src,
          summary: `${entry.title}${entry.summary && entry.summary !== entry.title ? `：${entry.summary.slice(0, 120)}` : ''}`,
          urgency: 'normal',
        })),
      }
    }

    return { findings: [], skippedReason: `unknown item kind: ${item.kind}` }
  }
}
