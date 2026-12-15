import { randomBytes } from 'crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type {
  RefineCritiqueTag,
  WritingStylePreferences,
  WritingStyleVector,
  WritingVoiceLearnedBias,
  WritingVoiceLearnStatus,
  WritingVoiceLearnedCourse,
  WritingVoiceProfile,
  WritingVoiceRegister,
  WritingVoiceSample,
  WritingVoiceSampleInput,
  WritingVoiceSettingsPatch,
  WritingVoiceStrength
} from '@copilot/shared'
import { computeVoiceMetrics, countWords, DEFAULT_AVOID_WORDS } from './voice-engine'
import { courseVoiceKey, fingerprintText } from './portal/writing/voice-learning'

export { courseVoiceKey }

/** At most this many learned posts per course, and overall */
export const MAX_PORTAL_SAMPLES_PER_COURSE = 8
export const MAX_PORTAL_SAMPLES_TOTAL = 40
/** Look again for new posts after a week; after an empty/failed lookup, sooner */
export const PORTAL_REFRESH_MS: Record<WritingVoiceLearnStatus, number> = {
  learned: 7 * 24 * 3600_000,
  'none-found': 3 * 24 * 3600_000,
  'no-identity': 3 * 24 * 3600_000,
  'no-discussions': 7 * 24 * 3600_000,
  failed: 24 * 3600_000
}
const VALID_LEARN_STATUS: ReadonlySet<string> = new Set(Object.keys(PORTAL_REFRESH_MS))

export interface LearnedPostInput {
  title: string
  dateText: string
  isReply: boolean
  text: string
}

function sampleFingerprint(text: string): string {
  return fingerprintText(String(text || '').slice(0, 240))
}

const VALID_REGISTERS: ReadonlySet<string> = new Set<WritingVoiceRegister>([
  'casual',
  'discussion',
  'academic',
  'analytical',
  'formal'
])

const VALID_STRENGTHS: ReadonlySet<string> = new Set<WritingVoiceStrength>(['off', 'subtle', 'match'])

interface VoiceStoreFile {
  version: 1
  strength: WritingVoiceStrength
  samples: WritingVoiceSample[]
  aiSummary: string
  avoidWords: string[]
  customNotes: string
  analyzedAt: number | null
  baselineSeed?: string
  preferences: WritingStylePreferences
  critiqueHistory: Array<{ taskType: string; tag: RefineCritiqueTag; taskKey: string; at: number }>
  learnedBiases: WritingVoiceLearnedBias[]
  /** Zero-setup voice (portal/writing/voice-learning.ts): kept apart from the Voice-tab samples */
  learnFromPortal: boolean
  portalSamples: WritingVoiceSample[]
  portalCourses: Record<string, WritingVoiceLearnedCourse>
  /** Fingerprints (never text) of learned posts the student removed: never re-learned */
  portalRemoved: string[]
}

const DEFAULTS: VoiceStoreFile = {
  version: 1,
  strength: 'match',
  samples: [],
  aiSummary: '',
  avoidWords: [...DEFAULT_AVOID_WORDS],
  customNotes: '',
  analyzedAt: null,
  preferences: { length: 'standard', tone: 'balanced', plainProse: true },
  critiqueHistory: [],
  learnedBiases: [],
  learnFromPortal: true,
  portalSamples: [],
  portalCourses: {},
  portalRemoved: []
}

export class WritingVoiceStore {
  private data: VoiceStoreFile | null = null

  /** filePath: tests only (defaults to userData/writing-voice.json) */
  constructor(private readonly filePath?: string) {}

  private getFilePath(): string {
    return this.filePath || join(app.getPath('userData'), 'writing-voice.json')
  }

  private load(): VoiceStoreFile {
    if (this.data) return this.data

    let parsed: Partial<VoiceStoreFile> = {}
    try {
      const filePath = this.getFilePath()
      if (existsSync(filePath)) {
        parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<VoiceStoreFile>
      }
    } catch (error) {
      console.warn('[Voice] writing-voice.json unreadable, using defaults:', error)
    }

    const rawSamples = Array.isArray(parsed.samples) ? parsed.samples : []
    const samples: WritingVoiceSample[] = rawSamples
      .filter((s): s is WritingVoiceSample => Boolean(s && typeof s === 'object' && typeof s.response === 'string'))
      .map((s) => ({
        id: typeof s.id === 'string' && s.id ? s.id : `vs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        promptId: typeof s.promptId === 'string' ? s.promptId : undefined,
        promptText: typeof s.promptText === 'string' ? s.promptText.slice(0, 300) : 'Custom writing sample',
        register: VALID_REGISTERS.has(s.register) ? s.register : 'academic',
        response: s.response.trim().slice(0, 4000),
        wordCount: countWords(s.response),
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now()
      }))
      .filter((s) => s.response.length > 0)

    this.data = {
      version: 1,
      strength:
        typeof parsed.strength === 'string' && VALID_STRENGTHS.has(parsed.strength)
          ? (parsed.strength as WritingVoiceStrength)
          : DEFAULTS.strength,
      samples,
      aiSummary: typeof parsed.aiSummary === 'string' ? parsed.aiSummary.slice(0, 800) : '',
      avoidWords: Array.isArray(parsed.avoidWords)
        ? parsed.avoidWords.map((w) => String(w).trim()).filter(Boolean).slice(0, 24)
        : [...DEFAULT_AVOID_WORDS],
      customNotes: typeof parsed.customNotes === 'string' ? parsed.customNotes.slice(0, 600) : '',
      analyzedAt: typeof parsed.analyzedAt === 'number' ? parsed.analyzedAt : null,
      baselineSeed:
        typeof parsed.baselineSeed === 'string' && parsed.baselineSeed.trim()
          ? parsed.baselineSeed.trim().slice(0, 32)
          : randomBytes(6).toString('hex'),
      preferences: {
        length:
          parsed.preferences?.length === 'shorter' ||
          parsed.preferences?.length === 'detailed' ||
          parsed.preferences?.length === 'standard'
            ? parsed.preferences.length
            : 'standard',
        tone:
          parsed.preferences?.tone === 'casual' ||
          parsed.preferences?.tone === 'formal' ||
          parsed.preferences?.tone === 'balanced'
            ? parsed.preferences.tone
            : 'balanced',
        plainProse:
          typeof parsed.preferences?.plainProse === 'boolean' ? parsed.preferences.plainProse : true
      },
      critiqueHistory: Array.isArray(parsed.critiqueHistory)
        ? parsed.critiqueHistory
            .filter((c) => c && typeof c.taskType === 'string' && typeof c.tag === 'string' && typeof c.taskKey === 'string')
            .slice(-60)
        : [],
      learnedBiases: Array.isArray(parsed.learnedBiases)
        ? parsed.learnedBiases
            .filter((b) => b && typeof b.taskType === 'string' && typeof b.tag === 'string')
            .slice(0, 12)
        : [],
      learnFromPortal: parsed.learnFromPortal !== false,
      portalSamples: (Array.isArray(parsed.portalSamples) ? parsed.portalSamples : [])
        .filter((s): s is WritingVoiceSample => Boolean(s && typeof s === 'object' && typeof s.response === 'string' && s.response.trim()))
        .map((s) => ({
          id: typeof s.id === 'string' && s.id ? s.id : `vp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          promptText: typeof s.promptText === 'string' ? s.promptText.slice(0, 140) : 'Discussion post',
          register: VALID_REGISTERS.has(s.register) ? s.register : 'discussion',
          response: s.response.trim().slice(0, 4000),
          wordCount: countWords(s.response),
          updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now(),
          source: 'portal' as const,
          course: typeof s.course === 'string' ? s.course.slice(0, 120) : '',
          postedAt: typeof s.postedAt === 'string' ? s.postedAt.slice(0, 40) : '',
          isReply: Boolean(s.isReply)
        }))
        .slice(0, MAX_PORTAL_SAMPLES_TOTAL),
      portalCourses: Object.fromEntries(
        Object.entries(parsed.portalCourses && typeof parsed.portalCourses === 'object' ? parsed.portalCourses : {})
          .filter(([, v]) => v && typeof v === 'object' && typeof v.checkedAt === 'number' && VALID_LEARN_STATUS.has(v.status))
          .map(([k, v]) => [k, { course: String(v.course || k).slice(0, 120), count: Number(v.count) || 0, checkedAt: v.checkedAt, status: v.status }])
      ),
      portalRemoved: Array.isArray(parsed.portalRemoved) ? parsed.portalRemoved.map(String).slice(-200) : []
    }

    if (!parsed.baselineSeed && !this.filePath) {
      this.persist()
    }

    return this.data
  }

  private persist(): void {
    if (!this.data) return
    const filePath = this.getFilePath()
    const tmpPath = `${filePath}.tmp`
    try {
      writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch (error) {
      console.error('[Voice] Failed to write writing-voice.json:', error)
    }
  }

  getProfile(): WritingVoiceProfile {
    const file = this.load()
    const metrics = computeVoiceMetrics(file.samples)
    const formalityFromMetrics =
      metrics.totalWords >= 30
        ? Math.max(
            0,
            Math.min(
              1,
              Number(
                (
                  0.45 +
                  Math.max(-0.25, Math.min(0.25, (metrics.avgSentenceLength - 16) * 0.025)) +
                  Math.max(-0.2, Math.min(0.2, (metrics.avgWordLength - 4.6) * 0.25)) -
                  Math.min(0.25, metrics.contractionRate * 0.08)
                ).toFixed(2)
              )
            )
          )
        : file.preferences.tone === 'formal'
          ? 0.78
          : file.preferences.tone === 'casual'
            ? 0.28
            : 0.52
    const styleVector: WritingStyleVector = {
      avgSentenceWords:
        metrics.avgSentenceLength > 0
          ? metrics.avgSentenceLength
          : file.preferences.length === 'shorter'
            ? 13
            : file.preferences.length === 'detailed'
              ? 18
              : 15.5,
      contractionRate:
        metrics.totalWords >= 30
          ? metrics.contractionRate
          : file.preferences.tone === 'casual'
            ? 2.2
            : file.preferences.tone === 'formal'
              ? 0.2
              : 1.0,
      formalityScore: formalityFromMetrics,
      prefersPlainProse: file.preferences.plainProse
    }
    return {
      strength: file.strength,
      samples: file.samples.map((s) => ({ ...s })),
      metrics,
      styleVector,
      preferences: { ...file.preferences },
      learnedBiases: file.learnedBiases.map((b) => ({ ...b })),
      aiSummary: file.aiSummary,
      avoidWords: [...file.avoidWords],
      customNotes: file.customNotes,
      analyzedAt: file.analyzedAt,
      baselineSeed: file.baselineSeed,
      learning: {
        enabled: file.learnFromPortal,
        samples: file.portalSamples.map((s) => ({ ...s })),
        courses: Object.values(file.portalCourses)
          .map((c) => ({ ...c, count: file.portalSamples.filter((s) => courseVoiceKey(s.course || '') === courseVoiceKey(c.course)).length }))
          .sort((a, b) => b.checkedAt - a.checkedAt)
      }
    }
  }

  /** Should an open-writing task in this course look for the student's past posts now? */
  portalLearningDue(course: string, now = Date.now()): { due: boolean; reason: string } {
    const file = this.load()
    if (!file.learnFromPortal) return { due: false, reason: 'learning from past posts is turned off' }
    if (file.strength === 'off') return { due: false, reason: 'writing voice is off' }
    const key = courseVoiceKey(course)
    if (!key) return { due: false, reason: 'no course name' }
    const rec = file.portalCourses[key]
    if (!rec) return { due: true, reason: 'no learned voice for this course yet' }
    const age = now - rec.checkedAt
    if (age >= PORTAL_REFRESH_MS[rec.status]) return { due: true, reason: `last checked ${Math.round(age / 86_400_000)} day(s) ago` }
    return { due: false, reason: `checked ${Math.max(0, Math.round(age / 3_600_000))}h ago (${rec.status})` }
  }

  /**
   * Stores what a portal lookup found for a course: the course's learned samples are replaced by the
   * new set (deduped, capped, minus any the student removed). A failed lookup keeps earlier samples.
   */
  savePortalLearning(course: string, status: WritingVoiceLearnStatus, posts: LearnedPostInput[], now = Date.now()): WritingVoiceProfile {
    const file = this.load()
    const key = courseVoiceKey(course)
    if (!key) return this.getProfile()
    const removed = new Set(file.portalRemoved)
    const others = file.portalSamples.filter((s) => courseVoiceKey(s.course || '') !== key)
    const otherFps = new Set(others.map((s) => sampleFingerprint(s.response)))
    const keepOld = status !== 'learned' && status !== 'none-found'
    const fresh: WritingVoiceSample[] = []
    const seen = new Set<string>()
    for (const p of posts) {
      const text = String(p.text || '').trim().slice(0, 4000)
      if (countWords(text) < 25) continue
      const fp = sampleFingerprint(text)
      if (seen.has(fp) || removed.has(fp) || otherFps.has(fp)) continue
      seen.add(fp)
      fresh.push({
        id: `vp_${now.toString(36)}_${fresh.length}_${Math.random().toString(36).slice(2, 6)}`,
        promptText: (p.title || 'Discussion post').replace(/\s+/g, ' ').trim().slice(0, 140),
        register: 'discussion',
        response: text,
        wordCount: countWords(text),
        updatedAt: now,
        source: 'portal',
        course: course.slice(0, 120),
        postedAt: (p.dateText || '').slice(0, 40),
        isReply: Boolean(p.isReply)
      })
      if (fresh.length >= MAX_PORTAL_SAMPLES_PER_COURSE) break
    }
    const mine = keepOld && fresh.length === 0 ? file.portalSamples.filter((s) => courseVoiceKey(s.course || '') === key) : fresh
    // Overall cap: drop the courses checked longest ago first
    const order = (s: WritingVoiceSample): number => file.portalCourses[courseVoiceKey(s.course || '')]?.checkedAt ?? 0
    file.portalSamples = [...mine, ...others.sort((a, b) => order(b) - order(a))].slice(0, MAX_PORTAL_SAMPLES_TOTAL)
    file.portalCourses[key] = { course: course.slice(0, 120), count: mine.length, checkedAt: now, status: fresh.length ? 'learned' : status }
    this.persist()
    return this.getProfile()
  }

  saveSample(input: WritingVoiceSampleInput): WritingVoiceProfile {
    const file = this.load()
    const response = input.response.trim().slice(0, 4000)
    const register: WritingVoiceRegister = VALID_REGISTERS.has(input.register)
      ? input.register
      : 'academic'
    const promptText = (input.promptText || 'Custom writing sample').trim().slice(0, 300)

    // If saving an empty response for an existing prompt/id, remove it cleanly
    if (!response) {
      file.samples = file.samples.filter(
        (s) => s.id !== input.id && (!input.promptId || s.promptId !== input.promptId)
      )
      this.persist()
      return this.getProfile()
    }

    const existingIdx = file.samples.findIndex(
      (s) => (input.id && s.id === input.id) || (input.promptId && s.promptId === input.promptId)
    )

    const nextSample: WritingVoiceSample = {
      id:
        existingIdx >= 0
          ? file.samples[existingIdx].id
          : input.id || `vs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      promptId: input.promptId,
      promptText,
      register,
      response,
      wordCount: countWords(response),
      updatedAt: Date.now()
    }

    if (existingIdx >= 0) {
      file.samples[existingIdx] = nextSample
    } else {
      file.samples.unshift(nextSample)
    }

    this.persist()
    return this.getProfile()
  }

  deleteSample(sampleId: string): WritingVoiceProfile {
    const file = this.load()
    file.samples = file.samples.filter((s) => s.id !== sampleId)
    const learned = file.portalSamples.find((s) => s.id === sampleId)
    if (learned) {
      // Removed by the student: never learn this post again
      file.portalSamples = file.portalSamples.filter((s) => s.id !== sampleId)
      file.portalRemoved = [...file.portalRemoved, sampleFingerprint(learned.response)].slice(-200)
    }
    this.persist()
    return this.getProfile()
  }

  updateSettings(patch: WritingVoiceSettingsPatch): WritingVoiceProfile {
    const file = this.load()
    if (patch.strength && VALID_STRENGTHS.has(patch.strength)) {
      file.strength = patch.strength
    }
    if (typeof patch.aiSummary === 'string') {
      file.aiSummary = patch.aiSummary.trim().slice(0, 800)
    }
    if (Array.isArray(patch.avoidWords)) {
      file.avoidWords = patch.avoidWords
        .map((w) => String(w).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 24)
    }
    if (typeof patch.customNotes === 'string') {
      file.customNotes = patch.customNotes.trim().slice(0, 600)
    }
    if (typeof patch.learnFromPortal === 'boolean') {
      file.learnFromPortal = patch.learnFromPortal
    }
    if (patch.preferences) {
      if (
        patch.preferences.length === 'shorter' ||
        patch.preferences.length === 'standard' ||
        patch.preferences.length === 'detailed'
      ) {
        file.preferences.length = patch.preferences.length
      }
      if (
        patch.preferences.tone === 'casual' ||
        patch.preferences.tone === 'balanced' ||
        patch.preferences.tone === 'formal'
      ) {
        file.preferences.tone = patch.preferences.tone
      }
      if (typeof patch.preferences.plainProse === 'boolean') {
        file.preferences.plainProse = patch.preferences.plainProse
      }
    }
    if (patch.resetLearnedBiases) {
      file.critiqueHistory = []
      file.learnedBiases = []
    }
    this.persist()
    return this.getProfile()
  }

  /**
   * Self-tuning carryover: records structured critique enums for a task; when the student triggers
   * the same style critique on >= 2 distinct tasks of the same `taskType`, automatically updates
   * local preference biases so future drafts adapt without manual re-prompting.
   */
  recordCritiqueTags(
    taskType: string,
    taskKey: string,
    tags: RefineCritiqueTag[]
  ): { newlyApplied: string[]; profile: WritingVoiceProfile } {
    const file = this.load()
    const cleanType = (taskType || 'deliverable').toLowerCase().trim().slice(0, 32)
    const cleanKey = (taskKey || String(Date.now())).toLowerCase().trim().slice(0, 120)
    const now = Date.now()
    const newlyApplied: string[] = []

    const BIAS_LABELS: Record<RefineCritiqueTag, string> = {
      'too-long': 'Keep drafts tighter and more concise',
      'too-formal': 'Use a more natural, conversational student tone',
      'needs-course-material': 'Anchor every section explicitly to named course readings',
      'missed-requirement': 'Verify every rubric sub-part explicitly before finishing',
      'fix-formatting': 'Prefer clean plain prose with crisp formatting',
      'add-detail': 'Include deeper analysis and concrete supporting examples'
    }

    for (const tag of [...new Set(tags)]) {
      const alreadyForTask = file.critiqueHistory.some(
        (h) => h.taskType === cleanType && h.tag === tag && h.taskKey === cleanKey
      )
      if (!alreadyForTask) {
        file.critiqueHistory.push({ taskType: cleanType, tag, taskKey: cleanKey, at: now })
      }
      const distinctTasks = new Set(
        file.critiqueHistory.filter((h) => h.taskType === cleanType && h.tag === tag).map((h) => h.taskKey)
      ).size
      if (distinctTasks >= 2) {
        const appliedLabel = BIAS_LABELS[tag]
        const existingBias = file.learnedBiases.find((b) => b.taskType === cleanType && b.tag === tag)
        if (existingBias) {
          existingBias.count = distinctTasks
          existingBias.updatedAt = now
        } else {
          file.learnedBiases.push({
            taskType: cleanType,
            tag,
            count: distinctTasks,
            appliedLabel,
            updatedAt: now
          })
          newlyApplied.push(appliedLabel)
        }
        // Automatically tune the corresponding explicit style preference too
        if (tag === 'too-long' && file.preferences.length !== 'shorter') {
          file.preferences.length = 'shorter'
        } else if (tag === 'add-detail' && file.preferences.length !== 'detailed') {
          file.preferences.length = 'detailed'
        } else if (tag === 'too-formal' && file.preferences.tone !== 'casual') {
          file.preferences.tone = 'casual'
        } else if (tag === 'fix-formatting') {
          file.preferences.plainProse = true
        }
      }
    }

    file.critiqueHistory = file.critiqueHistory.slice(-60)
    file.learnedBiases = file.learnedBiases.slice(-12)
    this.persist()
    return { newlyApplied, profile: this.getProfile() }
  }

  saveAnalysis(summary: string, avoidWords: string[]): WritingVoiceProfile {
    const file = this.load()
    file.aiSummary = summary.trim().slice(0, 800)
    file.avoidWords = avoidWords.map((w) => w.trim().toLowerCase()).filter(Boolean).slice(0, 24)
    file.analyzedAt = Date.now()
    this.persist()
    return this.getProfile()
  }
}

