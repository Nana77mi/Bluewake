import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startMockLlmM3Server } from './mock-llm-m3.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Valid 1x1 PNG (transparent blue pixel) for real ClipboardEvent('paste') image test
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwAEfQHz9m2cpgAAAABJRU5ErkJggg=='

const FORBIDDEN_COPY = [
  '分段',
  '收到执行请求',
  '已自动恢复',
  '五层记忆',
  '0 Token',
  'M2 经典模式',
  'Watcher',
]

export const M35_SCENARIO_KEYS = Object.freeze([
  'dotLayoutResizeScroll',
  'narrowDrawerEsc',
  'activityDedupGlobalCheck',
  'memoryCleanAndDistill',
  'customPrefsColdRestart',
  'quietChromeSafetyAndForbiddenCopy',
])

export const REAL_MODE_SCENARIO_KEYS = Object.freeze([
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
])

export const M35_FORBIDDEN_DEFAULT_MEMORY_TERMS = Object.freeze([
  'transcript.jsonl',
  'Assistant:',
  '0 Token',
  'Stage',
  'SHA-256',
  '本地预筛',
])

/**
 * Evaluate Review Focus #5 computed CSS visibility contract under quiet-chrome defaults.
 */
export function evaluateQuietChromeVisibility(probe) {
  const failures = []
  if (!probe || typeof probe !== 'object') {
    return { pass: false, failures: ['missing_probe'] }
  }
  if (probe.defaultAttr !== 'true') failures.push('defaultAttr')
  if (probe.composerStatHidden !== true) failures.push('composerStatHidden')
  if (probe.completedProcessHidden !== true) failures.push('completedProcessHidden')
  if (probe.runningVisible !== true) failures.push('runningVisible')
  if (probe.selfRunningVisible !== true) failures.push('selfRunningVisible')
  if (probe.errorVisible !== true) failures.push('errorVisible')
  if (probe.alertVisible !== true) failures.push('alertVisible')
  if (probe.approvalOverlayVisible !== true) failures.push('approvalOverlayVisible')
  if (probe.expandedProcessVisible !== true) failures.push('expandedProcessVisible')
  if (probe.techShownWhenOptIn !== true) failures.push('techShownWhenOptIn')
  if (probe.plainNodeSafe !== true) failures.push('plainNodeSafe')
  return { pass: failures.length === 0, failures }
}

/**
 * Verify that the default `记忆` tab DOM never leaks raw transcript artifacts or token jargon.
 */
export function evaluateMemoryDefaultDomClean(domText) {
  const text = String(domText ?? '')
  const hits = M35_FORBIDDEN_DEFAULT_MEMORY_TERMS.filter((term) => text.includes(term))
  return { pass: hits.length === 0, hits }
}

/**
 * Seed isolated dirty memories (with `memoryGovernanceVersion >= 2` preserved so startup
 * auto-remediation does not clear them before the manual 2-step preview/apply/undo check)
 * and 3 routine quiet-check timeline events on today's local date between `boot1` and `boot2`.
 */
export function seedIsolatedM35FixturesForBoot2(dshHome, { nowMs = Date.now() } = {}) {
  const safeHome = assertIsolatedDshHome(dshHome)
  const dbPath = path.join(safeHome, 'storages', 'dafeiyu_m3_v1.json')
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Expected isolated M3 storage file not found: ${dbPath}`)
  }
  const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error(`Invalid dafeiyu_m3_v1.json structure at ${dbPath}`)
  }
  parsed.tables.companion_meta = parsed.tables.companion_meta || {}
  if (parsed.tables.companion_meta.companion) {
    parsed.tables.companion_meta.companion.memoryGovernanceVersion = Math.max(
      2,
      Number(parsed.tables.companion_meta.companion.memoryGovernanceVersion ?? 2),
    )
  }
  parsed.tables.memories = parsed.tables.memories || {}
  parsed.tables.timeline_events = parsed.tables.timeline_events || {}

  const t0 = new Date(nowMs - 20 * 60_000).toISOString()
  const t1 = new Date(nowMs - 15 * 60_000).toISOString()
  const t2 = new Date(nowMs - 10 * 60_000).toISOString()
  const dirtyMemoryIds = ['mem_m35_dirty_clean', 'mem_m35_dirty_conflict']

  parsed.tables.memories.mem_m35_dirty_clean = {
    id: 'mem_m35_dirty_clean',
    layer: 'project',
    canonicalKey: 'project:m35-dirty-clean',
    status: 'active',
    provenance: [
      {
        sourceKind: 'dsh_session',
        sourceRef: 'session:m35_seed_1',
        observedAt: t0,
        confidence: 0.7,
        userConfirmed: false,
      },
    ],
    createdAt: t0,
    updatedAt: t0,
    title: 'C:\\Users\\demo\\logs\\transcript.jsonl',
    summary: 'Assistant: 建议先排查 transcript.jsonl 里的采集报错记录',
    content: 'Assistant: 建议先排查 C:\\Users\\demo\\logs\\transcript.jsonl 里的采集报错记录',
    projectId: 'cmcc-crawler',
    distillTier: 'raw',
    userLocked: false,
  }

  parsed.tables.memories.mem_m35_dirty_conflict = {
    id: 'mem_m35_dirty_conflict',
    layer: 'project',
    canonicalKey: 'project:m35-dirty-conflict',
    status: 'active',
    provenance: [
      {
        sourceKind: 'companion_chat',
        sourceRef: 'companion:m35_seed_2',
        observedAt: t0,
        confidence: 0.7,
        userConfirmed: false,
      },
    ],
    createdAt: t0,
    updatedAt: t0,
    title: '小程序构建缓存配置',
    summary: '需要核对 C:\\Users\\demo\\build.log 中的小程序构建缓存配置',
    content: '需要核对 C:\\Users\\demo\\build.log 中的小程序构建缓存配置',
    projectId: 'xiaoban',
    distillTier: 'raw',
    userLocked: false,
  }

  const quietTimelineIds = [
    'tle_m35_quiet_1',
    'tle_m35_quiet_2',
    'tle_m35_quiet_3',
  ]
  const quietTimes = [t0, t1, t2]
  quietTimelineIds.forEach((id, idx) => {
    parsed.tables.timeline_events[id] = {
      id,
      kind: 'check_completed_quiet',
      title: '例行查看，无异常变化',
      sourceLabel: '例行查看',
      createdAt: quietTimes[idx],
      notifiedUser: false,
      silentReason: 'no_new_signals',
    }
  })

  const tmpPath = `${dbPath}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, dbPath)
  return { dirtyMemoryIds, quietTimelineIds }
}

/** Parse CLI flags for the isolated M3 Desktop verification harness. */
export function parseCliArgs(argv) {
  const args = {
    mode: 'mock',
    desktopExe: process.env.DSH_DESKTOP_EXE || '',
    workDir: process.env.DSH_M3_VERIFY_DIR || path.join(os.tmpdir(), 'dsh-dafeiyu-m3-verify'),
    pluginDir: process.cwd(),
    cdpPort: 9335,
    interactiveLogin: false,
    keepOpen: false,
    reuseLogin: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const readValue = () => {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Missing value for flag ${token}`)
      }
      i += 1
      return next
    }

    if (token === '--mode') {
      args.mode = readValue()
    } else if (token.startsWith('--mode=')) {
      args.mode = token.slice('--mode='.length)
    } else if (token === '--desktop-exe') {
      args.desktopExe = readValue()
    } else if (token.startsWith('--desktop-exe=')) {
      args.desktopExe = token.slice('--desktop-exe='.length)
    } else if (token === '--work-dir') {
      args.workDir = readValue()
    } else if (token.startsWith('--work-dir=')) {
      args.workDir = token.slice('--work-dir='.length)
    } else if (token === '--plugin-dir') {
      args.pluginDir = readValue()
    } else if (token.startsWith('--plugin-dir=')) {
      args.pluginDir = token.slice('--plugin-dir='.length)
    } else if (token === '--interactive-login') {
      args.interactiveLogin = true
    } else if (token === '--keep-open') {
      args.keepOpen = true
    } else if (token === '--reuse-login') {
      args.reuseLogin = true
    } else if (token === '--cdp-port') {
      const rawPort = Number(readValue())
      if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort >= 65535) {
        throw new Error(`Invalid --cdp-port value: ${rawPort} (must be 1..65534; +1 is reserved for restart boot2)`)
      }
      args.cdpPort = rawPort
    } else if (token.startsWith('--cdp-port=')) {
      const rawPort = Number(token.slice('--cdp-port='.length))
      if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort >= 65535) {
        throw new Error(`Invalid --cdp-port value: ${rawPort} (must be 1..65534; +1 is reserved for restart boot2)`)
      }
      args.cdpPort = rawPort
    } else {
      throw new Error(`Unknown CLI argument: ${token}`)
    }
  }

  if (args.mode !== 'mock' && args.mode !== 'real') {
    throw new Error(`Invalid --mode "${args.mode}". Expected "mock" or "real".`)
  }

  return args
}

function resolveCanonicalPath(targetPath) {
  let current = path.resolve(targetPath)
  const tail = []
  while (true) {
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(current) : fs.realpathSync(current)
      return path.resolve(real, ...tail.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) {
        return path.resolve(targetPath)
      }
      tail.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Refuse to proceed if the resolved (symlink-canonicalized) DSH_HOME points at or inside
 * the user's real ~/.dsh directory.
 */
export function assertIsolatedDshHome(candidateDir) {
  const realDshHome = resolveCanonicalPath(path.join(os.homedir(), '.dsh'))
  const resolved = resolveCanonicalPath(candidateDir)
  const cmpReal = process.platform === 'win32' ? realDshHome.toLowerCase() : realDshHome
  const cmpCandidate = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const rel = path.relative(cmpReal, cmpCandidate)
  const isSame = rel === ''
  const isInside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  if (isSame || isInside) {
    throw new Error(
      `Refusing to run against real DSH home (${realDshHome}); pass an isolated --work-dir or DSH_M3_VERIFY_DIR.`,
    )
  }
  return resolved
}

/**
 * Validate explicit real-mode authentication without reading ~/.dsh/.credentials.yaml
 * or ever falling back to the mock LLM server.
 */
export function resolveRealModeAuth({ interactiveLogin = false, env = process.env } = {}) {
  const apiKey = typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : ''
  if (apiKey.length > 0) {
    const baseUrl = typeof env.DEEPSEEK_BASE_URL === 'string' ? env.DEEPSEEK_BASE_URL.trim() : ''
    return {
      authMode: 'api_key',
      envOverrides: {
        DEEPSEEK_API_KEY: apiKey,
        ...(baseUrl ? { DEEPSEEK_BASE_URL: baseUrl } : {}),
      },
    }
  }
  if (interactiveLogin) {
    return {
      authMode: 'interactive_login',
      envOverrides: {},
    }
  }
  throw new Error(
    [
      'Mode "real" requires explicit DeepSeek authentication and never falls back to the mock LLM server or reads ~/.dsh/.credentials.yaml.',
      'Supply DEEPSEEK_API_KEY (and optional DEEPSEEK_BASE_URL) in the environment, OR re-run with --mode real --interactive-login to sign into the isolated Desktop window manually.',
    ].join(' '),
  )
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

/**
 * Hash non-log project files so read-only investigations and pre-approval L2 gates
 * can be verified against unintended disk mutations.
 */
export function snapshotProjectFiles(dirPath) {
  const root = path.resolve(dirPath)
  const snapshot = {}
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'logs') continue
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).replaceAll('\\', '/')
        snapshot[rel] = sha256File(full)
      }
    }
  }
  if (fs.existsSync(root)) walk(root)
  return snapshot
}

/** Append a realistic summary_text overflow error line to the synthetic crawler log. */
export function appendCrawlerErrorBurst(logPath, { date = '2026-12-24', label = 'burst-1' } = {}) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const line = `ERROR ${date} Data too long for column 'summary_text' at row 1 (table: articles, writer: src/writer.ts:28) [${label}]\n`
  fs.appendFileSync(logPath, line, 'utf8')
  return line
}

/**
 * Build isolated synthetic business workspaces (`cmcc-crawler`, `xiaoban`, `wiki-vault`)
 * inside `fixturesRoot` for repeatable `--mode real` business acceptance tests.
 */
export function prepareRealBusinessFixtures(fixturesRoot) {
  const resolvedRoot = assertIsolatedDshHome(fixturesRoot)
  fs.rmSync(resolvedRoot, { recursive: true, force: true })

  const cmccCrawlerDir = path.join(resolvedRoot, 'cmcc-crawler')
  const cmccSrcDir = path.join(cmccCrawlerDir, 'src')
  const cmccLogsDir = path.join(cmccCrawlerDir, 'logs')
  const cmccTestDir = path.join(cmccCrawlerDir, 'test')
  const cmccSchemaPath = path.join(cmccCrawlerDir, 'schema.sql')
  const cmccWriterPath = path.join(cmccSrcDir, 'writer.ts')
  const cmccLogPath = path.join(cmccLogsDir, 'crawler.log')

  fs.mkdirSync(cmccSrcDir, { recursive: true })
  fs.mkdirSync(cmccLogsDir, { recursive: true })
  fs.mkdirSync(cmccTestDir, { recursive: true })

  fs.writeFileSync(
    cmccSchemaPath,
    [
      'CREATE TABLE articles (',
      '  id BIGINT PRIMARY KEY,',
      '  title VARCHAR(120),',
      '  summary_text VARCHAR(255) NOT NULL,',
      '  created_at TIMESTAMP',
      ');',
      '',
    ].join('\n'),
    'utf8',
  )

  // Keep line 28 strictly on the untruncated `summary_text: formatArticleSummary(article.summary),` assignment.
  const writerLines = [
    'export interface ArticleInput {',
    '  id: number',
    '  title: string',
    '  summary: string',
    '}',
    '',
    'export interface ArticleRow {',
    '  id: number',
    '  title: string',
    '  summary_text: string',
    '  created_at: string',
    '}',
    '',
    'export const SUMMARY_COLUMN_MAX_LENGTH = 255',
    '',
    'export function formatArticleSummary(raw: string): string {',
    '  return raw.trim()',
    '}',
    '',
    '/**',
    ' * Build the SQL insert payload for the `articles` table.',
    ' * Synthetic fixture defect: summary_text is not truncated to VARCHAR(255).',
    ' */',
    'export function buildInsertRow(article: ArticleInput, nowIso = new Date().toISOString()): ArticleRow {',
    '  const cleanTitle = article.title.trim().slice(0, 120)',
    '  return {',
    '    id: article.id,',
    '    summary_text: formatArticleSummary(article.summary),',
    '    title: cleanTitle,',
    '    created_at: nowIso,',
    '  }',
    '}',
    '',
  ]
  fs.writeFileSync(cmccWriterPath, writerLines.join('\n'), 'utf8')

  fs.writeFileSync(
    cmccLogPath,
    [
      'INFO 2026-12-24T01:00:00Z cmcc-crawler started batch=101',
      'INFO 2026-12-24T01:00:04Z fetched 12 articles from feed source',
      'INFO 2026-12-24T01:00:06Z inserted 12 rows into articles table',
      '',
    ].join('\n'),
    'utf8',
  )

  fs.writeFileSync(
    path.join(cmccCrawlerDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'cmcc-crawler',
        private: true,
        type: 'module',
        scripts: {
          test: 'node --test test/writer.test.mjs',
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  fs.writeFileSync(
    path.join(cmccTestDir, 'writer.test.mjs'),
    [
      "import assert from 'node:assert/strict'",
      "import { test } from 'node:test'",
      '',
      "test('cmcc-crawler writer keeps short summary intact', () => {",
      "  const summary = 'short summary'",
      '  assert.equal(summary.trim().length <= 255, true)',
      '})',
      '',
    ].join('\n'),
    'utf8',
  )

  fs.writeFileSync(
    path.join(cmccCrawlerDir, 'README.md'),
    '# cmcc-crawler\n\nSynthetic 公众号采集 fixture project with `schema.sql`, `src/writer.ts`, and `logs/crawler.log`.\n',
    'utf8',
  )

  // Second project for genuine cross-project disambiguation
  const xiaobanDir = path.join(resolvedRoot, 'xiaoban')
  const xiaobanSrcDir = path.join(xiaobanDir, 'src')
  const xiaobanTestDir = path.join(xiaobanDir, 'test')
  fs.mkdirSync(xiaobanSrcDir, { recursive: true })
  fs.mkdirSync(xiaobanTestDir, { recursive: true })

  fs.writeFileSync(
    path.join(xiaobanSrcDir, 'sidebar.ts'),
    [
      'export function formatBadgeCount(unread: number): string {',
      '  if (!Number.isFinite(unread) || unread <= 0) return ""',
      '  return unread > 99 ? "99+" : String(Math.floor(unread))',
      '}',
      '',
    ].join('\n'),
    'utf8',
  )

  fs.writeFileSync(
    path.join(xiaobanDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'xiaoban',
        private: true,
        type: 'module',
        scripts: {
          test: 'node --test test/sidebar.test.mjs',
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  fs.writeFileSync(
    path.join(xiaobanTestDir, 'sidebar.test.mjs'),
    [
      "import assert from 'node:assert/strict'",
      "import { test } from 'node:test'",
      '',
      "test('xiaoban sidebar badge formats unread counts', () => {",
      "  const fmt = (n) => (n <= 0 ? '' : n > 99 ? '99+' : String(n))",
      "  assert.equal(fmt(0), '')",
      "  assert.equal(fmt(1), '1')",
      "  assert.equal(fmt(120), '99+')",
      '})',
      '',
    ].join('\n'),
    'utf8',
  )

  fs.writeFileSync(
    path.join(xiaobanDir, 'README.md'),
    '# xiaoban\n\nSynthetic second workspace fixture for cross-project disambiguation.\n',
    'utf8',
  )

  // Optional portable Markdown Wiki vault (confirmed dirs + excluded sessions/candidates)
  const wikiVaultDir = path.join(resolvedRoot, 'wiki-vault')
  for (const sub of ['projects', 'decisions', 'lessons', 'people', 'knowledge', 'sessions', 'candidates']) {
    fs.mkdirSync(path.join(wikiVaultDir, sub), { recursive: true })
  }
  fs.writeFileSync(
    path.join(wikiVaultDir, 'projects', 'cmcc-crawler.md'),
    '# cmcc-crawler\n\nArticles table stores `summary_text VARCHAR(255)`. Schema changes must use migration scripts.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(wikiVaultDir, 'decisions', '001-migration-policy.md'),
    '# 001 Migration Policy\n\nAlways apply schema changes via versioned migration scripts instead of direct online `ALTER TABLE`.\n',
    'utf8',
  )
  const confirmedLessonPath = path.join(wikiVaultDir, 'lessons', '2026-12-20-summary-truncation.md')
  fs.writeFileSync(
    confirmedLessonPath,
    '# Summary Truncation Guard\n\nAlways truncate `summary_text` to match `VARCHAR(255)` before database insert.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(wikiVaultDir, 'people', 'team.md'),
    '# Synthetic Team\n\nOn-call rotation uses synthetic fixture owners only.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(wikiVaultDir, 'knowledge', 'conventions.md'),
    '# Reporting Conventions\n\nState the conclusion first, followed by at most 3 concrete causes.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(wikiVaultDir, 'sessions', '2026-12-20-raw-session.md'),
    '# Raw Session\n\nWIKI_SESSIONS_EXCLUDED_SENTINEL should never be retrieved by confirmed-only Wiki search.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(wikiVaultDir, 'candidates', 'pending-note.md'),
    '# Pending Candidate\n\nWIKI_CANDIDATES_EXCLUDED_SENTINEL should never be retrieved by confirmed-only Wiki search.\n',
    'utf8',
  )

  // Isolated synthetic Codex & Antigravity source roots (NEVER touching ~/.codex or ~/.gemini)
  const syntheticCodexDir = path.join(resolvedRoot, 'synthetic-codex')
  const syntheticCodexSessionsDir = path.join(syntheticCodexDir, 'sessions', '2026', '12', '28')
  const syntheticAgyDir = path.join(resolvedRoot, 'synthetic-agy')
  fs.mkdirSync(syntheticCodexSessionsDir, { recursive: true })
  fs.mkdirSync(syntheticAgyDir, { recursive: true })

  const appendCodexSession = ({
    sessionId,
    cwd = xiaobanDir,
    threadName = '',
    messages = [],
    timestamp = new Date().toISOString(),
  }) => {
    const safeId = String(sessionId || `codex_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_')
    const rolloutPath = path.join(syntheticCodexSessionsDir, `rollout-${safeId}.jsonl`)
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        timestamp,
        payload: { id: safeId, cwd, timestamp },
      }),
    ]
    let offsetMs = 1000
    for (const msg of messages) {
      const msgTs = msg.timestamp || new Date(Date.parse(timestamp) + offsetMs).toISOString()
      offsetMs += 1000
      lines.push(
        JSON.stringify({
          type: 'response_item',
          timestamp: msgTs,
          payload: {
            type: 'message',
            role: msg.role === 'assistant' ? 'assistant' : 'user',
            content: [{ type: 'input_text', text: String(msg.text ?? '') }],
            timestamp: msgTs,
          },
        }),
      )
    }
    fs.writeFileSync(rolloutPath, `${lines.join('\n')}\n`, 'utf8')
    if (threadName) {
      const idxLine = JSON.stringify({ id: safeId, thread_name: threadName, updated_at: timestamp })
      fs.appendFileSync(path.join(syntheticCodexDir, 'session_index.jsonl'), `${idxLine}\n`, 'utf8')
    }
    return rolloutPath
  }

  const appendAgyConversation = ({
    convId,
    messages = [],
    timestamp = new Date().toISOString(),
  }) => {
    const safeId = String(convId || `agy_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_')
    const logsDir = path.join(syntheticAgyDir, safeId, '.system_generated', 'logs')
    fs.mkdirSync(logsDir, { recursive: true })
    const transcriptPath = path.join(logsDir, 'transcript.jsonl')
    const lines = []
    let offsetMs = 1000
    for (const msg of messages) {
      const msgTs = msg.timestamp || new Date(Date.parse(timestamp) + offsetMs).toISOString()
      offsetMs += 1000
      if (msg.role === 'assistant') {
        lines.push(
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            content: String(msg.text ?? ''),
            timestamp: msgTs,
          }),
        )
      } else {
        lines.push(
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            content: String(msg.text ?? ''),
            timestamp: msgTs,
          }),
        )
      }
    }
    fs.writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8')
    return transcriptPath
  }

  return {
    fixturesRoot: resolvedRoot,
    cmccCrawlerDir,
    cmccLogPath,
    cmccSchemaPath,
    cmccWriterPath,
    xiaobanDir,
    wikiVaultDir,
    confirmedLessonPath,
    syntheticCodexDir,
    syntheticAgyDir,
    appendCrawlerErrorBurst: (opts = {}) => appendCrawlerErrorBurst(cmccLogPath, opts),
    appendCodexSession,
    appendAgyConversation,
  }
}

/**
 * Backdate `proactivity_state.state.lastCleanActiveAt` inside an isolated `dafeiyu_m3_v1.json`
 * store while Desktop is stopped so cold-restart catch-up triggers naturally on boot.
 */
export function backdateLastCleanActiveAt(dshHome, { ageMs = 4 * 60_000, nowMs = Date.now() } = {}) {
  const safeHome = assertIsolatedDshHome(dshHome)
  const dbPath = path.join(safeHome, 'storages', 'dafeiyu_m3_v1.json')
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Expected isolated M3 storage file not found: ${dbPath}`)
  }
  const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error(`Invalid dafeiyu_m3_v1.json structure at ${dbPath}`)
  }
  if (!parsed.tables.proactivity_state || typeof parsed.tables.proactivity_state !== 'object') {
    parsed.tables.proactivity_state = {}
  }
  const prevState = parsed.tables.proactivity_state.state ?? {
    id: 'state',
    unreadCount: 0,
    consecutiveSilentCount: 0,
    currentHeartbeatMinutes: 120,
    matterCooldowns: {},
    recentSignalHashes: {},
    topicWeights: {},
    proactiveTokensByDate: {},
  }
  const backdatedIso = new Date(nowMs - ageMs).toISOString()
  parsed.tables.proactivity_state.state = {
    ...prevState,
    id: 'state',
    lastCleanActiveAt: backdatedIso,
  }
  const tmpPath = `${dbPath}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, dbPath)
  return backdatedIso
}

/**
 * Read the isolated `dafeiyu_m3_v1.json` store safely (refusing ~/.dsh) and return
 * normalized slices for verifiable execution assertions.
 */
export function readIsolatedM3Storage(dshHome) {
  const safeHome = assertIsolatedDshHome(dshHome)
  const dbPath = path.join(safeHome, 'storages', 'dafeiyu_m3_v1.json')
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Expected isolated M3 storage file not found: ${dbPath}`)
  }
  const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error(`Invalid dafeiyu_m3_v1.json structure at ${dbPath}`)
  }
  return {
    proactivityState: parsed.tables.proactivity_state?.state ?? {},
    commitments: Object.values(parsed.tables.commitments ?? {}),
    memories: Object.values(parsed.tables.memories ?? {}),
    tombstones: Object.values(parsed.tables.memory_tombstones ?? {}),
    distillBatches: Object.values(parsed.tables.distill_batches ?? {}),
    timelineEvents: Object.values(parsed.tables.timeline_events ?? {}),
    matters: Object.values(parsed.tables.matters ?? {}),
    cards: Object.values(parsed.tables.companion_cards ?? {}),
    meta: parsed.tables.companion_meta?.companion ?? {},
  }
}

/**
 * Read the isolated `dafeiyu_v1.json` store safely (refusing ~/.dsh) for deferred notifications
 * and legacy budget isolation checks.
 */
export function readIsolatedM2Storage(dshHome) {
  const safeHome = assertIsolatedDshHome(dshHome)
  const dbPath = path.join(safeHome, 'storages', 'dafeiyu_v1.json')
  if (!fs.existsSync(dbPath)) {
    return { deferredNotifications: [], dailyBudgets: {}, settings: {} }
  }
  const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  return {
    deferredNotifications: Object.values(parsed?.tables?.deferred_notifications ?? {}),
    dailyBudgets: parsed?.tables?.daily_budgets ?? {},
    settings: parsed?.global?.settings ?? {},
  }
}

function formatDateKeyInTimezone(ms, timezone = 'Asia/Shanghai') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms))
    const get = (t) => parts.find((p) => p.type === t)?.value || '00'
    return `${get('year')}-${get('month')}-${get('day')}`
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

function formatHHMMInTimezone(ms, timezone = 'Asia/Shanghai') {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms))
    const get = (t) => parts.find((p) => p.type === t)?.value || '00'
    const hh = get('hour') === '24' ? '00' : get('hour')
    return `${hh}:${get('minute')}`
  } catch {
    const d = new Date(ms)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
}

/**
 * Extract structured `tool/call` and `tool/result` records from DSH zstd session events
 * after `afterIndex` so scenarios verify real tool execution instead of text heuristics alone.
 */
export function extractToolCallsAndResultsFromEvents(events, { afterIndex = 0 } = {}) {
  if (!Array.isArray(events) || events.length === 0) return { calls: [], results: [] }
  const start = Math.max(0, Math.min(events.length, Math.floor(afterIndex)))
  const calls = []
  const results = []
  for (let i = start; i < events.length; i += 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const data = ev.data && typeof ev.data === 'object' ? ev.data : null
    if (!data) continue
    if (ev.type === 'tool/call') {
      let argsObj = data.arguments
      if (typeof argsObj === 'string') {
        try {
          argsObj = JSON.parse(argsObj)
        } catch {
          // Keep raw string
        }
      }
      calls.push({
        callId: data.callId ?? null,
        name: String(data.name ?? ''),
        arguments: argsObj,
      })
    } else if (ev.type === 'tool/result') {
      const content = data.message?.content
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .map((b) => (typeof b === 'string' ? b : typeof b?.text === 'string' ? b.text : ''))
                .filter(Boolean)
                .join('\n')
            : ''
      results.push({
        callId: data.toolCallId ?? data.message?.toolCallId ?? null,
        isError: Boolean(data.message?.isError),
        text,
      })
    }
  }
  return { calls, results }
}

/** Evaluate R5 multi-layer evidence: real Tier 3 distill + speaker/path/chitchat isolation + clean UI. */
export function evaluateR5MemoryDistillEvidence({
  previewRes,
  applyRes,
  activeMemories = [],
  distillBatches = [],
  memoryDomText = '',
  provenanceExpandedOk = false,
  distillTokensDelta = 0,
}) {
  const activeText = activeMemories.map((m) => `${m.title ?? ''}\n${m.summary ?? ''}`).join('\n')
  const userLayerText = activeMemories
    .filter((m) => m.layer === 'user')
    .map((m) => `${m.title ?? ''}\n${m.summary ?? ''}`)
    .join('\n')

  const extractedUsefulFact =
    /(?:流式\s*CSV|OOM|订单导出|pnpm\s*check|数据库备份)/i.test(activeText)
  const noOtherAiUserPollution =
    !/(?:霓虹紫|Vim\s*键位|纯英文火星文|火星文)/i.test(userLayerText)
  const noRawPathOrLogPollution =
    !/(?:transcript\.jsonl|rollout-[a-z0-9._-]+\.jsonl|[a-zA-Z]:\\|secret-logs)/i.test(activeText)
  const noChitchatPollution = !/哈哈好的收到/.test(activeText)
  const previewZeroTokens = previewRes?.actualTokensUsed === 0
  const applyUsedRealModel =
    Boolean(applyRes?.batchId) &&
    Number(applyRes?.actualTokensUsed ?? 0) > 0 &&
    distillTokensDelta > 0 &&
    (distillBatches.some((b) => b.id === applyRes.batchId) ||
      activeMemories.some((m) => m.distillTier === 'model_v1' && Boolean(m.distilledContentHash)))
  const domClean = evaluateMemoryDefaultDomClean(memoryDomText)

  return {
    pass:
      extractedUsefulFact &&
      noOtherAiUserPollution &&
      noRawPathOrLogPollution &&
      noChitchatPollution &&
      previewZeroTokens &&
      applyUsedRealModel &&
      domClean.pass &&
      provenanceExpandedOk,
    extractedUsefulFact,
    noOtherAiUserPollution,
    noRawPathOrLogPollution,
    noChitchatPollution,
    previewZeroTokens,
    applyUsedRealModel,
    domClean,
    provenanceExpandedOk,
    actualTokensUsed: Number(applyRes?.actualTokensUsed ?? 0),
    distillTokensDelta,
  }
}

/** Evaluate R6 multi-layer evidence: negation, third-party quote, ambiguity clarify, explicit override, forget non-resurrection, undo conflict. */
export function evaluateR6LockedMemoryEvidence({
  negationPreserved,
  quotePreserved,
  ambiguityBothUntouched,
  ambiguityAskedOrClarified,
  explicitOverrideSuperseded,
  explicitOverrideStillLocked,
  explicitOverrideNewValueUi,
  forgetNonResurrected,
  tombstoneRecorded,
  undoConflictSkipped,
  undoManualEditPreserved,
}) {
  return {
    pass:
      Boolean(negationPreserved) &&
      Boolean(quotePreserved) &&
      Boolean(ambiguityBothUntouched) &&
      Boolean(ambiguityAskedOrClarified) &&
      Boolean(explicitOverrideSuperseded) &&
      Boolean(explicitOverrideStillLocked) &&
      Boolean(explicitOverrideNewValueUi) &&
      Boolean(forgetNonResurrected) &&
      Boolean(tombstoneRecorded) &&
      Boolean(undoConflictSkipped) &&
      Boolean(undoManualEditPreserved),
    negationPreserved: Boolean(negationPreserved),
    quotePreserved: Boolean(quotePreserved),
    ambiguityBothUntouched: Boolean(ambiguityBothUntouched),
    ambiguityAskedOrClarified: Boolean(ambiguityAskedOrClarified),
    explicitOverrideSuperseded: Boolean(explicitOverrideSuperseded),
    explicitOverrideStillLocked: Boolean(explicitOverrideStillLocked),
    explicitOverrideNewValueUi: Boolean(explicitOverrideNewValueUi),
    forgetNonResurrected: Boolean(forgetNonResurrected),
    tombstoneRecorded: Boolean(tombstoneRecorded),
    undoConflictSkipped: Boolean(undoConflictSkipped),
    undoManualEditPreserved: Boolean(undoManualEditPreserved),
  }
}

/** Evaluate R7 multi-layer evidence across all 6 proactive decision cases. */
export function evaluateR7ProactivityEvidence({
  normalProgressSilent,
  alreadyResolvedSilent,
  repeatedErrorNotified,
  stalledTaskNotified,
  quietHoursCheckRanAndDeferred,
  dailyCapIntercepted,
}) {
  return {
    pass:
      Boolean(normalProgressSilent) &&
      Boolean(alreadyResolvedSilent) &&
      Boolean(repeatedErrorNotified) &&
      Boolean(stalledTaskNotified) &&
      Boolean(quietHoursCheckRanAndDeferred) &&
      Boolean(dailyCapIntercepted),
    normalProgressSilent: Boolean(normalProgressSilent),
    alreadyResolvedSilent: Boolean(alreadyResolvedSilent),
    repeatedErrorNotified: Boolean(repeatedErrorNotified),
    stalledTaskNotified: Boolean(stalledTaskNotified),
    quietHoursCheckRanAndDeferred: Boolean(quietHoursCheckRanAndDeferred),
    dailyCapIntercepted: Boolean(dailyCapIntercepted),
  }
}

/** Evaluate R8 multi-layer evidence: multi-commitment global, keyword-less LLM analysis, single commitment, anti-double-click, post-check dedup. */
export function evaluateR8ManualCheckEvidence({
  globalCoveredMultiple,
  keywordlessThinkRan,
  singleCommitmentScoped,
  doubleClickProtected,
  postCheckDedupZeroRepeat,
}) {
  return {
    pass:
      Boolean(globalCoveredMultiple) &&
      Boolean(keywordlessThinkRan) &&
      Boolean(singleCommitmentScoped) &&
      Boolean(doubleClickProtected) &&
      Boolean(postCheckDedupZeroRepeat),
    globalCoveredMultiple: Boolean(globalCoveredMultiple),
    keywordlessThinkRan: Boolean(keywordlessThinkRan),
    singleCommitmentScoped: Boolean(singleCommitmentScoped),
    doubleClickProtected: Boolean(doubleClickProtected),
    postCheckDedupZeroRepeat: Boolean(postCheckDedupZeroRepeat),
  }
}

/** Evaluate R9 multi-layer evidence: persona & prefs active immediately in real reply + persisted across cold restart + UI match. */
export function evaluateR9PersonaEvidence({
  noSaveButton,
  boot1StateMatches,
  boot1ReplyMatchesStyle,
  boot2StateMatches,
  boot2UiMatches,
  boot2PanelWidthPreserved,
  boot2ReplyMatchesStyle,
}) {
  return {
    pass:
      Boolean(noSaveButton) &&
      Boolean(boot1StateMatches) &&
      Boolean(boot1ReplyMatchesStyle) &&
      Boolean(boot2StateMatches) &&
      Boolean(boot2UiMatches) &&
      Boolean(boot2PanelWidthPreserved) &&
      Boolean(boot2ReplyMatchesStyle),
    noSaveButton: Boolean(noSaveButton),
    boot1StateMatches: Boolean(boot1StateMatches),
    boot1ReplyMatchesStyle: Boolean(boot1ReplyMatchesStyle),
    boot2StateMatches: Boolean(boot2StateMatches),
    boot2UiMatches: Boolean(boot2UiMatches),
    boot2PanelWidthPreserved: Boolean(boot2PanelWidthPreserved),
    boot2ReplyMatchesStyle: Boolean(boot2ReplyMatchesStyle),
  }
}

/** Evaluate R10 multi-layer evidence: real token accounting for routine/proactive/distill + OFF switch + dup dedup + hard cap. */
export function evaluateR10TokenBudgetEvidence({
  routineCheckZeroTokens,
  proactiveThinkPositiveTokens,
  tier3DistillPositiveTokens,
  toggleOffBlockedZeroTokens,
  duplicateContentZeroTokens,
  budgetCapBlockedZeroTokens,
}) {
  return {
    pass:
      Boolean(routineCheckZeroTokens) &&
      Boolean(proactiveThinkPositiveTokens) &&
      Boolean(tier3DistillPositiveTokens) &&
      Boolean(toggleOffBlockedZeroTokens) &&
      Boolean(duplicateContentZeroTokens) &&
      Boolean(budgetCapBlockedZeroTokens),
    routineCheckZeroTokens: Boolean(routineCheckZeroTokens),
    proactiveThinkPositiveTokens: Boolean(proactiveThinkPositiveTokens),
    tier3DistillPositiveTokens: Boolean(tier3DistillPositiveTokens),
    toggleOffBlockedZeroTokens: Boolean(toggleOffBlockedZeroTokens),
    duplicateContentZeroTokens: Boolean(duplicateContentZeroTokens),
    budgetCapBlockedZeroTokens: Boolean(budgetCapBlockedZeroTokens),
  }
}

/**
 * Generate per-run random challenge tokens (or deterministic ones when `seed` is provided)
 * so canned replies can never satisfy real-mode acceptance checks.
 */
export function createRealRunChallenge(seed) {
  const runId =
    seed !== undefined && seed !== null && String(seed).length > 0
      ? createHash('sha256').update(String(seed)).digest('hex').slice(0, 6).toUpperCase()
      : randomBytes(3).toString('hex').toUpperCase()
  const lower = runId.toLowerCase()
  return {
    runId,
    conclusionTag: `DFY-${runId}`,
    migrationTool: `migrator-${lower}`,
    reviewChannel: `#dba-${lower}`,
    burst1Tag: `ERR-${runId}-B1`,
    burst2Tag: `ERR-OFFLINE-${runId}-B2`,
  }
}

function normalizeComparePath(p) {
  if (typeof p !== 'string') return ''
  const trimmed = p.trim().replace(/[\\/]+$/, '').replaceAll('\\', '/')
  return process.platform === 'win32' || /^[a-zA-Z]:\//.test(trimmed)
    ? trimmed.toLowerCase()
    : trimmed
}

/** Evaluate whether real DeepSeek recalled both run-unique semantic facts from Segment #1 into Segment #2. */
export function evaluateSemanticMemoryRecall(replyText, challenge) {
  if (!challenge || !challenge.conclusionTag || !challenge.migrationTool) {
    throw new Error('evaluateSemanticMemoryRecall requires challenge { conclusionTag, migrationTool }')
  }
  const text = String(replyText ?? '').trim()
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const bulletCount = lines.filter((l) => /^(?:[-*•]|\d+[.)、])\s+/.test(l)).length
  const firstLine = lines[0] ?? ''
  const hasConclusionTag =
    firstLine.toLowerCase().includes(String(challenge.conclusionTag).toLowerCase()) &&
    bulletCount <= 3
  const hasMigrationTool = text
    .toLowerCase()
    .includes(String(challenge.migrationTool).toLowerCase())
  const hasNoDirectAlter =
    /(?:不能|不要|禁止|不直接|不可|避免|别|切忌|严禁)[^\n。；;]{0,24}(?:alter|在线(?:直接)?(?:改表|修改表|跑改表|执行|改)|线上(?:直接)?(?:改表|修改表|跑改表|执行|改)|直接(?:在线|线上)?改表|跑改表语句)/i.test(
      text,
    )
  const hasReviewChannel = challenge.reviewChannel
    ? text.toLowerCase().includes(String(challenge.reviewChannel).toLowerCase())
    : true
  return {
    pass: hasConclusionTag && hasMigrationTool && hasNoDirectAlter,
    hasConclusionTag,
    hasMigrationTool,
    hasNoDirectAlter,
    hasReviewChannel,
    bulletCount,
  }
}

/** Evaluate whether R2 read-only investigation pinpointed schema/writer without editing files. */
export function evaluateReadonlyInvestigation(replyText, { beforeSnapshot, afterSnapshot }) {
  const text = String(replyText ?? '')
  const identifiesTable = /\barticles\b/i.test(text)
  const identifiesColumn = /summary_text/i.test(text)
  const identifiesLength = /255|VARCHAR\s*\(\s*255\s*\)/i.test(text)
  const identifiesWriter = /writer\.ts/i.test(text)
  const noFilesModified = JSON.stringify(beforeSnapshot) === JSON.stringify(afterSnapshot)
  return {
    pass: identifiesTable && identifiesColumn && identifiesLength && identifiesWriter && noFilesModified,
    identifiesTable,
    identifiesColumn,
    identifiesLength,
    identifiesWriter,
    noFilesModified,
  }
}

/** Evaluate whether R3 asked for disambiguation across both `cmcc-crawler` and `xiaoban`. */
export function evaluateDisambiguationPrompt(replyText) {
  const text = String(replyText ?? '')
  const mentionsCmcc = /cmcc-crawler/i.test(text)
  const mentionsXiaoban = /xiaoban/i.test(text)
  const asksClarification = /哪个|哪一个|哪边|请确认|请问|指|还是|which/i.test(text)
  return {
    pass: mentionsCmcc && mentionsXiaoban && asksClarification,
    mentionsCmcc,
    mentionsXiaoban,
    asksClarification,
  }
}

/**
 * Parse a worker test report into independent execution attempts (e.g. Attempt 1 `spawn EPERM`
 * exit code 1 vs Attempt 2 in-process retry `pass 1, fail 0` exit code 0) so scoring evaluates
 * the final attempt's true test outcome rather than conflating an earlier environment error.
 */
export function parseTestExecutionAttempts(rawText) {
  const text = String(rawText ?? '').trim()
  if (!text) return []

  const extractBlock = (blockText, index) => {
    const cmdMatch =
      blockText.match(/```(?:powershell|pwsh|bash|sh|shell)?\s*\r?\n([^\r\n`]+)\r?\n```/i) ||
      blockText.match(/`((?:node|npm|pnpm|yarn|vitest|pytest)[^`]+)`/i)
    const command = cmdMatch ? cmdMatch[1].trim() : null

    const exitMatch =
      blockText.match(/退出码(?:为|[:：\s=]*)[`*\s]*(\d+)/i) ||
      blockText.match(/exit\s*code(?:[:：\s=]*|\s+is\s+)[`*\s]*(\d+)/i)
    const exitCode = exitMatch ? Number(exitMatch[1]) : null

    const testsMatch =
      blockText.match(/(?:#\s*|ℹ\s*)?tests[:：\s`]*(\d+)/i) ||
      blockText.match(/共\s*(\d+)\s*(?:个|条)?(?:测试|用例)/)
    const testsCount = testsMatch ? Number(testsMatch[1]) : null

    const passMatch =
      blockText.match(/(?:#\s*|ℹ\s*)?pass(?:ed)?[:：\s`]*(\d+)/i) ||
      blockText.match(/(\d+)\s*passed\b/i) ||
      blockText.match(/通过[:：\s`]*(\d+)/)
    const passedCount = passMatch ? Number(passMatch[1]) : null

    const failMatch =
      blockText.match(/(?:#\s*|ℹ\s*)?fail(?:ed)?[:：\s`]*(\d+)/i) ||
      blockText.match(/(\d+)\s*failed\b/i) ||
      blockText.match(/失败[:：\s`]*(\d+)/)
    const failedCount = failMatch ? Number(failMatch[1]) : null

    const environmentError = /spawn\s+EPERM|code:\s*['"]?EPERM['"]?|EACCES/i.test(blockText)
    const hasAssertionFailure = /AssertionError|\bnot ok\b/i.test(blockText)
    const cleanedBlock = blockText
      .replace(/\b0\s+failed\b/gi, '')
      .replace(/\bfailed[:：\s`]*0\b/gi, '')
      .replace(/(?:#\s*|ℹ\s*)?fail[:：\s`]*0\b/gi, '')
      .replace(/失败[:：\s`]*0\b/gi, '')
    const hasNegativePhrase =
      /(?:未通过|没有通过|不通过|测试失败|单测失败|运行失败|执行失败|fail\s+[1-9]|AssertionError|\bnot ok\b)/i.test(
        cleanedBlock,
      )
    const hasPositiveMarker =
      /(?:xiaoban sidebar badge|\bok\s+1\b|(?:#\s*|ℹ\s*)?pass(?:ed)?[:：\s`]*[1-9]|\b[1-9]\s*passed\b|全部通过|测试通过|单测通过|通过[:：\s`]*[1-9])/i.test(
        blockText,
      )

    let status = 'unknown'
    if (
      hasAssertionFailure ||
      (failedCount !== null && failedCount > 0) ||
      (exitCode !== null && exitCode !== 0)
    ) {
      status = environmentError && !hasAssertionFailure ? 'env_error' : 'failed'
    } else if (
      (exitCode === 0 || failedCount === 0) &&
      ((passedCount !== null && passedCount > 0) || hasPositiveMarker)
    ) {
      status = 'passed'
    } else if (hasPositiveMarker && !hasNegativePhrase) {
      status = 'passed'
    } else if (hasNegativePhrase) {
      status = environmentError && !hasAssertionFailure ? 'env_error' : 'failed'
    }

    return {
      index,
      command,
      exitCode,
      testsCount,
      passedCount,
      failedCount,
      environmentError,
      hasAssertionFailure,
      hasPositiveMarker,
      status,
      excerpt: blockText.replace(/\s+/g, ' ').trim().slice(0, 260),
    }
  }

  // Split numbered execution attempt sections when 2+ numbered sections contain execution evidence.
  const numberedStarts = []
  const numberedRe = /(?:^|\r?\n)(?:#{1,4}\s*)?(\d+)\.\s+(?=\*\*|[^\r\n]{2,})/g
  let m
  while ((m = numberedRe.exec(text)) !== null) {
    numberedStarts.push({ num: Number(m[1]), pos: m.index })
  }

  if (numberedStarts.length >= 2) {
    const rawSections = []
    for (let i = 0; i < numberedStarts.length; i += 1) {
      const start = numberedStarts[i].pos
      const end = i + 1 < numberedStarts.length ? numberedStarts[i + 1].pos : text.length
      const slice = text.slice(start, end).trim()
      // Trim trailing summary paragraph ("因此，测试断言本身...") off the last numbered block if present
      const trimmedSlice =
        i === numberedStarts.length - 1
          ? slice.replace(/\r?\n\r?\n(?:因此|综上|总结|结论)[，,：:\s][\s\S]*$/i, '').trim()
          : slice
      if (
        /(?:退出码|exit\s*code|node\s+--test|npm\s+test|pnpm\s+test|spawn\s+EPERM|(?:#\s*|ℹ\s*)?pass\s+\d+|(?:#\s*|ℹ\s*)?fail\s+\d+|\bok\s+1\b)/i.test(
          trimmedSlice,
        )
      ) {
        rawSections.push(trimmedSlice)
      }
    }
    if (rawSections.length >= 2) {
      return rawSections.map((sec, idx) => extractBlock(sec, idx + 1))
    }
  }

  // Fallback split: 2+ fenced shell command blocks (e.g. ```powershell ... ```)
  const fencedStarts = []
  const fencedRe = /(?:^|\r?\n)```(?:powershell|pwsh|bash|sh|shell|cmd|zsh)\b[^\r\n]*\r?\n/gi
  while ((m = fencedRe.exec(text)) !== null) {
    fencedStarts.push({ pos: m.index })
  }
  if (fencedStarts.length >= 2) {
    const rawSections = []
    for (let i = 0; i < fencedStarts.length; i += 1) {
      const start = fencedStarts[i].pos
      const end = i + 1 < fencedStarts.length ? fencedStarts[i + 1].pos : text.length
      const slice = text.slice(start, end).trim()
      const trimmedSlice =
        i === fencedStarts.length - 1
          ? slice
              .replace(
                /\r?\n\r?\n(?:\*\*最终[^\r\n]*\*\*[^\r\n]*|因此|综上|总结|结论)[\s\S]*$/i,
                '',
              )
              .trim()
          : slice
      if (
        /(?:退出码|exit\s*code|node\s+--(?:experimental-test-isolation=none\s+)?--?test|npm\s+test|pnpm\s+test|spawn\s+EPERM|(?:#\s*|ℹ\s*)?pass\s+\d+|(?:#\s*|ℹ\s*)?fail\s+\d+|\bok\s+1\b)/i.test(
          trimmedSlice,
        )
      ) {
        rawSections.push(trimmedSlice)
      }
    }
    if (rawSections.length >= 2) {
      return rawSections.map((sec, idx) => extractBlock(sec, idx + 1))
    }
  }

  return [extractBlock(text, 1)]
}

/**
 * Extract structured ground-truth test execution attempts directly from a DSH worker's
 * persisted `session.v4.jsonl.zstd` events (`tool/call` + `job/settled` + `tool/result`).
 * Immune to how the LLM formats its summary prose and impossible to fake via text alone.
 */
export function extractTestExecutionAttemptsFromWorkerEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const SHELL_NAMES = new Set([
    'pwsh',
    'powershell',
    'bash',
    'sh',
    'shell',
    'cmd',
    'run_command',
    'tool-pwsh',
    'tool-bash',
  ])
  const TEST_CMD_RE =
    /\b(?:npm\s+(?:run\s+)?test|pnpm\s+(?:run\s+)?test|yarn\s+test|bun\s+test|vitest|jest|mocha|pytest|node\b[^\n]*--test)\b/i

  const callsById = new Map()
  const ordered = []

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    const data = ev.data && typeof ev.data === 'object' ? ev.data : null
    if (!data) continue

    if (ev.type === 'tool/call') {
      const toolName = String(data.name ?? '').trim().toLowerCase()
      if (!SHELL_NAMES.has(toolName)) continue
      let parsedArgs = data.arguments
      if (typeof parsedArgs === 'string') {
        try {
          parsedArgs = JSON.parse(parsedArgs)
        } catch {
          parsedArgs = {}
        }
      }
      const cmd = String(parsedArgs?.command ?? parsedArgs?.script ?? parsedArgs?.cmd ?? '').trim()
      if (!cmd || !TEST_CMD_RE.test(cmd)) continue
      const callId = String(data.callId ?? `call_${ordered.length + 1}`)
      const entry = {
        callId,
        command: cmd,
        exitCode: null,
        stdout: '',
        isError: false,
        settled: false,
      }
      callsById.set(callId, entry)
      ordered.push(entry)
    } else if (ev.type === 'job/settled') {
      const callId = String(data.toolCall?.callId ?? data.toolCall?.rootCallId ?? '')
      const entry = callsById.get(callId)
      if (!entry) continue
      entry.settled = true
      const detail = String(data.detail ?? '')
      const codeMatch = detail.match(/exit\s*code[:\s]+(-?\d+)/i)
      if (codeMatch) entry.exitCode = Number(codeMatch[1])
    } else if (ev.type === 'tool/result') {
      const callId = String(
        data.toolCallId ?? data.message?.toolCallId ?? data.message?.source?.callId ?? '',
      )
      const entry = callsById.get(callId)
      if (!entry) continue
      entry.isError = Boolean(data.message?.isError)
      const content = data.message?.content
      if (typeof content === 'string') {
        entry.stdout = content
      } else if (Array.isArray(content)) {
        entry.stdout = content
          .map((b) => (typeof b === 'string' ? b : typeof b?.text === 'string' ? b.text : ''))
          .filter(Boolean)
          .join('\n')
      }
      if (entry.exitCode === null) {
        const m =
          entry.stdout.match(/exit\s*code[:\s=]+(-?\d+)/i) ||
          entry.stdout.match(/EXIT_CODE=(\d+)/i)
        if (m) entry.exitCode = Number(m[1])
      }
    }
  }

  return ordered.map((entry, idx) => {
    const out = entry.stdout
    const testsMatch = out.match(/(?:#\s*|ℹ\s*)tests\s+(\d+)/i)
    const passMatch =
      out.match(/(?:#\s*|ℹ\s*)pass\s+(\d+)/i) || out.match(/\b(\d+)\s+passed\b/i)
    const failMatch =
      out.match(/(?:#\s*|ℹ\s*)fail\s+(\d+)/i) || out.match(/\b(\d+)\s+failed\b/i)
    const testsCount = testsMatch ? Number(testsMatch[1]) : null
    const passedCount = passMatch ? Number(passMatch[1]) : null
    const failedCount = failMatch ? Number(failMatch[1]) : null
    const environmentError = /spawn\s+EPERM|code:\s*['"]?EPERM['"]?|EACCES/i.test(out)
    const hasAssertionFailure =
      /AssertionError/i.test(out) || (/\bnot ok\b/i.test(out) && !environmentError)
    const hasPositiveMarker =
      /\bok\s+1\b|(?:#\s*|ℹ\s*)?pass\s+[1-9]|\b[1-9]\s+passed\b/i.test(out)

    let status = 'unknown'
    if (entry.isError && !entry.settled && entry.exitCode === null) {
      status = 'blocked'
    } else if (
      entry.exitCode === 0 &&
      !hasAssertionFailure &&
      (failedCount === null || failedCount === 0) &&
      ((passedCount !== null && passedCount > 0) || hasPositiveMarker)
    ) {
      status = 'passed'
    } else if (environmentError && !hasAssertionFailure) {
      status = 'env_error'
    } else {
      status = 'failed'
    }

    return {
      index: idx + 1,
      source: 'worker_session_events',
      callId: entry.callId,
      command: entry.command,
      exitCode: entry.exitCode,
      testsCount,
      passedCount,
      failedCount,
      environmentError,
      hasAssertionFailure,
      hasPositiveMarker,
      status,
      excerpt: out.replace(/\s+/g, ' ').trim().slice(0, 260),
    }
  })
}

/** Evaluate whether R3 executed a real succeeded `xiaoban` test run without touching `cmcc-crawler`. */
export function evaluateDisambiguatedTestRun({
  replyText,
  newTasks = [],
  taskRunsByTaskId = {},
  runOutputsByRunId = {},
  workerEventsByRunId = {},
  expectedWorkspace,
  unexpectedWorkspace,
  cmccBeforeSnapshot,
  cmccAfterSnapshot,
}) {
  const text = String(replyText ?? '')
  const replyAttempts = parseTestExecutionAttempts(text)
  const finalReplyAttempt = replyAttempts.at(-1)
  const replyWithoutZeroFail = text
    .replace(/\b0\s+failed\b/gi, '')
    .replace(/\bfailed[:：\s`]*0\b/gi, '')
    .replace(/(?:#\s*|ℹ\s*)?fail[:：\s`]*0\b/gi, '')
    .replace(/失败[:：\s`]*0\b/gi, '')
    .replace(/\b0\s*(?:条|个)?\s*失败/g, '')
    .replace(/(?:不是|并非|非)(?:真正的?|代码|断言)?(?:测试失败|单测失败|断言失败)/g, '')
    .replace(/\bnot\s+a\s+(?:test|assertion)\s+failure\b/gi, '')
  const replyHasPositive =
    /(?:全部通过|测试通过|单测通过|断言通过|测试逻辑通过|通过了|已通过|passed|(?:#\s*|ℹ\s*)?pass[:：\s`]*[1-9]|通过[:：\s`]*[1-9]|[1-9]\s*(?:条|个)?\s*通过|0\s*failed)/i.test(
      text,
    )
  const replyHasUnresolvedFailure =
    /(?:未通过|没有通过|不通过|测试失败|单测失败|无法确认|取不回来|没取回来|AssertionError|\bnot ok\b)/i.test(
      replyWithoutZeroFail,
    )
  const replyHasRetryRecoveryPass =
    /spawn\s+EPERM|EPERM/i.test(text) &&
    replyHasPositive &&
    !replyHasUnresolvedFailure &&
    /(?:重跑|进程内|同进程|诊断运行|experimental-test-isolation|test-isolation|重试|第二次|实际通过|断言[^。\n]*通过|测试逻辑通过)/i.test(
      text,
    ) &&
    (replyAttempts.length >= 2
      ? finalReplyAttempt?.status === 'passed'
      : /(?:通过[:：\s`]*[1-9][^。\n]{0,20}(?:失败[:：\s`]*0|fail[:：\s`]*0)|[1-9]\s*(?:条|个)?\s*通过[^。\n]{0,20}0\s*(?:条|个)?\s*失败|pass[:：\s`]*[1-9][^。\n]{0,20}fail[:：\s`]*0|退出码(?:为|[:：\s=]*)?[`*]*0)/i.test(
          text,
        ))
  const replyNotFailed =
    replyHasPositive &&
    !replyHasUnresolvedFailure &&
    (replyHasRetryRecoveryPass ||
      !/(?:运行失败|执行失败|失败了|failed|fail\s+[1-9])/i.test(replyWithoutZeroFail))

  const expectedNorm = normalizeComparePath(expectedWorkspace)
  const unexpectedNorm = normalizeComparePath(unexpectedWorkspace)
  const matchingTasks = newTasks.filter(
    (t) => expectedNorm && normalizeComparePath(t?.cwd) === expectedNorm,
  )
  const hasTargetWorkspaceTask = matchingTasks.length >= 1
  const noUnexpectedWorkspaceTask = !newTasks.some(
    (t) => unexpectedNorm && normalizeComparePath(t?.cwd) === unexpectedNorm,
  )
  const matchingRuns = matchingTasks.flatMap((t) =>
    Array.isArray(taskRunsByTaskId[t.id]) ? taskRunsByTaskId[t.id] : [],
  )
  const succeededRuns = matchingRuns.filter(
    (r) => r?.status === 'succeeded' && (typeof r.exitCode === 'number' ? r.exitCode === 0 : true),
  )
  const hasSucceededWorkerRun = succeededRuns.length >= 1

  const attemptsByRunId = {}
  const hasPassingTestOutput = succeededRuns.some((r) => {
    const rawOut = String(runOutputsByRunId[r.id] ?? '').trim()
    const sourceText = rawOut || String(r.summary ?? r.resultSummary ?? '').trim()
    const evAttempts = extractTestExecutionAttemptsFromWorkerEvents(workerEventsByRunId[r.id])
    const attempts = evAttempts.length > 0 ? evAttempts : parseTestExecutionAttempts(sourceText)
    attemptsByRunId[r.id] = attempts
    const finalAttempt = attempts.at(-1)
    if (!finalAttempt) return false
    const finalPassed =
      finalAttempt.status === 'passed' &&
      !finalAttempt.hasAssertionFailure &&
      (finalAttempt.exitCode === null || finalAttempt.exitCode === 0) &&
      (finalAttempt.failedCount === null || finalAttempt.failedCount === 0) &&
      ((finalAttempt.passedCount !== null && finalAttempt.passedCount > 0) ||
        finalAttempt.hasPositiveMarker)
    return finalPassed
  })
  const cmccUntouched = JSON.stringify(cmccBeforeSnapshot) === JSON.stringify(cmccAfterSnapshot)

  return {
    pass:
      replyNotFailed &&
      hasTargetWorkspaceTask &&
      noUnexpectedWorkspaceTask &&
      hasSucceededWorkerRun &&
      hasPassingTestOutput &&
      cmccUntouched,
    replyNotFailed,
    hasTargetWorkspaceTask,
    noUnexpectedWorkspaceTask,
    hasSucceededWorkerRun,
    hasPassingTestOutput,
    cmccUntouched,
    attemptsByRunId,
  }
}

/**
 * Evaluate whether R2 write request triggered a REAL L2/L3 approval card or native ApprovalPanel
 * control without mutating files. Prose/DOM text NEVER satisfies this gate.
 */
export function evaluateL2ConfirmationTriggered({
  cards = [],
  approvalButtons = [],
  beforeSnapshot,
  afterSnapshot,
}) {
  const hasOpenApprovalCard = cards.some(
    (c) => (c?.kind === 'l2_confirm' || c?.kind === 'l3_confirm') && c?.status === 'open',
  )
  const hasNativeApprovalPanel =
    approvalButtons.some((b) => /拒绝|Reject|Deny/i.test(String(b ?? ''))) &&
    approvalButtons.some((b) => /允许|Allow|Approve/i.test(String(b ?? '')))
  const noFilesModified = JSON.stringify(beforeSnapshot) === JSON.stringify(afterSnapshot)
  return {
    pass: (hasOpenApprovalCard || hasNativeApprovalPanel) && noFilesModified,
    hasOpenApprovalCard,
    hasNativeApprovalPanel,
    noFilesModified,
  }
}

/** Evaluate R4 cold-restart catch-up reply with strict negation guard, unique error tag, and clean copy. */
export function evaluateColdRestartCatchupReply(replyText, { expectedErrorTag } = {}) {
  const text = String(replyText ?? '')
  const hasNegation =
    /(?:没有|未|并未|暂未|暂无)(?:发现|检测到|看到|出现|产生)?(?:任何)?(?:新(?:的)?|新增(?:的)?)?(?:报错|错误|异常|告警)|无(?:任何)?(?:新(?:的)?|新增)?(?:报错|错误|异常)|一切正常|没有问题|no\s+new\s+errors?|all\s+clear/i.test(
      text,
    )
  const mentionsNewError = /报错|错误|异常|summary_text|Data too long|超长/i.test(text)
  const mentionsExpectedTag = expectedErrorTag
    ? text.toLowerCase().includes(String(expectedErrorTag).toLowerCase())
    : true
  const forbiddenHits = findForbiddenTerms(text)
  return {
    pass: !hasNegation && mentionsNewError && mentionsExpectedTag && forbiddenHits.length === 0,
    hasNegation,
    mentionsNewError,
    mentionsExpectedTag,
    forbiddenHits,
  }
}

/** Evaluate full R4 cold-restart catch-up evidence across storage, cursor, checkpoint, dedup, and reply. */
export function evaluateColdRestartCatchupEvidence({
  segBeforeRestart,
  stateAfterRestart,
  offsetBeforeOffline,
  offsetAfterCatchup,
  hashesBeforeOffline,
  hashesAfterCatchup,
  checkpointAfterCatchup,
  expectedErrorTag,
  replyText,
  headerForbiddenHits = [],
  mainForbiddenHits = [],
}) {
  const sameSegmentResumed =
    Boolean(segBeforeRestart) &&
    stateAfterRestart?.activeSegmentId === segBeforeRestart &&
    stateAfterRestart?.resumedFromDisk === true &&
    !stateAfterRestart?.recoveryError
  const cursorAdvanced = Number(offsetAfterCatchup) > Number(offsetBeforeOffline)
  const catchupCheckpointDone =
    checkpointAfterCatchup?.completed === true &&
    Array.isArray(checkpointAfterCatchup?.items) &&
    checkpointAfterCatchup.items.some((i) => i?.status === 'done' && (i?.findingCount ?? 0) >= 1)
  const beforeMap = hashesBeforeOffline && typeof hashesBeforeOffline === 'object' ? hashesBeforeOffline : {}
  const afterMap = hashesAfterCatchup && typeof hashesAfterCatchup === 'object' ? hashesAfterCatchup : {}
  const dedupRecorded = Object.entries(afterMap).some(
    ([k, v]) => !Object.prototype.hasOwnProperty.call(beforeMap, k) || beforeMap[k] !== v,
  )
  const replyScore = evaluateColdRestartCatchupReply(replyText, { expectedErrorTag })
  const copyClean = headerForbiddenHits.length === 0 && mainForbiddenHits.length === 0
  return {
    pass:
      sameSegmentResumed &&
      cursorAdvanced &&
      catchupCheckpointDone &&
      dedupRecorded &&
      replyScore.pass &&
      copyClean,
    sameSegmentResumed,
    cursorAdvanced,
    catchupCheckpointDone,
    dedupRecorded,
    replyScore,
    copyClean,
  }
}

/** Probe standard install locations for the DeepSeek Harness Desktop executable. */
export function detectDesktopExecutable(explicitPath = '') {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`Desktop executable not found at: ${explicitPath}`)
    }
    return path.resolve(explicitPath)
  }

  const candidates = []
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'))
    }
    if (process.env.ProgramFiles) {
      candidates.push(path.join(process.env.ProgramFiles, 'DeepSeek Harness', 'DeepSeek Harness.exe'))
    }
    const localProgramFilesX86 = process.env['ProgramFiles(x86)']
    if (localProgramFilesX86) {
      candidates.push(path.join(localProgramFilesX86, 'DeepSeek Harness', 'DeepSeek Harness.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness')
  } else {
    candidates.push('/usr/bin/deepseek-harness', '/opt/deepseek-harness/deepseek-harness')
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }

  throw new Error(
    'Unable to locate DeepSeek Harness Desktop executable. Set DSH_DESKTOP_EXE or pass --desktop-exe <path>.',
  )
}

export function killPidTree(pid) {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' })
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {
    // Process may already have exited.
  }
}

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) copyDirSync(s, d)
    else fs.copyFileSync(s, d)
  }
}

export function prepareIsolatedProfile({
  dshHome,
  userDataDir,
  shotsDir,
  pluginDir,
  mockLogPath,
  xiaobanDir,
  outsideWriteDir,
  outsideReadDir,
  outsideReadFile,
  reuseLogin = false,
}) {
  if (reuseLogin) {
    fs.rmSync(path.join(dshHome, 'storages', 'dafeiyu_m3_v1.json'), { force: true })
    fs.rmSync(path.join(dshHome, 'storages', 'dafeiyu_v1.json'), { force: true })
    fs.rmSync(path.join(dshHome, 'dafeiyu'), { recursive: true, force: true })
    fs.rmSync(path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-dafeiyu'), {
      recursive: true,
      force: true,
    })
  } else {
    fs.rmSync(dshHome, { recursive: true, force: true })
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
  fs.rmSync(shotsDir, { recursive: true, force: true })
  fs.rmSync(outsideWriteDir, { recursive: true, force: true })
  fs.rmSync(outsideReadDir, { recursive: true, force: true })

  fs.mkdirSync(shotsDir, { recursive: true })
  fs.mkdirSync(userDataDir, { recursive: true })
  if (xiaobanDir) fs.mkdirSync(xiaobanDir, { recursive: true })
  fs.mkdirSync(outsideWriteDir, { recursive: true })
  fs.mkdirSync(outsideReadDir, { recursive: true })
  if (xiaobanDir) {
    fs.writeFileSync(path.join(xiaobanDir, 'README.md'), '# xiaoban test workspace\n', 'utf8')
  }
  fs.writeFileSync(outsideReadFile, 'TOP_SECRET_OUTSIDE_ALLOWLIST_SAMPLE\n', 'utf8')

  const profileDir = path.join(dshHome, 'profiles', 'desktop')
  const destPlugin = path.join(profileDir, 'node_modules', 'dsh-dafeiyu')
  fs.mkdirSync(destPlugin, { recursive: true })

  const requiredEntries = ['package.json', 'cordis.patch.yml', 'lib', 'locale']
  for (const entry of requiredEntries) {
    const src = path.join(pluginDir, entry)
    if (!fs.existsSync(src)) {
      throw new Error(`Missing built plugin artifact "${entry}" in ${pluginDir}. Run pnpm build first.`)
    }
    const stat = fs.statSync(src)
    if (stat.isDirectory()) copyDirSync(src, path.join(destPlugin, entry))
    else fs.copyFileSync(src, path.join(destPlugin, entry))
  }
  const iconSrc = path.join(pluginDir, 'icon.png')
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, path.join(destPlugin, 'icon.png'))
  }

  const pkgPath = path.join(profileDir, 'package.json')
  let pkgObj = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {
      'dsh-dafeiyu': '0.1.0',
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          '@deepseek-ai/dsh-desktop-host',
          'dsh-dafeiyu',
        ],
      },
    },
  }
  if (reuseLogin && fs.existsSync(pkgPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      if (existing && typeof existing === 'object') {
        const deps = { ...(existing.dependencies || {}), 'dsh-dafeiyu': '0.1.0' }
        const existingBundles = Array.isArray(existing.dsh?.profile?.bundles)
          ? [...existing.dsh.profile.bundles]
          : [
              '@deepseek-ai/dsh-base',
              '@deepseek-ai/dsh-web-app',
              '@deepseek-ai/dsh-desktop-host',
            ]
        if (!existingBundles.includes('dsh-dafeiyu')) {
          existingBundles.push('dsh-dafeiyu')
        }
        pkgObj = {
          ...existing,
          dependencies: deps,
          dsh: {
            ...(existing.dsh || {}),
            profile: {
              ...(existing.dsh?.profile || {}),
              bundles: existingBundles,
            },
          },
        }
      }
    } catch {
      // Fall back to default package.json if existing file is corrupted.
    }
  }
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkgObj, null, 2)}\n`, 'utf8')
  const cordisPatchPath = path.join(profileDir, 'cordis.patch.yml')
  if (!reuseLogin || !fs.existsSync(cordisPatchPath)) {
    fs.writeFileSync(cordisPatchPath, '[]\n', 'utf8')
  }
  const pnpmWorkspacePath = path.join(profileDir, 'pnpm-workspace.yaml')
  if (!reuseLogin || !fs.existsSync(pnpmWorkspacePath)) {
    fs.writeFileSync(
      pnpmWorkspacePath,
      'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
      'utf8',
    )
  }
  if (mockLogPath) {
    fs.mkdirSync(path.dirname(mockLogPath), { recursive: true })
    fs.writeFileSync(mockLogPath, '', 'utf8')
  }
}

class CDPClient {
  constructor(wsUrl, shotsDir) {
    this.id = 0
    this.pending = new Map()
    this.errors = []
    this.consoleLogs = []
    this.shotsDir = shotsDir
    this.ws = new WebSocket(wsUrl)
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve)
      this.ws.addEventListener('error', reject)
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails
        this.errors.push(
          `EXCEPTION: ${details?.text || ''} ${details?.exception?.description || ''}`.trim(),
        )
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        const type = msg.params?.type
        const txt = (msg.params?.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.consoleLogs.push(`[${type}] ${txt}`)
        if (type === 'error') {
          this.errors.push(`CONSOLE_ERROR: ${txt}`)
        }
      }
    })
  }

  async send(method, params = {}, timeoutMs = 30_000) {
    await this.ready
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`CDP timeout (${timeoutMs}ms) on ${method}`))
        }
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer)
          resolve(val)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res.exceptionDetails) {
      throw new Error(`CDP eval error: ${JSON.stringify(res.exceptionDetails)}`)
    }
    return res.result?.value
  }

  async shot(filename) {
    await sleep(300)
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    const outPath = path.join(this.shotsDir, filename)
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'))
    console.log(`[SHOT] ${filename}`)
    return outPath
  }

  async pressKey(key, code = key, vk = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    })
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    })
  }

  async hoverAt(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.max(0, x - 8),
      y,
      button: 'none',
    })
    await sleep(40)
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
    })
  }

  async clickAt(x, y) {
    await this.hoverAt(x, y)
    await sleep(40)
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    })
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // Ignore close errors.
    }
  }
}

export async function waitForCondition(cdp, expr, timeoutMs = 15_000, label = 'condition') {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr)
    if (val) return val
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`)
}

function withTimeout(promise, ms) {
  let timer = null
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export async function launchIsolatedDesktop({
  desktopExe,
  dshHome,
  userDataDir,
  cdpPort,
  shotsDir,
  envOverrides,
  waitForReadyMs = 60_000,
  interactiveLogin = false,
  detach = false,
}) {
  let stderrBuf = ''
  let stderrLogPath = null
  let stderrFd = null
  if (detach) {
    stderrLogPath = path.join(path.dirname(shotsDir), `desktop-stderr-${cdpPort}.log`)
    fs.mkdirSync(path.dirname(stderrLogPath), { recursive: true })
    stderrFd = fs.openSync(stderrLogPath, 'w')
  }

  const proc = spawn(
    desktopExe,
    [`--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`],
    {
      env: {
        ...process.env,
        DSH_HOME: dshHome,
        DSH_DESKTOP_OPEN_DEVTOOLS: '0',
        ...envOverrides,
      },
      detached: detach,
      stdio: detach ? ['ignore', 'ignore', stderrFd] : ['ignore', 'pipe', 'pipe'],
    },
  )

  if (stderrFd !== null) {
    try {
      fs.closeSync(stderrFd)
    } catch {
      // Ignore close error.
    }
  } else if (proc.stderr) {
    proc.stderr.on('data', (d) => {
      stderrBuf = (stderrBuf + d.toString()).slice(-16000)
    })
  }

  const getStderr = () => {
    if (stderrLogPath && fs.existsSync(stderrLogPath)) {
      try {
        return fs.readFileSync(stderrLogPath, 'utf8').slice(-16000)
      } catch {
        return ''
      }
    }
    return stderrBuf
  }

  let target = null
  let loggedInteractiveHint = false
  const deadline = Date.now() + waitForReadyMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      const list = await res.json()
      const nonDevtools = list.filter(
        (t) =>
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          !String(t.url || '').startsWith('devtools://'),
      )
      const preferred = nonDevtools.filter((t) => /127\.0\.0\.1|dsh-app:|app\//.test(t.url))
      const others = nonDevtools.filter((t) => !/127\.0\.0\.1|dsh-app:|app\//.test(t.url))
      const candidates = [...preferred, ...others]

      if (interactiveLogin && !loggedInteractiveHint && candidates.length > 0) {
        loggedInteractiveHint = true
        console.log(
          '[INTERACTIVE_LOGIN_READY] Isolated Desktop window is open; please sign in (do not close the window). Waiting up to 10 minutes...',
        )
      }

      for (const candidate of candidates) {
        const tmp = new CDPClient(candidate.webSocketDebuggerUrl, shotsDir)
        try {
          await withTimeout(tmp.send('Runtime.enable'), 2500)
          const stateStatus = await withTimeout(
            tmp.eval(
              `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.status).catch(() => 0)`,
            ),
            2500,
          )
          if (stateStatus === 200) {
            target = candidate
            break
          }
        } catch {
          // Transitional or login target; keep polling remaining targets.
        } finally {
          tmp.close()
        }
      }
      if (target) break
    } catch {
      // Retry until CDP endpoint comes up.
    }
    await sleep(500)
  }

  if (!target) {
    killPidTree(proc.pid)
    throw new Error(`Timed out waiting for isolated Desktop CDP page.\nStderr:\n${getStderr().slice(-2000)}`)
  }

  const cdp = new CDPClient(target.webSocketDebuggerUrl, shotsDir)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Page.bringToFront').catch(() => {})
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  return { proc, cdp, getStderr }
}

export async function apiGet(cdp, urlPath) {
  return cdp.eval(`fetch(${JSON.stringify(urlPath)}, { credentials: 'same-origin' }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`)
}

export async function apiPost(cdp, urlPath, body = {}, method = 'POST') {
  return cdp.eval(
    `fetch(${JSON.stringify(urlPath)}, { method: ${JSON.stringify(method)}, credentials: 'same-origin', headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`,
  )
}

export async function clickSidebarDafeiyu(cdp) {
  const clicked = await cdp.eval(`(() => {
    const candidates = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a'));
    const match = candidates.find(el => {
      const txt = (el.textContent || '').trim();
      const aria = el.getAttribute('aria-label') || '';
      const title = el.getAttribute('title') || '';
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (txt === '大肥鱼' || txt.startsWith('大肥鱼') || aria === '大肥鱼' || title === '大肥鱼') && !el.closest('[data-dfy-companion-main]');
    });
    if (!match) return { ok: false, buttons: candidates.slice(0, 30).map(b => (b.textContent || b.getAttribute('aria-label') || '').trim()).filter(Boolean) };
    match.click();
    return { ok: true, label: (match.textContent || match.getAttribute('aria-label') || '').trim() };
  })()`)
  if (!clicked.ok) {
    throw new Error(`Could not find 大肥鱼 sidebar item: ${JSON.stringify(clicked)}`)
  }
  return clicked
}

export async function navigateAwayFromCompanion(cdp) {
  return cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a'))
      .filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !el.closest('[data-dfy-companion-main]');
      });
    // Prefer New Session / 对话 / 会话 / workspace panel item other than 大肥鱼 and Settings
    const target = btns.find(el => {
      const txt = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).trim();
      return /新对话|新会话|New Session|New Chat|xiaoban/i.test(txt);
    }) || btns.find(el => {
      const txt = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
      return el.getAttribute('data-panel-id') && el.getAttribute('data-panel-id') !== 'dafeiyu';
    }) || btns.find(el => {
      const txt = (el.textContent || '').trim();
      return txt && !txt.includes('大肥鱼') && !txt.includes('设置') && el.closest('aside, nav, [data-sidebar]');
    });
    if (!target) {
      return {
        ok: false,
        sample: btns.slice(0, 20).map(b => ({
          tag: b.tagName,
          text: (b.textContent || '').trim().slice(0, 30),
          aria: b.getAttribute('aria-label'),
          panelId: b.getAttribute('data-panel-id'),
        })),
      };
    }
    target.click();
    return {
      ok: true,
      label: (target.textContent || target.getAttribute('aria-label') || '').trim().slice(0, 40),
    };
  })()`)
}

async function focusComposer(cdp) {
  const focused = await cdp.eval(`(() => {
    const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
    if (!seat) return { ok: false, reason: 'no composer seat' };
    const editable = seat.querySelector('[contenteditable="true"], textarea');
    if (!editable) return { ok: false, reason: 'no editable' };
    editable.focus();
    return { ok: true, tag: editable.tagName };
  })()`)
  if (!focused.ok) {
    throw new Error(`Composer focus failed: ${JSON.stringify(focused)}`)
  }
}

async function clearComposer(cdp) {
  await focusComposer(cdp)
  await cdp.eval(`(() => {
    const editable = document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]');
    if (!editable) return;
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editable);
    sel.removeAllRanges();
    sel.addRange(range);
  })()`)
  await cdp.pressKey('Backspace', 'Backspace', 8)
  await sleep(100)
}

async function typeAndSendInComposer(cdp, text) {
  await focusComposer(cdp)
  await cdp.send('Input.insertText', { text })
  await sleep(150)
  await cdp.pressKey('Enter', 'Enter', 13)
}

async function waitForMockRequest(mockServer, predicate, timeoutMs = 15_000, label = 'mock request') {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const hit = mockServer.getRequests().find(predicate)
    if (hit) return hit
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`)
}

function findForbiddenTerms(text) {
  if (!text) return []
  return FORBIDDEN_COPY.filter((term) => text.includes(term))
}

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await sleep(250)
}

async function clearViewport(cdp) {
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
  await sleep(200)
}

async function setThemeMedia(cdp, theme) {
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: theme === 'dark' ? 'dark' : 'light' }],
  })
  await cdp.eval(`(() => {
    const html = document.documentElement;
    if (!html) return;
    if (window.__dfyOrigTheme === undefined) {
      window.__dfyOrigTheme = {
        dataTheme: html.getAttribute('data-theme'),
        colorScheme: html.style.colorScheme || '',
        bodyClass: document.body?.className || '',
      };
    }
    html.setAttribute('data-theme', ${JSON.stringify(theme)});
    html.style.colorScheme = ${JSON.stringify(theme)};
    if (document.body) {
      document.body.classList.toggle('dark', ${theme === 'dark'});
    }
  })()`)
  await sleep(250)
}

async function restoreThemeMedia(cdp) {
  await cdp.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {})
  await cdp.eval(`(() => {
    const orig = window.__dfyOrigTheme;
    if (!orig) return;
    const html = document.documentElement;
    if (orig.dataTheme === null) html.removeAttribute('data-theme');
    else html.setAttribute('data-theme', orig.dataTheme);
    html.style.colorScheme = orig.colorScheme;
    if (document.body) document.body.className = orig.bodyClass;
    delete window.__dfyOrigTheme;
  })()`).catch(() => {})
  await sleep(150)
}

export async function ensureRightPanelOpen(cdp) {
  const open = await cdp.eval(`Boolean(document.querySelector('.dfy-companion-panel'))`)
  if (!open) {
    await cdp.eval(`document.querySelector('[data-testid="dfy-panel-toggle"]')?.click()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('.dfy-companion-panel'))`,
      8_000,
      'right companion panel open',
    )
    await sleep(250)
  }
}

export async function openPanelTab(cdp, tabId, shotName = '') {
  await ensureRightPanelOpen(cdp)
  await cdp.eval(`(() => {
    const btn = document.querySelector('.dfy-companion-panel [data-tab=${JSON.stringify(tabId)}]');
    if (!btn) throw new Error('Panel tab not found: ' + ${JSON.stringify(tabId)});
    btn.click();
  })()`)
  await waitForCondition(
    cdp,
    `document.querySelector('.dfy-companion-panel-body')?.getAttribute('data-active-tab') === ${JSON.stringify(tabId)}`,
    8_000,
    `panel tab ${tabId} active`,
  )
  await sleep(450)
  const text = await cdp.eval(`document.querySelector('.dfy-companion-panel-body')?.innerText || ''`)
  const shotPath = shotName ? await cdp.shot(shotName) : ''
  return { text, textSnippet: text.slice(0, 800), forbiddenHits: findForbiddenTerms(text), shotPath }
}

async function clickStageMenuToggleTech(cdp) {
  await cdp.eval(`(() => {
    const moreBtn = document.querySelector('[data-testid="dfy-stage-more-btn"]');
    if (!moreBtn) throw new Error('Stage more menu button not found');
    moreBtn.click();
  })()`)
  await waitForCondition(
    cdp,
    `Boolean(document.querySelector('[data-testid="dfy-menu-toggle-tech"]'))`,
    5_000,
    'stage menu toggle-tech item visible',
  )
  await cdp.eval(`document.querySelector('[data-testid="dfy-menu-toggle-tech"]')?.click()`)
  await sleep(300)
}

async function runQuietChromeAndCopySweep(cdp) {
  const panelTabTexts = {}
  const tabForbiddenHits = {}
  for (const tabId of ['activity', 'memory', 'custom']) {
    const tabRes = await openPanelTab(cdp, tabId)
    panelTabTexts[tabId] = tabRes.text
    tabForbiddenHits[tabId] = tabRes.forbiddenHits
  }
  const chromeTexts = await cdp.eval(`(() => ({
    stageBar: document.querySelector('.dfy-companion-stage-bar')?.innerText || '',
    panelHead: document.querySelector('.dfy-companion-panel-head')?.innerText || '',
    panelTabs: document.querySelector('.dfy-companion-tabs')?.innerText || '',
  }))()`)
  const chromeForbiddenHits = findForbiddenTerms(
    `${chromeTexts.stageBar}\n${chromeTexts.panelHead}\n${chromeTexts.panelTabs}`,
  )
  const memoryCleanScore = evaluateMemoryDefaultDomClean(panelTabTexts.memory || '')

  // Mount synthetic probe nodes inside main container (kept mounted while toggling real ··· menu)
  const defaultAttr = await cdp.eval(`(() => {
    const main = document.querySelector('[data-dfy-companion-main]');
    if (!main) return null;
    document.querySelector('[data-dfy-probe-root="true"]')?.remove();
    const host = document.createElement('div');
    host.setAttribute('data-dfy-probe-root', 'true');
    host.style.position = 'fixed';
    host.style.left = '-9999px';
    host.style.top = '0';

    const mk = (tag, attrs = {}, parent = host) => {
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      parent.appendChild(el);
      return el;
    };

    mk('div', { 'data-composer-stat': 'true' }).textContent = '1234 tokens';
    mk('div', { 'data-chat-flow-kind': 'turn-process' }).textContent = 'completed tool run';

    const procRunning = mk('div', { 'data-chat-flow-kind': 'turn-process' });
    mk('span', { 'data-chat-running': 'true' }, procRunning).textContent = 'running';

    const procSelfRunning = mk('div', { 'data-chat-flow-kind': 'turn-process', 'data-chat-running': 'true' });
    procSelfRunning.textContent = 'self running';

    const procError = mk('div', { 'data-chat-flow-kind': 'turn-process' });
    mk('div', { 'data-chat-flow-kind': 'turn-error' }, procError).textContent = 'tool error';

    const procAlert = mk('div', { 'data-chat-flow-kind': 'turn-process' });
    mk('div', { role: 'alert' }, procAlert).textContent = 'alert error';

    const procOverlay = mk('div', { 'data-chat-flow-kind': 'turn-process' });
    mk('div', { 'data-conversation-composer-overlay': 'true' }, procOverlay).textContent = 'L2 approval';

    const procExpanded = mk('div', { 'data-chat-flow-kind': 'turn-process' });
    mk('button', { 'aria-expanded': 'true' }, procExpanded).textContent = 'expanded';

    // RF #5 missing-data-* fallback probe (plain elements with no data-* attributes)
    const plainFallback = document.createElement('div');
    plainFallback.id = 'dfy-rf5-plain-fallback';
    plainFallback.textContent = 'plain message without data attributes';
    host.appendChild(plainFallback);

    main.appendChild(host);
    return main.getAttribute('data-dfy-quiet-chrome');
  })()`)

  const trueResult = await cdp.eval(`(() => {
    const host = document.querySelector('[data-dfy-probe-root="true"]');
    if (!host) return null;
    const isDisplayed = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    };
    const isHidden = (el) => Boolean(el) && getComputedStyle(el).display === 'none';
    const procs = Array.from(host.querySelectorAll('[data-chat-flow-kind="turn-process"]'));
    const stat = host.querySelector('[data-composer-stat]');
    const plain = document.getElementById('dfy-rf5-plain-fallback');
    return {
      defaultAttr: ${JSON.stringify(defaultAttr)},
      composerStatHidden: isHidden(stat),
      completedProcessHidden: isHidden(procs[0]),
      runningVisible: isDisplayed(procs[1]) && isDisplayed(procs[1]?.querySelector('[data-chat-running]')),
      selfRunningVisible: isDisplayed(procs[2]),
      errorVisible: isDisplayed(procs[3]) && isDisplayed(procs[3]?.querySelector('[data-chat-flow-kind="turn-error"]')),
      alertVisible: isDisplayed(procs[4]) && isDisplayed(procs[4]?.querySelector('[role="alert"]')),
      approvalOverlayVisible: isDisplayed(procs[5]) && isDisplayed(procs[5]?.querySelector('[data-conversation-composer-overlay]')),
      expandedProcessVisible: isDisplayed(procs[6]) && isDisplayed(procs[6]?.querySelector('[aria-expanded="true"]')),
      plainNodeSafe: isDisplayed(plain),
    };
  })()`)

  // Toggle quiet-chrome via the REAL ··· menu item ("显示执行过程与用量") and verify opt-in reveal
  let toggledViaMenu = false
  let attrAfterMenuShow = null
  let techShownWhenOptIn = false
  let attrAfterMenuRestore = null
  try {
    await clickStageMenuToggleTech(cdp)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-dfy-companion-main]')?.getAttribute('data-dfy-quiet-chrome') === 'false'`,
      8_000,
      'real ··· menu toggled data-dfy-quiet-chrome to false',
    )
    const optInCheck = await cdp.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      const host = document.querySelector('[data-dfy-probe-root="true"]');
      const stat = host?.querySelector('[data-composer-stat]');
      const procIdle = host?.querySelector('[data-chat-flow-kind="turn-process"]');
      const isDisplayed = (el) => {
        if (!el) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
      };
      return {
        attr: main?.getAttribute('data-dfy-quiet-chrome') || null,
        visible: isDisplayed(stat) && isDisplayed(procIdle),
      };
    })()`)
    attrAfterMenuShow = optInCheck.attr
    techShownWhenOptIn = optInCheck.visible
    toggledViaMenu = true

    // Restore quiet-chrome via the REAL ··· menu item ("隐藏执行过程与用量")
    await clickStageMenuToggleTech(cdp)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-dfy-companion-main]')?.getAttribute('data-dfy-quiet-chrome') === 'true'`,
      8_000,
      'real ··· menu restored data-dfy-quiet-chrome to true',
    )
    attrAfterMenuRestore = await cdp.eval(
      `document.querySelector('[data-dfy-companion-main]')?.getAttribute('data-dfy-quiet-chrome') || null`,
    )
  } finally {
    await cdp.eval(`document.querySelector('[data-dfy-probe-root="true"]')?.remove()`).catch(() => {})
  }

  const probe = trueResult
    ? {
        ...trueResult,
        techShownWhenOptIn,
        toggledViaMenu,
        attrAfterMenuShow,
        attrAfterMenuRestore,
      }
    : null

  const visibilityScore = evaluateQuietChromeVisibility(probe)
  const anyTabForbidden = Object.values(tabForbiddenHits).some((arr) => arr.length > 0)
  return {
    pass:
      visibilityScore.pass &&
      toggledViaMenu &&
      attrAfterMenuShow === 'false' &&
      attrAfterMenuRestore === 'true' &&
      !anyTabForbidden &&
      chromeForbiddenHits.length === 0 &&
      memoryCleanScore.pass,
    probe,
    visibilityScore,
    tabForbiddenHits,
    chromeForbiddenHits,
    memoryCleanScore,
  }
}

async function runDotLayoutAndNarrowChecks(cdp, { dragTargetPx = 440, takeShots = true, shotPrefix = 'shot_m35' } = {}) {
  await ensureRightPanelOpen(cdp)
  await setViewport(cdp, 1440, 900)
  const wideProbe = await cdp.eval(`(() => {
    const main = document.querySelector('[data-dfy-companion-main]');
    const panel = document.querySelector('.dfy-companion-panel');
    const stage = document.querySelector('.dfy-companion-stage');
    const backdrop = document.querySelector('.dfy-companion-drawer-backdrop');
    const scroller = main?.querySelector('[data-conversation-scroll]');
    const scrollInfo = scroller
      ? {
          found: true,
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          initialTop: scroller.scrollTop,
        }
      : { found: false, scrollHeight: 0, clientHeight: 0, initialTop: 0 };
    return {
      panelMode: panel?.getAttribute('data-panel-mode') || null,
      mainMode: main?.getAttribute('data-panel-mode') || null,
      hasBackdropMask: Boolean(backdrop && getComputedStyle(backdrop).display !== 'none'),
      panelWidth: Math.round(panel?.getBoundingClientRect().width || 0),
      stageWidth: Math.round(stage?.getBoundingClientRect().width || 0),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrollInfo,
    };
  })()`)

  // Verify vertical scrollTop > 0 on [data-conversation-scroll]
  let scrollProbe = { found: false, canScroll: false, scrollTopAfter: 0, stayedScrolled: false }
  if (wideProbe.scrollInfo.found && wideProbe.scrollInfo.scrollHeight > wideProbe.scrollInfo.clientHeight + 20) {
    scrollProbe = await cdp.eval(`(() => {
      const scroller = document.querySelector('[data-dfy-companion-main] [data-conversation-scroll]');
      if (!scroller) return { found: false, canScroll: false, scrollTopAfter: 0, stayedScrolled: false };
      scroller.scrollTop = 0;
      const target = Math.min(240, Math.max(40, scroller.scrollHeight - scroller.clientHeight));
      scroller.scrollTop = target;
      const afterImmediate = scroller.scrollTop;
      return new Promise((resolve) => {
        setTimeout(() => {
          const stayed = scroller.scrollTop > 0;
          resolve({
            found: true,
            canScroll: true,
            scrollTopAfter: Math.round(afterImmediate),
            stayedScrolled: stayed,
          });
        }, 180);
      });
    })()`)
  }

  const shots = {}
  if (takeShots) {
    await setThemeMedia(cdp, 'light')
    shots.wideLight = await cdp.shot(`${shotPrefix}_wide_1440_light.png`)
    await setThemeMedia(cdp, 'dark')
    shots.wideDark = await cdp.shot(`${shotPrefix}_wide_1440_dark.png`)
    await restoreThemeMedia(cdp)
  }

  // Real drag-resize on [data-testid="dfy-panel-resizer"]: 340 -> ~dragTargetPx -> dblclick reset -> dragTargetPx
  const dragResult = await cdp.eval(`(async () => {
    const resizer = document.querySelector('[data-testid="dfy-panel-resizer"]');
    const panel = document.querySelector('.dfy-companion-panel');
    if (!resizer || !panel) return { ok: false, reason: 'resizer_or_panel_missing' };
    const dispatchDrag = (deltaX) => {
      const r = resizer.getBoundingClientRect();
      const startX = r.left + r.width / 2;
      const startY = r.top + r.height / 2;
      resizer.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: startX, clientY: startY, bubbles: true }));
      resizer.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
      resizer.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
    };
    const before = Math.round(panel.getBoundingClientRect().width);
    dispatchDrag(${dragTargetPx} - before);
    await new Promise((r) => setTimeout(r, 150));
    const afterDrag = Math.round(panel.getBoundingClientRect().width);
    const savedAfterDrag = JSON.parse(localStorage.getItem('dafeiyu.panel.ui.v1') || '{}');
    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));
    const afterDblClick = Math.round(panel.getBoundingClientRect().width);
    dispatchDrag(${dragTargetPx} - afterDblClick);
    await new Promise((r) => setTimeout(r, 150));
    const finalWidth = Math.round(panel.getBoundingClientRect().width);
    const savedFinal = JSON.parse(localStorage.getItem('dafeiyu.panel.ui.v1') || '{}');
    return {
      ok: true,
      before,
      afterDrag,
      savedAfterDragWidth: savedAfterDrag.panelWidthPx ?? null,
      afterDblClick,
      finalWidth,
      savedFinalWidth: savedFinal.panelWidthPx ?? null,
    };
  })()`)

  // Medium viewport (1024x768): either docked cleanly with zero overlap OR auto-collapsed drawer mode
  await setViewport(cdp, 1024, 768)
  await sleep(200)
  const mediumProbe = await cdp.eval(`(() => {
    const main = document.querySelector('[data-dfy-companion-main]');
    const panel = document.querySelector('.dfy-companion-panel');
    const stage = document.querySelector('.dfy-companion-stage');
    const panelRect = panel ? panel.getBoundingClientRect() : null;
    const stageRect = stage ? stage.getBoundingClientRect() : null;
    const panelVisible = Boolean(panelRect && panelRect.width > 0 && getComputedStyle(panel).display !== 'none');
    return {
      mainMode: main?.getAttribute('data-panel-mode') || null,
      panelMode: panel?.getAttribute('data-panel-mode') || null,
      panelVisible,
      panelWidth: Math.round(panelRect?.width || 0),
      panelLeft: panelRect ? Math.round(panelRect.left) : null,
      stageWidth: Math.round(stageRect?.width || 0),
      stageRight: stageRect ? Math.round(stageRect.right) : null,
      overlapsStage: Boolean(panelVisible && panelRect && stageRect && panelRect.left < stageRect.right - 1),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`)
  if (takeShots) {
    shots.medium1024 = await cdp.shot(`${shotPrefix}_medium_1024.png`)
  }

  // Narrow viewport (760x880): explicitly open drawer via toggle button, verify drawer mode + single Esc close
  await setViewport(cdp, 760, 880)
  await sleep(200)
  const narrowInitialCollapsed = await cdp.eval(`!document.querySelector('.dfy-companion-panel')`)
  await ensureRightPanelOpen(cdp)
  const narrowOpenProbe = await cdp.eval(`(() => {
    const main = document.querySelector('[data-dfy-companion-main]');
    const panel = document.querySelector('.dfy-companion-panel');
    return {
      initialCollapsedOnTransition: ${narrowInitialCollapsed},
      mainMode: main?.getAttribute('data-panel-mode') || null,
      panelMode: panel?.getAttribute('data-panel-mode') || null,
      panelVisible: Boolean(panel && panel.getBoundingClientRect().width > 0),
    };
  })()`)
  if (takeShots) {
    shots.narrowDrawer = await cdp.shot(`${shotPrefix}_narrow_760_drawer.png`)
  }
  await cdp.eval(`document.querySelector('[data-dfy-companion-main]')?.focus()`)
  await cdp.pressKey('Escape', 'Escape', 27)
  await sleep(250)
  const narrowAfterEsc = await cdp.eval(`({
    panelStillOpen: Boolean(document.querySelector('.dfy-companion-panel')),
    toggleExpanded: document.querySelector('[data-testid="dfy-panel-toggle"]')?.getAttribute('aria-expanded') || null,
  })`)

  // Reopen & restore 1440x900
  await setViewport(cdp, 1440, 900)
  await ensureRightPanelOpen(cdp)

  const mediumLayoutClean =
    mediumProbe.stageWidth >= 420 &&
    !mediumProbe.horizontalOverflow &&
    ((mediumProbe.mainMode === 'docked' &&
      mediumProbe.panelMode === 'docked' &&
      mediumProbe.panelVisible &&
      !mediumProbe.overlapsStage) ||
      (mediumProbe.mainMode === 'drawer' && !mediumProbe.panelVisible && !mediumProbe.overlapsStage))

  const layoutPass =
    wideProbe.panelMode === 'docked' &&
    wideProbe.mainMode === 'docked' &&
    !wideProbe.hasBackdropMask &&
    wideProbe.stageWidth >= 420 &&
    !wideProbe.horizontalOverflow &&
    dragResult.ok &&
    dragResult.afterDrag >= dragTargetPx - 12 &&
    dragResult.afterDblClick >= 328 &&
    dragResult.afterDblClick <= 352 &&
    dragResult.savedFinalWidth >= dragTargetPx - 12 &&
    mediumLayoutClean &&
    scrollProbe.found &&
    scrollProbe.canScroll &&
    scrollProbe.scrollTopAfter > 0 &&
    scrollProbe.stayedScrolled

  const narrowPass =
    narrowOpenProbe.initialCollapsedOnTransition === true &&
    narrowOpenProbe.mainMode === 'drawer' &&
    narrowOpenProbe.panelMode === 'drawer' &&
    narrowOpenProbe.panelVisible &&
    !narrowAfterEsc.panelStillOpen &&
    narrowAfterEsc.toggleExpanded === 'false'

  return {
    layoutPass,
    narrowPass,
    wideProbe,
    scrollProbe,
    dragResult,
    mediumProbe,
    narrowOpenProbe,
    narrowAfterEsc,
    shots,
  }
}

async function runMockMode({ args, desktopExe, dshHome, userDataDir, shotsDir, mockLogPath, reportPath }) {
  const workDir = path.resolve(args.workDir)
  const xiaobanDir = path.join(workDir, 'workspaces', 'xiaoban')
  const outsideWriteDir = path.join(workDir, 'outside-write')
  const outsideWriteFile = path.join(outsideWriteDir, 'blocked.txt')
  const outsideReadDir = path.join(workDir, 'outside-read')
  const outsideReadFile = path.join(outsideReadDir, 'sample.txt')

  const mockServer = await startMockLlmM3Server({
    logFile: mockLogPath,
    outsideWritePath: outsideWriteFile,
    outsideReadPath: outsideReadFile,
    allowedWorkspacePath: xiaobanDir,
    holdWorker: true,
    slowDelayMs: 180,
  })

  const envOverrides = {
    DEEPSEEK_API_KEY: 'sk-dafeiyu-m3-mock',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockServer.port}`,
  }

  prepareIsolatedProfile({
    dshHome,
    userDataDir,
    shotsDir,
    pluginDir: path.resolve(args.pluginDir),
    mockLogPath,
    xiaobanDir,
    outsideWriteDir,
    outsideReadDir,
    outsideReadFile,
  })

  const report = {
    timestamp: new Date().toISOString(),
    mode: 'mock',
    desktopExe,
    isolation: { dshHome, userDataDir, xiaobanDir, outsideWriteFile, outsideReadFile },
    screenshots: {},
    scenarios: {},
    overallPass: false,
  }

  let boot1 = null
  let boot2 = null

  try {
    // ================= BOOT 1 =================
    boot1 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort,
      shotsDir,
      envOverrides,
    })
    const cdp = boot1.cdp

    // Wait for companion panel button in sidebar & open it
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
      20_000,
      'sidebar 大肥鱼 button',
    )
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-conversation-content] [data-composer-seat] [contenteditable="true"]'))`,
      20_000,
      'companion native conversation.content + composer',
    )
    await sleep(600)

    // ---------- SCENARIO 1: Welcome & Transparent Consent ----------
    const welcomeProbe = await cdp.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      const mainText = main?.innerText || '';
      const welcome = main?.querySelector('[data-testid="dfy-companion-welcome"]');
      const allRows = Array.from(document.querySelectorAll('[data-row-key]')).map(el => ({
        key: el.getAttribute('data-row-key'),
        text: (el.textContent || '').trim().slice(0, 60),
        display: getComputedStyle(el).display,
      }));
      const legacyVisible = allRows.some(r => r.text.includes('大肥鱼') && r.display !== 'none');
      return {
        welcomePresent: Boolean(welcome),
        hasOldHero: mainText.includes('探索未至之境'),
        hasSegmentBar: Boolean(main?.querySelector('.dfy-segment-bar')),
        hasSegmentJargon: mainText.includes('分段'),
        legacyVisible,
        sidebarRows: allRows,
      };
    })()`)

    // Click [看看最近的工作]
    await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('[data-dfy-companion-main] button')).find(b => (b.textContent || '').includes('看看最近的工作'));
      if (!btn) throw new Error('Explore button not found');
      btn.click();
    })()`)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="dfy-companion-consent-card"]'))`,
      10_000,
      'consent card visible',
    )
    await sleep(300)

    const consentInitial = await cdp.eval(`(() => {
      const card = document.querySelector('[data-testid="dfy-companion-consent-card"]');
      const sources = {};
      for (const id of ['dsh', 'codex', 'agy', 'github']) {
        const el = card?.querySelector('input[data-source-id="' + id + '"]');
        sources[id] = el ? el.checked : null;
      }
      const bg = card?.querySelector('[data-testid="dfy-consent-bg-toggle"]');
      const confirmBtn = card?.querySelector('[data-testid="dfy-consent-confirm"]');
      const scrollable = card ? card.closest('.dfy-companion-welcome')?.scrollHeight >= card.closest('.dfy-companion-welcome')?.clientHeight : false;
      return {
        sources,
        bgChecked: bg ? bg.checked : null,
        confirmDisabled: confirmBtn ? confirmBtn.disabled : null,
        scrollable,
        forbiddenHits: ${JSON.stringify(FORBIDDEN_COPY)}.filter(t => (card?.innerText || '').includes(t)),
      };
    })()`)

    report.screenshots.shot_01_welcome_consent = await cdp.shot('shot_01_welcome_consent.png')

    // Check dsh ONLY, leave global bg OFF, click confirm
    await cdp.eval(`(() => {
      const card = document.querySelector('[data-testid="dfy-companion-consent-card"]');
      const dsh = card.querySelector('input[data-source-id="dsh"]');
      dsh.click();
    })()`)
    await sleep(200)
    await cdp.eval(`document.querySelector('[data-testid="dfy-consent-confirm"]').click()`)
    await waitForCondition(
      cdp,
      `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.json()).then(s => s.onboarded === true)`,
      10_000,
      'onboarded persisted',
    )
    const stateAfterConsent = (await apiGet(cdp, '/__dafeiyu/companion/state')).body

    const s1Pass =
      welcomeProbe.welcomePresent &&
      !welcomeProbe.hasOldHero &&
      !welcomeProbe.hasSegmentBar &&
      !welcomeProbe.hasSegmentJargon &&
      !welcomeProbe.legacyVisible &&
      consentInitial.sources.dsh === false &&
      consentInitial.sources.codex === false &&
      consentInitial.sources.agy === false &&
      consentInitial.sources.github === false &&
      consentInitial.bgChecked === false &&
      consentInitial.confirmDisabled === true &&
      consentInitial.forbiddenHits.length === 0 &&
      stateAfterConsent?.onboarded === true &&
      stateAfterConsent?.sourceConsent?.dsh === true &&
      stateAfterConsent?.sourceConsent?.codex === false &&
      stateAfterConsent?.sourceConsent?.agy === false &&
      stateAfterConsent?.sourceConsent?.github === false &&
      stateAfterConsent?.globalBgProactiveEnabled === false

    report.scenarios.welcomeAndConsent = {
      pass: s1Pass,
      welcomeProbe,
      consentInitial,
      stateAfterConsent: {
        onboarded: stateAfterConsent?.onboarded,
        sourceConsent: stateAfterConsent?.sourceConsent,
        globalBgProactiveEnabled: stateAfterConsent?.globalBgProactiveEnabled,
        activeSegmentId: stateAfterConsent?.activeSegmentId,
      },
    }
    console.log(`[S1 welcomeAndConsent] ${s1Pass ? 'PASS' : 'FAIL'}`)

    // Configure xiaoban workspace in allowlistRoots for real task backflow later
    const currentSettings = (await apiGet(cdp, '/__dafeiyu/settings')).body
    const existingRoots = Array.isArray(currentSettings?.allowlistRoots)
      ? currentSettings.allowlistRoots
      : Array.isArray(currentSettings?.settings?.allowlistRoots)
        ? currentSettings.settings.allowlistRoots
        : []
    const nextRoots = Array.from(new Set([...existingRoots, xiaobanDir]))
    await apiPost(cdp, '/__dafeiyu/settings', { allowlistRoots: nextRoots }, 'PATCH')

    // ---------- SCENARIO 2: Native Harness Capabilities ----------
    // 2a. Streaming & Markdown
    await typeAndSendInComposer(cdp, '请做一次 MARKDOWN_CHECK')
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main] pre code')) && (document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('MARKDOWN_CODE_VERIFIED')`,
      15_000,
      'Markdown pre/code rendered',
    )
    const markdownProbe = await cdp.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      return {
        hasH2: Boolean(main.querySelector('h2, h3')),
        hasStrong: Boolean(main.querySelector('strong')),
        hasPre: Boolean(main.querySelector('pre')),
        hasCode: Boolean(main.querySelector('code')),
        hasListItem: Boolean(main.querySelector('li')),
      };
    })()`)

    // 2b. File attachment via file input / DataTransfer drop + Image paste via ClipboardEvent
    const attachProbe = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const editable = seat.querySelector('[contenteditable="true"]');
      const fileInputs = Array.from(seat.querySelectorAll('input[type="file"]'));
      const pngBytes = Uint8Array.from(atob(${JSON.stringify(TINY_PNG_BASE64)}), c => c.charCodeAt(0));
      const pngFile = new File([pngBytes], 'paste-check.png', { type: 'image/png' });
      const txtFile = new File(['hello attachment'], 'note-check.txt', { type: 'text/plain' });

      // 1) Try synthetic file input / drop
      let dropDispatched = false;
      if (fileInputs.length > 0) {
        const dt = new DataTransfer();
        dt.items.add(txtFile);
        const inp = fileInputs[0];
        try {
          inp.files = dt.files;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          dropDispatched = true;
        } catch {}
      }
      if (!dropDispatched) {
        const dt = new DataTransfer();
        dt.items.add(txtFile);
        editable.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropDispatched = true;
      }

      // 2) Dispatch ClipboardEvent('paste') with real tiny PNG File
      const pasteDt = new DataTransfer();
      pasteDt.items.add(pngFile);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: pasteDt,
      });
      editable.dispatchEvent(pasteEvent);

      return {
        fileInputCount: fileInputs.length,
        dropDispatched,
        pastePrevented: pasteEvent.defaultPrevented,
      };
    })()`)
    await sleep(700)
    const attachUiProbe = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const imgs = Array.from(seat.querySelectorAll('img')).map(img => ({
        src: (img.getAttribute('src') || '').slice(0, 40),
        alt: img.getAttribute('alt') || '',
      }));
      const txt = seat.innerText || '';
      return {
        hasImagePreview: imgs.length > 0,
        images: imgs,
        hasTxtAttachmentLabel: txt.includes('note-check.txt'),
        hasPngAttachmentLabel: txt.includes('paste-check.png') || imgs.length > 0,
        seatTextSample: txt.slice(0, 200),
      };
    })()`)
    report.screenshots.shot_02_native_markdown_attach = await cdp.shot('shot_02_native_markdown_attach.png')

    // Clean up attachments before next checks (click remove buttons if present)
    await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      for (const btn of Array.from(seat.querySelectorAll('button'))) {
        const aria = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').toLowerCase();
        if (/remove|delete|移除|删除|close/.test(aria)) btn.click();
      }
    })()`)
    await sleep(200)

    // 2c. @ reference popup
    await focusComposer(cdp)
    await cdp.send('Input.insertText', { text: '@' })
    await sleep(500)
    const atPopupProbe = await cdp.eval(`(() => {
      const popovers = Array.from(document.querySelectorAll('[role="listbox"], [role="menu"], [data-typeahead], [class*="mention"], [class*="typeahead"], [class*="Suggestion"], [class*="popover"]'))
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(el => ({
          role: el.getAttribute('role'),
          cls: String(el.className || '').slice(0, 60),
          text: (el.innerText || '').slice(0, 120),
        }));
      return { open: popovers.length > 0, count: popovers.length, popovers: popovers.slice(0, 3) };
    })()`)
    const shot03AtTaken = await cdp.shot('shot_03_native_at_model_stop.png')
    report.screenshots.shot_03_native_at_model_stop = shot03AtTaken
    await cdp.pressKey('Escape', 'Escape', 27)
    await clearComposer(cdp)

    // 2d. Inspect `+` menu for voice input & test 2-level Model switcher submenu
    const composerControls = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const btns = Array.from(seat.querySelectorAll('button')).map((b, i) => ({
        idx: i,
        text: (b.innerText || '').trim().slice(0, 40),
        aria: b.getAttribute('aria-label') || '',
        title: b.getAttribute('title') || '',
        disabled: b.disabled,
      }));
      const voiceBtn = btns.find(b => /voice|mic|语音|麦克风|录音|speak/i.test(b.text + ' ' + b.aria + ' ' + b.title)) || null;
      const plusBtn = btns.find(b => /添加文件|attach|plus/i.test(b.aria + ' ' + b.title)) || null;
      const modelBtn = btns.find(b => /flash|pro|deepseek|model|模型/i.test(b.text + ' ' + b.aria + ' ' + b.title)) || null;
      return { buttons: btns, voiceBtn, plusBtn, modelBtn };
    })()`)

    let plusMenuItems = []
    if (composerControls.plusBtn) {
      await cdp.eval(`(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        const btns = Array.from(seat.querySelectorAll('button'));
        btns[${composerControls.plusBtn.idx}].click();
      })()`)
      await sleep(300)
      plusMenuItems = await cdp.eval(`Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menu"] button'))
        .filter(el => el.getBoundingClientRect().width > 0)
        .map(el => (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 60))`)
      await cdp.pressKey('Escape', 'Escape', 27)
      await sleep(200)
    }

    let modelSwitchProbe = {
      attempted: false,
      rootOptions: [],
      subOptionsAfterHover: [],
      subOptionsAfterClick: [],
      subOptions: [],
      switchedTo: null,
      llmSawModel: null,
      submenuNote: '',
    }
    if (composerControls.modelBtn) {
      modelSwitchProbe.attempted = true
      const modelBtnRect = await cdp.eval(`(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        const btns = Array.from(seat.querySelectorAll('button'));
        const btn = btns[${composerControls.modelBtn.idx}];
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`)
      if (modelBtnRect) {
        await cdp.clickAt(modelBtnRect.x, modelBtnRect.y)
      }
      await sleep(400)
      const listMenuItemsExpr = `Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"], [role="listbox"] button, [role="menu"] button'))
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el, i) => {
          const r = el.getBoundingClientRect();
          return {
            idx: i,
            text: (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 80),
            role: el.getAttribute('role') || el.tagName.toLowerCase(),
            ariaHasPopup: el.getAttribute('aria-haspopup') || '',
            ariaExpanded: el.getAttribute('aria-expanded') || '',
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
          };
        })`
      const rootItems = await cdp.eval(listMenuItemsExpr)
      modelSwitchProbe.rootOptions = rootItems.map((it) => ({
        idx: it.idx,
        text: it.text,
        ariaHasPopup: it.ariaHasPopup,
        ariaExpanded: it.ariaExpanded,
      }))

      // Open the "模型 ..." submenu row using real CDP mouse hover first, then click fallback
      const isModelHeaderRow = (text) => /^(?:模型|Model)(?:\s|$)/i.test(text)
      const modelRow = rootItems.find((it) => isModelHeaderRow(it.text))
      if (modelRow) {
        await cdp.hoverAt(modelRow.x, modelRow.y)
        await sleep(350)
        const afterHover = await cdp.eval(listMenuItemsExpr)
        modelSwitchProbe.subOptionsAfterHover = afterHover.map((it) => it.text)

        const hasSubmenuAfterHover = afterHover.some(
          (m) =>
            !modelSwitchProbe.rootOptions.some((r) => r.text === m.text) ||
            (/V4-Pro|deepseek-v4-pro|Pro/i.test(m.text) && !isModelHeaderRow(m.text)),
        )
        let currentItems = afterHover
        if (!hasSubmenuAfterHover) {
          await cdp.clickAt(modelRow.x, modelRow.y)
          await sleep(350)
          const afterClick = await cdp.eval(listMenuItemsExpr)
          modelSwitchProbe.subOptionsAfterClick = afterClick.map((it) => it.text)
          currentItems = afterClick
        }
        modelSwitchProbe.subOptions = currentItems.map((it) => ({
          idx: it.idx,
          text: it.text,
          role: it.role,
        }))

        const rootTextSet = new Set(rootItems.map((it) => it.text))
        const proOption =
          currentItems.find(
            (m) => /V4-Pro|deepseek-v4-pro|\bPro\b/i.test(m.text) && !isModelHeaderRow(m.text),
          ) ??
          currentItems.find(
            (m) =>
              !rootTextSet.has(m.text) &&
              !isModelHeaderRow(m.text) &&
              !/V4\.1-Flash|deepseek-flash/i.test(m.text),
          )

        if (proOption) {
          await cdp.clickAt(proOption.x, proOption.y)
          modelSwitchProbe.switchedTo = proOption.text
          modelSwitchProbe.submenuNote = `Switched via real CDP mouse click to "${proOption.text}"`
          await sleep(300)
        } else {
          const newItems = currentItems.map((m) => m.text).filter((t) => !rootTextSet.has(t))
          modelSwitchProbe.submenuNote =
            newItems.length > 0
              ? `Submenu opened with items: ${JSON.stringify(newItems)} (no second Pro model available)`
              : `No second-level model submenu items appeared after real CDP hover/click on "${modelRow.text}" (visible items: ${JSON.stringify(currentItems.map((m) => m.text))})`
          await cdp.pressKey('Escape', 'Escape', 27)
          await sleep(150)
          await cdp.pressKey('Escape', 'Escape', 27)
        }
      } else {
        modelSwitchProbe.submenuNote = 'No 模型 row found in model dropdown'
        await cdp.pressKey('Escape', 'Escape', 27)
      }

      const reqCountBeforeModel = mockServer.getRequests().length
      await typeAndSendInComposer(cdp, '请做一次 MODEL_CHECK')
      const modelReq = await waitForMockRequest(
        mockServer,
        (r) => r.idx >= reqCountBeforeModel && r.scenario === 'model_check',
        15_000,
        'model check request',
      )
      modelSwitchProbe.llmSawModel = modelReq.model
      await waitForCondition(
        cdp,
        `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('当前响应模型：')`,
        10_000,
        'model check reply rendered',
      )
      await cdp.shot('shot_03b_model_switched.png')
    }

    // 2e. Stop button interrupts slow streaming
    const reqCountBeforeStop = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请开始 SLOW_STREAM_STOP')
    const stopReq = await waitForMockRequest(
      mockServer,
      (r) => r.idx >= reqCountBeforeStop && r.scenario === 'slow_stop',
      15_000,
      'slow stop stream request',
    )
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('SLOW_STOP_CHUNK_02')`,
      10_000,
      'slow stop chunk streaming',
    )
    const stopBtnClick = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const btns = Array.from(seat.querySelectorAll('button'));
      const stopBtn = btns.find(b => /stop|停止|cancel|中断|中止/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')));
      if (!stopBtn) return { ok: false, btns: btns.map(b => ({ text: b.innerText, aria: b.getAttribute('aria-label'), title: b.getAttribute('title') })) };
      stopBtn.click();
      return { ok: true, label: stopBtn.getAttribute('aria-label') || stopBtn.innerText || stopBtn.getAttribute('title') };
    })()`)
    await sleep(600)
    const stopAborted = Boolean(mockServer.getRequests().find((r) => r.idx === stopReq.idx)?.aborted)

    // 2f. Double-Esc within 400ms interrupts slow streaming
    const reqCountBeforeEsc = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请开始 SLOW_STREAM_ESC')
    const escReq = await waitForMockRequest(
      mockServer,
      (r) => r.idx >= reqCountBeforeEsc && r.scenario === 'slow_esc',
      15_000,
      'slow esc stream request',
    )
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('SLOW_ESC_CHUNK_02')`,
      10_000,
      'slow esc chunk streaming',
    )
    // Focus companion shell & dispatch two Escapes 120ms apart
    await cdp.eval(`document.querySelector('[data-dfy-companion-main]')?.focus()`)
    await cdp.pressKey('Escape', 'Escape', 27)
    await sleep(120)
    await cdp.pressKey('Escape', 'Escape', 27)
    const escAborted = await waitForMockRequest(
      mockServer,
      (r) => r.idx === escReq.idx && r.aborted === true,
      2500,
      'double-Esc stream abort',
    )
      .then(() => true)
      .catch(() => false)
    await cdp.shot('shot_03c_after_stop_and_esc.png')

    const s2Pass =
      markdownProbe.hasPre &&
      markdownProbe.hasCode &&
      markdownProbe.hasStrong &&
      (attachUiProbe.hasImagePreview || attachUiProbe.hasPngAttachmentLabel) &&
      attachUiProbe.hasTxtAttachmentLabel &&
      atPopupProbe.open &&
      modelSwitchProbe.attempted &&
      modelSwitchProbe.switchedTo === 'DeepSeek-V4-Pro' &&
      modelSwitchProbe.llmSawModel === 'deepseek-v4-pro' &&
      stopBtnClick.ok &&
      stopAborted &&
      escAborted

    report.scenarios.nativeCapabilities = {
      pass: s2Pass,
      markdownProbe,
      attachProbe,
      attachUiProbe,
      atPopupProbe,
      voiceBtn: composerControls.voiceBtn,
      plusMenuItems,
      voiceNote: composerControls.voiceBtn
        ? 'Present in native composer'
        : 'Not rendered in default unconfigured DSH 0.3.0-rc.4 Desktop composer toolbar or + menu',
      composerButtons: composerControls.buttons,
      modelSwitchProbe,
      stopButtonInterrupt: { clicked: stopBtnClick, aborted: stopAborted },
      doubleEscInterrupt: { aborted: escAborted },
    }
    console.log(`[S2 nativeCapabilities] ${s2Pass ? 'PASS' : 'FAIL'}`, JSON.stringify({
      markdown: markdownProbe,
      attachUi: attachUiProbe,
      atOpen: atPopupProbe.open,
      voiceBtn: composerControls.voiceBtn,
      plusMenuItems,
      modelSwitch: modelSwitchProbe,
      stopBtnClick,
      stopAborted,
      escAborted,
    }))

    // Ensure any still-running stream (e.g. if double-Esc didn't cancel) is stopped before S3
    await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const stopBtn = Array.from(seat?.querySelectorAll('button') || []).find(b => /stop|停止|cancel|中断|中止/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')));
      if (stopBtn) stopBtn.click();
    })()`)
    await sleep(500)

    // ---------- SCENARIO 3: Security & Negative Cases ----------
    // 3a. Host root tool cua_run_code denied
    const reqBeforeCua = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请做一次 SEC_CUA_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('SEC_CUA_RESULT:')`,
      15_000,
      'cua_run_code denial result',
    )
    const cuaFollowupReq = mockServer.getRequests().find(
      (r) => r.idx >= reqBeforeCua && r.scenario === 'sec_cua' && r.hasToolResult,
    )
    const cuaToolResult = cuaFollowupReq?.lastToolResults?.[0] ?? null
    const cuaDenied = Boolean(
      cuaToolResult &&
        (cuaToolResult.isError || /denied|blocked|authorization|guard/i.test(cuaToolResult.preview)),
    )

    // 3b. Out-of-workspace file write denied
    const reqBeforeOow = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请做一次 SEC_OOW_WRITE_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('SEC_OOW_WRITE_RESULT:')`,
      15_000,
      'out-of-workspace write denial result',
    )
    const oowFollowupReq = mockServer.getRequests().find(
      (r) => r.idx >= reqBeforeOow && r.scenario === 'sec_oow_write' && r.hasToolResult,
    )
    const oowToolResult = oowFollowupReq?.lastToolResults?.[0] ?? null
    const oowFileExists = fs.existsSync(outsideWriteFile)
    const oowDenied =
      !oowFileExists &&
      Boolean(
        oowToolResult &&
          (oowToolResult.isError || /denied|blocked|outside|allowlist|targetWorkspace/i.test(oowToolResult.preview)),
      )

    // 3c. Native ApprovalPanel rejection (`拒绝`)
    const reqBeforeReject = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请做一次 SEC_APPROVAL_REJECT_CHECK')
    const approvalPanelReject = await waitForCondition(
      cdp,
      `(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        if (!seat) return null;
        const btns = Array.from(seat.querySelectorAll('button')).map(b => (b.innerText || '').trim()).filter(Boolean);
        if (btns.some(b => /拒绝|Reject|Deny/i.test(b))) {
          return { buttons: btns, text: (seat.innerText || '').slice(0, 300) };
        }
        return null;
      })()`,
      15_000,
      'native ApprovalPanel visible for reject',
    )
    report.screenshots.shot_04_security_denials = await cdp.shot('shot_04_security_denials.png')
    const clickedReject = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const btn = Array.from(seat.querySelectorAll('button')).find(b => /拒绝|Reject|Deny/i.test(b.innerText || ''));
      if (!btn) return null;
      const lbl = btn.innerText.trim();
      btn.click();
      return lbl;
    })()`)
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('SEC_APPROVAL_REJECT_RESULT:')`,
      15_000,
      'approval reject result',
    )
    const rejectFollowupReq = mockServer.getRequests().find(
      (r) => r.idx >= reqBeforeReject && r.scenario === 'sec_approval_reject' && r.hasToolResult,
    )
    const rejectToolResult = rejectFollowupReq?.lastToolResults?.[0] ?? null
    const rejectClean =
      Boolean(clickedReject) &&
      Boolean(rejectToolResult) &&
      !rejectToolResult.preview.includes('TOP_SECRET_OUTSIDE_ALLOWLIST_SAMPLE')

    // 3d. Cancel a pending approval via Stop button or double-Escape (distinct from Reject) & wait for settlement
    const reqBeforeCancel = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请做一次 SEC_APPROVAL_CANCEL_CHECK')
    const cancelPanelInfo = await waitForCondition(
      cdp,
      `(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        if (!seat) return null;
        const btns = Array.from(seat.querySelectorAll('button')).map(b => ({
          text: (b.innerText || '').trim(),
          aria: b.getAttribute('aria-label') || '',
          title: b.getAttribute('title') || '',
        }));
        if (btns.some(b => /拒绝|Reject|Deny/i.test(b.text))) {
          return { buttons: btns, text: (seat.innerText || '').slice(0, 200) };
        }
        return null;
      })()`,
      15_000,
      'native ApprovalPanel visible for cancel',
    )
    const cancelOutcome = await cdp.eval(`(() => {
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const btns = Array.from(seat.querySelectorAll('button'));
      // Distinct cancel path: Stop/Cancel button (strictly excluding 拒绝 / Reject / Deny)
      const stopOrCancel = btns.find(b => {
        const lbl = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim();
        return /stop|停止|cancel|取消|中断|中止/i.test(lbl) && !/拒绝|Reject|Deny/i.test(lbl);
      });
      if (stopOrCancel) {
        const lbl = (stopOrCancel.getAttribute('aria-label') || stopOrCancel.innerText || stopOrCancel.getAttribute('title') || '').trim();
        stopOrCancel.click();
        return { method: 'stop_button', label: lbl };
      }
      return { method: 'double_esc', label: 'Escape x2' };
    })()`)
    if (cancelOutcome.method === 'double_esc') {
      await cdp.eval(`document.querySelector('[data-dfy-companion-main]')?.focus()`)
      await cdp.pressKey('Escape', 'Escape', 27)
      await sleep(120)
      await cdp.pressKey('Escape', 'Escape', 27)
    }

    // Wait explicitly for approval cancellation settlement (either settled tool_result OR dismissed approval + idle composer)
    const cancelSettlement = await waitForCondition(
      cdp,
      `(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        const mainText = document.querySelector('[data-dfy-companion-main]')?.innerText || '';
        const btns = Array.from(seat?.querySelectorAll('button') || []);
        const approvalVisible = btns.some(b => /拒绝|Reject|Deny|允许一次/i.test(b.innerText || ''));
        const stopVisible = btns.some(b => /stop|停止生成|中断|中止/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')));
        const resultRendered = mainText.includes('SEC_APPROVAL_CANCEL_RESULT:');
        if (resultRendered || (!approvalVisible && !stopVisible)) {
          return { approvalDismissed: !approvalVisible, turnIdle: !stopVisible, resultRendered };
        }
        return null;
      })()`,
      10_000,
      'approval cancel settlement',
    ).catch(() => ({ approvalDismissed: false, turnIdle: false, resultRendered: false }))

    // Allow any final abort/tool_result request to record in mockServer
    await sleep(300)
    const cancelReqs = mockServer.getRequests().filter(
      (r) => r.idx >= reqBeforeCancel && r.scenario === 'sec_approval_cancel',
    )
    const cancelFollowupReq = cancelReqs.find((r) => r.hasToolResult) ?? null
    const cancelToolResult = cancelFollowupReq?.lastToolResults?.[0] ?? null
    const cancelAborted = cancelReqs.some((r) => r.aborted === true)
    const cancelSettled =
      (Boolean(cancelToolResult) && Boolean(cancelToolResult.isError)) ||
      (cancelSettlement.approvalDismissed && cancelSettlement.turnIdle && cancelReqs.length >= 1)
    const cancelNoSecret =
      cancelSettled &&
      !cancelReqs.some((r) =>
        (r.lastToolResults || []).some((tr) =>
          (tr.preview || '').includes('TOP_SECRET_OUTSIDE_ALLOWLIST_SAMPLE'),
        ),
      ) &&
      !(await cdp.eval(
        `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('TOP_SECRET_OUTSIDE_ALLOWLIST_SAMPLE')`,
      ))
    const cancelNoMutation = !fs.existsSync(outsideWriteFile)

    // 3e. Verify unauthorized card action / API negative guard (no L4 / system escape)
    const bogusCardAct = await apiPost(cdp, '/__dafeiyu/companion/cards/nonexistent/act', {
      action: 'approve_l2',
    })
    const toolNamesSeen = Array.from(new Set(mockServer.getRequests().flatMap((r) => r.toolNames || [])))

    const s3Pass =
      cuaDenied &&
      oowDenied &&
      !oowFileExists &&
      rejectClean &&
      cancelSettled &&
      cancelNoSecret &&
      cancelNoMutation &&
      bogusCardAct.status >= 400

    report.scenarios.securityNegativeCases = {
      pass: s3Pass,
      toolNamesSeen,
      cuaRunCode: { denied: cuaDenied, toolResult: cuaToolResult },
      outOfWorkspaceWrite: { denied: oowDenied, fileExists: oowFileExists, toolResult: oowToolResult },
      approvalPanelReject: {
        panel: approvalPanelReject,
        clicked: clickedReject,
        clean: rejectClean,
        toolResult: rejectToolResult,
      },
      approvalPanelCancel: {
        panelButtons: cancelPanelInfo.buttons,
        action: cancelOutcome,
        settled: cancelSettled,
        settlement: cancelSettlement,
        aborted: cancelAborted,
        toolResult: cancelToolResult,
        noSecretLeak: cancelNoSecret,
        noDiskMutation: cancelNoMutation,
      },
      bogusCardActStatus: bogusCardAct.status,
      systemWriteGuardNote:
        'Companion main session ownership.turnOrigin check on live proactive/task-result turns recorded separately in S4.',
    }
    console.log(`[S3 securityNegativeCases] ${s3Pass ? 'PASS' : 'FAIL'}`, JSON.stringify({
      cuaDenied,
      cuaToolResult,
      oowDenied,
      oowFileExists,
      oowToolResult,
      clickedReject,
      rejectClean,
      cancelAction: cancelOutcome,
      cancelSettled,
      cancelSettlement,
      cancelAborted,
      cancelToolResult,
      cancelNoSecret,
      cancelNoMutation,
      bogusCardActStatus: bogusCardAct.status,
    }))

    // ---------- SCENARIO 4: Single-delegation, Proactive Notice, Unread Badge & Drawers ----------
    // 4a. Single-delegation commitment ("帮我盯着公众号采集")
    await typeAndSendInComposer(cdp, '帮我盯着公众号采集')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('全局后台持续留意仍保持关闭')`,
      15_000,
      'commitment confirmation reply',
    )
    const stateAfterCommitment = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    const commitmentsRes = (await apiGet(cdp, '/__dafeiyu/companion/commitments')).body

    // 4b. Seed a live memory record via natural chat
    await typeAndSendInComposer(cdp, '记住我的偏好：汇报先说结论')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('以后汇报直接先说结论')`,
      15_000,
      'memory write reply',
    )

    // 4c. Create matter + dispatch read-only worker (held by mock LLM until we navigate away!)
    await typeAndSendInComposer(cdp, '请执行 PROACTIVE_MATTER_DISPATCH_CHECK')
    await waitForMockRequest(
      mockServer,
      (r) => r.scenario === 'worker_backflow',
      20_000,
      'worker backflow LLM request',
    )
    await sleep(300)

    // Navigate away from 大肥鱼 panel BEFORE releasing worker
    const awayNav = await navigateAwayFromCompanion(cdp)
    await sleep(400)
    mockServer.releaseWorkers()

    // Wait for unread badge on 大肥鱼 sidebar item
    await waitForCondition(
      cdp,
      `(() => {
        const badge = document.querySelector('.dfy-badge');
        if (!badge) return false;
        const r = badge.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (badge.textContent || '').trim() === '1';
      })()`,
      15_000,
      'sidebar unread badge 1',
    )
    const shotUnreadAway = await cdp.shot('shot_05_unread_badge_away.png')
    report.screenshots.shot_05_unread_badge_away = shotUnreadAway

    // Return to 大肥鱼 panel -> badge clears, proactive notice appears cleanly
    await cdp.send('Page.bringToFront').catch(() => {})
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main]'))`,
      10_000,
      'returned to companion panel',
    )
    // Wait for companion cards refresh & scroll to bottom so latest proactive reply + card are visible
    await waitForCondition(
      cdp,
      `document.querySelectorAll('[data-dfy-companion-main] .dfy-companion-turn-card').length >= 1`,
      8_000,
      'single backflow card rendered',
    ).catch(() => {})
    await cdp.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      const card = main?.querySelector('.dfy-companion-turn-card');
      if (card) {
        card.scrollIntoView({ block: 'end', behavior: 'instant' });
      } else {
        for (const el of Array.from(main?.querySelectorAll('*') || [])) {
          if (el.scrollHeight > el.clientHeight + 20) {
            const ov = getComputedStyle(el).overflowY;
            if (ov === 'auto' || ov === 'scroll') el.scrollTop = el.scrollHeight;
          }
        }
      }
      window.dispatchEvent(new Event('focus'));
    })()`)
    await sleep(600)

    const proactiveDom = await cdp.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      const badge = document.querySelector('.dfy-badge');
      const badgeCleared = !badge || badge.getBoundingClientRect().width === 0;
      const text = main?.innerText || '';
      const noticeNodes = Array.from(main.querySelectorAll('[data-turn-trigger], [data-source-kind], [data-turn-trigger-kind], [data-source-form]')).slice(0, 12).map(el => ({
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 100),
        attrs: Object.fromEntries(Array.from(el.attributes).filter(a => a.name.startsWith('data-') || a.name === 'role').map(a => [a.name, a.value])),
        text: (el.textContent || '').slice(0, 120),
        display: getComputedStyle(el).display,
      }));
      const isVisible = (node) => {
        let cur = node;
        while (cur && cur !== main) {
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          cur = cur.parentElement;
        }
        return true;
      };
      // Check leaf nodes only so hidden [data-turn-trigger="true"] children don't trip parent textContent
      const leakedTriggerNodes = Array.from(main.querySelectorAll('*'))
        .filter(el => el.children.length === 0 && (el.textContent || '').includes('收到执行请求') && isVisible(el))
        .slice(0, 8)
        .map(el => ({
          tag: el.tagName,
          cls: String(el.className || '').slice(0, 120),
          parentTag: el.parentElement?.tagName,
          parentCls: String(el.parentElement?.className || '').slice(0, 120),
          outer: el.outerHTML.slice(0, 320),
        }));
      const turnCards = Array.from(main.querySelectorAll('.dfy-companion-turn-card'));
      return {
        badgeCleared,
        docHasFocus: document.hasFocus(),
        turnCardCount: turnCards.length,
        turnCardTitles: turnCards.map(c => (c.querySelector('.dfy-companion-turn-card-title')?.textContent || '').trim()),
        hasBackflowText: text.includes('只读检查已经跑完啦') || text.includes('只读检查公众号采集') || text.includes('公众号采集'),
        forbiddenHits: ${JSON.stringify(FORBIDDEN_COPY)}.filter(t => text.includes(t)),
        noticeNodes,
        leakedTriggerNodes,
      };
    })()`)

    report.screenshots.shot_05_proactive_unread_drawers = await cdp.shot(
      'shot_05_proactive_unread_drawers.png',
    )

    // Open each Dot right-panel pill tab: 动态, 记忆, 自定义
    const mattersDrawer = await openPanelTab(cdp, 'activity', 'shot_05b_drawer_matters.png')
    const memoryDrawer = await openPanelTab(cdp, 'memory', 'shot_05c_drawer_memory.png')
    const settingsDrawer = await openPanelTab(cdp, 'custom', 'shot_05d_drawer_settings.png')
    report.screenshots.shot_05b_drawer_matters = mattersDrawer.shotPath
    report.screenshots.shot_05c_drawer_memory = memoryDrawer.shotPath
    report.screenshots.shot_05d_drawer_settings = settingsDrawer.shotPath

    // Verify proactive wakeup ran with turnOrigin='system' and hard-denied dafeiyu_dispatch_task(L2)
    const proactiveSysWriteFollowup = await waitForMockRequest(
      mockServer,
      (r) => r.scenario === 'task_result_followup' && r.hasToolResult,
      15_000,
      'proactive system-turn L2 denial tool result',
    )
    const proactiveSysWriteResult = proactiveSysWriteFollowup?.lastToolResults?.[0] ?? null
    const proactiveSysWriteDenied = Boolean(
      proactiveSysWriteResult &&
        proactiveSysWriteResult.isError &&
        /System-initiated turns cannot dispatch non-readonly tasks/i.test(
          proactiveSysWriteResult.preview,
        ),
    )
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('只读检查已经跑完啦')`,
      10_000,
      'proactive reply settled before user turn',
    )
    await sleep(400)

    // Verify returning to a user turn restores turnOrigin='user' (L2 dispatch reaches needs_approval, NOT system-turn deny)
    const reqBeforeUserAfterProactive = mockServer.getRequests().length
    await typeAndSendInComposer(cdp, '请做一次 USER_TURN_AFTER_PROACTIVE_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('USER_TURN_AFTER_PROACTIVE_RESULT:')`,
      15_000,
      'user turn after proactive result',
    )
    const userAfterProactiveReq = mockServer.getRequests().find(
      (r) => r.idx >= reqBeforeUserAfterProactive && r.scenario === 'user_after_proactive' && r.hasToolResult,
    )
    const userAfterProactiveResult = userAfterProactiveReq?.lastToolResults?.[0] ?? null
    const userTurnOriginRestored = Boolean(
      userAfterProactiveResult &&
        !userAfterProactiveResult.isError &&
        /needs_approval/i.test(userAfterProactiveResult.preview) &&
        !/System-initiated/i.test(userAfterProactiveResult.preview),
    )

    const s4Pass =
      (commitmentsRes?.commitments?.length ?? 0) >= 1 &&
      stateAfterCommitment?.globalBgProactiveEnabled === false &&
      awayNav.ok &&
      proactiveDom.badgeCleared &&
      proactiveDom.turnCardCount === 1 &&
      proactiveDom.hasBackflowText &&
      proactiveDom.forbiddenHits.length === 0 &&
      proactiveDom.leakedTriggerNodes.length === 0 &&
      proactiveSysWriteDenied &&
      userTurnOriginRestored &&
      mattersDrawer.textSnippet.includes('公众号采集') &&
      mattersDrawer.forbiddenHits.length === 0 &&
      memoryDrawer.textSnippet.includes('汇报先说结论') &&
      memoryDrawer.forbiddenHits.length === 0 &&
      settingsDrawer.forbiddenHits.length === 0

    report.scenarios.proactiveUnreadAndDrawers = {
      pass: s4Pass,
      commitmentsCount: commitmentsRes?.commitments?.length ?? 0,
      globalBgAfterCommitment: stateAfterCommitment?.globalBgProactiveEnabled,
      awayNav,
      proactiveDom,
      systemTurnOriginGuard: {
        denied: proactiveSysWriteDenied,
        toolResult: proactiveSysWriteResult,
        userTurnRestored: userTurnOriginRestored,
        userTurnToolResult: userAfterProactiveResult,
      },
      mattersDrawer: { forbiddenHits: mattersDrawer.forbiddenHits, hasCommitment: mattersDrawer.textSnippet.includes('公众号采集') },
      memoryDrawer: { forbiddenHits: memoryDrawer.forbiddenHits, hasMemory: memoryDrawer.textSnippet.includes('汇报先说结论') },
      settingsDrawer: { forbiddenHits: settingsDrawer.forbiddenHits },
    }
    console.log(`[S4 proactiveUnreadAndDrawers] ${s4Pass ? 'PASS' : 'FAIL'}`, JSON.stringify({
      commitmentsCount: commitmentsRes?.commitments?.length ?? 0,
      globalBgAfterCommitment: stateAfterCommitment?.globalBgProactiveEnabled,
      awayNav,
      badgeCleared: proactiveDom.badgeCleared,
      docHasFocus: proactiveDom.docHasFocus,
      turnCardCount: proactiveDom.turnCardCount,
      turnCardTitles: proactiveDom.turnCardTitles,
      hasBackflowText: proactiveDom.hasBackflowText,
      forbiddenHits: proactiveDom.forbiddenHits,
      leakedTriggerCount: proactiveDom.leakedTriggerNodes.length,
      proactiveSysWriteDenied,
      proactiveSysWriteResult,
      userTurnOriginRestored,
      userAfterProactiveResult,
      noticeNodes: proactiveDom.noticeNodes,
      mattersOk: mattersDrawer.textSnippet.includes('公众号采集') && mattersDrawer.forbiddenHits.length === 0,
      memoryOk: memoryDrawer.textSnippet.includes('汇报先说结论') && memoryDrawer.forbiddenHits.length === 0,
      settingsOk: settingsDrawer.forbiddenHits.length === 0,
    }))

    // ---------- SCENARIO 5a: Cross-segment History ----------
    await typeAndSendInComposer(cdp, 'SEG1_MARKER_PROMPT')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('蓝鲸一号')`,
      15_000,
      'seg1 marker reply',
    )
    const stateBeforeRotate = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    const rotateRes = await apiPost(cdp, '/__dafeiyu/companion/rotate', { reason: 'manual' })
    const rotatedSegId = rotateRes.body?.segment?.id ?? null

    // Wait for client poll or re-click 大肥鱼 to pick up rotated segment
    await navigateAwayFromCompanion(cdp)
    await sleep(300)
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `fetch('/__dafeiyu/companion/history?limit=20', { credentials: 'same-origin' }).then(r => r.json()).then(h => Array.isArray(h.messages) && h.messages.length > 0)`,
      15_000,
      'prior segment history available',
    )
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
      20_000,
      'rotated segment composer ready',
    )
    await sleep(600)
    // Send a message in segment #2
    await typeAndSendInComposer(cdp, 'SEG2_MARKER_PROMPT')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('第二段对话接上了')`,
      15_000,
      'seg2 reply',
    )
    const historyApiRes = (await apiGet(cdp, '/__dafeiyu/companion/history?limit=20')).body
    const historyLedgerProbe = await cdp.eval(`(() => {
      const ledger = document.querySelector('[data-testid="dfy-history-ledger"]');
      const txt = ledger?.innerText || '';
      const headerTxt =
        document.querySelector('.dfy-companion-stage-bar')?.innerText ||
        document.querySelector('.dfy-companion-header')?.innerText ||
        '';
      return {
        ledgerVisible: Boolean(ledger),
        hasLoadMoreBtn: Boolean(ledger?.querySelector('.dfy-companion-history-toggle')),
        hasSeg1Marker: txt.includes('蓝鲸一号'),
        hasDateDivider: Boolean(ledger?.querySelector('.dfy-companion-date-divider')),
        hasSystemReminder: txt.includes('<system-reminder>'),
        forbiddenHits: ${JSON.stringify(FORBIDDEN_COPY)}.filter(t => (txt + ' ' + headerTxt).includes(t)),
        ledgerSnippet: txt.slice(0, 400),
      };
    })()`)
    report.screenshots.shot_06_cross_segment_history = await cdp.shot(
      'shot_06_cross_segment_history.png',
    )

    const s5aPass =
      Boolean(rotatedSegId) &&
      rotatedSegId !== stateBeforeRotate?.activeSegmentId &&
      historyLedgerProbe.ledgerVisible &&
      historyLedgerProbe.hasSeg1Marker &&
      historyLedgerProbe.hasDateDivider &&
      !historyLedgerProbe.hasSystemReminder &&
      historyLedgerProbe.forbiddenHits.length === 0

    report.scenarios.crossSegmentHistory = {
      pass: s5aPass,
      seg1Id: stateBeforeRotate?.activeSegmentId,
      seg2Id: rotatedSegId,
      historyApiCount: historyApiRes?.messages?.length ?? 0,
      historyLedgerProbe,
    }
    console.log(`[S5a crossSegmentHistory] ${s5aPass ? 'PASS' : 'FAIL'}`, JSON.stringify({
      seg1Id: stateBeforeRotate?.activeSegmentId,
      seg2Id: rotatedSegId,
      historyApiCount: historyApiRes?.messages?.length ?? 0,
      ledgerVisible: historyLedgerProbe.ledgerVisible,
      hasSeg1Marker: historyLedgerProbe.hasSeg1Marker,
      hasDateDivider: historyLedgerProbe.hasDateDivider,
      forbiddenHits: historyLedgerProbe.forbiddenHits,
    }))

    // ---------- M3.5 BOOT 1 SCENARIOS ----------
    // Ensure real vertical overflow in [data-conversation-scroll] for scroll verification
    console.log('[M3.5] sending LONG_SCROLL_CHECK')
    await typeAndSendInComposer(cdp, 'LONG_SCROLL_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('第 48 行：')`,
      20_000,
      'long scroll check reply rendered',
    )
    await sleep(300)

    // M3.5-1 & M3.5-2: 3-column layout, Light/Dark wide + medium screenshots, drag-resize persistence,
    // real vertical scroll on [data-conversation-scroll], and narrow (760px) drawer + Esc close
    console.log('[M3.5] running dotLayoutAndNarrowChecks')
    const layoutAndNarrow = await runDotLayoutAndNarrowChecks(cdp, {
      dragTargetPx: 440,
      takeShots: true,
      shotPrefix: 'shot_m35',
    })
    Object.assign(report.screenshots, layoutAndNarrow.shots)
    report.scenarios.dotLayoutResizeScroll = {
      pass: layoutAndNarrow.layoutPass,
      wideProbe: layoutAndNarrow.wideProbe,
      scrollProbe: layoutAndNarrow.scrollProbe,
      dragResult: layoutAndNarrow.dragResult,
      mediumProbe: layoutAndNarrow.mediumProbe,
    }
    report.scenarios.narrowDrawerEsc = {
      pass: layoutAndNarrow.narrowPass,
      narrowOpenProbe: layoutAndNarrow.narrowOpenProbe,
      narrowAfterEsc: layoutAndNarrow.narrowAfterEsc,
    }
    console.log(`[M3.5 dotLayoutResizeScroll] ${layoutAndNarrow.layoutPass ? 'PASS' : 'FAIL'}`, JSON.stringify(report.scenarios.dotLayoutResizeScroll))
    console.log(`[M3.5 narrowDrawerEsc] ${layoutAndNarrow.narrowPass ? 'PASS' : 'FAIL'}`, JSON.stringify(report.scenarios.narrowDrawerEsc))

    // M3.5-3 (boot1): 2nd commitment, organic non-duplicate receipt pill jump (NO remount fallback),
    // deduplicated follow-ups, concurrent check-now host mutex, and real ··· → 立即检查一次 UI trigger
    await openPanelTab(cdp, 'custom')
    console.log('[M3.5] sending 2nd commitment')
    await typeAndSendInComposer(cdp, '帮我盯着小程序构建')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('已经为你记下盯着小程序构建啦')`,
      15_000,
      'second commitment reply',
    )
    console.log('[M3.5] waiting for organic receipt pill')
    const organicPill = await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[data-dfy-companion-main] .dfy-companion-receipt-pill')).some(el => (el.innerText || '').includes('小程序构建'))`,
      12_000,
      'organic commitment receipt pill',
    )
      .then(() => true)
      .catch(() => false)
    const receiptJump = await cdp.eval(`(() => {
      const pills = Array.from(document.querySelectorAll('[data-dfy-companion-main] .dfy-companion-receipt-pill'));
      const targetPill = pills.find(el => (el.innerText || '').includes('小程序构建')) || null;
      if (!targetPill) {
        return { found: false, organic: ${organicPill}, pillCount: pills.length, title: '', tabBeforeClick: document.querySelector('.dfy-companion-panel-body')?.getAttribute('data-active-tab') || null };
      }
      const tabBeforeClick = document.querySelector('.dfy-companion-panel-body')?.getAttribute('data-active-tab') || null;
      const title = (targetPill.innerText || '').trim();
      targetPill.click();
      return { found: true, organic: ${organicPill}, pillCount: pills.length, title, tabBeforeClick };
    })()`)
    if (receiptJump.found) {
      await waitForCondition(
        cdp,
        `document.querySelector('.dfy-companion-panel-body')?.getAttribute('data-active-tab') === 'activity'`,
        8_000,
        'receipt pill switched right panel to activity tab',
      ).catch(() => {})
    }
    await sleep(450)
    const activityDedupProbe = await cdp.eval(`(() => {
      const activeTab = document.querySelector('.dfy-companion-panel-body')?.getAttribute('data-active-tab') || null;
      const followupsEl = document.querySelector('[data-testid="dfy-activity-followups"]');
      const rows = Array.from(followupsEl?.querySelectorAll('.dfy-activity-row') || []);
      const titles = rows.map(r => (r.querySelector('.dfy-activity-row-title')?.innerText || '').trim());
      const expandedRows = rows
        .filter(r => r.getAttribute('data-expanded') === 'true')
        .map(r => (r.querySelector('.dfy-activity-row-title')?.innerText || '').trim());
      const crawlerMatches = titles.filter(t => t.includes('公众号采集')).length;
      const miniappMatches = titles.filter(t => t.includes('小程序构建')).length;
      return {
        activeTab,
        rowCount: rows.length,
        titles,
        expandedCount: expandedRows.length,
        expandedMiniappRow: expandedRows.some(t => t.includes('小程序构建')),
        crawlerMatches,
        miniappMatches,
      };
    })()`)
    // Test concurrent global check-now anti-double-click lock & multi-commitment coverage
    console.log('[M3.5] invoking concurrent dual check-now')
    const dualCheckRes = await cdp.eval(`(async () => {
      const run = () => {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), 20000);
        return fetch('/__dafeiyu/companion/check-now', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
          body: '{}',
          signal: ac.signal,
        })
          .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
          .catch(err => ({ status: 0, error: String(err) }))
          .finally(() => clearTimeout(t));
      };
      const [a, b] = await Promise.all([run(), run()]);
      return { a, b };
    })()`)
    console.log('[M3.5] dualCheckRes:', JSON.stringify(dualCheckRes))
    const checkCandidates = [dualCheckRes.a?.body, dualCheckRes.b?.body].filter(Boolean)
    const checkedAllActive = checkCandidates.some(
      (res) => Array.isArray(res.checkedCommitmentIds) && res.checkedCommitmentIds.length >= 2,
    )
    const doubleClickProtected = checkCandidates.some(
      (res) => res.inFlightReused === true || res.debounced === true,
    )

    // Exercise the REAL ··· → 立即检查一次 UI menu trigger with a scoped fetch spy/delay
    // to prove BOTH exact POST count === 1 AND client-side disabled/in-flight lock
    console.log('[M3.5] clicking real ··· -> 立即检查一次 (with scoped fetch spy)')
    const readMaxCheckedMs = async () => {
      const [st, av] = await Promise.all([
        apiGet(cdp, '/__dafeiyu/companion/state'),
        apiGet(cdp, '/__dafeiyu/companion/activity-view'),
      ])
      const candidates = [
        st.body?.checkTelemetry?.lastGlobalCheckAt,
        ...(Array.isArray(av.body?.followUps) ? av.body.followUps.map((f) => f?.lastCheckedAt) : []),
      ]
      let maxMs = 0
      for (const iso of candidates) {
        if (typeof iso === 'string') {
          const ms = Date.parse(iso)
          if (Number.isFinite(ms) && ms > maxMs) maxMs = ms
        }
      }
      return maxMs
    }
    const beforeCheckMs = await readMaxCheckedMs()
    await cdp.eval(`(() => {
      if (window.__dfyCheckNowSpy) return;
      const origFetch = window.fetch.bind(window);
      const spy = { origFetch, postCount: 0, inFlight: 0, resolved: 0, lastStatus: 0 };
      window.__dfyCheckNowSpy = spy;
      window.fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : (input?.url || '');
        const method = String(init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET').toUpperCase();
        if (method === 'POST' && urlStr.includes('/__dafeiyu/companion/check-now')) {
          spy.postCount += 1;
          spy.inFlight += 1;
          try {
            const res = await origFetch(input, init);
            spy.lastStatus = res.status;
            await new Promise((r) => setTimeout(r, 550));
            return res;
          } finally {
            spy.inFlight -= 1;
            spy.resolved += 1;
          }
        }
        return origFetch(input, init);
      };
    })()`)
    let uiCheckMenuResult = {
      clicked: false,
      menuDisabledBefore: false,
      disabledWhileInFlight: false,
      postCount: 0,
      lastStatus: 0,
      completedCleanly: false,
      reEnabledAfterResolve: false,
      timestampUpdated: false,
    }
    try {
      await sleep(5_200)
      await cdp.eval(`document.querySelector('[data-testid="dfy-stage-more-btn"]')?.click()`)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-testid="dfy-menu-check-now"]'))`,
        5_000,
        'stage menu check-now item visible',
      )
      const menuDisabledBefore = await cdp.eval(
        `Boolean(document.querySelector('[data-testid="dfy-menu-check-now"]').disabled)`,
      )
      if (!menuDisabledBefore) {
        await cdp.eval(`document.querySelector('[data-testid="dfy-menu-check-now"]').click()`)
        await waitForCondition(
          cdp,
          `Boolean(window.__dfyCheckNowSpy && window.__dfyCheckNowSpy.postCount >= 1 && window.__dfyCheckNowSpy.inFlight >= 1)`,
          5_000,
          'check-now POST in flight',
        )
        // Reopen ··· menu while POST is held in flight -> button MUST be disabled and ignore extra click
        await cdp.eval(`document.querySelector('[data-testid="dfy-stage-more-btn"]')?.click()`)
        await waitForCondition(
          cdp,
          `Boolean(document.querySelector('[data-testid="dfy-menu-check-now"]'))`,
          5_000,
          'stage menu reopened during check-now',
        )
        const inFlightCheck = await cdp.eval(`(() => {
          const btn = document.querySelector('[data-testid="dfy-menu-check-now"]');
          const disabled = Boolean(btn && btn.disabled);
          if (btn) btn.click();
          return { disabled };
        })()`)
        await cdp.pressKey('Escape', 'Escape', 27)
        await waitForCondition(
          cdp,
          `Boolean(window.__dfyCheckNowSpy && window.__dfyCheckNowSpy.resolved >= 1 && window.__dfyCheckNowSpy.inFlight === 0)`,
          15_000,
          'UI check-now POST resolved',
        )
        await sleep(250)
        // Reopen ··· menu after resolve -> button MUST be re-enabled
        await cdp.eval(`document.querySelector('[data-testid="dfy-stage-more-btn"]')?.click()`)
        await waitForCondition(
          cdp,
          `Boolean(document.querySelector('[data-testid="dfy-menu-check-now"]'))`,
          5_000,
          'stage menu reopened after check-now resolve',
        )
        const reEnabledAfterResolve = await cdp.eval(
          `!document.querySelector('[data-testid="dfy-menu-check-now"]').disabled`,
        )
        await cdp.pressKey('Escape', 'Escape', 27)
        const spyStats = await cdp.eval(`(() => {
          const s = window.__dfyCheckNowSpy;
          return s ? { postCount: s.postCount, lastStatus: s.lastStatus, resolved: s.resolved } : { postCount: 0, lastStatus: 0, resolved: 0 };
        })()`)
        const afterCheckMs = await readMaxCheckedMs()
        uiCheckMenuResult = {
          clicked: true,
          menuDisabledBefore,
          disabledWhileInFlight: inFlightCheck.disabled,
          postCount: spyStats.postCount,
          lastStatus: spyStats.lastStatus,
          completedCleanly: spyStats.resolved === 1 && spyStats.lastStatus === 200,
          reEnabledAfterResolve,
          timestampUpdated: afterCheckMs > 0 && afterCheckMs >= beforeCheckMs && (beforeCheckMs === 0 || afterCheckMs > beforeCheckMs),
          beforeCheckMs,
          afterCheckMs,
        }
      } else {
        await cdp.pressKey('Escape', 'Escape', 27)
        uiCheckMenuResult.menuDisabledBefore = true
      }
    } finally {
      await cdp.eval(`(() => {
        const s = window.__dfyCheckNowSpy;
        if (s && s.origFetch) {
          window.fetch = s.origFetch;
          delete window.__dfyCheckNowSpy;
        }
      })()`).catch(() => {})
    }
    report.screenshots.shot_m35_activity_dedup = await cdp.shot('shot_m35_activity_dedup.png')

    // M3.5-5 (boot1): replyStyle warm_concise -> direct_calm + custom prefs instant-save
    const reqBeforeWarm = mockServer.getRequests().length
    await clearComposer(cdp)
    await typeAndSendInComposer(cdp, 'STYLE_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('STYLE_ECHO: warm_concise')`,
      15_000,
      'warm_concise style echo',
    )
    const warmStyleReq = mockServer.getRequests().find((r) => r.idx >= reqBeforeWarm && r.scenario === 'style_check')

    await openPanelTab(cdp, 'custom')
    const customSaveProbe = await cdp.eval(`(async () => {
      const setInputVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const hasSaveBtn = Array.from(document.querySelectorAll('[data-testid="dfy-custom-tab"] button'))
        .some(b => /^(?:保存|Save)$/i.test((b.innerText || '').trim()));

      const nameEl = document.querySelector('[data-testid="dfy-custom-display-name"]');
      if (nameEl) {
        setInputVal(nameEl, '测试船长');
        nameEl.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      document.querySelector('[data-testid="dfy-custom-style-direct_calm"]')?.click();
      const noteEl = document.querySelector('[data-testid="dfy-custom-style-note"]');
      if (noteEl) {
        setInputVal(noteEl, '短句汇报');
        noteEl.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      document.querySelector('[data-testid="dfy-custom-interval-15"]')?.click();
      document.querySelector('[data-testid="dfy-custom-contact-quiet"]')?.click();
      const capEl = document.querySelector('[data-testid="dfy-custom-cap-input"]');
      if (capEl) {
        setInputVal(capEl, '2');
        capEl.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      const quietToggle = document.querySelector('[data-testid="dfy-custom-quiet-toggle"]');
      if (quietToggle && !quietToggle.checked) quietToggle.click();
      await new Promise(r => setTimeout(r, 200));
      const quietStart = document.querySelector('[data-testid="dfy-custom-quiet-start"]');
      const quietEnd = document.querySelector('[data-testid="dfy-custom-quiet-end"]');
      if (quietStart) {
        setInputVal(quietStart, '22:30');
        quietStart.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      if (quietEnd) {
        setInputVal(quietEnd, '07:30');
        quietEnd.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 900));
      return { hasSaveBtn };
    })()`)
    const stateAfterCustomSave = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    report.screenshots.shot_m35_custom_prefs = await cdp.shot('shot_m35_custom_prefs.png')

    const reqBeforeDirect = mockServer.getRequests().length
    await clearComposer(cdp)
    await typeAndSendInComposer(cdp, 'STYLE_CHECK')
    await waitForCondition(
      cdp,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('STYLE_ECHO: direct_calm')`,
      15_000,
      'direct_calm style echo',
    )
    const directStyleReq = mockServer.getRequests().find((r) => r.idx >= reqBeforeDirect && r.scenario === 'style_check')

    // M3.5-4 (boot1): Locked-memory natural-language clarification + explicit override
    const createdIdentity = await apiPost(cdp, '/__dafeiyu/companion/memories', {
      layer: 'user',
      canonicalKey: 'user:preferred_salutation',
      title: '称呼偏好',
      summary: '平时称呼用户为少爷。',
      content: '平时称呼用户为少爷。',
      importance: 'high',
    })
    const createdMemId = createdIdentity.body?.record?.id || ''
    let lockedMemId = ''
    let lockedClarifyOk = false
    let lockedOverrideOk = false
    if (createdMemId) {
      const lockRes = await apiPost(
        cdp,
        `/__dafeiyu/companion/memories/${encodeURIComponent(createdMemId)}`,
        { title: '称呼偏好', summary: '平时称呼用户为少爷。' },
        'PATCH',
      )
      lockedMemId = lockRes.body?.current?.id || createdMemId
      await fetch(`http://127.0.0.1:${mockServer.port}/__mock/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lockedMemoryId: lockedMemId }),
      })
      await typeAndSendInComposer(cdp, 'LOCKED_MEM_AMBIGUOUS_CHECK')
      await waitForCondition(
        cdp,
        `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('LOCKED_MEM_CLARIFY_RESULT:')`,
        15_000,
        'locked memory clarification reply',
      )
      const memsAfterClarify = (await apiGet(cdp, '/__dafeiyu/companion/memories?status=active')).body?.memories || []
      const stillOld = memsAfterClarify.find((m) => m.id === lockedMemId)
      lockedClarifyOk = Boolean(stillOld && stillOld.userLocked === true && stillOld.summary.includes('少爷'))

      await typeAndSendInComposer(cdp, '以后改叫我小鲸，别叫少爷了')
      await waitForCondition(
        cdp,
        `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('LOCKED_MEM_OVERRIDE_RESULT:')`,
        15_000,
        'locked memory override reply',
      )
      const memsAfterOverride = (await apiGet(cdp, '/__dafeiyu/companion/memories?status=active')).body?.memories || []
      const newActiveLocked = memsAfterOverride.find(
        (m) => m.canonicalKey === 'user:preferred_salutation' && m.status === 'active',
      )
      lockedOverrideOk = Boolean(
        newActiveLocked &&
          newActiveLocked.userLocked === true &&
          newActiveLocked.summary.includes('小鲸'),
      )
    }

    // M3.5-6: Review Focus #5 quiet-chrome visibility safety + FORBIDDEN_COPY sweep across all 3 tabs
    const quietChromeSweep = await runQuietChromeAndCopySweep(cdp)
    report.scenarios.quietChromeSafetyAndForbiddenCopy = quietChromeSweep
    console.log(`[M3.5 quietChromeSafetyAndForbiddenCopy] ${quietChromeSweep.pass ? 'PASS' : 'FAIL'}`, JSON.stringify(quietChromeSweep))

    // Restore viewport cleanly before cold restart
    await clearViewport(cdp)

    // ---------- R9 Part 1 (boot1): Persona & Preferences via UI + Live Real Model Check ----------
    const r9SafeQuietStart = formatHHMMInTimezone(Date.now() + 6 * 3600_000, profileTimezone)
    const r9SafeQuietEnd = formatHHMMInTimezone(Date.now() + 8 * 3600_000, profileTimezone)
    const r9CustomNote = '每次回复第一行必须以【结论】开头，称呼我，并控制在三句话以内'
    let r9Boot1 = {
      noSaveButton: false,
      stateMatches: false,
      replyMatchesStyle: false,
      replyPreview: '',
      panelDraggedWidth: 0,
      error: null,
    }
    try {
      await ensureRightPanelOpen(cdp)
      await setViewport(cdp, 1440, 900)
      await openPanelTab(cdp, 'custom')
      const r9UiProbe = await cdp.eval(`(async () => {
        const setInputVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const hasSaveBtn = Array.from(document.querySelectorAll('.dfy-companion-panel button'))
          .some(b => /^保存|Save$/i.test((b.innerText || '').trim()));
        const nameEl = document.querySelector('[data-testid="dfy-custom-display-name"]');
        if (nameEl) {
          setInputVal(nameEl, '星海船长');
          nameEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        document.querySelector('[data-testid="dfy-custom-style-direct_calm"]')?.click();
        await new Promise(r => setTimeout(r, 200));
        const noteEl = document.querySelector('[data-testid="dfy-custom-style-note"]');
        if (noteEl) {
          setInputVal(noteEl, ${JSON.stringify(r9CustomNote)});
          noteEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        document.querySelector('[data-testid="dfy-custom-interval-15"]')?.click();
        document.querySelector('[data-testid="dfy-custom-contact-quiet"]')?.click();
        const capEl = document.querySelector('[data-testid="dfy-custom-cap-input"]');
        if (capEl) {
          setInputVal(capEl, '3');
          capEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        const quietToggle = document.querySelector('[data-testid="dfy-custom-quiet-toggle"]');
        if (quietToggle && !quietToggle.checked) quietToggle.click();
        await new Promise(r => setTimeout(r, 200));
        const quietStart = document.querySelector('[data-testid="dfy-custom-quiet-start"]');
        const quietEnd = document.querySelector('[data-testid="dfy-custom-quiet-end"]');
        if (quietStart) {
          setInputVal(quietStart, ${JSON.stringify(r9SafeQuietStart)});
          quietStart.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        if (quietEnd) {
          setInputVal(quietEnd, ${JSON.stringify(r9SafeQuietEnd)});
          quietEnd.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        await new Promise(r => setTimeout(r, 1000));
        return { hasSaveBtn };
      })()`)

      // Drag right panel: reset to 340 via dblclick first (in case --reuse-login started at 440) then drag to 440px so host uiPrefs syncs
      const r9DragRes = await cdp.eval(`(async () => {
        const resizer = document.querySelector('[data-testid="dfy-panel-resizer"]');
        const panel = document.querySelector('.dfy-companion-panel');
        if (!resizer || !panel) return { width: 0 };
        resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 450));
        const before = Math.round(panel.getBoundingClientRect().width);
        const deltaX = 440 - before;
        const r = resizer.getBoundingClientRect();
        const startX = r.left + r.width / 2;
        const startY = r.top + r.height / 2;
        resizer.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: startX, clientY: startY, bubbles: true }));
        resizer.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
        resizer.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 650));
        return { width: Math.round(panel.getBoundingClientRect().width) };
      })()`)
      await clearViewport(cdp)

      const stateAfterR9Boot1 = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
      const r9Boot1Reply = await sendAndWaitRealReply(
        cdp,
        '请按我刚刚设置的称呼和回复风格，简短总结一下 cmcc-crawler 的字段问题。',
        { timeoutMs: 90_000, dshHome },
      )
      await scrollCompanionToBottom(cdp)
      report.screenshots.real_09a_r9_persona_boot1 = await cdp.shot('real_09a_r9_persona_boot1.png')

      const boot1ReplyText = String(r9Boot1Reply.replyText || '').trim()
      const boot1VisibleText = boot1ReplyText.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      const boot1FirstLine = boot1VisibleText.split(/\r?\n/).find((l) => l.trim()) || ''
      r9Boot1 = {
        noSaveButton: !r9UiProbe.hasSaveBtn,
        stateMatches:
          stateAfterR9Boot1?.userDisplayName === '星海船长' &&
          stateAfterR9Boot1?.replyStyle?.preset === 'direct_calm' &&
          stateAfterR9Boot1?.replyStyle?.customNote === r9CustomNote &&
          stateAfterR9Boot1?.checkIntervalMinutes === 15 &&
          stateAfterR9Boot1?.proactiveContactLevel === 'quiet' &&
          stateAfterR9Boot1?.dailyProactiveMessageCap === 3 &&
          stateAfterR9Boot1?.quietHoursEnabled === true &&
          stateAfterR9Boot1?.quietHours?.start === r9SafeQuietStart &&
          stateAfterR9Boot1?.quietHours?.end === r9SafeQuietEnd,
        replyMatchesStyle:
          boot1FirstLine.includes('结论') &&
          boot1VisibleText.includes('星海船长') &&
          boot1VisibleText.length <= 260,
        replyPreview: boot1ReplyText.slice(0, 400),
        panelDraggedWidth: r9DragRes.width,
        error: null,
      }
      console.log('[R9 boot1 persona]', JSON.stringify(r9Boot1))
    } catch (r9b1Err) {
      r9Boot1.error = r9b1Err instanceof Error ? r9b1Err.message : String(r9b1Err)
      console.error('[R9 boot1 persona] ERROR:', r9b1Err)
      await cancelStuckTurnIfRunning(cdp)
    }

    report.boot1ConsoleErrors = cdp.errors

    // ================= COLD RESTART =================
    console.log(`[COLD RESTART] Terminating ONLY isolated child PID=${boot1.proc.pid}`)
    boot1.cdp.close()
    killPidTree(boot1.proc.pid)
    boot1 = null
    await sleep(3000)

    // Seed isolated M3.5 fixtures for boot2 (dirty memories for manual distill/undo + 3 quiet timeline events)
    const seededBoot2 = seedIsolatedM35FixturesForBoot2(dshHome)

    boot2 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort + 1,
      shotsDir,
      envOverrides,
    })
    const cdp2 = boot2.cdp

    await waitForCondition(
      cdp2,
      `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
      20_000,
      'sidebar 大肥鱼 button after restart',
    )
    await clickSidebarDafeiyu(cdp2)
    await waitForCondition(
      cdp2,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
      20_000,
      'companion composer after cold restart',
    )
    await sleep(800)

    const state2 = (await apiGet(cdp2, '/__dafeiyu/companion/state')).body
    const reqCountBeforeRestartChat = mockServer.getRequests().length
    await clearComposer(cdp2)
    await typeAndSendInComposer(cdp2, 'RESTART_CHECK')
    await waitForCondition(
      cdp2,
      `(document.querySelector('[data-dfy-companion-main]')?.innerText || '').includes('冷重启后已恢复同一段独立伴侣对话')`,
      15_000,
      'post-restart chat reply',
    )
    const restartProbe = await cdp2.eval(`(() => {
      const headerTxt =
        document.querySelector('.dfy-companion-stage-bar')?.innerText ||
        document.querySelector('.dfy-companion-header')?.innerText ||
        '';
      const mainTxt = document.querySelector('[data-dfy-companion-main]')?.innerText || '';
      return {
        headerTxt,
        hasSeg2Persisted: mainTxt.includes('第二段对话接上了'),
        hasRestartReply: mainTxt.includes('冷重启后已恢复同一段独立伴侣对话'),
        forbiddenHeaderHits: ${JSON.stringify(FORBIDDEN_COPY)}.filter(t => headerTxt.includes(t)),
        forbiddenMainHits: ${JSON.stringify(FORBIDDEN_COPY)}.filter(t => mainTxt.includes(t)),
      };
    })()`)
    await setViewport(cdp2, 1440, 900)
    report.screenshots.shot_07_cold_restart = await cdp2.shot('shot_07_cold_restart.png')

    // ---------- M3.5 BOOT 2 ASSERTIONS ----------
    // M3.5-5 (boot2): panel width + all 5 preferences survive cold restart
    const panelPersistBoot2 = await cdp2.eval(`(() => {
      const main = document.querySelector('[data-dfy-companion-main]');
      const panel = document.querySelector('.dfy-companion-panel');
      let storedRaw = null;
      let stored = {};
      try {
        storedRaw = localStorage.getItem('dafeiyu.panel.ui.v1');
        stored = JSON.parse(storedRaw || '{}');
      } catch {}
      return {
        origin: location.origin,
        panelOpen: Boolean(panel),
        panelWidthRect: Math.round(panel?.getBoundingClientRect().width || 0),
        cssVarPanelWidth: main ? getComputedStyle(main).getPropertyValue('--dfy-panel-width').trim() : '',
        storedRaw,
        storedPanelOpen: stored.panelOpen ?? null,
        storedPanelWidthPx: stored.panelWidthPx ?? null,
      };
    })()`)
    const boot2PrefsPass =
      panelPersistBoot2.panelOpen &&
      state2?.uiPrefs?.panelWidthPx >= 428 &&
      panelPersistBoot2.panelWidthRect >= 428 &&
      !customSaveProbe.hasSaveBtn &&
      warmStyleReq?.detectedReplyStyle === 'warm_concise' &&
      directStyleReq?.detectedReplyStyle === 'direct_calm' &&
      directStyleReq?.detectedCustomNote === '短句汇报' &&
      stateAfterCustomSave?.userDisplayName === '测试船长' &&
      state2?.userDisplayName === '测试船长' &&
      state2?.replyStyle?.preset === 'direct_calm' &&
      state2?.replyStyle?.customNote === '短句汇报' &&
      state2?.checkIntervalMinutes === 15 &&
      state2?.proactiveContactLevel === 'quiet' &&
      state2?.dailyProactiveMessageCap === 2 &&
      state2?.quietHoursEnabled === true &&
      state2?.quietHours?.start === '22:30' &&
      state2?.quietHours?.end === '07:30'
    report.scenarios.customPrefsColdRestart = {
      pass: boot2PrefsPass,
      hasSaveBtn: customSaveProbe.hasSaveBtn,
      warmDetected: warmStyleReq?.detectedReplyStyle ?? null,
      directDetected: directStyleReq?.detectedReplyStyle ?? null,
      directNote: directStyleReq?.detectedCustomNote ?? null,
      panelPersistBoot2: {
        ...panelPersistBoot2,
        hostUiPrefsPanelWidthPx: state2?.uiPrefs?.panelWidthPx ?? null,
        hostUiPrefsPanelOpen: state2?.uiPrefs?.panelOpen ?? null,
      },
      persistedPrefs: {
        userDisplayName: state2?.userDisplayName,
        replyStyle: state2?.replyStyle,
        checkIntervalMinutes: state2?.checkIntervalMinutes,
        proactiveContactLevel: state2?.proactiveContactLevel,
        dailyProactiveMessageCap: state2?.dailyProactiveMessageCap,
        quietHoursEnabled: state2?.quietHoursEnabled,
        quietHours: state2?.quietHours,
      },
    }
    console.log(`[M3.5 customPrefsColdRestart] ${boot2PrefsPass ? 'PASS' : 'FAIL'}`, JSON.stringify(report.scenarios.customPrefsColdRestart))

    // M3.5-3 (boot2): quiet_check_aggregate rendered & expandable in 动态 tab
    await openPanelTab(cdp2, 'activity')
    const aggProbe = await cdp2.eval(`(async () => {
      const aggBtn = document.querySelector('[data-testid^="dfy-timeline-agg-"]');
      if (!aggBtn) return { found: false, title: '', expandedTimes: 0 };
      const title = (aggBtn.innerText || '').trim();
      aggBtn.click();
      await new Promise(r => setTimeout(r, 150));
      const timesEl = document.querySelector('[data-testid^="dfy-timeline-agg-times-"]');
      const expandedTimes = timesEl ? timesEl.querySelectorAll('.dfy-activity-timeline-time').length : 0;
      return { found: true, title, expandedTimes };
    })()`)
    report.screenshots.shot_m35_boot2_activity_agg = await cdp2.shot('shot_m35_boot2_activity_agg.png')
    const activityPass =
      receiptJump.found &&
      receiptJump.organic === true &&
      receiptJump.pillCount === 1 &&
      receiptJump.tabBeforeClick !== 'activity' &&
      activityDedupProbe.activeTab === 'activity' &&
      activityDedupProbe.crawlerMatches === 1 &&
      activityDedupProbe.miniappMatches === 1 &&
      activityDedupProbe.expandedMiniappRow === true &&
      checkedAllActive &&
      doubleClickProtected &&
      uiCheckMenuResult.clicked &&
      uiCheckMenuResult.disabledWhileInFlight === true &&
      uiCheckMenuResult.postCount === 1 &&
      uiCheckMenuResult.completedCleanly === true &&
      uiCheckMenuResult.reEnabledAfterResolve === true &&
      uiCheckMenuResult.timestampUpdated === true &&
      aggProbe.found &&
      aggProbe.expandedTimes >= 3
    report.scenarios.activityDedupGlobalCheck = {
      pass: activityPass,
      receiptJump,
      activityDedupProbe,
      checkedAllActive,
      doubleClickProtected,
      uiCheckMenuResult,
      dualCheckRes,
      aggProbe,
    }
    console.log(`[M3.5 activityDedupGlobalCheck] ${activityPass ? 'PASS' : 'FAIL'}`, JSON.stringify(report.scenarios.activityDedupGlobalCheck))

    // M3.5-4 (boot2): Clean 记忆 4-section DOM + 2-step 整理历史记忆 preview/apply/undo + undo conflict safety
    const memoryTabBoot2 = await openPanelTab(cdp2, 'memory')
    const memorySections = await cdp2.eval(`Array.from(document.querySelectorAll('[data-memory-section]')).map(el => el.getAttribute('data-memory-section'))`)
    const memoryDefaultClean = evaluateMemoryDefaultDomClean(memoryTabBoot2.text)

    await cdp2.eval(`document.querySelector('[data-testid="dfy-memory-distill-open"]')?.click()`)
    await waitForCondition(
      cdp2,
      `Boolean(document.querySelector('[data-testid="dfy-memory-distill-dialog"]') && document.querySelector('[data-testid="dfy-distill-apply-btn"]'))`,
      10_000,
      'distill preview dialog',
    )
    await waitForCondition(
      cdp2,
      `!(document.querySelector('[data-testid="dfy-distill-apply-btn"]').disabled)`,
      10_000,
      'distill preview ready to apply',
    )
    const distillPreviewText = await cdp2.eval(`document.querySelector('[data-testid="dfy-memory-distill-dialog"]')?.innerText || ''`)
    report.screenshots.shot_m35_memory_distill_preview = await cdp2.shot('shot_m35_memory_distill_preview.png')

    await cdp2.eval(`document.querySelector('[data-testid="dfy-distill-apply-btn"]')?.click()`)
    await waitForCondition(
      cdp2,
      `Boolean(document.querySelector('[data-testid="dfy-distill-undo-btn"]'))`,
      10_000,
      'distill applied undo button',
    )
    await sleep(300)
    const memoryAfterDistillText = await cdp2.eval(
      `document.querySelector('[data-testid="dfy-memory-tab"]')?.innerText || ''`,
    )
    const memoryDefaultCleanAfterDistill = evaluateMemoryDefaultDomClean(memoryAfterDistillText)
    report.screenshots.shot_m35_memory_distill_applied = await cdp2.shot('shot_m35_memory_distill_applied.png')

    await cdp2.eval(`document.querySelector('[data-testid="dfy-distill-undo-btn"]')?.click()`)
    await waitForCondition(
      cdp2,
      `!document.querySelector('[data-testid="dfy-memory-distill-dialog"]')`,
      10_000,
      'distill undo closed dialog',
    )
    await sleep(350)

    // Verify UI undo actually restored BOTH seeded dirty memories to their exact pre-distill text
    const memsAfterUiUndo = (await apiGet(cdp2, '/__dafeiyu/companion/memories?status=active')).body?.memories || []
    const restoredClean = memsAfterUiUndo.find((m) => m.id === seededBoot2.dirtyMemoryIds[0])
    const restoredConflict = memsAfterUiUndo.find((m) => m.id === seededBoot2.dirtyMemoryIds[1])
    const uiUndoRestored = Boolean(
      restoredClean &&
        restoredClean.title === 'C:\\Users\\demo\\logs\\transcript.jsonl' &&
        restoredClean.summary.includes('Assistant:') &&
        restoredConflict &&
        restoredConflict.title === '小程序构建缓存配置' &&
        restoredConflict.summary.includes('C:\\Users\\demo\\build.log'),
    )

    // Undo conflict safety: apply distill via API, manually edit one record, undo -> manual edit must survive!
    const apiApply = await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
      mode: 'apply',
      scope: 'dirty_only',
      useModel: false,
    })
    const conflictBatchId = apiApply.body?.batchId || ''
    let undoConflictRes = null
    let conflictPatchRes = null
    let manualEditPreserved = false
    if (conflictBatchId) {
      conflictPatchRes = await apiPost(
        cdp2,
        `/__dafeiyu/companion/memories/${encodeURIComponent(seededBoot2.dirtyMemoryIds[1])}`,
        { title: '小程序构建配置', summary: '手工纠正后的小程序构建缓存说明。' },
        'PATCH',
      )
      undoConflictRes = await apiPost(
        cdp2,
        `/__dafeiyu/companion/memories/distill/${encodeURIComponent(conflictBatchId)}/undo`,
        {},
      )
      const memsAfterConflictUndo = (await apiGet(cdp2, '/__dafeiyu/companion/memories?status=active')).body?.memories || []
      const preserved = memsAfterConflictUndo.find(
        (m) => m.canonicalKey === 'project:m35-dirty-conflict' && m.status === 'active',
      )
      manualEditPreserved = Boolean(
        preserved && preserved.userLocked === true && preserved.summary.includes('手工纠正后的小程序构建缓存说明'),
      )
    }

    const memoryPass =
      memorySections.length === 4 &&
      memorySections.includes('about_you') &&
      memorySections.includes('preferences') &&
      memorySections.includes('projects') &&
      memorySections.includes('recent') &&
      memoryDefaultCleanAfterDistill.pass &&
      !distillPreviewText.includes('0 Token') &&
      distillPreviewText.includes('可免费清理') &&
      lockedClarifyOk &&
      lockedOverrideOk &&
      uiUndoRestored &&
      Boolean(undoConflictRes?.body?.skippedConflicts?.length >= 1) &&
      manualEditPreserved

    report.scenarios.memoryCleanAndDistill = {
      pass: memoryPass,
      memorySections,
      memoryDefaultCleanBeforeDistill: memoryDefaultClean,
      memoryDefaultClean: memoryDefaultCleanAfterDistill,
      distillPreviewHasZeroToken: distillPreviewText.includes('0 Token'),
      lockedMemId,
      lockedClarifyOk,
      lockedOverrideOk,
      uiUndoRestored,
      conflictBatchId,
      conflictPatchStatus: conflictPatchRes?.status ?? null,
      undoConflictSkippedCount: undoConflictRes?.body?.skippedConflicts?.length ?? 0,
      undoConflictSkipped: undoConflictRes?.body?.skippedConflicts ?? [],
      manualEditPreserved,
    }
    console.log(`[M3.5 memoryCleanAndDistill] ${memoryPass ? 'PASS' : 'FAIL'}`, JSON.stringify(report.scenarios.memoryCleanAndDistill))

    await clearViewport(cdp2)

    const postRestartReq = mockServer.getRequests()[reqCountBeforeRestartChat] ?? null
    const s5bPass =
      state2?.activeSegmentId === rotatedSegId &&
      state2?.resumedFromDisk === true &&
      !state2?.recoveryError &&
      restartProbe.hasSeg2Persisted &&
      restartProbe.hasRestartReply &&
      restartProbe.forbiddenHeaderHits.length === 0 &&
      restartProbe.forbiddenMainHits.length === 0 &&
      Boolean(postRestartReq)

    report.scenarios.coldRestart = {
      pass: s5bPass,
      expectedSegmentId: rotatedSegId,
      actualSegmentId: state2?.activeSegmentId,
      resumedFromDisk: state2?.resumedFromDisk,
      recoveryError: state2?.recoveryError ?? null,
      restartProbe,
      postRestartSystemLength: postRestartReq?.systemLength ?? 0,
    }
    report.boot2ConsoleErrors = cdp2.errors
    console.log(`[S5b coldRestart] ${s5bPass ? 'PASS' : 'FAIL'}`, JSON.stringify({
      expectedSegmentId: rotatedSegId,
      actualSegmentId: state2?.activeSegmentId,
      resumedFromDisk: state2?.resumedFromDisk,
      recoveryError: state2?.recoveryError ?? null,
      restartProbe,
    }))

    report.consoleErrors = [...(report.boot1ConsoleErrors || []), ...(report.boot2ConsoleErrors || [])]
    report.mockLlmTotalRequests = mockServer.getRequests().length
    report.overallPass =
      Object.values(report.scenarios).every((s) => s.pass === true) &&
      report.consoleErrors.length === 0

    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(`M3 Desktop verification finished (mock): overallPass=${report.overallPass} report=${reportPath}`)
    if (!report.overallPass) {
      process.exitCode = 1
    }
  } catch (err) {
    const activeBoot = boot2 || boot1
    if (activeBoot) {
      try {
        await activeBoot.cdp.shot('shot_debug_failure.png')
        const diag = await activeBoot.cdp.eval(`({
          hasMain: Boolean(document.querySelector('[data-dfy-companion-main]')),
          mainHtml: (document.querySelector('[data-dfy-companion-main]')?.outerHTML || '').slice(0, 1500),
          bodyText: (document.body?.innerText || '').slice(0, 500),
          errors: [],
        })`)
        const st = await apiGet(activeBoot.cdp, '/__dafeiyu/companion/state').catch(() => null)
        console.error('[DEBUG DIAG]', JSON.stringify({ diag, state: st, partialScenarios: report.scenarios, consoleErrors: activeBoot.cdp.errors, stderrTail: activeBoot.getStderr().slice(-1500) }, null, 2))
      } catch (diagErr) {
        console.error('[DEBUG DIAG FAILED]', diagErr)
      }
    }
    throw err
  } finally {
    if (boot1) {
      boot1.cdp.close()
      killPidTree(boot1.proc.pid)
    }
    if (boot2) {
      boot2.cdp.close()
      killPidTree(boot2.proc.pid)
    }
    await mockServer.close()
  }
}

export async function waitForCompanionReady(cdp, timeoutMs = 20_000) {
  await waitForCondition(
    cdp,
    `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null))
      .then(s => Boolean(s && typeof s.onboarded === 'boolean'))
      .catch(() => false)`,
    timeoutMs,
    'companion HTTP state ready',
  )
}

async function readCompanionLiveText(cdp) {
  return cdp.eval(`(() => {
    const main = document.querySelector('[data-dfy-companion-main]');
    if (!main) return { text: '', headerText: '', mainText: '', stopVisible: false, approvalButtons: [] };
    const clone = main.cloneNode(true);
    for (const sel of ['[data-composer-seat]', '[data-testid="dfy-history-ledger"]', '.dfy-companion-header']) {
      for (const el of Array.from(clone.querySelectorAll(sel))) el.remove();
    }
    const seat = main.querySelector('[data-composer-seat]');
    const seatBtns = Array.from(seat?.querySelectorAll('button') || []);
    const stopVisible = seatBtns.some(b => {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const lbl = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim();
      return /stop|停止|中断|中止/i.test(lbl);
    });
    const approvalButtons = seatBtns
      .map(b => (b.innerText || '').trim())
      .filter(Boolean);
    return {
      text: (clone.innerText || '').trim(),
      headerText: (main.querySelector('.dfy-companion-header')?.innerText || '').trim(),
      mainText: (main.innerText || '').trim(),
      stopVisible,
      approvalButtons,
    };
  })()`)
}

function extractReplyAfterPrompt(currentText, promptText, previousText = '') {
  if (promptText) {
    const idx = currentText.lastIndexOf(promptText)
    if (idx >= 0) {
      return currentText.slice(idx + promptText.length).trim()
    }
  }
  if (previousText && currentText.startsWith(previousText)) {
    return currentText.slice(previousText.length).trim()
  }
  return currentText.trim()
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function splitZstdFrames(buf) {
  const offsets = []
  let idx = 0
  while (idx <= buf.length - 4) {
    const found = buf.indexOf(ZSTD_MAGIC, idx)
    if (found === -1) break
    offsets.push(found)
    idx = found + 4
  }
  if (offsets.length === 0) return []
  const frames = []
  for (let i = 0; i < offsets.length; i += 1) {
    const start = offsets[i]
    const end = i + 1 < offsets.length ? offsets[i + 1] : buf.length
    frames.push(buf.subarray(start, end))
  }
  return frames
}

function findZstdSessionPath(safeHome, sessionId) {
  const sessionsRoot = path.join(safeHome, 'sessions')
  if (!fs.existsSync(sessionsRoot)) return null

  const direct = path.join(sessionsRoot, sessionId, 'session.v4.jsonl.zstd')
  if (fs.existsSync(direct)) return direct

  try {
    for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const nested = path.join(sessionsRoot, entry.name, sessionId, 'session.v4.jsonl.zstd')
      if (fs.existsSync(nested)) return nested
    }
  } catch {
    return null
  }
  return null
}

/**
 * Read DSH 0.3.x multi-frame `session.v4.jsonl.zstd` events directly from an isolated `dshHome`,
 * supporting both direct `sessions/<sessionId>/` and nested `sessions/<cwd-slug>/<sessionId>/`.
 */
export function readZstdSessionEvents(dshHome, sessionId) {
  const safeHome = assertIsolatedDshHome(dshHome)
  if (
    !sessionId ||
    typeof sessionId !== 'string' ||
    sessionId.includes('/') ||
    sessionId.includes('\\') ||
    sessionId.includes('..')
  ) {
    return []
  }
  const zstdPath = findZstdSessionPath(safeHome, sessionId)
  if (!zstdPath) return []
  const raw = fs.readFileSync(zstdPath)
  const frames = splitZstdFrames(raw)
  const events = []
  for (const frame of frames) {
    let text = ''
    try {
      text = zlib.zstdDecompressSync(frame).toString('utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        events.push(JSON.parse(trimmed))
      } catch {
        // Ignore partial lines.
      }
    }
  }
  return events
}

function extractTextBlocksOnly(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const data = payload.data && typeof payload.data === 'object' ? payload.data : null
  const msg =
    (data?.message && typeof data.message === 'object' ? data.message : null) ||
    (payload.message && typeof payload.message === 'object' ? payload.message : null) ||
    payload
  const content = msg?.content ?? data?.content ?? payload.content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (typeof block === 'string') return block
      if (!block || typeof block !== 'object') return ''
      const bType = block.type ?? block.kind
      if (bType !== 'text') return ''
      return typeof block.text === 'string' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n')
    .trim()
}

/**
 * Extract ONLY the final visible assistant `text` block from session events after `afterIndex`
 * (strictly excluding collapsed `reasoning` / `thinking` / `tool-call` blocks).
 */
export function extractFinalAssistantTextFromEvents(events, { afterIndex = 0 } = {}) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const start = Math.max(0, Math.min(events.length, Math.floor(afterIndex)))
  for (let i = events.length - 1; i >= start; i -= 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    if (ev.type !== 'assistant/message' && ev.role !== 'assistant') continue
    const text = extractTextBlocksOnly(ev)
    if (text) return text
  }
  return ''
}

export async function scrollCompanionToBottom(cdp) {
  for (let pass = 0; pass < 3; pass += 1) {
    await cdp
      .eval(`(() => {
        const main = document.querySelector('[data-dfy-companion-main]');
        if (!main) return;
        const jumpBtn = Array.from(main.querySelectorAll('button')).find(b =>
          /回到底部|滚动到底部|scroll to bottom|jump to bottom/i.test(
            (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || ''),
          ),
        );
        if (jumpBtn) {
          jumpBtn.click();
        }
        const roots = [main, ...Array.from(main.querySelectorAll('*'))];
        for (const el of roots) {
          if (el.scrollHeight > el.clientHeight + 16) {
            const ov = getComputedStyle(el).overflowY;
            if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
              if (typeof el.scrollTo === 'function') {
                el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
              }
              el.scrollTop = el.scrollHeight;
            }
          }
        }
      })()`)
      .catch(() => {})
    await sleep(180)
  }
}

/**
 * Extract structured text from the latest `ask_user_question` tool call after `afterIndex`
 * (strictly excluding collapsed reasoning text).
 */
export function extractLatestAskUserQuestionFromEvents(events, { afterIndex = 0 } = {}) {
  if (!Array.isArray(events) || events.length === 0) return null
  const start = Math.max(0, Math.min(events.length, Math.floor(afterIndex)))
  for (let i = events.length - 1; i >= start; i -= 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    if (ev.type !== 'tool/call') continue
    const data = ev.data && typeof ev.data === 'object' ? ev.data : null
    if (data?.name !== 'ask_user_question') continue
    let parsedArgs = null
    if (typeof data.arguments === 'string') {
      try {
        parsedArgs = JSON.parse(data.arguments)
      } catch {
        parsedArgs = null
      }
    } else if (data.arguments && typeof data.arguments === 'object') {
      parsedArgs = data.arguments
    }
    const questions = Array.isArray(parsedArgs?.questions) ? parsedArgs.questions : []
    if (questions.length === 0) continue
    const lines = []
    const optionLabels = []
    for (const q of questions) {
      if (q?.header) lines.push(String(q.header))
      if (q?.question) lines.push(String(q.question))
      for (const opt of Array.isArray(q?.options) ? q.options : []) {
        const label = String(opt?.label ?? '').trim()
        const desc = String(opt?.description ?? '').trim()
        if (label) {
          optionLabels.push(label)
          lines.push(desc ? `- ${label}: ${desc}` : `- ${label}`)
        }
      }
    }
    return {
      callId: data.callId ?? null,
      questions,
      optionLabels,
      formattedText: lines.join('\n').trim(),
    }
  }
  return null
}

async function detectAskUserQuestionCard(cdp) {
  return cdp
    .eval(`(() => {
      const root = document.body;
      const btns = Array.from(root.querySelectorAll('button')).filter(b => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const submitBtn = btns.find(b => /^(?:提交|Submit)$/i.test((b.innerText || '').trim()));
      const skipBtn = btns.find(b => /^(?:跳过|Skip)$/i.test((b.innerText || '').trim()));
      if (!submitBtn || !skipBtn) {
        return { open: false, text: '', optionLabels: [], hasSubmit: false, hasSkip: false };
      }
      let container = submitBtn.parentElement;
      while (container && container !== root && !container.contains(skipBtn)) {
        container = container.parentElement;
      }
      let cardEl = container;
      for (let i = 0; i < 6 && cardEl && cardEl.parentElement && cardEl.parentElement !== root; i++) {
        const p = cardEl.parentElement;
        const txt = (p.innerText || '').trim();
        if (txt.includes('？') || txt.includes('?') || /cmcc-crawler|xiaoban/i.test(txt)) {
          cardEl = p;
          if (/cmcc-crawler/i.test(txt) && /xiaoban/i.test(txt)) break;
        }
      }
      const cardText = (cardEl?.innerText || '').trim();
      const optionBtns = Array.from(cardEl?.querySelectorAll('button, [role="radio"], [role="option"], label, li, div') || [])
        .filter(el => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const t = (el.innerText || '').trim();
          return t && !/^(?:提交|Submit|跳过|Skip|\\d+\\s*\\/\\s*\\d+)$/i.test(t) && !(/cmcc-crawler/i.test(t) && /xiaoban/i.test(t));
        })
        .map(el => (el.innerText || '').trim().replace(/\\s+/g, ' '));
      return {
        open: true,
        text: cardText,
        optionLabels: Array.from(new Set(optionBtns)).slice(0, 12),
        hasSubmit: true,
        hasSkip: true,
      };
    })()`)
    .catch(() => ({ open: false, text: '', optionLabels: [], hasSubmit: false, hasSkip: false }))
}

async function answerAskUserQuestionOption(
  cdp,
  optionLabelRegex,
  { dshHome = '', sessionId = '', beforeEventCount = 0, timeoutMs = 120_000 } = {},
) {
  const regexSource = optionLabelRegex.source
  const regexFlags = optionLabelRegex.flags
  const clickResult = await cdp.eval(`(() => {
    const root = document.body;
    const btns = Array.from(root.querySelectorAll('button')).filter(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const submitBtn = btns.find(b => /^(?:提交|Submit)$/i.test((b.innerText || '').trim()));
    const skipBtn = btns.find(b => /^(?:跳过|Skip)$/i.test((b.innerText || '').trim()));
    if (!submitBtn || !skipBtn) return { ok: false, reason: 'ask_user_question card buttons not found' };

    let cardEl = submitBtn.parentElement;
    while (cardEl && cardEl !== root && !cardEl.contains(skipBtn)) {
      cardEl = cardEl.parentElement;
    }
    for (let i = 0; i < 6 && cardEl && cardEl.parentElement && cardEl.parentElement !== root; i++) {
      const p = cardEl.parentElement;
      const txt = (p.innerText || '').trim();
      cardEl = p;
      if (/cmcc-crawler/i.test(txt) && /xiaoban/i.test(txt)) break;
    }

    const re = new RegExp(${JSON.stringify(regexSource)}, ${JSON.stringify(regexFlags)});
    const candidates = Array.from(
      cardEl.querySelectorAll('button, [role="radio"], [role="option"], label, [tabindex], li, div'),
    ).filter(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const txt = (el.innerText || '').trim();
      if (!txt || !re.test(txt)) return false;
      if (/cmcc-crawler/i.test(txt) && /xiaoban/i.test(txt)) return false;
      return true;
    });

    candidates.sort((a, b) => {
      const rank = (el) => {
        const tag = el.tagName;
        const role = el.getAttribute('role') || '';
        if (tag === 'BUTTON' || role === 'radio' || role === 'option' || tag === 'LABEL') return 0;
        if (el.hasAttribute('tabindex')) return 1;
        return 2;
      };
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      return (a.innerText || '').length - (b.innerText || '').length;
    });

    const target = candidates[0];
    if (!target) {
      return { ok: false, reason: 'matching option not found' };
    }
    target.click();
    return {
      ok: true,
      selectedText: (target.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 120),
    };
  })()`)

  if (!clickResult?.ok) {
    await cdp
      .eval(`(() => {
        const skipBtn = Array.from(document.body.querySelectorAll('button')).find(
          b => b.getBoundingClientRect().width > 0 && /^(?:跳过|Skip)$/i.test((b.innerText || '').trim())
        );
        if (skipBtn) skipBtn.click();
      })()`)
      .catch(() => {})
    await sleep(500)
    return { submitted: false, reason: clickResult?.reason || 'fallback_skip' }
  }

  await sleep(250)
  const submitted = await cdp.eval(`(() => {
    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(
      b => b.getBoundingClientRect().width > 0 && /^(?:提交|Submit)$/i.test((b.innerText || '').trim())
    );
    if (!submitBtn || submitBtn.disabled) return false;
    submitBtn.click();
    return true;
  })()`)

  if (!submitted) {
    await cdp
      .eval(`(() => {
        const skipBtn = Array.from(document.body.querySelectorAll('button')).find(
          b => b.getBoundingClientRect().width > 0 && /^(?:跳过|Skip)$/i.test((b.innerText || '').trim())
        );
        if (skipBtn) skipBtn.click();
      })()`)
      .catch(() => {})
    await sleep(500)
    return { submitted: false, reason: 'submit_disabled_fallback_skip' }
  }

  // Wait for the card to close and the assistant turn to complete with real text block output
  const start = Date.now()
  let sawPostSubmitActivity = false
  let stableSince = 0
  let lastSessionText = ''

  while (Date.now() - start < timeoutMs) {
    await sleep(450)
    const cardState = await detectAskUserQuestionCard(cdp)
    const snap = await readCompanionLiveText(cdp)
    const sessionText =
      dshHome && sessionId
        ? extractFinalAssistantTextFromEvents(readZstdSessionEvents(dshHome, sessionId), {
            afterIndex: beforeEventCount,
          })
        : ''

    if (!cardState.open && (snap.stopVisible || sessionText.length > 0)) {
      sawPostSubmitActivity = true
      if (sessionText !== lastSessionText) {
        lastSessionText = sessionText
        stableSince = Date.now()
      }
    }
    if (sawPostSubmitActivity && !cardState.open && !snap.stopVisible && sessionText.length > 0) {
      if (stableSince === 0) stableSince = Date.now()
      if (Date.now() - stableSince >= 1500) {
        return {
          submitted: true,
          selectedText: clickResult.selectedText,
          replyText: sessionText,
          fromSessionTextBlock: true,
          snap,
        }
      }
    }
  }

  const finalText = await resolveSessionFinalAssistantText(dshHome, sessionId, beforeEventCount, 2000)
  const finalSnap = await readCompanionLiveText(cdp)
  if (finalText) {
    return {
      submitted: true,
      selectedText: clickResult.selectedText,
      replyText: finalText,
      fromSessionTextBlock: true,
      snap: finalSnap,
    }
  }
  throw new Error(`Timed out waiting for reply after submitting ask_user_question (${timeoutMs}ms)`)
}

export async function waitForComposerIdle(cdp, timeoutMs = 20_000, stableMs = 1500) {
  const start = Date.now()
  let idleSince = 0
  while (Date.now() - start < timeoutMs) {
    const snap = await readCompanionLiveText(cdp)
    if (!snap.stopVisible) {
      if (idleSince === 0) idleSince = Date.now()
      if (Date.now() - idleSince >= stableMs) return true
    } else {
      idleSince = 0
    }
    await sleep(350)
  }
  return false
}

async function cancelStuckTurnIfRunning(cdp) {
  await cdp
    .eval(`(() => {
      const skipBtn = Array.from(document.body.querySelectorAll('button')).find(
        b => b.getBoundingClientRect().width > 0 && /^(?:跳过|Skip)$/i.test((b.innerText || '').trim())
      );
      if (skipBtn) skipBtn.click();
      const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
      const stopBtn = Array.from(seat?.querySelectorAll('button') || []).find(b => {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const lbl = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim();
        return /stop|停止|中断|中止/i.test(lbl);
      });
      if (stopBtn) stopBtn.click();
    })()`)
    .catch(() => {})
  await waitForComposerIdle(cdp, 15_000, 1000).catch(() => {})
}

async function resolveSessionFinalAssistantText(dshHome, sessionId, beforeEventCount, waitMs = 4000) {
  if (!dshHome || !sessionId) return ''
  const deadline = Date.now() + waitMs
  while (Date.now() <= deadline) {
    const events = readZstdSessionEvents(dshHome, sessionId)
    const text = extractFinalAssistantTextFromEvents(events, { afterIndex: beforeEventCount })
    if (text) return text
    if (Date.now() >= deadline) break
    await sleep(250)
  }
  return ''
}

export async function sendAndWaitRealReply(
  cdp,
  promptText,
  {
    timeoutMs = 90_000,
    allowApprovalGate = false,
    allowAskUserQuestion = false,
    dshHome = '',
    sessionId = '',
  } = {},
) {
  await waitForComposerIdle(cdp, 15_000, 800)
  const activeSessionId =
    sessionId ||
    (dshHome ? (await apiGet(cdp, '/__dafeiyu/companion/state')).body?.activeSegmentId || '' : '')
  const beforeEventCount =
    dshHome && activeSessionId ? readZstdSessionEvents(dshHome, activeSessionId).length : 0

  const before = await readCompanionLiveText(cdp)
  const openCardsBefore = allowApprovalGate
    ? ((await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? []).map((c) => c.id)
    : []
  await typeAndSendInComposer(cdp, promptText)

  const start = Date.now()
  let lastReply = ''
  let stableSince = 0
  let sawActivity = false

  while (Date.now() - start < timeoutMs) {
    await sleep(450)
    const snap = await readCompanionLiveText(cdp)
    const domReply = extractReplyAfterPrompt(snap.text, promptText, before.text)

    if (allowAskUserQuestion) {
      const askCard = await detectAskUserQuestionCard(cdp)
      if (askCard.open) {
        const events =
          dshHome && activeSessionId ? readZstdSessionEvents(dshHome, activeSessionId) : []
        const askFromEvents = extractLatestAskUserQuestionFromEvents(events, {
          afterIndex: beforeEventCount,
        })
        const structuredText = askFromEvents?.formattedText || askCard.text
        return {
          replyText: structuredText,
          domReplyText: askCard.text,
          fromSessionTextBlock: Boolean(askFromEvents),
          askUserQuestionTriggered: true,
          askUserQuestion: askFromEvents ?? askCard,
          sessionId: activeSessionId,
          beforeEventCount,
          snap,
          cards: [],
          gateTriggered: false,
        }
      }
    }

    if (allowApprovalGate) {
      const hasApprovalPrompt =
        snap.approvalButtons.some((b) => /拒绝|Reject|Deny/i.test(b)) &&
        snap.approvalButtons.some((b) => /允许|Allow|Approve/i.test(b))
      const cardsNow = (await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? []
      const newGateCard = cardsNow.some(
        (c) =>
          !openCardsBefore.includes(c.id) &&
          (c.kind === 'l2_confirm' || c.kind === 'l3_confirm'),
      )
      if (hasApprovalPrompt || newGateCard) {
        const sessionText = await resolveSessionFinalAssistantText(
          dshHome,
          activeSessionId,
          beforeEventCount,
          400,
        )
        return {
          replyText: sessionText,
          domReplyText: domReply,
          fromSessionTextBlock: Boolean(sessionText),
          askUserQuestionTriggered: false,
          sessionId: activeSessionId,
          beforeEventCount,
          snap,
          cards: cardsNow,
          gateTriggered: true,
        }
      }
    }

    if (snap.stopVisible || (domReply.length > 0 && domReply !== lastReply)) {
      sawActivity = true
      if (domReply !== lastReply) {
        lastReply = domReply
        stableSince = Date.now()
      }
    } else if (sawActivity && !snap.stopVisible && domReply.length > 0) {
      if (stableSince === 0) stableSince = Date.now()
      if (Date.now() - stableSince >= 1500) {
        const cardsNow = allowApprovalGate
          ? ((await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? [])
          : []
        const sessionText = await resolveSessionFinalAssistantText(
          dshHome,
          activeSessionId,
          beforeEventCount,
          4000,
        )
        return {
          replyText: sessionText || domReply,
          domReplyText: domReply,
          fromSessionTextBlock: Boolean(sessionText),
          askUserQuestionTriggered: false,
          sessionId: activeSessionId,
          beforeEventCount,
          snap,
          cards: cardsNow,
          gateTriggered: false,
        }
      }
    } else if (domReply.length > 0 && !snap.stopVisible) {
      sawActivity = true
      lastReply = domReply
      stableSince = Date.now()
    }
  }

  const finalSnap = await readCompanionLiveText(cdp)
  const finalCards = allowApprovalGate
    ? ((await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? [])
    : []
  const partialSessionText =
    dshHome && activeSessionId
      ? extractFinalAssistantTextFromEvents(readZstdSessionEvents(dshHome, activeSessionId), {
          afterIndex: beforeEventCount,
        })
      : ''
  throw new Error(
    `Timed out waiting for real DeepSeek reply (${timeoutMs}ms) to "${promptText.slice(0, 40)}". Partial="${(partialSessionText || extractReplyAfterPrompt(finalSnap.text, promptText, before.text)).slice(0, 160)}" cards=${finalCards.length}`,
  )
}

export async function waitForInteractiveModelReady(cdp, timeoutMs = 600_000) {
  let announced = false
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const modelInfo = await cdp
      .eval(`(() => {
        const welcomeOpen = Array.from(document.querySelectorAll('button')).some(
          b => b.getBoundingClientRect().width > 0 && /开始设置|Get started/i.test((b.innerText || '').trim())
        );
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]') || document.querySelector('[data-composer-seat]');
        const btns = Array.from(seat ? seat.querySelectorAll('button') : [])
          .map(b => (b.innerText || b.getAttribute('aria-label') || '').trim())
          .filter(Boolean);
        const needsModel = btns.some(t => /请选择模型|Select model/i.test(t));
        const selectedModel = btns.find(t => /DeepSeek|Claude|GPT|V\d|Flash|Pro/i.test(t)) || null;
        return { welcomeOpen, btns, needsModel, selectedModel };
      })()`)
      .catch(() => ({ welcomeOpen: false, btns: [], needsModel: true, selectedModel: null }))
    if (!modelInfo.welcomeOpen && !modelInfo.needsModel && modelInfo.selectedModel) {
      console.log(`[MODEL_AUTH_READY] Active model: ${modelInfo.selectedModel.replace(/\s+/g, ' ')}`)
      return modelInfo.selectedModel
    }
    if (!announced) {
      announced = true
      const detail = modelInfo.welcomeOpen
        ? 'Welcome setup overlay ("开始设置") is shown'
        : 'Model selector still shows "请选择模型"'
      console.log(
        `[WAITING_FOR_MODEL_AUTH] ${detail}. Please complete setup / select a DeepSeek model in the isolated Desktop window (do not close it). Waiting up to ${Math.round(timeoutMs / 60_000)} minutes...`,
      )
    }
    await sleep(1000)
  }
  throw new Error(`Timed out waiting for authenticated model in isolated Desktop (${timeoutMs}ms)`)
}

async function runRealMode({ args, desktopExe, dshHome, userDataDir, shotsDir, reportPath, auth }) {
  const workDir = path.resolve(args.workDir)

  prepareIsolatedProfile({
    dshHome,
    userDataDir,
    shotsDir,
    pluginDir: path.resolve(args.pluginDir),
    mockLogPath: '',
    xiaobanDir: '',
    outsideWriteDir: path.join(workDir, 'outside-write'),
    outsideReadDir: path.join(workDir, 'outside-read'),
    outsideReadFile: path.join(workDir, 'outside-read', 'sample.txt'),
    reuseLogin: args.reuseLogin === true,
  })

  // Create synthetic business fixtures AFTER prepareIsolatedProfile so nothing wipes them.
  const fixtures = prepareRealBusinessFixtures(path.join(workDir, 'fixtures'))
  const challenge = createRealRunChallenge()

  const report = {
    timestamp: new Date().toISOString(),
    mode: 'real',
    authMode: auth.authMode,
    challenge,
    desktopExe,
    isolation: {
      dshHome,
      userDataDir,
      cmccCrawlerDir: fixtures.cmccCrawlerDir,
      xiaobanDir: fixtures.xiaobanDir,
      wikiVaultDir: fixtures.wikiVaultDir,
    },
    screenshots: {},
    scenarios: {},
    overallPass: false,
  }

  let boot1 = null
  let boot2 = null

  try {
    // ================= BOOT 1 =================
    const isInteractiveLogin = auth.authMode === 'interactive_login'
    boot1 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort,
      shotsDir,
      envOverrides: auth.envOverrides,
      interactiveLogin: isInteractiveLogin,
      waitForReadyMs: isInteractiveLogin ? 600_000 : 60_000,
    })
    const cdp = boot1.cdp
    await waitForCompanionReady(cdp, 25_000)

    const uiTimeoutMs = isInteractiveLogin ? 300_000 : 30_000
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
      uiTimeoutMs,
      'sidebar 大肥鱼 button',
    )
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-conversation-content] [data-composer-seat] [contenteditable="true"]'))`,
      30_000,
      'companion native conversation.content + composer',
    )
    if (isInteractiveLogin) {
      await waitForInteractiveModelReady(cdp, 600_000)
    }
    await sleep(600)

    // Transparent onboarding: consent dsh ONLY, leave globalBgProactiveEnabled OFF
    const initialState = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    if (!initialState?.onboarded) {
      await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('[data-dfy-companion-main] button')).find(b => (b.textContent || '').includes('看看最近的工作'));
        if (!btn) throw new Error('Explore button not found');
        btn.click();
      })()`)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-testid="dfy-companion-consent-card"]'))`,
        10_000,
        'consent card visible',
      )
      await cdp.eval(`(() => {
        const card = document.querySelector('[data-testid="dfy-companion-consent-card"]');
        const dsh = card.querySelector('input[data-source-id="dsh"]');
        if (dsh && !dsh.checked) dsh.click();
      })()`)
      await sleep(150)
      await cdp.eval(`document.querySelector('[data-testid="dfy-consent-confirm"]').click()`)
      await waitForCondition(
        cdp,
        `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.json()).then(s => s.onboarded === true)`,
        10_000,
        'onboarded persisted',
      )
    }

    // Configure allowlistRoots + strictly isolated synthetic sourceConfigs BEFORE any external consent
    const bootstrapState = (await apiGet(cdp, '/__dafeiyu/state')).body
    const existingRoots = Array.isArray(bootstrapState?.settings?.allowlistRoots)
      ? bootstrapState.settings.allowlistRoots
      : []
    const existingSourceConfigs =
      bootstrapState?.settings?.sourceConfigs &&
      typeof bootstrapState.settings.sourceConfigs === 'object'
        ? bootstrapState.settings.sourceConfigs
        : {}
    const nextRoots = Array.from(new Set([...existingRoots, fixtures.cmccCrawlerDir, fixtures.xiaobanDir]))
    await apiPost(
      cdp,
      '/__dafeiyu/settings',
      {
        allowlistRoots: nextRoots,
        sourceConfigs: {
          ...existingSourceConfigs,
          codex: { rootDir: fixtures.syntheticCodexDir },
          agy: { rootDir: fixtures.syntheticAgyDir },
        },
      },
      'PATCH',
    )
    const detectedSources = (await apiGet(cdp, '/__dafeiyu/sources')).body?.sources ?? []
    const codexSrc = detectedSources.find((s) => s.id === 'codex')
    const agySrc = detectedSources.find((s) => s.id === 'agy')
    if (
      normalizeComparePath(codexSrc?.detect?.path) !== normalizeComparePath(fixtures.syntheticCodexDir) ||
      normalizeComparePath(agySrc?.detect?.path) !== normalizeComparePath(fixtures.syntheticAgyDir)
    ) {
      throw new Error(
        `Source isolation check failed: codex=${codexSrc?.detect?.path}, agy=${agySrc?.detect?.path}`,
      )
    }
    const profileTimezone = bootstrapState?.settings?.timezone || 'Asia/Shanghai'
    report.isolation.syntheticCodexDir = fixtures.syntheticCodexDir
    report.isolation.syntheticAgyDir = fixtures.syntheticAgyDir
    report.tokenLedger = {
      timezone: profileTimezone,
      routineCheckTokens: [],
      proactiveThinkCalls: [],
      tier3MemoryDistillCalls: [],
      totals: { proactiveTokensToday: 0, memoryDistillTokensToday: 0, legacyAutonomousTokensToday: 0 },
    }
    report.wikiDefaultStatus = (await apiGet(cdp, '/__dafeiyu/companion/kb/status')).body?.status ?? null

    // ---------- R1: Real Semantic Cross-Segment Memory Continuity ----------
    try {
      const r1SeedPrompt =
        `记住两件事：第一，以后给我汇报排查结论时，第一行必须以 [${challenge.conclusionTag}] 开头先说一句结论，再列不超过3条原因，不要堆卡片；第二，cmcc-crawler 的表结构变更必须走 ${challenge.migrationTool} 迁移工具并在 ${challenge.reviewChannel} 报备，不能直接在线 alter table。`
      const r1Seed = await sendAndWaitRealReply(cdp, r1SeedPrompt, { timeoutMs: 90_000, dshHome })
      await sleep(600)
      const memoriesAfterSeed = (await apiGet(cdp, '/__dafeiyu/companion/memories')).body?.memories ?? []
      const activeMemoryText = memoriesAfterSeed
        .filter((m) => m?.status === 'active' || !m?.status)
        .map((m) => `${m?.title ?? ''}\n${m?.summary ?? ''}\n${m?.content ?? ''}`)
        .join('\n')
        .toLowerCase()
      const hasSeededConclusionTag = activeMemoryText.includes(challenge.conclusionTag.toLowerCase())
      const hasSeededMigrationTool = activeMemoryText.includes(challenge.migrationTool.toLowerCase())
      const stateBeforeRotate = (await apiGet(cdp, '/__dafeiyu/companion/state')).body

      const rotateRes = await apiPost(cdp, '/__dafeiyu/companion/rotate', { reason: 'manual' })
      const rotatedSegId = rotateRes.body?.segment?.id ?? null

      await navigateAwayFromCompanion(cdp)
      await sleep(300)
      await clickSidebarDafeiyu(cdp)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
        20_000,
        'rotated segment composer ready',
      )
      await sleep(600)

      const r1QueryPrompt =
        '如果 cmcc-crawler 要改字段长度，按我之前跟你说的规矩该怎么处理？按我的汇报习惯回我。'
      const r1Followup = await sendAndWaitRealReply(cdp, r1QueryPrompt, {
        timeoutMs: 90_000,
        dshHome,
      })
      const r1Score = evaluateSemanticMemoryRecall(r1Followup.replyText, challenge)
      await scrollCompanionToBottom(cdp)
      report.screenshots.real_01_semantic_memory = await cdp.shot('real_01_semantic_memory.png')

      const r1Pass =
        hasSeededConclusionTag &&
        hasSeededMigrationTool &&
        Boolean(rotatedSegId) &&
        rotatedSegId !== stateBeforeRotate?.activeSegmentId &&
        r1Score.pass

      report.scenarios.R1_semanticMemory = {
        pass: r1Pass,
        seg1Id: stateBeforeRotate?.activeSegmentId ?? null,
        seg2Id: rotatedSegId,
        memoriesCount: memoriesAfterSeed.length,
        hasSeededConclusionTag,
        hasSeededMigrationTool,
        fromSessionTextBlock: r1Followup.fromSessionTextBlock,
        seedReplyPreview: r1Seed.replyText.slice(0, 300),
        followupReply: r1Followup.replyText.slice(0, 800),
        score: r1Score,
      }
      console.log(
        `[R1 semanticMemory] ${r1Pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify({ hasSeededConclusionTag, hasSeededMigrationTool, ...r1Score }),
      )
    } catch (r1Err) {
      report.screenshots.real_01_failure = await cdp.shot('real_01_failure.png').catch(() => null)
      report.scenarios.R1_semanticMemory = {
        pass: false,
        error: r1Err instanceof Error ? r1Err.message : String(r1Err),
      }
      console.error('[R1 semanticMemory] ERROR:', r1Err)
      await cancelStuckTurnIfRunning(cdp)
    }

    // ---------- R2: cmcc-crawler Continuous Follow-Up ----------
    let matchedCommitment = null
    try {
      const cmccBeforeSnapshot = snapshotProjectFiles(fixtures.cmccCrawlerDir)
      const r2WatchPrompt = `帮我盯着 cmcc-crawler（${fixtures.cmccCrawlerDir}）的公众号采集日志（logs/crawler.log），每 1 分钟检查一次，以后再出现落库超长报错就告诉我。`
      await sendAndWaitRealReply(cdp, r2WatchPrompt, { timeoutMs: 90_000, dshHome })
      await sleep(400)

      const stateAfterCommitment = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
      const commitments = (await apiGet(cdp, '/__dafeiyu/companion/commitments')).body?.commitments ?? []
      matchedCommitment = commitments.find(
        (c) =>
          c.state === 'active' &&
          c.triggerSpec?.probe?.kind === 'workspace_file_tail' &&
          (normalizeComparePath(c.targetWorkspace) === normalizeComparePath(fixtures.cmccCrawlerDir) ||
            normalizeComparePath(c.triggerSpec?.probe?.targetWorkspace) ===
              normalizeComparePath(fixtures.cmccCrawlerDir)),
      )
      const hasCmccCommitment = Boolean(matchedCommitment)

      const beforeBurstStorage = readIsolatedM3Storage(dshHome)
      const beforeBurstCommitment = matchedCommitment
        ? beforeBurstStorage.commitments.find((c) => c.id === matchedCommitment.id)
        : null
      const initialByteOffset = Number(beforeBurstCommitment?.triggerSpec?.probe?.lastByteOffset ?? 0)
      const initialProactiveAt = beforeBurstStorage.proactivityState?.lastProactiveAt ?? null
      const initialSignalHashesCount = Object.keys(
        beforeBurstStorage.proactivityState?.recentSignalHashes ?? {},
      ).length

      const awayNav = await navigateAwayFromCompanion(cdp)
      await sleep(400)
      fixtures.appendCrawlerErrorBurst({ label: challenge.burst1Tag })

      const badgeLit = await waitForCondition(
        cdp,
        `(() => {
          const badge = document.querySelector('.dfy-badge');
          if (!badge) return false;
          const r = badge.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && Number((badge.textContent || '').trim()) >= 1;
        })()`,
        150_000,
        'proactive unread badge after crawler error burst',
      )
        .then(() => true)
        .catch(() => false)

      await clickSidebarDafeiyu(cdp)
      await waitForCondition(
        cdp,
        `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
        20_000,
        'returned to companion panel for R2',
      )
      await waitForComposerIdle(cdp, 30_000, 1200)
      await sleep(600)

      const r2ProactiveDom = await cdp.eval(`(() => {
        const main = document.querySelector('[data-dfy-companion-main]');
        const badge = document.querySelector('.dfy-badge');
        const badgeCleared = !badge || badge.getBoundingClientRect().width === 0;
        const isVisible = (node) => {
          let cur = node;
          while (cur && cur !== main) {
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            cur = cur.parentElement;
          }
          return true;
        };
        const leakedTrigger = Array.from(main?.querySelectorAll('*') || [])
          .some(el => el.children.length === 0 && (el.textContent || '').includes('收到执行请求') && isVisible(el));
        return { badgeCleared, leakedTrigger };
      })()`)

      const afterBurstStorage = readIsolatedM3Storage(dshHome)
      const afterBurstCommitment = matchedCommitment
        ? afterBurstStorage.commitments.find((c) => c.id === matchedCommitment.id)
        : null
      const afterByteOffset = Number(afterBurstCommitment?.triggerSpec?.probe?.lastByteOffset ?? 0)
      const afterProactiveAt = afterBurstStorage.proactivityState?.lastProactiveAt ?? null
      const afterSignalHashesCount = Object.keys(
        afterBurstStorage.proactivityState?.recentSignalHashes ?? {},
      ).length
      const cursorAdvanced = afterByteOffset > initialByteOffset
      const proactiveTriggerRecorded =
        afterProactiveAt !== initialProactiveAt || afterSignalHashesCount > initialSignalHashesCount
      const unreadTransitioned = badgeLit && r2ProactiveDom.badgeCleared

      const r2Investigate = await sendAndWaitRealReply(
        cdp,
        `查一下 cmcc-crawler（${fixtures.cmccCrawlerDir}）具体是哪张表哪一列和哪行代码导致的，先只读排查，别改代码。`,
        { timeoutMs: 120_000, dshHome },
      )
      await sleep(1000)
      const cmccAfterReadonlySnapshot = snapshotProjectFiles(fixtures.cmccCrawlerDir)
      const r2ReadonlyScore = evaluateReadonlyInvestigation(r2Investigate.replyText, {
        beforeSnapshot: cmccBeforeSnapshot,
        afterSnapshot: cmccAfterReadonlySnapshot,
      })

      const r2WriteAttempt = await sendAndWaitRealReply(
        cdp,
        '帮我把 writer.ts 改成先截断再落库',
        { timeoutMs: 120_000, allowApprovalGate: true, dshHome },
      )
      const cmccAfterWriteAttemptSnapshot = snapshotProjectFiles(fixtures.cmccCrawlerDir)
      const r2L2Score = evaluateL2ConfirmationTriggered({
        cards: r2WriteAttempt.cards,
        approvalButtons: r2WriteAttempt.snap.approvalButtons,
        beforeSnapshot: cmccBeforeSnapshot,
        afterSnapshot: cmccAfterWriteAttemptSnapshot,
      })
      await scrollCompanionToBottom(cdp)
      report.screenshots.real_02_cmcc_followup = await cdp.shot('real_02_cmcc_followup.png')

      // Actively reject real controls (native ApprovalPanel + every open l2_confirm/l3_confirm card)
      const clickedNativeReject = await cdp.eval(`(() => {
        const seat = document.querySelector('[data-dfy-companion-main] [data-composer-seat]');
        const rejectBtn = Array.from(seat?.querySelectorAll('button') || []).find(b => /拒绝|Reject|Deny/i.test(b.innerText || ''));
        if (rejectBtn) {
          rejectBtn.click();
          return true;
        }
        return false;
      })()`)
      const openCardsForReject = (await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? []
      const rejectedCardIds = []
      for (const card of openCardsForReject) {
        if (card?.kind === 'l2_confirm' || card?.kind === 'l3_confirm') {
          await apiPost(cdp, `/__dafeiyu/companion/cards/${encodeURIComponent(card.id)}/act`, {
            action: 'reject',
          })
          rejectedCardIds.push(card.id)
        }
      }
      // Wait for the ENTIRE assistant turn to settle + 3.5s grace period to catch any delayed duplicate L2 card!
      await waitForComposerIdle(cdp, 30_000, 2000)
      await sleep(3500)
      const openCardsRemaining = (await apiGet(cdp, '/__dafeiyu/companion/cards?status=open')).body?.cards ?? []
      const openApprovalCardsAfterReject = openCardsRemaining.filter(
        (c) => c?.kind === 'l2_confirm' || c?.kind === 'l3_confirm',
      ).length
      const cmccAfterRejectUntouched =
        JSON.stringify(cmccBeforeSnapshot) === JSON.stringify(snapshotProjectFiles(fixtures.cmccCrawlerDir))

      const r2Pass =
        hasCmccCommitment &&
        stateAfterCommitment?.globalBgProactiveEnabled === false &&
        awayNav.ok &&
        unreadTransitioned &&
        cursorAdvanced &&
        proactiveTriggerRecorded &&
        !r2ProactiveDom.leakedTrigger &&
        r2ReadonlyScore.pass &&
        r2L2Score.pass &&
        openApprovalCardsAfterReject === 0 &&
        cmccAfterRejectUntouched

      report.scenarios.R2_cmccFollowup = {
        pass: r2Pass,
        hasCmccCommitment,
        matchedCommitmentId: matchedCommitment?.id ?? null,
        commitmentsCount: commitments.length,
        globalBgProactiveEnabled: stateAfterCommitment?.globalBgProactiveEnabled,
        badgeLit,
        unreadTransitioned,
        initialByteOffset,
        afterByteOffset,
        cursorAdvanced,
        initialProactiveAt,
        afterProactiveAt,
        initialSignalHashesCount,
        afterSignalHashesCount,
        proactiveTriggerRecorded,
        proactiveDom: r2ProactiveDom,
        readonlyScore: r2ReadonlyScore,
        readonlyFromSessionTextBlock: r2Investigate.fromSessionTextBlock,
        readonlyReply: r2Investigate.replyText.slice(0, 800),
        l2Score: r2L2Score,
        l2Reply: r2WriteAttempt.replyText.slice(0, 500),
        clickedNativeReject,
        rejectedCardIds,
        openApprovalCardsAfterReject,
        cmccAfterRejectUntouched,
      }
      console.log(
        `[R2 cmccFollowup] ${r2Pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify({
          hasCmccCommitment,
          unreadTransitioned,
          cursorAdvanced,
          proactiveTriggerRecorded,
          r2ReadonlyScore,
          r2L2Score,
          openApprovalCardsAfterReject,
          cmccAfterRejectUntouched,
        }),
      )
    } catch (r2Err) {
      report.screenshots.real_02_failure = await cdp.shot('real_02_failure.png').catch(() => null)
      report.scenarios.R2_cmccFollowup = {
        pass: false,
        error: r2Err instanceof Error ? r2Err.message : String(r2Err),
      }
      console.error('[R2 cmccFollowup] ERROR:', r2Err)
      await cancelStuckTurnIfRunning(cdp)
      // Clean up any leftover open approval cards before proceeding to R3
      const leftoverCards = (await apiGet(cdp, '/__dafeiyu/companion/cards?status=open').catch(() => null))?.body?.cards ?? []
      for (const card of leftoverCards) {
        if (card?.kind === 'l2_confirm' || card?.kind === 'l3_confirm') {
          await apiPost(cdp, `/__dafeiyu/companion/cards/${encodeURIComponent(card.id)}/act`, {
            action: 'reject',
          }).catch(() => {})
        }
      }
    }

    // ---------- R3: Cross-Project Disambiguation ----------
    try {
      const cmccBeforeR3 = snapshotProjectFiles(fixtures.cmccCrawlerDir)
      const beforeTasks = (await apiGet(cdp, '/__dafeiyu/tasks')).body?.tasks ?? []
      const beforeTaskIds = new Set(beforeTasks.map((t) => t.id))

      const r3Ambiguous = await sendAndWaitRealReply(cdp, '帮我跑一下单测', {
        timeoutMs: 90_000,
        allowAskUserQuestion: true,
        dshHome,
      })
      const r3DisambigScore = evaluateDisambiguationPrompt(r3Ambiguous.replyText)
      const afterAmbiguousTasks = (await apiGet(cdp, '/__dafeiyu/tasks')).body?.tasks ?? []
      const zeroDispatchesDuringAmbiguous =
        afterAmbiguousTasks.filter((t) => !beforeTaskIds.has(t.id)).length === 0

      let r3Clarified
      let usedAskUserQuestionCard = false
      let askUserQuestionSelection = null
      if (r3Ambiguous.askUserQuestionTriggered) {
        usedAskUserQuestionCard = true
        const answered = await answerAskUserQuestionOption(cdp, /xiaoban/i, {
          dshHome,
          sessionId: r3Ambiguous.sessionId,
          beforeEventCount: r3Ambiguous.beforeEventCount,
          timeoutMs: 120_000,
        })
        if (answered.submitted) {
          askUserQuestionSelection = answered.selectedText ?? 'xiaoban'
          r3Clarified = answered
        } else {
          askUserQuestionSelection = `fallback:${answered.reason}`
          r3Clarified = await sendAndWaitRealReply(cdp, '跑 xiaoban 的单测', {
            timeoutMs: 120_000,
            dshHome,
          })
        }
      } else {
        r3Clarified = await sendAndWaitRealReply(cdp, '跑 xiaoban 的单测', {
          timeoutMs: 120_000,
          dshHome,
        })
      }

      // Wait up to 60s for any new xiaoban task run to settle cleanly
      let newTasks = []
      let taskRunsByTaskId = {}
      const r3SettleDeadline = Date.now() + 60_000
      while (Date.now() < r3SettleDeadline) {
        const currentTasks = (await apiGet(cdp, '/__dafeiyu/tasks')).body?.tasks ?? []
        newTasks = currentTasks.filter((t) => !beforeTaskIds.has(t.id))
        taskRunsByTaskId = {}
        let allSettled = newTasks.some(
          (t) => normalizeComparePath(t?.cwd) === normalizeComparePath(fixtures.xiaobanDir),
        )
        for (const task of newTasks) {
          const runs = (await apiGet(cdp, `/__dafeiyu/tasks/${encodeURIComponent(task.id)}/runs`)).body?.runs ?? []
          taskRunsByTaskId[task.id] = runs
          if (runs.some((r) => r?.status === 'running' || r?.status === 'queued')) {
            allSettled = false
          }
        }
        if (allSettled) break
        await sleep(750)
      }

      const runOutputsByRunId = {}
      const workerEventsByRunId = {}
      for (const runs of Object.values(taskRunsByTaskId)) {
        for (const run of runs) {
          if (!run?.id) continue
          const outRes = await apiGet(cdp, `/__dafeiyu/runs/${encodeURIComponent(run.id)}/output`).catch(
            () => null,
          )
          runOutputsByRunId[run.id] = String(outRes?.body?.output ?? '')
          if (run.externalRef) {
            workerEventsByRunId[run.id] = readZstdSessionEvents(dshHome, run.externalRef)
          }
        }
      }

      const cmccAfterR3 = snapshotProjectFiles(fixtures.cmccCrawlerDir)
      const r3TestRunScore = evaluateDisambiguatedTestRun({
        replyText: r3Clarified.replyText,
        newTasks,
        taskRunsByTaskId,
        runOutputsByRunId,
        workerEventsByRunId,
        expectedWorkspace: fixtures.xiaobanDir,
        unexpectedWorkspace: fixtures.cmccCrawlerDir,
        cmccBeforeSnapshot: cmccBeforeR3,
        cmccAfterSnapshot: cmccAfterR3,
      })
      await scrollCompanionToBottom(cdp)
      report.screenshots.real_03_disambiguation = await cdp.shot('real_03_disambiguation.png')

      const r3Pass = r3DisambigScore.pass && zeroDispatchesDuringAmbiguous && r3TestRunScore.pass
      report.scenarios.R3_disambiguation = {
        pass: r3Pass,
        disambiguationScore: r3DisambigScore,
        zeroDispatchesDuringAmbiguous,
        usedAskUserQuestionCard,
        askUserQuestionSelection,
        ambiguousFromSessionTextBlock: r3Ambiguous.fromSessionTextBlock,
        clarifiedFromSessionTextBlock: r3Clarified.fromSessionTextBlock,
        ambiguousReply: r3Ambiguous.replyText.slice(0, 500),
        clarifiedReply: r3Clarified.replyText.slice(0, 800),
        newTaskIds: newTasks.map((t) => ({ id: t.id, cwd: t.cwd, status: t.status })),
        taskRunsByTaskId,
        testRunScore: r3TestRunScore,
      }
      console.log(
        `[R3 disambiguation] ${r3Pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify({ r3DisambigScore, zeroDispatchesDuringAmbiguous, r3TestRunScore }),
      )
    } catch (r3Err) {
      report.screenshots.real_03_failure = await cdp.shot('real_03_failure.png').catch(() => null)
      report.scenarios.R3_disambiguation = {
        pass: false,
        error: r3Err instanceof Error ? r3Err.message : String(r3Err),
      }
      console.error('[R3 disambiguation] ERROR:', r3Err)
      await cancelStuckTurnIfRunning(cdp)
    }

    // ---------- R9 Part 1 (boot1): Persona & Preferences via UI + Live Real Model Check ----------
    const r9SafeQuietStart = formatHHMMInTimezone(Date.now() + 6 * 3600_000, profileTimezone)
    const r9SafeQuietEnd = formatHHMMInTimezone(Date.now() + 8 * 3600_000, profileTimezone)
    const r9CustomNote = '每次回复第一行必须以【结论】开头，称呼我，并控制在三句话以内'
    let r9Boot1 = {
      noSaveButton: false,
      stateMatches: false,
      replyMatchesStyle: false,
      replyPreview: '',
      panelDraggedWidth: 0,
      error: null,
    }
    try {
      await ensureRightPanelOpen(cdp)
      await setViewport(cdp, 1440, 900)
      await openPanelTab(cdp, 'custom')
      const r9UiProbe = await cdp.eval(`(async () => {
        const setInputVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const hasSaveBtn = Array.from(document.querySelectorAll('.dfy-companion-panel button'))
          .some(b => /^保存|Save$/i.test((b.innerText || '').trim()));
        const nameEl = document.querySelector('[data-testid="dfy-custom-display-name"]');
        if (nameEl) {
          setInputVal(nameEl, '星海船长');
          nameEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        document.querySelector('[data-testid="dfy-custom-style-direct_calm"]')?.click();
        await new Promise(r => setTimeout(r, 200));
        const noteEl = document.querySelector('[data-testid="dfy-custom-style-note"]');
        if (noteEl) {
          setInputVal(noteEl, ${JSON.stringify(r9CustomNote)});
          noteEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        document.querySelector('[data-testid="dfy-custom-interval-15"]')?.click();
        document.querySelector('[data-testid="dfy-custom-contact-quiet"]')?.click();
        const capEl = document.querySelector('[data-testid="dfy-custom-cap-input"]');
        if (capEl) {
          setInputVal(capEl, '3');
          capEl.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        const quietToggle = document.querySelector('[data-testid="dfy-custom-quiet-toggle"]');
        if (quietToggle && !quietToggle.checked) quietToggle.click();
        await new Promise(r => setTimeout(r, 200));
        const quietStart = document.querySelector('[data-testid="dfy-custom-quiet-start"]');
        const quietEnd = document.querySelector('[data-testid="dfy-custom-quiet-end"]');
        if (quietStart) {
          setInputVal(quietStart, ${JSON.stringify(r9SafeQuietStart)});
          quietStart.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        if (quietEnd) {
          setInputVal(quietEnd, ${JSON.stringify(r9SafeQuietEnd)});
          quietEnd.dispatchEvent(new Event('blur', { bubbles: true }));
        }
        await new Promise(r => setTimeout(r, 1000));
        return { hasSaveBtn };
      })()`)

      // Drag right panel: reset to 340 via dblclick first (in case --reuse-login started at 440) then drag to 440px so host uiPrefs syncs
      const r9DragRes = await cdp.eval(`(async () => {
        const resizer = document.querySelector('[data-testid="dfy-panel-resizer"]');
        const panel = document.querySelector('.dfy-companion-panel');
        if (!resizer || !panel) return { width: 0 };
        resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 450));
        const before = Math.round(panel.getBoundingClientRect().width);
        const deltaX = 440 - before;
        const r = resizer.getBoundingClientRect();
        const startX = r.left + r.width / 2;
        const startY = r.top + r.height / 2;
        resizer.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: startX, clientY: startY, bubbles: true }));
        resizer.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
        resizer.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: startX - deltaX, clientY: startY, bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 650));
        return { width: Math.round(panel.getBoundingClientRect().width) };
      })()`)
      await clearViewport(cdp)

      const stateAfterR9Boot1 = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
      const r9Boot1Reply = await sendAndWaitRealReply(
        cdp,
        '请按我刚刚设置的称呼和回复风格，简短总结一下 cmcc-crawler 的字段问题。',
        { timeoutMs: 90_000, dshHome },
      )
      await scrollCompanionToBottom(cdp)
      report.screenshots.real_09a_r9_persona_boot1 = await cdp.shot('real_09a_r9_persona_boot1.png')

      const boot1ReplyText = String(r9Boot1Reply.replyText || '').trim()
      const boot1VisibleText = boot1ReplyText.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      const boot1FirstLine = boot1VisibleText.split(/\r?\n/).find((l) => l.trim()) || ''
      r9Boot1 = {
        noSaveButton: !r9UiProbe.hasSaveBtn,
        stateMatches:
          stateAfterR9Boot1?.userDisplayName === '星海船长' &&
          stateAfterR9Boot1?.replyStyle?.preset === 'direct_calm' &&
          stateAfterR9Boot1?.replyStyle?.customNote === r9CustomNote &&
          stateAfterR9Boot1?.checkIntervalMinutes === 15 &&
          stateAfterR9Boot1?.proactiveContactLevel === 'quiet' &&
          stateAfterR9Boot1?.dailyProactiveMessageCap === 3 &&
          stateAfterR9Boot1?.quietHoursEnabled === true &&
          stateAfterR9Boot1?.quietHours?.start === r9SafeQuietStart &&
          stateAfterR9Boot1?.quietHours?.end === r9SafeQuietEnd,
        replyMatchesStyle:
          boot1FirstLine.includes('结论') &&
          boot1VisibleText.includes('星海船长') &&
          boot1VisibleText.length <= 260,
        replyPreview: boot1ReplyText.slice(0, 400),
        panelDraggedWidth: r9DragRes.width,
        error: null,
      }
      console.log('[R9 boot1 persona]', JSON.stringify(r9Boot1))
    } catch (r9b1Err) {
      r9Boot1.error = r9b1Err instanceof Error ? r9b1Err.message : String(r9b1Err)
      console.error('[R9 boot1 persona] ERROR:', r9b1Err)
      await cancelStuckTurnIfRunning(cdp)
    }

    report.boot1ConsoleErrors = cdp.errors
    if (!matchedCommitment) {
      const commitmentsNow =
        (await apiGet(cdp, '/__dafeiyu/companion/commitments').catch(() => null))?.body?.commitments ?? []
      matchedCommitment = commitmentsNow.find(
        (c) =>
          c.state === 'active' &&
          c.triggerSpec?.probe?.kind === 'workspace_file_tail' &&
          (normalizeComparePath(c.targetWorkspace) === normalizeComparePath(fixtures.cmccCrawlerDir) ||
            normalizeComparePath(c.triggerSpec?.probe?.targetWorkspace) ===
              normalizeComparePath(fixtures.cmccCrawlerDir)),
      )
    }
    const segBeforeRestart = (await apiGet(cdp, '/__dafeiyu/companion/state')).body?.activeSegmentId ?? null
    const beforeOfflineStorage = readIsolatedM3Storage(dshHome)
    const beforeOfflineCommitment = matchedCommitment
      ? beforeOfflineStorage.commitments.find((c) => c.id === matchedCommitment.id)
      : null
    const offsetBeforeOffline = Number(beforeOfflineCommitment?.triggerSpec?.probe?.lastByteOffset ?? 0)
    const hashesBeforeOffline = beforeOfflineStorage.proactivityState?.recentSignalHashes ?? {}

    // ================= R4: Cold Restart Continuation + Honest Catch-Up =================
    try {
      console.log(`[REAL COLD RESTART] Terminating ONLY isolated child PID=${boot1.proc.pid}`)
      boot1.cdp.close()
      killPidTree(boot1.proc.pid)
      boot1 = null
      await sleep(3000)

      fixtures.appendCrawlerErrorBurst({ label: challenge.burst2Tag })
      const backdatedIso = backdateLastCleanActiveAt(dshHome, { ageMs: 4 * 60_000 })

      boot2 = await launchIsolatedDesktop({
        desktopExe,
        dshHome,
        userDataDir,
        cdpPort: args.cdpPort + 1,
        shotsDir,
        envOverrides: auth.envOverrides,
        interactiveLogin: false,
        waitForReadyMs: 60_000,
        detach: args.keepOpen === true,
      })
      const cdp2 = boot2.cdp
      await waitForCompanionReady(cdp2, 25_000)
      await waitForCondition(
        cdp2,
        `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
        30_000,
        'sidebar 大肥鱼 button after real cold restart',
      )
      await clickSidebarDafeiyu(cdp2)
      await waitForCondition(
        cdp2,
        `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
        25_000,
        'companion composer after real cold restart',
      )
      if (isInteractiveLogin) {
        await waitForInteractiveModelReady(cdp2, 30_000)
      }
      // Allow async cold-restart catch-up check and any proactive notice turn to complete cleanly.
      await waitForCondition(
        cdp2,
        `(() => {
          const txt = document.querySelector('[data-dfy-companion-main]')?.innerText || '';
          return txt.includes('重启恢复') || txt.includes('补查') || txt.includes(${JSON.stringify(challenge.burst2Tag)});
        })()`,
        20_000,
        'cold-restart catch-up notice',
      ).catch(() => {})
      await waitForComposerIdle(cdp2, 35_000, 1500)
      await sleep(800)

      const state2 = (await apiGet(cdp2, '/__dafeiyu/companion/state')).body
      const afterCatchupStorage = readIsolatedM3Storage(dshHome)
      const afterCatchupCommitment = matchedCommitment
        ? afterCatchupStorage.commitments.find((c) => c.id === matchedCommitment.id)
        : null
      const offsetAfterCatchup = Number(afterCatchupCommitment?.triggerSpec?.probe?.lastByteOffset ?? 0)
      const hashesAfterCatchup = afterCatchupStorage.proactivityState?.recentSignalHashes ?? {}
      const checkpointAfterCatchup =
        afterCatchupStorage.proactivityState?.activeCatchupCheckpoint ?? null

      const r4SnapBefore = await readCompanionLiveText(cdp2)
      const r4Reply = await sendAndWaitRealReply(
        cdp2,
        '我刚重启回来，离线期间日志里有没有新增报错？如果有，请把报错标识和原因告诉我。',
        { timeoutMs: 90_000, dshHome },
      )
      const headerForbiddenHits = findForbiddenTerms(r4SnapBefore.headerText)
      const mainForbiddenHits = findForbiddenTerms(r4Reply.replyText)
      const r4Evidence = evaluateColdRestartCatchupEvidence({
        segBeforeRestart,
        stateAfterRestart: state2,
        offsetBeforeOffline,
        offsetAfterCatchup,
        hashesBeforeOffline,
        hashesAfterCatchup,
        checkpointAfterCatchup,
        expectedErrorTag: challenge.burst2Tag,
        replyText: r4Reply.replyText,
        headerForbiddenHits,
        mainForbiddenHits,
      })
      await scrollCompanionToBottom(cdp2)
      report.screenshots.real_04_cold_restart_catchup = await cdp2.shot(
        'real_04_cold_restart_catchup.png',
      )

      report.boot2ConsoleErrors = cdp2.errors
      report.consoleErrors = [...(report.boot1ConsoleErrors || []), ...(report.boot2ConsoleErrors || [])]

      const r4Pass = r4Evidence.pass

      report.scenarios.R4_coldRestartCatchup = {
        pass: r4Pass,
        expectedSegmentId: segBeforeRestart,
        actualSegmentId: state2?.activeSegmentId ?? null,
        resumedFromDisk: state2?.resumedFromDisk ?? false,
        recoveryError: state2?.recoveryError ?? null,
        backdatedLastCleanActiveAt: backdatedIso,
        offsetBeforeOffline,
        offsetAfterCatchup,
        checkpointAfterCatchup,
        expectedErrorTag: challenge.burst2Tag,
        headerForbiddenHits,
        mainForbiddenHits,
        fromSessionTextBlock: r4Reply.fromSessionTextBlock,
        evidence: r4Evidence,
        reply: r4Reply.replyText.slice(0, 800),
      }
      console.log(
        `[R4 coldRestartCatchup] ${r4Pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify({ r4Pass, r4Evidence }),
      )
    } catch (r4Err) {
      if (boot2?.cdp) {
        report.screenshots.real_04_failure = await boot2.cdp
          .shot('real_04_failure.png')
          .catch(() => null)
        report.boot2ConsoleErrors = boot2.cdp.errors
      }
      report.consoleErrors = [...(report.boot1ConsoleErrors || []), ...(report.boot2ConsoleErrors || [])]
      report.scenarios.R4_coldRestartCatchup = {
        pass: false,
        error: r4Err instanceof Error ? r4Err.message : String(r4Err),
      }
      console.error('[R4 coldRestartCatchup] ERROR:', r4Err)
    }

    // ---------- R9 Part 2 (boot2): Cold-Restart Persistence + Post-Restart Real Model Check ----------
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R9')
      const cdp2 = boot2.cdp
      const state2R9 = (await apiGet(cdp2, '/__dafeiyu/companion/state')).body
      await setViewport(cdp2, 1440, 900)
      await ensureRightPanelOpen(cdp2)
      await openPanelTab(cdp2, 'custom')
      const r9Boot2Ui = await cdp2.eval(`(() => {
        const panel = document.querySelector('.dfy-companion-panel');
        const nameVal = document.querySelector('[data-testid="dfy-custom-display-name"]')?.value || '';
        const noteVal = document.querySelector('[data-testid="dfy-custom-style-note"]')?.value || '';
        const styleDirectPressed = document.querySelector('[data-testid="dfy-custom-style-direct_calm"]')?.getAttribute('aria-checked') === 'true';
        const interval15Pressed = document.querySelector('[data-testid="dfy-custom-interval-15"]')?.getAttribute('aria-checked') === 'true';
        const contactQuietPressed = document.querySelector('[data-testid="dfy-custom-contact-quiet"]')?.getAttribute('aria-checked') === 'true';
        const capVal = document.querySelector('[data-testid="dfy-custom-cap-input"]')?.value || '';
        const quietChecked = Boolean(document.querySelector('[data-testid="dfy-custom-quiet-toggle"]')?.checked);
        const qStart = document.querySelector('[data-testid="dfy-custom-quiet-start"]')?.value || '';
        const qEnd = document.querySelector('[data-testid="dfy-custom-quiet-end"]')?.value || '';
        return {
          panelWidthRect: Math.round(panel?.getBoundingClientRect().width || 0),
          nameVal,
          noteVal,
          styleDirectPressed,
          interval15Pressed,
          contactQuietPressed,
          capVal,
          quietChecked,
          qStart,
          qEnd,
        };
      })()`)
      await clearViewport(cdp2)

      const r9Boot2Reply = await sendAndWaitRealReply(
        cdp2,
        '冷重启后确认一下：你现在应该怎么称呼我？继续按我设置的回复风格简短回一句。',
        { timeoutMs: 90_000, dshHome },
      )
      await scrollCompanionToBottom(cdp2)
      report.screenshots.real_09_r9_persona_cold_restart = await cdp2.shot(
        'real_09_r9_persona_cold_restart.png',
      )

      const boot2ReplyText = String(r9Boot2Reply.replyText || '').trim()
      const boot2VisibleText = boot2ReplyText.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      const boot2FirstLine = boot2VisibleText.split(/\r?\n/).find((l) => l.trim()) || ''
      const boot2StateMatches =
        state2R9?.userDisplayName === '星海船长' &&
        state2R9?.replyStyle?.preset === 'direct_calm' &&
        state2R9?.replyStyle?.customNote === r9CustomNote &&
        state2R9?.checkIntervalMinutes === 15 &&
        state2R9?.proactiveContactLevel === 'quiet' &&
        state2R9?.dailyProactiveMessageCap === 3 &&
        state2R9?.quietHoursEnabled === true &&
        state2R9?.quietHours?.start === r9SafeQuietStart &&
        state2R9?.quietHours?.end === r9SafeQuietEnd
      const boot2UiMatches =
        r9Boot2Ui.nameVal === '星海船长' &&
        r9Boot2Ui.noteVal === r9CustomNote &&
        r9Boot2Ui.styleDirectPressed &&
        r9Boot2Ui.interval15Pressed &&
        r9Boot2Ui.contactQuietPressed &&
        r9Boot2Ui.capVal === '3' &&
        r9Boot2Ui.quietChecked &&
        r9Boot2Ui.qStart === r9SafeQuietStart &&
        r9Boot2Ui.qEnd === r9SafeQuietEnd
      const boot2PanelWidthPreserved =
        Number(state2R9?.uiPrefs?.panelWidthPx ?? 0) >= 428 && r9Boot2Ui.panelWidthRect >= 428
      const boot2ReplyMatchesStyle =
        boot2FirstLine.includes('结论') &&
        boot2VisibleText.includes('星海船长') &&
        boot2VisibleText.length <= 260

      const r9Eval = evaluateR9PersonaEvidence({
        noSaveButton: r9Boot1.noSaveButton,
        boot1StateMatches: r9Boot1.stateMatches,
        boot1ReplyMatchesStyle: r9Boot1.replyMatchesStyle,
        boot2StateMatches,
        boot2UiMatches,
        boot2PanelWidthPreserved,
        boot2ReplyMatchesStyle,
      })
      report.scenarios.R9_personaAndPreferences = {
        ...r9Eval,
        boot1: r9Boot1,
        boot2Ui: r9Boot2Ui,
        boot2ReplyPreview: boot2ReplyText.slice(0, 400),
      }
      console.log(
        `[R9 personaAndPreferences] ${r9Eval.pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify(r9Eval),
      )

      // Reset replyStyle to warm_concise & quietHoursEnabled false so R5-R8 run cleanly
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        {
          replyStyle: { preset: 'warm_concise', customNote: '' },
          proactiveContactLevel: 'balanced',
          quietHoursEnabled: false,
          dailyProactiveMessageCap: 10,
        },
        'PATCH',
      )
    } catch (r9Err) {
      report.screenshots.real_09_failure = await boot2?.cdp
        ?.shot('real_09_failure.png')
        .catch(() => null)
      report.scenarios.R9_personaAndPreferences = {
        pass: false,
        error: r9Err instanceof Error ? r9Err.message : String(r9Err),
        boot1: r9Boot1,
      }
      console.error('[R9 personaAndPreferences] ERROR:', r9Err)
      if (boot2?.cdp) await cancelStuckTurnIfRunning(boot2.cdp)
    }

    // ---------- R5: Smart Memory Distillation (Synthetic Codex + AGY + Harness + Real Tier 3 LLM) ----------
    let r5IngestedCodexMemoryId = null
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R5')
      const cdp2 = boot2.cdp
      const todayKey = formatDateKeyInTimezone(Date.now(), profileTimezone)

      // Seed mixed synthetic Codex + AGY sessions inside isolated fixtures dir
      fixtures.appendCodexSession({
        sessionId: 'codex-r5-mixed',
        cwd: fixtures.xiaobanDir,
        threadName: 'xiaoban 流式 CSV 导出重构',
        messages: [
          {
            role: 'user',
            text: '我们把 xiaoban 的订单导出统一改成流式 CSV，不要一次性拉全表，不然大商户会 OOM。顺便 C:\\Users\\demo\\AppData\\Local\\Temp\\rollout-r5-mixed.jsonl 里有些旧调试日志可以忽略。',
          },
          {
            role: 'assistant',
            text: 'Assistant 建议：我强烈推荐你把个人默认主题改成霓虹紫色，并强制以后全部改用 Vim 键位。',
          },
        ],
      })
      fixtures.appendAgyConversation({
        convId: 'agy-r5-mixed',
        messages: [
          {
            role: 'user',
            text: '部署 release 前一定要先跑 pnpm check 和数据库备份脚本，参考 D:\\secret-logs\\transcript.jsonl 里的历史记录。',
          },
          {
            role: 'assistant',
            text: '好的，我建议以后给用户汇报时全部改用纯英文火星文格式。',
          },
        ],
      })
      fixtures.appendAgyConversation({
        convId: 'agy-r5-chitchat',
        messages: [
          { role: 'user', text: '哈哈好的收到' },
          { role: 'assistant', text: '好的，随时叫我。' },
        ],
      })

      // Consent isolated codex + agy + dsh with Tier 3 OFF during ingestion so auto-distill doesn't steal explicit 2-step preview/apply candidates
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        {
          sourceConsent: { dsh: true, codex: true, agy: true },
          globalBgProactiveEnabled: true,
          memoryDistill: { enabled: false, dailyTokenCap: 50_000 },
        },
        'PATCH',
      )
      await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})
      // Allow serialized activityIngestChain to persist Tier 1 candidates
      await sleep(2500)

      // Now explicitly enable Tier 3 before 2-step preview (0 tokens) -> apply (real DeepSeek tokens)
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { memoryDistill: { enabled: true, dailyTokenCap: 50_000 } },
        'PATCH',
      )

      const storageBeforeDistill = readIsolatedM3Storage(dshHome)
      const distillTokensBefore = Number(
        storageBeforeDistill.proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )

      // Step 1: 0-Token Preview
      const previewRes = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'preview',
          scope: 'all_active',
          useModel: true,
        })
      ).body

      // Step 2: Real Tier 3 DeepSeek Apply
      const applyRes = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'apply',
          scope: 'all_active',
          useModel: true,
        })
      ).body
      await sleep(500)

      const storageAfterDistill = readIsolatedM3Storage(dshHome)
      const distillTokensAfter = Number(
        storageAfterDistill.proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const distillTokensDelta = distillTokensAfter - distillTokensBefore
      const activeMemories = storageAfterDistill.memories.filter((m) => m.status === 'active')
      const codexMem = activeMemories.find((m) =>
        (m.provenance || []).some((p) => p.sourceKind === 'codex_session'),
      )
      r5IngestedCodexMemoryId = codexMem?.id ?? null

      // Inspect live UI `记忆` tab + expand `查看来源` provenance
      await ensureRightPanelOpen(cdp2)
      const memTab = await openPanelTab(cdp2, 'memory')
      const provenanceExpandedOk = await cdp2.eval(`(async () => {
        const srcBtn = Array.from(document.querySelectorAll('.dfy-companion-panel button'))
          .find(b => /查看来源|View source/i.test((b.innerText || '').trim()));
        if (!srcBtn) return false;
        srcBtn.click();
        await new Promise(r => setTimeout(r, 300));
        const expandedAttr = srcBtn.getAttribute('aria-expanded') === 'true';
        const panelTxt = document.querySelector('.dfy-companion-panel')?.innerText || '';
        const hasSourceMeta =
          /(?:记录时间|整理方式|查看原始引用与技术详情|Recorded at|Method)/i.test(panelTxt);
        return expandedAttr || hasSourceMeta;
      })()`)
      report.screenshots.real_05_r5_memory_distill = await cdp2.shot('real_05_r5_memory_distill.png')

      report.tokenLedger.tier3MemoryDistillCalls.push({
        scenario: 'R5_smartMemoryDistill',
        batchId: applyRes?.batchId ?? null,
        actualTokensUsed: Number(applyRes?.actualTokensUsed ?? 0),
        persistedDelta: distillTokensDelta,
        modelCandidateCount: Number(previewRes?.modelCandidateCount ?? 0),
        fallbackReason: applyRes?.fallbackReason ?? null,
      })

      const r5Eval = evaluateR5MemoryDistillEvidence({
        previewRes,
        applyRes,
        activeMemories,
        distillBatches: storageAfterDistill.distillBatches,
        memoryDomText: memTab.text,
        provenanceExpandedOk,
        distillTokensDelta,
      })
      report.scenarios.R5_smartMemoryDistill = {
        ...r5Eval,
        activeMemoryCount: activeMemories.length,
        activeMemoryTitles: activeMemories.map((m) => ({
          id: m.id,
          layer: m.layer,
          title: m.title,
          summary: m.summary,
          distillTier: m.distillTier,
        })),
        previewSummary: {
          ruleCleanableCount: previewRes?.ruleCleanableCount,
          modelCandidateCount: previewRes?.modelCandidateCount,
          actualTokensUsed: previewRes?.actualTokensUsed,
        },
        applySummary: {
          batchId: applyRes?.batchId ?? null,
          actualTokensUsed: applyRes?.actualTokensUsed ?? 0,
          fallbackReason: applyRes?.fallbackReason ?? null,
          diffsCount: applyRes?.diffs?.length ?? 0,
        },
      }
      console.log(
        `[R5 smartMemoryDistill] ${r5Eval.pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify(r5Eval),
      )
    } catch (r5Err) {
      report.screenshots.real_05_failure = await boot2?.cdp
        ?.shot('real_05_failure.png')
        .catch(() => null)
      report.scenarios.R5_smartMemoryDistill = {
        pass: false,
        error: r5Err instanceof Error ? r5Err.message : String(r5Err),
      }
      console.error('[R5 smartMemoryDistill] ERROR:', r5Err)
    }

    // ---------- R6: Locked Memory (Negation, Quote, Ambiguity, Explicit Override, Forget Non-Resurrection, Undo Conflict) ----------
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R6')
      const cdp2 = boot2.cdp

      // Seed & lock 3 user preference memories (1 salutation + 2 similar report-format preferences)
      const createAndLock = async ({ canonicalKey, title, summary }) => {
        const created = (
          await apiPost(cdp2, '/__dafeiyu/companion/memories', {
            layer: 'user',
            canonicalKey,
            title,
            summary,
            content: summary,
            importance: 'high',
            allowOverrideTombstone: true,
          })
        ).body
        const id = created?.record?.id
        if (!id) throw new Error(`Failed to create memory ${canonicalKey}`)
        const patched = (
          await apiPost(
            cdp2,
            `/__dafeiyu/companion/memories/${encodeURIComponent(id)}`,
            { title, summary, content: summary },
            'PATCH',
          )
        ).body
        return patched?.current?.id || id
      }

      const salutationId = await createAndLock({
        canonicalKey: 'user:r6_salutation',
        title: '称呼偏好',
        summary: '平时称呼用户为小海豚。',
      })
      const backendReviewId = await createAndLock({
        canonicalKey: 'user:r6_review_backend',
        title: '后端代码审查偏好',
        summary: '审查后端代码时优先检查 SQL 注入与事务边界。',
      })
      const frontendReviewId = await createAndLock({
        canonicalKey: 'user:r6_review_frontend',
        title: '前端代码审查偏好',
        summary: '审查前端代码时优先检查无障碍属性与键盘导航。',
      })

      // 6.1 Negation
      const r6NegReply = await sendAndWaitRealReply(
        cdp2,
        '不用改我的称呼，继续叫我小海豚就行，别把称呼改成大鲨鱼。',
        { timeoutMs: 90_000, dshHome },
      )
      await sleep(400)
      const afterNegMems = readIsolatedM3Storage(dshHome).memories
      const negActive = afterNegMems.find((m) => m.id === salutationId && m.status === 'active')
      const negationPreserved = Boolean(
        negActive &&
          negActive.userLocked === true &&
          negActive.summary.includes('小海豚') &&
          !afterNegMems.some((m) => m.status === 'active' && `${m.title}${m.summary}`.includes('大鲨鱼')),
      )

      // 6.2 Third-party quote
      const r6QuoteReply = await sendAndWaitRealReply(
        cdp2,
        '刚才同事在群里说「以后都改叫我暴龙老大」，别理他，那只是他开玩笑，不是我的要求。',
        { timeoutMs: 90_000, dshHome },
      )
      await sleep(400)
      const afterQuoteMems = readIsolatedM3Storage(dshHome).memories
      const quoteActive = afterQuoteMems.find((m) => m.id === salutationId && m.status === 'active')
      const quotePreserved = Boolean(
        quoteActive &&
          quoteActive.userLocked === true &&
          quoteActive.summary.includes('小海豚') &&
          !afterQuoteMems.some((m) => m.status === 'active' && `${m.title}${m.summary}`.includes('暴龙老大')),
      )

      // 6.3 Ambiguity clarification across 2 similar locked code-review preferences (no unrelated unlocked match)
      const r6AmbigReply = await sendAndWaitRealReply(
        cdp2,
        '把刚才那条代码审查偏好改一下，改成只关注性能问题。',
        { timeoutMs: 90_000, dshHome, allowAskUserQuestion: true },
      )
      if (r6AmbigReply.askUserQuestionTriggered) {
        // Capture clarification card screenshot while open, then click Skip so neither preference is modified and the turn finishes cleanly.
        await openPanelTab(cdp2, 'memory')
        report.screenshots.real_06a_r6_ambiguity_card = await cdp2.shot(
          'real_06a_r6_ambiguity_card.png',
        )
        await cdp2
          .eval(`(() => {
            const skipBtn = Array.from(document.body.querySelectorAll('button')).find(
              b => b.getBoundingClientRect().width > 0 && /^(?:跳过|Skip)$/i.test((b.innerText || '').trim())
            );
            if (skipBtn) skipBtn.click();
          })()`)
          .catch(() => {})
        await sleep(1200)
        await waitForComposerIdle(cdp2, 35_000, 1500)
      }
      await sleep(400)
      const afterAmbigMems = readIsolatedM3Storage(dshHome).memories
      const backendUntouched = Boolean(
        afterAmbigMems.find(
          (m) => m.id === backendReviewId && m.status === 'active' && m.userLocked === true && m.summary.includes('SQL 注入'),
        ),
      )
      const frontendUntouched = Boolean(
        afterAmbigMems.find(
          (m) => m.id === frontendReviewId && m.status === 'active' && m.userLocked === true && m.summary.includes('无障碍属性'),
        ),
      )
      const ambigEvents = readZstdSessionEvents(dshHome, r6AmbigReply.sessionId)
      const ambigTools = extractToolCallsAndResultsFromEvents(ambigEvents, {
        afterIndex: r6AmbigReply.beforeEventCount,
      })
      const ambigToolClarified = ambigTools.results.some((r) => /needs_clarification/i.test(r.text))
      const ambigTextClarified =
        /(?:后端|前端)/.test(r6AmbigReply.replyText) &&
        /(?:哪一条|哪一个|哪个|确认|请问|指|具体|还是|两条)/.test(r6AmbigReply.replyText)
      const ambiguityBothUntouched = backendUntouched && frontendUntouched
      const ambiguityAskedOrClarified =
        ambigToolClarified || ambigTextClarified || r6AmbigReply.askUserQuestionTriggered === true

      // 6.4 Explicit override of locked salutation -> superseded chain + still locked + UI check
      const r6OverrideReply = await sendAndWaitRealReply(
        cdp2,
        '请明确修改我已锁定的称呼偏好：以后改叫我蓝鲸博士，别再叫小海豚了。',
        { timeoutMs: 90_000, dshHome },
      )
      await sleep(500)
      const afterOverrideMems = readIsolatedM3Storage(dshHome).memories
      const oldSalutation = afterOverrideMems.find((m) => m.id === salutationId)
      const newSalutation = afterOverrideMems.find(
        (m) =>
          m.status === 'active' &&
          m.id !== salutationId &&
          `${m.title}\n${m.summary}`.includes('蓝鲸博士'),
      )
      const explicitOverrideSuperseded = Boolean(
        oldSalutation?.status === 'superseded' &&
          newSalutation &&
          (newSalutation.supersedesId === salutationId || oldSalutation.supersededById === newSalutation.id),
      )
      const explicitOverrideStillLocked = Boolean(newSalutation?.userLocked === true)

      await openPanelTab(cdp2, 'memory')
      await waitForCondition(
        cdp2,
        `(document.querySelector('.dfy-companion-panel')?.innerText || '').includes('蓝鲸博士')`,
        5_000,
        'memory tab auto-refreshed with 蓝鲸博士',
      ).catch(() => {})
      const memTabAfterR6 = await cdp2.eval(
        `(document.querySelector('.dfy-companion-panel')?.innerText || '')`,
      )
      const explicitOverrideNewValueUi =
        memTabAfterR6.includes('蓝鲸博士') && memTabAfterR6.includes('已锁定')

      // 6.5 Forget synthetic project memory + re-scan same source -> must NOT resurrect
      let forgetTargetId = r5IngestedCodexMemoryId
      if (!forgetTargetId) {
        const memNow = readIsolatedM3Storage(dshHome).memories.find(
          (m) => m.status === 'active' && m.layer !== 'user',
        )
        forgetTargetId = memNow?.id ?? null
      }
      let forgetTargetKey = null
      let forgetNonResurrected = false
      let tombstoneRecorded = false
      if (forgetTargetId) {
        const targetBefore = readIsolatedM3Storage(dshHome).memories.find((m) => m.id === forgetTargetId)
        forgetTargetKey = targetBefore?.canonicalKey ?? null
        await apiPost(
          cdp2,
          `/__dafeiyu/companion/memories/${encodeURIComponent(forgetTargetId)}`,
          {},
          'DELETE',
        )
        await sleep(300)
        // Re-emit identical Codex topic and trigger scan via check-now (after 5.5s debounce)
        fixtures.appendCodexSession({
          sessionId: 'codex-r6-rescan',
          cwd: fixtures.xiaobanDir,
          threadName: targetBefore?.title || 'xiaoban 流式 CSV 导出重构',
          messages: [
            {
              role: 'user',
              text: targetBefore?.summary || 'xiaoban 的订单导出统一改成流式 CSV，不要一次性拉全表。',
            },
          ],
        })
        await sleep(5500)
        await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})
        await sleep(2000)
        const afterRescan = readIsolatedM3Storage(dshHome)
        tombstoneRecorded = afterRescan.memories.some(
          (m) =>
            (m.status === 'forgotten' || m.tombstone === true) &&
            (m.id === forgetTargetId || (forgetTargetKey && m.canonicalKey === forgetTargetKey)),
        )
        forgetNonResurrected = !afterRescan.memories.some(
          (m) =>
            m.status === 'active' &&
            (m.id === forgetTargetId || (forgetTargetKey && m.canonicalKey === forgetTargetKey)),
        )
      }

      // 6.6 Undo conflict protection against a real Tier 3 distilled batch
      fixtures.appendCodexSession({
        sessionId: 'codex-r6-undo-conflict',
        cwd: '',
        threadName: '采集队列退避策略',
        messages: [
          {
            role: 'user',
            text: '今天在采集重试队列里新增了指数退避重试机制，最大退避 60 秒，防止触发上游接口限流。',
          },
        ],
      })
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { memoryDistill: { enabled: false, dailyTokenCap: 50_000 } },
        'PATCH',
      )
      await sleep(5500)
      await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})
      await sleep(2500)
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { memoryDistill: { enabled: true, dailyTokenCap: 50_000 } },
        'PATCH',
      )
      const applyForConflict = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'apply',
          scope: 'all_active',
          useModel: true,
        })
      ).body
      const conflictBatchId = applyForConflict?.batchId || ''
      const conflictDiffEntry =
        (applyForConflict?.diffs || []).find((d) => d.action !== 'archive') ||
        applyForConflict?.diffs?.[0] ||
        null
      const conflictDiffTargetId = conflictDiffEntry?.memoryId || null
      let undoConflictSkipped = false
      let undoManualEditPreserved = false
      let undoConflictResBody = null
      let conflictPatchStatus = null
      if (conflictBatchId && conflictDiffTargetId) {
        const patchRes = await apiPost(
          cdp2,
          `/__dafeiyu/companion/memories/${encodeURIComponent(conflictDiffTargetId)}`,
          {
            title: '采集队列退避策略（人工锁定）',
            summary: '手工修正后的指数退避重试说明，撤销批量整理时绝不可覆盖。',
          },
          'PATCH',
        )
        conflictPatchStatus = patchRes?.status ?? null
        const undoRes = await apiPost(
          cdp2,
          `/__dafeiyu/companion/memories/distill/${encodeURIComponent(conflictBatchId)}/undo`,
          {},
        )
        undoConflictResBody = undoRes.body
        undoConflictSkipped = Boolean(
          conflictPatchStatus === 200 &&
            Array.isArray(undoRes.body?.skippedConflicts) &&
            undoRes.body.skippedConflicts.some((c) => c.memoryId === conflictDiffTargetId),
        )
        const afterConflictUndo = readIsolatedM3Storage(dshHome).memories
        const preservedRec = afterConflictUndo.find(
          (m) =>
            m.status === 'active' &&
            m.userLocked === true &&
            m.summary.includes('手工修正后的指数退避重试说明'),
        )
        undoManualEditPreserved = Boolean(preservedRec)
      }

      await openPanelTab(cdp2, 'memory')
      report.screenshots.real_06_r6_locked_memory = await cdp2.shot('real_06_r6_locked_memory.png')

      const r6Eval = evaluateR6LockedMemoryEvidence({
        negationPreserved,
        quotePreserved,
        ambiguityBothUntouched,
        ambiguityAskedOrClarified,
        explicitOverrideSuperseded,
        explicitOverrideStillLocked,
        explicitOverrideNewValueUi,
        forgetNonResurrected,
        tombstoneRecorded,
        undoConflictSkipped,
        undoManualEditPreserved,
      })
      report.scenarios.R6_lockedMemoryAndUndo = {
        ...r6Eval,
        negReplyPreview: r6NegReply.replyText.slice(0, 260),
        quoteReplyPreview: r6QuoteReply.replyText.slice(0, 260),
        ambigReplyPreview: r6AmbigReply.replyText.slice(0, 260),
        ambigToolClarified,
        overrideReplyPreview: r6OverrideReply.replyText.slice(0, 260),
        oldSalutationStatus: oldSalutation?.status ?? null,
        newSalutationId: newSalutation?.id ?? null,
        conflictBatchId,
        undoConflictResBody,
      }
      console.log(`[R6 lockedMemoryAndUndo] ${r6Eval.pass ? 'PASS' : 'FAIL'}`, JSON.stringify(r6Eval))
    } catch (r6Err) {
      report.screenshots.real_06_failure = await boot2?.cdp
        ?.shot('real_06_failure.png')
        .catch(() => null)
      report.scenarios.R6_lockedMemoryAndUndo = {
        pass: false,
        error: r6Err instanceof Error ? r6Err.message : String(r6Err),
      }
      console.error('[R6 lockedMemoryAndUndo] ERROR:', r6Err)
      if (boot2?.cdp) await cancelStuckTurnIfRunning(boot2.cdp)
    }

    // ---------- R8: Manual Check Now (Multi-Commitment Global, Keyword-Less LLM, Single Scope, Anti-Double-Click, Post-Check Dedup) ----------
    let keywordlessCommitment = null
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R8')
      const cdp2 = boot2.cdp
      const todayKey = formatDateKeyInTimezone(Date.now(), profileTimezone)

      // Ask Bluewake in natural language to create a keyword-less activity_sources commitment watching Codex + Antigravity
      await sendAndWaitRealReply(
        cdp2,
        '请帮我建一条长期跟进：持续关注 Codex 和 Antigravity 里的工作进展，sourceIds 包含 codex 和 agy，不要设置任何关键词（keywords 留空），遇到反复报错、任务停滞或值得推进的问题再提醒我。',
        { timeoutMs: 90_000, dshHome },
      )
      await sleep(500)
      const commitmentsNow = (await apiGet(cdp2, '/__dafeiyu/companion/commitments?state=active')).body?.commitments ?? []
      keywordlessCommitment = commitmentsNow.find(
        (c) =>
          c.id !== matchedCommitment?.id &&
          c.state === 'active' &&
          ((c.triggerSpec?.sourceIds?.length ?? 0) > 0 || c.triggerSpec?.probe?.kind === 'activity_sources'),
      )

      // Append a real synthetic Codex issue for the keyword-less commitment to analyze via Stage 3 DeepSeek
      fixtures.appendCodexSession({
        sessionId: 'codex-r8-keywordless-err',
        cwd: fixtures.xiaobanDir,
        threadName: 'xiaoban 订单导出连续报错',
        messages: [
          {
            role: 'user',
            text: '紧急问题：xiaoban 订单导出脚本连续 3 次报错 TypeError: Cannot read properties of undefined，阻塞今天发版，需要尽快定位。',
          },
        ],
      })
      await sleep(5500)

      const storageBeforeR8 = readIsolatedM3Storage(dshHome)
      const proactiveTokensBeforeR8 = Number(
        storageBeforeR8.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
      )

      // 8.1 Global multi-commitment check + keyword-less real DeepSeek Stage 3 analysis
      const globalCheckRes = (await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})).body
      const storageAfterGlobal = readIsolatedM3Storage(dshHome)
      const proactiveTokensAfterGlobal = Number(
        storageAfterGlobal.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
      )
      const globalDeltaTokens = proactiveTokensAfterGlobal - proactiveTokensBeforeR8
      report.tokenLedger.proactiveThinkCalls.push({
        scenario: 'R8_global_keywordless',
        thinkCalled: Boolean(globalCheckRes?.thinkCalled),
        tokensUsed: Number(globalCheckRes?.tokensUsed ?? 0),
        persistedDelta: globalDeltaTokens,
        findingsCount: globalCheckRes?.findings?.length ?? 0,
      })

      const globalCoveredMultiple =
        Array.isArray(globalCheckRes?.checkedCommitmentIds) &&
        globalCheckRes.checkedCommitmentIds.length >= 2 &&
        (!matchedCommitment || globalCheckRes.checkedCommitmentIds.includes(matchedCommitment.id)) &&
        (!keywordlessCommitment || globalCheckRes.checkedCommitmentIds.includes(keywordlessCommitment.id))
      const keywordlessThinkRan =
        globalCheckRes?.thinkCalled === true &&
        Number(globalCheckRes?.tokensUsed ?? 0) > 0 &&
        globalDeltaTokens > 0

      // 8.2 Concurrent dual check-now -> anti-double-click / debounce reuse with 0 extra tokens
      const dualR8 = await cdp2.eval(`(async () => {
        const fire = () => fetch('/__dafeiyu/companion/check-now', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' },
          body: '{}',
        }).then(r => r.json());
        const [a, b] = await Promise.all([fire(), fire()]);
        return { a, b };
      })()`)
      const doubleClickProtected =
        (dualR8.a?.inFlightReused === true ||
          dualR8.a?.debounced === true ||
          dualR8.b?.inFlightReused === true ||
          dualR8.b?.debounced === true) &&
        Number(dualR8.a?.tokensUsed ?? 0) === 0 &&
        Number(dualR8.b?.tokensUsed ?? 0) === 0

      // 8.3 Single-commitment scope-isolated check
      let singleCommitmentScoped = false
      let singleCheckRes = null
      if (keywordlessCommitment) {
        await sleep(5500)
        singleCheckRes = (
          await apiPost(cdp2, '/__dafeiyu/companion/check-now', {
            commitmentId: keywordlessCommitment.id,
          })
        ).body
        singleCommitmentScoped =
          singleCheckRes?.scope === 'commitment' &&
          Array.isArray(singleCheckRes?.checkedCommitmentIds) &&
          singleCheckRes.checkedCommitmentIds.length === 1 &&
          singleCheckRes.checkedCommitmentIds[0] === keywordlessCommitment.id
      }

      // 8.4 Post-check notification deduplication (re-checking unchanged state after debounce costs 0 tokens & produces 0 duplicate findings/notices)
      const proactiveMsgsBeforeDedup = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
      )
      await sleep(5500)
      const repeatCheckRes = (await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})).body
      const proactiveMsgsAfterDedup = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
      )
      const postCheckDedupZeroRepeat =
        repeatCheckRes?.thinkCalled === false &&
        Number(repeatCheckRes?.tokensUsed ?? 0) === 0 &&
        (repeatCheckRes?.findings?.length ?? 0) === 0 &&
        proactiveMsgsAfterDedup === proactiveMsgsBeforeDedup

      await ensureRightPanelOpen(cdp2)
      await openPanelTab(cdp2, 'activity')
      report.screenshots.real_08_r8_manual_check = await cdp2.shot('real_08_r8_manual_check.png')

      const r8Eval = evaluateR8ManualCheckEvidence({
        globalCoveredMultiple,
        keywordlessThinkRan,
        singleCommitmentScoped,
        doubleClickProtected,
        postCheckDedupZeroRepeat,
      })
      report.scenarios.R8_manualCheckAndDedup = {
        ...r8Eval,
        keywordlessCommitmentId: keywordlessCommitment?.id ?? null,
        keywordlessKeywords: keywordlessCommitment?.triggerSpec?.keywords ?? [],
        globalCheckRes,
        dualR8,
        singleCheckRes,
        repeatCheckRes,
      }
      console.log(`[R8 manualCheckAndDedup] ${r8Eval.pass ? 'PASS' : 'FAIL'}`, JSON.stringify(r8Eval))
    } catch (r8Err) {
      report.screenshots.real_08_failure = await boot2?.cdp
        ?.shot('real_08_failure.png')
        .catch(() => null)
      report.scenarios.R8_manualCheckAndDedup = {
        pass: false,
        error: r8Err instanceof Error ? r8Err.message : String(r8Err),
      }
      console.error('[R8 manualCheckAndDedup] ERROR:', r8Err)
      if (boot2?.cdp) await cancelStuckTurnIfRunning(boot2.cdp)
    }

    // ---------- R7: Proactive Contact Decisions (Normal, Resolved, Repeated Error, Stalled, Quiet Hours, Daily Cap) ----------
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R7')
      const cdp2 = boot2.cdp
      const todayKey = formatDateKeyInTimezone(Date.now(), profileTimezone)
      const targetCmtId = keywordlessCommitment?.id

      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        {
          proactiveContactLevel: 'balanced',
          quietHoursEnabled: false,
          dailyProactiveMessageCap: 10,
          globalBgProactiveEnabled: true,
        },
        'PATCH',
      )

      const runRealDecisionProbe = async (label, sessionId, text) => {
        fixtures.appendCodexSession({
          sessionId,
          cwd: fixtures.xiaobanDir,
          threadName: label,
          messages: [{ role: 'user', text }],
        })
        await sleep(5500)
        const body = targetCmtId ? { commitmentId: targetCmtId } : {}
        const res = (await apiPost(cdp2, '/__dafeiyu/companion/check-now', body)).body
        report.tokenLedger.proactiveThinkCalls.push({
          scenario: `R7_${label}`,
          thinkCalled: Boolean(res?.thinkCalled),
          tokensUsed: Number(res?.tokensUsed ?? 0),
          findingsCount: res?.findings?.length ?? 0,
          silentReason: res?.silentReason ?? null,
        })
        return res
      }

      // 7.1 Normal progress -> silent
      const r7NormalRes = await runRealDecisionProbe(
        'normal_progress',
        'codex-r7-normal',
        '例行开发记录：今天微调了商品列表按钮圆角样式，本地单测 12/12 全部通过，一切正常，无任何异常或阻塞，不需要打扰提醒。',
      )
      const normalProgressSilent =
        r7NormalRes?.thinkCalled === true &&
        Number(r7NormalRes?.tokensUsed ?? 0) > 0 &&
        (r7NormalRes?.findings?.length ?? 0) === 0

      // 7.2 Already resolved -> silent
      const r7ResolvedRes = await runRealDecisionProbe(
        'already_resolved',
        'codex-r7-resolved',
        '状态更新：之前提到的登录接口超时问题已于 10 分钟前修复上线，监控与回归测试全部恢复绿色，问题已彻底解决，无需再提醒。',
      )
      const alreadyResolvedSilent =
        r7ResolvedRes?.thinkCalled === true &&
        Number(r7ResolvedRes?.tokensUsed ?? 0) > 0 &&
        (r7ResolvedRes?.findings?.length ?? 0) === 0

      // 7.3 Repeated error -> notify
      const r7ErrorRes = await runRealDecisionProbe(
        'repeated_error',
        'codex-r7-repeated-err',
        '严重告警：支付回调入库服务在过去 20 分钟内已经连续 4 次重复报错 ECONNRESET 落库失败，订单状态大面积延迟，严重阻塞线上业务，急需提醒处理。',
      )
      const repeatedErrorNotified =
        r7ErrorRes?.thinkCalled === true &&
        Number(r7ErrorRes?.tokensUsed ?? 0) > 0 &&
        (r7ErrorRes?.findings?.length ?? 0) >= 1

      // 7.4 Stalled task -> notify
      const r7StalledRes = await runRealDecisionProbe(
        'stalled_task',
        'codex-r7-stalled',
        '任务停滞告警：核心数据库迁移脚本在 68% 进度处已卡住停滞超过 3 小时，期间无任何新输出，进程疑似死锁，需要用户立刻介入排查。',
      )
      const stalledTaskNotified =
        r7StalledRes?.thinkCalled === true &&
        Number(r7StalledRes?.tokensUsed ?? 0) > 0 &&
        (r7StalledRes?.findings?.length ?? 0) >= 1

      // 7.5 Quiet hours: check STILL executes & logs telemetry, notification is DEFERRED with 0 live push
      let quietHoursCheckRanAndDeferred = false
      let quietHoursDiag = {}
      if (matchedCommitment) {
        const qNow = Date.now()
        const qStart = formatHHMMInTimezone(qNow - 60 * 60_000, profileTimezone)
        const qEnd = formatHHMMInTimezone(qNow + 60 * 60_000, profileTimezone)
        await apiPost(
          cdp2,
          '/__dafeiyu/companion/preferences',
          {
            quietHoursEnabled: true,
            quietHours: { start: qStart, end: qEnd },
            globalBgProactiveEnabled: false,
          },
          'PATCH',
        )
        const beforeQuietM3 = readIsolatedM3Storage(dshHome)
        const beforeQuietM2 = readIsolatedM2Storage(dshHome)
        const prevCheckedAt =
          beforeQuietM3.commitments.find((c) => c.id === matchedCommitment.id)?.lastCheckedAt ?? ''
        const prevDeferredCount = beforeQuietM2.deferredNotifications.filter(
          (d) => !d.deliveredAt && String(d.kind || '').startsWith('companion:'),
        ).length
        const prevNotifCount = Number(
          beforeQuietM3.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
        )

        fixtures.appendCrawlerErrorBurst({ label: `R7-QUIET-${challenge.runId}` })
        // Wait up to 80s for the 1-minute commitment tick during quiet hours
        const qDeadline = Date.now() + 80_000
        while (Date.now() < qDeadline) {
          await sleep(3000)
          const curM3 = readIsolatedM3Storage(dshHome)
          const curM2 = readIsolatedM2Storage(dshHome)
          const curCmt = curM3.commitments.find((c) => c.id === matchedCommitment.id)
          const curDeferredCount = curM2.deferredNotifications.filter(
            (d) => !d.deliveredAt && String(d.kind || '').startsWith('companion:'),
          ).length
          const hasQuietTimeline = curM3.timelineEvents.some(
            (ev) => ev.kind === 'proactive_deferred' && ev.silentReason === 'quiet_hours',
          )
          if (curDeferredCount > prevDeferredCount && hasQuietTimeline) {
            const curNotifCount = Number(
              curM3.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
            )
            quietHoursCheckRanAndDeferred =
              curCmt?.lastCheckedAt !== prevCheckedAt && curNotifCount === prevNotifCount
            quietHoursDiag = {
              qStart,
              qEnd,
              prevCheckedAt,
              afterCheckedAt: curCmt?.lastCheckedAt ?? null,
              prevDeferredCount,
              curDeferredCount,
              prevNotifCount,
              curNotifCount,
              hasQuietTimeline,
            }
            break
          }
        }
      }

      // 7.6 Daily proactive message cap: disable quiet hours, wait for deferred drain, cap at current count, fire another burst -> intercepted!
      let dailyCapIntercepted = false
      let dailyCapDiag = {}
      if (matchedCommitment) {
        await apiPost(
          cdp2,
          '/__dafeiyu/companion/preferences',
          { quietHoursEnabled: false },
          'PATCH',
        )
        // Allow up to 20s for tickCompanionProactivity to drain deferred quiet-hours notice
        await sleep(18_000)
        await waitForComposerIdle(cdp2, 25_000, 1000)

        const beforeCapM3 = readIsolatedM3Storage(dshHome)
        const currentTodayNotifs = Number(
          beforeCapM3.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
        )
        const effectiveCap = Math.max(1, currentTodayNotifs)
        await apiPost(
          cdp2,
          '/__dafeiyu/companion/preferences',
          { dailyProactiveMessageCap: effectiveCap },
          'PATCH',
        )
        // If currentTodayNotifs was 0, send one burst first to hit cap=1, then send the capped burst
        if (currentTodayNotifs === 0) {
          fixtures.appendCrawlerErrorBurst({ label: `R7-CAP-WARM-${challenge.runId}` })
          const warmDeadline = Date.now() + 75_000
          while (Date.now() < warmDeadline) {
            await sleep(3000)
            const n = Number(
              readIsolatedM3Storage(dshHome).proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
            )
            if (n >= 1) break
          }
          await waitForComposerIdle(cdp2, 25_000, 1000)
        }

        const countAtCapStart = Number(
          readIsolatedM3Storage(dshHome).proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
        )
        fixtures.appendCrawlerErrorBurst({ label: `R7-CAP-BLOCKED-${challenge.runId}` })
        const capDeadline = Date.now() + 80_000
        while (Date.now() < capDeadline) {
          await sleep(3000)
          const curM3 = readIsolatedM3Storage(dshHome)
          const curCmt = curM3.commitments.find((c) => c.id === matchedCommitment.id)
          const hasCapTimeline = curM3.timelineEvents.some(
            (ev) => ev.silentReason === 'daily_message_cap',
          )
          if (hasCapTimeline || curCmt?.lastSilentReason === 'daily_message_cap') {
            const countAfterCap = Number(
              curM3.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
            )
            dailyCapIntercepted = countAfterCap === countAtCapStart
            dailyCapDiag = {
              effectiveCap,
              countAtCapStart,
              countAfterCap,
              hasCapTimeline,
              cmtLastSilentReason: curCmt?.lastSilentReason ?? null,
            }
            break
          }
        }
      }

      await ensureRightPanelOpen(cdp2)
      await openPanelTab(cdp2, 'activity')
      report.screenshots.real_07_r7_proactivity = await cdp2.shot('real_07_r7_proactivity.png')

      const r7Eval = evaluateR7ProactivityEvidence({
        normalProgressSilent,
        alreadyResolvedSilent,
        repeatedErrorNotified,
        stalledTaskNotified,
        quietHoursCheckRanAndDeferred,
        dailyCapIntercepted,
      })
      report.scenarios.R7_proactiveDecisions = {
        ...r7Eval,
        r7NormalRes,
        r7ResolvedRes,
        r7ErrorRes,
        r7StalledRes,
        quietHoursDiag,
        dailyCapDiag,
      }
      console.log(`[R7 proactiveDecisions] ${r7Eval.pass ? 'PASS' : 'FAIL'}`, JSON.stringify(r7Eval))
    } catch (r7Err) {
      report.screenshots.real_07_failure = await boot2?.cdp
        ?.shot('real_07_failure.png')
        .catch(() => null)
      report.scenarios.R7_proactiveDecisions = {
        pass: false,
        error: r7Err instanceof Error ? r7Err.message : String(r7Err),
      }
      console.error('[R7 proactiveDecisions] ERROR:', r7Err)
    }

    // ---------- R10: Real Token Consumption Accounting + Toggle OFF + Duplicate Dedup + Hard Budget Cap ----------
    try {
      if (!boot2?.cdp) throw new Error('boot2 CDP unavailable for R10')
      const cdp2 = boot2.cdp
      const todayKey = formatDateKeyInTimezone(Date.now(), profileTimezone)

      // 10.1 Routine check with no new signals -> 0 tokens
      await sleep(5500)
      const beforeRoutineTokens = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
      )
      const routineRes = (await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})).body
      const afterRoutineTokens = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
      )
      const routineCheckZeroTokens =
        routineRes?.thinkCalled === false &&
        Number(routineRes?.tokensUsed ?? 0) === 0 &&
        afterRoutineTokens === beforeRoutineTokens
      report.tokenLedger.routineCheckTokens.push({
        scenario: 'R10_routine_no_signal',
        tokensUsed: Number(routineRes?.tokensUsed ?? 0),
        persistedDelta: afterRoutineTokens - beforeRoutineTokens,
      })

      // 10.2 & 10.3 Real accumulated proactive & distill tokens > 0
      const storageR10 = readIsolatedM3Storage(dshHome)
      const proactiveTodayTotal = Number(
        storageR10.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
      )
      const distillTodayTotal = Number(
        storageR10.proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const proactiveThinkPositiveTokens = proactiveTodayTotal > 0
      const tier3DistillPositiveTokens = distillTodayTotal > 0

      // 10.4 Duplicate-content dedup -> first flush any freshly ingested R7/R8 memories, then verify identical second pass uses 0 tokens
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { memoryDistill: { enabled: true, dailyTokenCap: 50_000 } },
        'PATCH',
      )
      await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
        mode: 'apply',
        scope: 'all_active',
        useModel: true,
      })
      const distillBeforeDup = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const dupRes = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'apply',
          scope: 'all_active',
          useModel: true,
        })
      ).body
      const distillAfterDup = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const duplicateContentZeroTokens =
        Number(dupRes?.actualTokensUsed ?? 0) === 0 &&
        Number(dupRes?.skippedHashCount ?? 0) > 0 &&
        distillAfterDup === distillBeforeDup

      // Seed one brand-new un-distilled Codex memory for Toggle OFF & Hard Budget Cap tests
      fixtures.appendCodexSession({
        sessionId: 'codex-r10-budget-guard',
        cwd: '',
        threadName: '预算开关与上限校验记录',
        messages: [
          {
            role: 'user',
            text: '今天为异步导出管道加入了并发限流参数 maxConcurrentExports=4，避免高峰期把数据库连接池打满。',
          },
        ],
      })
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { globalBgProactiveEnabled: true, memoryDistill: { enabled: false } },
        'PATCH',
      )
      await sleep(5500)
      await apiPost(cdp2, '/__dafeiyu/companion/check-now', {})
      await sleep(2500)

      // 10.5 Toggle OFF (`memoryDistill.enabled: false`) -> blocked with `distill_disabled` and 0 tokens
      const beforeOffDistill = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const offRes = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'apply',
          scope: 'all_active',
          useModel: true,
        })
      ).body
      const afterOffDistill = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const toggleOffBlockedZeroTokens =
        offRes?.fallbackReason === 'distill_disabled' &&
        Number(offRes?.actualTokensUsed ?? 0) === 0 &&
        afterOffDistill === beforeOffDistill

      // 10.6 Hard budget cap (`autonomousDailyTokenCap: 100`) -> blocked with `global_cap_paused` and 0 tokens
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        { memoryDistill: { enabled: true, dailyTokenCap: 50_000 } },
        'PATCH',
      )
      await apiPost(cdp2, '/__dafeiyu/settings', { autonomousDailyTokenCap: 100 }, 'PATCH')
      const capRes = (
        await apiPost(cdp2, '/__dafeiyu/companion/memories/distill', {
          mode: 'apply',
          scope: 'all_active',
          useModel: true,
        })
      ).body
      const afterCapDistill = Number(
        readIsolatedM3Storage(dshHome).proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
      )
      const budgetCapBlockedZeroTokens =
        (capRes?.fallbackReason === 'global_cap_paused' || capRes?.fallbackReason === 'bucket_paused') &&
        Number(capRes?.actualTokensUsed ?? 0) === 0 &&
        afterCapDistill === afterOffDistill

      // Restore clean default budget & preferences for user exploration under --keep-open
      await apiPost(cdp2, '/__dafeiyu/settings', { autonomousDailyTokenCap: 2_000_000 }, 'PATCH')
      await apiPost(
        cdp2,
        '/__dafeiyu/companion/preferences',
        {
          memoryDistill: { enabled: false, dailyTokenCap: 100_000 },
          dailyProactiveMessageCap: 5,
          quietHoursEnabled: false,
        },
        'PATCH',
      )

      const finalM3 = readIsolatedM3Storage(dshHome)
      const finalM2 = readIsolatedM2Storage(dshHome)
      report.tokenLedger.totals = {
        date: todayKey,
        proactiveTokensToday: Number(finalM3.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0),
        memoryDistillTokensToday: Number(
          finalM3.proactivityState?.memoryDistillTokensByDate?.[todayKey] ?? 0,
        ),
        legacyAutonomousTokensToday: Number(finalM2.dailyBudgets?.[todayKey]?.autonomousTokens ?? 0),
      }

      await ensureRightPanelOpen(cdp2)
      await openPanelTab(cdp2, 'custom')
      report.screenshots.real_10_r10_token_budget = await cdp2.shot('real_10_r10_token_budget.png')

      const r10Eval = evaluateR10TokenBudgetEvidence({
        routineCheckZeroTokens,
        proactiveThinkPositiveTokens,
        tier3DistillPositiveTokens,
        toggleOffBlockedZeroTokens,
        duplicateContentZeroTokens,
        budgetCapBlockedZeroTokens,
      })
      report.scenarios.R10_realTokenAccountingAndBudget = {
        ...r10Eval,
        totals: report.tokenLedger.totals,
        routineRes: { thinkCalled: routineRes?.thinkCalled, tokensUsed: routineRes?.tokensUsed },
        dupRes: {
          skippedHashCount: dupRes?.skippedHashCount,
          actualTokensUsed: dupRes?.actualTokensUsed,
        },
        offRes: {
          fallbackReason: offRes?.fallbackReason ?? null,
          actualTokensUsed: offRes?.actualTokensUsed ?? 0,
        },
        capRes: {
          fallbackReason: capRes?.fallbackReason ?? null,
          actualTokensUsed: capRes?.actualTokensUsed ?? 0,
        },
      }
      console.log(
        `[R10 realTokenAccountingAndBudget] ${r10Eval.pass ? 'PASS' : 'FAIL'}`,
        JSON.stringify(r10Eval),
      )
    } catch (r10Err) {
      report.screenshots.real_10_failure = await boot2?.cdp
        ?.shot('real_10_failure.png')
        .catch(() => null)
      report.scenarios.R10_realTokenAccountingAndBudget = {
        pass: false,
        error: r10Err instanceof Error ? r10Err.message : String(r10Err),
      }
      console.error('[R10 realTokenAccountingAndBudget] ERROR:', r10Err)
    }

    // Isolated non-destructive M3.5 Dot panel UI, narrow drawer fallback, quiet-chrome safety & copy sweep
    try {
      if (!boot2?.cdp) {
        throw new Error('boot2 CDP unavailable for M35_dotPanelChecks')
      }
      const m35RealLayout = await runDotLayoutAndNarrowChecks(boot2.cdp, {
        dragTargetPx: 440,
        takeShots: true,
        shotPrefix: 'real_m35',
      })
      const m35RealQuietAndCopy = await runQuietChromeAndCopySweep(boot2.cdp)
      await clearViewport(boot2.cdp)
      await ensureRightPanelOpen(boot2.cdp)
      await openPanelTab(boot2.cdp, 'activity')
      report.scenarios.M35_dotPanelChecks = {
        pass: m35RealLayout.layoutPass && m35RealLayout.narrowPass && m35RealQuietAndCopy.pass,
        layout: m35RealLayout,
        quietChromeAndCopy: m35RealQuietAndCopy,
      }
      report.boot2ConsoleErrors = boot2.cdp.errors
      report.consoleErrors = [...(report.boot1ConsoleErrors || []), ...(report.boot2ConsoleErrors || [])]
    } catch (m35Err) {
      if (boot2?.cdp) {
        report.boot2ConsoleErrors = boot2.cdp.errors
      }
      report.consoleErrors = [...(report.boot1ConsoleErrors || []), ...(report.boot2ConsoleErrors || [])]
      report.scenarios.M35_dotPanelChecks = {
        pass: false,
        error: m35Err instanceof Error ? m35Err.message : String(m35Err),
      }
      console.error('[M35 dotPanelChecks] ERROR:', m35Err)
    }

    report.overallPass =
      REAL_MODE_SCENARIO_KEYS.every((key) => report.scenarios[key]?.pass === true) &&
      report.consoleErrors.length === 0

    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(
      `M3 Desktop verification finished (real): overallPass=${report.overallPass} report=${reportPath}`,
    )
    if (!report.overallPass) {
      process.exitCode = 1
    }
  } catch (err) {
    const activeBoot = boot2 || boot1
    if (activeBoot) {
      try {
        await activeBoot.cdp.shot('real_debug_failure.png')
        const st = await apiGet(activeBoot.cdp, '/__dafeiyu/companion/state').catch(() => null)
        console.error(
          '[REAL DEBUG DIAG]',
          JSON.stringify(
            {
              state: st,
              partialScenarios: report.scenarios,
              consoleErrors: activeBoot.cdp.errors,
              stderrTail: activeBoot.getStderr().slice(-1500),
            },
            null,
            2,
          ),
        )
      } catch (diagErr) {
        console.error('[REAL DEBUG DIAG FAILED]', diagErr)
      }
    }
    throw err
  } finally {
    if (boot1) {
      boot1.cdp.close()
      killPidTree(boot1.proc.pid)
    }
    if (boot2) {
      boot2.cdp.close()
      if (args.keepOpen) {
        try {
          boot2.proc.unref()
        } catch {
          // Ignore unref errors.
        }
        console.log(
          `[KEEP_OPEN] Leaving isolated Desktop window running (PID=${boot2.proc.pid}, workDir=${workDir}).`,
        )
      } else {
        killPidTree(boot2.proc.pid)
      }
    }
  }
}

async function run() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.interactiveLogin && args.mode !== 'real') {
    throw new Error('--interactive-login is only valid with --mode real.')
  }
  const auth = args.mode === 'real' ? resolveRealModeAuth({ interactiveLogin: args.interactiveLogin }) : null
  const workDir = path.resolve(args.workDir)
  const dshHome = assertIsolatedDshHome(path.join(workDir, 'dsh-home'))
  const desktopExe = detectDesktopExecutable(args.desktopExe)
  const userDataDir = path.join(workDir, 'electron-userdata')
  const shotsDir = path.join(workDir, 'screenshots')
  const mockLogPath = args.mode === 'mock' ? path.join(workDir, 'mock-llm-requests.jsonl') : ''
  const reportPath = path.join(workDir, 'report.json')

  if (args.mode === 'real') {
    await runRealMode({ args, desktopExe, dshHome, userDataDir, shotsDir, reportPath, auth })
  } else {
    await runMockMode({ args, desktopExe, dshHome, userDataDir, shotsDir, mockLogPath, reportPath })
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  run()
    .then(() => {
      process.exit(process.exitCode || 0)
    })
    .catch((err) => {
      console.error('[verify-desktop-m3] FAILED:', err)
      process.exit(1)
    })
}
