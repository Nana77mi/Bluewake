import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type CompanionLegacyRemediationSummary,
  type CompanionMemoryRecord,
  type DafeiyuClientStore,
  type DistillMemoriesResult,
  type MemorySourceKind,
  type TranslateFn,
  type UndoDistillConflict,
} from './api.js'

const h = React.createElement

const REMEDIATION_DISMISS_STORAGE_PREFIX = 'dafeiyu.memory.remediation_dismissed.v1:'

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{8,}|Bearer\s+[A-Za-z0-9._-]+|token\s*[:=]\s*[^\s,;]+)/gi
const WIN_USER_PATH_RE = /[A-Za-z]:[\\/]Users[\\/][^\\/\s]+/gi
const POSIX_USER_PATH_RE = /\/(?:Users|home)\/[^/\s]+/g

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDateTimeShort(iso: string | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * Redact credential-like tokens and home directory user segments before rendering
 * technical references inside collapsed `<details>` folds.
 */
function redactTechnicalText(raw: string | undefined): string {
  if (!raw) return ''
  return raw
    .replace(SECRET_TOKEN_RE, '[redacted]')
    .replace(WIN_USER_PATH_RE, '~')
    .replace(POSIX_USER_PATH_RE, '~')
}

function sourceLabelForRecord(sourceKind: MemorySourceKind | undefined, t: TranslateFn): string {
  switch (sourceKind) {
    case 'companion_chat':
      return t('companion.memory.sourceFromChat')
    case 'agy_session':
      return t('companion.memory.sourceFromAgy')
    case 'codex_session':
      return t('companion.memory.sourceFromCodex')
    case 'dsh_session':
      return t('companion.memory.sourceFromDsh')
    case 'github':
      return t('companion.memory.sourceFromGithub')
    case 'kb_import':
      return t('companion.memory.sourceFromKb')
    case 'user_edit':
      return t('companion.memory.sourceFromUser')
    case 'm2_migration':
    default:
      return t('companion.memory.sourceFromLocal')
  }
}

function methodLabelForRecord(rec: CompanionMemoryRecord, t: TranslateFn): string {
  const firstProv = rec.provenance?.[0]
  if (firstProv?.sourceKind === 'user_edit' || rec.userLocked || firstProv?.userConfirmed) {
    return t('companion.memory.methodUserConfirmed')
  }
  if (rec.distillTier === 'model_v1') {
    return t('companion.memory.methodDeep')
  }
  if (rec.distillTier === 'turn_inline') {
    return t('companion.memory.methodInline')
  }
  if (rec.distillTier === 'rule_v1') {
    return t('companion.memory.methodAuto')
  }
  if (firstProv?.sourceKind === 'companion_chat') {
    return t('companion.memory.methodInline')
  }
  return t('companion.memory.methodAuto')
}

function diffActionLabel(action: 'clean' | 'archive' | 'polish', t: TranslateFn): string {
  switch (action) {
    case 'archive':
      return t('companion.memory.distillDiffArchive')
    case 'polish':
      return t('companion.memory.distillDiffPolish')
    case 'clean':
    default:
      return t('companion.memory.distillDiffClean')
  }
}

function conflictReasonLabel(reason: UndoDistillConflict['reason'], t: TranslateFn): string {
  switch (reason) {
    case 'user_edited':
      return t('companion.memory.conflictUserEdited')
    case 'user_locked':
      return t('companion.memory.conflictUserLocked')
    case 'forgotten_tombstone':
      return t('companion.memory.conflictForgotten')
    case 'modified_after_batch':
    default:
      return t('companion.memory.conflictModifiedAfter')
  }
}

function remediationDismissKey(summary: CompanionLegacyRemediationSummary): string {
  return `${REMEDIATION_DISMISS_STORAGE_PREFIX}${summary.cleanedCount}:${summary.archivedCount}`
}

function isRemediationDismissed(summary: CompanionLegacyRemediationSummary | null): boolean {
  if (!summary || summary.cleanedCount + summary.archivedCount <= 0) return true
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(remediationDismissKey(summary)) === '1'
  } catch {
    return false
  }
}

function markRemediationDismissed(summary: CompanionLegacyRemediationSummary): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(remediationDismissKey(summary), '1')
  } catch {
    // Ignore storage errors
  }
}

type MemorySectionId = 'about_you' | 'preferences' | 'projects' | 'recent'

interface MemorySectionSpec {
  id: MemorySectionId
  titleKey: string
  match: (rec: CompanionMemoryRecord) => boolean
}

const MEMORY_SECTIONS: readonly MemorySectionSpec[] = [
  {
    id: 'about_you',
    titleKey: 'companion.memory.sectionAboutYou',
    match: (rec) => rec.layer === 'user' && rec.category === 'identity',
  },
  {
    id: 'preferences',
    titleKey: 'companion.memory.sectionPreferences',
    match: (rec) => rec.layer === 'user' && rec.category !== 'identity',
  },
  {
    id: 'projects',
    titleKey: 'companion.memory.sectionProjects',
    match: (rec) => rec.layer === 'project',
  },
  {
    id: 'recent',
    titleKey: 'companion.memory.sectionRecent',
    match: (rec) => rec.layer === 'episodic',
  },
]

function setBusyKey(
  setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
  id: string,
  busy: boolean,
): void {
  setter((prev) => {
    if (busy) {
      return prev[id] ? prev : { ...prev, [id]: true }
    }
    if (!(id in prev)) return prev
    const next = { ...prev }
    delete next[id]
    return next
  })
}

/**
 * Create the Dot-style `记忆` (`Memory`) tab component rendered inside the right companion panel.
 * Groups active non-matter/commitment memories into 4 natural sections, keeps source references
 * and technical tier codes inside collapsed `<details>` folds, supports inline edit & forget with
 * per-row busy isolation, and provides a 2-step `整理历史记忆` preview -> apply -> undo modal.
 */
export function createCompanionMemoryTab(store: DafeiyuClientStore): React.FC {
  return function CompanionMemoryTab(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const isPassiveLease = Boolean(snap.bootstrap?.lease && !snap.bootstrap.lease.isOwner)
    const deepPolishEnabled = Boolean(snap.companionState?.memoryDistill?.enabled)

    const [memories, setMemories] = React.useState<CompanionMemoryRecord[]>([])
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState<string | null>(null)
    const [toast, setToast] = React.useState<{
      tone: 'info' | 'warn' | 'error'
      text: string
    } | null>(null)
    const [query, setQuery] = React.useState('')
    const [remediationSummary, setRemediationSummary] =
      React.useState<CompanionLegacyRemediationSummary | null>(
        () => snap.companionState?.legacyRemediationSummary ?? null,
      )
    const [remediationDismissed, setRemediationDismissed] = React.useState<boolean>(() =>
      isRemediationDismissed(snap.companionState?.legacyRemediationSummary ?? null),
    )

    const [rowBusyById, setRowBusyById] = React.useState<Record<string, boolean>>({})
    const [sourceOpenById, setSourceOpenById] = React.useState<Record<string, boolean>>({})
    const [editingId, setEditingId] = React.useState<string | null>(null)
    const [editTitle, setEditTitle] = React.useState('')
    const [editSummary, setEditSummary] = React.useState('')

    // 2-step distill modal state
    const [distillOpen, setDistillOpen] = React.useState(false)
    const [distillStep, setDistillStep] = React.useState<'preview' | 'applied'>('preview')
    const [distillScope, setDistillScope] = React.useState<'dirty_only' | 'all_active'>('dirty_only')
    const [distillUseModel, setDistillUseModel] = React.useState(false)
    const [distillLoading, setDistillLoading] = React.useState(false)
    const [distillError, setDistillError] = React.useState<string | null>(null)
    const [previewResult, setPreviewResult] = React.useState<DistillMemoriesResult | null>(null)
    const [applyResult, setApplyResult] = React.useState<DistillMemoriesResult | null>(null)
    const [applyBusy, setApplyBusy] = React.useState(false)
    const [undoBusy, setUndoBusy] = React.useState(false)

    const mountedRef = React.useRef(true)
    const previewSeqRef = React.useRef(0)
    const modalSessionRef = React.useRef(0)
    const applyBusyRef = React.useRef(false)
    const undoBusyRef = React.useRef(false)
    const dialogRef = React.useRef<HTMLDivElement | null>(null)
    const closeDistillModalRef = React.useRef<() => void>(() => {})

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [])

    React.useEffect(() => {
      if (!distillOpen) return
      dialogRef.current?.focus?.()
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return
      }
      const onDocKeyDown = (evt: KeyboardEvent) => {
        if (evt.key !== 'Escape') return
        evt.preventDefault?.()
        evt.stopPropagation?.()
        closeDistillModalRef.current()
      }
      document.addEventListener('keydown', onDocKeyDown)
      return () => {
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('keydown', onDocKeyDown)
        }
      }
    }, [distillOpen])

    React.useEffect(() => {
      const fromState = snap.companionState?.legacyRemediationSummary
      if (!fromState) return
      setRemediationSummary((prev) => {
        if (prev && prev.cleanedCount === fromState.cleanedCount && prev.archivedCount === fromState.archivedCount) {
          return prev
        }
        setRemediationDismissed(isRemediationDismissed(fromState))
        return fromState
      })
    }, [snap.companionState?.legacyRemediationSummary])

    async function loadMemories(opts?: { silent?: boolean }): Promise<void> {
      if (!opts?.silent) {
        setLoading(true)
      }
      setError(null)
      try {
        const res =
          typeof store.api.listCompanionMemories === 'function'
            ? await store.api.listCompanionMemories({ status: 'active' })
            : { memories: [] }
        if (!mountedRef.current) return
        setMemories(Array.isArray(res?.memories) ? res.memories : [])
        if (res?.legacyRemediationSummary) {
          setRemediationSummary(res.legacyRemediationSummary)
          setRemediationDismissed(isRemediationDismissed(res.legacyRemediationSummary))
        }
      } catch (err) {
        if (!mountedRef.current) return
        setError(formatApiError(err))
      } finally {
        if (mountedRef.current && !opts?.silent) {
          setLoading(false)
        }
      }
    }

    const lastRefreshSeqRef = React.useRef<number>(snap.memoriesRefreshSeq)
    React.useEffect(() => {
      const isBackgroundRefresh = snap.memoriesRefreshSeq !== lastRefreshSeqRef.current
      lastRefreshSeqRef.current = snap.memoriesRefreshSeq
      void loadMemories({ silent: isBackgroundRefresh })
    }, [store, snap.memoriesRefreshSeq])

    function handleDismissRemediation(): void {
      if (remediationSummary) {
        markRemediationDismissed(remediationSummary)
      }
      setRemediationDismissed(true)
    }

    function toggleSourcePanel(id: string): void {
      setSourceOpenById((prev) => ({ ...prev, [id]: !prev[id] }))
    }

    function startEdit(rec: CompanionMemoryRecord): void {
      if (isPassiveLease || rowBusyById[rec.id]) return
      setEditingId(rec.id)
      setEditTitle(rec.title)
      setEditSummary(rec.summary)
      setError(null)
    }

    async function handleSaveEdit(memoryId: string): Promise<void> {
      if (isPassiveLease || rowBusyById[memoryId]) return
      if (typeof store.api.updateCompanionMemory !== 'function') return
      const nextSummary = editSummary.trim()
      if (!nextSummary) return
      const nextTitle = editTitle.trim()
      setBusyKey(setRowBusyById, memoryId, true)
      setError(null)
      try {
        const res = await store.api.updateCompanionMemory(memoryId, {
          ...(nextTitle ? { title: nextTitle } : {}),
          summary: nextSummary,
        })
        if (!mountedRef.current) return
        setEditingId((prev) => (prev === memoryId ? null : prev))
        if (res?.current) {
          setMemories((prev) => prev.map((m) => (m.id === memoryId ? res.current : m)))
        } else {
          await loadMemories()
        }
      } catch (err) {
        if (!mountedRef.current) return
        setToast({ tone: 'error', text: `${t('companion.memory.actionError')} ${formatApiError(err)}` })
      } finally {
        if (mountedRef.current) {
          setBusyKey(setRowBusyById, memoryId, false)
        }
      }
    }

    async function handleForget(memoryId: string): Promise<void> {
      if (isPassiveLease || rowBusyById[memoryId]) return
      if (typeof store.api.deleteCompanionMemory !== 'function') return
      setBusyKey(setRowBusyById, memoryId, true)
      setError(null)
      try {
        await store.api.deleteCompanionMemory(memoryId)
        if (!mountedRef.current) return
        setMemories((prev) => prev.filter((m) => m.id !== memoryId))
        setEditingId((prev) => (prev === memoryId ? null : prev))
      } catch (err) {
        if (!mountedRef.current) return
        setToast({ tone: 'error', text: `${t('companion.memory.actionError')} ${formatApiError(err)}` })
      } finally {
        if (mountedRef.current) {
          setBusyKey(setRowBusyById, memoryId, false)
        }
      }
    }

    async function runDistillPreview(
      scope: 'dirty_only' | 'all_active',
      useModel: boolean,
    ): Promise<void> {
      if (isPassiveLease) return
      const session = modalSessionRef.current
      const seq = ++previewSeqRef.current
      setDistillLoading(true)
      setDistillError(null)
      setPreviewResult(null)
      try {
        const res = await store.distillCompanionMemories({
          mode: 'preview',
          scope,
          useModel: deepPolishEnabled ? useModel : false,
        })
        if (!mountedRef.current || session !== modalSessionRef.current || seq !== previewSeqRef.current) {
          return
        }
        setPreviewResult(res)
      } catch (err) {
        if (!mountedRef.current || session !== modalSessionRef.current || seq !== previewSeqRef.current) {
          return
        }
        setDistillError(formatApiError(err))
      } finally {
        if (mountedRef.current && session === modalSessionRef.current && seq === previewSeqRef.current) {
          setDistillLoading(false)
        }
      }
    }

    function openDistillModal(): void {
      if (isPassiveLease) return
      const initialScope: 'dirty_only' | 'all_active' = 'dirty_only'
      const initialUseModel = false
      modalSessionRef.current += 1
      applyBusyRef.current = false
      undoBusyRef.current = false
      setApplyBusy(false)
      setUndoBusy(false)
      setDistillOpen(true)
      setDistillStep('preview')
      setDistillScope(initialScope)
      setDistillUseModel(initialUseModel)
      setDistillError(null)
      setApplyResult(null)
      void runDistillPreview(initialScope, initialUseModel)
    }

    function closeDistillModal(): void {
      if (applyBusyRef.current || undoBusyRef.current) return
      modalSessionRef.current += 1
      previewSeqRef.current += 1
      setDistillOpen(false)
      setDistillLoading(false)
      setDistillError(null)
    }
    closeDistillModalRef.current = closeDistillModal

    async function handleConfirmApply(): Promise<void> {
      const canApply = Boolean(
        previewResult &&
          (previewResult.ruleCleanableCount > 0 ||
            previewResult.diffs.length > 0 ||
            (deepPolishEnabled && distillUseModel && previewResult.modelCandidateCount > 0)),
      )
      if (isPassiveLease || distillLoading || applyBusyRef.current || !canApply) return
      const session = modalSessionRef.current
      applyBusyRef.current = true
      setApplyBusy(true)
      setDistillLoading(true)
      setDistillError(null)
      try {
        const res = await store.distillCompanionMemories({
          mode: 'apply',
          scope: distillScope,
          useModel: deepPolishEnabled ? distillUseModel : false,
        })
        if (!mountedRef.current || session !== modalSessionRef.current) return
        if (res) {
          applyBusyRef.current = false
          setApplyBusy(false)
          setDistillLoading(false)
          setApplyResult(res)
          setDistillStep('applied')
          await loadMemories()
        }
      } catch (err) {
        if (!mountedRef.current || session !== modalSessionRef.current) return
        setDistillError(formatApiError(err))
      } finally {
        if (session === modalSessionRef.current) {
          applyBusyRef.current = false
          if (mountedRef.current) {
            setApplyBusy(false)
            setDistillLoading(false)
          }
        }
      }
    }

    async function handleUndoDistill(): Promise<void> {
      const batchId = applyResult?.batchId
      if (isPassiveLease || undoBusyRef.current || !batchId) return
      const session = modalSessionRef.current
      undoBusyRef.current = true
      setUndoBusy(true)
      setDistillError(null)
      try {
        const res = await store.undoCompanionMemoryDistill(batchId)
        if (!mountedRef.current || session !== modalSessionRef.current) return
        if (res) {
          const conflicts = Array.isArray(res.skippedConflicts) ? res.skippedConflicts : []
          if (conflicts.length > 0) {
            const sep = /[\u4e00-\u9fff]/.test(t('companion.memory.conflictUserEdited')) ? '、' : ', '
            const details = conflicts
              .map((c) => `${c.title} (${conflictReasonLabel(c.reason, t)})`)
              .join(sep)
            setToast({
              tone: 'warn',
              text: t('companion.memory.distillUndoWithConflicts', {
                restored: res.restoredCount,
                skipped: conflicts.length,
                details,
              }),
            })
          } else {
            setToast({
              tone: 'info',
              text: t('companion.memory.distillUndoSuccess', { restored: res.restoredCount }),
            })
          }
          undoBusyRef.current = false
          setUndoBusy(false)
          setApplyResult((prev) => (prev ? { ...prev, batchId: undefined } : prev))
          modalSessionRef.current += 1
          setDistillOpen(false)
          await loadMemories()
        }
      } catch (err) {
        if (!mountedRef.current || session !== modalSessionRef.current) return
        const msg = formatApiError(err)
        setDistillError(msg)
        setToast({ tone: 'error', text: msg })
      } finally {
        if (session === modalSessionRef.current) {
          undoBusyRef.current = false
          if (mountedRef.current) {
            setUndoBusy(false)
          }
        }
      }
    }

    const trimmedQuery = query.trim().toLowerCase()
    const visibleMemories = memories.filter((m) => {
      if (m.status !== 'active') return false
      if (m.layer === 'matter' || m.layer === 'commitment') return false
      if (!trimmedQuery) return true
      return (
        m.title.toLowerCase().includes(trimmedQuery) ||
        m.summary.toLowerCase().includes(trimmedQuery) ||
        m.content.toLowerCase().includes(trimmedQuery)
      )
    })

    const showRemediationBanner =
      !remediationDismissed &&
      remediationSummary !== null &&
      remediationSummary.cleanedCount + remediationSummary.archivedCount > 0

    const canApplyPreview = Boolean(
      previewResult &&
        (previewResult.ruleCleanableCount > 0 ||
          previewResult.diffs.length > 0 ||
          (deepPolishEnabled && distillUseModel && previewResult.modelCandidateCount > 0)),
    )

    function renderMemoryRow(rec: CompanionMemoryRecord): React.ReactElement {
      const isEditing = editingId === rec.id
      const isBusy = Boolean(rowBusyById[rec.id])
      const sourceOpen = Boolean(sourceOpenById[rec.id])
      const firstProv = rec.provenance?.[0]
      const redactedRef = redactTechnicalText(firstProv?.sourceRef)
      const redactedExcerpt = redactTechnicalText(rec.sourceExcerpt ?? rec.content)
      const tierCode = rec.distillTier ?? 'raw'

      return h(
        'div',
        { key: rec.id, className: 'dfy-memory-row', 'data-memory-id': rec.id },
        isEditing
          ? h(
              'div',
              { className: 'dfy-memory-edit-form' },
              h('input', {
                type: 'text',
                className: 'dfy-input',
                'data-testid': `dfy-memory-title-input-${rec.id}`,
                value: editTitle,
                disabled: isPassiveLease || isBusy,
                onChange: (evt: { target: { value: string } }) => setEditTitle(evt.target.value),
              }),
              h('textarea', {
                className: 'dfy-textarea',
                'data-testid': `dfy-memory-summary-input-${rec.id}`,
                rows: 3,
                value: editSummary,
                disabled: isPassiveLease || isBusy,
                onChange: (evt: { target: { value: string } }) => setEditSummary(evt.target.value),
              }),
              h(
                'div',
                { className: 'dfy-memory-edit-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                    'data-testid': `dfy-memory-save-${rec.id}`,
                    disabled: isPassiveLease || isBusy || !editSummary.trim(),
                    onClick: () => void handleSaveEdit(rec.id),
                  },
                  t('companion.memory.actionSave'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    disabled: isBusy,
                    onClick: () => setEditingId(null),
                  },
                  t('companion.memory.actionCancel'),
                ),
              ),
            )
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'dfy-memory-row-head' },
                h('span', { className: 'dfy-memory-row-title' }, rec.title),
                rec.userLocked
                  ? h(
                      'span',
                      { className: 'dfy-memory-lock-badge' },
                      t('companion.memory.lockedBadge'),
                    )
                  : null,
              ),
              h('p', { className: 'dfy-memory-row-summary' }, rec.summary),
              h(
                'div',
                { className: 'dfy-memory-row-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    'data-testid': `dfy-memory-source-${rec.id}`,
                    'aria-expanded': sourceOpen,
                    onClick: () => toggleSourcePanel(rec.id),
                  },
                  t('companion.memory.actionSource'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    'data-testid': `dfy-memory-edit-${rec.id}`,
                    disabled: isPassiveLease || isBusy,
                    onClick: () => startEdit(rec),
                  },
                  t('companion.memory.actionEdit'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                    'data-testid': `dfy-memory-forget-${rec.id}`,
                    disabled: isPassiveLease || isBusy,
                    onClick: () => void handleForget(rec.id),
                  },
                  t('companion.memory.actionForget'),
                ),
              ),
              sourceOpen
                ? h(
                    'div',
                    {
                      className: 'dfy-memory-source-panel',
                      'data-testid': `dfy-memory-source-panel-${rec.id}`,
                    },
                    h(
                      'div',
                      { className: 'dfy-memory-source-line' },
                      h('span', { className: 'dfy-memory-source-label' }, t('companion.memory.sourceLabel')),
                      h('span', null, sourceLabelForRecord(firstProv?.sourceKind, t)),
                    ),
                    h(
                      'div',
                      { className: 'dfy-memory-source-line' },
                      h('span', { className: 'dfy-memory-source-label' }, t('companion.memory.sourceTime')),
                      h('span', null, formatDateTimeShort(firstProv?.observedAt ?? rec.updatedAt)),
                    ),
                    h(
                      'div',
                      { className: 'dfy-memory-source-line' },
                      h('span', { className: 'dfy-memory-source-label' }, t('companion.memory.sourceMethod')),
                      h('span', null, methodLabelForRecord(rec, t)),
                    ),
                    h(
                      'details',
                      { className: 'dfy-memory-source-details' },
                      h(
                        'summary',
                        { className: 'dfy-memory-source-details-summary' },
                        t('companion.memory.sourceDetailsSummary'),
                      ),
                      h(
                        'div',
                        { className: 'dfy-memory-source-details-body' },
                        redactedRef
                          ? h(
                              'div',
                              { className: 'dfy-memory-source-line' },
                              h(
                                'span',
                                { className: 'dfy-memory-source-label' },
                                t('companion.memory.sourceRefLabel'),
                              ),
                              h('span', { className: 'dfy-memory-source-code' }, redactedRef),
                            )
                          : null,
                        redactedExcerpt
                          ? h(
                              'div',
                              { className: 'dfy-memory-source-line' },
                              h(
                                'span',
                                { className: 'dfy-memory-source-label' },
                                t('companion.memory.sourceExcerptLabel'),
                              ),
                              h('span', { className: 'dfy-memory-source-excerpt' }, redactedExcerpt),
                            )
                          : null,
                        h(
                          'div',
                          { className: 'dfy-memory-source-line' },
                          h(
                            'span',
                            { className: 'dfy-memory-source-label' },
                            t('companion.memory.sourceMethodCodeLabel'),
                          ),
                          h('span', { className: 'dfy-memory-source-code' }, tierCode),
                        ),
                      ),
                    ),
                  )
                : null,
            ),
      )
    }

    function renderDistillModal(): React.ReactElement | null {
      if (!distillOpen) return null
      const appliedCount = applyResult?.diffs.length ?? 0

      return h(
        'div',
        {
          className: 'dfy-memory-distill-backdrop',
          onClick: (evt: React.MouseEvent<HTMLDivElement>) => {
            if (evt.target === evt.currentTarget) {
              closeDistillModal()
            }
          },
          onKeyDown: (evt: React.KeyboardEvent<HTMLDivElement>) => {
            if (evt.key === 'Escape') {
              evt.stopPropagation()
              closeDistillModal()
            }
          },
        },
        h(
          'div',
          {
            ref: dialogRef,
            tabIndex: -1,
            className: 'dfy-memory-distill-modal',
            role: 'dialog',
            'aria-modal': true,
            'aria-label': t('companion.memory.distillTitle'),
            'data-testid': 'dfy-memory-distill-dialog',
          },
          h(
            'div',
            { className: 'dfy-memory-distill-header' },
            h('h3', { className: 'dfy-memory-distill-title' }, t('companion.memory.distillTitle')),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                disabled: applyBusy || undoBusy,
                onClick: closeDistillModal,
              },
              t('companion.memory.distillClose'),
            ),
          ),
          distillError
            ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, distillError)
            : null,
          distillStep === 'preview'
            ? h(
                'div',
                { className: 'dfy-memory-distill-body' },
                h(
                  'div',
                  { className: 'dfy-memory-distill-controls' },
                  h(
                    'label',
                    { className: 'dfy-memory-distill-field' },
                    h('span', null, t('companion.memory.distillScopeLabel')),
                    h(
                      'select',
                      {
                        className: 'dfy-select',
                        'data-testid': 'dfy-distill-scope',
                        value: distillScope,
                        disabled: distillLoading || isPassiveLease,
                        onChange: (evt: { target: { value: string } }) => {
                          const nextScope =
                            evt.target.value === 'all_active' ? 'all_active' : 'dirty_only'
                          setDistillScope(nextScope)
                          void runDistillPreview(nextScope, distillUseModel)
                        },
                      },
                      h('option', { value: 'dirty_only' }, t('companion.memory.distillScopeDirty')),
                      h('option', { value: 'all_active' }, t('companion.memory.distillScopeAll')),
                    ),
                  ),
                  h(
                    'label',
                    { className: 'dfy-checkbox-row' },
                    h('input', {
                      type: 'checkbox',
                      'data-testid': 'dfy-distill-use-model',
                      checked: deepPolishEnabled && distillUseModel,
                      disabled: !deepPolishEnabled || distillLoading || isPassiveLease,
                      onChange: (evt: { target: { checked: boolean } }) => {
                        const nextUseModel = Boolean(evt.target.checked)
                        setDistillUseModel(nextUseModel)
                        void runDistillPreview(distillScope, nextUseModel)
                      },
                    }),
                    h('span', null, t('companion.memory.distillUseModelLabel')),
                  ),
                  !deepPolishEnabled
                    ? h(
                        'p',
                        { className: 'dfy-muted' },
                        t('companion.memory.distillUseModelDisabledHint'),
                      )
                    : null,
                ),
                distillLoading
                  ? h('p', { className: 'dfy-muted' }, t('companion.memory.distillLoading'))
                  : null,
                previewResult
                  ? h(
                      React.Fragment,
                      null,
                      h(
                        'div',
                        { className: 'dfy-memory-distill-summary' },
                        h(
                          'div',
                          { className: 'dfy-memory-distill-highlight' },
                          t('companion.memory.distillRuleCleanCount', {
                            count: previewResult.ruleCleanableCount,
                          }),
                        ),
                        previewResult.modelCandidateCount > 0 || distillUseModel
                          ? h(
                              'div',
                              { className: 'dfy-muted' },
                              t('companion.memory.distillModelCandidateCount', {
                                count: previewResult.modelCandidateCount,
                              }),
                            )
                          : null,
                        h(
                          'div',
                          { className: 'dfy-muted' },
                          t('companion.memory.distillSkippedSummary', {
                            locked: previewResult.skippedLockedCount,
                            tombstone: previewResult.skippedTombstoneCount,
                            unchanged: previewResult.skippedHashCount,
                          }),
                        ),
                      ),
                      h(
                        'details',
                        { className: 'dfy-memory-distill-details' },
                        h('summary', null, t('companion.memory.distillDetailsSummary')),
                        h(
                          'div',
                          { className: 'dfy-memory-distill-details-body' },
                          h(
                            'div',
                            null,
                            t('companion.memory.distillEstimatedMax', {
                              tokens: previewResult.estimatedMaxTokens,
                            }),
                          ),
                          previewResult.fallbackReason
                            ? h(
                                'div',
                                null,
                                `${t('companion.memory.distillFallbackLabel')}: ${previewResult.fallbackReason}`,
                              )
                            : null,
                        ),
                      ),
                      previewResult.diffs.length === 0
                        ? h(
                            'p',
                            { className: 'dfy-companion-panel-empty' },
                            t('companion.memory.distillPreviewEmpty'),
                          )
                        : h(
                            'div',
                            { className: 'dfy-memory-distill-diffs' },
                            ...previewResult.diffs.map((diff) =>
                              h(
                                'div',
                                { key: diff.memoryId, className: 'dfy-memory-distill-diff' },
                                h(
                                  'div',
                                  { className: 'dfy-memory-distill-diff-head' },
                                  h('span', null, diff.afterTitle || diff.beforeTitle),
                                  h(
                                    'span',
                                    { className: 'dfy-tag' },
                                    diffActionLabel(diff.action, t),
                                  ),
                                ),
                                h(
                                  'div',
                                  { className: 'dfy-memory-distill-diff-before' },
                                  diff.beforeSummary,
                                ),
                                h(
                                  'div',
                                  { className: 'dfy-memory-distill-diff-after' },
                                  diff.afterSummary,
                                ),
                              ),
                            ),
                          ),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dfy-memory-distill-footer' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      onClick: closeDistillModal,
                    },
                    t('companion.memory.actionCancel'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                      'data-testid': 'dfy-distill-apply-btn',
                      disabled: isPassiveLease || distillLoading || !canApplyPreview,
                      onClick: () => void handleConfirmApply(),
                    },
                    distillLoading
                      ? t('companion.memory.distillApplying')
                      : t('companion.memory.distillConfirmApply'),
                  ),
                ),
              )
            : h(
                'div',
                { className: 'dfy-memory-distill-body' },
                h(
                  'div',
                  { className: 'dfy-memory-distill-applied-banner', role: 'status' },
                  t('companion.memory.distillAppliedSummary', { count: appliedCount }),
                ),
                applyResult?.fallbackReason
                  ? h(
                      'details',
                      { className: 'dfy-memory-distill-details' },
                      h('summary', null, t('companion.memory.distillDetailsSummary')),
                      h(
                        'div',
                        { className: 'dfy-memory-distill-details-body' },
                        h(
                          'div',
                          null,
                          `${t('companion.memory.distillFallbackLabel')}: ${applyResult.fallbackReason}`,
                        ),
                      ),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dfy-memory-distill-footer' },
                  applyResult?.batchId
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          'data-testid': 'dfy-distill-undo-btn',
                          disabled: isPassiveLease || undoBusy,
                          onClick: () => void handleUndoDistill(),
                        },
                        undoBusy
                          ? t('companion.memory.distillUndoing')
                          : t('companion.memory.distillUndoButton'),
                      )
                    : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                      disabled: undoBusy,
                      onClick: closeDistillModal,
                    },
                    t('companion.memory.distillClose'),
                  ),
                ),
              ),
        ),
      )
    }

    return h(
      'div',
      { className: 'dfy-memory-tab', 'data-testid': 'dfy-memory-tab' },
      toast
        ? h(
            'div',
            {
              className:
                toast.tone === 'error'
                  ? 'dfy-memory-toast dfy-memory-toast--error'
                  : toast.tone === 'warn'
                    ? 'dfy-memory-toast dfy-memory-toast--warn'
                    : 'dfy-memory-toast',
              role: toast.tone === 'error' ? 'alert' : 'status',
              'data-testid': 'dfy-memory-toast',
            },
            h('span', null, toast.text),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                onClick: () => setToast(null),
              },
              '×',
            ),
          )
        : null,
      showRemediationBanner && remediationSummary
        ? h(
            'div',
            {
              className: 'dfy-memory-remediation-banner',
              role: 'status',
              'data-testid': 'dfy-memory-remediation-banner',
            },
            h(
              'span',
              null,
              t('companion.memory.remediationNotice', {
                cleaned: remediationSummary.cleanedCount,
                archived: remediationSummary.archivedCount,
              }),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                'data-testid': 'dfy-memory-remediation-dismiss',
                onClick: handleDismissRemediation,
              },
              t('companion.memory.remediationDismiss'),
            ),
          )
        : null,
      error ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error) : null,
      h(
        'div',
        { className: 'dfy-memory-toolbar' },
        h('input', {
          type: 'search',
          className: 'dfy-input dfy-memory-search',
          'data-testid': 'dfy-memory-search',
          placeholder: t('companion.memory.searchPlaceholder'),
          value: query,
          onChange: (evt: { target: { value: string } }) => setQuery(evt.target.value),
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-ghost dfy-btn-sm dfy-memory-distill-trigger',
            'data-testid': 'dfy-memory-distill-open',
            disabled: isPassiveLease,
            onClick: openDistillModal,
          },
          t('companion.memory.organizeButton'),
        ),
      ),
      ...(loading
        ? [h('p', { key: 'memory-loading', className: 'dfy-companion-panel-empty' }, t('companion.memory.loading'))]
        : visibleMemories.length === 0
          ? [
              h(
                'p',
                { key: 'memory-empty', className: 'dfy-companion-panel-empty' },
                trimmedQuery
                  ? t('companion.memory.emptySearch')
                  : t('companion.memory.emptyAll'),
              ),
            ]
          : MEMORY_SECTIONS.map((section) => {
              const items = visibleMemories.filter(section.match)
              return h(
                'section',
                {
                  key: section.id,
                  className: 'dfy-memory-section',
                  'data-memory-section': section.id,
                },
                h('h3', { className: 'dfy-memory-section-title' }, t(section.titleKey)),
                items.length === 0
                  ? h('p', { className: 'dfy-memory-section-empty' }, t('companion.memory.emptyAll'))
                  : h('div', { className: 'dfy-memory-list' }, ...items.map(renderMemoryRow)),
              )
            })),
      renderDistillModal(),
    )
  }
}
