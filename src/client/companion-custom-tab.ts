import * as React from 'react'
import { M3_DEFAULTS } from '../shared/constants.js'
import {
  formatApiError,
  useDafeiyuStore,
  type CompanionKbSyncRecord,
  type CompanionPreferencesPatch,
  type DafeiyuClientStore,
  type ProactiveContactLevel,
  type ReplyStylePreset,
  type SourceConsentState,
} from './api.js'

const h = React.createElement

const DEBOUNCE_MS = 500
const SAVED_BADGE_MS = 1800
const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

const STYLE_PRESETS: ReadonlyArray<{ id: ReplyStylePreset; labelKey: string }> = [
  { id: 'warm_concise', labelKey: 'companion.custom.styleWarmConcise' },
  { id: 'direct_calm', labelKey: 'companion.custom.styleDirectCalm' },
  { id: 'lively_companion', labelKey: 'companion.custom.styleLively' },
]

const INTERVAL_PRESETS: ReadonlyArray<{ minutes: number; labelKey: string }> = [
  { minutes: 15, labelKey: 'companion.custom.interval15' },
  { minutes: 30, labelKey: 'companion.custom.interval30' },
  { minutes: 60, labelKey: 'companion.custom.interval60' },
]

const CONTACT_LEVELS: ReadonlyArray<{ id: ProactiveContactLevel; labelKey: string }> = [
  { id: 'quiet', labelKey: 'companion.custom.contactQuiet' },
  { id: 'balanced', labelKey: 'companion.custom.contactBalanced' },
  { id: 'active', labelKey: 'companion.custom.contactActive' },
]

const CONSENT_SOURCES: ReadonlyArray<{
  id: 'dsh' | 'codex' | 'agy' | 'github'
  labelKey: string
}> = [
  { id: 'dsh', labelKey: 'companion.custom.sourceDsh' },
  { id: 'codex', labelKey: 'companion.custom.sourceCodex' },
  { id: 'agy', labelKey: 'companion.custom.sourceAgy' },
  { id: 'github', labelKey: 'companion.custom.sourceGithub' },
]

function clampInt(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback
  return Math.round(Math.min(max, Math.max(min, val)))
}

/**
 * Create the Dot-style `自定义` (`Custom`) tab rendered inside the right companion panel.
 * Every preference row saves immediately via `PATCH /companion/preferences` with optimistic
 * preview, rollback + error toast on failure, 500ms/blur debounce for text inputs, and zero
 * redundant Save buttons. Technical token usage stays inside collapsed `高级设置`.
 */
export function createCompanionCustomTab(store: DafeiyuClientStore): React.FC {
  return function CompanionCustomTab(): React.ReactElement {
    const snap = useDafeiyuStore(store)
    const { t } = store
    const state = snap.companionState
    const isPassiveLease = Boolean(snap.bootstrap?.lease && !snap.bootstrap.lease.isOwner)

    // Controlled optimistic local preference state
    const [displayName, setDisplayName] = React.useState(() => state?.userDisplayName ?? '')
    const [stylePreset, setStylePreset] = React.useState<ReplyStylePreset>(
      () => state?.replyStyle?.preset ?? 'warm_concise',
    )
    const [styleNote, setStyleNote] = React.useState(() => state?.replyStyle?.customNote ?? '')
    const [intervalMinutes, setIntervalMinutes] = React.useState<number>(
      () => state?.checkIntervalMinutes ?? 60,
    )
    const [customIntervalMode, setCustomIntervalMode] = React.useState<boolean>(() => {
      const val = state?.checkIntervalMinutes ?? 60
      return !INTERVAL_PRESETS.some((p) => p.minutes === val)
    })
    const [customIntervalText, setCustomIntervalText] = React.useState<string>(() =>
      String(state?.checkIntervalMinutes ?? 60),
    )
    const [contactLevel, setContactLevel] = React.useState<ProactiveContactLevel>(
      () => state?.proactiveContactLevel ?? 'balanced',
    )
    const [dailyCap, setDailyCap] = React.useState<number>(
      () => state?.dailyProactiveMessageCap ?? 5,
    )
    const [dailyCapText, setDailyCapText] = React.useState<string>(() =>
      String(state?.dailyProactiveMessageCap ?? 5),
    )
    const [quietEnabled, setQuietEnabled] = React.useState<boolean>(() =>
      Boolean(state?.quietHoursEnabled),
    )
    const [quietStart, setQuietStart] = React.useState<string>(
      () => state?.quietHours?.start ?? '23:00',
    )
    const [quietEnd, setQuietEnd] = React.useState<string>(() => state?.quietHours?.end ?? '08:00')
    const [bgEnabled, setBgEnabled] = React.useState<boolean>(() =>
      Boolean(state?.globalBgProactiveEnabled),
    )
    const [sources, setSources] = React.useState<
      Pick<SourceConsentState, 'dsh' | 'codex' | 'agy' | 'github'>
    >(() => ({
      dsh: Boolean(state?.sourceConsent?.dsh),
      codex: Boolean(state?.sourceConsent?.codex),
      agy: Boolean(state?.sourceConsent?.agy),
      github: Boolean(state?.sourceConsent?.github),
    }))
    const [distillEnabled, setDistillEnabled] = React.useState<boolean>(() =>
      Boolean(state?.memoryDistill?.enabled),
    )
    const [distillCapText, setDistillCapText] = React.useState<string>(() =>
      String(state?.memoryDistill?.dailyTokenCap ?? M3_DEFAULTS.memoryDistillDailyTokenCap),
    )
    const [showTechDetails, setShowTechDetails] = React.useState<boolean>(() =>
      Boolean(state?.uiPrefs?.showTechDetails),
    )

    // External markdown knowledge base state
    const [kbEnabled, setKbEnabled] = React.useState<boolean>(() =>
      Boolean(state?.kbConfig?.enabled),
    )
    const [kbVaultDir, setKbVaultDir] = React.useState<string>(() => state?.kbConfig?.vaultDir ?? '')
    const [kbMode, setKbMode] = React.useState<'readonly' | 'candidates_write'>(() =>
      state?.kbConfig?.mode === 'candidates_write' ? 'candidates_write' : 'readonly',
    )
    const [kbWriteAuth, setKbWriteAuth] = React.useState<boolean>(() =>
      Boolean(state?.kbConfig?.writeAuthorized),
    )
    const [kbRecords, setKbRecords] = React.useState<CompanionKbSyncRecord[]>([])
    const [kbBusy, setKbBusy] = React.useState(false)
    const [kbError, setKbError] = React.useState<string | null>(null)
    const [legacyBusy, setLegacyBusy] = React.useState(false)

    // Inline feedback
    const [savedField, setSavedField] = React.useState<string | null>(null)
    const [toast, setToast] = React.useState<string | null>(null)

    const mountedRef = React.useRef(true)
    const debounceTimersRef = React.useRef<
      Record<string, ReturnType<typeof globalThis.setTimeout>>
    >({})
    const savedBadgeTimerRef = React.useRef<ReturnType<typeof globalThis.setTimeout> | null>(null)
    const patchSeqRef = React.useRef<Record<string, number>>({})
    const committedDisplayNameRef = React.useRef<string>(state?.userDisplayName ?? '')
    const committedStyleNoteRef = React.useRef<string>(state?.replyStyle?.customNote ?? '')
    const kbDirtyRef = React.useRef(false)
    const lastConfirmedKbRef = React.useRef<{
      enabled: boolean
      vaultDir: string
      mode: 'readonly' | 'candidates_write'
      writeAuthorized: boolean
    }>({
      enabled: Boolean(state?.kbConfig?.enabled),
      vaultDir: state?.kbConfig?.vaultDir ?? '',
      mode: state?.kbConfig?.mode === 'candidates_write' ? 'candidates_write' : 'readonly',
      writeAuthorized: Boolean(state?.kbConfig?.writeAuthorized),
    })
    const activeEditFieldsRef = React.useRef<Set<string>>(new Set())
    const latestDraftsRef = React.useRef({
      displayName: state?.userDisplayName ?? '',
      styleNote: state?.replyStyle?.customNote ?? '',
      interval: String(state?.checkIntervalMinutes ?? 60),
      dailyCap: String(state?.dailyProactiveMessageCap ?? 5),
      quietStart: state?.quietHours?.start ?? '23:00',
      quietEnd: state?.quietHours?.end ?? '08:00',
      distillCap: String(state?.memoryDistill?.dailyTokenCap ?? M3_DEFAULTS.memoryDistillDailyTokenCap),
      kbVaultDir: state?.kbConfig?.vaultDir ?? '',
    })

    function clearDebounceTimer(key: string): void {
      const existing = debounceTimersRef.current[key]
      if (existing !== undefined) {
        globalThis.clearTimeout(existing)
        delete debounceTimersRef.current[key]
      }
    }

    React.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
        for (const key of Object.keys(debounceTimersRef.current)) {
          globalThis.clearTimeout(debounceTimersRef.current[key]!)
        }
        debounceTimersRef.current = {}
        if (savedBadgeTimerRef.current !== null) {
          globalThis.clearTimeout(savedBadgeTimerRef.current)
          savedBadgeTimerRef.current = null
        }
      }
    }, [])

    // Sync server state into local inputs when user is not actively typing that field
    React.useEffect(() => {
      if (!state) return
      const editing = activeEditFieldsRef.current
      if (!editing.has('displayName')) {
        const val = state.userDisplayName ?? ''
        latestDraftsRef.current.displayName = val
        committedDisplayNameRef.current = val
        setDisplayName(val)
      }
      if (state.replyStyle?.preset) {
        setStylePreset(state.replyStyle.preset)
      }
      if (!editing.has('styleNote')) {
        const val = state.replyStyle?.customNote ?? ''
        latestDraftsRef.current.styleNote = val
        committedStyleNoteRef.current = val
        setStyleNote(val)
      }
      if (typeof state.checkIntervalMinutes === 'number' && !editing.has('interval')) {
        latestDraftsRef.current.interval = String(state.checkIntervalMinutes)
        setIntervalMinutes(state.checkIntervalMinutes)
        setCustomIntervalText(String(state.checkIntervalMinutes))
        if (!INTERVAL_PRESETS.some((p) => p.minutes === state.checkIntervalMinutes)) {
          setCustomIntervalMode(true)
        }
      }
      if (state.proactiveContactLevel) {
        setContactLevel(state.proactiveContactLevel)
      }
      if (typeof state.dailyProactiveMessageCap === 'number' && !editing.has('dailyCap')) {
        latestDraftsRef.current.dailyCap = String(state.dailyProactiveMessageCap)
        setDailyCap(state.dailyProactiveMessageCap)
        setDailyCapText(String(state.dailyProactiveMessageCap))
      }
      setQuietEnabled(Boolean(state.quietHoursEnabled))
      if (state.quietHours && !editing.has('quietHours')) {
        latestDraftsRef.current.quietStart = state.quietHours.start
        latestDraftsRef.current.quietEnd = state.quietHours.end
        setQuietStart(state.quietHours.start)
        setQuietEnd(state.quietHours.end)
      }
      setBgEnabled(Boolean(state.globalBgProactiveEnabled))
      if (state.sourceConsent) {
        setSources({
          dsh: Boolean(state.sourceConsent.dsh),
          codex: Boolean(state.sourceConsent.codex),
          agy: Boolean(state.sourceConsent.agy),
          github: Boolean(state.sourceConsent.github),
        })
      }
      setDistillEnabled(Boolean(state.memoryDistill?.enabled))
      if (typeof state.memoryDistill?.dailyTokenCap === 'number' && !editing.has('distillCap')) {
        latestDraftsRef.current.distillCap = String(state.memoryDistill.dailyTokenCap)
        setDistillCapText(String(state.memoryDistill.dailyTokenCap))
      }
      setShowTechDetails(Boolean(state.uiPrefs?.showTechDetails))
      if (state.kbConfig && !kbDirtyRef.current) {
        const confirmedKb = {
          enabled: Boolean(state.kbConfig.enabled),
          vaultDir: state.kbConfig.vaultDir ?? '',
          mode: (state.kbConfig.mode === 'candidates_write'
            ? 'candidates_write'
            : 'readonly') as 'readonly' | 'candidates_write',
          writeAuthorized: Boolean(state.kbConfig.writeAuthorized),
        }
        lastConfirmedKbRef.current = confirmedKb
        latestDraftsRef.current.kbVaultDir = confirmedKb.vaultDir
        setKbEnabled(confirmedKb.enabled)
        setKbVaultDir(confirmedKb.vaultDir)
        setKbMode(confirmedKb.mode)
        setKbWriteAuth(confirmedKb.writeAuthorized)
      }
    }, [state])

    async function loadKbStatus(): Promise<void> {
      if (typeof store.api.getCompanionKbStatus !== 'function') return
      try {
        const res = await store.api.getCompanionKbStatus(25)
        if (!mountedRef.current) return
        if (res?.status && !kbDirtyRef.current) {
          const confirmed = {
            enabled: Boolean(res.status.enabled),
            vaultDir: res.status.vaultDir ?? '',
            mode: (res.status.mode === 'candidates_write'
              ? 'candidates_write'
              : 'readonly') as 'readonly' | 'candidates_write',
            writeAuthorized: Boolean(res.status.writeAuthorized),
          }
          lastConfirmedKbRef.current = confirmed
          latestDraftsRef.current.kbVaultDir = confirmed.vaultDir
          setKbEnabled(confirmed.enabled)
          setKbVaultDir(confirmed.vaultDir)
          setKbMode(confirmed.mode)
          setKbWriteAuth(confirmed.writeAuthorized)
        }
        if (Array.isArray(res?.records)) {
          setKbRecords(res.records)
        }
      } catch {
        // Optional external knowledge base status may be unavailable on older hosts
      }
    }

    React.useEffect(() => {
      void loadKbStatus()
    }, [store])

    function flashSaved(fieldKey: string): void {
      setSavedField(fieldKey)
      if (savedBadgeTimerRef.current !== null) {
        globalThis.clearTimeout(savedBadgeTimerRef.current)
      }
      savedBadgeTimerRef.current = globalThis.setTimeout(() => {
        savedBadgeTimerRef.current = null
        if (mountedRef.current) {
          setSavedField((prev) => (prev === fieldKey ? null : prev))
        }
      }, SAVED_BADGE_MS)
    }

    async function applyPrefPatch(
      fieldKey: string,
      patch: CompanionPreferencesPatch,
      optimistic?: () => void,
      rollback?: () => void,
    ): Promise<void> {
      if (isPassiveLease) return
      const seq = (patchSeqRef.current[fieldKey] ?? 0) + 1
      patchSeqRef.current[fieldKey] = seq
      setToast(null)
      optimistic?.()
      try {
        await store.patchCompanionPreferences(patch)
        if (!mountedRef.current || seq !== patchSeqRef.current[fieldKey]) return
        flashSaved(fieldKey)
      } catch (err) {
        if (!mountedRef.current || seq !== patchSeqRef.current[fieldKey]) return
        rollback?.()
        setToast(`${t('companion.custom.saveFailed')} (${formatApiError(err)})`)
      }
    }

    function scheduleDebounced(fieldKey: string, fn: () => void): void {
      clearDebounceTimer(fieldKey)
      debounceTimersRef.current[fieldKey] = globalThis.setTimeout(() => {
        delete debounceTimersRef.current[fieldKey]
        if (mountedRef.current) {
          fn()
        }
      }, DEBOUNCE_MS)
    }

    function renderSavedBadge(fieldKey: string): React.ReactElement | null {
      const matched =
        savedField === fieldKey ||
        (fieldKey === 'sources' &&
          (savedField === 'bgEnabled' || Boolean(savedField?.startsWith('source:'))))
      if (!matched) return null
      return h(
        'span',
        { className: 'dfy-custom-saved-badge', role: 'status' },
        t('companion.custom.savedBadge'),
      )
    }

    function commitDisplayName(value: string): void {
      clearDebounceTimer('displayName')
      activeEditFieldsRef.current.delete('displayName')
      if (isPassiveLease) return
      const trimmed = value.trim()
      if (!trimmed || trimmed === committedDisplayNameRef.current) return
      committedDisplayNameRef.current = trimmed
      void applyPrefPatch(
        'displayName',
        { userDisplayName: trimmed },
        undefined,
        () => {
          const confirmed = store.getSnapshot().companionState?.userDisplayName ?? ''
          committedDisplayNameRef.current = confirmed
          latestDraftsRef.current.displayName = confirmed
          setDisplayName(confirmed)
        },
      )
    }

    function commitStyleNote(value: string): void {
      clearDebounceTimer('styleNote')
      activeEditFieldsRef.current.delete('styleNote')
      if (isPassiveLease) return
      const clamped = value.slice(0, 240)
      if (clamped === committedStyleNoteRef.current) return
      committedStyleNoteRef.current = clamped
      void applyPrefPatch(
        'styleNote',
        { replyStyle: { customNote: clamped } },
        undefined,
        () => {
          const confirmed = store.getSnapshot().companionState?.replyStyle?.customNote ?? ''
          committedStyleNoteRef.current = confirmed
          latestDraftsRef.current.styleNote = confirmed
          setStyleNote(confirmed)
        },
      )
    }

    function commitCustomInterval(raw: string): void {
      clearDebounceTimer('interval')
      activeEditFieldsRef.current.delete('interval')
      if (isPassiveLease) return
      const confirmed = store.getSnapshot().companionState?.checkIntervalMinutes ?? 60
      const parsed = clampInt(Number(raw), 5, 1440, intervalMinutes)
      latestDraftsRef.current.interval = String(parsed)
      setCustomIntervalText(String(parsed))
      if (parsed === intervalMinutes && confirmed === parsed) return
      void applyPrefPatch(
        'interval',
        { checkIntervalMinutes: parsed },
        () => setIntervalMinutes(parsed),
        () => {
          const latest = store.getSnapshot().companionState?.checkIntervalMinutes ?? 60
          latestDraftsRef.current.interval = String(latest)
          setIntervalMinutes(latest)
          setCustomIntervalText(String(latest))
          setCustomIntervalMode(!INTERVAL_PRESETS.some((p) => p.minutes === latest))
        },
      )
    }

    function commitDailyCap(nextRaw: number): void {
      clearDebounceTimer('dailyCap')
      activeEditFieldsRef.current.delete('dailyCap')
      if (isPassiveLease) return
      const confirmed = store.getSnapshot().companionState?.dailyProactiveMessageCap ?? 5
      const clamped = clampInt(nextRaw, 1, 30, dailyCap)
      latestDraftsRef.current.dailyCap = String(clamped)
      setDailyCapText(String(clamped))
      if (clamped === dailyCap && confirmed === clamped) return
      void applyPrefPatch(
        'dailyCap',
        { dailyProactiveMessageCap: clamped },
        () => setDailyCap(clamped),
        () => {
          const latest = store.getSnapshot().companionState?.dailyProactiveMessageCap ?? 5
          latestDraftsRef.current.dailyCap = String(latest)
          setDailyCap(latest)
          setDailyCapText(String(latest))
        },
      )
    }

    function commitQuietHours(nextStart: string, nextEnd: string): void {
      clearDebounceTimer('quietHours')
      activeEditFieldsRef.current.delete('quietHours')
      if (isPassiveLease) return
      const confirmed = store.getSnapshot().companionState?.quietHours ?? {
        start: '23:00',
        end: '08:00',
      }
      const trimmedStart = nextStart.trim()
      const trimmedEnd = nextEnd.trim()
      if (!HH_MM_RE.test(trimmedStart) || !HH_MM_RE.test(trimmedEnd)) {
        latestDraftsRef.current.quietStart = confirmed.start
        latestDraftsRef.current.quietEnd = confirmed.end
        setQuietStart(confirmed.start)
        setQuietEnd(confirmed.end)
        setToast(t('companion.custom.quietHoursInvalid'))
        return
      }
      if (trimmedStart === confirmed.start && trimmedEnd === confirmed.end) {
        latestDraftsRef.current.quietStart = confirmed.start
        latestDraftsRef.current.quietEnd = confirmed.end
        return
      }
      void applyPrefPatch(
        'quietHours',
        { quietHours: { start: trimmedStart, end: trimmedEnd } },
        undefined,
        () => {
          const latest = store.getSnapshot().companionState?.quietHours ?? {
            start: '23:00',
            end: '08:00',
          }
          latestDraftsRef.current.quietStart = latest.start
          latestDraftsRef.current.quietEnd = latest.end
          setQuietStart(latest.start)
          setQuietEnd(latest.end)
        },
      )
    }

    function commitDistillCap(raw: string): void {
      clearDebounceTimer('distillCap')
      activeEditFieldsRef.current.delete('distillCap')
      if (isPassiveLease) return
      const confirmed =
        store.getSnapshot().companionState?.memoryDistill?.dailyTokenCap ??
        M3_DEFAULTS.memoryDistillDailyTokenCap
      const clamped = clampInt(Number(raw), 10_000, 500_000, confirmed)
      latestDraftsRef.current.distillCap = String(clamped)
      setDistillCapText(String(clamped))
      if (clamped === confirmed) return
      void applyPrefPatch(
        'distillCap',
        { memoryDistill: { dailyTokenCap: clamped } },
        undefined,
        () => {
          const latest =
            store.getSnapshot().companionState?.memoryDistill?.dailyTokenCap ??
            M3_DEFAULTS.memoryDistillDailyTokenCap
          latestDraftsRef.current.distillCap = String(latest)
          setDistillCapText(String(latest))
        },
      )
    }

    async function saveKbConfig(next: {
      enabled: boolean
      vaultDir: string
      mode: 'readonly' | 'candidates_write'
      writeAuthorized: boolean
    }): Promise<void> {
      if (isPassiveLease || kbBusy || typeof store.api.configureCompanionKb !== 'function') return
      const trimmedDir = next.vaultDir.trim()
      if (next.enabled && !trimmedDir) return
      setKbBusy(true)
      setKbError(null)
      const rollbackKb = lastConfirmedKbRef.current
      try {
        await store.api.configureCompanionKb({
          enabled: next.enabled,
          ...(trimmedDir ? { vaultDir: trimmedDir } : {}),
          mode: next.enabled ? next.mode : 'standalone',
          writeAuthorized:
            next.enabled && next.mode === 'candidates_write' ? next.writeAuthorized : false,
        })
        const nextConfirmed = {
          enabled: next.enabled,
          vaultDir: trimmedDir,
          mode: next.mode,
          writeAuthorized:
            next.enabled && next.mode === 'candidates_write' ? next.writeAuthorized : false,
        }
        lastConfirmedKbRef.current = nextConfirmed
        latestDraftsRef.current.kbVaultDir = nextConfirmed.vaultDir
        kbDirtyRef.current = false
        if (mountedRef.current) {
          flashSaved('kb')
          await loadKbStatus()
          void store.refreshCompanionState()
        }
      } catch (err) {
        if (mountedRef.current) {
          kbDirtyRef.current = false
          latestDraftsRef.current.kbVaultDir = rollbackKb.vaultDir
          setKbEnabled(rollbackKb.enabled)
          setKbVaultDir(rollbackKb.vaultDir)
          setKbMode(rollbackKb.mode)
          setKbWriteAuth(rollbackKb.writeAuthorized)
          setKbError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setKbBusy(false)
        }
      }
    }

    async function handleRevokeKbRecord(syncRecordId: string): Promise<void> {
      if (isPassiveLease || kbBusy || typeof store.api.revokeCompanionKbCandidate !== 'function') {
        return
      }
      setKbBusy(true)
      setKbError(null)
      try {
        const res = await store.api.revokeCompanionKbCandidate(syncRecordId)
        if (!mountedRef.current) return
        if (res?.revoked) {
          setKbRecords((prev) =>
            prev.map((rec) => (rec.id === syncRecordId ? { ...rec, status: 'revoked' } : rec)),
          )
        } else {
          setKbError(res?.detail || res?.reason || t('companion.custom.saveFailed'))
        }
      } catch (err) {
        if (mountedRef.current) {
          setKbError(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setKbBusy(false)
        }
      }
    }

    async function handleToggleLegacyWorkspaceHidden(): Promise<void> {
      if (isPassiveLease || legacyBusy || !state?.legacyWorkspace) return
      setLegacyBusy(true)
      setToast(null)
      try {
        await store.updateLegacyWorkspace({ hidden: !state.legacyWorkspace.hidden })
      } catch (err) {
        if (mountedRef.current) {
          setToast(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setLegacyBusy(false)
        }
      }
    }

    async function handleArchiveLegacyWorkspace(): Promise<void> {
      if (isPassiveLease || legacyBusy || !state?.legacyWorkspace || state.legacyWorkspace.archived) {
        return
      }
      setLegacyBusy(true)
      setToast(null)
      try {
        await store.updateLegacyWorkspace({ archived: true, hidden: true })
      } catch (err) {
        if (mountedRef.current) {
          setToast(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setLegacyBusy(false)
        }
      }
    }

    async function handleSwitchToLegacyMode(): Promise<void> {
      if (isPassiveLease || legacyBusy) return
      setLegacyBusy(true)
      setToast(null)
      try {
        await store.setCompanionMode('legacy_m2')
      } catch (err) {
        if (mountedRef.current) {
          setToast(formatApiError(err))
        }
      } finally {
        if (mountedRef.current) {
          setLegacyBusy(false)
        }
      }
    }

    const catchup = state?.catchupStatus
    const legacyWs = state?.legacyWorkspace
    const budget = state?.budgetStatus ?? {
      proactiveUsed: 0,
      proactiveCap: M3_DEFAULTS.proactiveDailyTokenCap,
      distillUsed: 0,
      distillCap: M3_DEFAULTS.memoryDistillDailyTokenCap,
    }

    return h(
      'div',
      { className: 'dfy-custom-tab', 'data-testid': 'dfy-custom-tab' },
      toast
        ? h(
            'div',
            {
              className: 'dfy-custom-toast dfy-banner dfy-banner-error',
              role: 'alert',
              'data-testid': 'dfy-custom-toast',
            },
            h('span', null, toast),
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

      // 1. 如何称呼你
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h(
            'label',
            { className: 'dfy-custom-label', htmlFor: 'dfy-custom-display-name' },
            t('companion.custom.displayNameLabel'),
          ),
          renderSavedBadge('displayName'),
        ),
        h('input', {
          id: 'dfy-custom-display-name',
          type: 'text',
          maxLength: 80,
          className: 'dfy-input',
          'data-testid': 'dfy-custom-display-name',
          placeholder: t('companion.custom.displayNamePlaceholder'),
          value: displayName,
          disabled: isPassiveLease,
          onChange: (evt: { target: { value: string } }) => {
            const nextVal = evt.target.value
            activeEditFieldsRef.current.add('displayName')
            latestDraftsRef.current.displayName = nextVal
            setDisplayName(nextVal)
            scheduleDebounced('displayName', () => commitDisplayName(nextVal))
          },
          onBlur: () => commitDisplayName(latestDraftsRef.current.displayName),
        }),
      ),

      // 2. 性格与回复风格
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.replyStyleLabel')),
          renderSavedBadge('stylePreset') ?? renderSavedBadge('styleNote'),
        ),
        h(
          'div',
          { className: 'dfy-custom-pills', role: 'radiogroup' },
          ...STYLE_PRESETS.map((preset) => {
            const active = stylePreset === preset.id
            return h(
              'button',
              {
                key: preset.id,
                type: 'button',
                role: 'radio',
                'aria-checked': active,
                'data-testid': `dfy-custom-style-${preset.id}`,
                className: active
                  ? 'dfy-custom-pill dfy-custom-pill--active'
                  : 'dfy-custom-pill',
                disabled: isPassiveLease,
                onClick: () => {
                  if (active) return
                  void applyPrefPatch(
                    'stylePreset',
                    { replyStyle: { preset: preset.id } },
                    () => setStylePreset(preset.id),
                    () =>
                      setStylePreset(
                        store.getSnapshot().companionState?.replyStyle?.preset ?? 'warm_concise',
                      ),
                  )
                },
              },
              t(preset.labelKey),
            )
          }),
        ),
        h('input', {
          type: 'text',
          maxLength: 240,
          className: 'dfy-input',
          'data-testid': 'dfy-custom-style-note',
          placeholder: t('companion.custom.styleNotePlaceholder'),
          value: styleNote,
          disabled: isPassiveLease,
          onChange: (evt: { target: { value: string } }) => {
            const nextVal = evt.target.value
            activeEditFieldsRef.current.add('styleNote')
            latestDraftsRef.current.styleNote = nextVal
            setStyleNote(nextVal)
            scheduleDebounced('styleNote', () => commitStyleNote(nextVal))
          },
          onBlur: () => commitStyleNote(latestDraftsRef.current.styleNote),
        }),
      ),

      // 3. 后台检查频率
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.intervalLabel')),
          renderSavedBadge('interval'),
        ),
        h(
          'div',
          { className: 'dfy-custom-pills', role: 'radiogroup' },
          ...INTERVAL_PRESETS.map((preset) => {
            const active = !customIntervalMode && intervalMinutes === preset.minutes
            return h(
              'button',
              {
                key: String(preset.minutes),
                type: 'button',
                role: 'radio',
                'aria-checked': active,
                'data-testid': `dfy-custom-interval-${preset.minutes}`,
                className: active
                  ? 'dfy-custom-pill dfy-custom-pill--active'
                  : 'dfy-custom-pill',
                disabled: isPassiveLease,
                onClick: () => {
                  clearDebounceTimer('interval')
                  activeEditFieldsRef.current.delete('interval')
                  setCustomIntervalMode(false)
                  latestDraftsRef.current.interval = String(preset.minutes)
                  setCustomIntervalText(String(preset.minutes))
                  void applyPrefPatch(
                    'interval',
                    { checkIntervalMinutes: preset.minutes },
                    () => setIntervalMinutes(preset.minutes),
                    () => {
                      const latest = store.getSnapshot().companionState?.checkIntervalMinutes ?? 60
                      latestDraftsRef.current.interval = String(latest)
                      setIntervalMinutes(latest)
                      setCustomIntervalText(String(latest))
                      setCustomIntervalMode(!INTERVAL_PRESETS.some((p) => p.minutes === latest))
                    },
                  )
                },
              },
              t(preset.labelKey),
            )
          }),
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              'aria-checked': customIntervalMode,
              'data-testid': 'dfy-custom-interval-custom',
              className: customIntervalMode
                ? 'dfy-custom-pill dfy-custom-pill--active'
                : 'dfy-custom-pill',
              disabled: isPassiveLease,
              onClick: () => setCustomIntervalMode(true),
            },
            t('companion.custom.intervalCustom'),
          ),
        ),
        customIntervalMode
          ? h(
              'div',
              { className: 'dfy-custom-inline-field' },
              h('input', {
                type: 'number',
                min: 5,
                max: 1440,
                className: 'dfy-input dfy-custom-num-input',
                'data-testid': 'dfy-custom-interval-input',
                value: customIntervalText,
                disabled: isPassiveLease,
                onChange: (evt: { target: { value: string } }) => {
                  const nextVal = evt.target.value
                  activeEditFieldsRef.current.add('interval')
                  latestDraftsRef.current.interval = nextVal
                  setCustomIntervalText(nextVal)
                  scheduleDebounced('interval', () => commitCustomInterval(nextVal))
                },
                onBlur: () => commitCustomInterval(latestDraftsRef.current.interval),
              }),
              h('span', { className: 'dfy-muted' }, t('companion.custom.intervalMinutesUnit')),
            )
          : null,
      ),

      // 4. 主动联系程度
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.contactLevelLabel')),
          renderSavedBadge('contactLevel'),
        ),
        h(
          'div',
          { className: 'dfy-custom-pills', role: 'radiogroup' },
          ...CONTACT_LEVELS.map((level) => {
            const active = contactLevel === level.id
            return h(
              'button',
              {
                key: level.id,
                type: 'button',
                role: 'radio',
                'aria-checked': active,
                'data-testid': `dfy-custom-contact-${level.id}`,
                className: active
                  ? 'dfy-custom-pill dfy-custom-pill--active'
                  : 'dfy-custom-pill',
                disabled: isPassiveLease,
                onClick: () => {
                  if (active) return
                  void applyPrefPatch(
                    'contactLevel',
                    { proactiveContactLevel: level.id },
                    () => setContactLevel(level.id),
                    () =>
                      setContactLevel(
                        store.getSnapshot().companionState?.proactiveContactLevel ?? 'balanced',
                      ),
                  )
                },
              },
              t(level.labelKey),
            )
          }),
        ),
      ),

      // 5. 每日主动消息上限
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.dailyCapLabel')),
          renderSavedBadge('dailyCap'),
        ),
        h(
          'div',
          { className: 'dfy-custom-stepper' },
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'data-testid': 'dfy-custom-cap-dec',
              'aria-label': t('companion.custom.capDecrease'),
              disabled: isPassiveLease || dailyCap <= 1,
              onClick: () => commitDailyCap(dailyCap - 1),
            },
            '−',
          ),
          h('input', {
            type: 'number',
            min: 1,
            max: 30,
            className: 'dfy-input dfy-custom-num-input',
            'data-testid': 'dfy-custom-cap-input',
            value: dailyCapText,
            disabled: isPassiveLease,
            onChange: (evt: { target: { value: string } }) => {
              const nextVal = evt.target.value
              activeEditFieldsRef.current.add('dailyCap')
              latestDraftsRef.current.dailyCap = nextVal
              setDailyCapText(nextVal)
              scheduleDebounced('dailyCap', () => commitDailyCap(Number(nextVal)))
            },
            onBlur: () => commitDailyCap(Number(latestDraftsRef.current.dailyCap)),
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
              'data-testid': 'dfy-custom-cap-inc',
              'aria-label': t('companion.custom.capIncrease'),
              disabled: isPassiveLease || dailyCap >= 30,
              onClick: () => commitDailyCap(dailyCap + 1),
            },
            '+',
          ),
        ),
      ),

      // 6. 免打扰时段
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.quietHoursLabel')),
          renderSavedBadge('quietEnabled') ?? renderSavedBadge('quietHours'),
        ),
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'dfy-custom-quiet-toggle',
            checked: quietEnabled,
            disabled: isPassiveLease,
            onChange: (evt: { target: { checked: boolean } }) => {
              const next = Boolean(evt.target.checked)
              if (!next) {
                clearDebounceTimer('quietHours')
                activeEditFieldsRef.current.delete('quietHours')
                const confirmed = store.getSnapshot().companionState?.quietHours ?? {
                  start: '23:00',
                  end: '08:00',
                }
                latestDraftsRef.current.quietStart = confirmed.start
                latestDraftsRef.current.quietEnd = confirmed.end
                setQuietStart(confirmed.start)
                setQuietEnd(confirmed.end)
              }
              void applyPrefPatch(
                'quietEnabled',
                { quietHoursEnabled: next },
                () => setQuietEnabled(next),
                () =>
                  setQuietEnabled(
                    Boolean(store.getSnapshot().companionState?.quietHoursEnabled),
                  ),
              )
            },
          }),
          h('span', null, t('companion.custom.quietHoursToggle')),
        ),
        quietEnabled
          ? h(
              'div',
              { className: 'dfy-custom-time-range' },
              h(
                'label',
                { className: 'dfy-custom-time-field' },
                h('span', { className: 'dfy-muted' }, t('companion.custom.quietHoursStart')),
                h('input', {
                  type: 'time',
                  className: 'dfy-input',
                  'data-testid': 'dfy-custom-quiet-start',
                  value: quietStart,
                  disabled: isPassiveLease,
                  onChange: (evt: { target: { value: string } }) => {
                    const nextStart = evt.target.value
                    activeEditFieldsRef.current.add('quietHours')
                    latestDraftsRef.current.quietStart = nextStart
                    setQuietStart(nextStart)
                    if (HH_MM_RE.test(nextStart.trim()) && HH_MM_RE.test(latestDraftsRef.current.quietEnd.trim())) {
                      scheduleDebounced('quietHours', () =>
                        commitQuietHours(nextStart, latestDraftsRef.current.quietEnd),
                      )
                    } else {
                      clearDebounceTimer('quietHours')
                    }
                  },
                  onBlur: () =>
                    commitQuietHours(
                      latestDraftsRef.current.quietStart,
                      latestDraftsRef.current.quietEnd,
                    ),
                }),
              ),
              h(
                'label',
                { className: 'dfy-custom-time-field' },
                h('span', { className: 'dfy-muted' }, t('companion.custom.quietHoursEnd')),
                h('input', {
                  type: 'time',
                  className: 'dfy-input',
                  'data-testid': 'dfy-custom-quiet-end',
                  value: quietEnd,
                  disabled: isPassiveLease,
                  onChange: (evt: { target: { value: string } }) => {
                    const nextEnd = evt.target.value
                    activeEditFieldsRef.current.add('quietHours')
                    latestDraftsRef.current.quietEnd = nextEnd
                    setQuietEnd(nextEnd)
                    if (HH_MM_RE.test(latestDraftsRef.current.quietStart.trim()) && HH_MM_RE.test(nextEnd.trim())) {
                      scheduleDebounced('quietHours', () =>
                        commitQuietHours(latestDraftsRef.current.quietStart, nextEnd),
                      )
                    } else {
                      clearDebounceTimer('quietHours')
                    }
                  },
                  onBlur: () =>
                    commitQuietHours(
                      latestDraftsRef.current.quietStart,
                      latestDraftsRef.current.quietEnd,
                    ),
                }),
              ),
            )
          : null,
        h('p', { className: 'dfy-muted dfy-custom-hint' }, t('companion.custom.quietHoursHint')),
      ),

      // 7. 数据来源授权
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.sourcesLabel')),
          renderSavedBadge('sources'),
        ),
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'dfy-custom-bg-toggle',
            checked: bgEnabled,
            disabled: isPassiveLease,
            onChange: (evt: { target: { checked: boolean } }) => {
              const next = Boolean(evt.target.checked)
              void applyPrefPatch(
                'bgEnabled',
                { globalBgProactiveEnabled: next },
                () => setBgEnabled(next),
                () =>
                  setBgEnabled(
                    Boolean(store.getSnapshot().companionState?.globalBgProactiveEnabled),
                  ),
              )
            },
          }),
          h('span', null, t('companion.custom.bgWatchToggle')),
        ),
        h(
          'div',
          { className: 'dfy-custom-consent-list' },
          ...CONSENT_SOURCES.map((src) =>
            h(
              'label',
              { key: src.id, className: 'dfy-checkbox-row' },
              h('input', {
                type: 'checkbox',
                'data-source-id': src.id,
                checked: Boolean(sources[src.id]),
                disabled: isPassiveLease,
                onChange: (evt: { target: { checked: boolean } }) => {
                  const nextChecked = Boolean(evt.target.checked)
                  void applyPrefPatch(
                    `source:${src.id}`,
                    { sourceConsent: { [src.id]: nextChecked } },
                    () => setSources((prev) => ({ ...prev, [src.id]: nextChecked })),
                    () => {
                      const confirmed = Boolean(
                        store.getSnapshot().companionState?.sourceConsent?.[src.id],
                      )
                      setSources((prev) => ({ ...prev, [src.id]: confirmed }))
                    },
                  )
                },
              }),
              h('span', null, t(src.labelKey)),
            ),
          ),
        ),
        catchup && !catchup.completed
          ? h(
              'div',
              { className: 'dfy-banner', role: 'status' },
              t('companion.custom.catchupIncomplete', {
                pending: catchup.pendingCount,
                failed: catchup.failedCount,
              }),
            )
          : null,
      ),

      // 8. 外部知识库
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.kbLabel')),
          renderSavedBadge('kb'),
        ),
        kbError ? h('div', { className: 'dfy-banner dfy-banner-error', role: 'alert' }, kbError) : null,
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'dfy-kb-enable-toggle',
            checked: kbEnabled,
            disabled: isPassiveLease || kbBusy,
            onChange: (evt: { target: { checked: boolean } }) => {
              const nextEnabled = Boolean(evt.target.checked)
              kbDirtyRef.current = true
              setKbEnabled(nextEnabled)
              void saveKbConfig({
                enabled: nextEnabled,
                vaultDir: kbVaultDir,
                mode: kbMode,
                writeAuthorized: kbWriteAuth,
              })
            },
          }),
          h('span', null, t('companion.custom.kbEnableToggle')),
        ),
        kbEnabled
          ? h(
              'div',
              { className: 'dfy-custom-kb-fields' },
              h('label', { className: 'dfy-muted' }, t('companion.custom.kbVaultDirLabel')),
              h('input', {
                type: 'text',
                className: 'dfy-input',
                'data-testid': 'dfy-kb-vault-dir',
                value: kbVaultDir,
                placeholder: t('companion.custom.kbVaultDirPlaceholder'),
                disabled: isPassiveLease || kbBusy,
                onChange: (evt: { target: { value: string } }) => {
                  kbDirtyRef.current = true
                  latestDraftsRef.current.kbVaultDir = evt.target.value
                  setKbVaultDir(evt.target.value)
                },
                onBlur: () => {
                  void saveKbConfig({
                    enabled: kbEnabled,
                    vaultDir: latestDraftsRef.current.kbVaultDir,
                    mode: kbMode,
                    writeAuthorized: kbWriteAuth,
                  })
                },
              }),
              h('p', { className: 'dfy-muted dfy-custom-hint' }, t('companion.custom.kbVaultDirHint')),
              h('label', { className: 'dfy-muted' }, t('companion.custom.kbModeLabel')),
              h(
                'select',
                {
                  className: 'dfy-select',
                  'data-testid': 'dfy-kb-mode',
                  value: kbMode,
                  disabled: isPassiveLease || kbBusy,
                  onChange: (evt: { target: { value: string } }) => {
                    const nextMode =
                      evt.target.value === 'candidates_write' ? 'candidates_write' : 'readonly'
                    kbDirtyRef.current = true
                    setKbMode(nextMode)
                    void saveKbConfig({
                      enabled: kbEnabled,
                      vaultDir: kbVaultDir,
                      mode: nextMode,
                      writeAuthorized: nextMode === 'candidates_write' ? kbWriteAuth : false,
                    })
                  },
                },
                h('option', { value: 'readonly' }, t('companion.custom.kbModeReadonly')),
                h('option', { value: 'candidates_write' }, t('companion.custom.kbModeCandidates')),
              ),
              kbMode === 'candidates_write'
                ? h(
                    'label',
                    { className: 'dfy-checkbox-row' },
                    h('input', {
                      type: 'checkbox',
                      'data-testid': 'dfy-kb-write-auth',
                      checked: kbWriteAuth,
                      disabled: isPassiveLease || kbBusy,
                      onChange: (evt: { target: { checked: boolean } }) => {
                        const nextAuth = Boolean(evt.target.checked)
                        kbDirtyRef.current = true
                        setKbWriteAuth(nextAuth)
                        void saveKbConfig({
                          enabled: kbEnabled,
                          vaultDir: kbVaultDir,
                          mode: kbMode,
                          writeAuthorized: nextAuth,
                        })
                      },
                    }),
                    h('span', null, t('companion.custom.kbWriteAuthToggle')),
                  )
                : null,
            )
          : null,
        kbRecords.length > 0
          ? h(
              'div',
              { className: 'dfy-custom-kb-history' },
              h('div', { className: 'dfy-muted' }, t('companion.custom.kbSyncHistoryTitle')),
              ...kbRecords.map((rec) =>
                h(
                  'div',
                  { key: rec.id, className: 'dfy-custom-kb-record' },
                  h('span', { className: 'dfy-custom-kb-path' }, rec.candidateRelPath),
                  h(
                    'span',
                    { className: 'dfy-tag' },
                    rec.status === 'revoked'
                      ? t('companion.custom.kbSyncRevoked')
                      : t('companion.custom.kbSyncWritten'),
                  ),
                  rec.status === 'written'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dfy-btn dfy-btn-ghost dfy-btn-sm',
                          disabled: isPassiveLease || kbBusy,
                          onClick: () => void handleRevokeKbRecord(rec.id),
                        },
                        t('companion.custom.kbActionRevoke'),
                      )
                    : null,
                ),
              ),
            )
          : null,
      ),

      // 9. 智能记忆提炼（默认关闭）
      h(
        'section',
        { className: 'dfy-custom-row' },
        h(
          'div',
          { className: 'dfy-custom-row-head' },
          h('span', { className: 'dfy-custom-label' }, t('companion.custom.distillLabel')),
          renderSavedBadge('distillEnabled') ?? renderSavedBadge('distillCap'),
        ),
        h(
          'label',
          { className: 'dfy-checkbox-row' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'dfy-custom-distill-toggle',
            checked: distillEnabled,
            disabled: isPassiveLease,
            onChange: (evt: { target: { checked: boolean } }) => {
              const next = Boolean(evt.target.checked)
              void applyPrefPatch(
                'distillEnabled',
                { memoryDistill: { enabled: next } },
                () => setDistillEnabled(next),
                () =>
                  setDistillEnabled(
                    Boolean(store.getSnapshot().companionState?.memoryDistill?.enabled),
                  ),
              )
            },
          }),
          h('span', null, t('companion.custom.distillEnableToggle')),
        ),
        h('p', { className: 'dfy-muted dfy-custom-hint' }, t('companion.custom.distillHint')),
        distillEnabled
          ? h(
              'div',
              { className: 'dfy-custom-inline-field' },
              h('label', { className: 'dfy-muted' }, t('companion.custom.distillDailyCapLabel')),
              h('input', {
                type: 'number',
                min: 10000,
                max: 500000,
                step: 10000,
                className: 'dfy-input dfy-custom-num-input',
                'data-testid': 'dfy-custom-distill-cap',
                value: distillCapText,
                disabled: isPassiveLease,
                onChange: (evt: { target: { value: string } }) => {
                  const nextVal = evt.target.value
                  activeEditFieldsRef.current.add('distillCap')
                  latestDraftsRef.current.distillCap = nextVal
                  setDistillCapText(nextVal)
                  scheduleDebounced('distillCap', () => commitDistillCap(nextVal))
                },
                onBlur: () => commitDistillCap(latestDraftsRef.current.distillCap),
              }),
            )
          : null,
      ),

      // 10. Collapsed 高级设置
      h(
        'details',
        { className: 'dfy-custom-advanced', 'data-testid': 'dfy-custom-advanced' },
        h(
          'summary',
          { className: 'dfy-custom-advanced-summary' },
          t('companion.custom.advancedSummary'),
        ),
        h(
          'div',
          { className: 'dfy-custom-advanced-body' },
          h(
            'label',
            { className: 'dfy-checkbox-row' },
            h('input', {
              type: 'checkbox',
              'data-testid': 'dfy-custom-tech-toggle',
              checked: showTechDetails,
              disabled: isPassiveLease,
              onChange: (evt: { target: { checked: boolean } }) => {
                const next = Boolean(evt.target.checked)
                void applyPrefPatch(
                  'showTechDetails',
                  { uiPrefs: { showTechDetails: next } },
                  () => setShowTechDetails(next),
                  () =>
                    setShowTechDetails(
                      Boolean(store.getSnapshot().companionState?.uiPrefs?.showTechDetails),
                    ),
                )
              },
            }),
            h('span', null, t('companion.custom.showTechDetailsToggle')),
          ),
          h(
            'div',
            { className: 'dfy-custom-budget-box' },
            h('div', { className: 'dfy-custom-budget-title' }, t('companion.custom.budgetHeading')),
            h(
              'div',
              { className: 'dfy-custom-budget-row' },
              h('span', null, t('companion.custom.budgetProactive')),
              h(
                'span',
                null,
                `${budget.proactiveUsed} / ${budget.proactiveCap} ${t('companion.custom.budgetTokensUnit')}`,
              ),
            ),
            h(
              'div',
              { className: 'dfy-custom-budget-row' },
              h('span', null, t('companion.custom.budgetDistill')),
              h(
                'span',
                null,
                `${budget.distillUsed} / ${budget.distillCap} ${t('companion.custom.budgetTokensUnit')}`,
              ),
            ),
          ),
          legacyWs?.workspaceId
            ? h(
                'div',
                { className: 'dfy-custom-legacy-group' },
                h(
                  'div',
                  { className: 'dfy-custom-budget-title' },
                  t('companion.custom.legacyWorkspaceLabel'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    'data-testid': 'dfy-legacy-ws-toggle',
                    disabled: isPassiveLease || legacyBusy,
                    onClick: () => void handleToggleLegacyWorkspaceHidden(),
                  },
                  legacyWs.hidden
                    ? t('companion.custom.legacyWorkspaceShow')
                    : t('companion.custom.legacyWorkspaceHide'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dfy-btn dfy-btn-sm',
                    'data-testid': 'dfy-legacy-ws-archive',
                    disabled: isPassiveLease || legacyBusy || legacyWs.archived,
                    onClick: () => void handleArchiveLegacyWorkspace(),
                  },
                  legacyWs.archived
                    ? t('companion.custom.legacyWorkspaceArchived')
                    : t('companion.custom.legacyWorkspaceArchive'),
                ),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'dfy-btn dfy-btn-sm',
              'data-testid': 'dfy-switch-legacy-mode',
              disabled: isPassiveLease || legacyBusy,
              onClick: () => void handleSwitchToLegacyMode(),
            },
            t('companion.custom.switchLegacyView'),
          ),
          h('p', { className: 'dfy-muted dfy-custom-hint' }, t('companion.custom.modeHint')),
        ),
      ),
    )
  }
}
