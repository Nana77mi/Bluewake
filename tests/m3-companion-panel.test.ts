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

    // Shrink 1440 -> 760 (<= 820px) -> drawer starts closed without mutating persisted panelOpen: true
    expect(MockResizeObserver.instances.length).toBeGreaterThan(0)
    MockResizeObserver.instances[0]!.emit(760)
    await flushAsync()

    const root = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
    expect(root.props['data-panel-mode']).toBe('drawer')
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-backdrop')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)

    // Open narrow drawer via toggle button -> drawer + backdrop appear
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-toggle')[0]!.props.onClick()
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
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // 2nd Esc closes narrow drawer (does NOT mutate desktop panelOpen or cancel running session)
    now = 1100
    fireEsc()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Now with menu & drawer closed, double-Esc within 400ms cancels running session
    now = 1500
    fireEsc()
    now = 1650
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    // Widening back 760 -> 1440 restores docked panelOpen: true seamlessly
    MockResizeObserver.instances[0]!.emit(1440)
    await flushAsync()
    panel = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0]!
    expect(panel.props['data-panel-mode']).toBe('docked')
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(mockStorage.getItem('dafeiyu.panel.ui.v1')).not.toContain('"panelOpen":false')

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

    // Narrow viewport starts closed without mutating persisted desktop panelOpen
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)

    // Open drawer explicitly via toggle button
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-toggle')[0]!.props.onClick()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)

    // 1. Esc inside [role="dialog"] over open narrow drawer must NOT close drawer or cancel session
    const dialogTarget = {
      closest: (sel: string) => (sel.includes('[role="dialog"]') ? {} : null),
    }
    fireEsc(dialogTarget)
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Close drawer cleanly with normal Esc (desktop panelOpen remains true)
    now = 100
    fireEsc()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)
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

  it('Polish R1 #5: opens narrow drawer on ··· organize memory & receipt pill navigation, closes on backdrop click, and preserves desktop panelOpen', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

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

    mockContainerWidth = 744 // 1024 - 280 sidebar
    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})
    await flushAsync()

    // Starts closed on narrow 744px main area
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)

    // ··· -> 整理记忆 opens narrow drawer on memory tab
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-stage-more-btn')[0]!.props.onClick()
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-menu-open-memory')[0]!.props.onClick()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)
    expect(store.getSnapshot().activePanelTab).toBe('memory')

    // Backdrop click closes narrow drawer without mutating desktop panelOpen
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-panel-backdrop')[0]!.props.onClick()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)
    expect(store.getSnapshot().panelOpen).toBe(true)

    // Commitment receipt pill click (calls setPanelOpen(true) + setActivePanelTab) opens narrow drawer
    store.setPanelOpen(true)
    store.setActivePanelTab('activity', 'cmt_9')
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)
    expect(store.getSnapshot().activePanelTab).toBe('activity')
    expect(store.getSnapshot().focusedCommitmentId).toBe('cmt_9')

    miniHost.unmount()
    store.dispose()
  })

  it('Fix R2 #2: reopens narrow drawer on repeat SAME commitment_receipt pill click after Esc close and ignores focus clear', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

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

    mockContainerWidth = 744
    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})
    await flushAsync()

    // Initial narrow state is closed
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)

    // 1. First click on receipt pill (same sequence as companion-cards.ts)
    const seq0 = store.getSnapshot().panelOpenSignalSeq
    store.setPanelOpen(true)
    store.setActivePanelTab('activity', 'cmt_repeat')
    expect(store.getSnapshot().panelOpenSignalSeq).toBe(seq0 + 1)
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)

    // Close narrow drawer via Esc
    const mainDiv = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
    mainDiv.props.onKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      repeat: false,
      target: undefined,
      preventDefault: vi.fn(),
    })
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)

    // 2. Click the SAME receipt pill again (same tab & same commitmentId, panelOpen still true!)
    store.setPanelOpen(true)
    store.setActivePanelTab('activity', 'cmt_repeat')
    expect(store.getSnapshot().panelOpenSignalSeq).toBe(seq0 + 2)
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)

    // Close narrow drawer via Esc again
    miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!.props.onKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      repeat: false,
      target: undefined,
      preventDefault: vi.fn(),
    })
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)

    // 3. Clearing focusedCommitmentId to null MUST NOT increment panelOpenSignalSeq or reopen drawer
    store.setActivePanelTab('activity', null)
    expect(store.getSnapshot().panelOpenSignalSeq).toBe(seq0 + 2)
    expect(store.getSnapshot().focusedCommitmentId).toBeNull()
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(0)

    miniHost.unmount()
    store.dispose()
  })

  it('Fix R2 #3A: keeps commitment_receipt pills pinned to latestTurn and prevents migration onto later turns when opts.turn is omitted', async () => {
    const { selectCompanionTurnTailCards } = await import('../src/client/companion-cards.js')
    const baseCard = {
      id: 'card_cmt_t3',
      sessionId: 'cmp_1',
      kind: 'commitment_receipt' as const,
      title: '已开始跟进：小程序构建',
      summary: '每小时',
      status: 'open' as const,
      commitmentId: 'cmt_miniapp',
      turn: 3,
      createdAt: '2026-12-28T01:00:00.000Z',
    }

    // Matches when latestTurn === card.turn
    const onTurn3 = selectCompanionTurnTailCards({
      mode: 'companion',
      activeSegmentId: 'cmp_1',
      sessionId: 'cmp_1',
      turn: undefined,
      isLatestTurn: true,
      latestTurn: 3,
      cards: [baseCard],
    })
    expect(onTurn3.map((c) => c.id)).toEqual(['card_cmt_t3'])

    // Does NOT migrate onto later unrelated turn 4
    const onTurn4 = selectCompanionTurnTailCards({
      mode: 'companion',
      activeSegmentId: 'cmp_1',
      sessionId: 'cmp_1',
      turn: undefined,
      isLatestTurn: true,
      latestTurn: 4,
      cards: [baseCard],
    })
    expect(onTurn4).toEqual([])
  })

  it('Polish R1 #2: refreshes cards, activityView, and state immediately (150ms debounce) on session busy -> idle transition', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    let cardsCalls = 0
    let activityCalls = 0
    let stateCalls = 0
    const listSubscribers = new Set<() => void>()
    let listBusy = false
    const sessionHandle = {
      id: 'cmp_1',
      isRunning: false,
      cancel: vi.fn(),
      release: vi.fn(),
    }

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/cards')) {
        cardsCalls += 1
        return new Response(JSON.stringify({ cards: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        activityCalls += 1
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
      if (url.endsWith('/__dafeiyu/companion/state')) {
        stateCalls += 1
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
        (name === 'sessions'
          ? {
              list: {
                getSnapshot: () => ({ byId: { cmp_1: { id: 'cmp_1', isRunning: listBusy } } }),
                subscribe: (fn: () => void) => {
                  listSubscribers.add(fn)
                  return () => {
                    listSubscribers.delete(fn)
                  }
                },
              },
              retain: () => sessionHandle,
            }
          : undefined) as T | undefined),
    })

    miniHost.mount(Main, {})
    await vi.advanceTimersByTimeAsync(0)
    const baseCards = cardsCalls
    const baseActivity = activityCalls
    const baseState = stateCalls

    // Transition idle -> busy: no refresh yet
    listBusy = true
    sessionHandle.isRunning = true
    for (const fn of Array.from(listSubscribers)) fn()
    await vi.advanceTimersByTimeAsync(300)
    expect(cardsCalls).toBe(baseCards)
    expect(activityCalls).toBe(baseActivity)
    expect(stateCalls).toBe(baseState)

    // Transition busy -> idle with burst of updates -> single debounced refresh after 150ms (well before 15s poll)
    listBusy = false
    sessionHandle.isRunning = false
    for (const fn of Array.from(listSubscribers)) fn()
    for (const fn of Array.from(listSubscribers)) fn()
    expect(cardsCalls).toBe(baseCards)
    await vi.advanceTimersByTimeAsync(150)
    expect(cardsCalls).toBe(baseCards + 1)
    expect(activityCalls).toBe(baseActivity + 1)
    expect(stateCalls).toBe(baseState + 1)

    miniHost.unmount()
    expect(listSubscribers.size).toBe(0)
    store.dispose()
  })

  it('Polish R1 #2 (DOM): triggers debounced refresh when [data-chat-running] disappears via MutationObserver', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const moState: { cb: (() => void) | null; disconnected: boolean } = {
      cb: null,
      disconnected: false,
    }
    let markerPresent = true
    const prevMO = (globalThis as any).MutationObserver
    ;(globalThis as any).MutationObserver = class MockMO {
      constructor(cb: () => void) {
        moState.cb = cb
      }
      observe() {}
      disconnect() {
        moState.disconnected = true
      }
    }

    let cardsCalls = 0
    let activityCalls = 0
    let stateCalls = 0
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/cards')) {
        cardsCalls += 1
        return new Response(JSON.stringify({ cards: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        activityCalls += 1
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
      if (url.endsWith('/__dafeiyu/companion/state')) {
        stateCalls += 1
        return new Response(JSON.stringify(createCompanionStateResponse()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    try {
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'zh' },
      })
      await store.refresh()
      await store.refreshCompanionState()

      const Main = createCompanionMain(store, { getOptionalService: () => undefined })
      miniHost.mount(Main, {})
      await vi.advanceTimersByTimeAsync(0)

      const root = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
      root.props.ref.current.querySelector = (sel: string) =>
        sel === '[data-chat-running]' && markerPresent ? {} : null

      // Remount effect path by toggling session state? Simulate initial marker seen via first mutation
      moState.cb?.()
      await vi.advanceTimersByTimeAsync(0)
      const baseCards = cardsCalls
      const baseActivity = activityCalls
      const baseState = stateCalls

      markerPresent = false
      moState.cb?.()
      await vi.advanceTimersByTimeAsync(150)

      expect(cardsCalls).toBe(baseCards + 1)
      expect(activityCalls).toBe(baseActivity + 1)
      expect(stateCalls).toBe(baseState + 1)

      miniHost.unmount()
      expect(moState.disconnected).toBe(true)
      store.dispose()
    } finally {
      if (prevMO === undefined) delete (globalThis as any).MutationObserver
      else (globalThis as any).MutationObserver = prevMO
    }
  })
})

describe('M3.5 Task 11: Activity tab, aggregated timeline & commitment_receipt pill', () => {
  const STRICT_FORBIDDEN_JARGON = [
    '0 Token',
    '本地预筛',
    'Stage',
    'Tier',
    'SHA-256',
    'Jaccard',
    '五层记忆',
    '分段',
    'Watcher',
    'AgentKB',
  ]

  function textExcludingDetails(node: any): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textExcludingDetails).join('')
    if (node && typeof node === 'object') {
      if (node.type === 'details') return ''
      return textExcludingDetails(node.props?.children)
    }
    return ''
  }

  function createSampleActivityView(overrides?: Record<string, unknown>) {
    return {
      followUps: [
        {
          id: 'cmt_1',
          kind: 'commitment' as const,
          linkedMatterId: 'mtr_1',
          title: '关注 CMCC 爬虫修复进展',
          status: 'active' as const,
          checkIntervalMinutes: 60,
          scopeLabel: 'cmcc-crawler',
          conditionSummary: '有新报错或 PR 更新时提醒',
          lastCheckedAt: '2026-12-25T07:00:00.000Z',
          nextCheckAt: '2026-12-25T08:00:00.000Z',
          nextCheckInQuietHours: true,
          lastCheckOutcome: '已查看，暂无需要打扰的新变化',
          lastSilentReason: 'quiet_hours' as const,
          reminderPolicy: {
            checkIntervalMinutes: 60,
            contactLevelOverride: 'inherit' as const,
            bypassQuietHours: false,
          },
          technicalDetails: {
            lastDurationMs: 42,
            thinkCalled: false,
            tokensUsed: 0,
            gateCode: 'QUIET_HOURS_SUPPRESS',
          },
        },
      ],
      standaloneMatters: [],
      globalCheck: {
        enabled: true,
        intervalMinutes: 60,
        lastCheckedAt: '2026-12-25T07:10:00.000Z',
        nextCheckAt: '2026-12-25T08:10:00.000Z',
        nextCheckInQuietHours: false,
        lastOutcome: '例行查看完成',
        lastSilentReason: 'no_new_signals' as const,
        notifiedToday: 1,
        dailyMessageCap: 5,
      },
      timelineGroups: [
        {
          dayKey: 'today' as const,
          items: [
            {
              id: 'quiet_agg_2026-12-25',
              kind: 'quiet_check_aggregate' as const,
              title: '已例行查看 6 次，均无异常',
              sourceLabel: '例行查看',
              createdAt: '2026-12-25T07:00:00.000Z',
              notifiedUser: false,
              silentReason: 'no_new_signals' as const,
              aggregatedCount: 6,
              aggregatedTimes: [
                '2026-12-25T07:00:00.000Z',
                '2026-12-25T06:00:00.000Z',
                '2026-12-25T05:00:00.000Z',
                '2026-12-25T04:00:00.000Z',
                '2026-12-25T03:00:00.000Z',
                '2026-12-25T02:00:00.000Z',
              ],
            },
            {
              id: 'ev_finding_1',
              kind: 'proactive_finding' as const,
              title: '发现测试偶发超时',
              detail: '重试一次后通过',
              sourceLabel: 'Codex',
              createdAt: '2026-12-25T06:30:00.000Z',
              notifiedUser: true,
            },
          ],
        },
        {
          dayKey: 'yesterday' as const,
          items: [
            {
              id: 'ev_yest_1',
              kind: 'commitment_created' as const,
              title: '已开始跟进 CMCC 爬虫修复进展',
              sourceLabel: '来自这段对话',
              createdAt: '2026-12-24T12:00:00.000Z',
              notifiedUser: true,
            },
          ],
        },
        {
          dayKey: 'earlier' as const,
          items: [
            {
              id: 'ev_early_1',
              kind: 'task_finished' as const,
              title: '日志检查已完成',
              sourceLabel: 'DSH',
              createdAt: '2026-12-20T09:00:00.000Z',
              notifiedUser: true,
            },
          ],
        },
      ],
      ...overrides,
    }
  }

  it('renders deduplicated collapsed follow-up with zero permanent action buttons, natural silent reason, collapsed <details> telemetry, and aggregated routine checks', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')

    const activityView = createSampleActivityView()
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(activityView), { status: 200 })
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
    await store.refreshCompanionActivityView()

    const ActivityTab = createCompanionActivityTab(store)
    miniHost.mount(ActivityTab, {})

    // Merged follow-up appears once; standaloneMatters hidden when empty
    const followUpRows = miniHost.findAll((n) => n.props?.['data-followup-id'] === 'cmt_1')
    expect(followUpRows).toHaveLength(1)
    expect(followUpRows[0]!.props['data-expanded']).toBe('false')
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-standalone-matters'),
    ).toHaveLength(0)

    // Zero permanent action buttons in collapsed state
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-toggle-pause-cmt_1'),
    ).toHaveLength(0)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-check-cmt_1'),
    ).toHaveLength(0)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_1'),
    ).toHaveLength(0)

    // Global status strip visible when enabled & timeline groups rendered
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-global-check'),
    ).toHaveLength(1)
    const initialText = textExcludingDetails(miniHost.getTree())
    expect(initialText).toContain('关注 CMCC 爬虫修复进展')
    expect(initialText).toContain('今天已例行查看 6 次，均无异常')
    expect(initialText).toContain('今天')
    expect(initialText).toContain('昨天')
    expect(initialText).toContain('更早')
    for (const term of STRICT_FORBIDDEN_JARGON) {
      expect(initialText, `Forbidden jargon "${term}" leaked in collapsed Activity tab`).not.toContain(
        term,
      )
    }
    expect(initialText).not.toContain('QUIET_HOURS_SUPPRESS')
    expect(initialText).not.toContain('Token')

    // Click aggregated routine check summary to expand timestamps
    const aggBtn = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-timeline-agg-quiet_agg_2026-12-25',
    )[0]!
    expect(aggBtn.props['aria-expanded']).toBe(false)
    aggBtn.props.onClick()
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-timeline-agg-times-quiet_agg_2026-12-25'),
    ).toHaveLength(1)

    // Expand follow-up row -> natural prose silent reason + quiet hours note + collapsed <details>
    const headerBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.className === 'dfy-activity-row-head',
    )[0]!
    headerBtn.props.onClick()

    const expandedVisibleText = textExcludingDetails(miniHost.getTree())
    expect(expandedVisibleText).toContain('cmcc-crawler')
    expect(expandedVisibleText).toContain('有新报错或 PR 更新时提醒')
    expect(expandedVisibleText).toContain('已查看，暂无需要打扰的新变化')
    expect(expandedVisibleText).toContain('免打扰时段内，仅静默记录')
    expect(expandedVisibleText).toContain('处于免打扰时段')
    expect(expandedVisibleText).not.toContain('QUIET_HOURS_SUPPRESS')
    expect(expandedVisibleText).not.toContain('42 ms')
    expect(expandedVisibleText).not.toContain('Token')
    for (const term of STRICT_FORBIDDEN_JARGON) {
      expect(
        expandedVisibleText,
        `Forbidden jargon "${term}" leaked outside <details>`,
      ).not.toContain(term)
    }

    const detailsNodes = miniHost.findAll((n) => n.type === 'details')
    expect(detailsNodes).toHaveLength(1)
    expect(detailsNodes[0]!.props.open).toBeFalsy()
    const detailsText = miniHost.textOf(detailsNodes[0]!)
    expect(detailsText).toContain('查看技术详情')
    expect(detailsText).toContain('42 ms')
    expect(detailsText).toContain('QUIET_HOURS_SUPPRESS')
    expect(detailsText).toContain('0')

    // Action buttons appear only once expanded
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-toggle-pause-cmt_1'),
    ).toHaveLength(1)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-check-cmt_1'),
    ).toHaveLength(1)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_1'),
    ).toHaveLength(1)

    miniHost.unmount()
    store.dispose()
  })

  it('supports ending a follow-up with cascadeLinkedMatter and 5s Undo toast restoring state: active', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')

    const patchCalls: Array<{ url: string; body: any }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/commitments/') && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}'))
        patchCalls.push({ url, body })
        return new Response(
          JSON.stringify({
            ok: true,
            commitment: { id: 'cmt_1', state: body.state },
            cascadedMatterId: 'mtr_1',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(createSampleActivityView()), { status: 200 })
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
    await store.refreshCompanionActivityView()

    const ActivityTab = createCompanionActivityTab(store)
    miniHost.mount(ActivityTab, {})

    // Expand row & click 结束跟进
    miniHost.findAll((n) => n.props?.className === 'dfy-activity-row-head')[0]!.props.onClick()
    await miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_1')[0]!.props.onClick()
    await flushAsync()

    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0]!.url).toContain('/__dafeiyu/companion/commitments/cmt_1')
    expect(patchCalls[0]!.body).toEqual({ state: 'cancelled', cascadeLinkedMatter: true })

    // 5s Undo toast is shown -> click 撤销 restores active state
    const undoToast = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast',
    )[0]
    expect(undoToast).toBeDefined()
    expect(miniHost.textOf(undoToast)).toContain('撤销')

    await miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-btn')[0]!.props.onClick()
    await flushAsync()

    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1]!.body).toEqual({ state: 'active', cascadeLinkedMatter: true })
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast'),
    ).toHaveLength(0)

    // Ending again then waiting 5s auto-dismisses the toast
    await miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_1')[0]!.props.onClick()
    await flushAsync()
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast'),
    ).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast'),
    ).toHaveLength(0)

    miniHost.unmount()
    store.dispose()
  })

  it('patches per-item reminderPolicy, toggles pause/resume, and triggers single-item check-now', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')

    const patchCalls: any[] = []
    const checkCalls: any[] = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/commitments/') && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}'))
        patchCalls.push(body)
        return new Response(
          JSON.stringify({ ok: true, commitment: { id: 'cmt_1', state: body.state ?? 'active' } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/check-now') && init.method === 'POST') {
        checkCalls.push(JSON.parse(String(init.body ?? '{}')))
        return new Response(
          JSON.stringify({
            scope: 'commitment',
            checkedCommitmentIds: ['cmt_1'],
            checkedGlobal: false,
            thinkCalled: false,
            tokensUsed: 0,
            findings: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(createSampleActivityView()), { status: 200 })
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
    await store.refreshCompanionActivityView()

    const ActivityTab = createCompanionActivityTab(store)
    miniHost.mount(ActivityTab, {})

    // Expand follow-up row & open reminder policy editor
    miniHost.findAll((n) => n.props?.className === 'dfy-activity-row-head')[0]!.props.onClick()
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-policy-toggle-cmt_1')[0]!.props.onClick()

    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-policy-interval-cmt_1')[0]!
      .props.onChange({ target: { value: '120' } })
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-policy-contact-cmt_1')[0]!
      .props.onChange({ target: { value: 'priority' } })
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-policy-bypass-cmt_1')[0]!
      .props.onChange({ target: { checked: true } })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-policy-save-cmt_1')[0]!
      .props.onClick()
    await flushAsync()

    expect(patchCalls[0]).toEqual({
      reminderPolicy: {
        checkIntervalMinutes: 120,
        contactLevelOverride: 'priority',
        bypassQuietHours: true,
      },
    })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-followup-toggle-pause-cmt_1')[0]!
      .props.onClick()
    await flushAsync()
    expect(patchCalls[1]).toEqual({ state: 'paused' })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-followup-check-cmt_1')[0]!
      .props.onClick()
    await flushAsync()
    expect(checkCalls[0]).toEqual({ commitmentId: 'cmt_1' })

    miniHost.unmount()
    store.dispose()
  })

  it('navigates on commitment_receipt pill click with 0 network POSTs and auto-expands target row in CompanionPanel', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { ACTIONABLE_CARD_KINDS, createCompanionTurnTail } = await import(
      '../src/client/companion-cards.js'
    )
    const { createCompanionPanel } = await import('../src/client/companion-panel.js')

    expect(ACTIONABLE_CARD_KINDS.has('commitment_receipt')).toBe(true)

    const postRequests: string[] = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if ((init.method ?? 'GET').toUpperCase() === 'POST') {
        postRequests.push(url)
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(createSampleActivityView()), { status: 200 })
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
    await store.refreshCompanionActivityView()

    store.setPanelOpen(false)
    store.setActivePanelTab('memory')
    store.setCompanionCards([
      {
        id: 'card_rcpt_1',
        kind: 'commitment_receipt',
        sessionId: 'cmp_1',
        turn: 3,
        commitmentId: 'cmt_1',
        title: '已开始跟进：CMCC 爬虫',
        summary: '每小时查看',
        status: 'open',
      },
      {
        id: 'card_l2_1',
        kind: 'l2_confirm',
        sessionId: 'cmp_1',
        turn: 3,
        title: '修改代码',
        summary: '需要确认',
        permissionLevel: 'L2',
        targetWorkspace: '/workspace/cmcc-crawler',
        status: 'open',
      },
      {
        id: 'card_fw_1',
        kind: 'followup',
        sessionId: 'cmp_1',
        turn: 3,
        title: '后续确认',
        summary: '要继续吗？',
        status: 'open',
      },
    ])

    const TurnTail = createCompanionTurnTail(store)
    const tree = TurnTail({ sessionId: 'cmp_1', turn: 3 })
    expect(tree).not.toBeNull()

    const pill = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.className === 'dfy-companion-receipt-pill',
      tree,
    )[0]!
    expect(pill).toBeDefined()
    expect(pill.props['data-card-kind']).toBe('commitment_receipt')
    expect(miniHost.textOf(pill)).toContain('已开始跟进：CMCC 爬虫')

    // l2_confirm retains workspace & level tags; followup gets --light modifier
    const l2Card = miniHost.findAll((n) => n.props?.['data-card-id'] === 'card_l2_1', tree)[0]!
    expect(miniHost.textOf(l2Card)).toContain('L2')
    expect(miniHost.textOf(l2Card)).toContain('cmcc-crawler')
    const fwCard = miniHost.findAll((n) => n.props?.['data-card-id'] === 'card_fw_1', tree)[0]!
    expect(String(fwCard.props.className)).toContain('dfy-companion-turn-card--light')

    // Click pill -> pure frontend navigation, zero POST requests!
    pill.props.onClick()
    expect(store.getSnapshot().panelOpen).toBe(true)
    expect(store.getSnapshot().activePanelTab).toBe('activity')
    expect(store.getSnapshot().focusedCommitmentId).toBe('cmt_1')
    expect(postRequests).toHaveLength(0)

    // Mounting CompanionPanel auto-expands focusedCommitmentId in default Activity tab
    const Panel = createCompanionPanel(store, {
      isSessionBusy: () => false,
      isNarrow: false,
      onClose: () => {},
    })
    miniHost.mount(Panel, {})
    const focusedRow = miniHost.findAll((n) => n.props?.['data-followup-id'] === 'cmt_1')[0]!
    expect(focusedRow.props['data-expanded']).toBe('true')

    miniHost.unmount()
    store.dispose()
  })

  it('Polish R1 #1 (TurnTail): renders commitment_receipt pill ONLY on latest mounted turn when Harness omits props.turn', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionTurnTail } = await import('../src/client/companion-cards.js')

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(createCompanionStateResponse({ activeSegmentId: 'cmp_1' })),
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
    store.setCompanionCards([
      {
        id: 'card_rcpt_old',
        kind: 'commitment_receipt',
        sessionId: 'cmp_1',
        turn: 1,
        commitmentId: 'cmt_old',
        title: '旧回合跟进',
        summary: '每小时',
        status: 'open',
      },
      {
        id: 'card_rcpt_latest',
        kind: 'commitment_receipt',
        sessionId: 'cmp_1',
        turn: 5,
        commitmentId: 'cmt_latest',
        title: '最新回合跟进',
        summary: '每 30 分钟',
        status: 'open',
      },
    ])

    const TurnTail = createCompanionTurnTail(store)
    const MultiTurn = () =>
      miniHost.react.createElement(
        'div',
        null,
        miniHost.react.createElement(TurnTail, { key: 't1', sessionId: 'cmp_1' }),
        miniHost.react.createElement(TurnTail, { key: 't2', sessionId: 'cmp_1' }),
        miniHost.react.createElement(TurnTail, { key: 't3', sessionId: 'cmp_1' }),
      )

    miniHost.mount(MultiTurn, {})
    const pills = miniHost.findAll((n) => n.props?.['data-card-kind'] === 'commitment_receipt')
    expect(pills).toHaveLength(1)
    expect(pills[0]!.props['data-card-id']).toBe('card_rcpt_latest')

    miniHost.unmount()
    store.dispose()
  })

  it('maintains 4-way locale parity for companion.activity.* keys without jargon', async () => {
    const { FALLBACK_EN, FALLBACK_ZH } = await import('../src/client/api.js')
    const enJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/en.json'), 'utf8'),
    )
    const zhJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/zh.json'), 'utf8'),
    )

    function flatten(obj: Record<string, unknown>, prefix: string, out: Record<string, string>) {
      for (const [k, v] of Object.entries(obj)) {
        const key = `${prefix}.${k}`
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') flatten(v as Record<string, unknown>, key, out)
      }
      return out
    }

    const enAct = flatten(enJson.companion.activity ?? {}, 'companion.activity', {})
    const zhAct = flatten(zhJson.companion.activity ?? {}, 'companion.activity', {})
    const fbEnAct = Object.fromEntries(
      Object.entries(FALLBACK_EN).filter(([k]) => k.startsWith('companion.activity.')),
    )
    const fbZhAct = Object.fromEntries(
      Object.entries(FALLBACK_ZH).filter(([k]) => k.startsWith('companion.activity.')),
    )

    expect(Object.keys(enAct).length).toBeGreaterThan(20)
    expect(Object.keys(enAct).sort()).toEqual(Object.keys(zhAct).sort())
    expect(Object.keys(enAct).sort()).toEqual(Object.keys(fbEnAct).sort())
    expect(Object.keys(zhAct).sort()).toEqual(Object.keys(fbZhAct).sort())

    for (const [key, val] of Object.entries(enAct)) {
      expect(fbEnAct[key]).toBe(val)
      for (const term of STRICT_FORBIDDEN_JARGON) {
        expect(val, `${key} contains forbidden jargon`).not.toContain(term)
      }
    }
    for (const [key, val] of Object.entries(zhAct)) {
      expect(fbZhAct[key]).toBe(val)
      for (const term of STRICT_FORBIDDEN_JARGON) {
        expect(val, `${key} contains forbidden jargon`).not.toContain(term)
      }
    }
  })

  it('Fix R1 #1: disables and blocks Undo on passive lease and preserves newer undo toast when ending B during A undo', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')

    const twoItemsView = createSampleActivityView({
      followUps: [
        {
          id: 'cmt_a',
          kind: 'commitment' as const,
          title: '跟进事项 A',
          status: 'active' as const,
          checkIntervalMinutes: 60,
          scopeLabel: 'repo-a',
          conditionSummary: '有更新时提醒',
          nextCheckInQuietHours: false,
        },
        {
          id: 'cmt_b',
          kind: 'commitment' as const,
          title: '跟进事项 B',
          status: 'active' as const,
          checkIntervalMinutes: 60,
          scopeLabel: 'repo-b',
          conditionSummary: '有更新时提醒',
          nextCheckInQuietHours: false,
        },
      ],
    })

    const patchCalls: Array<{ url: string; body: any }> = []
    let resolveUndoA!: (res: Response) => void

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/commitments/') && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}'))
        patchCalls.push({ url, body })
        if (url.endsWith('/cmt_a') && body.state === 'active') {
          return await new Promise<Response>((resolve) => {
            resolveUndoA = resolve
          })
        }
        return new Response(
          JSON.stringify({ ok: true, commitment: { id: url.split('/').pop(), state: body.state } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(twoItemsView), { status: 200 })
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
    await store.refreshCompanionActivityView()

    const ActivityTab = createCompanionActivityTab(store)
    miniHost.mount(ActivityTab, {})

    // Expand both rows
    const rowHeads = miniHost.findAll((n) => n.props?.className === 'dfy-activity-row-head')
    rowHeads[0]!.props.onClick()
    rowHeads[1]!.props.onClick()

    // End A -> undo toast for A appears
    await miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_a')[0]!.props.onClick()
    await flushAsync()
    let toast = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast')[0]
    expect(toast).toBeDefined()
    expect(miniHost.textOf(toast)).toContain('跟进事项 A')

    // Flip lease to passive -> Undo button is disabled AND direct onClick invocation sends NO PATCH
    store.applyBootstrap(createBootstrap({ lease: { isOwner: false, instanceId: 'inst_other' } }))
    const passiveUndoBtn = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-activity-undo-btn',
    )[0]!
    expect(passiveUndoBtn.props.disabled).toBe(true)
    const beforePassiveCount = patchCalls.length
    await passiveUndoBtn.props.onClick()
    await flushAsync()
    expect(patchCalls).toHaveLength(beforePassiveCount)

    // Restore ownership -> start slow undo for A, then end B while A's undo is still in flight
    store.applyBootstrap(createBootstrap({ lease: { isOwner: true, instanceId: 'inst_1' } }))
    const undoAPromise = miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-btn')[0]!
      .props.onClick()
    await flushAsync()
    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1]!.url).toContain('/cmt_a')
    expect(patchCalls[1]!.body).toEqual({ state: 'active', cascadeLinkedMatter: true })

    await miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-followup-end-cmt_b')[0]!.props.onClick()
    await flushAsync()
    toast = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast')[0]
    expect(toast).toBeDefined()
    expect(miniHost.textOf(toast)).toContain('跟进事项 B')

    // Now A's undo resolves -> B's newer undo toast MUST remain intact
    resolveUndoA(
      new Response(JSON.stringify({ ok: true, commitment: { id: 'cmt_a', state: 'active' } }), {
        status: 200,
      }),
    )
    await undoAPromise
    await flushAsync()

    toast = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-activity-undo-toast')[0]
    expect(toast).toBeDefined()
    expect(miniHost.textOf(toast)).toContain('跟进事项 B')

    miniHost.unmount()
    store.dispose()
  })

  it('Fix R1 #2: tracks rowBusy and policySaving per row so concurrent mutations on B never unlock A', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')

    const twoItemsView = createSampleActivityView({
      followUps: [
        {
          id: 'cmt_a',
          kind: 'commitment' as const,
          title: '跟进事项 A',
          status: 'active' as const,
          checkIntervalMinutes: 60,
          scopeLabel: 'repo-a',
          conditionSummary: '有更新时提醒',
          nextCheckInQuietHours: false,
          reminderPolicy: {
            checkIntervalMinutes: 60,
            contactLevelOverride: 'inherit' as const,
            bypassQuietHours: false,
          },
        },
        {
          id: 'cmt_b',
          kind: 'commitment' as const,
          title: '跟进事项 B',
          status: 'active' as const,
          checkIntervalMinutes: 60,
          scopeLabel: 'repo-b',
          conditionSummary: '有更新时提醒',
          nextCheckInQuietHours: false,
          reminderPolicy: {
            checkIntervalMinutes: 60,
            contactLevelOverride: 'inherit' as const,
            bypassQuietHours: false,
          },
        },
      ],
    })

    const resolvers = new Map<string, (res: Response) => void>()
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/commitments/') && init.method === 'PATCH') {
        const id = url.split('/').pop()!
        const body = JSON.parse(String(init.body ?? '{}'))
        const key = body.reminderPolicy ? `policy:${id}` : `pause:${id}`
        return await new Promise<Response>((resolve) => {
          resolvers.set(key, resolve)
        })
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(JSON.stringify(twoItemsView), { status: 200 })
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
    await store.refreshCompanionActivityView()

    const ActivityTab = createCompanionActivityTab(store)
    miniHost.mount(ActivityTab, {})

    // Expand both rows and open both policy editors
    const rowHeads = miniHost.findAll((n) => n.props?.className === 'dfy-activity-row-head')
    rowHeads[0]!.props.onClick()
    rowHeads[1]!.props.onClick()
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-policy-toggle-cmt_a')[0]!.props.onClick()
    miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-policy-toggle-cmt_b')[0]!.props.onClick()

    const pauseBtn = (id: string) =>
      miniHost.findAll((n) => n.props?.['data-testid'] === `dfy-followup-toggle-pause-${id}`)[0]!
    const policySaveBtn = (id: string) =>
      miniHost.findAll((n) => n.props?.['data-testid'] === `dfy-policy-save-${id}`)[0]!

    // Start slow pause on A and B concurrently; resolve B first -> A MUST remain disabled
    const pauseAPromise = pauseBtn('cmt_a').props.onClick()
    const pauseBPromise = pauseBtn('cmt_b').props.onClick()
    expect(pauseBtn('cmt_a').props.disabled).toBe(true)
    expect(pauseBtn('cmt_b').props.disabled).toBe(true)

    resolvers.get('pause:cmt_b')!(
      new Response(JSON.stringify({ ok: true, commitment: { id: 'cmt_b', state: 'paused' } }), {
        status: 200,
      }),
    )
    await pauseBPromise
    await flushAsync()

    expect(pauseBtn('cmt_b').props.disabled).toBe(false)
    expect(pauseBtn('cmt_a').props.disabled).toBe(true)

    resolvers.get('pause:cmt_a')!(
      new Response(JSON.stringify({ ok: true, commitment: { id: 'cmt_a', state: 'paused' } }), {
        status: 200,
      }),
    )
    await pauseAPromise
    await flushAsync()
    expect(pauseBtn('cmt_a').props.disabled).toBe(false)

    // Start slow policy save on A and B concurrently; resolve B first -> A MUST remain disabled
    const saveAPromise = policySaveBtn('cmt_a').props.onClick()
    const saveBPromise = policySaveBtn('cmt_b').props.onClick()
    expect(policySaveBtn('cmt_a').props.disabled).toBe(true)
    expect(policySaveBtn('cmt_b').props.disabled).toBe(true)

    resolvers.get('policy:cmt_b')!(
      new Response(JSON.stringify({ ok: true, commitment: { id: 'cmt_b', state: 'active' } }), {
        status: 200,
      }),
    )
    await saveBPromise
    await flushAsync()

    expect(policySaveBtn('cmt_b').props.disabled).toBe(false)
    expect(policySaveBtn('cmt_a').props.disabled).toBe(true)

    resolvers.get('policy:cmt_a')!(
      new Response(JSON.stringify({ ok: true, commitment: { id: 'cmt_a', state: 'active' } }), {
        status: 200,
      }),
    )
    await saveAPromise
    await flushAsync()
    expect(policySaveBtn('cmt_a').props.disabled).toBe(false)

    miniHost.unmount()
    store.dispose()
  })
})

describe('M3.5 Task 12: Memory tab, Custom tab & retirement of legacy companion-drawers', () => {
  const STRICT_FORBIDDEN_JARGON = [
    '0 Token',
    '本地预筛',
    'Stage',
    'Tier',
    'SHA-256',
    'Jaccard',
    '五层记忆',
    '分段',
    'Watcher',
    'AgentKB',
  ]

  function textExcludingDetails(node: any): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textExcludingDetails).join('')
    if (node && typeof node === 'object') {
      if (node.type === 'details') return ''
      return textExcludingDetails(node.props?.children)
    }
    return ''
  }

  function createSampleMemories() {
    return [
      {
        id: 'mem_id_1',
        layer: 'user' as const,
        category: 'identity',
        canonicalKey: 'user:name',
        status: 'active' as const,
        provenance: [
          {
            sourceKind: 'user_edit' as const,
            sourceRef: 'C:\\Users\\alice\\transcript.jsonl',
            observedAt: '2026-12-25T05:00:00.000Z',
            confidence: 1,
            userConfirmed: true,
          },
        ],
        createdAt: '2026-12-24T01:00:00.000Z',
        updatedAt: '2026-12-25T05:00:00.000Z',
        title: '称呼为小蓝',
        summary: '希望日常交流叫你小蓝',
        content: '用户确认：希望日常交流叫你小蓝 token=sk-secret123456',
        distillTier: 'turn_inline' as const,
        userLocked: true,
        sourceExcerpt: '用户确认：希望日常交流叫你小蓝 token=sk-secret123456',
      },
      {
        id: 'mem_pref_1',
        layer: 'user' as const,
        category: 'preference',
        canonicalKey: 'user:style',
        status: 'active' as const,
        provenance: [
          {
            sourceKind: 'agy_session' as const,
            sourceRef: '/Users/alice/.agy/transcript.jsonl',
            observedAt: '2026-12-25T06:00:00.000Z',
            confidence: 0.9,
            userConfirmed: false,
          },
        ],
        createdAt: '2026-12-24T02:00:00.000Z',
        updatedAt: '2026-12-25T06:00:00.000Z',
        title: '喜欢简洁结论',
        summary: '先说结论再展开细节',
        content: '完整原文：先说结论再展开细节',
        distillTier: 'rule_v1' as const,
        userLocked: false,
        sourceExcerpt: '完整原文：先说结论再展开细节',
      },
      {
        id: 'mem_proj_1',
        layer: 'project' as const,
        canonicalKey: 'project:bluewake',
        status: 'active' as const,
        provenance: [
          {
            sourceKind: 'codex_session' as const,
            sourceRef: 'codex:rollout-01.jsonl',
            observedAt: '2026-12-25T04:00:00.000Z',
            confidence: 0.85,
            userConfirmed: false,
          },
        ],
        createdAt: '2026-12-23T01:00:00.000Z',
        updatedAt: '2026-12-25T04:00:00.000Z',
        title: 'Bluewake 项目',
        summary: '正在重构右侧伴侣面板',
        content: '正在重构右侧伴侣面板',
        distillTier: 'model_v1' as const,
        userLocked: false,
      },
      {
        id: 'mem_ep_1',
        layer: 'episodic' as const,
        canonicalKey: 'episodic:2026-12-25',
        status: 'active' as const,
        provenance: [
          {
            sourceKind: 'companion_chat' as const,
            sourceRef: 'cmp_1#turn4',
            observedAt: '2026-12-25T07:00:00.000Z',
            confidence: 0.8,
            userConfirmed: false,
          },
        ],
        createdAt: '2026-12-25T07:00:00.000Z',
        updatedAt: '2026-12-25T07:00:00.000Z',
        title: '刚完成动态页',
        summary: '动态页测试已全部通过',
        content: '动态页测试已全部通过',
        distillTier: 'turn_inline' as const,
        userLocked: false,
      },
      {
        id: 'mem_matter_hidden',
        layer: 'matter' as const,
        canonicalKey: 'matter:hidden',
        status: 'active' as const,
        provenance: [],
        createdAt: '2026-12-25T07:00:00.000Z',
        updatedAt: '2026-12-25T07:00:00.000Z',
        title: '不应出现在记忆页的事项',
        summary: 'matter 层记录',
        content: 'matter 层记录',
      },
      {
        id: 'mem_commitment_hidden',
        layer: 'commitment' as const,
        canonicalKey: 'commitment:hidden',
        status: 'active' as const,
        provenance: [],
        createdAt: '2026-12-25T07:00:00.000Z',
        updatedAt: '2026-12-25T07:00:00.000Z',
        title: '不应出现在记忆页的承诺',
        summary: 'commitment 层记录',
        content: 'commitment 层记录',
      },
      {
        id: 'mem_archived_hidden',
        layer: 'project' as const,
        canonicalKey: 'project:old',
        status: 'archived' as const,
        provenance: [],
        createdAt: '2026-12-20T07:00:00.000Z',
        updatedAt: '2026-12-20T07:00:00.000Z',
        title: '已归档旧项目',
        summary: '不应展示',
        content: '不应展示',
      },
    ]
  }

  it('Memory tab groups active memories into 4 natural sections, hides matter/commitment & jargon, reveals redacted source details inside <details>, supports inline edit/forget, and runs 2-step preview -> apply -> undo with conflict toast', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')

    let memoriesDb = createSampleMemories()
    const calls: Array<{ method: string; url: string; body?: any }> = []

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, url, body })

      if (url.includes('/__dafeiyu/companion/memories/distill/batch_42/undo') && method === 'POST') {
        return new Response(
          JSON.stringify({
            undone: true,
            restoredCount: 1,
            skippedConflicts: [
              {
                memoryId: 'mem_id_1',
                title: '称呼为小蓝',
                reason: 'user_locked',
              },
              {
                memoryId: 'mem_pref_1',
                title: '喜欢简洁结论',
                reason: 'user_edited',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/memories/distill') && method === 'POST') {
        if (body.mode === 'preview') {
          return new Response(
            JSON.stringify({
              mode: 'preview',
              ruleCleanableCount: 2,
              modelCandidateCount: 1,
              skippedHashCount: 3,
              skippedLockedCount: 1,
              skippedTombstoneCount: 1,
              estimatedMaxTokens: 2400,
              actualTokensUsed: 0,
              diffs: [
                {
                  memoryId: 'mem_pref_1',
                  beforeTitle: '喜欢简洁结论',
                  beforeSummary: '先说结论再展开细节',
                  afterTitle: '偏好简洁结论',
                  afterSummary: '先给结论，再按需展开细节',
                  action: 'clean',
                },
              ],
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            mode: 'apply',
            batchId: 'batch_42',
            ruleCleanableCount: 2,
            modelCandidateCount: 0,
            skippedHashCount: 3,
            skippedLockedCount: 1,
            skippedTombstoneCount: 1,
            estimatedMaxTokens: 0,
            actualTokensUsed: 0,
            diffs: [
              {
                memoryId: 'mem_pref_1',
                beforeTitle: '喜欢简洁结论',
                beforeSummary: '先说结论再展开细节',
                afterTitle: '偏好简洁结论',
                afterSummary: '先给结论，再按需展开细节',
                action: 'clean',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.match(/\/__dafeiyu\/companion\/memories\/[^/?]+$/) && method === 'PATCH') {
        const id = url.split('/').pop()!
        memoriesDb = memoriesDb.map((m) => (m.id === id ? { ...m, ...body } : m))
        return new Response(
          JSON.stringify({ ok: true, current: memoriesDb.find((m) => m.id === id) }),
          { status: 200 },
        )
      }
      if (url.match(/\/__dafeiyu\/companion\/memories\/[^/?]+$/) && method === 'DELETE') {
        const id = url.split('/').pop()!
        memoriesDb = memoriesDb.filter((m) => m.id !== id)
        return new Response(JSON.stringify({ ok: true, forgotten: true }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/memories') && method === 'GET') {
        return new Response(
          JSON.stringify({
            memories: memoriesDb,
            legacyRemediationSummary: {
              ran: true,
              cleanedCount: 2,
              archivedCount: 1,
              skippedLockedCount: 1,
              skippedTombstoneCount: 0,
            },
          }),
          { status: 200 },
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

    const MemoryTab = createCompanionMemoryTab(store)
    miniHost.mount(MemoryTab, {})
    await flushAsync()

    // 4 natural sections, excludes matter/commitment/archived, zero default jargon
    const visibleText = textExcludingDetails(miniHost.getTree())
    expect(visibleText).toContain('关于你')
    expect(visibleText).toContain('你的偏好')
    expect(visibleText).toContain('你的项目')
    expect(visibleText).toContain('最近的经历')
    expect(visibleText).toContain('称呼为小蓝')
    expect(visibleText).toContain('喜欢简洁结论')
    expect(visibleText).toContain('Bluewake 项目')
    expect(visibleText).toContain('刚完成动态页')
    expect(visibleText).not.toContain('不应出现在记忆页的事项')
    expect(visibleText).not.toContain('不应出现在记忆页的承诺')
    expect(visibleText).not.toContain('已归档旧项目')
    expect(visibleText).not.toContain('transcript.jsonl')
    expect(visibleText).not.toContain('rule_v1')
    expect(visibleText).not.toContain('Token')
    for (const term of STRICT_FORBIDDEN_JARGON) {
      expect(visibleText, `Forbidden jargon "${term}" leaked in Memory tab`).not.toContain(term)
    }

    // One-time dismissible remediation notice banner
    const remBanner = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-memory-remediation-banner',
    )[0]
    expect(remBanner).toBeDefined()
    expect(miniHost.textOf(remBanner)).toContain('2')
    expect(miniHost.textOf(remBanner)).toContain('1')
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-remediation-dismiss')[0]!
      .props.onClick()
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-remediation-banner'),
    ).toHaveLength(0)

    // 查看来源 shows friendly label + method, hides raw sourceRef & distillTier inside <details>
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-source-mem_pref_1')[0]!
      .props.onClick()
    const sourcePanel = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-memory-source-panel-mem_pref_1',
    )[0]!
    const sourceOutside = textExcludingDetails(sourcePanel)
    expect(sourceOutside).toContain('来自 Antigravity 会话')
    expect(sourceOutside).toContain('自动整理')
    expect(sourceOutside).not.toContain('transcript.jsonl')
    expect(sourceOutside).not.toContain('rule_v1')

    const sourceDetails = miniHost.findAll((n) => n.type === 'details', sourcePanel)[0]!
    expect(sourceDetails.props.open).toBeFalsy()
    expect(miniHost.textOf(sourceDetails)).toContain('rule_v1')
    expect(miniHost.textOf(sourceDetails)).toContain('transcript.jsonl')
    expect(miniHost.textOf(sourceDetails)).not.toContain('/Users/alice')

    // Secret redaction check on mem_id_1
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-source-mem_id_1')[0]!
      .props.onClick()
    const idSourcePanel = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-memory-source-panel-mem_id_1',
    )[0]!
    expect(textExcludingDetails(idSourcePanel)).toContain('本人确认')
    expect(miniHost.textOf(idSourcePanel)).not.toContain('sk-secret123456')
    expect(miniHost.textOf(idSourcePanel)).not.toContain('C:\\Users\\alice')

    // Inline 纠正 saves via PATCH /__dafeiyu/companion/memories/:id
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-edit-mem_pref_1')[0]!
      .props.onClick()
    const summaryInput = miniHost.findAll((n) => n.type === 'textarea')[0]!
    summaryInput.props.onChange({ target: { value: '先给三点结论' } })
    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-save-mem_pref_1')[0]!
      .props.onClick()
    await flushAsync()
    expect(
      calls.some(
        (c) =>
          c.method === 'PATCH' &&
          c.url.endsWith('/__dafeiyu/companion/memories/mem_pref_1') &&
          c.body?.summary === '先给三点结论',
      ),
    ).toBe(true)

    // 忘记 deletes via DELETE /__dafeiyu/companion/memories/:id
    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-forget-mem_ep_1')[0]!
      .props.onClick()
    await flushAsync()
    expect(
      calls.some(
        (c) => c.method === 'DELETE' && c.url.endsWith('/__dafeiyu/companion/memories/mem_ep_1'),
      ),
    ).toBe(true)
    expect(textExcludingDetails(miniHost.getTree())).not.toContain('刚完成动态页')

    // 2-step 整理历史记忆 modal: preview -> apply -> undo (with skippedConflicts toast!)
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
      .props.onClick()
    await flushAsync()

    const dialog = miniHost.findAll((n) => n.props?.role === 'dialog')[0]!
    expect(dialog).toBeDefined()
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/__dafeiyu/companion/memories/distill') &&
          c.body?.mode === 'preview' &&
          c.body?.scope === 'dirty_only' &&
          c.body?.useModel === false,
      ),
    ).toBe(true)
    const previewOutside = textExcludingDetails(dialog)
    expect(previewOutside).toContain('可免费清理 2 条')
    expect(previewOutside).not.toContain('0 Token')
    expect(previewOutside).not.toContain('2400')
    expect(previewOutside).toContain('先给结论，再按需展开细节')
    const previewDetails = miniHost.findAll((n) => n.type === 'details', dialog)[0]!
    expect(miniHost.textOf(previewDetails)).toContain('2400')

    // Step 2: apply
    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn')[0]!
      .props.onClick()
    await flushAsync()
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/__dafeiyu/companion/memories/distill') &&
          c.body?.mode === 'apply',
      ),
    ).toBe(true)

    // Undo surfaces skippedConflicts clearly in toast
    const undoBtn = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')[0]!
    expect(undoBtn).toBeDefined()
    await undoBtn.props.onClick()
    await flushAsync()
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/__dafeiyu/companion/memories/distill/batch_42/undo'),
      ),
    ).toBe(true)

    const toast = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-toast')[0]!
    expect(toast).toBeDefined()
    const toastText = miniHost.textOf(toast)
    expect(toastText).toContain('1')
    expect(toastText).toContain('2')
    expect(toastText).toContain('称呼为小蓝')
    expect(toastText).toContain('喜欢简洁结论')

    miniHost.unmount()
    store.dispose()
  })

  it('Custom tab instant-saves preferences with debounce + rollback on failure, keeps Tier 3 default OFF, and tucks technical usage inside collapsed 高级设置', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionCustomTab } = await import('../src/client/companion-custom-tab.js')

    let failNextPrefPatch = false
    let serverState = createCompanionStateResponse({
      userDisplayName: '小蓝',
      replyStyle: { preset: 'warm_concise', customNote: '' },
      checkIntervalMinutes: 60,
      proactiveContactLevel: 'balanced',
      dailyProactiveMessageCap: 5,
      quietHoursEnabled: false,
      quietHours: { start: '23:00', end: '08:00' },
      memoryDistill: { enabled: false, dailyTokenCap: 100_000 },
      budgetStatus: { proactiveUsed: 1200, proactiveCap: 300_000, distillUsed: 500, distillCap: 100_000 },
      catchupStatus: {
        reason: 'sleep_wake',
        completed: false,
        pendingCount: 2,
        failedCount: 1,
        updatedAt: '2026-12-25T04:00:00Z',
      },
    })
    const patches: any[] = []

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      if (url.endsWith('/__dafeiyu/companion/preferences') && method === 'PATCH') {
        patches.push(body)
        if (failNextPrefPatch) {
          failNextPrefPatch = false
          return new Response(
            JSON.stringify({ error: 'server_error', code: 'server_error', message: 'Save failed' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          )
        }
        serverState = {
          ...serverState,
          ...body,
          ...(body.replyStyle ? { replyStyle: { ...serverState.replyStyle, ...body.replyStyle } } : {}),
          ...(body.quietHours ? { quietHours: { ...serverState.quietHours, ...body.quietHours } } : {}),
          ...(body.memoryDistill
            ? { memoryDistill: { ...serverState.memoryDistill, ...body.memoryDistill } }
            : {}),
          ...(body.uiPrefs ? { uiPrefs: { ...serverState.uiPrefs, ...body.uiPrefs } } : {}),
          ...(body.sourceConsent
            ? { sourceConsent: { ...serverState.sourceConsent, ...body.sourceConsent } }
            : {}),
        }
        return new Response(JSON.stringify({ ok: true, state: serverState }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/kb/status')) {
        return new Response(
          JSON.stringify({
            status: {
              enabled: false,
              available: false,
              mode: 'standalone',
              writeAuthorized: false,
              awikiAvailable: false,
            },
            records: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(serverState), { status: 200 })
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

    const CustomTab = createCompanionCustomTab(store)
    miniHost.mount(CustomTab, {})
    await flushAsync()

    // Zero redundant jargon or technical usage outside collapsed 高级设置
    const outsideText = textExcludingDetails(miniHost.getTree())
    expect(outsideText).toContain('如何称呼你')
    expect(outsideText).toContain('性格与回复风格')
    expect(outsideText).toContain('后台检查频率')
    expect(outsideText).toContain('主动联系程度')
    expect(outsideText).toContain('每日主动消息上限')
    expect(outsideText).toContain('免打扰时段')
    expect(outsideText).toContain('数据来源授权')
    expect(outsideText).toContain('外部知识库')
    expect(outsideText).toContain('智能记忆提炼')
    expect(outsideText).not.toContain('1200')
    expect(outsideText).not.toContain('300000')
    expect(outsideText).not.toContain('Token')
    for (const term of STRICT_FORBIDDEN_JARGON) {
      expect(outsideText, `Forbidden jargon "${term}" leaked in Custom tab`).not.toContain(term)
    }
    // Zero redundant save buttons for preferences
    const allButtons = miniHost.findAll((n) => n.type === 'button')
    expect(allButtons.some((b) => miniHost.textOf(b).trim() === '保存')).toBe(false)

    // Collapsed 高级设置 holds technical details toggle + budget breakdown + legacy workspace + M2 switch
    const advDetails = miniHost.findAll(
      (n) => n.type === 'details' && n.props?.['data-testid'] === 'dfy-custom-advanced',
    )[0]!
    expect(advDetails.props.open).toBeFalsy()
    const advText = miniHost.textOf(advDetails)
    expect(advText).toContain('高级设置')
    expect(advText).toContain('1200')
    expect(advText).toContain('300000')
    expect(advText).toContain('显示执行过程与用量')
    expect(advText).toContain('切换兼容视图 (M2)')

    // Tier 3 toggle defaults OFF
    const distillToggle = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-custom-distill-toggle',
    )[0]!
    expect(distillToggle.props.checked).toBe(false)

    // Instant PATCH on preset, interval, contact level, daily cap, quiet hours, Tier-3 toggle
    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-style-direct_calm')[0]!
      .props.onClick()
    await flushAsync()
    expect(patches.at(-1)).toEqual({ replyStyle: { preset: 'direct_calm' } })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-interval-30')[0]!
      .props.onClick()
    await flushAsync()
    expect(patches.at(-1)).toEqual({ checkIntervalMinutes: 30 })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-contact-quiet')[0]!
      .props.onClick()
    await flushAsync()
    expect(patches.at(-1)).toEqual({ proactiveContactLevel: 'quiet' })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-cap-inc')[0]!
      .props.onClick()
    await flushAsync()
    expect(patches.at(-1)).toEqual({ dailyProactiveMessageCap: 6 })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-quiet-toggle')[0]!
      .props.onChange({ target: { checked: true } })
    await flushAsync()
    expect(patches.at(-1)).toEqual({ quietHoursEnabled: true })

    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-distill-toggle')[0]!
      .props.onChange({ target: { checked: true } })
    await flushAsync()
    expect(patches.at(-1)).toEqual({ memoryDistill: { enabled: true } })

    // Debounced text input (500ms) + onBlur immediate save
    const nameInput = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-custom-display-name',
    )[0]!
    nameInput.props.onChange({ target: { value: '大肥鱼朋友' } })
    const countBeforeDebounce = patches.length
    await vi.advanceTimersByTimeAsync(400)
    expect(patches).toHaveLength(countBeforeDebounce)
    await vi.advanceTimersByTimeAsync(150)
    await flushAsync()
    expect(patches.at(-1)).toEqual({ userDisplayName: '大肥鱼朋友' })

    const noteInput = miniHost.findAll(
      (n) => n.props?.['data-testid'] === 'dfy-custom-style-note',
    )[0]!
    noteInput.props.onChange({ target: { value: '多用短句' } })
    await noteInput.props.onBlur()
    await flushAsync()
    expect(patches.at(-1)).toEqual({ replyStyle: { customNote: '多用短句' } })

    // Optimistic rollback + error toast when PATCH fails
    failNextPrefPatch = true
    await miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-contact-active')[0]!
      .props.onClick()
    await flushAsync()
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-contact-quiet')[0]!.props[
        'aria-checked'
      ],
    ).toBe(true)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-toast')[0],
    ).toBeDefined()

    // Passive lease disables controls
    store.applyBootstrap(createBootstrap({ lease: { isOwner: false, instanceId: 'inst_other' } }))
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-display-name')[0]!.props
        .disabled,
    ).toBe(true)
    expect(
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-distill-toggle')[0]!.props
        .disabled,
    ).toBe(true)

    miniHost.unmount()
    store.dispose()
  })

  it('retires src/client/companion-drawers.ts completely, wires default Memory & Custom tabs into CompanionPanel, and keeps 4-way locale parity', async () => {
    const { FALLBACK_EN, FALLBACK_ZH, DafeiyuApiClient, createDafeiyuClientStore } = await import(
      '../src/client/api.js'
    )
    const { createCompanionPanel } = await import('../src/client/companion-panel.js')

    await expect(
      fs.access(path.resolve(process.cwd(), 'src/client/companion-drawers.ts')),
    ).rejects.toThrow()

    const srcDir = path.resolve(process.cwd(), 'src')
    const testsDir = path.resolve(process.cwd(), 'tests')
    for (const dir of [srcDir, testsDir]) {
      const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(ts|tsx|js|mjs)$/.test(entry.name)) continue
        const fullPath = path.join(entry.parentPath, entry.name)
        const content = await fs.readFile(fullPath, 'utf8')
        if (fullPath.endsWith('m3-companion-panel.test.ts')) continue
        expect(content, `${fullPath} still references companion-drawers`).not.toContain(
          'companion-drawers',
        )
      }
    }

    // CompanionPanel renders Memory & Custom tabs directly without transitional placeholders
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/__dafeiyu/companion/memories')) {
        return new Response(JSON.stringify({ memories: [] }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/kb/status')) {
        return new Response(
          JSON.stringify({
            status: {
              enabled: false,
              available: false,
              mode: 'standalone',
              writeAuthorized: false,
              awikiAvailable: false,
            },
            records: [],
          }),
          { status: 200 },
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
    const Panel = createCompanionPanel(store, {
      isSessionBusy: () => false,
      isNarrow: false,
      onClose: () => {},
    })
    store.setActivePanelTab('memory')
    miniHost.mount(Panel, {})
    await flushAsync()
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-open-drawer-memory')).toHaveLength(0)
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-tab')).toHaveLength(1)

    store.setActivePanelTab('custom')
    await flushAsync()
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-open-drawer-settings')).toHaveLength(0)
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-tab')).toHaveLength(1)
    miniHost.unmount()
    store.dispose()

    // 4-way locale parity for companion.memory.* and companion.custom.*
    const enJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/en.json'), 'utf8'),
    )
    const zhJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/zh.json'), 'utf8'),
    )

    function flatten(obj: Record<string, unknown>, prefix: string, out: Record<string, string>) {
      for (const [k, v] of Object.entries(obj)) {
        const key = `${prefix}.${k}`
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') flatten(v as Record<string, unknown>, key, out)
      }
      return out
    }

    for (const ns of ['memory', 'custom'] as const) {
      const enNs = flatten(enJson.companion?.[ns] ?? {}, `companion.${ns}`, {})
      const zhNs = flatten(zhJson.companion?.[ns] ?? {}, `companion.${ns}`, {})
      const fbEnNs = Object.fromEntries(
        Object.entries(FALLBACK_EN).filter(([k]) => k.startsWith(`companion.${ns}.`)),
      )
      const fbZhNs = Object.fromEntries(
        Object.entries(FALLBACK_ZH).filter(([k]) => k.startsWith(`companion.${ns}.`)),
      )
      expect(Object.keys(enNs).length).toBeGreaterThan(15)
      expect(Object.keys(enNs).sort()).toEqual(Object.keys(zhNs).sort())
      expect(Object.keys(enNs).sort()).toEqual(Object.keys(fbEnNs).sort())
      expect(Object.keys(zhNs).sort()).toEqual(Object.keys(fbZhNs).sort())
      for (const [key, val] of Object.entries(enNs)) {
        expect(fbEnNs[key]).toBe(val)
        for (const term of STRICT_FORBIDDEN_JARGON) {
          expect(val, `${key} contains forbidden jargon`).not.toContain(term)
        }
      }
      for (const [key, val] of Object.entries(zhNs)) {
        expect(fbZhNs[key]).toBe(val)
        for (const term of STRICT_FORBIDDEN_JARGON) {
          expect(val, `${key} contains forbidden jargon`).not.toContain(term)
        }
      }
    }
  })

  it('Fix R1 #1/#2 (Custom tab): validates HH:MM & clears stale timers, rolls back latestDraftsRef/KB/sources cleanly, handles revoked:false, and ignores out-of-order PATCH responses', async () => {
    vi.useFakeTimers()
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionCustomTab } = await import('../src/client/companion-custom-tab.js')

    let serverState = createCompanionStateResponse({
      checkIntervalMinutes: 60,
      dailyProactiveMessageCap: 5,
      quietHoursEnabled: true,
      quietHours: { start: '23:00', end: '08:00' },
      sourceConsent: { dsh: true, codex: false, agy: false, github: false, folder: false },
      memoryDistill: { enabled: true, dailyTokenCap: 100_000 },
      kbConfig: { enabled: true, vaultDir: '/kb/orig', mode: 'candidates_write', writeAuthorized: true },
    })

    const patches: any[] = []
    let failPref = false
    let failKb = false
    const deferredPatches = new Map<string, (res: Response) => void>()
    let kbRecords = [
      {
        id: 'kbs_lock',
        candidateRelPath: 'candidates/locked.md',
        memoryId: 'mem_1',
        sourceRef: 'cmp_1',
        topicKey: 'locked',
        contentHash: 'h1',
        suggestedTarget: 'knowledge',
        writtenAt: '2026-12-25T00:00:00Z',
        status: 'written' as const,
      },
    ]

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      if (url.endsWith('/__dafeiyu/companion/preferences') && method === 'PATCH') {
        patches.push(body)
        if (body.sourceConsent && 'dsh' in body.sourceConsent) {
          return await new Promise<Response>((resolve) => {
            deferredPatches.set('source:dsh', resolve)
          })
        }
        if (body.sourceConsent && 'codex' in body.sourceConsent) {
          return await new Promise<Response>((resolve) => {
            deferredPatches.set('source:codex', resolve)
          })
        }
        if (failPref) {
          failPref = false
          return new Response(JSON.stringify({ code: 'err', message: 'boom' }), { status: 500 })
        }
        serverState = {
          ...serverState,
          ...body,
          ...(body.quietHours ? { quietHours: { ...serverState.quietHours, ...body.quietHours } } : {}),
          ...(body.memoryDistill
            ? { memoryDistill: { ...serverState.memoryDistill, ...body.memoryDistill } }
            : {}),
          ...(body.sourceConsent
            ? { sourceConsent: { ...serverState.sourceConsent, ...body.sourceConsent } }
            : {}),
        }
        return new Response(JSON.stringify({ ok: true, state: serverState }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/kb/config') && method === 'POST') {
        if (failKb) {
          failKb = false
          return new Response(JSON.stringify({ code: 'err', message: 'kb failed' }), { status: 500 })
        }
        return new Response(JSON.stringify({ ok: true, kbConfig: body, status: { ...body, available: true, awikiAvailable: false } }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/kb/revoke') && method === 'POST') {
        return new Response(
          JSON.stringify({ revoked: false, reason: 'modified_by_user', detail: 'File edited locally' }),
          { status: 200 },
        )
      }
      if (url.includes('/__dafeiyu/companion/kb/status')) {
        return new Response(
          JSON.stringify({
            status: {
              enabled: true,
              available: true,
              mode: 'candidates_write',
              vaultDir: '/kb/orig',
              writeAuthorized: true,
              awikiAvailable: false,
            },
            records: kbRecords,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(serverState), { status: 200 })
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

    const CustomTab = createCompanionCustomTab(store)
    miniHost.mount(CustomTab, {})
    await flushAsync()

    // 1. Quiet hours no-op blur -> 0 PATCH, no Saved badge
    const qStart = () =>
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-quiet-start')[0]!
    qStart().props.onBlur()
    await flushAsync()
    expect(patches).toHaveLength(0)

    // 2. Quiet hours invalid blur -> restores 23:00 and shows error toast
    qStart().props.onChange({ target: { value: '25:99' } })
    qStart().props.onBlur()
    await flushAsync()
    expect(patches).toHaveLength(0)
    expect(qStart().props.value).toBe('23:00')
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-toast')).toHaveLength(1)

    // 3. Valid timer cleared when invalid value typed afterwards
    qStart().props.onChange({ target: { value: '22:00' } })
    qStart().props.onChange({ target: { value: '99:99' } })
    await vi.advanceTimersByTimeAsync(600)
    expect(patches).toHaveLength(0)

    // 4. Valid timer cleared when quietHoursEnabled toggled OFF
    qStart().props.onChange({ target: { value: '22:30' } })
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-quiet-toggle')[0]!
      .props.onChange({ target: { checked: false } })
    await flushAsync()
    await vi.advanceTimersByTimeAsync(600)
    expect(patches).toHaveLength(1)
    expect(patches[0]).toEqual({ quietHoursEnabled: false })

    // Re-enable quiet hours for rollback test
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-quiet-toggle')[0]!
      .props.onChange({ target: { checked: true } })
    await flushAsync()

    // 5. Interval preset clears pending custom-interval debounce timer
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-interval-custom')[0]!
      .props.onClick()
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-interval-input')[0]!
      .props.onChange({ target: { value: '95' } })
    miniHost
      .findAll((n) => n.props?.['data-testid'] === 'dfy-custom-interval-30')[0]!
      .props.onClick()
    await flushAsync()
    const countAfterPreset = patches.length
    await vi.advanceTimersByTimeAsync(600)
    expect(patches).toHaveLength(countAfterPreset)
    expect(patches.at(-1)).toEqual({ checkIntervalMinutes: 30 })

    // 6. Rollback resets latestDraftsRef for numeric/time fields so re-blur doesn't re-submit failed value
    failPref = true
    const capInput = () =>
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-cap-input')[0]!
    capInput().props.onChange({ target: { value: '12' } })
    capInput().props.onBlur()
    await flushAsync()
    expect(capInput().props.value).toBe('5')
    const afterCapFail = patches.length
    capInput().props.onBlur()
    await flushAsync()
    expect(patches).toHaveLength(afterCapFail)

    failPref = true
    const distillCap = () =>
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-custom-distill-cap')[0]!
    distillCap().props.onChange({ target: { value: '250000' } })
    distillCap().props.onBlur()
    await flushAsync()
    expect(distillCap().props.value).toBe('100000')
    const afterDistillFail = patches.length
    distillCap().props.onBlur()
    await flushAsync()
    expect(patches).toHaveLength(afterDistillFail)

    failPref = true
    qStart().props.onChange({ target: { value: '21:00' } })
    qStart().props.onBlur()
    await flushAsync()
    expect(qStart().props.value).toBe('23:00')
    const afterQuietFail = patches.length
    qStart().props.onBlur()
    await flushAsync()
    expect(patches).toHaveLength(afterQuietFail)

    // 7. Concurrent source toggles use separate seq keys; dsh failure rolls back without clobbering codex
    const dshBox = () =>
      miniHost.findAll((n) => n.props?.['data-source-id'] === 'dsh')[0]!
    const codexBox = () =>
      miniHost.findAll((n) => n.props?.['data-source-id'] === 'codex')[0]!
    dshBox().props.onChange({ target: { checked: false } })
    codexBox().props.onChange({ target: { checked: true } })
    deferredPatches.get('source:codex')!(
      new Response(
        JSON.stringify({
          ok: true,
          state: { ...serverState, sourceConsent: { ...serverState.sourceConsent, dsh: true, codex: true } },
        }),
        { status: 200 },
      ),
    )
    await flushAsync()
    deferredPatches.get('source:dsh')!(
      new Response(JSON.stringify({ code: 'err', message: 'dsh failed' }), { status: 500 }),
    )
    await flushAsync()
    expect(dshBox().props.checked).toBe(true)
    expect(codexBox().props.checked).toBe(true)

    // 8. Out-of-order store.patchCompanionPreferences responses do not overwrite newer state
    let resolveOld!: (res: Response) => void
    let resolveNew!: (res: Response) => void
    let callIdx = 0
    const orderedFetch = vi.fn(async () => {
      const idx = callIdx++
      return await new Promise<Response>((resolve) => {
        if (idx === 0) resolveOld = resolve
        else resolveNew = resolve
      })
    })
    const orderStore = createDafeiyuClientStore({
      api: new DafeiyuApiClient(orderedFetch as any),
      locale: { current: 'zh' },
    })
    const pOld = orderStore.patchCompanionPreferences({ checkIntervalMinutes: 15 })
    const pNew = orderStore.patchCompanionPreferences({ checkIntervalMinutes: 60 })
    resolveNew(
      new Response(
        JSON.stringify({ ok: true, state: createCompanionStateResponse({ checkIntervalMinutes: 60 }) }),
        { status: 200 },
      ),
    )
    await pNew
    resolveOld(
      new Response(
        JSON.stringify({ ok: true, state: createCompanionStateResponse({ checkIntervalMinutes: 15 }) }),
        { status: 200 },
      ),
    )
    await pOld
    expect(orderStore.getSnapshot().companionState?.checkIntervalMinutes).toBe(60)
    orderStore.dispose()

    // 9. KB config failure rolls back all KB controls & vaultDir
    failKb = true
    const kbToggle = () =>
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-kb-enable-toggle')[0]!
    const kbDir = () =>
      miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-kb-vault-dir')[0]!
    kbDir().props.onChange({ target: { value: '/kb/bad' } })
    await kbDir().props.onBlur()
    await flushAsync()
    expect(kbDir().props.value).toBe('/kb/orig')
    expect(kbToggle().props.checked).toBe(true)

    // 10. KB revoke returning { revoked: false } keeps status written & shows error alert
    const revokeBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n) === '撤回',
    )[0]!
    await revokeBtn.props.onClick()
    await flushAsync()
    expect(miniHost.textOf(miniHost.getTree())).toContain('已写入')
    expect(miniHost.textOf(miniHost.getTree())).toContain('File edited locally')

    miniHost.unmount()
    store.dispose()
  })

  it('Fix R1 #3/#4 (Memory tab): hides apply fallbackReason inside <details>, gates empty model-only preview, supports document Escape, blocks close during apply, and handles passive/error states', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')

    const docListeners = new Map<string, Set<(evt: any) => void>>()
    const prevDoc = (globalThis as any).document
    ;(globalThis as any).document = {
      addEventListener(type: string, fn: (evt: any) => void) {
        let set = docListeners.get(type)
        if (!set) {
          set = new Set()
          docListeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: (evt: any) => void) {
        docListeners.get(type)?.delete(fn)
      },
    }

    try {
      let previewMode: 'model_only' | 'rule_ready' = 'model_only'
      let resolveApply!: (res: Response) => void
      let failForget = true

      const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = String(input)
        const method = init.method ?? 'GET'
        const body = init.body ? JSON.parse(String(init.body)) : undefined
        if (url.endsWith('/__dafeiyu/companion/memories/distill') && method === 'POST') {
          if (body.mode === 'preview') {
            return new Response(
              JSON.stringify({
                mode: 'preview',
                ruleCleanableCount: previewMode === 'rule_ready' ? 1 : 0,
                modelCandidateCount: 2,
                skippedHashCount: 0,
                skippedLockedCount: 0,
                skippedTombstoneCount: 0,
                estimatedMaxTokens: 1200,
                actualTokensUsed: 0,
                diffs: [],
              }),
              { status: 200 },
            )
          }
          return await new Promise<Response>((resolve) => {
            resolveApply = resolve
          })
        }
        if (url.match(/\/__dafeiyu\/companion\/memories\/[^/?]+$/) && method === 'DELETE') {
          if (failForget) {
            return new Response(JSON.stringify({ code: 'err', message: 'delete boom' }), {
              status: 500,
            })
          }
          return new Response(JSON.stringify({ ok: true, forgotten: true }), { status: 200 })
        }
        if (url.includes('/__dafeiyu/companion/memories') && method === 'GET') {
          return new Response(JSON.stringify({ memories: createSampleMemories() }), { status: 200 })
        }
        if (url.endsWith('/__dafeiyu/companion/state')) {
          return new Response(
            JSON.stringify(createCompanionStateResponse({ memoryDistill: { enabled: false, dailyTokenCap: 100_000 } })),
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

      const MemoryTab = createCompanionMemoryTab(store)
      miniHost.mount(MemoryTab, {})
      await flushAsync()

      // 1. modelCandidateCount > 0 with useModel: false & ruleCleanableCount === 0 disables Apply
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
        .props.onClick()
      await flushAsync()
      const applyBtnDisabled = miniHost.findAll(
        (n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn',
      )[0]!
      expect(applyBtnDisabled.props.disabled).toBe(true)

      // 2. Document Escape closes modal immediately without needing focus inside backdrop
      expect(docListeners.get('keydown')?.size ?? 0).toBe(1)
      for (const fn of Array.from(docListeners.get('keydown') ?? [])) {
        fn({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
      }
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(0)
      expect(docListeners.get('keydown')?.size ?? 0).toBe(0)

      // 3. Reopen with ruleCleanableCount: 1, start apply -> Escape blocked while in flight -> fallbackReason inside <details>
      previewMode = 'rule_ready'
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
        .props.onClick()
      await flushAsync()
      const applyPromise = miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn')[0]!
        .props.onClick()
      for (const fn of Array.from(docListeners.get('keydown') ?? [])) {
        fn({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
      }
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(1)

      resolveApply(
        new Response(
          JSON.stringify({
            mode: 'apply',
            batchId: 'batch_fb',
            ruleCleanableCount: 1,
            modelCandidateCount: 0,
            skippedHashCount: 0,
            skippedLockedCount: 0,
            skippedTombstoneCount: 0,
            estimatedMaxTokens: 0,
            actualTokensUsed: 0,
            fallbackReason: 'budget_cap_fallback_code',
            diffs: [],
          }),
          { status: 200 },
        ),
      )
      await applyPromise
      await flushAsync(25)

      const appliedDialog = miniHost.findAll((n) => n.props?.role === 'dialog')[0]!
      expect(textExcludingDetails(appliedDialog)).not.toContain('budget_cap_fallback_code')
      const fbDetails = miniHost.findAll((n) => n.type === 'details', appliedDialog)[0]!
      expect(fbDetails.props.open).toBeFalsy()
      expect(miniHost.textOf(fbDetails)).toContain('budget_cap_fallback_code')

      // Close cleanly via Escape once apply finishes
      for (const fn of Array.from(docListeners.get('keydown') ?? [])) {
        fn({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
      }
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(0)

      // 4. Forget rejection shows error toast
      await miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-forget-mem_ep_1')[0]!
        .props.onClick()
      await flushAsync()
      const errToast = miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-toast')[0]!
      expect(errToast).toBeDefined()
      expect(miniHost.textOf(errToast)).toContain('delete boom')

      // 5. Passive lease disables Organize, Edit, and Forget buttons
      store.applyBootstrap(createBootstrap({ lease: { isOwner: false, instanceId: 'inst_other' } }))
      expect(
        miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!.props
          .disabled,
      ).toBe(true)
      expect(
        miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-edit-mem_pref_1')[0]!.props
          .disabled,
      ).toBe(true)
      expect(
        miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-memory-forget-mem_pref_1')[0]!
          .props.disabled,
      ).toBe(true)

      miniHost.unmount()
      store.dispose()
    } finally {
      miniHost.unmount()
      if (prevDoc === undefined) {
        delete (globalThis as any).document
      } else {
        ;(globalThis as any).document = prevDoc
      }
    }
  })

  it('Fix R2 (Memory tab): stale session 1 loadMemories() finally never unlocks session 2 in-flight apply or undo', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')

    const docListeners = new Map<string, Set<(evt: any) => void>>()
    const prevDoc = (globalThis as any).document
    ;(globalThis as any).document = {
      addEventListener(type: string, fn: (evt: any) => void) {
        let set = docListeners.get(type)
        if (!set) {
          set = new Set()
          docListeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: (evt: any) => void) {
        docListeners.get(type)?.delete(fn)
      },
    }

    const fireEsc = () => {
      for (const fn of Array.from(docListeners.get('keydown') ?? [])) {
        fn({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
      }
    }

    try {
      let memGetCount = 0
      let applyCount = 0
      let undoCount = 0
      let resolveStaleApplyLoad!: (res: Response) => void
      let resolveApply2!: (res: Response) => void
      let resolveStaleUndoLoad!: (res: Response) => void
      let resolveUndo2!: (res: Response) => void

      const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = String(input)
        const method = init.method ?? 'GET'
        const body = init.body ? JSON.parse(String(init.body)) : undefined
        if (url.includes('/__dafeiyu/companion/memories/distill/') && url.endsWith('/undo')) {
          undoCount += 1
          if (undoCount === 1) {
            return new Response(
              JSON.stringify({ undone: true, restoredCount: 1, skippedConflicts: [] }),
              { status: 200 },
            )
          }
          return await new Promise<Response>((resolve) => {
            resolveUndo2 = resolve
          })
        }
        if (url.endsWith('/__dafeiyu/companion/memories/distill') && method === 'POST') {
          if (body.mode === 'preview') {
            return new Response(
              JSON.stringify({
                mode: 'preview',
                ruleCleanableCount: 1,
                modelCandidateCount: 0,
                skippedHashCount: 0,
                skippedLockedCount: 0,
                skippedTombstoneCount: 0,
                estimatedMaxTokens: 0,
                actualTokensUsed: 0,
                diffs: [],
              }),
              { status: 200 },
            )
          }
          applyCount += 1
          if (applyCount === 1) {
            return new Response(
              JSON.stringify({
                mode: 'apply',
                batchId: 'batch_s1',
                ruleCleanableCount: 1,
                modelCandidateCount: 0,
                skippedHashCount: 0,
                skippedLockedCount: 0,
                skippedTombstoneCount: 0,
                estimatedMaxTokens: 0,
                actualTokensUsed: 0,
                diffs: [],
              }),
              { status: 200 },
            )
          }
          if (applyCount === 2) {
            return await new Promise<Response>((resolve) => {
              resolveApply2 = resolve
            })
          }
          return new Response(
            JSON.stringify({
              mode: 'apply',
              batchId: 'batch_s3',
              ruleCleanableCount: 1,
              modelCandidateCount: 0,
              skippedHashCount: 0,
              skippedLockedCount: 0,
              skippedTombstoneCount: 0,
              estimatedMaxTokens: 0,
              actualTokensUsed: 0,
              diffs: [],
            }),
            { status: 200 },
          )
        }
        if (url.includes('/__dafeiyu/companion/memories') && method === 'GET') {
          memGetCount += 1
          if (memGetCount === 2) {
            return await new Promise<Response>((resolve) => {
              resolveStaleApplyLoad = resolve
            })
          }
          if (memGetCount === 4) {
            return await new Promise<Response>((resolve) => {
              resolveStaleUndoLoad = resolve
            })
          }
          return new Response(JSON.stringify({ memories: createSampleMemories() }), { status: 200 })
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

      const MemoryTab = createCompanionMemoryTab(store)
      miniHost.mount(MemoryTab, {})
      await flushAsync()

      // --- Apply race: session 1 loadMemories() settles while session 2 apply is in flight ---
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
        .props.onClick()
      await flushAsync()
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn')[0]!
        .props.onClick()
      await flushAsync()

      // Session 1 apply switched to Step 2 while its loadMemories() is still pending -> close & reopen session 2
      expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')).toHaveLength(1)
      fireEsc()
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(0)

      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
        .props.onClick()
      await flushAsync()
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn')[0]!
        .props.onClick()
      await flushAsync()

      // Settle stale session 1 loadMemories() while session 2 apply is still in flight
      resolveStaleApplyLoad(
        new Response(JSON.stringify({ memories: createSampleMemories() }), { status: 200 }),
      )
      await flushAsync(20)

      // Session 2 MUST remain locked (Escape blocked, dialog still open)
      fireEsc()
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(1)

      // Finish session 2 apply -> modal now unlocks and transitions to Step 2
      resolveApply2(
        new Response(
          JSON.stringify({
            mode: 'apply',
            batchId: 'batch_s2',
            ruleCleanableCount: 1,
            modelCandidateCount: 0,
            skippedHashCount: 0,
            skippedLockedCount: 0,
            skippedTombstoneCount: 0,
            estimatedMaxTokens: 0,
            actualTokensUsed: 0,
            diffs: [],
          }),
          { status: 200 },
        ),
      )
      await flushAsync(20)
      expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')).toHaveLength(1)

      // --- Undo race: session 1 undo loadMemories() settles while session 2 undo is in flight ---
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')[0]!
        .props.onClick()
      await flushAsync()
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(0)

      // Reopen, apply session 3, start undo 2 (deferred)
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-memory-distill-open')[0]!
        .props.onClick()
      await flushAsync()
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-apply-btn')[0]!
        .props.onClick()
      await flushAsync(20)
      miniHost
        .findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')[0]!
        .props.onClick()
      await flushAsync()

      // Settle stale session 1 undo loadMemories() while session 2 undo is in flight
      resolveStaleUndoLoad(
        new Response(JSON.stringify({ memories: createSampleMemories() }), { status: 200 }),
      )
      await flushAsync(20)

      // Session 2 undo MUST remain locked (button disabled, Escape blocked)
      expect(
        miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-distill-undo-btn')[0]!.props
          .disabled,
      ).toBe(true)
      fireEsc()
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(1)

      // Finish session 2 undo -> modal closes cleanly
      resolveUndo2(
        new Response(
          JSON.stringify({ undone: true, restoredCount: 1, skippedConflicts: [] }),
          { status: 200 },
        ),
      )
      await flushAsync(20)
      expect(miniHost.findAll((n) => n.props?.role === 'dialog')).toHaveLength(0)

      miniHost.unmount()
      store.dispose()
    } finally {
      miniHost.unmount()
      if (prevDoc === undefined) {
        delete (globalThis as any).document
      } else {
        ;(globalThis as any).document = prevDoc
      }
    }
  })

  it('reconciles companion state on out-of-order preference patch resolution and newer patch rejection', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')

    let resolveOld!: (res: Response) => void
    let resolveNew!: (res: Response) => void
    let rejectLatest!: (err: Error) => void
    let patchIdx = 0
    let stateRefreshCount = 0
    let serverInterval = 30

    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/__dafeiyu/companion/state')) {
        stateRefreshCount += 1
        return new Response(
          JSON.stringify(createCompanionStateResponse({ checkIntervalMinutes: serverInterval })),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/preferences') && init?.method === 'PATCH') {
        const idx = patchIdx++
        return await new Promise<Response>((resolve, reject) => {
          if (idx === 0) resolveOld = resolve
          else if (idx === 1) resolveNew = resolve
          else rejectLatest = reject
        })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })

    const pOld = store.patchCompanionPreferences({ checkIntervalMinutes: 15 })
    const pNew = store.patchCompanionPreferences({ checkIntervalMinutes: 60 })
    serverInterval = 45
    resolveNew(
      new Response(
        JSON.stringify({ ok: true, state: createCompanionStateResponse({ checkIntervalMinutes: 60 }) }),
        { status: 200 },
      ),
    )
    await pNew
    resolveOld(
      new Response(
        JSON.stringify({ ok: true, state: createCompanionStateResponse({ checkIntervalMinutes: 15 }) }),
        { status: 200 },
      ),
    )
    await pOld
    await flushAsync(20)
    expect(stateRefreshCount).toBeGreaterThanOrEqual(1)
    expect(store.getSnapshot().companionState?.checkIntervalMinutes).toBe(45)

    // Newer patch rejection triggers reconcile refresh to restore server truth
    const countBeforeReject = stateRefreshCount
    serverInterval = 90
    const pFail = store.patchCompanionPreferences({ checkIntervalMinutes: 120 })
    rejectLatest(new Error('network reset'))
    await expect(pFail).rejects.toThrow('network reset')
    await flushAsync(20)
    expect(stateRefreshCount).toBeGreaterThan(countBeforeReject)
    expect(store.getSnapshot().companionState?.checkIntervalMinutes).toBe(90)

    store.dispose()
  })

  it('Memory tab renders a single empty/loading message instead of 4 duplicate section placeholders, and shows all 4 sections when non-empty', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')

    let resolveMemories!: (res: Response) => void
    let mode: 'pending' | 'empty' | 'populated' = 'pending'
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/__dafeiyu/companion/memories')) {
        if (mode === 'pending') {
          return await new Promise<Response>((resolve) => {
            resolveMemories = resolve
          })
        }
        return new Response(
          JSON.stringify({ memories: mode === 'empty' ? [] : createSampleMemories() }),
          { status: 200 },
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
      locale: { current: 'en' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const MemoryTab = createCompanionMemoryTab(store)
    miniHost.mount(MemoryTab, {})
    await flushAsync()

    // While loading: 0 sections, 0 "No memories saved yet.", 1 loading message
    expect(miniHost.findAll((n) => n.props?.['data-memory-section'] !== undefined)).toHaveLength(0)
    const loadingText = miniHost.textOf(miniHost.getTree())
    expect(loadingText.match(/No memories saved yet\./g) ?? []).toHaveLength(0)
    expect(loadingText.match(/Loading memories\.\.\./g) ?? []).toHaveLength(1)

    // Empty loaded state: 0 sections, exactly 1 "No memories saved yet."
    mode = 'empty'
    resolveMemories(new Response(JSON.stringify({ memories: [] }), { status: 200 }))
    await flushAsync(20)
    expect(miniHost.findAll((n) => n.props?.['data-memory-section'] !== undefined)).toHaveLength(0)
    const emptyText = miniHost.textOf(miniHost.getTree())
    expect(emptyText.match(/No memories saved yet\./g) ?? []).toHaveLength(1)

    // Non-empty state: all 4 [data-memory-section] sections render cleanly
    mode = 'populated'
    miniHost.unmount()
    miniHost.mount(MemoryTab, {})
    await flushAsync(20)
    const sections = miniHost
      .findAll((n) => n.props?.['data-memory-section'] !== undefined)
      .map((n) => n.props['data-memory-section'])
    expect(sections).toEqual(['about_you', 'preferences', 'projects', 'recent'])

    miniHost.unmount()
    store.dispose()
  })

  it('Memory tab silently refreshes live memories when store.notifyMemoriesDirty() fires after a chat turn', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')

    let salutation = '平时称呼用户为小海豚。'
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/__dafeiyu/companion/memories')) {
        return new Response(
          JSON.stringify({
            memories: [
              {
                id: 'mem_sal',
                layer: 'user',
                canonicalKey: 'user:salutation',
                title: '称呼偏好',
                summary: salutation,
                status: 'active',
                userLocked: true,
                importance: 'high',
                provenance: [
                  {
                    sourceKind: 'companion_chat',
                    sourceRef: 'cmp:1',
                    observedAt: '2026-12-28T05:00:00.000Z',
                    confidence: 1,
                    userConfirmed: true,
                  },
                ],
                createdAt: '2026-12-28T05:00:00.000Z',
                updatedAt: '2026-12-28T05:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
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

    const MemoryTab = createCompanionMemoryTab(store)
    miniHost.mount(MemoryTab, {})
    await flushAsync(20)
    expect(miniHost.textOf(miniHost.getTree())).toContain('小海豚')

    // Simulate chat turn overriding the locked memory and companion-main calling notifyMemoriesDirty()
    salutation = '以后改称呼用户为蓝鲸博士。'
    store.notifyMemoriesDirty()
    await flushAsync(20)
    expect(miniHost.textOf(miniHost.getTree())).toContain('蓝鲸博士')

    miniHost.unmount()
    store.dispose()
  })
})
