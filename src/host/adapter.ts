import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { DEFAULTS } from '../shared/constants.js'
import { createId } from '../shared/ids.js'
import {
  computeBillableEquivalentTokens,
  type ExecutorProbeResult,
  type ModelRef,
  type TaskRun,
  type TaskRunUsage,
  type TurnOrigin,
} from '../shared/schemas.js'
import type { DshSessionRunner } from './executors/dsh-executor.js'
import type { SentinelEnv, SessionAccessMode, SessionOwnership } from './sentinel.js'
import { SubprocessRunner, type DshSubprocessService } from './subprocess.js'
import type { M3StorageHandle, M3Tables } from './m3-storage.js'
import { m3DomainSchemas, m3DomainSpec } from './m3-storage.js'
import {
  dafeiyuDomainSchemas,
  dafeiyuDomainSpec,
  type DafeiyuStore,
  type DafeiyuTables,
  type DomainTableHandle,
  type StorageDomainHandle,
} from './storage.js'

export interface DshKvTable<K extends string = string, V = unknown> {
  get(key: K): V | undefined
  entries(): Iterable<[K, V]>
  keys?(): Iterable<K>
  readonly size?: number
  put(key: K, value: V): Promise<void>
  update(key: K, fn: (cur: V) => V): Promise<V>
  delete(key: K): Promise<boolean>
  list?(): V[]
}

export interface DshDomainInstance {
  table<K extends string = string, V = unknown>(name: string): DshKvTable<K, V>
  close(): Promise<void>
}

export interface DshStorageDomainService {
  open(spec: unknown): Promise<DshDomainInstance>
}

export interface DshHomePathsService {
  resolveDshHome?(): string
  dshHome?: string
}

export interface DshWorkspaceService {
  getCwd?(): string
  cwd?: string
}

export interface DshWorkspaceEntity {
  readonly id?: string
  readonly path: string
  readonly title?: string
  attachSession(sessionId: string): Promise<void>
  detachSession?(sessionId: string): Promise<void>
}

export interface DshWorkspaceRegistryService {
  create(dirPath: string, title?: string): Promise<DshWorkspaceEntity>
  resolveByPath?(dirPath: string): Promise<DshWorkspaceEntity | undefined>
  remove?(workspaceId: string): Promise<unknown>
  delete?(workspaceId: string): Promise<unknown>
}

export interface DshAgentPresetsService {
  mount?(agentCtx: Context, presetId: string): Promise<unknown>
}

export interface DshSessionTitleService {
  rename?(session: DshSession, title: string): unknown
}

export interface DshSessionHeader {
  origin?: string
  agentPreset?: string
  cwd?: string
  sandbox?: string
  permissionMode?: string
  approval?: string
}

export interface DshSession {
  id: string
  header?: DshSessionHeader
  events?: unknown[]
  getEvents?(): unknown[]
}

export interface DshUserMessage {
  id: string
  role: 'user'
  content: Array<{ type: 'text'; text: string }>
  source?: { kind: string; [key: string]: unknown }
  metadata?: Record<string, unknown>
}

export interface DshAgent {
  id?: string
  session: DshSession
  ctx?: Context
  options?: {
    provider?: string
    model?: string
    reasoningEffort?: string
    maxTokens?: number
    maxSteps?: number
    [key: string]: unknown
  }
  model?: {
    current?(): ModelRef | undefined
    select?(selection: ModelRef): void
  }
  status?: string
  inject(msg: DshUserMessage | unknown): void | Promise<void>
  followup(msg: DshUserMessage | unknown): void | Promise<void>
  cancel?(): void | Promise<void>
  abort?(): void | Promise<void>
  waitForIdle?(): Promise<void>
}

export interface DshAgentHandle {
  agent: DshAgent
  dispose(): Promise<void>
}

export interface DshCreateAgentOptions {
  readonly sessionId: string
  readonly meta?: {
    readonly cwd?: string
    readonly parentSession?: string
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly agentPreset?: string
    readonly title?: string
  }
  readonly agentOptions?: Record<string, unknown>
  readonly signal?: AbortSignal
  readonly setup?: (agentCtx: Context, agent: DshAgent) => void | Promise<void>
}

export interface DshResumeAgentOptions {
  readonly resumeSessionId?: string
  readonly sessionId?: string
  readonly meta?: DshCreateAgentOptions['meta']
  readonly agentOptions?: Record<string, unknown>
  readonly signal?: AbortSignal
  readonly setup?: (agentCtx: Context, agent: DshAgent) => void | Promise<void>
}

export interface DshAgentsService {
  create(opts: DshCreateAgentOptions): Promise<DshAgentHandle>
  resume?(opts: DshResumeAgentOptions): Promise<DshAgentHandle>
  get?(sessionId: string): DshAgent | undefined
}

export interface DshSessionsService {
  get?(sessionId: string): DshSession | undefined
}

export interface DshSessionDataHandle {
  readEvents?(): Promise<unknown[]>
  load?(): Promise<{ events?: unknown[] }>
  events?: unknown[]
  close?(): Promise<void>
}

export interface DshSessionDataService {
  open?(sessionId: string, opts?: { mode?: 'read' | 'write' }): Promise<DshSessionDataHandle>
}

export interface DshSessionControllerService {
  archive?(sessionId: string): Promise<void>
  cancel?(sessionId: string): Promise<void>
  prompt?(sessionId: string, ...args: unknown[]): Promise<unknown>
  get?(sessionId: string): unknown
}

export interface DshTokenMeterService {
  measure(session: DshSession): { totalTokens: number; surfaceTokens: number }
  contextPressure(session: DshSession): { pressureTokens?: number; contextWindow?: number }
}

export interface DshCompactionService {
  compactNow(agent: DshAgent, signal: AbortSignal): Promise<unknown>
}

export interface DshStreamChunk {
  type: string
  delta?: string
  text?: string
  usage?: {
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    reasoningTokens?: number
    cachedTokens?: number
  }
  reason?: string | { kind?: string; failure?: unknown; message?: string }
  error?: unknown
}

export interface DshAgentDefaultModelService {
  currentSelection?(): ModelRef | undefined
}

export interface DshSubagentActivation {
  childId: string
  result: Promise<unknown>
  dispose: () => Promise<void> | void
}

export interface DshSubagentProviderInfo {
  name: string
  capabilities?: unknown
  continuable?: boolean
}

export interface DshSubagentsService {
  getProvider?(name: string): DshSubagentProviderInfo | undefined
  startActivation(opts: {
    provider: string
    label: string
    cwd: string
    prompt: string
    parent: DshAgent
    signal: AbortSignal
    delivery: 'caller'
  }): Promise<DshSubagentActivation>
}

export interface DshLlmService {
  prepareCall(
    config: { provider?: string; model?: string; reasoningEffort?: string; maxTokens?: number },
    signal?: AbortSignal,
  ): Promise<{
    config: Record<string, unknown>
    context?: { contextWindow?: number }
    stream(opts: Record<string, unknown>): AsyncIterable<DshStreamChunk>
  }>
  resolveModelInfo?(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{ context?: { contextWindow?: number } }>
}

export interface DshToolOutputDefinition {
  schema: Record<string, unknown>
  render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>
}

export interface DshToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: DshToolOutputDefinition
  execute(args: unknown, exec: DshToolRunContext): Promise<unknown>
}

export interface DshToolExecution {
  readonly callId?: string
  readonly rootCallId?: string
  readonly name: string
  readonly arguments?: unknown
  readonly args?: unknown
  readonly agent?: DshAgent
  readonly session?: DshSession
  readonly sessionId?: string
  readonly signal?: AbortSignal
}

export interface DshToolRunContext extends DshToolExecution {
  deferContext?(context: DshUserMessage): void
}

export type DshPreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: unknown }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason: string; displayReason?: string }

export type DshApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export type DshLocalizedText = string | Readonly<Record<string, unknown>>

export interface DshApprovalRequest {
  readonly agent?: DshAgent
  readonly sessionId?: string
  readonly toolName: string
  readonly callId?: string
  readonly reason: DshLocalizedText
  readonly displayReason?: DshLocalizedText
  readonly signal?: AbortSignal
}

export interface DshToolsService {
  register(def: DshToolDefinition): () => void
  guard(fn: (exec: Readonly<DshToolExecution>) => string | { reason: string } | undefined): () => void
  restrict?(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void
}

export interface DshApprovalService {
  policy?: 'ask' | 'never'
  getPolicy?(agent?: DshAgent): 'ask' | 'never'
}

export interface DshSystemPromptService {
  section(opts: {
    name: string
    order: number
    text: string | (() => string)
    interpolate?: boolean
  }): () => void
}

export interface DshWebRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth?: 'anonymous' | 'required' | 'deny'
  handler: (req: any, res: any, peer?: unknown) => void | Promise<void>
}

export interface DshWebServerService {
  register(route: DshWebRoute): () => void
}

interface DshStorageDomainModule {
  domainTable<K extends string, V>(schema: unknown): unknown
  defineDomain<S>(spec: S): S
}

const DSH_STORAGE_DOMAIN_PKG = '@deepseek-ai/dsh-storage-domain'

async function openTypedStorageDomain<Tables extends Record<string, unknown>>(
  storageDomain: DshStorageDomainService,
  spec: { name: string; version: number },
  schemas: Record<string, unknown>,
): Promise<{ table<K extends keyof Tables>(name: K): DomainTableHandle<Tables[K]>; close(): Promise<void> }> {
  let mod: Partial<DshStorageDomainModule> | undefined
  try {
    mod = (await import(
      /* @vite-ignore */ DSH_STORAGE_DOMAIN_PKG
    )) as Partial<DshStorageDomainModule>
  } catch {
    // Host-provided `@deepseek-ai/dsh-storage-domain` is externalized outside the plugin's node_modules.
  }

  const wrapTable =
    mod && typeof mod.domainTable === 'function'
      ? (schema: unknown) => mod.domainTable!(schema)
      : (schema: unknown) => ({ valueSchema: schema })

  const tables: Record<string, unknown> = {}
  for (const [tableName, schema] of Object.entries(schemas)) {
    tables[tableName] = wrapTable(schema)
  }

  const rawSpec = {
    name: spec.name,
    version: spec.version,
    invalidRecords: 'backup-and-skip' as const,
    tables,
  }
  const specToOpen: unknown =
    mod && typeof mod.defineDomain === 'function' ? mod.defineDomain(rawSpec) : rawSpec

  const domain = await storageDomain.open(specToOpen)

  return {
    table<K extends keyof Tables>(name: K): DomainTableHandle<Tables[K]> {
      const raw = domain.table<string, Tables[K]>(String(name))
      const schema = schemas[String(name)] as { parse?: (val: unknown) => Tables[K] } | undefined
      const validate = (val: Tables[K]): Tables[K] =>
        schema && typeof schema.parse === 'function' ? schema.parse(val) : val
      return {
        get(key: string): Tables[K] | undefined {
          return raw.get(key)
        },
        list(): Tables[K][] {
          if (typeof raw.list === 'function') {
            return raw.list()
          }
          return Array.from(raw.entries(), ([, value]) => value)
        },
        async put(key: string, value: Tables[K]): Promise<void> {
          const parsed = validate(value)
          await raw.put(key, parsed)
        },
        async update(
          key: string,
          fn: (cur: Tables[K]) => Tables[K],
        ): Promise<Tables[K]> {
          return raw.update(key, (cur) => validate(fn(cur)))
        },
        async delete(key: string): Promise<boolean> {
          return raw.delete(key)
        },
      }
    },
    async close(): Promise<void> {
      await domain.close()
    },
  }
}

/**
 * Open `dafeiyu_v1` via `@deepseek-ai/dsh-storage-domain`, adapting `KvTable.entries()` to `.list()`.
 * When the host package cannot resolve from a symlinked/non-hoisted plugin root (e.g. `link:`
 * installs), fall back to the exact `DomainSpec` shape returned by `domainTable(schema)`
 * (`{ valueSchema }`) and `defineDomain(spec)` in `@deepseek-ai/dsh-storage-domain` 0.3.x so
 * read-boundary `tableSpec.valueSchema.parse(raw)` succeeds on persisted records.
 */
export async function openDafeiyuStorageDomain(
  storageDomain: DshStorageDomainService,
): Promise<StorageDomainHandle> {
  return openTypedStorageDomain<DafeiyuTables>(
    storageDomain,
    dafeiyuDomainSpec,
    dafeiyuDomainSchemas,
  )
}

/** Open the isolated M3 companion domain `dafeiyu_m3_v1` via `@deepseek-ai/dsh-storage-domain`. */
export async function openM3StorageDomain(
  storageDomain: DshStorageDomainService,
): Promise<M3StorageHandle> {
  return openTypedStorageDomain<M3Tables>(
    storageDomain,
    m3DomainSpec,
    m3DomainSchemas,
  )
}

interface DshUserApprovalModule {
  setApprovalPolicy?(session: DshSession, policy: 'ask' | 'never'): void
}

interface DshLlmModule {
  createUserMessage?(input: {
    content: Array<{ type: 'text'; text: string }>
    source?: Record<string, unknown>
  }): unknown
  boundContextSummary?(summary: string): string
}

const DSH_USER_APPROVAL_PKG = '@deepseek-ai/dsh-user-approval'
const DSH_LLM_PKG = '@deepseek-ai/dsh-llm'

async function applyApprovalPolicyBestEffort(session: DshSession, policy: 'ask' | 'never'): Promise<void> {
  try {
    const mod = (await import(
      /* @vite-ignore */ DSH_USER_APPROVAL_PKG
    )) as Partial<DshUserApprovalModule>
    mod.setApprovalPolicy?.(session, policy)
  } catch {
    // Host-provided `@deepseek-ai/dsh-user-approval` may be absent outside DSH runtime.
  }
}

async function buildCompanionUserMessage(opts: {
  text: string
  source?: {
    kind: 'dafeiyu-proactive' | 'dafeiyu-task-result' | 'dafeiyu-silent-receipt'
    form?: 'notice'
    summary?: string
  }
}): Promise<unknown> {
  let mod: Partial<DshLlmModule> | undefined
  try {
    mod = (await import(/* @vite-ignore */ DSH_LLM_PKG)) as Partial<DshLlmModule>
  } catch {
    // Unit tests run without host-provided `@deepseek-ai/dsh-llm`.
  }

  const normalizedSummary =
    opts.source?.summary !== undefined
      ? typeof mod?.boundContextSummary === 'function'
        ? mod.boundContextSummary(opts.source.summary)
        : opts.source.summary
      : undefined

  const sourcePayload = opts.source
    ? {
        kind: opts.source.kind,
        ...(opts.source.form ? { form: opts.source.form } : {}),
        ...(normalizedSummary !== undefined ? { summary: normalizedSummary } : {}),
      }
    : undefined

  if (typeof mod?.createUserMessage === 'function') {
    return mod.createUserMessage({
      content: [{ type: 'text', text: opts.text }],
      ...(sourcePayload ? { source: sourcePayload } : {}),
    })
  }

  return {
    id: createId('msg'),
    role: 'user',
    content: [{ type: 'text', text: opts.text }],
    ...(sourcePayload ? { source: sourcePayload } : {}),
  }
}

/** Resolve `$DSH_HOME` via DSH `homePaths` service or standard env/OS fallback. */
export function resolveDshHome(ctx: Context): string {
  const homePaths = getOptionalService<DshHomePathsService>(ctx, 'homePaths')
  const fromService = homePaths?.resolveDshHome?.() ?? homePaths?.dshHome
  if (typeof fromService === 'string' && fromService.trim().length > 0) {
    return fromService.trim()
  }
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return fromEnv.trim()
  }
  return path.join(os.homedir(), '.dsh')
}

/** Safely read an optional Cordis service without throwing if unregistered. */
export function getOptionalService<T = unknown>(ctx: Context, name: string): T | undefined {
  const maybeReflectCtx = ctx as unknown as { get?: (n: string) => unknown }
  if (typeof maybeReflectCtx.get === 'function') {
    try {
      return maybeReflectCtx.get(name) as T | undefined
    } catch {
      return undefined
    }
  }
  const direct = (ctx as unknown as Record<string, unknown>)[name]
  return direct as T | undefined
}

export function createDshUserMessage(text: string, origin?: TurnOrigin): DshUserMessage {
  return {
    id: createId('msg'),
    role: 'user',
    content: [{ type: 'text', text }],
    source:
      origin === 'system'
        ? { kind: 'dafeiyu-system', form: 'notice' }
        : { kind: 'user' },
    ...(origin ? { metadata: { origin } } : {}),
  }
}

function normalizeUsage(raw: unknown): TaskRun['usage'] {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const inputTokens = Number(r.inputTokens ?? r.promptTokens ?? r.input_tokens ?? 0)
  const cachedTokens = Number(r.cachedTokens ?? r.cacheReadTokens ?? r.cached_tokens ?? 0)
  const outputTokens = Number(r.outputTokens ?? r.completionTokens ?? r.output_tokens ?? 0)
  if (!Number.isFinite(inputTokens) || !Number.isFinite(cachedTokens) || !Number.isFinite(outputTokens)) {
    return null
  }
  if (inputTokens === 0 && cachedTokens === 0 && outputTokens === 0) {
    return null
  }
  const safeIn = Math.max(0, inputTokens)
  const safeCached = Math.max(0, cachedTokens)
  const safeOut = Math.max(0, outputTokens)
  const cost = typeof r.estimatedCostUsd === 'number' && r.estimatedCostUsd >= 0 ? r.estimatedCostUsd : undefined
  return {
    inputTokens: safeIn,
    cachedTokens: safeCached,
    outputTokens: safeOut,
    billableEquivalentTokens: computeBillableEquivalentTokens({
      inputTokens: safeIn,
      cachedTokens: safeCached,
      outputTokens: safeOut,
    }),
    ...(cost !== undefined ? { estimatedCostUsd: cost } : {}),
  }
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function splitZstdFrames(buf: Buffer): Buffer[] {
  const offsets: number[] = []
  let idx = 0
  while (idx <= buf.length - 4) {
    const found = buf.indexOf(ZSTD_MAGIC, idx)
    if (found === -1) break
    offsets.push(found)
    idx = found + 4
  }
  if (offsets.length === 0) return []
  const frames: Buffer[] = []
  for (let i = 0; i < offsets.length; i += 1) {
    const start = offsets[i]!
    const end = i + 1 < offsets.length ? offsets[i + 1]! : buf.length
    frames.push(buf.subarray(start, end))
  }
  return frames
}

function findZstdSessionPathOnDisk(dshHome: string, sessionId: string): string | null {
  const sessionsRoot = path.join(dshHome, 'sessions')
  if (!fs.existsSync(sessionsRoot)) return null

  const direct = path.join(sessionsRoot, sessionId, 'session.v4.jsonl.zstd')
  if (fs.existsSync(direct)) return direct

  try {
    for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const nested = path.join(sessionsRoot, entry.name, sessionId, 'session.v4.jsonl.zstd')
      if (fs.existsSync(nested)) return nested
    }
  } catch {
    return null
  }
  return null
}

/**
 * Fallback reader for DSH 0.3.x multi-frame `session.v4.jsonl.zstd` logs on disk.
 * Searches both `sessions/<sessionId>/` and `sessions/<cwd-slug>/<sessionId>/` layouts,
 * strictly validates `sessionId` against path traversal, and fails closed to `[]`.
 */
export function readZstdSessionEventsFromDisk(dshHome: string, sessionId: string): unknown[] {
  if (
    !dshHome ||
    !sessionId ||
    sessionId.includes('/') ||
    sessionId.includes('\\') ||
    sessionId.includes('..')
  ) {
    return []
  }
  const zstdDecompress = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer })
    .zstdDecompressSync
  if (typeof zstdDecompress !== 'function') return []

  const zstdPath = findZstdSessionPathOnDisk(dshHome, sessionId)
  if (!zstdPath) return []
  try {
    const raw = fs.readFileSync(zstdPath)
    const frames = splitZstdFrames(raw)
    const events: unknown[] = []
    for (const frame of frames) {
      let text: string
      try {
        text = zstdDecompress(frame).toString('utf8')
      } catch {
        continue
      }
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          events.push(JSON.parse(trimmed))
        } catch {
          // Ignore malformed/partial JSONL lines.
        }
      }
    }
    return events
  } catch {
    return []
  }
}

export function extractTextFromAssistantPayload(payload: unknown): string {
  if (typeof payload === 'string') return payload
  if (!payload || typeof payload !== 'object') return ''
  const rec = payload as Record<string, unknown>
  if (typeof rec.text === 'string' && rec.text.length > 0) return rec.text
  if (typeof rec.outputText === 'string' && rec.outputText.length > 0) return rec.outputText
  if (typeof rec.finalText === 'string' && rec.finalText.length > 0) return rec.finalText
  if (typeof rec.content === 'string' && rec.content.length > 0) return rec.content
  if (Array.isArray(rec.content)) {
    const joined = rec.content
      .map((block) => {
        if (typeof block === 'string') return block
        if (!block || typeof block !== 'object') return ''
        const b = block as Record<string, unknown>
        const bType = b.type ?? b.kind
        if (bType !== undefined && bType !== 'text') return ''
        return typeof b.text === 'string' ? b.text : ''
      })
      .filter(Boolean)
      .join('\n')
    if (joined) return joined
  }
  if (rec.message && typeof rec.message === 'object') {
    const nested = extractTextFromAssistantPayload(rec.message)
    if (nested) return nested
  }
  if (rec.data && typeof rec.data === 'object') {
    const nested = extractTextFromAssistantPayload(rec.data)
    if (nested) return nested
  }
  if (rec.output && typeof rec.output === 'object') {
    const nested = extractTextFromAssistantPayload(rec.output)
    if (nested) return nested
  }
  return ''
}

export function extractLastAssistantTextFromEvents(events: unknown): string {
  if (!Array.isArray(events)) return ''
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i]
    if (!evt || typeof evt !== 'object') continue
    const rec = evt as Record<string, unknown>
    if (rec.type === 'assistant/message' || rec.role === 'assistant') {
      const text = extractTextFromAssistantPayload(rec)
      if (text) return text
    }
  }
  return ''
}

function extractLastAssistantTextFromSession(session: DshSession): string {
  const events = session.getEvents?.() ?? session.events
  const fromEvents = extractLastAssistantTextFromEvents(events)
  if (fromEvents) return fromEvents
  const messages = (session as unknown as { messages?: unknown[] }).messages
  return extractLastAssistantTextFromEvents(messages)
}

function extractUsageFromEvent(rec: Record<string, unknown>): TaskRun['usage'] {
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : undefined
  const dataMsg =
    data?.message && typeof data.message === 'object'
      ? (data.message as Record<string, unknown>)
      : undefined
  const msg =
    rec.message && typeof rec.message === 'object' ? (rec.message as Record<string, unknown>) : undefined
  return (
    normalizeUsage(rec.usage) ??
    normalizeUsage(data?.usage) ??
    normalizeUsage(dataMsg?.usage) ??
    normalizeUsage(msg?.usage)
  )
}

function extractUsageFromEvents(events: unknown): TaskRun['usage'] {
  if (!Array.isArray(events)) return null
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i]
    if (!evt || typeof evt !== 'object') continue
    const u = extractUsageFromEvent(evt as Record<string, unknown>)
    if (u) return u
  }
  return null
}

function extractUsageFromSession(session: DshSession): TaskRun['usage'] {
  const events = session.getEvents?.() ?? session.events
  return extractUsageFromEvents(events)
}

function formatErrorDetail(detail: unknown): string {
  if (detail instanceof Error) return detail.message
  if (typeof detail === 'string') return detail
  if (detail && typeof detail === 'object') {
    const msg = (detail as Record<string, unknown>).message
    if (typeof msg === 'string' && msg.trim()) return msg
  }
  return String(detail)
}

function extractTurnEndFailure(rec: Record<string, unknown>): string | null {
  const payload =
    rec.reason === undefined &&
    rec.stopReason === undefined &&
    rec.error === undefined &&
    rec.data &&
    typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : rec

  if (payload.error) {
    return formatErrorDetail(payload.error)
  }
  const failureReasons = new Set([
    'error',
    'aborted',
    'cancelled',
    'canceled',
    'failed',
    'max-steps',
    'max_steps',
  ])
  const reason = payload.reason ?? payload.stopReason
  if (typeof reason === 'string') {
    if (failureReasons.has(reason)) {
      return `Worker turn ended with reason: ${reason}`
    }
    return null
  }
  if (reason && typeof reason === 'object') {
    const r = reason as Record<string, unknown>
    const kind = typeof r.kind === 'string' ? r.kind : undefined
    if (kind && failureReasons.has(kind)) {
      const detail = r.failure ?? r.message ?? r.error
      return detail
        ? `Worker turn ${kind}: ${formatErrorDetail(detail)}`
        : `Worker turn ended with reason: ${kind}`
    }
  }
  if (payload.aborted === true || payload.cancelled === true || payload.canceled === true) {
    return 'Worker turn aborted'
  }
  return null
}

function mapAccessModeFromHeader(header?: DshSessionHeader): SessionAccessMode | undefined {
  const mode = header?.sandbox ?? header?.permissionMode
  if (mode === 'danger-full-access' || mode === 'workspace-write' || mode === 'readonly') {
    return mode
  }
  if (mode === 'read-only') {
    return 'readonly'
  }
  return undefined
}

const AUTH_ERROR_RE = /\b(401|403|unauthorized|forbidden|invalid[_ ]api[_ ]key|authentication)\b/i
const RETRYABLE_ERROR_RE =
  /\b(429|5\d{2}|rate[ _-]?limit|too many requests|quota|insufficient_quota|overloaded|timeout|timed out|service unavailable|bad gateway|gateway timeout)\b/i
const RETRYABLE_ERR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
])

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Operation aborted')
  err.name = 'AbortError'
  return err
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown }
    if (rec.name === 'AbortError' || rec.code === 'ABORT_ERR') return true
  }
  return false
}

function extractErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const rec = err as Record<string, unknown>
  for (const key of ['status', 'statusCode']) {
    const val = rec[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  if (rec.cause && typeof rec.cause === 'object') {
    return extractErrorStatus(rec.cause)
  }
  return undefined
}

function isRetryableLlmError(err: unknown): boolean {
  const status = extractErrorStatus(err)
  if (status === 401 || status === 403) return false
  const msg = err instanceof Error ? err.message : String(err)
  if (AUTH_ERROR_RE.test(msg)) return false

  if (status !== undefined && (status === 429 || (status >= 500 && status <= 599))) {
    return true
  }
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown }
    if (rec.name === 'TimeoutError') return true
    if (typeof rec.code === 'string' && RETRYABLE_ERR_CODES.has(rec.code)) return true
  }
  return RETRYABLE_ERROR_RE.test(msg)
}

async function streamLlmCompletion(opts: {
  llm: DshLlmService
  model: { provider: string; model: string; reasoningEffort?: string }
  maxTokens?: number
  system: string
  messages: Array<{ role: 'user' | 'assistant'; content: Array<{ type: 'text'; text: string }> }>
  signal: AbortSignal
}): Promise<{ text: string; usage: TaskRunUsage | null }> {
  const { llm, model, maxTokens, system, messages, signal } = opts
  if (signal.aborted) {
    throw createAbortError(signal.reason)
  }

  const prepared = await llm.prepareCall(
    {
      provider: model.provider,
      model: model.model,
      ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    },
    signal,
  )
  if (signal.aborted) {
    throw createAbortError(signal.reason)
  }

  let text = ''
  let usage: TaskRunUsage | null = null
  let sawFinish = false
  let terminalReason: string | undefined
  let terminalFailure: unknown

  for await (const chunk of prepared.stream({
    ...prepared.config,
    system,
    messages,
    signal,
  })) {
    if (signal.aborted) {
      throw createAbortError(signal.reason)
    }
    if (chunk.type === 'error') {
      if (chunk.error instanceof Error) throw chunk.error
      throw new Error(`LLM stream error: ${String(chunk.error ?? 'unknown')}`)
    }
    if (chunk.type === 'usage') {
      const parsedUsage = normalizeUsage(chunk.usage ?? chunk) ?? null
      if (parsedUsage !== null) {
        usage = parsedUsage
      }
      continue
    }
    if (chunk.type === 'finish') {
      sawFinish = true
      if (typeof chunk.reason === 'string') {
        terminalReason = chunk.reason
      } else if (chunk.reason && typeof chunk.reason === 'object') {
        terminalReason = chunk.reason.kind
        terminalFailure = chunk.reason.failure ?? chunk.reason.message
      }
      continue
    }
    if (
      chunk.type === 'text-delta' ||
      chunk.type === 'text' ||
      chunk.type === 'delta' ||
      chunk.type === 'output_text' ||
      chunk.type === 'message'
    ) {
      const piece =
        typeof chunk.delta === 'string'
          ? chunk.delta
          : typeof chunk.text === 'string'
            ? chunk.text
            : ''
      if (piece) text += piece
    }
  }

  if (!sawFinish) {
    throw new Error('LLM stream ended without terminal finish chunk')
  }
  if (
    terminalReason !== 'stop' &&
    terminalReason !== 'max-tokens' &&
    terminalReason !== 'length'
  ) {
    const failureDetail =
      terminalFailure instanceof Error
        ? terminalFailure.message
        : terminalFailure !== undefined
          ? String(terminalFailure)
          : ''
    const err = new Error(
      `LLM finished with reason: ${String(terminalReason)}${failureDetail ? ` (${failureDetail})` : ''}`,
    )
    const failureStatus = extractErrorStatus(terminalFailure)
    if (failureStatus !== undefined) {
      ;(err as unknown as Record<string, unknown>).status = failureStatus
    }
    throw err
  }
  if (!text.trim()) {
    throw new Error('LLM returned empty output')
  }

  return { text, usage }
}

export interface DshRuntimeAdapterOptions {
  ctx: Context
  store: DafeiyuStore
  isArchivedSession?: (sessionId: string) => boolean
  ensureSubagentParent?: () => Promise<{ sessionId: string; agent: DshAgent } | undefined>
}

/**
 * Coordinates DSH runtime primitives (`agents`, `tokenMeter`, `compaction`, `llm`,
 * `sessionController`, `systemPrompt`, `subagents`, `subprocess`) and guarantees `AgentHandle`
 * + per-agent disposer cleanup (`C26`).
 */
export class DshRuntimeAdapter {
  private readonly ctx: Context
  private readonly store: DafeiyuStore
  private readonly isArchivedSession: (sessionId: string) => boolean
  private ensureSubagentParent?: () => Promise<{ sessionId: string; agent: DshAgent } | undefined>

  readonly agentHandles = new Map<string, DshAgentHandle>()
  readonly agentDisposers = new Map<string, () => void>()
  readonly ownershipMap = new Map<string, SessionOwnership>()
  readonly inFlightExternalRunIds = new Set<string>()

  private readonly turnEndListeners = new Map<string, Set<(event: unknown) => void>>()
  private readonly liveWorkerLastText = new Map<string, string>()
  private readonly liveWorkerLastUsage = new Map<string, TaskRun['usage']>()
  private readonly activeSendSessions = new Set<string>()
  private readonly externalRunRefCounts = new Map<string, number>()
  private readonly activeSubagentCounts = new Map<string, number>()
  private readonly deferredDisposals = new Map<string, Array<() => Promise<void> | void>>()
  private subprocessRunner?: SubprocessRunner
  private disposed = false

  constructor(opts: DshRuntimeAdapterOptions) {
    this.ctx = opts.ctx
    this.store = opts.store
    this.isArchivedSession = opts.isArchivedSession ?? (() => false)
    this.ensureSubagentParent = opts.ensureSubagentParent
  }

  setSubagentParentResolver(
    resolver: () => Promise<{ sessionId: string; agent: DshAgent } | undefined>,
  ): void {
    this.ensureSubagentParent = resolver
  }

  getSubprocessRunner(): SubprocessRunner {
    if (!this.subprocessRunner) {
      this.subprocessRunner = new SubprocessRunner({
        getService: () => getOptionalService<DshSubprocessService>(this.ctx, 'subprocess'),
      })
    }
    return this.subprocessRunner
  }

  hasSubagentProvider(name: string): boolean {
    const subagents = getOptionalService<DshSubagentsService>(this.ctx, 'subagents')
    return Boolean(subagents?.getProvider?.(name))
  }

  trackExternalRunId(id: string, active: boolean): void {
    const trimmed = id.trim()
    if (!trimmed) return
    if (active) {
      this.externalRunRefCounts.set(trimmed, (this.externalRunRefCounts.get(trimmed) ?? 0) + 1)
      this.inFlightExternalRunIds.add(trimmed)
      return
    }
    const cur = this.externalRunRefCounts.get(trimmed)
    if (cur === undefined) return
    const next = cur - 1
    if (next <= 0) {
      this.externalRunRefCounts.delete(trimmed)
      this.inFlightExternalRunIds.delete(trimmed)
    } else {
      this.externalRunRefCounts.set(trimmed, next)
    }
  }

  getExcludedExternalRunIds(): Set<string> {
    const excluded = new Set<string>(this.inFlightExternalRunIds)
    for (const run of this.store.table('task_runs').list()) {
      if (run.externalRef) {
        excluded.add(run.externalRef)
      }
    }
    return excluded
  }

  private getDefaultLlmModel(): ModelRef | undefined {
    const defaultModelSvc = getOptionalService<DshAgentDefaultModelService>(
      this.ctx,
      'agentDefaultModel',
    )
    const selected = defaultModelSvc?.currentSelection?.()
    if (selected?.provider && selected?.model) {
      return selected
    }
    return this.store.getSettings().models.primary
  }

  /**
   * Invoke DSH `ctx.llm` with structured single-turn prompt, usage extraction, and transient
   * fallback retries (`429`/`5xx`/timeout/quota), never retrying `401`/`403` or aborts.
   */
  async callLlm(opts: {
    system: string
    prompt: string
    model?: ModelRef
    fallbacks: ModelRef[]
    signal: AbortSignal
  }): Promise<{ text: string; usage: TaskRunUsage | null; modelUsed?: ModelRef }> {
    if (this.disposed) {
      throw new Error('Dafeiyu adapter disposed')
    }
    if (opts.signal.aborted) {
      throw createAbortError(opts.signal.reason)
    }

    const llm = getOptionalService<DshLlmService>(this.ctx, 'llm')
    if (!llm?.prepareCall) {
      throw new Error('DSH llm service unavailable')
    }

    const rawCandidates: Array<ModelRef | undefined> = [
      opts.model ?? this.getDefaultLlmModel(),
      ...opts.fallbacks,
    ]
    const candidates: ModelRef[] = []
    const seen = new Set<string>()
    for (const cand of rawCandidates) {
      if (!cand?.provider || !cand?.model) continue
      const key = `${cand.provider}:${cand.model}:${cand.reasoningEffort ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push(cand)
    }

    if (candidates.length === 0) {
      throw new Error('No LLM model configured or available')
    }

    const messages: Array<{ role: 'user'; content: Array<{ type: 'text'; text: string }> }> = [
      { role: 'user', content: [{ type: 'text', text: opts.prompt }] },
    ]

    let lastError: unknown
    for (let i = 0; i < candidates.length; i += 1) {
      if (opts.signal.aborted) {
        throw createAbortError(opts.signal.reason)
      }
      const candidate = candidates[i]!
      try {
        const res = await streamLlmCompletion({
          llm,
          model: candidate,
          system: opts.system,
          messages,
          signal: opts.signal,
        })
        return {
          text: res.text,
          usage: res.usage,
          modelUsed: candidate,
        }
      } catch (err) {
        lastError = err
        if (isAbortLikeError(err, opts.signal)) {
          throw err
        }
        const hasNext = i < candidates.length - 1
        if (hasNext && isRetryableLlmError(err)) {
          continue
        }
        throw err
      }
    }

    throw lastError instanceof Error ? lastError : new Error('LLM call failed')
  }

  private async flushDeferredDisposals(sessionId: string): Promise<void> {
    const queue = this.deferredDisposals.get(sessionId)
    if (!queue || queue.length === 0) return
    this.deferredDisposals.delete(sessionId)
    await Promise.allSettled(queue.map((fn) => Promise.resolve(fn())))
  }

  private async resolveSubagentParent(
    explicitSessionId?: string,
  ): Promise<{ sessionId: string; agent: DshAgent }> {
    if (explicitSessionId) {
      const explicitAgent = this.getAgent(explicitSessionId)
      if (explicitAgent) {
        return { sessionId: explicitSessionId, agent: explicitAgent }
      }
    }
    if (this.ensureSubagentParent) {
      const resolved = await this.ensureSubagentParent()
      if (resolved?.sessionId && resolved.agent) {
        return resolved
      }
    }
    for (const [sessionId, ownership] of this.ownershipMap.entries()) {
      if (ownership.role === 'steward' && !this.isArchivedSession(sessionId)) {
        const agent = this.getAgent(sessionId)
        if (agent) {
          return { sessionId, agent }
        }
      }
    }
    throw new Error('No active companion session available as subagent parent')
  }

  /**
   * Start a `ctx.subagents` activation anchored to the live active companion parent agent and
   * reference-count that parent session so handle disposal waits until settle.
   */
  async startSubagentActivation(opts: {
    provider: string
    label: string
    cwd: string
    prompt: string
    signal: AbortSignal
    parentSessionId?: string
  }): Promise<{
    childId: string
    result: Promise<unknown>
    dispose: () => Promise<void>
  }> {
    if (this.disposed) {
      throw new Error('Dafeiyu adapter disposed')
    }
    const subagents = getOptionalService<DshSubagentsService>(this.ctx, 'subagents')
    if (!subagents?.startActivation) {
      throw new Error('DSH subagents service is unavailable')
    }

    const { sessionId: parentSessionId, agent: parentAgent } = await this.resolveSubagentParent(
      opts.parentSessionId,
    )
    if (this.disposed) {
      throw new Error('Dafeiyu adapter disposed')
    }

    this.activeSubagentCounts.set(
      parentSessionId,
      (this.activeSubagentCounts.get(parentSessionId) ?? 0) + 1,
    )

    let released = false
    const releaseParentRef = async (): Promise<void> => {
      if (released) return
      released = true
      const cur = this.activeSubagentCounts.get(parentSessionId)
      if (cur === undefined) return
      const next = cur - 1
      if (next <= 0) {
        this.activeSubagentCounts.delete(parentSessionId)
        await this.flushDeferredDisposals(parentSessionId)
      } else {
        this.activeSubagentCounts.set(parentSessionId, next)
      }
    }

    let activation: DshSubagentActivation
    try {
      activation = await subagents.startActivation({
        provider: opts.provider,
        label: opts.label,
        cwd: opts.cwd,
        prompt: opts.prompt,
        parent: parentAgent,
        signal: opts.signal,
        delivery: 'caller',
      })
    } catch (err) {
      await releaseParentRef()
      throw err
    }

    if (this.disposed) {
      Promise.resolve(activation.result).catch(() => {})
      await Promise.resolve(activation.dispose()).catch(() => {})
      await releaseParentRef()
      throw new Error('Dafeiyu adapter disposed')
    }

    const wrappedResult = activation.result.then(
      async (value) => {
        await releaseParentRef()
        return value
      },
      async (err) => {
        await releaseParentRef()
        throw err
      },
    )

    return {
      childId: activation.childId,
      result: wrappedResult,
      dispose: async () => {
        await Promise.resolve(activation.dispose())
      },
    }
  }

  getSentinelEnv(): SentinelEnv {
    return {
      homeDir: os.homedir(),
      dshHome: this.store.paths.dshHome,
      platform: process.platform,
    }
  }

  registerOwnership(sessionId: string, ownership: SessionOwnership): void {
    this.ownershipMap.set(sessionId, ownership)
  }

  /** Update only `turnOrigin` for an already-registered session, returning the prior origin. */
  setTurnOrigin(sessionId: string, origin: TurnOrigin): TurnOrigin | undefined {
    const current = this.ownershipMap.get(sessionId)
    if (!current) return undefined
    const previous = current.turnOrigin
    if (previous !== origin) {
      this.ownershipMap.set(sessionId, { ...current, turnOrigin: origin })
    }
    return previous
  }

  /** Best-effort unregister of a legacy workspace ID if the host registry exposes remove/delete. */
  async tryRemoveWorkspaceFromRegistry(workspaceId: string): Promise<boolean> {
    const registry = getOptionalService<DshWorkspaceRegistryService>(this.ctx, 'workspaceRegistry')
    if (!registry || !workspaceId.trim()) return false
    const fn = registry.remove ?? registry.delete
    if (typeof fn !== 'function') return false
    try {
      await fn.call(registry, workspaceId)
      return true
    } catch {
      return false
    }
  }

  /** Resolve a legacy M2 workspace strictly by filesystem path — never by display name. */
  async resolveLegacyWorkspaceByPath(
    workspaceDir: string,
  ): Promise<{ id: string; title?: string; path: string } | null> {
    const registry = getOptionalService<DshWorkspaceRegistryService>(this.ctx, 'workspaceRegistry')
    if (!registry?.resolveByPath) return null
    const found = await registry.resolveByPath(workspaceDir)
    if (!found) return null
    const resolvedId = found.id ?? (found as { workspaceId?: string }).workspaceId
    if (typeof resolvedId !== 'string' || resolvedId.trim().length === 0) return null
    return {
      id: resolvedId,
      ...(found.title !== undefined ? { title: found.title } : {}),
      path: found.path,
    }
  }

  /** Create a hidden `origin: 'side'` M3 companion session using zero-preset `setup(agentCtx)`. */
  async createCompanionSideSession(opts: {
    sessionId: string
    cwd: string
    title?: string
    modelRef?: ModelRef
    setup: (agentCtx: Context, agent?: DshAgent) => Promise<void> | void
  }): Promise<DshAgent> {
    if (this.disposed) {
      throw new Error('Dafeiyu adapter disposed')
    }
    const agents = getOptionalService<DshAgentsService>(this.ctx, 'agents')
    if (!agents?.create) {
      throw new Error('DSH agents service is unavailable')
    }
    const agentOptions = opts.modelRef
      ? {
          provider: opts.modelRef.provider,
          model: opts.modelRef.model,
          ...(opts.modelRef.reasoningEffort ? { reasoningEffort: opts.modelRef.reasoningEffort } : {}),
        }
      : { ...this.getModelOptions() }

    let handle: DshAgentHandle | undefined
    try {
      handle = await agents.create({
        sessionId: opts.sessionId,
        meta: {
          cwd: opts.cwd,
          origin: 'side',
          ...(opts.title !== undefined ? { title: opts.title } : {}),
        },
        agentOptions,
        setup: async (agentCtx, agent) => {
          await opts.setup(agentCtx, agent)
        },
      })
    } catch (err) {
      this.cleanupAgent(opts.sessionId)
      if (handle) {
        await handle.dispose().catch(() => {})
      }
      throw err
    }

    if (this.disposed) {
      this.cleanupAgent(opts.sessionId)
      await handle.dispose().catch(() => {})
      throw new Error('Dafeiyu adapter disposed')
    }

    this.agentHandles.set(opts.sessionId, handle)
    await applyApprovalPolicyBestEffort(handle.agent.session, 'ask')
    return handle.agent
  }

  /** Resume a persisted `origin: 'side'` M3 companion session with zero-preset `setup(agentCtx)`. */
  async resumeCompanionSideSession(opts: {
    sessionId: string
    modelRef?: ModelRef
    setup: (agentCtx: Context, agent?: DshAgent) => Promise<void> | void
  }): Promise<DshAgent> {
    if (this.disposed) {
      throw new Error('Dafeiyu adapter disposed')
    }
    const agents = getOptionalService<DshAgentsService>(this.ctx, 'agents')
    if (!agents?.resume) {
      throw new Error('DSH agents.resume service is unavailable')
    }
    const agentOptions = opts.modelRef
      ? {
          provider: opts.modelRef.provider,
          model: opts.modelRef.model,
          ...(opts.modelRef.reasoningEffort ? { reasoningEffort: opts.modelRef.reasoningEffort } : {}),
        }
      : { ...this.getModelOptions() }

    let handle: DshAgentHandle | undefined
    try {
      handle = await agents.resume({
        resumeSessionId: opts.sessionId,
        agentOptions,
        setup: async (agentCtx, agent) => {
          await opts.setup(agentCtx, agent)
        },
      })
    } catch (err) {
      this.cleanupAgent(opts.sessionId)
      if (handle) {
        await handle.dispose().catch(() => {})
      }
      throw err
    }

    if (this.disposed) {
      this.cleanupAgent(opts.sessionId)
      await handle.dispose().catch(() => {})
      throw new Error('Dafeiyu adapter disposed')
    }

    try {
      this.agentHandles.set(opts.sessionId, handle)
      await applyApprovalPolicyBestEffort(handle.agent.session, 'ask')
      return handle.agent
    } catch (err) {
      this.agentHandles.delete(opts.sessionId)
      this.cleanupAgent(opts.sessionId)
      await handle.dispose().catch(() => {})
      throw err
    }
  }

  /** Read live session events or open cold persisted `session.v4.jsonl.zstd` via `sessionData` / disk fallback. */
  async readSessionHistoryEvents(sessionId: string): Promise<unknown[]> {
    const liveSessions = getOptionalService<DshSessionsService>(this.ctx, 'sessions')
    const live = liveSessions?.get?.(sessionId) ?? this.getAgent(sessionId)?.session
    if (live) {
      if (typeof live.getEvents === 'function') {
        const events = live.getEvents()
        if (Array.isArray(events) && events.length > 0) return events
      }
      if (Array.isArray(live.events) && live.events.length > 0) {
        return live.events
      }
    }

    const sessionData = getOptionalService<DshSessionDataService>(this.ctx, 'sessionData')
    if (sessionData?.open) {
      try {
        const handle = await sessionData.open(sessionId, { mode: 'read' })
        try {
          if (typeof handle.readEvents === 'function') {
            const events = await handle.readEvents()
            if (Array.isArray(events) && events.length > 0) return events
          }
          if (typeof handle.load === 'function') {
            const loaded = await handle.load()
            if (Array.isArray(loaded?.events) && loaded.events.length > 0) return loaded.events
          }
          if (Array.isArray(handle.events) && handle.events.length > 0) {
            return handle.events
          }
        } finally {
          await handle.close?.().catch(() => {})
        }
      } catch {
        // Fall through to direct disk zstd fallback.
      }
    }

    return readZstdSessionEventsFromDisk(this.store.paths.dshHome, sessionId)
  }

  /** Send a proactive or task-result notice to a live companion session via `agent.followup()`. */
  async sendCompanionNotice(
    sessionId: string,
    opts: {
      kind: 'dafeiyu-proactive' | 'dafeiyu-task-result'
      summary: string
      text: string
    },
  ): Promise<boolean> {
    const agent = this.getAgent(sessionId)
    if (!agent) return false
    const msg = await buildCompanionUserMessage({
      text: opts.text,
      source: {
        kind: opts.kind,
        form: 'notice',
        summary: opts.summary,
      },
    })
    await agent.followup(msg)
    return true
  }

  /** Inject silent context into a live companion session with zero LLM wakeup via `agent.inject()`. */
  async injectCompanionSilentReceipt(sessionId: string, text: string): Promise<boolean> {
    const agent = this.getAgent(sessionId)
    if (!agent) return false
    const msg = await buildCompanionUserMessage({
      text,
      source: {
        kind: 'dafeiyu-silent-receipt',
      },
    })
    await agent.inject(msg)
    return true
  }

  /** Dispose a tracked agent handle cleanly and remove per-agent disposers. */
  async disposeAgentHandle(sessionId: string): Promise<void> {
    this.cleanupAgent(sessionId)
    this.activeSendSessions.delete(sessionId)
    const handle = this.agentHandles.get(sessionId)
    this.agentHandles.delete(sessionId)
    if (handle) {
      if ((this.activeSubagentCounts.get(sessionId) ?? 0) > 0) {
        const queue = this.deferredDisposals.get(sessionId) ?? []
        queue.push(() => handle.dispose())
        this.deferredDisposals.set(sessionId, queue)
      } else {
        await handle.dispose().catch(() => {})
      }
    }
  }

  unregisterOwnership(sessionId: string): void {
    this.ownershipMap.delete(sessionId)
  }

  resolveOwnership(sessionId: string, agent?: DshAgent): SessionOwnership | undefined {
    if (!sessionId) return undefined

    if (this.isArchivedSession(sessionId)) {
      return {
        role: 'steward',
        turnOrigin: 'user',
        accessMode: 'readonly',
        permissionTier: 'readonly',
        cwd: this.store.paths.workspaceDir,
      }
    }

    const recorded = this.ownershipMap.get(sessionId)
    if (!recorded) return undefined

    if (recorded.role === 'steward') {
      const liveHeader = agent?.session?.header ?? this.getAgent(sessionId)?.session?.header
      const headerMode = mapAccessModeFromHeader(liveHeader)
      const accessMode = headerMode ?? recorded.accessMode
      return {
        ...recorded,
        accessMode,
      }
    }

    return recorded
  }

  getAgent(sessionId: string): DshAgent | undefined {
    const handle = this.agentHandles.get(sessionId)
    if (handle) return handle.agent
    return getOptionalService<DshAgentsService>(this.ctx, 'agents')?.get?.(sessionId)
  }

  trackAgentDisposer(sessionId: string, disposer: () => void): void {
    const prev = this.agentDisposers.get(sessionId)
    let cleaned = false
    this.agentDisposers.set(sessionId, () => {
      if (cleaned) return
      cleaned = true
      try {
        disposer()
      } finally {
        prev?.()
      }
    })
  }

  cleanupAgent(sessionId: string): void {
    const disposer = this.agentDisposers.get(sessionId)
    this.agentDisposers.delete(sessionId)
    if (disposer) {
      try {
        disposer()
      } catch {
        // Best-effort disposer cleanup
      }
    }
    const listeners = this.turnEndListeners.get(sessionId)
    this.turnEndListeners.delete(sessionId)
    if (listeners && listeners.size > 0) {
      const err = new Error(`Agent session "${sessionId}" disposed before turn/end`)
      for (const cb of Array.from(listeners)) {
        try {
          cb({ error: err })
        } catch {
          // Ignore listener cleanup errors
        }
      }
    }
  }

  async disposeWorkerSession(sessionId: string): Promise<void> {
    this.cleanupAgent(sessionId)
    this.activeSendSessions.delete(sessionId)
    this.liveWorkerLastText.delete(sessionId)
    this.liveWorkerLastUsage.delete(sessionId)
    const handle = this.agentHandles.get(sessionId)
    this.agentHandles.delete(sessionId)
    if (handle) {
      await handle.dispose().catch(() => {})
    }
  }

  handleAgentDisposed(sessionId: string): void {
    this.cleanupAgent(sessionId)
    this.activeSendSessions.delete(sessionId)
    this.liveWorkerLastText.delete(sessionId)
    this.liveWorkerLastUsage.delete(sessionId)
    this.agentHandles.delete(sessionId)
    const owned = this.ownershipMap.get(sessionId)
    if (owned?.role === 'worker') {
      this.ownershipMap.delete(sessionId)
    }
  }

  notifyTurnEnd(sessionId: string, event: unknown): void {
    const listeners = this.turnEndListeners.get(sessionId)
    if (!listeners || listeners.size === 0) return
    for (const cb of Array.from(listeners)) {
      try {
        cb(event)
      } catch {
        // Ignore listener errors
      }
    }
  }

  private getModelOptions(): Record<string, unknown> {
    const settings = this.store.getSettings()
    const primary = settings.models.primary
    if (primary) {
      return {
        provider: primary.provider,
        model: primary.model,
        ...(primary.reasoningEffort ? { reasoningEffort: primary.reasoningEffort } : {}),
      }
    }
    const defaultModelSvc = getOptionalService<DshAgentDefaultModelService>(
      this.ctx,
      'agentDefaultModel',
    )
    const selected = defaultModelSvc?.currentSelection?.()
    if (selected?.provider && selected?.model) {
      return {
        provider: selected.provider,
        model: selected.model,
        ...(selected.reasoningEffort ? { reasoningEffort: selected.reasoningEffort } : {}),
      }
    }
    return {}
  }

  createDshSessionRunner(): DshSessionRunner {
    return {
      probe: async (): Promise<ExecutorProbeResult> => {
        const agents = getOptionalService<DshAgentsService>(this.ctx, 'agents')
        if (!agents) {
          return { available: false, reason: 'DSH agents service unavailable' }
        }
        return { available: true }
      },

      createWorkerSession: async ({ presetId, cwd }) => {
        const agents = getOptionalService<DshAgentsService>(this.ctx, 'agents')
        if (!agents) {
          throw new Error('DSH agents service unavailable')
        }
        const sessionId = createId('wkr')
        let handle: DshAgentHandle
        try {
          handle = await agents.create({
            sessionId,
            meta: {
              cwd,
              origin: 'side',
              agentPreset: presetId,
            },
            agentOptions: {
              ...this.getModelOptions(),
              maxSteps: DEFAULTS.taskMaxSteps,
            },
            setup: async (agentCtx, agent) => {
              const presets = getOptionalService<DshAgentPresetsService>(this.ctx, 'agentPresets')
              if (presets?.mount) {
                await presets.mount(agentCtx, presetId)
              }
              let stepCount = 0
              const stopStepWatch = agentCtx.on('session/event' as never, ((
                sess: { id?: string } | undefined,
                evt: Record<string, unknown> | undefined,
              ) => {
                if (!evt || typeof evt !== 'object') return
                const evtSessId = sess?.id ?? agent.session?.id
                if (evtSessId !== sessionId) return
                if (evt.type === 'assistant/message') {
                  const text = extractTextFromAssistantPayload(evt)
                  if (text) this.liveWorkerLastText.set(sessionId, text)
                  const usage = extractUsageFromEvent(evt)
                  if (usage) this.liveWorkerLastUsage.set(sessionId, usage)
                }
                if (evt.type !== 'step/end') return
                stepCount += 1
                if (stepCount >= DEFAULTS.taskMaxSteps) {
                  void agent.cancel?.()
                }
              }) as never)
              this.trackAgentDisposer(sessionId, stopStepWatch)
            },
          })
        } catch (err) {
          this.cleanupAgent(sessionId)
          throw err
        }

        this.agentHandles.set(sessionId, handle)
        return { sessionId }
      },

      sendAndWait: async (sessionId, prompt, signal) => {
        const agent = this.getAgent(sessionId)
        if (!agent) {
          throw new Error(`Worker session "${sessionId}" is not live`)
        }
        if (signal.aborted) {
          throw new Error(`Worker session "${sessionId}" aborted before send`)
        }

        let setListener = this.turnEndListeners.get(sessionId)
        if (!setListener) {
          setListener = new Set()
          this.turnEndListeners.set(sessionId, setListener)
        }

        let cleanupWaiter!: () => void
        let lastLiveAssistantText = ''
        let lastLiveUsage: TaskRun['usage'] = null
        this.liveWorkerLastText.delete(sessionId)
        this.liveWorkerLastUsage.delete(sessionId)

        const onGlobalSessionEvent = (
          sess: { id?: string } | undefined,
          evt: Record<string, unknown> | undefined,
        ) => {
          if (!evt || typeof evt !== 'object') return
          const evtSessId =
            sess?.id ??
            (typeof evt.sessionId === 'string' ? evt.sessionId : undefined)
          if (evtSessId !== sessionId) return
          if (evt.type === 'assistant/message') {
            const t = extractTextFromAssistantPayload(evt)
            if (t) {
              lastLiveAssistantText = t
              this.liveWorkerLastText.set(sessionId, t)
            }
            const u = extractUsageFromEvent(evt)
            if (u) {
              lastLiveUsage = u
              this.liveWorkerLastUsage.set(sessionId, u)
            }
          }
        }
        const ctxOn = this.ctx.on as unknown as
          | ((name: string, fn: (...args: any[]) => void, opts?: { global?: boolean }) => () => void)
          | undefined
        const offLiveEvent =
          typeof ctxOn === 'function'
            ? ctxOn.call(this.ctx, 'session/event', onGlobalSessionEvent, { global: true })
            : undefined

        const resultPromise = new Promise<{
          text: string
          usage: TaskRun['usage']
          sessionId: string
        }>((resolve, reject) => {
          let settled = false
          const cleanup = () => {
            setListener?.delete(onTurnEnd)
            offLiveEvent?.()
            signal.removeEventListener('abort', onAbort)
          }
          cleanupWaiter = () => {
            settled = true
            cleanup()
          }
          const onAbort = () => {
            if (settled) return
            settled = true
            cleanup()
            void agent.cancel?.()
            reject(new Error(`Worker session "${sessionId}" aborted`))
          }
          const onTurnEnd = (event: unknown) => {
            if (settled) return
            settled = true
            cleanup()
            const rec = (event && typeof event === 'object' ? event : {}) as Record<string, unknown>
            const failureMsg = extractTurnEndFailure(rec)
            if (failureMsg) {
              reject(new Error(failureMsg))
              return
            }
            const syncText =
              extractTextFromAssistantPayload(rec.message ?? rec.output ?? rec) ||
              lastLiveAssistantText ||
              this.liveWorkerLastText.get(sessionId) ||
              extractLastAssistantTextFromSession(agent.session)
            const syncUsage =
              extractUsageFromEvent(rec) ??
              lastLiveUsage ??
              this.liveWorkerLastUsage.get(sessionId) ??
              extractUsageFromSession(agent.session)
            if (syncText) {
              resolve({ text: syncText, usage: syncUsage, sessionId })
              return
            }
            void this.readSessionHistoryEvents(sessionId)
              .then((events) => {
                const persistedText = extractLastAssistantTextFromEvents(events)
                const persistedUsage = syncUsage ?? extractUsageFromEvents(events)
                resolve({ text: persistedText, usage: persistedUsage, sessionId })
              })
              .catch(() => {
                resolve({ text: '', usage: syncUsage, sessionId })
              })
          }

          setListener.add(onTurnEnd)
          signal.addEventListener('abort', onAbort, { once: true })
        })

        this.activeSendSessions.add(sessionId)
        try {
          await agent.followup(createDshUserMessage(prompt))
          return await resultPromise
        } catch (err) {
          cleanupWaiter()
          resultPromise.catch(() => {})
          throw err
        } finally {
          this.activeSendSessions.delete(sessionId)
        }
      },

      cancelSession: async (sessionId) => {
        const agent = this.getAgent(sessionId)
        await agent?.cancel?.()
        const sessionController = getOptionalService<DshSessionControllerService>(
          this.ctx,
          'sessionController',
        )
        await sessionController?.cancel?.(sessionId).catch(() => {})
        if (!this.activeSendSessions.has(sessionId)) {
          await this.disposeWorkerSession(sessionId)
        }
      },

      archiveOrDisposeSession: async (sessionId) => {
        this.cleanupAgent(sessionId)
        const handle = this.agentHandles.get(sessionId)
        this.agentHandles.delete(sessionId)
        if (handle) {
          await handle.dispose().catch(() => {})
        }
        const sessionController = getOptionalService<DshSessionControllerService>(
          this.ctx,
          'sessionController',
        )
        await sessionController?.archive?.(sessionId).catch(() => {})
      },
    }
  }

  async disposeAllWorkers(): Promise<void> {
    const workerIds: string[] = []
    for (const [sessionId, ownership] of this.ownershipMap.entries()) {
      if (ownership.role === 'worker') {
        workerIds.push(sessionId)
      }
    }
    for (const sessionId of this.agentHandles.keys()) {
      if (sessionId.startsWith('wkr_') && !workerIds.includes(sessionId)) {
        workerIds.push(sessionId)
      }
    }
    await Promise.allSettled(
      workerIds.map(async (sessionId) => {
        this.ownershipMap.delete(sessionId)
        const agent = this.getAgent(sessionId)
        await agent?.cancel?.()
        await this.disposeWorkerSession(sessionId)
      }),
    )
  }

  async disposeAll(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    for (const sessionId of Array.from(this.agentDisposers.keys())) {
      this.cleanupAgent(sessionId)
    }

    const handles = Array.from(this.agentHandles.values())
    const deferred = Array.from(this.deferredDisposals.values()).flat()
    this.agentHandles.clear()
    this.ownershipMap.clear()
    this.turnEndListeners.clear()
    this.liveWorkerLastText.clear()
    this.liveWorkerLastUsage.clear()
    this.deferredDisposals.clear()
    this.activeSubagentCounts.clear()
    this.externalRunRefCounts.clear()
    this.inFlightExternalRunIds.clear()

    await Promise.allSettled([
      ...handles.map((h) => h.dispose()),
      ...deferred.map((fn) => Promise.resolve(fn())),
    ])
  }
}

export function getActiveSessionId(ctx: Context): string | undefined {
  const agent = getOptionalService<DshAgent>(ctx, 'agent')
  if (agent?.session?.id) return agent.session.id
  const session = getOptionalService<DshSession>(ctx, 'session')
  if (session?.id) return session.id
  return getOptionalService<string>(ctx, 'sessionId')
}
