import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import vm from 'node:vm'
import React from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)
const ROOT_DIR = process.cwd()
const CLIENT_BUNDLE_PATH = path.join(ROOT_DIR, 'lib/client.js')

const CORDIS_CORE_KEYS = new Set(['get', 'on', 'effect', 'root', 'scope', 'uid', 'then'])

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
  declaredInject?: readonly string[]
}) {
  const registrations: RegisteredSlotEntry[] = []
  const disposers: Array<() => void> = []
  const sessionListeners = new Set<() => void>()
  const retainListeners = new Map<string, Set<() => void>>()
  const eventListeners = new Map<string, Set<(...args: any[]) => void>>()
  const activities = new Map<string, any>()
  const localeListeners = new Set<() => void>()
  const localeDicts = new Map<string, Record<string, Record<string, string>>>()
  let activeLocale = 'en'
  const selectedPanels: Array<string | null> = []
  const openedSessions: string[] = []
  const declaredInject = new Set(
    opts?.declaredInject ?? ['slots', 'layout', 'locale', 'uiWorkspace'],
  )

  let currentSessionId: string | null = opts?.initialSessionId ?? null

  // Matches DSH 0.3.0-rc.2 ISessions (`@deepseek-ai/dsh-api-session-controller/client`):
  // `sessions.list` is a SnapshotStore (`{ getSnapshot: () => { byId }, subscribe }`), NOT a function.
  const sessionsService = {
    list: {
      getSnapshot() {
        const byId: Record<string, { id: string; retainedBy: Record<string, number> }> = {}
        if (currentSessionId) {
          byId[currentSessionId] = { id: currentSessionId, retainedBy: { mainView: 1 } }
        }
        return { byId }
      },
      subscribe(listener: () => void) {
        sessionListeners.add(listener)
        return () => {
          sessionListeners.delete(listener)
        }
      },
    },
    retainInfo(sessionId: string) {
      return {
        getSnapshot() {
          return {
            retainedBy: { mainView: currentSessionId === sessionId ? 1 : 0 },
          }
        },
        subscribe(listener: () => void) {
          let set = retainListeners.get(sessionId)
          if (!set) {
            set = new Set()
            retainListeners.set(sessionId, set)
          }
          set.add(listener)
          return () => {
            set?.delete(listener)
          }
        },
      }
    },
  }

  const uiWorkspaceService = {
    openSession(target: string) {
      openedSessions.push(target)
      switchSession(target)
    },
  }

  // Matches DSH 0.3.0-rc.2 SessionPanelActivities (`register({ id, title, order?, observe })`).
  const sessionPanelActivitiesService = {
    register(activity: { id: string; title: () => string; order?: number; observe: (sessionId: string) => any }) {
      if (activities.has(activity.id)) {
        throw new Error(`sessionPanelActivities: activity "${activity.id}" is already registered`)
      }
      if (typeof activity.title !== 'function' || typeof activity.observe !== 'function') {
        throw new Error('sessionPanelActivities: activity requires title() and observe()')
      }
      activities.set(activity.id, activity)
      return () => {
        if (activities.get(activity.id) === activity) {
          activities.delete(activity.id)
        }
      }
    },
  }

  const serviceMap: Record<string, unknown> = {
    uiWorkspace: uiWorkspaceService,
    sessions: sessionsService,
    sessionPanelActivities: sessionPanelActivitiesService,
  }

  const rawCtx: Record<string | symbol, unknown> = {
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
      getSnapshot() {
        return { active: activeLocale, revision: 0, locales: [] }
      },
      subscribe(listener: () => void) {
        localeListeners.add(listener)
        return () => {
          localeListeners.delete(listener)
        }
      },
      register(ns: string, dicts: Record<string, Record<string, string>>) {
        localeDicts.set(ns, dicts)
        return () => {
          localeDicts.delete(ns)
        }
      },
      bind(ns: string) {
        return (key: string, params?: Record<string, unknown>) => {
          const nsDict = localeDicts.get(ns)
          const base = activeLocale.split('-')[0] ?? activeLocale
          const table = nsDict?.[activeLocale] ?? nsDict?.[base] ?? nsDict?.en
          const template = table?.[key] ?? key
          if (!params) return template
          return template.replace(/\{(\w+)\}/g, (m, name) =>
            name in params ? String(params[name]) : m,
          )
        }
      },
    },
    uiWorkspace: uiWorkspaceService,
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

  const ctx: any = new Proxy(rawCtx, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.get(target, prop, receiver)
      }
      if (!CORDIS_CORE_KEYS.has(prop) && !declaredInject.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  function activeRegistrations(slotName?: string, id?: string): RegisteredSlotEntry[] {
    return registrations.filter(
      (r) =>
        !r.disposed &&
        (slotName === undefined || r.decl.name === slotName) &&
        (id === undefined || r.decl.id === id),
    )
  }

  function switchSession(sessionId: string | null) {
    const prev = currentSessionId
    currentSessionId = sessionId
    for (const listener of sessionListeners) {
      listener()
    }
    if (prev && retainListeners.has(prev)) {
      for (const listener of Array.from(retainListeners.get(prev)!)) listener()
    }
    if (sessionId && retainListeners.has(sessionId)) {
      for (const listener of Array.from(retainListeners.get(sessionId)!)) listener()
    }
  }

  function setLocale(next: string) {
    activeLocale = next
    for (const listener of Array.from(localeListeners)) listener()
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
    serviceMap,
    localeDicts,
    setLocale,
  }
}

function createMiniReactHost() {
  interface HookCell {
    state?: unknown
    ref?: { current: unknown }
    memo?: { value: unknown; deps: unknown[] | undefined }
    effect?: { deps: unknown[] | undefined; cleanup?: (() => void) | void }
  }

  let hooks: HookCell[] = []
  let hookIdx = 0
  let pendingEffects: Array<{ cell: HookCell; fn: () => (() => void) | void; deps?: unknown[] }> = []
  let currentComponent: ((props: any) => any) | null = null
  let currentProps: any = {}
  let latestTree: any = null

  function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
    if (!prev || !next) return true
    if (prev.length !== next.length) return true
    return next.some((v, i) => !Object.is(v, prev[i]))
  }

  const miniReact = {
    Fragment: Symbol('Fragment'),
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const flatChildren = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)
      return {
        type,
        props: {
          ...(props ?? {}),
          children: flatChildren.length === 0 ? undefined : flatChildren.length === 1 ? flatChildren[0] : flatChildren,
        },
      }
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const idx = hookIdx++
      if (!hooks[idx]) {
        hooks[idx] = {
          state: typeof initial === 'function' ? (initial as () => T)() : initial,
        }
      }
      const cell = hooks[idx]!
      const setState = (next: T | ((prev: T) => T)) => {
        const nextVal = typeof next === 'function' ? (next as (prev: T) => T)(cell.state as T) : next
        if (!Object.is(nextVal, cell.state)) {
          cell.state = nextVal
          render()
        }
      }
      return [cell.state as T, setState]
    },
    useRef<T>(initial: T): { current: T } {
      const idx = hookIdx++
      if (!hooks[idx]) {
        hooks[idx] = { ref: { current: initial } }
      }
      return hooks[idx]!.ref as { current: T }
    },
    useMemo<T>(factory: () => T, deps?: unknown[]): T {
      const idx = hookIdx++
      const cell = (hooks[idx] ??= {})
      if (!cell.memo || depsChanged(cell.memo.deps, deps)) {
        cell.memo = { value: factory(), deps }
      }
      return cell.memo.value as T
    },
    useEffect(fn: () => (() => void) | void, deps?: unknown[]): void {
      const idx = hookIdx++
      const cell = (hooks[idx] ??= {})
      if (!cell.effect || depsChanged(cell.effect.deps, deps)) {
        pendingEffects.push({ cell, fn, deps })
      }
    },
  }

  function render() {
    if (!currentComponent) return null
    hookIdx = 0
    pendingEffects = []
    latestTree = currentComponent(currentProps)
    const toRun = [...pendingEffects]
    pendingEffects = []
    for (const item of toRun) {
      item.cell.effect?.cleanup?.()
      const cleanup = item.fn()
      item.cell.effect = { deps: item.deps, cleanup }
    }
    return latestTree
  }

  function mount(component: (props: any) => any, props: any = {}) {
    currentComponent = component
    currentProps = props
    return render()
  }

  function unmount() {
    for (const cell of hooks) {
      cell.effect?.cleanup?.()
    }
    hooks = []
    currentComponent = null
    latestTree = null
  }

  function findAll(predicate: (node: any) => boolean, node: any = latestTree, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out
    if (predicate(node)) out.push(node)
    const children = node.props?.children
    if (Array.isArray(children)) {
      for (const child of children) findAll(predicate, child, out)
    } else if (children) {
      findAll(predicate, children, out)
    }
    return out
  }

  return {
    react: miniReact,
    mount,
    render,
    unmount,
    findAll,
    getTree: () => latestTree,
  }
}

function createBootstrapResponse(settingsOverrides?: Record<string, unknown>) {
  return {
    onboarded: true,
    activeSegment: {
      id: 's1',
      seq: 1,
      sessionId: 'sess_dfy_1',
      status: 'active',
      createdAt: '2026-12-16T00:00:00Z',
      compactionCount: 0,
    },
    segments: [
      {
        id: 's1',
        seq: 1,
        sessionId: 'sess_dfy_1',
        status: 'active',
        createdAt: '2026-12-16T00:00:00Z',
        compactionCount: 0,
      },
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
    settings: {
      displayName: 'Dafeiyu',
      language: 'en' as 'zh' | 'en',
      timezone: 'UTC',
      allowlistRoots: ['/workspace/demo'],
      compactThresholdRatio: 0.65,
      compactCooldownTurns: 2,
      rotateAfterCompactRatio: 0.55,
      maxCompactionsPerSegment: 3,
      minTurnsForDailyRotate: 6,
      quietHours: { start: '23:00', end: '08:00' },
      approvalTimeoutMs: 1_800_000,
      autonomousDailyTokenCap: 2_000_000,
      watcherDailyTokenCap: 500_000,
      autonomousMissingUsageRunCap: 20,
      retentionDays: { activity: 30, taskSessions: 30, segments: 90, rejectCooldown: 14 },
      models: { fallbacks: [] },
      enabledSources: {},
      stewardFallbackEnabled: true,
      enginePaths: {},
      onboarded: true,
      ...(settingsOverrides ?? {}),
    },
  }
}

interface LoadedSandboxModule {
  id: string
  factory: (req: (id: string) => unknown) => any
}

function loadBuiltClientInSandbox(opts: {
  bundleCode: string
  reactImpl: unknown
  fetchImpl?: unknown
}): {
  loadedModule: LoadedSandboxModule | null
  sandboxRequire: ReturnType<typeof vi.fn<(id: string) => unknown>>
} {
  let loadedModule: LoadedSandboxModule | null = null
  const sandboxRequire = vi.fn<(id: string) => unknown>((id: string) => {
    if (id === 'react') return opts.reactImpl
    throw new Error(`Forbidden runtime require in client bundle: "${id}"`)
  })

  const sandboxGlobals: Record<string, unknown> = {
    window: {
      __ModuleLoader__: {
        load(entry: LoadedSandboxModule) {
          loadedModule = entry
        },
      },
      addEventListener() {},
      removeEventListener() {},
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
    Response,
    ...(opts.fetchImpl !== undefined ? { fetch: opts.fetchImpl } : {}),
  }
  sandboxGlobals.globalThis = sandboxGlobals

  vm.runInNewContext(opts.bundleCode, sandboxGlobals, { filename: 'lib/client.js' })
  return { loadedModule, sandboxRequire }
}

async function flushMicrotasks(ticks = 20): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
  }
}

async function flushAsync(): Promise<void> {
  await flushMicrotasks(12)
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  await flushMicrotasks(12)
}

beforeAll(async () => {
  await execFileAsync(process.execPath, [path.join(ROOT_DIR, 'scripts/build.mjs')], {
    cwd: ROOT_DIR,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (globalThis as any).document
  delete (globalThis as any).fetch
})

describe('Task 9: Client UI bundle, dynamic slot wiring, styles & API client', () => {
  it('loads built lib/client.js without forbidden imports and applies cleanly under strict Cordis inject Proxy', async () => {
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    expect(bundleCode).toContain('window.__ModuleLoader__.load')
    expect(bundleCode).not.toContain('dsh-client-ui-primitives')
    expect(bundleCode).not.toContain('node:')
    expect(bundleCode).not.toContain('dangerouslySetInnerHTML')
    expect(bundleCode).not.toMatch(/ZodError|safeParse/)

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

    const { loadedModule, sandboxRequire } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: React,
      fetchImpl: mockFetch,
    })

    expect(loadedModule).not.toBeNull()
    expect(loadedModule!.id).toBe('dsh-dafeiyu')

    const plugin = loadedModule!.factory(sandboxRequire)
    expect(Array.isArray(plugin.inject)).toBe(true)
    expect(plugin.inject).toEqual(expect.arrayContaining(['slots', 'layout', 'locale', 'uiWorkspace']))
    expect(typeof plugin.apply).toBe('function')
    expect(sandboxRequire).toHaveBeenCalledWith('react')

    // Apply built plugin under strict Cordis-like inject Proxy (throws on direct ctx.sessions read!)
    const fake = createFakeClientContext({
      initialSessionId: 'sess_dfy_1',
      declaredInject: plugin.inject,
    })
    expect(() => plugin.apply(fake.ctx)).not.toThrow()
    await flushAsync()
    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(1)
    fake.disposeAll()
    expect(fake.activeRegistrations()).toHaveLength(0)
  })

  it('registers global slots once and mounts/disposes Steward session slots dynamically without polluting ordinary sessions', async () => {
    const { apply, inject } = await import('../src/client/index.js')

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

    const fake = createFakeClientContext({
      initialSessionId: 'sess_ordinary',
      declaredInject: inject,
    })
    // Confirm the strict Cordis Proxy throws on un-injected direct ctx.sessions access
    expect(() => fake.ctx.sessions).toThrow('cannot get property "sessions" without inject')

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
    const panelRegs = fake.activeRegistrations('conversation.session.panel.section', 'dafeiyu-panel')
    expect(panelRegs).toHaveLength(1)
    const panelLabel = panelRegs[0]!.decl.label
    expect(typeof panelLabel === 'function' ? panelLabel() : panelLabel).toBeTruthy()
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(1)

    // Real DSH 0.3.0-rc.2 SessionPanelActivities contract: registered once, returns items per session
    const registeredActivity = fake.activities.get('dafeiyu-tasks')
    expect(registeredActivity).toBeDefined()
    expect(registeredActivity.title()).toBeTruthy()
    const stewardObs = registeredActivity.observe('sess_dfy_1')
    const ordinaryObs = registeredActivity.observe('sess_ordinary')
    const stewardSnap1 = stewardObs.getSnapshot()
    expect(stewardSnap1).toHaveLength(1)
    expect(stewardSnap1[0].status).toBe('running')
    expect(stewardObs.getSnapshot()).toBe(stewardSnap1) // stable uSES reference
    expect(ordinaryObs.getSnapshot()).toEqual([])

    // Switch back to ordinary session -> disposers invoked, zero active Steward session slots
    fake.switchSession('sess_ordinary')
    await flushMicrotasks()

    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.session.panel.section', 'dafeiyu-panel')).toHaveLength(0)
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(0)

    // Unload plugin -> global slots, activity, and locale dictionaries also disposed
    fake.disposeAll()
    expect(fake.activeRegistrations()).toHaveLength(0)
    expect(fake.activities.size).toBe(0)
    expect(fake.localeDicts.has('dafeiyu')).toBe(false)
  })

  it('preserves unsaved SettingsSection draft across 15s background polling and resets dirty state on save', async () => {
    vi.useFakeTimers()
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    let pollCount = 0
    let serverSettings = createBootstrapResponse().settings
    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        pollCount += 1
        // Every poll returns a fresh JSON object with updated timezone
        const nextTz =
          pollCount === 1 ? 'UTC' : pollCount === 2 ? 'Asia/Shanghai' : 'Europe/London'
        return new Response(
          JSON.stringify(
            createBootstrapResponse({
              ...serverSettings,
              timezone: nextTz,
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/__dafeiyu/settings') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body))
        serverSettings = { ...serverSettings, ...body }
        return new Response(
          JSON.stringify({
            settings: serverSettings,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ tasks: [], items: [] }), { status: 200 })
    })

    const { loadedModule } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost.react,
      fetchImpl: mockFetch,
    })
    const plugin = loadedModule!.factory((id: string) => {
      if (id === 'react') return miniHost.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake = createFakeClientContext({
      initialSessionId: 'sess_ordinary',
      declaredInject: plugin.inject,
    })
    plugin.apply(fake.ctx)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    const settingsEntry = fake.activeRegistrations('settings.section', 'dafeiyu-settings')[0]!
    miniHost.mount(settingsEntry.component as any)
    await flushMicrotasks()

    const findThresholdInput = () =>
      miniHost.findAll((n) => n.type === 'input' && n.props?.step === '0.05')[0]!
    const findTimezoneInput = () =>
      miniHost.findAll(
        (n) => n.type === 'input' && n.props?.type === 'text' && (n.props?.value === 'UTC' || n.props?.value === 'Asia/Shanghai' || n.props?.value === 'Europe/London'),
      )[0]!
    expect(findThresholdInput().props.value).toBe('0.65')

    // User edits compactThresholdRatio to 0.85 -> marks draft dirty
    findThresholdInput().props.onChange({ target: { value: '0.85' } })
    expect(findThresholdInput().props.value).toBe('0.85')

    // Advance 15s poll interval -> fresh server JSON arrives, must NOT clobber unsaved 0.85 edit!
    await vi.advanceTimersByTimeAsync(15_000)
    await flushMicrotasks()
    expect(pollCount).toBeGreaterThanOrEqual(2)
    expect(findThresholdInput().props.value).toBe('0.85')
    expect(findTimezoneInput().props.value).toBe('UTC')

    // Save settings -> clears dirty and persists 0.85
    const formNode = miniHost.findAll((n) => n.type === 'form')[0]!
    await formNode.props.onSubmit({ preventDefault() {} })
    await flushMicrotasks()
    expect(findThresholdInput().props.value).toBe('0.85')

    // Subsequent 15s poll after save CAN sync external updates since dirty was reset
    await vi.advanceTimersByTimeAsync(15_000)
    await flushMicrotasks()
    expect(findTimezoneInput().props.value).toBe('Europe/London')
    expect(findThresholdInput().props.value).toBe('0.85')

    miniHost.unmount()
    fake.disposeAll()

    // Pure helper unit verification
    const { shouldSyncSettingsDraft, serializeSettingsSnapshot } = await import(
      '../src/client/settings-section.js'
    )
    const s1 = createBootstrapResponse().settings
    const s2 = { ...s1, timezone: 'Asia/Tokyo' }
    expect(shouldSyncSettingsDraft({ dirty: false, nextSettings: s1, lastSyncedSerialized: null })).toBe(true)
    expect(
      shouldSyncSettingsDraft({
        dirty: false,
        nextSettings: { ...s1 },
        lastSyncedSerialized: serializeSettingsSnapshot(s1),
      }),
    ).toBe(false)
    expect(
      shouldSyncSettingsDraft({
        dirty: true,
        nextSettings: s2,
        lastSyncedSerialized: serializeSettingsSnapshot(s1),
      }),
    ).toBe(false)
    expect(
      shouldSyncSettingsDraft({
        dirty: false,
        nextSettings: s2,
        lastSyncedSerialized: serializeSettingsSnapshot(s1),
      }),
    ).toBe(true)
  })

  it('retains TasksView dispatch rejection error across post-action reload and separates loadError', async () => {
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    const mockCards = [
      {
        id: 'tc_1',
        title: 'Run AGY task',
        description: 'Should reject in M1',
        status: 'todo',
        priority: 'normal',
        engine: 'agy',
        origin: 'manual',
        isCandidate: false,
        followUpCount: 0,
        createdAt: '2026-12-16T00:00:00Z',
        updatedAt: '2026-12-16T00:00:00Z',
        tags: [],
      },
    ]

    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrapResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks')) {
        return new Response(JSON.stringify({ tasks: mockCards }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_1/dispatch') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            card: mockCards[0],
            status: 'rejected',
            reason: 'Engine "agy" is disabled by default in M1',
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    })

    const { loadedModule } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost.react,
      fetchImpl: mockFetch,
    })
    const plugin = loadedModule!.factory((id: string) => {
      if (id === 'react') return miniHost.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake = createFakeClientContext({
      initialSessionId: 'sess_dfy_1',
      declaredInject: plugin.inject,
    })
    plugin.apply(fake.ctx)
    await flushAsync()

    const tasksEntry = fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')[0]!
    miniHost.mount(tasksEntry.component as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const dispatchBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.children === 'Dispatch',
    )[0]!
    expect(dispatchBtn).toBeDefined()

    // Click Dispatch -> rejected with reason -> triggers store.refresh() & listTasks() reload
    dispatchBtn.props.onClick()
    await flushAsync()

    // Action rejection alert must remain visible AFTER post-action listTasks reload completes!
    const alerts = miniHost.findAll((n) => n.props?.role === 'alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0].props.children[0].props.children).toContain(
      'Engine "agy" is disabled by default in M1',
    )

    // Dismissing actionError removes the alert cleanly
    alerts[0].props.children[1].props.onClick()
    expect(miniHost.findAll((n) => n.props?.role === 'alert')).toHaveLength(0)

    miniHost.unmount()
    fake.disposeAll()

    const { resolveDispatchOutcomeError } = await import('../src/client/tasks-view.js')
    expect(resolveDispatchOutcomeError({ status: 'running' })).toBeNull()
    expect(resolveDispatchOutcomeError({ status: 'rejected', reason: 'Disabled engine' })).toBe(
      'Disabled engine',
    )
    expect(resolveDispatchOutcomeError({ status: 'rejected' })).toBe('Task dispatch rejected')
  })

  it('uses only --dsw-alias-* theme tokens in styles.ts and cleans up injected <style> idempotently', async () => {
    const stylesSource = await fs.readFile(path.join(ROOT_DIR, 'src/client/styles.ts'), 'utf8')
    expect(stylesSource).toContain('--dsw-alias-')
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\brgba?\s*\(/i)
    expect(stylesSource).not.toMatch(/\bhsla?\s*\(/i)
    expect(stylesSource).not.toMatch(
      /\b(ButtonFace|ButtonText|CanvasText|Canvas|Highlight|HighlightText|GrayText|Field|FieldText)\b/,
    )

    const { mountDafeiyuStyles } = await import('../src/client/styles.js')
    const noopDispose = mountDafeiyuStyles()
    expect(typeof noopDispose).toBe('function')
    noopDispose()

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

    // Hot-sync: stale existing <style id="dafeiyu-styles"> is refreshed in place
    appended[0].textContent = '/* stale css */'
    const d3 = mountDafeiyuStyles()
    expect(appended).toHaveLength(1)
    expect(appended[0].textContent).toContain('.dfy-')
    expect(appended[0].textContent).not.toBe('/* stale css */')

    d1()
    d2()
    expect(appended).toHaveLength(1)
    d3()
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
          JSON.stringify({
            error: 'passive_mode',
            code: 'passive_mode',
            message: 'Host is in passive mode',
            ownerPid: 4242,
          }),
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

    await api.createTask({ title: 'Test task' })
    expect(calls[0]!.url).toBe('/__dafeiyu/tasks')
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.credentials).toBe('same-origin')
    expect((calls[0]!.init.headers as Record<string, string>)['X-Dafeiyu-CSRF']).toBe('1')
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/json')

    await api.takeoverLease()
    expect(calls[1]!.url).toBe('/__dafeiyu/lease/takeover')
    expect(calls[1]!.init.method).toBe('POST')
    expect((calls[1]!.init.headers as Record<string, string>)['X-Dafeiyu-CSRF']).toBe('1')
    expect((calls[1]!.init.headers as Record<string, string>)['Content-Type']).toBeUndefined()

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

    expect(renderTrailingBadgeContent(store, 0)).toBeNull()
    const badge2 = renderTrailingBadgeContent(store, 2)
    expect(badge2?.props.children).toBe('2')
    const badge120 = renderTrailingBadgeContent(store, 120)
    expect(badge120?.props.children).toBe('99+')

    store.openStewardSession('sess_dfy_1')
    expect(store.getSnapshot().activeSessionId).toBe('sess_dfy_1')
    expect(opened).toEqual(['sess_dfy_1'])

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
    expect(
      resolveHandoffTargetSegment({ ...seg1, status: 'active', handoffFile: undefined }, [seg1]),
    ).toBeNull()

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

    expect(shouldRenderPanelSection([], [])).toBe(false)
    expect(shouldRenderPanelSection([cards[2]], [])).toBe(true)
    expect(shouldRenderPanelSection([], [{ id: 'a1' } as any])).toBe(true)

    const draft = createSettingsDraft()
    draft.compactThresholdRatio = '0.7'
    draft.activityDays = '45'
    const patch = buildSettingsPatch(draft)
    expect(patch.compactThresholdRatio).toBe(0.7)
    expect(patch.retentionDays).toEqual({
      activity: 45,
      taskSessions: 30,
      segments: 90,
      rejectCooldown: 14,
    })
  })

  it('prevents AbortError from sticking loading:true and isolates sibling refresh callers on unmount', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')

    // Subcase A: Caller A aborts while bootstrap === null -> does not abort shared fetch for sibling Caller B
    {
      let fetchSignalAborted = false
      let resolveState!: (res: Response) => void
      const getStateCalls: Array<{ signal?: AbortSignal | null }> = []
      const fetchStub = vi.fn(async (_url: string | URL, init?: RequestInit) => {
        getStateCalls.push({ signal: init?.signal })
        return await new Promise<Response>((resolve, reject) => {
          resolveState = resolve
          init?.signal?.addEventListener(
            'abort',
            () => {
              fetchSignalAborted = true
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            },
            { once: true },
          )
        })
      })

      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'en' },
      })

      const acA = new AbortController()
      const acB = new AbortController()
      const pA = store.refresh(acA.signal)
      const pB = store.refresh(acB.signal)
      expect(getStateCalls).toHaveLength(1)
      expect(store.getSnapshot().loading).toBe(true)

      acA.abort()
      await expect(pA).resolves.toBeNull()
      expect(fetchSignalAborted).toBe(false)

      const bootstrap = createBootstrapResponse()
      resolveState(new Response(JSON.stringify(bootstrap), { status: 200 }))
      await expect(pB).resolves.toMatchObject({ onboarded: true })
      expect(store.getSnapshot().loading).toBe(false)
      expect(store.getSnapshot().bootstrap).toMatchObject({ onboarded: true })
    }

    // Subcase B: Underlying AbortError (or store.dispose()) resets loading: false so remounts do not stick
    {
      const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' })
      const apiMock = {
        getState: vi.fn(async () => {
          throw abortErr
        }),
      }
      const store = createDafeiyuClientStore({
        api: apiMock as any,
        locale: { current: 'en' },
      })

      const ac = new AbortController()
      const res = await store.refresh(ac.signal)
      expect(res).toBeNull()
      expect(store.getSnapshot().loading).toBe(false)
    }

    // Subcase C: store.dispose() while refresh is pending aborts shared controller and resets loading: false
    {
      let disposedSignalAborted = false
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(
          vi.fn(async (_url: string | URL, init?: RequestInit) => {
            init?.signal?.addEventListener('abort', () => {
              disposedSignalAborted = true
            })
            return await new Promise<Response>(() => {})
          }) as any,
        ),
        locale: { current: 'en' },
      })

      const ac = new AbortController()
      void store.refresh(ac.signal)
      expect(store.getSnapshot().loading).toBe(true)
      ;(store as any).dispose()
      expect(disposedSignalAborted).toBe(true)
      expect(store.getSnapshot().loading).toBe(false)
    }
  })

  it('ignores stale pre-mutation polls during SettingsSection.handleSave and keeps saved settings even if force refresh fails', async () => {
    vi.useFakeTimers()
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    let stateCall = 0
    let resolveStalePoll!: (res: Response) => void
    let failThirdStatePoll = false
    let serverSettings = createBootstrapResponse().settings

    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        stateCall += 1
        if (stateCall === 1) {
          return new Response(JSON.stringify(createBootstrapResponse(serverSettings)), { status: 200 })
        }
        if (stateCall === 2) {
          // Stale pre-PATCH 15s poll held open until AFTER PATCH + force refresh finish
          return await new Promise<Response>((resolve) => {
            resolveStalePoll = resolve
          })
        }
        if (failThirdStatePoll) {
          return new Response(JSON.stringify({ error: 'transient_error', message: 'Temporary error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(createBootstrapResponse(serverSettings)), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/settings') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body))
        serverSettings = { ...serverSettings, ...body }
        return new Response(JSON.stringify({ settings: serverSettings }), { status: 200 })
      }
      return new Response(JSON.stringify({ tasks: [], items: [] }), { status: 200 })
    })

    const { loadedModule } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost.react,
      fetchImpl: mockFetch,
    })
    const plugin = loadedModule!.factory((id: string) => {
      if (id === 'react') return miniHost.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake = createFakeClientContext({
      initialSessionId: 'sess_ordinary',
      declaredInject: plugin.inject,
    })

    plugin.apply(fake.ctx)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    const settingsEntry = fake.activeRegistrations('settings.section', 'dafeiyu-settings')[0]!
    miniHost.mount(settingsEntry.component as any)
    await flushMicrotasks()

    const findThresholdInput = () =>
      miniHost.findAll((n) => n.type === 'input' && n.props?.step === '0.05')[0]!

    // Kick off slow 15s background poll (#2) BEFORE saving
    await vi.advanceTimersByTimeAsync(15_000)
    expect(stateCall).toBe(2)

    findThresholdInput().props.onChange({ target: { value: '0.82' } })
    expect(findThresholdInput().props.value).toBe('0.82')

    // Save while poll #2 is still in flight; force: true must issue poll #3 instead of reusing #2
    failThirdStatePoll = true
    const formNode = miniHost.findAll((n) => n.type === 'form')[0]!
    await formNode.props.onSubmit({ preventDefault() {} })
    await flushMicrotasks()
    expect(stateCall).toBe(3)
    expect(findThresholdInput().props.value).toBe('0.82')

    // Now stale pre-PATCH poll #2 resolves with old 0.65 / STALE_TZ -> MUST be ignored!
    resolveStalePoll(
      new Response(
        JSON.stringify(
          createBootstrapResponse({
            ...createBootstrapResponse().settings,
            compactThresholdRatio: 0.65,
            timezone: 'STALE_TZ',
          }),
        ),
        { status: 200 },
      ),
    )
    await flushMicrotasks()
    expect(findThresholdInput().props.value).toBe('0.82')
    const staleTzInputs = miniHost.findAll((n) => n.type === 'input' && n.props?.value === 'STALE_TZ')
    expect(staleTzInputs).toHaveLength(0)

    miniHost.unmount()
    fake.disposeAll()
  })

  it('keeps Steward slots mounted on SegmentBar.handleRotateSegment despite stale poll and guards aborted getSegmentHandoff', async () => {
    vi.useFakeTimers()
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    const seg1 = {
      id: 's1',
      seq: 1,
      sessionId: 'sess_dfy_1',
      status: 'active',
      createdAt: '2026-12-16T00:00:00Z',
      compactionCount: 0,
      handoffFile: 'segments/handoff-0001.md',
    }
    const seg2 = {
      id: 's2',
      seq: 2,
      sessionId: 'sess_dfy_2',
      status: 'active',
      createdAt: '2026-12-16T01:00:00Z',
      compactionCount: 0,
    }

    let stateCall = 0
    let resolveStalePoll!: (res: Response) => void
    let resolveHandoff!: (res: Response) => void

    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        stateCall += 1
        if (stateCall === 1) {
          return new Response(
            JSON.stringify({ ...createBootstrapResponse(), activeSegment: seg1, segments: [seg1] }),
            { status: 200 },
          )
        }
        if (stateCall === 2) {
          // Pre-rotation poll held open until after rotation completes
          return await new Promise<Response>((resolve) => {
            resolveStalePoll = resolve
          })
        }
        // Forced refresh #3 fails transiently to verify applyBootstrap also protects activeSegment/segments
        return new Response(JSON.stringify({ error: 'down' }), { status: 500 })
      }
      if (url.endsWith('/__dafeiyu/segments/rotate') && init?.method === 'POST') {
        return new Response(JSON.stringify({ segment: seg2 }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/segments/s1/handoff')) {
        return await new Promise<Response>((resolve) => {
          resolveHandoff = resolve
        })
      }
      return new Response(JSON.stringify({ tasks: [], items: [] }), { status: 200 })
    })

    const { loadedModule } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost.react,
      fetchImpl: mockFetch,
    })
    const plugin = loadedModule!.factory((id: string) => {
      if (id === 'react') return miniHost.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake = createFakeClientContext({
      initialSessionId: 'sess_dfy_1',
      declaredInject: plugin.inject,
    })

    plugin.apply(fake.ctx)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    const segBarEntry = fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')[0]!
    miniHost.mount(segBarEntry.component as any, { sessionId: 'sess_dfy_1' })
    await flushMicrotasks()

    // Trigger background poll #2
    await vi.advanceTimersByTimeAsync(15_000)
    expect(stateCall).toBe(2)

    // Rotate segment while poll #2 is still in flight
    const rotateBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.children === 'Start new segment',
    )[0]!
    await rotateBtn.props.onClick()
    await flushMicrotasks(80)

    expect(stateCall).toBe(3)
    expect(fake.openedSessions).toContain('sess_dfy_2')
    fake.switchSession('sess_dfy_2')
    await flushMicrotasks()

    // Stale poll #2 resolves with old [seg1] -> MUST be ignored; Steward slots MUST remain mounted!
    resolveStalePoll(
      new Response(
        JSON.stringify({ ...createBootstrapResponse(), activeSegment: seg1, segments: [seg1] }),
        { status: 200 },
      ),
    )
    await flushMicrotasks(60)

    expect(fake.activeRegistrations('conversation.view', 'dafeiyu-tasks')).toHaveLength(1)
    expect(fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(1)

    // Handoff toggle + unmount before getSegmentHandoff resolves -> post-abort resolution must NOT update state
    miniHost.unmount()
    let setStateAfterUnmount = 0
    const trackedReact = {
      ...miniHost.react,
      useState<T>(initial: T | (() => T)) {
        const [val, setter] = miniHost.react.useState(initial)
        return [
          val,
          (next: T | ((prev: T) => T)) => {
            if (unmounted) setStateAfterUnmount += 1
            setter(next)
          },
        ]
      },
    }
    let unmounted = false
    const { loadedModule: m2 } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: trackedReact,
      fetchImpl: mockFetch,
    })
    const plugin2 = m2!.factory((id: string) => {
      if (id === 'react') return trackedReact
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake2 = createFakeClientContext({
      initialSessionId: 'sess_dfy_1',
      declaredInject: plugin2.inject,
    })
    stateCall = 0
    plugin2.apply(fake2.ctx)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    const segBar2 = fake2.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')[0]!
    miniHost.mount(segBar2.component as any, { sessionId: 'sess_dfy_1' })
    await flushMicrotasks()

    const handoffToggleBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.children === 'Previous segment handoff',
    )[0]!
    handoffToggleBtn.props.onClick()
    await flushMicrotasks(40)
    expect(resolveHandoff).toBeTypeOf('function')

    unmounted = true
    miniHost.unmount()
    resolveHandoff(new Response(JSON.stringify({ markdown: 'Late handoff' }), { status: 200 }))
    await flushMicrotasks(60)
    expect(setStateAfterUnmount).toBe(0)

    fake.disposeAll()
    fake2.disposeAll()
  })

  it('keeps SettingsSection numeric inputs as raw strings on backspace, validates numbers, disables Take over before bootstrap, and sets switch aria-label', async () => {
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        // Hold unresolved initially to inspect pre-bootstrap state
        return await new Promise<Response>(() => {})
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const { loadedModule } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost.react,
      fetchImpl: mockFetch,
    })
    const plugin = loadedModule!.factory((id: string) => {
      if (id === 'react') return miniHost.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake = createFakeClientContext({
      initialSessionId: 'sess_ordinary',
      declaredInject: plugin.inject,
    })
    plugin.apply(fake.ctx)
    await flushMicrotasks()

    const settingsEntry = fake.activeRegistrations('settings.section', 'dafeiyu-settings')[0]!
    miniHost.mount(settingsEntry.component as any)
    await flushMicrotasks()

    // Before bootstrap loads, Take over button must be disabled (!lease)
    const takeOverBefore = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.children === 'Take over',
    )[0]!
    expect(takeOverBefore.props.disabled).toBe(true)

    // Fallback switch must carry aria-label
    const switchBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.role === 'switch',
    )[0]!
    expect(typeof switchBtn.props['aria-label']).toBe('string')
    expect(switchBtn.props['aria-label'].length).toBeGreaterThan(0)

    miniHost.unmount()
    fake.disposeAll()

    // Now mount with loaded owner bootstrap to test numeric input backspacing & validation
    const miniHost2 = createMiniReactHost()
    let patchCalled = 0
    const mockFetch2 = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrapResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/settings') && init?.method === 'PATCH') {
        patchCalled += 1
        return new Response(JSON.stringify({ settings: createBootstrapResponse().settings }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })
    const { loadedModule: m2 } = loadBuiltClientInSandbox({
      bundleCode,
      reactImpl: miniHost2.react,
      fetchImpl: mockFetch2,
    })
    const plugin2 = m2!.factory((id: string) => {
      if (id === 'react') return miniHost2.react
      throw new Error(`Unexpected require: ${id}`)
    })
    const fake2 = createFakeClientContext({
      initialSessionId: 'sess_ordinary',
      declaredInject: plugin2.inject,
    })
    plugin2.apply(fake2.ctx)
    await flushAsync()

    const settingsEntry2 = fake2.activeRegistrations('settings.section', 'dafeiyu-settings')[0]!
    miniHost2.mount(settingsEntry2.component as any)
    await flushMicrotasks()

    const findThresholdInput = () =>
      miniHost2.findAll((n) => n.type === 'input' && n.props?.step === '0.05')[0]!

    // Backspacing to '' stays '' instead of snapping to 0
    findThresholdInput().props.onChange({ target: { value: '' } })
    expect(findThresholdInput().props.value).toBe('')

    // Submitting '' shows inline alert and does NOT send PATCH with NaN/null/0
    const formNode = miniHost2.findAll((n) => n.type === 'form')[0]!
    await formNode.props.onSubmit({ preventDefault() {} })
    await flushMicrotasks()
    expect(patchCalled).toBe(0)
    const alerts = miniHost2.findAll((n) => n.props?.role === 'alert')
    expect(alerts).toHaveLength(1)

    miniHost2.unmount()
    fake2.disposeAll()

    // Direct buildSettingsPatch validation tests
    const { createSettingsDraft, buildSettingsPatch } = await import(
      '../src/client/settings-section.js'
    )
    for (const invalidVal of ['', '   ', 'abc', '0.05', '0.99', 'Infinity']) {
      const d = createSettingsDraft()
      d.compactThresholdRatio = invalidVal as any
      expect(() => buildSettingsPatch(d)).toThrow()
    }
    for (const invalidInt of ['', '0', '-1', '2.5', 'NaN']) {
      const d = createSettingsDraft()
      d.maxCompactionsPerSegment = invalidInt as any
      expect(() => buildSettingsPatch(d)).toThrow()
    }
  })

  it('OnboardingView syncs delayed initial allowlistRoots without overwriting user edits', async () => {
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const baseBootstrap = createBootstrapResponse()
    const bootstrapWithoutRoots = {
      ...baseBootstrap,
      onboarded: false,
      settings: { ...baseBootstrap.settings, allowlistRoots: undefined as any },
    }
    const bootstrapWithRoots = {
      ...baseBootstrap,
      onboarded: false,
      settings: { ...baseBootstrap.settings, allowlistRoots: ['/dsh/dafeiyu/workspace'] },
    }

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(bootstrapWithoutRoots), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const setupOnboardingHost = async () => {
      const host = createMiniReactHost()
      const { loadedModule } = loadBuiltClientInSandbox({
        bundleCode,
        reactImpl: host.react,
        fetchImpl: mockFetch,
      })
      const plugin = loadedModule!.factory((id: string) => {
        if (id === 'react') return host.react
        throw new Error(`Unexpected require: ${id}`)
      })
      const fake = createFakeClientContext({
        initialSessionId: 'sess_ordinary',
        declaredInject: plugin.inject,
      })
      plugin.apply(fake.ctx)
      await flushAsync()
      const mainEntry = fake.activeRegistrations('main').find((r) => r.decl.key === 'dafeiyu')!
      host.mount(mainEntry.component as any)
      await flushMicrotasks()
      const el = host.getTree()
      const OnboardingViewFn = el.type as (p: any) => any
      const store = el.props.store
      host.unmount()
      return { host, fake, OnboardingViewFn, store }
    }

    // Case 1: settings arrives after initial mount with allowlistRoots -> syncs once
    const c1 = await setupOnboardingHost()
    c1.host.mount(c1.OnboardingViewFn, { store: c1.store, bootstrap: bootstrapWithoutRoots })
    expect(c1.host.findAll((n) => n.type === 'code')).toHaveLength(0)

    c1.host.mount(c1.OnboardingViewFn, { store: c1.store, bootstrap: bootstrapWithRoots })
    expect(c1.host.findAll((n) => n.type === 'code').map((n) => n.props.children)).toEqual([
      '/dsh/dafeiyu/workspace',
    ])
    c1.host.unmount()
    c1.fake.disposeAll()

    // Case 2: user adds a root before delayed settings.allowlistRoots arrives -> user edit preserved
    const c2 = await setupOnboardingHost()
    c2.host.mount(c2.OnboardingViewFn, { store: c2.store, bootstrap: bootstrapWithoutRoots })
    const input = c2.host.findAll(
      (n) => n.type === 'input' && n.props?.placeholder === 'Enter an absolute workspace path',
    )[0]!
    input.props.onChange({ target: { value: '/user/edited/root' } })
    const addBtn = c2.host.findAll((n) => n.type === 'button' && n.props?.children === 'Add folder')[0]!
    addBtn.props.onClick()
    c2.host.mount(c2.OnboardingViewFn, { store: c2.store, bootstrap: bootstrapWithRoots })
    expect(c2.host.findAll((n) => n.type === 'code').map((n) => n.props.children)).toEqual([
      '/user/edited/root',
    ])
    c2.host.unmount()
    c2.fake.disposeAll()
  })

  it('supports DSH 0.3.0-rc.2 uiSession.adapter.current, deferred slots.inject, locale.getSnapshot().active, and SidebarIcon prop filtering', async () => {
    const { apply, inject } = await import('../src/client/index.js')
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify(createBootstrapResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    ;(globalThis as any).fetch = mockFetch

    const declaredSlots = new Set<string>()
    const pendingInjects = new Map<string, Array<() => () => void>>()
    const registrations: RegisteredSlotEntry[] = []
    let uiSessionKey: string | undefined = undefined
    const uiSessionListeners = new Set<() => void>()
    const fake = createFakeClientContext({ initialSessionId: null, declaredInject: inject })
    fake.serviceMap.uiSession = {
      adapter: {
        current: {
          getSnapshot: () => ({ key: uiSessionKey }),
          subscribe: (fn: () => void) => {
            uiSessionListeners.add(fn)
            return () => uiSessionListeners.delete(fn)
          },
        },
      },
    }
    // Enforce that ctx.slots.register throws if slot is not yet declared (like ui-slots 0.3.0-rc.2)
    fake.ctx.slots.register = (decl: RegisteredSlotEntry['decl'], component: unknown) => {
      if (!declaredSlots.has(decl.name)) {
        throw new Error(`slot "${decl.name}" is not declared`)
      }
      const entry: RegisteredSlotEntry = { decl, component, disposed: false }
      registrations.push(entry)
      return () => {
        entry.disposed = true
      }
    }
    fake.ctx.slots.inject = (slotName: string, factory: () => () => void) => {
      if (declaredSlots.has(slotName)) return factory()
      let innerDispose: (() => void) | null = null
      const wrapped = () => {
        innerDispose = factory()
        return innerDispose
      }
      const list = pendingInjects.get(slotName) ?? []
      list.push(wrapped)
      pendingInjects.set(slotName, list)
      return () => {
        const cur = pendingInjects.get(slotName)
        if (cur) pendingInjects.set(slotName, cur.filter((f) => f !== wrapped))
        innerDispose?.()
      }
    }
    function declareSlot(name: string) {
      declaredSlots.add(name)
      for (const fn of pendingInjects.get(name) ?? []) fn()
    }

    fake.setLocale('zh-CN')
    expect(() => apply(fake.ctx)).not.toThrow()
    await flushMicrotasks()

    // Global slots wait cleanly until declared
    expect(registrations.filter((r) => !r.disposed)).toHaveLength(0)
    for (const name of ['sidebar.panellist', 'sidebar.panellist.trailing', 'main', 'settings.section']) {
      declareSlot(name)
    }
    const sidebarEntry = registrations.find((r) => r.decl.name === 'sidebar.panellist' && !r.disposed)!
    expect(sidebarEntry).toBeDefined()
    expect((sidebarEntry.decl.label as () => string)()).toBe('大肥鱼')

    // SidebarIcon must forward size without leaking host slot props (active, renderSlot, t) onto <svg>
    const renderedIcon = (sidebarEntry.component as any)({
      size: 16,
      active: true,
      wide: true,
      renderSlot: () => null,
      renderFactorySlot: () => null,
      t: (k: string) => k,
    })
    expect(renderedIcon.props.size).toBe(16)
    expect(renderedIcon.props['aria-hidden']).toBe(true)
    expect(renderedIcon.props.active).toBeUndefined()
    expect(renderedIcon.props.renderSlot).toBeUndefined()
    expect(renderedIcon.props.t).toBeUndefined()

    // Switch locale live via LocaleRuntime.getSnapshot().active
    fake.setLocale('en')
    expect((sidebarEntry.decl.label as () => string)()).toBe('Dafeiyu')

    // uiSession.adapter.current switches active session to Steward -> dynamic slots mount via inject
    for (const name of ['conversation.view', 'conversation.session.panel.section', 'conversation.input.dock']) {
      declareSlot(name)
    }
    uiSessionKey = 'sess_dfy_1'
    for (const fn of uiSessionListeners) fn()
    await flushMicrotasks()
    expect(registrations.filter((r) => !r.disposed && r.decl.name === 'conversation.view')).toHaveLength(1)

    fake.disposeAll()
    expect(registrations.filter((r) => !r.disposed)).toHaveLength(0)
  })

  it('hides zero-count SegmentBar status pills and shows them when counts are positive', async () => {
    const bundleCode = await fs.readFile(CLIENT_BUNDLE_PATH, 'utf8')
    const miniHost = createMiniReactHost()

    const renderWithCounts = async (runningTasks: number, openAttention: number) => {
      const base = createBootstrapResponse()
      const mockFetch = vi.fn(async (input: string | URL) => {
        if (String(input).endsWith('/__dafeiyu/state')) {
          return new Response(
            JSON.stringify({
              ...base,
              counts: { ...base.counts, runningTasks, openAttention },
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ tasks: [], items: [] }), { status: 200 })
      })
      const { loadedModule } = loadBuiltClientInSandbox({
        bundleCode,
        reactImpl: miniHost.react,
        fetchImpl: mockFetch,
      })
      const plugin = loadedModule!.factory((id: string) => {
        if (id === 'react') return miniHost.react
        throw new Error(`Unexpected require: ${id}`)
      })
      const fake = createFakeClientContext({
        initialSessionId: 'sess_dfy_1',
        declaredInject: plugin.inject,
      })
      plugin.apply(fake.ctx)
      await flushMicrotasks()
      const segBarEntry = fake.activeRegistrations('conversation.input.dock', 'dafeiyu-segment-bar')[0]!
      miniHost.mount(segBarEntry.component as any, { sessionId: 'sess_dfy_1' })
      await flushMicrotasks()
      const pills = miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-pill'),
      )
      miniHost.unmount()
      fake.disposeAll()
      return pills
    }

    const emptyPills = await renderWithCounts(0, 0)
    expect(emptyPills).toHaveLength(0)

    const activePills = await renderWithCounts(2, 1)
    expect(activePills).toHaveLength(2)
    expect(activePills[0].props.className).toContain('dfy-pill-accent')
    expect(activePills[0].props.children).toContain('2 running')
    expect(activePills[1].props.className).toContain('dfy-pill-warning')
    expect(activePills[1].props.children).toContain('1 need attention')
  })
})
