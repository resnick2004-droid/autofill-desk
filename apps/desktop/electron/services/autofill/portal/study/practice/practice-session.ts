/**
 * What happens to a course's practice record when the student answers, when the portal gives a grade, and
 * when a quiz is built. Pure over `CoursePractice` (practice-store.ts): no model, no disk, no clock but `nowMs`.
 *
 *  - An answer is checked exactly when its format allows (`checkResponse`); a written one is graded by the
 *    model against the source, or rated by the student. The answer moves the question's FSRS card.
 *  - A graded result from the portal reviews one card per concept the graded work covered, so a bad
 *    result on a quiz pulls those concepts down even where the student never practised them.
 *  - Which formats suit the student is read from later recall: a question's format is credited with how
 *    the same concept went the next time it was answered, at least half a day later.
 *  - A quiz takes the questions of the concepts a test covers, the least remembered first.
 */
import { evaluateSafeCalcExpr } from '../../../calc-engine'
import type { GradedResult } from '../../course-model/concept-types'
import { isDue, newStoredCard, retrievability, reviewCard, type StoredCard, type StudyRating } from './fsrs-schedule'
import type { AnswerLog, CoursePractice } from './practice-store'
import { NUMERIC_TOLERANCE } from './question-check'
import { OBJECTIVE_FORMATS, type PracticeFormat, type PracticeItem } from './practice-types'

const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim()

/** Right or wrong for an objective question; null for a written one, which needs a grade or a self-rating. */
export function checkResponse(item: PracticeItem, response: string): boolean | null {
  if (!OBJECTIVE_FORMATS.has(item.format)) return null
  if (item.format === 'numeric') {
    const given = Number(response.replace(/[,\s]/g, ''))
    const want = Number(item.answer)
    return Number.isFinite(given) && Number.isFinite(want) && Math.abs(given - want) <= Math.max(1e-9, Math.abs(want) * NUMERIC_TOLERANCE)
  }
  return squash(response) === squash(item.answer)
}

/** What the course's own calculator says a numeric question comes to (used when showing the working). */
export const workedAnswer = (item: PracticeItem): string | null => (item.expression ? evaluateSafeCalcExpr(item.expression) : null)

export const ratingOf = (correct: boolean, selfRating?: StudyRating): StudyRating => (correct ? (selfRating && selfRating !== 'again' ? selfRating : 'good') : 'again')

/** The record after one answer. */
export function recordAnswer(data: CoursePractice, item: PracticeItem, correct: boolean, selfRating: StudyRating | undefined, nowMs: number): CoursePractice {
  const rating = ratingOf(correct, selfRating)
  const card = reviewCard(data.cards[item.id] ?? newStoredCard(item.id, item.conceptId, nowMs), rating, nowMs)
  const entry: AnswerLog = { at: nowMs, itemId: item.id, conceptId: item.conceptId, format: item.format, correct, rating }
  return { ...data, cards: { ...data.cards, [item.id]: card }, log: [...data.log, entry] }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Graded results
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A grade at or above this share counts as a good recall of what the work covered. */
export const GRADE_GOOD = 0.85
/** At or above this (and under GRADE_GOOD) it counts as a hard one; below it, as a miss. */
export const GRADE_HARD = 0.6

export const ratingOfGrade = (r: Pick<GradedResult, 'earned' | 'possible'>): StudyRating => {
  const share = r.possible > 0 ? r.earned / r.possible : 0
  return share >= GRADE_GOOD ? 'good' : share >= GRADE_HARD ? 'hard' : 'again'
}

export const gradeKey = (r: GradedResult): string => `${r.key}|${r.earned}/${r.possible}`

/**
 * Moves mastery with the grades not yet counted. `conceptsOf` gives the concepts the graded work covered
 * (the Course Model's link for it); a grade of work the model has no link for moves nothing and is not
 * marked counted, so it counts when the link exists. Returns the record and how many concepts moved.
 */
export function applyGradedResults(data: CoursePractice, results: readonly GradedResult[], conceptsOf: (key: string) => readonly string[], nowMs: number): { data: CoursePractice; moved: number } {
  let next = data
  let moved = 0
  for (const r of results) {
    const key = gradeKey(r)
    if (next.applied.includes(key)) continue
    const concepts = conceptsOf(r.key)
    if (concepts.length === 0) continue
    const rating = ratingOfGrade(r)
    const cards = { ...next.cards }
    for (const conceptId of concepts) {
      const id = `grade:${conceptId}`
      cards[id] = reviewCard(cards[id] ?? newStoredCard(id, conceptId, nowMs), rating, nowMs)
      moved++
    }
    next = { ...next, cards, applied: [...next.applied, key].slice(-500) }
  }
  return { data: next, moved }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Which formats suit the student
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A later answer counts as recall of an earlier one only when it came at least this long after. */
export const RECALL_GAP_MS = 12 * 60 * 60 * 1000
/** A format's weight means something only after this many later recalls. */
export const FORMAT_MIN_SAMPLES = 5

export interface FormatEffect {
  format: PracticeFormat
  recalls: number
  recalled: number
  /** 0 to 1, smoothed toward one half while the samples are few. */
  weight: number
}

export function formatEffects(log: readonly AnswerLog[]): FormatEffect[] {
  const by = new Map<PracticeFormat, { recalls: number; recalled: number }>()
  const perConcept = new Map<string, AnswerLog[]>()
  for (const l of log) perConcept.set(l.conceptId, [...(perConcept.get(l.conceptId) ?? []), l])
  for (const answers of perConcept.values()) {
    const sorted = [...answers].sort((a, b) => a.at - b.at)
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].at - sorted[i - 1].at < RECALL_GAP_MS) continue
      const row = by.get(sorted[i - 1].format) ?? { recalls: 0, recalled: 0 }
      row.recalls++
      if (sorted[i].correct) row.recalled++
      by.set(sorted[i - 1].format, row)
    }
  }
  return [...by.entries()].map(([format, r]) => ({ format, ...r, weight: (r.recalled + 1) / (r.recalls + 2) }))
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A quiz
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const QUIZ_SIZE = 10

/** The length a test says it has (the longest any unit's writer read), or nothing when its description states none. */
export function statedQuizLength(units: ReadonlyArray<{ testQuestions?: number }>): number | undefined {
  return Math.max(0, ...units.map((u) => u.testQuestions ?? 0)) || undefined
}
/** How much a question never asked is worth next to one that is half forgotten. */
const UNSEEN_NEED = 0.8

export interface QuizPick {
  item: PracticeItem
  /** Why it is in the quiz, in the student's words. */
  why: 'forgotten' | 'new' | 'due' | 'refresh'
}

/**
 * Questions for a test: those of `conceptIds` (the whole course when there are none), the least
 * remembered first, one per concept before any concept's second. Concepts the test names (`tiers`, from
 * test-focus.ts) come before those it does not, so a short quiz still reaches what the test is about. Formats the student's later recall favours
 * come first among equals once there are samples to say so.
 */
export function buildQuiz(p: { items: readonly PracticeItem[]; data: CoursePractice; conceptIds: readonly string[]; nowMs: number; size?: number; tiers?: ReadonlyMap<string, number>; titles?: ReadonlyMap<string, string> }): QuizPick[] {
  const want = new Set(p.conceptIds)
  const pool = p.items.filter((i) => want.size === 0 || want.has(i.conceptId))
  const effects = new Map(formatEffects(p.data.log).filter((e) => e.recalls >= FORMAT_MIN_SAMPLES).map((e) => [e.format, e.weight]))
  const need = (i: PracticeItem): number => {
    const card: StoredCard | undefined = p.data.cards[i.id]
    return card && card.reps > 0 ? 1 - retrievability(card, p.nowMs) : UNSEEN_NEED
  }
  // Among equals a question with a fixed answer comes first (it is marked at once, and tests that name no format are mostly of this kind)
  const score = (i: PracticeItem): number => need(i) + 0.05 * (effects.get(i.format) ?? 0.5) + (i.madeBy === 'model' ? 0.01 : 0) + (OBJECTIVE_FORMATS.has(i.format) ? 0.02 : 0)
  const tier = (i: PracticeItem): number => p.tiers?.get(i.conceptId) ?? 0
  const ranked = [...pool].sort((a, b) => tier(b) - tier(a) || score(b) - score(a) || a.id.localeCompare(b.id))
  const taken = new Set<string>()
  const picks: PracticeItem[] = []
  const size = p.size ?? QUIZ_SIZE
  // A question also covers the concepts whose names it says (the writer files a question about ethnography under "Field Research"),
  // so questions are first chosen to reach as many named, still unreached concepts as they can
  if (p.titles && p.tiers) {
    const topics = new Map<string, Set<string>>()
    const named = [...p.titles].map(([id, title]) => ({ id, key: ` ${squash(title)} ` })).filter((t) => t.key.trim().length > 0 && (p.tiers!.get(t.id) ?? 0) > 0)
    for (const i of pool) {
      const text = ` ${squash([i.stem, ...(i.choices ?? []), i.explanation].join(' '))} `
      topics.set(i.id, new Set([i.conceptId, ...named.filter((t) => text.includes(t.key)).map((t) => t.id)]))
    }
    const reached = new Set<string>()
    for (;;) {
      let best: PracticeItem | undefined
      let bestGain = 0
      for (const i of ranked) {
        if (taken.has(i.id)) continue
        const gain = [...topics.get(i.id)!].reduce((n, t) => n + (reached.has(t) ? 0 : 1 + (p.tiers!.get(t) ?? 0)), 0)
        if (gain > bestGain) (best = i, (bestGain = gain))
      }
      if (!best || picks.length >= size) break
      taken.add(best.id)
      picks.push(best)
      for (const t of topics.get(best.id)!) reached.add(t)
    }
  }
  for (const pass of [0, 1, 2, 3]) {
    const perConcept = new Map<string, number>()
    for (const i of ranked) {
      if (picks.length >= size) break
      if (taken.has(i.id)) continue
      if ((perConcept.get(i.conceptId) ?? 0) > 0 || (pass > 0 && picks.filter((x) => x.conceptId === i.conceptId).length > pass)) continue
      perConcept.set(i.conceptId, 1)
      taken.add(i.id)
      picks.push(i)
    }
  }
  const why = (i: PracticeItem): QuizPick['why'] => {
    const c = p.data.cards[i.id]
    return !c || c.reps === 0 ? 'new' : retrievability(c, p.nowMs) < 0.5 ? 'forgotten' : isDue(c, p.nowMs) ? 'due' : 'refresh'
  }
  return picks.map((item) => ({ item, why: why(item) }))
}
