import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function createMiniReactRuntime(opts?: { getContainerWidth?: () => number }) {
  interface HookCell {
    state?: unknown
    ref?: { current: unknown }
    memo?: { value: unknown; deps: unknown[] | undefined }
    effect?: { deps: unknown[] | undefined; cleanup?: (() => void) | void }
  }

  interface InstanceRecord {
    fn: (props: any) => any
    hooks: HookCell[]
  }

  const instances = new Map<string, InstanceRecord>()
  let activeHooks: HookCell[] = []
  let hookIdx = 0
  let pendingEffects: Array<{ cell: HookCell; fn: () => (() => void) | void; deps?: unknown[] }> = []
  let currentComponent: ((props: any) => any) | null = null
  let currentProps: any = {}
  let latestTree: any = null
  let isRendering = false
  let needsRerender = false

  function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
    if (!prev || !next) return true
    if (prev.length !== next.length) return true
    return next.some((v, i) => !Object.is(v, prev[i]))
  }

  function cleanupHooks(hooks: HookCell[]): void {
    for (const cell of hooks) {
      cell?.effect?.cleanup?.()
    }
  }

  function scheduleRender(): void {
    if (isRendering) {
      needsRerender = true
      return
    }
    render()
  }

  const react = {
    Fragment: Symbol('Fragment'),
    isValidElement(node: unknown): boolean {
      return Boolean(
        node && typeof node === 'object' && 'type' in (node as any) && 'props' in (node as any),
      )
    },
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const flatChildren = children
        .flat(Infinity)
        .filter((c) => c !== null && c !== undefined && c !== false)
      return {
        type,
        props: {
          ...(props ?? {}),
          children:
            flatChildren.length === 0
              ? undefined
              : flatChildren.length === 1
                ? flatChildren[0]
                : flatChildren,
        },
      }
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const hooksRef = activeHooks
      const idx = hookIdx++
      if (!hooksRef[idx]) {
        hooksRef[idx] = {
          state: typeof initial === 'function' ? (initial as () => T)() : initial,
        }
      }
      const cell = hooksRef[idx]!
      const setState = (next: T | ((prev: T) => T)) => {
        const nextVal = typeof next === 'function' ? (next as (prev: T) => T)(cell.state as T) : next
        if (!Object.is(nextVal, cell.state)) {
          cell.state = nextVal
          scheduleRender()
        }
      }
      return [cell.state as T, setState]
    },
    useRef<T>(initial: T): { current: T } {
      const hooksRef = activeHooks
      const idx = hookIdx++
      if (!hooksRef[idx]) {
        hooksRef[idx] = { ref: { current: initial } }
      }
      return hooksRef[idx]!.ref as { current: T }
    },
    useMemo<T>(factory: () => T, deps?: unknown[]): T {
      const hooksRef = activeHooks
      const idx = hookIdx++
      const cell = (hooksRef[idx] ??= {})
      if (!cell.memo || depsChanged(cell.memo.deps, deps)) {
        cell.memo = { value: factory(), deps }
      }
      return cell.memo.value as T
    },
    useEffect(fn: () => (() => void) | void, deps?: unknown[]): void {
      const hooksRef = activeHooks
      const idx = hookIdx++
      const cell = (hooksRef[idx] ??= {})
      if (!cell.effect || depsChanged(cell.effect.deps, deps)) {
        pendingEffects.push({ cell, fn, deps })
      }
    },
  }

  function renderNode(node: any, nodePath: string, activePaths: Set<string>): any {
    if (node === null || node === undefined || typeof node !== 'object') return node
    if (Array.isArray(node)) {
      return node.map((child, idx) => renderNode(child, `${nodePath}[${idx}]`, activePaths))
    }
    if (node.type === react.Fragment) {
      return {
        type: react.Fragment,
        props: {
          children: renderNode(node.props?.children, `${nodePath}/F`, activePaths),
        },
      }
    }
    if (typeof node.type === 'function') {
      const fn = node.type as (props: any) => any
      const key =
        node.props?.key !== undefined
          ? `${nodePath}#${String(node.props.key)}`
          : `${nodePath}:${fn.name || 'anon'}`
      let inst = instances.get(key)
      if (!inst || inst.fn !== fn) {
        if (inst) cleanupHooks(inst.hooks)
        inst = { fn, hooks: [] }
        instances.set(key, inst)
      }
      activePaths.add(key)
      const prevHooks = activeHooks
      const prevIdx = hookIdx
      activeHooks = inst.hooks
      hookIdx = 0
      let rendered: any
      try {
        rendered = fn(node.props ?? {})
      } finally {
        activeHooks = prevHooks
        hookIdx = prevIdx
      }
      return renderNode(rendered, key, activePaths)
    }
    if (
      node.props?.['data-dfy-companion-main'] === 'true' &&
      node.props?.ref &&
      typeof node.props.ref === 'object' &&
      !node.props.ref.current
    ) {
      node.props.ref.current = {
        getBoundingClientRect: () => ({ width: opts?.getContainerWidth?.() ?? 1440 }),
        querySelectorAll: () => [],
      }
    }
    const nextChildren = renderNode(
      node.props?.children,
      `${nodePath}/${String(node.type)}`,
      activePaths,
    )
    return {
      type: node.type,
      props: {
        ...(node.props ?? {}),
        children: nextChildren,
      },
    }
  }

  function render() {
    if (!currentComponent) return null
    let passes = 0
    do {
      needsRerender = false
      isRendering = true
      pendingEffects = []
      const activePaths = new Set<string>()
      try {
        latestTree = renderNode(
          react.createElement(currentComponent, currentProps),
          'root',
          activePaths,
        )
        for (const [key, inst] of Array.from(instances.entries())) {
          if (!activePaths.has(key)) {
            cleanupHooks(inst.hooks)
            instances.delete(key)
          }
        }
        const toRun = [...pendingEffects]
        pendingEffects = []
        for (const item of toRun) {
          item.cell.effect?.cleanup?.()
          const cleanup = item.fn()
          item.cell.effect = { deps: item.deps, cleanup }
        }
      } finally {
        isRendering = false
      }
      passes += 1
    } while (needsRerender && passes < 10)
    return latestTree
  }

  function mount(component: (props: any) => any, props: any = {}) {
    if (currentComponent && currentComponent !== component) {
      unmount()
    }
    currentComponent = component
    currentProps = props
    return render()
  }

  function unmount() {
    for (const inst of Array.from(instances.values())) {
      cleanupHooks(inst.hooks)
    }
    instances.clear()
    activeHooks = []
    hookIdx = 0
    pendingEffects = []
    currentComponent = null
    latestTree = null
    isRendering = false
    needsRerender = false
  }

  function findAll(
    predicate: (node: any) => boolean,
    node: any = latestTree,
    out: any[] = [],
  ): any[] {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const child of node) findAll(predicate, child, out)
      return out
    }
    if (predicate(node)) out.push(node)
    const children = node.props?.children
    if (children !== undefined) {
      findAll(predicate, children, out)
    }
    return out
  }

  function textOf(node: any): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node && typeof node === 'object') {
      return textOf(node.props?.children)
    }
    return ''
  }

  return {
    react,
    mount,
    render,
    unmount,
    findAll,
    textOf,
    getTree: () => latestTree,
  }
}

let mockContainerWidth = 1440
const miniHost = createMiniReactRuntime({ getContainerWidth: () => mockContainerWidth })
vi.mock('react', () => miniHost.react)

function createMockLocalStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null
    },
    setItem(key: string, value: string) {
      data.set(key, String(value))
    },
    removeItem(key: string) {
      data.delete(key)
    },
    clear() {
      data.clear()
    },
  }
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = []
  private readonly cb: (entries: Array<{ contentRect: { width: number } }>) => void
  disconnected = false
  observed: unknown[] = []

  constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
    this.cb = cb
    MockResizeObserver.instances.push(this)
  }

  observe(el: unknown) {
    this.observed.push(el)
    this.cb([{ contentRect: { width: mockContainerWidth } }])
  }

  disconnect() {
    this.disconnected = true
  }

  emit(width: number) {
    mockContainerWidth = width
    if (!this.disconnected) {
      this.cb([{ contentRect: { width } }])
    }
  }
}

function createCompanionStateResponse(overrides?: Record<string, unknown>) {
  return {
    mode: 'companion' as 'companion' | 'legacy_m2',
    onboarded: true,
    activeSegmentId: 'cmp_1',
    segmentsCount: 1,
    unreadCount: 0,
    sourceConsent: {
      dsh: true,
      codex: false,
      agy: false,
      github: false,
      folder: false,
    },
    globalBgProactiveEnabled: false,
    legacyWorkspace: {
      workspaceId: 'ws_legacy_1',
      hidden: true,
      archived: false,
    },
    kbConfig: {
      enabled: false,
      mode: 'standalone' as 'standalone' | 'readonly' | 'candidates_write',
      writeAuthorized: false,
    },
    resumedFromDisk: false,
    replyStyle: { preset: 'warm_concise' as 'warm_concise' | 'direct_calm' | 'lively_companion' },
    checkIntervalMinutes: 60,
    proactiveContactLevel: 'balanced' as 'quiet' | 'balanced' | 'active',
    dailyProactiveMessageCap: 5,
    quietHoursEnabled: false,
    quietHours: { start: '23:00', end: '08:00' },
    memoryDistill: { enabled: false, dailyTokenCap: 100_000 },
    uiPrefs: { panelOpen: true, panelWidthPx: 340, showTechDetails: false },
    checkTelemetry: { notifiedToday: 0, activeChecking: false },
    budgetStatus: { proactiveUsed: 0, proactiveCap: 300_000, distillUsed: 0, distillCap: 100_000 },
    ...overrides,
  }
}

function createBootstrap(overrides?: Record<string, unknown>) {
  return {
    onboarded: true,
    activeSegment: null,
    segments: [],
    lease: {
      isOwner: true,
      instanceId: 'inst_1',
      current: {
        instanceId: 'inst_1',
        pid: 1001,
        hostKind: 'desktop',
        acquiredAt: 0,
        expiresAt: 30_000,
      },
    },
    ...overrides,
  }
}

async function flushAsync(ticks = 12): Promise<void> {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve()
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF')
  expect(buf.subarray(8, 12).toString('ascii')).toBe('WEBP')
  let offset = 12
  while (offset + 8 <= buf.byteLength) {
    const chunkType = buf.subarray(offset, offset + 4).toString('ascii')
    const chunkSize = buf.readUInt32LE(offset + 4)
    const dataOffset = offset + 8
    if (chunkType === 'VP8X') {
      const width = 1 + (buf[dataOffset + 4]! | (buf[dataOffset + 5]! << 8) | (buf[dataOffset + 6]! << 16))
      const height = 1 + (buf[dataOffset + 7]! | (buf[dataOffset + 8]! << 8) | (buf[dataOffset + 9]! << 16))
      return { width, height }
    }
    if (chunkType === 'VP8L') {
      const bits = buf.readUInt32LE(dataOffset + 1)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    if (chunkType === 'VP8 ') {
      const width = buf.readUInt16LE(dataOffset + 6) & 0x3fff
      const height = buf.readUInt16LE(dataOffset + 8) & 0x3fff
      return { width, height }
    }
    offset = dataOffset + chunkSize + (chunkSize % 2)
  }
  throw new Error('Could not parse WebP dimensions')
}

let mockStorage: ReturnType<typeof createMockLocalStorage>

beforeEach(() => {
  mockContainerWidth = 1440
  MockResizeObserver.instances = []
  mockStorage = createMockLocalStorage()
  ;(globalThis as any).localStorage = mockStorage
  ;(globalThis as any).ResizeObserver = MockResizeObserver
  miniHost.unmount()
})

afterEach(() => {
  vi.useRealTimers()
  miniHost.unmount()
  vi.restoreAllMocks()
  delete (globalThis as any).localStorage
  delete (globalThis as any).ResizeObserver
  delete (globalThis as any).fetch
})

describe('M3.5 Task 10: Dot 3-column resizable shell, dynamic whale avatar status & panel store', () => {
  it('clamps panel width to [280, 480] and guarantees >= 420px stage floor above 820px', async () => {
    const { clampPanelWidth } = await import('../src/client/companion-panel.js')
    expect(clampPanelWidth(460, 1440)).toBe(460)
    expect(clampPanelWidth(460, 860)).toBe(440)
    expect(clampPanelWidth(180, 1440)).toBe(280)
    expect(clampPanelWidth(600, 1440)).toBe(480)
  })

  it('switches to drawer mode on 1440 -> 760 resize with transparent backdrop and prioritizes Esc (menu -> drawer -> double-Esc)', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const cancelSpy = vi.fn()
    const sessionHandle = {
      id: 'cmp_1',
      isRunning: true,
      cancel: cancelSpy,
      release: vi.fn(),
    }

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const Main = createCompanionMain(store, {
      getOptionalService: (<T,>(name: string): T | undefined =>
        (name === 'sessions' ? { retain: () => sessionHandle } : undefined) as T | undefined),
    })

    miniHost.mount(Main, {})
    await flushAsync()

    // Desktop 1440px -> docked mode, no drawer backdrop, resizer present
    let panel = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0]!
    expect(panel).toBeDefined()
    expect(panel.props['data-panel-mode']).toBe('docked')
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-backdrop')).toHaveLength(0)
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-resizer')).toHaveLength(1)

    // Pointer capture drag on resizer clamps width & double-click resets to 340px
    const resizer = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-resizer')[0]!
    const captureSpy = vi.fn()
    const releaseSpy = vi.fn()
    const fakeTarget = { setPointerCapture: captureSpy, releasePointerCapture: releaseSpy }
    resizer.props.onPointerDown({
      pointerId: 7,
      clientX: 1100,
      currentTarget: fakeTarget,
      preventDefault: vi.fn(),
    })
    resizer.props.onPointerMove({ pointerId: 7, clientX: 980 })
    expect(store.getSnapshot().panelWidthPx).toBe(460)
    resizer.props.onPointerUp({ pointerId: 7, currentTarget: fakeTarget })
    expect(captureSpy).toHaveBeenCalledWith(7)
    expect(releaseSpy).toHaveBeenCalledWith(7)
    resizer.props.onDoubleClick()
    expect(store.getSnapshot().panelWidthPx).toBe(340)

    // Shrink 1440 -> 760 (<= 820px) -> drawer mode + transparent backdrop
    expect(MockResizeObserver.instances.length).toBeGreaterThan(0)
    MockResizeObserver.instances[0]!.emit(760)
    await flushAsync()

    const root = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
    panel = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0]!
    expect(panel.props['data-panel-mode']).toBe('drawer')
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-backdrop')).toHaveLength(1)

    // Open ··· menu while drawer is open -> 1st Esc closes menu only
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-menu')).toHaveLength(1)

    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const fireEsc = () =>
      root.props.onKeyDown({
        key: 'Escape',
        defaultPrevented: false,
        repeat: false,
        target: null,
        preventDefault: vi.fn(),
      })

    fireEsc()
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-menu')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // 2nd Esc closes narrow drawer (does NOT cancel running session)
    now = 1100
    fireEsc()
    expect(store.getSnapshot().panelOpen).toBe(false)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Now with menu & drawer closed, double-Esc within 400ms cancels running session
    now = 1500
    fireEsc()
    now = 1650
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    miniHost.unmount()
    store.dispose()
  })

  it('persists panel open/width/tab to localStorage["dafeiyu.panel.ui.v1"] and debounce-patches uiPrefs', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')

    const prefPatches: Array<{ url: string; method: string; body: any }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/preferences') && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}'))
        prefPatches.push({ url, method: init.method, body })
        return new Response(
          JSON.stringify({
            ok: true,
            state: createCompanionStateResponse({
              uiPrefs: {
                panelOpen: body.uiPrefs?.panelOpen ?? true,
                panelWidthPx: body.uiPrefs?.panelWidthPx ?? 340,
                showTechDetails: body.uiPrefs?.showTechDetails ?? false,
              },
            }),
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })

    store.setPanelWidth(400)
    store.setPanelWidth(420)
    store.setActivePanelTab('memory')
    store.setPanelOpen(false)

    // localStorage updates synchronously (zero-flicker)
    const saved = JSON.parse(mockStorage.getItem('dafeiyu.panel.ui.v1')!)
    expect(saved).toEqual({
      panelOpen: false,
      panelWidthPx: 420,
      activeTab: 'memory',
    })

    // Debounced uiPrefs PATCH has NOT fired yet
    expect(prefPatches).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(400)
    expect(prefPatches).toHaveLength(1)
    expect(prefPatches[0]!.body).toEqual({
      uiPrefs: { panelWidthPx: 420, panelOpen: false },
    })
    store.dispose()

    // New store instance restores persisted state from localStorage
    const store2 = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    expect(store2.getSnapshot().panelOpen).toBe(false)
    expect(store2.getSnapshot().panelWidthPx).toBe(420)
    expect(store2.getSnapshot().activePanelTab).toBe('memory')
    store2.dispose()
  })

  it('resolves all 6 dynamic avatar statuses without static frequency strings and reflects activeChecking & unread dot', async () => {
    const { resolveAvatarStatus, createCompanionPanel } = await import(
      '../src/client/companion-panel.js'
    )
    const { DafeiyuApiClient, createDafeiyuClientStore, FALLBACK_ZH, FALLBACK_EN } = await import(
      '../src/client/api.js'
    )

    const base = {
      sessionBusy: false,
      checkingInFlight: false,
      unreadCount: 0,
      inQuietHours: false,
      isPassiveLease: false,
      hasActiveFollowUps: false,
      globalBgEnabled: false,
    }

    const cases = [
      { opts: { ...base, isPassiveLease: true, sessionBusy: true }, tone: 'readonly' },
      { opts: { ...base, sessionBusy: true }, tone: 'working' },
      { opts: { ...base, checkingInFlight: true }, tone: 'working' },
      { opts: { ...base, unreadCount: 2 }, tone: 'unread', params: { count: 2 } },
      { opts: { ...base, inQuietHours: true }, tone: 'quiet' },
      { opts: { ...base, hasActiveFollowUps: true }, tone: 'watching' },
      { opts: { ...base, globalBgEnabled: true }, tone: 'watching' },
      { opts: { ...base }, tone: 'idle' },
    ] as const

    for (const c of cases) {
      const resolved = resolveAvatarStatus(c.opts)
      expect(resolved.tone).toBe(c.tone)
      if ('params' in c) {
        expect(resolved.params).toEqual(c.params)
      }
      const zhText = FALLBACK_ZH[resolved.labelKey] ?? ''
      const enText = FALLBACK_EN[resolved.labelKey] ?? ''
      expect(zhText.length).toBeGreaterThan(0)
      expect(enText.length).toBeGreaterThan(0)
      expect(zhText).not.toMatch(/每\s*\d+\s*分钟|每小时/)
      expect(enText).not.toMatch(/every\s+\d+\s*min|hourly/i)
    }

    // Verify CompanionPanel combines checkTelemetry.activeChecking and renders unread dot only when unreadCount > 0
    const fetchStub = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    store.applyCompanionState(
      createCompanionStateResponse({
        unreadCount: 0,
        checkTelemetry: { notifiedToday: 0, activeChecking: true },
      }),
    )

    const Panel = createCompanionPanel(store, {
      isSessionBusy: () => false,
      isNarrow: false,
      onClose: () => {},
    })
    miniHost.mount(Panel, {})

    const statusEl = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel-status')[0]!
    expect(statusEl.props['data-status-tone']).toBe('working')
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-tab-dot')).toHaveLength(0)

    store.applyCompanionState(
      createCompanionStateResponse({
        unreadCount: 3,
        checkTelemetry: { notifiedToday: 0, activeChecking: false },
      }),
    )
    const statusUnread = miniHost.findAll(
      (n) => n.props?.className === 'dfy-companion-panel-status',
    )[0]!
    expect(statusUnread.props['data-status-tone']).toBe('unread')
    expect(miniHost.textOf(statusUnread)).toContain('3')
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-tab-dot')).toHaveLength(1)

    miniHost.unmount()
    store.dispose()
  })

  it('triggers POST /__dafeiyu/companion/check-now with {} from ··· menu and locks re-click while checkingInFlight is true', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const checkRequests: Array<{ body: string }> = []
    let resolveCheck!: (res: Response) => void

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/check-now') && init.method === 'POST') {
        checkRequests.push({ body: String(init.body ?? '') })
        return await new Promise<Response>((resolve) => {
          resolveCheck = resolve
        })
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(
          JSON.stringify({
            followUps: [],
            standaloneMatters: [],
            globalCheck: {
              enabled: false,
              intervalMinutes: 60,
              nextCheckInQuietHours: false,
              notifiedToday: 0,
              dailyMessageCap: 5,
            },
            timelineGroups: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})
    await flushAsync()

    // Open ··· menu and click 立即检查一次
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
    const checkBtn = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-menu-check-now')[0]!
    expect(checkBtn.props.disabled).toBe(false)
    checkBtn.props.onClick()
    await flushAsync()

    expect(store.getSnapshot().checkingInFlight).toBe(true)
    expect(checkRequests).toHaveLength(1)
    expect(JSON.parse(checkRequests[0]!.body)).toEqual({})

    // Re-opening menu while in flight shows disabled check button; duplicate store call reuses single-flight
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
    const checkBtnBusy = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-menu-check-now',
    )[0]!
    expect(checkBtnBusy.props.disabled).toBe(true)

    const dupPromise = store.triggerCompanionCheckNow()
    expect(checkRequests).toHaveLength(1)

    resolveCheck(
      new Response(
        JSON.stringify({
          scope: 'global',
          checkedCommitmentIds: [],
          checkedGlobal: true,
          thinkCalled: false,
          tokensUsed: 0,
          findings: [],
        }),
        { status: 200 },
      ),
    )
    await dupPromise
    await flushAsync()
    expect(store.getSnapshot().checkingInFlight).toBe(false)

    miniHost.unmount()
    store.dispose()
  })

  it('embeds a crisp 152x152 transparent WebP <= 64 KiB from logo-whale.png with zero third-party pet references', async () => {
    const { WhaleBrandIcon } = await import('../src/client/icons.js')
    const el = WhaleBrandIcon({ size: 76 })
    expect(el.props.width).toBe(76)
    expect(el.props.height).toBe(76)
    const src = String(el.props.src ?? '')
    expect(src.startsWith('data:image/webp;base64,')).toBe(true)
    const buf = Buffer.from(src.slice('data:image/webp;base64,'.length), 'base64')
    expect(buf.byteLength).toBeLessThanOrEqual(64 * 1024)
    expect(parseWebpDimensions(buf)).toEqual({ width: 152, height: 152 })

    const logoStat = await fs.stat(path.resolve(process.cwd(), 'logo-whale.png'))
    expect(logoStat.isFile()).toBe(true)

    const clientDir = path.resolve(process.cwd(), 'src/client')
    for (const file of await fs.readdir(clientDir)) {
      if (!file.endsWith('.ts')) continue
      const content = await fs.readFile(path.join(clientDir, file), 'utf8')
      expect(content, `${file} must not import @deepseek-ai/*`).not.toContain('@deepseek-ai/')
      expect(content, `${file} must not import node:*`).not.toMatch(/from\s+['"]node:/)
      expect(content, `${file} must not use dangerouslySetInnerHTML`).not.toContain(
        'dangerouslySetInnerHTML',
      )
      expect(content, `${file} must not reference third-party desktop pets`).not.toMatch(
        /desktop[-_]?pet|floating[-_]?pet|live2d|spine|xiaoban/i,
      )
    }
  })

  it('Fix R1 #1: catches rejected menu mutations without unhandled promise rejections while keeping store methods rejecting', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = String(input)
        if (url.endsWith('/__dafeiyu/companion/check-now') && init.method === 'POST') {
          return new Response(
            JSON.stringify({ error: 'passive_mode', code: 'passive_mode', message: 'Read-only' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (url.endsWith('/__dafeiyu/companion/preferences') && init.method === 'PATCH') {
          return new Response(
            JSON.stringify({ error: 'server_error', code: 'server_error', message: 'Boom' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (url.endsWith('/__dafeiyu/companion/mode') && init.method === 'POST') {
          return new Response(
            JSON.stringify({ error: 'unavailable', code: 'unavailable', message: 'Down' }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (url.endsWith('/__dafeiyu/companion/state')) {
          return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
        }
        if (url.endsWith('/__dafeiyu/state')) {
          return new Response(JSON.stringify(createBootstrap()), { status: 200 })
        }
        return new Response(JSON.stringify({}), { status: 200 })
      })

      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'zh' },
      })
      await store.refresh()
      await store.refreshCompanionState()

      const Main = createCompanionMain(store, { getOptionalService: () => undefined })
      miniHost.mount(Main, {})
      await flushAsync()

      for (const testId of [
        'dfy-menu-check-now',
        'dfy-menu-toggle-bg',
        'dfy-menu-toggle-tech',
        'dfy-menu-switch-legacy',
      ]) {
        miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
        miniHost.findAll((n) => n.props?.['data-testid'] === testId)[0]!.props.onClick()
        await new Promise((resolve) => setTimeout(resolve, 10))
      }

      expect(unhandled).toHaveLength(0)

      // Store methods themselves still reject for explicit callers
      await expect(store.triggerCompanionCheckNow()).rejects.toThrow()
      await expect(store.patchCompanionPreferences({ globalBgProactiveEnabled: true })).rejects.toThrow()
      await expect(store.setCompanionMode('legacy_m2')).rejects.toThrow()

      miniHost.unmount()
      store.dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('Fix R1 #2: skips uiPrefs sync on passive lease and preserves in-flight refreshCompanionState when PATCH fails', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')

    let patchCalls = 0
    let resolveGetState!: (res: Response) => void
    let failPatch = true
    let isOwner = false

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/preferences') && init.method === 'PATCH') {
        patchCalls += 1
        if (failPatch) {
          return new Response(
            JSON.stringify({ error: 'server_error', code: 'server_error', message: 'Failed' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            ok: true,
            state: createCompanionStateResponse({ unreadCount: 0 }),
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return await new Promise<Response>((resolve) => {
          resolveGetState = resolve
        })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(
          JSON.stringify(
            createBootstrap({
              lease: { isOwner, instanceId: 'inst_1' },
            }),
          ),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()

    // Passive window: uiPrefs sync must NOT fire PATCH
    store.setPanelWidth(410)
    store.setPanelOpen(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(patchCalls).toBe(0)

    // Active owner window: failed PATCH must NOT discard concurrent GET /companion/state
    isOwner = true
    store.applyBootstrap(createBootstrap({ lease: { isOwner: true, instanceId: 'inst_1' } }))
    const getPromise = store.refreshCompanionState()
    await expect(store.patchCompanionPreferences({ globalBgProactiveEnabled: true })).rejects.toThrow()
    expect(patchCalls).toBe(1)

    resolveGetState(
      new Response(
        JSON.stringify(
          createCompanionStateResponse({
            unreadCount: 4,
            recoveryError: 'temp_disconnect',
            checkTelemetry: { notifiedToday: 2, activeChecking: true },
          }),
        ),
        { status: 200 },
      ),
    )
    await getPromise

    expect(store.getSnapshot().companionState?.unreadCount).toBe(4)
    expect(store.getSnapshot().companionState?.recoveryError).toBe('temp_disconnect')
    expect(store.getSnapshot().companionState?.checkTelemetry?.activeChecking).toBe(true)

    store.dispose()
  })

  it('Fix R1 #3: fetches activity-view on mount and switches avatar status to watching when active follow-ups exist', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    let activityViewCalls = 0
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        activityViewCalls += 1
        return new Response(
          JSON.stringify({
            followUps: [
              {
                id: 'cmt_1',
                kind: 'commitment',
                title: '关注工作进展',
                status: 'active',
                checkIntervalMinutes: 60,
                scopeLabel: 'Codex',
                conditionSummary: '有新异常时提醒',
                nextCheckInQuietHours: false,
              },
            ],
            standaloneMatters: [],
            globalCheck: {
              enabled: false,
              intervalMinutes: 60,
              nextCheckInQuietHours: false,
              notifiedToday: 0,
              dailyMessageCap: 5,
            },
            timelineGroups: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(
            createCompanionStateResponse({
              globalBgProactiveEnabled: false,
              unreadCount: 0,
              quietHoursEnabled: false,
            }),
          ),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})
    await flushAsync()

    expect(activityViewCalls).toBe(1)
    const statusEl = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel-status')[0]!
    expect(statusEl.props['data-status-tone']).toBe('watching')

    miniHost.unmount()
    store.dispose()
  })

  it('Fix R1 #4: resets double-Esc timestamp when consumed by menu/drawer and respects [role="dialog"] overlay over narrow drawer', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const cancelSpy = vi.fn()
    const sessionHandle = {
      id: 'cmp_1',
      isRunning: true,
      cancel: cancelSpy,
      release: vi.fn(),
    }

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    mockContainerWidth = 760
    const Main = createCompanionMain(store, {
      getOptionalService: (<T,>(name: string): T | undefined =>
        (name === 'sessions' ? { retain: () => sessionHandle } : undefined) as T | undefined),
    })
    miniHost.mount(Main, {})
    await flushAsync()

    const root = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const fireEsc = (target: unknown = null) =>
      root.props.onKeyDown({
        key: 'Escape',
        defaultPrevented: false,
        repeat: false,
        target,
        preventDefault: vi.fn(),
      })

    // 1. Esc inside [role="dialog"] over open narrow drawer must NOT close drawer or cancel session
    const dialogTarget = {
      closest: (sel: string) => (sel.includes('[role="dialog"]') ? {} : null),
    }
    expect(store.getSnapshot().panelOpen).toBe(true)
    fireEsc(dialogTarget)
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Close drawer cleanly with normal Esc
    now = 100
    fireEsc()
    expect(store.getSnapshot().panelOpen).toBe(false)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // 2. Esc(t=0) -> open menu -> Esc(t=200) closes menu -> Esc(t=350) must NOT cancel on single post-menu Esc
    now = 1000
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
    now = 1200
    fireEsc()
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-menu')).toHaveLength(0)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    now = 1350
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // A second Esc within 400ms of t=1350 DOES cancel
    now = 1500
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    miniHost.unmount()
    store.dispose()
  })
})
