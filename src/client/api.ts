import * as React from 'react'
import { API_PREFIX } from '../shared/constants.js'
import type {
  ApiErrorBody,
  AttentionItem,
  PermissionTier,
  SettingsState,
  StewardSegment,
  TaskCard,
  TaskCardStatus,
  TaskRun,
} from '../shared/schemas.js'
import type { LeaseStatus } from '../host/lease.js'

export interface BootstrapState {
  onboarded: boolean
  lease: LeaseStatus
  activeSegment: StewardSegment | null
  segments: StewardSegment[]
  counts?: {
    totalTasks?: number
    activeTasks?: number
    runningTasks?: number
    candidateTasks?: number
    waitingHumanTasks?: number
    openAttention?: number
    byStatus?: Partial<Record<TaskCardStatus, number>>
  }
  settings?: SettingsState
}

export interface OnboardPayload {
  displayName?: string
  language?: 'zh' | 'en'
  timezone?: string
  allowlistRoots?: string[]
  quietHours?: { start: string; end: string }
  stewardFallbackEnabled?: boolean
}

export interface CreateTaskPayload {
  title: string
  description?: string
  priority?: 'low' | 'normal' | 'high'
  engine?: 'dsh' | 'codex' | 'agy' | 'manual'
  cwd?: string
  tags?: string[]
  followUpAt?: string
  isCandidate?: boolean
  sourceRef?: string
}

export interface PatchTaskPayload {
  title?: string
  description?: string
  status?: TaskCardStatus
  priority?: 'low' | 'normal' | 'high'
  engine?: 'dsh' | 'codex' | 'agy' | 'manual'
  cwd?: string
  tags?: string[]
  progressNote?: string
  followUpAt?: string
}

export interface DispatchTaskPayload {
  prompt?: string
  engine?: 'dsh' | 'codex' | 'agy'
  cwd?: string
  permissionTier?: PermissionTier
  title?: string
  description?: string
}

export interface ResolveAttentionPayload {
  decision: 'allow_once' | 'allow_and_add' | 'deny' | 'dismiss' | 'answer'
  answer?: string
}

export interface HandoffResponse {
  segmentId: string
  seq: number
  handoffFile: string
  markdown: string
}

export interface RunOutputResponse {
  runId: string
  run: TaskRun
  output: string
}

export class DafeiyuApiError extends Error {
  readonly status: number
  readonly code: string
  readonly ownerPid?: number
  readonly details?: unknown

  constructor(opts: {
    status: number
    code: string
    message: string
    ownerPid?: number
    details?: unknown
  }) {
    super(opts.message)
    this.name = 'DafeiyuApiError'
    this.status = opts.status
    this.code = opts.code
    this.ownerPid = opts.ownerPid
    this.details = opts.details
  }
}

export function isPassiveModeError(err: unknown): err is DafeiyuApiError {
  return (
    err instanceof DafeiyuApiError &&
    err.status === 409 &&
    (err.code === 'passive_mode' || err.code === 'lease_held')
  )
}

export function formatApiError(err: unknown): string {
  if (err instanceof DafeiyuApiError) {
    if (isPassiveModeError(err) && err.ownerPid) {
      return `${err.message} (PID ${err.ownerPid})`
    }
    return err.message
  }
  if (err instanceof Error) return err.message
  return String(err)
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Typed HTTP client for `/__dafeiyu/*` endpoints.
 * Enforces `same-origin` credentials, `X-Dafeiyu-CSRF: 1` on mutations,
 * and omits `Content-Type` on body-less requests.
 */
export class DafeiyuApiClient {
  private readonly fetchImpl: FetchLike

  constructor(fetchImpl?: FetchLike) {
    this.fetchImpl =
      fetchImpl ??
      ((input, init) => {
        if (typeof globalThis.fetch !== 'function') {
          return Promise.reject(new Error('Fetch API is unavailable in this environment'))
        }
        return globalThis.fetch(input, init)
      })
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH',
    routePath: string,
    opts?: { body?: unknown; signal?: AbortSignal },
  ): Promise<T> {
    const headers: Record<string, string> = {}
    const isMutation = method !== 'GET'
    if (isMutation) {
      headers['X-Dafeiyu-CSRF'] = '1'
    }

    let encodedBody: string | undefined
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      encodedBody = JSON.stringify(opts.body)
    }

    const res = await this.fetchImpl(`${API_PREFIX}${routePath}`, {
      method,
      credentials: 'same-origin',
      headers,
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    })

    const rawText = await res.text()
    let parsed: unknown = null
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }
    }

    if (!res.ok) {
      const errBody = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ApiErrorBody> & {
        code?: string
      }
      throw new DafeiyuApiError({
        status: res.status,
        code: errBody.code ?? errBody.error ?? `http_${res.status}`,
        message: errBody.message ?? `Request failed with status ${res.status}`,
        ownerPid: typeof errBody.ownerPid === 'number' ? errBody.ownerPid : undefined,
        details: errBody.details,
      })
    }

    return (parsed ?? {}) as T
  }

  getState(signal?: AbortSignal): Promise<BootstrapState> {
    return this.request<BootstrapState>('GET', '/state', { signal })
  }

  completeOnboarding(
    patch: OnboardPayload,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: BootstrapState; activeSegment: StewardSegment }> {
    return this.request('POST', '/onboard', { body: patch, signal })
  }

  patchSettings(
    patch: Partial<SettingsState>,
    signal?: AbortSignal,
  ): Promise<{ settings: SettingsState }> {
    return this.request('PATCH', '/settings', { body: patch, signal })
  }

  takeoverLease(signal?: AbortSignal): Promise<{ ok: boolean; lease: LeaseStatus }> {
    return this.request('POST', '/lease/takeover', { signal })
  }

  rotateSegment(
    reason: 'manual' | 'daily_rollover' = 'manual',
    signal?: AbortSignal,
  ): Promise<{ segment: StewardSegment }> {
    return this.request('POST', '/segments/rotate', { body: { reason }, signal })
  }

  getSegmentHandoff(segmentId: string, signal?: AbortSignal): Promise<HandoffResponse> {
    return this.request('GET', `/segments/${encodeURIComponent(segmentId)}/handoff`, { signal })
  }

  listTasks(
    filter?: { status?: TaskCardStatus[]; engine?: string },
    signal?: AbortSignal,
  ): Promise<{ tasks: TaskCard[] }> {
    const params = new URLSearchParams()
    if (filter?.status && filter.status.length > 0) {
      params.set('status', filter.status.join(','))
    }
    if (filter?.engine) {
      params.set('engine', filter.engine)
    }
    const qs = params.toString()
    return this.request('GET', qs ? `/tasks?${qs}` : '/tasks', { signal })
  }

  createTask(
    payload: CreateTaskPayload,
    signal?: AbortSignal,
  ): Promise<{ card: TaskCard | null; deduplicated: boolean }> {
    return this.request('POST', '/tasks', { body: payload, signal })
  }

  patchTask(
    taskId: string,
    patch: PatchTaskPayload,
    signal?: AbortSignal,
  ): Promise<{ card: TaskCard }> {
    return this.request('PATCH', `/tasks/${encodeURIComponent(taskId)}`, { body: patch, signal })
  }

  dispatchTask(
    taskId: string,
    payload?: DispatchTaskPayload,
    signal?: AbortSignal,
  ): Promise<{
    card: TaskCard
    run?: TaskRun
    attention?: AttentionItem
    status: string
    reason?: string
  }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/dispatch`, {
      ...(payload !== undefined ? { body: payload } : {}),
      signal,
    })
  }

  cancelTask(taskId: string, signal?: AbortSignal): Promise<{ card: TaskCard }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`, { signal })
  }

  acceptCandidate(taskId: string, signal?: AbortSignal): Promise<{ card: TaskCard }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/accept`, { signal })
  }

  dismissCandidate(taskId: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/dismiss`, { signal })
  }

  answerTaskQuestion(
    taskId: string,
    answer: string,
    signal?: AbortSignal,
  ): Promise<{ run: TaskRun }> {
    return this.request('POST', `/tasks/${encodeURIComponent(taskId)}/answer`, {
      body: { answer },
      signal,
    })
  }

  listTaskRuns(taskId: string, signal?: AbortSignal): Promise<{ runs: TaskRun[] }> {
    return this.request('GET', `/tasks/${encodeURIComponent(taskId)}/runs`, { signal })
  }

  getRunOutput(runId: string, signal?: AbortSignal): Promise<RunOutputResponse> {
    return this.request('GET', `/runs/${encodeURIComponent(runId)}/output`, { signal })
  }

  listAttention(
    status: 'open' | 'all' = 'open',
    signal?: AbortSignal,
  ): Promise<{ items: AttentionItem[] }> {
    return this.request('GET', `/attention?status=${encodeURIComponent(status)}`, { signal })
  }

  resolveAttention(
    attentionId: string,
    resolution: ResolveAttentionPayload,
    signal?: AbortSignal,
  ): Promise<{ item: AttentionItem }> {
    return this.request('POST', `/attention/${encodeURIComponent(attentionId)}/resolve`, {
      body: resolution,
      signal,
    })
  }
}

export const FALLBACK_EN: Record<string, string> = {
  'meta.title': 'Dafeiyu',
  panel: 'Dafeiyu',
  'sidebar.label': 'Dafeiyu',
  'sidebar.attentionBadge': '{count} items need attention',
  'sidebar.passiveBadge': 'Passive',
  'onboarding.title': 'Meet Dafeiyu',
  'onboarding.subtitle': 'Your continuous personal steward in DSH.',
  'onboarding.step1Title': '1. Allowed workspace folders',
  'onboarding.step1Hint': 'Choose directories where Dafeiyu tasks may inspect or modify files.',
  'onboarding.addRootPlaceholder': 'Enter an absolute workspace path',
  'onboarding.addRootButton': 'Add folder',
  'onboarding.step2Title': '2. Quiet hours and timezone',
  'onboarding.quietStartLabel': 'Quiet start',
  'onboarding.quietEndLabel': 'Quiet end',
  'onboarding.timezoneLabel': 'Timezone',
  'onboarding.step3Title': '3. Ready to begin',
  'onboarding.step3Body':
    'Dafeiyu manages long-running tasks in isolated sessions and rotates context automatically so your main conversation stays sharp.',
  'onboarding.startButton': 'Start continuous steward',
  'onboarding.starting': 'Starting...',
  'onboarding.loading': 'Loading Dafeiyu state...',
  'onboarding.passiveNotice':
    'Another DSH process (PID {pid}) currently holds the active lease. Actions are read-only until you take over.',
  'onboarding.takeOverButton': 'Take over lease',
  'onboarding.languageLabel': 'Language',
  'onboarding.openActiveSegment': 'Open steward segment',
  'onboarding.noActiveSegment': 'No active steward segment is available yet.',
  'onboarding.retryButton': 'Retry',
  'segmentBar.segmentLabel': 'Segment #{seq}',
  'segmentBar.archivedBanner': 'Read-only archived segment',
  'segmentBar.backToActive': 'Back to active segment',
  'segmentBar.startNewSegment': 'Start new segment',
  'segmentBar.rotating': 'Rotating segment...',
  'segmentBar.handoffToggle': 'Previous segment handoff',
  'segmentBar.handoffEmpty': 'No handoff summary for this segment yet.',
  'segmentBar.runningTasks': '{count} running',
  'segmentBar.openAttention': '{count} need attention',
  'segmentBar.passiveBanner': 'Passive mode (owner PID {pid})',
  'segmentBar.segmentSelectLabel': 'Steward segment',
  'segmentBar.archivedOptionSuffix': ' (archived)',
  'tabs.taskCards': 'Task cards',
  'tasks.title': 'Task cards',
  'tasks.newCard': 'New card',
  'tasks.createSubmit': 'Create card',
  'tasks.cancel': 'Cancel',
  'tasks.cardTitleLabel': 'Title',
  'tasks.cardTitlePlaceholder': 'Describe the task',
  'tasks.cardDescriptionLabel': 'Description',
  'tasks.cardDescriptionPlaceholder': 'Optional context or acceptance criteria',
  'tasks.cardPriorityLabel': 'Priority',
  'tasks.cardEngineLabel': 'Engine',
  'tasks.cardCwdLabel': 'Workspace directory',
  'tasks.cardCwdPlaceholder': 'Optional absolute directory path',
  'tasks.empty': 'No task cards match the current filter.',
  'tasks.filters.all': 'All',
  'tasks.filters.candidate': 'Candidates',
  'tasks.filters.active': 'Active',
  'tasks.filters.waitingHuman': 'Needs attention',
  'tasks.filters.waitingWatch': 'Waiting',
  'tasks.filters.completed': 'Completed',
  'tasks.status.candidate': 'Candidate',
  'tasks.status.todo': 'To do',
  'tasks.status.running': 'Running',
  'tasks.status.waiting_human': 'Needs input',
  'tasks.status.waiting_watch': 'Watching',
  'tasks.status.blocked': 'Blocked',
  'tasks.status.review': 'In review',
  'tasks.status.done': 'Done',
  'tasks.status.failed': 'Failed',
  'tasks.status.cancelled': 'Cancelled',
  'tasks.priority.low': 'Low',
  'tasks.priority.normal': 'Normal',
  'tasks.priority.high': 'High',
  'tasks.actions.dispatch': 'Dispatch',
  'tasks.actions.retry': 'Retry',
  'tasks.actions.cancel': 'Cancel',
  'tasks.actions.markDone': 'Mark done',
  'tasks.actions.reply': 'Reply',
  'tasks.actions.acceptCandidate': 'Accept',
  'tasks.actions.dismissCandidate': 'Ignore',
  'tasks.actions.viewOutput': 'View output',
  'tasks.actions.openSession': 'Open session',
  'tasks.externalSandboxBadge': 'External sandbox',
  'tasks.outputModalTitle': 'Task run output',
  'tasks.closeModal': 'Close',
  'tasks.replyPlaceholder': 'Enter your answer...',
  'tasks.outputEmpty': 'No run output recorded yet.',
  'tasks.runsSummary': 'Run {runId} · {engine} · {status}',
  'tasks.pendingQuestionPrefix': 'Question: ',
  'tasks.sendReply': 'Send reply',
  'panelSection.title': 'Dafeiyu attention',
  'panelSection.activeTasks': 'Active tasks',
  'panelSection.pendingItems': 'Pending decisions',
  'panelSection.allowOnce': 'Allow once',
  'panelSection.allowAndAdd': 'Allow and add to allowlist',
  'panelSection.deny': 'Deny',
  'panelSection.answerPlaceholder': 'Reply to continue...',
  'panelSection.sendReply': 'Send reply',
  'panelSection.dismiss': 'Dismiss',
  'settings.title': 'Dafeiyu',
  'settings.subtitle': 'Continuous steward, security boundaries, and lifecycle settings.',
  'settings.allowlistTitle': 'Allowed workspace roots',
  'settings.allowlistEmpty': 'No workspace roots configured yet.',
  'settings.addPathPlaceholder': 'Add absolute directory path',
  'settings.addButton': 'Add',
  'settings.removeButton': 'Remove',
  'settings.thresholdsTitle': 'Context compaction and rotation',
  'settings.compactThreshold': 'Auto-compact threshold',
  'settings.rotateThreshold': 'Post-compact rotate threshold',
  'settings.maxCompactions': 'Max compactions per segment',
  'settings.minTurnsDailyRotate': 'Minimum turns for daily rotate',
  'settings.quietHoursTitle': 'Quiet hours and timezone',
  'settings.quietStart': 'Quiet start (HH:MM)',
  'settings.quietEnd': 'Quiet end (HH:MM)',
  'settings.timezone': 'Timezone',
  'settings.retentionTitle': 'Data retention (days)',
  'settings.activityDays': 'Activity pool',
  'settings.taskSessionDays': 'Completed task sessions',
  'settings.segmentDays': 'Archived segments',
  'settings.leaseTitle': 'Owner lease and diagnostics',
  'settings.leaseOwner': 'Active owner (PID {pid}, {hostKind})',
  'settings.leasePassive': 'Passive mode — owner is PID {pid}',
  'settings.leaseUnknown': 'No active lease owner',
  'settings.takeOver': 'Take over',
  'settings.save': 'Save settings',
  'settings.saved': 'Settings saved',
  'settings.m2NoteTitle': 'Coming in M2',
  'settings.m2NoteBody':
    'History source connectors (DSH, AGY, Codex, GitHub, folders) and external Codex or AGY engine setup will appear here in M2.',
  'settings.languageLabel': 'Language',
  'settings.fallbackSwitchLabel': 'Allow fallback to steward model',
  'settings.passiveWarning': 'Settings are read-only while another DSH process holds the lease.',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.loading': 'Loading...',
  'common.errorPrefix': 'Error: ',
}

export const FALLBACK_ZH: Record<string, string> = {
  'meta.title': '大肥鱼',
  panel: '大肥鱼',
  'sidebar.label': '大肥鱼',
  'sidebar.attentionBadge': '{count} 项待处理',
  'sidebar.passiveBadge': '从属模式',
  'onboarding.title': '认识大肥鱼',
  'onboarding.subtitle': '你在 DSH 中的连续个人总管。',
  'onboarding.step1Title': '1. 允许派发的工作区目录',
  'onboarding.step1Hint': '选择允许大肥鱼任务读取或修改文件的工作区根目录。',
  'onboarding.addRootPlaceholder': '输入工作区绝对路径',
  'onboarding.addRootButton': '添加目录',
  'onboarding.step2Title': '2. 免打扰时段与时区',
  'onboarding.quietStartLabel': '免打扰开始',
  'onboarding.quietEndLabel': '免打扰结束',
  'onboarding.timezoneLabel': '时区',
  'onboarding.step3Title': '3. 准备就绪',
  'onboarding.step3Body':
    '大肥鱼会在隔离会话中调度长耗时任务，并自动压缩和轮换上下文分段，让主对话始终保持清晰。',
  'onboarding.startButton': '开启连续总管',
  'onboarding.starting': '正在启动...',
  'onboarding.loading': '正在加载大肥鱼状态...',
  'onboarding.passiveNotice':
    '另一个 DSH 进程（PID {pid}）当前持有主租约。在接管之前仅可只读查看。',
  'onboarding.takeOverButton': '接管主租约',
  'onboarding.languageLabel': '界面语言',
  'onboarding.openActiveSegment': '打开总管分段',
  'onboarding.noActiveSegment': '当前尚无活跃的总管分段。',
  'onboarding.retryButton': '重试',
  'segmentBar.segmentLabel': '分段 #{seq}',
  'segmentBar.archivedBanner': '只读历史分段',
  'segmentBar.backToActive': '返回当前段',
  'segmentBar.startNewSegment': '开启新分段',
  'segmentBar.rotating': '正在轮换分段...',
  'segmentBar.handoffToggle': '上段交接摘要',
  'segmentBar.handoffEmpty': '当前分段暂无上段交接摘要。',
  'segmentBar.runningTasks': '{count} 个进行中',
  'segmentBar.openAttention': '{count} 项待拍板',
  'segmentBar.passiveBanner': '从属只读模式（主进程 PID {pid}）',
  'segmentBar.segmentSelectLabel': '总管分段',
  'segmentBar.archivedOptionSuffix': '（已归档）',
  'tabs.taskCards': '任务卡片',
  'tasks.title': '任务卡片',
  'tasks.newCard': '新建卡片',
  'tasks.createSubmit': '创建卡片',
  'tasks.cancel': '取消',
  'tasks.cardTitleLabel': '标题',
  'tasks.cardTitlePlaceholder': '输入任务标题',
  'tasks.cardDescriptionLabel': '详细说明',
  'tasks.cardDescriptionPlaceholder': '可选的上下文或完成标准',
  'tasks.cardPriorityLabel': '优先级',
  'tasks.cardEngineLabel': '执行引擎',
  'tasks.cardCwdLabel': '工作目录',
  'tasks.cardCwdPlaceholder': '可选的绝对工作目录路径',
  'tasks.empty': '当前筛选条件下暂无任务卡片。',
  'tasks.filters.all': '全部',
  'tasks.filters.candidate': '待确认候选',
  'tasks.filters.active': '进行中',
  'tasks.filters.waitingHuman': '待拍板',
  'tasks.filters.waitingWatch': '等待中',
  'tasks.filters.completed': '已完成',
  'tasks.status.candidate': '候选',
  'tasks.status.todo': '待办',
  'tasks.status.running': '执行中',
  'tasks.status.waiting_human': '待拍板',
  'tasks.status.waiting_watch': '等待跟进',
  'tasks.status.blocked': '已阻塞',
  'tasks.status.review': '待验收',
  'tasks.status.done': '已完成',
  'tasks.status.failed': '失败',
  'tasks.status.cancelled': '已取消',
  'tasks.priority.low': '低',
  'tasks.priority.normal': '普通',
  'tasks.priority.high': '高',
  'tasks.actions.dispatch': '派发',
  'tasks.actions.retry': '重试',
  'tasks.actions.cancel': '取消',
  'tasks.actions.markDone': '确认完成',
  'tasks.actions.reply': '回复',
  'tasks.actions.acceptCandidate': '采纳',
  'tasks.actions.dismissCandidate': '忽略',
  'tasks.actions.viewOutput': '查看输出',
  'tasks.actions.openSession': '跳转原会话',
  'tasks.externalSandboxBadge': '外部沙箱',
  'tasks.outputModalTitle': '任务执行输出',
  'tasks.closeModal': '关闭',
  'tasks.replyPlaceholder': '输入你的回复...',
  'tasks.outputEmpty': '暂无任务执行输出。',
  'tasks.runsSummary': '运行 {runId} · {engine} · {status}',
  'tasks.pendingQuestionPrefix': '待回复问题：',
  'tasks.sendReply': '发送回复',
  'panelSection.title': '大肥鱼待处理',
  'panelSection.activeTasks': '活跃任务',
  'panelSection.pendingItems': '待拍板事项',
  'panelSection.allowOnce': '允许一次',
  'panelSection.allowAndAdd': '允许并加入白名单',
  'panelSection.deny': '拒绝',
  'panelSection.answerPlaceholder': '输入回复以继续...',
  'panelSection.sendReply': '发送回复',
  'panelSection.dismiss': '忽略',
  'settings.title': '大肥鱼',
  'settings.subtitle': '连续总管、安全边界与生命周期配置。',
  'settings.allowlistTitle': '允许的工作区根目录白名单',
  'settings.allowlistEmpty': '尚未配置允许的工作区根目录。',
  'settings.addPathPlaceholder': '添加工作区绝对路径',
  'settings.addButton': '添加',
  'settings.removeButton': '移除',
  'settings.thresholdsTitle': '上下文压缩与分段轮换',
  'settings.compactThreshold': '自动压缩阈值',
  'settings.rotateThreshold': '压缩后轮换阈值',
  'settings.maxCompactions': '单段最大压缩次数',
  'settings.minTurnsDailyRotate': '每日轮换最少轮次',
  'settings.quietHoursTitle': '免打扰时段与时区',
  'settings.quietStart': '免打扰开始（HH:MM）',
  'settings.quietEnd': '免打扰结束（HH:MM）',
  'settings.timezone': '默认时区',
  'settings.retentionTitle': '数据保留天数',
  'settings.activityDays': '活动池',
  'settings.taskSessionDays': '已结束任务会话',
  'settings.segmentDays': '归档分段',
  'settings.leaseTitle': '主租约与运行诊断',
  'settings.leaseOwner': '当前主进程（PID {pid}，{hostKind}）',
  'settings.leasePassive': '从属模式 —— 当前主进程 PID {pid}',
  'settings.leaseUnknown': '暂无活跃租约持有者',
  'settings.takeOver': '接管租约',
  'settings.save': '保存设置',
  'settings.saved': '设置已保存',
  'settings.m2NoteTitle': 'M2 即将推出',
  'settings.m2NoteBody':
    '多源历史只读采集（DSH、AGY、Codex、GitHub、本地目录）及外部 Codex / AGY 引擎配置将在 M2 中提供。',
  'settings.languageLabel': '界面语言',
  'settings.fallbackSwitchLabel': '允许回退至总管模型',
  'settings.passiveWarning': '另一个 DSH 进程持有主租约期间，设置处于只读状态。',
  'common.save': '保存',
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.loading': '加载中...',
  'common.errorPrefix': '错误：',
}

export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string

export interface LocaleLike {
  current?: string
  language?: string
  t?: (key: string, vars?: Record<string, unknown>) => string
  bind?: (ns: string) => (key: string, vars?: Record<string, unknown>) => string
  getSnapshot?: () => { active?: string; revision?: number }
  subscribe?: (listener: () => void) => () => void
  register?: (
    ns: string,
    dicts: Record<string, Record<string, string>>,
  ) => (() => void) | void
}

function interpolateVars(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  )
}

function detectLanguage(locale?: LocaleLike, settingsLang?: 'zh' | 'en'): 'zh' | 'en' {
  const snapshotActive =
    typeof locale?.getSnapshot === 'function' ? locale.getSnapshot()?.active : undefined
  const raw =
    snapshotActive ??
    locale?.current ??
    locale?.language ??
    settingsLang ??
    (typeof document !== 'undefined' ? document.documentElement?.lang : undefined) ??
    (typeof navigator !== 'undefined' ? navigator.language : undefined) ??
    'en'
  return raw.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function createTranslator(
  locale: LocaleLike | undefined,
  getSettingsLang?: () => 'zh' | 'en' | undefined,
): TranslateFn {
  const boundNs = (() => {
    if (typeof locale?.bind !== 'function') return undefined
    try {
      return locale.bind('dafeiyu') ?? locale.bind('dsh-dafeiyu')
    } catch {
      return undefined
    }
  })()

  return (key, vars) => {
    if (boundNs) {
      const val = boundNs(key, vars)
      if (typeof val === 'string' && val.length > 0 && val !== key && val !== `dafeiyu.${key}`) {
        return interpolateVars(val, vars)
      }
    }
    if (typeof locale?.t === 'function') {
      const direct = locale.t(key, vars)
      if (
        typeof direct === 'string' &&
        direct.length > 0 &&
        direct !== key &&
        direct !== `dafeiyu.${key}`
      ) {
        return interpolateVars(direct, vars)
      }
    }
    const lang = detectLanguage(locale, getSettingsLang?.())
    const table = lang === 'zh' ? FALLBACK_ZH : FALLBACK_EN
    const template = table[key] ?? FALLBACK_EN[key] ?? key
    return interpolateVars(template, vars)
  }
}

export interface DafeiyuStoreSnapshot {
  bootstrap: BootstrapState | null
  loading: boolean
  error: string | null
  activeSessionId: string | null
  revision: number
}

export interface RefreshOptions {
  signal?: AbortSignal
  force?: boolean
}

export interface DafeiyuClientStore {
  readonly api: DafeiyuApiClient
  readonly t: TranslateFn
  getSnapshot(): DafeiyuStoreSnapshot
  subscribe(listener: () => void): () => void
  refresh(signalOrOptions?: AbortSignal | RefreshOptions): Promise<BootstrapState | null>
  applyBootstrap(next: BootstrapState): void
  setActiveSessionId(sessionId: string | null): void
  openStewardSession(sessionId: string): void
  dispose(): void
}

function parseRefreshArg(
  signalOrOptions?: AbortSignal | RefreshOptions,
): { signal?: AbortSignal; force: boolean } {
  if (!signalOrOptions) return { force: false }
  if (typeof (signalOrOptions as AbortSignal).aborted === 'boolean') {
    return { signal: signalOrOptions as AbortSignal, force: false }
  }
  const opts = signalOrOptions as RefreshOptions
  return { signal: opts.signal, force: Boolean(opts.force) }
}

function awaitWithCallerSignal(
  promise: Promise<BootstrapState | null>,
  signal?: AbortSignal,
): Promise<BootstrapState | null> {
  if (!signal) return promise
  if (signal.aborted) return Promise.resolve(null)
  return new Promise<BootstrapState | null>((resolve) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      signal.removeEventListener?.('abort', onAbort)
      resolve(null)
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        if (settled) return
        settled = true
        signal.removeEventListener?.('abort', onAbort)
        resolve(val)
      },
      () => {
        if (settled) return
        settled = true
        signal.removeEventListener?.('abort', onAbort)
        resolve(null)
      },
    )
  })
}

export function createDafeiyuClientStore(opts: {
  api: DafeiyuApiClient
  locale?: LocaleLike
  openSession?: (sessionId: string) => void
  initialSessionId?: string | null
}): DafeiyuClientStore {
  let snapshot: DafeiyuStoreSnapshot = {
    bootstrap: null,
    loading: true,
    error: null,
    activeSessionId: opts.initialSessionId ?? null,
    revision: 0,
  }

  const listeners = new Set<() => void>()
  let disposed = false
  let refreshGeneration = 0
  let inFlightRefresh: { gen: number; promise: Promise<BootstrapState | null> } | null = null
  const activeFetchControllers = new Set<AbortController>()

  const t = createTranslator(opts.locale, () => snapshot.bootstrap?.settings?.language)
  let localeUnsub: (() => void) | null = null
  if (typeof opts.locale?.subscribe === 'function') {
    try {
      const unsub = opts.locale.subscribe(() => {
        if (!disposed) {
          update({})
        }
      })
      if (typeof unsub === 'function') {
        localeUnsub = unsub
      }
    } catch {
      // Ignore optional locale subscription errors
    }
  }

  function emit(): void {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {
        // Subscriber errors must not break store updates
      }
    }
  }

  function update(patch: Partial<DafeiyuStoreSnapshot>): void {
    snapshot = {
      ...snapshot,
      ...patch,
      revision: snapshot.revision + 1,
    }
    emit()
  }

  return {
    api: opts.api,
    t,
    getSnapshot() {
      return snapshot
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async refresh(signalOrOptions?: AbortSignal | RefreshOptions) {
      const { signal, force } = parseRefreshArg(signalOrOptions)
      if (disposed || signal?.aborted) {
        return null
      }
      if (!force && inFlightRefresh) {
        return awaitWithCallerSignal(inFlightRefresh.promise, signal)
      }

      const gen = ++refreshGeneration
      if (!snapshot.bootstrap) {
        update({ loading: true, error: null })
      }

      const storeAc = new AbortController()
      activeFetchControllers.add(storeAc)

      const pending = (async (): Promise<BootstrapState | null> => {
        try {
          const data = await opts.api.getState(storeAc.signal)
          if (disposed || gen !== refreshGeneration) {
            return null
          }
          update({
            bootstrap: data,
            loading: false,
            error: null,
          })
          return data
        } catch (err) {
          if (disposed || gen !== refreshGeneration) {
            return null
          }
          if ((err as Error)?.name === 'AbortError') {
            return null
          }
          update({
            loading: false,
            error: formatApiError(err),
          })
          return null
        } finally {
          activeFetchControllers.delete(storeAc)
          if (inFlightRefresh?.gen === gen) {
            inFlightRefresh = null
          }
          if (gen === refreshGeneration && snapshot.loading) {
            update({ loading: false })
          }
        }
      })()

      inFlightRefresh = { gen, promise: pending }
      return awaitWithCallerSignal(pending, signal)
    },
    applyBootstrap(next) {
      if (disposed) return
      refreshGeneration += 1
      inFlightRefresh = null
      update({
        bootstrap: next,
        loading: false,
        error: null,
      })
    },
    setActiveSessionId(sessionId) {
      if (snapshot.activeSessionId === sessionId) return
      update({ activeSessionId: sessionId })
    },
    openStewardSession(sessionId) {
      if (snapshot.activeSessionId !== sessionId) {
        update({ activeSessionId: sessionId })
      }
      opts.openSession?.(sessionId)
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (localeUnsub) {
        try {
          localeUnsub()
        } catch {
          // Ignore locale unsubscribe errors
        }
        localeUnsub = null
      }
      refreshGeneration += 1
      inFlightRefresh = null
      for (const ac of Array.from(activeFetchControllers)) {
        ac.abort()
      }
      activeFetchControllers.clear()
      if (snapshot.loading) {
        update({ loading: false })
      }
    },
  }
}

/**
 * Subscribe to the shared Dafeiyu client store inside React components.
 */
export function useDafeiyuStore(store: DafeiyuClientStore): DafeiyuStoreSnapshot {
  const [state, setState] = React.useState<DafeiyuStoreSnapshot>(() => store.getSnapshot())

  React.useEffect(() => {
    setState(store.getSnapshot())
    return store.subscribe(() => {
      setState(store.getSnapshot())
    })
  }, [store])

  return state
}
