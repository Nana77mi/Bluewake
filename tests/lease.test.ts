import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OwnerLease, type LeaseRecord, type LeaseStatus } from '../src/host/lease.js'
import { atomicWriteFile, DafeiyuPaths } from '../src/host/storage.js'
import { createTempDshHome } from './setup.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

async function makeLeaseFile(): Promise<{ leaseFile: string; paths: DafeiyuPaths }> {
  const temp = await createTempDshHome()
  cleanups.push(temp.cleanup)
  const paths = new DafeiyuPaths(temp.dshHome)
  await paths.ensureLayout()
  return { leaseFile: paths.leaseFile, paths }
}

describe('OwnerLease', () => {
  it('acquires lease when owner.lease does not exist with expiresAt = now + 30_000', async () => {
    const { leaseFile } = await makeLeaseFile()
    let now = 1_000_000
    const lease = new OwnerLease({
      leaseFile,
      pid: 1001,
      hostKind: 'desktop',
      now: () => now,
      isPidAlive: () => true,
    })
    cleanups.push(() => lease.stop())

    const status = await lease.start()
    expect(status.isOwner).toBe(true)
    expect(status.instanceId).toBeTruthy()
    expect(status.current).toEqual({
      instanceId: status.instanceId,
      pid: 1001,
      hostKind: 'desktop',
      acquiredAt: 1_000_000,
      expiresAt: 1_030_000,
    })

    const onDisk = JSON.parse(await fs.readFile(leaseFile, 'utf8')) as LeaseRecord
    expect(onDisk).toEqual(status.current)
  })

  it('second instance enters passive mode and reports current owner pid without overwriting', async () => {
    const { leaseFile } = await makeLeaseFile()
    const now = 2_000_000

    const first = new OwnerLease({
      leaseFile,
      pid: 2001,
      hostKind: 'desktop',
      now: () => now,
      isPidAlive: () => true,
    })
    cleanups.push(() => first.stop())
    const firstStatus = await first.start()
    expect(firstStatus.isOwner).toBe(true)

    const second = new OwnerLease({
      leaseFile,
      pid: 2002,
      hostKind: 'cli',
      now: () => now + 5_000,
      isPidAlive: () => true,
    })
    cleanups.push(() => second.stop())
    const secondStatus = await second.start()

    expect(secondStatus.isOwner).toBe(false)
    expect(secondStatus.instanceId).not.toBe(firstStatus.instanceId)
    expect(secondStatus.current?.pid).toBe(2001)
    expect(secondStatus.current?.instanceId).toBe(firstStatus.instanceId)

    const onDisk = JSON.parse(await fs.readFile(leaseFile, 'utf8')) as LeaseRecord
    expect(onDisk.instanceId).toBe(firstStatus.instanceId)
  })

  it('renews expiresAt on tick() before expiry while preserving acquiredAt', async () => {
    const { leaseFile } = await makeLeaseFile()
    let now = 3_000_000
    const changes: boolean[] = []

    const lease = new OwnerLease({
      leaseFile,
      pid: 3001,
      now: () => now,
      isPidAlive: () => true,
      onChange: (s) => changes.push(s.isOwner),
    })
    cleanups.push(() => lease.stop())

    await lease.start()
    now += 10_000
    const renewed = await lease.tick()

    expect(renewed.isOwner).toBe(true)
    expect(renewed.current?.acquiredAt).toBe(3_000_000)
    expect(renewed.current?.expiresAt).toBe(3_040_000)
    expect(changes).toEqual([true])
  })

  it('reclaims when now > expiresAt even if holder pid is alive, and notifies both transitions', async () => {
    const { leaseFile } = await makeLeaseFile()
    let now = 4_000_000
    const aChanges: LeaseStatus[] = []
    const bChanges: LeaseStatus[] = []

    const leaseA = new OwnerLease({
      leaseFile,
      pid: 4001,
      hostKind: 'desktop',
      now: () => now,
      isPidAlive: () => true,
      onChange: (s) => aChanges.push(s),
    })
    cleanups.push(() => leaseA.stop())

    const leaseB = new OwnerLease({
      leaseFile,
      pid: 4002,
      hostKind: 'cli',
      now: () => now,
      isPidAlive: () => true,
      onChange: (s) => bChanges.push(s),
    })
    cleanups.push(() => leaseB.stop())

    await leaseA.start()
    await leaseB.start()
    expect(leaseB.status().isOwner).toBe(false)
    expect(bChanges).toHaveLength(0)

    // At exact expiry boundary (now === expiresAt), still not > expiresAt
    now = 4_030_000
    expect((await leaseB.tick()).isOwner).toBe(false)

    // Past expiry (now > expiresAt), B reclaims even though isPidAlive returns true
    now = 4_030_001
    const reclaimed = await leaseB.tick()
    expect(reclaimed.isOwner).toBe(true)
    expect(reclaimed.current?.pid).toBe(4002)
    expect(bChanges.map((c) => c.isOwner)).toEqual([true])

    // Additional tick while B is owner does not re-emit onChange
    now += 5_000
    await leaseB.tick()
    expect(bChanges).toHaveLength(1)

    // When A wakes up and ticks, A transitions owner -> passive once
    const aAfter = await leaseA.tick()
    expect(aAfter.isOwner).toBe(false)
    expect(aAfter.current?.pid).toBe(4002)
    expect(aChanges.map((c) => c.isOwner)).toEqual([true, false])
  })

  it('reclaims immediately when holder pid is dead even before TTL expiry', async () => {
    const { leaseFile } = await makeLeaseFile()
    let now = 5_000_000
    const alivePids = new Set([5001, 5002])

    const leaseA = new OwnerLease({
      leaseFile,
      pid: 5001,
      now: () => now,
      isPidAlive: (pid) => alivePids.has(pid),
    })
    cleanups.push(() => leaseA.stop())

    const leaseB = new OwnerLease({
      leaseFile,
      pid: 5002,
      now: () => now,
      isPidAlive: (pid) => alivePids.has(pid),
    })
    cleanups.push(() => leaseB.stop())

    await leaseA.start()
    await leaseB.start()
    expect(leaseB.status().isOwner).toBe(false)

    // While 5001 is alive, forceTakeoverIfDead returns false
    now += 1_000
    expect(await leaseB.forceTakeoverIfDead()).toBe(false)
    expect(leaseB.status().isOwner).toBe(false)

    // Simulate process 5001 crashing well before 30s TTL expiry
    alivePids.delete(5001)
    now += 1_000
    expect(await leaseB.forceTakeoverIfDead()).toBe(true)
    expect(leaseB.status().isOwner).toBe(true)
    expect(leaseB.status().current?.pid).toBe(5002)

    // Also verify tick() reclaims dead pid before TTL expiry
    const leaseC = new OwnerLease({
      leaseFile,
      pid: 5003,
      now: () => now,
      isPidAlive: (pid) => alivePids.has(pid),
    })
    cleanups.push(() => leaseC.stop())
    alivePids.add(5003)
    alivePids.delete(5002)
    now += 500
    const statusC = await leaseC.tick()
    expect(statusC.isOwner).toBe(true)
    expect(statusC.current?.pid).toBe(5003)
  })

  it.each([
    { name: '0-byte file', content: '' },
    { name: 'whitespace-only file', content: '   \n\t  ' },
    { name: 'truncated JSON', content: '{"instanceId":"inst_1","pid":123' },
    { name: 'non-object JSON', content: '["not","an","object"]' },
    { name: 'missing required fields', content: JSON.stringify({ instanceId: 'inst_1', pid: 123 }) },
    {
      name: 'non-positive pid',
      content: JSON.stringify({
        instanceId: 'inst_1',
        pid: 0,
        hostKind: 'desktop',
        acquiredAt: 6_000_000,
        expiresAt: 6_030_000,
      }),
    },
    {
      name: 'clock-skewed expiresAt > now + 5 * ttlMs',
      content: JSON.stringify({
        instanceId: 'inst_skew',
        pid: 9999,
        hostKind: 'desktop',
        acquiredAt: 6_000_000,
        expiresAt: 6_000_000 + 5 * 30_000 + 1,
      }),
    },
  ])('reclaims safely when owner.lease is corrupt or skewed ($name)', async ({ content }) => {
    const { leaseFile } = await makeLeaseFile()
    await atomicWriteFile(leaseFile, content)

    const now = 6_000_000
    const lease = new OwnerLease({
      leaseFile,
      pid: 6001,
      now: () => now,
      isPidAlive: () => true,
    })
    cleanups.push(() => lease.stop())

    const status = await lease.start()
    expect(status.isOwner).toBe(true)
    expect(status.current).toEqual({
      instanceId: status.instanceId,
      pid: 6001,
      hostKind: 'dsh',
      acquiredAt: now,
      expiresAt: now + 30_000,
    })
  })

  it('stop() removes owner.lease only when on-disk instanceId matches', async () => {
    const { leaseFile } = await makeLeaseFile()
    let now = 7_000_000

    const leaseA = new OwnerLease({
      leaseFile,
      pid: 7001,
      now: () => now,
      isPidAlive: () => true,
    })
    const statusA = await leaseA.start()
    expect(statusA.isOwner).toBe(true)

    // Another instance takes over after expiry
    now += 35_000
    const leaseB = new OwnerLease({
      leaseFile,
      pid: 7002,
      now: () => now,
      isPidAlive: () => true,
    })
    cleanups.push(() => leaseB.stop())
    const statusB = await leaseB.start()
    expect(statusB.isOwner).toBe(true)

    // Stopping leaseA must NOT unlink leaseB's file
    await leaseA.stop()
    expect(leaseA.status().isOwner).toBe(false)

    const onDisk = JSON.parse(await fs.readFile(leaseFile, 'utf8')) as LeaseRecord
    expect(onDisk.instanceId).toBe(statusB.instanceId)

    // Stopping leaseB DOES unlink its own file
    await leaseB.stop()
    await expect(fs.stat(leaseFile)).rejects.toThrow()
  })

  it('detects concurrent write race during acquisition and yields to winner', async () => {
    const { leaseFile } = await makeLeaseFile()
    const now = 8_000_000

    const winner: LeaseRecord = {
      instanceId: 'inst_winner',
      pid: 8888,
      hostKind: 'cli',
      acquiredAt: now,
      expiresAt: now + 30_000,
    }

    const lease = new OwnerLease({
      leaseFile,
      pid: 8001,
      now: () => now,
      isPidAlive: () => true,
    })
    cleanups.push(() => lease.stop())

    // Simulate another process overwriting owner.lease right after our write
    const origReadFile = fs.readFile.bind(fs)
    let readCount = 0
    vi.spyOn(fs, 'readFile').mockImplementation(async (filePath, ...args) => {
      if (path.resolve(String(filePath)) === path.resolve(leaseFile)) {
        readCount += 1
        if (readCount === 2) {
          return JSON.stringify(winner) as never
        }
      }
      return origReadFile(filePath, ...(args as [never])) as never
    })

    const status = await lease.tick()
    expect(status.isOwner).toBe(false)
    expect(status.current).toEqual(winner)
  })

  it('default isPidAlive handles EPERM as alive and ESRCH / invalid pid as dead', async () => {
    const { leaseFile } = await makeLeaseFile()
    const now = 9_000_000

    const killSpy = vi.spyOn(process, 'kill')
    killSpy.mockImplementation(((pid: number, signal?: string | number) => {
      expect(signal).toBe(0)
      if (pid === 9001) {
        const err = new Error('Operation not permitted') as NodeJS.ErrnoException
        err.code = 'EPERM'
        throw err
      }
      if (pid === 9002) {
        const err = new Error('No such process') as NodeJS.ErrnoException
        err.code = 'ESRCH'
        throw err
      }
      return true
    }) as typeof process.kill)

    // EPERM holder should be treated as alive -> passive
    await atomicWriteFile(
      leaseFile,
      JSON.stringify({
        instanceId: 'inst_eperm',
        pid: 9001,
        hostKind: 'desktop',
        acquiredAt: now,
        expiresAt: now + 30_000,
      }),
    )

    const lease = new OwnerLease({
      leaseFile,
      pid: 9003,
      now: () => now + 1_000,
    })
    cleanups.push(() => lease.stop())

    const s1 = await lease.tick()
    expect(s1.isOwner).toBe(false)
    expect(s1.current?.pid).toBe(9001)

    // ESRCH holder should be treated as dead -> reclaimed
    await atomicWriteFile(
      leaseFile,
      JSON.stringify({
        instanceId: 'inst_esrch',
        pid: 9002,
        hostKind: 'desktop',
        acquiredAt: now,
        expiresAt: now + 30_000,
      }),
    )

    const s2 = await lease.tick()
    expect(s2.isOwner).toBe(true)
    expect(s2.current?.pid).toBe(9003)
  })

  it('schedules renewal timer with unref and clears timer on stop()', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { leaseFile } = await makeLeaseFile()
    let now = 10_000_000

    const lease = new OwnerLease({
      leaseFile,
      pid: 10001,
      renewMs: 10_000,
      now: () => now,
      isPidAlive: () => true,
    })
    const tickSpy = vi.spyOn(lease, 'tick')

    await lease.start()
    expect(vi.getTimerCount()).toBe(1)
    tickSpy.mockClear()

    now += 10_000
    await vi.advanceTimersByTimeAsync(10_000)
    expect(tickSpy).toHaveBeenCalledTimes(1)
    await (tickSpy.mock.results[0]!.value as Promise<LeaseStatus>)
    expect(lease.status().current?.expiresAt).toBe(10_040_000)

    await lease.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})
