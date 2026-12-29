import { describe, expect, it } from 'vitest'
import { DEFAULTS, SLOTS } from '../src/shared/constants.js'
import { createId, sha256Hex } from '../src/shared/ids.js'
import { isPathWithinAnyRoot, isPathWithinRoot, isSensitivePath, normalizeFsPath } from '../src/shared/paths.js'
import {
  computeBillableEquivalentTokens,
  createDefaultSettings,
  settingsStateSchema,
  stewardSegmentSchema,
  taskCardSchema,
  taskRunSchema,
  watcherInstanceSchema,
} from '../src/shared/schemas.js'

describe('shared schemas and helpers', () => {
  it('computes billable-equivalent tokens with 0.1x cached weight', () => {
    expect(computeBillableEquivalentTokens({ inputTokens: 1000, cachedTokens: 600, outputTokens: 200 })).toBe(660)
    expect(computeBillableEquivalentTokens({ inputTokens: 100, cachedTokens: 200, outputTokens: 50 })).toBe(70)
    expect(DEFAULTS.approvalTimeoutMs).toBe(1_800_000)
    expect(DEFAULTS.taskConcurrencyBg).toBe(3)
    expect(DEFAULTS.taskConcurrencyUserReserve).toBe(1)
  })

  it('rejects removed fields like TaskRun.mode and WatcherInstance.scoped-write via strict schemas', () => {
    const baseRun = {
      id: 'run_1', taskCardId: 'tc_1', engine: 'dsh', prompt: 'hi', cwd: '/repo',
      permissionTier: 'readonly', origin: 'user', status: 'queued',
    }
    expect(taskRunSchema.safeParse(baseRun).success).toBe(true)
    expect(taskRunSchema.safeParse({ ...baseRun, mode: 'observe' }).success).toBe(false)
    expect(taskCardSchema.safeParse({
      id: 'tc_1', title: 't', description: '', status: 'todo', priority: 'normal',
      engine: 'dsh', origin: 'manual', isCandidate: false, followUpCount: 0,
      createdAt: '2026-12-15T00:00:00Z', updatedAt: '2026-12-15T00:00:00Z', tags: [],
    }).success).toBe(true)
    expect(watcherInstanceSchema.safeParse({
      id: 'w1', name: 'Daily', templateId: 'daily-recap', templateVersion: 1, description: '',
      mode: 'observe', schedule: { kind: 'cron', expression: '0 22 * * *', timezone: 'Asia/Shanghai' },
      sources: 'all-enabled', sinkBindings: [], budget: { maxWallMsPerRun: 180_000, maxDailyTokens: 500_000 },
      outputPolicy: { notifyOn: 'actionable', createCandidateCards: true }, consecutiveFailures: 0,
      permissionTier: 'scoped-write',
    }).success).toBe(false)
  })

  it('generates sortable ids and deterministic sha256', () => {
    const a = createId('seg', 1_700_000_000_000)
    const b = createId('seg', 1_700_000_001_000)
    expect(a.startsWith('seg_')).toBe(true)
    expect(a < b).toBe(true)
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('handles Windows casing, extended prefix, prefix collisions, and traversal [Review Focus #1]', () => {
    expect(normalizeFsPath('\\\\?\\D:\\Projects/foo\\', 'win32')).toBe('d:\\projects\\foo')
    expect(isPathWithinAnyRoot('D:\\Projects\\foo\\src\\a.ts', ['d:\\projects\\foo'], 'win32')).toBe(true)
    expect(isPathWithinAnyRoot('d:\\projects\\foo-evil\\a.ts', ['d:\\projects\\foo'], 'win32')).toBe(false)
    expect(isPathWithinAnyRoot('d:\\projects\\foo\\..\\..\\Users\\x\\.ssh', ['d:\\projects\\foo'], 'win32')).toBe(false)
    expect(isPathWithinAnyRoot('d:/projects/foo/', ['D:\\projects\\foo'], 'win32')).toBe(true)
    expect(isPathWithinAnyRoot('/home/u/repo-2', ['/home/u/repo'], 'linux')).toBe(false)
    expect(isPathWithinAnyRoot('/home/U/repo', ['/home/u/repo'], 'linux')).toBe(false)
    expect(isPathWithinRoot('/home/u/repo/src/index.ts', '/home/u/repo', 'linux')).toBe(true)
  })

  it('flags credential directories and DSH credentials/config/internal state as sensitive while allowing dshHome/dafeiyu/workspace [Review Focus #1]', () => {
    const ctx = { homeDir: 'C:\\Users\\Alice', dshHome: 'C:\\Users\\Alice\\.dsh', platform: 'win32' as const }
    expect(isSensitivePath('c:/users/alice/.ssh/id_ed25519', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.aws\\credentials', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\.credentials.yaml', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\profiles\\desktop\\cordis.patch.yml', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\sessions\\s1\\session.jsonl', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\..\\profiles\\x.yml', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu-evil\\secret', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\owner.lease', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\memory\\USER.md', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\workspace-evil\\x', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\workspace\\..\\owner.lease', ctx)).toBe(true)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\workspace', ctx)).toBe(false)
    expect(isSensitivePath('C:\\Users\\Alice\\.dsh\\dafeiyu\\workspace\\app\\index.ts', ctx)).toBe(false)
    expect(isSensitivePath('C:\\Users\\Alice\\projects\\app\\index.ts', ctx)).toBe(false)
  })

  it('exposes verified slot names and valid default settings', () => {
    expect(SLOTS.sidebarPanellist).toBe('sidebar.panellist')
    expect(SLOTS.sidebarPanellistTrailing).toBe('sidebar.panellist.trailing')
    expect(SLOTS.main).toBe('main')
    expect(SLOTS.conversationChatTurnTail).toBe('conversation.chat.turnTail')
    expect(SLOTS.settingsSection).toBe('settings.section')

    const defaults = createDefaultSettings()
    expect(settingsStateSchema.safeParse(defaults).success).toBe(true)
    expect(stewardSegmentSchema.safeParse({
      id: 'seg_1',
      seq: 1,
      sessionId: 'sess_1',
      status: 'active',
      createdAt: '2026-12-15T00:00:00Z',
      compactionCount: 0,
    }).success).toBe(true)
  })
})
