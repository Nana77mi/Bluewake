import path from 'node:path'

const SENSITIVE_HOME_ENTRIES = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.config/gh',
  '.config/gcloud',
] as const

function stripWin32ExtendedPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\UNC\\') || raw.startsWith('//?/UNC/')) {
    return `\\\\${raw.slice(8)}`
  }
  if (raw.startsWith('\\\\?\\') || raw.startsWith('//?/')) {
    return raw.slice(4)
  }
  return raw
}

/**
 * Normalize a filesystem path consistently for the target platform.
 * On win32: strips `\\?\`, normalizes separators to `\`, lowercases, and trims trailing slashes
 * except for drive/UNC roots. On POSIX: preserves case and trims trailing `/` except `/`.
 */
export function normalizeFsPath(rawPath: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''

  if (platform === 'win32') {
    const withoutPrefix = stripWin32ExtendedPrefix(trimmed).replaceAll('/', '\\')
    const normalized = path.win32.normalize(withoutPrefix).toLowerCase()
    const root = path.win32.parse(normalized).root
    if (normalized.length > root.length && normalized.endsWith('\\')) {
      return normalized.replace(/\\+$/, '')
    }
    return normalized
  }

  const normalized = path.posix.normalize(trimmed)
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.replace(/\/+$/, '')
  }
  return normalized
}

/** Check whether `target` equals or resides strictly inside `root`, guarding against prefix collisions. */
export function isPathWithinRoot(
  target: string,
  root: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normTarget = normalizeFsPath(target, platform)
  const normRoot = normalizeFsPath(root, platform)
  if (!normTarget || !normRoot) return false
  if (normTarget === normRoot) return true

  const sep = platform === 'win32' ? '\\' : '/'
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
  return normTarget.startsWith(rootWithSep)
}

/** Check whether `target` resides inside any of `roots`. */
export function isPathWithinAnyRoot(
  target: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  return roots.some((root) => isPathWithinRoot(target, root, platform))
}

/**
 * Flag credential directories/files under `homeDir` and all `dshHome` locations
 * outside `$DSH_HOME/dafeiyu/workspace` (so workers may operate inside `$DSH_HOME/dafeiyu/workspace`
 * while plugin-internal state such as `owner.lease`, `memory/`, `snapshots/`, `recaps/`, and `segments/` remains protected).
 */
export function isSensitivePath(
  target: string,
  ctx: { homeDir: string; dshHome: string; platform?: NodeJS.Platform },
): boolean {
  const platform = ctx.platform ?? process.platform
  const pathImpl = platform === 'win32' ? path.win32 : path.posix

  const normTarget = normalizeFsPath(target, platform)
  if (normTarget) {
    const segments = normTarget.split(/[/\\]/).filter(Boolean)
    if (
      segments.some((seg) => {
        const lower = seg.toLowerCase()
        return lower === '.env' || lower.startsWith('.env.')
      })
    ) {
      return true
    }
  }

  if (ctx.homeDir) {
    for (const entry of SENSITIVE_HOME_ENTRIES) {
      const candidate = pathImpl.join(ctx.homeDir, ...entry.split('/'))
      if (isPathWithinRoot(target, candidate, platform)) {
        return true
      }
    }
  }

  if (ctx.dshHome && isPathWithinRoot(target, ctx.dshHome, platform)) {
    const dafeiyuWorkspaceRoot = pathImpl.join(ctx.dshHome, 'dafeiyu', 'workspace')
    if (!isPathWithinRoot(target, dafeiyuWorkspaceRoot, platform)) {
      return true
    }
  }

  return false
}
