import fs from 'node:fs/promises'
import path from 'node:path'
import { createId, sha256Hex } from '../../shared/ids.js'
import type { ActivityItem, SourceAdapter } from '../../shared/schemas.js'
import type { SubprocessRunner } from '../subprocess.js'
import { MAX_SOURCE_EXCERPT_CHARS, toIsoTimestamp, truncateText } from './index.js'

interface GithubCursor {
  lastTimestamp?: string
  unpushedByRoot?: Record<string, string>
}

interface GithubEventRaw {
  id?: string | number
  type?: string
  actor?: { login?: string }
  repo?: { name?: string }
  created_at?: string
  payload?: Record<string, unknown>
}

interface GithubIssueRaw {
  id?: number
  number?: number
  title?: string
  state?: string
  html_url?: string
  repository_url?: string
  updated_at?: string
  body?: string
  user?: { login?: string }
  pull_request?: unknown
}

function parseRepoSets(config: Record<string, unknown> | undefined): {
  allowSet: Set<string>
  denySet: Set<string>
} {
  const toSet = (val: unknown): Set<string> => {
    if (!Array.isArray(val)) return new Set()
    return new Set(
      val
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase()),
    )
  }
  return {
    allowSet: toSet(config?.allowRepos),
    denySet: toSet(config?.denyRepos),
  }
}

function isRepoAllowed(
  repoName: string | undefined,
  allowSet: Set<string>,
  denySet: Set<string>,
): boolean {
  if (!repoName) {
    return allowSet.size === 0
  }
  const norm = repoName.trim().toLowerCase()
  if (denySet.has(norm)) return false
  if (allowSet.size > 0 && !allowSet.has(norm)) return false
  return true
}

function parseRepoNameFromIssue(issue: GithubIssueRaw): string | undefined {
  if (typeof issue.repository_url === 'string') {
    const match = /\/repos\/([^/]+\/[^/]+)$/.exec(issue.repository_url)
    if (match?.[1]) return match[1]
  }
  if (typeof issue.html_url === 'string') {
    const match = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\//.exec(issue.html_url)
    if (match?.[1]) return match[1]
  }
  return undefined
}

function parseCursor(raw: unknown): GithubCursor {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const obj = raw as Record<string, unknown>
  const lastTimestamp =
    typeof obj.lastTimestamp === 'string' ? obj.lastTimestamp : undefined
  const unpushedByRoot: Record<string, string> = {}
  if (obj.unpushedByRoot && typeof obj.unpushedByRoot === 'object' && !Array.isArray(obj.unpushedByRoot)) {
    for (const [k, v] of Object.entries(obj.unpushedByRoot as Record<string, unknown>)) {
      if (typeof v === 'string') {
        unpushedByRoot[k] = v
      }
    }
  }
  return { lastTimestamp, unpushedByRoot }
}

/**
 * Create the read-only GitHub source adapter (`id: 'github'`).
 * Executes only read-only `gh api` GET queries and optional local `git log --branches --not --remotes`.
 */
export function createGithubSource(deps: {
  runner: SubprocessRunner
  getAllowlistRoots: () => string[]
}): SourceAdapter {
  return {
    id: 'github',
    label: 'GitHub',

    async detect(config) {
      const ghPath = typeof config?.ghPath === 'string' ? config.ghPath : undefined
      const ghBin = await deps.runner.resolveExecutable(['gh'], ghPath)
      if (!ghBin) {
        return {
          available: false,
          reason: 'gh CLI executable not found in PATH',
          setupHint: 'Install GitHub CLI (gh) and run gh auth login',
        }
      }

      const authRes = await deps.runner.run({
        argv: [ghBin, 'auth', 'status'],
        cwd: process.cwd(),
        timeoutMs: 5000,
      })

      if (authRes.exitCode !== 0) {
        return {
          available: false,
          path: ghBin,
          reason: authRes.stderr.trim() || 'gh CLI is not authenticated',
          setupHint: 'Run gh auth login to authenticate with GitHub',
        }
      }

      return { available: true, path: ghBin }
    },

    async collect({ cursor, config, limit = 20, since, signal }) {
      const prev = parseCursor(cursor)
      const nextUnpushedByRoot = { ...(prev.unpushedByRoot ?? {}) }
      const maxItems = Math.max(0, limit)
      if (signal?.aborted || maxItems === 0) {
        return {
          items: [],
          nextCursor: {
            ...(prev.lastTimestamp ? { lastTimestamp: prev.lastTimestamp } : {}),
            unpushedByRoot: nextUnpushedByRoot,
          },
        }
      }

      const ghPath = typeof config?.ghPath === 'string' ? config.ghPath : undefined
      const ghBin = await deps.runner.resolveExecutable(['gh'], ghPath)
      if (!ghBin) {
        throw new Error('gh CLI executable not found; install gh and run gh auth login')
      }

      const cwd = process.cwd()
      const userRes = await deps.runner.run({
        argv: [ghBin, 'api', 'user'],
        cwd,
        timeoutMs: 10_000,
        signal,
      })
      if (userRes.aborted) {
        return { items: [], nextCursor: prev }
      }
      if (userRes.exitCode !== 0) {
        throw new Error(`gh api user failed: ${userRes.stderr.trim() || String(userRes.exitCode)}`)
      }

      const userJson = JSON.parse(userRes.stdout) as { login?: unknown }
      const login = typeof userJson.login === 'string' ? userJson.login.trim() : ''
      if (!login) {
        throw new Error('gh api user did not return a login name')
      }

      const perPage = Math.max(1, Math.min(30, maxItems))
      const [eventsRes, issuesRes] = await Promise.all([
        deps.runner.run({
          argv: [ghBin, 'api', `users/${encodeURIComponent(login)}/events?per_page=${perPage}`],
          cwd,
          timeoutMs: 10_000,
          signal,
        }),
        deps.runner.run({
          argv: [
            ghBin,
            'api',
            `search/issues?q=${encodeURIComponent(`involves:${login}`)}&sort=updated&order=desc&per_page=${perPage}`,
          ],
          cwd,
          timeoutMs: 10_000,
          signal,
        }),
      ])

      if (eventsRes.aborted || issuesRes.aborted) {
        return { items: [], nextCursor: prev }
      }
      if (eventsRes.exitCode !== 0) {
        throw new Error(
          `gh api events failed: ${eventsRes.stderr.trim() || String(eventsRes.exitCode)}`,
        )
      }
      if (issuesRes.exitCode !== 0) {
        throw new Error(
          `gh api search/issues failed: ${issuesRes.stderr.trim() || String(issuesRes.exitCode)}`,
        )
      }

      const { allowSet, denySet } = parseRepoSets(config)
      const prevTsMs = prev.lastTimestamp ? Date.parse(prev.lastTimestamp) : NaN
      const sinceMs = since ? Date.parse(since) : NaN
      const cutoffMs =
        Number.isFinite(prevTsMs) && Number.isFinite(sinceMs)
          ? Math.max(prevTsMs, sinceMs)
          : Number.isFinite(prevTsMs)
            ? prevTsMs
            : Number.isFinite(sinceMs)
              ? sinceMs
              : NaN

      type Candidate = {
        item: ActivityItem
        remoteTsMs?: number
        unpushed?: { root: string; digest: string }
      }
      const remoteCandidates: Candidate[] = []
      const unpushedCandidates: Candidate[] = []

      const events = JSON.parse(eventsRes.stdout) as GithubEventRaw[]
      if (Array.isArray(events)) {
        for (const ev of events) {
          if (!ev || ev.id === undefined) continue
          const repoName = ev.repo?.name
          if (!isRepoAllowed(repoName, allowSet, denySet)) continue
          const ts = toIsoTimestamp(ev.created_at)
          if (!ts) continue
          const tsMs = Date.parse(ts)
          if (Number.isFinite(cutoffMs) && tsMs <= cutoffMs) continue

          const evType = ev.type ?? 'Event'
          remoteCandidates.push({
            remoteTsMs: tsMs,
            item: {
              id: createId('act'),
              sourceId: 'github',
              sourceRef: `github:event:${String(ev.id)}`,
              timestamp: ts,
              title: `[${repoName ?? 'github'}] ${evType}`,
              summary: `${ev.actor?.login ?? login}: ${evType}`,
              ...(ev.actor?.login ? { actor: ev.actor.login } : {}),
              ...(repoName ? { project: repoName } : {}),
              kind: 'github_event',
              metadata: {
                eventId: String(ev.id),
                type: evType,
              },
            },
          })
        }
      }

      const searchData = JSON.parse(issuesRes.stdout) as { items?: GithubIssueRaw[] }
      const rawIssues = Array.isArray(searchData?.items) ? searchData.items : []
      for (const issue of rawIssues) {
        if (!issue || issue.number === undefined) continue
        const repoName = parseRepoNameFromIssue(issue)
        if (!isRepoAllowed(repoName, allowSet, denySet)) continue
        const ts = toIsoTimestamp(issue.updated_at)
        if (!ts) continue
        const tsMs = Date.parse(ts)
        if (Number.isFinite(cutoffMs) && tsMs <= cutoffMs) continue

        const isPr = Boolean(issue.pull_request)
        const kindLabel = isPr ? 'PR' : 'Issue'
        const refSlug = repoName ? `${repoName}#${issue.number}` : `#${issue.number}`

        remoteCandidates.push({
          remoteTsMs: tsMs,
          item: {
            id: createId('act'),
            sourceId: 'github',
            sourceRef: `github:${isPr ? 'pr' : 'issue'}:${refSlug}`,
            timestamp: ts,
            title: `[${refSlug}] ${issue.title ?? kindLabel}`,
            summary: `${kindLabel} (${issue.state ?? 'open'}) updated`,
            ...(typeof issue.body === 'string' && issue.body.trim()
              ? { rawExcerpt: truncateText(issue.body.trim(), 600) }
              : {}),
            ...(issue.html_url ? { urlOrPath: issue.html_url } : {}),
            ...(issue.user?.login ? { actor: issue.user.login } : {}),
            ...(repoName ? { project: repoName } : {}),
            kind: isPr ? 'pull_request' : 'issue',
            metadata: {
              number: issue.number,
              state: issue.state,
            },
          },
        })
      }

      if (config?.includeLocalUnpushed === true && !signal?.aborted) {
        const gitPath = typeof config?.gitPath === 'string' ? config.gitPath : undefined
        const gitBin = await deps.runner.resolveExecutable(['git'], gitPath)
        if (gitBin) {
          for (const root of deps.getAllowlistRoots()) {
            if (signal?.aborted) break
            try {
              await fs.stat(path.join(root, '.git'))
            } catch {
              continue
            }

            const gitRes = await deps.runner.run({
              argv: [gitBin, 'log', '--branches', '--not', '--remotes', '--oneline', '-n', '20'],
              cwd: root,
              timeoutMs: 5000,
              signal,
            })
            if (gitRes.exitCode !== 0) continue

            const output = gitRes.stdout.trim()
            if (!output) {
              delete nextUnpushedByRoot[root]
              continue
            }

            const digest = sha256Hex(output)
            if (nextUnpushedByRoot[root] === digest) {
              continue
            }

            const lineCount = output.split(/\r?\n/).length
            unpushedCandidates.push({
              unpushed: { root, digest },
              item: {
                id: createId('act'),
                sourceId: 'github',
                sourceRef: `github:unpushed:${root}`,
                timestamp: new Date().toISOString(),
                title: `Unpushed commits in ${path.basename(root) || root}`,
                summary: `${lineCount} local commit(s) not pushed to remotes`,
                rawExcerpt: truncateText(output, MAX_SOURCE_EXCERPT_CHARS),
                urlOrPath: root,
                project: root,
                kind: 'unpushed_commits',
                metadata: {
                  root,
                  digest,
                  commitCount: lineCount,
                },
              },
            })
          }
        }
      }

      // Sort remote items ascending by timestamp before capping so advancing lastTimestamp
      // never skips older un-emitted items; append local unpushed snapshots afterward.
      remoteCandidates.sort((a, b) => (a.remoteTsMs ?? 0) - (b.remoteTsMs ?? 0))
      const selected = [...remoteCandidates, ...unpushedCandidates].slice(0, maxItems)

      let maxTsMs = Number.isFinite(prevTsMs) ? prevTsMs : NaN
      for (const entry of selected) {
        if (
          entry.remoteTsMs !== undefined &&
          Number.isFinite(entry.remoteTsMs) &&
          (!Number.isFinite(maxTsMs) || entry.remoteTsMs > maxTsMs)
        ) {
          maxTsMs = entry.remoteTsMs
        }
        if (entry.unpushed) {
          nextUnpushedByRoot[entry.unpushed.root] = entry.unpushed.digest
        }
      }

      const nextLastTimestamp = Number.isFinite(maxTsMs)
        ? new Date(maxTsMs).toISOString()
        : prev.lastTimestamp

      return {
        items: selected.map((c) => c.item),
        nextCursor: {
          ...(nextLastTimestamp ? { lastTimestamp: nextLastTimestamp } : {}),
          unpushedByRoot: nextUnpushedByRoot,
        },
      }
    },
  }
}
