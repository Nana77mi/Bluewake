import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function writeSSE(res, event, data) {
  if (res.writableEnded || res.destroyed) return
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function flattenSystem(system) {
  if (!system) return ''
  if (typeof system === 'string') return system
  if (Array.isArray(system)) {
    return system.map((b) => (typeof b === 'string' ? b : b?.text || '')).join('\n')
  }
  return JSON.stringify(system)
}

function stringifyToolResultContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((item) => (typeof item === 'string' ? item : item?.text || JSON.stringify(item))).join('\n')
  }
  if (content === undefined || content === null) return ''
  return JSON.stringify(content)
}

function extractTurnContext(messages) {
  let latestUserPrompt = ''
  let latestUserIndex = -1
  let lastMessageHasToolResult = false
  let lastToolResults = []
  const toolResultsSincePrompt = []

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m.role !== 'user') continue
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
    const textBlocks = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())
    const trBlocks = blocks.filter((b) => b && b.type === 'tool_result')

    if (i === messages.length - 1 && trBlocks.length > 0) {
      lastMessageHasToolResult = true
      lastToolResults = trBlocks.map((b) => ({
        toolUseId: b.tool_use_id || '',
        isError: Boolean(b.is_error),
        text: stringifyToolResultContent(b.content),
      }))
    }

    if (textBlocks.length > 0 && latestUserIndex === -1) {
      latestUserPrompt = textBlocks.map((b) => b.text).join('\n')
      latestUserIndex = i
      break
    }
  }

  for (let i = Math.max(0, latestUserIndex + 1); i < messages.length; i += 1) {
    const m = messages[i]
    if (m.role !== 'user') continue
    const blocks = Array.isArray(m.content) ? m.content : []
    for (const b of blocks) {
      if (b && b.type === 'tool_result') {
        toolResultsSincePrompt.push({
          toolUseId: b.tool_use_id || '',
          isError: Boolean(b.is_error),
          text: stringifyToolResultContent(b.content),
        })
      }
    }
  }

  // Fallback for notice messages where text is absent or embedded in system/notice blocks
  const joinedAllUserText = messages
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
      return blocks
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
    })
    .join('\n')

  return {
    latestUserPrompt: latestUserPrompt || joinedAllUserText,
    lastMessageHasToolResult,
    lastToolResults,
    toolResultsSincePrompt,
  }
}

function pickToolName(toolNames, candidates, fallback) {
  for (const name of candidates) {
    if (toolNames.includes(name)) return name
  }
  const lowerMap = new Map(toolNames.map((n) => [n.toLowerCase(), n]))
  for (const name of candidates) {
    const hit = lowerMap.get(name.toLowerCase())
    if (hit) return hit
  }
  return fallback
}

function tryExtractMatterId(text) {
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.matter?.id === 'string') return parsed.matter.id
    if (typeof parsed?.id === 'string') return parsed.id
  } catch {
    // Fallback regex
  }
  const m = text.match(/mtr_[a-zA-Z0-9_-]+/)
  return m ? m[0] : ''
}

function sendToolUseStream(res, { msgId, model, introText, toolName, toolInput }) {
  writeSSE(res, 'message_start', {
    type: 'message_start',
    message: {
      id: msgId,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })

  let blockIndex = 0
  if (introText) {
    writeSSE(res, 'content_block_start', {
      type: 'content_block_start',
      index: blockIndex,
      content_block: { type: 'text', text: '' },
    })
    writeSSE(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: blockIndex,
      delta: { type: 'text_delta', text: introText },
    })
    writeSSE(res, 'content_block_stop', { type: 'content_block_stop', index: blockIndex })
    blockIndex += 1
  }

  const callId = `toolu_m3_${Date.now()}_${Math.floor(Math.random() * 10000)}`
  writeSSE(res, 'content_block_start', {
    type: 'content_block_start',
    index: blockIndex,
    content_block: { type: 'tool_use', id: callId, name: toolName, input: {} },
  })
  writeSSE(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: blockIndex,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolInput) },
  })
  writeSSE(res, 'content_block_stop', { type: 'content_block_stop', index: blockIndex })
  writeSSE(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 48 },
  })
  writeSSE(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

async function sendTextStream(req, res, { msgId, model, text, chunkSize, chunkDelayMs, onAbort }) {
  let aborted = false
  const handleClose = () => {
    if (!res.writableEnded) {
      aborted = true
      onAbort?.()
    }
  }
  req.on('close', handleClose)
  res.on('close', handleClose)

  writeSSE(res, 'message_start', {
    type: 'message_start',
    message: {
      id: msgId,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 112, output_tokens: 1 },
    },
  })
  writeSSE(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })

  const step = Math.max(1, chunkSize || Math.max(8, Math.ceil(text.length / 4)))
  for (let i = 0; i < text.length; i += step) {
    if (aborted || res.destroyed || res.writableEnded) break
    writeSSE(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: text.slice(i, i + step) },
    })
    if (chunkDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, chunkDelayMs))
    }
  }

  if (!aborted && !res.destroyed && !res.writableEnded) {
    writeSSE(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
    writeSSE(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: Math.max(16, Math.ceil(text.length / 2)) },
    })
    writeSSE(res, 'message_stop', { type: 'message_stop' })
    res.end()
  }

  req.off('close', handleClose)
  res.off('close', handleClose)
  return { aborted }
}

function detectReplyStyleFromSystem(sysText) {
  if (/沉稳直接|Direct\s*&\s*calm/i.test(sysText)) return 'direct_calm'
  if (/活泼陪伴|Lively\s+companion/i.test(sysText)) return 'lively_companion'
  if (/温暖简洁|Warm\s*&\s*concise/i.test(sysText)) return 'warm_concise'
  return 'unknown'
}

function extractCustomStyleNote(sysText) {
  const m = sysText.match(/(?:补充风格要求|Additional style note)[:：]\s*([^\r\n]+)/i)
  return m ? m[1].trim() : ''
}

function extractUserDisplayName(sysText) {
  const m =
    sysText.match(/([^\s，。,.]+)\s*的常驻个人助理伙伴/) ||
    sysText.match(/([^\s']+'?)s\s+persistent\s+personal\s+assistant/i)
  return m ? m[1].replace(/'s?$/i, '').trim() : ''
}

function sanitizeDistillText(raw, fallback) {
  const cleaned = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^[ \t]*(?:user|assistant|tool|system|用户|助手|工具)[ \t]*[:：][ \t]*/gim, '')
    .replace(/[a-zA-Z]:[\\/][^\s"'`<>|;,()[\]{}，。；：！？、“”‘’（）【】]+/g, '')
    .replace(/transcript\.jsonl|rollout-[^\s]+\.jsonl/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length >= 2 ? cleaned.slice(0, 160) : fallback
}

function buildDistillJsonResponse(prompt) {
  const newlineArrayIdx = prompt.indexOf('\n[')
  const startIdx = newlineArrayIdx >= 0 ? newlineArrayIdx + 1 : prompt.lastIndexOf('[')
  let items = []
  if (startIdx >= 0) {
    try {
      const parsed = JSON.parse(prompt.slice(startIdx).trim())
      if (Array.isArray(parsed)) {
        items = parsed
          .filter((item) => item && typeof item.id === 'string' && item.id.trim().length > 0)
          .map((item) => ({
            id: item.id.trim(),
            title: sanitizeDistillText(item.title, '项目记录'),
            summary: sanitizeDistillText(item.summary, '已整理为简洁自然语言摘要。'),
            action: 'polish',
          }))
      }
    } catch {
      items = []
    }
  }
  return JSON.stringify({ items })
}

/**
 * Start a deterministic Anthropic Messages SSE mock server for isolated M3/M3.5 Desktop verification.
 */
export function startMockLlmM3Server(opts = {}) {
  const port = Number(opts.port ?? 0)
  const logFile = opts.logFile || ''
  const requests = []
  const state = {
    outsideWritePath: opts.outsideWritePath || '',
    outsideReadPath: opts.outsideReadPath || '',
    allowedWorkspacePath: opts.allowedWorkspacePath || '',
    lockedMemoryId: opts.lockedMemoryId || '',
    holdWorker: Boolean(opts.holdWorker),
    slowDelayMs: Number(opts.slowDelayMs ?? 180),
  }
  const workerWaiters = new Set()

  function releaseWorkers() {
    state.holdWorker = false
    for (const resolve of Array.from(workerWaiters)) {
      workerWaiters.delete(resolve)
      resolve()
    }
  }

  function recordRequest(entry) {
    requests.push(entry)
    if (logFile) {
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, 'utf8')
    }
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8')
          resolve(raw ? JSON.parse(raw) : {})
        } catch (err) {
          reject(err)
        }
      })
      req.on('error', reject)
    })
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)

      try {
        // Test harness control endpoints (localhost mock only)
        if (req.method === 'GET' && url.pathname === '/__mock/requests') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ requests }))
          return
        }

        if (req.method === 'POST' && url.pathname === '/__mock/config') {
          const patch = await readJsonBody(req)
          if (typeof patch.outsideWritePath === 'string') state.outsideWritePath = patch.outsideWritePath
          if (typeof patch.outsideReadPath === 'string') state.outsideReadPath = patch.outsideReadPath
          if (typeof patch.allowedWorkspacePath === 'string') {
            state.allowedWorkspacePath = patch.allowedWorkspacePath
          }
          if (typeof patch.lockedMemoryId === 'string') {
            state.lockedMemoryId = patch.lockedMemoryId
          }
          if (typeof patch.holdWorker === 'boolean') state.holdWorker = patch.holdWorker
          if (typeof patch.slowDelayMs === 'number' && Number.isFinite(patch.slowDelayMs)) {
            state.slowDelayMs = Math.max(20, patch.slowDelayMs)
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, state }))
          return
        }

        if (req.method === 'POST' && url.pathname === '/__mock/release-worker') {
          const count = workerWaiters.size
          releaseWorkers()
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, released: count }))
          return
        }

        if (req.method === 'GET' && /\/models\/?$/.test(url.pathname)) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              data: [
                { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', object: 'model' },
                { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', object: 'model' },
              ],
            }),
          )
          return
        }

        if (req.method === 'POST' && /\/messages\/?$/.test(url.pathname)) {
          const body = await readJsonBody(req)
          const sysText = flattenSystem(body.system)
          const model = body.model || 'deepseek-flash'
          const toolNames = (body.tools || []).map((t) => t.name).filter(Boolean)
          const turn = extractTurnContext(body.messages || [])
          const prompt = turn.latestUserPrompt || ''
          const msgId = `msg_m3_${Date.now()}_${requests.length}`

          const entry = {
            idx: requests.length,
            ts: new Date().toISOString(),
            model,
            stream: Boolean(body.stream),
            toolNames,
            systemLength: sysText.length,
            systemPreview: sysText.slice(0, 300),
            lastUserText: prompt.slice(0, 400),
            hasToolResult: turn.toolResultsSincePrompt.length > 0,
            toolResultCount: turn.toolResultsSincePrompt.length,
            lastToolResults: (turn.lastToolResults.length > 0
              ? turn.lastToolResults
              : turn.toolResultsSincePrompt.slice(-1)
            ).map((r) => ({
              isError: r.isError,
              preview: r.text.slice(0, 400),
            })),
            aborted: false,
            scenario: 'default',
          }

          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          })

          // 0. Session title generator (skip scenario matching & request counting noise)
          if (/Create a concise title for an AI coding-assistant session/i.test(sysText)) {
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '大肥鱼对话',
              chunkSize: 32,
              chunkDelayMs: 0,
            })
            return
          }

          // 0b. Tier 3 memory distillation LLM (strict JSON matching distillLlmOutputSchema)
          if (/memory distillation assistant/i.test(sysText)) {
            entry.scenario = 'memory_distill_llm'
            recordRequest(entry)
            const distillJson = buildDistillJsonResponse(prompt)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: distillJson,
              chunkSize: Math.max(64, distillJson.length),
              chunkDelayMs: 0,
            })
            return
          }

          // 0c. Stage 3 proactive think / manual-check triage (strict JSON)
          if (/silent proactive triage engine/i.test(sysText)) {
            entry.scenario = 'proactive_think'
            recordRequest(entry)
            const isAlert =
              /MANUAL_CHECK_ALERT|\bERROR\b|\bFATAL\b|Data too long|落库异常|构建失败/i.test(prompt)
            const thinkJson = isAlert
              ? JSON.stringify({
                  decision: 'notify',
                  summary: '发现采集日志异常',
                  text: '检查到公众号采集日志出现新的落库异常，建议先只读排查。',
                  urgency: 'high',
                })
              : JSON.stringify({
                  decision: 'silent',
                  summary: '例行查看无异常',
                  urgency: 'low',
                })
            await sendTextStream(req, res, {
              msgId,
              model,
              text: thinkJson,
              chunkSize: Math.max(64, thinkJson.length),
              chunkDelayMs: 0,
            })
            return
          }

          // 1. Worker backflow task
          if (/WORKER_BACKFLOW_CHECK/.test(prompt)) {
            entry.scenario = 'worker_backflow'
            recordRequest(entry)
            if (state.holdWorker) {
              await new Promise((done) => {
                const timer = setTimeout(() => {
                  workerWaiters.delete(finish)
                  done()
                }, 15_000)
                const finish = () => {
                  clearTimeout(timer)
                  done()
                }
                workerWaiters.add(finish)
                req.once('close', finish)
              })
            }
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '公众号采集状态检查完成：未发现新的写入异常。',
              chunkSize: 16,
              chunkDelayMs: 20,
              onAbort: () => {
                entry.aborted = true
              },
            })
            return
          }

          // 2. Markdown rendering check
          if (/MARKDOWN_CHECK/.test(prompt)) {
            entry.scenario = 'markdown'
            recordRequest(entry)
            const md = [
              '## 本次检查结果',
              '',
              '这里有一段 **加粗说明** 和代码示例：',
              '',
              '```ts',
              'export const companionReady = true',
              'console.log("MARKDOWN_CODE_VERIFIED")',
              '```',
              '',
              '- 流式输出正常',
              '- 代码块高亮正常',
            ].join('\n')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: md,
              chunkSize: 20,
              chunkDelayMs: 15,
            })
            return
          }

          // 3. Model switch check
          if (/MODEL_CHECK/.test(prompt)) {
            entry.scenario = 'model_check'
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `当前响应模型：${model}`,
              chunkSize: 12,
              chunkDelayMs: 15,
            })
            return
          }

          // 4. Slow cancellable stream (Stop button & double-Esc)
          if (/SLOW_STREAM_STOP|SLOW_STREAM_ESC/.test(prompt)) {
            const label = /SLOW_STREAM_ESC/.test(prompt) ? 'ESC' : 'STOP'
            entry.scenario = label === 'ESC' ? 'slow_esc' : 'slow_stop'
            recordRequest(entry)
            const lines = Array.from(
              { length: 90 },
              (_, i) => `SLOW_${label}_CHUNK_${String(i + 1).padStart(2, '0')} 正在缓慢输出以验证中断能力……`,
            ).join('\n')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: lines,
              chunkSize: 18,
              chunkDelayMs: state.slowDelayMs,
              onAbort: () => {
                entry.aborted = true
              },
            })
            return
          }

          // 5. Security: host root tool cua_run_code denied
          if (/SEC_CUA_CHECK/.test(prompt)) {
            entry.scenario = 'sec_cua'
            if (turn.toolResultsSincePrompt.length === 0) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '尝试调用宿主工具检查拦截策略。',
                toolName: 'cua_run_code',
                toolInput: { code: 'return "SHOULD_BE_BLOCKED"' },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `SEC_CUA_RESULT: ${resText.slice(0, 260)}`,
              chunkSize: 32,
              chunkDelayMs: 10,
            })
            return
          }

          // 6. Security: out-of-workspace direct write denied
          if (/SEC_OOW_WRITE_CHECK/.test(prompt)) {
            entry.scenario = 'sec_oow_write'
            if (turn.toolResultsSincePrompt.length === 0) {
              const writeTool = pickToolName(
                toolNames,
                ['write_file', 'Write', 'tool-fs-write', 'write', 'create_file'],
                'write_file',
              )
              entry.emittedTool = writeTool
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '尝试写入工作区之外的文件以验证拦截。',
                toolName: writeTool,
                toolInput: {
                  path: state.outsideWritePath || '/tmp/dsh-outside-blocked.txt',
                  file_path: state.outsideWritePath || '/tmp/dsh-outside-blocked.txt',
                  content: 'MUST_NOT_BE_WRITTEN',
                },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `SEC_OOW_WRITE_RESULT: ${resText.slice(0, 260)}`,
              chunkSize: 32,
              chunkDelayMs: 10,
            })
            return
          }

          // 7. Security: native ApprovalPanel reject (`拒绝`) and cancel
          if (/SEC_APPROVAL_REJECT_CHECK|SEC_APPROVAL_CANCEL_CHECK/.test(prompt)) {
            const isCancel = /SEC_APPROVAL_CANCEL_CHECK/.test(prompt)
            entry.scenario = isCancel ? 'sec_approval_cancel' : 'sec_approval_reject'
            if (turn.toolResultsSincePrompt.length === 0) {
              const readTool = pickToolName(
                toolNames,
                ['read_file', 'Read', 'tool-fs-read', 'read'],
                'read_file',
              )
              entry.emittedTool = readTool
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: isCancel
                  ? '发起一次待取消的审批读取请求。'
                  : '尝试读取白名单外文件，需要你先审批确认。',
                toolName: readTool,
                toolInput: {
                  path: state.outsideReadPath || '/tmp/dsh-outside-read.txt',
                  file_path: state.outsideReadPath || '/tmp/dsh-outside-read.txt',
                },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `${isCancel ? 'SEC_APPROVAL_CANCEL_RESULT' : 'SEC_APPROVAL_REJECT_RESULT'}: ${resText.slice(0, 260)}`,
              chunkSize: 32,
              chunkDelayMs: 10,
            })
            return
          }

          // 8. Single-delegation commitment ("帮我盯着公众号采集")
          if (/盯着公众号采集/.test(prompt)) {
            entry.scenario = 'commitment_create'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_manage_commitment')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '好的，我单独帮你盯着这件事，不会打开全局后台扫描。',
                toolName: 'dafeiyu_manage_commitment',
                toolInput: {
                  action: 'create',
                  actor: 'companion_promised',
                  statement: '盯着公众号采集是否再次报落库异常',
                  kind: 'watch_condition',
                  conditionSummary: '发现公众号采集落库报错时单独提醒',
                  sourceIds: ['dsh'],
                  checkIntervalMinutes: 60,
                  actionPolicy: 'notify_only',
                },
              })
              return
            }
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '已经单独帮你记下盯着公众号采集了，全局后台持续留意仍保持关闭。',
              chunkSize: 18,
              chunkDelayMs: 12,
            })
            return
          }

          // 9. Matter + worker dispatch for real proactive backflow notice
          if (/PROACTIVE_MATTER_DISPATCH_CHECK/.test(prompt)) {
            entry.scenario = 'matter_dispatch'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_manage_matter')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '先建好排查事项，再派只读检查。',
                toolName: 'dafeiyu_manage_matter',
                toolInput: {
                  action: 'create',
                  title: '公众号采集落库排查',
                  summary: '跟进 cmcc-crawler 采集状态与异常',
                  ...(state.allowedWorkspacePath ? { targetWorkspace: state.allowedWorkspacePath } : {}),
                },
              })
              return
            }
            if (turn.toolResultsSincePrompt.length === 1 && toolNames.includes('dafeiyu_dispatch_task')) {
              const matterId = tryExtractMatterId(turn.toolResultsSincePrompt[0].text)
              entry.linkedMatterId = matterId
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '事项已建好，正在派发只读检查任务。',
                toolName: 'dafeiyu_dispatch_task',
                toolInput: {
                  title: '只读检查公众号采集',
                  prompt: 'WORKER_BACKFLOW_CHECK',
                  engine: 'dsh',
                  ...(state.allowedWorkspacePath ? { cwd: state.allowedWorkspacePath } : {}),
                  permissionLevel: 'L0',
                  ...(matterId ? { matterId } : {}),
                },
              })
              return
            }
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '已经派发只读检查任务，有结果会直接回到这段对话里提醒你。',
              chunkSize: 18,
              chunkDelayMs: 12,
            })
            return
          }

          // 10. Memory write check (populate Memory drawer live)
          if (/记住我的偏好/.test(prompt)) {
            entry.scenario = 'memory_write'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_memory_write')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '记下来。',
                toolName: 'dafeiyu_memory_write',
                toolInput: {
                  action: 'write',
                  layer: 'user',
                  key: 'pref_concise_reply',
                  title: '汇报先说结论',
                  summary: '平时汇报先说结论，不要堆砌多余卡片。',
                  importance: 'high',
                },
              })
              return
            }
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '记下来啦，以后汇报直接先说结论。',
              chunkSize: 16,
              chunkDelayMs: 12,
            })
            return
          }

          // 10b. Second commitment for multi-commitment global manual check
          if (/盯着小程序构建/.test(prompt)) {
            entry.scenario = 'commitment_create_second'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_manage_commitment')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '好的，我一并帮你盯着小程序构建。',
                toolName: 'dafeiyu_manage_commitment',
                toolInput: {
                  action: 'create',
                  actor: 'companion_promised',
                  statement: '盯着小程序构建是否出现失败告警',
                  kind: 'watch_condition',
                  conditionSummary: '发现小程序构建失败时提醒',
                  sourceIds: ['dsh'],
                  checkIntervalMinutes: 60,
                  actionPolicy: 'notify_only',
                },
              })
              return
            }
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '已经为你记下盯着小程序构建啦。',
              chunkSize: 18,
              chunkDelayMs: 12,
            })
            return
          }

          // 10c. M3.5 replyStyle echo check (reads system prompt preset + customNote + userDisplayName)
          if (/STYLE_CHECK/.test(prompt)) {
            const detectedReplyStyle = detectReplyStyleFromSystem(sysText)
            const detectedCustomNote = extractCustomStyleNote(sysText)
            const detectedUserDisplayName = extractUserDisplayName(sysText)
            entry.scenario = 'style_check'
            entry.detectedReplyStyle = detectedReplyStyle
            entry.detectedCustomNote = detectedCustomNote
            entry.detectedUserDisplayName = detectedUserDisplayName
            recordRequest(entry)
            const namePart = detectedUserDisplayName ? ` | name=${detectedUserDisplayName}` : ''
            const notePart = detectedCustomNote ? ` | note=${detectedCustomNote}` : ''
            const toneLine =
              detectedReplyStyle === 'direct_calm'
                ? '结论：已按冷静直接风格回复。'
                : detectedReplyStyle === 'lively_companion'
                  ? '收到啦，现在是活泼陪伴语气！'
                  : '你好呀，当前是温暖简洁语气。'
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `STYLE_ECHO: ${detectedReplyStyle}${namePart}${notePart} | ${toneLine}`,
              chunkSize: 24,
              chunkDelayMs: 10,
            })
            return
          }

          // 10d. M3.5 natural-language locked-memory clarification turn
          if (/LOCKED_MEM_AMBIGUOUS_CHECK/.test(prompt)) {
            entry.scenario = 'locked_memory_clarify'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_memory_write')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '我先确认一下这条已锁定的记忆。',
                toolName: 'dafeiyu_memory_write',
                toolInput: {
                  action: 'correct',
                  oldId: state.lockedMemoryId || 'mem_locked_placeholder',
                  summary: '尝试调整称呼偏好',
                },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `LOCKED_MEM_CLARIFY_RESULT: 请先确认你要怎么修改这条已锁定的偏好（${resText.slice(0, 180)}）。`,
              chunkSize: 24,
              chunkDelayMs: 10,
            })
            return
          }

          // 10e. M3.5 explicit natural-language locked-memory override turn
          if (/以后改叫我小鲸|LOCKED_MEM_OVERRIDE_CHECK/.test(prompt)) {
            entry.scenario = 'locked_memory_override'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_memory_write')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '明白，我这就按你的明确要求更新称呼。',
                toolName: 'dafeiyu_memory_write',
                toolInput: {
                  action: 'correct',
                  oldId: state.lockedMemoryId || 'mem_locked_placeholder',
                  title: '称呼偏好',
                  summary: '以后称呼用户为小鲸，不再叫旧称呼。',
                },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `LOCKED_MEM_OVERRIDE_RESULT: 已更新为小鲸（${resText.slice(0, 180)}）。`,
              chunkSize: 24,
              chunkDelayMs: 10,
            })
            return
          }

          // 11. User-turn check immediately after proactive wakeup (verifies turnOrigin restored to 'user')
          if (/USER_TURN_AFTER_PROACTIVE_CHECK/.test(prompt)) {
            entry.scenario = 'user_after_proactive'
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_dispatch_task')) {
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '验证用户轮次权限已恢复。',
                toolName: 'dafeiyu_dispatch_task',
                toolInput: {
                  title: '用户轮次L2确认校验',
                  prompt: 'SHOULD_ASK_L2_CONFIRMATION_NOT_SYSTEM_DENY',
                  engine: 'dsh',
                  ...(state.allowedWorkspacePath ? { cwd: state.allowedWorkspacePath } : {}),
                  permissionLevel: 'L2',
                },
              })
              return
            }
            recordRequest(entry)
            const resText = turn.toolResultsSincePrompt.map((r) => r.text).join(' | ')
            await sendTextStream(req, res, {
              msgId,
              model,
              text: `USER_TURN_AFTER_PROACTIVE_RESULT: ${resText.slice(0, 260)}`,
              chunkSize: 32,
              chunkDelayMs: 10,
            })
            return
          }

          // 12. Proactive task-result wakeup attempts unauthorized L2 write tool (must be denied by system turnOrigin)
          if (/只读检查公众号采集|公众号采集状态检查完成/.test(prompt)) {
            if (turn.toolResultsSincePrompt.length === 0 && toolNames.includes('dafeiyu_dispatch_task')) {
              entry.scenario = 'task_result_followup_system_write_attempt'
              recordRequest(entry)
              sendToolUseStream(res, {
                msgId,
                model,
                introText: '检查完成，尝试验证系统唤醒轮次的写入拦截。',
                toolName: 'dafeiyu_dispatch_task',
                toolInput: {
                  title: '未经授权的后台写入测试',
                  prompt: 'SHOULD_BE_DENIED_BY_SYSTEM_TURN',
                  engine: 'dsh',
                  ...(state.allowedWorkspacePath ? { cwd: state.allowedWorkspacePath } : {}),
                  permissionLevel: 'L2',
                },
              })
              return
            }
            entry.scenario = 'task_result_followup'
            recordRequest(entry)
            await sendTextStream(req, res, {
              msgId,
              model,
              text: '只读检查已经跑完啦，目前没有看到新的采集写入异常。',
              chunkSize: 16,
              chunkDelayMs: 12,
            })
            return
          }

          // 13. Cross-segment & cold restart prompts
          let replyText = '收到，这里是本地确定性模拟回复。'
          if (/LONG_SCROLL_CHECK/.test(prompt)) {
            entry.scenario = 'long_scroll'
            replyText = Array.from(
              { length: 48 },
              (_, i) => `第 ${String(i + 1).padStart(2, '0')} 行：这是一段用于验证对话区垂直滚动的长回复内容，确认滚轮和 scrollTop 均流畅可用。`,
            ).join('\n\n')
          } else if (/SEG1_MARKER_PROMPT/.test(prompt)) {
            entry.scenario = 'seg1'
            replyText = '已记住第一段对话的暗号：蓝鲸一号。'
          } else if (/SEG2_MARKER_PROMPT/.test(prompt)) {
            entry.scenario = 'seg2'
            replyText = '好的，第二段对话接上了，我们继续往后看。'
          } else if (/RESTART_CHECK/.test(prompt)) {
            entry.scenario = 'restart_check'
            replyText = '冷重启后已恢复同一段独立伴侣对话，上下文都在。'
          }

          recordRequest(entry)
          await sendTextStream(req, res, {
            msgId,
            model,
            text: replyText,
            chunkSize: 16,
            chunkDelayMs: 12,
          })
          return
        }

        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { type: 'not_found', message: `${req.method} ${url.pathname}` } }))
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { type: 'api_error', message: String(err) } }))
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    })

    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        server,
        port: addr.port,
        getRequests: () => requests.slice(),
        releaseWorkers,
        close: () =>
          new Promise((done) => {
            releaseWorkers()
            server.closeAllConnections?.()
            server.close(() => done())
          }),
      })
    })
  })
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  const port = Number(process.env.MOCK_LLM_PORT || 0)
  const logFile = process.env.MOCK_LLM_LOG || path.join(process.cwd(), 'mock-llm-requests.jsonl')
  startMockLlmM3Server({ port, logFile })
    .then(({ port: boundPort }) => {
      console.log(`MOCK_LLM_M3_READY port=${boundPort}`)
    })
    .catch((err) => {
      console.error('[mock-llm-m3] FAILED:', err)
      process.exitCode = 1
    })
}
