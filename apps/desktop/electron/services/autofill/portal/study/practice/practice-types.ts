/**
 * Practice on the Course Model (NOT-2 part study-v2): questions a model writes in the test's format,
 * each tied to a word-for-word anchor in one source of the course, checked before the student sees them.
 */

export type PracticeFormat = 'multiple-choice' | 'true-false' | 'numeric' | 'short-answer' | 'recall'

export const PRACTICE_FORMATS: readonly PracticeFormat[] = ['multiple-choice', 'true-false', 'numeric', 'short-answer', 'recall']

/** Formats the student's answer is checked exactly; the others are graded against the source or self-rated. */
export const OBJECTIVE_FORMATS: ReadonlySet<PracticeFormat> = new Set(['multiple-choice', 'true-false', 'numeric'])

export interface PracticeItem {
  /** Stable for the same question (course, unit, stem). */
  id: string
  unitKey: string
  /** The concept (Course Model entry) the question is about. */
  conceptId: string
  format: PracticeFormat
  stem: string
  /** Multiple choice only. */
  choices?: string[]
  /**
   * What is right: the matching choice's text, "true" or "false", a number, or the model answer of a
   * written question. Written first by the model, then the question to fit it.
   */
  answer: string
  /** Numeric only: the expression `calc-engine` evaluates to the answer. */
  expression?: string
  /** What the course says, in the question's own words, shown after a miss. */
  explanation: string
  /** The citation: a source of the course, the page when it has pages, and the quoted words. */
  sourceId: string
  sourceTitle: string
  page?: number
  anchor: string
  madeBy: 'model' | 'rules'
}

/** What the model returns for one question, before any check. */
export interface PracticeDraft {
  conceptId?: string
  sourceId?: string
  anchor?: string
  format?: string
  answer?: string
  stem?: string
  choices?: string[]
  expression?: string
  explanation?: string
}

/** What one unit's practice came to, kept so the model is asked once per unit and text. */
export interface UnitPractice {
  unitKey: string
  unitTitle: string
  /** Hash of the unit's source texts, the writer's version and the test's format; a change asks again. */
  hash: string
  /** The model was asked (and its answer is kept, whatever it came to). */
  asked: boolean
  items: PracticeItem[]
  /** Questions the model wrote, and what became of them. */
  written: number
  droppedNoAnchor: number
  droppedOther: number
  /** How many questions the test's own description says it has; absent when it says none. */
  testQuestions?: number
  /** Why a student sees rule-made cards here, in the student's words; absent when the model's questions stand alone. */
  note?: string
  madeAt: number
}

export type PracticeLevel = 'unseen' | 'shaky' | 'solid'

export interface ConceptMastery {
  conceptId: string
  level: PracticeLevel
  /** 0 to 1: the chance the concept is remembered now (mean over its reviewed cards). */
  retrievability: number
  reviewed: number
}
