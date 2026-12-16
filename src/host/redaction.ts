import { M2_DEFAULTS } from '../shared/constants.js'
import { isPathWithinRoot } from '../shared/paths.js'
import type { ActivityItem } from '../shared/schemas.js'

const REDACTED = '[REDACTED]'

const BUILTIN_RULES: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: REDACTED,
  },
  {
    pattern: /\b(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+)(?!\[REDACTED\])([^\s"',;]+)/gi,
    replacement: `$1${REDACTED}`,
  },
  {
    pattern: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/g,
    replacement: `$1${REDACTED}$3`,
  },
  {
    pattern: /\bsk-[A-Za-z0-9_-]{10,}\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]+\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bxox[baprs]-[0-9A-Za-z-]+\b/g,
    replacement: REDACTED,
  },
  {
    pattern:
      /\b((?:password|passwd|client[_-]?secret|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie|private[_-]?key)["']?\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;'"`}\]&#]+)/gi,
    replacement: `$1${REDACTED}`,
  },
]

interface ParsedQuantifier {
  nextIndex: number
  repeatsMultiple: boolean
}

function readQuantifierAt(pattern: string, index: number): ParsedQuantifier | null {
  if (index >= pattern.length) return null
  const ch = pattern[index]
  if (ch === '*' || ch === '+') {
    const next = pattern[index + 1] === '?' || pattern[index + 1] === '+' ? index + 2 : index + 1
    return { nextIndex: next, repeatsMultiple: true }
  }
  if (ch === '?') {
    const next = pattern[index + 1] === '?' || pattern[index + 1] === '+' ? index + 2 : index + 1
    return { nextIndex: next, repeatsMultiple: false }
  }
  if (ch === '{') {
    const slice = pattern.slice(index)
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(slice)
    if (!match) return null
    const min = Number(match[1])
    const maxStr = match[2]
    const repeatsMultiple =
      maxStr === undefined ? min >= 2 : maxStr === '' ? true : Number(maxStr) >= 2
    let next = index + match[0].length
    if (pattern[next] === '?' || pattern[next] === '+') {
      next += 1
    }
    return { nextIndex: next, repeatsMultiple }
  }
  return null
}

function skipCharClass(pattern: string, openIndex: number): number {
  let i = openIndex + 1
  if (i < pattern.length && pattern[i] === '^') {
    i += 1
  }
  if (i < pattern.length && pattern[i] === ']') {
    i += 1
  }
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === ']') {
      return i + 1
    }
    i += 1
  }
  return pattern.length
}

function skipGroupPrefix(pattern: string, openIndex: number): number {
  let i = openIndex + 1
  if (pattern[i] !== '?') {
    return i
  }
  i += 1
  if (pattern[i] === '<' && pattern[i + 1] !== '=' && pattern[i + 1] !== '!') {
    const endName = pattern.indexOf('>', i + 1)
    return endName === -1 ? i : endName + 1
  }
  if (pattern[i] === '<' && (pattern[i + 1] === '=' || pattern[i + 1] === '!')) {
    return i + 2
  }
  if (pattern[i] === ':' || pattern[i] === '=' || pattern[i] === '!') {
    return i + 1
  }
  return i
}

function hasNestedQuantifier(pattern: string): boolean {
  const stack: Array<{ hasQuantifier: boolean }> = []
  let i = 0

  while (i < pattern.length) {
    const ch = pattern[i]!

    if (ch === '\\') {
      i += 2
      const q = readQuantifierAt(pattern, i)
      if (q) {
        if (q.repeatsMultiple && stack.length > 0) {
          stack[stack.length - 1]!.hasQuantifier = true
        }
        i = q.nextIndex
      }
      continue
    }

    if (ch === '[') {
      i = skipCharClass(pattern, i)
      const q = readQuantifierAt(pattern, i)
      if (q) {
        if (q.repeatsMultiple && stack.length > 0) {
          stack[stack.length - 1]!.hasQuantifier = true
        }
        i = q.nextIndex
      }
      continue
    }

    if (ch === '(') {
      stack.push({ hasQuantifier: false })
      i = skipGroupPrefix(pattern, i)
      continue
    }

    if (ch === ')') {
      const group = stack.pop()
      i += 1
      const q = readQuantifierAt(pattern, i)
      if (q) {
        if (q.repeatsMultiple && group?.hasQuantifier) {
          return true
        }
        if ((group?.hasQuantifier || q.repeatsMultiple) && stack.length > 0) {
          stack[stack.length - 1]!.hasQuantifier = true
        }
        i = q.nextIndex
      } else if (group?.hasQuantifier && stack.length > 0) {
        stack[stack.length - 1]!.hasQuantifier = true
      }
      continue
    }

    i += 1
    if (ch !== '|' && ch !== '^' && ch !== '$') {
      const q = readQuantifierAt(pattern, i)
      if (q) {
        if (q.repeatsMultiple && stack.length > 0) {
          stack[stack.length - 1]!.hasQuantifier = true
        }
        i = q.nextIndex
      }
    }
  }

  return false
}

/** Validate a user-supplied custom redaction regex against syntax, length, and ReDoS risks. */
export function validateRedactionPattern(
  pattern: string,
): { ok: true } | { ok: false; reason: string } {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    return { ok: false, reason: 'Redaction pattern must be a non-empty string' }
  }
  if (pattern.length > M2_DEFAULTS.maxRedactionPatternLen) {
    return {
      ok: false,
      reason: `Redaction pattern exceeds maximum length of ${M2_DEFAULTS.maxRedactionPatternLen} characters`,
    }
  }

  try {
    new RegExp(pattern, 'g')
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Invalid regular expression syntax',
    }
  }

  if (hasNestedQuantifier(pattern)) {
    return { ok: false, reason: 'Nested quantifiers are rejected to prevent ReDoS' }
  }

  return { ok: true }
}

function redactUnknownValue(value: unknown, redactText: (s: string) => string, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === 'string') {
    return redactText(value)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  if (value instanceof Date) {
    return new Date(value.getTime())
  }
  if (Array.isArray(value)) {
    const cloned: unknown[] = []
    seen.set(value, cloned)
    for (let i = 0; i < value.length; i += 1) {
      cloned.push(redactUnknownValue(value[i], redactText, seen))
    }
    return cloned
  }

  const out: Record<string, unknown> = {}
  seen.set(value, out)
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactUnknownValue(v, redactText, seen)
  }
  return out
}

/** Compile built-in and validated custom secret redaction rules into text/item redactors. */
export function compileRedactor(customPatterns?: readonly string[]): {
  redactText(input: string): string
  redactItem(item: ActivityItem): ActivityItem
} {
  const customRegexes: RegExp[] = []
  if (customPatterns) {
    for (const raw of customPatterns) {
      const check = validateRedactionPattern(raw)
      if (!check.ok) continue
      try {
        customRegexes.push(new RegExp(raw, 'g'))
      } catch {
        // Defensive skip if runtime construction fails
      }
    }
  }

  const redactText = (input: string): string => {
    if (!input || typeof input !== 'string') {
      return input
    }
    let result = input
    for (const rule of BUILTIN_RULES) {
      rule.pattern.lastIndex = 0
      result = result.replace(rule.pattern, rule.replacement)
    }
    for (const regex of customRegexes) {
      try {
        regex.lastIndex = 0
        result = result.replace(regex, REDACTED)
      } catch {
        // Never allow custom regex failure to crash or leak unredacted pipeline
      }
    }
    return result
  }

  const redactItem = (item: ActivityItem): ActivityItem => {
    const seen = new WeakMap<object, unknown>()
    const next: ActivityItem = {
      ...item,
      title: redactText(item.title),
      summary: redactText(item.summary),
    }
    if (item.rawExcerpt !== undefined) {
      next.rawExcerpt = redactText(item.rawExcerpt)
    }
    if (typeof item.urlOrPath === 'string') {
      next.urlOrPath = redactText(item.urlOrPath)
    }
    if (item.tags !== undefined) {
      next.tags = item.tags.map((tag) => (typeof tag === 'string' ? redactText(tag) : tag))
    }
    if (item.metadata !== undefined) {
      next.metadata = redactUnknownValue(item.metadata, redactText, seen) as Record<
        string,
        unknown
      >
    }
    return next
  }

  return { redactText, redactItem }
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//
const WIN_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\/
const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function compileGlobRegex(rawGlob: string): RegExp {
  const norm = rawGlob.replaceAll('\\', '/')
  const isWin = process.platform === 'win32' || /^[a-zA-Z]:\//.test(norm)
  let regexSrc = '^'
  let i = 0
  while (i < norm.length) {
    const ch = norm[i]!
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          regexSrc += '(?:.*/)?'
          i += 3
        } else {
          regexSrc += '.*'
          i += 2
        }
      } else {
        regexSrc += '[^/]*'
        i += 1
      }
      continue
    }
    if (ch === '?') {
      regexSrc += '[^/]'
      i += 1
      continue
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexSrc += `\\${ch}`
    } else {
      regexSrc += ch
    }
    i += 1
  }
  regexSrc += '$'
  return new RegExp(regexSrc, isWin ? 'i' : '')
}

function matchesRepoPrefix(sourceRef: string, ownerRepo: string): boolean {
  const candidates = [sourceRef]
  const colonIdx = sourceRef.indexOf(':')
  if (colonIdx > 0 && !URL_SCHEME_RE.test(sourceRef)) {
    candidates.push(sourceRef.slice(colonIdx + 1))
  }
  return candidates.some(
    (c) =>
      c === ownerRepo ||
      c.startsWith(`${ownerRepo}#`) ||
      c.startsWith(`${ownerRepo}/`) ||
      c.startsWith(`${ownerRepo}:`),
  )
}

function detectPathPlatform(a: string, b: string): NodeJS.Platform {
  if (WIN_PATH_RE.test(a) || WIN_PATH_RE.test(b)) {
    return 'win32'
  }
  if (a.startsWith('/') && b.startsWith('/')) {
    return 'linux'
  }
  return process.platform
}

/** Check whether an `ActivityItem` matches any configured exclusion rule. */
export function isActivityExcluded(
  item: ActivityItem,
  excludeRules?: readonly string[],
): boolean {
  if (!excludeRules || excludeRules.length === 0) {
    return false
  }

  const sessionId = typeof item.metadata?.sessionId === 'string' ? item.metadata.sessionId : undefined
  const repo = typeof item.metadata?.repo === 'string' ? item.metadata.repo : undefined

  const rawCandidates = [
    item.sourceRef,
    sessionId,
    item.project,
    item.urlOrPath,
    repo,
  ].filter((v): v is string => typeof v === 'string' && v.length > 0)

  for (const rawRule of excludeRules) {
    const rule = rawRule.trim()
    if (!rule) continue

    if (rule.includes('*') || rule.includes('?')) {
      const globRe = compileGlobRegex(rule)
      if (rawCandidates.some((c) => globRe.test(c.replaceAll('\\', '/')))) {
        return true
      }
      continue
    }

    // Exact sourceRef or metadata.sessionId match
    if (item.sourceRef === rule || sessionId === rule) {
      return true
    }

    // Repo owner/repo match against project, metadata.repo, or sourceRef repo prefix
    if (OWNER_REPO_RE.test(rule)) {
      if (item.project === rule || repo === rule || matchesRepoPrefix(item.sourceRef, rule)) {
        return true
      }
    }

    // Normalized filesystem path prefix match against project or non-URL urlOrPath
    if (!URL_SCHEME_RE.test(rule)) {
      if (item.project && !URL_SCHEME_RE.test(item.project)) {
        const plat = detectPathPlatform(item.project, rule)
        if (isPathWithinRoot(item.project, rule, plat)) {
          return true
        }
      }
      if (item.urlOrPath && !URL_SCHEME_RE.test(item.urlOrPath)) {
        const plat = detectPathPlatform(item.urlOrPath, rule)
        if (isPathWithinRoot(item.urlOrPath, rule, plat)) {
          return true
        }
      }
    }
  }

  return false
}
