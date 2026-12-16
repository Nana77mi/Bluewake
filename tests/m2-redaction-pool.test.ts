import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { M2_DEFAULTS } from '../src/shared/constants.js'
import { createDefaultSettings, type ActivityItem, type SourceAdapter } from '../src/shared/schemas.js'
import { createExtensionRegistry } from '../src/host/registry.js'
import {
  compileRedactor,
  isActivityExcluded,
  validateRedactionPattern,
} from '../src/host/redaction.js'
import {
  ActivityPool,
  collectSources,
  computeActivityDedupKey,
} from '../src/host/activity-pool.js'
import { createTestStore } from './setup.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

function makeItem(overrides?: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'act_1',
    sourceId: 'mock-source',
    sourceRef: 'mock:ref-1',
    timestamp: '2026-12-16T15:00:00.000Z',
    title: 'Sample activity',
    summary: 'Worked on feature',
    ...overrides,
  }
}

describe('Secret redaction pipeline & pattern validation', () => {
  it('masks all built-in secret formats and preserves safe key names', () => {
    const pem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAsyntheticKeyMaterialLine1',
      'MIIEowIBAAKCAQEAsyntheticKeyMaterialLine2',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n')

    const text = [
      `key=${pem}`,
      'openai=sk-proj-1234567890abcdef',
      'github=ghp_123456789012345678901234',
      'aws=AKIAIOSFODNN7EXAMPLE',
      'google=AIzaSyDummyKey12345678901234567890',
      'slack=xoxb-123-456',
      'Authorization: Bearer secret-tok',
      'Authorization: Basic dXNlcjpwYXNz',
      'api_key=abc123',
      'password: "hunter2"',
      "secret='top-secret-val'",
      'access_token=at-999',
      'refresh_token=rt-888',
      'client_secret: cs-777',
      'cookie: sid_xyz_123',
      'private_key=pk_synthetic_001',
    ].join('\n')

    const redactor = compileRedactor()
    const redacted = redactor.redactText(text)

    expect(redacted).not.toContain('syntheticKeyMaterial')
    expect(redacted).not.toContain('sk-proj-1234567890abcdef')
    expect(redacted).not.toContain('ghp_123456789012345678901234')
    expect(redacted).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(redacted).not.toContain('AIzaSyDummyKey12345678901234567890')
    expect(redacted).not.toContain('xoxb-123-456')
    expect(redacted).not.toContain('secret-tok')
    expect(redacted).not.toContain('dXNlcjpwYXNz')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('hunter2')
    expect(redacted).not.toContain('top-secret-val')
    expect(redacted).not.toContain('at-999')
    expect(redacted).not.toContain('rt-888')
    expect(redacted).not.toContain('cs-777')
    expect(redacted).not.toContain('sid_xyz_123')
    expect(redacted).not.toContain('pk_synthetic_001')

    expect(redacted).toContain('[REDACTED]')
    expect(redacted).toContain('Authorization: Bearer [REDACTED]')
    expect(redacted).toContain('Authorization: Basic [REDACTED]')
    expect(redacted).toContain('api_key=[REDACTED]')
    expect(redacted).toContain('password: [REDACTED]')

    // Redaction is idempotent
    expect(redactor.redactText(redacted)).toBe(redacted)
  })

  it('applies valid custom regexes, skips invalid ones, and redacts nested metadata without mutating input', () => {
    const redactor = compileRedactor([
      'CORP-[0-9]{4}',
      '(a+)+', // unsafe nested quantifier: skipped
      '[unclosed', // invalid syntax: skipped
    ])

    const nestedMeta: Record<string, unknown> = {
      token: 'sk-proj-1234567890abcdef',
      tags: ['CORP-1234', 'safe-tag'],
      deep: {
        header: 'Authorization: Bearer secret-tok',
        count: 42,
      },
    }
    nestedMeta.self = nestedMeta

    const input = makeItem({
      title: 'Ticket CORP-9876 for sk-proj-1234567890abcdef',
      summary: 'api_key=abc123',
      rawExcerpt: 'password: "hunter2" CORP-4321',
      metadata: nestedMeta,
    })

    const out = redactor.redactItem(input)

    // Original item untouched
    expect(input.title).toContain('CORP-9876')
    expect(input.metadata?.token).toBe('sk-proj-1234567890abcdef')

    // Returned item redacted
    expect(out.title).toBe('Ticket [REDACTED] for [REDACTED]')
    expect(out.summary).toBe('api_key=[REDACTED]')
    expect(out.rawExcerpt).toBe('password: [REDACTED] [REDACTED]')
    expect(out.metadata?.token).toBe('[REDACTED]')
    expect(out.metadata?.tags).toEqual(['[REDACTED]', 'safe-tag'])
    expect((out.metadata?.deep as Record<string, unknown>).header).toBe(
      'Authorization: Bearer [REDACTED]',
    )
    expect((out.metadata?.deep as Record<string, unknown>).count).toBe(42)
    expect(out.metadata?.self).toBe(out.metadata)
  })

  it('validateRedactionPattern rejects nested quantifiers, >200 chars, invalid syntax, and empty strings', () => {
    expect(validateRedactionPattern('CORP-[0-9]{4,8}')).toEqual({ ok: true })
    expect(validateRedactionPattern('(?:foo|bar)+-[a-z]+')).toEqual({ ok: true })

    expect(validateRedactionPattern('(a+)+').ok).toBe(false)
    expect(validateRedactionPattern('(.*)*').ok).toBe(false)
    expect(validateRedactionPattern('(a*)+').ok).toBe(false)
    expect(validateRedactionPattern('([a-z]+)*').ok).toBe(false)
    expect(validateRedactionPattern('(a+){2,}').ok).toBe(false)
    expect(validateRedactionPattern('(.+)+').ok).toBe(false)

    const tooLong = 'a'.repeat(M2_DEFAULTS.maxRedactionPatternLen + 1)
    expect(validateRedactionPattern(tooLong).ok).toBe(false)
    expect(validateRedactionPattern('a'.repeat(M2_DEFAULTS.maxRedactionPatternLen)).ok).toBe(true)

    expect(validateRedactionPattern('[unclosed').ok).toBe(false)
    expect(validateRedactionPattern('').ok).toBe(false)
    expect(validateRedactionPattern('   ').ok).toBe(false)
  })

  it('redacts Authorization= headers, URL userinfo/query secrets, urlOrPath, and tags without mutating input', () => {
    const redactor = compileRedactor()

    const headerText = [
      'Authorization=Bearer secret-eq-tok',
      'Authorization=Basic dXNlcjpwYXNz',
    ].join('\n')
    const redactedHeaders = redactor.redactText(headerText)
    expect(redactedHeaders).toBe(
      'Authorization=Bearer [REDACTED]\nAuthorization=Basic [REDACTED]',
    )
    expect(redactor.redactText(redactedHeaders)).toBe(redactedHeaders)

    const normalUrl = 'https://github.com/org/repo'
    expect(redactor.redactText(normalUrl)).toBe(normalUrl)

    const urlWithUserinfoAndQuery =
      'https://alice:super-secret@github.com/org/repo?api_key=abc&access_token=def'
    const redactedUrl = redactor.redactText(urlWithUserinfoAndQuery)
    expect(redactedUrl).toBe(
      'https://alice:[REDACTED]@github.com/org/repo?api_key=[REDACTED]&access_token=[REDACTED]',
    )
    expect(redactor.redactText(redactedUrl)).toBe(redactedUrl)

    const inputTags = ['safe-tag', 'sk-proj-1234567890abcdef', 'Authorization=Bearer tag-secret']
    const input = makeItem({
      urlOrPath: 'https://bot:ghp-secret@example.com/hook?api_key=abc',
      tags: inputTags,
    })

    const out = redactor.redactItem(input)

    // Original item untouched
    expect(input.urlOrPath).toContain('ghp-secret')
    expect(input.tags?.[1]).toBe('sk-proj-1234567890abcdef')

    // Redacted urlOrPath and tags
    expect(out.urlOrPath).toBe('https://bot:[REDACTED]@example.com/hook?api_key=[REDACTED]')
    expect(out.tags).toEqual([
      'safe-tag',
      '[REDACTED]',
      'Authorization=Bearer [REDACTED]',
    ])
  })
})

describe('ActivityItem exclusion matcher', () => {
  it('matches exact sourceRef, metadata.sessionId, normalized path prefixes, owner/repo, and safe globs', () => {
    const item = makeItem({
      sourceRef: 'github:acme/secret-repo#42',
      project: 'D:\\work\\private-app',
      urlOrPath: 'D:/work/private-app/src/auth.ts',
      metadata: {
        sessionId: 'sess_confidential_99',
        repo: 'acme/secret-repo',
      },
    })

    expect(isActivityExcluded(item, ['github:acme/secret-repo#42'])).toBe(true)
    expect(isActivityExcluded(item, ['sess_confidential_99'])).toBe(true)
    expect(isActivityExcluded(item, ['D:/work/private-app'])).toBe(true)
    expect(isActivityExcluded(item, ['D:\\work\\private-app\\src'])).toBe(true)
    expect(isActivityExcluded(item, ['D:/work/private'])).toBe(false) // prefix boundary
    expect(isActivityExcluded(item, ['acme/secret-repo'])).toBe(true)
    expect(isActivityExcluded(item, ['acme/secret-repo2'])).toBe(false)
    expect(isActivityExcluded(item, ['**/private-app/**/*.ts'])).toBe(true)
    expect(isActivityExcluded(item, ['github:acme/secret-????#*'])).toBe(true)

    // Regex metacharacters in glob should not act as regex operators
    const dotItem = makeItem({ sourceRef: 'file:a+b/file1.ts' })
    expect(isActivityExcluded(dotItem, ['file:a+b/file?.ts'])).toBe(true)
    expect(isActivityExcluded(dotItem, ['file:axb/file?.ts'])).toBe(false)

    // POSIX path boundary check
    const posixItem = makeItem({ urlOrPath: '/workspace/secret-other/index.ts' })
    expect(isActivityExcluded(posixItem, ['/workspace/secret'])).toBe(false)
    expect(isActivityExcluded(posixItem, ['/workspace/secret-other'])).toBe(true)
  })
})

describe('ActivityPool storage, deduplication, timezone routing & pruning', () => {
  it('routes items to YYYY-MM-DD.jsonl in configured timezone and deduplicates concurrent appends', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const pool = new ActivityPool(ctx.store)

    // 2026-12-16T02:00:00Z is 2026-12-15 21:00 in America/New_York
    const itemA = makeItem({
      id: 'act_a',
      sourceRef: 'git:commit-1',
      timestamp: '2026-12-16T02:00:00.000Z',
      title: 'Late night commit',
      summary: 'Added parser',
      rawExcerpt: 'diff --git a b',
    })
    const itemADupe = makeItem({
      id: 'act_a_copy', // different id, identical sourceRef + timestamp + content
      sourceRef: 'git:commit-1',
      timestamp: '2026-12-16T02:00:00.000Z',
      title: 'Late night commit',
      summary: 'Added parser',
      rawExcerpt: 'diff --git a b',
    })
    const itemB = makeItem({
      id: 'act_b',
      sourceRef: 'git:commit-2',
      timestamp: '2026-12-16T15:00:00.000Z',
      title: 'Afternoon commit',
      summary: 'Added tests',
    })

    const [res1, res2] = await Promise.all([
      pool.append([itemA, itemADupe, itemB], 'America/New_York'),
      pool.append([itemA, itemB], 'America/New_York'),
    ])

    expect(res1.written + res2.written).toBe(2)
    expect(res1.deduplicated + res2.deduplicated).toBe(3)
    expect(await pool.hasDate('2026-12-15')).toBe(true)
    expect(await pool.hasDate('2026-12-16')).toBe(true)
    expect(await pool.hasDate('2026-12-17')).toBe(false)

    const nyDec15 = await pool.readDate('2026-12-15')
    const nyDec16 = await pool.readDate('2026-12-16')
    expect(nyDec15).toHaveLength(1)
    expect(nyDec15[0]!.contentHash).toBe(computeActivityDedupKey(itemA).contentHash)
    expect(nyDec16).toHaveLength(1)
    expect(nyDec16[0]!.sourceRef).toBe('git:commit-2')

    // Malformed JSONL lines are skipped safely without crashing readDate
    await fs.appendFile(ctx.paths.activityFile('2026-12-16'), '{not-valid-json\n{"incomplete":true}\n', 'utf8')
    const afterMalformed = await pool.readDate('2026-12-16')
    expect(afterMalformed).toHaveLength(1)
    expect(afterMalformed[0]!.sourceRef).toBe('git:commit-2')
  })

  it('pruneExpired deletes only files strictly older than retentionDays and ignores non-date files', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    const pool = new ActivityPool(ctx.store)
    await fs.mkdir(ctx.paths.activityDir, { recursive: true })

    // Reference "today" in UTC: 2026-12-16, retentionDays: 30 => cutoff 2026-11-16
    await fs.writeFile(ctx.paths.activityFile('2026-11-15'), '{}\n', 'utf8') // 31 days old -> delete
    await fs.writeFile(ctx.paths.activityFile('2026-11-16'), '{}\n', 'utf8') // 30 days old -> keep
    await fs.writeFile(ctx.paths.activityFile('2026-12-16'), '{}\n', 'utf8') // today -> keep
    await fs.writeFile(path.join(ctx.paths.activityDir, 'notes.txt'), 'keep me\n', 'utf8')
    await fs.writeFile(path.join(ctx.paths.activityDir, '2026-02-30.jsonl'), 'invalid date\n', 'utf8')
    await fs.mkdir(path.join(ctx.paths.activityDir, '2026-01-01.jsonl'), { recursive: true })

    const nowMs = Date.parse('2026-12-16T12:00:00.000Z')
    const deleted = await pool.pruneExpired(30, nowMs, 'UTC')

    expect(deleted).toEqual(['2026-11-15.jsonl'])
    expect(await pool.hasDate('2026-11-15')).toBe(false)
    expect(await pool.hasDate('2026-11-16')).toBe(true)
    expect(await pool.hasDate('2026-12-16')).toBe(true)
    await expect(fs.stat(path.join(ctx.paths.activityDir, 'notes.txt'))).resolves.toBeTruthy()
    await expect(fs.stat(path.join(ctx.paths.activityDir, '2026-02-30.jsonl'))).resolves.toBeTruthy()
  })
})

describe('collectSources & per-watcher ActivityPool consumption', () => {
  it('Review Focus #2: skips disabled sources with zero collect/cursor ops, isolates per-source errors without advancing cursor', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await ctx.store.updateSettings({
      timezone: 'UTC',
      enabledSources: {
        disabledSrc: false,
        failingSrc: true,
        healthySrc: true,
      },
      sourceConfigs: {
        healthySrc: {
          exclude: ['excluded/ref', 'acme/ignored-repo'],
        },
      },
    })

    const registry = createExtensionRegistry<SourceAdapter>('source')

    const disabledCollect = vi.fn(async () => ({ items: [], nextCursor: 'bad' }))
    registry.register({
      id: 'disabledSrc',
      label: 'Disabled',
      collect: disabledCollect,
    })

    let failNext = true
    registry.register({
      id: 'failingSrc',
      label: 'Failing',
      collect: async () => {
        if (failNext) {
          throw new Error('network timeout')
        }
        return {
          items: [makeItem({ id: 'ok-after-fail', sourceId: 'failingSrc', sourceRef: 'f:1' })],
          nextCursor: 'cursor-after-recovery',
        }
      },
    })

    registry.register({
      id: 'healthySrc',
      label: 'Healthy',
      collect: async () => ({
        items: [
          makeItem({
            id: 'h1',
            sourceId: 'healthySrc',
            sourceRef: 'healthy:1',
            title: 'Token sk-proj-1234567890abcdef',
          }),
          makeItem({
            id: 'h2',
            sourceId: 'healthySrc',
            sourceRef: 'excluded/ref',
            title: 'Should be excluded',
          }),
          makeItem({
            id: 'h3',
            sourceId: 'healthySrc',
            sourceRef: 'github:acme/ignored-repo#1',
            title: 'Should also be excluded',
          }),
        ],
        nextCursor: 'healthy-cursor-1',
      }),
    })

    // Seed an existing cursor on failingSrc to verify it is preserved on error
    await ctx.store.table('source_cursors').put('failingSrc:global', {
      sourceId: 'failingSrc',
      scopeKey: 'global',
      cursor: 'prior-cursor',
      updatedAt: '2026-12-16T00:00:00.000Z',
      lastItemCount: 3,
    })

    const pool = new ActivityPool(ctx.store)
    const res1 = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'global',
    })

    // Disabled source completely untouched
    expect(disabledCollect).not.toHaveBeenCalled()
    expect(ctx.store.table('source_cursors').get('disabledSrc:global')).toBeUndefined()
    expect(res1.bySource.disabledSrc).toEqual({
      collected: 0,
      written: 0,
      deduplicated: 0,
      skippedDisabled: true,
    })

    // Unconfigured / missing source also skipped when explicitly requested
    const unconfiguredRes = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'global',
      sourceIds: ['unlistedSrc'],
    })
    expect(unconfiguredRes.bySource.unlistedSrc?.skippedDisabled).toBe(true)

    // Failing source preserved prior cursor & recorded lastError without failing healthySrc
    expect(res1.bySource.failingSrc).toEqual({
      collected: 0,
      written: 0,
      deduplicated: 0,
      error: 'network timeout',
    })
    const failCursor = ctx.store.table('source_cursors').get('failingSrc:global')
    expect(failCursor?.cursor).toBe('prior-cursor')
    expect(failCursor?.lastError).toBe('network timeout')

    // Healthy source redacted and excluded before pool & return
    expect(res1.bySource.healthySrc).toEqual({
      collected: 1,
      written: 1,
      deduplicated: 0,
    })
    expect(res1.items).toHaveLength(1)
    expect(res1.items[0]!.title).toBe('Token [REDACTED]')
    const diskItems = await pool.readDate('2026-12-16')
    expect(diskItems).toHaveLength(1)
    expect(diskItems[0]!.title).toBe('Token [REDACTED]')

    // Recovery clears lastError and advances cursor
    failNext = false
    const res2 = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'global',
      sourceIds: ['failingSrc'],
    })
    expect(res2.bySource.failingSrc).toEqual({
      collected: 1,
      written: 1,
      deduplicated: 0,
    })
    const recoveredCursor = ctx.store.table('source_cursors').get('failingSrc:global')
    expect(recoveredCursor?.cursor).toBe('cursor-after-recovery')
    expect(recoveredCursor?.lastError).toBeUndefined()
  })

  it('Review Focus #4: 15:00 global collect feeds both dot-companion watcher and daily-recap without starving, commits only on commit(), and caps seenKeys at 2000', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await ctx.store.updateSettings({
      timezone: 'UTC',
      enabledSources: {
        git: true,
      },
    })

    const registry = createExtensionRegistry<SourceAdapter>('source')
    registry.register({
      id: 'git',
      label: 'Git',
      collect: async () => ({
        items: [
          makeItem({
            id: 'scan_1500_a',
            sourceId: 'git',
            sourceRef: 'git:main:abc123',
            timestamp: '2026-12-16T15:00:00.000Z',
            title: 'Implement pool',
            summary: 'Core activity pool logic',
          }),
          makeItem({
            id: 'scan_1500_b',
            sourceId: 'git',
            sourceRef: 'git:main:def456',
            timestamp: '2026-12-16T15:05:00.000Z',
            title: 'Add redaction',
            summary: 'Secret masking rules',
          }),
        ],
        nextCursor: { lastTs: '2026-12-16T15:05:00.000Z' },
      }),
    })

    const pool = new ActivityPool(ctx.store)

    // 15:00 manual scan writes to shared global pool
    const scanRes = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'global',
      writeToPool: true,
    })
    expect(scanRes.bySource.git).toEqual({
      collected: 2,
      written: 2,
      deduplicated: 0,
    })

    // Read without calling commit() should not advance watermark
    const uncommitted = await pool.readUnconsumedForWatcher('dot-companion', ['2026-12-16'], 'UTC')
    expect(uncommitted.items).toHaveLength(2)
    expect(ctx.store.table('source_cursors').get('pool:watcher:dot-companion')).toBeUndefined()

    // Second read still sees both items; then commit() advances watermark
    const companionRead = await pool.readUnconsumedForWatcher(
      'dot-companion',
      ['2026-12-16'],
      'UTC',
    )
    expect(companionRead.items).toHaveLength(2)
    await companionRead.commit()

    // After commit(), dot-companion sees 0 items
    const companionAfterCommit = await pool.readUnconsumedForWatcher(
      'dot-companion',
      ['2026-12-16'],
      'UTC',
    )
    expect(companionAfterCommit.items).toEqual([])

    // Meanwhile daily-recap reads the exact same 15:00 items from pool.readDate('2026-12-16')
    const recapItems = await pool.readDate('2026-12-16')
    expect(recapItems.map((i) => i.sourceRef)).toEqual(['git:main:abc123', 'git:main:def456'])

    // Verify seenKeys cap at M2_DEFAULTS.poolSeenKeyLimit (2000)
    const manyItems: ActivityItem[] = []
    for (let i = 0; i < M2_DEFAULTS.poolSeenKeyLimit + 50; i += 1) {
      manyItems.push(
        makeItem({
          id: `bulk_${i}`,
          sourceId: 'git',
          sourceRef: `git:bulk:${i}`,
          timestamp: '2026-12-16T16:00:00.000Z',
          title: `Bulk item ${i}`,
          summary: `Summary ${i}`,
        }),
      )
    }
    await pool.append(manyItems, 'UTC')
    const bulkRead = await pool.readUnconsumedForWatcher('bulk-watcher', ['2026-12-16'], 'UTC')
    expect(bulkRead.items).toHaveLength(M2_DEFAULTS.poolSeenKeyLimit + 52)
    await bulkRead.commit()

    const bulkCursor = ctx.store.table('source_cursors').get('pool:watcher:bulk-watcher')
    const seenKeys = (bulkCursor?.cursor as { seenKeys: string[] }).seenKeys
    expect(seenKeys).toHaveLength(M2_DEFAULTS.poolSeenKeyLimit)
    // Keeps the most recent 2000 keys (includes last bulk item)
    expect(seenKeys[seenKeys.length - 1]).toContain('git:bulk:2049|')
  })

  it('honors writeToPool=false and AbortSignal between sources', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await ctx.store.updateSettings({
      timezone: 'UTC',
      enabledSources: {
        s1: true,
        s2: true,
      },
    })

    const ac = new AbortController()
    const s2Collect = vi.fn(async () => ({ items: [], nextCursor: null }))

    const registry = createExtensionRegistry<SourceAdapter>('source')
    registry.register({
      id: 's1',
      label: 'S1',
      collect: async () => {
        ac.abort()
        return {
          items: [makeItem({ id: 'i1', sourceId: 's1', sourceRef: 's1:1' })],
          nextCursor: 'c1',
        }
      },
    })
    registry.register({
      id: 's2',
      label: 'S2',
      collect: s2Collect,
    })

    const pool = new ActivityPool(ctx.store)
    const res = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'global',
      writeToPool: false,
      signal: ac.signal,
    })

    expect(res.items).toHaveLength(1)
    expect(res.bySource.s1).toEqual({ collected: 1, written: 0, deduplicated: 0 })
    expect(await pool.hasDate('2026-12-16')).toBe(false)
    expect(s2Collect).not.toHaveBeenCalled()
  })

  it('merges sourceConfigs with sourceOverrides config and exclude rules', async () => {
    const ctx = await createTestStore()
    cleanups.push(ctx.cleanup)

    await ctx.store.updateSettings({
      timezone: 'UTC',
      enabledSources: {
        s1: true,
      },
      sourceConfigs: {
        s1: {
          branch: 'main',
          maxCommits: 10,
          exclude: ['base/excluded'],
        },
      },
    })

    let receivedConfig: Record<string, unknown> | undefined
    const registry = createExtensionRegistry<SourceAdapter>('source')
    registry.register({
      id: 's1',
      label: 'S1',
      collect: async ({ config }) => {
        receivedConfig = config
        return {
          items: [
            makeItem({ id: '1', sourceId: 's1', sourceRef: 'base/excluded' }),
            makeItem({ id: '2', sourceId: 's1', sourceRef: 'override/excluded' }),
            makeItem({ id: '3', sourceId: 's1', sourceRef: 'kept/item' }),
          ],
          nextCursor: 'c1',
        }
      },
    })

    const pool = new ActivityPool(ctx.store)
    const res = await collectSources({
      store: ctx.store,
      registry,
      pool,
      scopeKey: 'watcher:custom',
      sourceOverrides: {
        s1: {
          config: { maxCommits: 25, includeMerges: true },
          exclude: ['override/excluded'],
        },
      },
    })

    expect(receivedConfig).toEqual({
      branch: 'main',
      maxCommits: 25,
      includeMerges: true,
      exclude: ['base/excluded'],
    })
    expect(res.items.map((i) => i.sourceRef)).toEqual(['kept/item'])
    expect(ctx.store.table('source_cursors').get('s1:watcher:custom')?.cursor).toBe('c1')
  })
})
