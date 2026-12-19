/**
 * Mastery per concept, rolled up from the FSRS cards of the concept's questions and of the graded results
 * that covered it. A concept is `unseen` until one of its cards has been answered, `solid` when it is
 * remembered at the retention FSRS aims for, with at least two answers behind it and a stability of days (a miss resets it), else `shaky`.
 */
import { DESIRED_RETENTION, retrievability, type StoredCard } from './fsrs-schedule'
import type { ConceptMastery, PracticeLevel } from './practice-types'

export const SOLID_MIN_ANSWERS = 2
/** A miss drops a card's stability under a day and a second right answer lifts it past ten; this tells them apart right after the answer, when retrievability is 1 either way. */
export const SOLID_MIN_STABILITY_DAYS = 3

export function masteryOfConcept(conceptId: string, cards: readonly StoredCard[], nowMs: number): ConceptMastery {
  const seen = cards.filter((c) => c.conceptId === conceptId && c.reps > 0)
  if (seen.length === 0) return { conceptId, level: 'unseen', retrievability: 0, reviewed: 0 }
  const r = seen.reduce((a, c) => a + retrievability(c, nowMs), 0) / seen.length
  const answers = seen.reduce((a, c) => a + c.reps, 0)
  const stability = seen.reduce((a, c) => a + c.stability, 0) / seen.length
  const level: PracticeLevel = r >= DESIRED_RETENTION && answers >= SOLID_MIN_ANSWERS && stability >= SOLID_MIN_STABILITY_DAYS ? 'solid' : 'shaky'
  return { conceptId, level, retrievability: Math.round(r * 1000) / 1000, reviewed: seen.length }
}

export function masteryByConcept(conceptIds: readonly string[], cards: readonly StoredCard[], nowMs: number): ConceptMastery[] {
  return conceptIds.map((id) => masteryOfConcept(id, cards, nowMs))
}
