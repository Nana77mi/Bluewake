import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import { createId, sha256Hex } from '../shared/ids.js'
import type { DailyRecap, WatcherInstance } from '../shared/schemas.js'
import type { ActivityPool } from './activity-pool.js'
import { formatDateInTimezone } from './budget.js'
import { atomicWriteFile, type DafeiyuStore } from './storage.js'

export class RecapConflictError extends Error {
  readonly code: 'recap_user_edited' | 'activity_expired'
  readonly date: string

  constructor(
    code: 'recap_user_edited' | 'activity_expired',
    date: string,
    message?: string,
  ) {
    super(
      message ??
        (code === 'recap_user_edited'
          ? `Recap for ${date} was edited by the user and requires confirmation to overwrite`
          : `Activity logs for ${date} have expired or do not exist`),
    )
    this.name = 'RecapConflictError'
    this.code = code
    this.date = date
  }
}

export interface RecapManagerDeps {
  store: DafeiyuStore
  pool: ActivityPool
  now?: () => number
}

export interface WriteGeneratedRecapOptions {
  date: string
  markdown: string
  watcherId?: string
  mode?: WatcherInstance['mode']
  sourcesUsed: string[]
  itemCounts: Record<string, number>
  automatic: boolean
  confirmOverwrite?: boolean
}

const MAX_LCS_CELLS = 250_000
const DIFF_CONTEXT_LINES = 3

interface DiffOp {
  type: 'equal' | 'delete' | 'insert'
  line: string
  oldIdx: number
  newIdx: number
}

function splitLines(text: string): string[] {
  if (text.length === 0) return []
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const n = oldLines.length
  const m = newLines.length

  if (n * m > MAX_LCS_CELLS) {
    // Guard against O(N*M) blow-up on very large files by emitting a single replacement block
    const ops: DiffOp[] = []
    for (let i = 0; i < n; i += 1) {
      ops.push({ type: 'delete', line: oldLines[i]!, oldIdx: i, newIdx: 0 })
    }
    for (let j = 0; j < m; j += 1) {
      ops.push({ type: 'insert', line: newLines[j]!, oldIdx: n, newIdx: j })
    }
    return ops
  }

  const stride = m + 1
  const dp = new Int32Array((n + 1) * stride)
  for (let i = n - 1; i >= 0; i -= 1) {
    const rowOff = i * stride
    const nextRowOff = (i + 1) * stride
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1]! + 1
      } else {
        const down = dp[nextRowOff + j]!
        const right = dp[rowOff + j + 1]!
        dp[rowOff + j] = down >= right ? down : right
      }
    }
  }

  const ops: DiffOp[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'equal', line: oldLines[i]!, oldIdx: i, newIdx: j })
      i += 1
      j += 1
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      ops.push({ type: 'delete', line: oldLines[i]!, oldIdx: i, newIdx: j })
      i += 1
    } else {
      ops.push({ type: 'insert', line: newLines[j]!, oldIdx: i, newIdx: j })
      j += 1
    }
  }
  while (i < n) {
    ops.push({ type: 'delete', line: oldLines[i]!, oldIdx: i, newIdx: j })
    i += 1
  }
  while (j < m) {
    ops.push({ type: 'insert', line: newLines[j]!, oldIdx: i, newIdx: j })
    j += 1
  }
  return ops
}

/** Format a pure-JS line-by-line unified diff between `oldText` and `newText`. */
export function createUnifiedDiff(filename: string, oldText: string, newText: string): string {
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  const ops = computeLineOps(oldLines, newLines)

  const changedIndices: number[] = []
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.type !== 'equal') {
      changedIndices.push(idx)
    }
  }

  const header = [`--- a/${filename}`, `+++ b/${filename}`]
  if (changedIndices.length === 0) {
    return `${header.join('\n')}\n`
  }

  const hunks: Array<{ start: number; end: number }> = []
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - DIFF_CONTEXT_LINES)
    const end = Math.min(ops.length - 1, idx + DIFF_CONTEXT_LINES)
    const last = hunks[hunks.length - 1]
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end)
    } else {
      hunks.push({ start, end })
    }
  }

  const out: string[] = [...header]
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1)
    let oldCount = 0
    let newCount = 0
    let oldStart = 0
    let newStart = 0
    let setOldStart = false
    let setNewStart = false

    const lines: string[] = []
    for (const op of slice) {
      if (op.type === 'equal') {
        if (!setOldStart) {
          oldStart = op.oldIdx + 1
          setOldStart = true
        }
        if (!setNewStart) {
          newStart = op.newIdx + 1
          setNewStart = true
        }
        oldCount += 1
        newCount += 1
        lines.push(` ${op.line}`)
      } else if (op.type === 'delete') {
        if (!setOldStart) {
          oldStart = op.oldIdx + 1
          setOldStart = true
        }
        if (!setNewStart) {
          newStart = op.newIdx + 1
          setNewStart = true
        }
        oldCount += 1
        lines.push(`-${op.line}`)
      } else {
        if (!setOldStart) {
          oldStart = op.oldIdx + 1
          setOldStart = true
        }
        if (!setNewStart) {
          newStart = op.newIdx + 1
          setNewStart = true
        }
        newCount += 1
        lines.push(`+${op.line}`)
      }
    }

    if (oldCount === 0) oldStart = Math.max(0, oldStart - 1)
    if (newCount === 0) newStart = Math.max(0, newStart - 1)
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    out.push(...lines)
  }

  return `${out.join('\n')}\n`
}

function makeFilenameStamp(nowMs: number): string {
  const iso = new Date(nowMs).toISOString().replace(/[-:.]/g, '')
  const suffix = randomBytes(3).toString('hex')
  return `${iso}_${suffix}`
}

async function readOrEmpty(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }
    throw err
  }
}

/** Manages daily recap files, edit diffs, overwrite snapshots, and user-edit protection. */
export class RecapManager {
  private readonly now: () => number
  private writeChain: Promise<void> = Promise.resolve()

  constructor(private readonly deps: RecapManagerDeps) {
    this.now = deps.now ?? Date.now
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const op = this.writeChain.then(fn, fn)
    this.writeChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  list(): DailyRecap[] {
    return this.deps.store
      .table('recaps')
      .list()
      .sort((a, b) => b.date.localeCompare(a.date))
  }

  async read(
    date: string,
  ): Promise<{ recap: DailyRecap | null; markdown: string; canRegenerate: boolean }> {
    const filePath = this.deps.store.paths.recapFile(date)
    const recap = this.deps.store.table('recaps').get(date) ?? null
    const markdown = await readOrEmpty(filePath)
    const today = formatDateInTimezone(this.now(), this.deps.store.getSettings().timezone)
    const canRegenerate = (await this.deps.pool.hasDate(date)) || date === today
    return { recap, markdown, canRegenerate }
  }

  async saveEdit(
    date: string,
    markdown: string,
  ): Promise<{ recap: DailyRecap; diffPath: string }> {
    return this.enqueueWrite(async () => {
      const nowMs = this.now()
      const nowIso = new Date(nowMs).toISOString()
      const filePath = this.deps.store.paths.recapFile(date)
      const priorMarkdown = await readOrEmpty(filePath)

      const diffText = createUnifiedDiff(`${date}.md`, priorMarkdown, markdown)
      const stamp = makeFilenameStamp(nowMs)
      const diffPath = this.deps.store.paths.recapDiffFile(date, stamp)

      await fs.mkdir(this.deps.store.paths.recapsDiffsDir, { recursive: true })
      await atomicWriteFile(diffPath, diffText)
      await atomicWriteFile(filePath, markdown)

      const existing = this.deps.store.table('recaps').get(date)
      const recap: DailyRecap = {
        date,
        filePath,
        generatedAt: existing?.generatedAt ?? nowIso,
        editedAt: nowIso,
        ...(existing?.watcherId ? { watcherId: existing.watcherId } : {}),
        ...(existing?.mode ? { mode: existing.mode } : {}),
        ...(existing?.sourcesUsed ? { sourcesUsed: [...existing.sourcesUsed] } : {}),
        ...(existing?.itemCounts ? { itemCounts: { ...existing.itemCounts } } : {}),
        contentHash: sha256Hex(markdown),
        userEdited: true,
        lastDiffRef: diffPath,
      }
      await this.deps.store.table('recaps').put(date, recap)

      const fbId = createId('fb', nowMs)
      await this.deps.store.table('feedback_events').put(fbId, {
        id: fbId,
        kind: 'recap_edit',
        refId: date,
        detail: diffPath,
        createdAt: nowIso,
      })

      return { recap, diffPath }
    })
  }

  async writeGenerated(
    opts: WriteGeneratedRecapOptions,
  ): Promise<{ recap: DailyRecap; skippedConflict: boolean }> {
    return this.enqueueWrite(async () => {
      const nowMs = this.now()
      const nowIso = new Date(nowMs).toISOString()
      const filePath = this.deps.store.paths.recapFile(opts.date)
      const existing = this.deps.store.table('recaps').get(opts.date)

      if (existing?.userEdited === true) {
        if (opts.automatic) {
          return { recap: existing, skippedConflict: true }
        }
        if (!opts.confirmOverwrite) {
          throw new RecapConflictError('recap_user_edited', opts.date)
        }

        const currentContent = await readOrEmpty(filePath)
        const stamp = makeFilenameStamp(nowMs)
        const snapshotPath = this.deps.store.paths.recapSnapshotFile(opts.date, stamp)
        await fs.mkdir(this.deps.store.paths.recapsSnapshotsDir, { recursive: true })
        await atomicWriteFile(snapshotPath, currentContent)
      }

      await atomicWriteFile(filePath, opts.markdown)

      const recap: DailyRecap = {
        date: opts.date,
        filePath,
        generatedAt: nowIso,
        ...(opts.watcherId ? { watcherId: opts.watcherId } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}),
        sourcesUsed: [...opts.sourcesUsed],
        itemCounts: { ...opts.itemCounts },
        contentHash: sha256Hex(opts.markdown),
        userEdited: false,
      }
      await this.deps.store.table('recaps').put(opts.date, recap)

      return { recap, skippedConflict: false }
    })
  }
}
