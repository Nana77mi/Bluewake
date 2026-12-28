#!/usr/bin/env node
/**
 * R11 Real Autonomous Background Proactivity Acceptance Runner
 *
 * Strictly verifies genuine scheduled 15-minute autonomous operation with real DeepSeek models:
 * - Zero check-now calls, zero manual heartbeat triggers, zero direct reminder injections.
 * - Real 15-minute check interval with background watching enabled.
 * - User switches away to another workspace (normal work simulation).
 * - Injects synthetic normal progress, repeated error, and stalled task records into isolated Codex/AGY sources.
 * - Waits for >= 2 genuine 15-minute scheduled cycles (~30-32 real wall-clock minutes).
 * - Verifies Cycle 1 pushes proactive alert into continuous chat, lights sidebar unread badge, updates timeline,
 *   and records real Stage 3 tokens; verifies Cycle 2 runs on schedule with 0 duplicate pushes and 0 redundant tokens.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  apiGet,
  apiPost,
  assertIsolatedDshHome,
  clickSidebarDafeiyu,
  detectDesktopExecutable,
  ensureRightPanelOpen,
  extractFinalAssistantTextFromEvents,
  killPidTree,
  launchIsolatedDesktop,
  navigateAwayFromCompanion,
  openPanelTab,
  prepareIsolatedProfile,
  prepareRealBusinessFixtures,
  readIsolatedM2Storage,
  readIsolatedM3Storage,
  readZstdSessionEvents,
  resolveRealModeAuth,
  scrollCompanionToBottom,
  sendAndWaitRealReply,
  waitForCompanionReady,
  waitForCondition,
  waitForInteractiveModelReady,
} from './verify-desktop-m3.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function parseR11Args(argv) {
  const out = {
    workDir: path.join(os.tmpdir(), 'dsh-m35-verify-real-r11'),
    seedLoginDshHome: path.join(os.tmpdir(), 'dsh-m35-verify-real-r1', 'dsh-home'),
    pluginDir: REPO_ROOT,
    desktopExe: '',
    cdpPort: 9385,
    intervalMinutes: 15,
    reuseLogin: false,
    keepOpen: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--work-dir' && argv[i + 1]) out.workDir = argv[++i]
    else if (a === '--seed-login-dsh-home' && argv[i + 1]) out.seedLoginDshHome = argv[++i]
    else if (a === '--plugin-dir' && argv[i + 1]) out.pluginDir = argv[++i]
    else if (a === '--desktop-exe' && argv[i + 1]) out.desktopExe = argv[++i]
    else if (a === '--cdp-port' && argv[i + 1]) out.cdpPort = Number(argv[++i])
    else if (a === '--interval-minutes' && argv[i + 1]) out.intervalMinutes = Number(argv[++i])
    else if (a === '--reuse-login') out.reuseLogin = true
    else if (a === '--keep-open') out.keepOpen = true
  }
  return out
}

function formatDateKeyInTimezone(ms, timeZone = 'Asia/Shanghai') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms))
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]))
    if (map.year && map.month && map.day) return `${map.year}-${map.month}-${map.day}`
  } catch {
    // fallback
  }
  return new Date(ms).toISOString().slice(0, 10)
}

function formatLocalTime(isoOrMs, timeZone = 'Asia/Shanghai') {
  const d = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(String(isoOrMs))
  if (Number.isNaN(d.getTime())) return String(isoOrMs)
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d)
}

/**
 * Runtime guardrail ensuring R11 NEVER calls check-now, heartbeat triggers, or direct reminder injection.
 */
async function safeR11ApiPost(cdp, urlPath, body = {}, method = 'POST') {
  if (/check-now|heartbeat|proactive|deliver|trigger/i.test(urlPath)) {
    throw new Error(`[R11 GUARD] Forbidden endpoint invoked in R11: ${method} ${urlPath}`)
  }
  return apiPost(cdp, urlPath, body, method)
}

function seedIsolatedLoginOnly({ seedLoginDshHome, targetDshHome }) {
  assertIsolatedDshHome(seedLoginDshHome)
  assertIsolatedDshHome(targetDshHome)

  const credSrc = path.join(seedLoginDshHome, '.credentials.yaml')
  const patchSrc = path.join(seedLoginDshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const anonSrc = path.join(seedLoginDshHome, '.anonymous-user-id')

  fs.mkdirSync(path.join(targetDshHome, 'profiles', 'desktop'), { recursive: true })
  if (fs.existsSync(credSrc)) {
    fs.copyFileSync(credSrc, path.join(targetDshHome, '.credentials.yaml'))
  }
  if (fs.existsSync(patchSrc)) {
    fs.copyFileSync(patchSrc, path.join(targetDshHome, 'profiles', 'desktop', 'cordis.patch.yml'))
  }
  if (fs.existsSync(anonSrc)) {
    fs.copyFileSync(anonSrc, path.join(targetDshHome, '.anonymous-user-id'))
  }
}

async function safeShot(cdp, filename) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await cdp.send('Page.bringToFront').catch(() => {})
      await sleep(350)
      return await cdp.shot(filename)
    } catch (err) {
      if (attempt === 2) throw err
      console.warn(`[R11 SHOT RETRY] ${filename} attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`)
      await sleep(1000)
    }
  }
  return null
}

async function inspectSidebarBadge(cdp) {
  return cdp.eval(`(() => {
    const badge = document.querySelector('.dfy-badge');
    const rect = badge ? badge.getBoundingClientRect() : null;
    const text = badge ? (badge.innerText || '').trim() : '';
    const companionMounted = Boolean(document.querySelector('[data-dfy-companion-main]'));
    return {
      present: Boolean(badge),
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
      text,
      companionMounted,
    };
  })()`)
}

async function waitForRealScheduledCheck({
  dshHome,
  previousCheckIso,
  label,
  maxWaitMs = 19 * 60_000,
}) {
  const startedAt = Date.now()
  let lastHeartbeatLog = startedAt
  console.log(
    `[R11 ${label}] Waiting passively for real 15-minute scheduler (prev=${previousCheckIso ?? 'null'}, maxWait=${Math.round(maxWaitMs / 60_000)}m)...`,
  )
  while (Date.now() - startedAt < maxWaitMs) {
    await sleep(5_000)
    const m3 = readIsolatedM3Storage(dshHome)
    const curCheckIso = m3.proactivityState?.lastGlobalCheckAt ?? null
    if (curCheckIso && curCheckIso !== previousCheckIso) {
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000)
      console.log(
        `[R11 ${label}] Real scheduler fired! lastGlobalCheckAt=${curCheckIso} (waited ${elapsedSec}s)`,
      )
      return {
        detectedAtMs: Date.now(),
        lastGlobalCheckAt: curCheckIso,
        m3,
      }
    }
    if (Date.now() - lastHeartbeatLog >= 120_000) {
      lastHeartbeatLog = Date.now()
      const mins = ((Date.now() - startedAt) / 60_000).toFixed(1)
      console.log(
        `[R11 ${label}] Still waiting (${mins}m elapsed, nextGlobalCheckAt=${m3.proactivityState?.nextGlobalCheckAt ?? 'unknown'})...`,
      )
    }
  }
  throw new Error(`[R11 ${label}] Timed out waiting ${Math.round(maxWaitMs / 60_000)}m for real scheduled check`)
}

async function waitForProactiveAssistantMessage({
  dshHome,
  sessionId,
  afterEventIndex,
  timeoutMs = 90_000,
}) {
  const deadline = Date.now() + timeoutMs
  let lastLen = 0
  let stableSince = 0
  while (Date.now() < deadline) {
    await sleep(1500)
    const events = readZstdSessionEvents(dshHome, sessionId)
    const text = extractFinalAssistantTextFromEvents(events, { afterIndex: afterEventIndex })
    if (text && text.length > 0) {
      if (text.length !== lastLen) {
        lastLen = text.length
        stableSince = Date.now()
      } else if (Date.now() - stableSince >= 3000) {
        return { text, totalEvents: events.length }
      }
    }
  }
  const events = readZstdSessionEvents(dshHome, sessionId)
  return {
    text: extractFinalAssistantTextFromEvents(events, { afterIndex: afterEventIndex }),
    totalEvents: events.length,
  }
}

async function main() {
  const args = parseR11Args(process.argv.slice(2))
  const workDir = path.resolve(args.workDir)
  const dshHome = assertIsolatedDshHome(path.join(workDir, 'dsh-home'))
  const userDataDir = path.join(workDir, 'electron-userdata')
  const shotsDir = path.join(workDir, 'screenshots')
  const reportPath = path.join(workDir, 'r11-report.json')
  const desktopExe = detectDesktopExecutable(args.desktopExe)
  const auth = resolveRealModeAuth({ interactiveLogin: true })

  if (args.reuseLogin) {
    fs.mkdirSync(workDir, { recursive: true })
    fs.rmSync(path.join(dshHome, 'sessions'), { recursive: true, force: true })
    fs.rmSync(path.join(workDir, 'fixtures'), { recursive: true, force: true })
  } else {
    // Start completely fresh in isolated R11 dir, then copy ONLY isolated login files (never ~/.dsh!)
    fs.rmSync(workDir, { recursive: true, force: true })
    fs.mkdirSync(workDir, { recursive: true })
    seedIsolatedLoginOnly({
      seedLoginDshHome: path.resolve(args.seedLoginDshHome),
      targetDshHome: dshHome,
    })
  }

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
    reuseLogin: true,
  })

  const fixtures = prepareRealBusinessFixtures(path.join(workDir, 'fixtures'))
  const runId = `R11-${Date.now().toString(36).slice(-4).toUpperCase()}`
  const report = {
    scenario: 'R11_realAutonomousBackgroundProactivity',
    runId,
    startedAt: new Date().toISOString(),
    intervalMinutes: args.intervalMinutes,
    forbiddenActionsPolicy: {
      checkNowCalled: false,
      manualHeartbeatTriggered: false,
      directReminderInjected: false,
    },
    isolation: {
      workDir,
      dshHome,
      syntheticCodexDir: fixtures.syntheticCodexDir,
      syntheticAgyDir: fixtures.syntheticAgyDir,
    },
    screenshots: {},
    setup: {},
    cycle1: {},
    cycle2: {},
    checks: {},
    overallPass: false,
    consoleErrors: [],
  }

  let boot = null
  try {
    boot = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort,
      shotsDir,
      envOverrides: auth.envOverrides,
      interactiveLogin: true,
      waitForReadyMs: 120_000,
      detach: args.keepOpen,
    })
    const cdp = boot.cdp
    await waitForCompanionReady(cdp, 30_000)
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
      60_000,
      'sidebar 大肥鱼 button',
    )
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-conversation-content] [data-composer-seat] [contenteditable="true"]'))`,
      30_000,
      'companion native conversation.content + composer',
    )
    const activeModel = await waitForInteractiveModelReady(cdp, 600_000)
    await sleep(600)

    // Configure strictly isolated allowlistRoots + synthetic Codex/AGY sourceConfigs BEFORE any consent!
    const bootstrapState = (await apiGet(cdp, '/__dafeiyu/state')).body
    const existingRoots = Array.isArray(bootstrapState?.settings?.allowlistRoots)
      ? bootstrapState.settings.allowlistRoots
      : []
    const existingSourceConfigs =
      bootstrapState?.settings?.sourceConfigs &&
      typeof bootstrapState.settings.sourceConfigs === 'object'
        ? bootstrapState.settings.sourceConfigs
        : {}
    const settingsRes = await safeR11ApiPost(
      cdp,
      '/__dafeiyu/settings',
      {
        allowlistRoots: Array.from(
          new Set([...existingRoots, fixtures.cmccCrawlerDir, fixtures.xiaobanDir]),
        ),
        sourceConfigs: {
          ...existingSourceConfigs,
          codex: { rootDir: fixtures.syntheticCodexDir },
          agy: { rootDir: fixtures.syntheticAgyDir },
        },
        autonomousDailyTokenCap: 2_000_000,
      },
      'PATCH',
    )
    const timezone =
      settingsRes.body?.settings?.timezone || bootstrapState?.settings?.timezone || 'Asia/Shanghai'

    // Verify source paths point strictly to isolated synthetic directories
    const sourcesProbe = (await apiGet(cdp, '/__dafeiyu/sources')).body?.sources ?? []
    const codexSrc = sourcesProbe.find((s) => s.id === 'codex')
    const agySrc = sourcesProbe.find((s) => s.id === 'agy')
    const norm = (p) => path.resolve(String(p || '')).toLowerCase()
    if (
      !codexSrc ||
      !agySrc ||
      norm(codexSrc?.detect?.path) !== norm(fixtures.syntheticCodexDir) ||
      norm(agySrc?.detect?.path) !== norm(fixtures.syntheticAgyDir)
    ) {
      throw new Error(
        `Isolated source path mismatch: codex=${codexSrc?.detect?.path} agy=${agySrc?.detect?.path}`,
      )
    }

    // Complete onboarding cleanly if fresh state (strictly AFTER source isolation is verified!)
    const initialBootState = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    if (!initialBootState?.onboarded) {
      await safeR11ApiPost(
        cdp,
        '/__dafeiyu/companion/consent',
        {
          onboarded: true,
          sourceConsent: { dsh: true, codex: true, agy: true, github: false, folder: false },
          globalBgProactiveEnabled: false,
        },
        'PATCH',
      )
      await sleep(500)
    }

    // Send one brief opening greeting so continuous companion segment (cmp_...) is live (do NOT create commitments)
    const greetRes = await sendAndWaitRealReply(
      cdp,
      '嗨大肥鱼，我先去切到其他工作区专心写代码了，不用建额外监控任务，一会再聊。',
      { timeoutMs: 90_000, dshHome },
    )
    const activeSessionId = greetRes.sessionId
    const commitmentsAfterGreet =
      (await apiGet(cdp, '/__dafeiyu/companion/commitments?state=active')).body?.commitments ?? []

    // Enable 15-minute background watching + consent strictly to DSH, Codex, AGY (quiet hours OFF)
    const scheduleConfiguredMs = Date.now()
    const scheduleConfiguredAt = new Date(scheduleConfiguredMs).toISOString()
    await safeR11ApiPost(
      cdp,
      '/__dafeiyu/companion/preferences',
      {
        checkIntervalMinutes: args.intervalMinutes,
        globalBgProactiveEnabled: true,
        proactiveContactLevel: 'balanced',
        dailyProactiveMessageCap: 5,
        quietHoursEnabled: false,
        sourceConsent: {
          dsh: true,
          codex: true,
          agy: true,
          github: false,
          folder: false,
        },
      },
      'PATCH',
    )
    await sleep(600)
    const stateAfterConfig = (await apiGet(cdp, '/__dafeiyu/companion/state')).body
    const todayKey = formatDateKeyInTimezone(scheduleConfiguredMs, timezone)
    const initialM3 = readIsolatedM3Storage(dshHome)
    const initialProactiveTokens = Number(
      initialM3.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
    )
    const initialNotifCount = Number(
      initialM3.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
    )
    const baselineEventCount = readZstdSessionEvents(dshHome, activeSessionId).length

    // Switch user away to another workspace (simulating normal coding outside 大肥鱼)
    const awayNav = await navigateAwayFromCompanion(cdp)
    await sleep(1000)
    const badgeBeforeCycle1 = await inspectSidebarBadge(cdp)
    report.screenshots.r11_01_setup_away_other_workspace = await safeShot(
      cdp,
      'r11_01_setup_away_other_workspace.png',
    )

    // Inject synthetic records covering normal progress, repeated error, and stalled task (NO check-now!)
    const injectCycle1At = new Date().toISOString()
    fixtures.appendCodexSession({
      sessionId: 'codex-r11-normal',
      cwd: fixtures.xiaobanDir,
      threadName: '商品页按钮样式微调',
      messages: [
        {
          role: 'user',
          text: `例行开发记录（${runId}）：微调了商品详情页按钮圆角与卡片留白，本地 18 个单测全部通过，进度一切正常，无任何异常或阻塞，不需要打扰提醒。`,
        },
      ],
    })
    fixtures.appendCodexSession({
      sessionId: 'codex-r11-repeated-err',
      cwd: fixtures.xiaobanDir,
      threadName: '支付对账服务连续超时报错',
      messages: [
        {
          role: 'user',
          text: `严重重复报错告警（${runId}）：支付对账同步服务过去 25 分钟内连续 5 次抛出 ETIMEDOUT 写入失败，导致订单对账队列积压 420 条，严重阻塞今日结算，急需排查。`,
        },
      ],
    })
    fixtures.appendAgyConversation({
      convId: 'agy-r11-stalled',
      messages: [
        {
          role: 'user',
          text: `任务停滞告警（${runId}）：核心订单归档迁移脚本在 72% 进度处已卡住停滞超过 3.5 小时，期间无任何日志输出，进程疑似长事务锁表死锁，需要人工介入排查。`,
        },
      ],
    })

    report.setup = {
      activeModel,
      timezone,
      activeSessionId,
      commitmentsCount: commitmentsAfterGreet.length,
      checkIntervalMinutes: stateAfterConfig?.checkIntervalMinutes ?? null,
      globalBgProactiveEnabled: stateAfterConfig?.globalBgProactiveEnabled ?? null,
      proactiveContactLevel: stateAfterConfig?.proactiveContactLevel ?? null,
      scheduleConfiguredAt,
      scheduleConfiguredLocal: formatLocalTime(scheduleConfiguredMs, timezone),
      scheduledNextGlobalCheckAt: stateAfterConfig?.checkTelemetry?.nextGlobalCheckAt ?? null,
      awayNav,
      badgeBeforeCycle1,
      injectCycle1At,
      injectedRecords: [
        'codex-r11-normal (normal progress)',
        'codex-r11-repeated-err (repeated ETIMEDOUT error)',
        'agy-r11-stalled (stalled migration 3.5h)',
      ],
      initialProactiveTokens,
      initialNotifCount,
    }
    console.log('[R11 SETUP COMPLETE]', JSON.stringify(report.setup, null, 2))

    // ================= WAIT FOR REAL CYCLE 1 (~15 minutes) =================
    const c1Wait = await waitForRealScheduledCheck({
      dshHome,
      previousCheckIso: initialM3.proactivityState?.lastGlobalCheckAt ?? null,
      label: 'CYCLE_1',
      maxWaitMs: (args.intervalMinutes + 4) * 60_000,
    })

    // Immediately verify unreadCount & sidebar badge while STILL away on the other workspace (poll up to 25s for client poll cycle)
    const m3RightAfterC1 = readIsolatedM3Storage(dshHome)
    const c1UnreadBeforeOpen = Number(m3RightAfterC1.proactivityState?.unreadCount ?? 0)
    let badgeDuringCycle1Away = await inspectSidebarBadge(cdp)
    const badgeDeadline = Date.now() + 25_000
    while (!badgeDuringCycle1Away.visible && Date.now() < badgeDeadline) {
      await sleep(1000)
      badgeDuringCycle1Away = await inspectSidebarBadge(cdp)
    }
    report.screenshots.r11_02_cycle1_sidebar_unread = await safeShot(
      cdp,
      'r11_02_cycle1_sidebar_unread.png',
    )

    // Allow real DeepSeek proactive assistant turn to finish writing into continuous conversation
    const c1Assistant = await waitForProactiveAssistantMessage({
      dshHome,
      sessionId: activeSessionId,
      afterEventIndex: baselineEventCount,
      timeoutMs: 90_000,
    })
    await sleep(1500)

    const m3AfterC1 = readIsolatedM3Storage(dshHome)
    const c1CheckMs = Date.parse(c1Wait.lastGlobalCheckAt)
    const c1ElapsedMin = Number(((c1CheckMs - scheduleConfiguredMs) / 60_000).toFixed(2))
    const c1PushAt = m3AfterC1.proactivityState?.lastProactiveAt ?? null
    const c1NotifCount = Number(
      m3AfterC1.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
    )
    const c1ProactiveTokens = Number(
      m3AfterC1.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
    )
    const c1TokensDelta = c1ProactiveTokens - initialProactiveTokens
    const c1SignalHashes = { ...(m3AfterC1.proactivityState?.recentSignalHashes ?? {}) }
    const c1FindingEvents = m3AfterC1.timelineEvents.filter((e) => e.kind === 'proactive_finding')

    // Switch back to 大肥鱼 to inspect continuous conversation + dynamic timeline + badge clear
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main]'))`,
      15_000,
      'companion mounted after cycle 1',
    )
    await scrollCompanionToBottom(cdp)
    await ensureRightPanelOpen(cdp)
    await openPanelTab(cdp, 'activity')
    await sleep(1000)

    const c1UiSnap = await cdp.eval(`(() => {
      const mainTxt = (document.querySelector('[data-dfy-companion-main]')?.innerText || '').trim();
      const panelTxt = (document.querySelector('.dfy-companion-panel')?.innerText || '').trim();
      const badge = document.querySelector('.dfy-badge');
      const badgeRect = badge ? badge.getBoundingClientRect() : null;
      return {
        badgeCleared: !badgeRect || badgeRect.width === 0,
        mainTail: mainTxt.slice(-1200),
        panelText: panelTxt.slice(0, 1200),
      };
    })()`)
    report.screenshots.r11_03_cycle1_companion_and_timeline = await safeShot(
      cdp,
      'r11_03_cycle1_companion_and_timeline.png',
    )

    const c1CombinedMsg = `${c1Assistant.text}\n${c1UiSnap.mainTail}`
    const c1MentionsErrorOrStalled =
      /ETIMEDOUT|支付对账|420|结算|迁移|停滞|死锁|72%|3\.5\s*小时/i.test(c1CombinedMsg)
    const c1NoFalseNormalAlert = !/按钮圆角|卡片留白/.test(c1Assistant.text)

    report.cycle1 = {
      actualCheckAt: c1Wait.lastGlobalCheckAt,
      actualCheckLocal: formatLocalTime(c1Wait.lastGlobalCheckAt, timezone),
      actualPushAt: c1PushAt,
      actualPushLocal: c1PushAt ? formatLocalTime(c1PushAt, timezone) : null,
      elapsedMinutesFromConfig: c1ElapsedMin,
      nextScheduledCheckAt: m3AfterC1.proactivityState?.nextGlobalCheckAt ?? null,
      notificationsTodayAfterCycle1: c1NotifCount,
      proactiveTokensDelta: c1TokensDelta,
      proactiveTokensTotal: c1ProactiveTokens,
      unreadCountBeforeOpen: c1UnreadBeforeOpen,
      sidebarBadgeWhileAway: badgeDuringCycle1Away,
      badgeClearedOnOpen: c1UiSnap.badgeCleared,
      recordedSignalHashCount: Object.keys(c1SignalHashes).length,
      recordedSignalHashes: c1SignalHashes,
      timelineFindingEventsCount: c1FindingEvents.length,
      timelineLatestFinding: c1FindingEvents.at(-1) ?? null,
      proactiveMessageExcerpt: c1Assistant.text.slice(0, 800),
      mentionsErrorOrStalled: c1MentionsErrorOrStalled,
      noFalseNormalAlert: c1NoFalseNormalAlert,
      activityPanelExcerpt: c1UiSnap.panelText.slice(0, 600),
    }
    console.log('[R11 CYCLE 1 COMPLETE]', JSON.stringify(report.cycle1, null, 2))

    // ================= PREPARE FOR REAL CYCLE 2 (Another ~15 minutes) =================
    const awayNav2 = await navigateAwayFromCompanion(cdp)
    await sleep(1000)

    // Re-emit a follow-up line in the SAME repeated-error session (same sourceRef + same title -> same signalHash)
    // AND add one brand-new normal-progress session to verify Cycle 2 deduplicates the same issue AND ignores normal progress!
    fixtures.appendCodexSession({
      sessionId: 'codex-r11-repeated-err',
      cwd: fixtures.xiaobanDir,
      threadName: '支付对账服务连续超时报错',
      messages: [
        {
          role: 'user',
          text: `严重重复报错告警（${runId}）：支付对账同步服务过去 25 分钟内连续 5 次抛出 ETIMEDOUT 写入失败，导致订单对账队列积压 420 条，严重阻塞今日结算，急需排查。`,
        },
        {
          role: 'user',
          text: `状态确认（${runId}）：同一个 ETIMEDOUT 支付对账问题仍在跟进中，无新问题类型。`,
        },
      ],
    })
    fixtures.appendCodexSession({
      sessionId: 'codex-r11-normal-cycle2',
      cwd: fixtures.xiaobanDir,
      threadName: '补充空状态文案与注释',
      messages: [
        {
          role: 'user',
          text: `例行开发记录（${runId}-C2）：补充了列表空状态引导文案与若干类型注释，本地测试全部通过，一切正常，无需打扰。`,
        },
      ],
    })
    report.screenshots.r11_04_cycle2_away_waiting = await safeShot(
      cdp,
      'r11_04_cycle2_away_waiting.png',
    )

    // ================= WAIT FOR REAL CYCLE 2 (~15 minutes after Cycle 1) =================
    const c2Wait = await waitForRealScheduledCheck({
      dshHome,
      previousCheckIso: c1Wait.lastGlobalCheckAt,
      label: 'CYCLE_2',
      maxWaitMs: (args.intervalMinutes + 4) * 60_000,
    })
    // Wait 15s to confirm zero delayed duplicate notifications arrive
    await sleep(15_000)

    const m3AfterC2 = readIsolatedM3Storage(dshHome)
    const m2AfterC2 = readIsolatedM2Storage(dshHome)
    const c2CheckMs = Date.parse(c2Wait.lastGlobalCheckAt)
    const c2ElapsedFromC1Min = Number(((c2CheckMs - c1CheckMs) / 60_000).toFixed(2))
    const c2NotifCount = Number(
      m3AfterC2.proactivityState?.proactiveNotificationsByDate?.[todayKey] ?? 0,
    )
    const c2ProactiveTokens = Number(
      m3AfterC2.proactivityState?.proactiveTokensByDate?.[todayKey] ?? 0,
    )
    const c2TokensDelta = c2ProactiveTokens - c1ProactiveTokens
    const c2UnreadWhileAway = Number(m3AfterC2.proactivityState?.unreadCount ?? 0)
    const badgeAfterCycle2Away = await inspectSidebarBadge(cdp)
    report.screenshots.r11_05_cycle2_away_no_duplicate_badge = await safeShot(
      cdp,
      'r11_05_cycle2_away_no_duplicate_badge.png',
    )

    // Open 大肥鱼 + 动态 tab to capture updated timeline after Cycle 2
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main]'))`,
      15_000,
      'companion mounted after cycle 2',
    )
    await scrollCompanionToBottom(cdp)
    await ensureRightPanelOpen(cdp)
    await openPanelTab(cdp, 'activity')
    await sleep(1000)

    const c2PanelText = await cdp.eval(
      `(document.querySelector('.dfy-companion-panel')?.innerText || '').trim()`,
    )
    report.screenshots.r11_06_cycle2_timeline_and_chat = await safeShot(
      cdp,
      'r11_06_cycle2_timeline_and_chat.png',
    )

    const c2QuietEvents = m3AfterC2.timelineEvents.filter((e) => e.kind === 'check_completed_quiet')
    const finalSessionEvents = readZstdSessionEvents(dshHome, activeSessionId).length

    report.cycle2 = {
      awayNav: awayNav2,
      actualCheckAt: c2Wait.lastGlobalCheckAt,
      actualCheckLocal: formatLocalTime(c2Wait.lastGlobalCheckAt, timezone),
      elapsedMinutesFromCycle1: c2ElapsedFromC1Min,
      nextScheduledCheckAt: m3AfterC2.proactivityState?.nextGlobalCheckAt ?? null,
      lastGlobalCheckOutcome: m3AfterC2.proactivityState?.lastGlobalCheckOutcome ?? null,
      lastGlobalSilentReason: m3AfterC2.proactivityState?.lastGlobalSilentReason ?? null,
      lastProactiveAtUnchanged: (m3AfterC2.proactivityState?.lastProactiveAt ?? null) === c1PushAt,
      notificationsTodayAfterCycle2: c2NotifCount,
      duplicatePushCount: c2NotifCount - c1NotifCount,
      proactiveTokensDelta: c2TokensDelta,
      proactiveTokensTotal: c2ProactiveTokens,
      unreadCountWhileAway: c2UnreadWhileAway,
      sidebarBadgeWhileAway: badgeAfterCycle2Away,
      timelineQuietEventsCount: c2QuietEvents.length,
      timelineLatestQuietEvent: c2QuietEvents.at(-1) ?? null,
      sessionEventsDelta: finalSessionEvents - c1Assistant.totalEvents,
      activityPanelExcerpt: c2PanelText.slice(0, 800),
      legacyDailyBudget: m2AfterC2.dailyBudgets?.[todayKey] ?? null,
    }
    console.log('[R11 CYCLE 2 COMPLETE]', JSON.stringify(report.cycle2, null, 2))

    // ================= FINAL R11 PASS CRITERIA =================
    const minRealMinutes = Math.max(0.5, args.intervalMinutes - 1.0)
    report.checks = {
      configured15MinIntervalAndBgOn:
        report.setup.checkIntervalMinutes === args.intervalMinutes &&
        report.setup.globalBgProactiveEnabled === true &&
        report.setup.commitmentsCount === 0,
      switchedAwayToOtherWorkspace:
        awayNav.ok === true && badgeBeforeCycle1.companionMounted === false,
      cycle1FiredOnRealSchedule: c1ElapsedMin >= minRealMinutes,
      cycle1NotifiedOnceWithRealTokens:
        c1NotifCount === initialNotifCount + 1 &&
        Boolean(c1PushAt) &&
        c1TokensDelta > 0,
      cycle1EnteredContinuousChat:
        c1Assistant.text.length > 0 && c1MentionsErrorOrStalled && c1NoFalseNormalAlert,
      cycle1SidebarUnreadBadgeLitAndCleared:
        c1UnreadBeforeOpen >= 1 &&
        badgeDuringCycle1Away.visible === true &&
        c1UiSnap.badgeCleared === true,
      cycle1TimelineUpdated: c1FindingEvents.length >= 1,
      cycle2FiredOnRealSchedule: c2ElapsedFromC1Min >= minRealMinutes,
      cycle2ZeroDuplicatePush:
        c2NotifCount === c1NotifCount &&
        report.cycle2.lastProactiveAtUnchanged === true &&
        c2UnreadWhileAway === 0 &&
        badgeAfterCycle2Away.visible === false,
      cycle2ZeroRedundantTokens: c2TokensDelta === 0,
      cycle2TimelineQuietCheckLogged: c2QuietEvents.length >= 1,
      zeroConsoleErrors: boot.cdp.errors.length === 0,
    }
    report.consoleErrors = boot.cdp.errors
    report.finishedAt = new Date().toISOString()
    report.overallPass = Object.values(report.checks).every((v) => v === true)

    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(
      `[R11 FINISHED] overallPass=${report.overallPass} checks=${JSON.stringify(report.checks)} report=${reportPath}`,
    )
    if (!report.overallPass) {
      process.exitCode = 1
    }
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err)
    report.finishedAt = new Date().toISOString()
    if (boot?.cdp) {
      report.screenshots.r11_failure = await boot.cdp.shot('r11_failure.png').catch(() => null)
      report.consoleErrors = boot.cdp.errors
    }
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.error('[R11 FAILED]', err)
    process.exitCode = 1
  } finally {
    if (boot) {
      boot.cdp.close()
      if (!args.keepOpen) {
        killPidTree(boot.proc.pid)
      }
    }
  }
}

main().catch((err) => {
  console.error('[R11 FATAL]', err)
  process.exit(1)
})
