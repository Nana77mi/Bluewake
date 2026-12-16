import { spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const SIGKILL_GRACE_MS = 2000
const WIN32_CMD_SHIM_RE = /\.(cmd|bat)$/i
const DEFAULT_WIN32_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD']

/** Handle returned by DSH's `ctx.subprocess.spawn` service (aligned with DSH 0.3.0-rc.2). */
export interface SubprocessHandle {
  stdin?: NodeJS.WritableStream | null
  stdout?: NodeJS.ReadableStream | null
  stderr?: NodeJS.ReadableStream | null
  done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
  terminate(): void
  waitForExit?(signal?: AbortSignal): Promise<boolean>
}

/** Minimal interface matching DSH `0.3.0-rc.2` `ctx.subprocess` service. */
export interface DshSubprocessService {
  spawn(opts: {
    argv: readonly string[]
    cwd?: string
    stdio: {
      stdin: 'ignore' | 'pipe' | { data: string }
      stdout: 'pipe' | 'inherit' | 'ignore'
      stderr: 'pipe' | 'inherit' | 'ignore'
    }
    env?: Record<string, string>
    signal?: AbortSignal
  }): SubprocessHandle | Promise<SubprocessHandle>
}

export interface SubprocessRunOptions {
  argv: readonly string[]
  cwd: string
  stdinText?: string
  env?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
  onStdoutLine?: (line: string) => void
}

export interface SubprocessRunResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
}

export interface SubprocessRunnerOptions {
  getService?: () => DshSubprocessService | undefined
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

function validateArgv(argv: readonly string[], platform: NodeJS.Platform): void {
  if (argv.length === 0 || !argv[0]) {
    throw new Error('SubprocessRunner.run requires a non-empty argv')
  }
  for (const arg of argv) {
    if (arg.includes('\0')) {
      throw new Error('Subprocess argument contains NUL byte')
    }
  }
  if (platform === 'win32' && WIN32_CMD_SHIM_RE.test(argv[0])) {
    for (const arg of argv) {
      if (arg.includes('\n') || arg.includes('\r') || arg.includes('"')) {
        throw new Error(
          'Windows .cmd/.bat arguments cannot contain newline, carriage return, or double-quote characters',
        )
      }
    }
  }
}

function quoteCmdToken(arg: string): string {
  if (arg.length === 0) return '""'
  if (!/[\s\t"&|<>()^%!,;=]/.test(arg)) return arg
  return arg
    .split('%')
    .map((segment) => {
      if (segment.length === 0) return ''
      const escaped = segment.replace(/(\\+)$/, '$1$1')
      return `"${escaped}"`
    })
    .join('^%')
}

function buildCmdLine(argv: readonly string[]): string {
  return `"${argv.map(quoteCmdToken).join(' ')}"`
}

function mergeEnv(
  base: NodeJS.ProcessEnv,
  override?: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined) {
      merged[k] = v
    }
  }
  if (override) {
    for (const [k, v] of Object.entries(override)) {
      merged[k] = v
    }
  }
  return merged
}

function drainStream(
  stream: NodeJS.ReadableStream | null | undefined,
  maxBytes: number,
  onLine?: (line: string) => void,
): Promise<string> {
  if (!stream) {
    return Promise.resolve('')
  }

  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = []
    let capturedBytes = 0
    const decoder = onLine ? new StringDecoder('utf8') : null
    let lineRemainder = ''
    let settled = false

    const emitLines = (text: string, flushFinal: boolean): void => {
      if (!onLine) return
      const combined = lineRemainder + text
      const parts = combined.split('\n')
      if (flushFinal) {
        lineRemainder = ''
        for (const raw of parts) {
          const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
          if (line.length > 0) {
            onLine(line)
          }
        }
        return
      }
      lineRemainder = parts.pop() ?? ''
      for (const raw of parts) {
        onLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw)
      }
    }

    const finish = (): void => {
      if (settled) return
      settled = true
      if (decoder) {
        emitLines(decoder.end(), true)
      }
      resolve(Buffer.concat(chunks).toString('utf8'))
    }

    stream.on('data', (raw: Buffer | string) => {
      const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
      if (capturedBytes < maxBytes) {
        const remaining = maxBytes - capturedBytes
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf
        chunks.push(slice)
        capturedBytes += slice.length
      }
      if (decoder) {
        emitLines(decoder.write(buf), false)
      }
    })

    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', finish)
  })
}

async function isExecutableFile(
  candidate: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  try {
    const stat = await fs.stat(candidate)
    if (!stat.isFile()) return false
    const mode = platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    await fs.access(candidate, mode)
    return true
  } catch {
    return false
  }
}

/**
 * Portable subprocess runner wrapping DSH `0.3.0-rc.2` `ctx.subprocess` with
 * `node:child_process.spawn` fallback, strict Windows `.cmd`/`.bat` argument validation,
 * streaming stdout line callbacks, output byte caps, timeouts, and AbortSignal cancellation.
 */
export class SubprocessRunner {
  private readonly getService?: () => DshSubprocessService | undefined
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv

  constructor(opts: SubprocessRunnerOptions = {}) {
    this.getService = opts.getService
    this.platform = opts.platform ?? process.platform
    this.env = opts.env ?? process.env
  }

  /** Resolve an executable from an explicit override path or `PATH` (honoring `PATHEXT` on win32). */
  async resolveExecutable(
    names: readonly string[],
    overridePath?: string,
  ): Promise<string | null> {
    if (overridePath !== undefined && overridePath.trim() !== '') {
      const trimmed = overridePath.trim()
      return (await isExecutableFile(trimmed, this.platform)) ? trimmed : null
    }

    const pathVar = this.env.PATH ?? this.env.Path ?? ''
    const pathImpl = this.platform === 'win32' ? path.win32 : path.posix
    const delimiter = this.platform === 'win32' ? ';' : ':'
    const dirs = pathVar.split(delimiter).filter((d) => d.length > 0)
    const pathExts =
      this.platform === 'win32'
        ? (this.env.PATHEXT ?? DEFAULT_WIN32_PATHEXT.join(';'))
            .split(';')
            .map((ext) => ext.trim())
            .filter((ext) => ext.length > 0)
        : ['']

    for (const rawName of names) {
      if (!rawName) continue
      if (rawName.includes('/') || rawName.includes('\\')) {
        if (await isExecutableFile(rawName, this.platform)) {
          return rawName
        }
        continue
      }

      for (const dir of dirs) {
        if (this.platform === 'win32') {
          const hasExt = pathImpl.extname(rawName).length > 0
          const candidates = hasExt
            ? [pathImpl.join(dir, rawName)]
            : [
                ...pathExts.map((ext) => pathImpl.join(dir, `${rawName}${ext}`)),
                pathImpl.join(dir, rawName),
              ]
          for (const candidate of candidates) {
            if (await isExecutableFile(candidate, this.platform)) {
              return candidate
            }
          }
        } else {
          const candidate = pathImpl.join(dir, rawName)
          if (await isExecutableFile(candidate, this.platform)) {
            return candidate
          }
        }
      }
    }

    return null
  }

  /** Execute a subprocess with bounded output buffering, timeout, and cancellation support. */
  async run(opts: SubprocessRunOptions): Promise<SubprocessRunResult> {
    validateArgv(opts.argv, this.platform)

    if (opts.signal?.aborted) {
      return {
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: true,
      }
    }

    const maxOutputBytes =
      opts.maxOutputBytes !== undefined && opts.maxOutputBytes > 0
        ? opts.maxOutputBytes
        : DEFAULT_MAX_OUTPUT_BYTES
    const env = mergeEnv(this.env, opts.env)
    const ac = new AbortController()
    let timedOut = false
    let aborted = false
    let handle: SubprocessHandle | null = null

    const triggerTerminate = (): void => {
      if (!ac.signal.aborted) {
        ac.abort()
      }
      try {
        handle?.terminate()
      } catch {
        // Best-effort termination
      }
    }

    const onExternalAbort = (): void => {
      aborted = true
      triggerTerminate()
    }
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true })

    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true
        triggerTerminate()
      }, opts.timeoutMs)
      timeoutTimer.unref?.()
    }

    try {
      const service = this.getService?.()
      if (service) {
        handle = await service.spawn({
          argv: opts.argv,
          cwd: opts.cwd,
          stdio: {
            stdin: opts.stdinText !== undefined ? { data: opts.stdinText } : 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          },
          env,
          signal: ac.signal,
        })
      } else {
        handle = this.spawnFallback(opts.argv, opts.cwd, env, opts.stdinText)
      }

      if (timedOut || aborted) {
        try {
          handle.terminate()
        } catch {
          // Best-effort termination
        }
      }

      const [exit, stdout, stderr] = await Promise.all([
        handle.done,
        drainStream(handle.stdout, maxOutputBytes, opts.onStdoutLine),
        drainStream(handle.stderr, maxOutputBytes),
      ])

      return {
        exitCode: exit.exitCode,
        signal: exit.signal,
        stdout,
        stderr,
        timedOut,
        aborted,
      }
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
      }
      opts.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  private spawnFallback(
    argv: readonly string[],
    cwd: string,
    env: Record<string, string>,
    stdinText: string | undefined,
  ): SubprocessHandle {
    const isWinCmd = this.platform === 'win32' && WIN32_CMD_SHIM_RE.test(argv[0]!)
    const command = isWinCmd ? this.env.ComSpec || 'cmd.exe' : argv[0]!
    const args = isWinCmd ? ['/d', '/s', '/c', buildCmdLine(argv)] : argv.slice(1)

    const child = spawn(command, args, {
      cwd,
      env,
      stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: isWinCmd,
    })

    if (stdinText !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when child exits before reading all stdin
      })
      child.stdin.end(stdinText)
    }

    let killTimer: ReturnType<typeof setTimeout> | undefined
    let exited = false
    let termSent = false
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once('exit', () => {
          exited = true
        })
        child.once('error', (err) => {
          exited = true
          if (killTimer) clearTimeout(killTimer)
          reject(err)
        })
        child.once('close', (exitCode, signal) => {
          exited = true
          if (killTimer) clearTimeout(killTimer)
          resolve({ exitCode, signal })
        })
      },
    )

    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      done,
      terminate() {
        if (exited) return
        if (!termSent) {
          termSent = true
          try {
            child.kill('SIGTERM')
          } catch {
            return
          }
        }
        if (!killTimer) {
          killTimer = setTimeout(() => {
            if (exited) return
            try {
              child.kill('SIGKILL')
            } catch {
              // Ignore if already exited
            }
          }, SIGKILL_GRACE_MS)
          killTimer.unref?.()
        }
      },
      waitForExit() {
        return done.then(
          () => true,
          () => true,
        )
      },
    }
  }
}
