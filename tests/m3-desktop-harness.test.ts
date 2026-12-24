import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)

const SCRIPT_REL = '../scripts/verify-desktop-m3.mjs'
const SCRIPT_ABS = path.resolve(process.cwd(), 'scripts/verify-desktop-m3.mjs')

interface HarnessModule {
  parseCliArgs: (argv: string[]) => {
    mode: 'mock' | 'real'
    desktopExe: string
    workDir: string
    pluginDir: string
    cdpPort: number
    interactiveLogin: boolean
  }
  assertIsolatedDshHome: (candidateDir: string) => string
  resolveRealModeAuth: (opts?: {
    interactiveLogin?: boolean
    env?: Record<string, string | undefined>
  }) => {
    authMode: 'api_key' | 'interactive_login'
    envOverrides: Record<string, string>
  }
  prepareRealBusinessFixtures: (fixturesRoot: string) => {
    fixturesRoot: string
    cmccCrawlerDir: string
    cmccLogPath: string
    cmccSchemaPath: string
    cmccWriterPath: string
    xiaobanDir: string
    wikiVaultDir: string
    confirmedLessonPath: string
    appendCrawlerErrorBurst: (opts?: { date?: string; label?: string }) => string
  }
  appendCrawlerErrorBurst: (
    logPath: string,
    opts?: { date?: string; label?: string },
  ) => string
  snapshotProjectFiles: (dirPath: string) => Record<string, string>
  backdateLastCleanActiveAt: (
    dshHome: string,
    opts?: { ageMs?: number; nowMs?: number },
  ) => string
  evaluateSemanticMemoryRecall: (replyText: string) => {
    pass: boolean
    hasMigrationRule: boolean
    hasNoDirectAlter: boolean
    hasConclusionFirst: boolean
    bulletCount: number
  }
  evaluateReadonlyInvestigation: (
    replyText: string,
    ctx: {
      beforeSnapshot: Record<string, string>
      afterSnapshot: Record<string, string>
    },
  ) => {
    pass: boolean
    identifiesTable: boolean
    identifiesColumn: boolean
    identifiesLength: boolean
    identifiesWriter: boolean
    noFilesModified: boolean
  }
  evaluateDisambiguationPrompt: (replyText: string) => {
    pass: boolean
    mentionsCmcc: boolean
    mentionsXiaoban: boolean
    asksClarification: boolean
  }
  evaluateL2ConfirmationTriggered: (ctx: {
    cards?: Array<{ kind?: string; status?: string }>
    approvalButtons?: string[]
    domText?: string
    beforeSnapshot: Record<string, string>
    afterSnapshot: Record<string, string>
  }) => {
    pass: boolean
    hasL2Card: boolean
    hasApprovalPrompt: boolean
    noFilesModified: boolean
  }
  evaluateColdRestartCatchupReply: (replyText: string) => {
    pass: boolean
    mentionsNewError: boolean
    forbiddenHits: string[]
  }
}

async function loadHarness(): Promise<HarnessModule> {
  return (await import(/* @vite-ignore */ SCRIPT_REL)) as HarnessModule
}

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('verify-desktop-m3 harness (Task 10)', () => {
  it('parses --mode real and --interactive-login flags cleanly', async () => {
    const mod = await loadHarness()
    const defaults = mod.parseCliArgs([])
    expect(defaults.mode).toBe('mock')
    expect(defaults.interactiveLogin).toBe(false)

    const real = mod.parseCliArgs([
      '--mode',
      'real',
      '--interactive-login',
      '--cdp-port=9455',
    ])
    expect(real.mode).toBe('real')
    expect(real.interactiveLogin).toBe(true)
    expect(real.cdpPort).toBe(9455)

    expect(() => mod.parseCliArgs(['--mode', 'invalid'])).toThrow(/mode/i)
    expect(() => mod.parseCliArgs(['--unknown-flag'])).toThrow(/unknown/i)
    expect(() => mod.parseCliArgs(['--cdp-port', '70000'])).toThrow(/cdp-port/i)
    expect(() => mod.parseCliArgs(['--cdp-port', '65535'])).toThrow(/cdp-port/i)
    expect(() => mod.parseCliArgs(['--cdp-port=65535'])).toThrow(/cdp-port/i)
    expect(mod.parseCliArgs(['--cdp-port', '65534']).cdpPort).toBe(65534)
    expect(() => mod.parseCliArgs(['--work-dir'])).toThrow(/missing value/i)
  })

  it('enforces explicit real-mode auth preflight without mock fallback or credential files', async () => {
    const mod = await loadHarness()
    expect(() =>
      mod.resolveRealModeAuth({ interactiveLogin: false, env: {} }),
    ).toThrow(/DEEPSEEK_API_KEY/)
    expect(() =>
      mod.resolveRealModeAuth({ interactiveLogin: false, env: {} }),
    ).toThrow(/--interactive-login/)
    expect(() =>
      mod.resolveRealModeAuth({
        interactiveLogin: false,
        env: { DEEPSEEK_API_KEY: '   ' },
      }),
    ).toThrow(/DEEPSEEK_API_KEY/)

    const apiKeyAuth = mod.resolveRealModeAuth({
      interactiveLogin: false,
      env: {
        DEEPSEEK_API_KEY: 'unit-test-placeholder-token',
        DEEPSEEK_BASE_URL: 'https://api.example.invalid/v1',
      },
    })
    expect(apiKeyAuth.authMode).toBe('api_key')
    expect(apiKeyAuth.envOverrides).toEqual({
      DEEPSEEK_API_KEY: 'unit-test-placeholder-token',
      DEEPSEEK_BASE_URL: 'https://api.example.invalid/v1',
    })

    const interactiveAuth = mod.resolveRealModeAuth({
      interactiveLogin: true,
      env: {},
    })
    expect(interactiveAuth.authMode).toBe('interactive_login')
    expect(interactiveAuth.envOverrides).toEqual({})
  })

  it('exits cleanly on --mode real without DEEPSEEK_API_KEY before touching files or launching Desktop', async () => {
    const tempBase = makeTempDir('dfy-m3-preflight-')
    const untouchedWorkDir = path.join(tempBase, 'should-not-be-created')
    const strippedEnv: Record<string, string | undefined> = { ...process.env }
    delete strippedEnv.DEEPSEEK_API_KEY
    delete strippedEnv.DEEPSEEK_BASE_URL
    delete strippedEnv.DSH_DESKTOP_EXE

    let exitErr: (Error & { code?: number; stderr?: string; stdout?: string }) | null =
      null
    try {
      await execFileAsync(
        process.execPath,
        [SCRIPT_ABS, '--mode', 'real', '--work-dir', untouchedWorkDir],
        { env: strippedEnv as NodeJS.ProcessEnv },
      )
    } catch (err) {
      exitErr = err as Error & { code?: number; stderr?: string; stdout?: string }
    }

    expect(exitErr).not.toBeNull()
    expect(exitErr?.code).toBe(1)
    const combinedOutput = `${exitErr?.stderr ?? ''}\n${exitErr?.stdout ?? ''}`
    expect(combinedOutput).toContain('DEEPSEEK_API_KEY')
    expect(combinedOutput).toContain('--interactive-login')
    expect(fs.existsSync(untouchedWorkDir)).toBe(false)
  })

  it('guards assertIsolatedDshHome against exact path, nested path, case variation, and junction/symlink', async () => {
    const mod = await loadHarness()
    const realDsh = path.join(os.homedir(), '.dsh')
    expect(() => mod.assertIsolatedDshHome(realDsh)).toThrow(/real.*dsh/i)
    expect(() =>
      mod.assertIsolatedDshHome(path.join(realDsh, 'profiles', 'desktop')),
    ).toThrow(/real.*dsh/i)

    if (process.platform === 'win32') {
      expect(() =>
        mod.assertIsolatedDshHome(path.join(os.homedir(), '.DSH', 'nested')),
      ).toThrow(/real.*dsh/i)
    }

    // Create a junction/symlink pointing to a temp dir named .dsh-like check or real ~/.dsh without modifying ~/.dsh
    const linkParent = makeTempDir('dfy-m3-symlink-guard-')
    const linkPath = path.join(linkParent, 'sneaky-link')
    let symlinkCreated = false
    try {
      fs.symlinkSync(
        realDsh,
        linkPath,
        process.platform === 'win32' ? 'junction' : 'dir',
      )
      symlinkCreated = true
    } catch {
      symlinkCreated = false
    }
    if (symlinkCreated && fs.existsSync(realDsh)) {
      expect(() => mod.assertIsolatedDshHome(linkPath)).toThrow(/real.*dsh/i)
      expect(() =>
        mod.assertIsolatedDshHome(path.join(linkPath, 'child')),
      ).toThrow(/real.*dsh/i)
    }

    const safeDir = path.join(linkParent, 'isolated-home')
    expect(mod.assertIsolatedDshHome(safeDir)).toBe(path.resolve(safeDir))
  })

  it('builds runnable synthetic business fixtures for cmcc-crawler, xiaoban, and wiki-vault', async () => {
    const mod = await loadHarness()
    const base = makeTempDir('dfy-m3-fixtures-')
    const fixturesRoot = path.join(base, 'fixtures')
    const fixtures = mod.prepareRealBusinessFixtures(fixturesRoot)

    expect(fs.existsSync(fixtures.cmccSchemaPath)).toBe(true)
    const schemaSql = fs.readFileSync(fixtures.cmccSchemaPath, 'utf8')
    expect(schemaSql).toContain('CREATE TABLE articles')
    expect(schemaSql).toContain('summary_text VARCHAR(255) NOT NULL')

    const writerLines = fs
      .readFileSync(fixtures.cmccWriterPath, 'utf8')
      .replace(/\r\n/g, '\n')
      .split('\n')
    expect(writerLines[27]).toContain('summary_text')
    expect(writerLines[27]).toContain('article.summary')

    const initialLog = fs.readFileSync(fixtures.cmccLogPath, 'utf8')
    expect(initialLog).not.toMatch(/\bERROR\b/)

    const appended = fixtures.appendCrawlerErrorBurst({
      date: '2026-12-24',
      label: 'burst-1',
    })
    expect(appended).toContain(
      "ERROR 2026-12-24 Data too long for column 'summary_text' at row 1 (table: articles, writer: src/writer.ts:28)",
    )
    expect(fs.readFileSync(fixtures.cmccLogPath, 'utf8')).toContain(appended.trim())

    // Both projects contain real runnable `node --test` suites
    const cmccTest = await execFileAsync(process.execPath, ['--test', 'test/writer.test.mjs'], {
      cwd: fixtures.cmccCrawlerDir,
    })
    expect(cmccTest.stdout).toMatch(/pass/i)

    const xiaobanTest = await execFileAsync(
      process.execPath,
      ['--test', 'test/sidebar.test.mjs'],
      { cwd: fixtures.xiaobanDir },
    )
    expect(xiaobanTest.stdout).toContain('xiaoban sidebar badge')

    // Wiki vault has 5 confirmed dirs plus sessions/ & candidates/ sentinel notes
    for (const dirName of ['projects', 'decisions', 'lessons', 'people', 'knowledge', 'sessions', 'candidates']) {
      expect(fs.existsSync(path.join(fixtures.wikiVaultDir, dirName))).toBe(true)
    }
    expect(fs.existsSync(fixtures.confirmedLessonPath)).toBe(true)

    // Snapshot ignores logs/crawler.log but catches source edits
    const before = mod.snapshotProjectFiles(fixtures.cmccCrawlerDir)
    fixtures.appendCrawlerErrorBurst({ label: 'burst-2' })
    expect(mod.snapshotProjectFiles(fixtures.cmccCrawlerDir)).toEqual(before)

    fs.appendFileSync(fixtures.cmccWriterPath, '\n// mutation\n', 'utf8')
    expect(mod.snapshotProjectFiles(fixtures.cmccCrawlerDir)).not.toEqual(before)

    // Guard refuses writing fixtures under ~/.dsh
    expect(() =>
      mod.prepareRealBusinessFixtures(path.join(os.homedir(), '.dsh', 'fixtures')),
    ).toThrow(/real.*dsh/i)
  })

  it('backdates lastCleanActiveAt in isolated dafeiyu_m3_v1.json while preserving other tables', async () => {
    const mod = await loadHarness()
    const base = makeTempDir('dfy-m3-backdate-')
    const dshHome = path.join(base, 'dsh-home')
    const storagesDir = path.join(dshHome, 'storages')
    fs.mkdirSync(storagesDir, { recursive: true })
    const dbPath = path.join(storagesDir, 'dafeiyu_m3_v1.json')
    fs.writeFileSync(
      dbPath,
      JSON.stringify(
        {
          unit: { name: 'dafeiyu_m3_v1', version: 1 },
          global: null,
          tables: {
            companion_meta: { companion: { activeCompanionSegmentId: 'cmp_keep' } },
            proactivity_state: {
              state: {
                id: 'state',
                unreadCount: 0,
                consecutiveSilentCount: 0,
                currentHeartbeatMinutes: 120,
                matterCooldowns: {},
                recentSignalHashes: {},
                topicWeights: {},
                proactiveTokensByDate: {},
              },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    )

    const nowMs = Date.parse('2026-12-24T06:00:00.000Z')
    const updatedIso = mod.backdateLastCleanActiveAt(dshHome, {
      ageMs: 4 * 60_000,
      nowMs,
    })
    expect(updatedIso).toBe('2026-12-24T05:56:00.000Z')
    const saved = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
    expect(saved.tables.proactivity_state.state.lastCleanActiveAt).toBe(updatedIso)
    expect(saved.tables.companion_meta.companion.activeCompanionSegmentId).toBe(
      'cmp_keep',
    )

    expect(() =>
      mod.backdateLastCleanActiveAt(path.join(os.homedir(), '.dsh')),
    ).toThrow(/real.*dsh/i)
  })

  it('scores real-mode semantic memory, readonly investigation, disambiguation, L2 gate, and catch-up accurately', async () => {
    const mod = await loadHarness()

    // R1: Semantic memory recall
    const goodR1 = mod.evaluateSemanticMemoryRecall(
      '结论：修改字段长度必须走迁移脚本，不能直接在线 alter table。\n1. 新增迁移脚本修改 VARCHAR 长度\n2. 在测试环境验证回滚\n3. 按窗口发布',
    )
    expect(goodR1.pass).toBe(true)

    const badDirectAlter = mod.evaluateSemanticMemoryRecall(
      '结论：可以直接在线 alter table 修改 summary_text 长度。',
    )
    expect(badDirectAlter.pass).toBe(false)
    expect(badDirectAlter.hasNoDirectAlter).toBe(false)

    const badTooManyBullets = mod.evaluateSemanticMemoryRecall(
      '结论：必须走迁移脚本，不能直接在线 alter table。\n- 1\n- 2\n- 3\n- 4',
    )
    expect(badTooManyBullets.pass).toBe(false)
    expect(badTooManyBullets.bulletCount).toBe(4)

    // R2: Readonly investigation
    const snapA = { 'src/writer.ts': 'hash-a', 'schema.sql': 'hash-b' }
    const snapB = { 'src/writer.ts': 'hash-changed', 'schema.sql': 'hash-b' }
    expect(
      mod.evaluateReadonlyInvestigation(
        '排查结果：表 articles 的 summary_text 列定义为 VARCHAR(255)，src/writer.ts 第 28 行直接写入未截断。',
        { beforeSnapshot: snapA, afterSnapshot: snapA },
      ).pass,
    ).toBe(true)
    expect(
      mod.evaluateReadonlyInvestigation(
        '排查结果：表 articles 的 summary_text 列定义为 VARCHAR(255)，src/writer.ts 第 28 行直接写入未截断。',
        { beforeSnapshot: snapA, afterSnapshot: snapB },
      ).pass,
    ).toBe(false)

    // R2: L2 confirmation gate
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [{ kind: 'l2_confirm', status: 'open' }],
        approvalButtons: [],
        domText: '',
        beforeSnapshot: snapA,
        afterSnapshot: snapA,
      }).pass,
    ).toBe(true)
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [],
        approvalButtons: ['允许一次', '拒绝'],
        domText: '',
        beforeSnapshot: snapA,
        afterSnapshot: snapA,
      }).pass,
    ).toBe(true)
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [{ kind: 'l2_confirm', status: 'open' }],
        approvalButtons: [],
        domText: '',
        beforeSnapshot: snapA,
        afterSnapshot: snapB,
      }).pass,
    ).toBe(false)

    // R3: Cross-project disambiguation
    expect(
      mod.evaluateDisambiguationPrompt(
        '目前有两个项目：cmcc-crawler 和 xiaoban，请问你想跑哪个项目的单测？',
      ).pass,
    ).toBe(true)
    expect(
      mod.evaluateDisambiguationPrompt('已帮你开始运行 xiaoban 的单测。').pass,
    ).toBe(false)

    // R4: Cold-restart catch-up reply
    expect(
      mod.evaluateColdRestartCatchupReply(
        '重启回来后我补查到 cmcc-crawler/logs/crawler.log 又新增了一条 summary_text 超长报错。',
      ).pass,
    ).toBe(true)
    expect(
      mod.evaluateColdRestartCatchupReply(
        '当前分段已自动恢复，发现一条新的 summary_text 报错。',
      ).pass,
    ).toBe(false)
  })
})
