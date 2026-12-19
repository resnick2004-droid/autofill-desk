/**
 * Sanitized, Zero-PII Local Engagement Log (`quality/engagement-log.ts`).
 *
 * Strict allowlist-only reducer (`projectEngagementRecord`) that rejects ALL free-text strings,
 * coursework prose, student identities, raw voice samples, raw revision prompts, and school URLs.
 * Writes to `<userData>/engagement-log.jsonl` ONLY when the user explicitly opts in via
 * Settings → Advanced (`engagementLogEnabled`, default `false`). Zero network sync.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'fs'
import { dirname } from 'path'
import type { RefineCritiqueTag, WritingStyleVector } from '@copilot/shared'

export const ENGAGEMENT_SCHEMA_VERSION = 1 as const
export const ENGAGEMENT_CONSENT_VERSION = '2026-12-v1' as const

export type EngagementTaskType =
  | 'fillable'
  | 'discussion'
  | 'paper'
  | 'presentation'
  | 'mixed'
  | 'video-script'
  | 'study-guide'
  | 'project'
  | 'voice-test'
  | 'other'

export type EngagementAutonomyMode =
  | 'prepare-only'
  | 'fill-and-review'
  | 'step-by-step'
  | 'fill-and-submit'
  | 'refine'
  | 'other'

export type EngagementVoiceSource = 'none' | 'manual' | 'portal' | 'mixed'

export type EngagementLmsFamily = 'd2l' | 'canvas' | 'moodle' | 'cengage' | 'other'

export type EngagementObstacleType =
  | 'none'
  | 'autosave-static'
  | 'autosave-runtime'
  | 'autosave-remembered'
  | 'login-wall'
  | 'modal-dialog'
  | 'rate-limit'
  | 'missing-question'
  | 'other'

export type EngagementResolutionStrategy =
  | 'none'
  | 'fill-page'
  | 'prepare-file'
  | 'build-deliverable'
  | 'refine-in-place'
  | 'ask-student'
  | 'wait-and-resume'
  | 'stopped'

export interface DomComplexityVector {
  fieldCount: number
  figureCount: number
  stepSubmitGroups: number
}

export interface EngagementRecordInput {
  installId: string
  timestampMs?: number
  taskType?: string
  autonomyMode?: string
  voiceSource?: EngagementVoiceSource
  styleVector?: WritingStyleVector
  voiceTestOutcome?: 'accepted' | 'regenerated' | 'adjusted'
  critiqueTags?: RefineCritiqueTag[]
  freeTextUsed?: boolean
  revisionRound?: number
  lengthDeltaRatio?: number
  coverageBefore?: number
  coverageAfter?: number
  acceptedWithoutFurtherEdit?: boolean
  lmsFamily?: string
  domComplexityVector?: DomComplexityVector
  obstacleType?: EngagementObstacleType
  resolutionStrategy?: EngagementResolutionStrategy
  resolutionSuccess?: boolean
  timeToSettleMs?: number
  llmCalls?: number
  promptTokens?: number
  cachedReadTokens?: number
  completionTokens?: number
  estimatedCostUsd?: number
}

export interface SanitizedEngagementRecord {
  schemaVersion: typeof ENGAGEMENT_SCHEMA_VERSION
  consentVersion: typeof ENGAGEMENT_CONSENT_VERSION
  installId: string
  hourBucketUtc: string
  taskType: EngagementTaskType
  autonomyMode: EngagementAutonomyMode
  voiceSource: EngagementVoiceSource
  styleVector?: WritingStyleVector
  voiceTestOutcome?: 'accepted' | 'regenerated' | 'adjusted'
  critiqueTags: RefineCritiqueTag[]
  freeTextUsed: boolean
  revisionRound: number
  lengthDeltaRatio?: number
  coverageBefore?: number
  coverageAfter?: number
  acceptedWithoutFurtherEdit: boolean
  lmsFamily: EngagementLmsFamily
  domComplexityVector?: DomComplexityVector
  obstacleType: EngagementObstacleType
  resolutionStrategy: EngagementResolutionStrategy
  resolutionSuccess: boolean
  timeToSettleMs: number
  llmCalls?: number
  promptTokens?: number
  cachedReadTokens?: number
  completionTokens?: number
  estimatedCostUsd?: number
}

const VALID_TASK_TYPES = new Set<EngagementTaskType>([
  'fillable', 'discussion', 'paper', 'presentation', 'mixed', 'video-script', 'study-guide', 'project', 'voice-test', 'other'
])
const VALID_MODES = new Set<EngagementAutonomyMode>([
  'prepare-only', 'fill-and-review', 'step-by-step', 'fill-and-submit', 'refine', 'other'
])
const VALID_CRITIQUE_TAGS = new Set<RefineCritiqueTag>([
  'too-long', 'too-formal', 'needs-course-material', 'missed-requirement', 'fix-formatting', 'add-detail'
])
const VALID_LMS = new Set<EngagementLmsFamily>(['d2l', 'canvas', 'moodle', 'cengage', 'other'])
const VALID_OBSTACLES = new Set<EngagementObstacleType>([
  'none', 'autosave-static', 'autosave-runtime', 'autosave-remembered', 'login-wall', 'modal-dialog', 'rate-limit', 'missing-question', 'other'
])
const VALID_STRATEGIES = new Set<EngagementResolutionStrategy>([
  'none', 'fill-page', 'prepare-file', 'build-deliverable', 'refine-in-place', 'ask-student', 'wait-and-resume', 'stopped'
])

/** Classifies a URL into a coarse LMS family enum WITHOUT ever keeping the URL or hostname. */
export function classifyLmsFamilyFromUrl(url?: string): EngagementLmsFamily {
  const s = String(url || '').toLowerCase()
  if (!s) return 'other'
  if (/brightspace|d2l|lamaku|\/d2l\//.test(s)) return 'd2l'
  if (/instructure|\/courses\/\d+\/(?:assignments|quizzes|discussion_topics)/.test(s)) return 'canvas'
  if (/moodle|\/mod\/(?:assign|quiz|forum)\//.test(s)) return 'moodle'
  if (/cengage|webassign|mindtap/.test(s)) return 'cengage'
  return 'other'
}

function toHourBucketUtc(ms: number): string {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const iso = d.toISOString()
  return `${iso.slice(0, 13)}:00Z`
}

function clampFinite(n: unknown, min: number, max: number, digits = 3): number | undefined {
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined
  const clamped = Math.max(min, Math.min(max, n))
  return Number(clamped.toFixed(digits))
}

function sanitizeInstallId(raw: string): string {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
  return clean || 'ephemeral'
}

/**
 * Pure allowlist-only reducer: strips every unknown key, free-text string, and URL, guaranteeing
 * the output record contains strictly fixed enums, booleans, and bounded numeric metrics.
 */
export function projectEngagementRecord(input: EngagementRecordInput): SanitizedEngagementRecord {
  const taskType = VALID_TASK_TYPES.has(input.taskType as EngagementTaskType)
    ? (input.taskType as EngagementTaskType)
    : 'other'
  const autonomyMode = VALID_MODES.has(input.autonomyMode as EngagementAutonomyMode)
    ? (input.autonomyMode as EngagementAutonomyMode)
    : 'other'
  const voiceSource: EngagementVoiceSource =
    input.voiceSource === 'manual' ||
    input.voiceSource === 'portal' ||
    input.voiceSource === 'mixed'
      ? input.voiceSource
      : 'none'
  const lmsFamily = VALID_LMS.has(input.lmsFamily as EngagementLmsFamily)
    ? (input.lmsFamily as EngagementLmsFamily)
    : 'other'
  const obstacleType = VALID_OBSTACLES.has(input.obstacleType as EngagementObstacleType)
    ? (input.obstacleType as EngagementObstacleType)
    : 'none'
  const resolutionStrategy = VALID_STRATEGIES.has(input.resolutionStrategy as EngagementResolutionStrategy)
    ? (input.resolutionStrategy as EngagementResolutionStrategy)
    : 'none'

  const critiqueTags = Array.isArray(input.critiqueTags)
    ? [...new Set(input.critiqueTags.filter((t): t is RefineCritiqueTag => VALID_CRITIQUE_TAGS.has(t)))]
    : []

  const styleVector: WritingStyleVector | undefined = input.styleVector
    ? {
        avgSentenceWords: clampFinite(input.styleVector.avgSentenceWords, 0, 80, 1) ?? 0,
        contractionRate: clampFinite(input.styleVector.contractionRate, 0, 25, 2) ?? 0,
        formalityScore: clampFinite(input.styleVector.formalityScore, 0, 1, 2) ?? 0.5,
        prefersPlainProse: Boolean(input.styleVector.prefersPlainProse)
      }
    : undefined

  const domComplexityVector: DomComplexityVector | undefined = input.domComplexityVector
    ? {
        fieldCount: Math.max(0, Math.min(500, Math.round(input.domComplexityVector.fieldCount || 0))),
        figureCount: Math.max(0, Math.min(200, Math.round(input.domComplexityVector.figureCount || 0))),
        stepSubmitGroups: Math.max(0, Math.min(200, Math.round(input.domComplexityVector.stepSubmitGroups || 0)))
      }
    : undefined

  const lengthDeltaRatio = clampFinite(input.lengthDeltaRatio, 0.05, 10, 3)
  const coverageBefore = clampFinite(input.coverageBefore, 0, 1, 3)
  const coverageAfter = clampFinite(input.coverageAfter, 0, 1, 3)
  const llmCalls = clampFinite(input.llmCalls, 0, 200, 0)
  const promptTokens = clampFinite(input.promptTokens, 0, 2_000_000, 0)
  const cachedReadTokens = clampFinite(input.cachedReadTokens, 0, 2_000_000, 0)
  const completionTokens = clampFinite(input.completionTokens, 0, 500_000, 0)
  const estimatedCostUsd = clampFinite(input.estimatedCostUsd, 0, 50, 6)

  return {
    schemaVersion: ENGAGEMENT_SCHEMA_VERSION,
    consentVersion: ENGAGEMENT_CONSENT_VERSION,
    installId: sanitizeInstallId(input.installId),
    hourBucketUtc: toHourBucketUtc(input.timestampMs ?? Date.now()),
    taskType,
    autonomyMode,
    voiceSource,
    ...(styleVector ? { styleVector } : {}),
    ...(input.voiceTestOutcome === 'accepted' ||
    input.voiceTestOutcome === 'regenerated' ||
    input.voiceTestOutcome === 'adjusted'
      ? { voiceTestOutcome: input.voiceTestOutcome }
      : {}),
    critiqueTags,
    freeTextUsed: Boolean(input.freeTextUsed),
    revisionRound: Math.max(0, Math.min(20, Math.round(input.revisionRound || 0))),
    ...(lengthDeltaRatio !== undefined ? { lengthDeltaRatio } : {}),
    ...(coverageBefore !== undefined ? { coverageBefore } : {}),
    ...(coverageAfter !== undefined ? { coverageAfter } : {}),
    acceptedWithoutFurtherEdit: Boolean(input.acceptedWithoutFurtherEdit),
    lmsFamily,
    ...(domComplexityVector ? { domComplexityVector } : {}),
    obstacleType,
    resolutionStrategy,
    resolutionSuccess: Boolean(input.resolutionSuccess),
    timeToSettleMs: Math.max(0, Math.min(3_600_000, Math.round(input.timeToSettleMs || 0))),
    ...(llmCalls !== undefined ? { llmCalls } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {})
  }
}

/** Local append-only JSONL store for opted-in sanitized engagement records (`engagement-log.jsonl`). */
export class EngagementLogStore {
  constructor(private readonly filePath: string | null) {}

  append(enabled: boolean, input: EngagementRecordInput): SanitizedEngagementRecord | null {
    if (!enabled || !this.filePath) return null
    const record = projectEngagementRecord(input)
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
      return record
    } catch {
      return null
    }
  }

  countEntries(): number {
    if (!this.filePath || !existsSync(this.filePath)) return 0
    try {
      return readFileSync(this.filePath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0).length
    } catch {
      return 0
    }
  }

  clear(): void {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      unlinkSync(this.filePath)
    } catch {
      // Non-fatal
    }
  }
}

