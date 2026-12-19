/**
 * Adaptive Learner Profile & Mastery Tracker (PLAN.md S3).
 *
 *  1. What kind of course this is, from the kinds of knowledge its Course Brain holds (formulas
 *     and worked examples: a problem-solving course; arguments: a seminar; definitions and
 *     concepts: a course to memorise). Counted, never guessed from the course's name.
 *  2. How well each topic is known: `unseen`, `shaky` or `solid`, kept by spaced repetition. Every
 *     answer moves the next look further away or brings it back; what is not looked at again
 *     fades, so a `solid` topic left too long is `shaky` again.
 *  3. What to study next: what is being forgotten first, then what has never been seen, then the
 *     rest, weakest first.
 *  4. How to study it: the mix of formats that fits the kind of course and the topic's level,
 *     bent by what the student asks for in one click (Simpler, Example, Quiz me, shorter or
 *     longer sessions).
 *
 * Pure and local: no model, no network, no `electron` import. Times are milliseconds.
 */
import type { KnowledgeItemKind } from '../course-model/concept-types'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. The kind of course
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type CourseType = 'quant' | 'seminar' | 'memorization' | 'mixed'

/** Fewer knowledge entries than this say nothing yet. */
export const COURSE_TYPE_MIN_ENTRIES = 6
/** One kind must hold this share of the entries that tell kinds apart. */
export const COURSE_TYPE_MIN_SHARE = 0.45

const TYPE_OF_KIND: Partial<Record<KnowledgeItemKind, Exclude<CourseType, 'mixed'>>> = {
  formula: 'quant',
  'worked-example': 'quant',
  argument: 'seminar',
  definition: 'memorization',
  concept: 'memorization'
}

export interface CourseTypeRead {
  type: CourseType
  /** Share of the telling entries each kind holds (they add up to 1, or are all 0). */
  shares: Record<Exclude<CourseType, 'mixed'>, number>
  entries: number
}

/**
 * The kind of course, from its knowledge entries. A formula, a worked example or an argument
 * weighs double a definition: every course defines its terms, few work problems or argue. `mixed`
 * when there is too little to say, no kind holds enough of it, or two kinds hold as much.
 */
export function courseTypeOf(entries: ReadonlyArray<{ kind: KnowledgeItemKind }>): CourseTypeRead {
  const points: Record<Exclude<CourseType, 'mixed'>, number> = { quant: 0, seminar: 0, memorization: 0 }
  let counted = 0
  for (const e of entries) {
    const t = TYPE_OF_KIND[e.kind]
    if (!t) continue
    counted++
    points[t] += t === 'memorization' ? 1 : 2
  }
  const sum = points.quant + points.seminar + points.memorization
  const shares = { quant: sum ? points.quant / sum : 0, seminar: sum ? points.seminar / sum : 0, memorization: sum ? points.memorization / sum : 0 }
  if (counted < COURSE_TYPE_MIN_ENTRIES) return { type: 'mixed', shares, entries: counted }
  const [best, next] = (Object.keys(shares) as Array<Exclude<CourseType, 'mixed'>>).sort((a, b) => shares[b] - shares[a])
  // Two kinds holding as much as each other is a course of both
  return { type: shares[best] >= COURSE_TYPE_MIN_SHARE && shares[best] > shares[next] ? best : 'mixed', shares, entries: counted }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. Mastery
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type MasteryLevel = 'unseen' | 'shaky' | 'solid'
/** How an answer went: not known, known with effort, known, known at once. */
export type Recall = 'again' | 'hard' | 'good' | 'easy'

export interface TopicMastery {
  topicId: string
  /** Answers in all, and right answers in a row. */
  seen: number
  streak: number
  /** Times it was known and then not. */
  lapses: number
  /** Days until the next look, counted from `lastAt`. */
  intervalDays: number
  /** How fast the interval grows (1.3 to 2.8). */
  ease: number
  lastAt?: number
}

const DAY_MS = 86_400_000
export const EASE_START = 2.3
export const EASE_MIN = 1.3
export const EASE_MAX = 2.8
/** The interval after the first and the second right answer in a row. */
export const FIRST_INTERVALS = [1, 3]
/** What is still remembered when the next look is due. */
export const RETENTION_WHEN_DUE = 0.9
/** Below this a topic once solid counts as shaky again. */
export const SOLID_MIN_RETENTION = 0.75
export const MAX_INTERVAL_DAYS = 120

export const unseenTopic = (topicId: string): TopicMastery => ({ topicId, seen: 0, streak: 0, lapses: 0, intervalDays: 0, ease: EASE_START })

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** A map's own entry: a topic or a course may be called anything ("constructor"). */
const own = <T>(map: Readonly<Record<string, T>>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)

/** The topic after one answer. */
export function recordRecall(m: TopicMastery, recall: Recall, nowMs: number): TopicMastery {
  const next: TopicMastery = { ...m, seen: m.seen + 1, lastAt: nowMs }
  if (recall === 'again') {
    return { ...next, streak: 0, lapses: m.lapses + (m.streak > 0 ? 1 : 0), intervalDays: 1, ease: clamp(m.ease - 0.2, EASE_MIN, EASE_MAX) }
  }
  const streak = m.streak + 1
  const ease = clamp(m.ease + (recall === 'easy' ? 0.15 : recall === 'hard' ? -0.15 : 0), EASE_MIN, EASE_MAX)
  let interval = streak <= FIRST_INTERVALS.length ? FIRST_INTERVALS[streak - 1] : m.intervalDays * ease
  if (recall === 'hard') interval = Math.max(1, streak <= FIRST_INTERVALS.length ? interval : m.intervalDays * 1.2)
  if (recall === 'easy') interval *= 1.3
  return { ...next, streak, ease, intervalDays: clamp(Math.round(interval * 10) / 10, 1, MAX_INTERVAL_DAYS) }
}

/**
 * How much of a topic is still remembered, 0 to 1: 1 just after a look, `RETENTION_WHEN_DUE` when
 * the next look is due, falling further the longer it waits. 0 for a topic never seen.
 */
export function retentionOf(m: TopicMastery, nowMs: number): number {
  if (m.seen === 0 || m.lastAt === undefined) return 0
  if (m.intervalDays <= 0) return 0
  const elapsedDays = Math.max(0, nowMs - m.lastAt) / DAY_MS
  return Math.pow(RETENTION_WHEN_DUE, elapsedDays / m.intervalDays)
}

/** When the next look is due; undefined for a topic never seen. */
export const dueAtOf = (m: TopicMastery): number | undefined => (m.lastAt === undefined ? undefined : m.lastAt + m.intervalDays * DAY_MS)

/**
 * The level today: `unseen` until the first answer; `solid` after two right answers in a row
 * while enough of it is still remembered; `shaky` otherwise — also a topic once solid that was
 * left too long.
 */
export function levelOf(m: TopicMastery, nowMs: number): MasteryLevel {
  if (m.seen === 0) return 'unseen'
  return m.streak >= 2 && retentionOf(m, nowMs) >= SOLID_MIN_RETENTION ? 'solid' : 'shaky'
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. What to study next
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface QueuedTopic {
  topicId: string
  level: MasteryLevel
  retention: number
  /** Why it stands where it does. */
  why: 'forgetting' | 'new' | 'due' | 'keep-fresh'
}

/**
 * The order to study topics in. First what is being forgotten (shaky and due, the least
 * remembered first; of two remembered as little, the one that lapsed before), then what was
 * never seen, in course order, then solid topics that are due, then everything else, shaky before
 * solid and the least remembered first. `topicIds` is the course order; a topic with no record is
 * unseen.
 */
export function studyQueue(topicIds: readonly string[], mastery: Readonly<Record<string, TopicMastery>>, nowMs: number, limit = Infinity): QueuedTopic[] {
  const rows = topicIds.map((id, order) => {
    const m = own(mastery, id) ?? unseenTopic(id)
    const level = levelOf(m, nowMs)
    const retention = retentionOf(m, nowMs)
    const due = level !== 'unseen' && retention <= RETENTION_WHEN_DUE + 1e-9
    const why: QueuedTopic['why'] = level === 'unseen' ? 'new' : level === 'shaky' && due ? 'forgetting' : due ? 'due' : 'keep-fresh'
    return { topicId: id, level, retention, why, order, lapses: m.lapses }
  })
  const rank: Record<QueuedTopic['why'], number> = { forgetting: 0, new: 1, due: 2, 'keep-fresh': 3 }
  const shakyFirst = (l: MasteryLevel): number => (l === 'shaky' ? 0 : 1)
  rows.sort((a, b) => rank[a.why] - rank[b.why] || (a.why === 'new' ? a.order - b.order : shakyFirst(a.level) - shakyFirst(b.level) || a.retention - b.retention || b.lapses - a.lapses || a.order - b.order))
  return rows.slice(0, limit).map(({ topicId, level, retention, why }) => ({ topicId, level, retention, why }))
}

/** How many topics stand at each level. */
export function masterySummary(topicIds: readonly string[], mastery: Readonly<Record<string, TopicMastery>>, nowMs: number): Record<MasteryLevel, number> {
  const out: Record<MasteryLevel, number> = { unseen: 0, shaky: 0, solid: 0 }
  for (const id of topicIds) out[levelOf(own(mastery, id) ?? unseenTopic(id), nowMs)]++
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 4. How to study it
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type StudyFormat = 'explain' | 'worked-example' | 'practice-problem' | 'flashcard' | 'compare-arguments' | 'quiz'

/** What the student can ask for in one click during a session. */
export type Adaptation = 'simpler' | 'example' | 'quiz-me' | 'shorter' | 'longer' | 'reset'

export interface LearnerPrefs {
  /** Minutes of one sitting. */
  sessionMinutes: number
  /** Plain words and smaller steps. */
  simpler: boolean
  /** Clicks on "Example" and "Quiz me" not yet taken back (0 to 3 each). */
  moreExamples: number
  moreQuizzes: number
}

export const DEFAULT_SESSION_MINUTES = 25
export const MIN_SESSION_MINUTES = 10
export const MAX_SESSION_MINUTES = 90
const MAX_NUDGE = 3

export const defaultPrefs = (): LearnerPrefs => ({ sessionMinutes: DEFAULT_SESSION_MINUTES, simpler: false, moreExamples: 0, moreQuizzes: 0 })

/** The preferences after one click. Session length moves by a quarter, in steps of five minutes. */
export function applyAdaptation(prefs: LearnerPrefs, a: Adaptation): LearnerPrefs {
  const step = (factor: number): number => clamp(Math.round((prefs.sessionMinutes * factor) / 5) * 5, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES)
  switch (a) {
    case 'simpler':
      return { ...prefs, simpler: true }
    case 'example':
      return { ...prefs, moreExamples: Math.min(MAX_NUDGE, prefs.moreExamples + 1) }
    case 'quiz-me':
      return { ...prefs, moreQuizzes: Math.min(MAX_NUDGE, prefs.moreQuizzes + 1) }
    case 'shorter':
      return { ...prefs, sessionMinutes: Math.max(MIN_SESSION_MINUTES, Math.min(prefs.sessionMinutes - 5, step(0.75))) }
    case 'longer':
      return { ...prefs, sessionMinutes: Math.min(MAX_SESSION_MINUTES, Math.max(prefs.sessionMinutes + 5, step(1.25))) }
    case 'reset':
      return defaultPrefs()
  }
}

/** The mix a kind of course starts from (shares add up to 1). */
const BASE_MIX: Record<CourseType, Partial<Record<StudyFormat, number>>> = {
  quant: { 'worked-example': 0.4, 'practice-problem': 0.4, explain: 0.2 },
  seminar: { 'compare-arguments': 0.4, explain: 0.4, quiz: 0.2 },
  memorization: { flashcard: 0.6, quiz: 0.3, explain: 0.1 },
  mixed: { explain: 0.3, 'worked-example': 0.15, flashcard: 0.3, quiz: 0.25 }
}

/** The format that shows a thing done, and the one that asks for it, in each kind of course. */
const EXAMPLE_FORMAT: Record<CourseType, StudyFormat> = { quant: 'worked-example', seminar: 'compare-arguments', memorization: 'explain', mixed: 'worked-example' }
const QUIZ_FORMAT: Record<CourseType, StudyFormat> = { quant: 'practice-problem', seminar: 'quiz', memorization: 'quiz', mixed: 'quiz' }
const NUDGE_SHARE = 0.15

export interface SessionRecipe {
  courseType: CourseType
  sessionMinutes: number
  /** Plain words and smaller steps. */
  depth: 'plain' | 'standard'
  /** Formats with their share of the sitting, largest first (shares add up to 1). */
  mix: Array<{ format: StudyFormat; share: number }>
}

/** The session a kind of course gets, bent by what the student asked for. */
export function sessionRecipe(courseType: CourseType, prefs: LearnerPrefs = defaultPrefs()): SessionRecipe {
  const mix: Partial<Record<StudyFormat, number>> = { ...BASE_MIX[courseType] }
  const add = (f: StudyFormat, share: number): void => {
    mix[f] = (mix[f] || 0) + share
  }
  add(EXAMPLE_FORMAT[courseType], NUDGE_SHARE * prefs.moreExamples)
  add(QUIZ_FORMAT[courseType], NUDGE_SHARE * prefs.moreQuizzes)
  if (prefs.simpler) add('explain', NUDGE_SHARE)
  const total = Object.values(mix).reduce((a, b) => a + (b || 0), 0)
  const order: StudyFormat[] = ['explain', 'worked-example', 'practice-problem', 'flashcard', 'compare-arguments', 'quiz']
  return {
    courseType,
    sessionMinutes: clamp(prefs.sessionMinutes, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES),
    depth: prefs.simpler ? 'plain' : 'standard',
    mix: order
      .filter((f) => (mix[f] || 0) > 0)
      .map((f) => ({ format: f, share: Math.round(((mix[f] || 0) / total) * 1000) / 1000 }))
      .sort((a, b) => b.share - a.share || order.indexOf(a.format) - order.indexOf(b.format))
  }
}

/**
 * The formats for one topic, in the order to use them: a topic never seen is explained and shown
 * first; a shaky one is shown again and then asked; a solid one is only asked. "Quiz me" puts the
 * asking first at every level.
 */
export function formatsFor(courseType: CourseType, level: MasteryLevel, prefs: LearnerPrefs = defaultPrefs()): StudyFormat[] {
  const show = EXAMPLE_FORMAT[courseType]
  const ask = QUIZ_FORMAT[courseType]
  const recall: StudyFormat = courseType === 'memorization' || courseType === 'mixed' ? 'flashcard' : ask
  const base: StudyFormat[] = level === 'unseen' ? ['explain', show, recall] : level === 'shaky' ? [show, recall, ask] : [ask, recall]
  const withAsk = prefs.moreQuizzes > 0 ? [ask, ...base] : base
  const withShow = prefs.moreExamples > 0 && !withAsk.includes(show) ? [...withAsk, show] : withAsk
  return [...new Set(withShow)]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The profile kept between sittings
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CourseProfile {
  course: string
  prefs: LearnerPrefs
  mastery: Record<string, TopicMastery>
}

export interface LearnerProfile {
  version: 1
  /** By course key (lower-case name). */
  courses: Record<string, CourseProfile>
  updatedAt: number
}

export const emptyProfile = (nowMs: number): LearnerProfile => ({ version: 1, courses: {}, updatedAt: nowMs })

export const courseKeyOf = (course: string): string => (course || '').trim().toLowerCase().replace(/\s+/g, ' ')

export function courseProfileOf(profile: LearnerProfile, course: string): CourseProfile {
  return own(profile.courses, courseKeyOf(course)) ?? { course, prefs: defaultPrefs(), mastery: {} }
}

function withCourse(profile: LearnerProfile, course: string, change: (c: CourseProfile) => CourseProfile, nowMs: number): LearnerProfile {
  return { ...profile, courses: { ...profile.courses, [courseKeyOf(course)]: change(courseProfileOf(profile, course)) }, updatedAt: nowMs }
}

/** The profile after one answer on one topic of one course. */
export function recordAnswer(profile: LearnerProfile, course: string, topicId: string, recall: Recall, nowMs: number): LearnerProfile {
  return withCourse(profile, course, (c) => ({ ...c, mastery: { ...c.mastery, [topicId]: recordRecall(own(c.mastery, topicId) ?? unseenTopic(topicId), recall, nowMs) } }), nowMs)
}

/** The profile after one click on Simpler / Example / Quiz me / shorter / longer. */
export function adaptCourse(profile: LearnerProfile, course: string, a: Adaptation, nowMs: number): LearnerProfile {
  return withCourse(profile, course, (c) => ({ ...c, prefs: applyAdaptation(c.prefs, a) }), nowMs)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A profile read from disk
// ─────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, fallback: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A profile from whatever a file held: every number in its range, every course with its
 * preferences and its topics, a topic row that makes no sense dropped (the topic is unseen again).
 * null when it is not a profile at all. Nothing read from disk reaches the maths unchecked.
 */
export function cleanProfile(raw: unknown, nowMs: number): LearnerProfile | null {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.courses)) return null
  const courses: Record<string, CourseProfile> = {}
  for (const [key, c] of Object.entries(raw.courses)) {
    if (!isRecord(c)) continue
    const p = isRecord(c.prefs) ? c.prefs : {}
    const d = defaultPrefs()
    const prefs: LearnerPrefs = {
      sessionMinutes: num(p.sessionMinutes, d.sessionMinutes, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES),
      simpler: p.simpler === true,
      moreExamples: Math.round(num(p.moreExamples, 0, 0, MAX_NUDGE)),
      moreQuizzes: Math.round(num(p.moreQuizzes, 0, 0, MAX_NUDGE))
    }
    const mastery: Record<string, TopicMastery> = {}
    for (const [topicId, m] of Object.entries(isRecord(c.mastery) ? c.mastery : {})) {
      if (!isRecord(m) || typeof m.seen !== 'number' || !(m.seen >= 0)) continue
      const seen = Math.round(num(m.seen, 0, 0, 1e6))
      const lastAt = typeof m.lastAt === 'number' && Number.isFinite(m.lastAt) ? m.lastAt : undefined
      if (seen > 0 && lastAt === undefined) continue
      mastery[topicId] = {
        topicId,
        seen,
        streak: Math.round(num(m.streak, 0, 0, seen)),
        lapses: Math.round(num(m.lapses, 0, 0, seen)),
        intervalDays: num(m.intervalDays, seen > 0 ? 1 : 0, seen > 0 ? 1 : 0, MAX_INTERVAL_DAYS),
        ease: num(m.ease, EASE_START, EASE_MIN, EASE_MAX),
        ...(lastAt !== undefined ? { lastAt } : {})
      }
    }
    courses[courseKeyOf(key)] = { course: typeof c.course === 'string' && c.course.trim() ? c.course : key, prefs, mastery }
  }
  return { version: 1, courses, updatedAt: num(raw.updatedAt, nowMs, 0, Number.MAX_SAFE_INTEGER) }
}
