/**
 * Spaced repetition for practice cards: FSRS (ts-fsrs, MIT), the scheduler the open benchmark finds predicts
 * recall best. Cards are kept as plain JSON (dates as ISO text); everything here is deterministic: no fuzz,
 * so the same answers on the same days give the same schedule. No `electron` import.
 */
import { createEmptyCard, fsrs, generatorParameters, Rating, State, type Card, type Grade } from 'ts-fsrs'

export type StudyRating = 'again' | 'hard' | 'good' | 'easy'

export interface StoredCard {
  /** The practice question this card schedules, or `grade:<conceptId>` for the weight a graded result gave a concept. */
  id: string
  conceptId: string
  due: string
  stability: number
  difficulty: number
  scheduledDays: number
  learningSteps: number
  reps: number
  lapses: number
  state: number
  lastReview?: string
}

/** Retention FSRS aims the next look at. */
export const DESIRED_RETENTION = 0.9

const scheduler = fsrs(generatorParameters({ enable_fuzz: false, enable_short_term: false, request_retention: DESIRED_RETENTION }))

const GRADE: Record<StudyRating, Grade> = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy }

const toCard = (s: StoredCard): Card => ({
  due: new Date(s.due),
  stability: s.stability,
  difficulty: s.difficulty,
  scheduled_days: s.scheduledDays,
  learning_steps: s.learningSteps,
  reps: s.reps,
  lapses: s.lapses,
  state: s.state as State,
  ...(s.lastReview ? { last_review: new Date(s.lastReview) } : {})
})

const fromCard = (id: string, conceptId: string, c: Card): StoredCard => ({
  id,
  conceptId,
  due: c.due.toISOString(),
  stability: c.stability,
  difficulty: c.difficulty,
  scheduledDays: c.scheduled_days,
  learningSteps: c.learning_steps,
  reps: c.reps,
  lapses: c.lapses,
  state: c.state,
  ...(c.last_review ? { lastReview: c.last_review.toISOString() } : {})
})

export function newStoredCard(id: string, conceptId: string, nowMs: number): StoredCard {
  return fromCard(id, conceptId, createEmptyCard(new Date(nowMs)))
}

/** The card after one answer. */
export function reviewCard(card: StoredCard, rating: StudyRating, nowMs: number): StoredCard {
  return fromCard(card.id, card.conceptId, scheduler.next(toCard(card), new Date(nowMs), GRADE[rating]).card)
}

/** 0 to 1: the chance the card is remembered now; 0 for a card never reviewed. */
export function retrievability(card: StoredCard, nowMs: number): number {
  if (card.reps === 0 || !card.lastReview) return 0
  return scheduler.retrievability(toCard(card), new Date(nowMs))
}

export const isDue = (card: StoredCard, nowMs: number): boolean => card.reps === 0 || Date.parse(card.due) <= nowMs
