import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_PREFIX } from '../src/shared/constants.js'
import { sha256Hex } from '../src/shared/ids.js'
import type { DshWebRoute } from '../src/host/adapter.js'
import { registerDafeiyuHttpRoutes, type DafeiyuHttpHost } from '../src/host/http.js'
import { M3Store, createInMemoryM3Domain } from '../src/host/m3-storage.js'
import { MemoryEngine } from '../src/host/memory-engine.js'
import type { SubprocessRunOptions, SubprocessRunResult, SubprocessRunner } from '../src/host/subprocess.js'
import {
  WikiKnowledgeBridge,
  type KbCandidateInput,
} from '../src/host/wiki-bridge.js'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createSampleVault(): Promise<string> {
  const vault = await makeTempDir('dafeiyu-wiki-vault-')
  await Promise.all(
    ['projects', 'decisions', 'lessons', 'people', 'knowledge', 'sessions', 'candidates'].map((d) =>
      fs.mkdir(path.join(vault, d), { recursive: true }),
    ),
  )
  return vault
}

function createMockRunner(opts: {
  awikiPath?: string | null
  run?: (runOpts: SubprocessRunOptions) => Promise<SubprocessRunResult>
}): {
  runner: SubprocessRunner
  resolveExecutable: ReturnType<typeof vi.fn>
  run: ReturnType<typeof vi.fn>
} {
  const resolveExecutable = vi.fn(async () => opts.awikiPath ?? null)
  const run = vi.fn(
    opts.run ??
      (async () => ({
        exitCode: 1,
        signal: null,
        stdout: '',
        stderr: 'not available',
        timedOut: false,
        aborted: false,
      })),
  )
  return {
    runner: { resolveExecutable, run } as unknown as SubprocessRunner,
    resolveExecutable,
    run,
  }
}

function parseYamlFrontmatter(markdown: string): Record<string, string> {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) return {}
  const out: Record<string, string> = {}
  for (const line of match[1]!.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val = line.slice(idx + 1).trim()
    if (val.startsWith('"') && val.endsWith('"')) {
      try {
        val = JSON.parse(val)
      } catch {
        val = val.slice(1, -1)
      }
    } else if (val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1).replace(/''/g, "'")
    }
    out[key] = val
  }
  return out
}

async function createSymlinkOrSkip(target: string, linkPath: string, type: 'file' | 'dir' | 'junction'): Promise<boolean> {
  try {
    await fs.symlink(target, linkPath, type)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (process.platform === 'win32' && type === 'dir' && code === 'EPERM') {
      try {
        await fs.symlink(target, linkPath, 'junction')
        return true
      } catch {
        return false
      }
    }
    if (process.platform === 'win32' && code === 'EPERM') {
      return false
    }
    throw err
  }
}

async function invokeRoute(
  routes: DshWebRoute[],
  method: string,
  rawUrl: string,
  opts?: { body?: unknown; headers?: Record<string, string> },
): Promise<{ status: number; json: any }> {
  const url = new URL(rawUrl, 'http://localhost')
  const matched =
    routes.find((r) => r.kind === 'exact' && r.path === url.pathname) ??
    routes
      .filter((r) => r.kind === 'prefix' && (url.pathname === r.path || url.pathname.startsWith(`${r.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0]

  if (!matched) {
    throw new Error(`No route matched ${method} ${rawUrl}`)
  }

  const req = new EventEmitter() as any
  req.method = method
  req.url = rawUrl
  req.headers = {
    host: 'localhost',
    ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(opts?.headers ?? {}),
  }
  req.readableEnded = false

  let status = 200
  let bodyText = ''
  const res = {
    headersSent: false,
    writableEnded: false,
    get statusCode() {
      return status
    },
    set statusCode(val: number) {
      status = val
    },
    setHeader() {},
    end(chunk?: string) {
      res.headersSent = true
      res.writableEnded = true
      if (chunk) bodyText += chunk
    },
  } as any

  const promise = Promise.resolve(matched.handler(req, res))
  queueMicrotask(() => {
    if (opts?.body !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(opts.body), 'utf8'))
    }
    req.readableEnded = true
    req.emit('end')
  })
  await promise

  return { status, json: bodyText ? JSON.parse(bodyText) : null }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('WikiKnowledgeBridge', () => {
  it('operates 100% standalone when unconfigured, disabled, or vaultDir is missing/invalid', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })

    const unconfiguredStatus = await bridge.getStatus()
    expect(unconfiguredStatus).toMatchObject({
      enabled: false,
      available: false,
      mode: 'standalone',
      writeAuthorized: false,
      awikiAvailable: false,
    })
    expect(await bridge.searchConfirmed('postgres')).toEqual([])

    const missingDir = path.join(os.tmpdir(), `dafeiyu-missing-vault-${Date.now()}`)
    await bridge.configure({ enabled: true, vaultDir: missingDir })
    const missingStatus = await bridge.getStatus()
    expect(missingStatus.enabled).toBe(true)
    expect(missingStatus.available).toBe(false)
    expect(missingStatus.mode).toBe('standalone')
    expect(await bridge.searchConfirmed('postgres')).toEqual([])

    const tmpDir = await makeTempDir('dafeiyu-wiki-file-')
    const notADir = path.join(tmpDir, 'file.txt')
    await fs.writeFile(notADir, 'not a dir', 'utf8')
    await bridge.configure({ enabled: true, vaultDir: notADir })
    const fileStatus = await bridge.getStatus()
    expect(fileStatus.available).toBe(false)
    expect(await bridge.searchConfirmed('postgres')).toEqual([])

    const engine = new MemoryEngine({ m3Store })
    const recallWithoutBridge = await engine.recall({ text: 'postgres' })
    expect(recallWithoutBridge.wikiSnippets).toEqual([])
    expect(recallWithoutBridge.budgeted.kb).toBe('')
  })

  it('searches ONLY confirmed directories via pure-FS fallback and ignores sessions/ and candidates/', async () => {
    const vault = await createSampleVault()
    await fs.writeFile(path.join(vault, 'projects', 'alpha.md'), '# Alpha\nUses postgreswal tuning.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'decisions', 'db.md'), '# DB Decision\nChose postgreswal over mysql.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'lessons', 'pool.md'), '# Pool Lesson\nKeep postgreswal pool bounded.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'people', 'ops.md'), '# Ops Owner\nMaintains postgreswal backups.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'knowledge', 'guide.md'), '# Guide\nOverview of postgreswal metrics.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'sessions', 'raw.md'), '# Raw Session\nUnverified postgreswal rumor.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'candidates', 'draft.md'), '# Candidate\nUnconfirmed postgreswal draft.\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })
    await bridge.configure({ enabled: true, vaultDir: vault })

    const status = await bridge.getStatus()
    expect(status).toMatchObject({
      enabled: true,
      available: true,
      mode: 'readonly',
      vaultDir: vault,
      awikiAvailable: false,
      writeAuthorized: false,
    })

    const hits = await bridge.searchConfirmed('postgreswal', 10)
    const paths = hits.map((h) => h.docPath).sort()
    expect(paths).toEqual([
      'decisions/db.md',
      'knowledge/guide.md',
      'lessons/pool.md',
      'people/ops.md',
      'projects/alpha.md',
    ])
    expect(paths.some((p) => p.startsWith('sessions/') || p.startsWith('candidates/'))).toBe(false)
  })

  it('prefers awiki CLI without shell, filters sessions/ and candidates/, and falls back on non-zero exit', async () => {
    const vault = await createSampleVault()
    await fs.writeFile(path.join(vault, 'decisions', 'cache.md'), '# Cache Decision\nRedis TTL policy.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'sessions', 'chat.md'), '# Session\nRedis unverified chat.\n', 'utf8')
    await fs.writeFile(path.join(vault, 'candidates', 'cand.md'), '# Candidate\nRedis unconfirmed note.\n', 'utf8')

    const m3Store = new M3Store(createInMemoryM3Domain())
    const awikiMock = createMockRunner({
      awikiPath: '/usr/local/bin/awiki',
      run: async () => ({
        exitCode: 0,
        signal: null,
        stdout: [
          'decisions/cache.md:2: Redis TTL policy.',
          'sessions/chat.md:2: Redis unverified chat.',
          'candidates/cand.md:2: Redis unconfirmed note.',
        ].join('\n'),
        stderr: '',
        timedOut: false,
        aborted: false,
      }),
    })

    const bridge = new WikiKnowledgeBridge({ m3Store, runner: awikiMock.runner })
    await bridge.configure({ enabled: true, vaultDir: vault })

    const hits = await bridge.searchConfirmed('Redis', 5)
    expect(awikiMock.run).toHaveBeenCalledTimes(1)
    const runArg = awikiMock.run.mock.calls[0]![0] as SubprocessRunOptions
    expect(runArg.argv).toEqual([
      '/usr/local/bin/awiki',
      '--vault',
      await fs.realpath(vault),
      'search',
      'Redis',
    ])
    expect(runArg.timeoutMs).toBeLessThanOrEqual(5000)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.docPath).toBe('decisions/cache.md')
    expect(hits[0]!.target).toBe('decisions')

    // If awiki exits 0 with ONLY sessions/candidates, MUST return [] (never leak them).
    awikiMock.run.mockResolvedValueOnce({
      exitCode: 0,
      signal: null,
      stdout: 'sessions/chat.md:2: Redis unverified chat.\ncandidates/cand.md:2: Redis unconfirmed note.\n',
      stderr: '',
      timedOut: false,
      aborted: false,
    })
    expect(await bridge.searchConfirmed('Redis', 5)).toEqual([])

    // If awiki returns JSON, parse and filter sessions/candidates too.
    awikiMock.run.mockResolvedValueOnce({
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify({
        results: [
          { path: 'decisions/cache.md', title: 'Cache Decision', snippet: 'Redis TTL policy.' },
          { path: 'sessions/chat.md', title: 'Raw', snippet: 'Redis rumor' },
        ],
      }),
      stderr: '',
      timedOut: false,
      aborted: false,
    })
    const jsonHits = await bridge.searchConfirmed('Redis', 5)
    expect(jsonHits.map((h) => h.docPath)).toEqual(['decisions/cache.md'])

    // If awiki exits non-zero, automatically fall back to pure-FS confirmed search.
    awikiMock.run.mockResolvedValueOnce({
      exitCode: 2,
      signal: null,
      stdout: '',
      stderr: 'awiki error',
      timedOut: false,
      aborted: false,
    })
    const fallbackHits = await bridge.searchConfirmed('Redis', 5)
    expect(fallbackHits.map((h) => h.docPath)).toEqual(['decisions/cache.md'])
  })

  it('blocks symlinks escaping vaultDir or pointing into sessions/ during reads', async () => {
    const vault = await createSampleVault()
    const outsideDir = await makeTempDir('dafeiyu-wiki-outside-')
    const outsideFile = path.join(outsideDir, 'secret.md')
    await fs.writeFile(outsideFile, '# External\nfindme_escape_token outside secret\n', 'utf8')
    await fs.writeFile(path.join(vault, 'sessions', 'internal.md'), '# Session\nfindme_escape_token session\n', 'utf8')
    await fs.writeFile(path.join(vault, 'knowledge', 'legit.md'), '# Legit\nfindme_escape_token confirmed\n', 'utf8')

    const linkedOutside = await createSymlinkOrSkip(
      outsideFile,
      path.join(vault, 'projects', 'escape.md'),
      'file',
    )
    const linkedSession = await createSymlinkOrSkip(
      path.join(vault, 'sessions', 'internal.md'),
      path.join(vault, 'projects', 'session-link.md'),
      'file',
    )

    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({
      awikiPath: '/usr/local/bin/awiki',
      run: async () => ({
        exitCode: 0,
        signal: null,
        stdout: [
          'projects/escape.md:2: leaked outside',
          'projects/session-link.md:2: leaked session',
          '../secret.md:2: traversal',
          'knowledge/legit.md:2: confirmed',
        ].join('\n'),
        stderr: '',
        timedOut: false,
        aborted: false,
      }),
    })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })
    await bridge.configure({ enabled: true, vaultDir: vault })

    const awikiHits = await bridge.searchConfirmed('findme_escape_token', 10)
    expect(awikiHits.map((h) => h.docPath)).toEqual(['knowledge/legit.md'])

    // Pure-FS fallback must also reject symlinks escaping vaultDir or pointing to sessions/.
    const fsRunner = createMockRunner({ awikiPath: null }).runner
    const fsBridge = new WikiKnowledgeBridge({ m3Store, runner: fsRunner })
    const fsHits = await fsBridge.searchConfirmed('findme_escape_token', 10)
    expect(fsHits.map((h) => h.docPath)).toEqual(['knowledge/legit.md'])

    // Explicit assertion helper note: ensure we tested symlinks whenever OS allowed creation.
    if (linkedOutside || linkedSession) {
      expect(fsHits.every((h) => h.docPath === 'knowledge/legit.md')).toBe(true)
    }
  })

  it('bounds pure-FS search by maxFsFilesScanned and maxFsFileBytes', async () => {
    const vault = await createSampleVault()
    for (let i = 0; i < 6; i += 1) {
      await fs.writeFile(
        path.join(vault, 'knowledge', `doc-${i}.md`),
        `# Doc ${i}\nbounded_needle value ${i}\n`,
        'utf8',
      )
    }
    const bigPrefix = 'x'.repeat(2048)
    await fs.writeFile(
      path.join(vault, 'projects', 'large.md'),
      `# Large\n${bigPrefix}\nlate_tail_only_needle\n`,
      'utf8',
    )

    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      maxFsFilesScanned: 2,
      maxFsFileBytes: 512,
    })
    await bridge.configure({ enabled: true, vaultDir: vault })

    const scanned = await bridge.searchConfirmed('bounded_needle', 10)
    expect(scanned.length).toBeLessThanOrEqual(2)

    const bigBridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      maxFsFilesScanned: 20,
      maxFsFileBytes: 512,
    })
    expect(await bigBridge.searchConfirmed('late_tail_only_needle', 10)).toEqual([])
  })

  it('enforces first-time explicit write authorization and resets auth when switching vaultDir', async () => {
    const vaultA = await createSampleVault()
    const vaultB = await createSampleVault()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      now: () => Date.parse('2026-12-24T04:00:00.000Z'),
    })

    const sampleInput: KbCandidateInput = {
      memoryId: 'mem_1',
      sourceRef: 'session:s1',
      topicKey: 'proj/retry-backoff',
      suggestedTarget: 'lessons',
      title: 'Retry backoff lesson',
      body: 'Always cap exponential backoff at 6 hours.',
    }

    await bridge.configure({ enabled: true, vaultDir: vaultA })
    // Trying to set mode: 'candidates_write' without writeAuthorized must NOT bypass gate.
    const cfg = await bridge.configure({ mode: 'candidates_write' })
    expect(cfg.writeAuthorized).toBe(false)
    expect(cfg.mode).toBe('readonly')

    const denied = await bridge.writeCandidate(sampleInput)
    expect(denied).toEqual({ status: 'needs_authorization' })
    expect(await fs.readdir(path.join(vaultA, 'candidates'))).toEqual([])
    expect(await bridge.listSyncRecords()).toEqual([])

    // Authorize explicitly.
    const authorizedCfg = await bridge.configure({ writeAuthorized: true })
    expect(authorizedCfg.writeAuthorized).toBe(true)
    expect(authorizedCfg.mode).toBe('candidates_write')
    expect(authorizedCfg.writeAuthorizedAt).toBe('2026-12-24T04:00:00.000Z')

    // Switching vaultDir must reset writeAuthorized to false!
    const switchedCfg = await bridge.configure({ vaultDir: vaultB })
    expect(switchedCfg.writeAuthorized).toBe(false)
    expect(switchedCfg.mode).toBe('readonly')
    expect(switchedCfg.writeAuthorizedAt).toBeUndefined()
    expect(await bridge.writeCandidate(sampleInput)).toEqual({ status: 'needs_authorization' })
  })

  it('writes candidates/ only with exact YAML frontmatter, deduplicates topic/content, and rejects secrets', async () => {
    const vault = await createSampleVault()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      getCustomRedactionPatterns: () => ['MYCORP-[A-Z0-9]{8}'],
      now: () => Date.parse('2026-12-24T05:30:00.000Z'),
    })

    await bridge.configure({ enabled: true, vaultDir: vault, writeAuthorized: true })

    // Secret gate: built-in API key, password, PEM key, and custom pattern.
    const secretInputs: KbCandidateInput[] = [
      {
        memoryId: 'mem_s1',
        sourceRef: 'session:sec1',
        topicKey: 'sec/openai',
        suggestedTarget: 'lessons',
        title: 'Do not leak key',
        body: 'Found sk-1234567890abcdefghijklmnop in logs.',
      },
      {
        memoryId: 'mem_s2',
        sourceRef: 'session:sec2',
        topicKey: 'sec/pass',
        suggestedTarget: 'lessons',
        title: 'Config note',
        body: 'password=super_secret_value_123',
      },
      {
        memoryId: 'mem_s3',
        sourceRef: 'session:sec3',
        topicKey: 'sec/custom',
        suggestedTarget: 'lessons',
        title: 'Internal token',
        body: 'Token MYCORP-ABCD1234 leaked.',
      },
    ]

    for (const secretInput of secretInputs) {
      const res = await bridge.writeCandidate(secretInput)
      expect(res.status).toBe('rejected_secret')
    }
    expect(await fs.readdir(path.join(vault, 'candidates'))).toEqual([])
    expect(await bridge.listSyncRecords()).toEqual([])

    // Authorized non-secret write.
    const writeRes = await bridge.writeCandidate({
      memoryId: 'mem_ok1',
      sourceRef: 'session:abc-123',
      topicKey: 'crawler/text-overflow',
      suggestedTarget: 'lessons',
      title: 'Summary text overflow',
      body: 'Use TEXT instead of VARCHAR(255) for crawler summaries.',
    })
    expect(writeRes.status).toBe('written')
    if (writeRes.status !== 'written') throw new Error('expected written')

    expect(writeRes.syncRecord.candidateRelPath).toMatch(/^candidates\/2026-12-24-.*\.md$/)
    expect(writeRes.syncRecord.status).toBe('written')
    const writtenContent = await fs.readFile(writeRes.filePath, 'utf8')
    expect(writeRes.syncRecord.contentHash).toBe(sha256Hex(writtenContent))

    const fm = parseYamlFrontmatter(writtenContent)
    expect(fm.status).toBe('candidate-unconfirmed')
    expect(fm.source_agent).toBe('dsh-dafeiyu')
    expect(fm.source_ref).toBe('session:abc-123')
    expect(fm.observed_at).toBe('2026-12-24T05:30:00.000Z')
    expect(fm.topic_key).toBe('crawler/text-overflow')
    expect(fm.content_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(fm.suggested_target).toBe('lessons')

    // Confirmed directories must remain completely untouched.
    for (const confirmedDir of ['projects', 'decisions', 'lessons', 'people', 'knowledge']) {
      expect(await fs.readdir(path.join(vault, confirmedDir))).toEqual([])
    }
    // Zero git invocations.
    expect(runner.run).not.toHaveBeenCalled()

    // Dedup by same topicKey (checked via kb_sync_records).
    const dupTopicRes = await bridge.writeCandidate({
      memoryId: 'mem_ok2',
      sourceRef: 'session:abc-456',
      topicKey: 'crawler/text-overflow',
      suggestedTarget: 'lessons',
      title: 'Different title',
      body: 'Different body for same topic.',
    })
    expect(dupTopicRes).toMatchObject({
      status: 'deduplicated',
      syncRecordId: writeRes.syncRecord.id,
    })

    // Dedup by same content hash even when topicKey differs (checked via frontmatter).
    const dupContentRes = await bridge.writeCandidate({
      memoryId: 'mem_ok3',
      sourceRef: 'session:abc-789',
      topicKey: 'crawler/different-key',
      suggestedTarget: 'lessons',
      title: 'Summary text overflow',
      body: 'Use TEXT instead of VARCHAR(255) for crawler summaries.',
    })
    expect(dupContentRes.status).toBe('deduplicated')

    expect(await fs.readdir(path.join(vault, 'candidates'))).toHaveLength(1)
  })

  it('prevents overwriting an existing candidate on slug collision and blocks candidates/ symlink escape', async () => {
    const vault = await createSampleVault()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      now: () => Date.parse('2026-12-24T06:00:00.000Z'),
    })
    await bridge.configure({ enabled: true, vaultDir: vault, writeAuthorized: true })

    // Pre-create a file occupying the exact slug filename with a different topic.
    const collidingPath = path.join(vault, 'candidates', '2026-12-24-shared-slug.md')
    await fs.writeFile(
      collidingPath,
      [
        '---',
        'status: candidate-unconfirmed',
        'source_agent: external',
        'source_ref: ext:1',
        'observed_at: 2026-12-24T01:00:00.000Z',
        'topic_key: other/topic',
        'content_hash: ' + sha256Hex('External\n\nDifferent content'),
        'suggested_target: knowledge',
        '---',
        '',
        '# External',
        '',
        'Different content',
      ].join('\n'),
      'utf8',
    )

    const written = await bridge.writeCandidate({
      memoryId: 'mem_col',
      sourceRef: 'session:col',
      topicKey: 'shared/slug',
      suggestedTarget: 'knowledge',
      title: 'New topic',
      body: 'Unique body content that does not collide.',
    })
    expect(written.status).toBe('written')
    expect(await fs.readFile(collidingPath, 'utf8')).toContain('other/topic')
    expect(await fs.readdir(path.join(vault, 'candidates'))).toHaveLength(2)

    // Replace candidates/ with symlink to projects/ -> MUST refuse write.
    const escapeVault = await makeTempDir('dafeiyu-wiki-symlink-vault-')
    await fs.mkdir(path.join(escapeVault, 'projects'), { recursive: true })
    const linked = await createSymlinkOrSkip(
      path.join(escapeVault, 'projects'),
      path.join(escapeVault, 'candidates'),
      'dir',
    )
    if (linked) {
      await bridge.configure({ enabled: true, vaultDir: escapeVault, writeAuthorized: true })
      const refused = await bridge.writeCandidate({
        memoryId: 'mem_esc',
        sourceRef: 'session:esc',
        topicKey: 'esc/write',
        suggestedTarget: 'projects',
        title: 'Should never land in projects',
        body: 'Must be blocked.',
      })
      expect(refused.status).toBe('unavailable')
      expect(await fs.readdir(path.join(escapeVault, 'projects'))).toEqual([])
    }
  })

  it('safely revokes unmodified candidates, refuses modified files, and blocks traversal/symlink revocation', async () => {
    const vault = await createSampleVault()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      now: () => Date.parse('2026-12-24T07:00:00.000Z'),
    })
    await bridge.configure({ enabled: true, vaultDir: vault, writeAuthorized: true })

    // 1. Unmodified candidate -> cleanly revoked & unlinked.
    const w1 = await bridge.writeCandidate({
      memoryId: 'mem_r1',
      sourceRef: 'session:r1',
      topicKey: 'rev/clean',
      suggestedTarget: 'lessons',
      title: 'Clean revoke',
      body: 'Will be revoked without edits.',
    })
    expect(w1.status).toBe('written')
    if (w1.status !== 'written') throw new Error('expected written')

    const rev1 = await bridge.revokeCandidate(w1.syncRecord.id)
    expect(rev1.revoked).toBe(true)
    if (rev1.revoked) {
      expect(rev1.syncRecord.status).toBe('revoked')
      expect(rev1.syncRecord.revokedAt).toBeDefined()
    }
    await expect(fs.access(w1.filePath)).rejects.toThrow()
    expect(await bridge.revokeCandidate(w1.syncRecord.id)).toEqual({
      revoked: false,
      reason: 'already_revoked',
    })
    expect(await bridge.revokeCandidate('kbs_unknown')).toEqual({
      revoked: false,
      reason: 'not_found',
    })

    // 2. User-modified candidate -> MUST refuse deletion.
    const w2 = await bridge.writeCandidate({
      memoryId: 'mem_r2',
      sourceRef: 'session:r2',
      topicKey: 'rev/edited',
      suggestedTarget: 'decisions',
      title: 'Edited candidate',
      body: 'Original body.',
    })
    expect(w2.status).toBe('written')
    if (w2.status !== 'written') throw new Error('expected written')

    const edited = (await fs.readFile(w2.filePath, 'utf8')) + '\nUser added note.\n'
    await fs.writeFile(w2.filePath, edited, 'utf8')
    const rev2 = await bridge.revokeCandidate(w2.syncRecord.id)
    expect(rev2).toEqual({ revoked: false, reason: 'modified_by_user' })
    expect(await fs.readFile(w2.filePath, 'utf8')).toBe(edited)
    const rec2 = (await bridge.listSyncRecords()).find((r) => r.id === w2.syncRecord.id)
    expect(rec2?.status).toBe('written')

    // 3. Traversal path injected in record -> MUST refuse deletion.
    const protectedFile = path.join(vault, 'projects', 'keep.md')
    await fs.writeFile(protectedFile, 'do not delete', 'utf8')
    await m3Store.table('kb_sync_records').put('kbs_traversal', {
      id: 'kbs_traversal',
      candidateRelPath: 'candidates/../projects/keep.md',
      memoryId: 'mem_t',
      sourceRef: 'session:t',
      topicKey: 'rev/trav',
      contentHash: sha256Hex('do not delete'),
      suggestedTarget: 'projects',
      writtenAt: '2026-12-24T07:00:00.000Z',
      status: 'written',
    })
    expect(await bridge.revokeCandidate('kbs_traversal')).toMatchObject({
      revoked: false,
      reason: 'path_escape',
    })
    expect(await fs.readFile(protectedFile, 'utf8')).toBe('do not delete')

    // 4. Candidate file replaced by symlink -> MUST refuse deletion.
    const w3 = await bridge.writeCandidate({
      memoryId: 'mem_r3',
      sourceRef: 'session:r3',
      topicKey: 'rev/symlink',
      suggestedTarget: 'knowledge',
      title: 'Symlink swap',
      body: 'Original symlink swap body.',
    })
    if (w3.status !== 'written') throw new Error('expected written')
    const origContent = await fs.readFile(w3.filePath, 'utf8')
    const outsideTarget = path.join(vault, 'knowledge', 'do-not-unlink.md')
    await fs.writeFile(outsideTarget, origContent, 'utf8')
    await fs.unlink(w3.filePath)
    const swapped = await createSymlinkOrSkip(outsideTarget, w3.filePath, 'file')
    if (swapped) {
      expect(await bridge.revokeCandidate(w3.syncRecord.id)).toMatchObject({
        revoked: false,
        reason: 'path_escape',
      })
      expect(await fs.readFile(outsideTarget, 'utf8')).toBe(origContent)
    }
  })

  it('integrates confirmed Wiki snippets with MemoryEngine.recall and clears cache on disable', async () => {
    const vault = await createSampleVault()
    await fs.writeFile(
      path.join(vault, 'decisions', 'deploy.md'),
      '# Deploy Policy\nAlways run pnpm check before canary deployment.\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(vault, 'sessions', 'draft.md'),
      '# Draft\nNever trust canary rumor from sessions.\n',
      'utf8',
    )

    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })
    const engine = new MemoryEngine({
      m3Store,
      wikiBridge: bridge,
      getLanguage: () => 'en',
    })

    // Disabled -> zero snippets.
    const rDisabled = await engine.recall({ text: 'canary' })
    expect(rDisabled.wikiSnippets).toEqual([])
    expect(rDisabled.budgeted.kb).toBe('')

    // Enabled -> only confirmed snippet returned.
    await bridge.configure({ enabled: true, vaultDir: vault })
    const rEnabled = await engine.recall({ text: 'canary' })
    expect(rEnabled.wikiSnippets).toHaveLength(1)
    expect(rEnabled.wikiSnippets[0]!.docPath).toBe('decisions/deploy.md')
    expect(rEnabled.budgeted.kb).toContain('Deploy Policy')

    const snapshotWithKb = await engine.buildCachedPromptSnapshot({ queryHint: 'canary' })
    expect(snapshotWithKb).toContain('Deploy Policy')

    // Disable & clear cache -> cached prompt no longer includes stale Wiki snippet.
    await bridge.configure({ enabled: false })
    engine.clearWikiCache()
    const snapshotAfterDisable = await engine.buildCachedPromptSnapshot()
    expect(snapshotAfterDisable).not.toContain('Deploy Policy')
  })

  it('exposes authenticated /companion/kb/* HTTP routes with CSRF and passive-mode protection', async () => {
    const vault = await createSampleVault()
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })
    let isOwner = true

    const routes: DshWebRoute[] = []
    const webServer = {
      register(route: DshWebRoute) {
        routes.push(route)
        return () => {}
      },
    }
    const host = {
      lease: {
        status: () => ({ isOwner, current: { pid: isOwner ? process.pid : 99999 } }),
      },
      wikiBridge: bridge,
    } as unknown as DafeiyuHttpHost

    registerDafeiyuHttpRoutes(webServer as any, host)

    const kbRoutes = routes.filter((r) => r.path.startsWith(`${API_PREFIX}/companion/kb/`))
    expect(kbRoutes).toHaveLength(3)
    expect(kbRoutes.every((r) => r.auth === 'required')).toBe(true)

    // GET status works initially in standalone mode.
    const status0 = await invokeRoute(routes, 'GET', `${API_PREFIX}/companion/kb/status`)
    expect(status0.status).toBe(200)
    expect(status0.json.status.enabled).toBe(false)
    expect(status0.json.records).toEqual([])

    // POST config requires CSRF.
    const noCsrf = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/config`, {
      body: { enabled: true, vaultDir: vault },
    })
    expect(noCsrf.status).toBe(403)

    // POST config respects passive mode.
    isOwner = false
    const passiveRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/config`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { enabled: true, vaultDir: vault },
    })
    expect(passiveRes.status).toBe(409)
    isOwner = true

    // Authorized config update succeeds.
    const cfgRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/config`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { enabled: true, vaultDir: vault, writeAuthorized: true },
    })
    expect(cfgRes.status).toBe(200)
    expect(cfgRes.json.kbConfig.writeAuthorized).toBe(true)
    expect(cfgRes.json.status.available).toBe(true)

    const written = await bridge.writeCandidate({
      memoryId: 'mem_http',
      sourceRef: 'session:http',
      topicKey: 'http/revoke',
      suggestedTarget: 'knowledge',
      title: 'HTTP Revoke test',
      body: 'Safe revocation via HTTP.',
    })
    if (written.status !== 'written') throw new Error('expected written')

    // Revoke requires CSRF.
    const revNoCsrf = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/revoke`, {
      body: { syncRecordId: written.syncRecord.id },
    })
    expect(revNoCsrf.status).toBe(403)

    // Unknown record returns 404.
    const revMissing = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/revoke`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { syncRecordId: 'kbs_missing' },
    })
    expect(revMissing.status).toBe(404)

    // Valid revoke succeeds.
    const revOk = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/revoke`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { syncRecordId: written.syncRecord.id },
    })
    expect(revOk.status).toBe(200)
    expect(revOk.json.revoked).toBe(true)
  })

  it('returns HTTP 400 when authorizing Wiki candidate writes without a vaultDir', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({ m3Store, runner })

    const routes: DshWebRoute[] = []
    const webServer = {
      register(route: DshWebRoute) {
        routes.push(route)
        return () => {}
      },
    }
    const host = {
      lease: { status: () => ({ isOwner: true, current: { pid: process.pid } }) },
      wikiBridge: bridge,
    } as unknown as DafeiyuHttpHost
    registerDafeiyuHttpRoutes(webServer as any, host)

    const authOnlyRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/config`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { writeAuthorized: true },
    })
    expect(authOnlyRes.status).toBe(400)
    expect(authOnlyRes.json.code).toBe('missing_vault_dir')

    const enabledNoVaultRes = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/config`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { enabled: true, writeAuthorized: true },
    })
    expect(enabledNoVaultRes.status).toBe(400)
    expect(enabledNoVaultRes.json.code).toBe('missing_vault_dir')
  })

  it('scopes kb_sync_records dedup and revocation strictly per vaultDir', async () => {
    const vaultA = await createSampleVault()
    const vaultB = await createSampleVault()
    const realVaultA = await fs.realpath(vaultA)
    const realVaultB = await fs.realpath(vaultB)
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      now: () => Date.parse('2026-12-24T08:00:00.000Z'),
    })

    const topicInput: KbCandidateInput = {
      memoryId: 'mem_xv',
      sourceRef: 'session:xv',
      topicKey: 'cross-vault/shared-topic',
      suggestedTarget: 'lessons',
      title: 'Shared topic lesson',
      body: 'Keep sync records scoped per vault.',
    }

    await bridge.configure({ enabled: true, vaultDir: vaultA, writeAuthorized: true })
    const writeA = await bridge.writeCandidate(topicInput)
    expect(writeA.status).toBe('written')
    if (writeA.status !== 'written') throw new Error('expected written in vaultA')
    expect(writeA.syncRecord.vaultDir).toBe(realVaultA)

    // Switch to vaultB and authorize writes there.
    await bridge.configure({ enabled: true, vaultDir: vaultB, writeAuthorized: true })
    const writeB = await bridge.writeCandidate({
      ...topicInput,
      memoryId: 'mem_xv_b',
      sourceRef: 'session:xv-b',
    })
    expect(writeB.status).toBe('written')
    if (writeB.status !== 'written') throw new Error('expected written in vaultB (not falsely deduplicated)')
    expect(writeB.syncRecord.vaultDir).toBe(realVaultB)
    expect(await fs.readFile(writeB.filePath, 'utf8')).toContain('cross-vault/shared-topic')

    // Revoking vaultA's record while configured to vaultB must refuse without deleting vaultA's file or marking it revoked.
    const crossRevoke = await bridge.revokeCandidate(writeA.syncRecord.id)
    expect(crossRevoke).toMatchObject({
      revoked: false,
      reason: 'vault_mismatch',
    })
    expect(await fs.readFile(writeA.filePath, 'utf8')).toContain('cross-vault/shared-topic')
    const recA = (await bridge.listSyncRecords()).find((r) => r.id === writeA.syncRecord.id)
    expect(recA?.status).toBe('written')

    // HTTP revoke also returns 409 vault_mismatch.
    const routes: DshWebRoute[] = []
    registerDafeiyuHttpRoutes(
      {
        register(route: DshWebRoute) {
          routes.push(route)
          return () => {}
        },
      } as any,
      {
        lease: { status: () => ({ isOwner: true, current: { pid: process.pid } }) },
        wikiBridge: bridge,
      } as unknown as DafeiyuHttpHost,
    )
    const httpCrossRevoke = await invokeRoute(routes, 'POST', `${API_PREFIX}/companion/kb/revoke`, {
      headers: { 'x-dafeiyu-csrf': '1' },
      body: { syncRecordId: writeA.syncRecord.id },
    })
    expect(httpCrossRevoke.status).toBe(409)
    expect(httpCrossRevoke.json.reason).toBe('vault_mismatch')

    // Legacy record without vaultDir must NOT falsely deduplicate in vaultB when the file is absent there.
    await m3Store.table('kb_sync_records').put('kbs_legacy_no_vault', {
      id: 'kbs_legacy_no_vault',
      candidateRelPath: 'candidates/2026-12-24-legacy-only-in-a.md',
      memoryId: 'mem_leg',
      sourceRef: 'session:leg',
      topicKey: 'legacy/only-in-a',
      contentHash: sha256Hex('legacy placeholder'),
      suggestedTarget: 'knowledge',
      writtenAt: '2026-12-24T08:00:00.000Z',
      status: 'written',
    })
    const legacyWriteInB = await bridge.writeCandidate({
      memoryId: 'mem_leg_b',
      sourceRef: 'session:leg-b',
      topicKey: 'legacy/only-in-a',
      suggestedTarget: 'knowledge',
      title: 'Legacy topic in B',
      body: 'Should write a real file in vaultB.',
    })
    expect(legacyWriteInB.status).toBe('written')
    if (legacyWriteInB.status !== 'written') throw new Error('expected legacy topic written in vaultB')
    expect(legacyWriteInB.syncRecord.vaultDir).toBe(realVaultB)

    // Revoking vaultB's own record works cleanly, and switching back to vaultA allows revoking vaultA's record.
    const revB = await bridge.revokeCandidate(writeB.syncRecord.id)
    expect(revB.revoked).toBe(true)
    await expect(fs.access(writeB.filePath)).rejects.toThrow()

    await bridge.configure({ enabled: true, vaultDir: vaultA })
    const revA = await bridge.revokeCandidate(writeA.syncRecord.id)
    expect(revA.revoked).toBe(true)
    await expect(fs.access(writeA.filePath)).rejects.toThrow()
  })

  it('prevents stale external Wiki snippets from repopulating cache after clearWikiCache during pending searchConfirmed', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      kbConfig: { enabled: true, vaultDir: '/tmp/vault', mode: 'readonly', writeAuthorized: false },
    }))

    let resolveSearch!: (snippets: Array<{ docPath: string; title: string; excerpt: string; target: 'lessons' }>) => void
    const pendingSearch = new Promise<Array<{ docPath: string; title: string; excerpt: string; target: 'lessons' }>>(
      (resolve) => {
        resolveSearch = resolve
      },
    )
    const fakeWiki = {
      searchConfirmed: vi.fn(() => pendingSearch),
    }
    const engine = new MemoryEngine({
      m3Store,
      wikiBridge: fakeWiki,
      getLanguage: () => 'en',
    })

    const snapPromise = engine.buildCachedPromptSnapshot({ queryHint: 'retry' })
    await vi.waitFor(() => expect(fakeWiki.searchConfirmed).toHaveBeenCalledTimes(1))

    // Disable bridge and clear cache while searchConfirmed is still in flight
    await m3Store.updateCompanionMeta((cur) => ({
      ...cur,
      kbConfig: { enabled: false, mode: 'standalone', writeAuthorized: false },
    }))
    engine.clearWikiCache()

    resolveSearch([
      {
        docPath: 'lessons/stale.md',
        title: 'Stale Wiki Snippet',
        excerpt: 'Must never leak back into cached prompt.',
        target: 'lessons',
      },
    ])

    const resolvedSnap = await snapPromise
    expect(resolvedSnap).not.toContain('Stale Wiki Snippet')
    expect(engine.getCachedPromptSnapshot()).not.toContain('Stale Wiki Snippet')
  })

  it('rejects sensitive vaultDir values in WikiKnowledgeBridge.configure', async () => {
    const m3Store = new M3Store(createInMemoryM3Domain())
    const { runner } = createMockRunner({ awikiPath: null })
    const homeDir = path.join(os.tmpdir(), 'dfy-fake-home')
    const dshHome = path.join(homeDir, '.dsh')
    const bridge = new WikiKnowledgeBridge({
      m3Store,
      runner,
      getSentinelEnv: () => ({ homeDir, dshHome, platform: process.platform }),
    })

    await expect(
      bridge.configure({ enabled: true, vaultDir: path.join(homeDir, '.ssh') }),
    ).rejects.toMatchObject({
      name: 'WikiBridgeConfigError',
      code: 'invalid_parameter',
    })

    await expect(
      bridge.configure({ enabled: true, vaultDir: path.join(dshHome, 'dafeiyu') }),
    ).rejects.toMatchObject({
      name: 'WikiBridgeConfigError',
      code: 'invalid_parameter',
    })
  })
})
