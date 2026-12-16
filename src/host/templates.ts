import { M2_DEFAULTS } from '../shared/constants.js'
import type { TemplateDefinition } from '../shared/schemas.js'

export const SEEDED_WATCHER_IDS = {
  dailyRecap: 'daily-recap',
  dotCompanion: 'dot-companion',
} as const

const JSON_CONTRACT_INSTRUCTIONS = [
  'Return strictly valid JSON matching this schema (no extra commentary outside JSON):',
  '{',
  '  "status": "noop" | "digest" | "actionable",',
  '  "headline": "optional concise one-line headline",',
  '  "markdown": "optional markdown body",',
  '  "candidateCards": [',
  '    {',
  '      "title": "short task title",',
  '      "description": "concrete next step",',
  '      "priority": "low" | "normal" | "high",',
  '      "sourceRef": "stable unique source reference",',
  '      "suggestedEngine": "dsh" | "codex" | "agy",',
  '      "tags": ["optional-tag"]',
  '    }',
  '  ]',
  '}',
].join('\n')

export const BUILTIN_TEMPLATES: TemplateDefinition[] = [
  {
    id: 'daily-recap',
    version: 1,
    name: 'Daily Recap',
    description: 'Summarizes collected activity for the day into a structured daily recap markdown.',
    defaultPrompt: [
      'You are generating a concise, factual Daily Recap from the user\'s collected activity items.',
      'Group related work by theme or project, highlight completed progress, open threads, and notable blockers.',
      'If there is meaningful activity, set status to "digest" (or "actionable" if urgent follow-up is clear) and include clean markdown in "markdown".',
      'If there are no meaningful events to summarize, set status to "noop".',
      JSON_CONTRACT_INSTRUCTIONS,
    ].join('\n\n'),
    defaultSchedule: {
      kind: 'cron',
      expression: '0 22 * * *',
      timezone: 'UTC',
    },
    defaultSources: 'all-enabled',
    defaultOutputPolicy: {
      notifyOn: 'never',
      createCandidateCards: false,
      writeDailyRecap: true,
    },
    defaultTriggers: ['schedule'],
  },
  {
    id: 'dot-companion',
    version: 1,
    name: 'Dot Companion',
    description: 'Warm, brief proactive companion that spots 1-3 concrete items worth checking in on.',
    defaultPrompt: [
      'You are Dot, a warm, brief, thoughtful companion reviewing recent unconsumed activity.',
      'Only speak up when something genuinely helps the user move forward. If nothing warrants interrupting, return status "noop".',
      'When you do speak up, keep it warm and concise: highlight 1-3 concrete items and ask whether the user would like to push any of them forward.',
      'When proposing candidateCards, include a stable "sourceRef" on each card so duplicates are suppressed.',
      JSON_CONTRACT_INSTRUCTIONS,
    ].join('\n\n'),
    defaultSchedule: {
      kind: 'interval',
      expression: `${M2_DEFAULTS.proactiveIntervalMinutes}m`,
      timezone: 'UTC',
      jitterPercent: 10,
    },
    defaultSources: 'all-enabled',
    defaultOutputPolicy: {
      notifyOn: 'actionable',
      createCandidateCards: true,
      writeDailyRecap: false,
    },
    defaultTriggers: ['schedule', 'agent_idle', 'file_burst'],
    defaultCooldownMinutes: M2_DEFAULTS.cooldownMinutes,
  },
  {
    id: 'repo-watcher',
    version: 1,
    name: 'Repo Watcher',
    description: 'Monitors repository and workspace activity for actionable changes, errors, or follow-ups.',
    defaultPrompt: [
      'You are monitoring repository and workspace activity items for actionable engineering follow-ups.',
      'Identify failing checks, unresolved review notes, stale work, or risky changes worth surfacing.',
      'If nothing actionable appears, set status to "noop" or "digest". For actionable findings, emit status "actionable" with concrete candidateCards.',
      JSON_CONTRACT_INSTRUCTIONS,
    ].join('\n\n'),
    defaultSchedule: {
      kind: 'interval',
      expression: '60m',
      timezone: 'UTC',
      jitterPercent: 10,
    },
    defaultSources: 'all-enabled',
    defaultOutputPolicy: {
      notifyOn: 'actionable',
      createCandidateCards: true,
      writeDailyRecap: false,
    },
    defaultTriggers: ['schedule', 'file_burst'],
    defaultCooldownMinutes: M2_DEFAULTS.cooldownMinutes,
  },
  {
    id: 'blank-watcher',
    version: 1,
    name: 'Blank Watcher',
    description: 'Minimal custom watcher starting template.',
    defaultPrompt: [
      'Review the provided activity items and summarize notable findings.',
      'Return status "noop" if nothing requires attention, "digest" for informational notes, or "actionable" when action is needed.',
      JSON_CONTRACT_INSTRUCTIONS,
    ].join('\n\n'),
    defaultSchedule: {
      kind: 'interval',
      expression: '60m',
      timezone: 'UTC',
      jitterPercent: 10,
    },
    defaultSources: 'all-enabled',
    defaultOutputPolicy: {
      notifyOn: 'actionable',
      createCandidateCards: false,
      writeDailyRecap: false,
    },
    defaultTriggers: ['schedule'],
  },
]

/** Lookup a built-in watcher template by ID. */
export function getBuiltinTemplate(id: string): TemplateDefinition | undefined {
  return BUILTIN_TEMPLATES.find((tpl) => tpl.id === id)
}
