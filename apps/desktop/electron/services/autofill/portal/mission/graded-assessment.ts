/**
 * Graded quizzes and tests, told apart from homework so the student sees the label before choosing
 * how far the app goes. They follow the same choice as every task (review or auto-submit, set by the
 * student and confirmed at Start); a proctored one is never touched (mission-runner proctored guard,
 * portal/deliver/deliverable-engine.ts `isProctoredExam`).
 *
 * Order of evidence (AGENTS.md: structure first, no English-only wording rules):
 *  1. Course data: the connector lists the activity as a quiz (`handIn` has 'quiz', or its stable id
 *     starts `quiz:`).
 *  2. Page structure, read when the task's page opens: a running timer (an element with
 *     `role="timer"`) or a proctoring tool by its product name. No time-limit or attempt-count wording
 *     is read; the connectors give neither field today, so a quiz only the page's own sentences
 *     reveal is not caught here.
 * The label is advice for the student; it blocks nothing by itself. The one stop is the mission runner's:
 * a page-labelled quiz the course data had not labelled stops a submit-mode run, unless the app's own
 * launch click has already started the attempt.
 */
import type { CourseHandIn, PortalAssessmentLabel, PortalAssessmentSignal } from '@copilot/shared'

export type AssessmentSignal = PortalAssessmentSignal
export type AssessmentLabel = PortalAssessmentLabel

export interface AssessmentItemFacts {
  title: string
  courseDataId?: string
  handIn?: CourseHandIn[]
}

const PROCTORING_RE = /\b(respondus|lockdown\s+browser|honorlock|proctorio|examity)\b/i

/** From what the course lists. Null for anything the data does not call a quiz. */
export function assessmentFromCourseData(item: AssessmentItemFacts): AssessmentLabel | null {
  const isQuiz = item.handIn?.includes('quiz') === true || item.courseDataId?.startsWith('quiz:') === true
  if (!isQuiz) return null
  return { kind: 'quiz', proctored: false, signals: ['course-data-quiz'] }
}

export interface AssessmentPageFacts {
  title: string
  documentText: string
  /** The page has an element with role="timer" (browser structure, not wording). */
  hasTimerElement?: boolean
  /** The page's own proctoring finding (deliverable-engine `isProctoredExam`). */
  proctored?: boolean
}

/** From the opened page: a running timer or a proctoring tool makes it a graded assessment. */
export function assessmentFromPage(page: AssessmentPageFacts): AssessmentLabel | null {
  const text = `${page.title}\n${page.documentText.slice(0, 8000)}`
  const signals: AssessmentSignal[] = []
  if (page.hasTimerElement) signals.push('timer')
  const proctored = Boolean(page.proctored) // the delivery engine's verdict only
  if (proctored || PROCTORING_RE.test(text)) signals.push('proctoring-tool')
  if (signals.length === 0) return null
  return { kind: 'quiz', proctored, signals }
}

/** The two readings together: the union of signals; proctored if either says so. */
export function mergeAssessment(a: AssessmentLabel | null, b: AssessmentLabel | null): AssessmentLabel | null {
  if (!a || !b) return a ?? b
  return {
    kind: 'quiz',
    proctored: a.proctored || b.proctored,
    signals: [...new Set([...a.signals, ...b.signals])]
  }
}

/** One plain line for the student: what it is and what the choice means. */
export function assessmentLine(label: AssessmentLabel): string {
  const what = 'a graded quiz or test'
  if (label.proctored) return `This looks like ${what} that is proctored — the app leaves it to you.`
  const extra = label.signals.includes('timer') ? ' with a timer' : ''
  return `This is ${what}${extra}. Review First stops before anything is sent; the other modes can use up the attempt.`
}
