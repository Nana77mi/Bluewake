import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ROOT_DIR = process.cwd()

interface RegisteredSlotEntry {
  decl: {
    name: string
    id?: string
    key?: string
    order?: number
    label?: string | (() => string)
    locale?: string
  }
  component: unknown
  disposed: boolean
}

function createFakeClientContext(opts?: {
  initialSessionId?: string | null
  hasDocument?: boolean
}) {
  const registrations: RegisteredSlotEntry[] = []
  const disposers: Array<() => void> = []
  const sessionListeners = new Set<() => void>()
  const eventListeners = new Map<string, Set<(...args: any[]) => void>>()
  const activities = new Map<string, unknown>()
  const selectedPanels: Array<string | null> = []
  const openedSessions: string[] = []

  let currentSessionId: string | null = opts?.initialSessionId ?? null

  const sessionsService = {
    list() {
      if (!currentSessionId) return []
      return [{ id: currentSessionId, retainedBy: { mainView: 1 } }]
    },
    subscribe(listener: () => void) {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    },
  }

  const uiWorkspaceService = {
    openSession(target: string) {
      openedSessions.push(target)
      currentSessionId = target
      for (const listener of sessionListeners) listener()
    },
  }

  const sessionPanelActivitiesService = {
    set(id: string, payload: unknown) {
      activities.set(id, payload)
    },
    delete(id: string) {
      activities.delete(id)
    },
  }

  const serviceMap: Record<string, unknown> = {
    uiWorkspace: uiWorkspaceService,
    sessions: sessionsService,
    sessionPanelActivities: sessionPanelActivitiesService,
  }

  const ctx: any = {
    slots: {
      inject(_ownerKey: string, factory: () => () => void) {
        return factory()
      },
      register(decl: RegisteredSlotEntry['decl'], component: unknown) {
        const entry: RegisteredSlotEntry = { decl, component, disposed: false }
        registrations.push(entry)
        return () => {
          entry.disposed = true
        }
      },
    },
    layout: {
      selectPanel(id: string | null) {
        selectedPanels.push(id)
      },
    },
    locale: {
      current: 'en',
      t(key: string) {
        return key
      },
    },
    uiWorkspace: uiWorkspaceService,
    sessions: sessionsService,
    get(name: string) {
      return serviceMap[name]
    },
    on(event: string, listener: (...args: any[]) => void) {
      let set = eventListeners.get(event)
      if (!set) {
        set = new Set()
        eventListeners.set(event, set)
      }
      set.add(listener)
      return () => {
        set?.delete(listener)
      }
    },
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') {
        disposers.push(cleanup)
      }
    },
  }

  function activeRegistrations(slotName?: string, id?: string): RegisteredSlotEntry[] {
    return registrations.filter(
      (r) =>
        !r.disposed &&
        (slotName === undefined || r.decl.name === slotName) &&
        (id === undefined || r.decl.id === id),
    )
  }

  function switchSession(sessionId: string | null) {
    currentSessionId = sessionId
    for (const listener of sessionListeners) {
      listener()
    }
  }

  function disposeAll() {
    while (disposers.length > 0) {
      const fn = disposers.pop()!
      fn()
    }
  }

  return {
    ctx,
    registrations,
    activeRegistrations,
    switchSession,
    disposeAll,
    selectedPanels,
    openedSessions,
    activities,
  }
}

function createBootstrapResponse() {
  return {
    onboarded: true,
    activeSegment: { id: 's1', seq: 1, sessionId: 'sess_dfy_1', status: 'active', createdAt: '2026-12-16T00:00:00Z', compactionCount: 0 },
    segments: [
      { id: 's1', seq: 1, sessionId: 'sess_dfy_1', status: 'active', createdAt: '2026-12-16T00:00:00Z', compactionCount: 0 },
    ],
    counts: {
      totalTasks: 1,
      activeTasks: 1,
      runningTasks: 1,
      candidateTasks: 0,
      waitingHumanTasks: 0,
      openAttention: 2,
      byStatus: {
        candidate: 0,
        todo: 0,
        running: 1,
        waiting_human: 0,
        waiting_watch: 0,
        blocked: 0,
        review: 0,
        done: 0,
        failed: 0,
        cancelled: 0,
      },
    },
    lease: {
      isOwner: true,
      instanceId: 'i1',
      current: {
        instanceId: 'i1',
        pid: 123,
        hostKind: 'desktop',
        acquiredAt: 0,
        expiresAt: 30_000,
      },
    },
  }
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as any).document
  delete (globalThis as any).fetch
})

describe('Task 9: Client UI bundle, dynamic slot wiring, styles & API client', () => {
  it('builds lib/client.js without forbidden imports and executes cleanly in __ModuleLoader__ sandbox', async () => {
    const esbuild = await import('esbuild')
    const result = await esbuild.build({
      entryPoints: [path.join(ROOT_DIR, 'src/client/index.ts')],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'browser',
      target: 'es2022',
      external: ['react'],
      banner: {
        js: "window.__ModuleLoader__.load({ id: 'dsh-dafeiyu', factory(require) { const module = { exports: {} }; const exports = module.exports;\n",
      },
      footer: {
        js: '\nreturn module.exports.default ?? module.exports; } });',
      },
    })

    const bundleCode = result.outputFiles[0]!.text
    expect(bundleCode).toContain('window.__ModuleLoader__.load')
    expect(bundleCode).not.toContain('dsh-client-ui-primitives')
    expect(bundleCode).not.toContain('node:')
    expect(bundleCode).not.toContain('dangerouslySetInnerHTML')
    expect(bundleCode).not.toMatch(/ZodError|safeParse/)

    let loadedModule: { id: string; factory: (req: (id: string) => unknown) => any } | null = null
    const sandboxRequire = vi.fn((id: string) => {
      if (id === 'react') return React
      throw new Error(`Forbidden runtime require in client bundle: "${id}"`)
    })

    const sandboxGlobals: Record<string, unknown> = {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => unknown) => any }) {
            loadedModule = entry
          },
        },
      },
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      AbortController,
      URLSearchParams,
      URL,
      Intl,
      Promise,
    }
    sandboxGlobals.globalThis = sandboxGlobals

    vm.runInNewContext(bundleCode, sandboxGlobals, { filename: 'lib/client.js' })

    expect(loadedModule).not.toBeNull()
    expect(loadedModule!.id).toBe('dsh-dafeiyu')

    const plugin = loadedModule!.factory(sandboxRequire)
    expect(Array.isArray(plugin.inject)).toBe(true)
    expect(plugin.inject).toEqual(expect.arrayContaining(['slots', 'layout', 'locale', 'uiWorkspace']))
    expect(typeof plugin.apply).toBe('function')
    expect(sandboxRequire).toHaveBeenCalledWith('react')
  })

  it('registers global slots once and mounts/disposes Steward session slots dynamically without polluting ordinary sessions', async () => {
    const { apply } = await import('../src/client/index.js')

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrapResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ tasks: [], items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    ;(globalThis as any).fetch = mockFetch

    const fake = createFakeClientContext({ initialSessionId: 'sess_ordinary' })
    apply(fake.ctx)
    await flushMicrotasks()

    // Global slots registered once
    expect(fake.activeRegistrations('sidebar.panellist', 'dafeiyu')).toHaveLength(1)
    expect(fake.activeRegistrations('sidebar.panellist', 'dafeiyu')[0]!.decl.order).toBe(5)
    expect(fake.activeRegistrations('sidebar.panellist.trailing', 'dafeiyu')).toHaveLength(1)
    expect(fake.activeRegistrations('main').filter((r) => r.decl.key === 'dafeiyu')).toHaveLength(1)
    expect(fake.activeRegistrations('settings.section', 'dafeiyu-settings')).toHaveLength(1)

    // Ordinary session: zero Steward session-scoped registrations
    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.session.panel.section', 'dafeiyu-panel')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(0)

    // Switch to Steward segment session -> all dynamic Steward slots mount
    fake.switchSession('sess_dfy_1')
    await flushMicrotasks()

    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(1)
    expect(fake.activeRegistrations('conversation.session.panel.section', 'dafeiyu-panel')).toHaveLength(1)
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(1)
    expect(fake.activities.size).toBeGreaterThan(0)

    // Switch back to ordinary session -> disposers invoked, zero active Steward session slots
    fake.switchSession('sess_ordinary')
    await flushMicrotasks()

    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.session.panel.section', 'dafeiyu-panel')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(0)
    expect(fake.activities.size).toBe(0)

    // Unload plugin -> global slots also disposed
    fake.disposeAll()
    expect(fake.activeRegistrations()).toHaveLength(0)
  })

  it('uses only --dsw-alias-* theme tokens in styles.ts and cleans up injected <style> idempotently', async () => {
    const stylesSource = await fs.readFile(path.join(ROOT_DIR, 'src/client/styles.ts'), 'utf8')
    expect(stylesSource).toContain('--dsw-alias-')
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\brgba?\s*\(/i)
    expect(stylesSource).not.toMatch(/\bhsla?\s*\(/i)

    const { mountDafeiyuStyles } = await import('../src/client/styles.js')
    // No-op safely when document is undefined
    const noopDispose = mountDafeiyuStyles()
    expect(typeof noopDispose).toBe('function')
    noopDispose()

    // Mock DOM head + style element
    const appended: any[] = []
    const removed: any[] = []
    const fakeDoc = {
      getElementById(id: string) {
        return appended.find((el) => el.id === id) ?? null
      },
      createElement(tag: string) {
        return {
          tagName: tag.toUpperCase(),
          id: '',
          textContent: '',
          dataset: {} as Record<string, string>,
          setAttribute(k: string, v: string) {
            ;(this as any)[k] = v
          },
          remove() {
            const idx = appended.indexOf(this)
            if (idx !== -1) appended.splice(idx, 1)
            removed.push(this)
          },
        }
      },
      head: {
        appendChild(el: any) {
          appended.push(el)
        },
      },
    }
    ;(globalThis as any).document = fakeDoc

    const d1 = mountDafeiyuStyles()
    const d2 = mountDafeiyuStyles()
    expect(appended).toHaveLength(1)
    expect(appended[0].id).toBe('dafeiyu-styles')
    expect(appended[0].textContent).toContain('.dfy-')

    d1()
    expect(appended).toHaveLength(1)
    d2()
    expect(appended).toHaveLength(0)
    expect(removed).toHaveLength(1)
  })

  it('sends X-Dafeiyu-CSRF: 1 on mutations, omits Content-Type on body-less POSTs, encodes params, and parses 409 passive_mode', async () => {
    const { DafeiyuApiClient, DafeiyuApiError } = await import('../src/client/api.js')

    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/tasks/tc%2Fspecial/cancel')) {
        return new Response(
          JSON.stringify({ error: 'passive_mode', code: 'passive_mode', message: 'Host is in passive mode', ownerPid: 4242 }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/lease/takeover')) {
        return new Response(
          JSON.stringify({ ok: true, lease: { isOwner: true, instanceId: 'i1', current: null } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ card: { id: 'tc1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const api = new DafeiyuApiClient(fetchStub as any)

    // JSON body POST
    await api.createTask({ title: 'Test task' })
    expect(calls[0]!.url).toBe('/__dafeiyu/tasks')
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.credentials).toBe('same-origin')
    expect((calls[0]!.init.headers as Record<string, string>)['X-Dafeiyu-CSRF']).toBe('1')
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/json')

    // Body-less POST
    await api.takeoverLease()
    expect(calls[1]!.url).toBe('/__dafeiyu/lease/takeover')
    expect(calls[1]!.init.method).toBe('POST')
    expect((calls[1]!.init.headers as Record<string, string>)['X-Dafeiyu-CSRF']).toBe('1')
    expect((calls[1]!.init.headers as Record<string, string>)['Content-Type']).toBeUndefined()

    // URL-encoded param + 409 passive_mode parsing
    await expect(api.cancelTask('tc/special')).rejects.toMatchObject({
      name: 'DafeiyuApiError',
      status: 409,
      code: 'passive_mode',
      ownerPid: 4242,
    })
    expect(calls[2]!.url).toBe('/__dafeiyu/tasks/tc%2Fspecial/cancel')
    expect(DafeiyuApiError).toBeTypeOf('function')
  })

  it('validates UI helper logic for trailing badges, handoff targeting, task filters, panel gating, and settings patches', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { renderTrailingBadgeContent } = await import('../src/client/index.js')
    const { resolveHandoffTargetSegment } = await import('../src/client/segment-bar.js')
    const { filterTaskCards } = await import('../src/client/tasks-view.js')
    const { shouldRenderPanelSection } = await import('../src/client/panel-section.js')
    const { createSettingsDraft, buildSettingsPatch } = await import(
      '../src/client/settings-section.js'
    )

    const opened: string[] = []
    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(
        vi.fn(async () => new Response(JSON.stringify(createBootstrapResponse()), { status: 200 })) as any,
      ),
      locale: { current: 'en' },
      openSession: (id) => opened.push(id),
    })

    // Trailing badge hidden at 0, shows count > 0, caps display at 99+
    expect(renderTrailingBadgeContent(store, 0)).toBeNull()
    const badge2 = renderTrailingBadgeContent(store, 2)
    expect(badge2?.props.children).toBe('2')
    const badge120 = renderTrailingBadgeContent(store, 120)
    expect(badge120?.props.children).toBe('99+')

    // openStewardSession updates activeSessionId and forwards to uiWorkspace.openSession
    store.openStewardSession('sess_dfy_1')
    expect(store.getSnapshot().activeSessionId).toBe('sess_dfy_1')
    expect(opened).toEqual(['sess_dfy_1'])

    // Handoff target resolves previous archived segment's handoffFile when viewing active segment #2
    const seg1 = {
      id: 's1',
      seq: 1,
      sessionId: 'sess_1',
      status: 'archived' as const,
      createdAt: '2026-12-16T00:00:00Z',
      compactionCount: 0,
      handoffFile: 'segments/handoff-0001.md',
    }
    const seg2 = {
      id: 's2',
      seq: 2,
      sessionId: 'sess_2',
      status: 'active' as const,
      createdAt: '2026-12-16T01:00:00Z',
      compactionCount: 0,
    }
    expect(resolveHandoffTargetSegment(seg2, [seg2, seg1])?.id).toBe('s1')
    expect(resolveHandoffTargetSegment(seg1, [seg2, seg1])?.id).toBe('s1')
    expect(resolveHandoffTargetSegment({ ...seg1, status: 'active', handoffFile: undefined }, [seg1])).toBeNull()

    // Task card status filters
    const cards: any[] = [
      { id: 'c1', status: 'candidate' },
      { id: 'c2', status: 'todo' },
      { id: 'c3', status: 'running' },
      { id: 'c4', status: 'waiting_human' },
      { id: 'c5', status: 'waiting_watch' },
      { id: 'c6', status: 'done' },
      { id: 'c7', status: 'failed' },
    ]
    expect(filterTaskCards(cards, 'all').map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'])
    expect(filterTaskCards(cards, 'candidate').map((c) => c.id)).toEqual(['c1'])
    expect(filterTaskCards(cards, 'active').map((c) => c.id)).toEqual(['c2', 'c3'])
    expect(filterTaskCards(cards, 'waitingHuman').map((c) => c.id)).toEqual(['c4'])
    expect(filterTaskCards(cards, 'waitingWatch').map((c) => c.id)).toEqual(['c5'])
    expect(filterTaskCards(cards, 'completed').map((c) => c.id)).toEqual(['c6', 'c7'])

    // Session panel section hides when both active cards and open attention items are empty
    expect(shouldRenderPanelSection([], [])).toBe(false)
    expect(shouldRenderPanelSection([cards[2]], [])).toBe(true)
    expect(shouldRenderPanelSection([], [{ id: 'a1' } as any])).toBe(true)

    // Settings patch preserves rejectCooldown and bounds numeric ratios
    const draft = createSettingsDraft()
    draft.compactThresholdRatio = 0.7
    draft.activityDays = 45
    const patch = buildSettingsPatch(draft)
    expect(patch.compactThresholdRatio).toBe(0.7)
    expect(patch.retentionDays).toEqual({
      activity: 45,
      taskSessions: 30,
      segments: 90,
      rejectCooldown: 14,
    })
  })
})

