import { PassThrough } from 'node:stream'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { M2_DEFAULTS } from '../src/shared/constants.js'
import { normalizeFsPath } from '../src/shared/paths.js'
import {
  SubprocessRunner,
  type DshSubprocessService,
  type SubprocessHandle,
} from '../src/host/subprocess.js'
import {
  createAgySource,
  createBuiltinSources,
  createCodexSource,
  createDshSource,
  createFolderSource,
  createGithubSource,
  readJsonlIncremental,
} from '../src/host/sources/index.js'

const cleanups: Array<() => Promise<void>> = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe('SubprocessRunner', () => {
  it('uses injected DshSubprocessService, passes stdinText, and streams stdout lines with UTF-8', async () => {
    const calls: Array<{ argv: readonly string[]; cwd?: string; stdin: unknown }> = []

    const mockService: DshSubprocessService = {
      spawn(opts) {
        calls.push({ argv: opts.argv, cwd: opts.cwd, stdin: opts.stdio.stdin })
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        let resolveDone!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            resolveDone = resolve
          },
        )

        queueMicrotask(() => {
          const utf8Chunk = Buffer.from('first-line-你好', 'utf8')
          // Split right inside a 3-byte UTF-8 character
          stdout.write(utf8Chunk.subarray(0, utf8Chunk.length - 1))
          stdout.write(Buffer.concat([utf8Chunk.subarray(utf8Chunk.length - 1), Buffer.from('\r\nsecond-line')]))
          stdout.end()
          stderr.write('warn-msg\n')
          stderr.end()
          resolveDone({ exitCode: 0, signal: null })
        })

        const handle: SubprocessHandle = {
          stdout,
          stderr,
          done,
          terminate() {
            stdout.end()
            stderr.end()
            resolveDone({ exitCode: null, signal: 'SIGTERM' })
          },
        }
        return handle
      },
    }

    const runner = new SubprocessRunner({ getService: () => mockService })
    const lines: string[] = []
    const res = await runner.run({
      argv: ['echo', 'hello'],
      cwd: os.tmpdir(),
      stdinText: 'input payload',
      onStdoutLine: (line) => lines.push(line),
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.stdin).toEqual({ data: 'input payload' })
    expect(res.exitCode).toBe(0)
    expect(res.timedOut).toBe(false)
    expect(res.aborted).toBe(false)
    expect(res.stdout).toBe('first-line-你好\r\nsecond-line')
    expect(res.stderr).toBe('warn-msg\n')
    expect(lines).toEqual(['first-line-你好', 'second-line'])
  })

  it('rejects newline, carriage return, and NUL in argv for Windows .cmd/.bat shims', async () => {
    let spawnCalled = false
    const mockService: DshSubprocessService = {
      spawn() {
        spawnCalled = true
        throw new Error('should not be reached')
      },
    }

    const winRunnerWithService = new SubprocessRunner({
      getService: () => mockService,
      platform: 'win32',
    })
    const winRunnerFallback = new SubprocessRunner({ platform: 'win32' })

    for (const runner of [winRunnerWithService, winRunnerFallback]) {
      await expect(
        runner.run({ argv: ['C:\\tools\\codex.cmd', 'ok\nevil'], cwd: os.tmpdir() }),
      ).rejects.toThrow()
      await expect(
        runner.run({ argv: ['C:\\tools\\tool.BAT', 'ok\revil'], cwd: os.tmpdir() }),
      ).rejects.toThrow()
      await expect(
        runner.run({ argv: ['C:\\tools\\tool.cmd', 'ok\0evil'], cwd: os.tmpdir() }),
      ).rejects.toThrow()
    }

    expect(spawnCalled).toBe(false)
  })

  it('falls back to child_process.spawn, caps maxOutputBytes, and honors timeoutMs and AbortSignal', async () => {
    const runner = new SubprocessRunner()
    const cwd = os.tmpdir()

    // Normal fallback + stdin + maxOutputBytes cap
    const capped = await runner.run({
      argv: [
        process.execPath,
        '-e',
        'process.stdin.resume(); let s=""; process.stdin.on("data",d=>s+=d); process.stdin.on("end",()=>{ process.stdout.write(s + "X".repeat(200)); });',
      ],
      cwd,
      stdinText: 'hi:',
      maxOutputBytes: 32,
    })
    expect(capped.exitCode).toBe(0)
    expect(Buffer.byteLength(capped.stdout, 'utf8')).toBeLessThanOrEqual(32)
    expect(capped.stdout.startsWith('hi:')).toBe(true)

    // Timeout
    const timedOut = await runner.run({
      argv: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
      cwd,
      timeoutMs: 80,
    })
    expect(timedOut.timedOut).toBe(true)
    expect(timedOut.aborted).toBe(false)

    // Pre-aborted signal
    const preAc = new AbortController()
    preAc.abort()
    const preAborted = await runner.run({
      argv: [process.execPath, '-e', 'process.exit(0)'],
      cwd,
      signal: preAc.signal,
    })
    expect(preAborted.aborted).toBe(true)
    expect(preAborted.exitCode).toBeNull()

    // Mid-run abort
    const midAc = new AbortController()
    setTimeout(() => midAc.abort(), 80)
    const midAborted = await runner.run({
      argv: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
      cwd,
      signal: midAc.signal,
    })
    expect(midAborted.aborted).toBe(true)
    expect(midAborted.timedOut).toBe(false)
  })

  it('resolves executables via overridePath or PATH', async () => {
    const dir = await makeTempDir('dafeiyu-exe-')
    const fakeBin = path.join(dir, process.platform === 'win32' ? 'mytool.cmd' : 'mytool')
    await fs.writeFile(fakeBin, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {
      mode: 0o755,
    })

    const runner = new SubprocessRunner({
      env: {
        PATH: dir,
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
      },
    })

    const resolved = await runner.resolveExecutable(['mytool'])
    expect(resolved ? normalizeFsPath(resolved) : null).toBe(normalizeFsPath(fakeBin))
    const resolvedOverride = await runner.resolveExecutable(['mytool'], fakeBin)
    expect(resolvedOverride ? normalizeFsPath(resolvedOverride) : null).toBe(
      normalizeFsPath(fakeBin),
    )
    expect(await runner.resolveExecutable(['nonexistent-bin-xyz'])).toBeNull()
    expect(await runner.resolveExecutable(['mytool'], path.join(dir, 'missing'))).toBeNull()
  })

  if (process.platform === 'win32') {
    it('executes Windows .cmd shim safely via cmd.exe /d /s /c with spaces in args', async () => {
      const dir = await makeTempDir('dafeiyu-cmd-')
      const shim = path.join(dir, 'echo-arg.cmd')
      await fs.writeFile(shim, '@echo off\r\necho %~1\r\n', 'utf8')

      const runner = new SubprocessRunner()
      const res = await runner.run({
        argv: [shim, 'hello world'],
        cwd: dir,
      })
      expect(res.exitCode).toBe(0)
      expect(res.stdout.trim()).toBe('hello world')
    })
  }
})

describe('readJsonlIncremental', () => {
  it('stops before an incomplete trailing line, tracks exact UTF-8 byte offsets, and resets on truncation', async () => {
    const dir = await makeTempDir('dafeiyu-jsonl-')
    const filePath = path.join(dir, 'stream.jsonl')

    await fs.writeFile(filePath, '{"a":"你好"}\n{"b":1', 'utf8')
    const p1 = await readJsonlIncremental(filePath, 0)
    expect(p1.truncated).toBe(false)
    expect(p1.lines).toEqual(['{"a":"你好"}'])
    expect(p1.nextOffset).toBe(Buffer.byteLength('{"a":"你好"}\n', 'utf8'))

    // Poll again before newline arrives: nothing new, offset unchanged
    const p2 = await readJsonlIncremental(filePath, p1.nextOffset)
    expect(p2.lines).toEqual([])
    expect(p2.nextOffset).toBe(p1.nextOffset)

    // Complete the trailing line
    await fs.appendFile(filePath, '}\n', 'utf8')
    const p3 = await readJsonlIncremental(filePath, p2.nextOffset)
    expect(p3.truncated).toBe(false)
    expect(p3.lines).toEqual(['{"b":1}'])
    expect(p3.nextOffset).toBe(Buffer.byteLength('{"a":"你好"}\n{"b":1}\n', 'utf8'))

    // Truncate file smaller than offset -> reset to 0
    await fs.writeFile(filePath, '{"c":2}\n', 'utf8')
    const p4 = await readJsonlIncremental(filePath, p3.nextOffset)
    expect(p4.truncated).toBe(true)
    expect(p4.lines).toEqual(['{"c":2}'])
    expect(p4.nextOffset).toBe(Buffer.byteLength('{"c":2}\n', 'utf8'))
  })
})

describe('dsh source adapter', () => {
  it('skips excluded IDs, subagent/side origins, increments lastSeq, and falls back to persistence metadata', async () => {
    const excluded = new Set(['seg-sess-1', 'task-ext-1'])
    const sessions = [
      { id: 'seg-sess-1', origin: 'user', cwd: '/proj/a', updatedAt: '2026-12-16T10:00:00.000Z', title: 'Steward' },
      { id: 'task-ext-1', origin: 'user', cwd: '/proj/a', updatedAt: '2026-12-16T10:01:00.000Z', title: 'Worker' },
      { id: 'sub-1', origin: 'subagent', cwd: '/proj/a', updatedAt: '2026-12-16T10:02:00.000Z', title: 'Sub' },
      { id: 'side-1', origin: 'side', cwd: '/proj/a', updatedAt: '2026-12-16T10:03:00.000Z', title: 'Side' },
      { id: 'user-1', origin: 'user', cwd: '/proj/main', updatedAt: '2026-12-16T10:04:00.000Z', title: 'Main Chat' },
    ]

    const eventsBySession: Record<string, Array<{ seq: number; time: number; type: string; text?: string }>> = {
      'user-1': [
        { seq: 1, time: Date.parse('2026-12-16T10:04:00.000Z'), type: 'user', text: 'Plan the refactor' },
        { seq: 2, time: Date.parse('2026-12-16T10:04:10.000Z'), type: 'assistant', text: 'Here is the plan' },
      ],
    }

    let useQuery = true
    const dsh = createDshSource({
      getSessionQuery: () =>
        useQuery
          ? {
              async filterSessions() {
                return sessions
              },
              async readSession(id) {
                const s = sessions.find((item) => item.id === id)!
                return { session: s, events: eventsBySession[id] ?? [] }
              },
            }
          : undefined,
      getSessionPersistence: () => ({
        list() {
          return sessions
        },
      }),
      getExcludedSessionIds: () => excluded,
    })

    expect(await dsh.detect?.()).toEqual({ available: true })

    const r1 = await dsh.collect({ cursor: undefined })
    expect(r1.items).toHaveLength(1)
    expect(r1.items[0]!.sourceRef).toBe('dsh:user-1')
    expect(r1.items[0]!.rawExcerpt).toContain('Plan the refactor')
    expect(r1.items[0]!.rawExcerpt).toContain('Here is the plan')

    // Second poll with no new seq -> empty
    const r2 = await dsh.collect({ cursor: r1.nextCursor })
    expect(r2.items).toHaveLength(0)

    // Append seq 3 -> only new text collected
    eventsBySession['user-1']!.push({
      seq: 3,
      time: Date.parse('2026-12-16T10:05:00.000Z'),
      type: 'user',
      text: 'Apply step 1',
    })
    const r3 = await dsh.collect({ cursor: r2.nextCursor })
    expect(r3.items).toHaveLength(1)
    expect(r3.items[0]!.rawExcerpt).toContain('Apply step 1')
    expect(r3.items[0]!.rawExcerpt).not.toContain('Plan the refactor')

    // Fallback to sessionPersistence when sessionQuery is absent
    useQuery = false
    const rFallback = await dsh.collect({ cursor: undefined })
    expect(rFallback.items).toHaveLength(1)
    expect(rFallback.items[0]!.sourceRef).toBe('dsh:user-1')
    expect(rFallback.items[0]!.kind).toBe('session_meta')
  })
})

describe('agy source adapter', () => {
  it('filters subagent/excluded dirs, ignores .db and thinking/tool_calls, and handles partial lines & truncation', async () => {
    const brainRoot = await makeTempDir('dafeiyu-agy-')
    const excluded = new Set(['conv-excluded'])

    // Put an invalid .db file that would throw if read as JSONL or opened
    await fs.writeFile(path.join(brainRoot, 'state.db'), Buffer.from([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65]))

    // Subagent dir without USER_INPUT(USER_EXPLICIT)
    const subDir = path.join(brainRoot, 'conv-subagent', '.system_generated', 'logs')
    await fs.mkdir(subDir, { recursive: true })
    await fs.writeFile(
      path.join(subDir, 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'Subagent task brief' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Subagent final output' }),
      ].join('\n') + '\n',
      'utf8',
    )

    // Excluded dir
    const excDir = path.join(brainRoot, 'conv-excluded', '.system_generated', 'logs')
    await fs.mkdir(excDir, { recursive: true })
    await fs.writeFile(
      path.join(excDir, 'transcript.jsonl'),
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Should be skipped' }) + '\n',
      'utf8',
    )

    // Real user conversation with partial trailing line
    const userLogDir = path.join(brainRoot, 'conv-user-1', '.system_generated', 'logs')
    await fs.mkdir(userLogDir, { recursive: true })
    const transcript = path.join(userLogDir, 'transcript.jsonl')
    const initialLines = [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Implement feature X\nwith tests', timestamp: '2026-12-16T11:00:00Z' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', thinking: 'secret internal thought', content: 'calling tool', tool_calls: [{ name: 'read_file' }] }),
      JSON.stringify({ type: 'GENERIC', content: 'noise' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Feature X is ready.', timestamp: '2026-12-16T11:01:00Z' }),
    ].join('\n') + '\n{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"Next'

    await fs.writeFile(transcript, initialLines, 'utf8')

    const agy = createAgySource({
      getExcludedIds: () => excluded,
      defaultRootDir: brainRoot,
    })

    expect(await agy.detect?.()).toEqual({ available: true, path: brainRoot })

    const r1 = await agy.collect({ cursor: undefined })
    expect(r1.items).toHaveLength(1)
    expect(r1.items[0]!.sourceRef).toBe('agy:conv-user-1')
    expect(r1.items[0]!.title).toBe('Implement feature X')
    expect(r1.items[0]!.rawExcerpt).toContain('Implement feature X')
    expect(r1.items[0]!.rawExcerpt).toContain('Feature X is ready.')
    expect(r1.items[0]!.rawExcerpt).not.toContain('secret internal thought')
    expect(r1.items[0]!.rawExcerpt).not.toContain('calling tool')
    expect(r1.items[0]!.rawExcerpt).not.toContain('noise')

    // Complete trailing line on next poll
    await fs.appendFile(transcript, ' question"}\n', 'utf8')
    const r2 = await agy.collect({ cursor: r1.nextCursor })
    expect(r2.items).toHaveLength(1)
    expect(r2.items[0]!.rawExcerpt).toContain('Next question')

    // Truncate transcript -> resets offset to 0
    await fs.writeFile(
      transcript,
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Fresh start' }) + '\n',
      'utf8',
    )
    const r3 = await agy.collect({ cursor: r2.nextCursor })
    expect(r3.items).toHaveLength(1)
    expect(r3.items[0]!.rawExcerpt).toContain('Fresh start')
  })
})

describe('codex source adapter', () => {
  it('joins session_index thread_name, skips subagents and excluded IDs, and handles partial lines & truncation', async () => {
    const codexRoot = await makeTempDir('dafeiyu-codex-')
    const sessionsDir = path.join(codexRoot, 'sessions', '2026', '12', '16')
    await fs.mkdir(sessionsDir, { recursive: true })

    await fs.writeFile(
      path.join(codexRoot, 'session_index.jsonl'),
      JSON.stringify({ id: 'sess-main-1', thread_name: 'Fix OAuth redirect' }) + '\n',
      'utf8',
    )

    // Subagent rollout with parent_thread_id
    await fs.writeFile(
      path.join(sessionsDir, 'rollout-sub.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-sub-1', parent_thread_id: 'sess-main-1', cwd: '/repo' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Subagent prompt' }] } }),
      ].join('\n') + '\n',
      'utf8',
    )

    // Excluded rollout (Review Focus #5)
    await fs.writeFile(
      path.join(sessionsDir, 'rollout-excluded.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-run-excluded', cwd: '/repo' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Autonomous worker run' }] } }),
      ].join('\n') + '\n',
      'utf8',
    )

    // Main user rollout with partial trailing line
    const mainRollout = path.join(sessionsDir, 'rollout-main.jsonl')
    await fs.writeFile(
      mainRollout,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-main-1', cwd: '/repo/app' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check callback URL' }] } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Updated redirect config' }] } }),
      ].join('\n') + '\n{"type":"event_msg","payload":{"type":"task_complete"',
      'utf8',
    )

    const codex = createCodexSource({
      getExcludedIds: () => new Set(['sess-run-excluded']),
      defaultRootDir: codexRoot,
    })

    expect(await codex.detect?.()).toEqual({ available: true, path: codexRoot })

    const r1 = await codex.collect({ cursor: undefined })
    expect(r1.items).toHaveLength(1)
    expect(r1.items[0]!.sourceRef).toBe('codex:sess-main-1')
    expect(r1.items[0]!.title).toBe('Fix OAuth redirect')
    expect(r1.items[0]!.project).toBe('/repo/app')
    expect(r1.items[0]!.rawExcerpt).toContain('Check callback URL')
    expect(r1.items[0]!.rawExcerpt).toContain('Updated redirect config')

    // Finish partial task_complete line
    await fs.appendFile(mainRollout, ',"last_agent_message":"All checks passed"}}\n', 'utf8')
    const r2 = await codex.collect({ cursor: r1.nextCursor })
    expect(r2.items).toHaveLength(1)
    expect(r2.items[0]!.rawExcerpt).toContain('All checks passed')

    // Truncate file -> resets offset
    await fs.writeFile(
      mainRollout,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-main-1', cwd: '/repo/app' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'Restarted session' } }),
      ].join('\n') + '\n',
      'utf8',
    )
    const r3 = await codex.collect({ cursor: r2.nextCursor })
    expect(r3.items).toHaveLength(1)
    expect(r3.items[0]!.rawExcerpt).toContain('Restarted session')
  })
})

describe('github source adapter', () => {
  it('reports setupHint when gh auth status fails, issues read-only gh api calls, filters repos, and collects unpushed git commits', async () => {
    const repoDir = await makeTempDir('dafeiyu-git-')
    await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })

    const recordedArgvs: string[][] = []
    let authExitCode = 1

    const mockService: DshSubprocessService = {
      spawn(opts) {
        recordedArgvs.push([...opts.argv])
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const bin = path.basename(opts.argv[0]!).toLowerCase()
        const args = opts.argv.slice(1)

        let code = 0
        let outText = ''
        let errText = ''

        if (bin.startsWith('gh')) {
          if (args[0] === 'auth' && args[1] === 'status') {
            code = authExitCode
            errText = code === 0 ? '' : 'not logged into any GitHub hosts'
          } else if (args[0] === 'api' && args[1] === 'user') {
            outText = JSON.stringify({ login: 'octocat' })
          } else if (args[0] === 'api' && args[1]?.startsWith('users/octocat/events')) {
            outText = JSON.stringify([
              {
                id: 'evt-1',
                type: 'PushEvent',
                actor: { login: 'octocat' },
                repo: { name: 'org/allowed-repo' },
                created_at: '2026-12-16T12:00:00.000Z',
                payload: { size: 2 },
              },
              {
                id: 'evt-2',
                type: 'PushEvent',
                actor: { login: 'octocat' },
                repo: { name: 'org/denied-repo' },
                created_at: '2026-12-16T12:05:00.000Z',
              },
            ])
          } else if (args[0] === 'api' && args[1]?.startsWith('search/issues')) {
            outText = JSON.stringify({
              items: [
                {
                  id: 101,
                  number: 42,
                  title: 'Improve retry logic',
                  state: 'open',
                  html_url: 'https://github.com/org/allowed-repo/issues/42',
                  repository_url: 'https://api.github.com/repos/org/allowed-repo',
                  updated_at: '2026-12-16T12:10:00.000Z',
                  user: { login: 'octocat' },
                },
                {
                  id: 102,
                  number: 7,
                  title: 'Other repo issue',
                  state: 'open',
                  html_url: 'https://github.com/org/other-repo/issues/7',
                  repository_url: 'https://api.github.com/repos/org/other-repo',
                  updated_at: '2026-12-16T12:11:00.000Z',
                },
              ],
            })
          }
        } else if (bin.startsWith('git')) {
          outText = 'abc1234 wip local commit\n'
        }

        const done = Promise.resolve({ exitCode: code, signal: null as NodeJS.Signals | null })
        queueMicrotask(() => {
          if (outText) stdout.write(outText)
          stdout.end()
          if (errText) stderr.write(errText)
          stderr.end()
        })

        return { stdout, stderr, done, terminate() {} }
      },
    }

    const binDir = await makeTempDir('dafeiyu-ghbin-')
    const ghFake = path.join(binDir, process.platform === 'win32' ? 'gh.exe' : 'gh')
    const gitFake = path.join(binDir, process.platform === 'win32' ? 'git.exe' : 'git')
    await fs.writeFile(ghFake, '', { mode: 0o755 })
    await fs.writeFile(gitFake, '', { mode: 0o755 })

    const runner = new SubprocessRunner({
      getService: () => mockService,
      env: { PATH: binDir, PATHEXT: '.EXE' },
    })

    const github = createGithubSource({
      runner,
      getAllowlistRoots: () => [repoDir],
    })

    const detectFail = await github.detect?.()
    expect(detectFail?.available).toBe(false)
    expect(detectFail?.setupHint).toContain('gh auth login')

    authExitCode = 0
    const detectOk = await github.detect?.()
    expect(detectOk?.available).toBe(true)

    const r1 = await github.collect({
      cursor: undefined,
      config: {
        allowRepos: ['org/allowed-repo'],
        denyRepos: ['org/denied-repo'],
        includeLocalUnpushed: true,
      },
    })

    // Ensure every gh invocation was strictly read-only
    for (const argv of recordedArgvs) {
      if (path.basename(argv[0]!).toLowerCase().startsWith('gh')) {
        expect(argv).not.toContain('-X')
        expect(argv).not.toContain('--method')
        expect(argv).not.toContain('POST')
        expect(argv).not.toContain('PATCH')
        expect(argv).not.toContain('DELETE')
        expect(argv).not.toContain('PUT')
        expect(argv).not.toContain('-f')
        expect(argv).not.toContain('-F')
      }
    }

    expect(r1.items.map((i) => i.sourceRef)).toEqual([
      'github:event:evt-1',
      'github:issue:org/allowed-repo#42',
      `github:unpushed:${repoDir}`,
    ])

    // Second poll with cursor: no new events and unpushed digest unchanged -> empty
    const r2 = await github.collect({
      cursor: r1.nextCursor,
      config: {
        allowRepos: ['org/allowed-repo'],
        denyRepos: ['org/denied-repo'],
        includeLocalUnpushed: true,
      },
    })
    expect(r2.items).toHaveLength(0)
  })
})

describe('folder source adapter', () => {
  it('respects maxDepth, ignored dirs, 512 KiB size cap, symlink escape rejection, and sha256 dedup', async () => {
    const root = await makeTempDir('dafeiyu-folder-root-')
    const outside = await makeTempDir('dafeiyu-folder-outside-')

    await fs.writeFile(path.join(root, 'top.md'), '# Top Notes\nHello\n', 'utf8')
    await fs.writeFile(path.join(root, 'binary.png'), 'not markdown', 'utf8')
    await fs.writeFile(path.join(root, 'huge.md'), 'A'.repeat(M2_DEFAULTS.folderMaxFileBytes + 1), 'utf8')

    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'readme.md'), 'ignored', 'utf8')
    await fs.mkdir(path.join(root, '.git'), { recursive: true })
    await fs.writeFile(path.join(root, '.git', 'notes.md'), 'ignored', 'utf8')
    await fs.mkdir(path.join(root, 'dist'), { recursive: true })
    await fs.writeFile(path.join(root, 'dist', 'out.txt'), 'ignored', 'utf8')

    await fs.mkdir(path.join(root, 'sub', 'deep'), { recursive: true })
    await fs.writeFile(path.join(root, 'sub', 'within.txt'), 'Within depth 1', 'utf8')
    await fs.writeFile(path.join(root, 'sub', 'deep', 'too-deep.md'), 'Beyond maxDepth 1', 'utf8')

    // Symlink escaping configured root (dir junction works without admin on Windows; dir symlink on POSIX)
    await fs.writeFile(path.join(outside, 'secret.md'), 'Escaped secret', 'utf8')
    const escapeLink = path.join(root, 'escape-dir')
    await fs.symlink(outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir')

    const folder = createFolderSource()
    expect((await folder.detect?.({ dirs: [root] }))?.available).toBe(true)

    const r1 = await folder.collect({
      cursor: undefined,
      config: { dirs: [root], maxDepth: 1 },
    })

    const titles = r1.items.map((i) => i.title).sort()
    expect(titles).toEqual(['top.md', 'within.txt'])

    // Touch mtime without changing content -> should NOT emit
    const now = new Date(Date.now() + 5000)
    await fs.utimes(path.join(root, 'top.md'), now, now)
    const r2 = await folder.collect({
      cursor: r1.nextCursor,
      config: { dirs: [root], maxDepth: 1 },
    })
    expect(r2.items).toHaveLength(0)

    // Modify content -> should emit
    await fs.writeFile(path.join(root, 'top.md'), '# Top Notes\nUpdated\n', 'utf8')
    const r3 = await folder.collect({
      cursor: r2.nextCursor,
      config: { dirs: [root], maxDepth: 1 },
    })
    expect(r3.items).toHaveLength(1)
    expect(r3.items[0]!.title).toBe('top.md')
  })
})

describe('createBuiltinSources', () => {
  it('creates all five built-in read-only source adapters', () => {
    const sources = createBuiltinSources({
      getSessionQuery: () => undefined,
      getSessionPersistence: () => undefined,
      getExcludedSessionIds: () => new Set(),
      getExcludedExternalIds: () => new Set(),
      runner: new SubprocessRunner(),
      getAllowlistRoots: () => [],
    })
    expect(sources.map((s) => s.id)).toEqual(['dsh', 'agy', 'codex', 'github', 'folder'])
  })
})
