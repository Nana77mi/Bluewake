import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DafeiyuService from '../src/host/index.js'
import type { DshWebRoute, DshWebServerService } from '../src/host/adapter.js'
import { createInMemoryM3Domain, M3Store } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import { DafeiyuPaths, DafeiyuStore, createInMemoryDomain } from '../src/host/storage.js'
import { registerDafeiyuHttpRoutes } from '../src/host/http.js'
import type { CompanionCard, CommitmentItem, MatterItem } from '../src/shared/m3-schemas.js'
import type { StewardSegment, TaskCard } from '../src/shared/schemas.js'

const FORBIDDEN_JARGON = [
  '分段',
  '收到执行请求',
  '已自动恢复',
  '五层记忆',
  '0 Token',
  'M2 经典模式',
  'Watcher',
  'Nanamic',
  'D:\\AgentKB',
] as const

function assertNoForbiddenJargon(text: string, label: string): void {
  for (const word of FORBIDDEN_JARGON) {
    expect(text, `Forbidden jargon "${word}" found in ${label}`).not.toContain(word)
  }
}

function makeMockStorageDomain() {
  return {
    async open(spec: any) {
      const tables = new Map<string, Map<string, unknown>>()
      return {
        table(name: string) {
          let map = tables.get(name)
          if (!map) {
            map = new Map()
            tables.set(name, map)
          }
          const schema = spec.tables?.[name]?.valueSchema
          return {
            get: (k: string) => (map!.has(k) ? structuredClone(map!.get(k)) : undefined),
            entries: () => Array.from(map!.entries(), ([k, v]) => [k, structuredClone(v)]),
            async put(k: string, v: unknown) {
              const parsed = schema ? schema.parse(structuredClone(v)) : structuredClone(v)
              map!.set(k, structuredClone(parsed))
            },
            async update(k: string, fn: (cur: unknown) => unknown) {
              const cur = map!.get(k)
              if (cur === undefined) throw new Error(`Missing ${k}`)
              const next = fn(structuredClone(cur))
              const parsed = schema ? schema.parse(structuredClone(next)) : structuredClone(next)
              map!.set(k, structuredClone(parsed))
              return structuredClone(parsed)
            },
            async delete(k: string) {
              return map!.delete(k)
            },
          }
        },
        async close() {},
      }
    },
  }
}

function createFakeWebServer(): {
  service: DshWebServerService
  dispatch(
    method: string,
    urlPath: string,
    opts?: { body?: unknown; headers?: Record<string, string> },
  ): Promise<{ status: number; json: any }>
} {
  const routes: DshWebRoute[] = []
  const service: DshWebServerService = {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }

  return {
    service,
    async dispatch(method, urlPath, opts) {
      const parsed = new URL(urlPath, 'http://localhost')
      const route =
        routes.find((r) => r.kind === 'exact' && r.path === parsed.pathname) ??
        routes.find((r) => r.kind === 'prefix' && parsed.pathname.startsWith(r.path))
      if (!route) {
        return { status: 404, json: { error: 'route_not_found', path: parsed.pathname } }
      }
      const req = new EventEmitter() as IncomingMessage
      req.method = method
      req.url = urlPath
      req.headers = {
        host: 'localhost',
        ...(opts?.headers ?? {}),
      }
      if (opts?.body !== undefined && !req.headers['content-type']) {
        req.headers['content-type'] = 'application/json'
      }

      let status = 200
      let payload = ''
      let ended = false
      const resHeaders: Record<string, string> = {}
      let headersSentFlag = false
      let writableEndedFlag = false
      const res = {
        get headersSent() {
          return headersSentFlag
        },
        get writableEnded() {
          return writableEndedFlag
        },
        get statusCode() {
          return status
        },
        set statusCode(val: number) {
          status = val
        },
        setHeader(name: string, val: string) {
          resHeaders[name.toLowerCase()] = String(val)
        },
        end(chunk?: string | Buffer) {
          if (ended) return
          ended = true
          headersSentFlag = true
          writableEndedFlag = true
          if (chunk) payload += chunk.toString()
        },
      } as unknown as ServerResponse

      const handlerPromise = route.handler(req, res)
      queueMicrotask(() => {
        if (opts?.body !== undefined) {
          req.emit('data', Buffer.from(JSON.stringify(opts.body), 'utf8'))
        }
        ;(req as any).readableEnded = true
        req.emit('end')
      })
      await handlerPromise
      return {
        status,
        json: payload ? JSON.parse(payload) : null,
      }
    },
  }
}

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
        props: { children: renderNode(node.props?.children, `${nodePath}/F`, activePaths) },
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

  function render(): any {
    if (!currentComponent) return null
    isRendering = true
    let tree: any = null
    try {
      do {
        needsRerender = false
        pendingEffects = []
        const activePaths = new Set<string>()
        tree = renderNode(react.createElement(currentComponent, currentProps), 'root', activePaths)
        for (const [key, inst] of Array.from(instances.entries())) {
          if (!activePaths.has(key)) {
            cleanupHooks(inst.hooks)
            instances.delete(key)
          }
        }
        latestTree = tree
        const toRun = pendingEffects
        pendingEffects = []
        for (const item of toRun) {
          item.cell.effect?.cleanup?.()
          item.cell.effect = { deps: item.deps, cleanup: item.fn() }
        }
      } while (needsRerender)
    } finally {
      isRendering = false
    }
    return tree
  }

  function findAll(pred: (n: any) => boolean, node: any = latestTree, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const child of node) findAll(pred, child, out)
      return out
    }
    if (pred(node)) out.push(node)
    if (node.props?.children !== undefined) findAll(pred, node.props.children, out)
    return out
  }

  function textOf(node: any = latestTree): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map((c) => textOf(c)).join(' ')
    if (typeof node === 'object' && node.props?.children !== undefined) {
      return textOf(node.props.children)
    }
    return ''
  }

  return {
    react,
    mount(comp: (props: any) => any, props: any = {}) {
      currentComponent = comp
      currentProps = props
      return render()
    },
    rerender(props?: any) {
      if (props !== undefined) currentProps = props
      return render()
    },
    getTree: () => latestTree,
    findAll,
    textOf,
    unmount() {
      for (const inst of instances.values()) cleanupHooks(inst.hooks)
      instances.clear()
      currentComponent = null
      latestTree = null
    },
  }
}

async function flushAsync(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

function collectLeafKeys(obj: Record<string, any>, prefix = ''): string[] {
  const keys: string[] = []
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v, full))
    } else {
      keys.push(full)
    }
  }
  return keys
}

describe('Task 8: M2->M3 migration, execution backflow, 0-LLM card actions & live drawers', () => {
  const tempDirs: string[] = []

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    vi.doUnmock('react')
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('migrates M2 Markdown files and open TaskCards idempotently without mutating dafeiyu_v1 or disk files', async () => {
    const { runIdempotentM2ToM3Migration } = await import('../src/host/m3-migration.js')

    const dshHome = await makeTempDir('dfy-mig-')
    const paths = new DafeiyuPaths(dshHome)
    await paths.ensureLayout()

    const userMd = '# User Profile\n\n## Preferences\n- Prefers concise Chinese updates\n- Works late evenings\n'
    const memoryMd = '# Long-Term Memory\n\n## Projects\n- Repo alpha uses vitest and esbuild\n'
    const habitsMd = '# User Habits\n\n- Always double-check before force pushes\n'
    await fs.writeFile(paths.memoryFile('user'), userMd, 'utf8')
    await fs.writeFile(paths.memoryFile('memory'), memoryMd, 'utf8')
    await fs.writeFile(paths.memoryFile('habits'), habitsMd, 'utf8')

    const m2Domain = createInMemoryDomain()
    const m2Store = new DafeiyuStore(m2Domain, paths)
    const ws1 = await makeTempDir('dfy-ws1-')
    const ws2 = await makeTempDir('dfy-ws2-')
    await m2Store.updateSettings({ allowlistRoots: [ws1, ws2], onboarded: true })

    const nowIso = '2026-12-20T08:00:00.000Z'
    const seg1: StewardSegment = {
      id: 'seg_1',
      seq: 1,
      sessionId: 'sess_seg_1',
      status: 'archived',
      createdAt: nowIso,
      rotatedAt: nowIso,
      compactionCount: 1,
      turnCount: 12,
    }
    const seg2: StewardSegment = {
      id: 'seg_2',
      seq: 2,
      sessionId: 'sess_seg_2',
      status: 'active',
      createdAt: nowIso,
      compactionCount: 0,
      turnCount: 4,
    }
    await m2Store.table('segments').put(seg1.id, seg1)
    await m2Store.table('segments').put(seg2.id, seg2)

    const cardTodo: TaskCard = {
      id: 'tc_todo',
      title: 'Fix login timeout',
      description: 'Investigate oauth callback delay',
      status: 'todo',
      priority: 'high',
      engine: 'dsh',
      cwd: ws1,
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      tags: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    const cardBlocked: TaskCard = {
      id: 'tc_blocked',
      title: 'Repair export script',
      description: 'Waiting for fixture sample',
      status: 'blocked',
      priority: 'normal',
      engine: 'codex',
      cwd: ws2,
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      tags: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    const cardDone: TaskCard = {
      id: 'tc_done',
      title: 'Completed task',
      description: 'Already finished',
      status: 'done',
      priority: 'low',
      engine: 'dsh',
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      tags: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    await m2Store.table('task_cards').put(cardTodo.id, cardTodo)
    await m2Store.table('task_cards').put(cardBlocked.id, cardBlocked)
    await m2Store.table('task_cards').put(cardDone.id, cardDone)

    const m2SnapshotBefore = JSON.stringify({
      settings: m2Store.getSettings(),
      segments: m2Store.table('segments').list(),
      taskCards: m2Store.table('task_cards').list(),
    })

    const m3Store = new M3Store(createInMemoryM3Domain())
    const memoryEngine = new MemoryEngine({ m3Store })

    const first = await runIdempotentM2ToM3Migration({
      m2Store,
      m3Store,
      memoryEngine,
      now: () => Date.parse('2026-12-24T05:00:00.000Z'),
    })

    expect(first).toEqual({
      skipped: false,
      importedMemories: 4,
      importedMatters: 2,
      carriedAllowlistCount: 2,
      m2SegmentsPreserved: 2,
    })

    const memories = m3Store.table('memories').list()
    expect(memories).toHaveLength(4)
    expect(memories.every((m) => m.provenance[0]?.sourceKind === 'm2_migration')).toBe(true)
    expect(memories.filter((m) => m.layer === 'user')).toHaveLength(3)
    expect(memories.filter((m) => m.layer === 'project')).toHaveLength(1)

    const matters = m3Store.table('matters').list()
    expect(matters).toHaveLength(2)
    expect(matters.find((m) => m.linkedTaskCardIds.includes('tc_todo'))?.state).toBe('active')
    expect(matters.find((m) => m.linkedTaskCardIds.includes('tc_blocked'))?.state).toBe('blocked')
    expect(matters.some((m) => m.linkedTaskCardIds.includes('tc_done'))).toBe(false)
    expect(m3Store.getCompanionMeta().migratedFromM2At).toBe('2026-12-24T05:00:00.000Z')

    // Verify M2 store and Markdown files remain byte-identical
    const m2SnapshotAfter = JSON.stringify({
      settings: m2Store.getSettings(),
      segments: m2Store.table('segments').list(),
      taskCards: m2Store.table('task_cards').list(),
    })
    expect(m2SnapshotAfter).toBe(m2SnapshotBefore)
    expect(await fs.readFile(paths.memoryFile('user'), 'utf8')).toBe(userMd)
    expect(await fs.readFile(paths.memoryFile('memory'), 'utf8')).toBe(memoryMd)
    expect(await fs.readFile(paths.memoryFile('habits'), 'utf8')).toBe(habitsMd)

    // Second run is a strict idempotent no-op
    const readSpy = vi.fn(async () => ({ user: userMd, memory: memoryMd, habits: habitsMd }))
    const second = await runIdempotentM2ToM3Migration({
      m2Store,
      m3Store,
      memoryEngine,
      readM2MarkdownFiles: readSpy,
    })
    expect(second.skipped).toBe(true)
    expect(second.importedMemories).toBe(0)
    expect(second.importedMatters).toBe(0)
    expect(readSpy).not.toHaveBeenCalled()
    expect(m3Store.table('memories').list()).toHaveLength(4)
    expect(m3Store.table('matters').list()).toHaveLength(2)
  })

  it('delivers exactly one backflow notice on matter-linked task events without auto-closing parent matters, handles 0-LLM card actions and Sentinel-guarded approvals, and preserves M2/M3 across mode switches', async () => {
    const dshHome = await makeTempDir('dfy-srv-')
    const allowedWs = await makeTempDir('dfy-allowed-')
    const outsideWs = await makeTempDir('dfy-outside-')
    const vaultDir = await makeTempDir('dfy-vault-')
    await fs.mkdir(path.join(vaultDir, 'candidates'), { recursive: true })
    await fs.mkdir(path.join(vaultDir, 'projects'), { recursive: true })

    // Seed an M2 Markdown file so auto-migration runs once on owner acquire
    const m2Paths = new DafeiyuPaths(dshHome)
    await m2Paths.ensureLayout()
    await fs.writeFile(
      m2Paths.memoryFile('user'),
      '# User Profile\n- Likes short status updates\n',
      'utf8',
    )

    const ctx = new Context()
    const createdAgents = new Map<string, any>()
    const followups: Array<{ sessionId: string; msg: any }> = []
    const injects: Array<{ sessionId: string; msg: any }> = []
    const fakeWeb = createFakeWebServer()

    ctx.provide('storageDomain', makeMockStorageDomain() as any)
    ctx.provide('homePaths', { resolveDshHome: () => dshHome } as any)
    ctx.provide('webServer', fakeWeb.service as any)
    ctx.provide('agents', {
      async create(opts: any) {
        const sessionId = opts.sessionId
        const agentCtx = new Context()
        const agent = {
          id: sessionId,
          status: 'idle',
          session: { id: sessionId, header: { origin: opts.meta?.origin, cwd: opts.meta?.cwd } },
          async followup(msg: any) {
            followups.push({ sessionId, msg })
          },
          async inject(msg: any) {
            injects.push({ sessionId, msg })
          },
          async dispose() {},
        }
        createdAgents.set(sessionId, agent)
        await opts.setup?.(agentCtx)
        return {
          agent,
          dispose: async () => {
            createdAgents.delete(sessionId)
          },
        }
      },
      async resume(opts: any) {
        return this.create(opts)
      },
      get: (id: string) => createdAgents.get(id),
    } as any)

    const svc = new DafeiyuService(ctx)
    await (svc as any)[Symbol.for('cordis.init')]()

    try {
      // Auto-migration ran once on owner acquire
      expect(svc.m3Store.getCompanionMeta().migratedFromM2At).toBeTruthy()
      expect(
        svc.m3Store
          .table('memories')
          .list()
          .some((m) => m.summary.includes('Likes short status updates')),
      ).toBe(true)

      await svc.updateSettings({ allowlistRoots: [allowedWs], language: 'zh' })
      const ensured = await svc.companion.ensureActiveSession()
      expect(ensured.segment).not.toBeNull()
      const cmpSessionId = ensured.segment!.sessionId

      // Create a parent MatterItem linked to a TaskCard
      const nowIso = new Date().toISOString()
      const taskCard: TaskCard = {
        id: 'tc_link_1',
        title: '排查登录超时',
        description: '检查回调链路',
        status: 'review',
        priority: 'high',
        engine: 'dsh',
        cwd: allowedWs,
        origin: 'manual',
        isCandidate: false,
        followUpCount: 0,
        tags: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      await svc.store.table('task_cards').put(taskCard.id, taskCard)

      const matter = await svc.memory.upsertMatter({
        id: 'mtr_login',
        title: '登录超时排查',
        summary: '跟进线上登录延迟',
        state: 'active',
        targetWorkspace: allowedWs,
        linkedTaskCardIds: [taskCard.id],
      })

      // 1) task.completed -> ONE notice, unread++, parent matter stays 'active' (NEVER auto-done!)
      const proactivitySpy = vi.spyOn(svc.proactivity, 'runCycle')
      followups.length = 0
      await (svc as any).handleTaskManagerEvent({
        kind: 'task.completed',
        card: taskCard,
        matterId: matter.id,
        run: {
          id: 'run_1',
          taskCardId: taskCard.id,
          engine: 'dsh',
          cwd: allowedWs,
          permissionTier: 'readonly',
          origin: 'user',
          status: 'done',
          resultSummary: '定位到 OAuth 重试退避过长',
          startedAt: nowIso,
          endedAt: nowIso,
        },
      })
      await flushAsync()

      expect(proactivitySpy).not.toHaveBeenCalled()
      expect(followups).toHaveLength(1)
      expect(followups[0]!.msg.source.kind).toBe('dafeiyu-task-result')
      assertNoForbiddenJargon(JSON.stringify(followups[0]!.msg), 'task.completed notice')
      expect(svc.m3Store.getProactivityState().unreadCount).toBe(1)
      expect(svc.m3Store.table('matters').get(matter.id)?.state).toBe('active')
      expect(svc.m3Store.table('matters').get(matter.id)?.nextStep).toBeTruthy()

      const openCardsAfterComplete = svc.m3Store.table('companion_cards').list()
      expect(openCardsAfterComplete.some((c) => c.kind === 'task_result' && c.matterId === matter.id)).toBe(true)

      // 2) task.failed -> ONE notice, unread++, parent matter becomes 'blocked'
      followups.length = 0
      await (svc as any).handleTaskManagerEvent({
        kind: 'task.failed',
        card: { ...taskCard, status: 'failed' },
        matterId: matter.id,
        run: {
          id: 'run_2',
          taskCardId: taskCard.id,
          engine: 'dsh',
          cwd: allowedWs,
          permissionTier: 'readonly',
          origin: 'user',
          status: 'failed',
          errorRaw: 'Connection refused',
          startedAt: nowIso,
          endedAt: nowIso,
        },
      })
      await flushAsync()

      expect(followups).toHaveLength(1)
      expect(followups[0]!.msg.source.kind).toBe('dafeiyu-task-result')
      assertNoForbiddenJargon(JSON.stringify(followups[0]!.msg), 'task.failed notice')
      expect(svc.m3Store.getProactivityState().unreadCount).toBe(2)
      expect(svc.m3Store.table('matters').get(matter.id)?.state).toBe('blocked')

      // 3) attention.opened -> ONE notice, unread++, parent matter stays 'blocked', emits l2_confirm card
      followups.length = 0
      await (svc as any).handleTaskManagerEvent({
        kind: 'attention.opened',
        card: { ...taskCard, status: 'waiting_human' },
        matterId: matter.id,
        attention: {
          id: 'att_1',
          kind: 'approval',
          title: '需要确认修改配置',
          summary: '准备修改 config.ts',
          status: 'open',
          createdAt: nowIso,
        },
      })
      await flushAsync()

      expect(followups).toHaveLength(1)
      expect(followups[0]!.msg.source.kind).toBe('dafeiyu-task-result')
      assertNoForbiddenJargon(JSON.stringify(followups[0]!.msg), 'attention.opened notice')
      expect(svc.m3Store.getProactivityState().unreadCount).toBe(3)
      expect(svc.m3Store.table('matters').get(matter.id)?.state).toBe('blocked')
      expect(
        svc.m3Store
          .table('companion_cards')
          .list()
          .some((c) => c.kind === 'l2_confirm' && c.matterId === matter.id),
      ).toBe(true)

      // GET /__dafeiyu/companion/cards
      const cardsResp = await fakeWeb.dispatch('GET', `/__dafeiyu/companion/cards?sessionId=${cmpSessionId}&status=open`)
      expect(cardsResp.status).toBe(200)
      expect(cardsResp.json.cards.length).toBeGreaterThanOrEqual(3)

      // CSRF protection on card act
      const csrfFail = await fakeWeb.dispatch('POST', `/__dafeiyu/companion/cards/${cardsResp.json.cards[0].id}/act`, {
        body: { action: 'reject' },
      })
      expect(csrfFail.status).toBe(403)

      const csrfHeaders = { 'x-dafeiyu-csrf': '1' }

      // Seed cards for ALL 0-LLM deterministic actions
      const makeCard = async (partial: Partial<CompanionCard> & { id: string; kind: string }) => {
        const card: CompanionCard = {
          sessionId: cmpSessionId,
          title: partial.id,
          summary: `summary ${partial.id}`,
          status: 'open',
          payload: {},
          createdAt: new Date().toISOString(),
          ...partial,
        }
        await svc.m3Store.table('companion_cards').put(card.id, card)
        return card
      }

      const mResolve = await svc.memory.upsertMatter({ id: 'mtr_res', title: 'R', summary: 'R', state: 'active' })
      const mSnooze = await svc.memory.upsertMatter({ id: 'mtr_snz', title: 'S', summary: 'S', state: 'active' })
      const mReject = await svc.memory.upsertMatter({ id: 'mtr_rej', title: 'J', summary: 'J', state: 'active' })
      const mPick = await svc.memory.upsertMatter({ id: 'mtr_pck', title: 'P', summary: 'P', state: 'active' })
      const cmt = await svc.memory.upsertCommitment({
        id: 'cmt_cancel',
        actor: 'companion_promised',
        statement: 'Watch logs',
        kind: 'watch_condition',
        triggerSpec: { conditionSummary: 'error line' },
      })

      await makeCard({ id: 'c_resolved', kind: 'task_result', matterId: mResolve.id })
      await makeCard({ id: 'c_snooze', kind: 'followup', matterId: mSnooze.id })
      await makeCard({ id: 'c_cancel_cmt', kind: 'followup', commitmentId: cmt.id })
      await makeCard({ id: 'c_reject', kind: 'followup', matterId: mReject.id })
      await makeCard({
        id: 'c_kb_auth',
        kind: 'kb_auth',
        payload: { vaultDir },
      })
      await makeCard({ id: 'c_kb_standalone', kind: 'kb_auth' })
      await makeCard({ id: 'c_pick_ws', kind: 'workspace_confirm', matterId: mPick.id })

      followups.length = 0
      injects.length = 0

      // 1) resolved
      let r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_resolved/act', {
        headers: csrfHeaders,
        body: { action: 'resolved' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('matters').get(mResolve.id)?.state).toBe('done')
      expect(svc.m3Store.table('companion_cards').get('c_resolved')?.status).toBe('resolved')

      // 2) snooze
      const snoozeUntil = '2026-12-25T09:00:00.000Z'
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_snooze/act', {
        headers: csrfHeaders,
        body: { action: 'snooze', snoozeUntil },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('matters').get(mSnooze.id)?.state).toBe('snoozed')
      expect(svc.m3Store.table('matters').get(mSnooze.id)?.snoozeUntil).toBe(snoozeUntil)

      // 3) cancel_commitment
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_cancel_cmt/act', {
        headers: csrfHeaders,
        body: { action: 'cancel_commitment' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('commitments').get(cmt.id)?.state).toBe('cancelled')

      // 4) reject
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_reject/act', {
        headers: csrfHeaders,
        body: { action: 'reject' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('companion_cards').get('c_reject')?.status).toBe('dismissed')
      expect(svc.m3Store.getProactivityState().matterCooldowns[mReject.id]).toBeTruthy()

      // 5) kb_authorize rejects unset or mismatched vaultDir, and succeeds only when matching Settings vaultDir
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_kb_auth/act', {
        headers: csrfHeaders,
        body: { action: 'kb_authorize' },
      })
      expect(r.status).toBe(400)
      expect(r.json.code).toBe('missing_vault_dir')
      expect(svc.m3Store.getCompanionMeta().kbConfig.writeAuthorized).toBe(false)

      await svc.wikiBridge.configure({ enabled: true, vaultDir })
      const otherVaultDir = path.join(path.dirname(vaultDir), 'other-vault')
      await makeCard({
        id: 'c_kb_auth_mismatch',
        kind: 'kb_auth',
        payload: { vaultDir: otherVaultDir },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_kb_auth_mismatch/act', {
        headers: csrfHeaders,
        body: { action: 'kb_authorize' },
      })
      expect(r.status).toBe(400)
      expect(r.json.code).toBe('vault_dir_mismatch')
      expect(svc.m3Store.getCompanionMeta().kbConfig.writeAuthorized).toBe(false)
      expect(svc.m3Store.getCompanionMeta().kbConfig.vaultDir).toBe(vaultDir)

      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_kb_auth/act', {
        headers: csrfHeaders,
        body: { action: 'kb_authorize' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.getCompanionMeta().kbConfig.writeAuthorized).toBe(true)
      expect(svc.m3Store.getCompanionMeta().kbConfig.mode).toBe('candidates_write')

      // Write a real candidate so kb_revoke can revoke it cleanly
      const written = await svc.wikiBridge.writeCandidate({
        memoryId: 'mem_kb_1',
        sourceRef: 'cmp_1:turn:1',
        topicKey: 'test-topic',
        suggestedTarget: 'knowledge',
        title: 'Test candidate note',
        body: 'Safe test note content.',
      })
      expect(written.status).toBe('written')
      if (written.status !== 'written') throw new Error('expected written')
      await makeCard({ id: 'c_kb_revoke', kind: 'task_result', kbSyncId: written.syncRecord.id })

      // 6) kb_revoke
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_kb_revoke/act', {
        headers: csrfHeaders,
        body: { action: 'kb_revoke' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('kb_sync_records').get(written.syncRecord.id)?.status).toBe('revoked')

      // 7) kb_standalone
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_kb_standalone/act', {
        headers: csrfHeaders,
        body: { action: 'kb_standalone' },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.getCompanionMeta().kbConfig.writeAuthorized).toBe(false)

      // 8) pick_workspace
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_pick_ws/act', {
        headers: csrfHeaders,
        body: { action: 'pick_workspace', targetWorkspace: allowedWs },
      })
      expect(r.status).toBe(200)
      expect(svc.m3Store.table('matters').get(mPick.id)?.targetWorkspace).toBe(allowedWs)

      // ZERO LLM calls across all 8 deterministic card actions, and silent receipt injected for each!
      expect(followups).toHaveLength(0)
      expect(injects).toHaveLength(8)

      // Guarded execution actions via Sentinel
      const dispatchSpy = vi.spyOn(svc, 'dispatchTask').mockResolvedValue({
        card: taskCard,
        status: 'queued',
      })

      // approve_l2 attempting L3 command (`git push`) must NOT bypass L3 approval
      await makeCard({
        id: 'c_l2_escalate',
        kind: 'l2_confirm',
        targetWorkspace: allowedWs,
        payload: { commandPreview: 'git push origin main', prompt: 'Push code' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l2_escalate/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2' },
      })
      expect(r.status).toBe(403)
      expect(dispatchSpy).not.toHaveBeenCalled()
      expect(svc.m3Store.table('companion_cards').get('c_l2_escalate')?.status).toBe('open')

      // approve_l3 attempting destructive L4 command (`rm -rf /`) MUST be hard-denied
      await makeCard({
        id: 'c_l4_deny',
        kind: 'l3_confirm',
        targetWorkspace: allowedWs,
        payload: { commandPreview: 'rm -rf /', prompt: 'Wipe disk' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l4_deny/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l3' },
      })
      expect(r.status).toBe(403)
      expect(dispatchSpy).not.toHaveBeenCalled()

      // approve_l3 outside allowlist MUST be hard-denied
      await makeCard({
        id: 'c_l3_outside',
        kind: 'l3_confirm',
        targetWorkspace: outsideWs,
        payload: { commandPreview: 'git commit -m "test"', prompt: 'Commit' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l3_outside/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l3' },
      })
      expect(r.status).toBe(403)
      expect(dispatchSpy).not.toHaveBeenCalled()

      // Valid approve_l2 inside allowlist dispatches cleanly
      await makeCard({
        id: 'c_l2_ok',
        kind: 'l2_confirm',
        matterId: matter.id,
        targetWorkspace: allowedWs,
        payload: { commandPreview: 'npm test', prompt: 'Run tests' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l2_ok/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2' },
      })
      expect(r.status).toBe(200)
      expect(dispatchSpy).toHaveBeenCalledTimes(1)
      expect(svc.m3Store.table('companion_cards').get('c_l2_ok')?.status).toBe('resolved')

      // Mode switch companion <-> legacy_m2 preserves all M2 & M3 records
      const m2CardsBefore = svc.store.table('task_cards').list().map((c) => c.id).sort()
      const m3MattersBefore = svc.m3Store.table('matters').list().map((m) => m.id).sort()
      const m3MemsBefore = svc.m3Store.table('memories').list().map((m) => m.id).sort()

      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/mode', {
        headers: csrfHeaders,
        body: { mode: 'legacy_m2' },
      })
      expect(r.status).toBe(200)
      expect(r.json.state.mode).toBe('legacy_m2')

      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/mode', {
        headers: csrfHeaders,
        body: { mode: 'companion' },
      })
      expect(r.status).toBe(200)
      expect(r.json.state.mode).toBe('companion')

      expect(svc.store.table('task_cards').list().map((c) => c.id).sort()).toEqual(m2CardsBefore)
      expect(svc.m3Store.table('matters').list().map((m) => m.id).sort()).toEqual(m3MattersBefore)
      expect(svc.m3Store.table('memories').list().map((m) => m.id).sort()).toEqual(m3MemsBefore)
    } finally {
      await svc.stop()
    }
  })

  it('renders live companion drawers (matters, memory search/edit/forget, settings KB/catchup) and server-hydrated card actions with clean copy and 4-way locale parity', async () => {
    const mini = createMiniReactRuntime()
    vi.doMock('react', () => mini.react)
    vi.resetModules()

    const { DafeiyuApiClient, createDafeiyuClientStore, FALLBACK_EN, FALLBACK_ZH } = await import(
      '../src/client/api.js'
    )
    const { createCompanionActivityTab } = await import('../src/client/companion-activity-tab.js')
    const { createCompanionMemoryTab } = await import('../src/client/companion-memory-tab.js')
    const { createCompanionCustomTab } = await import('../src/client/companion-custom-tab.js')
    const { createCompanionTurnTail } = await import('../src/client/companion-cards.js')

    // 4-way locale parity check
    const enJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/en.json'), 'utf8'),
    )
    const zhJson = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'locale/zh.json'), 'utf8'),
    )
    const enJsonKeys = collectLeafKeys(enJson).sort()
    const zhJsonKeys = collectLeafKeys(zhJson).sort()
    expect(enJsonKeys).toEqual(Object.keys(FALLBACK_EN).sort())
    expect(zhJsonKeys).toEqual(Object.keys(FALLBACK_ZH).sort())
    expect(enJsonKeys).toEqual(zhJsonKeys)

    const requests: Array<{ method: string; url: string; body?: any }> = []
    let memoriesDb = [
      {
        id: 'mem_u1',
        layer: 'user',
        canonicalKey: 'user:pref',
        status: 'active',
        provenance: [
          { sourceKind: 'companion_chat', sourceRef: 'cmp_1', observedAt: '2026-12-24T00:00:00Z', confidence: 0.9, userConfirmed: true },
        ],
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:00Z',
        title: '回复风格偏好',
        summary: '偏好简短直接的中文答复',
        content: '偏好简短直接的中文答复',
      },
      {
        id: 'mem_p1',
        layer: 'project',
        canonicalKey: 'project:alpha',
        status: 'active',
        provenance: [
          { sourceKind: 'm2_migration', sourceRef: 'm2:MEMORY.md', observedAt: '2026-12-24T00:00:00Z', confidence: 0.9, userConfirmed: true },
        ],
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:00Z',
        title: 'Alpha 服务',
        summary: '使用 TypeScript 与 Vitest',
        content: '使用 TypeScript 与 Vitest',
      },
    ]
    let mattersDb: MatterItem[] = [
      {
        id: 'mtr_1',
        title: '修复回调延迟',
        summary: '跟进线上超时问题',
        state: 'active',
        nextStep: '查看重试间隔配置',
        linkedTaskCardIds: ['tc_1'],
        linkedCommitmentIds: [],
        linkedSourceRefs: [],
        lastActivityAt: '2026-12-24T02:00:00Z',
        createdAt: '2026-12-24T01:00:00Z',
        updatedAt: '2026-12-24T02:00:00Z',
      },
    ]
    let commitmentsDb: CommitmentItem[] = [
      {
        id: 'cmt_1',
        actor: 'companion_promised',
        statement: '有新报错时提醒你',
        kind: 'watch_condition',
        triggerSpec: { conditionSummary: '日志出现 ERROR' },
        state: 'active',
        actionPolicy: 'notify_only',
        createdAt: '2026-12-24T01:00:00Z',
        updatedAt: '2026-12-24T01:00:00Z',
      },
    ]
    let kbRecords = [
      {
        id: 'kbs_1',
        candidateRelPath: 'candidates/2026-12-24-alpha.md',
        memoryId: 'mem_p1',
        sourceRef: 'cmp_1',
        topicKey: 'alpha',
        contentHash: 'abc',
        suggestedTarget: 'knowledge',
        writtenAt: '2026-12-24T03:00:00Z',
        status: 'written',
      },
    ]

    const fetchStub = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ method, url, body })

      if (url.endsWith('/__dafeiyu/companion/state')) {
        return new Response(
          JSON.stringify({
            mode: 'companion',
            onboarded: true,
            activeSegmentId: 'cmp_1',
            segmentsCount: 1,
            unreadCount: 0,
            sourceConsent: { dsh: true, codex: false, agy: false, github: false, folder: false },
            globalBgProactiveEnabled: true,
            legacyWorkspace: { workspaceId: 'ws_legacy', hidden: true, archived: false },
            kbConfig: { enabled: true, vaultDir: '/tmp/my-wiki', mode: 'candidates_write', writeAuthorized: true },
            resumedFromDisk: false,
            catchupStatus: {
              reason: 'sleep_wake',
              completed: false,
              pendingCount: 2,
              failedCount: 1,
              updatedAt: '2026-12-24T04:00:00Z',
            },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/__dafeiyu/companion/cards') && method === 'GET') {
        return new Response(
          JSON.stringify({
            cards: [
              {
                id: 'card_srv_1',
                kind: 'task_result',
                sessionId: 'cmp_1',
                title: '检查已完成',
                summary: '可以确认下一步',
                status: 'open',
                matterId: 'mtr_1',
                payload: {},
                createdAt: '2026-12-24T04:00:00Z',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.match(/\/__dafeiyu\/companion\/cards\/[^/]+\/act$/)) {
        return new Response(
          JSON.stringify({
            ok: true,
            card: {
              id: 'card_srv_1',
              kind: 'task_result',
              sessionId: 'cmp_1',
              title: '检查已完成',
              summary: '可以确认下一步',
              status: 'resolved',
              payload: {},
              createdAt: '2026-12-24T04:00:00Z',
            },
            receiptInjected: true,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/activity-view') && method === 'GET') {
        return new Response(
          JSON.stringify({
            followUps: commitmentsDb.map((c) => ({
              id: c.id,
              kind: 'commitment',
              title: c.statement,
              status: c.state === 'paused' ? 'paused' : 'active',
              checkIntervalMinutes: 60,
              scopeLabel: 'companion',
              conditionSummary: c.triggerSpec.conditionSummary,
              nextCheckInQuietHours: false,
            })),
            standaloneMatters: mattersDb.map((m) => ({
              id: m.id,
              kind: 'matter',
              title: m.title,
              status: m.state === 'blocked' ? 'blocked' : 'active',
              checkIntervalMinutes: 60,
              scopeLabel: 'companion',
              conditionSummary: m.summary,
              nextCheckInQuietHours: false,
            })),
            globalCheck: {
              enabled: true,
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
      if (url.includes('/__dafeiyu/companion/matters') && method === 'GET') {
        return new Response(JSON.stringify({ matters: mattersDb }), { status: 200 })
      }
      if (url.match(/\/__dafeiyu\/companion\/matters\/[^/]+$/) && method === 'PATCH') {
        const id = url.split('/').pop()!
        mattersDb = mattersDb.map((m) => (m.id === id ? { ...m, ...body } : m))
        return new Response(JSON.stringify({ ok: true, matter: mattersDb.find((m) => m.id === id) }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/commitments') && method === 'GET') {
        return new Response(JSON.stringify({ commitments: commitmentsDb }), { status: 200 })
      }
      if (url.match(/\/__dafeiyu\/companion\/commitments\/[^/]+$/) && method === 'PATCH') {
        const id = url.split('/').pop()!
        commitmentsDb = commitmentsDb.map((c) => (c.id === id ? { ...c, ...body } : c))
        return new Response(JSON.stringify({ ok: true, commitment: commitmentsDb.find((c) => c.id === id) }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/memories') && method === 'GET') {
        return new Response(JSON.stringify({ memories: memoriesDb }), { status: 200 })
      }
      if (url.match(/\/__dafeiyu\/companion\/memories\/[^/]+$/) && method === 'PATCH') {
        const id = url.split('/').pop()!
        memoriesDb = memoriesDb.map((m) => (m.id === id ? { ...m, ...body } : m))
        return new Response(JSON.stringify({ ok: true, current: memoriesDb.find((m) => m.id === id) }), { status: 200 })
      }
      if (url.match(/\/__dafeiyu\/companion\/memories\/[^/]+$/) && method === 'DELETE') {
        const id = url.split('/').pop()!
        memoriesDb = memoriesDb.filter((m) => m.id !== id)
        return new Response(JSON.stringify({ ok: true, forgotten: true }), { status: 200 })
      }
      if (url.includes('/__dafeiyu/companion/kb/status')) {
        return new Response(
          JSON.stringify({
            status: {
              enabled: true,
              available: true,
              mode: 'candidates_write',
              vaultDir: '/tmp/my-wiki',
              writeAuthorized: true,
              awikiAvailable: false,
            },
            records: kbRecords,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/__dafeiyu/companion/kb/revoke') && method === 'POST') {
        kbRecords = kbRecords.map((rec) =>
          rec.id === body?.syncRecordId ? { ...rec, status: 'revoked' } : rec,
        )
        return new Response(JSON.stringify({ ok: true, revoked: true }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const store = createDafeiyuClientStore({
      api: new DafeiyuApiClient(fetchStub as any),
      locale: { current: 'zh' },
    })

    await store.refreshCompanionState()
    await flushAsync()

    // Server-hydrated cards appear and dispatch POST /companion/cards/:id/act
    const TurnTail = createCompanionTurnTail(store)
    mini.mount(TurnTail, { sessionId: 'cmp_1', turn: 1 })
    const cardText = mini.textOf()
    expect(cardText).toContain('检查已完成')
    assertNoForbiddenJargon(cardText, 'hydrated card')
    const doneCardBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '已处理')[0]!
    expect(doneCardBtn).toBeDefined()
    await doneCardBtn.props.onClick()
    await flushAsync()
    expect(
      requests.some(
        (req) =>
          req.method === 'POST' &&
          req.url.endsWith('/__dafeiyu/companion/cards/card_srv_1/act') &&
          req.body?.action === 'resolved',
      ),
    ).toBe(true)
    mini.unmount()

    // Activity tab: live list + expand + pause commitment
    const ActivityTab = createCompanionActivityTab(store)
    await store.refreshCompanionActivityView()
    mini.mount(ActivityTab)
    await flushAsync()
    mini.rerender()
    const mattersText = mini.textOf()
    expect(mattersText).toContain('有新报错时提醒你')
    expect(mattersText).toContain('修复回调延迟')
    assertNoForbiddenJargon(mattersText, 'activity tab')

    const rowHead = mini.findAll((n) => n.props?.className === 'dfy-activity-row-head')[0]!
    rowHead.props.onClick()
    mini.rerender()
    const pauseBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '暂停')[0]!
    await pauseBtn.props.onClick()
    await flushAsync()
    expect(
      requests.some(
        (req) =>
          req.method === 'PATCH' &&
          req.url.endsWith('/__dafeiyu/companion/commitments/cmt_1') &&
          req.body?.state === 'paused',
      ),
    ).toBe(true)
    mini.unmount()

    // Memory tab: 4 natural sections, inline edit (纠正), forget
    const MemoryTab = createCompanionMemoryTab(store)
    mini.mount(MemoryTab)
    await flushAsync()
    mini.rerender()
    const memText = mini.textOf()
    expect(memText).toContain('关于你')
    expect(memText).toContain('你的偏好')
    expect(memText).toContain('你的项目')
    expect(memText).toContain('最近的经历')
    expect(memText).toContain('回复风格偏好')
    expect(memText).toContain('Alpha 服务')
    assertNoForbiddenJargon(memText, 'memory tab')

    const editBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '纠正')[0]!
    editBtn.props.onClick()
    mini.rerender()
    const summaryArea = mini.findAll((n) => n.type === 'textarea')[0]!
    summaryArea.props.onChange({ target: { value: '更喜欢简洁要点式回复' } })
    mini.rerender()
    const saveMemBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '保存')[0]!
    await saveMemBtn.props.onClick()
    await flushAsync()
    expect(
      requests.some(
        (req) =>
          req.method === 'PATCH' &&
          req.url.endsWith('/__dafeiyu/companion/memories/mem_u1') &&
          req.body?.summary === '更喜欢简洁要点式回复',
      ),
    ).toBe(true)

    const forgetBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '忘记')[0]!
    await forgetBtn.props.onClick()
    await flushAsync()
    expect(
      requests.some((req) => req.method === 'DELETE' && req.url.endsWith('/__dafeiyu/companion/memories/mem_u1')),
    ).toBe(true)
    mini.unmount()

    // Custom tab: honest catch-up incomplete status, KB sync revoke, collapsed advanced settings
    const CustomTab = createCompanionCustomTab(store)
    mini.mount(CustomTab)
    await flushAsync()
    mini.rerender()
    const settingsText = mini.textOf()
    expect(settingsText).toContain('2')
    expect(settingsText).toContain('1')
    expect(settingsText).toContain('candidates/2026-12-24-alpha.md')
    expect(settingsText).toContain('高级设置')
    assertNoForbiddenJargon(settingsText, 'custom tab')

    const revokeBtn = mini.findAll((n) => n.type === 'button' && mini.textOf(n) === '撤回')[0]!
    await revokeBtn.props.onClick()
    await flushAsync()
    expect(
      requests.some(
        (req) =>
          req.method === 'POST' &&
          req.url.endsWith('/__dafeiyu/companion/kb/revoke') &&
          req.body?.syncRecordId === 'kbs_1',
      ),
    ).toBe(true)

    // Ensure styles.ts has zero literal colors (#hex / rgb / hsl)
    const stylesSource = await fs.readFile(path.resolve(process.cwd(), 'src/client/styles.ts'), 'utf8')
    expect(stylesSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stylesSource).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)

    // Ensure companion client modules never use dangerouslySetInnerHTML
    for (const file of [
      'src/client/companion-cards.ts',
      'src/client/companion-activity-tab.ts',
      'src/client/companion-memory-tab.ts',
      'src/client/companion-custom-tab.ts',
      'src/client/companion-panel.ts',
      'src/client/companion-main.ts',
    ]) {
      const src = await fs.readFile(path.resolve(process.cwd(), file), 'utf8')
      expect(src).not.toContain('dangerouslySetInnerHTML')
    }

    mini.unmount()
    store.dispose()
  })

  it('Fix Round 1: hard-denies L4 on approve_l3, prevents L2/L3 tier downgrades and attention workspace mismatches, preserves readonly accessMode, and resolves cwd_allowlist attentions on pick_workspace', async () => {
    const dshHome = await makeTempDir('dfy-r1-')
    const allowedWs = await makeTempDir('dfy-r1-allowed-')
    const outsideWs = await makeTempDir('dfy-r1-outside-')

    const ctx = new Context()
    const createdAgents = new Map<string, any>()
    const injects: Array<{ sessionId: string; msg: any }> = []
    const fakeWeb = createFakeWebServer()

    ctx.provide('storageDomain', makeMockStorageDomain() as any)
    ctx.provide('homePaths', { resolveDshHome: () => dshHome } as any)
    ctx.provide('webServer', fakeWeb.service as any)
    ctx.provide('agents', {
      async create(opts: any) {
        const sessionId = opts.sessionId
        const agentCtx = new Context()
        const agent = {
          id: sessionId,
          status: 'idle',
          session: { id: sessionId, header: { origin: opts.meta?.origin, cwd: opts.meta?.cwd } },
          async followup() {},
          async inject(msg: any) {
            injects.push({ sessionId, msg })
          },
          async dispose() {},
        }
        createdAgents.set(sessionId, agent)
        await opts.setup?.(agentCtx)
        return {
          agent,
          dispose: async () => {
            createdAgents.delete(sessionId)
          },
        }
      },
      async resume(opts: any) {
        return this.create(opts)
      },
      get: (id: string) => createdAgents.get(id),
    } as any)

    const svc = new DafeiyuService(ctx)
    await (svc as any)[Symbol.for('cordis.init')]()

    try {
      await svc.updateSettings({ allowlistRoots: [allowedWs], language: 'zh' })
      const ensured = await svc.companion.ensureActiveSession()
      const cmpSessionId = ensured.segment!.sessionId
      const csrfHeaders = { 'x-dafeiyu-csrf': '1' }

      const nowIso = new Date().toISOString()
      const stubTaskCard: TaskCard = {
        id: 'tc_r1',
        title: 'R1 Task',
        description: '',
        status: 'blocked',
        priority: 'normal',
        engine: 'dsh',
        cwd: allowedWs,
        origin: 'manual',
        isCandidate: false,
        followUpCount: 0,
        tags: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      await svc.store.table('task_cards').put(stubTaskCard.id, stubTaskCard)

      const dispatchSpy = vi.spyOn(svc, 'dispatchTask').mockResolvedValue({
        card: stubTaskCard,
        status: 'queued',
      })
      const resolveSpy = vi.spyOn(svc.tasks, 'resolveAttention').mockImplementation(async (id, input) => {
        const cur = svc.store.table('attention_items').get(id)!
        const resolved = {
          ...cur,
          status: 'resolved' as const,
          resolvedAt: new Date().toISOString(),
          resolution: input.decision,
        }
        await svc.store.table('attention_items').put(id, resolved)
        return resolved
      })

      const putCard = async (partial: Partial<CompanionCard> & { id: string; kind: string }) => {
        const card: CompanionCard = {
          sessionId: cmpSessionId,
          title: partial.id,
          summary: `summary ${partial.id}`,
          status: 'open',
          payload: {},
          createdAt: new Date().toISOString(),
          ...partial,
        }
        await svc.m3Store.table('companion_cards').put(card.id, card)
      }

      // Critical #1: approve_l3 hard-denies non-destructive L4 (isExternalSend: true and permissionLevel: 'L4')
      await putCard({
        id: 'c_l4_ext_send',
        kind: 'l3_confirm',
        targetWorkspace: allowedWs,
        payload: { isExternalSend: true, prompt: 'Send external email' },
      })
      await putCard({
        id: 'c_l4_explicit_level',
        kind: 'l3_confirm',
        permissionLevel: 'L4',
        targetWorkspace: allowedWs,
        payload: { prompt: 'Run L4 operation' },
      })
      let r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l4_ext_send/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l3' },
      })
      expect(r.status).toBe(403)
      expect(svc.m3Store.table('companion_cards').get('c_l4_ext_send')?.status).toBe('open')

      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l4_explicit_level/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l3' },
      })
      expect(r.status).toBe(403)
      expect(svc.m3Store.table('companion_cards').get('c_l4_explicit_level')?.status).toBe('open')
      expect(dispatchSpy).not.toHaveBeenCalled()

      // Critical #2a: approve_l2 and dispatch_readonly on l3_confirm card without commandPreview MUST return 403
      await putCard({
        id: 'c_l3_no_cmd',
        kind: 'l3_confirm',
        targetWorkspace: allowedWs,
        payload: { prompt: 'Protected L3 action' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l3_no_cmd/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2' },
      })
      expect(r.status).toBe(403)
      expect(r.json.code).toBe('tier_downgrade_denied')

      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_l3_no_cmd/act', {
        headers: csrfHeaders,
        body: { action: 'dispatch_readonly' },
      })
      expect(r.status).toBe(403)
      expect(r.json.code).toBe('tier_downgrade_denied')
      expect(svc.m3Store.table('companion_cards').get('c_l3_no_cmd')?.status).toBe('open')
      expect(dispatchSpy).not.toHaveBeenCalled()

      // Critical #2b: approval attention validates kind and dispatchReq.cwd match
      await svc.store.table('attention_items').put('att_appr_1', {
        id: 'att_appr_1',
        kind: 'approval',
        title: 'Approve workspace-write',
        summary: 'Confirm write in allowedWs',
        relatedId: stubTaskCard.id,
        payload: {
          dispatchReq: {
            taskCardId: stubTaskCard.id,
            prompt: 'Write patch',
            engine: 'agy',
            cwd: allowedWs,
            permissionTier: 'workspace-write',
            origin: 'user',
            accessMode: 'workspace-write',
          },
        },
        status: 'open',
        createdAt: nowIso,
      })
      await putCard({
        id: 'c_appr_ws',
        kind: 'l2_confirm',
        targetWorkspace: allowedWs,
        payload: { attentionId: 'att_appr_1' },
      })

      // Mismatched body.targetWorkspace -> HTTP 400, attention stays open
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_appr_ws/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2', targetWorkspace: outsideWs },
      })
      expect(r.status).toBe(400)
      expect(r.json.code).toBe('workspace_mismatch')
      expect(svc.store.table('attention_items').get('att_appr_1')?.status).toBe('open')
      expect(resolveSpy).not.toHaveBeenCalled()

      // Matching workspace resolves real approval attention
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_appr_ws/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2', targetWorkspace: allowedWs },
      })
      expect(r.status).toBe(200)
      expect(resolveSpy).toHaveBeenCalledWith('att_appr_1', { decision: 'allow_once' })
      expect(svc.store.table('attention_items').get('att_appr_1')?.status).toBe('resolved')
      expect(svc.m3Store.table('companion_cards').get('c_appr_ws')?.status).toBe('resolved')

      // approve_l2 MUST refuse to resolve a cwd_allowlist attention item
      await svc.store.table('attention_items').put('att_cwd_deny', {
        id: 'att_cwd_deny',
        kind: 'cwd_allowlist',
        title: 'Allow outside dir',
        summary: 'Outside allowlist',
        relatedId: stubTaskCard.id,
        payload: {
          cwd: outsideWs,
          dispatchReq: {
            taskCardId: stubTaskCard.id,
            prompt: 'Inspect outside',
            engine: 'dsh',
            cwd: outsideWs,
            permissionTier: 'readonly',
            origin: 'user',
            accessMode: 'readonly',
          },
        },
        status: 'open',
        createdAt: nowIso,
      })
      await putCard({
        id: 'c_wrong_kind',
        kind: 'l2_confirm',
        targetWorkspace: outsideWs,
        payload: { attentionId: 'att_cwd_deny' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_wrong_kind/act', {
        headers: csrfHeaders,
        body: { action: 'approve_l2' },
      })
      expect(r.status).toBe(400)
      expect(r.json.code).toBe('invalid_attention_kind')
      expect(svc.store.table('attention_items').get('att_cwd_deny')?.status).toBe('open')

      // Important #3: dispatch_readonly and L0/L1 pick_workspace pass accessMode: 'readonly'
      dispatchSpy.mockClear()
      await putCard({
        id: 'c_ro_dispatch',
        kind: 'task_result',
        targetWorkspace: allowedWs,
        payload: { prompt: 'Read logs' },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_ro_dispatch/act', {
        headers: csrfHeaders,
        body: { action: 'dispatch_readonly' },
      })
      expect(r.status).toBe(200)
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ permissionTier: 'readonly', accessMode: 'readonly' }),
      )

      dispatchSpy.mockClear()
      await putCard({
        id: 'c_pick_ro',
        kind: 'workspace_confirm',
        payload: {
          pendingDispatch: {
            permissionLevel: 'L0',
            prompt: 'Inspect repo',
            engine: 'dsh',
          },
        },
      })
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_pick_ro/act', {
        headers: csrfHeaders,
        body: { action: 'pick_workspace', targetWorkspace: allowedWs },
      })
      expect(r.status).toBe(200)
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ permissionTier: 'readonly', accessMode: 'readonly' }),
      )

      // Important #4: pick_workspace validates and resolves open cwd_allowlist attention
      resolveSpy.mockClear()
      await putCard({
        id: 'c_pick_cwd_att',
        kind: 'workspace_confirm',
        targetWorkspace: outsideWs,
        payload: { attentionId: 'att_cwd_deny' },
      })
      // Mismatched workspace -> HTTP 400, attention & card remain open
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_pick_cwd_att/act', {
        headers: csrfHeaders,
        body: { action: 'pick_workspace', targetWorkspace: allowedWs },
      })
      expect(r.status).toBe(400)
      expect(r.json.code).toBe('workspace_mismatch')
      expect(svc.store.table('attention_items').get('att_cwd_deny')?.status).toBe('open')
      expect(svc.m3Store.table('companion_cards').get('c_pick_cwd_att')?.status).toBe('open')
      expect(resolveSpy).not.toHaveBeenCalled()

      // Matching workspace resolves cwd_allowlist attention cleanly
      r = await fakeWeb.dispatch('POST', '/__dafeiyu/companion/cards/c_pick_cwd_att/act', {
        headers: csrfHeaders,
        body: { action: 'pick_workspace', targetWorkspace: outsideWs },
      })
      expect(r.status).toBe(200)
      expect(resolveSpy).toHaveBeenCalledWith('att_cwd_deny', { decision: 'allow_once' })
      expect(svc.store.table('attention_items').get('att_cwd_deny')?.status).toBe('resolved')
      expect(svc.m3Store.table('companion_cards').get('c_pick_cwd_att')?.status).toBe('resolved')
    } finally {
      await svc.stop()
    }
  })
})
