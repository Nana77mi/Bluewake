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

  const react = {
    Fragment: Symbol('Fragment'),
    isValidElement(node: unknown): boolean {
      return Boolean(node && typeof node === 'object' && 'type' in (node as any) && 'props' in (node as any))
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

  function expandNode(node: any): any {
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      return expandNode(node.type(node.props ?? {}))
    }
    return node
  }

  function findAll(predicate: (node: any) => boolean, node: any = latestTree, out: any[] = []): any[] {
    const resolved = expandNode(node)
    if (!resolved || typeof resolved !== 'object') return out
    if (predicate(resolved)) out.push(resolved)
    const children = resolved.props?.children
    if (Array.isArray(children)) {
      for (const child of children) findAll(predicate, child, out)
    } else if (children) {
      findAll(predicate, children, out)
    }
    return out
  }

  function textOf(node: any): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    const resolved = expandNode(node)
    if (resolved && typeof resolved === 'object') {
      return textOf(resolved.props?.children)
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

function createBootstrap(overrides?: Record<string, unknown>) {
  const seg = {
    id: 's1',
    seq: 1,
    sessionId: 'sess_dfy_1',
    status: 'active',
    createdAt: '2026-12-16T00:00:00Z',
    compactionCount: 0,
    turnCount: 0,
    ...(overrides?.activeSegment as Record<string, unknown> | undefined),
  }
  return {
    onboarded: true,
    activeSegment: seg,
    segments: (overrides?.segments as any[]) ?? [seg],
    counts: {
      totalTasks: 0,
      activeTasks: 0,
      runningTasks: 0,
      candidateTasks: 0,
      waitingHumanTasks: 0,
      openAttention: 0,
      byStatus: {},
    },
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
      ...(overrides?.lease as Record<string, unknown> | undefined),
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
      ...(overrides?.settings as Record<string, unknown> | undefined),
    },
    ...(overrides && 'onboarded' in overrides ? { onboarded: overrides.onboarded } : {}),
  }
}

function flattenLocaleKeys(obj: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`Expected locale object at "${prefix || '<root>'}"`)
  }
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      out.set(fullKey, value)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [nestedKey, nestedVal] of flattenLocaleKeys(value, fullKey)) {
        out.set(nestedKey, nestedVal)
      }
    }
  }
  return out
}

async function flushAsync(ticks = 16): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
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
})

describe('M2 Task 9: Client API, 4-Way Locales, Hero Slots, 0-Turn CTA, Onboarding & Grid TasksView', () => {
  it('DafeiyuApiClient supports PUT/DELETE with X-Dafeiyu-CSRF: 1, omits Content-Type on body-less DELETE, and covers M2 routes', async () => {
    const { DafeiyuApiClient } = await import('../src/client/api.js')

    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: unknown }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
        body: init.body,
      })

      if (url.endsWith('/__dafeiyu/recaps/2026-12-16/regenerate')) {
        return new Response(
          JSON.stringify({
            error: 'recap_user_edited',
            code: 'recap_user_edited',
            message: 'Recap was edited by user',
            date: '2026-12-16',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const api: any = new DafeiyuApiClient(fetchStub as any)

    expect(typeof api.put).toBe('function')
    expect(typeof api.delete).toBe('function')

    await api.put('/recaps/2026-12-16', { markdown: '# Edited' })
    expect(calls[0]).toMatchObject({
      url: '/__dafeiyu/recaps/2026-12-16',
      method: 'PUT',
      headers: {
        'X-Dafeiyu-CSRF': '1',
        'Content-Type': 'application/json',
      },
    })
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ markdown: '# Edited' })

    // Body-less DELETE MUST send X-Dafeiyu-CSRF: 1 and OMIT Content-Type
    await api.delete('/watchers/dot-companion')
    expect(calls[1]!.url).toBe('/__dafeiyu/watchers/dot-companion')
    expect(calls[1]!.method).toBe('DELETE')
    expect(calls[1]!.headers['X-Dafeiyu-CSRF']).toBe('1')
    expect(calls[1]!.headers['Content-Type']).toBeUndefined()
    expect(calls[1]!.body).toBeUndefined()

    // Typed M2 methods
    await api.listSources()
    await api.scanSources({ sourceIds: ['dsh'] })
    await api.enableProactive({ sources: ['dsh', 'agy', 'codex'], greet: true })
    await api.greetSteward({ scan: true })
    await api.listEngines()
    await api.listTemplates()
    await api.listWatchers()
    await api.getWatcher('dot-companion')
    await api.createWatcher({ name: 'Custom watcher' })
    await api.updateWatcher('dot-companion', { mode: 'observe' })
    await api.deleteWatcher('custom-1')
    await api.runWatcher('dot-companion', { force: true })
    await api.listWatcherRuns('dot-companion', 10)
    await api.listRecaps()
    await api.readRecap('2026-12-16')
    await api.saveRecapEdit('2026-12-16', '# Updated')
    await api.exportRecap('2026-12-16', { connectionId: 'md-1' })
    await api.listSinks()
    await api.listSinkConnections()
    await api.createSinkConnection({ sinkId: 'webhook', label: 'Hook', config: { url: 'https://example.com' } })
    await api.updateSinkConnection('conn-1', { enabled: false })
    await api.deleteSinkConnection('conn-1')
    await api.getBudget()
    await api.dismissCandidate('tc_1', 'duplicate suggestion')

    const deleteWatcherCall = calls.find((c) => c.url === '/__dafeiyu/watchers/custom-1' && c.method === 'DELETE')
    expect(deleteWatcherCall).toBeDefined()
    expect(deleteWatcherCall!.headers['X-Dafeiyu-CSRF']).toBe('1')
    expect(deleteWatcherCall!.headers['Content-Type']).toBeUndefined()

    const dismissCall = calls.find((c) => c.url === '/__dafeiyu/tasks/tc_1/dismiss')
    expect(dismissCall).toBeDefined()
    expect(JSON.parse(String(dismissCall!.body))).toEqual({ reason: 'duplicate suggestion' })

    const saveEditCalls = calls.filter(
      (c) => c.url === '/__dafeiyu/recaps/2026-12-16' && c.method === 'PUT',
    )
    expect(saveEditCalls).toHaveLength(2)
    expect(JSON.parse(String(saveEditCalls[1]!.body))).toEqual({ markdown: '# Updated' })

    await expect(api.regenerateRecap('2026-12-16')).rejects.toMatchObject({
      name: 'DafeiyuApiError',
      status: 409,
      code: 'recap_user_edited',
      date: '2026-12-16',
    })
  })

  it('enforces 100% 4-way key parity between locale/en.json, locale/zh.json, FALLBACK_EN, and FALLBACK_ZH', async () => {
    const { FALLBACK_EN, FALLBACK_ZH } = await import('../src/client/api.js')
    const root = process.cwd()
    const enJson = JSON.parse(await fs.readFile(path.join(root, 'locale/en.json'), 'utf8'))
    const zhJson = JSON.parse(await fs.readFile(path.join(root, 'locale/zh.json'), 'utf8'))

    const enFileMap = flattenLocaleKeys(enJson)
    const zhFileMap = flattenLocaleKeys(zhJson)

    const enFileKeys = [...enFileMap.keys()].sort()
    const zhFileKeys = [...zhFileMap.keys()].sort()
    const fbEnKeys = Object.keys(FALLBACK_EN).sort()
    const fbZhKeys = Object.keys(FALLBACK_ZH).sort()

    expect(enFileKeys).toEqual(zhFileKeys)
    expect(fbEnKeys).toEqual(enFileKeys)
    expect(fbZhKeys).toEqual(zhFileKeys)

    // Required M2 keys for Task 9 and Task 10
    for (const reqKey of [
      'tabs.watchers',
      'tabs.recaps',
      'segmentBar.proactiveCtaButton',
      'onboarding.sourcesTitle',
      'tasks.actions.scanNow',
      'tasks.actions.inspectNow',
      'tasks.externalSandboxBadge',
      'watchers.title',
      'recaps.title',
      'settings.proactiveTitle',
      'settings.sinksTitle',
      'settings.budgetTitle',
    ]) {
      expect(FALLBACK_EN[reqKey]).toBeTruthy()
      expect(FALLBACK_ZH[reqKey]).toBeTruthy()
      expect(enFileMap.get(reqKey)).toBe(FALLBACK_EN[reqKey])
      expect(zhFileMap.get(reqKey)).toBe(FALLBACK_ZH[reqKey])
    }
    expect(FALLBACK_EN['tabs.watchers']).toBe('Watchers')
    expect(FALLBACK_ZH['tabs.watchers']).toBe('全天候分身')
    expect(FALLBACK_EN['tabs.recaps']).toBe('Recaps')
    expect(FALLBACK_ZH['tabs.recaps']).toBe('复盘')
  })

  it('renders TasksView in 「刷过的视频」 grid layout with filters, 外部沙箱 badge, scan/inspect split, and detail modal accept/dismiss', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createTasksView } = await import('../src/client/tasks-view.js')

    let tasks: any[] = [
      {
        id: 'tc_cand_codex',
        title: 'Investigate Codex test flake',
        description: 'Run isolated test verification in external Codex sandbox',
        status: 'candidate',
        priority: 'high',
        engine: 'codex',
        origin: 'watcher',
        sourceRef: 'codex:sess-42',
        isCandidate: true,
        followUpCount: 0,
        progressNote: 'Found flaky assertion in worker spec',
        createdAt: '2026-12-16T01:00:00Z',
        updatedAt: '2026-12-16T02:00:00Z',
        tags: [],
      },
      {
        id: 'tc_cand_accept',
        title: 'Accept me candidate',
        description: 'Should move to todo on accept',
        status: 'candidate',
        priority: 'normal',
        engine: 'dsh',
        origin: 'watcher',
        isCandidate: true,
        followUpCount: 0,
        createdAt: '2026-12-16T01:00:00Z',
        updatedAt: '2026-12-16T01:30:00Z',
        tags: [],
      },
      {
        id: 'tc_active_agy',
        title: 'Inspect AGY build logs',
        description: 'Check recent build output',
        status: 'running',
        priority: 'normal',
        engine: 'agy',
        origin: 'history_extracted',
        sourceRef: 'agy:conv-7',
        isCandidate: false,
        followUpCount: 0,
        createdAt: '2026-12-16T01:00:00Z',
        updatedAt: '2026-12-16T03:00:00Z',
        tags: [],
      },
      {
        id: 'tc_done_dsh',
        title: 'Summarize DSH session notes',
        description: 'Wrap up notes',
        status: 'done',
        priority: 'low',
        engine: 'dsh',
        origin: 'manual',
        isCandidate: false,
        followUpCount: 0,
        createdAt: '2026-12-16T01:00:00Z',
        updatedAt: '2026-12-16T04:00:00Z',
        tags: [],
      },
    ]

    const apiCalls: Array<{ url: string; method: string; body?: unknown }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      apiCalls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined })

      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap({ settings: { enabledSources: { dsh: true } } })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/tasks')) {
        return new Response(JSON.stringify({ tasks }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sources/scan') && method === 'POST') {
        return new Response(
          JSON.stringify({
            count: 2,
            items: [],
            bySource: { dsh: { collected: 3, written: 2, deduplicated: 1 } },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/watchers/dot-companion/run') && method === 'POST') {
        return new Response(
          JSON.stringify({
            envelope: { runId: 'run_w1', watcherId: 'dot-companion', status: 'ok', summary: 'Found 1 card' },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_cand_accept/accept') && method === 'POST') {
        tasks = tasks.map((c) => (c.id === 'tc_cand_accept' ? { ...c, status: 'todo', isCandidate: false } : c))
        return new Response(JSON.stringify({ card: tasks.find((c) => c.id === 'tc_cand_accept') }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_cand_codex/dismiss') && method === 'POST') {
        tasks = tasks.filter((c) => c.id !== 'tc_cand_codex')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.endsWith('/runs')) {
        return new Response(JSON.stringify({ runs: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const TasksView = createTasksView(store)
    miniHost.mount(TasksView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    // Grid layout rendered
    const grids = miniHost.findAll((n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-task-grid'))
    expect(grids).toHaveLength(1)

    const isTaskCardTile = (n: any) =>
      n.type === 'article' && n.props?.className === 'dfy-task-card'

    // 4 cards in grid, with no nested buttons inside .dfy-task-card
    const cards = miniHost.findAll(isTaskCardTile)
    expect(cards).toHaveLength(4)
    for (const c of cards) {
      expect(c.props.role).toBe('button')
      expect(c.props.tabIndex).toBe(0)
      const nestedButtons = miniHost.findAll((n) => n.type === 'button', c)
      expect(nestedButtons).toHaveLength(0)
    }

    // External sandbox badge rendered on codex & agy cards, not on dsh card
    expect(miniHost.textOf(cards[0])).toContain('External sandbox')
    expect(miniHost.textOf(cards[2])).toContain('External sandbox')
    expect(miniHost.textOf(cards[3])).not.toContain('External sandbox')

    // Count summary shows "4 items"
    const countNode = miniHost.findAll((n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-tasks-count'))[0]
    expect(miniHost.textOf(countNode)).toContain('4')

    // Filter by status pill: Candidates -> 2 cards
    const candTab = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Candidates')[0]!
    candTab.props.onClick()
    expect(miniHost.findAll(isTaskCardTile)).toHaveLength(2)

    // Back to All, filter by source AGY -> 1 card
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'All')[0]!.props.onClick()
    const agyBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'AGY')[0]!
    agyBtn.props.onClick()
    const agyCards = miniHost.findAll(isTaskCardTile)
    expect(agyCards).toHaveLength(1)
    expect(miniHost.textOf(agyCards[0])).toContain('Inspect AGY build logs')

    // Reset source to All Sources, filter by High priority -> 1 card
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'All')[1]!.props.onClick()
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'High')[0]!.props.onClick()
    const highCards = miniHost.findAll(isTaskCardTile)
    expect(highCards).toHaveLength(1)
    expect(miniHost.textOf(highCards[0])).toContain('Investigate Codex test flake')

    // Toggle High priority back off -> 4 cards again
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'High')[0]!.props.onClick()
    expect(miniHost.findAll(isTaskCardTile)).toHaveLength(4)

    // Scan now -> calls POST /__dafeiyu/sources/scan (NOT watchers/run)
    const scanBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Scan now')[0]!
    await scanBtn.props.onClick()
    await flushAsync()
    expect(apiCalls.some((c) => c.url === '/__dafeiyu/sources/scan' && c.method === 'POST')).toBe(true)

    // Inspect now -> calls POST /__dafeiyu/watchers/dot-companion/run
    const inspectBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Inspect now')[0]!
    await inspectBtn.props.onClick()
    await flushAsync()
    expect(apiCalls.some((c) => c.url === '/__dafeiyu/watchers/dot-companion/run' && c.method === 'POST')).toBe(true)

    // Open candidate card via keyboard Enter -> opens .dfy-modal detail dialog -> Dismiss with reason
    const findCurrentModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]

    const candCard = miniHost.findAll(isTaskCardTile)[0]!
    candCard.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await flushAsync()
    const modal = findCurrentModal()
    expect(modal).toBeDefined()
    expect(miniHost.textOf(modal)).toContain('Run isolated test verification in external Codex sandbox')

    // Fill optional dismiss reason and click Ignore & stop suggesting (re-query modal after state update!)
    const reasonInput = miniHost.findAll((n) => n.type === 'input', modal)[0]!
    reasonInput.props.onChange({ target: { value: 'Not relevant right now' } })
    const updatedModal = findCurrentModal()!
    const dismissBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n) === 'Ignore & stop suggesting',
      updatedModal,
    )[0]!
    await dismissBtn.props.onClick()
    await flushAsync()

    const dismissReq = apiCalls.find((c) => c.url === '/__dafeiyu/tasks/tc_cand_codex/dismiss')
    expect(dismissReq?.body).toEqual({ reason: 'Not relevant right now' })
    expect(findCurrentModal()).toBeUndefined()

    // Open second candidate card and Accept -> moves from candidate to todo
    const secondCandCard = miniHost.findAll(isTaskCardTile)[0]!
    secondCandCard.props.onClick()
    await flushAsync()
    const acceptModal = findCurrentModal()!
    const acceptBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n) === 'Accept',
      acceptModal,
    )[0]!
    await acceptBtn.props.onClick()
    await flushAsync()
    expect(apiCalls.some((c) => c.url === '/__dafeiyu/tasks/tc_cand_accept/accept' && c.method === 'POST')).toBe(true)
    expect(miniHost.textOf(findCurrentModal())).toContain('To do')

    // Remaining cards count = 3
    expect(miniHost.findAll(isTaskCardTile)).toHaveLength(3)

    miniHost.unmount()
    store.dispose()
  })

  it('SegmentBar renders 0-turn CTA when turnCount === 0 and enabledSources is empty, and hides after dismiss, turnCount > 0, or enabling a source', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createSegmentBar } = await import('../src/client/segment-bar.js')

    let currentBootstrap = createBootstrap()
    const enableCalls: unknown[] = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(currentBootstrap), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sources/enable-proactive') && init.method === 'POST') {
        enableCalls.push(JSON.parse(String(init.body)))
        currentBootstrap = createBootstrap({
          settings: { enabledSources: { dsh: true, agy: true, codex: true }, proactive: { enabled: true } },
        })
        return new Response(
          JSON.stringify({ settings: currentBootstrap.settings, watcher: null }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    // Case 1: turnCount === 0 & enabledSources === {} -> CTA shown; clicking Enable triggers enableProactive & hides bar
    {
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'en' },
        initialSessionId: 'sess_dfy_1',
      })
      await store.refresh()
      const SegmentBar = createSegmentBar(store)
      miniHost.mount(SegmentBar as any, { sessionId: 'sess_dfy_1' })
      await flushAsync()

      const enableBtn = miniHost.findAll(
        (n) => n.type === 'button' && miniHost.textOf(n).includes('Enable DSH / AGY / Codex'),
      )[0]
      expect(enableBtn).toBeDefined()

      await enableBtn!.props.onClick()
      await flushAsync()
      expect(enableCalls).toEqual([{ sources: ['dsh', 'agy', 'codex'], greet: true }])
      expect(miniHost.getTree()).toBeNull()
      miniHost.unmount()
      store.dispose()
    }

    // Case 2: Dismissing hides CTA for current session
    {
      currentBootstrap = createBootstrap()
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'en' },
        initialSessionId: 'sess_dfy_1',
      })
      await store.refresh()
      const SegmentBar = createSegmentBar(store)
      miniHost.mount(SegmentBar as any, { sessionId: 'sess_dfy_1' })
      await flushAsync()

      const dismissBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Not now')[0]!
      dismissBtn.props.onClick()
      expect(miniHost.getTree()).toBeNull()
      miniHost.unmount()
      store.dispose()
    }

    // Case 3: turnCount >= 1 -> returns null
    {
      currentBootstrap = createBootstrap({ activeSegment: { turnCount: 1 } })
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'en' },
        initialSessionId: 'sess_dfy_1',
      })
      await store.refresh()
      const SegmentBar = createSegmentBar(store)
      miniHost.mount(SegmentBar as any, { sessionId: 'sess_dfy_1' })
      await flushAsync()
      expect(miniHost.getTree()).toBeNull()
      miniHost.unmount()
      store.dispose()
    }

    // Case 4: any source enabled -> returns null even when turnCount === 0
    {
      currentBootstrap = createBootstrap({ settings: { enabledSources: { codex: true } } })
      const store = createDafeiyuClientStore({
        api: new DafeiyuApiClient(fetchStub as any),
        locale: { current: 'en' },
        initialSessionId: 'sess_dfy_1',
      })
      await store.refresh()
      const SegmentBar = createSegmentBar(store)
      miniHost.mount(SegmentBar as any, { sessionId: 'sess_dfy_1' })
      await flushAsync()
      expect(miniHost.getTree()).toBeNull()
      miniHost.unmount()
      store.dispose()
    }
  })

  it('registers hero brand mark and headline slots with priority: -10 strictly on Steward sessions and omits children', async () => {
    const { apply, inject } = await import('../src/client/index.js')

    const fetchStub = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      return new Response(JSON.stringify({ tasks: [], items: [] }), { status: 200 })
    })
    ;(globalThis as any).fetch = fetchStub

    const registrations: Array<{ decl: any; component: any; disposed: boolean }> = []
    const sessionListeners = new Set<() => void>()
    const localeListeners = new Set<() => void>()
    let currentSessionId = 'sess_ordinary'
    let activeLocale = 'en'

    const ctx: any = {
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
      layout: { selectPanel() {} },
      locale: {
        getSnapshot: () => ({ active: activeLocale, revision: 0 }),
        subscribe(fn: () => void) {
          localeListeners.add(fn)
          return () => localeListeners.delete(fn)
        },
        register: () => () => {},
      },
      uiWorkspace: {
        openSession() {},
        getCurrentSessionId: () => currentSessionId,
        subscribe(fn: () => void) {
          sessionListeners.add(fn)
          return () => sessionListeners.delete(fn)
        },
      },
      effect(fn: () => (() => void) | void) {
        fn()
      },
    }

    expect(inject).toContain('slots')
    apply(ctx)
    await flushAsync()

    const activeBySlot = (name: string) => registrations.filter((r) => !r.disposed && r.decl.name === name)

    // Ordinary session -> zero hero slots
    expect(activeBySlot('conversation.hero.brand.mark')).toHaveLength(0)
    expect(activeBySlot('conversation.hero.headline')).toHaveLength(0)

    // Switch to Steward session -> both hero slots registered with priority: -10
    currentSessionId = 'sess_dfy_1'
    for (const fn of sessionListeners) fn()
    await flushAsync()

    const brandReg = activeBySlot('conversation.hero.brand.mark')
    const headlineReg = activeBySlot('conversation.hero.headline')
    expect(brandReg).toHaveLength(1)
    expect(headlineReg).toHaveLength(1)
    expect(brandReg[0]!.decl.id).toBe('dafeiyu-hero-brand-mark')
    expect(brandReg[0]!.decl.priority).toBe(-10)
    expect(headlineReg[0]!.decl.id).toBe('dafeiyu-hero-headline')
    expect(headlineReg[0]!.decl.priority).toBe(-10)

    // Brand mark renders WhaleBrandIcon
    miniHost.mount(brandReg[0]!.component, { size: 48 })
    const brandImgs = miniHost.findAll((n) => n.type === 'img')
    expect(brandImgs).toHaveLength(1)
    expect(brandImgs[0]!.props.width).toBe(48)
    expect(String(brandImgs[0]!.props.src)).toContain('data:image/webp;base64,')
    miniHost.unmount()

    // Headline omits children and renders reactive localized title
    miniHost.mount(headlineReg[0]!.component, {
      children: miniHost.react.createElement('span', null, 'DSH Default Headline'),
    })
    expect(miniHost.textOf(miniHost.getTree())).toBe('Dafeiyu')
    expect(miniHost.textOf(miniHost.getTree())).not.toContain('DSH Default Headline')

    activeLocale = 'zh'
    for (const fn of localeListeners) fn()
    expect(miniHost.textOf(miniHost.getTree())).toBe('大肥鱼')
    miniHost.unmount()

    // Switch back to ordinary session -> hero slots disposed cleanly
    currentSessionId = 'sess_ordinary'
    for (const fn of sessionListeners) fn()
    await flushAsync()
    expect(activeBySlot('conversation.hero.brand.mark')).toHaveLength(0)
    expect(activeBySlot('conversation.hero.headline')).toHaveLength(0)
  })

  it('OnboardingView renders unchecked-by-default DSH / AGY / Codex checkboxes and submits enabledSources when checked', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { OnboardingView } = await import('../src/client/onboarding.js')

    const onboardBodies: any[] = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/onboard') && init.method === 'POST') {
        const parsed = JSON.parse(String(init.body))
        onboardBodies.push(parsed)
        return new Response(
          JSON.stringify({
            ok: true,
            state: createBootstrap({ onboarded: true }),
            activeSegment: createBootstrap().activeSegment,
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify(createBootstrap({ onboarded: false })), { status: 200 })
    })

    const bootstrap = createBootstrap({ onboarded: false })
    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
    })

    miniHost.mount(OnboardingView as any, { store, bootstrap })

    const checkboxes = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'checkbox')
    expect(checkboxes).toHaveLength(3)
    expect(checkboxes.every((cb) => cb.props.checked === false)).toBe(true)

    // Submit with none checked -> enabledSources omitted or empty
    const form = miniHost.findAll((n) => n.type === 'form')[0]!
    await form.props.onSubmit({ preventDefault() {} })
    await flushAsync()
    expect(onboardBodies[0].enabledSources ?? {}).toEqual({})

    // Check DSH and Codex -> enabledSources sent as { dsh: true, codex: true }
    const checkboxes2 = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'checkbox')
    checkboxes2[0]!.props.onChange({ target: { checked: true } })
    checkboxes2[2]!.props.onChange({ target: { checked: true } })
    const form2 = miniHost.findAll((n) => n.type === 'form')[0]!
    await form2.props.onSubmit({ preventDefault() {} })
    await flushAsync()
    expect(onboardBodies[1].enabledSources).toEqual({ dsh: true, codex: true })

    miniHost.unmount()
    store.dispose()
  })

  it('styles.ts provides reusable M2 tokens/classes with zero literal or legacy system colors', async () => {
    const stylesSource = await fs.readFile(path.join(process.cwd(), 'src/client/styles.ts'), 'utf8')
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\brgba?\s*\(/i)
    expect(stylesSource).not.toMatch(/\bhsla?\s*\(/i)
    expect(stylesSource).not.toMatch(
      /\b(ButtonFace|ButtonText|CanvasText|Canvas|Highlight|HighlightText|GrayText|Field|FieldText)\b/,
    )
    for (const cls of [
      '.dfy-task-grid',
      '.dfy-view-shell',
      '.dfy-pill-row',
      '.dfy-filter-pill',
      '.dfy-subfilter-row',
      '.dfy-tag--sandbox',
      '.dfy-split-pane',
      '.dfy-cta-strip',
      '.dfy-form-grid',
    ]) {
      expect(stylesSource).toContain(cls)
    }
  })

  it('[Fix Round 1] passes newly returned run id to loadDetailRunOutput on dispatch and skips output fetch when awaiting_approval', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createTasksView } = await import('../src/client/tasks-view.js')

    let card: any = {
      id: 'tc_retry',
      title: 'Retry failing run',
      description: 'Should load new run output after dispatch',
      status: 'failed',
      priority: 'normal',
      engine: 'dsh',
      origin: 'manual',
      isCandidate: false,
      latestRunId: 'run_old',
      followUpCount: 0,
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
      tags: [],
    }
    let approvalCard: any = {
      ...card,
      id: 'tc_approval',
      title: 'Needs approval dispatch',
      status: 'todo',
      latestRunId: undefined,
    }
    const outputCalls: string[] = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap({ settings: { enabledSources: { dsh: true } } })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/tasks')) {
        return new Response(JSON.stringify({ tasks: [card, approvalCard] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_retry/runs')) {
        return new Response(JSON.stringify({ runs: [] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/runs/run_old/output')) {
        outputCalls.push('run_old')
        return new Response(
          JSON.stringify({
            runId: 'run_old',
            run: { id: 'run_old', taskCardId: 'tc_retry', engine: 'dsh', prompt: 'p', cwd: '/w', permissionTier: 'readonly', origin: 'user', status: 'failed' },
            output: 'Old run output',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/runs/run_new/output')) {
        outputCalls.push('run_new')
        return new Response(
          JSON.stringify({
            runId: 'run_new',
            run: { id: 'run_new', taskCardId: 'tc_retry', engine: 'dsh', prompt: 'p', cwd: '/w', permissionTier: 'readonly', origin: 'user', status: 'running' },
            output: 'New run output',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_retry/dispatch') && init.method === 'POST') {
        card = { ...card, status: 'running', latestRunId: 'run_new' }
        return new Response(
          JSON.stringify({
            card,
            run: { id: 'run_new', taskCardId: 'tc_retry', engine: 'dsh', prompt: 'p', cwd: '/w', permissionTier: 'readonly', origin: 'user', status: 'running' },
            status: 'running',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_approval/dispatch') && init.method === 'POST') {
        approvalCard = { ...approvalCard, status: 'waiting_human' }
        return new Response(
          JSON.stringify({
            card: approvalCard,
            status: 'awaiting_approval',
            attention: { id: 'att_1', kind: 'approval', title: 'Approve', summary: 'Check', status: 'open', createdAt: '2026-12-16T00:00:00Z' },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const TasksView = createTasksView(store)
    miniHost.mount(TasksView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const findModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]

    // Open tc_retry -> loads run_old
    const tiles = miniHost.findAll((n) => n.type === 'article' && n.props?.className === 'dfy-task-card')
    tiles[0]!.props.onClick()
    await flushAsync()
    expect(outputCalls).toEqual(['run_old'])
    expect(miniHost.textOf(findModal())).toContain('Old run output')

    // Click Retry -> returns run_new -> MUST fetch run_new output instead of stale run_old!
    const retryBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Retry', findModal())[0]!
    await retryBtn.props.onClick()
    await flushAsync()
    expect(outputCalls).toEqual(['run_old', 'run_new'])
    expect(miniHost.textOf(findModal())).toContain('New run output')

    // Close modal, open tc_approval, click Dispatch -> awaiting_approval MUST NOT call getRunOutput
    const closeBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Close', findModal())[0]!
    closeBtn.props.onClick()
    await flushAsync()

    const countBeforeApproval = outputCalls.length
    const tilesAfter = miniHost.findAll((n) => n.type === 'article' && n.props?.className === 'dfy-task-card')
    tilesAfter[1]!.props.onClick()
    await flushAsync()
    const dispatchBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Dispatch', findModal())[0]!
    await dispatchBtn.props.onClick()
    await flushAsync()
    expect(outputCalls.length).toBe(countBeforeApproval)

    miniHost.unmount()
    store.dispose()
  })

  it('[Fix Round 1] renders actionError inside open Detail and Create modals without duplicate background alert', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createTasksView } = await import('../src/client/tasks-view.js')

    const cards = [
      {
        id: 'tc_err',
        title: 'Task error test',
        description: 'Triggers modal error',
        status: 'todo',
        priority: 'normal',
        engine: 'dsh',
        origin: 'manual',
        isCandidate: false,
        followUpCount: 0,
        createdAt: '2026-12-16T00:00:00Z',
        updatedAt: '2026-12-16T00:00:00Z',
        tags: [],
      },
    ]

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap({ settings: { enabledSources: { dsh: true } } })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/tasks') && (init.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ tasks: cards }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks') && init.method === 'POST') {
        return new Response(JSON.stringify({ error: 'bad_request', message: 'Create failed inside modal' }), {
          status: 400,
        })
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_err/dispatch') && init.method === 'POST') {
        return new Response(
          JSON.stringify({ card: cards[0], status: 'rejected', reason: 'Detail action failed inside modal' }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ runs: [] }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const TasksView = createTasksView(store)
    miniHost.mount(TasksView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const findModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]

    // 1. Detail modal actionError renders INSIDE detail modal with zero duplicate background alert
    miniHost.findAll((n) => n.type === 'article' && n.props?.className === 'dfy-task-card')[0]!.props.onClick()
    await flushAsync()
    const dispatchBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Dispatch', findModal())[0]!
    await dispatchBtn.props.onClick()
    await flushAsync()

    const modalAlerts = miniHost.findAll((n) => n.props?.role === 'alert', findModal())
    const allAlerts = miniHost.findAll((n) => n.props?.role === 'alert')
    expect(modalAlerts).toHaveLength(1)
    expect(allAlerts).toHaveLength(1)
    expect(miniHost.textOf(modalAlerts[0])).toContain('Detail action failed inside modal')

    // Dismiss alert and close detail modal
    miniHost.findAll((n) => n.type === 'button', modalAlerts[0])[0]!.props.onClick()
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Close', findModal())[0]!.props.onClick()
    await flushAsync()

    // 2. Create modal actionError renders INSIDE create modal with zero duplicate background alert
    const newCardBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'New card')[0]!
    newCardBtn.props.onClick()
    const titleInput = miniHost.findAll((n) => n.type === 'input' && n.props?.required === true, findModal())[0]!
    titleInput.props.onChange({ target: { value: 'New card title' } })
    const form = findModal()!
    await form.props.onSubmit({ preventDefault() {} })
    await flushAsync()

    const createAlerts = miniHost.findAll((n) => n.props?.role === 'alert', findModal())
    expect(createAlerts).toHaveLength(1)
    expect(miniHost.findAll((n) => n.props?.role === 'alert')).toHaveLength(1)
    expect(miniHost.textOf(createAlerts[0])).toContain('Create failed inside modal')

    miniHost.unmount()
    store.dispose()
  })

  it('[Fix Round 1] aborts in-flight loadDetailRunOutput on modal close and on opening a non-fetching manual candidate card', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createTasksView } = await import('../src/client/tasks-view.js')

    const cards = [
      {
        id: 'tc_slow_watcher',
        title: 'Slow watcher card',
        description: 'Fetches runs slowly',
        status: 'todo',
        priority: 'normal',
        engine: 'dsh',
        origin: 'watcher',
        isCandidate: false,
        followUpCount: 0,
        createdAt: '2026-12-16T00:00:00Z',
        updatedAt: '2026-12-16T00:00:00Z',
        tags: [],
      },
      {
        id: 'tc_manual_cand',
        title: 'Manual candidate card',
        description: 'Does not fetch runs on open',
        status: 'candidate',
        priority: 'normal',
        engine: 'manual',
        origin: 'manual',
        isCandidate: true,
        followUpCount: 0,
        createdAt: '2026-12-16T00:00:00Z',
        updatedAt: '2026-12-16T00:00:00Z',
        tags: [],
      },
    ]

    const runSignals: AbortSignal[] = []
    const resolvePendingRuns: Array<(res: Response) => void> = []

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap({ settings: { enabledSources: { dsh: true } } })), {
          status: 200,
        })
      }
      if (url.endsWith('/__dafeiyu/tasks')) {
        return new Response(JSON.stringify({ tasks: cards }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/tasks/tc_slow_watcher/runs')) {
        if (init.signal) runSignals.push(init.signal)
        return await new Promise<Response>((resolve) => {
          resolvePendingRuns.push(resolve)
        })
      }
      return new Response(JSON.stringify({ runs: [] }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const TasksView = createTasksView(store)
    miniHost.mount(TasksView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const findTiles = () => miniHost.findAll((n) => n.type === 'article' && n.props?.className === 'dfy-task-card')
    const findModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]

    // Subcase A: Opening slow watcher card then closing modal aborts in-flight fetch
    findTiles()[0]!.props.onClick()
    expect(runSignals).toHaveLength(1)
    expect(runSignals[0]!.aborted).toBe(false)

    const closeBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Close', findModal())[0]!
    closeBtn.props.onClick()
    expect(runSignals[0]!.aborted).toBe(true)

    // Late resolution must not throw or leave stale modal open
    resolvePendingRuns[0]!(new Response(JSON.stringify({ runs: [{ id: 'r_late' }] }), { status: 200 }))
    await flushAsync()
    expect(findModal()).toBeUndefined()

    // Subcase B: Opening slow watcher card then directly opening manual candidate card aborts first fetch
    findTiles()[0]!.props.onClick()
    expect(runSignals).toHaveLength(2)
    expect(runSignals[1]!.aborted).toBe(false)

    findTiles()[1]!.props.onClick()
    expect(runSignals[1]!.aborted).toBe(true)
    expect(miniHost.textOf(findModal())).toContain('Manual candidate card')

    // Late resolution of aborted slow fetch must not inject output or trigger getRunOutput
    resolvePendingRuns[1]!(new Response(JSON.stringify({ runs: [{ id: 'r_stale' }] }), { status: 200 }))
    await flushAsync()
    expect(miniHost.textOf(findModal())).toContain('No run output recorded yet.')

    miniHost.unmount()
    store.dispose()
  })
})

describe('M2 Task 10: WatchersView, RecapsView, and M2 SettingsSection', () => {
  it('WatchersView renders seeded watchers, handles mode switch with pendingUpgradeAttentionId notice, runs watcher, edits, creates, and displays wouldDo in run history modal', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createWatchersView } = await import('../src/client/watchers-view.js')

    let watchers: any[] = [
      {
        id: 'daily-recap',
        name: 'Daily Recap',
        templateId: 'daily-recap',
        templateVersion: 1,
        description: 'Summarizes collected activity for the day.',
        mode: 'observe',
        schedule: { kind: 'cron', expression: '0 22 * * *', timezone: 'UTC' },
        sources: 'all-enabled',
        sinkBindings: [],
        budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 500_000 },
        outputPolicy: { notifyOn: 'never', createCandidateCards: false, writeDailyRecap: true },
        consecutiveFailures: 0,
        lastRunAt: '2026-12-16T22:00:00Z',
        nextRunAt: '2026-12-17T22:00:00Z',
        lastStatus: 'ok',
        triggers: ['schedule'],
        prompt: 'Generate daily recap',
      },
      {
        id: 'dot-companion',
        name: 'Dot Companion',
        templateId: 'dot-companion',
        templateVersion: 1,
        description: 'Warm proactive companion.',
        mode: 'observe',
        schedule: { kind: 'interval', expression: '120m', timezone: 'UTC', jitterPercent: 10 },
        sources: 'all-enabled',
        sinkBindings: [],
        budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 500_000 },
        outputPolicy: { notifyOn: 'actionable', createCandidateCards: true, writeDailyRecap: false },
        consecutiveFailures: 0,
        lastStatus: 'observed',
        triggers: ['schedule', 'agent_idle', 'file_burst'],
        cooldownMinutes: 20,
        prompt: 'Check unconsumed activity',
      },
    ]

    const templates = [
      {
        id: 'repo-watcher',
        version: 1,
        name: 'Repo Watcher',
        description: 'Monitors repository changes.',
        defaultPrompt: 'Monitor repo prompt',
        defaultSchedule: { kind: 'interval', expression: '60m', timezone: 'UTC', jitterPercent: 10 },
        defaultOutputPolicy: { notifyOn: 'actionable', createCandidateCards: true, writeDailyRecap: false },
        defaultSources: 'all-enabled',
        defaultTriggers: ['schedule', 'file_burst'],
        defaultCooldownMinutes: 20,
      },
      {
        id: 'blank-watcher',
        version: 1,
        name: 'Blank Watcher',
        description: 'Minimal watcher.',
        defaultPrompt: 'Blank prompt',
        defaultSchedule: { kind: 'interval', expression: '60m', timezone: 'UTC', jitterPercent: 10 },
        defaultOutputPolicy: { notifyOn: 'actionable', createCandidateCards: false, writeDailyRecap: false },
        defaultSources: 'all-enabled',
        defaultTriggers: ['schedule'],
      },
    ]

    const sinkConnections = [
      { id: 'snk_md', sinkId: 'markdown-export', label: 'Daily Obsidian', config: { targetDir: '/vault' }, enabled: true, credentialConfigured: false },
    ]

    const apiCalls: Array<{ url: string; method: string; body?: any }> = []
    let failNextRun409 = true

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      apiCalls.push({ url, method, body })

      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/watchers') && method === 'GET') {
        return new Response(JSON.stringify({ watchers }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/watchers') && method === 'POST') {
        const created = {
          id: 'custom-repo',
          name: body.name,
          templateId: body.templateId ?? 'blank-watcher',
          templateVersion: 1,
          description: body.description ?? '',
          mode: body.mode ?? 'observe',
          schedule: { kind: 'interval', expression: '60m', timezone: 'UTC', ...body.schedule },
          sources: 'all-enabled',
          sinkBindings: body.sinkBindings ?? [],
          budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 500_000 },
          outputPolicy: { notifyOn: 'actionable', createCandidateCards: true, ...body.outputPolicy },
          consecutiveFailures: 0,
          triggers: body.triggers ?? ['schedule'],
          prompt: body.prompt ?? '',
        }
        watchers = [...watchers, created]
        return new Response(JSON.stringify({ watcher: created }), { status: 201 })
      }
      if (url.endsWith('/__dafeiyu/templates')) {
        return new Response(JSON.stringify({ templates }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sinks/connections')) {
        return new Response(JSON.stringify({ connections: sinkConnections }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/budget')) {
        return new Response(
          JSON.stringify({
            today: {
              date: '2026-12-16',
              autonomousTokens: 120_000,
              interactiveTokens: 5_000,
              autonomousMissingUsageRuns: 0,
              watcherTokens: { 'dot-companion': 50_000, 'daily-recap': 20_000 },
              updatedAt: '2026-12-16T08:00:00Z',
            },
            caps: { autonomousDailyTokenCap: 2_000_000, watcherDailyTokenCap: 500_000, autonomousMissingUsageRunCap: 20 },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/watchers/dot-companion') && method === 'GET') {
        const w = watchers.find((x) => x.id === 'dot-companion')!
        return new Response(JSON.stringify({ watcher: w, prompt: w.prompt, habits: '- Prefer concise cards' }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/watchers/dot-companion') && method === 'PATCH') {
        const idx = watchers.findIndex((x) => x.id === 'dot-companion')
        if (body.mode === 'auto') {
          return new Response(
            JSON.stringify({
              watcher: watchers[idx],
              pendingUpgradeAttentionId: 'att_upgrade_dot',
            }),
            { status: 200 },
          )
        }
        watchers[idx] = {
          ...watchers[idx],
          ...body,
          schedule: { ...watchers[idx].schedule, ...(body.schedule ?? {}) },
          outputPolicy: { ...watchers[idx].outputPolicy, ...(body.outputPolicy ?? {}) },
        }
        return new Response(JSON.stringify({ watcher: watchers[idx] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/watchers/dot-companion/run') && method === 'POST') {
        if (failNextRun409) {
          failNextRun409 = false
          return new Response(
            JSON.stringify({ error: 'watcher_already_running', code: 'watcher_already_running', message: 'Watcher is already running', watcherId: 'dot-companion' }),
            { status: 409 },
          )
        }
        return new Response(
          JSON.stringify({
            envelope: { runId: 'run_dot_2', watcherId: 'dot-companion', status: 'observed', summary: 'Observed 2 items' },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/__dafeiyu/watchers/dot-companion/runs') && method === 'GET') {
        return new Response(
          JSON.stringify({
            runs: [
              {
                runId: 'run_hist_1',
                watcherId: 'dot-companion',
                status: 'observed',
                summary: 'Detected unpushed work',
                trigger: { kind: 'agent_idle', sessionId: 'sess_1' },
                createdAt: '2026-12-16T07:30:00Z',
                wouldDo: ['Create candidate card: Push feature branch', 'Notify panel: Review diff'],
                usage: { inputTokens: 1000, cachedTokens: 200, outputTokens: 300, billableEquivalentTokens: 1120 },
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const WatchersView = createWatchersView(store)
    miniHost.mount(WatchersView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const treeText = miniHost.textOf(miniHost.getTree())
    expect(treeText).toContain('Daily Recap')
    expect(treeText).toContain('Dot Companion')
    expect(treeText).toContain('Agent idle')
    expect(treeText).toContain('File burst')
    // Per-watcher daily budget progress bars rendered
    const bars = miniHost.findAll((n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-progress-bar'))
    expect(bars.length).toBeGreaterThanOrEqual(2)

    // Switch dot-companion mode to Auto -> returns pendingUpgradeAttentionId -> displays inline notice & keeps observe
    const autoBtns = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Auto')
    await autoBtns[1]!.props.onClick()
    await flushAsync()
    expect(miniHost.textOf(miniHost.getTree())).toContain('Auto mode requires approval')
    const dotAutoBtnAfter = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Auto')[1]!
    expect(dotAutoBtnAfter.props['aria-pressed']).toBe(false)

    // Run now -> first gets 409 watcher_already_running gracefully, second succeeds
    const runBtns = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Run now')
    await runBtns[1]!.props.onClick()
    await flushAsync()
    expect(miniHost.textOf(miniHost.findAll((n) => n.props?.role === 'alert')[0])).toContain('already running')

    await miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Run now')[1]!.props.onClick()
    await flushAsync()
    expect(miniHost.textOf(miniHost.getTree())).toContain('Observed 2 items')

    // Open Run history modal -> shows wouldDo list
    const findModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]
    const historyBtns = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Run history')
    await historyBtns[1]!.props.onClick()
    await flushAsync()
    const runsModal = findModal()
    expect(runsModal).toBeDefined()
    expect(miniHost.textOf(runsModal)).toContain('Detected unpushed work')
    expect(miniHost.textOf(runsModal)).toContain('Create candidate card: Push feature branch')
    expect(miniHost.textOf(runsModal)).toContain('Notify panel: Review diff')

    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Close', runsModal)[0]!.props.onClick()
    await flushAsync()

    // Open Edit modal -> loads PROMPT.md and saves updated prompt + sinkBinding
    const editBtns = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Edit')
    await editBtns[1]!.props.onClick()
    await flushAsync()
    const editModal = findModal()!
    expect(miniHost.textOf(editModal)).toContain('Prefer concise cards')
    const promptTextarea = miniHost.findAll((n) => n.type === 'textarea', editModal)[0]!
    promptTextarea.props.onChange({ target: { value: 'Updated companion prompt' } })
    const editModalUpdated = findModal()!
    const sinkCheckbox = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'checkbox', editModalUpdated).find((cb) =>
      String(cb.props['data-sink-connection'] ?? '') === 'snk_md' || cb.props.name?.includes('snk_md'),
    )
    if (sinkCheckbox) {
      sinkCheckbox.props.onChange({ target: { checked: true } })
    }
    await findModal()!.props.onSubmit({ preventDefault() {} })
    await flushAsync()
    const patchCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/watchers/dot-companion') && c.method === 'PATCH' && c.body?.prompt)
    expect(patchCall?.body.prompt).toBe('Updated companion prompt')

    // Open Create watcher modal -> select Repo Watcher template -> submit POST /watchers
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'New watcher')[0]!.props.onClick()
    await flushAsync()
    const createModal = findModal()!
    const tplSelect = miniHost.findAll((n) => n.type === 'select', createModal)[0]!
    tplSelect.props.onChange({ target: { value: 'repo-watcher' } })
    const nameInput = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'text', findModal()!)[0]!
    nameInput.props.onChange({ target: { value: 'My Repo Watcher' } })
    await findModal()!.props.onSubmit({ preventDefault() {} })
    await flushAsync()
    const createCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/watchers') && c.method === 'POST')
    expect(createCall?.body).toMatchObject({ name: 'My Repo Watcher', templateId: 'repo-watcher' })

    miniHost.unmount()
    store.dispose()
  })

  it('RecapsView renders date rail, saves edited Markdown via PUT, prompts confirm modal when userEdited === true, disables regenerate when !canRegenerate, and exports', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createRecapsView } = await import('../src/client/recaps-view.js')

    let recaps: any[] = [
      {
        date: '2026-12-16',
        filePath: '/recaps/2026-12-16.md',
        generatedAt: '2026-12-16T22:00:00Z',
        sourcesUsed: ['dsh', 'codex'],
        itemCounts: { dsh: 4, codex: 2 },
        userEdited: false,
      },
      {
        date: '2026-11-01',
        filePath: '/recaps/2026-11-01.md',
        generatedAt: '2026-11-01T22:00:00Z',
        sourcesUsed: ['dsh'],
        itemCounts: { dsh: 1 },
        userEdited: false,
      },
    ]
    const detailsByDate: Record<string, { recap: any; markdown: string; canRegenerate: boolean }> = {
      '2026-12-16': {
        recap: recaps[0],
        markdown: '# 2026-12-16 Recap\n\n- Completed Task 9.',
        canRegenerate: true,
      },
      '2026-11-01': {
        recap: recaps[1],
        markdown: '# 2026-11-01 Expired Recap',
        canRegenerate: false,
      },
    }

    const apiCalls: Array<{ url: string; method: string; body?: any }> = []
    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      apiCalls.push({ url, method, body })

      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/recaps') && method === 'GET') {
        return new Response(JSON.stringify({ recaps }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sinks/connections') && method === 'GET') {
        return new Response(
          JSON.stringify({
            connections: [
              { id: 'conn_md', sinkId: 'markdown-export', label: 'Vault Export', config: { targetDir: '/vault/recaps' }, enabled: true, credentialConfigured: false },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/recaps/2026-12-16') && method === 'GET') {
        return new Response(JSON.stringify({ date: '2026-12-16', ...detailsByDate['2026-12-16'] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/recaps/2026-11-01') && method === 'GET') {
        return new Response(JSON.stringify({ date: '2026-11-01', ...detailsByDate['2026-11-01'] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/recaps/2026-12-16') && method === 'PUT') {
        const updatedRecap = { ...recaps[0], userEdited: true, editedAt: '2026-12-16T22:15:00Z' }
        recaps = [updatedRecap, recaps[1]]
        detailsByDate['2026-12-16'] = { recap: updatedRecap, markdown: body.markdown, canRegenerate: true }
        return new Response(JSON.stringify({ recap: updatedRecap, diffPath: 'recaps/diffs/2026-12-16.diff' }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/recaps/2026-12-16/regenerate') && method === 'POST') {
        if (!body?.confirmOverwrite) {
          return new Response(JSON.stringify({ error: 'recap_user_edited', code: 'recap_user_edited', message: 'User edited', date: '2026-12-16' }), { status: 409 })
        }
        const regenerated = { ...recaps[0], userEdited: false }
        recaps = [regenerated, recaps[1]]
        detailsByDate['2026-12-16'] = { recap: regenerated, markdown: '# Regenerated 2026-12-16', canRegenerate: true }
        return new Response(
          JSON.stringify({ envelope: { runId: 'r_regen', watcherId: 'daily-recap', status: 'ok', summary: 'Regenerated' }, ...detailsByDate['2026-12-16'] }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/recaps/2026-12-16/export') && method === 'POST') {
        return new Response(JSON.stringify({ ok: true, connectionId: body.connectionId ?? 'conn_md', date: '2026-12-16' }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
      initialSessionId: 'sess_dfy_1',
    })
    await store.refresh()

    const RecapsView = createRecapsView(store)
    miniHost.mount(RecapsView as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    expect(miniHost.textOf(miniHost.getTree())).toContain('2026-12-16')
    expect(miniHost.textOf(miniHost.getTree())).toContain('Completed Task 9.')
    expect(miniHost.textOf(miniHost.getTree())).toContain('6')

    // Edit & save via PUT
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Edit')[0]!.props.onClick()
    const editor = miniHost.findAll((n) => n.type === 'textarea')[0]!
    editor.props.onChange({ target: { value: '# 2026-12-16 Recap\n\n- Manually refined.' } })
    await miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Save edit')[0]!.props.onClick()
    await flushAsync()

    const putCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/recaps/2026-12-16') && c.method === 'PUT')
    expect(putCall?.body).toEqual({ markdown: '# 2026-12-16 Recap\n\n- Manually refined.' })
    expect(miniHost.textOf(miniHost.getTree())).toContain('User edited')

    // Click Regenerate when userEdited === true -> opens confirm modal BEFORE calling POST /regenerate
    const regenBeforeCalls = apiCalls.filter((c) => c.url.endsWith('/regenerate')).length
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Regenerate')[0]!.props.onClick()
    expect(apiCalls.filter((c) => c.url.endsWith('/regenerate')).length).toBe(regenBeforeCalls)

    const findModal = () =>
      miniHost.findAll(
        (n) => typeof n.props?.className === 'string' && n.props.className.includes('dfy-modal') && n.props?.role === 'dialog',
      )[0]
    const confirmModal = findModal()
    expect(confirmModal).toBeDefined()
    expect(miniHost.textOf(confirmModal)).toContain('.snapshots/')

    const confirmBtn = miniHost.findAll(
      (n) => n.type === 'button' && miniHost.textOf(n) === 'Overwrite my edits and regenerate',
      confirmModal,
    )[0]!
    await confirmBtn.props.onClick()
    await flushAsync()

    const regenCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/recaps/2026-12-16/regenerate') && c.method === 'POST')
    expect(regenCall?.body).toEqual({ confirmOverwrite: true })
    expect(miniHost.textOf(miniHost.getTree())).toContain('# Regenerated 2026-12-16')

    // Export markdown -> calls POST /recaps/2026-12-16/export
    await miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Export markdown')[0]!.props.onClick()
    await flushAsync()
    const exportCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/recaps/2026-12-16/export') && c.method === 'POST')
    expect(exportCall?.body).toEqual({ connectionId: 'conn_md' })

    // Select expired date (2026-11-01, canRegenerate: false) -> Regenerate button is disabled
    const dateBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n).includes('2026-11-01'))[0]!
    await dateBtn.props.onClick()
    await flushAsync()
    const regenBtnExpired = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Regenerate')[0]!
    expect(regenBtnExpired.props.disabled).toBe(true)
    expect(miniHost.textOf(miniHost.getTree())).toContain('expired')

    miniHost.unmount()
    store.dispose()
  })

  it('SettingsSection preserves dirty M2 draft across polling, submits/clears write-only webhook secret without echoing, and saves enginePaths/globalEventRoutes/budget', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createSettingsSection } = await import('../src/client/settings-section.js')

    let serverSettings: any = {
      ...createBootstrap().settings,
      enabledSources: { dsh: true },
      proactive: {
        enabled: true,
        intervalMinutes: 120,
        agentIdleDebounceSec: 45,
        fileBurstThreshold: 10,
        fileBurstWindowSec: 300,
        fileBurstDebounceSec: 45,
        cooldownMinutes: 20,
        greetOnFirstEnable: true,
        wakeOnAgentIdle: true,
        wakeOnFileBurst: true,
      },
      enginePaths: { codex: '/usr/local/bin/codex' },
      globalEventRoutes: {},
      dailyRecapTime: '22:00',
    }
    let sinkConnections: any[] = []
    const apiCalls: Array<{ url: string; method: string; body?: any }> = []
    let statePoll = 0

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      apiCalls.push({ url, method, body })

      if (url.endsWith('/__dafeiyu/state')) {
        statePoll += 1
        // Second poll simulates external change (e.g. different dailyRecapTime) while user has unsaved edits
        const settingsPayload =
          statePoll >= 2 ? { ...serverSettings, dailyRecapTime: '23:30' } : serverSettings
        return new Response(JSON.stringify(createBootstrap({ settings: settingsPayload })), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/settings') && method === 'PATCH') {
        serverSettings = { ...serverSettings, ...body }
        return new Response(JSON.stringify({ settings: serverSettings }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sources') && method === 'GET') {
        return new Response(
          JSON.stringify({
            sources: [
              { id: 'dsh', label: 'DSH', enabled: true, config: {}, detect: { available: true }, cursor: { sourceId: 'dsh', scopeKey: 'global', cursor: {}, updatedAt: '2026-12-16T00:00:00Z', lastItemCount: 5 } },
              { id: 'agy', label: 'AGY', enabled: false, config: {}, detect: { available: true, path: '/home/.gemini/antigravity/brain' }, cursor: null },
              { id: 'codex', label: 'Codex', enabled: false, config: {}, detect: { available: false, reason: 'Not found' }, cursor: null },
              { id: 'github', label: 'GitHub', enabled: false, config: {}, detect: { available: false, setupHint: 'Run gh auth login' }, cursor: null },
              { id: 'folder', label: 'Local Folder', enabled: false, config: {}, detect: { available: false, reason: 'No folders configured' }, cursor: null },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/engines') && method === 'GET') {
        return new Response(
          JSON.stringify({
            engines: [
              { id: 'dsh', label: 'DSH', available: true },
              { id: 'codex', label: 'Codex CLI', available: true, version: '0.1.0', path: '/usr/local/bin/codex' },
              { id: 'agy', label: 'Antigravity', available: false, reason: 'Missing binary' },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/sinks/connections') && method === 'GET') {
        return new Response(JSON.stringify({ connections: sinkConnections }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/sinks/connections') && method === 'POST') {
        const created = {
          id: 'snk_hook_1',
          sinkId: body.sinkId,
          label: body.label,
          config: body.config,
          enabled: body.enabled ?? true,
          credentialConfigured: Boolean(body.secret),
        }
        sinkConnections = [...sinkConnections, created]
        return new Response(JSON.stringify({ connection: created }), { status: 201 })
      }
      if (url.endsWith('/__dafeiyu/sinks/connections/snk_hook_1') && method === 'PATCH') {
        const idx = sinkConnections.findIndex((c) => c.id === 'snk_hook_1')
        const prev = sinkConnections[idx]!
        const nextCred =
          body.secret === null ? false : typeof body.secret === 'string' && body.secret.length > 0 ? true : prev.credentialConfigured
        sinkConnections[idx] = {
          ...prev,
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.config !== undefined ? { config: body.config } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          credentialConfigured: nextCred,
        }
        return new Response(JSON.stringify({ connection: sinkConnections[idx] }), { status: 200 })
      }
      if (url.endsWith('/__dafeiyu/budget') && method === 'GET') {
        return new Response(
          JSON.stringify({
            today: {
              date: '2026-12-16',
              autonomousTokens: 250_000,
              interactiveTokens: 12_345,
              autonomousMissingUsageRuns: 2,
              watcherTokens: {},
              updatedAt: '2026-12-16T08:00:00Z',
            },
            caps: {
              autonomousDailyTokenCap: 2_000_000,
              watcherDailyTokenCap: 500_000,
              autonomousMissingUsageRunCap: 20,
            },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
    })
    await store.refresh()

    const SettingsSection = createSettingsSection(store)
    miniHost.mount(SettingsSection as any)
    await flushAsync()

    // Displays budget counters and enginePaths
    const initialText = miniHost.textOf(miniHost.getTree())
    expect(initialText).toContain('250,000')
    expect(initialText).toContain('12,345')
    const codexPathInput = miniHost.findAll((n) => n.type === 'input' && n.props?.value === '/usr/local/bin/codex')[0]!
    expect(codexPathInput).toBeDefined()

    // Edit dailyRecapTime + codex enginePath -> marks draft dirty
    const recapTimeInput = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'time')[0]!
    recapTimeInput.props.onChange({ target: { value: '21:45' } })
    miniHost.findAll((n) => n.type === 'input' && n.props?.value === '/usr/local/bin/codex')[0]!.props.onChange({
      target: { value: '/opt/bin/codex' },
    })

    // Simulate 15s poll refresh returning dailyRecapTime: '23:30' -> MUST NOT clobber dirty draft '21:45'!
    await store.refresh({ force: true })
    await flushAsync()
    expect(miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'time')[0]!.props.value).toBe('21:45')
    expect(miniHost.findAll((n) => n.type === 'input' && n.props?.value === '/opt/bin/codex')).toHaveLength(1)

    // Write-only webhook secret flow: create webhook connection with secret
    const sinkTypeSelect = miniHost.findAll((n) => n.type === 'select' && n.props?.['data-testid'] === 'dfy-sink-type')[0]!
    sinkTypeSelect.props.onChange({ target: { value: 'webhook' } })
    const sinkLabelInput = miniHost.findAll((n) => n.type === 'input' && n.props?.['data-testid'] === 'dfy-sink-label')[0]!
    sinkLabelInput.props.onChange({ target: { value: 'Ops Webhook' } })
    const sinkUrlInput = miniHost.findAll((n) => n.type === 'input' && n.props?.['data-testid'] === 'dfy-sink-url')[0]!
    sinkUrlInput.props.onChange({ target: { value: 'https://hooks.example.com/notify' } })
    const secretInput = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'password')[0]!
    secretInput.props.onChange({ target: { value: 'whsec_test_123' } })

    const addConnBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Add connection')[0]!
    await addConnBtn.props.onClick()
    await flushAsync()

    const createConnCall = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/sinks/connections') && c.method === 'POST')
    expect(createConnCall?.body).toMatchObject({
      sinkId: 'webhook',
      label: 'Ops Webhook',
      config: { url: 'https://hooks.example.com/notify' },
      secret: 'whsec_test_123',
    })

    // Rendered UI & all inputs MUST NOT echo 'whsec_test_123' after save; shows 'Secret configured'
    const afterCreateText = miniHost.textOf(miniHost.getTree())
    expect(afterCreateText).not.toContain('whsec_test_123')
    expect(afterCreateText).toContain('Secret configured')
    const leakedInputs = miniHost.findAll((n) => n.type === 'input' && n.props?.value === 'whsec_test_123')
    expect(leakedInputs).toHaveLength(0)

    // Edit connection without typing secret -> omits secret; then Clear secret sends secret: null
    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Edit' && n.props?.['data-sink-edit'] === 'snk_hook_1')[0]!.props.onClick()
    expect(miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'password')[0]!.props.value).toBe('')
    await miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Save connection')[0]!.props.onClick()
    await flushAsync()
    const editWithoutSecret = apiCalls.find((c) => c.url.endsWith('/snk_hook_1') && c.method === 'PATCH')
    expect(editWithoutSecret?.body).not.toHaveProperty('secret')

    miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Edit' && n.props?.['data-sink-edit'] === 'snk_hook_1')[0]!.props.onClick()
    const clearCb = miniHost.findAll((n) => n.type === 'input' && n.props?.type === 'checkbox' && n.props?.['data-testid'] === 'dfy-sink-clear-secret')[0]!
    clearCb.props.onChange({ target: { checked: true } })
    await miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Save connection')[0]!.props.onClick()
    await flushAsync()
    const clearCall = apiCalls.filter((c) => c.url.endsWith('/snk_hook_1') && c.method === 'PATCH')[1]
    expect(clearCall?.body.secret).toBeNull()

    // Check globalEventRoutes checkbox for watcher.output -> snk_hook_1 and submit main form
    const routeCheckbox = miniHost.findAll(
      (n) => n.type === 'input' && n.props?.type === 'checkbox' && n.props?.['data-route-key'] === 'watcher.output:snk_hook_1',
    )[0]!
    routeCheckbox.props.onChange({ target: { checked: true } })

    const form = miniHost.findAll((n) => n.type === 'form')[0]!
    await form.props.onSubmit({ preventDefault() {} })
    await flushAsync()

    const settingsPatch = apiCalls.find((c) => c.url.endsWith('/__dafeiyu/settings') && c.method === 'PATCH')
    expect(settingsPatch?.body).toMatchObject({
      dailyRecapTime: '21:45',
      enginePaths: { codex: '/opt/bin/codex' },
      globalEventRoutes: { 'watcher.output': ['snk_hook_1'] },
    })

    miniHost.unmount()
    store.dispose()
  })

  it('PanelSection renders approveUpgrade/denyUpgrade for watcher_auto_upgrade and dismiss for watcher_actionable/recap_conflict', async () => {
    const { DafeiyuApiClient, createDafeiyuClientStore } = await import('../src/client/api.js')
    const { createPanelSection } = await import('../src/client/panel-section.js')

    const resolveCalls: Array<{ id: string; body: any }> = []
    let openAttention = [
      {
        id: 'att_upg_1',
        kind: 'watcher_auto_upgrade',
        title: 'Upgrade watcher to auto mode',
        summary: 'Watcher met criteria for automatic mode',
        relatedId: 'w_1',
        payload: { watcherId: 'w_1' },
        status: 'open',
        createdAt: '2026-12-16T08:00:00Z',
      },
      {
        id: 'att_act_1',
        kind: 'watcher_actionable',
        title: 'PR needs review',
        summary: 'Found urgent review request',
        relatedId: 'w_1',
        status: 'open',
        createdAt: '2026-12-16T08:01:00Z',
      },
      {
        id: 'att_recap_1',
        kind: 'recap_conflict',
        title: 'Daily recap conflict (2026-12-16)',
        summary: 'Skipped automatic overwrite of user-edited recap',
        relatedId: '2026-12-16',
        status: 'open',
        createdAt: '2026-12-16T08:02:00Z',
      },
    ]

    const fetchStub = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined

      if (url.endsWith('/__dafeiyu/state')) {
        return new Response(JSON.stringify(createBootstrap()), { status: 200 })
      }
      if (url.includes('/__dafeiyu/tasks')) {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/attention?') || url.endsWith('/__dafeiyu/attention')) {
        return new Response(JSON.stringify({ items: openAttention }), { status: 200 })
      }
      const resolveMatch = /\/__dafeiyu\/attention\/([^/]+)\/resolve$/.exec(url)
      if (resolveMatch && method === 'POST') {
        resolveCalls.push({ id: resolveMatch[1]!, body })
        openAttention = openAttention.filter((a) => a.id !== resolveMatch[1])
        return new Response(JSON.stringify({ item: { id: resolveMatch[1], status: 'resolved' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'en' },
    })
    await store.refresh()

    const PanelSection = createPanelSection(store)
    miniHost.mount(PanelSection as any, { sessionId: 'sess_dfy_1' })
    await flushAsync()

    const renderedText = miniHost.textOf(miniHost.getTree())
    expect(renderedText).toContain('Upgrade watcher to auto mode')
    expect(renderedText).toContain('PR needs review')
    expect(renderedText).toContain('Found urgent review request')
    expect(renderedText).toContain('Daily recap conflict (2026-12-16)')
    expect(renderedText).toContain('Skipped automatic overwrite of user-edited recap')

    const approveBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Approve auto mode')[0]
    const denyBtn = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Keep observe')[0]
    expect(approveBtn).toBeDefined()
    expect(denyBtn).toBeDefined()

    // Dismiss buttons exist for watcher_actionable and recap_conflict (2 items)
    const dismissBtns = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Dismiss')
    expect(dismissBtns).toHaveLength(2)

    await approveBtn!.props.onClick()
    await flushAsync()
    expect(resolveCalls[0]).toEqual({ id: 'att_upg_1', body: { decision: 'allow_once' } })

    // Re-open upgrade item to verify deny decision dispatches 'deny'
    openAttention = [
      {
        id: 'att_upg_2',
        kind: 'watcher_auto_upgrade',
        title: 'Upgrade watcher 2',
        summary: 'Another upgrade',
        relatedId: 'w_2',
        payload: { watcherId: 'w_2' },
        status: 'open',
        createdAt: '2026-12-16T08:03:00Z',
      },
    ]
    await store.refresh({ force: true })
    await flushAsync()

    const denyBtn2 = miniHost.findAll((n) => n.type === 'button' && miniHost.textOf(n) === 'Keep observe')[0]!
    expect(denyBtn2).toBeDefined()
    await denyBtn2.props.onClick()
    await flushAsync()
    expect(resolveCalls[1]).toEqual({ id: 'att_upg_2', body: { decision: 'deny' } })

    miniHost.unmount()
    store.dispose()
  })
})
