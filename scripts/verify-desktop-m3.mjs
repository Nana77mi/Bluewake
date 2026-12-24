import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Parse CLI flags for the isolated M3 Desktop verification harness. */
export function parseCliArgs(argv) {
  const args = {
    mode: 'mock',
    desktopExe: process.env.DSH_DESKTOP_EXE || '',
    workDir: process.env.DSH_M3_VERIFY_DIR || path.join(os.tmpdir(), 'dsh-dafeiyu-m3-verify'),
    pluginDir: process.cwd(),
    cdpPort: 9335,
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
    } else if (token === '--cdp-port') {
      const rawPort = Number(readValue())
      if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
        throw new Error(`Invalid --cdp-port value: ${rawPort}`)
      }
      args.cdpPort = rawPort
    } else if (token.startsWith('--cdp-port=')) {
      const rawPort = Number(token.slice('--cdp-port='.length))
      if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
        throw new Error(`Invalid --cdp-port value: ${rawPort}`)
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

/** Refuse to proceed if the resolved DSH_HOME points at or inside the user's real ~/.dsh directory. */
export function assertIsolatedDshHome(candidateDir) {
  const realDshHome = path.resolve(path.join(os.homedir(), '.dsh'))
  const resolved = path.resolve(candidateDir)
  const rel = path.relative(realDshHome, resolved)
  const isSame = rel === ''
  const isInside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  if (isSame || isInside) {
    throw new Error(
      `Refusing to run against real DSH home (${realDshHome}); pass an isolated --work-dir or DSH_M3_VERIFY_DIR.`,
    )
  }
  return resolved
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

function killPidTree(pid) {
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

function prepareIsolatedProfile({ dshHome, userDataDir, shotsDir, pluginDir, mockLogPath }) {
  fs.rmSync(dshHome, { recursive: true, force: true })
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.mkdirSync(shotsDir, { recursive: true })
  fs.mkdirSync(userDataDir, { recursive: true })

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

  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    `${JSON.stringify(
      {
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
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '[]\n', 'utf8')
  fs.writeFileSync(
    path.join(profileDir, 'pnpm-workspace.yaml'),
    'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
    'utf8',
  )
  if (mockLogPath) {
    fs.mkdirSync(path.dirname(mockLogPath), { recursive: true })
    fs.writeFileSync(mockLogPath, '', 'utf8')
  }
}

function writeSSE(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function flattenSystem(system) {
  if (!system) return ''
  if (typeof system === 'string') return system
  if (Array.isArray(system)) return system.map((b) => (typeof b === 'string' ? b : b.text || '')).join('\n')
  return JSON.stringify(system)
}

function extractLastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m.role !== 'user') continue
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
    for (const b of blocks) {
      if (b.type === 'text' && b.text) return b.text
    }
    break
  }
  return ''
}

function startMockLlmServer(logFile) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)

      if (req.method === 'GET' && /\/models\/?$/.test(url.pathname)) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', object: 'model' }],
          }),
        )
        return
      }

      if (req.method === 'POST' && /\/messages\/?$/.test(url.pathname)) {
        const chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const sysText = flattenSystem(body.system)
            const lastUserText = extractLastUserText(body.messages || [])
            const toolNames = (body.tools || []).map((t) => t.name)

            if (logFile) {
              fs.appendFileSync(
                logFile,
                `${JSON.stringify({
                  ts: new Date().toISOString(),
                  model: body.model,
                  systemPreview: sysText.slice(0, 400),
                  toolNames,
                  lastUserText: lastUserText.slice(0, 300),
                })}\n`,
              )
            }

            res.writeHead(200, {
              'content-type': 'text/event-stream; charset=utf-8',
              'cache-control': 'no-cache',
              connection: 'keep-alive',
            })
            const msgId = `msg_m3_mock_${Date.now()}`
            writeSSE(res, 'message_start', {
              type: 'message_start',
              message: {
                id: msgId,
                type: 'message',
                role: 'assistant',
                content: [],
                model: body.model || 'deepseek-flash',
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 96, output_tokens: 1 },
              },
            })

            const replyText = /重启/.test(lastUserText)
              ? '冷重启后已恢复同一段独立伴侣对话。'
              : '收到，这里是本地确定性模拟回复。'
            writeSSE(res, 'content_block_start', {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'text', text: '' },
            })
            writeSSE(res, 'content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: replyText },
            })
            writeSSE(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
            writeSSE(res, 'message_delta', {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 24 },
            })
            writeSSE(res, 'message_stop', { type: 'message_stop' })
            res.end()
          } catch (err) {
            res.writeHead(500, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { type: 'api_error', message: String(err) } }))
          }
        })
        return
      }

      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'not_found', message: `${req.method} ${url.pathname}` } }))
    })

    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

class CDPClient {
  constructor(wsUrl, shotsDir) {
    this.id = 0
    this.pending = new Map()
    this.errors = []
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
        this.errors.push(JSON.stringify(msg.params?.exceptionDetails?.text || msg.params))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const txt = (msg.params?.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.errors.push(`CONSOLE_ERROR: ${txt}`)
      }
    })
  }

  async send(method, params = {}) {
    await this.ready
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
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
    fs.writeFileSync(path.join(this.shotsDir, filename), Buffer.from(data, 'base64'))
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // Ignore close errors.
    }
  }
}

async function launchIsolatedDesktop({ desktopExe, dshHome, userDataDir, cdpPort, shotsDir, envOverrides }) {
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
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

  let stderrBuf = ''
  proc.stderr.on('data', (d) => {
    stderrBuf = (stderrBuf + d.toString()).slice(-16000)
  })

  let target = null
  for (let i = 0; i < 120; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      const list = await res.json()
      const candidate =
        list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /127\.0\.0\.1|dsh-app:|app\//.test(t.url)) ||
        list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url.startsWith('devtools://'))
      if (candidate) {
        const tmp = new CDPClient(candidate.webSocketDebuggerUrl, shotsDir)
        try {
          await tmp.send('Runtime.enable')
          const stateStatus = await tmp.eval(
            `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.status).catch(() => 0)`,
          )
          tmp.close()
          if (stateStatus === 200) {
            target = candidate
            break
          }
        } catch {
          tmp.close()
        }
      }
    } catch {
      // Retry until CDP endpoint comes up.
    }
    await sleep(500)
  }

  if (!target) {
    killPidTree(proc.pid)
    throw new Error(`Timed out waiting for isolated Desktop CDP page.\nStderr:\n${stderrBuf.slice(-2000)}`)
  }

  const cdp = new CDPClient(target.webSocketDebuggerUrl, shotsDir)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  return { proc, cdp, getStderr: () => stderrBuf }
}

async function run() {
  const args = parseCliArgs(process.argv.slice(2))
  const desktopExe = detectDesktopExecutable(args.desktopExe)
  const workDir = path.resolve(args.workDir)
  const dshHome = assertIsolatedDshHome(path.join(workDir, 'dsh-home'))
  const userDataDir = path.join(workDir, 'electron-userdata')
  const shotsDir = path.join(workDir, 'screenshots')
  const mockLogPath = args.mode === 'mock' ? path.join(workDir, 'mock-llm-requests.jsonl') : ''
  const reportPath = path.join(workDir, 'm3-verify-results.json')

  const envOverrides = {}
  let mockServer = null

  if (args.mode === 'real') {
    if (!process.env.DEEPSEEK_API_KEY) {
      throw new Error('Mode "real" requires DEEPSEEK_API_KEY in the environment.')
    }
    envOverrides.DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY
    if (process.env.DEEPSEEK_BASE_URL) {
      envOverrides.DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL
    }
  } else {
    mockServer = await startMockLlmServer(mockLogPath)
    envOverrides.DEEPSEEK_API_KEY = 'sk-dafeiyu-m3-mock'
    envOverrides.DEEPSEEK_BASE_URL = `http://127.0.0.1:${mockServer.port}`
  }

  prepareIsolatedProfile({
    dshHome,
    userDataDir,
    shotsDir,
    pluginDir: path.resolve(args.pluginDir),
    mockLogPath,
  })

  const results = {
    timestamp: new Date().toISOString(),
    mode: args.mode,
    desktopExe,
    isolation: { dshHome, userDataDir },
    checks: {},
  }

  let boot1 = null
  let boot2 = null

  try {
    boot1 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort,
      shotsDir,
      envOverrides,
    })

    const state1 = await boot1.cdp.eval(
      `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.json())`,
    )
    const rotated = await boot1.cdp.eval(
      `fetch('/__dafeiyu/companion/rotate', { method: 'POST', credentials: 'same-origin', headers: { 'x-dafeiyu-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'manual' }) }).then(r => r.json())`,
    )
    const history1 = await boot1.cdp.eval(
      `fetch('/__dafeiyu/companion/history?limit=20', { credentials: 'same-origin' }).then(r => r.json())`,
    )
    await boot1.cdp.shot('m3_boot1_state.png')

    results.checks.boot1 = {
      initialSegmentId: state1.activeSegmentId,
      rotatedSegmentId: rotated.segment?.id ?? null,
      historyOk: Array.isArray(history1.messages),
      consoleErrors: boot1.cdp.errors,
    }

    boot1.cdp.close()
    killPidTree(boot1.proc.pid)
    boot1 = null
    await sleep(2500)

    boot2 = await launchIsolatedDesktop({
      desktopExe,
      dshHome,
      userDataDir,
      cdpPort: args.cdpPort + 1,
      shotsDir,
      envOverrides,
    })

    const state2 = await boot2.cdp.eval(
      `fetch('/__dafeiyu/companion/state', { credentials: 'same-origin' }).then(r => r.json())`,
    )
    await boot2.cdp.shot('m3_boot2_cold_restart.png')

    results.checks.coldRestart = {
      expectedSegmentId: rotated.segment?.id ?? null,
      activeSegmentId: state2.activeSegmentId,
      resumedFromDisk: state2.resumedFromDisk,
      sameSegmentId: state2.activeSegmentId === rotated.segment?.id,
      recoveryError: state2.recoveryError ?? null,
      consoleErrors: boot2.cdp.errors,
    }

    fs.writeFileSync(reportPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8')
    console.log(`M3 Desktop verification finished (${args.mode}): ${reportPath}`)
    if (!results.checks.coldRestart.sameSegmentId || !results.checks.coldRestart.resumedFromDisk) {
      process.exitCode = 1
    }
  } finally {
    if (boot1) {
      boot1.cdp.close()
      killPidTree(boot1.proc.pid)
    }
    if (boot2) {
      boot2.cdp.close()
      killPidTree(boot2.proc.pid)
    }
    if (mockServer) {
      await mockServer.close()
    }
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  run().catch((err) => {
    console.error('[verify-desktop-m3] FAILED:', err)
    process.exitCode = 1
  })
}
