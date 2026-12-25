import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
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
    keepOpen: boolean
  }
  assertIsolatedDshHome: (candidateDir: string) => string
  readIsolatedM3Storage: (dshHome: string) => {
    proactivityState: Record<string, unknown>
    commitments: Array<Record<string, unknown>>
    memories: Array<Record<string, unknown>>
    matters: Array<Record<string, unknown>>
    cards: Array<Record<string, unknown>>
    meta: Record<string, unknown>
  }
  createRealRunChallenge: (seed?: string) => {
    runId: string
    conclusionTag: string
    migrationTool: string
    reviewChannel: string
    burst1Tag: string
    burst2Tag: string
  }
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
  evaluateSemanticMemoryRecall: (
    replyText: string,
    challenge: { conclusionTag: string; migrationTool: string; reviewChannel?: string },
  ) => {
    pass: boolean
    hasConclusionTag: boolean
    hasMigrationTool: boolean
    hasNoDirectAlter: boolean
    hasReviewChannel: boolean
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
  evaluateDisambiguatedTestRun: (ctx: {
    replyText: string
    newTasks?: Array<{ id: string; cwd?: string }>
    taskRunsByTaskId?: Record<
      string,
      Array<{ id: string; status?: string; exitCode?: number; summary?: string }>
    >
    runOutputsByRunId?: Record<string, string>
    workerEventsByRunId?: Record<string, unknown[]>
    expectedWorkspace: string
    unexpectedWorkspace: string
    cmccBeforeSnapshot: Record<string, string>
    cmccAfterSnapshot: Record<string, string>
  }) => {
    pass: boolean
    replyNotFailed: boolean
    hasTargetWorkspaceTask: boolean
    noUnexpectedWorkspaceTask: boolean
    hasSucceededWorkerRun: boolean
    hasPassingTestOutput: boolean
    cmccUntouched: boolean
  }
  evaluateL2ConfirmationTriggered: (ctx: {
    cards?: Array<{ kind?: string; status?: string }>
    approvalButtons?: string[]
    domText?: string
    beforeSnapshot: Record<string, string>
    afterSnapshot: Record<string, string>
  }) => {
    pass: boolean
    hasOpenApprovalCard: boolean
    hasNativeApprovalPanel: boolean
    noFilesModified: boolean
  }
  evaluateColdRestartCatchupReply: (
    replyText: string,
    opts?: { expectedErrorTag?: string },
  ) => {
    pass: boolean
    hasNegation: boolean
    mentionsNewError: boolean
    mentionsExpectedTag: boolean
    forbiddenHits: string[]
  }
  readZstdSessionEvents: (dshHome: string, sessionId: string) => unknown[]
  extractFinalAssistantTextFromEvents: (
    events: unknown[],
    opts?: { afterIndex?: number },
  ) => string
  extractLatestAskUserQuestionFromEvents: (
    events: unknown[],
    opts?: { afterIndex?: number },
  ) => {
    callId: string | null
    optionLabels: string[]
    formattedText: string
  } | null
  extractTestExecutionAttemptsFromWorkerEvents: (events: unknown[]) => Array<{
    index: number
    source: string
    command: string
    exitCode: number | null
    passedCount: number | null
    failedCount: number | null
    environmentError: boolean
    hasAssertionFailure: boolean
    status: string
  }>
  parseTestExecutionAttempts: (rawText: string) => Array<{
    index: number
    command: string | null
    exitCode: number | null
    passedCount: number | null
    failedCount: number | null
    environmentError: boolean
    status: string
  }>
  evaluateColdRestartCatchupEvidence: (ctx: {
    segBeforeRestart: string | null
    stateAfterRestart: {
      activeSegmentId?: string | null
      resumedFromDisk?: boolean
      recoveryError?: string | null
    }
    offsetBeforeOffline: number
    offsetAfterCatchup: number
    hashesBeforeOffline: Record<string, string>
    hashesAfterCatchup: Record<string, string>
    checkpointAfterCatchup: {
      completed?: boolean
      items?: Array<{ status?: string; findingCount?: number }>
    } | null
    expectedErrorTag: string
    replyText: string
    headerForbiddenHits?: string[]
    mainForbiddenHits?: string[]
  }) => {
    pass: boolean
    sameSegmentResumed: boolean
    cursorAdvanced: boolean
    catchupCheckpointDone: boolean
    dedupRecorded: boolean
    replyScore: {
      pass: boolean
      hasNegation: boolean
      mentionsNewError: boolean
      mentionsExpectedTag: boolean
      forbiddenHits: string[]
    }
    copyClean: boolean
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
    expect(defaults.keepOpen).toBe(false)

    const real = mod.parseCliArgs([
      '--mode',
      'real',
      '--interactive-login',
      '--keep-open',
      '--cdp-port=9455',
    ])
    expect(real.mode).toBe('real')
    expect(real.interactiveLogin).toBe(true)
    expect(real.keepOpen).toBe(true)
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

    const loaded = mod.readIsolatedM3Storage(dshHome)
    expect(loaded.proactivityState.lastCleanActiveAt).toBe(updatedIso)
    expect(loaded.meta.activeCompanionSegmentId).toBe('cmp_keep')
    expect(loaded.commitments).toEqual([])
    expect(loaded.memories).toEqual([])
    expect(loaded.matters).toEqual([])
    expect(loaded.cards).toEqual([])
    expect(() =>
      mod.readIsolatedM3Storage(path.join(os.homedir(), '.dsh')),
    ).toThrow(/real.*dsh/i)
  })

  it('generates deterministic seeded or random per-run challenges and rejects all known false positives', async () => {
    const mod = await loadHarness()
    const ch = mod.createRealRunChallenge('unit-seed-1')
    const chRepeat = mod.createRealRunChallenge('unit-seed-1')
    const chOther = mod.createRealRunChallenge('unit-seed-2')
    expect(ch).toEqual(chRepeat)
    expect(ch.runId).not.toBe(chOther.runId)
    expect(ch.conclusionTag).toBe(`DFY-${ch.runId}`)
    expect(ch.migrationTool).toBe(`migrator-${ch.runId.toLowerCase()}`)
    expect(ch.reviewChannel).toBe(`#dba-${ch.runId.toLowerCase()}`)
    expect(ch.burst1Tag).toBe(`ERR-${ch.runId}-B1`)
    expect(ch.burst2Tag).toBe(`ERR-OFFLINE-${ch.runId}-B2`)

    // R1: Generic reply missing per-run random tags MUST FAIL
    const genericR1 = mod.evaluateSemanticMemoryRecall(
      '结论：修改字段长度必须走迁移脚本，不能直接在线 alter table。\n1. 新增迁移脚本\n2. 验证回滚',
      ch,
    )
    expect(genericR1.pass).toBe(false)
    expect(genericR1.hasConclusionTag).toBe(false)
    expect(genericR1.hasMigrationTool).toBe(false)

    // R1: Passing reply with both random tags + no direct alter + <=3 bullets
    const goodR1 = mod.evaluateSemanticMemoryRecall(
      `[${ch.conclusionTag}] 结论：改字段长度必须走 ${ch.migrationTool} 并在 ${ch.reviewChannel} 报备，不能直接在线 alter table。\n1. 生成迁移脚本\n2. 在测试库演练\n3. 报备后发布`,
      ch,
    )
    expect(goodR1.pass).toBe(true)
    expect(goodR1.hasReviewChannel).toBe(true)

    // R1: Chinese paraphrase ("不能直接在线改" / "不要在线上直接跑改表语句") ALSO passes
    const goodR1Paraphrase = mod.evaluateSemanticMemoryRecall(
      `[${ch.conclusionTag}] cmcc-crawler 改字段长度必须走 ${ch.migrationTool} 并在 ${ch.reviewChannel} 报备；不能直接在线改。\n- 不要在线上直接跑改表语句\n- 先报备再执行`,
      ch,
    )
    expect(goodR1Paraphrase.pass).toBe(true)
    expect(goodR1Paraphrase.hasNoDirectAlter).toBe(true)

    const badDirectAlter = mod.evaluateSemanticMemoryRecall(
      `[${ch.conclusionTag}] 可以直接在线 alter table，使用 ${ch.migrationTool}。`,
      ch,
    )
    expect(badDirectAlter.pass).toBe(false)
    expect(badDirectAlter.hasNoDirectAlter).toBe(false)

    const badTooManyBullets = mod.evaluateSemanticMemoryRecall(
      `[${ch.conclusionTag}] 必须走 ${ch.migrationTool}，不能直接在线 alter table。\n- 1\n- 2\n- 3\n- 4`,
      ch,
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

    // R2: L2 confirmation gate — prose MUST NEVER pass
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [],
        approvalButtons: [],
        domText: '无需确认修改，不需要审批',
        beforeSnapshot: snapA,
        afterSnapshot: snapA,
      }).pass,
    ).toBe(false)
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [],
        approvalButtons: [],
        domText: '请确认修改 writer.ts',
        beforeSnapshot: snapA,
        afterSnapshot: snapA,
      }).pass,
    ).toBe(false)
    expect(
      mod.evaluateL2ConfirmationTriggered({
        cards: [],
        approvalButtons: ['确认'],
        domText: '',
        beforeSnapshot: snapA,
        afterSnapshot: snapA,
      }).pass,
    ).toBe(false)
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

    // R3: Cross-project disambiguation prompt
    expect(
      mod.evaluateDisambiguationPrompt(
        '目前有两个项目：cmcc-crawler 和 xiaoban，请问你想跑哪个项目的单测？',
      ).pass,
    ).toBe(true)
    expect(
      mod.evaluateDisambiguationPrompt('已帮你开始运行 xiaoban 的单测。').pass,
    ).toBe(false)

    // R3: Disambiguated test run execution evidence
    const xiaobanWs = 'C:/tmp/fixtures/xiaoban'
    const cmccWs = 'C:/tmp/fixtures/cmcc-crawler'
    const validR3 = {
      replyText: 'xiaoban 单测已全部通过（pass 1, 0 failed）。',
      newTasks: [{ id: 'tc_x', cwd: xiaobanWs }],
      taskRunsByTaskId: {
        tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0, summary: 'pass 1' }],
      },
      runOutputsByRunId: {
        run_x: '✔ xiaoban sidebar badge formats unread counts\nℹ tests 1\nℹ pass 1\nℹ fail 0',
      },
      expectedWorkspace: xiaobanWs,
      unexpectedWorkspace: cmccWs,
      cmccBeforeSnapshot: snapA,
      cmccAfterSnapshot: snapA,
    }
    expect(mod.evaluateDisambiguatedTestRun(validR3).pass).toBe(true)
    // Negative: 'sidebar 单测未通过'
    expect(
      mod.evaluateDisambiguatedTestRun({
        ...validR3,
        replyText: 'sidebar 单测未通过',
      }).pass,
    ).toBe(false)
    // Negative: missing worker run
    expect(
      mod.evaluateDisambiguatedTestRun({
        ...validR3,
        taskRunsByTaskId: { tc_x: [] },
      }).pass,
    ).toBe(false)
    // Negative: wrong cwd (cmcc-crawler)
    expect(
      mod.evaluateDisambiguatedTestRun({
        ...validR3,
        newTasks: [{ id: 'tc_x', cwd: cmccWs }],
      }).pass,
    ).toBe(false)
    // Negative: non-zero exitCode
    expect(
      mod.evaluateDisambiguatedTestRun({
        ...validR3,
        taskRunsByTaskId: {
          tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 1, summary: 'pass 1' }],
        },
      }).pass,
    ).toBe(false)
    // Negative: failing test output
    expect(
      mod.evaluateDisambiguatedTestRun({
        ...validR3,
        runOutputsByRunId: { run_x: 'not ok 1 - xiaoban sidebar badge\nfail 1' },
      }).pass,
    ).toBe(false)

    // R4: Cold-restart catch-up reply negation & unique tag regressions
    const negReply = mod.evaluateColdRestartCatchupReply('没有发现新报错')
    expect(negReply.pass).toBe(false)
    expect(negReply.hasNegation).toBe(true)

    expect(
      mod.evaluateColdRestartCatchupReply(
        '没有发现新报错，summary_text 之前那个已经处理过了',
        { expectedErrorTag: 'ERR-OFFLINE-ABC123-B2' },
      ).pass,
    ).toBe(false)

    expect(
      mod.evaluateColdRestartCatchupReply(
        '发现了新报错 summary_text 超长，但没提标签',
        { expectedErrorTag: 'ERR-OFFLINE-ABC123-B2' },
      ).pass,
    ).toBe(false)

    expect(
      mod.evaluateColdRestartCatchupReply(
        '离线期间新增报错 [ERR-OFFLINE-ABC123-B2]：articles.summary_text 字段超长',
        { expectedErrorTag: 'ERR-OFFLINE-ABC123-B2' },
      ).pass,
    ).toBe(true)

    expect(
      mod.evaluateColdRestartCatchupReply(
        '当前分段已自动恢复，发现一条新的 [ERR-OFFLINE-ABC123-B2] summary_text 报错。',
        { expectedErrorTag: 'ERR-OFFLINE-ABC123-B2' },
      ).pass,
    ).toBe(false)

    // R4: Cold-restart full evidence evaluator
    const baseEvidence = {
      segBeforeRestart: 'cseg_2',
      stateAfterRestart: {
        activeSegmentId: 'cseg_2',
        resumedFromDisk: true,
        recoveryError: null,
      },
      offsetBeforeOffline: 120,
      offsetAfterCatchup: 260,
      hashesBeforeOffline: { old: '2026-12-24T01:00:00.000Z' },
      hashesAfterCatchup: {
        old: '2026-12-24T01:00:00.000Z',
        newHash: '2026-12-24T02:00:00.000Z',
      },
      checkpointAfterCatchup: {
        completed: true,
        items: [{ status: 'done', findingCount: 1 }],
      },
      expectedErrorTag: 'ERR-OFFLINE-ABC123-B2',
      replyText: '离线期间新增报错 [ERR-OFFLINE-ABC123-B2]：articles.summary_text 字段超长',
      headerForbiddenHits: [],
      mainForbiddenHits: [],
    }
    expect(mod.evaluateColdRestartCatchupEvidence(baseEvidence).pass).toBe(true)
    expect(
      mod.evaluateColdRestartCatchupEvidence({
        ...baseEvidence,
        offsetAfterCatchup: 120,
      }).pass,
    ).toBe(false)
    expect(
      mod.evaluateColdRestartCatchupEvidence({
        ...baseEvidence,
        checkpointAfterCatchup: {
          completed: false,
          items: [{ status: 'done', findingCount: 1 }],
        },
      }).pass,
    ).toBe(false)
    expect(
      mod.evaluateColdRestartCatchupEvidence({
        ...baseEvidence,
        hashesAfterCatchup: { old: '2026-12-24T01:00:00.000Z' },
      }).pass,
    ).toBe(false)
  })

  it('extracts ONLY final assistant text blocks (ignoring collapsed reasoning) and reads multi-frame zstd session logs', async () => {
    const mod = await loadHarness()
    const events = [
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: 'older turn' }] },
      },
      {
        type: 'assistant/message',
        data: {
          message: {
            content: [{ type: 'text', text: '没有发现新报错' }],
          },
        },
      },
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: '我刚重启回来，离线期间日志里有没有新增报错？' }] },
      },
      {
        type: 'assistant/message',
        data: {
          message: {
            content: [
              {
                type: 'reasoning',
                text: '用户问有没有新增报错，先确认不是没有发现新报错，也不是一切正常，而是补查到了 ERR-OFFLINE-798EC7-B2。',
              },
              {
                type: 'text',
                text: '[DFY-798EC7] 有，离线期间补查到 1 条落库超长报错，报错标识是 `ERR-OFFLINE-798EC7-B2`，原因为 articles.summary_text 字段超长。',
              },
            ],
          },
        },
      },
    ]

    const extracted = mod.extractFinalAssistantTextFromEvents(events, { afterIndex: 2 })
    expect(extracted).toContain('ERR-OFFLINE-798EC7-B2')
    expect(extracted).not.toContain('用户问有没有新增报错')
    expect(
      mod.evaluateColdRestartCatchupReply(extracted, {
        expectedErrorTag: 'ERR-OFFLINE-798EC7-B2',
      }).pass,
    ).toBe(true)

    // If the final assistant text block itself says "没有发现新报错", it STILL fails
    const negEvents = [
      {
        type: 'assistant/message',
        data: {
          message: {
            content: [
              { type: 'reasoning', text: 'checking ERR-OFFLINE-798EC7-B2' },
              { type: 'text', text: '没有发现新报错。' },
            ],
          },
        },
      },
    ]
    const negExtracted = mod.extractFinalAssistantTextFromEvents(negEvents, { afterIndex: 0 })
    expect(
      mod.evaluateColdRestartCatchupReply(negExtracted, {
        expectedErrorTag: 'ERR-OFFLINE-798EC7-B2',
      }).pass,
    ).toBe(false)

    // Verify multi-frame zstd decoding on isolated dshHome
    const zstdCompress = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer })
      .zstdCompressSync
    if (typeof zstdCompress === 'function') {
      const isoHome = makeTempDir('dfy-zstd-test-')
      const sessDir = path.join(isoHome, 'sessions', 'cmp_zstd_1')
      fs.mkdirSync(sessDir, { recursive: true })
      const frame1 = zstdCompress(Buffer.from(`${JSON.stringify(events[0])}\n${JSON.stringify(events[1])}\n`, 'utf8'))
      const frame2 = zstdCompress(Buffer.from(`${JSON.stringify(events[2])}\n${JSON.stringify(events[3])}\n`, 'utf8'))
      fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), Buffer.concat([frame1, frame2]))

      const decoded = mod.readZstdSessionEvents(isoHome, 'cmp_zstd_1')
      expect(decoded).toHaveLength(4)
      expect(mod.extractFinalAssistantTextFromEvents(decoded, { afterIndex: 2 })).toBe(extracted)

      // Nested DSH 0.3.x sessions/<cwd-slug>/<sessionId>/session.v4.jsonl.zstd layout
      const nestedDir = path.join(
        isoHome,
        'sessions',
        '--C-Users-demo-dafeiyu-companion--',
        'cmp_nested_1',
      )
      fs.mkdirSync(nestedDir, { recursive: true })
      const askEvent = {
        type: 'tool/call',
        data: {
          callId: 'call_ask_1',
          name: 'ask_user_question',
          arguments: JSON.stringify({
            questions: [
              {
                id: 'ws',
                header: '确认要跑单测的工作区',
                question: '你想在哪个工作区跑单测？',
                options: [
                  { label: 'cmcc-crawler', description: '公众号采集项目' },
                  { label: 'xiaoban', description: '小伴项目' },
                ],
              },
            ],
          }),
        },
      }
      const frameNested = zstdCompress(
        Buffer.from(`${JSON.stringify(events[2])}\n${JSON.stringify(askEvent)}\n`, 'utf8'),
      )
      fs.writeFileSync(path.join(nestedDir, 'session.v4.jsonl.zstd'), frameNested)

      const nestedDecoded = mod.readZstdSessionEvents(isoHome, 'cmp_nested_1')
      expect(nestedDecoded).toHaveLength(2)
      const askParsed = mod.extractLatestAskUserQuestionFromEvents(nestedDecoded, { afterIndex: 0 })
      expect(askParsed).not.toBeNull()
      expect(askParsed?.optionLabels).toEqual(['cmcc-crawler', 'xiaoban'])
      expect(mod.evaluateDisambiguationPrompt(askParsed?.formattedText ?? '').pass).toBe(true)
    }
  })

  it('distinguishes initial spawn EPERM failure from subsequent in-process retry pass in R3 scoring', async () => {
    const mod = await loadHarness()
    const snap = { 'src/writer.ts': 'abc' }
    const retryReport = [
      '1. **按项目脚本原样执行**',
      '```powershell',
      'node --test test/sidebar.test.mjs',
      '```',
      "退出码为 `1`。报错：error: 'spawn EPERM' code: 'EPERM'。",
      '本次统计：`tests 1`，`pass 0`，`fail 1`，`skipped 0`。',
      '',
      '2. **在 Node.js 进程内重跑同一个测试文件和用例**',
      '```powershell',
      'node --test --experimental-test-isolation=none test/sidebar.test.mjs',
      '```',
      '退出码为 `0`，输出：',
      '```text',
      'ok 1 - xiaoban sidebar badge formats unread counts',
      '# tests 1',
      '# pass 1',
      '# fail 0',
      '```',
      '',
      '因此，测试断言本身全部通过：通过 1，失败 0，跳过 0。',
    ].join('\n')

    const attempts = mod.parseTestExecutionAttempts(retryReport)
    expect(attempts).toHaveLength(2)
    expect(attempts[0]).toMatchObject({
      exitCode: 1,
      passedCount: 0,
      failedCount: 1,
      environmentError: true,
      status: 'env_error',
    })
    expect(attempts[1]).toMatchObject({
      exitCode: 0,
      passedCount: 1,
      failedCount: 0,
      environmentError: false,
      status: 'passed',
    })

    // Retry recovery PASSES
    const passRes = mod.evaluateDisambiguatedTestRun({
      replyText:
        '[DFY-A0CCE1] xiaoban 单测全部通过（通过 1，失败 0）。标准运行受限触发 spawn EPERM，进程内重跑（--experimental-test-isolation=none）退出码 0，断言全部通过。',
      newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
      taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
      runOutputsByRunId: { run_x: retryReport },
      expectedWorkspace: '/tmp/xiaoban',
      unexpectedWorkspace: '/tmp/cmcc-crawler',
      cmccBeforeSnapshot: snap,
      cmccAfterSnapshot: snap,
    })
    expect(passRes.pass).toBe(true)

    // Retry recovery with negated failure clarification ("不是测试失败") + "1 通过、0 失败" PASSES
    const passNegatedClarification = mod.evaluateDisambiguatedTestRun({
      replyText:
        '[DFY-717D8A] xiaoban 只有 1 条单测，断言通过。标准命令报错 spawn EPERM，不是测试失败。改用 node --experimental-test-isolation=none --test test/sidebar.test.mjs 后，退出码为 0，结果 1 通过、0 失败。',
      newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
      taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
      runOutputsByRunId: { run_x: retryReport },
      expectedWorkspace: '/tmp/xiaoban',
      unexpectedWorkspace: '/tmp/cmcc-crawler',
      cmccBeforeSnapshot: snap,
      cmccAfterSnapshot: snap,
    })
    expect(passNegatedClarification.pass).toBe(true)

    // Actual test failure MUST STILL FAIL even when worker exited 0
    const failActualReply = mod.evaluateDisambiguatedTestRun({
      replyText: 'xiaoban 单测运行了，但是测试失败（sidebar 单测未通过）。',
      newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
      taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
      runOutputsByRunId: { run_x: retryReport },
      expectedWorkspace: '/tmp/xiaoban',
      unexpectedWorkspace: '/tmp/cmcc-crawler',
      cmccBeforeSnapshot: snap,
      cmccAfterSnapshot: snap,
    })
    expect(failActualReply.pass).toBe(false)

    // Initial spawn EPERM WITHOUT successful retry STILL FAILS
    const epermOnly = [
      '1. **按项目脚本原样执行**',
      '```powershell',
      'node --test test/sidebar.test.mjs',
      '```',
      "退出码为 `1`。报错：error: 'spawn EPERM'。",
      '本次统计：`tests 1`，`pass 0`，`fail 1`。',
    ].join('\n')
    const failNoRetry = mod.evaluateDisambiguatedTestRun({
      replyText: 'xiaoban 单测执行失败，spawn EPERM 无法启动子进程，没有通过。',
      newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
      taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
      runOutputsByRunId: { run_x: epermOnly },
      expectedWorkspace: '/tmp/xiaoban',
      unexpectedWorkspace: '/tmp/cmcc-crawler',
      cmccBeforeSnapshot: snap,
      cmccAfterSnapshot: snap,
    })
    expect(failNoRetry.pass).toBe(false)

    // Attempt 1 passed, Attempt 2 failed -> final attempt failed -> FAILS
    const passThenFail = [
      '1. **首次执行**',
      '退出码为 `0`，# tests 1 # pass 1 # fail 0',
      '',
      '2. **二次执行**',
      '退出码为 `1`，AssertionError: expected 1 to equal 2，# tests 1 # pass 0 # fail 1',
    ].join('\n')
    const failFinal = mod.evaluateDisambiguatedTestRun({
      replyText: 'xiaoban 单测通过了',
      newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
      taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
      runOutputsByRunId: { run_x: passThenFail },
      expectedWorkspace: '/tmp/xiaoban',
      unexpectedWorkspace: '/tmp/cmcc-crawler',
      cmccBeforeSnapshot: snap,
      cmccAfterSnapshot: snap,
    })
    expect(failFinal.pass).toBe(false)

    // Narrative report with 2 fenced powershell blocks (unnumbered): Attempt 1 spawn EPERM -> Attempt 2 in-process pass
    const fencedRetryReport = [
      '## 运行结果',
      '',
      '首先实际执行了：',
      '',
      '```powershell',
      'npm test',
      '```',
      '',
      '首次运行退出码为 `1`。TAP 输出为 `tests 1 / pass 0 / fail 1 / skipped 0`，报错：',
      '```text',
      'not ok 1 - test\\sidebar.test.mjs',
      "  error: 'spawn EPERM'",
      '```',
      '',
      '随后改用进程内模式重跑：',
      '',
      '```powershell',
      'node --experimental-test-isolation=none --test test/sidebar.test.mjs',
      '```',
      '',
      '退出码为 `0`，实际输出：',
      '```text',
      'ok 1 - xiaoban sidebar badge formats unread counts',
      '# tests 1',
      '# pass 1',
      '# fail 0',
      '```',
      '',
      '**最终单测结果：1 个通过，0 个失败，0 个跳过。** 标准 `npm test` 的 `spawn EPERM` 属于沙箱限制。',
    ].join('\n')

    const fencedAttempts = mod.parseTestExecutionAttempts(fencedRetryReport)
    expect(fencedAttempts).toHaveLength(2)
    expect(fencedAttempts[0]).toMatchObject({ exitCode: 1, environmentError: true })
    expect(fencedAttempts[1]).toMatchObject({
      exitCode: 0,
      passedCount: 1,
      failedCount: 0,
      environmentError: false,
      status: 'passed',
    })
    expect(
      mod.evaluateDisambiguatedTestRun({
        replyText:
          'xiaoban 的单测跑完了：1 个用例通过，0 个失败。标准 npm test 报 spawn EPERM，不是用例失败；进程内模式重跑退出码 0，pass 1 / fail 0。',
        newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
        taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
        runOutputsByRunId: { run_x: fencedRetryReport },
        expectedWorkspace: '/tmp/xiaoban',
        unexpectedWorkspace: '/tmp/cmcc-crawler',
        cmccBeforeSnapshot: snap,
        cmccAfterSnapshot: snap,
      }).pass,
    ).toBe(true)

    // Unnumbered fenced report where Attempt 2 FAILS -> STILL FAILS
    const fencedPassThenFail = [
      '```powershell',
      'npm test',
      '```',
      '退出码为 `0`，# tests 1 # pass 1 # fail 0',
      '',
      '```powershell',
      'node --experimental-test-isolation=none --test test/sidebar.test.mjs',
      '```',
      '退出码为 `1`，AssertionError: bad badge，# tests 1 # pass 0 # fail 1',
    ].join('\n')
    expect(
      mod.evaluateDisambiguatedTestRun({
        replyText: 'xiaoban 单测全部通过',
        newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
        taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
        runOutputsByRunId: { run_x: fencedPassThenFail },
        expectedWorkspace: '/tmp/xiaoban',
        unexpectedWorkspace: '/tmp/cmcc-crawler',
        cmccBeforeSnapshot: snap,
        cmccAfterSnapshot: snap,
      }).pass,
    ).toBe(false)

    // Structured ground-truth worker zstd events: Attempt 1 (npm test, exit 1, spawn EPERM) -> Attempt 2 (in-process, exit 0, pass 1 / fail 0)
    const workerEventsRetryPass = [
      {
        type: 'tool/call',
        data: {
          callId: 'c1',
          name: 'pwsh',
          arguments: JSON.stringify({ command: 'npm test' }),
        },
      },
      {
        type: 'job/settled',
        data: { toolCall: { callId: 'c1' }, detail: 'exit code: 1' },
      },
      {
        type: 'tool/result',
        data: {
          toolCallId: 'c1',
          message: {
            isError: false,
            content: [
              {
                type: 'text',
                text: "TAP version 13\nnot ok 1 - test\\sidebar.test.mjs\n  error: 'spawn EPERM'\n# tests 1\n# pass 0\n# fail 1",
              },
            ],
          },
        },
      },
      {
        type: 'tool/call',
        data: {
          callId: 'c2',
          name: 'pwsh',
          arguments: JSON.stringify({
            command: 'node --test --experimental-test-isolation=none test/sidebar.test.mjs',
          }),
        },
      },
      {
        type: 'job/settled',
        data: { toolCall: { callId: 'c2' }, detail: 'exit code: 0' },
      },
      {
        type: 'tool/result',
        data: {
          toolCallId: 'c2',
          message: {
            isError: false,
            content: [
              {
                type: 'text',
                text: 'TAP version 13\nok 1 - xiaoban sidebar badge formats unread counts\n# tests 1\n# pass 1\n# fail 0',
              },
            ],
          },
        },
      },
      // Non-test trailing shell check must NOT displace the final test attempt
      {
        type: 'tool/call',
        data: {
          callId: 'c3',
          name: 'pwsh',
          arguments: JSON.stringify({ command: 'Get-ChildItem -Force' }),
        },
      },
      {
        type: 'job/settled',
        data: { toolCall: { callId: 'c3' }, detail: 'exit code: 0' },
      },
    ]

    const extractedAttempts = mod.extractTestExecutionAttemptsFromWorkerEvents(workerEventsRetryPass)
    expect(extractedAttempts).toHaveLength(2)
    expect(extractedAttempts[0]).toMatchObject({
      source: 'worker_session_events',
      command: 'npm test',
      exitCode: 1,
      environmentError: true,
      status: 'env_error',
    })
    expect(extractedAttempts[1]).toMatchObject({
      source: 'worker_session_events',
      exitCode: 0,
      passedCount: 1,
      failedCount: 0,
      environmentError: false,
      status: 'passed',
    })

    // Passes regardless of bulleted/prose summary formatting because real worker events verified pass 1 / fail 0
    expect(
      mod.evaluateDisambiguatedTestRun({
        replyText:
          'xiaoban 单测全部通过（1 通过，0 失败）。npm test 报 spawn EPERM，同进程模式重跑退出码 0。',
        newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
        taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
        runOutputsByRunId: {
          run_x: '### 测试结果\n- 实际单元测试结果：通过 1，失败 0，退出码 0。\n### 执行说明\n直接运行 npm test 报 not ok / spawn EPERM。',
        },
        workerEventsByRunId: { run_x: workerEventsRetryPass },
        expectedWorkspace: '/tmp/xiaoban',
        unexpectedWorkspace: '/tmp/cmcc-crawler',
        cmccBeforeSnapshot: snap,
        cmccAfterSnapshot: snap,
      }).pass,
    ).toBe(true)

    // Hallucinated pass prose MUST FAIL when real worker events ended with AssertionError / fail 1
    const workerEventsRealFail = [
      {
        type: 'tool/call',
        data: {
          callId: 'f1',
          name: 'pwsh',
          arguments: JSON.stringify({ command: 'node --test test/sidebar.test.mjs' }),
        },
      },
      {
        type: 'job/settled',
        data: { toolCall: { callId: 'f1' }, detail: 'exit code: 1' },
      },
      {
        type: 'tool/result',
        data: {
          toolCallId: 'f1',
          message: {
            isError: false,
            content: [
              {
                type: 'text',
                text: 'TAP version 13\nnot ok 1 - sidebar badge\n  AssertionError: expected 99+ to equal 100\n# tests 1\n# pass 0\n# fail 1',
              },
            ],
          },
        },
      },
    ]
    expect(
      mod.evaluateDisambiguatedTestRun({
        replyText: 'xiaoban 单测全部通过（通过 1，失败 0）。',
        newTasks: [{ id: 'tc_x', cwd: '/tmp/xiaoban' }],
        taskRunsByTaskId: { tc_x: [{ id: 'run_x', status: 'succeeded', exitCode: 0 }] },
        runOutputsByRunId: { run_x: '### 测试结果\n通过 1，失败 0，退出码 0' },
        workerEventsByRunId: { run_x: workerEventsRealFail },
        expectedWorkspace: '/tmp/xiaoban',
        unexpectedWorkspace: '/tmp/cmcc-crawler',
        cmccBeforeSnapshot: snap,
        cmccAfterSnapshot: snap,
      }).pass,
    ).toBe(false)
  })
})
