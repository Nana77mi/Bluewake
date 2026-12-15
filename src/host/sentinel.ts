import path from 'node:path'
import { DEFAULTS } from '../shared/constants.js'
import { isPathWithinAnyRoot, isPathWithinRoot, isSensitivePath, normalizeFsPath } from '../shared/paths.js'
import type { PermissionTier, SentinelDecision, TurnOrigin } from '../shared/schemas.js'

export type SessionAccessMode = 'readonly' | 'workspace-write' | 'danger-full-access'

export interface SessionOwnership {
  role: 'steward' | 'worker'
  turnOrigin: TurnOrigin
  accessMode: SessionAccessMode
  cwd?: string
  permissionTier?: PermissionTier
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

interface PendingApprovalEntry {
  resolve: (outcome: ApprovalOutcome) => void
  clearTimer: () => void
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
])

const FS_READ_TOOL_NAMES = new Set([
  'tool-fs-read',
  'tool-fs-list',
  'tool-fs-stat',
  'tool-fs-glob',
  'tool-fs-grep',
  'tool-fs-search',
  'tool-read',
  'read_file',
  'list_dir',
  'grep',
  'glob',
  'find_by_name',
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
  'write_file',
  'edit_file',
  'replace_file_content',
])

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
  'env',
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
  /(?:^|[\s"'=(])(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)[/\\](?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|\.npmrc|\.netrc|\.git-credentials|\.config[/\\](?:gh|gcloud))(?:[/\\]|$|\s|["')])/i

const PATH_ARG_KEYS = ['path', 'file_path', 'filePath', 'target', 'cwd', 'destination', 'dest', 'source', 'src'] as const
const PATH_ARRAY_ARG_KEYS = ['paths', 'files'] as const

function normalizeVerb(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? raw
  return base.toLowerCase().replace(/\.exe$/, '')
}

function skipEnvAssignments(tokens: string[]): string[] {
  let idx = 0
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx += 1
  }
  return tokens.slice(idx)
}

/** Unwrap env/command/nohup/time/nice prefixes when they wrap another executable. */
function unwrapCommandTokens(rawTokens: string[]): string[] {
  let tokens = skipEnvAssignments(rawTokens)
  while (tokens.length > 1) {
    const verb = normalizeVerb(tokens[0])
    if (verb === 'env') {
      let i = 1
      while (i < tokens.length) {
        const tok = tokens[i]
        if (tok === '-u' || tok === '--unset') {
          i += 2
          continue
        }
        if (tok.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
          i += 1
          continue
        }
        break
      }
      if (i < tokens.length) {
        tokens = tokens.slice(i)
        continue
      }
      return ['env']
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
  return tokens
}

/** Split a shell command string on unquoted control operators (`&&`, `||`, `;`, `|`, `&`, newline). */
function splitShellSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    const next = command[i + 1]

    if (quote) {
      if (ch === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        current += ch + next
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      current += ch
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }

    if (ch === '\r' || ch === '\n' || ch === ';') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim())
      current = ''
      i += 1
      continue
    }

    if (ch === '|') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }

    if (ch === '&') {
      const prev = i > 0 ? command[i - 1] : ''
      if (prev !== '>' && prev !== '<' && next !== '>') {
        if (current.trim()) segments.push(current.trim())
        current = ''
        continue
      }
    }

    current += ch
  }

  if (current.trim()) segments.push(current.trim())
  return segments
}

/** Tokenize a single shell segment respecting quotes while preserving Windows backslashes. */
function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let hasToken = false

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    const next = segment[i + 1]

    if (quote) {
      if (ch === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        current += next
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
        continue
      }
      current += ch
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }

    if (/\s/.test(ch)) {
      if (hasToken || current.length > 0) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    hasToken = true
    current += ch
  }

  if (hasToken || current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

function hasFileRedirection(segment: string): boolean {
  let quote: "'" | '"' | null = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '>') {
      const rest = segment.slice(i + 1).trimStart()
      if (rest.startsWith('&1') || rest.startsWith('&2') || rest.startsWith('/dev/null') || rest.startsWith('>&1') || rest.startsWith('>&2')) {
        continue
      }
      return true
    }
  }
  return false
}

function extractInlineSubcommands(command: string, segments: readonly string[]): string[] {
  const nested: string[] = []

  // Extract $(...) and `...` outside single quotes
  let inSingle = false
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (inSingle) continue

    if (ch === '$' && command[i + 1] === '(') {
      let depth = 1
      let j = i + 2
      while (j < command.length && depth > 0) {
        if (command[j] === '(') depth += 1
        else if (command[j] === ')') depth -= 1
        j += 1
      }
      if (depth === 0) {
        const inner = command.slice(i + 2, j - 1).trim()
        if (inner) nested.push(inner)
        i = j - 1
      }
    } else if (ch === '`') {
      const end = command.indexOf('`', i + 1)
      if (end > i + 1) {
        const inner = command.slice(i + 1, end).trim()
        if (inner) nested.push(inner)
        i = end
      }
    }
  }

  // Extract sh -c / bash -c / cmd /c / pwsh -Command inline scripts
  for (const seg of segments) {
    const tokens = unwrapCommandTokens(tokenizeSegment(seg))
    if (tokens.length < 3) continue
    const verb = normalizeVerb(tokens[0])
    if (['sh', 'bash', 'zsh', 'dash', 'ksh', 'cmd', 'pwsh', 'powershell'].includes(verb)) {
      for (let i = 1; i < tokens.length - 1; i += 1) {
        const flag = tokens[i].toLowerCase()
        if (flag === '-c' || flag === '/c' || flag === '-command' || flag === '-lc') {
          nested.push(tokens[i + 1])
          break
        }
      }
    }
  }

  return nested
}

function extractGitSubcommand(tokens: readonly string[]): { subcommand: string; args: string[] } | null {
  let i = 1
  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok === '-C' || tok === '-c' || tok === '--git-dir' || tok === '--work-tree' || tok === '--namespace') {
      i += 2
      continue
    }
    if (tok.startsWith('-')) {
      i += 1
      continue
    }
    return { subcommand: tok.toLowerCase(), args: tokens.slice(i + 1) }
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

  if (/^\/+\*?$/.test(posixLike)) return true
  if (/^(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)(?:\/\*?)?$/i.test(posixLike)) return true

  if (
    /^\/(?:bin|boot|dev|etc|lib|lib64|opt|proc|root|sbin|sys|usr|var|system|library|applications)(?:\/.*)?$/i.test(
      posixLike,
    )
  ) {
    return true
  }

  if (/^[a-z]:\/\*?$/i.test(posixLike)) return true
  if (/^[a-z]:\/(?:windows|system32|program files(?:\s*\(x86\))?|users)(?:\/.*)?$/i.test(posixLike)) {
    return true
  }

  return false
}

function checkDeniedSegment(segment: string): { denied: boolean; rule?: string } {
  if (SENSITIVE_SHELL_HOME_PATTERN.test(segment)) {
    return { denied: true, rule: 'sensitive_path' }
  }

  const tokens = unwrapCommandTokens(tokenizeSegment(segment))
  if (tokens.length === 0) return { denied: false }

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

  if (verb === 'remove-item' || verb === 'ri' || verb === 'del' || verb === 'erase' || verb === 'rd' || verb === 'rmdir') {
    const hasRecursive = args.some((a) => /^-(?:r|recurse|s)$/i.test(a) || /^\/s$/i.test(a))
    if (hasRecursive && args.some((a) => !a.startsWith('-') && !a.startsWith('/') && isDestructiveDeleteTarget(a))) {
      return { denied: true, rule: 'destructive_delete' }
    }
    if (
      (verb === 'del' || verb === 'erase' || verb === 'rd' || verb === 'rmdir') &&
      args.some((a) => /^\/[sqf]/i.test(a)) &&
      args.some((a) => !a.startsWith('/') && isDestructiveDeleteTarget(a))
    ) {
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

function classifySingleSegment(segment: string): ShellKind {
  if (hasFileRedirection(segment)) {
    return 'mutating'
  }

  const tokens = unwrapCommandTokens(tokenizeSegment(segment))
  if (tokens.length === 0) return 'readonly'

  const verb = normalizeVerb(tokens[0])
  const args = tokens.slice(1)

  if (verb === 'command' && args.some((a) => a === '-v' || a === '-V')) {
    return 'readonly'
  }

  if (MUTATING_SHELL_VERBS.has(verb)) {
    return 'mutating'
  }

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
    if (READONLY_GIT_SUBCOMMANDS.has(git.subcommand)) return 'readonly'
    if (git.subcommand === 'branch') {
      const mutatesBranch = git.args.some((a) =>
        ['-d', '-D', '-m', '-M', '-c', '-C', '--delete', '--move', '--copy'].includes(a),
      )
      return mutatesBranch ? 'mutating' : 'readonly'
    }
    if (git.subcommand === 'tag') {
      const mutatesTag = git.args.some((a) => ['-d', '--delete', '-a', '-s', '-f'].includes(a))
      return mutatesTag ? 'mutating' : 'readonly'
    }
    if (git.subcommand === 'stash') {
      return git.args[0] === 'list' || git.args[0] === 'show' ? 'readonly' : 'mutating'
    }
    if (git.subcommand === 'remote') {
      return git.args.length === 0 || git.args[0] === '-v' || git.args[0] === 'show' ? 'readonly' : 'mutating'
    }
    if (git.subcommand === 'config') {
      const isRead = git.args.some((a) => ['--get', '--get-all', '--list', '-l'].includes(a))
      return isRead ? 'readonly' : 'mutating'
    }
    if (MUTATING_GIT_SUBCOMMANDS.has(git.subcommand)) return 'mutating'
    return 'unknown'
  }

  if (TEST_RUNNERS.has(verb)) {
    return 'test'
  }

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

  if (verb === 'npx' && args[0] && TEST_RUNNERS.has(args[0].toLowerCase())) {
    return 'test'
  }
  if ((verb === 'python' || verb === 'python3') && args[0] === '-m' && ['pytest', 'unittest'].includes(args[1] ?? '')) {
    return 'test'
  }
  if ((verb === 'go' || verb === 'cargo' || verb === 'dotnet' || verb === 'mvn' || verb === 'gradle' || verb === 'gradlew') && args[0] === 'test') {
    return 'test'
  }
  if (verb === 'cargo' && args[0] === 'check') {
    return 'test'
  }
  if ((verb === 'node' || verb === 'tsc') && args.some((a) => a === '--version' || a === '-v')) {
    return 'readonly'
  }

  return 'unknown'
}

function classifyShellCommand(command: string): ShellKind {
  const segments = splitShellSegments(command)
  if (segments.length === 0) return 'unknown'

  const inlineScripts = extractInlineSubcommands(command, segments)
  const rank: Record<ShellKind, number> = { readonly: 0, test: 1, unknown: 2, mutating: 3 }
  let worst: ShellKind = 'readonly'

  for (const seg of segments) {
    const kind = classifySingleSegment(seg)
    if (rank[kind] > rank[worst]) worst = kind
  }

  for (const inner of inlineScripts) {
    const kind = classifyShellCommand(inner)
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

function resolveToolPath(rawPath: string, cwd: string | undefined, env: SentinelEnv): string {
  const platform = env.platform ?? process.platform
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const expanded = expandEnvPath(rawPath, env, platform)
  if (!expanded) return ''

  if (pathImpl.isAbsolute(expanded) || expanded.startsWith('\\\\?\\') || expanded.startsWith('//?/')) {
    return expanded
  }
  if (cwd) {
    return pathImpl.resolve(cwd, expanded)
  }
  return expanded
}

function extractShellCommand(args: Record<string, unknown>): string {
  const raw = args.command ?? args.cmd ?? args.script
  return typeof raw === 'string' ? raw : ''
}

function extractFsOperation(toolName: string, args: Record<string, unknown>): 'read' | 'write' | null {
  const lower = toolName.toLowerCase()
  if (FS_READ_TOOL_NAMES.has(lower)) return 'read'
  if (FS_WRITE_TOOL_NAMES.has(lower)) return 'write'
  if (lower !== 'tool-fs' && !lower.startsWith('tool-fs')) return null

  const op = args.action ?? args.operation ?? args.mode ?? args.op ?? args.type
  if (typeof op === 'string') {
    const opLower = op.toLowerCase()
    if (FS_WRITE_OPS.has(opLower)) return 'write'
    if (FS_READ_OPS.has(opLower)) return 'read'
  }

  if (
    args.content !== undefined ||
    args.newText !== undefined ||
    args.oldText !== undefined ||
    args.edits !== undefined ||
    args.patch !== undefined
  ) {
    return 'write'
  }

  return 'read'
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

function extractRawPathsFromArgs(args: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const key of PATH_ARG_KEYS) {
    const val = args[key]
    if (typeof val === 'string' && val.trim()) {
      found.push(val.trim())
    }
  }
  for (const key of PATH_ARRAY_ARG_KEYS) {
    const val = args[key]
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) {
          found.push(item.trim())
        }
      }
    }
  }
  return found
}

function extractShellPathTokens(command: string): string[] {
  const candidates: string[] = []
  for (const seg of splitShellSegments(command)) {
    const tokens = skipEnvAssignments(tokenizeSegment(seg))
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (!tok || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok)) continue
      const eqIdx = tok.startsWith('-') ? tok.indexOf('=') : -1
      const value = eqIdx !== -1 ? tok.slice(eqIdx + 1) : tok
      if (!value || (tok.startsWith('-') && eqIdx === -1)) continue
      if (
        value.includes('/') ||
        value.includes('\\') ||
        value.startsWith('~') ||
        value === '.' ||
        value === '..' ||
        /^(?:\$\{?(?:HOME|DSH_HOME)\}?|%(?:USERPROFILE|DSH_HOME)%|\$env:(?:USERPROFILE|DSH_HOME))/i.test(value)
      ) {
        candidates.push(value)
      }
    }
  }
  return candidates
}

/** Pure, DI-friendly security policy gate and fail-closed approval tracker. */
export class Sentinel {
  private readonly pending = new Map<string, PendingApprovalEntry>()
  private readonly deps?: SentinelTimerDeps

  constructor(deps?: SentinelTimerDeps) {
    this.deps = deps
  }

  /** Check whether a shell command violates the non-overridable built-in deny floor. */
  isDeniedShellCommand(command: string): { denied: boolean; rule?: string } {
    if (!command.trim()) return { denied: false }

    for (const pattern of REMOTE_PIPE_EXEC_PATTERNS) {
      if (pattern.test(command)) {
        return { denied: true, rule: 'remote_pipe_exec' }
      }
    }

    const segments = splitShellSegments(command)
    for (const seg of segments) {
      const res = checkDeniedSegment(seg)
      if (res.denied) return res
    }

    for (const nested of extractInlineSubcommands(command, segments)) {
      const res = this.isDeniedShellCommand(nested)
      if (res.denied) return res
    }

    return { denied: false }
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
      if (toolName === 'dafeiyu_dispatch_task' && args.permissionTier !== 'readonly') {
        return {
          allow: false,
          code: 'SYSTEM_TURN_DISPATCH_DENIED',
          reason: 'System-initiated turns cannot dispatch non-readonly tasks',
        }
      }
      if (toolName === 'dafeiyu_set_watcher_mode' && args.mode === 'auto') {
        return {
          allow: false,
          code: 'SYSTEM_TURN_AUTO_DENIED',
          reason: 'System-initiated turns cannot set a watcher to auto mode',
        }
      }
    }

    const readOnly = ownership.accessMode === 'readonly' || ownership.permissionTier === 'readonly'
    const enforceDenyFloor =
      ownership.turnOrigin === 'system' || ownership.accessMode !== 'danger-full-access' || readOnly

    const lowerTool = toolName.toLowerCase()
    if (SHELL_TOOL_NAMES.has(lowerTool)) {
      const cmd = extractShellCommand(args)
      if (enforceDenyFloor) {
        const deny = this.isDeniedShellCommand(cmd)
        if (deny.denied) {
          return {
            allow: false,
            code: 'DENY_FLOOR_COMMAND',
            reason: `Blocked by built-in deny floor (${deny.rule})`,
          }
        }
        const shellPaths = [
          ...(typeof args.cwd === 'string' && args.cwd.trim() ? [args.cwd.trim()] : []),
          ...extractShellPathTokens(cmd),
        ]
        for (const rawPath of shellPaths) {
          const resolved = resolveToolPath(rawPath, ownership.cwd, env)
          if (resolved && isSensitivePath(resolved, env)) {
            return {
              allow: false,
              code: 'DENY_FLOOR_SENSITIVE_PATH',
              reason: `Access to sensitive path is denied: ${rawPath}`,
            }
          }
        }
      }

      if (readOnly) {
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
      if (enforceDenyFloor) {
        for (const rawPath of extractRawPathsFromArgs(args)) {
          const resolved = resolveToolPath(rawPath, ownership.cwd, env)
          if (resolved && isSensitivePath(resolved, env)) {
            return {
              allow: false,
              code: 'DENY_FLOOR_SENSITIVE_PATH',
              reason: `Access to sensitive path is denied: ${rawPath}`,
            }
          }
        }
      }
      if (readOnly && fsOp === 'write') {
        return {
          allow: false,
          code: 'READONLY_WRITE_DENIED',
          reason: 'Read-only session cannot write or edit files',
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
      const resolvedPaths = extractRawPathsFromArgs(args)
        .map((p) => resolveToolPath(p, ownership.cwd, env))
        .filter(Boolean)
      const allInCwd =
        Boolean(ownership.cwd) &&
        resolvedPaths.length > 0 &&
        resolvedPaths.every((p) => isPathWithinRoot(p, ownership.cwd!, platform))

      if (fsOp === 'read') {
        return allInCwd
          ? finalize('allow')
          : finalize('ask', 'Reading outside worker cwd requires approval')
      }
      return allInCwd
        ? finalize('checkpoint')
        : finalize('ask', 'Writing outside worker cwd requires approval')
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
      const pathsInsideCwd =
        shellPaths.length === 0 ||
        (Boolean(ownership.cwd) &&
          shellPaths.every((raw) => isPathWithinRoot(resolveToolPath(raw, ownership.cwd, env), ownership.cwd!, platform)))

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
      onTimeout?.()
      return Promise.resolve('denied')
    }

    return new Promise<ApprovalOutcome>((resolve) => {
      const setTimer = this.deps?.setTimeout ?? ((cb, ms) => globalThis.setTimeout(cb, ms))
      const clearTimerFn = this.deps?.clearTimeout ?? ((timerId) => globalThis.clearTimeout(timerId))

      const timer = setTimer(() => {
        if (!this.pending.delete(id)) return
        onTimeout?.()
        resolve('denied')
      }, timeoutMs)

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
