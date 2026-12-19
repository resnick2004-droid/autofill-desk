/**
 * What the Study page works out from the service's practice view: readiness, a unit's ideas and its
 * mastery, the practice queue with its follow-ups, and the words for the next review. Plain functions,
 * so the tests call them directly.
 */
import type { StudyConceptMasteryView, StudyMasteryLevel, StudyPracticeCourseView, StudyPracticeFormat, StudyQuestionView } from '@copilot/shared'

/** How long one practice answer takes with reading the explanation (the service counts the same). */
export const SECONDS_PER_ANSWER = 45
/** "Practise" is about this long; "Full practice test" is as long as a test. */
export const QUICK_MINUTES = 15
export const QUICK_SIZE = Math.round((QUICK_MINUTES * 60) / SECONDS_PER_ANSWER)
export const FULL_TEST_SIZE = 30

/** Strong, Shaky or New: the three words the page uses for how well an idea is known. */
export const IDEA_WORDS: Record<StudyMasteryLevel, string> = { solid: 'Strong', shaky: 'Shaky', unseen: 'New' }
export const IDEA_CHIP: Record<StudyMasteryLevel, string> = { solid: 'chip chip--ok', shaky: 'chip chip--warn', unseen: 'chip' }

export const FORMAT_LABEL: Record<StudyPracticeFormat, string> = {
  'multiple-choice': 'Multiple choice',
  'true-false': 'True or false',
  numeric: 'Number',
  'short-answer': 'Written answer',
  recall: 'Written answer'
}

export const isWritten = (format: StudyPracticeFormat): boolean => format === 'short-answer' || format === 'recall'

const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length)

/** An idea not studied yet counts as nothing known, whatever its stored chance says. */
const known = (c: StudyConceptMasteryView): number => (c.level === 'unseen' ? 0 : c.retrievability)

export interface UnitRow {
  unitId: string
  title: string
  /** 0 to 1 */
  mastery: number
  ideas: StudyConceptMasteryView[]
  questions: number
}

/** The course's units with their ideas, weakest idea first inside a unit; `only` limits them to a test's units. */
export function unitRows(view: StudyPracticeCourseView, only?: readonly string[]): UnitRow[] {
  return view.units
    .filter((u) => !only || only.length === 0 || only.includes(u.unitId))
    .map((u) => {
      const ideas = view.concepts.filter((c) => c.unitTitle === u.title || (c.unitTitle === '' && u.unitId === '*'))
      return { unitId: u.unitId, title: u.title, mastery: mean(ideas.map(known)), ideas: [...ideas].sort((a, b) => known(a) - known(b)), questions: u.questions }
    })
}

/** 0 to 100: how much of the units the student is expected to recall now. */
export function readinessPercent(rows: readonly UnitRow[]): number {
  const ideas = rows.flatMap((r) => r.ideas)
  return Math.round(mean(ideas.map(known)) * 100)
}

/** Adds a follow-up right after the question just answered, unless that question is already in the queue. */
export function withFollowUp(queue: readonly StudyQuestionView[], at: number, followUp: StudyQuestionView | undefined): StudyQuestionView[] {
  if (!followUp || queue.some((q) => q.id === followUp.id)) return [...queue]
  return [...queue.slice(0, at + 1), followUp, ...queue.slice(at + 1)]
}

const WEEKDAY = { weekday: 'long' } as const

/** "Now", "Today at 3:00 PM", "Tomorrow", "Friday": when the next review falls due. */
export function nextReviewWords(view: Pick<StudyPracticeCourseView, 'dueNow' | 'nextReviewAt'>, now: Date): string {
  if (view.dueNow > 0) return `${view.dueNow} ${view.dueNow === 1 ? 'idea is' : 'ideas are'} ready to review now`
  if (!view.nextReviewAt) return 'Nothing is scheduled yet'
  const at = new Date(view.nextReviewAt)
  const days = Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000)
  if (days <= 0) return `Today at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  if (days === 1) return 'Tomorrow'
  if (days < 7) return at.toLocaleDateString([], WEEKDAY)
  return at.toLocaleDateString([], { month: 'long', day: 'numeric' })
}

export const streakWords = (days: number): string => (days === 0 ? 'No streak yet' : days === 1 ? '1 day streak' : `${days} day streak`)

export const minutesOfAnswers = (answers: number): number => Math.max(answers > 0 ? 1 : 0, Math.round((answers * SECONDS_PER_ANSWER) / 60))
