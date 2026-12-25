import type { TaskCard, TaskRun } from './schemas.js'

export type LosslessJsonPrimitive = string | number | boolean | null
export type LosslessJsonValue =
  | LosslessJsonPrimitive
  | LosslessJsonValue[]
  | { [key: string]: LosslessJsonValue }

function hasPlainObjectPrototype(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasPlainArrayPrototype(value: unknown[]): boolean {
  return Object.getPrototypeOf(value) === Array.prototype
}

/**
 * Exact structural checker matching DSH 0.3.x `walkJsonValue(value, false) === true`.
 * Rejects explicit `undefined` own keys, `NaN`, `±Infinity`, `-0`, non-plain object/array
 * prototypes (`Date`, `Map`, `Set`, class instances), non-enumerable/symbol keys, sparse arrays,
 * arrays with extra properties, functions, bigints, and circular references.
 */
export function isLosslessJsonValue(value: unknown): boolean {
  const ancestors = new Set<object>()

  const check = (current: unknown): boolean => {
    if (current === null) return true
    const t = typeof current
    if (t === 'boolean' || t === 'string') return true
    if (t === 'number') {
      return Number.isFinite(current) && !Object.is(current, -0)
    }
    if (t !== 'object') return false

    const obj = current as object
    if (ancestors.has(obj)) return false

    if (Array.isArray(obj)) {
      if (!hasPlainArrayPrototype(obj)) return false
      const length = obj.length
      if (Reflect.ownKeys(obj).length !== length + 1) return false
      ancestors.add(obj)
      for (let i = 0; i < length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(obj, i)) {
          ancestors.delete(obj)
          return false
        }
        if (!check(obj[i])) {
          ancestors.delete(obj)
          return false
        }
      }
      ancestors.delete(obj)
      return true
    }

    if (!hasPlainObjectPrototype(obj)) return false
    const ownKeys = Reflect.ownKeys(obj)
    for (const key of ownKeys) {
      if (typeof key !== 'string') return false
      const desc = Object.getOwnPropertyDescriptor(obj, key)
      if (!desc || !desc.enumerable) return false
    }

    ancestors.add(obj)
    const rec = obj as Record<string, unknown>
    for (const key of ownKeys as string[]) {
      if (!check(rec[key])) {
        ancestors.delete(obj)
        return false
      }
    }
    ancestors.delete(obj)
    return true
  }

  return check(value)
}

/**
 * Convert any host value into a fresh, detached lossless JSON value that strictly satisfies
 * DSH 0.3.x `walkJsonValue` / `isLosslessJsonValue` (strips explicit `undefined` keys, converts
 * `-0` -> `0`, non-finite numbers -> `null`, `Date` -> ISO string, `Set`/`Map`/`Error` -> plain JSON).
 */
export function toLosslessJson(value: unknown): LosslessJsonValue {
  const ancestors = new Set<object>()

  const convert = (current: unknown): LosslessJsonValue => {
    if (current === null || current === undefined) return null
    const t = typeof current
    if (t === 'boolean' || t === 'string') return current as boolean | string
    if (t === 'number') {
      if (!Number.isFinite(current)) return null
      return Object.is(current, -0) ? 0 : (current as number)
    }
    if (t === 'bigint') return current.toString()
    if (t !== 'object') return null

    const obj = current as object
    if (ancestors.has(obj)) return '[Circular]'

    if (obj instanceof Date) {
      return Number.isFinite(obj.getTime()) ? obj.toISOString() : null
    }
    if (obj instanceof Error) {
      return { name: obj.name || 'Error', message: obj.message || '' }
    }
    if (obj instanceof RegExp) {
      return obj.toString()
    }

    ancestors.add(obj)
    try {
      if (Array.isArray(obj)) {
        const out: LosslessJsonValue[] = []
        for (let i = 0; i < obj.length; i += 1) {
          out.push(Object.prototype.hasOwnProperty.call(obj, i) ? convert(obj[i]) : null)
        }
        return out
      }

      if (obj instanceof Set) {
        const out: LosslessJsonValue[] = []
        for (const item of obj) {
          out.push(convert(item))
        }
        return out
      }

      if (obj instanceof Map) {
        const out: { [key: string]: LosslessJsonValue } = {}
        for (const [k, v] of obj.entries()) {
          if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
          out[String(k)] = convert(v)
        }
        return out
      }

      const out: { [key: string]: LosslessJsonValue } = {}
      const rec = obj as Record<string, unknown>
      for (const key of Object.keys(rec)) {
        const v = rec[key]
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
        out[key] = convert(v)
      }
      return out
    } finally {
      ancestors.delete(obj)
    }
  }

  return convert(value)
}

/** Explicit lossless JSON projection of a `TaskCard` for model-facing tool outputs. */
export interface ToolTaskCardView {
  id: string
  title: string
  status: TaskCard['status']
  engine: TaskCard['engine']
  cwd?: string
  latestRunId?: string
  progressNote?: string
  updatedAt: string
}

/** Explicit lossless JSON projection of a `TaskRun` for model-facing tool outputs. */
export interface ToolTaskRunView {
  id: string
  taskCardId: string
  engine: TaskRun['engine']
  cwd: string
  permissionTier: TaskRun['permissionTier']
  status: TaskRun['status']
  startedAt?: string
  endedAt?: string
  resultSummary?: string
  errorRaw?: string
  questionText?: string
}

export function projectTaskCardForTool(card: TaskCard): ToolTaskCardView {
  return {
    id: card.id,
    title: card.title,
    status: card.status,
    engine: card.engine,
    ...(card.cwd !== undefined ? { cwd: card.cwd } : {}),
    ...(card.latestRunId !== undefined ? { latestRunId: card.latestRunId } : {}),
    ...(card.progressNote !== undefined ? { progressNote: card.progressNote } : {}),
    updatedAt: card.updatedAt,
  }
}

export function projectTaskRunForTool(run: TaskRun): ToolTaskRunView {
  return {
    id: run.id,
    taskCardId: run.taskCardId,
    engine: run.engine,
    cwd: run.cwd,
    permissionTier: run.permissionTier,
    status: run.status,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    ...(run.resultSummary !== undefined ? { resultSummary: run.resultSummary } : {}),
    ...(run.errorRaw !== undefined ? { errorRaw: run.errorRaw } : {}),
    ...(run.questionText !== undefined ? { questionText: run.questionText } : {}),
  }
}
