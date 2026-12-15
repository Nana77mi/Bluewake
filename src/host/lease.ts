import fs from 'node:fs/promises'
import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import { atomicWriteFile } from './storage.js'

export interface LeaseRecord {
  instanceId: string
  pid: number
  hostKind: string
  acquiredAt: number
  expiresAt: number
}

export interface LeaseStatus {
  isOwner: boolean
  instanceId: string
  current: LeaseRecord | null
}

export interface OwnerLeaseOptions {
  leaseFile: string
  pid?: number
  hostKind?: string
  ttlMs?: number
  renewMs?: number
  now?: () => number
  isPidAlive?: (pid: number) => boolean
  onChange?: (status: LeaseStatus) => void
}

const CLOCK_SKEW_MULTIPLIER = 5

/** Probe whether an OS process is alive (`EPERM` means alive under another user/elevation). */
export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function parseLeaseRecord(raw: string): LeaseRecord | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const rec = parsed as Record<string, unknown>
  if (
    typeof rec.instanceId !== 'string' ||
    rec.instanceId.length === 0 ||
    typeof rec.pid !== 'number' ||
    !Number.isInteger(rec.pid) ||
    rec.pid <= 0 ||
    typeof rec.hostKind !== 'string' ||
    rec.hostKind.length === 0 ||
    typeof rec.acquiredAt !== 'number' ||
    !Number.isFinite(rec.acquiredAt) ||
    typeof rec.expiresAt !== 'number' ||
    !Number.isFinite(rec.expiresAt)
  ) {
    return null
  }
  return {
    instanceId: rec.instanceId,
    pid: rec.pid,
    hostKind: rec.hostKind,
    acquiredAt: rec.acquiredAt,
    expiresAt: rec.expiresAt,
  }
}

function cloneStatus(status: LeaseStatus): LeaseStatus {
  return {
    isOwner: status.isOwner,
    instanceId: status.instanceId,
    current: status.current ? { ...status.current } : null,
  }
}

/**
 * Single-owner file lease manager for `$DSH_HOME/dafeiyu/owner.lease`.
 * Ensures only one DSH host process runs scheduled watchers, polling, and mutating work.
 */
export class OwnerLease {
  readonly instanceId: string
  private readonly leaseFile: string
  private readonly pid: number
  private readonly hostKind: string
  private readonly ttlMs: number
  private readonly renewMs: number
  private readonly now: () => number
  private readonly isPidAlive: (pid: number) => boolean
  private readonly onChange?: (status: LeaseStatus) => void

  private currentStatus: LeaseStatus
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false
  private opChain: Promise<void> = Promise.resolve()

  constructor(options: OwnerLeaseOptions) {
    this.instanceId = createId('inst')
    this.leaseFile = options.leaseFile
    this.pid = options.pid ?? process.pid
    this.hostKind = options.hostKind ?? 'dsh'
    this.ttlMs = options.ttlMs ?? DEFAULTS.leaseTtlMs
    this.renewMs = options.renewMs ?? DEFAULTS.leaseRenewMs
    this.now = options.now ?? (() => Date.now())
    this.isPidAlive = options.isPidAlive ?? defaultIsPidAlive
    this.onChange = options.onChange
    this.currentStatus = {
      isOwner: false,
      instanceId: this.instanceId,
      current: null,
    }
  }

  /** Return a defensive copy of the current lease status. */
  status(): LeaseStatus {
    return cloneStatus(this.currentStatus)
  }

  /** Start periodic lease acquisition/renewal polling and perform the initial check. */
  async start(): Promise<LeaseStatus> {
    this.running = true
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.running) return
        void this.tick().catch(() => {
          // Background timer ticks must never produce unhandled rejections.
        })
      }, this.renewMs)
      this.timer.unref?.()
    }
    return this.enqueue(async () => (this.running ? this.reconcile() : this.status()))
  }

  /** Run a single acquisition, renewal, or passive takeover check. */
  async tick(): Promise<LeaseStatus> {
    return this.enqueue(() => this.reconcile())
  }

  /** Attempt immediate takeover if the current lease is missing, corrupt, expired, skewed, or dead. */
  async forceTakeoverIfDead(): Promise<boolean> {
    const next = await this.enqueue(() => this.reconcile())
    return next.isOwner
  }

  /** Stop renewal polling and remove `owner.lease` only if this instance still owns it on disk. */
  async stop(): Promise<void> {
    this.running = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    await this.enqueue(async () => {
      const diskRecord = await this.readLeaseRecord()
      if (diskRecord !== null && diskRecord.instanceId === this.instanceId) {
        await fs.rm(this.leaseFile, { force: true })
      }
      this.currentStatus = {
        isOwner: false,
        instanceId: this.instanceId,
        current: null,
      }
    })
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn)
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async readLeaseRecord(): Promise<LeaseRecord | null> {
    try {
      const raw = await fs.readFile(this.leaseFile, 'utf8')
      return parseLeaseRecord(raw)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null
      }
      throw err
    }
  }

  private isReclaimable(record: LeaseRecord, nowMs: number): boolean {
    if (nowMs > record.expiresAt) {
      return true
    }
    if (record.expiresAt > nowMs + CLOCK_SKEW_MULTIPLIER * this.ttlMs) {
      return true
    }
    return !this.isPidAlive(record.pid)
  }

  private async reconcile(): Promise<LeaseStatus> {
    const nowMs = this.now()
    const diskRecord = await this.readLeaseRecord()

    const isOurs = diskRecord !== null && diskRecord.instanceId === this.instanceId
    const canClaim = diskRecord === null || isOurs || this.isReclaimable(diskRecord, nowMs)

    if (!canClaim) {
      return this.applyStatus({
        isOwner: false,
        instanceId: this.instanceId,
        current: diskRecord,
      })
    }

    const acquiredAt = isOurs && diskRecord.acquiredAt <= nowMs ? diskRecord.acquiredAt : nowMs
    const candidate: LeaseRecord = {
      instanceId: this.instanceId,
      pid: this.pid,
      hostKind: this.hostKind,
      acquiredAt,
      expiresAt: nowMs + this.ttlMs,
    }

    await atomicWriteFile(this.leaseFile, JSON.stringify(candidate))
    const confirmed = await this.readLeaseRecord()

    if (confirmed !== null && confirmed.instanceId === this.instanceId) {
      return this.applyStatus({
        isOwner: true,
        instanceId: this.instanceId,
        current: confirmed,
      })
    }

    return this.applyStatus({
      isOwner: false,
      instanceId: this.instanceId,
      current: confirmed,
    })
  }

  private applyStatus(next: LeaseStatus): LeaseStatus {
    const changed = next.isOwner !== this.currentStatus.isOwner
    this.currentStatus = cloneStatus(next)
    const snapshot = this.status()
    if (changed) {
      this.onChange?.(snapshot)
    }
    return snapshot
  }
}
