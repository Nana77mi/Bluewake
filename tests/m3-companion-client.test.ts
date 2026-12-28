import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function createMiniReactRuntime() {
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
    const nextChildren = renderNode(node.props?.children, `${nodePath}/${String(node.type)}`, activePaths)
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

  function findAll(predicate: (node: any) => boolean, node: any = latestTree, out: any[] = []): any[] {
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

const miniHost = createMiniReactRuntime()
vi.mock('react', () => miniHost.react)

const FORBIDDEN_JARGON = [
  '分段',
  '收到执行请求',
  '已自动恢复',
  '五层记忆',
  '0 Token',
  'M2 经典模式',
  'Watcher',
]

function createCompanionStateResponse(overrides?: Record<string, unknown>) {
  return {
    mode: 'companion' as 'companion' | 'legacy_m2',
    onboarded: false,
    activeSegmentId: 'cmp_1',
    segmentsCount: 1,
    unreadCount: 0,
    sourceConsent: {
      dsh: false,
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
      mode: 'standalone',
      writeAuthorized: false,
    },
    resumedFromDisk: false,
    ...overrides,
  }
}

function createLegacyBootstrap(overrides?: Record<string, unknown>) {
  const seg = {
    id: 's1',
    seq: 1,
    sessionId: 'sess_dfy_legacy_1',
    status: 'active',
    createdAt: '2026-12-16T00:00:00Z',
    compactionCount: 0,
    turnCount: 0,
  }
  return {
    onboarded: true,
    activeSegment: seg,
    segments: [seg],
    counts: {
      totalTasks: 1,
      activeTasks: 1,
      runningTasks: 0,
      candidateTasks: 0,
      waitingHumanTasks: 0,
      openAttention: 5,
      byStatus: {},
    },
    lease: {
      isOwner: true,
      instanceId: 'inst_1',
      current: {
        instanceId: 'inst_1',
        pid: 2024,
        hostKind: 'desktop',
        acquiredAt: 0,
        expiresAt: 30_000,
      },
    },
    settings: {
      displayName: 'Dafeiyu',
      language: 'zh' as 'zh' | 'en',
      timezone: 'Asia/Shanghai',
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
    },
    ...overrides,
  }
}

function createFakeDom() {
  const elements: any[] = []
  const doc = {
    documentElement: { lang: 'zh-CN' },
    getElementById(id: string) {
      return elements.find((el) => el.id === id) ?? null
    },
    createElement(tag: string) {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        textContent: '',
        remove() {
          const idx = elements.indexOf(this)
          if (idx !== -1) elements.splice(idx, 1)
        },
      }
    },
    head: {
      appendChild(el: any) {
        elements.push(el)
      },
    },
  }
  return { doc, elements }
}

function createFakeClientContext(opts?: {
  locale?: string
  declaredInject?: readonly string[]
  sessionHandle?: any
  accountUi?: any
}) {
  const registrations: Array<{ decl: any; component: any; disposed: boolean }> = []
  const disposers: Array<() => void> = []
  const declaredInject = new Set(
    opts?.declaredInject ?? ['slots', 'layout', 'locale', 'uiWorkspace'],
  )
  const activeLocale = opts?.locale ?? 'zh'
  const localeDicts = new Map<string, Record<string, Record<string, string>>>()
  const retainedCalls: Array<{ id: string; opts: unknown }> = []
  const releasedIds: string[] = []
  const openedSessions: string[] = []
  const selectedPanels: Array<string | null> = []

  const sessionsService = {
    retain(id: string, retainOpts?: unknown) {
      retainedCalls.push({ id, opts: retainOpts })
      const handle =
        opts?.sessionHandle ?? {
          id,
          isRunning: false,
          cancel: vi.fn(),
          release: () => {
            releasedIds.push(id)
          },
        }
      return handle
    },
  }

  const serviceMap: Record<string, unknown> = {
    sessions: sessionsService,
    ...(opts?.accountUi ? { accountUi: opts.accountUi } : {}),
  }

  const rawCtx: Record<string, unknown> = {
    slots: {
      inject(_name: string, factory: () => () => void) {
        return factory()
      },
      register(decl: any, component: any) {
        const entry = { decl, component, disposed: false }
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
      current: activeLocale,
      getSnapshot: () => ({ active: activeLocale, revision: 0 }),
      subscribe: () => () => {},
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
    uiWorkspace: {
      openSession(target: string) {
        openedSessions.push(target)
      },
    },
    get(name: string) {
      return serviceMap[name]
    },
    on() {
      return () => {}
    },
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
    },
  }

  const CORDIS_CORE = new Set(['get', 'on', 'effect', 'root', 'scope', 'uid', 'then'])
  const ctx: any = new Proxy(rawCtx, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver)
      if (!CORDIS_CORE.has(prop) && !declaredInject.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  return {
    ctx,
    registrations,
    retainedCalls,
    releasedIds,
    openedSessions,
    selectedPanels,
    active(slotName?: string, id?: string) {
      return registrations.filter(
        (r) =>
          !r.disposed &&
          (slotName === undefined || r.decl.name === slotName) &&
          (id === undefined || r.decl.id === id),
      )
    },
    disposeAll() {
      while (disposers.length > 0) disposers.pop()!()
    },
  }
}

async function flushAsync(ticks = 16): Promise<void> {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < ticks; i += 1) await Promise.resolve()
}

function assertNoForbiddenJargon(text: string, label: string): void {
  for (const term of FORBIDDEN_JARGON) {
    expect(text, `Forbidden jargon "${term}" leaked in ${label}`).not.toContain(term)
  }
}

beforeEach(() => {
  miniHost.unmount()
})

afterEach(() => {
  vi.useRealTimers()
  miniHost.unmount()
  vi.restoreAllMocks()
  delete (globalThis as any).fetch
  delete (globalThis as any).document
})

describe('M3 Task 3: Native embedded companion shell, consent, minimal cards & jargon suppression', () => {
  it('declares required client inject packages in package.json and keeps src/client free of @deepseek-ai imports and dangerouslySetInnerHTML', async () => {
    const root = process.cwd()
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as {
      dsh?: { client?: { inject?: string[] } }
    }
    expect(pkg.dsh?.client?.inject).toEqual(
      expect.arrayContaining([
        '@deepseek-ai/dsh-api-session-controller',
        '@deepseek-ai/dsh-client-ui-chat',
        '@deepseek-ai/dsh-client-ui-approval',
      ]),
    )

    const clientDir = path.join(root, 'src/client')
    const entries = await fs.readdir(clientDir)
    for (const file of entries) {
      if (!file.endsWith('.ts')) continue
      const content = await fs.readFile(path.join(clientDir, file), 'utf8')
      expect(content, `${file} must not import @deepseek-ai/*`).not.toContain('@deepseek-ai/')
      expect(content, `${file} must not use dangerouslySetInnerHTML`).not.toContain(
        'dangerouslySetInnerHTML',
      )
    }
  })

  it('mounts SLOTS.main key=dafeiyu with dafeiyu.companion.conversation child slot and passes exact { variant: "embedded", phase: "active", hero: false }', async () => {
    const { apply, inject } = await import('../src/client/index.js')
    const fakeDom = createFakeDom()
    ;(globalThis as any).document = fakeDom.doc

    const companionState = createCompanionStateResponse({ unreadCount: 0, segmentsCount: 1 })
    ;(globalThis as any).fetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(companionState), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const fake = createFakeClientContext({ declaredInject: inject, locale: 'zh' })
    apply(fake.ctx)
    await flushAsync()

    // SLOTS.main key='dafeiyu' with declared child slot
    const mainReg = fake.active('main').find((r) => r.decl.key === 'dafeiyu')
    expect(mainReg).toBeDefined()
    expect(mainReg!.decl.children?.['dafeiyu.companion.conversation']).toMatchObject({
      kind: 'single',
      scope: 'session',
    })
    expect(typeof mainReg!.decl.children?.['dafeiyu.companion.conversation']?.inject?.openWorkspace).toBe(
      'function',
    )

    // M2 SegmentBar must NOT be mounted in companion mode
    expect(fake.active('conversation.input.dock', 'dafeiyu-segment-bar')).toHaveLength(0)

    // CompanionMainPanel retains active session and wraps child slot inside SessionProvider
    const SessionProviderStub = (p: any) =>
      miniHost.react.createElement('div', { 'data-session-provider': p.session?.id }, p.children)
    const renderSlotSpy = vi.fn((slotName: string) =>
      miniHost.react.createElement('div', { 'data-slot': slotName }),
    )

    miniHost.mount(mainReg!.component, {
      SessionProvider: SessionProviderStub,
      renderSlot: renderSlotSpy,
    })
    await flushAsync()

    expect(fake.retainedCalls).toEqual([
      {
        id: 'cmp_1',
        opts: { source: 'dafeiyuCompanion', facets: { conversation: true } },
      },
    ])
    expect(renderSlotSpy).toHaveBeenCalledWith('dafeiyu.companion.conversation', {})

    // CompanionConversationSlot invokes renderFactorySlot with exact M3.1 verified embedded contract
    const childReg = fake.active('dafeiyu.companion.conversation')[0]
    expect(childReg).toBeDefined()
    const openWorkspaceSpy = vi.fn()
    const renderFactorySpy = vi.fn(() => miniHost.react.createElement('div', { 'data-factory': 'ok' }))

    const childTree = childReg!.component({
      openWorkspace: openWorkspaceSpy,
      renderFactorySlot: renderFactorySpy,
    })
    expect(childTree).toBeTruthy()
    expect(renderFactorySpy).toHaveBeenCalledTimes(1)
    const [factoryName, factoryProps, factoryOpts] = renderFactorySpy.mock.calls[0]! as any[]
    expect(factoryName).toBe('conversation.content')
    expect(factoryProps).toMatchObject({
      variant: 'embedded',
      phase: 'active',
      hero: false,
      onWorkspaceSelected: openWorkspaceSpy,
    })
    expect(typeof factoryOpts?.slots?.views).toBe('function')

    miniHost.unmount()
    expect(fake.releasedIds).toContain('cmp_1')
    fake.disposeAll()
  })

  it('renders first-meeting warm welcome & transparent consent card with all 4 sources unchecked, disabled confirm until >=1 checked, and default-OFF global background', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionViews } = await import('../src/client/companion-views.js')

    const consentCalls: any[] = []
    let currentState = createCompanionStateResponse({ onboarded: false })
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(currentState), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/consent') && init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        consentCalls.push(body)
        currentState = createCompanionStateResponse({
          onboarded: Boolean(body.onboarded ?? currentState.onboarded),
          sourceConsent: { ...currentState.sourceConsent, ...(body.sources ?? {}) },
          globalBgProactiveEnabled:
            body.globalBgProactiveEnabled ?? currentState.globalBgProactiveEnabled,
        })
        return new Response(JSON.stringify({ ok: true, state: currentState }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const Views = createCompanionViews(store, {
      getOptionalService: (<T,>(name: string): T | undefined =>
        (name === 'accountUi'
          ? { details: { profile: { displayName: '小鲸' } } }
          : undefined) as T | undefined),
    })

    // 1. First-meeting hero uses accountUi display name & contains zero forbidden jargon
    miniHost.mount(Views, {
      renderSlot: () => miniHost.react.createElement('div', { 'data-chat': 'native' }),
    })
    const heroText = miniHost.textOf(miniHost.getTree())
    expect(heroText).toContain('小鲸')
    expect(heroText).toContain('我是大肥鱼')
    expect(heroText).toContain('看看最近的工作')
    expect(heroText).toContain('直接开始聊')
    assertNoForbiddenJargon(heroText, 'welcome hero')

    // 2. Clicking [看看最近的工作] reveals transparent consent card with all 4 sources unchecked
    const exploreBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n).includes('看看最近的工作'),
    )[0]!
    exploreBtn.props.onClick()

    const checkboxes = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'checkbox')
    expect(checkboxes).toHaveLength(5) // 4 sources + 1 separate globalBgProactiveEnabled
    for (const cb of checkboxes) {
      expect(cb.props.checked).toBe(false)
    }

    const consentText = miniHost.textOf(miniHost.getTree())
    expect(consentText).toContain('休眠')
    assertNoForbiddenJargon(consentText, 'consent card')

    const confirmBtn = () =>
      miniHost.findAll(
        (n) => n.type === 'button' && n.props?.['data-testid'] === 'dfy-consent-confirm',
      )[0]!
    expect(confirmBtn().props.disabled).toBe(true)

    // Checking only 1 source enables confirm button while globalBgProactiveEnabled stays false
    const dshCb = miniHost.findAll(
      (n) => n.type === 'input' && n.props?.['data-source-id'] === 'dsh',
    )[0]!
    dshCb.props.onChange({ target: { checked: true } })
    expect(confirmBtn().props.disabled).toBe(false)

    await confirmBtn().props.onClick()
    await flushAsync()
    expect(consentCalls[0]).toEqual({
      sources: { dsh: true, codex: false, agy: false, github: false },
      globalBgProactiveEnabled: false,
      onboarded: true,
    })
    miniHost.unmount()

    // 3. Clicking [直接开始聊] completes onboarding with all sources false and global background OFF
    currentState = createCompanionStateResponse({ onboarded: false })
    consentCalls.length = 0
    await store.refresh({ force: true })
    await store.refreshCompanionState()
    miniHost.mount(Views, {
      renderSlot: () => miniHost.react.createElement('div', { 'data-chat': 'native' }),
    })
    const directBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n).includes('直接开始聊'),
    )[0]!
    await directBtn.props.onClick()
    await flushAsync()
    expect(consentCalls[0]).toEqual({
      sources: { dsh: false, codex: false, agy: false, github: false },
      globalBgProactiveEnabled: false,
      onboarded: true,
    })

    // Once onboarded, welcome hero disappears cleanly
    expect(miniHost.findAll((n) => n.props?.['data-testid'] === 'dfy-companion-welcome')).toHaveLength(
      0,
    )
    miniHost.unmount()
    store.dispose()
  })

  it('shows unreadCount on sidebar trailing badge in companion mode and posts mark-read on mount', async () => {
    const { apply, inject } = await import('../src/client/index.js')
    let unread = 3
    let markReadCalls = 0

    ;(globalThis as any).fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(createCompanionStateResponse({ unreadCount: unread })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/companion/mark-read') && init.method === 'POST') {
        markReadCalls += 1
        unread = 0
        return new Response(JSON.stringify({ ok: true, unreadCount: 0 }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const fake = createFakeClientContext({ declaredInject: inject, locale: 'zh' })
    apply(fake.ctx)
    await flushAsync()

    const badgeComp = fake.active('sidebar.panellist.trailing', 'dafeiyu')[0]!.component
    const badgeTree = badgeComp({})
    expect(badgeTree?.props?.children).toBe('3')

    // Opening companion panel clears unread via POST /__dafeiyu/companion/mark-read
    const mainComp = fake.active('main').find((r) => r.decl.key === 'dafeiyu')!.component
    miniHost.mount(mainComp, {})
    await flushAsync()

    expect(markReadCalls).toBe(1)
    expect(badgeComp({})).toBeNull()

    miniHost.unmount()
    fake.disposeAll()
  })

  it('injects reversible legacy workspace hide CSS in companion mode and removes it on legacy_m2 or hidden=false', async () => {
    const { apply, inject } = await import('../src/client/index.js')
    const fakeDom = createFakeDom()
    ;(globalThis as any).document = fakeDom.doc

    let state = createCompanionStateResponse({
      mode: 'companion',
      legacyWorkspace: { workspaceId: 'ws_legacy_42', hidden: true, archived: false },
    })

    ;(globalThis as any).fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(state), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/mode') && init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        state = { ...state, mode: body.mode }
        return new Response(JSON.stringify({ ok: true, state }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/legacy-workspace') && init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        state = { ...state, legacyWorkspace: { ...state.legacyWorkspace, ...body } }
        return new Response(JSON.stringify({ ok: true, legacyWorkspace: state.legacyWorkspace }), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const fake = createFakeClientContext({ declaredInject: inject, locale: 'zh' })
    apply(fake.ctx)
    await flushAsync()

    let styleEl = fakeDom.doc.getElementById('dfy-legacy-ws-hide')
    expect(styleEl).not.toBeNull()
    expect(styleEl.textContent).toContain('[data-row-key="workspace:ws_legacy_42"]')
    expect(styleEl.textContent).toContain('display: none !important')

    // Open companion settings drawer -> toggle legacy workspace visible -> style removed
    const mainComp = fake.active('main').find((r) => r.decl.key === 'dafeiyu')!.component
    miniHost.mount(mainComp, {})
    await flushAsync()

    const customTab = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.['data-tab'] === 'custom',
    )[0]!
    customTab.props.onClick()

    const toggleWsBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.['data-testid'] === 'dfy-legacy-ws-toggle',
    )[0]!
    await toggleWsBtn.props.onClick()
    await flushAsync()
    expect(fakeDom.doc.getElementById('dfy-legacy-ws-hide')).toBeNull()

    // Re-hide -> style re-injected
    const reToggleWsBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.['data-testid'] === 'dfy-legacy-ws-toggle',
    )[0]!
    await reToggleWsBtn.props.onClick()
    await flushAsync()
    expect(fakeDom.doc.getElementById('dfy-legacy-ws-hide')).not.toBeNull()

    // Switch to legacy_m2 -> style removed immediately
    const switchModeBtn = miniHost.findAll(
      (n) => n.type === 'button' && n.props?.['data-testid'] === 'dfy-switch-legacy-mode',
    )[0]!
    await switchModeBtn.props.onClick()
    await flushAsync()
    expect(fakeDom.doc.getElementById('dfy-legacy-ws-hide')).toBeNull()

    miniHost.unmount()
    fake.disposeAll()
  })

  it('cancels an active running companion session only on double-Esc within 400ms', async () => {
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
        return new Response(JSON.stringify(createCompanionStateResponse({ onboarded: true })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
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

    const root = miniHost.findAll((n) => n.props?.['data-dfy-companion-main'] === 'true')[0]!
    expect(root).toBeDefined()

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

    // Single Esc -> no cancel
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Second Esc after > 400ms -> still no cancel
    now = 1450
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    // Fast double Esc within 400ms -> cancels once
    now = 1700
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    // When idle, fast double Esc does NOT cancel
    sessionHandle.isRunning = false
    now = 2500
    fireEsc()
    now = 2600
    fireEsc()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    miniHost.unmount()
    store.dispose()
  })

  it('renders SLOTS.conversationChatTurnTail cards ONLY for active companion session with open actionable cards', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionTurnTail } = await import('../src/client/companion-cards.js')

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(createCompanionStateResponse({ onboarded: true, activeSegmentId: 'cmp_1' })),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const TurnTail = createCompanionTurnTail(store)

    // No pending cards -> null
    expect(TurnTail({ sessionId: 'cmp_1', turn: 2 })).toBeNull()

    const actionSpy = vi.fn()
    store.setCompanionCards([
      {
        id: 'card_1',
        kind: 'l2_confirm',
        sessionId: 'cmp_1',
        turn: 2,
        title: '修改 cmcc-crawler 代码',
        summary: '将在目标目录生成补丁',
        status: 'open',
        permissionLevel: 'L2',
        targetWorkspace: '/workspace/cmcc-crawler',
        actions: [{ id: 'confirm', label: '确认修改', variant: 'primary', onClick: actionSpy }],
      },
      {
        id: 'card_resolved',
        kind: 'followup',
        sessionId: 'cmp_1',
        turn: 2,
        title: '已处理事项',
        summary: '不应渲染',
        status: 'resolved',
      },
    ])

    // Different session -> null
    expect(TurnTail({ sessionId: 'sess_ordinary', turn: 2 })).toBeNull()

    // Different turn -> null
    expect(TurnTail({ sessionId: 'cmp_1', turn: 1 })).toBeNull()

    // Matching active companion session & turn -> renders ONLY open actionable card
    const tree = TurnTail({ sessionId: 'cmp_1', turn: 2 })
    expect(tree).not.toBeNull()
    const text = miniHost.textOf(tree)
    expect(text).toContain('修改 cmcc-crawler 代码')
    expect(text).not.toContain('已处理事项')
    assertNoForbiddenJargon(text, 'turnTail card')

    const btn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === '确认修改', tree)[0]!
    btn.props.onClick()
    expect(actionSpy).toHaveBeenCalledTimes(1)

    store.dispose()
  })

  it('Polish R1 #1: prevents duplicate commitment_receipt pills when Harness omits props.turn', async () => {
    const { selectCompanionTurnTailCards } = await import('../src/client/companion-cards.js')

    const cards = [
      {
        id: 'rcpt_old_turn',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        turn: 1,
        commitmentId: 'cmt_old',
        title: '旧回合跟进',
        summary: '每小时',
        status: 'open' as const,
        createdAt: '2026-12-28T00:01:00Z',
      },
      {
        id: 'rcpt_new_a',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        turn: 5,
        commitmentId: 'cmt_same',
        title: '较早版本跟进',
        summary: '每小时',
        status: 'open' as const,
        createdAt: '2026-12-28T00:05:00Z',
      },
      {
        id: 'rcpt_new_b',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        turn: 5,
        commitmentId: 'cmt_same',
        title: '最新跟进',
        summary: '每 30 分钟',
        status: 'open' as const,
        createdAt: '2026-12-28T00:06:00Z',
      },
      {
        id: 'rcpt_new_other',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        turn: 5,
        commitmentId: 'cmt_other',
        title: '另一条同回合跟进',
        summary: '每天',
        status: 'open' as const,
        createdAt: '2026-12-28T00:05:30Z',
      },
    ]

    // Non-latest turn with turn=undefined -> MUST be empty (no duplicates across earlier turns)
    expect(
      selectCompanionTurnTailCards({
        mode: 'companion',
        activeSegmentId: 'cmp_1',
        sessionId: 'cmp_1',
        turn: undefined,
        isLatestTurn: false,
        cards,
      }),
    ).toEqual([])

    // Latest turn with turn=undefined -> highest card.turn wins, deduped by commitmentId keeping newest createdAt
    const latest = selectCompanionTurnTailCards({
      mode: 'companion',
      activeSegmentId: 'cmp_1',
      sessionId: 'cmp_1',
      turn: undefined,
      isLatestTurn: true,
      cards,
    })
    expect(latest.map((c) => c.id)).toEqual(['rcpt_new_b', 'rcpt_new_other'])

    // Explicit opts.turn still matches exact card.turn identically
    const turn1 = selectCompanionTurnTailCards({
      mode: 'companion',
      activeSegmentId: 'cmp_1',
      sessionId: 'cmp_1',
      turn: 1,
      isLatestTurn: false,
      cards,
    })
    expect(turn1.map((c) => c.id)).toEqual(['rcpt_old_turn'])

    // Unturned receipts also deduplicate by commitmentId keeping newest createdAt on latest only
    const unturned = [
      {
        id: 'u1',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        commitmentId: 'cmt_u',
        title: '旧版',
        summary: '每小时',
        status: 'open' as const,
        createdAt: '2026-12-28T00:01:00Z',
      },
      {
        id: 'u2',
        kind: 'commitment_receipt' as const,
        sessionId: 'cmp_1',
        commitmentId: 'cmt_u',
        title: '新版',
        summary: '每 30 分钟',
        status: 'open' as const,
        createdAt: '2026-12-28T00:02:00Z',
      },
    ]
    expect(
      selectCompanionTurnTailCards({
        mode: 'companion',
        activeSegmentId: 'cmp_1',
        sessionId: 'cmp_1',
        turn: undefined,
        isLatestTurn: false,
        cards: unturned,
      }),
    ).toEqual([])
    expect(
      selectCompanionTurnTailCards({
        mode: 'companion',
        activeSegmentId: 'cmp_1',
        sessionId: 'cmp_1',
        turn: undefined,
        isLatestTurn: true,
        cards: unturned,
      }).map((c) => c.id),
    ).toEqual(['u2'])
  })

  it('suppresses technical jargon across header, history ledger, recovery banner, matters drawer, and memory drawer', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')
    const { createCompanionViews } = await import('../src/client/companion-views.js')

    const historyCalls: string[] = []
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(
            createCompanionStateResponse({
              onboarded: true,
              segmentsCount: 2,
              resumedFromDisk: true,
              recoveryError: 'Corrupt zstd frame at offset 128',
            }),
          ),
          { status: 200 },
        )
      }
      if (url.includes('/__dafeiyu/companion/history')) {
        historyCalls.push(url)
        if (url.includes('beforeSegmentSeq=2')) {
          return new Response(
            JSON.stringify({
              messages: [
                {
                  id: 'm_older',
                  segmentSeq: 1,
                  segmentSource: 'm2',
                  role: 'user',
                  text: '早前的消息',
                  time: '2026-12-20T09:00:00Z',
                  seq: 1,
                },
              ],
              hasMore: false,
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            messages: [
              {
                id: 'm_1',
                segmentSeq: 2,
                segmentSource: 'm3',
                role: 'assistant',
                text: '好，我记下来了。',
                time: '2026-12-23T10:00:00Z',
                seq: 5,
              },
            ],
            hasMore: true,
            nextBeforeSegmentSeq: 2,
            nextBeforeSeq: 5,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/recover')) {
        return new Response(JSON.stringify({ ok: true, segment: { id: 'cmp_2' } }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/memories')) {
        return new Response(
          JSON.stringify({
            memories: [
              {
                id: 'mem_jargon_1',
                layer: 'user',
                canonicalKey: 'user:display-name',
                status: 'active',
                title: '称呼',
                summary: '希望叫小鲸',
                content: '希望叫小鲸',
                provenance: [
                  {
                    sourceKind: 'user_edit',
                    sourceRef: 'ui:1',
                    observedAt: '2026-12-23T10:00:00Z',
                    confidence: 1,
                    userConfirmed: true,
                  },
                ],
                createdAt: '2026-12-23T10:00:00Z',
                updatedAt: '2026-12-23T10:00:00Z',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()
    await flushAsync()

    // Check header & calm recovery banner (no raw error trace!)
    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})
    const mainText = miniHost.textOf(miniHost.getTree())
    assertNoForbiddenJargon(mainText, 'companion header & recovery')
    expect(mainText).not.toContain('Corrupt zstd frame')
    expect(mainText).toContain('重新连接对话')

    // Matters alias routes cleanly to Activity tab in the Dot right panel
    store.setActiveDrawer('matters')
    expect(store.getSnapshot().activePanelTab).toBe('activity')
    const mattersText = miniHost.textOf(
      miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0],
    )
    expect(mattersText).toContain('正在跟进')
    assertNoForbiddenJargon(mattersText, 'activity panel')

    // Memory alias routes cleanly to Memory tab in the Dot right panel
    store.setActiveDrawer('memory')
    expect(store.getSnapshot().activePanelTab).toBe('memory')
    await flushAsync()
    const memoryText = miniHost.textOf(
      miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0],
    )
    expect(memoryText).toContain('关于你')
    assertNoForbiddenJargon(memoryText, 'memory panel')
    miniHost.unmount()

    // History ledger & cursor pagination (beforeSegmentSeq + beforeSeq)
    const Views = createCompanionViews(store)
    miniHost.mount(Views, {
      renderSlot: () => miniHost.react.createElement('div', { 'data-chat': 'native' }),
    })
    const ledgerText = miniHost.textOf(miniHost.getTree())
    expect(ledgerText).toContain('好，我记下来了。')
    expect(ledgerText).toContain('查看更早的对话')
    assertNoForbiddenJargon(ledgerText, 'history ledger')

    const loadMoreBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n).includes('查看更早的对话'),
    )[0]!
    await loadMoreBtn.props.onClick()
    await flushAsync()

    expect(historyCalls.some((u) => u.includes('beforeSegmentSeq=2') && u.includes('beforeSeq=5'))).toBe(
      true,
    )
    expect(miniHost.textOf(miniHost.getTree())).toContain('早前的消息')

    miniHost.unmount()
    store.dispose()
  })

  it('lets .dfy-companion-views expand inside DSH [data-conversation-scroll] so chat scrolls while locking only on composer overlay', async () => {
    const stylesSource = await fs.readFile(path.join(process.cwd(), 'src/client/styles.ts'), 'utf8')
    const viewsBlock = stylesSource.match(/\.dfy-companion-views\s*\{[^}]*\}/)?.[0] ?? ''
    const overlayBlock =
      stylesSource.match(
        /\.dfy-companion-views:has\(\[data-conversation-composer-overlay\]\)\s*\{[^}]*\}/,
      )?.[0] ?? ''
    const welcomeBlock = stylesSource.match(/\.dfy-companion-welcome\s*\{[^}]*\}/)?.[0] ?? ''
    const historyBlock = stylesSource.match(/\.dfy-companion-history\s*\{[^}]*\}/)?.[0] ?? ''

    // Inside DSH's [data-conversation-scroll] (.an3WzG_scrollBody), ChatView disables inner scroll
    // (overflow: clip visible) and relies on the outer scrollBody growing vertically. Shrinking or
    // clipping .dfy-companion-views traps messages behind the sticky composer and disables scrolling.
    expect(viewsBlock).toContain('flex: 1 0 auto')
    expect(viewsBlock).toContain('min-height: auto')
    expect(viewsBlock).not.toContain('min-height: 0')
    expect(viewsBlock).not.toContain('overflow: hidden')

    // Match DSH's native overlay rule only when a composer overlay is active
    expect(overlayBlock).toContain('flex: 1 1 0')
    expect(overlayBlock).toContain('min-height: 0')
    expect(overlayBlock).toContain('overflow: hidden')

    expect(welcomeBlock).toContain('overflow-y: auto')
    expect(welcomeBlock).toContain('max-height:')
    expect(welcomeBlock).not.toContain('justify-content: center')

    expect(historyBlock).toContain('overflow-y: auto')
    expect(historyBlock).toContain('max-height:')
    expect(historyBlock).toContain('min-height: 0')
    expect(historyBlock).toContain('flex: 0 1 auto')

    // Verify no literal colors slipped into styles.ts
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\brgba?\s*\(/i)
    expect(stylesSource).not.toMatch(/\bhsla?\s*\(/i)
  })

  it('catches recovery rejection gracefully with calm user feedback and clears feedback on retry success', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    let failRecover = true
    let state = createCompanionStateResponse({
      onboarded: true,
      recoveryError: 'Corrupt zstd frame at offset 99',
    })

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(JSON.stringify(state), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/recover') && init.method === 'POST') {
        if (failRecover) {
          return new Response(
            JSON.stringify({
              error: 'passive_mode',
              code: 'passive_mode',
              message: 'Internal passive lease conflict',
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          )
        }
        state = createCompanionStateResponse({ onboarded: true, activeSegmentId: 'cmp_recovered' })
        return new Response(JSON.stringify({ ok: true, segment: { id: 'cmp_recovered' } }), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })
    await store.refresh()
    await store.refreshCompanionState()

    const Main = createCompanionMain(store, { getOptionalService: () => undefined })
    miniHost.mount(Main, {})

    const findRecoverBtn = () =>
      miniHost.findAll(
        (n) => n.type === 'button' && miniHost.textOf(n).includes('重新连接对话'),
      )[0]!

    // First attempt rejects -> must NOT throw unhandled rejection, must show calm feedback
    expect(() => findRecoverBtn().props.onClick()).not.toThrow()
    await flushAsync()

    const failedText = miniHost.textOf(miniHost.getTree())
    expect(failedText).toContain('刚才没能重新连上')
    expect(failedText).not.toContain('Internal passive lease conflict')
    expect(failedText).not.toContain('Corrupt zstd frame')
    assertNoForbiddenJargon(failedText, 'recovery failure banner')

    // Second attempt succeeds -> banner and failure note disappear cleanly
    failRecover = false
    await findRecoverBtn().props.onClick()
    await flushAsync()

    const recoveredText = miniHost.textOf(miniHost.getTree())
    expect(recoveredText).not.toContain('刚才没能重新连上')
    expect(recoveredText).not.toContain('重新连接对话')

    miniHost.unmount()
    store.dispose()
  })

  it('issues exactly one GET /__dafeiyu/companion/state on init and per 15s poll even when /companion/state resolves before /state', async () => {
    vi.useFakeTimers()
    const { apply, inject } = await import('../src/client/index.js')

    let companionStateCalls = 0
    let resolveStateQueue: Array<(res: Response) => void> = []

    ;(globalThis as any).fetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        companionStateCalls += 1
        // Resolve immediately BEFORE /__dafeiyu/state finishes!
        return new Response(JSON.stringify(createCompanionStateResponse({ onboarded: true })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return await new Promise<Response>((resolve) => {
          resolveStateQueue.push(resolve)
        })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const fake = createFakeClientContext({ declaredInject: inject, locale: 'zh' })
    apply(fake.ctx)

    // Let fast /companion/state settle while /state is still in flight
    await vi.advanceTimersByTimeAsync(0)
    expect(companionStateCalls).toBe(1)

    // Now resolve /state -> must NOT trigger a redundant second /companion/state fetch
    resolveStateQueue.shift()?.(
      new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(companionStateCalls).toBe(1)

    // Advance 15s poll interval -> fast /companion/state resolves, then /state resolves -> still exactly 2 total
    await vi.advanceTimersByTimeAsync(15_000)
    expect(companionStateCalls).toBe(2)

    resolveStateQueue.shift()?.(
      new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(companionStateCalls).toBe(2)

    fake.disposeAll()
  })

  it('guards markCompanionRead() behind document visibility and window focus, and cleans up listeners on unmount', async () => {
    const { apply, inject } = await import('../src/client/index.js')

    let docHidden = true
    let docFocused = false
    const docListeners = new Map<string, Set<() => void>>()
    const winListeners = new Map<string, Set<() => void>>()
    let markReadCalls = 0
    let unread = 2

    const fakeDoc = {
      documentElement: { lang: 'zh-CN' },
      get hidden() {
        return docHidden
      },
      hasFocus: () => docFocused,
      addEventListener(type: string, fn: () => void) {
        let set = docListeners.get(type)
        if (!set) {
          set = new Set()
          docListeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn)
      },
      getElementById: () => null,
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), id: '', textContent: '', remove() {} }),
      head: { appendChild() {} },
    }
    const prevWindow = (globalThis as any).window
    const fakeWin = {
      addEventListener(type: string, fn: () => void) {
        let set = winListeners.get(type)
        if (!set) {
          set = new Set()
          winListeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        winListeners.get(type)?.delete(fn)
      },
    }
    ;(globalThis as any).document = fakeDoc
    ;(globalThis as any).window = fakeWin

    try {
      ;(globalThis as any).fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = String(input)
        if (url.endsWith('/__dafeiyu/companion/state')) {
          return new Response(JSON.stringify(createCompanionStateResponse({ unreadCount: unread })), {
            status: 200,
          })
        }
        if (url.endsWith('/__dafeiyu/companion/mark-read') && init.method === 'POST') {
          markReadCalls += 1
          unread = 0
          return new Response(JSON.stringify({ ok: true, unreadCount: 0 }), { status: 200 })
        }
        if (url.endsWith('/__dafeiyu/state')) {
          return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
        }
        return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
      })

      const fake = createFakeClientContext({ declaredInject: inject, locale: 'zh' })
      apply(fake.ctx)
      await flushAsync()

      const badgeComp = fake.active('sidebar.panellist.trailing', 'dafeiyu')[0]!.component
      const mainComp = fake.active('main').find((r) => r.decl.key === 'dafeiyu')!.component
      miniHost.mount(mainComp, {})
      await flushAsync()

      // Hidden & unfocused -> must NOT mark read
      expect(markReadCalls).toBe(0)
      expect(badgeComp({})?.props?.children).toBe('2')

      // Visible but still unfocused -> must NOT mark read
      docHidden = false
      for (const fn of Array.from(docListeners.get('visibilitychange') ?? [])) fn()
      await flushAsync()
      expect(markReadCalls).toBe(0)

      // Now focused -> marks read once and clears badge
      docFocused = true
      for (const fn of Array.from(winListeners.get('focus') ?? [])) fn()
      await flushAsync()
      expect(markReadCalls).toBe(1)
      expect(badgeComp({})).toBeNull()

      // Unmount removes both listeners cleanly
      miniHost.unmount()
      expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0)
      expect(winListeners.get('focus')?.size ?? 0).toBe(0)

      fake.disposeAll()
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as any).window
      } else {
        ;(globalThis as any).window = prevWindow
      }
    }
  })

  it('displays exact vaultDir on kb_auth cards and keeps legacy archive copy honest with 4-way locale parity', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { DafeiyuApiClient, createDafeiyuClientStore, FALLBACK_EN, FALLBACK_ZH } =
      await import('../src/client/api.js')
    const { createCompanionTurnTail } = await import('../src/client/companion-cards.js')

    const vaultPath = '/workspace/my-wiki-vault'
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(createCompanionStateResponse({ onboarded: true, activeSegmentId: 'cmp_1' })),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
    })
    await store.refresh()
    await store.refreshCompanionState()
    store.setCompanionCards([
      {
        id: 'card_kb_1',
        kind: 'kb_auth',
        sessionId: 'cmp_1',
        turn: 1,
        title: 'Authorize knowledge base writes',
        summary: 'Allow saving candidate notes.',
        status: 'open',
        payload: { vaultDir: vaultPath },
      },
    ])
    const TurnTail = createCompanionTurnTail(store)
    const tree = TurnTail({ sessionId: 'cmp_1', turn: 1 })
    expect(tree).not.toBeNull()
    expect(miniHost.textOf(tree)).toContain(vaultPath)
    store.dispose()

    const enJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'locale/en.json'), 'utf8'))
    const zhJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'locale/zh.json'), 'utf8'))
    for (const key of ['legacyWorkspaceArchive', 'legacyWorkspaceArchived'] as const) {
      const fullKey = `companion.drawers.${key}`
      expect(enJson.companion.drawers[key]).toBe(FALLBACK_EN[fullKey])
      expect(zhJson.companion.drawers[key]).toBe(FALLBACK_ZH[fullKey])
      expect(enJson.companion.drawers[key].toLowerCase()).toContain('local files')
      expect(zhJson.companion.drawers[key]).toContain('本地文件')
      assertNoForbiddenJargon(enJson.companion.drawers[key], fullKey)
      assertNoForbiddenJargon(zhJson.companion.drawers[key], fullKey)
    }
  })

  it('Review Focus #5: enforces zero literal colors, zero CSS-module hashes, zero pet refs, safe native chat selectors, and reduced-motion guard in styles.ts', async () => {
    const stylesSource = await fs.readFile(path.join(process.cwd(), 'src/client/styles.ts'), 'utf8')

    // Zero literal colors anywhere in styles.ts (rules or comments)
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\brgba?\s*\(/i)
    expect(stylesSource).not.toMatch(/\bhsla?\s*\(/i)

    // Zero Harness CSS-module hash selectors (e.g. .V4vHZW_foo, .an3WzG_scrollBody)
    expect(stylesSource).not.toMatch(/\.[A-Za-z0-9]{6}_/)

    // Zero third-party desktop pet selectors or references
    expect(stylesSource).not.toMatch(/\b(clawd|shimeji|tamagotchi|live2d|desktop[-_]?pet)\b/i)

    // 3-column Dot layout & drag resizer & panel width token & drawer overlay
    const mainBlock = stylesSource.match(/\.dfy-companion-main\s*\{[^}]*\}/)?.[0] ?? ''
    expect(mainBlock).toContain('display: flex')
    expect(mainBlock).toContain('flex-direction: row')
    expect(stylesSource).toMatch(/\.dfy-companion-stage\s*\{[^}]*flex:\s*1 1 auto/)
    expect(stylesSource).toMatch(/\.dfy-companion-resizer\s*\{[^}]*cursor:\s*col-resize/)
    expect(stylesSource).toMatch(
      /\.dfy-companion-panel\s*\{[^}]*width:\s*var\(--dfy-panel-width,\s*340px\)/,
    )
    expect(stylesSource).toMatch(/\[data-panel-mode="drawer"\]\s+\.dfy-companion-panel\s*\{/)
    expect(stylesSource).toMatch(
      /\.dfy-companion-drawer-backdrop\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--dsw-alias-bg-layer-1\)\s*48%,\s*transparent\);[^}]*backdrop-filter:\s*blur\(2px\)/,
    )

    // Preserved .dfy-companion-views scroll contract
    expect(stylesSource).toMatch(
      /\.dfy-companion-views\s*\{[^}]*flex:\s*1 0 auto;[^}]*min-height:\s*auto;/,
    )
    expect(stylesSource).toMatch(
      /\.dfy-companion-views:has\(\[data-conversation-composer-overlay\]\)\s*\{[^}]*overflow:\s*hidden;/,
    )

    // Scoped native chat progressive enhancement selectors
    const userBubbleBlock =
      stylesSource.match(
        /\[data-dfy-companion-main\]\s+\[data-chat-flow-kind="user"\]\s+\[data-message-bubble\]\s*\{[^}]*\}/,
      )?.[0] ?? ''
    expect(userBubbleBlock).toContain('border-radius: 18px')
    expect(userBubbleBlock).toContain('max-width: 100%')
    expect(userBubbleBlock).not.toContain('max-width: 80%')
    expect(stylesSource).toContain(
      '[data-dfy-companion-main] [data-chat-group-part="response"]:not(:has(pre, table, ul, ol, h1, h2, h3, blockquote, p + p + p))',
    )
    const activeTabBlock =
      stylesSource.match(/\.dfy-companion-tab--active\s*\{[^}]*\}/)?.[0] ?? ''
    expect(activeTabBlock).toContain('background: var(--dsw-alias-bg-module-platform)')
    expect(activeTabBlock).toContain('box-shadow: none')
    expect(activeTabBlock).toContain('font-weight: 600')

    // Quiet chrome folding keeps running, expanded, errors, max-tokens, overlays, and alerts visible
    expect(stylesSource).toMatch(
      /\[data-dfy-quiet-chrome="true"\]\s+\[data-composer-stat\]\s*\{\s*display:\s*none;/,
    )
    const turnProcessSelector =
      '[data-dfy-quiet-chrome="true"] [data-chat-flow-kind="turn-process"]:not(:has('
    const tpIdx = stylesSource.indexOf(turnProcessSelector)
    expect(tpIdx).toBeGreaterThan(-1)
    const tpHeader = stylesSource.slice(tpIdx, stylesSource.indexOf('{', tpIdx))
    for (const excluded of [
      '[data-chat-running]',
      '[aria-expanded="true"]',
      '[data-chat-flow-kind="turn-error"]',
      '[data-chat-flow-kind="turn-max-tokens"]',
      '[data-conversation-composer-overlay]',
      '[role="alert"]',
    ]) {
      expect(tpHeader, `quiet-chrome turn-process must exclude ${excluded}`).toContain(excluded)
    }
    const selfNotIdx = tpHeader.indexOf(')):not(')
    expect(selfNotIdx, 'quiet-chrome turn-process must also chain self-attribute :not(...) exclusions').toBeGreaterThan(-1)
    const selfNotClause = tpHeader.slice(selfNotIdx + 2)
    for (const excluded of [
      '[data-chat-running]',
      '[aria-expanded="true"]',
      '[role="alert"]',
      '[data-chat-flow-kind="turn-error"]',
      '[data-chat-flow-kind="turn-max-tokens"]',
      '[data-conversation-composer-overlay]',
    ]) {
      expect(selfNotClause, `quiet-chrome turn-process self :not() must exclude ${excluded}`).toContain(excluded)
    }

    // Core Dot UI selectors from Tasks 10–12 must be styled
    for (const selector of [
      '.dfy-companion-stage-bar',
      '.dfy-companion-more-btn',
      '.dfy-companion-menu',
      '.dfy-companion-panel-toggle',
      '.dfy-companion-toggle-dot',
      '.dfy-companion-avatar-img',
      '.dfy-companion-panel-status-dot',
      '.dfy-companion-tabs',
      '.dfy-companion-tab--active',
      '.dfy-companion-tab-dot',
      '.dfy-activity-row',
      '.dfy-activity-timeline-item',
      '.dfy-activity-undo-toast',
      '.dfy-memory-row',
      '.dfy-memory-row-actions',
      '.dfy-memory-distill-modal',
      '.dfy-custom-row',
      '.dfy-custom-pills',
      '.dfy-custom-pill--active',
      '.dfy-custom-stepper',
      '.dfy-custom-saved-badge',
      '.dfy-custom-advanced',
      '.dfy-companion-receipt-pill',
      '.dfy-companion-turn-card--light',
    ]) {
      expect(stylesSource, `styles.ts should define ${selector}`).toContain(selector)
    }

    // Whale breathing animation exists and is disabled under prefers-reduced-motion: reduce
    expect(stylesSource).toContain('@keyframes dfy-whale-breathe')
    const reducedMotionMatch = stylesSource.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    )
    expect(reducedMotionMatch).not.toBeNull()
    expect(reducedMotionMatch![1]).toContain('.dfy-companion-avatar-img')
    expect(reducedMotionMatch![1]).toContain('animation: none')
  })

  it('Fix R1: lifts distill modal above drawer stacking context, stops reduced-motion working dot pulse, and restores stepper focus-within ring', async () => {
    const stylesSource = await fs.readFile(path.join(process.cwd(), 'src/client/styles.ts'), 'utf8')

    // 1. .dfy-memory-distill-backdrop uses z-index: 1000 and drawer elevates stacking context when modal is open
    const distillBackdropBlock =
      stylesSource.match(/\.dfy-memory-distill-backdrop\s*\{[^}]*position:\s*fixed[^}]*\}/)?.[0] ??
      ''
    expect(distillBackdropBlock).toMatch(/z-index:\s*1000\b/)
    expect(distillBackdropBlock).not.toMatch(/z-index:\s*60\b/)
    expect(stylesSource).toMatch(
      /\[data-panel-mode="drawer"\]\s+\.dfy-companion-panel:has\(\.dfy-memory-distill-backdrop\)\s*\{[^}]*z-index:\s*1000\b/,
    )

    // 2. prefers-reduced-motion matches full (0,3,0) working status dot selector
    const reducedMotionMatch = stylesSource.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    )
    expect(reducedMotionMatch).not.toBeNull()
    expect(reducedMotionMatch![1]).toContain(
      '.dfy-companion-panel-status[data-status-tone="working"] .dfy-companion-panel-status-dot',
    )
    expect(reducedMotionMatch![1]).toContain('animation: none')

    // 3. .dfy-custom-stepper:focus-within provides a visible token-based focus indicator
    const stepperFocusBlock =
      stylesSource.match(/\.dfy-custom-stepper:focus-within\s*\{[^}]*\}/)?.[0] ?? ''
    expect(stepperFocusBlock).toContain('var(--dsw-alias-state-business-primary)')
    expect(stepperFocusBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i)
  })

  it('Review Focus #5: degrades cleanly when conversation.content renders plain DOM with zero data-* attributes', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const sessionHandle = {
      id: 'cmp_plain',
      isRunning: false,
      cancel: vi.fn(),
      release: vi.fn(),
    }
    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(
            createCompanionStateResponse({ onboarded: true, activeSegmentId: 'cmp_plain' }),
          ),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(
          JSON.stringify({
            followUps: [],
            standaloneMatters: [],
            globalCheck: { enabled: false, notifiedToday: 0, dailyMessageCap: 5 },
            timelineGroups: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/memories')) {
        return new Response(JSON.stringify({ memories: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/cards')) {
        return new Response(JSON.stringify({ cards: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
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

    const PlainSessionProvider = (p: any) =>
      miniHost.react.createElement('div', null, p.children)

    // Plain mock conversation.content containing ZERO data-* attributes
    const renderPlainSlot = () =>
      miniHost.react.createElement(
        'section',
        null,
        miniHost.react.createElement('article', null, miniHost.react.createElement('p', null, '你好，普通结构消息')),
        miniHost.react.createElement('div', null, miniHost.react.createElement('textarea', null)),
      )

    expect(() => {
      miniHost.mount(Main, {
        SessionProvider: PlainSessionProvider,
        renderSlot: renderPlainSlot,
      })
    }).not.toThrow()
    await flushAsync()

    const renderedText = miniHost.textOf(miniHost.getTree())
    expect(renderedText).toContain('你好，普通结构消息')
    expect(miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')).toHaveLength(1)

    miniHost.unmount()
    store.dispose()
  })

  it('verifies 4-way locale parity across all companion.* keys and zero FORBIDDEN_COPY across all 3 default Dot views', async () => {
    const fsSync = await import('node:fs')
    const { DafeiyuApiClient, createDafeiyuClientStore, FALLBACK_EN, FALLBACK_ZH } =
      await import('../src/client/api.js')
    const { createCompanionMain } = await import('../src/client/companion-main.js')

    const enJson = JSON.parse(
      fsSync.readFileSync(path.resolve(process.cwd(), 'locale/en.json'), 'utf8'),
    )
    const zhJson = JSON.parse(
      fsSync.readFileSync(path.resolve(process.cwd(), 'locale/zh.json'), 'utf8'),
    )

    function flattenKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const nextKey = prefix ? `${prefix}.${k}` : k
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          Object.assign(out, flattenKeys(v as Record<string, unknown>, nextKey))
        } else {
          out[nextKey] = String(v)
        }
      }
      return out
    }

    const enCompanion = flattenKeys(enJson.companion, 'companion')
    const zhCompanion = flattenKeys(zhJson.companion, 'companion')
    const fbEnCompanion = Object.fromEntries(
      Object.entries(FALLBACK_EN).filter(([k]) => k.startsWith('companion.')),
    )
    const fbZhCompanion = Object.fromEntries(
      Object.entries(FALLBACK_ZH).filter(([k]) => k.startsWith('companion.')),
    )

    const allKeys = Array.from(
      new Set([
        ...Object.keys(enCompanion),
        ...Object.keys(zhCompanion),
        ...Object.keys(fbEnCompanion),
        ...Object.keys(fbZhCompanion),
      ]),
    ).sort()
    expect(allKeys.length).toBeGreaterThan(250)

    for (const key of allKeys) {
      expect(enCompanion[key], `en.json missing ${key}`).toBeDefined()
      expect(zhCompanion[key], `zh.json missing ${key}`).toBeDefined()
      expect(fbEnCompanion[key], `FALLBACK_EN parity mismatch for ${key}`).toBe(enCompanion[key])
      expect(fbZhCompanion[key], `FALLBACK_ZH parity mismatch for ${key}`).toBe(zhCompanion[key])
    }

    // Check zero FORBIDDEN_COPY across all 3 default rendered Dot panel views (outside collapsed <details>)
    const EXTENDED_FORBIDDEN = [
      ...FORBIDDEN_JARGON,
      '本地预筛',
      'AgentKB',
      'Jaccard',
      'SHA-256',
      'Stage',
      'Tier',
    ]

    function textExcludingDetails(node: any): string {
      if (node === null || node === undefined || typeof node === 'boolean') return ''
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (Array.isArray(node)) return node.map(textExcludingDetails).join('')
      if (node.type === 'details') return ''
      return textExcludingDetails(node.props?.children)
    }

    const fetchStub = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify(createCompanionStateResponse({ onboarded: true })),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view')) {
        return new Response(
          JSON.stringify({
            followUps: [
              {
                id: 'cmt_1',
                kind: 'commitment',
                title: '关注 PR 合并状态',
                status: 'active',
                scopeLabel: 'dsh-dafeiyu',
                conditionSummary: '出现新评论时提醒',
                checkIntervalMinutes: 30,
                lastSilentReason: 'no_change',
              },
            ],
            standaloneMatters: [],
            globalCheck: { enabled: false, notifiedToday: 0, dailyMessageCap: 5 },
            timelineGroups: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/memories')) {
        return new Response(JSON.stringify({ memories: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/companion/cards')) {
        return new Response(JSON.stringify({ cards: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createLegacyBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 })
    })

    for (const localeCode of ['zh', 'en'] as const) {
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: localeCode },
      })
      await store.refresh()
      await store.refreshCompanionState()
      const Main = createCompanionMain(store, { getOptionalService: () => undefined })
      miniHost.mount(Main, {})
      await flushAsync()

      for (const tabId of ['activity', 'memory', 'custom'] as const) {
        const tabBtn = miniHost.findAll(
          (n) => n.type === 'button' && n.props?.['data-tab'] === tabId,
        )[0]!
        tabBtn.props.onClick()
        await flushAsync()
        const panelNode = miniHost.findAll((n) => n.props?.className === 'dfy-companion-panel')[0]!
        const visibleText = textExcludingDetails(panelNode)
        for (const term of EXTENDED_FORBIDDEN) {
          expect(
            visibleText,
            `Forbidden copy "${term}" leaked in ${localeCode}/${tabId} default view`,
          ).not.toContain(term)
        }
      }

      miniHost.unmount()
      store.dispose()
    }
  })
})
