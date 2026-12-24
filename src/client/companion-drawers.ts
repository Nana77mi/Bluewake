import * as React from 'react'
import {
  formatApiError,
  useDafeiyuStore,
  type CommitmentState,
  type CompanionCommitmentItem,
  type CompanionKbStatus,
  type CompanionKbSyncRecord,
  type CompanionMatterItem,
  type CompanionMemoryRecord,
  type DafeiyuClientStore,
  type MatterState,
  type MemoryLayer,
  type MemorySourceKind,
  type SourceConsentState,
  type TranslateFn,
} from './api.js'

const h = React.createElement

const CONSENT_SOURCE_KEYS: ReadonlyArray<{
  id: 'dsh' | 'codex' | 'agy' | 'github'
  labelKey: string
}> = [
  { id: 'dsh', labelKey: 'companion.consentSourceDsh' },
  { id: 'codex', labelKey: 'companion.consentSourceCodex' },
  { id: 'agy', labelKey: 'companion.consentSourceAgy' },
  { id: 'github', labelKey: 'companion.consentSourceGithub' },
]

const MEMORY_LAYER_ORDER: readonly MemoryLayer[] = [
  'user',
  'project',
  'matter',
  'commitment',
  'episodic',
]

const MEMORY_FILTER_CHIPS: ReadonlyArray<{ id: 'all' | MemoryLayer; labelKey: string }> = [
  { id: 'all', labelKey: 'companion.drawers.memoryFilterAll' },
  { id: 'user', labelKey: 'companion.drawers.memoryLayerUser' },
  { id: 'project', labelKey: 'companion.drawers.memoryLayerProject' },
  { id: 'episodic', labelKey: 'companion.drawers.memoryLayerEpisodic' },
]

function matterStateLabel(state: MatterState, t: TranslateFn): string {
  switch (state) {
    case 'active':
      return t('companion.drawers.matterStateActive')
    case 'waiting_external':
      return t('companion.drawers.matterStateWaitingExternal')
    case 'blocked':
      return t('companion.drawers.matterStateBlocked')
    case 'snoozed':
      return t('companion.drawers.matterStateSnoozed')
    case 'done':
      return t('companion.drawers.matterStateDone')
    case 'dropped':
      return t('companion.drawers.matterStateDropped')
  }
}

function commitmentStateLabel(state: CommitmentState, t: TranslateFn): string {
  switch (state) {
    case 'active':
      return t('companion.drawers.commitmentStateActive')
    case 'paused':
      return t('companion.drawers.commitmentStatePaused')
    case 'fulfilled':
      return t('companion.drawers.commitmentStateFulfilled')
    case 'cancelled':
      return t('companion.drawers.commitmentStateCancelled')
    case 'expired':
      return t('companion.drawers.commitmentStateExpired')
  }
}

function memoryLayerLabel(layer: MemoryLayer, t: TranslateFn): string {
  switch (layer) {
    case 'user':
      return t('companion.drawers.memoryLayerUser')
    case 'project':
      return t('companion.drawers.memoryLayerProject')
    case 'matter':
      return t('companion.drawers.memoryLayerMatter')
    case 'commitment':
      return t('companion.drawers.memoryLayerCommitment')
    case 'episodic':
      return t('companion.drawers.memoryLayerEpisodic')
  }
}

function memorySourceLabel(sourceKind: MemorySourceKind | undefined, t: TranslateFn): string {
  switch (sourceKind) {
    case 'companion_chat':
      return t('companion.drawers.memorySourceChat')
    case 'user_edit':
      return t('companion.drawers.memorySourceUserEdit')
    case 'dsh_session':
      return t('companion.drawers.memorySourceDsh')
    case 'codex_session':
      return t('companion.drawers.memorySourceCodex')
    case 'agy_session':
      return t('companion.drawers.memorySourceAgy')
    case 'github':
      return t('companion.drawers.memorySourceGithub')
    case 'kb_import':
      return t('companion.drawers.memorySourceKb')
    case 'm2_migration':
      return t('companion.drawers.memorySourceMigration')
    default:
      return t('companion.drawers.memorySourceChat')
  }
}

function CompanionMattersDrawerBody({
  store,
}: {
  store: DafeiyuClientStore
}): React.ReactElement {
  const { t } = store
  const [matters, setMatters] = React.useState<CompanionMatterItem[]>([])
  const [commitments, setCommitments] = React.useState<CompanionCommitmentItem[]>([])
  const [loading, setLoading] = React.useState(true)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  async function loadAll(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const [mRes, cRes] = await Promise.all([
        typeof store.api.listCompanionMatters === 'function'
          ? store.api.listCompanionMatters()
          : Promise.resolve({ matters: [] }),
        typeof store.api.listCompanionCommitments === 'function'
          ? store.api.listCompanionCommitments()
          : Promise.resolve({ commitments: [] }),
      ])
      setMatters(Array.isArray(mRes?.matters) ? mRes.matters : [])
      setCommitments(Array.isArray(cRes?.commitments) ? cRes.commitments : [])
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLoading(false)
    }
  }

  React.useEffect(() => {
    void loadAll()
  }, [store])

  async function updateCommitment(id: string, state: CommitmentState): Promise<void> {
    if (busyId || typeof store.api.updateCompanionCommitment !== 'function') return
    setBusyId(id)
    setError(null)
    try {
      const res = await store.api.updateCompanionCommitment(id, { state })
      if (res?.commitment) {
        setCommitments((prev) => prev.map((c) => (c.id === id ? res.commitment : c)))
      } else {
        await loadAll()
      }
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setBusyId(null)
    }
  }

  async function updateMatter(
    id: string,
    patch: { state: MatterState; snoozeUntil?: string },
  ): Promise<void> {
    if (busyId || typeof store.api.updateCompanionMatter !== 'function') return
    setBusyId(id)
    setError(null)
    try {
      const res = await store.api.updateCompanionMatter(id, patch)
      if (res?.matter) {
        setMatters((prev) => prev.map((m) => (m.id === id ? res.matter : m)))
      } else {
        await loadAll()
      }
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setBusyId(null)
    }
  }

  const openCommitments = commitments.filter((c) => c.state === 'active' || c.state === 'paused')
  const openMatters = matters.filter((m) => m.state !== 'done' && m.state !== 'dropped')
  const doneMatters = matters.filter((m) => m.state === 'done' || m.state === 'dropped')
  const doneCommitments = commitments.filter((c) => c.state !== 'active' && c.state !== 'paused')

  return h(
    React.Fragment,
    null,
    error ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error) : null,
    loading ? h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersLoading')) : null,
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersPromised')),
      openCommitments.length === 0
        ? h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty'))
        : h(
            'div',
            { className: 'dfy-companion-item-list' },
            ...openCommitments.map((c) => {
              const isBusy = busyId === c.id
              return h(
                'div',
                { key: c.id, className: 'dfy-companion-item', 'data-commitment-id': c.id },
                h(
                  'div',
                  { className: 'dfy-companion-item-head' },
                  h('strong', { className: 'dfy-companion-item-title' }, c.statement),
                  h('span', { className: 'dfy-tag' }, commitmentStateLabel(c.state, t)),
                ),
                c.triggerSpec?.conditionSummary
                  ? h('p', { className: 'dfy-muted' }, c.triggerSpec.conditionSummary)
                  : null,
                h(
                  'div',
                  { className: 'dfy-companion-item-actions' },
                  c.state === 'active'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: isBusy,
                          onClick: () => void updateCommitment(c.id, 'paused'),
                        },
                        t('companion.drawers.commitmentActionPause'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: isBusy,
                          onClick: () => void updateCommitment(c.id, 'active'),
                        },
                        t('companion.drawers.commitmentActionResume'),
                      ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-sm',
                      disabled: isBusy,
                      onClick: () => void updateCommitment(c.id, 'fulfilled'),
                    },
                    t('companion.drawers.commitmentActionFulfill'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled: isBusy,
                      onClick: () => void updateCommitment(c.id, 'cancelled'),
                    },
                    t('companion.drawers.commitmentActionCancel'),
                  ),
                ),
              )
            }),
          ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersActive')),
      openMatters.length === 0
        ? h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty'))
        : h(
            'div',
            { className: 'dfy-companion-item-list' },
            ...openMatters.map((m) => {
              const isBusy = busyId === m.id
              return h(
                'div',
                { key: m.id, className: 'dfy-companion-item', 'data-matter-id': m.id },
                h(
                  'div',
                  { className: 'dfy-companion-item-head' },
                  h('strong', { className: 'dfy-companion-item-title' }, m.title),
                  h(
                    'span',
                    {
                      className: m.state === 'blocked' ? 'dfy-tag dfy-tag--warn' : 'dfy-tag',
                    },
                    matterStateLabel(m.state, t),
                  ),
                ),
                m.summary ? h('p', { className: 'dfy-companion-item-summary' }, m.summary) : null,
                m.waitingOn
                  ? h(
                      'p',
                      { className: 'dfy-muted' },
                      t('companion.drawers.matterWaitingOn', { who: m.waitingOn }),
                    )
                  : null,
                m.nextStep
                  ? h(
                      'p',
                      { className: 'dfy-muted' },
                      t('companion.drawers.matterNextStep', { step: m.nextStep }),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dfy-companion-item-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                      disabled: isBusy,
                      onClick: () => void updateMatter(m.id, { state: 'done' }),
                    },
                    t('companion.drawers.matterActionDone'),
                  ),
                  m.state === 'snoozed' || m.state === 'blocked'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: isBusy,
                          onClick: () => void updateMatter(m.id, { state: 'active' }),
                        },
                        t('companion.drawers.matterActionResume'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-sm',
                          disabled: isBusy,
                          onClick: () =>
                            void updateMatter(m.id, {
                              state: 'snoozed',
                              snoozeUntil: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
                            }),
                        },
                        t('companion.drawers.matterActionSnooze'),
                      ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled: isBusy,
                      onClick: () => void updateMatter(m.id, { state: 'dropped' }),
                    },
                    t('companion.drawers.matterActionDrop'),
                  ),
                ),
              )
            }),
          ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.mattersDone')),
      doneMatters.length === 0 && doneCommitments.length === 0
        ? h('p', { className: 'dfy-muted' }, t('companion.drawers.mattersEmpty'))
        : h(
            'div',
            { className: 'dfy-companion-item-list' },
            ...doneMatters.map((m) =>
              h(
                'div',
                { key: m.id, className: 'dfy-companion-item dfy-companion-item--muted' },
                h(
                  'div',
                  { className: 'dfy-companion-item-head' },
                  h('span', { className: 'dfy-companion-item-title' }, m.title),
                  h('span', { className: 'dfy-tag' }, matterStateLabel(m.state, t)),
                ),
                h(
                  'div',
                  { className: 'dfy-companion-item-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                      disabled: busyId === m.id,
                      onClick: () => void updateMatter(m.id, { state: 'active' }),
                    },
                    t('companion.drawers.matterActionResume'),
                  ),
                ),
              ),
            ),
            ...doneCommitments.map((c) =>
              h(
                'div',
                { key: c.id, className: 'dfy-companion-item dfy-companion-item--muted' },
                h(
                  'div',
                  { className: 'dfy-companion-item-head' },
                  h('span', { className: 'dfy-companion-item-title' }, c.statement),
                  h('span', { className: 'dfy-tag' }, commitmentStateLabel(c.state, t)),
                ),
              ),
            ),
          ),
    ),
  )
}

function CompanionMemoryDrawerBody({
  store,
}: {
  store: DafeiyuClientStore
}): React.ReactElement {
  const snap = useDafeiyuStore(store)
  const { t } = store
  const [memories, setMemories] = React.useState<CompanionMemoryRecord[]>([])
  const [kbStatus, setKbStatus] = React.useState<CompanionKbStatus | null>(null)
  const [query, setQuery] = React.useState('')
  const [layerFilter, setLayerFilter] = React.useState<'all' | MemoryLayer>('all')
  const [loading, setLoading] = React.useState(true)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [editTitle, setEditTitle] = React.useState('')
  const [editSummary, setEditSummary] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)

  async function loadMemories(searchText?: string): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const [memRes, kbRes] = await Promise.all([
        typeof store.api.listCompanionMemories === 'function'
          ? store.api.listCompanionMemories({
              status: 'active',
              ...(searchText?.trim() ? { query: searchText.trim() } : {}),
            })
          : Promise.resolve({ memories: [] }),
        typeof store.api.getCompanionKbStatus === 'function'
          ? store.api.getCompanionKbStatus(10).catch(() => null)
          : Promise.resolve(null),
      ])
      setMemories(Array.isArray(memRes?.memories) ? memRes.memories : [])
      if (kbRes?.status) {
        setKbStatus(kbRes.status)
      }
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLoading(false)
    }
  }

  React.useEffect(() => {
    void loadMemories('')
  }, [store])

  async function handleSaveEdit(memoryId: string): Promise<void> {
    if (busyId || typeof store.api.updateCompanionMemory !== 'function') return
    const nextSummary = editSummary.trim()
    if (!nextSummary) return
    setBusyId(memoryId)
    setError(null)
    try {
      const res = await store.api.updateCompanionMemory(memoryId, {
        ...(editTitle.trim() ? { title: editTitle.trim() } : {}),
        summary: nextSummary,
      })
      setEditingId(null)
      if (res?.current) {
        setMemories((prev) => prev.map((m) => (m.id === memoryId ? res.current : m)))
      } else {
        await loadMemories(query)
      }
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setBusyId(null)
    }
  }

  async function handleForget(memoryId: string): Promise<void> {
    if (busyId || typeof store.api.deleteCompanionMemory !== 'function') return
    setBusyId(memoryId)
    setError(null)
    try {
      await store.api.deleteCompanionMemory(memoryId)
      setMemories((prev) => prev.filter((m) => m.id !== memoryId))
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setBusyId(null)
    }
  }

  const trimmedQuery = query.trim().toLowerCase()
  const filtered = memories.filter((m) => {
    if (layerFilter !== 'all' && m.layer !== layerFilter) return false
    if (!trimmedQuery) return true
    return (
      m.title.toLowerCase().includes(trimmedQuery) ||
      m.summary.toLowerCase().includes(trimmedQuery) ||
      m.content.toLowerCase().includes(trimmedQuery)
    )
  })

  const kbConfig = kbStatus ?? snap.companionState?.kbConfig
  const kbLabel = !kbConfig?.enabled
    ? t('companion.drawers.memoryKbStandalone')
    : kbConfig.writeAuthorized
      ? t('companion.drawers.memoryKbCandidates')
      : t('companion.drawers.memoryKbConnected')

  const visibleLayers =
    layerFilter === 'all' ? MEMORY_LAYER_ORDER : [layerFilter]

  return h(
    React.Fragment,
    null,
    error ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error) : null,
    h(
      'div',
      { className: 'dfy-companion-memory-controls' },
      h('input', {
        type: 'search',
        className: 'dfy-input',
        placeholder: t('companion.drawers.memorySearchPlaceholder'),
        value: query,
        onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
          setQuery(evt.target.value)
        },
      }),
      h(
        'div',
        { className: 'dfy-companion-chip-row' },
        ...MEMORY_FILTER_CHIPS.map((chip) =>
          h(
            'button',
            {
              key: chip.id,
              type: 'button',
              className:
                layerFilter === chip.id
                  ? 'dfy-btn dfy-btn-primary dfy-btn-sm'
                  : 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              onClick: () => setLayerFilter(chip.id),
            },
            t(chip.labelKey),
          ),
        ),
      ),
    ),
    loading ? h('p', { className: 'dfy-muted' }, t('companion.drawers.memoryLoading')) : null,
    ...visibleLayers.map((layer) => {
      const items = filtered.filter((m) => m.layer === layer)
      if (layerFilter === 'all' && items.length === 0 && (layer === 'matter' || layer === 'commitment')) {
        return null
      }
      return h(
        'section',
        { key: layer, className: 'dfy-companion-drawer-section' },
        h('h3', { className: 'dfy-section-title' }, memoryLayerLabel(layer, t)),
        items.length === 0
          ? h('p', { className: 'dfy-muted' }, t('companion.drawers.memoryEmpty'))
          : h(
              'div',
              { className: 'dfy-companion-item-list' },
              ...items.map((rec) => {
                const isEditing = editingId === rec.id
                const isBusy = busyId === rec.id
                const srcKind = rec.provenance?.[0]?.sourceKind
                return h(
                  'div',
                  { key: rec.id, className: 'dfy-companion-item', 'data-memory-id': rec.id },
                  isEditing
                    ? h(
                        'div',
                        { className: 'dfy-companion-edit-form' },
                        h('input', {
                          type: 'text',
                          className: 'dfy-input',
                          value: editTitle,
                          onChange: (evt: React.ChangeEvent<HTMLInputElement>) =>
                            setEditTitle(evt.target.value),
                        }),
                        h('textarea', {
                          className: 'dfy-textarea',
                          rows: 3,
                          value: editSummary,
                          onChange: (evt: React.ChangeEvent<HTMLTextAreaElement>) =>
                            setEditSummary(evt.target.value),
                        }),
                        h(
                          'div',
                          { className: 'dfy-companion-item-actions' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
                              disabled: isBusy || !editSummary.trim(),
                              onClick: () => void handleSaveEdit(rec.id),
                            },
                            t('companion.drawers.memoryActionSave'),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                              disabled: isBusy,
                              onClick: () => setEditingId(null),
                            },
                            t('companion.drawers.memoryActionCancel'),
                          ),
                        ),
                      )
                    : h(
                        React.Fragment,
                        null,
                        h(
                          'div',
                          { className: 'dfy-companion-item-head' },
                          h('strong', { className: 'dfy-companion-item-title' }, rec.title),
                          h('span', { className: 'dfy-tag' }, memorySourceLabel(srcKind, t)),
                        ),
                        h('p', { className: 'dfy-companion-item-summary' }, rec.summary),
                        h(
                          'div',
                          { className: 'dfy-companion-item-actions' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-sm',
                              disabled: isBusy,
                              onClick: () => {
                                setEditingId(rec.id)
                                setEditTitle(rec.title)
                                setEditSummary(rec.summary)
                              },
                            },
                            t('companion.drawers.memoryActionEdit'),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                              disabled: isBusy,
                              onClick: () => void handleForget(rec.id),
                            },
                            t('companion.drawers.memoryActionForget'),
                          ),
                        ),
                      ),
                )
              }),
            ),
      )
    }),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.memoryKbTitle')),
      h('p', { className: 'dfy-muted' }, kbLabel),
    ),
  )
}

function CompanionSettingsDrawerBody({
  store,
}: {
  store: DafeiyuClientStore
}): React.ReactElement {
  const snap = useDafeiyuStore(store)
  const { t } = store
  const state = snap.companionState

  const [displayName, setDisplayName] = React.useState(() => state?.userDisplayName ?? '')
  const [sources, setSources] = React.useState<Pick<SourceConsentState, 'dsh' | 'codex' | 'agy' | 'github'>>(
    () => ({
      dsh: Boolean(state?.sourceConsent?.dsh),
      codex: Boolean(state?.sourceConsent?.codex),
      agy: Boolean(state?.sourceConsent?.agy),
      github: Boolean(state?.sourceConsent?.github),
    }),
  )
  const [bgEnabled, setBgEnabled] = React.useState(() => Boolean(state?.globalBgProactiveEnabled))
  const [saving, setSaving] = React.useState(false)
  const [savedNotice, setSavedNotice] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [legacyBusy, setLegacyBusy] = React.useState(false)
  const dirtyRef = React.useRef(false)

  // External Markdown knowledge base state
  const [kbEnabled, setKbEnabled] = React.useState(() => Boolean(state?.kbConfig?.enabled))
  const [kbVaultDir, setKbVaultDir] = React.useState(() => state?.kbConfig?.vaultDir ?? '')
  const [kbMode, setKbMode] = React.useState<'readonly' | 'candidates_write'>(() =>
    state?.kbConfig?.mode === 'candidates_write' ? 'candidates_write' : 'readonly',
  )
  const [kbWriteAuth, setKbWriteAuth] = React.useState(() => Boolean(state?.kbConfig?.writeAuthorized))
  const [kbRecords, setKbRecords] = React.useState<CompanionKbSyncRecord[]>([])
  const [kbBusy, setKbBusy] = React.useState(false)
  const [kbSaved, setKbSaved] = React.useState(false)
  const [kbError, setKbError] = React.useState<string | null>(null)
  const kbDirtyRef = React.useRef(false)

  React.useEffect(() => {
    if (!state || dirtyRef.current) return
    setDisplayName(state.userDisplayName ?? '')
    setSources({
      dsh: Boolean(state.sourceConsent?.dsh),
      codex: Boolean(state.sourceConsent?.codex),
      agy: Boolean(state.sourceConsent?.agy),
      github: Boolean(state.sourceConsent?.github),
    })
    setBgEnabled(Boolean(state.globalBgProactiveEnabled))
  }, [state])

  async function loadKbStatus(): Promise<void> {
    if (typeof store.api.getCompanionKbStatus !== 'function') return
    try {
      const res = await store.api.getCompanionKbStatus(25)
      if (res?.status && !kbDirtyRef.current) {
        setKbEnabled(Boolean(res.status.enabled))
        setKbVaultDir(res.status.vaultDir ?? '')
        setKbMode(res.status.mode === 'candidates_write' ? 'candidates_write' : 'readonly')
        setKbWriteAuth(Boolean(res.status.writeAuthorized))
      }
      if (Array.isArray(res?.records)) {
        setKbRecords(res.records)
      }
    } catch {
      // Optional external KB status may be unavailable in older hosts
    }
  }

  React.useEffect(() => {
    void loadKbStatus()
  }, [store])

  async function handleSave(): Promise<void> {
    if (saving) return
    setSaving(true)
    setSavedNotice(false)
    setError(null)
    try {
      const trimmedName = displayName.trim()
      await store.updateCompanionConsent({
        ...(trimmedName ? { userDisplayName: trimmedName } : {}),
        sources,
        globalBgProactiveEnabled: bgEnabled,
      })
      dirtyRef.current = false
      setSavedNotice(true)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveKb(): Promise<void> {
    if (kbBusy || typeof store.api.configureCompanionKb !== 'function') return
    setKbBusy(true)
    setKbSaved(false)
    setKbError(null)
    try {
      const trimmedDir = kbVaultDir.trim()
      await store.api.configureCompanionKb({
        enabled: kbEnabled,
        ...(trimmedDir ? { vaultDir: trimmedDir } : {}),
        mode: kbEnabled ? kbMode : 'standalone',
        writeAuthorized: kbEnabled && kbMode === 'candidates_write' ? kbWriteAuth : false,
      })
      kbDirtyRef.current = false
      setKbSaved(true)
      await loadKbStatus()
      void store.refreshCompanionState()
    } catch (err) {
      setKbError(formatApiError(err))
    } finally {
      setKbBusy(false)
    }
  }

  async function handleRevokeKbRecord(syncRecordId: string): Promise<void> {
    if (kbBusy || typeof store.api.revokeCompanionKbCandidate !== 'function') return
    setKbBusy(true)
    setKbError(null)
    try {
      await store.api.revokeCompanionKbCandidate(syncRecordId)
      setKbRecords((prev) =>
        prev.map((rec) => (rec.id === syncRecordId ? { ...rec, status: 'revoked' } : rec)),
      )
    } catch (err) {
      setKbError(formatApiError(err))
    } finally {
      setKbBusy(false)
    }
  }

  async function handleToggleLegacyWorkspaceHidden(): Promise<void> {
    if (legacyBusy || !state?.legacyWorkspace) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.updateLegacyWorkspace({ hidden: !state.legacyWorkspace.hidden })
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  async function handleArchiveLegacyWorkspace(): Promise<void> {
    if (legacyBusy || !state?.legacyWorkspace || state.legacyWorkspace.archived) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.updateLegacyWorkspace({ archived: true, hidden: true })
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  async function handleSwitchToLegacyMode(): Promise<void> {
    if (legacyBusy) return
    setLegacyBusy(true)
    setError(null)
    try {
      await store.setCompanionMode('legacy_m2')
      store.setActiveDrawer(null)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setLegacyBusy(false)
    }
  }

  const legacyWs = state?.legacyWorkspace
  const catchup = state?.catchupStatus

  return h(
    React.Fragment,
    null,
    error ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, error) : null,
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('label', { className: 'dfy-label' }, t('companion.drawers.displayNameLabel')),
      h('input', {
        type: 'text',
        className: 'dfy-input',
        value: displayName,
        placeholder: t('companion.drawers.displayNamePlaceholder'),
        onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
          dirtyRef.current = true
          setSavedNotice(false)
          setDisplayName(evt.target.value)
        },
      }),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.sourcesTitle')),
      h(
        'div',
        { className: 'dfy-companion-consent-list' },
        ...CONSENT_SOURCE_KEYS.map((item) =>
          h(
            'label',
            { key: item.id, className: 'dfy-checkbox-row' },
            h('input', {
              type: 'checkbox',
              'data-source-id': item.id,
              checked: Boolean(sources[item.id]),
              onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                dirtyRef.current = true
                setSavedNotice(false)
                const checked = Boolean(evt.target.checked)
                setSources((prev) => ({ ...prev, [item.id]: checked }))
              },
            }),
            h('span', null, t(item.labelKey)),
          ),
        ),
      ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.bgWatchTitle')),
      h(
        'label',
        { className: 'dfy-checkbox-row' },
        h('input', {
          type: 'checkbox',
          'data-testid': 'dfy-settings-bg-toggle',
          checked: bgEnabled,
          onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
            dirtyRef.current = true
            setSavedNotice(false)
            setBgEnabled(Boolean(evt.target.checked))
          },
        }),
        h('span', null, t('companion.consentBgToggle')),
      ),
      h('p', { className: 'dfy-muted' }, t('companion.consentBgNote')),
      catchup && !catchup.completed
        ? h(
            'div',
            { className: 'dfy-banner', role: 'status' },
            t('companion.drawers.catchupIncomplete', {
              pending: catchup.pendingCount,
              failed: catchup.failedCount,
            }),
          )
        : null,
    ),
    h(
      'div',
      { className: 'dfy-row-between' },
      savedNotice ? h('span', { className: 'dfy-muted' }, t('companion.drawers.saved')) : h('span', null),
      h(
        'button',
        {
          type: 'button',
          className: 'dfy-btn dfy-btn-primary dfy-btn-sm',
          disabled: saving,
          onClick: () => void handleSave(),
        },
        saving ? t('companion.drawers.saving') : t('companion.drawers.saveButton'),
      ),
    ),
    h(
      'section',
      { className: 'dfy-companion-drawer-section' },
      h('h3', { className: 'dfy-section-title' }, t('companion.drawers.kbSectionTitle')),
      kbError ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, kbError) : null,
      h(
        'label',
        { className: 'dfy-checkbox-row' },
        h('input', {
          type: 'checkbox',
          'data-testid': 'dfy-kb-enable-toggle',
          checked: kbEnabled,
          onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
            kbDirtyRef.current = true
            setKbSaved(false)
            setKbEnabled(Boolean(evt.target.checked))
          },
        }),
        h('span', null, t('companion.drawers.kbEnableToggle')),
      ),
      kbEnabled
        ? h(
            React.Fragment,
            null,
            h('label', { className: 'dfy-label' }, t('companion.drawers.kbVaultDirLabel')),
            h('input', {
              type: 'text',
              className: 'dfy-input',
              value: kbVaultDir,
              placeholder: t('companion.drawers.kbVaultDirPlaceholder'),
              onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                kbDirtyRef.current = true
                setKbSaved(false)
                setKbVaultDir(evt.target.value)
              },
            }),
            h('label', { className: 'dfy-label' }, t('companion.drawers.kbModeLabel')),
            h(
              'select',
              {
                className: 'dfy-input',
                value: kbMode,
                onChange: (evt: React.ChangeEvent<HTMLSelectElement>) => {
                  kbDirtyRef.current = true
                  setKbSaved(false)
                  setKbMode(
                    evt.target.value === 'candidates_write' ? 'candidates_write' : 'readonly',
                  )
                },
              },
              h('option', { value: 'readonly' }, t('companion.drawers.kbModeReadonly')),
              h('option', { value: 'candidates_write' }, t('companion.drawers.kbModeCandidates')),
            ),
            kbMode === 'candidates_write'
              ? h(
                  'label',
                  { className: 'dfy-checkbox-row' },
                  h('input', {
                    type: 'checkbox',
                    checked: kbWriteAuth,
                    onChange: (evt: React.ChangeEvent<HTMLInputElement>) => {
                      kbDirtyRef.current = true
                      setKbSaved(false)
                      setKbWriteAuth(Boolean(evt.target.checked))
                    },
                  }),
                  h('span', null, t('companion.drawers.kbWriteAuthToggle')),
                )
              : null,
          )
        : null,
      h(
        'div',
        { className: 'dfy-row-between' },
        kbSaved ? h('span', { className: 'dfy-muted' }, t('companion.drawers.saved')) : h('span', null),
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            disabled: kbBusy,
            onClick: () => void handleSaveKb(),
          },
          t('companion.drawers.kbSaveButton'),
        ),
      ),
      h('h4', { className: 'dfy-label' }, t('companion.drawers.kbSyncHistoryTitle')),
      kbRecords.length === 0
        ? h('p', { className: 'dfy-muted' }, t('companion.drawers.kbSyncEmpty'))
        : h(
            'div',
            { className: 'dfy-companion-item-list' },
            ...kbRecords.map((rec) =>
              h(
                'div',
                { key: rec.id, className: 'dfy-companion-item' },
                h(
                  'div',
                  { className: 'dfy-companion-item-head' },
                  h('span', { className: 'dfy-companion-item-title' }, rec.candidateRelPath),
                  h(
                    'span',
                    { className: 'dfy-tag' },
                    rec.status === 'revoked'
                      ? t('companion.drawers.kbSyncRevoked')
                      : t('companion.drawers.kbSyncWritten'),
                  ),
                ),
                rec.status === 'written'
                  ? h(
                      'div',
                      { className: 'dfy-companion-item-actions' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                          disabled: kbBusy,
                          onClick: () => void handleRevokeKbRecord(rec.id),
                        },
                        t('companion.drawers.kbActionRevoke'),
                      ),
                    )
                  : null,
              ),
            ),
          ),
    ),
    h(
      'details',
      { className: 'dfy-companion-details' },
      h('summary', null, t('companion.drawers.advancedTitle')),
      h(
        'div',
        { className: 'dfy-companion-details-body' },
        legacyWs?.workspaceId
          ? h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                'data-testid': 'dfy-legacy-ws-toggle',
                disabled: legacyBusy,
                onClick: () => void handleToggleLegacyWorkspaceHidden(),
              },
              legacyWs.hidden
                ? t('companion.drawers.legacyWorkspaceShow')
                : t('companion.drawers.legacyWorkspaceHide'),
            )
          : null,
        legacyWs?.workspaceId
          ? h(
              'button',
              {
                type: 'button',
                className: 'dfy-btn dfy-btn-sm',
                'data-testid': 'dfy-legacy-ws-archive',
                disabled: legacyBusy || legacyWs.archived,
                onClick: () => void handleArchiveLegacyWorkspace(),
              },
              legacyWs.archived
                ? t('companion.drawers.legacyWorkspaceArchived')
                : t('companion.drawers.legacyWorkspaceArchive'),
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            className: 'dfy-btn dfy-btn-sm',
            'data-testid': 'dfy-switch-legacy-mode',
            disabled: legacyBusy,
            onClick: () => void handleSwitchToLegacyMode(),
          },
          t('companion.drawers.switchToLegacy'),
        ),
        h('p', { className: 'dfy-muted' }, t('companion.drawers.modeHint')),
      ),
    ),
  )
}

/**
 * Slide-over auxiliary drawers for the M3 companion shell (`matters`, `memory`, `settings`).
 */
export function createCompanionDrawers(store: DafeiyuClientStore): React.FC {
  return function CompanionDrawers(): React.ReactElement | null {
    const snap = useDafeiyuStore(store)
    const activeDrawer = snap.activeDrawer
    if (!activeDrawer) return null

    const { t } = store
    const title =
      activeDrawer === 'matters'
        ? t('companion.drawers.mattersTitle')
        : activeDrawer === 'memory'
          ? t('companion.drawers.memoryTitle')
          : t('companion.drawers.settingsTitle')

    const body =
      activeDrawer === 'matters'
        ? h(CompanionMattersDrawerBody, { store })
        : activeDrawer === 'memory'
          ? h(CompanionMemoryDrawerBody, { store })
          : h(CompanionSettingsDrawerBody, { store })

    return h(
      'div',
      {
        className: 'dfy-companion-drawer-backdrop',
        onClick: (evt: React.MouseEvent<HTMLDivElement>) => {
          if (evt.target === evt.currentTarget) {
            store.setActiveDrawer(null)
          }
        },
        onKeyDown: (evt: React.KeyboardEvent<HTMLDivElement>) => {
          if (evt.key === 'Escape') {
            evt.stopPropagation()
            store.setActiveDrawer(null)
          }
        },
      },
      h(
        'aside',
        {
          className: 'dfy-companion-drawer',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': title,
        },
        h(
          'div',
          { className: 'dfy-companion-drawer-header' },
          h('h2', { className: 'dfy-companion-drawer-title' }, title),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              onClick: () => store.setActiveDrawer(null),
            },
            t('companion.drawers.close'),
          ),
        ),
        h('div', { className: 'dfy-companion-drawer-body' }, body),
      ),
    )
  }
}
