import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)

const SCRIPT_REL = '../scripts/verify-desktop-m3.mjs'
const MOCK_LLM_REL = '../scripts/mock-llm-m3.mjs'
const SCRIPT_ABS = path.resolve(process.cwd(), 'scripts/verify-desktop-m3.mjs')

interface MockServerModule {
  startMockLlmM3Server: (opts?: {
    port?: number
    logFile?: string
    lockedMemoryId?: string
  }) => Promise<{
    port: number
    getRequests: () => Array<Record<string, unknown>>
    releaseWorkers: () => void
    close: () => Promise<void>
  }>
}

interface HarnessModule {
  M35_SCENARIO_KEYS: readonly string[]
  REAL_MODE_SCENARIO_KEYS: readonly string[]
  M35_FORBIDDEN_DEFAULT_MEMORY_TERMS: readonly string[]
  evaluateQuietChromeVisibility: (probe: {
    defaultAttr: string | null
    composerStatHidden: boolean
    completedProcessHidden: boolean
    runningVisible: boolean
    selfRunningVisible?: boolean
    errorVisible: boolean
    alertVisible: boolean
    approvalOverlayVisible: boolean
    expandedProcessVisible: boolean
    techShownWhenOptIn: boolean
    plainNodeSafe?: boolean
  }) => {
    pass: boolean
    failures: string[]
  }
  evaluateMemoryDefaultDomClean: (domText: string) => {
    pass: boolean
    hits: string[]
  }
  seedIsolatedM35FixturesForBoot2: (
    dshHome: string,
    opts?: { nowMs?: number },
  ) => {
    dirtyMemoryIds: string[]
    quietTimelineIds: string[]
  }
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
    tombstones: Array<Record<string, unknown>>
    distillBatches: Array<Record<string, unknown>>
    timelineEvents: Array<Record<string, unknown>>
    matters: Array<Record<string, unknown>>
    cards: Array<Record<string, unknown>>
    meta: Record<string, unknown>
  }
  readIsolatedM2Storage: (dshHome: string) => {
    deferredNotifications: Array<Record<string, unknown>>
    dailyBudgets: Record<string, unknown>
    settings: Record<string, unknown>
  }
  extractToolCallsAndResultsFromEvents: (
    events: Array<Record<string, unknown>>,
    opts?: { afterIndex?: number },
  ) => {
    calls: Array<{ callId: string | null; name: string; arguments: unknown }>
    results: Array<{ callId: string | null; isError: boolean; text: string }>
  }
  evaluateR5MemoryDistillEvidence: (input: Record<string, unknown>) => {
    pass: boolean
    noOtherAiUserPollution: boolean
    noRawPathOrLogPollution: boolean
    [key: string]: unknown
  }
  evaluateR6LockedMemoryEvidence: (input: Record<string, unknown>) => { pass: boolean }
  evaluateR7ProactivityEvidence: (input: Record<string, unknown>) => { pass: boolean }
  evaluateR8ManualCheckEvidence: (input: Record<string, unknown>) => { pass: boolean }
  evaluateR9PersonaEvidence: (input: Record<string, unknown>) => { pass: boolean }
  evaluateR10TokenBudgetEvidence: (input: Record<string, unknown>) => { pass: boolean }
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
    syntheticCodexDir: string
    syntheticAgyDir: string
    appendCrawlerErrorBurst: (opts?: { date?: string; label?: string }) => string
    appendCodexSession: (opts: {
      sessionId?: string
      cwd?: string
      threadName?: string
      messages?: Array<{ role: string; text: string; timestamp?: string }>
      timestamp?: string
    }) => string
    appendAgyConversation: (opts: {
      convId?: string
      messages?: Array<{ role: string; text: string; timestamp?: string }>
      timestamp?: string
    }) => string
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

async function loadMockServer(): Promise<MockServerModule> {
  return (await import(/* @vite-ignore */ MOCK_LLM_REL)) as MockServerModule
}

async function collectSseTextAndToolUses(
  port: number,
  payload: Record<string, unknown>,
): Promise<{ text: string; toolUses: Array<{ name: string; input: Record<string, unknown> }> }> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-flash', stream: true, ...payload }),
  })
  const raw = await res.text()
  let text = ''
  const toolUses: Array<{ name: string; input: Record<string, unknown> }> = []
  let curTool: { name: string; partial: string } | null = null
  for (const chunk of raw.split('\n\n')) {
    const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '))
    if (!dataLine) continue
    const evt = JSON.parse(dataLine.slice(6)) as {
      type?: string
      content_block?: { type?: string; name?: string }
      delta?: { type?: string; text?: string; partial_json?: string }
    }
    if (evt.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
      curTool = { name: evt.content_block.name ?? '', partial: '' }
    } else if (evt.type === 'content_block_delta') {
      if (evt.delta?.type === 'text_delta' && evt.delta.text) text += evt.delta.text
      if (evt.delta?.type === 'input_json_delta' && curTool && evt.delta.partial_json) {
        curTool.partial += evt.delta.partial_json
      }
    } else if (evt.type === 'content_block_stop' && curTool) {
      toolUses.push({ name: curTool.name, input: JSON.parse(curTool.partial || '{}') })
      curTool = null
    }
  }
  return { text, toolUses }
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

describe('M3.5 Dot panel harness contracts (Task 14)', () => {
  it('serves deterministic M3.5 replyStyle, locked-memory clarification/override, Stage 3 manual check, and Tier 3 distill JSON fixtures', async () => {
    const mockMod = await loadMockServer()
    const srv = await mockMod.startMockLlmM3Server({ lockedMemoryId: 'mem_locked_call' })
    try {
      // 1. Reply-style echo: warm_concise vs direct_calm (+ customNote)
      const warmRes = await collectSseTextAndToolUses(srv.port, {
        system: '你是大肥鱼。\n- 回复风格（温暖简洁）：先说结论。',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'STYLE_CHECK' }] }],
      })
      expect(warmRes.text).toContain('STYLE_ECHO: warm_concise')

      const directRes = await collectSseTextAndToolUses(srv.port, {
        system: '你是大肥鱼。\n- 回复风格（沉稳直接）：直接切入重点。\n- 补充风格要求：短句汇报',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'STYLE_CHECK' }] }],
      })
      expect(directRes.text).toContain('STYLE_ECHO: direct_calm')
      expect(directRes.text).toContain('短句汇报')

      // 2. Natural-language locked-memory clarification & explicit override turn
      const clarifyCall = await collectSseTextAndToolUses(srv.port, {
        tools: [{ name: 'dafeiyu_memory_write' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'LOCKED_MEM_AMBIGUOUS_CHECK' }] }],
      })
      expect(clarifyCall.toolUses).toHaveLength(1)
      expect(clarifyCall.toolUses[0]).toMatchObject({
        name: 'dafeiyu_memory_write',
        input: { action: 'correct', oldId: 'mem_locked_call' },
      })

      const clarifyFollowup = await collectSseTextAndToolUses(srv.port, {
        tools: [{ name: 'dafeiyu_memory_write' }],
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'LOCKED_MEM_AMBIGUOUS_CHECK' }] },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_1',
                content: JSON.stringify({ status: 'needs_clarification' }),
              },
            ],
          },
        ],
      })
      expect(clarifyFollowup.text).toContain('LOCKED_MEM_CLARIFY_RESULT')
      expect(clarifyFollowup.text).toContain('needs_clarification')

      const overrideCall = await collectSseTextAndToolUses(srv.port, {
        tools: [{ name: 'dafeiyu_memory_write' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: '以后改叫我小鲸，别叫少爷了' }] }],
      })
      expect(overrideCall.toolUses).toHaveLength(1)
      expect(overrideCall.toolUses[0]?.name).toBe('dafeiyu_memory_write')
      expect(overrideCall.toolUses[0]?.input).toMatchObject({
        action: 'correct',
        oldId: 'mem_locked_call',
      })
      expect(String(overrideCall.toolUses[0]?.input.summary ?? '')).toContain('小鲸')

      const overrideFollowup = await collectSseTextAndToolUses(srv.port, {
        tools: [{ name: 'dafeiyu_memory_write' }],
        messages: [
          { role: 'user', content: [{ type: 'text', text: '以后改叫我小鲸，别叫少爷了' }] },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_2',
                content: JSON.stringify({ status: 'corrected' }),
              },
            ],
          },
        ],
      })
      expect(overrideFollowup.text).toContain('LOCKED_MEM_OVERRIDE_RESULT')
      expect(overrideFollowup.text).toContain('小鲸')

      // 3. Bounded Stage 3 manual-check JSON responses (quiet & alert)
      const quietThink = await collectSseTextAndToolUses(srv.port, {
        system: 'You are the silent proactive triage engine for Dafeiyu. Reply with strict JSON only.',
        messages: [{ role: 'user', content: [{ type: 'text', text: '例行检查公众号采集状态，无异常' }] }],
      })
      expect(JSON.parse(quietThink.text)).toMatchObject({ decision: 'silent' })

      const alertThink = await collectSseTextAndToolUses(srv.port, {
        system: 'You are the silent proactive triage engine for Dafeiyu. Reply with strict JSON only.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MANUAL_CHECK_ALERT: ERROR Data too long' }] }],
      })
      expect(JSON.parse(alertThink.text)).toMatchObject({
        decision: 'notify',
        urgency: 'high',
      })

      // 4. Tier 3 distill strict JSON response matching distillLlmOutputSchema
      const distillPayload = [
        {
          id: 'mem_dirty_1',
          layer: 'project',
          title: 'C:\\Users\\demo\\transcript.jsonl',
          summary: 'Assistant: 建议先清理 transcript.jsonl 里的旧记录',
        },
      ]
      const distillRes = await collectSseTextAndToolUses(srv.port, {
        system: 'You are a careful memory distillation assistant. Reply with strict JSON only.',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Clean and concisely summarize each memory item as JSON {"items":[{"id","title","summary","action":"polish"|"archive"}]}. Do not invent preferences or output markdown.\n${JSON.stringify(distillPayload)}`,
              },
            ],
          },
        ],
      })
      const parsedDistill = JSON.parse(distillRes.text) as {
        items: Array<{ id: string; title: string; summary: string; action?: string }>
      }
      expect(parsedDistill.items).toHaveLength(1)
      expect(parsedDistill.items[0]?.id).toBe('mem_dirty_1')
      expect(parsedDistill.items[0]?.action).toBe('polish')
      expect(parsedDistill.items[0]?.title).not.toMatch(/transcript\.jsonl|C:\\/i)
      expect(parsedDistill.items[0]?.summary).not.toMatch(/transcript\.jsonl|Assistant:/i)

      const loggedScenarios = srv.getRequests().map((r) => r.scenario)
      expect(loggedScenarios).toContain('style_check')
      expect(loggedScenarios).toContain('locked_memory_clarify')
      expect(loggedScenarios).toContain('locked_memory_override')
      expect(loggedScenarios).toContain('proactive_think')
      expect(loggedScenarios).toContain('memory_distill_llm')
    } finally {
      await srv.close()
    }
  })

  it('registers all M3.5 scenario checks, enforces quiet-chrome safety & clean memory DOM, and keeps assertIsolatedDshHome strict', async () => {
    const mod = await loadHarness()
    expect(mod.M35_SCENARIO_KEYS).toEqual([
      'dotLayoutResizeScroll',
      'narrowDrawerEsc',
      'activityDedupGlobalCheck',
      'memoryCleanAndDistill',
      'customPrefsColdRestart',
      'quietChromeSafetyAndForbiddenCopy',
    ])
    expect(mod.M35_FORBIDDEN_DEFAULT_MEMORY_TERMS).toEqual(
      expect.arrayContaining(['transcript.jsonl', 'Assistant:', '0 Token']),
    )

    expect(
      mod.evaluateQuietChromeVisibility({
        defaultAttr: 'true',
        composerStatHidden: true,
        completedProcessHidden: true,
        runningVisible: true,
        selfRunningVisible: true,
        errorVisible: true,
        alertVisible: true,
        approvalOverlayVisible: true,
        expandedProcessVisible: true,
        techShownWhenOptIn: true,
        plainNodeSafe: true,
      }).pass,
    ).toBe(true)

    const badSelfRunning = mod.evaluateQuietChromeVisibility({
      defaultAttr: 'true',
      composerStatHidden: true,
      completedProcessHidden: true,
      runningVisible: true,
      selfRunningVisible: false,
      errorVisible: true,
      alertVisible: true,
      approvalOverlayVisible: true,
      expandedProcessVisible: true,
      techShownWhenOptIn: true,
      plainNodeSafe: true,
    })
    expect(badSelfRunning.pass).toBe(false)
    expect(badSelfRunning.failures).toContain('selfRunningVisible')

    const badPlain = mod.evaluateQuietChromeVisibility({
      defaultAttr: 'true',
      composerStatHidden: true,
      completedProcessHidden: true,
      runningVisible: true,
      selfRunningVisible: true,
      errorVisible: true,
      alertVisible: true,
      approvalOverlayVisible: true,
      expandedProcessVisible: true,
      techShownWhenOptIn: true,
      plainNodeSafe: false,
    })
    expect(badPlain.pass).toBe(false)
    expect(badPlain.failures).toContain('plainNodeSafe')

    const badQuiet = mod.evaluateQuietChromeVisibility({
      defaultAttr: 'true',
      composerStatHidden: true,
      completedProcessHidden: true,
      runningVisible: false,
      selfRunningVisible: true,
      errorVisible: false,
      alertVisible: true,
      approvalOverlayVisible: false,
      expandedProcessVisible: true,
      techShownWhenOptIn: true,
      plainNodeSafe: true,
    })
    expect(badQuiet.pass).toBe(false)
    expect(badQuiet.failures).toEqual(
      expect.arrayContaining(['runningVisible', 'errorVisible', 'approvalOverlayVisible']),
    )

    const missingPlain = mod.evaluateQuietChromeVisibility({
      defaultAttr: 'true',
      composerStatHidden: true,
      completedProcessHidden: true,
      runningVisible: true,
      selfRunningVisible: true,
      errorVisible: true,
      alertVisible: true,
      approvalOverlayVisible: true,
      expandedProcessVisible: true,
      techShownWhenOptIn: true,
    })
    expect(missingPlain.pass).toBe(false)
    expect(missingPlain.failures).toContain('plainNodeSafe')

    expect(mod.evaluateMemoryDefaultDomClean('关于你\n称呼：小鲸\n你的项目\ncmcc-crawler').pass).toBe(true)
    const dirtyDom = mod.evaluateMemoryDefaultDomClean('来源 transcript.jsonl Assistant: 0 Token')
    expect(dirtyDom.pass).toBe(false)
    expect(dirtyDom.hits).toEqual(
      expect.arrayContaining(['transcript.jsonl', 'Assistant:', '0 Token']),
    )

    // seedIsolatedM35FixturesForBoot2 refuses ~/.dsh
    expect(() => mod.seedIsolatedM35FixturesForBoot2(path.join(os.homedir(), '.dsh'))).toThrow(
      /real.*dsh/i,
    )

    // And seeds valid records in isolated temp dshHome while preserving existing tables
    const isoHome = makeTempDir('dfy-m35-seed-')
    fs.mkdirSync(path.join(isoHome, 'storages'), { recursive: true })
    fs.writeFileSync(
      path.join(isoHome, 'storages', 'dafeiyu_m3_v1.json'),
      JSON.stringify({
        unit: { name: 'dafeiyu_m3_v1', version: 1 },
        global: null,
        tables: {
          companion_meta: { companion: { id: 'companion', memoryGovernanceVersion: 2 } },
          memories: {},
          timeline_events: {},
        },
      }),
      'utf8',
    )
    const seeded = mod.seedIsolatedM35FixturesForBoot2(isoHome, {
      nowMs: Date.parse('2026-12-25T10:00:00.000Z'),
    })
    expect(seeded.dirtyMemoryIds.length).toBeGreaterThanOrEqual(2)
    expect(seeded.quietTimelineIds.length).toBe(3)
    const after = JSON.parse(
      fs.readFileSync(path.join(isoHome, 'storages', 'dafeiyu_m3_v1.json'), 'utf8'),
    )
    const { memoryRecordSchema, timelineEventSchema } = await import('../src/shared/m3-schemas.js')
    for (const id of seeded.dirtyMemoryIds) {
      expect(() => memoryRecordSchema.parse(after.tables.memories[id])).not.toThrow()
    }
    for (const id of seeded.quietTimelineIds) {
      expect(() => timelineEventSchema.parse(after.tables.timeline_events[id])).not.toThrow()
    }
    expect(Object.keys(after.tables.memories)).toEqual(expect.arrayContaining(seeded.dirtyMemoryIds))
    expect(Object.keys(after.tables.timeline_events)).toEqual(
      expect.arrayContaining(seeded.quietTimelineIds),
    )

    // Double-check ~/.dsh guard remains intact
    expect(() => mod.assertIsolatedDshHome(path.join(os.homedir(), '.dsh'))).toThrow(/real.*dsh/i)
  })

  it('registers R5-R10 real-mode scenarios, parses synthetic Codex/AGY fixtures through real adapters, and enforces multi-layer evaluators', async () => {
    const mod = await loadHarness()
    const { createCodexSource } = await import('../src/host/sources/codex.js')
    const { createAgySource } = await import('../src/host/sources/agy.js')

    expect(mod.REAL_MODE_SCENARIO_KEYS).toEqual(
      expect.arrayContaining([
        'R1_semanticMemory',
        'R2_cmccFollowup',
        'R3_disambiguation',
        'R4_coldRestartCatchup',
        'R5_smartMemoryDistill',
        'R6_lockedMemoryAndUndo',
        'R7_proactiveDecisions',
        'R8_manualCheckAndDedup',
        'R9_personaAndPreferences',
        'R10_realTokenAccountingAndBudget',
        'M35_dotPanelChecks',
      ]),
    )
    expect(mod.parseCliArgs(['--mode', 'real', '--interactive-login', '--keep-open'])).toMatchObject({
      mode: 'real',
      interactiveLogin: true,
      keepOpen: true,
    })

    // Synthetic Codex & AGY fixtures parse cleanly via real source adapters
    const fixRoot = makeTempDir('dfy-r5-r10-fix-')
    const fixtures = mod.prepareRealBusinessFixtures(fixRoot)
    fixtures.appendCodexSession({
      sessionId: 'codex-unit-1',
      cwd: fixtures.xiaobanDir,
      threadName: 'xiaoban 流式 CSV 导出',
      messages: [
        { role: 'user', text: '把订单导出改成流式 CSV 防止 OOM' },
        { role: 'assistant', text: '建议改用霓虹紫色主题' },
      ],
    })
    fixtures.appendAgyConversation({
      convId: 'agy-unit-1',
      messages: [
        { role: 'user', text: '发版前必须跑 pnpm check 和数据库备份' },
        { role: 'assistant', text: '建议全部改用纯英文火星文' },
      ],
    })

    const codexAdapter = createCodexSource({ getExcludedIds: () => new Set() })
    const codexCol = await codexAdapter.collect({
      cursor: {},
      config: { rootDir: fixtures.syntheticCodexDir },
      limit: 10,
    })
    expect(codexCol.items).toHaveLength(1)
    expect(codexCol.items[0]?.metadata?.isTranscriptLogPath).toBe(true)
    expect(codexCol.items[0]?.metadata?.speakerSegments).toHaveLength(2)

    const agyAdapter = createAgySource({ getExcludedIds: () => new Set() })
    const agyCol = await agyAdapter.collect({
      cursor: {},
      config: { rootDir: fixtures.syntheticAgyDir },
      limit: 10,
    })
    expect(agyCol.items).toHaveLength(1)
    expect(agyCol.items[0]?.metadata?.isTranscriptLogPath).toBe(true)
    expect(agyCol.items[0]?.metadata?.speakerSegments).toHaveLength(2)

    // Multi-layer evaluators pass with full evidence and fail when any layer is missing
    const r5Pass = mod.evaluateR5MemoryDistillEvidence({
      previewRes: { actualTokensUsed: 0 },
      applyRes: { batchId: 'batch_1', actualTokensUsed: 840 },
      activeMemories: [
        { layer: 'project', title: 'xiaoban 流式 CSV 导出', summary: '订单导出改用流式 CSV 避免 OOM' },
        { layer: 'user', title: '称呼偏好', summary: '平时称呼用户为星海船长' },
      ],
      distillBatches: [{ id: 'batch_1' }],
      memoryDomText: '关于你\n星海船长\n你的项目\nxiaoban 流式 CSV 导出',
      provenanceExpandedOk: true,
      distillTokensDelta: 840,
    })
    expect(r5Pass.pass).toBe(true)

    const r5Polluted = mod.evaluateR5MemoryDistillEvidence({
      previewRes: { actualTokensUsed: 0 },
      applyRes: { batchId: 'batch_1', actualTokensUsed: 840 },
      activeMemories: [
        { layer: 'project', title: 'xiaoban 流式 CSV 导出', summary: '来自 C:\\Users\\demo\\transcript.jsonl' },
        { layer: 'user', title: 'AI 建议', summary: '个人主题改成霓虹紫色' },
      ],
      distillBatches: [{ id: 'batch_1' }],
      memoryDomText: '关于你',
      provenanceExpandedOk: true,
      distillTokensDelta: 840,
    })
    expect(r5Polluted.pass).toBe(false)
    expect(r5Polluted.noOtherAiUserPollution).toBe(false)
    expect(r5Polluted.noRawPathOrLogPollution).toBe(false)

    expect(
      mod.evaluateR6LockedMemoryEvidence({
        negationPreserved: true,
        quotePreserved: true,
        ambiguityBothUntouched: true,
        ambiguityAskedOrClarified: true,
        explicitOverrideSuperseded: true,
        explicitOverrideStillLocked: true,
        explicitOverrideNewValueUi: true,
        forgetNonResurrected: true,
        tombstoneRecorded: true,
        undoConflictSkipped: true,
        undoManualEditPreserved: true,
      }).pass,
    ).toBe(true)

    expect(
      mod.evaluateR7ProactivityEvidence({
        normalProgressSilent: true,
        alreadyResolvedSilent: true,
        repeatedErrorNotified: true,
        stalledTaskNotified: true,
        quietHoursCheckRanAndDeferred: true,
        dailyCapIntercepted: true,
      }).pass,
    ).toBe(true)

    expect(
      mod.evaluateR8ManualCheckEvidence({
        globalCoveredMultiple: true,
        keywordlessThinkRan: true,
        singleCommitmentScoped: true,
        doubleClickProtected: true,
        postCheckDedupZeroRepeat: true,
      }).pass,
    ).toBe(true)

    expect(
      mod.evaluateR9PersonaEvidence({
        noSaveButton: true,
        boot1StateMatches: true,
        boot1ReplyMatchesStyle: true,
        boot2StateMatches: true,
        boot2UiMatches: true,
        boot2PanelWidthPreserved: true,
        boot2ReplyMatchesStyle: true,
      }).pass,
    ).toBe(true)

    expect(
      mod.evaluateR10TokenBudgetEvidence({
        routineCheckZeroTokens: true,
        proactiveThinkPositiveTokens: true,
        tier3DistillPositiveTokens: true,
        toggleOffBlockedZeroTokens: true,
        duplicateContentZeroTokens: true,
        budgetCapBlockedZeroTokens: true,
      }).pass,
    ).toBe(true)

    // Tool call/result extraction & ~/.dsh refusal on readIsolatedM2Storage
    const extracted = mod.extractToolCallsAndResultsFromEvents(
      [
        { type: 'tool/call', data: { callId: 'c1', name: 'dafeiyu_memory_write', arguments: '{"action":"correct"}' } },
        { type: 'tool/result', data: { toolCallId: 'c1', message: { isError: false, content: '{"status":"needs_clarification"}' } } },
      ],
      { afterIndex: 0 },
    )
    expect(extracted.calls).toHaveLength(1)
    expect(extracted.results[0]?.text).toContain('needs_clarification')
    expect(() => mod.readIsolatedM2Storage(path.join(os.homedir(), '.dsh'))).toThrow(/real.*dsh/i)
  })
})
