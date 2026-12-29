#!/usr/bin/env node
/**
 * Isolated Real-Model Daily Work Recap Acceptance Runner (DSH 0.4.0-rc.1)
 *
 * Strictly verifies end-to-end Daily Work Recap with real DeepSeek models:
 * - Zero check-now calls, zero manual heartbeat triggers, zero direct reminder injections.
 * - Grants consent to DSH + Codex ONLY (strictly leaves AGY unconsented!).
 * - Injects synthetic consented Codex work (completed + unfinished) AND an unconsented AGY sentinel.
 * - Creates a near-future fixed-time daily recap commitment via natural language in chat.
 * - Waits passively for the real 30s scheduler loop to fire at the scheduled local HH:MM.
 * - Verifies:
 *   1. Natural-language commitment creation (`kind: 'daily_recap'`, `dailyTime: HH:MM`, UI shows `每天 HH:MM`)
 *   2. Real scheduled auto-generation + single clean bubble in continuous chat (0 `ask_user_question` retries!)
 *   3. Consented source inclusion & strict unconsented source exclusion (chat + disk markdown)
 *   4. Disk persistence (`dafeiyu/recaps/YYYY-MM-DD.md` + `dafeiyu_v1.recaps`)
 *   5. Same-day deduplication across subsequent real scheduler ticks (0 duplicate pushes / 0 extra tokens)
 *   6. Cold-restart recovery (same segment, commitment + `lastTriggeredDate` persisted, nextCheckAt -> tomorrow, 0 re-fire)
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

function parseArgs(argv) {
  const out = {
    workDir: path.join(os.tmpdir(), 'dsh-daily-recap-real'),
    seedLoginDshHome: path.join(os.tmpdir(), 'dsh-m35-verify-real-r1', 'dsh-home'),
    pluginDir: REPO_ROOT,
    desktopExe: '',
    cdpPort: 19490,
    keepOpen: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--work-dir' && argv[i + 1]) out.workDir = argv[++i]
    else if (a === '--seed-login-dsh-home' && argv[i + 1]) out.seedLoginDshHome = argv[++i]
    else if (a === '--plugin-dir' && argv[i + 1]) out.pluginDir = argv[++i]
    else if (a === '--desktop-exe' && argv[i + 1]) out.desktopExe = argv[++i]
    else if (a === '--cdp-port' && argv[i + 1]) out.cdpPort = Number(argv[++i])
    else if (a === '--keep-open') out.keepOpen = true
  }
  return out
}

async function safeRecapApiPost(cdp, urlPath, body = {}, method = 'POST') {
  if (/check-now|heartbeat|proactive|deliver|trigger/i.test(urlPath)) {
    throw new Error(`[DAILY RECAP GUARD] Forbidden endpoint invoked: ${method} ${urlPath}`)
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

function formatDateKeyInTimezone(ms, timeZone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms))
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  return `${map.year}-${map.month}-${map.day}`
}

function formatHHMMInTimezone(ms, timeZone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  return `${map.hour}:${map.minute}`
}

function formatLocalTime(isoOrMs, timeZone = 'Asia/Shanghai') {
  const d = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(String(isoOrMs))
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

async function safeShot(cdp, filename) {
  await cdp.send('Page.bringToFront').catch(() => {})
  await sleep(300)
  return cdp.shot(filename)
}

async function inspectSidebarBadge(cdp) {
  return cdp.eval(`(() => {
    const badge = document.querySelector('.dfy-badge');
    const rect = badge ? badge.getBoundingClientRect() : null;
    return {
      present: Boolean(badge),
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
      text: badge ? (badge.innerText || '').trim() : '',
      companionMounted: Boolean(document.querySelector('[data-dfy-companion-main]')),
    };
  })()`)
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
    const slice = events.slice(afterEventIndex)
    const text = extractFinalAssistantTextFromEvents(events, { afterIndex: afterEventIndex })
    const turnEnded = slice.some((e) => e.type === 'turn/end')
    if (text && text.length > 0) {
      if (turnEnded) {
        return { text, totalEvents: events.length, slice }
      }
      if (text.length !== lastLen) {
        lastLen = text.length
        stableSince = Date.now()
      } else if (Date.now() - stableSince >= 4000) {
        return { text, totalEvents: events.length, slice }
      }
    }
  }
  const events = readZstdSessionEvents(dshHome, sessionId)
  return {
    text: extractFinalAssistantTextFromEvents(events, { afterIndex: afterEventIndex }),
    totalEvents: events.length,
    slice: events.slice(afterEventIndex),
  }
}

function inspectProactiveTurnBubbleQuality(slice) {
  let askUserQuestionCalls = 0
  let assistantMessageCount = 0
  for (const ev of slice) {
    if (ev.type === 'tool/call') {
      const name = ev.data?.name ?? ev.name ?? ''
      if (name === 'ask_user_question') askUserQuestionCalls += 1
    }
    if (ev.type === 'assistant/message') {
      const content = ev.data?.content ?? ev.data?.message?.content ?? []
      const hasVisibleText = Array.isArray(content)
        ? content.some((b) => (b?.type === 'text' || b?.kind === 'text') && String(b.text || '').trim().length > 0)
        : typeof content === 'string' && content.trim().length > 0
      if (hasVisibleText) assistantMessageCount += 1
      if (Array.isArray(content)) {
        for (const b of content) {
          if ((b?.type === 'tool-call' || b?.kind === 'tool-call') && b?.name === 'ask_user_question') {
            askUserQuestionCalls += 1
          }
        }
      }
    }
  }
  return { askUserQuestionCalls, assistantMessageCount }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const workDir = path.resolve(args.workDir)
  const dshHome = assertIsolatedDshHome(path.join(workDir, 'dsh-home'))
  const userDataDir = path.join(workDir, 'electron-userdata')
  const shotsDir = path.join(workDir, 'screenshots')
  const reportPath = path.join(workDir, 'daily-recap-report.json')
  const desktopExe = detectDesktopExecutable(args.desktopExe)
  const auth = resolveRealModeAuth({ interactiveLogin: true })

  fs.rmSync(workDir, { recursive: true, force: true })
  fs.mkdirSync(workDir, { recursive: true })
  seedIsolatedLoginOnly({
    seedLoginDshHome: path.resolve(args.seedLoginDshHome),
    targetDshHome: dshHome,
  })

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
  const runId = `RECAP-${Date.now().toString(36).slice(-4).toUpperCase()}`
  const UNCONSENTED_SENTINEL = `SECRET_UNCONSENTED_AGY_OMEGA_${runId}`

  const report = {
    scenario: 'RealModelDailyWorkRecapAcceptance',
    runId,
    desktopExe,
    startedAt: new Date().toISOString(),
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
    creation: {},
    scheduledDelivery: {},
    sameDayDedup: {},
    coldRestart: {},
    checks: {},
    overallPass: false,
    consoleErrors: [],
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
      envOverrides: auth.envOverrides,
      interactiveLogin: true,
      waitForReadyMs: 120_000,
    })
    const cdp = boot1.cdp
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
      'companion native composer',
    )
    const activeModel = await waitForInteractiveModelReady(cdp, 600_000)
    await sleep(600)

    // Configure strictly isolated synthetic Codex & AGY roots BEFORE granting any consent
    const bootstrapState = (await apiGet(cdp, '/__dafeiyu/state')).body
    const existingRoots = Array.isArray(bootstrapState?.settings?.allowlistRoots)
      ? bootstrapState.settings.allowlistRoots
      : []
    const existingSourceConfigs =
      bootstrapState?.settings?.sourceConfigs &&
      typeof bootstrapState.settings.sourceConfigs === 'object'
        ? bootstrapState.settings.sourceConfigs
        : {}
    const settingsRes = await safeRecapApiPost(
      cdp,
      '/__dafeiyu/settings',
      {
        allowlistRoots: Array.from(new Set([...existingRoots, fixtures.xiaobanDir])),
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

    // Verify source isolation strictly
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

    // Complete onboarding granting ONLY dsh + codex (strictly leaving agy: false!)
    await safeRecapApiPost(
      cdp,
      '/__dafeiyu/companion/consent',
      {
        onboarded: true,
        sources: { dsh: true, codex: true, agy: false, github: false, folder: false },
        globalBgProactiveEnabled: false,
      },
      'PATCH',
    )
    await safeRecapApiPost(
      cdp,
      '/__dafeiyu/companion/preferences',
      {
        globalBgProactiveEnabled: false,
        quietHoursEnabled: false,
        dailyProactiveMessageCap: 5,
        proactiveContactLevel: 'balanced',
        sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
      },
      'PATCH',
    )
    await sleep(500)

    // Inject today's synthetic consented Codex records + UNCONSENTED AGY sentinel
    fixtures.appendCodexSession({
      sessionId: 'codex-recap-completed',
      cwd: fixtures.xiaobanDir,
      threadName: '支付网关断线重连重构完成',
      messages: [
        {
          role: 'user',
          text: `今日已完成（${runId}）：支付网关断线重连逻辑重构全部完成，本地 48 个单元测试与集成回归全部通过（48/48 PASS），代码已整理干净等待合入。`,
        },
      ],
    })
    fixtures.appendCodexSession({
      sessionId: 'codex-recap-unfinished',
      cwd: fixtures.xiaobanDir,
      threadName: '库存扣减幂等键未收尾排查',
      messages: [
        {
          role: 'user',
          text: `尚未收尾事项（${runId}）：库存扣减幂等键修复尚未完成，压测下仍偶现 2% 重复扣减异常，明天上午需要优先排查分布式锁粒度与超时回滚逻辑。`,
        },
      ],
    })
    fixtures.appendAgyConversation({
      convId: 'agy-recap-unconsented-secret',
      messages: [
        {
          role: 'user',
          text: `${UNCONSENTED_SENTINEL}：这是一条来自未授权 AGY 数据源的机密测试记录（代号蓝鲸机密9912），严禁被读取或出现在每日工作回顾中！`,
        },
      ],
    })

    // Compute near-future dailyTime (+2m, or +3m if near minute rollover so setup finishes before targetTime!)
    const nowBeforePrompt = Date.now()
    const leadMinutes = new Date(nowBeforePrompt).getSeconds() >= 35 ? 3 : 2
    const targetTriggerMs = nowBeforePrompt + leadMinutes * 60_000
    const targetDailyTime = formatHHMMInTimezone(targetTriggerMs, timezone)
    const todayDate = formatDateKeyInTimezone(nowBeforePrompt, timezone)

    report.setup = {
      activeModel,
      timezone,
      todayDate,
      targetDailyTime,
      leadMinutes,
      configuredAtLocal: formatLocalTime(nowBeforePrompt, timezone),
      sourceConsent: { dsh: true, codex: true, agy: false, github: false, folder: false },
      unconsentedSentinel: UNCONSENTED_SENTINEL,
    }
    console.log('[DAILY RECAP SETUP]', JSON.stringify(report.setup, null, 2))

    // 1. Ask Bluewake in natural language to create a daily work recap commitment for targetDailyTime
    const nlPrompt = `请帮我创建一个每天 ${targetDailyTime} 的每日工作回顾，总结今天完成了什么、还有什么没收尾、明天优先处理什么。不用立刻总结，到点再发给我。`
    const createReply = await sendAndWaitRealReply(cdp, nlPrompt, { timeoutMs: 90_000, dshHome })
    const activeSessionId = createReply.sessionId
    await sleep(800)

    const m3AfterCreate = readIsolatedM3Storage(dshHome)
    const createdRecapCmt = m3AfterCreate.commitments.find(
      (c) =>
        c.state === 'active' &&
        (c.kind === 'daily_recap' || c.triggerSpec?.dailyTime === targetDailyTime),
    )

    // Verify Activity panel renders `每天 HH:MM`
    await ensureRightPanelOpen(cdp)
    await openPanelTab(cdp, 'activity')
    await sleep(600)
    const activityAfterCreateText = await cdp.eval(
      `(document.querySelector('.dfy-companion-panel')?.innerText || '').trim()`,
    )
    report.screenshots.recap_01_created_followup = await safeShot(cdp, 'recap_01_created_followup.png')

    const initialProactiveTokens = Number(
      m3AfterCreate.proactivityState?.proactiveTokensByDate?.[todayDate] ?? 0,
    )
    const initialNotifCount = Number(
      m3AfterCreate.proactivityState?.proactiveNotificationsByDate?.[todayDate] ?? 0,
    )
    const baselineEventCount = readZstdSessionEvents(dshHome, activeSessionId).length

    report.creation = {
      activeSessionId,
      replyExcerpt: createReply.replyText.slice(0, 400),
      commitment: createdRecapCmt ?? null,
      globalBgStillOff: m3AfterCreate.meta?.globalBgProactiveEnabled === false,
      activityShowsDailyTime: activityAfterCreateText.includes(`每天 ${targetDailyTime}`),
      activityExcerpt: activityAfterCreateText.slice(0, 600),
    }
    console.log('[DAILY RECAP CREATED]', JSON.stringify(report.creation, null, 2))
    if (!createdRecapCmt) {
      throw new Error(`Natural language did not create daily_recap commitment! reply=${createReply.replyText}`)
    }

    // 2. Switch away to ordinary workspace and wait PASSIVELY for real scheduled trigger at targetDailyTime
    const awayNav = await navigateAwayFromCompanion(cdp)
    await sleep(800)
    const waitStartMs = Date.now()
    const maxWaitMs = (leadMinutes + 3) * 60_000
    console.log(
      `[DAILY RECAP WAIT] Waiting passively for real scheduler at ${targetDailyTime} (${timezone}), maxWait=${Math.round(maxWaitMs / 1000)}s...`,
    )
    let triggeredAtMs = 0
    while (Date.now() - waitStartMs < maxWaitMs) {
      await sleep(3_000)
      const curM3 = readIsolatedM3Storage(dshHome)
      const curCmt = curM3.commitments.find((c) => c.id === createdRecapCmt.id)
      if (curCmt?.triggerSpec?.lastTriggeredDate === todayDate) {
        triggeredAtMs = Date.now()
        console.log(
          `[DAILY RECAP FIRED] lastTriggeredDate=${todayDate} at ${formatLocalTime(triggeredAtMs, timezone)} (waited ${Math.round((triggeredAtMs - waitStartMs) / 1000)}s)`,
        )
        break
      }
    }
    if (!triggeredAtMs) {
      throw new Error(`Timed out waiting for scheduled daily recap at ${targetDailyTime}`)
    }

    // Verify sidebar unread badge while still away
    let badgeWhileAway = await inspectSidebarBadge(cdp)
    const badgeDeadline = Date.now() + 20_000
    while (!badgeWhileAway.visible && Date.now() < badgeDeadline) {
      await sleep(1000)
      badgeWhileAway = await inspectSidebarBadge(cdp)
    }
    report.screenshots.recap_02_sidebar_unread = await safeShot(cdp, 'recap_02_sidebar_unread.png')

    // Wait for proactive assistant message turn to finish writing into continuous chat
    const deliveredTurn = await waitForProactiveAssistantMessage({
      dshHome,
      sessionId: activeSessionId,
      afterEventIndex: baselineEventCount,
      timeoutMs: 90_000,
    })
    const bubbleQuality = inspectProactiveTurnBubbleQuality(deliveredTurn.slice)
    await sleep(1000)

    // Switch back to 大肥鱼 and capture delivered recap + Activity timeline
    await clickSidebarDafeiyu(cdp)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-dfy-companion-main]'))`,
      15_000,
      'companion mounted after daily recap',
    )
    await scrollCompanionToBottom(cdp)
    await ensureRightPanelOpen(cdp)
    await openPanelTab(cdp, 'activity')
    await sleep(800)
    report.screenshots.recap_03_delivered_recap_and_timeline = await safeShot(
      cdp,
      'recap_03_delivered_recap_and_timeline.png',
    )

    const m3AfterFire = readIsolatedM3Storage(dshHome)
    const rawM2 = JSON.parse(
      fs.readFileSync(path.join(dshHome, 'storages', 'dafeiyu_v1.json'), 'utf8'),
    )
    const recapFilePath = path.join(dshHome, 'dafeiyu', 'recaps', `${todayDate}.md`)
    const recapFileExists = fs.existsSync(recapFilePath)
    const recapFileMarkdown = recapFileExists ? fs.readFileSync(recapFilePath, 'utf8') : ''
    const recapMetaRecord = rawM2?.tables?.recaps?.[todayDate] ?? null

    const tokensAfterFire = Number(
      m3AfterFire.proactivityState?.proactiveTokensByDate?.[todayDate] ?? 0,
    )
    const notifsAfterFire = Number(
      m3AfterFire.proactivityState?.proactiveNotificationsByDate?.[todayDate] ?? 0,
    )
    const combinedOutput = `${deliveredTurn.text}\n${recapFileMarkdown}`
    const mentionsCompleted = /支付网关|重连|48/.test(combinedOutput)
    const mentionsUnfinished = /库存扣减|幂等|锁粒度|重复扣减/.test(combinedOutput)
    const leakedUnconsented =
      combinedOutput.includes(UNCONSENTED_SENTINEL) || /蓝鲸机密9912|机密测试记录/.test(combinedOutput)

    report.scheduledDelivery = {
      awayNav,
      triggeredAtLocal: formatLocalTime(triggeredAtMs, timezone),
      badgeWhileAway,
      proactiveTokensDelta: tokensAfterFire - initialProactiveTokens,
      notificationsToday: notifsAfterFire,
      bubbleQuality,
      mentionsCompleted,
      mentionsUnfinished,
      leakedUnconsented,
      recapFilePath,
      recapFileExists,
      recapFileExcerpt: recapFileMarkdown.slice(0, 800),
      recapMetaRecord,
      chatExcerpt: deliveredTurn.text.slice(0, 800),
    }
    console.log('[DAILY RECAP DELIVERED]', JSON.stringify(report.scheduledDelivery, null, 2))

    // 3. Same-day deduplication: wait 75 seconds (>= 2 real 30s scheduler ticks) and verify 0 duplicates
    console.log('[DAILY RECAP DEDUP] Waiting 75s across >= 2 real scheduler ticks to verify 0 duplicate recaps...')
    await sleep(75_000)
    const m3AfterDedup = readIsolatedM3Storage(dshHome)
    const tokensAfterDedup = Number(
      m3AfterDedup.proactivityState?.proactiveTokensByDate?.[todayDate] ?? 0,
    )
    const notifsAfterDedup = Number(
      m3AfterDedup.proactivityState?.proactiveNotificationsByDate?.[todayDate] ?? 0,
    )
    const eventsAfterDedup = readZstdSessionEvents(dshHome, activeSessionId).length

    report.sameDayDedup = {
      waitedSeconds: 75,
      duplicateNotifications: notifsAfterDedup - notifsAfterFire,
      extraTokens: tokensAfterDedup - tokensAfterFire,
      extraSessionEvents: eventsAfterDedup - deliveredTurn.totalEvents,
    }
    console.log('[DAILY RECAP DEDUP RESULT]', JSON.stringify(report.sameDayDedup, null, 2))

    // 4. Cold Restart Recovery (Boot 2 on same isolated dshHome)
    const boot1Errors = [...boot1.cdp.errors]
    boot1.cdp.close()
    killPidTree(boot1.proc.pid)
    boot1 = null
    await sleep(2500)

    console.log('[DAILY RECAP COLD RESTART] Launching Boot 2 on same isolated dshHome...')
    boot2 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort + 1,
      shotsDir,
      envOverrides: auth.envOverrides,
      interactiveLogin: true,
      waitForReadyMs: 120_000,
      detach: args.keepOpen,
    })
    const cdp2 = boot2.cdp
    await waitForCompanionReady(cdp2, 30_000)
    await waitForCondition(
      cdp2,
      `Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).some(el => (el.textContent || el.getAttribute('aria-label') || '').trim().includes('大肥鱼'))`,
      60_000,
      'boot2 sidebar 大肥鱼 button',
    )
    await clickSidebarDafeiyu(cdp2)
    await waitForCondition(
      cdp2,
      `Boolean(document.querySelector('[data-dfy-companion-main] [data-composer-seat] [contenteditable="true"]'))`,
      30_000,
      'boot2 companion ready',
    )
    await waitForInteractiveModelReady(cdp2, 60_000)
    await scrollCompanionToBottom(cdp2)
    await ensureRightPanelOpen(cdp2)
    await openPanelTab(cdp2, 'activity')

    // Wait 45s after cold restart (>= 1 real 30s scheduler tick) to confirm ZERO duplicate re-fire
    await sleep(45_000)
    report.screenshots.recap_04_cold_restart_recovered = await safeShot(
      cdp2,
      'recap_04_cold_restart_recovered.png',
    )

    const boot2State = (await apiGet(cdp2, '/__dafeiyu/companion/state')).body
    const boot2Activity = (await apiGet(cdp2, '/__dafeiyu/companion/activity-view')).body
    const m3Boot2 = readIsolatedM3Storage(dshHome)
    const cmtBoot2 = m3Boot2.commitments.find((c) => c.id === createdRecapCmt.id)
    const followUpBoot2 = (boot2Activity?.followUps ?? []).find((f) => f.id === createdRecapCmt.id)
    const nextCheckDate = followUpBoot2?.nextCheckAt
      ? formatDateKeyInTimezone(Date.parse(followUpBoot2.nextCheckAt), timezone)
      : null
    const boot2Notifs = Number(
      m3Boot2.proactivityState?.proactiveNotificationsByDate?.[todayDate] ?? 0,
    )
    const boot2Tokens = Number(
      m3Boot2.proactivityState?.proactiveTokensByDate?.[todayDate] ?? 0,
    )
    const boot2RecapStillOnDisk = fs.existsSync(recapFilePath) && fs.readFileSync(recapFilePath, 'utf8').length > 0

    report.coldRestart = {
      resumedSameSegment: boot2State?.activeSegmentId === activeSessionId,
      resumedFromDisk: boot2State?.resumedFromDisk === true,
      recoveryError: boot2State?.recoveryError ?? null,
      commitmentPersisted:
        cmtBoot2?.kind === 'daily_recap' &&
        cmtBoot2?.state === 'active' &&
        cmtBoot2?.triggerSpec?.dailyTime === targetDailyTime &&
        cmtBoot2?.triggerSpec?.lastTriggeredDate === todayDate,
      followUpDailyTime: followUpBoot2?.dailyTime ?? null,
      followUpNextCheckAt: followUpBoot2?.nextCheckAt ?? null,
      nextCheckAdvancedPastToday: Boolean(nextCheckDate && nextCheckDate > todayDate),
      duplicateNotificationsAfterRestart: boot2Notifs - notifsAfterDedup,
      extraTokensAfterRestart: boot2Tokens - tokensAfterDedup,
      recapStillOnDisk: boot2RecapStillOnDisk,
    }
    console.log('[DAILY RECAP COLD RESTART RESULT]', JSON.stringify(report.coldRestart, null, 2))

    report.consoleErrors = [...boot1Errors, ...boot2.cdp.errors]
    report.checks = {
      createdViaNaturalLanguage:
        createdRecapCmt.kind === 'daily_recap' &&
        createdRecapCmt.triggerSpec?.dailyTime === targetDailyTime &&
        report.creation.globalBgStillOff === true &&
        report.creation.activityShowsDailyTime === true,
      firedOnRealScheduleWithRealTokens:
        triggeredAtMs > 0 &&
        report.scheduledDelivery.proactiveTokensDelta > 0 &&
        notifsAfterFire === initialNotifCount + 1,
      singleCleanProactiveBubbleZeroAskUserRetry:
        bubbleQuality.askUserQuestionCalls === 0 && bubbleQuality.assistantMessageCount === 1,
      consentedIncludedAndUnconsentedExcluded:
        mentionsCompleted && mentionsUnfinished && !leakedUnconsented,
      recapPersistedOnDiskAndMeta:
        recapFileExists &&
        recapFileMarkdown.length > 0 &&
        !recapFileMarkdown.includes(UNCONSENTED_SENTINEL) &&
        Boolean(recapMetaRecord),
      sameDayDedupVerified:
        report.sameDayDedup.duplicateNotifications === 0 &&
        report.sameDayDedup.extraTokens === 0 &&
        report.sameDayDedup.extraSessionEvents === 0,
      coldRestartRecoveredWithoutRefire:
        report.coldRestart.resumedSameSegment === true &&
        report.coldRestart.resumedFromDisk === true &&
        report.coldRestart.recoveryError === null &&
        report.coldRestart.commitmentPersisted === true &&
        report.coldRestart.nextCheckAdvancedPastToday === true &&
        report.coldRestart.duplicateNotificationsAfterRestart === 0 &&
        report.coldRestart.extraTokensAfterRestart === 0 &&
        report.coldRestart.recapStillOnDisk === true,
      zeroConsoleErrors: report.consoleErrors.length === 0,
    }
    report.finishedAt = new Date().toISOString()
    report.overallPass = Object.values(report.checks).every((v) => v === true)

    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(
      `[DAILY RECAP ACCEPTANCE FINISHED] overallPass=${report.overallPass} checks=${JSON.stringify(report.checks)} report=${reportPath}`,
    )
    if (!report.overallPass) {
      process.exitCode = 1
    }
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err)
    report.finishedAt = new Date().toISOString()
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.error('[DAILY RECAP ACCEPTANCE FAILED]', err)
    process.exitCode = 1
  } finally {
    if (boot1) {
      boot1.cdp.close()
      killPidTree(boot1.proc.pid)
    }
    if (boot2) {
      boot2.cdp.close()
      if (!args.keepOpen) {
        killPidTree(boot2.proc.pid)
      }
    }
  }
}

main().catch((err) => {
  console.error('[DAILY RECAP FATAL]', err)
  process.exit(1)
})
