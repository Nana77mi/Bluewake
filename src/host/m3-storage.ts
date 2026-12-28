import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { M3_DOMAIN_NAME, M3_DOMAIN_VERSION } from '../shared/constants.js'
import {
  commitmentItemSchema,
  companionCardSchema,
  companionMetaSchema,
  companionSegmentSchema,
  createDefaultCompanionMeta,
  createDefaultProactivityState,
  kbSyncRecordSchema,
  matterItemSchema,
  memoryRecordSchema,
  proactivityStateSchema,
  timelineEventSchema,
  type CompanionMeta,
  type ProactivityState,
} from '../shared/m3-schemas.js'
import type { DomainTableHandle } from './storage.js'

export const m3DomainSchemas = {
  companion_segments: companionSegmentSchema,
  memories: memoryRecordSchema,
  matters: matterItemSchema,
  commitments: commitmentItemSchema,
  companion_cards: companionCardSchema,
  kb_sync_records: kbSyncRecordSchema,
  proactivity_state: proactivityStateSchema,
  companion_meta: companionMetaSchema,
  timeline_events: timelineEventSchema,
} as const

export type M3Tables = {
  [K in keyof typeof m3DomainSchemas]: z.infer<(typeof m3DomainSchemas)[K]>
}

export const m3DomainSpec = {
  name: M3_DOMAIN_NAME,
  version: M3_DOMAIN_VERSION,
  tables: m3DomainSchemas,
} as const

export interface M3StorageHandle {
  table<K extends keyof M3Tables>(name: K): DomainTableHandle<M3Tables[K]>
  close(): Promise<void>
}

/** Create an in-memory `M3StorageHandle` isolated from `dafeiyu_v1`, cloning and validating via Zod. */
export function createInMemoryM3Domain(): M3StorageHandle {
  const tables = new Map<keyof M3Tables, Map<string, unknown>>()

  function getMap(name: keyof M3Tables): Map<string, unknown> {
    let map = tables.get(name)
    if (!map) {
      map = new Map<string, unknown>()
      tables.set(name, map)
    }
    return map
  }

  return {
    table<K extends keyof M3Tables>(name: K): DomainTableHandle<M3Tables[K]> {
      const schema: z.ZodType = m3DomainSchemas[name]
      const map = getMap(name)

      return {
        get(key: string): M3Tables[K] | undefined {
          const raw = map.get(key)
          return raw === undefined ? undefined : structuredClone(raw as M3Tables[K])
        },
        list(): M3Tables[K][] {
          return Array.from(map.values(), (v) => structuredClone(v as M3Tables[K]))
        },
        async put(key: string, value: M3Tables[K]): Promise<void> {
          const parsed = schema.parse(structuredClone(value)) as M3Tables[K]
          map.set(key, structuredClone(parsed))
        },
        async update(key: string, fn: (cur: M3Tables[K]) => M3Tables[K]): Promise<M3Tables[K]> {
          const current = map.get(key)
          if (current === undefined) {
            throw new Error(`Record "${key}" not found in M3 table "${String(name)}"`)
          }
          const next = schema.parse(
            structuredClone(fn(structuredClone(current as M3Tables[K]))),
          ) as M3Tables[K]
          map.set(key, structuredClone(next))
          return structuredClone(next)
        },
        async delete(key: string): Promise<boolean> {
          return map.delete(key)
        },
      }
    },
    async close(): Promise<void> {
      // No-op for in-memory storage; retained records remain inspectable until GC.
    },
  }
}

const COMPANION_META_KEY = 'companion'
const PROACTIVITY_STATE_KEY = 'state'

/** Persistent M3 Host store backed exclusively by the isolated `dafeiyu_m3_v1` domain. */
export class M3Store {
  private metaWriteChain: Promise<void> = Promise.resolve()
  private proactivityWriteChain: Promise<void> = Promise.resolve()

  constructor(readonly domain: M3StorageHandle) {}

  table<K extends keyof M3Tables>(name: K): DomainTableHandle<M3Tables[K]> {
    return this.domain.table(name)
  }

  getCompanionMeta(): CompanionMeta {
    return this.domain.table('companion_meta').get(COMPANION_META_KEY) ?? createDefaultCompanionMeta()
  }

  async updateCompanionMeta(
    fn: (current: CompanionMeta) => CompanionMeta | Promise<CompanionMeta>,
  ): Promise<CompanionMeta> {
    const run = async (): Promise<CompanionMeta> => {
      const current = this.getCompanionMeta()
      const nextRaw = await fn(structuredClone(current))
      if (isDeepStrictEqual(nextRaw, current)) {
        return current
      }
      const parsed = companionMetaSchema.parse({
        ...nextRaw,
        id: COMPANION_META_KEY,
        updatedAt: new Date().toISOString(),
      })
      await this.domain.table('companion_meta').put(COMPANION_META_KEY, parsed)
      return parsed
    }

    const op = this.metaWriteChain.then(run, run)
    this.metaWriteChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  getProactivityState(): ProactivityState {
    return (
      this.domain.table('proactivity_state').get(PROACTIVITY_STATE_KEY) ??
      createDefaultProactivityState()
    )
  }

  async updateProactivityState(
    fn: (current: ProactivityState) => ProactivityState | Promise<ProactivityState>,
  ): Promise<ProactivityState> {
    const run = async (): Promise<ProactivityState> => {
      const current = this.getProactivityState()
      const nextRaw = await fn(structuredClone(current))
      if (isDeepStrictEqual(nextRaw, current)) {
        return current
      }
      const parsed = proactivityStateSchema.parse({
        ...nextRaw,
        id: PROACTIVITY_STATE_KEY,
      })
      await this.domain.table('proactivity_state').put(PROACTIVITY_STATE_KEY, parsed)
      return parsed
    }

    const op = this.proactivityWriteChain.then(run, run)
    this.proactivityWriteChain = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  async close(): Promise<void> {
    await this.domain.close()
  }
}
