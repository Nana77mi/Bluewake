import type {
  ExecutorAdapter,
  SinkAdapter,
  SourceAdapter,
  TemplateDefinition,
} from '../shared/schemas.js'

export interface ExtensionRegistry<T extends { id: string }> {
  register(item: T): () => void
  get(id: string): T | undefined
  list(): T[]
}

/** Create an in-process registry enforcing unique live IDs and idempotent disposers. */
export function createExtensionRegistry<T extends { id: string }>(
  kind = 'extension',
): ExtensionRegistry<T> {
  const items = new Map<string, T>()

  return {
    register(item: T): () => void {
      if (!item.id) {
        throw new Error(`Cannot register ${kind} with empty id`)
      }
      if (items.has(item.id)) {
        throw new Error(`Duplicate ${kind} registration for id "${item.id}"`)
      }
      items.set(item.id, item)

      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        if (items.get(item.id) === item) {
          items.delete(item.id)
        }
      }
    },

    get(id: string): T | undefined {
      return items.get(id)
    },

    list(): T[] {
      return Array.from(items.values())
    },
  }
}

export interface DafeiyuRegistries {
  sources: ExtensionRegistry<SourceAdapter>
  sinks: ExtensionRegistry<SinkAdapter>
  templates: ExtensionRegistry<TemplateDefinition>
  executors: ExtensionRegistry<ExecutorAdapter>
}

/** Instantiate the four plugin extension registries (sources, sinks, templates, executors). */
export function createDafeiyuRegistries(): DafeiyuRegistries {
  return {
    sources: createExtensionRegistry<SourceAdapter>('source'),
    sinks: createExtensionRegistry<SinkAdapter>('sink'),
    templates: createExtensionRegistry<TemplateDefinition>('template'),
    executors: createExtensionRegistry<ExecutorAdapter>('executor'),
  }
}
