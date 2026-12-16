import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULTS } from '../src/shared/constants.js'
import type { SourceAdapter } from '../src/shared/schemas.js'
import { createDafeiyuRegistries } from '../src/host/registry.js'
import {
  DafeiyuPaths,
  DafeiyuStore,
  atomicWriteFile,
  createInMemoryDomain,
  dafeiyuDomainSchemas,
  dafeiyuDomainSpec,
} from '../src/host/storage.js'
import { createTempDshHome, createTestStore } from './setup.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe('storage domain, filesystem helpers, and registries', () => {
  it('exposes dafeiyu_v1 domain spec with all 14 zod table schemas', () => {
    expect(dafeiyuDomainSpec.name).toBe('dafeiyu_v1')
    expect(dafeiyuDomainSpec.version).toBe(1)
    expect(Object.keys(dafeiyuDomainSchemas).sort()).toEqual([
      'attention_items',
      'daily_budgets',
      'deferred_notifications',
      'dismissed_refs',
      'feedback_events',
      'habit_proposals',
      'meta',
      'recaps',
      'segments',
      'sentinel_rules',
      'sink_connections',
      'source_cursors',
      'task_cards',
      'task_runs',
    ])
  })

  it('ensureLayout creates directory tree and seeds USER/MEMORY/HABITS without overwriting existing content', async () => {
    const tmp = await createTempDshHome()
    cleanups.push(tmp.cleanup)

    const paths = new DafeiyuPaths(tmp.dshHome)
    expect(paths.root).toBe(path.join(tmp.dshHome, 'dafeiyu'))
    expect(paths.leaseFile).toBe(path.join(paths.root, 'owner.lease'))

    await paths.ensureLayout()

    const expectedDirs = [
      paths.memoryDir,
      paths.snapshotsDir,
      paths.activityDir,
      paths.segmentsDir,
      paths.recapsDir,
      paths.watchersDir,
      paths.runsDir,
      paths.workspaceDir,
    ]
    for (const dir of expectedDirs) {
      const stat = await fs.stat(dir)
      expect(stat.isDirectory()).toBe(true)
    }

    const userFile = paths.memoryFile('user')
    const memoryFile = paths.memoryFile('memory')
    const habitsFile = paths.memoryFile('habits')
    expect(path.basename(userFile)).toBe('USER.md')
    expect(path.basename(memoryFile)).toBe('MEMORY.md')
    expect(path.basename(habitsFile)).toBe('HABITS.md')

    expect(await fs.readFile(userFile, 'utf8')).not.toBeUndefined()
    expect(await fs.readFile(memoryFile, 'utf8')).not.toBeUndefined()
    expect(await fs.readFile(habitsFile, 'utf8')).not.toBeUndefined()

    await fs.writeFile(userFile, 'custom user profile', 'utf8')
    await paths.ensureLayout()
    expect(await fs.readFile(userFile, 'utf8')).toBe('custom user profile')
  })

  it('atomicWriteFile overwrites cleanly and leaves no .tmp sibling files', async () => {
    const tmp = await createTempDshHome()
    cleanups.push(tmp.cleanup)

    const targetDir = path.join(tmp.dshHome, 'dafeiyu', 'nested')
    const targetFile = path.join(targetDir, 'data.txt')

    await atomicWriteFile(targetFile, 'first')
    expect(await fs.readFile(targetFile, 'utf8')).toBe('first')

    await atomicWriteFile(targetFile, 'second')
    expect(await fs.readFile(targetFile, 'utf8')).toBe('second')

    const entries = await fs.readdir(targetDir)
    expect(entries).toEqual(['data.txt'])

    // Failure during rename (e.g. target is an existing directory) cleans up .tmp file
    const dirTarget = path.join(targetDir, 'existing-dir')
    await fs.mkdir(dirTarget)
    await expect(atomicWriteFile(dirTarget, 'cannot overwrite dir')).rejects.toThrow()
    const entriesAfterFail = await fs.readdir(targetDir)
    expect(entriesAfterFail.sort()).toEqual(['data.txt', 'existing-dir'])
  })

  it('readMemorySnapshot enforces 2000/4000/3000 char caps and appends [truncated]', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await fs.writeFile(ctx.paths.memoryFile('user'), 'u'.repeat(2500), 'utf8')
    await fs.writeFile(ctx.paths.memoryFile('memory'), 'm'.repeat(4500), 'utf8')
    await fs.writeFile(ctx.paths.memoryFile('habits'), 'h'.repeat(3500), 'utf8')

    const snap = await ctx.store.readMemorySnapshot()
    expect(snap.user.length).toBeLessThanOrEqual(DEFAULTS.memoryCharLimits.user)
    expect(snap.memory.length).toBeLessThanOrEqual(DEFAULTS.memoryCharLimits.memory)
    expect(snap.habits.length).toBeLessThanOrEqual(DEFAULTS.memoryCharLimits.habits)
    expect(snap.user.endsWith('[truncated]')).toBe(true)
    expect(snap.memory.endsWith('[truncated]')).toBe(true)
    expect(snap.habits.endsWith('[truncated]')).toBe(true)
    expect(snap.hash).toMatch(/^[0-9a-f]{64}$/)

    await fs.writeFile(ctx.paths.memoryFile('user'), 'short user', 'utf8')
    const snap2 = await ctx.store.readMemorySnapshot()
    expect(snap2.user).toBe('short user')
    expect(snap2.user.includes('[truncated]')).toBe(false)
    expect(snap2.hash).not.toBe(snap.hash)
  })

  it('readRelativeFile reads inside root, returns null when missing, and rejects traversal outside root', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const credFile = path.join(ctx.dshHome, '.credentials.yaml')
    await fs.writeFile(credFile, 'secret: 123', 'utf8')

    const runPath = await ctx.store.writeRunOutput('run_01', 'run output body')
    expect(runPath).toBe(ctx.paths.runOutputFile('run_01'))
    const handoffPath = await ctx.store.writeHandoff(1, 'handoff body')
    expect(handoffPath).toBe(ctx.paths.handoffFile(1))

    expect(await ctx.store.readRelativeFile(path.relative(ctx.paths.root, runPath))).toBe('run output body')
    expect(await ctx.store.readRelativeFile(path.relative(ctx.paths.root, handoffPath))).toBe('handoff body')
    expect(await ctx.store.readRelativeFile('runs/does-not-exist.md')).toBeNull()

    await expect(ctx.store.readRelativeFile('../.credentials.yaml')).rejects.toThrow()
    await expect(ctx.store.readRelativeFile('memory/../../.credentials.yaml')).rejects.toThrow()
    await expect(ctx.store.readRelativeFile(credFile)).rejects.toThrow()
  })

  it('keeps pluginMeta.onboarded and settings.onboarded synchronized', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const initialMeta = ctx.store.getMeta()
    expect(initialMeta.onboarded).toBe(false)
    expect(ctx.store.getSettings().onboarded).toBe(false)

    await ctx.store.saveMeta({
      ...initialMeta,
      onboarded: true,
      settings: { ...initialMeta.settings, onboarded: false },
    })
    expect(ctx.store.getMeta().onboarded).toBe(true)
    expect(ctx.store.getMeta().settings.onboarded).toBe(true)
    expect(ctx.store.getSettings().onboarded).toBe(true)

    const updated = await ctx.store.updateSettings({ displayName: 'Whale', language: 'en' })
    expect(updated.displayName).toBe('Whale')
    expect(updated.language).toBe('en')
    expect(updated.onboarded).toBe(true)

    await ctx.store.updateSettings({ onboarded: false })
    expect(ctx.store.getMeta().onboarded).toBe(false)
    expect(ctx.store.getSettings().onboarded).toBe(false)
  })

  it('in-memory domain validates schemas and clones on read/write', async () => {
    const domain = createInMemoryDomain()
    cleanups.push(() => domain.close())

    const cards = domain.table('task_cards')
    await cards.put('tc_1', {
      id: 'tc_1',
      title: 'Initial',
      description: '',
      status: 'todo',
      priority: 'normal',
      engine: 'dsh',
      origin: 'manual',
      isCandidate: false,
      followUpCount: 0,
      createdAt: '2026-12-15T00:00:00Z',
      updatedAt: '2026-12-15T00:00:00Z',
      tags: ['a'],
    })

    const fetched = cards.get('tc_1')!
    fetched.tags.push('mutated')
    expect(cards.get('tc_1')!.tags).toEqual(['a'])

    await cards.update('tc_1', (cur) => ({ ...cur, title: 'Updated' }))
    expect(cards.get('tc_1')!.title).toBe('Updated')
    expect(cards.list()).toHaveLength(1)

    await expect(
      cards.put('bad', { id: 'bad' } as never),
    ).rejects.toThrow()

    expect(await cards.delete('tc_1')).toBe(true)
    expect(await cards.delete('tc_1')).toBe(false)
  })

  it('ExtensionRegistry rejects duplicate live IDs, returns idempotent disposer, and allows re-registration', () => {
    const registries = createDafeiyuRegistries()
    const makeSource = (id: string, label: string): SourceAdapter => ({
      id,
      label,
      async collect() {
        return { items: [], nextCursor: null }
      },
    })

    const s1 = makeSource('git', 'Git v1')
    const dispose1 = registries.sources.register(s1)
    expect(registries.sources.get('git')).toBe(s1)
    expect(registries.sources.list()).toEqual([s1])

    expect(() => registries.sources.register(makeSource('git', 'Duplicate'))).toThrow()

    dispose1()
    expect(registries.sources.get('git')).toBeUndefined()
    expect(registries.sources.list()).toEqual([])

    const s2 = makeSource('git', 'Git v2')
    const dispose2 = registries.sources.register(s2)
    expect(registries.sources.get('git')).toBe(s2)

    // Calling old disposer again is idempotent and does not remove s2
    dispose1()
    expect(registries.sources.get('git')).toBe(s2)

    dispose2()
    expect(registries.sources.list()).toEqual([])
  })

  it('seeds allowlistRoots with workspaceDir by default while preserving explicitly saved empty allowlistRoots', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const initialMeta = ctx.store.getMeta()
    expect(initialMeta.settings.allowlistRoots).toEqual([ctx.paths.workspaceDir])
    expect(ctx.store.getSettings().allowlistRoots).toEqual([ctx.paths.workspaceDir])

    await ctx.store.updateSettings({ allowlistRoots: [] })
    expect(ctx.store.getMeta().settings.allowlistRoots).toEqual([])
    expect(ctx.store.getSettings().allowlistRoots).toEqual([])
  })

  it('serializes concurrent meta writes across async put() delays and recovers chain after a rejected write', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const origTable = ctx.domain.table.bind(ctx.domain)
    let delayNextPut = true
    let failNextPut = false
    let markFirstPutStarted!: () => void
    const firstPutStarted = new Promise<void>((resolve) => {
      markFirstPutStarted = resolve
    })
    let releasePut!: () => void
    const gate = new Promise<void>((res) => {
      releasePut = res
    })

    const tableSpy = vi.spyOn(ctx.domain, 'table').mockImplementation(((name: any) => {
      const handle = origTable(name)
      if (name !== 'meta') return handle
      const origPut = handle.put.bind(handle)
      return {
        ...handle,
        put: async (key: string, val: any) => {
          if (failNextPut) {
            failNextPut = false
            throw new Error('Simulated meta write failure')
          }
          if (delayNextPut) {
            delayNextPut = false
            markFirstPutStarted()
            await gate
          }
          return origPut(key, val)
        },
      }
    }) as typeof ctx.domain.table)

    try {
      const updateSettingsPromise = ctx.store.updateSettings({
        onboarded: true,
        displayName: 'ConcurrentWhale',
      })
      await firstPutStarted

      const metaPatchPromise = (ctx.store as any).updateMeta((cur: any) => ({
        ...cur,
        activeSegmentId: 'seg_concurrent_1',
      }))

      releasePut()
      const [settingsAfter, metaAfter] = await Promise.all([updateSettingsPromise, metaPatchPromise])

      expect(settingsAfter.onboarded).toBe(true)
      expect(settingsAfter.displayName).toBe('ConcurrentWhale')
      expect(metaAfter.activeSegmentId).toBe('seg_concurrent_1')
      expect(ctx.store.getMeta()).toMatchObject({
        onboarded: true,
        activeSegmentId: 'seg_concurrent_1',
        settings: expect.objectContaining({
          onboarded: true,
          displayName: 'ConcurrentWhale',
        }),
      })

      // Rejected meta write rejects caller without poisoning subsequent writes or leaking unhandledRejection
      const unhandled: unknown[] = []
      const onUnhandled = (err: unknown) => unhandled.push(err)
      process.on('unhandledRejection', onUnhandled)
      try {
        failNextPut = true
        await expect(
          (ctx.store as any).updateMeta((cur: any) => ({ ...cur, activeSegmentId: 'seg_should_fail' })),
        ).rejects.toThrow('Simulated meta write failure')
        expect(ctx.store.getMeta().activeSegmentId).toBe('seg_concurrent_1')

        const recovered = await ctx.store.updateSettings({ language: 'en' })
        expect(recovered.language).toBe('en')
        expect(ctx.store.getMeta().activeSegmentId).toBe('seg_concurrent_1')
        await new Promise((r) => setTimeout(r, 0))
        expect(unhandled).toHaveLength(0)
      } finally {
        process.off('unhandledRejection', onUnhandled)
      }
    } finally {
      tableSpy.mockRestore()
    }
  })
})
