import path from 'node:path'
import { DEFAULTS } from '../shared/constants.js'
import { isPathWithinAnyRoot, isPathWithinRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type { PermissionLevel } from '../shared/m3-schemas.js'
import type { PermissionTier, SentinelDecision, TurnOrigin } from '../shared/schemas.js'

export const HOST_ROOT_CUA_TOOLS = /^(?:cua_run_code|cua_.*|desktop_cua.*)$/i
export const HOST_ROOT_WORKSPACE_TOOLS: ReadonlySet<string> = new Set(['load_workspace_dependencies'])

export function isHostRootCuaTool(toolName: string): boolean {
  return HOST_ROOT_CUA_TOOLS.test(toolName.trim())
}

export function isHostRootWorkspaceTool(toolName: string): boolean {
  return HOST_ROOT_WORKSPACE_TOOLS.has(toolName.trim().toLowerCase())
}

export interface TieredExecutionCheck {
  level: PermissionLevel
  turnOrigin: TurnOrigin
  targetWorkspace: string
  allowlistRoots: readonly string[]
  targetPaths?: readonly string[]
  command?: string
  explicitlyConfirmed?: boolean
  perActionApprovalToken?: string
  isDestructive?: boolean
  isExternalSend?: boolean
  accessMode?: SessionAccessMode
  env: SentinelEnv
}

export interface TieredGuardDecision {
  action: 'allow' | 'ask' | 'deny'
  level: PermissionLevel
  reason?: string
  code?: string
}

export interface CompanionToolGuardOptions {
  allowCua?: boolean
  allowlistRoots?: readonly string[]
  targetWorkspace?: string
  perActionApprovalToken?: string
  explicitlyConfirmed?: boolean
}

export type SessionAccessMode = 'readonly' | 'workspace-write' | 'danger-full-access'

export interface SessionOwnership {
  role: 'steward' | 'worker'
  turnOrigin: TurnOrigin
  accessMode: SessionAccessMode
  cwd?: string
  permissionTier?: PermissionTier
  verificationOnly?: boolean
  taskCardId?: string
  taskRunId?: string
}

export interface GuardResult {
  allow: boolean
  reason?: string
  code?: string
}

export interface SentinelEnv {
  homeDir: string
  dshHome: string
  platform?: NodeJS.Platform
}

export interface SentinelTimerDeps {
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeout?: (id: ReturnType<typeof globalThis.setTimeout>) => void
}

type ApprovalOutcome = 'allowed-once' | 'denied'
type ShellKind = 'readonly' | 'test' | 'mutating' | 'unknown'
type FsOp = 'read' | 'write' | 'unknown'

interface PendingApprovalEntry {
  resolve: (outcome: ApprovalOutcome) => void
  clearTimer: () => void
}

interface ParsedSegment {
  tokens: string[]
  redirectionTargets: string[]
  hasFileRedirection: boolean
}

interface ParsedShell {
  segments: ParsedSegment[]
  inlineSubcommands: string[]
  hasParseError: boolean
}

interface ResolvedToolPath {
  resolved: string
  ambiguousDriveRelative?: boolean
}

const SHELL_TOOL_NAMES = new Set([
  'tool-bash',
  'tool-pwsh',
  'tool-shell',
  'tool-exec',
  'bash',
  'pwsh',
  'powershell',
  'shell',
  'cmd',
  'cmd.exe',
  'sh',
  'zsh',
  'run_command',
])

const FS_READ_TOOL_NAMES = new Set([
  'tool-fs-read',
  'tool-fs-list',
  'tool-fs-stat',
  'tool-fs-glob',
  'tool-fs-grep',
  'tool-fs-search',
  'tool-read',
  'read',
  'read_image',
  'read_file',
  'list_dir',
  'list_files',
  'grep',
  'grep_search',
  'glob',
  'glob_files',
  'search_files',
  'find_files',
  'find_by_name',
  'stat_file',
])

const FS_WRITE_TOOL_NAMES = new Set([
  'tool-fs-write',
  'tool-fs-edit',
  'tool-fs-patch',
  'tool-fs-delete',
  'tool-fs-remove',
  'tool-fs-mkdir',
  'tool-fs-move',
  'tool-fs-copy',
  'tool-write',
  'tool-edit',
  'write',
  'edit',
  'apply_patch',
  'write_file',
  'edit_file',
  'replace_file_content',
])

const WORKER_READONLY_JOB_TOOLS = new Set(['job_output', 'job_list'])

const FS_READ_OPS = new Set([
  'read',
  'list',
  'ls',
  'dir',
  'glob',
  'find',
  'grep',
  'search',
  'stat',
  'info',
  'exists',
  'view',
])

const FS_WRITE_OPS = new Set([
  'write',
  'edit',
  'patch',
  'replace',
  'delete',
  'remove',
  'rm',
  'mkdir',
  'move',
  'rename',
  'copy',
  'append',
  'create',
])

const WEB_SEARCH_TOOL_NAMES = new Set(['tool-web-search', 'web_search', 'search_web'])
const WEB_FETCH_TOOL_NAMES = new Set(['tool-web-fetch', 'web_fetch', 'fetch_url'])

const PRIVILEGE_ESCALATION_VERBS = new Set(['sudo', 'doas', 'pkexec', 'su', 'runas', 'gsudo'])

const FORMAT_DISK_BOOT_VERBS = new Set([
  'mke2fs',
  'fdisk',
  'parted',
  'gdisk',
  'sfdisk',
  'cfdisk',
  'wipefs',
  'blkdiscard',
  'diskpart',
  'bcdedit',
  'bootsect',
  'grub-install',
  'update-grub',
  'efibootmgr',
  'format-volume',
  'clear-disk',
  'initialize-disk',
  'remove-partition',
  'resize-partition',
])

const READONLY_UNIX_VERBS = new Set([
  'ls',
  'dir',
  'pwd',
  'echo',
  'printf',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'sort',
  'uniq',
  'cut',
  'tr',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'ack',
  'fd',
  'which',
  'where',
  'whereis',
  'type',
  'file',
  'stat',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'uname',
  'whoami',
  'id',
  'printenv',
  'date',
  'tree',
  'du',
  'df',
  'jq',
  'yq',
  'diff',
  'cmp',
  'md5sum',
  'sha256sum',
  'shasum',
  'test',
  '[',
])

const READONLY_POWERSHELL_VERBS = new Set([
  'get-childitem',
  'gci',
  'get-content',
  'gc',
  'get-location',
  'gl',
  'get-item',
  'gi',
  'select-string',
  'sls',
  'test-path',
  'resolve-path',
  'split-path',
  'join-path',
  'get-date',
  'get-command',
  'gcm',
  'get-help',
  'where-object',
  'select-object',
  'sort-object',
  'measure-object',
  'format-table',
  'format-list',
  'write-output',
])

const READONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'describe',
  'ls-files',
  'ls-tree',
  'cat-file',
  'blame',
  'shortlog',
])

const MUTATING_SHELL_VERBS = new Set([
  'rm',
  'rmdir',
  'rd',
  'del',
  'erase',
  'mv',
  'move',
  'cp',
  'copy',
  'xcopy',
  'robocopy',
  'mkdir',
  'md',
  'touch',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'mklink',
  'tee',
  'truncate',
  'dd',
  'install',
  'set-content',
  'add-content',
  'out-file',
  'new-item',
  'remove-item',
  'copy-item',
  'move-item',
  'rename-item',
  'clear-content',
  'ri',
  'ni',
  'ac',
  'apt',
  'apt-get',
  'choco',
  'winget',
  'scoop',
])

const MUTATING_GIT_SUBCOMMANDS = new Set([
  'commit',
  'push',
  'pull',
  'merge',
  'rebase',
  'checkout',
  'switch',
  'restore',
  'reset',
  'clean',
  'cherry-pick',
  'revert',
  'add',
  'rm',
  'mv',
  'init',
  'clone',
  'fetch',
])

const TEST_RUNNERS = new Set(['vitest', 'jest', 'mocha', 'pytest', 'py.test', 'rspec', 'phpunit'])

const REMOTE_PIPE_EXEC_PATTERNS = [
  /(?:^|[;&|\s(])(?:curl|wget|fetch|lynx|http|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^|\n]*\|[^|\n]*(?:sudo\s+)?(?:(?:\/|\w:\\)[^\s|]*\/)?(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd|python3?|node|perl|ruby|iex|invoke-expression)\b/i,
  /\b(?:iex|invoke-expression)\s*\(\s*(?:iwr|invoke-webrequest|irm|invoke-restmethod)\b/i,
]

const SENSITIVE_SHELL_HOME_PATTERN =
  /(?:^|[\s"'=(<>])(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)[/\\](?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|\.npmrc|\.netrc|\.git-credentials|\.config[/\\](?:gh|gcloud))(?:[/\\]|$|\s|["');|&])/i

const PATH_ARG_KEYS = new Set([
  'path',
  'file_path',
  'filePath',
  'file',
  'target',
  'cwd',
  'destination',
  'dest',
  'source',
  'src',
  'from',
  'to',
  'dir',
  'directory',
  'oldPath',
  'newPath',
  'old_path',
  'new_path',
  'root',
  'baseDir',
  'workspace',
  'workspacePath',
  'workspace_path',
  'workspaceDir',
  'rootPath',
  'root_path',
  'projectDir',
  'projectPath',
  'targetWorkspace',
])

const PATH_ARRAY_KEYS = new Set(['paths', 'files', 'targets', 'directories'])

function normalizeVerb(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? raw
  return base.toLowerCase().replace(/\.exe$/, '')
}

function skipEnvAssignments(tokens: readonly string[]): string[] {
  let idx = 0
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx += 1
  }
  return tokens.slice(idx)
}

/** Unwrap env/command/nohup/time/nice prefixes when they wrap another executable. */
function unwrapCommandTokens(rawTokens: readonly string[]): { tokens: string[]; envSplitString?: string; unparseableWrapper?: boolean } {
  let tokens = skipEnvAssignments(rawTokens)
  while (tokens.length > 0) {
    const verb = normalizeVerb(tokens[0])
    if (verb === 'env') {
      if (tokens.length === 1) return { tokens: ['env'] }
      let i = 1
      while (i < tokens.length) {
        const tok = tokens[i]
        if (tok === '-u' || tok === '--unset' || tok === '-C' || tok === '--chdir') {
          i += 2
          continue
        }
        if (tok === '-S' || tok === '--split-string') {
          if (i + 1 >= tokens.length) return { tokens, unparseableWrapper: true }
          return { tokens: ['env'], envSplitString: tokens[i + 1] }
        }
        if (tok.startsWith('--split-string=')) {
          return { tokens: ['env'], envSplitString: tok.slice('--split-string='.length) }
        }
        if (tok.startsWith('-S') && tok.length > 2) {
          return { tokens: ['env'], envSplitString: tok.slice(2) }
        }
        if (tok.startsWith('--chdir=') || tok.startsWith('--unset=')) {
          i += 1
          continue
        }
        if (tok === '-i' || tok === '--ignore-environment' || tok === '-0' || tok === '--null') {
          i += 1
          continue
        }
        if (tok.startsWith('-')) {
          return { tokens, unparseableWrapper: true }
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
          i += 1
          continue
        }
        break
      }
      if (i < tokens.length) {
        tokens = tokens.slice(i)
        continue
      }
      return { tokens: ['env'] }
    }
    if (verb === 'nice') {
      let i = 1
      while (i < tokens.length) {
        const tok = tokens[i]
        if (tok === '-n' || tok === '--adjustment') {
          i += 2
          continue
        }
        if (/^-\d+$/.test(tok) || /^--adjustment=/.test(tok) || /^-n\d+$/.test(tok)) {
          i += 1
          continue
        }
        break
      }
      if (i < tokens.length) {
        tokens = skipEnvAssignments(tokens.slice(i))
        continue
      }
      break
    }
    if (verb === 'command') {
      if (tokens.slice(1).some((t) => t === '-v' || t === '-V')) break
      let i = 1
      while (i < tokens.length && tokens[i].startsWith('-')) i += 1
      if (i < tokens.length) {
        tokens = tokens.slice(i)
        continue
      }
      break
    }
    if (verb === 'nohup' || verb === 'time') {
      tokens = skipEnvAssignments(tokens.slice(1))
      continue
    }
    break
  }
  return { tokens }
}

/** Find matching `)` for `(` or `$(`, respecting quotes and nested parens/backticks. */
function findBalancedParen(src: string, openParenIdx: number): number {
  let depth = 1
  let quote: "'" | '"' | null = null
  for (let i = openParenIdx + 1; i < src.length; i += 1) {
    const ch = src[i]
    const next = src[i + 1]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && (next === '"' || next === '\\' || next === '$' || next === '`')) {
        i += 1
        continue
      }
      if (ch === '"') {
        quote = null
        continue
      }
      if (ch === '$' && next === '(') {
        const nestedClose = findBalancedParen(src, i + 1)
        if (nestedClose === -1) return -1
        i = nestedClose
        continue
      }
      if (ch === '`') {
        const btEnd = findClosingBacktick(src, i + 1)
        if (btEnd === -1) return -1
        i = btEnd
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '`') {
      const btEnd = findClosingBacktick(src, i + 1)
      if (btEnd === -1) return -1
      i = btEnd
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function findClosingBacktick(src: string, startIdx: number): number {
  for (let i = startIdx; i < src.length; i += 1) {
    if (src[i] === '\\' && src[i + 1] === '`') {
      i += 1
      continue
    }
    if (src[i] === '`') return i
  }
  return -1
}

function decodeUtf16Base64(b64: string): string | null {
  try {
    const buf = Buffer.from(b64, 'base64')
    if (buf.length === 0 || buf.length % 2 !== 0) return null
    return buf.toString('utf16le')
  } catch {
    return null
  }
}

/** Single-pass quote-aware shell scanner for segments, redirections, and inline subcommands. */
function scanShellCommand(command: string): ParsedShell {
  const segments: ParsedSegment[] = []
  const inlineSubcommands: string[] = []
  let hasParseError = false

  let tokens: string[] = []
  let redirectionTargets: string[] = []
  let hasFileRedirection = false
  let curToken = ''
  let hasToken = false
  let pendingRedirect: '>' | '<' | 'heredoc' | null = null
  let quote: "'" | '"' | null = null

  const flushToken = () => {
    if (!hasToken && curToken.length === 0) return
    if (pendingRedirect === '>' || pendingRedirect === '<') {
      redirectionTargets.push(curToken)
      if (pendingRedirect === '>' && curToken !== '/dev/null') {
        hasFileRedirection = true
      }
    } else if (pendingRedirect === 'heredoc') {
      // Heredoc delimiter (e.g. <<EOF), not a filesystem path
    } else {
      tokens.push(curToken)
    }
    curToken = ''
    hasToken = false
    pendingRedirect = null
  }

  const flushSegment = () => {
    flushToken()
    if (tokens.length > 0 || redirectionTargets.length > 0 || hasFileRedirection) {
      segments.push({ tokens, redirectionTargets, hasFileRedirection })
    }
    tokens = []
    redirectionTargets = []
    hasFileRedirection = false
    pendingRedirect = null
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    const next = command[i + 1]

    if (quote === "'") {
      if (ch === "'") quote = null
      else curToken += ch
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && next === '\\' && curToken === '' && command[i + 2] && !'"\\$`'.includes(command[i + 2])) {
        curToken += '\\\\'
        i += 1
        continue
      }
      if (ch === '\\' && (next === '"' || next === '\\' || next === '$' || next === '`')) {
        curToken += next
        i += 1
        continue
      }
      if (ch === '"') {
        quote = null
        continue
      }
      if (ch === '$' && next === '(') {
        const closeIdx = findBalancedParen(command, i + 1)
        if (closeIdx === -1) {
          hasParseError = true
          curToken += command.slice(i)
          break
        }
        const inner = command.slice(i + 2, closeIdx).trim()
        if (inner) inlineSubcommands.push(inner)
        curToken += command.slice(i, closeIdx + 1)
        i = closeIdx
        continue
      }
      if (ch === '`') {
        const closeIdx = findClosingBacktick(command, i + 1)
        if (closeIdx === -1) {
          hasParseError = true
          curToken += command.slice(i)
          break
        }
        const inner = command.slice(i + 1, closeIdx).trim()
        if (inner) inlineSubcommands.push(inner)
        curToken += command.slice(i, closeIdx + 1)
        i = closeIdx
        continue
      }
      curToken += ch
      continue
    }

    // Outside quotes
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }

    if (ch === '\\') {
      let slashCount = 1
      while (command[i + slashCount] === '\\') slashCount += 1
      const after = command[i + slashCount]
      const isWinUncPrefix =
        !hasToken &&
        curToken === '' &&
        slashCount === 2 &&
        after !== undefined &&
        !`'"\`$();|&<> `.includes(after)
      if (!isWinUncPrefix && after && `'"\`$();|&<> `.includes(after)) {
        hasToken = true
        curToken += '\\'.repeat(Math.floor(slashCount / 2))
        if (slashCount % 2 === 1) {
          curToken += after
          i += slashCount
        } else {
          i += slashCount - 1
        }
        continue
      }
      hasToken = true
      curToken += '\\'.repeat(slashCount)
      i += slashCount - 1
      continue
    }

    if (ch === '$' && next === '(') {
      const closeIdx = findBalancedParen(command, i + 1)
      if (closeIdx === -1) {
        hasParseError = true
        hasToken = true
        curToken += command.slice(i)
        break
      }
      const inner = command.slice(i + 2, closeIdx).trim()
      if (inner) inlineSubcommands.push(inner)
      hasToken = true
      curToken += command.slice(i, closeIdx + 1)
      i = closeIdx
      continue
    }

    if (ch === '`') {
      const closeIdx = findClosingBacktick(command, i + 1)
      if (closeIdx === -1) {
        hasParseError = true
        hasToken = true
        curToken += command.slice(i)
        break
      }
      const inner = command.slice(i + 1, closeIdx).trim()
      if (inner) inlineSubcommands.push(inner)
      hasToken = true
      curToken += command.slice(i, closeIdx + 1)
      i = closeIdx
      continue
    }

    // Subshell group `(...)` at segment start
    if (ch === '(' && tokens.length === 0 && !hasToken && curToken.length === 0) {
      const closeIdx = findBalancedParen(command, i)
      if (closeIdx === -1) {
        hasParseError = true
        break
      }
      const inner = command.slice(i + 1, closeIdx).trim()
      if (inner) inlineSubcommands.push(inner)
      i = closeIdx
      continue
    }

    if (ch === '\r' || ch === '\n' || ch === ';') {
      flushSegment()
      continue
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      flushSegment()
      i += 1
      continue
    }

    if (ch === '|') {
      flushSegment()
      continue
    }

    if (ch === '&') {
      if (next === '>') {
        flushToken()
        pendingRedirect = '>'
        if (command[i + 2] === '>') i += 2
        else i += 1
        continue
      }
      flushSegment()
      continue
    }

    if (ch === '>' || ch === '<') {
      const isFdPrefix = !hasToken || /^[0-9]+$/.test(curToken)
      if (isFdPrefix && (curToken === '0' || curToken === '1' || curToken === '2' || curToken === '')) {
        curToken = ''
        hasToken = false
      } else {
        flushToken()
      }

      if (next === '&') {
        const fdDupMatch = command.slice(i + 2).match(/^(\s*(?:[0-9]+|-))(?=$|[\s;|&<>()])/)
        if (fdDupMatch) {
          i += 1 + fdDupMatch[1].length
          continue
        }
        pendingRedirect = ch
        i += 1
        continue
      }
      if (ch === '>') {
        pendingRedirect = '>'
        if (next === '>') i += 1
        continue
      }
      if (next === '<') {
        pendingRedirect = 'heredoc'
        if (command[i + 2] === '<') i += 2
        else i += 1
        continue
      }
      pendingRedirect = '<'
      continue
    }

    if (/\s/.test(ch)) {
      flushToken()
      continue
    }

    hasToken = true
    curToken += ch
  }

  if (quote !== null) {
    hasParseError = true
  }
  flushSegment()

  // Extract wrapped scripts (`bash -c`, `bash -xc`, `cmd /c`, `pwsh -Command`, `pwsh -EncodedCommand`, `env -S`)
  for (const seg of segments) {
    const unwrapped = unwrapCommandTokens(seg.tokens)
    if (unwrapped.envSplitString) {
      inlineSubcommands.push(unwrapped.envSplitString)
    }
    if (unwrapped.unparseableWrapper) {
      hasParseError = true
    }
    const toks = unwrapped.tokens
    if (toks.length < 2) continue
    const verb = normalizeVerb(toks[0])
    if (['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(verb)) {
      for (let i = 1; i < toks.length; i += 1) {
        const flag = toks[i].toLowerCase()
        if (flag === '--command' || /^-[a-z]*c[a-z]*$/.test(flag)) {
          if (i + 1 < toks.length) inlineSubcommands.push(toks[i + 1])
          else hasParseError = true
          break
        }
      }
    } else if (verb === 'cmd') {
      for (let i = 1; i < toks.length; i += 1) {
        const flag = toks[i].toLowerCase()
        if (flag === '/c' || flag === '/k') {
          if (i + 1 < toks.length) inlineSubcommands.push(toks.slice(i + 1).join(' '))
          else hasParseError = true
          break
        }
      }
    } else if (verb === 'pwsh' || verb === 'powershell') {
      for (let i = 1; i < toks.length; i += 1) {
        const flag = toks[i].toLowerCase()
        if (flag === '-command' || flag === '-c') {
          if (i + 1 < toks.length) inlineSubcommands.push(toks.slice(i + 1).join(' '))
          else hasParseError = true
          break
        }
        if (flag === '-encodedcommand' || flag === '-enc') {
          const decoded = i + 1 < toks.length ? decodeUtf16Base64(toks[i + 1]) : null
          if (decoded) inlineSubcommands.push(decoded)
          else hasParseError = true
          break
        }
      }
    }
  }

  return { segments, inlineSubcommands, hasParseError }
}

function extractGitSubcommand(tokens: readonly string[]): { subcommand: string; args: string[]; hasUnsafeConfig: boolean } | null {
  let i = 1
  let hasUnsafeConfig = false
  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok === '-c' || tok === '--config-env') {
      hasUnsafeConfig = true
      i += 2
      continue
    }
    if (tok.startsWith('-c') || tok.startsWith('--config-env=')) {
      hasUnsafeConfig = true
      i += 1
      continue
    }
    if (tok === '-C' || tok === '--git-dir' || tok === '--work-tree' || tok === '--namespace') {
      i += 2
      continue
    }
    if (tok.startsWith('-C') || tok.startsWith('--git-dir=') || tok.startsWith('--work-tree=') || tok.startsWith('--namespace=')) {
      i += 1
      continue
    }
    if (tok.startsWith('-')) {
      i += 1
      continue
    }
    return { subcommand: tok.toLowerCase(), args: tokens.slice(i + 1), hasUnsafeConfig }
  }
  return null
}

function splitBeforeDoubleDash(args: readonly string[]): string[] {
  const idx = args.indexOf('--')
  return idx === -1 ? [...args] : args.slice(0, idx)
}

function isDestructiveDeleteTarget(rawTarget: string): boolean {
  const cleaned = rawTarget.trim().replace(/^["']|["']$/g, '')
  if (!cleaned) return false
  const posixLike = cleaned.replaceAll('\\', '/')

  if (/^(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)(?:\/\*?)?$/i.test(posixLike)) return true

  if (/^[a-z]:\//i.test(posixLike)) {
    const normalizedWin = path.win32.normalize(cleaned).replaceAll('\\', '/').replace(/\/$/, '')
    if (/^[a-z]:(?:\/\*?)?$/i.test(normalizedWin)) return true
    if (/^[a-z]:\/(?:windows|system32|program files(?:\s*\(x86\))?|users)(?:\/.*)?$/i.test(normalizedWin)) {
      return true
    }
    return false
  }

  if (posixLike.startsWith('/')) {
    const normalized = path.posix.normalize(posixLike)
    if (/^\/+\*?$/.test(normalized)) return true
    if (
      /^\/(?:bin|boot|dev|etc|lib|lib64|opt|proc|root|sbin|sys|usr|var|system|library|applications)(?:\/.*)?$/i.test(
        normalized,
      )
    ) {
      return true
    }
    if (/^\/(?:home|users)(?:\/[^/]+)?\/?\*?$/i.test(normalized)) {
      return true
    }
  }

  return false
}

function checkDeniedSegment(seg: ParsedSegment): { denied: boolean; rule?: string } {
  for (const target of seg.redirectionTargets) {
    if (SENSITIVE_SHELL_HOME_PATTERN.test(target)) {
      return { denied: true, rule: 'sensitive_path' }
    }
  }

  const unwrapped = unwrapCommandTokens(seg.tokens)
  const tokens = unwrapped.tokens
  if (tokens.length === 0) return { denied: false }

  for (const tok of tokens) {
    if (SENSITIVE_SHELL_HOME_PATTERN.test(tok)) {
      return { denied: true, rule: 'sensitive_path' }
    }
  }

  const verb = normalizeVerb(tokens[0])
  const args = tokens.slice(1)

  if (PRIVILEGE_ESCALATION_VERBS.has(verb)) {
    return { denied: true, rule: 'privilege_escalation' }
  }

  if (verb === 'git') {
    const git = extractGitSubcommand(tokens)
    if (git) {
      const flagArgs = splitBeforeDoubleDash(git.args)
      if (
        git.subcommand === 'push' &&
        flagArgs.some((a) => a === '--force' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))
      ) {
        return { denied: true, rule: 'git_force_push' }
      }
      if (git.subcommand === 'reset' && flagArgs.includes('--hard')) {
        return { denied: true, rule: 'git_reset_hard' }
      }
    }
  }

  if (verb === 'rm') {
    const hasRecursive = args.some(
      (a) => a === '--recursive' || (a.startsWith('-') && !a.startsWith('--') && /[rR]/.test(a)),
    )
    if (hasRecursive && args.some((a) => !a.startsWith('-') && isDestructiveDeleteTarget(a))) {
      return { denied: true, rule: 'destructive_delete' }
    }
  }

  if (verb === 'remove-item' || verb === 'ri') {
    const hasRecursive = args.some((a) => /^-(?:r|recurse)$/i.test(a))
    if (hasRecursive && args.some((a) => !a.startsWith('-') && isDestructiveDeleteTarget(a))) {
      return { denied: true, rule: 'destructive_delete' }
    }
  }

  if (verb === 'del' || verb === 'erase' || verb === 'rd' || verb === 'rmdir') {
    const isWinSwitch = (a: string) => /^\/[sqfapSQFAP](?:$|:)/.test(a)
    const hasRecursive = args.some((a) => /^\/[sqf]/i.test(a) || /^-(?:r|s)$/i.test(a))
    if (hasRecursive && args.some((a) => !a.startsWith('-') && !isWinSwitch(a) && isDestructiveDeleteTarget(a))) {
      return { denied: true, rule: 'destructive_delete' }
    }
  }

  if (FORMAT_DISK_BOOT_VERBS.has(verb) || verb.startsWith('mkfs')) {
    return { denied: true, rule: 'format_disk_boot' }
  }
  if (verb === 'format' && args.some((a) => /^[a-z]:$/i.test(a) || a.startsWith('/dev/'))) {
    return { denied: true, rule: 'format_disk_boot' }
  }
  if (verb === 'dd' && args.some((a) => /^of=\/dev\//i.test(a))) {
    return { denied: true, rule: 'format_disk_boot' }
  }
  if (verb === 'diskutil' && args[0] && /^(?:erasedisk|erasevolume|partitiondisk)$/i.test(args[0])) {
    return { denied: true, rule: 'format_disk_boot' }
  }

  if (verb === 'regedit') {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (verb === 'reg' && args[0] && /^(?:add|delete|import|restore|load|unload|save)$/i.test(args[0])) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (
    /^(?:set|new|remove|clear)-itemproperty$|^(?:remove|new)-item$/i.test(verb) &&
    args.some((a) => /^(?:hklm:|hkcu:|hkey_local_machine|hkey_current_user)/i.test(a))
  ) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (verb === 'sc' && args[0] && /^(?:create|delete|config|start|stop|pause|continue)$/i.test(args[0])) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (verb === 'net' && args[0] && /^(?:start|stop|user|localgroup)$/i.test(args[0])) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (/^(?:stop|start|restart|set|new|remove)-service$/i.test(verb)) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (verb === 'schtasks' && args.some((a) => /^\/(?:create|delete|change)$/i.test(a))) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (
    verb === 'systemctl' &&
    args[0] &&
    /^(?:enable|disable|mask|unmask|start|stop|restart|daemon-reload)$/i.test(args[0])
  ) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (verb === 'launchctl' && args[0] && /^(?:load|unload|bootstrap|bootout|remove)$/i.test(args[0])) {
    return { denied: true, rule: 'registry_service_tamper' }
  }
  if (
    (verb === 'service' && args[1] && /^(?:start|stop|restart)$/i.test(args[1])) ||
    verb === 'update-rc.d' ||
    verb === 'chkconfig'
  ) {
    return { denied: true, rule: 'registry_service_tamper' }
  }

  return { denied: false }
}

function isReadonlyGitBranch(args: readonly string[]): boolean {
  const mutatingFlags = new Set([
    '-d',
    '-D',
    '-m',
    '-M',
    '-c',
    '-C',
    '-f',
    '--force',
    '--delete',
    '--move',
    '--copy',
    '--set-upstream-to',
    '-u',
    '--unset-upstream',
    '--edit-description',
  ])
  const valueTakingFlags = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format'])
  let expectPattern = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (mutatingFlags.has(arg) || arg.startsWith('--set-upstream-to=')) return false
    if (arg === '-l' || arg === '--list') {
      expectPattern = true
      continue
    }
    if (valueTakingFlags.has(arg)) {
      i += 1
      continue
    }
    if (arg.startsWith('-')) continue
    if (!expectPattern) return false
  }
  return true
}

function isReadonlyGitTag(args: readonly string[]): boolean {
  const mutatingFlags = new Set(['-d', '--delete', '-a', '--annotate', '-s', '--sign', '-f', '--force', '-u', '-m', '-F'])
  const valueTakingFlags = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format', '-n'])
  let listOrVerifyMode = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (mutatingFlags.has(arg)) return false
    if (arg === '-l' || arg === '--list' || arg === '-v' || arg === '--verify') {
      listOrVerifyMode = true
      continue
    }
    if (valueTakingFlags.has(arg)) {
      i += 1
      continue
    }
    if (arg.startsWith('-')) continue
    if (!listOrVerifyMode) return false
  }
  return true
}

function classifySingleSegment(seg: ParsedSegment): ShellKind {
  if (seg.hasFileRedirection) return 'mutating'

  const unwrapped = unwrapCommandTokens(seg.tokens)
  if (unwrapped.unparseableWrapper) return 'unknown'
  const tokens = unwrapped.tokens
  if (tokens.length === 0) return 'readonly'

  const verb = normalizeVerb(tokens[0])
  const args = tokens.slice(1)

  if (verb === 'env') {
    return args.length === 0 ? 'readonly' : 'unknown'
  }
  if (verb === 'command' && args.some((a) => a === '-v' || a === '-V')) {
    return 'readonly'
  }
  if (MUTATING_SHELL_VERBS.has(verb)) return 'mutating'

  if (verb === 'find') {
    const hasMutatingFlag = args.some((a) =>
      ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprintf'].includes(a),
    )
    return hasMutatingFlag ? 'mutating' : 'readonly'
  }

  if (verb === 'sed') {
    const hasInPlace = args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place')
    return hasInPlace ? 'mutating' : 'readonly'
  }

  if (READONLY_UNIX_VERBS.has(verb) || READONLY_POWERSHELL_VERBS.has(verb)) {
    return 'readonly'
  }

  if (verb === 'git') {
    const git = extractGitSubcommand(tokens)
    if (!git) {
      return args.some((a) => a === '--version' || a === '-v' || a === '--help') ? 'readonly' : 'unknown'
    }
    if (git.hasUnsafeConfig) return 'unknown'
    if (READONLY_GIT_SUBCOMMANDS.has(git.subcommand)) return 'readonly'
    if (git.subcommand === 'branch') return isReadonlyGitBranch(git.args) ? 'readonly' : 'mutating'
    if (git.subcommand === 'tag') return isReadonlyGitTag(git.args) ? 'readonly' : 'mutating'
    if (git.subcommand === 'stash') return git.args[0] === 'list' || git.args[0] === 'show' ? 'readonly' : 'mutating'
    if (git.subcommand === 'remote') {
      return git.args.length === 0 || git.args[0] === '-v' || git.args[0] === 'show' ? 'readonly' : 'mutating'
    }
    if (git.subcommand === 'config') {
      return git.args.some((a) => ['--get', '--get-all', '--list', '-l'].includes(a)) ? 'readonly' : 'mutating'
    }
    if (MUTATING_GIT_SUBCOMMANDS.has(git.subcommand)) return 'mutating'
    return 'unknown'
  }

  if (TEST_RUNNERS.has(verb)) return 'test'

  if (verb === 'npm' || verb === 'pnpm' || verb === 'yarn' || verb === 'bun') {
    const sub = args[0]?.toLowerCase()
    if (!sub) return 'unknown'
    if (sub === '--version' || sub === '-v') return 'readonly'
    if (sub === 'test' || sub === 't') return 'test'
    if (sub === 'run' && args[1]?.toLowerCase() === 'test') return 'test'
    if (verb === 'pnpm' && (sub === 'vitest' || (sub === 'exec' && args[1]?.toLowerCase() === 'vitest'))) {
      return 'test'
    }
    if (['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'publish'].includes(sub)) {
      return 'mutating'
    }
    return 'unknown'
  }

  if (verb === 'npx' && args[0] && TEST_RUNNERS.has(args[0].toLowerCase())) return 'test'
  if ((verb === 'python' || verb === 'python3') && args[0] === '-m' && ['pytest', 'unittest'].includes(args[1] ?? '')) {
    return 'test'
  }
  if ((verb === 'go' || verb === 'cargo' || verb === 'dotnet' || verb === 'mvn' || verb === 'gradle' || verb === 'gradlew') && args[0] === 'test') {
    return 'test'
  }
  if (verb === 'cargo' && args[0] === 'check') return 'test'
  if ((verb === 'node' || verb === 'tsc') && args.some((a) => a === '--version' || a === '-v')) return 'readonly'

  return 'unknown'
}

function classifyShellCommand(command: string, depth = 0): ShellKind {
  if (depth > 8) return 'unknown'
  const parsed = scanShellCommand(command)
  if (parsed.hasParseError || parsed.segments.length === 0) return 'unknown'

  const rank: Record<ShellKind, number> = { readonly: 0, test: 1, unknown: 2, mutating: 3 }
  let worst: ShellKind = 'readonly'

  for (const seg of parsed.segments) {
    const kind = classifySingleSegment(seg)
    if (rank[kind] > rank[worst]) worst = kind
  }

  for (const inner of parsed.inlineSubcommands) {
    const kind = classifyShellCommand(inner, depth + 1)
    if (rank[kind] > rank[worst]) worst = kind
  }

  return worst
}

function expandEnvPath(rawPath: string, env: SentinelEnv, platform: NodeJS.Platform): string {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const trimmed = rawPath.trim()

  if (trimmed === '~') return env.homeDir
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return pathImpl.join(env.homeDir, trimmed.slice(2))
  }

  const homeEnvMatch = trimmed.match(/^(?:\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)(?:[/\\](.*))?$/i)
  if (homeEnvMatch) {
    return homeEnvMatch[1] ? pathImpl.join(env.homeDir, homeEnvMatch[1]) : env.homeDir
  }

  const dshEnvMatch = trimmed.match(/^(?:\$\{?DSH_HOME\}?|%DSH_HOME%|\$env:DSH_HOME)(?:[/\\](.*))?$/i)
  if (dshEnvMatch) {
    return dshEnvMatch[1] ? pathImpl.join(env.dshHome, dshEnvMatch[1]) : env.dshHome
  }

  return trimmed
}

function extractWin32DriveRoot(p: string | undefined): string | undefined {
  if (!p) return undefined
  const match = p.match(/^(?:\\\\\?\\|\/\/\?\/)?([a-zA-Z]):[/\\]/)
  return match ? `${match[1]}:\\` : undefined
}

function resolveToolPath(rawPath: string, cwd: string | undefined, env: SentinelEnv): ResolvedToolPath | null {
  const platform = env.platform ?? process.platform
  const expanded = expandEnvPath(rawPath, env, platform)
  if (!expanded) return null

  if (platform === 'win32') {
    if (expanded.startsWith('\\\\?\\') || expanded.startsWith('//?/') || expanded.startsWith('\\\\') || expanded.startsWith('//')) {
      return { resolved: expanded }
    }

    const driveRel = expanded.match(/^([a-zA-Z]):(?![/\\])(.*)$/)
    if (driveRel) {
      const targetDrive = driveRel[1].toLowerCase()
      const cwdDrive = extractWin32DriveRoot(cwd)?.[0]?.toLowerCase()
      if (cwd && cwdDrive === targetDrive) {
        return { resolved: driveRel[2] ? path.win32.resolve(cwd, driveRel[2]) : cwd }
      }
      return { resolved: expanded, ambiguousDriveRelative: true }
    }

    if (/^[/\\](?![/\\])/.test(expanded)) {
      const anchorRoot =
        extractWin32DriveRoot(cwd) ?? extractWin32DriveRoot(env.homeDir) ?? extractWin32DriveRoot(env.dshHome)
      if (!anchorRoot) {
        return { resolved: expanded, ambiguousDriveRelative: true }
      }
      return { resolved: path.win32.resolve(anchorRoot, expanded.slice(1)) }
    }

    if (/^[a-zA-Z]:[/\\]/.test(expanded)) {
      return { resolved: expanded }
    }

    return { resolved: cwd ? path.win32.resolve(cwd, expanded) : expanded }
  }

  if (path.posix.isAbsolute(expanded)) {
    return { resolved: expanded }
  }
  return { resolved: cwd ? path.posix.resolve(cwd, expanded) : expanded }
}

function extractShellCommand(args: Record<string, unknown>): string {
  const raw = args.command ?? args.cmd ?? args.script
  return typeof raw === 'string' ? raw : ''
}

function extractFsOperation(toolName: string, args: Record<string, unknown>): FsOp | null {
  const lower = toolName.toLowerCase()
  if (FS_READ_TOOL_NAMES.has(lower)) return 'read'
  if (FS_WRITE_TOOL_NAMES.has(lower)) return 'write'
  if (lower !== 'tool-fs' && !lower.startsWith('tool-fs')) return null

  if (lower !== 'tool-fs') {
    return 'unknown'
  }

  const hasWritePayload =
    args.content !== undefined ||
    args.newText !== undefined ||
    args.oldText !== undefined ||
    args.edits !== undefined ||
    args.patch !== undefined

  const op = args.action ?? args.operation ?? args.mode ?? args.op ?? args.type
  if (typeof op === 'string') {
    const opLower = op.toLowerCase()
    if (FS_WRITE_OPS.has(opLower)) return 'write'
    if (FS_READ_OPS.has(opLower) && !hasWritePayload) return 'read'
    return 'unknown'
  }

  return hasWritePayload ? 'write' : 'unknown'
}

function extractWebOperation(toolName: string, args: Record<string, unknown>): 'search' | 'fetch' | null {
  const lower = toolName.toLowerCase()
  if (WEB_SEARCH_TOOL_NAMES.has(lower)) return 'search'
  if (WEB_FETCH_TOOL_NAMES.has(lower)) return 'fetch'
  if (lower !== 'tool-web' && !lower.startsWith('tool-web')) return null

  const op = args.action ?? args.operation ?? args.mode ?? args.type
  if (typeof op === 'string') {
    const opLower = op.toLowerCase()
    if (opLower === 'search') return 'search'
    if (['fetch', 'get', 'browse', 'open'].includes(opLower)) return 'fetch'
  }
  if (typeof args.url === 'string' && args.url.length > 0) return 'fetch'
  if (typeof args.query === 'string' && args.query.length > 0) return 'search'
  return 'fetch'
}

function extractRawPathsFromArgs(value: unknown, depth = 0): string[] {
  if (depth > 4 || !value || typeof value !== 'object') return []
  const found: string[] = []

  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && item.trim()) {
        found.push(item.trim())
      } else if (item && typeof item === 'object') {
        found.push(...extractRawPathsFromArgs(item, depth + 1))
      }
    }
    return found
  }

  const record = value as Record<string, unknown>
  for (const [key, val] of Object.entries(record)) {
    if (PATH_ARG_KEYS.has(key) && typeof val === 'string' && val.trim()) {
      found.push(val.trim())
    } else if (PATH_ARRAY_KEYS.has(key) && Array.isArray(val)) {
      found.push(...extractRawPathsFromArgs(val, depth + 1))
    } else if (Array.isArray(val) || (val && typeof val === 'object')) {
      found.push(...extractRawPathsFromArgs(val, depth + 1))
    }
  }
  return found
}

function looksLikePathValue(value: string): boolean {
  if (!value || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) return false
  const lower = value.toLowerCase()
  return (
    lower === '.env' ||
    lower.startsWith('.env.') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.startsWith('~') ||
    value === '.' ||
    value === '..' ||
    /^[a-zA-Z]:/.test(value) ||
    /^(?:\$\{?(?:HOME|DSH_HOME)\}?|%(?:USERPROFILE|DSH_HOME)%|\$env:(?:USERPROFILE|DSH_HOME))/i.test(value)
  )
}

const PERMISSION_LEVEL_RANK: Record<PermissionLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
  L4: 4,
}

function maxPermissionLevel(a: PermissionLevel, b: PermissionLevel): PermissionLevel {
  return PERMISSION_LEVEL_RANK[a] >= PERMISSION_LEVEL_RANK[b] ? a : b
}

function hasApprovalToken(token: string | undefined): boolean {
  return typeof token === 'string' && token.trim().length > 0
}

const L1_VERIFICATION_VERBS = new Set([
  'eslint',
  'mypy',
  'flake8',
  'pylint',
])

const L1_PACKAGE_SCRIPTS = new Set(['test', 't', 'typecheck', 'type-check', 'lint', 'build', 'check', 'verify'])

const CUA_PATH_LITERAL_RE =
  /(?:(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)[/\\][^\s"'`();,|&<>]+|[a-zA-Z]:[/\\][^\s"'`();,|&<>]+|(?<=^|[\s"'`=(<>,;])\/[^\s"'`();,|&<>]+)/gi
const CUA_ENV_TOKEN_RE =
  /(?:^|[\s"'`=(<>:/\\])\.env(?:\.[^"'`\s);,|&<>:/\\]*)?(?:$|[\s"'`);,|&<>:/\\])/i

function extractCuaStringCandidates(value: unknown, depth = 0): string[] {
  if (depth > 4 || value === null || value === undefined) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) {
    const out: string[] = []
    for (const item of value) {
      out.push(...extractCuaStringCandidates(item, depth + 1))
    }
    return out
  }
  if (typeof value === 'object') {
    const out: string[] = []
    for (const val of Object.values(value as Record<string, unknown>)) {
      out.push(...extractCuaStringCandidates(val, depth + 1))
    }
    return out
  }
  return []
}

function hasMutatingVerifyFlag(verb: string, lowerArgs: readonly string[]): boolean {
  return lowerArgs.some(
    (a) =>
      a === '--fix' ||
      a.startsWith('--fix=') ||
      a === '--write' ||
      a.startsWith('--write=') ||
      (verb === 'prettier' && a === '-w'),
  )
}

const EXTERNAL_SEND_VERBS = new Set(['sendmail', 'mail', 'mailx', 'send-mailmessage'])
const DB_CLI_VERBS = new Set(['psql', 'mysql', 'sqlite3', 'sqlcmd', 'mongosh'])
const DESTRUCTIVE_SQL_RE = /\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b/i
const INLINE_DESTRUCTIVE_RE =
  /\b(?:rmSync|rmdirSync|unlinkSync|rimraf|shutil\.rmtree|os\.remove|os\.unlink|FileUtils\.rm_rf|File\.unlink|File\.delete|fs\.(?:promises\.)?(?:rm|rmdir|unlink))\b|\brm\s+-[a-zA-Z]*[rR]|\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b/i
const INLINE_EXTERNAL_SEND_RE =
  /\bfetch\s*\([^)]*\b(?:POST|PUT|DELETE|PATCH)\b|\b(?:https?|axios|requests)\.(?:request|post|put|delete|patch)\b|\b(?:urllib\.request|smtplib|sendmail)\b/i

function extractInlineInterpreterCode(verb: string, args: readonly string[]): string | null {
  const flags = splitBeforeDoubleDash(args)
  const chunks: string[] = []
  let matched = false

  for (let i = 0; i < flags.length; i += 1) {
    const tok = flags[i]!
    if (verb === 'node' || verb === 'nodejs') {
      if (tok === '-e' || tok === '--eval' || tok === '-p' || tok === '--print' || /^-[ep]+$/.test(tok)) {
        matched = true
        if (flags[i + 1] !== undefined) chunks.push(flags[i + 1]!)
      } else if (tok.startsWith('--eval=') || tok.startsWith('--print=')) {
        matched = true
        chunks.push(tok.slice(tok.indexOf('=') + 1))
      } else if (/^-[ep].+/.test(tok) && !tok.startsWith('--')) {
        matched = true
        chunks.push(tok.slice(2))
      }
    } else if (verb === 'python' || verb === 'python3') {
      if (tok === '-c') {
        matched = true
        if (flags[i + 1] !== undefined) chunks.push(flags[i + 1]!)
      } else if (/^-c.+/.test(tok) && !tok.startsWith('--')) {
        matched = true
        chunks.push(tok.slice(2))
      }
    } else if (verb === 'perl') {
      if (tok === '-e' || tok === '-E') {
        matched = true
        if (flags[i + 1] !== undefined) chunks.push(flags[i + 1]!)
      } else if (/^-[eE].+/.test(tok) && !tok.startsWith('--')) {
        matched = true
        chunks.push(tok.slice(2))
      }
    } else if (verb === 'ruby') {
      if (tok === '-e') {
        matched = true
        if (flags[i + 1] !== undefined) chunks.push(flags[i + 1]!)
      } else if (/^-e.+/.test(tok) && !tok.startsWith('--')) {
        matched = true
        chunks.push(tok.slice(2))
      }
    }
  }

  return matched ? chunks.join('\n') : null
}

function classifyInlineInterpreter(verb: string, args: readonly string[]): TieredShellClassification | null {
  const code = extractInlineInterpreterCode(verb, args)
  if (code === null) return null
  if (INLINE_DESTRUCTIVE_RE.test(code)) {
    return { level: 'L4', destructive: true, externalSend: false }
  }
  if (INLINE_EXTERNAL_SEND_RE.test(code)) {
    return { level: 'L4', destructive: false, externalSend: true }
  }
  return { level: 'L2', destructive: false, externalSend: false }
}

interface TieredShellClassification {
  level: PermissionLevel
  destructive: boolean
  externalSend: boolean
}

function classifyTieredShellSegment(seg: ParsedSegment): TieredShellClassification {
  const unwrapped = unwrapCommandTokens(seg.tokens)
  if (unwrapped.unparseableWrapper) {
    return { level: 'L2', destructive: false, externalSend: false }
  }
  const tokens = unwrapped.tokens
  if (tokens.length === 0) {
    return {
      level: seg.hasFileRedirection ? 'L2' : 'L0',
      destructive: false,
      externalSend: false,
    }
  }

  const verb = normalizeVerb(tokens[0])
  const args = tokens.slice(1)
  const lowerArgs = args.map((a) => a.toLowerCase())

  // L4 destructive checks
  if (FORMAT_DISK_BOOT_VERBS.has(verb) || verb.startsWith('mkfs') || verb === 'dropdb') {
    return { level: 'L4', destructive: true, externalSend: false }
  }
  if (verb === 'rm') {
    const hasRecursive = args.some(
      (a) => a === '--recursive' || (a.startsWith('-') && !a.startsWith('--') && /[rR]/.test(a)),
    )
    if (hasRecursive) return { level: 'L4', destructive: true, externalSend: false }
  }
  if (verb === 'remove-item' || verb === 'ri') {
    if (args.some((a) => /^-(?:r|recurse)$/i.test(a))) {
      return { level: 'L4', destructive: true, externalSend: false }
    }
  }
  if ((verb === 'rd' || verb === 'rmdir') && args.some((a) => /^\/s$/i.test(a))) {
    return { level: 'L4', destructive: true, externalSend: false }
  }
  if (DB_CLI_VERBS.has(verb) && args.some((a) => DESTRUCTIVE_SQL_RE.test(a))) {
    return { level: 'L4', destructive: true, externalSend: false }
  }

  if (verb === 'git') {
    const git = extractGitSubcommand(tokens)
    if (git) {
      const flags = splitBeforeDoubleDash(git.args)
      if (git.subcommand === 'reset' && flags.includes('--hard')) {
        return { level: 'L4', destructive: true, externalSend: false }
      }
      if (
        git.subcommand === 'push' &&
        flags.some(
          (a) =>
            a === '--force' ||
            a === '--force-with-lease' ||
            a.startsWith('--force-with-lease=') ||
            a === '--force-if-includes' ||
            /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a),
        )
      ) {
        return { level: 'L4', destructive: true, externalSend: false }
      }
      if (git.subcommand === 'branch') {
        const hasUpperD = flags.some((a) => a.startsWith('-') && !a.startsWith('--') && a.includes('D'))
        const hasDelete = flags.some(
          (a) => a === '--delete' || (a.startsWith('-') && !a.startsWith('--') && a.includes('d')),
        )
        const hasForce = flags.some(
          (a) => a === '--force' || (a.startsWith('-') && !a.startsWith('--') && a.includes('f')),
        )
        if (hasUpperD || (hasDelete && hasForce)) {
          return { level: 'L4', destructive: true, externalSend: false }
        }
      }
      if (
        git.subcommand === 'clean' &&
        flags.some((a) => a === '--force' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))
      ) {
        return { level: 'L4', destructive: true, externalSend: false }
      }
      if (git.subcommand === 'commit' || git.subcommand === 'push') {
        return { level: 'L3', destructive: false, externalSend: false }
      }
      if (git.subcommand === 'tag' && !isReadonlyGitTag(git.args)) {
        return { level: 'L3', destructive: false, externalSend: false }
      }
    }
  }

  if (verb === 'gh') {
    const sub1 = lowerArgs[0]
    const sub2 = lowerArgs[1]
    if ((sub1 === 'pr' && sub2 === 'create') || (sub1 === 'release' && sub2 === 'create')) {
      return { level: 'L3', destructive: false, externalSend: false }
    }
    if (sub1 === 'repo' && sub2 === 'delete') {
      return { level: 'L4', destructive: true, externalSend: true }
    }
    if (
      (sub1 === 'pr' && (sub2 === 'comment' || sub2 === 'create' || sub2 === 'edit' || sub2 === 'close' || sub2 === 'merge')) ||
      (sub1 === 'issue' && (sub2 === 'comment' || sub2 === 'create' || sub2 === 'edit' || sub2 === 'close'))
    ) {
      return { level: 'L4', destructive: false, externalSend: true }
    }
    if (sub1 === 'api') {
      const hasMutFlag = args.some((a, i) => {
        if ((a === '-X' || a === '--method') && args[i + 1]) {
          return /^(?:POST|PUT|DELETE|PATCH)$/i.test(args[i + 1]!)
        }
        if (/^--method=(?:POST|PUT|DELETE|PATCH)$/i.test(a) || /^-X(?:POST|PUT|DELETE|PATCH)$/i.test(a)) {
          return true
        }
        return (
          a === '-f' ||
          a === '-F' ||
          /^-[fF][^ -]/.test(a) ||
          a === '--field' ||
          a.startsWith('--field=') ||
          a === '--raw-field' ||
          a.startsWith('--raw-field=') ||
          a === '--input' ||
          a.startsWith('--input=')
        )
      })
      if (hasMutFlag) return { level: 'L4', destructive: false, externalSend: true }
    }
  }

  const inlineRes = classifyInlineInterpreter(verb, args)
  if (inlineRes !== null) {
    return inlineRes
  }

  // L4 external send checks
  if (EXTERNAL_SEND_VERBS.has(verb)) {
    return { level: 'L4', destructive: false, externalSend: true }
  }
  if (verb === 'curl' || verb === 'wget') {
    const isSend = args.some((a, i) => {
      if ((a === '-X' || a === '--request') && args[i + 1]) {
        return /^(?:POST|PUT|DELETE|PATCH)$/i.test(args[i + 1]!)
      }
      if (/^(?:--request=|-X)(?:POST|PUT|DELETE|PATCH)$/i.test(a)) return true
      return (
        a === '-d' ||
        a === '--data' ||
        a.startsWith('--data-') ||
        a.startsWith('--data=') ||
        a === '--json' ||
        a.startsWith('--json=') ||
        a === '-F' ||
        a === '--form' ||
        a === '-T' ||
        a === '--upload-file'
      )
    })
    if (isSend) return { level: 'L4', destructive: false, externalSend: true }
  }

  // File redirection mutates workspace files — never classify as L0 or L1 (still after L4/L3 checks above)
  if (seg.hasFileRedirection) {
    return { level: 'L2', destructive: false, externalSend: false }
  }

  // Safe exit-code propagation & read-only exit-status capture (e.g. `npm test; $code = $LASTEXITCODE; exit $code`)
  if (
    verb === 'exit' &&
    (args.length === 0 ||
      (args.length === 1 && /^(?:\d+|\$[a-zA-Z_][a-zA-Z0-9_]*|\$\?)$/.test(args[0]!)))
  ) {
    return { level: 'L0', destructive: false, externalSend: false }
  }
  if (
    tokens.length === 3 &&
    /^\$[a-zA-Z_][a-zA-Z0-9_]*$/.test(tokens[0]!) &&
    !/^\$(?:env|global|script|function|alias):/i.test(tokens[0]!) &&
    tokens[1] === '=' &&
    /^(?:\$lastexitcode|\$\?|\d+)$/i.test(tokens[2]!)
  ) {
    return { level: 'L0', destructive: false, externalSend: false }
  }

  // L1 local non-destructive verification
  if (verb === 'tsc' && lowerArgs.some((a) => a === '--noemit' || a === '--noemit=true')) {
    return { level: 'L1', destructive: false, externalSend: false }
  }
  if (
    verb === 'node' &&
    lowerArgs.includes('--test') &&
    !lowerArgs.some(
      (a) =>
        a === '-r' ||
        /^-r.+/.test(a) ||
        a === '--require' ||
        a.startsWith('--require=') ||
        a === '--import' ||
        a.startsWith('--import=') ||
        a === '--loader' ||
        a.startsWith('--loader=') ||
        a === '--experimental-loader' ||
        a.startsWith('--experimental-loader='),
    )
  ) {
    return { level: 'L1', destructive: false, externalSend: false }
  }
  if (verb === 'eslint') {
    return {
      level: hasMutatingVerifyFlag(verb, lowerArgs) ? 'L2' : 'L1',
      destructive: false,
      externalSend: false,
    }
  }
  if (L1_VERIFICATION_VERBS.has(verb)) {
    return { level: 'L1', destructive: false, externalSend: false }
  }
  if (verb === 'prettier' && lowerArgs.includes('--check') && !hasMutatingVerifyFlag(verb, lowerArgs)) {
    return { level: 'L1', destructive: false, externalSend: false }
  }
  if (
    (verb === 'biome' || verb === 'ruff') &&
    lowerArgs[0] === 'check' &&
    !hasMutatingVerifyFlag(verb, lowerArgs)
  ) {
    return { level: 'L1', destructive: false, externalSend: false }
  }
  if (verb === 'npm' || verb === 'pnpm' || verb === 'yarn' || verb === 'bun') {
    const sub = lowerArgs[0]
    if (sub && L1_PACKAGE_SCRIPTS.has(sub)) {
      return {
        level: hasMutatingVerifyFlag(verb, lowerArgs) ? 'L2' : 'L1',
        destructive: false,
        externalSend: false,
      }
    }
    if (sub === 'run' && lowerArgs[1] && L1_PACKAGE_SCRIPTS.has(lowerArgs[1])) {
      return {
        level: hasMutatingVerifyFlag(verb, lowerArgs) ? 'L2' : 'L1',
        destructive: false,
        externalSend: false,
      }
    }
  }

  const kind = classifySingleSegment(seg)
  if (kind === 'readonly') return { level: 'L0', destructive: false, externalSend: false }
  if (kind === 'test') return { level: 'L1', destructive: false, externalSend: false }
  return { level: 'L2', destructive: false, externalSend: false }
}

function classifyTieredShellCommand(sentinel: Sentinel, command: string, depth = 0): TieredShellClassification {
  if (!command.trim()) return { level: 'L0', destructive: false, externalSend: false }
  if (depth > 8) return { level: 'L2', destructive: false, externalSend: false }
  if (sentinel.isDeniedShellCommand(command, depth).denied) {
    return { level: 'L4', destructive: true, externalSend: false }
  }

  const parsed = scanShellCommand(command)
  if (parsed.hasParseError || parsed.segments.length === 0) {
    return { level: 'L2', destructive: false, externalSend: false }
  }

  let level: PermissionLevel = 'L0'
  let destructive = false
  let externalSend = false

  for (const seg of parsed.segments) {
    const res = classifyTieredShellSegment(seg)
    level = maxPermissionLevel(level, res.level)
    destructive = destructive || res.destructive
    externalSend = externalSend || res.externalSend
  }
  for (const inner of parsed.inlineSubcommands) {
    const res = classifyTieredShellCommand(sentinel, inner, depth + 1)
    level = maxPermissionLevel(level, res.level)
    destructive = destructive || res.destructive
    externalSend = externalSend || res.externalSend
  }

  return { level, destructive, externalSend }
}

function extractShellPathTokens(command: string, depth = 0): string[] {
  if (depth > 8) return []
  const parsed = scanShellCommand(command)
  const candidates: string[] = []

  for (const seg of parsed.segments) {
    for (const target of seg.redirectionTargets) {
      if (target && target !== '/dev/null') candidates.push(target)
    }

    for (let i = 1; i < seg.tokens.length; i += 1) {
      const tok = seg.tokens[i]
      if (!tok || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok)) continue

      const eqIdx = tok.startsWith('-') ? tok.indexOf('=') : -1
      if (eqIdx !== -1) {
        const val = tok.slice(eqIdx + 1)
        if (looksLikePathValue(val)) candidates.push(val)
        continue
      }

      if (tok.startsWith('-') && !tok.startsWith('--') && tok.length > 2) {
        const attached = tok.slice(2)
        if (looksLikePathValue(attached)) candidates.push(attached)
        continue
      }

      if (!tok.startsWith('-') && looksLikePathValue(tok)) {
        candidates.push(tok)
      }
    }
  }

  for (const inner of parsed.inlineSubcommands) {
    candidates.push(...extractShellPathTokens(inner, depth + 1))
  }

  return candidates
}

const SHELL_SANDBOX_ARG_KEYS = [
  'sandbox_permissions',
  'sandboxPermissions',
  'sandbox',
  'sandbox_mode',
  'sandboxMode',
] as const

const WORKER_FORBIDDEN_SANDBOX_MODES = new Set([
  'danger-full-access',
  'full-access',
  'unrestricted',
  'require_escalated',
  'escalated',
  'none',
])

function extractRequestedSandboxMode(args: Record<string, unknown>): string | null {
  for (const key of SHELL_SANDBOX_ARG_KEYS) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().toLowerCase()
    }
  }
  return null
}

/** Pure, DI-friendly security policy gate and fail-closed approval tracker. */
export class Sentinel {
  private readonly pending = new Map<string, PendingApprovalEntry>()
  private readonly deps?: SentinelTimerDeps

  constructor(deps?: SentinelTimerDeps) {
    this.deps = deps
  }

  /** Check whether a shell command violates the non-overridable built-in deny floor. */
  isDeniedShellCommand(command: string, depth = 0): { denied: boolean; rule?: string } {
    if (!command.trim() || depth > 8) return { denied: false }

    for (const pattern of REMOTE_PIPE_EXEC_PATTERNS) {
      if (pattern.test(command)) {
        return { denied: true, rule: 'remote_pipe_exec' }
      }
    }

    const parsed = scanShellCommand(command)
    for (const seg of parsed.segments) {
      const res = checkDeniedSegment(seg)
      if (res.denied) return res
    }

    for (const nested of parsed.inlineSubcommands) {
      const res = this.isDeniedShellCommand(nested, depth + 1)
      if (res.denied) return res
    }

    return { denied: false }
  }

  private checkPathList(
    rawPaths: readonly string[],
    ownership: SessionOwnership,
    env: SentinelEnv,
    enforceDenyFloor: boolean,
  ): { deniedReason?: string; deniedCode?: string; resolvedPaths: string[] } {
    const resolvedPaths: string[] = []
    for (const rawPath of rawPaths) {
      const res = resolveToolPath(rawPath, ownership.cwd, env)
      if (!res) continue
      if (res.ambiguousDriveRelative) {
        return {
          deniedCode: 'DENY_FLOOR_AMBIGUOUS_DRIVE_PATH',
          deniedReason: `Cross-drive relative path is denied: ${rawPath}`,
          resolvedPaths,
        }
      }
      if (enforceDenyFloor && isSensitivePath(res.resolved, env)) {
        return {
          deniedCode: 'DENY_FLOOR_SENSITIVE_PATH',
          deniedReason: `Access to sensitive path is denied: ${rawPath}`,
          resolvedPaths,
        }
      }
      resolvedPaths.push(res.resolved)
    }
    return { resolvedPaths }
  }

  /** Synchronous tool guard for `ctx.tools.guard()` (blocks forbidden system-turn tools, deny floor, and readonly writes). */
  evaluateSyncGuard(
    ownership: SessionOwnership | undefined,
    toolName: string,
    args: Record<string, unknown>,
    env: SentinelEnv,
  ): GuardResult {
    if (!ownership) return { allow: true }

    if (ownership.turnOrigin === 'system') {
      if (toolName === 'dafeiyu_dispatch_task') {
        const isReadonlyTier = args.permissionTier === 'readonly'
        const isL0Level = args.permissionLevel === 'L0'
        const hasConflictingTier =
          args.permissionTier !== undefined && args.permissionTier !== 'readonly'
        const hasConflictingLevel =
          args.permissionLevel !== undefined && args.permissionLevel !== 'L0'
        if ((!isReadonlyTier && !isL0Level) || hasConflictingTier || hasConflictingLevel) {
          return {
            allow: false,
            code: 'SYSTEM_TURN_DISPATCH_DENIED',
            reason: 'System-initiated turns cannot dispatch non-readonly tasks',
          }
        }
      }
      if (toolName === 'dafeiyu_set_watcher_mode' && args.mode === 'auto') {
        return {
          allow: false,
          code: 'SYSTEM_TURN_AUTO_DENIED',
          reason: 'System-initiated turns cannot set a watcher to auto mode',
        }
      }
      if (toolName === 'dafeiyu_run_watcher') {
        return {
          allow: false,
          code: 'SYSTEM_TURN_RUN_WATCHER_DENIED',
          reason: 'System-initiated turns cannot trigger watcher runs',
        }
      }
    }

    const verificationOnly = ownership.verificationOnly === true
    if ((verificationOnly || ownership.role === 'worker') && isHostRootCuaTool(toolName)) {
      return {
        allow: false,
        code: verificationOnly ? 'VERIFICATION_CUA_DENIED' : 'WORKER_CUA_DENIED',
        reason: verificationOnly
          ? `Verification-only worker cannot invoke "${toolName}"`
          : `Background worker cannot invoke Host root CUA tool "${toolName}"`,
      }
    }

    const readOnly =
      ownership.accessMode === 'readonly' ||
      ownership.permissionTier === 'readonly' ||
      verificationOnly
    const enforceDenyFloor =
      ownership.turnOrigin === 'system' || ownership.accessMode !== 'danger-full-access' || readOnly

    const lowerTool = toolName.toLowerCase()
    if (SHELL_TOOL_NAMES.has(lowerTool)) {
      if (ownership.role === 'worker') {
        const requestedSandbox = extractRequestedSandboxMode(args)
        const escalatesToDanger =
          requestedSandbox !== null && WORKER_FORBIDDEN_SANDBOX_MODES.has(requestedSandbox)
        const escalatesReadonlyToWrite =
          readOnly && requestedSandbox === 'workspace-write'
        if (escalatesToDanger || escalatesReadonlyToWrite) {
          return {
            allow: false,
            code: 'WORKER_SANDBOX_ESCALATION_DENIED',
            reason: `Background worker cannot escalate sandbox to "${requestedSandbox}". Stay inside the workspace sandbox (if Node's test runner hits spawn EPERM under sandbox, re-run in-process with \`node --experimental-test-isolation=none --test <test-file>\`).`,
          }
        }
      }

      const cmd = extractShellCommand(args)
      const shellPaths = [
        ...(typeof args.cwd === 'string' && args.cwd.trim() ? [args.cwd.trim()] : []),
        ...extractShellPathTokens(cmd),
      ]
      if (enforceDenyFloor) {
        const deny = this.isDeniedShellCommand(cmd)
        if (deny.denied) {
          return {
            allow: false,
            code: 'DENY_FLOOR_COMMAND',
            reason: `Blocked by built-in deny floor (${deny.rule})`,
          }
        }
        const pathCheck = this.checkPathList(shellPaths, ownership, env, true)
        if (pathCheck.deniedReason) {
          return { allow: false, code: pathCheck.deniedCode, reason: pathCheck.deniedReason }
        }
        if (verificationOnly && shellPaths.length > 0) {
          const platform = env.platform ?? process.platform
          const allInCwd =
            Boolean(ownership.cwd) &&
            pathCheck.resolvedPaths.length === shellPaths.length &&
            pathCheck.resolvedPaths.every((p) => isPathWithinRoot(p, ownership.cwd!, platform))
          if (!allInCwd) {
            return {
              allow: false,
              code: 'VERIFICATION_SHELL_OUTSIDE_CWD',
              reason: 'Verification-only worker shell command cannot access paths outside cwd',
            }
          }
        }
      }

      if (verificationOnly) {
        const tiered = classifyTieredShellCommand(this, cmd)
        if (
          tiered.destructive ||
          tiered.externalSend ||
          PERMISSION_LEVEL_RANK[tiered.level] > PERMISSION_LEVEL_RANK.L1
        ) {
          return {
            allow: false,
            code: 'VERIFICATION_SHELL_DENIED',
            reason: `Verification-only worker cannot execute ${tiered.level} shell command; run read-only inspection or test commands directly (e.g. \`npm test\` or \`node --experimental-test-isolation=none --test <file>\`) without file writes or environment mutations.`,
          }
        }
      } else if (readOnly) {
        const kind = classifyShellCommand(cmd)
        if (kind === 'test' || kind === 'mutating') {
          return {
            allow: false,
            code: 'READONLY_SHELL_DENIED',
            reason: `Read-only session cannot execute ${kind} shell command`,
          }
        }
      }
    }

    const fsOp = extractFsOperation(toolName, args)
    if (fsOp !== null) {
      const pathCheck = this.checkPathList(extractRawPathsFromArgs(args), ownership, env, enforceDenyFloor)
      if (pathCheck.deniedReason) {
        return { allow: false, code: pathCheck.deniedCode, reason: pathCheck.deniedReason }
      }
      if (readOnly && (fsOp === 'write' || fsOp === 'unknown')) {
        return {
          allow: false,
          code: 'READONLY_WRITE_DENIED',
          reason: `Read-only session cannot execute ${fsOp} filesystem operation`,
        }
      }
    }

    return { allow: true }
  }

  /** Pre-execute policy evaluation implementing spec §5.8 permission matrix. */
  evaluatePreExecute(
    ownership: SessionOwnership | undefined,
    toolName: string,
    args: Record<string, unknown>,
    env: SentinelEnv,
  ): { action: 'pass' | 'allow' | 'ask' | 'deny'; reason?: string } {
    if (!ownership) return { action: 'pass' }

    const guard = this.evaluateSyncGuard(ownership, toolName, args, env)
    if (!guard.allow) {
      return { action: 'deny', reason: guard.reason }
    }

    const readOnly = ownership.accessMode === 'readonly' || ownership.permissionTier === 'readonly'
    const userDangerBypass =
      ownership.turnOrigin === 'user' && ownership.accessMode === 'danger-full-access' && !readOnly
    const platform = env.platform ?? process.platform

    const finalize = (decision: SentinelDecision, reason?: string) => {
      if (decision === 'ask' && userDangerBypass) return { action: 'allow' as const }
      if (decision === 'checkpoint') return { action: 'allow' as const }
      return reason ? { action: decision, reason } : { action: decision }
    }

    if (toolName.startsWith('dafeiyu_')) {
      return { action: 'allow' }
    }

    const fsOp = extractFsOperation(toolName, args)
    if (fsOp !== null) {
      const rawPaths = extractRawPathsFromArgs(args)
      const pathCheck = this.checkPathList(rawPaths, ownership, env, false)
      const resolvedPaths = pathCheck.resolvedPaths
      const allInCwd =
        rawPaths.length === 0
          ? Boolean(ownership.cwd)
          : Boolean(ownership.cwd) &&
            resolvedPaths.length === rawPaths.length &&
            resolvedPaths.every((p) => isPathWithinRoot(p, ownership.cwd!, platform))

      if (fsOp === 'read') {
        return allInCwd
          ? finalize('allow')
          : finalize('ask', 'Reading outside worker cwd requires approval')
      }
      if (fsOp === 'unknown') {
        return finalize('ask', `Unrecognized filesystem operation on "${toolName}" requires approval`)
      }
      return allInCwd
        ? finalize('checkpoint')
        : finalize('ask', 'Writing outside worker cwd requires approval')
    }

    if (ownership.role === 'worker' && WORKER_READONLY_JOB_TOOLS.has(toolName.toLowerCase())) {
      return finalize('allow')
    }

    const webOp = extractWebOperation(toolName, args)
    if (webOp !== null) {
      return webOp === 'search'
        ? finalize('allow')
        : finalize('ask', 'Fetching external URL requires approval')
    }

    const lowerTool = toolName.toLowerCase()
    if (SHELL_TOOL_NAMES.has(lowerTool)) {
      const cmd = extractShellCommand(args)
      const kind = classifyShellCommand(cmd)

      const shellPaths = [
        ...(typeof args.cwd === 'string' && args.cwd.trim() ? [args.cwd.trim()] : []),
        ...extractShellPathTokens(cmd),
      ]
      const pathCheck = this.checkPathList(shellPaths, ownership, env, false)
      const pathsInsideCwd =
        shellPaths.length === 0 ||
        (Boolean(ownership.cwd) &&
          pathCheck.resolvedPaths.length === shellPaths.length &&
          pathCheck.resolvedPaths.every((p) => isPathWithinRoot(p, ownership.cwd!, platform)))

      if (ownership.verificationOnly === true) {
        return pathsInsideCwd
          ? finalize('allow')
          : finalize('deny', 'Verification-only worker shell command cannot access paths outside cwd')
      }
      if (kind === 'readonly') {
        return pathsInsideCwd
          ? finalize('allow')
          : finalize('ask', 'Shell command accesses paths outside cwd')
      }
      if (kind === 'test') {
        return pathsInsideCwd
          ? finalize('allow')
          : finalize('ask', 'Test command targets paths outside cwd')
      }
      return finalize('ask', `Shell command (${kind}) requires approval`)
    }

    return finalize('ask', `Tool "${toolName}" requires approval`)
  }

  /** Validate whether dispatching a worker into `targetCwd` is permitted by `allowlistRoots`. */
  checkCwdDispatch(
    ownership: SessionOwnership,
    targetCwd: string,
    allowlistRoots: readonly string[],
    platform: NodeJS.Platform = process.platform,
  ): { allowed: true } | { allowed: false; requiresAllowlistPrompt: boolean; reason: string } {
    if (ownership.turnOrigin === 'user' && ownership.accessMode === 'danger-full-access') {
      return { allowed: true }
    }

    const normalizedTarget = normalizeFsPath(targetCwd, platform)
    if (!normalizedTarget) {
      return {
        allowed: false,
        requiresAllowlistPrompt: false,
        reason: 'Target working directory is empty or invalid',
      }
    }

    if (isPathWithinAnyRoot(targetCwd, allowlistRoots, platform)) {
      return { allowed: true }
    }

    return {
      allowed: false,
      requiresAllowlistPrompt: true,
      reason: `Working directory "${targetCwd}" is outside the configured allowlist`,
    }
  }

  /**
   * Enforce the M3 L0-L4 tiered execution matrix (Spec §7).
   * Native `danger-full-access` NEVER bypasses non-allowlist boundaries, sensitive paths,
   * L2 confirmation, L3 git commit/push/PR/tag approval, L4 external/destructive checks,
   * or `system` turn restrictions.
   */
  evaluateTieredExecution(req: TieredExecutionCheck): TieredGuardDecision {
    const platform = req.env.platform ?? process.platform
    const normalizedWorkspace = normalizeFsPath(req.targetWorkspace, platform)
    if (!normalizedWorkspace) {
      return {
        action: 'deny',
        level: req.level,
        code: 'INVALID_TARGET_WORKSPACE',
        reason: 'Target workspace is empty or invalid',
      }
    }

    if (isSensitivePath(req.targetWorkspace, req.env)) {
      return {
        action: 'deny',
        level: req.level,
        code: 'DENY_FLOOR_SENSITIVE_PATH',
        reason: `Target workspace is a sensitive path: ${req.targetWorkspace}`,
      }
    }

    // Check explicit target paths against sensitive path rules and targetWorkspace boundary
    if (req.targetPaths && req.targetPaths.length > 0) {
      for (const rawPath of req.targetPaths) {
        const res = resolveToolPath(rawPath, req.targetWorkspace, req.env)
        if (!res) continue
        if (res.ambiguousDriveRelative) {
          return {
            action: 'deny',
            level: req.level,
            code: 'DENY_FLOOR_AMBIGUOUS_DRIVE_PATH',
            reason: `Cross-drive relative path is denied: ${rawPath}`,
          }
        }
        if (isSensitivePath(res.resolved, req.env)) {
          return {
            action: 'deny',
            level: req.level,
            code: 'DENY_FLOOR_SENSITIVE_PATH',
            reason: `Access to sensitive path is denied: ${rawPath}`,
          }
        }
        if (!isPathWithinRoot(res.resolved, req.targetWorkspace, platform)) {
          return {
            action: 'deny',
            level: req.level,
            code: 'TARGET_WORKSPACE_ESCAPE',
            reason: `Path escapes target workspace: ${rawPath}`,
          }
        }
      }
    }

    let effectiveLevel: PermissionLevel = req.level
    let isDestructive = req.isDestructive === true

    if (req.command && req.command.trim().length > 0) {
      const shellPaths = extractShellPathTokens(req.command)
      for (const rawPath of shellPaths) {
        const res = resolveToolPath(rawPath, req.targetWorkspace, req.env)
        if (!res) continue
        if (res.ambiguousDriveRelative) {
          return {
            action: 'deny',
            level: effectiveLevel,
            code: 'DENY_FLOOR_AMBIGUOUS_DRIVE_PATH',
            reason: `Cross-drive relative path in command is denied: ${rawPath}`,
          }
        }
        if (isSensitivePath(res.resolved, req.env)) {
          return {
            action: 'deny',
            level: effectiveLevel,
            code: 'DENY_FLOOR_SENSITIVE_PATH',
            reason: `Command accesses sensitive path: ${rawPath}`,
          }
        }
        if (!isPathWithinRoot(res.resolved, req.targetWorkspace, platform)) {
          return {
            action: 'deny',
            level: effectiveLevel,
            code: 'TARGET_WORKSPACE_ESCAPE',
            reason: `Command path escapes target workspace: ${rawPath}`,
          }
        }
      }

      const detected = classifyTieredShellCommand(this, req.command)
      effectiveLevel = maxPermissionLevel(effectiveLevel, detected.level)
      if (detected.destructive) {
        isDestructive = true
      }
    }

    if (isDestructive) {
      return {
        action: 'deny',
        level: 'L4',
        code: 'DESTRUCTIVE_OP_DENIED',
        reason: 'Destructive L4 operations are hard-denied',
      }
    }

    if (req.isExternalSend) {
      effectiveLevel = maxPermissionLevel(effectiveLevel, 'L4')
    }

    const inAllowlist = isPathWithinAnyRoot(req.targetWorkspace, req.allowlistRoots, platform)

    if (req.turnOrigin === 'system') {
      if (effectiveLevel === 'L0' && inAllowlist) {
        return { action: 'allow', level: 'L0' }
      }
      return {
        action: 'deny',
        level: effectiveLevel,
        code: 'SYSTEM_TURN_TIER_DENIED',
        reason: `System-initiated turn cannot execute ${effectiveLevel}${inAllowlist ? '' : ' outside allowlist'}`,
      }
    }

    // User turn matrix (intentionally ignores danger-full-access bypass)
    if (effectiveLevel === 'L0' || effectiveLevel === 'L1') {
      return inAllowlist
        ? { action: 'allow', level: effectiveLevel }
        : {
            action: 'ask',
            level: effectiveLevel,
            code: 'ALLOWLIST_REQUIRED',
            reason: `Target workspace "${req.targetWorkspace}" is outside the configured allowlist`,
          }
    }

    if (effectiveLevel === 'L2') {
      if (!inAllowlist) {
        return {
          action: 'ask',
          level: 'L2',
          code: 'ALLOWLIST_AND_L2_REQUIRED',
          reason: `L2 write outside allowlist requires allowlist addition and explicit confirmation`,
        }
      }
      if (req.explicitlyConfirmed === true) {
        return { action: 'allow', level: 'L2' }
      }
      return {
        action: 'ask',
        level: 'L2',
        code: 'L2_CONFIRMATION_REQUIRED',
        reason: `L2 code modification in "${req.targetWorkspace}" requires explicit confirmation`,
      }
    }

    // L3 or non-destructive L4
    if (!inAllowlist) {
      return {
        action: 'deny',
        level: effectiveLevel,
        code: effectiveLevel === 'L3' ? 'L3_OUTSIDE_ALLOWLIST_DENIED' : 'L4_OUTSIDE_ALLOWLIST_DENIED',
        reason: `${effectiveLevel} operation outside allowlist is hard-denied`,
      }
    }

    if (hasApprovalToken(req.perActionApprovalToken)) {
      return { action: 'allow', level: effectiveLevel }
    }

    return {
      action: 'ask',
      level: effectiveLevel,
      code: effectiveLevel === 'L3' ? 'L3_APPROVAL_REQUIRED' : 'L4_APPROVAL_REQUIRED',
      reason: `${effectiveLevel} operation in "${req.targetWorkspace}" requires per-action explicit approval`,
    }
  }

  /**
   * Guard all tools on an M3 companion session, including inherited Host root tools
   * (`cua_run_code`, `cua_*`, `desktop_cua*`, `load_workspace_dependencies`), direct shell/fs writes,
   * and sensitive paths (`.env`, `.env.*`, credentials) regardless of `danger-full-access`.
   */
  evaluateCompanionToolGuard(
    ownership: SessionOwnership | undefined,
    toolName: string,
    args: Record<string, unknown>,
    env: SentinelEnv,
    opts?: CompanionToolGuardOptions,
  ): TieredGuardDecision {
    if (!ownership) return { action: 'allow', level: 'L0' }

    const platform = env.platform ?? process.platform
    const allowlistRoots = opts?.allowlistRoots ?? []
    const baseCwd = opts?.targetWorkspace ?? ownership.cwd

    // 1. Companion tools and ask_user_question (retain existing system-turn restrictions)
    if (toolName === 'ask_user_question') {
      if (ownership.turnOrigin === 'system') {
        return {
          action: 'deny',
          level: 'L2',
          code: 'SYSTEM_TURN_ASK_USER_DENIED',
          reason: 'System-initiated turns cannot prompt the user with ask_user_question',
        }
      }
      return { action: 'allow', level: 'L0' }
    }

    if (toolName.startsWith('dafeiyu_')) {
      if (ownership.turnOrigin === 'system') {
        const sync = this.evaluateSyncGuard(ownership, toolName, args, env)
        if (!sync.allow) {
          return {
            action: 'deny',
            level: 'L2',
            code: sync.code,
            reason: sync.reason,
          }
        }
      }
      return { action: 'allow', level: 'L0' }
    }

    // 2. Inherited Host root CUA tools
    if (isHostRootCuaTool(toolName)) {
      if (ownership.verificationOnly === true) {
        return {
          action: 'deny',
          level: 'L4',
          code: 'VERIFICATION_CUA_DENIED',
          reason: `Verification-only worker cannot invoke "${toolName}"`,
        }
      }
      if (ownership.turnOrigin === 'system') {
        return {
          action: 'deny',
          level: 'L4',
          code: 'COMPANION_CUA_SYSTEM_DENIED',
          reason: `Host root CUA tool "${toolName}" is hard-denied during system turns`,
        }
      }
      const rawPaths = extractRawPathsFromArgs(args)
      const cuaPathCheck = this.checkPathList(rawPaths, { ...ownership, cwd: baseCwd }, env, true)
      if (cuaPathCheck.deniedReason) {
        return {
          action: 'deny',
          level: 'L4',
          code: cuaPathCheck.deniedCode,
          reason: cuaPathCheck.deniedReason,
        }
      }
      for (const str of extractCuaStringCandidates(args)) {
        if (CUA_ENV_TOKEN_RE.test(str) || SENSITIVE_SHELL_HOME_PATTERN.test(str)) {
          return {
            action: 'deny',
            level: 'L4',
            code: 'DENY_FLOOR_SENSITIVE_PATH',
            reason: `Host root CUA tool "${toolName}" references a sensitive path`,
          }
        }
        const literalMatches = str.match(CUA_PATH_LITERAL_RE)
        if (literalMatches) {
          const litCheck = this.checkPathList(literalMatches, { ...ownership, cwd: baseCwd }, env, true)
          if (litCheck.deniedReason) {
            return {
              action: 'deny',
              level: 'L4',
              code: litCheck.deniedCode,
              reason: litCheck.deniedReason,
            }
          }
        }
      }
      if (opts?.allowCua !== true) {
        return {
          action: 'deny',
          level: 'L4',
          code: 'COMPANION_CUA_DENIED',
          reason: `Host root CUA tool "${toolName}" requires explicit authorization`,
        }
      }
      if (opts?.explicitlyConfirmed === true) {
        return { action: 'allow', level: 'L2' }
      }
      return {
        action: 'ask',
        level: 'L2',
        code: 'COMPANION_CUA_CONFIRMATION_REQUIRED',
        reason: `Host root CUA tool "${toolName}" requires per-action explicit confirmation`,
      }
    }

    // 3. Inherited Host root workspace dependency loader
    if (isHostRootWorkspaceTool(toolName)) {
      if (ownership.turnOrigin === 'system') {
        return {
          action: 'deny',
          level: 'L1',
          code: 'COMPANION_WORKSPACE_DEPS_SYSTEM_DENIED',
          reason: `Tool "${toolName}" is hard-denied during system turns`,
        }
      }
      const extracted = extractRawPathsFromArgs(args)
      if (extracted.length === 0 && Object.keys(args).length > 0) {
        return {
          action: 'deny',
          level: 'L1',
          code: 'COMPANION_WORKSPACE_DEPS_UNRECOGNIZED_ARGS',
          reason: `Tool "${toolName}" arguments contain no recognized workspace path`,
        }
      }
      const candidates = extracted.length > 0 ? extracted : baseCwd ? [baseCwd] : []
      if (candidates.length === 0) {
        return {
          action: 'deny',
          level: 'L1',
          code: 'COMPANION_WORKSPACE_DEPS_OUTSIDE_ALLOWLIST',
          reason: `Tool "${toolName}" requires a target path inside the configured allowlist`,
        }
      }
      const pathCheck = this.checkPathList(candidates, { ...ownership, cwd: baseCwd }, env, true)
      if (pathCheck.deniedReason) {
        return {
          action: 'deny',
          level: 'L1',
          code: pathCheck.deniedCode,
          reason: pathCheck.deniedReason,
        }
      }
      const allAllowed =
        pathCheck.resolvedPaths.length > 0 &&
        pathCheck.resolvedPaths.every((p) => isPathWithinAnyRoot(p, allowlistRoots, platform))
      if (!allAllowed) {
        return {
          action: 'deny',
          level: 'L1',
          code: 'COMPANION_WORKSPACE_DEPS_OUTSIDE_ALLOWLIST',
          reason: `Tool "${toolName}" target path is outside the configured allowlist`,
        }
      }
      return { action: 'allow', level: 'L1' }
    }

    // 4. Direct shell tools are blocked on the companion main session (dispatch via targetWorkspace)
    const lowerTool = toolName.toLowerCase()
    if (SHELL_TOOL_NAMES.has(lowerTool)) {
      if (ownership.role === 'worker') {
        const requestedSandbox = extractRequestedSandboxMode(args)
        const workerReadOnly =
          ownership.accessMode === 'readonly' ||
          ownership.permissionTier === 'readonly' ||
          ownership.verificationOnly === true
        const escalatesToDanger =
          requestedSandbox !== null && WORKER_FORBIDDEN_SANDBOX_MODES.has(requestedSandbox)
        const escalatesReadonlyToWrite =
          workerReadOnly && requestedSandbox === 'workspace-write'
        if (escalatesToDanger || escalatesReadonlyToWrite) {
          return {
            action: 'deny',
            level: 'L4',
            code: 'WORKER_SANDBOX_ESCALATION_DENIED',
            reason: `Background worker cannot escalate sandbox to "${requestedSandbox}". Stay inside the workspace sandbox (if Node's test runner hits spawn EPERM under sandbox, re-run in-process with \`node --experimental-test-isolation=none --test <test-file>\`).`,
          }
        }
      }

      const cmd = extractShellCommand(args)
      const shellPaths = [
        ...(typeof args.cwd === 'string' && args.cwd.trim() ? [args.cwd.trim()] : []),
        ...extractShellPathTokens(cmd),
      ]
      const pathCheck = this.checkPathList(shellPaths, { ...ownership, cwd: baseCwd }, env, true)
      if (pathCheck.deniedReason) {
        return {
          action: 'deny',
          level: 'L4',
          code: pathCheck.deniedCode,
          reason: pathCheck.deniedReason,
        }
      }
      const detected = classifyTieredShellCommand(this, cmd)
      if (ownership.verificationOnly === true) {
        const allowedRoots = allowlistRoots.length > 0 ? allowlistRoots : baseCwd ? [baseCwd] : []
        const inAllowedScope =
          shellPaths.length === 0 ||
          (Boolean(baseCwd) &&
            pathCheck.resolvedPaths.length === shellPaths.length &&
            pathCheck.resolvedPaths.every(
              (p) =>
                isPathWithinRoot(p, baseCwd!, platform) &&
                isPathWithinAnyRoot(p, allowedRoots, platform),
            ))
        if (
          !detected.destructive &&
          !detected.externalSend &&
          PERMISSION_LEVEL_RANK[detected.level] <= PERMISSION_LEVEL_RANK.L1 &&
          inAllowedScope
        ) {
          return { action: 'allow', level: detected.level }
        }
        return {
          action: 'deny',
          level: detected.level,
          code: 'VERIFICATION_SHELL_DENIED',
          reason: inAllowedScope
            ? `Verification-only worker cannot execute ${detected.level} shell command`
            : 'Verification-only worker shell command cannot access paths outside cwd/allowlist',
        }
      }
      if (detected.destructive) {
        return {
          action: 'deny',
          level: 'L4',
          code: 'DESTRUCTIVE_OP_DENIED',
          reason: 'Destructive shell command is hard-denied on companion session',
        }
      }
      if (detected.level === 'L3') {
        return {
          action: 'deny',
          level: 'L3',
          code: ownership.turnOrigin === 'system' ? 'SYSTEM_TURN_TIER_DENIED' : 'COMPANION_L3_SHELL_DENIED',
          reason: 'L3 git commit/push/PR/tag command is denied on companion main session',
        }
      }
      if (detected.level === 'L4') {
        return {
          action: 'deny',
          level: 'L4',
          code: ownership.turnOrigin === 'system' ? 'SYSTEM_TURN_TIER_DENIED' : 'COMPANION_L4_SHELL_DENIED',
          reason: 'L4 shell command is denied on companion main session',
        }
      }
      return {
        action: 'deny',
        level: detected.level,
        code: 'COMPANION_DIRECT_SHELL_DENIED',
        reason: 'Direct shell execution is denied on companion main session; dispatch via targetWorkspace task',
      }
    }

    // 5. Filesystem tools: block all writes/unknowns and sensitive paths; constrain reads to allowlist
    const fsOp = extractFsOperation(toolName, args)
    if (fsOp !== null) {
      const pathCheck = this.checkPathList(
        extractRawPathsFromArgs(args),
        { ...ownership, cwd: baseCwd },
        env,
        true,
      )
      if (pathCheck.deniedReason) {
        return {
          action: 'deny',
          level: fsOp === 'read' ? 'L0' : 'L2',
          code: pathCheck.deniedCode,
          reason: pathCheck.deniedReason,
        }
      }
      if (fsOp === 'write' || fsOp === 'unknown') {
        return {
          action: 'deny',
          level: 'L2',
          code: 'COMPANION_DIRECT_FS_WRITE_DENIED',
          reason: 'Direct filesystem write is denied on companion main session; dispatch via targetWorkspace task',
        }
      }
      const allAllowed =
        pathCheck.resolvedPaths.length > 0 &&
        pathCheck.resolvedPaths.every((p) => isPathWithinAnyRoot(p, allowlistRoots, platform))
      if (allAllowed) {
        return { action: 'allow', level: 'L0' }
      }
      if (ownership.turnOrigin === 'system') {
        return {
          action: 'deny',
          level: 'L0',
          code: 'COMPANION_FS_READ_OUTSIDE_ALLOWLIST',
          reason: 'System-initiated read outside allowlist is hard-denied',
        }
      }
      return {
        action: 'ask',
        level: 'L0',
        code: 'ALLOWLIST_REQUIRED',
        reason: `Reading outside allowlist requires confirmation`,
      }
    }

    // 6. Any other unrecognized tool on companion session
    if (ownership.turnOrigin === 'system') {
      return {
        action: 'deny',
        level: 'L2',
        code: 'SYSTEM_TURN_TOOL_DENIED',
        reason: `System-initiated turn cannot invoke tool "${toolName}"`,
      }
    }
    return {
      action: 'ask',
      level: 'L2',
      code: 'COMPANION_UNKNOWN_TOOL_ASK',
      reason: `Tool "${toolName}" requires explicit confirmation on companion session`,
    }
  }

  /** Register a fail-closed pending approval that resolves `'denied'` on timeout or cancellation. */
  createPendingApproval(
    id: string,
    timeoutMs: number = DEFAULTS.approvalTimeoutMs,
    onTimeout?: () => void,
  ): Promise<ApprovalOutcome> {
    const existing = this.pending.get(id)
    if (existing) {
      this.pending.delete(id)
      existing.clearTimer()
      existing.resolve('denied')
    }

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return new Promise<ApprovalOutcome>((resolve) => {
        try {
          onTimeout?.()
        } finally {
          resolve('denied')
        }
      })
    }

    return new Promise<ApprovalOutcome>((resolve) => {
      const setTimer = this.deps?.setTimeout ?? ((cb, ms) => globalThis.setTimeout(cb, ms))
      const clearTimerFn = this.deps?.clearTimeout ?? ((timerId) => globalThis.clearTimeout(timerId))

      const timer = setTimer(() => {
        if (!this.pending.delete(id)) return
        try {
          onTimeout?.()
        } finally {
          resolve('denied')
        }
      }, timeoutMs)

      ;(timer as { unref?: () => void } | undefined)?.unref?.()

      this.pending.set(id, {
        resolve,
        clearTimer: () => clearTimerFn(timer),
      })
    })
  }

  /** Resolve a pending approval early and clear its timeout timer. */
  resolvePendingApproval(id: string, outcome: ApprovalOutcome): boolean {
    const entry = this.pending.get(id)
    if (!entry) return false
    this.pending.delete(id)
    entry.clearTimer()
    entry.resolve(outcome)
    return true
  }

  /** Deny and clear all pending approvals (e.g., on plugin disposal). */
  cancelAllPending(): void {
    const entries = Array.from(this.pending.values())
    this.pending.clear()
    for (const entry of entries) {
      entry.clearTimer()
      entry.resolve('denied')
    }
  }
}
