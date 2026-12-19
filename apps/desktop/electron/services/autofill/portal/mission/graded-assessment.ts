/**
 * Graded quizzes and tests, told apart from homework so the student sees the label before choosing
 * how far the app goes. They follow the same choice as every task (review or auto-submit, set by the
 * student and confirmed at Start); a proctored one is never touched (mission-runner proctored guard,
 * portal/deliver/deliverable-engine.ts `isProctoredExam`).
 *
 * Order of evidence (AGENTS.md: structure first):
 *  1. Course data: the connector lists the activity as a quiz (`handIn` has 'quiz', or its stable id
 *     starts `quiz:`).
 *  2. Page signals, read when the task's page opens: a running timer (`role="timer"` or a time-limit
 *     line), a one-attempt limit, or a proctoring tool. Page wording is read in English and a few
 *     common forms only; a quiz the page words differently is still caught by 1 when the course says so.
 * The label is advice for the student; it never blocks a run by itself.
 */
import type { CourseHandIn, PortalAssessmentLabel, PortalAssessmentSignal } from '@copilot/shared'

export type AssessmentSignal = PortalAssessmentSignal
export type AssessmentLabel = PortalAssessmentLabel

export interface AssessmentItemFacts {
  title: string
  courseDataId?: string
  handIn?: CourseHandIn[]
}

// A label hint only: a "test" reads the same to the student as a "quiz" in every rule that follows
const EXAM_TITLE_RE = /\b(exam|midterm|final|test)\b|\bexamen\b/i
const PROCTORING_RE = /\b(respondus|lockdown\s+browser|honorlock|proctorio|examity|proctored)\b/i
const TIMER_RE = /\b(time\s+limit|time\s+remaining|timed\s+(?:quiz|test|exam)|minutes?\s+remaining|you\s+have\s+\d+\s+minutes?)\b/i
const ONE_ATTEMPT_RE = /\b(only\s+one\s+attempt|one\s+attempt\s+only|1\s+attempt\s+(?:allowed|only)|attempts?\s+allowed\s*[:=]?\s*1\b|single\s+attempt)\b/i

/** From what the course lists. Null for anything the data does not call a quiz. */
export function assessmentFromCourseData(item: AssessmentItemFacts): AssessmentLabel | null {
  const isQuiz = item.handIn?.includes('quiz') === true || item.courseDataId?.startsWith('quiz:') === true
  if (!isQuiz) return null
  const examTitle = EXAM_TITLE_RE.test(item.title)
  return { kind: examTitle ? 'test' : 'quiz', proctored: false, signals: examTitle ? ['course-data-quiz', 'exam-title'] : ['course-data-quiz'] }
}

export interface AssessmentPageFacts {
  title: string
  documentText: string
  /** The page has an element with role="timer" (browser structure, not wording). */
  hasTimerElement?: boolean
  /** The page's own proctoring finding (deliverable-engine `isProctoredExam`). */
  proctored?: boolean
}

/** From the opened page: at least one of timer, one attempt or a proctoring tool makes it a graded assessment. */
export function assessmentFromPage(page: AssessmentPageFacts): AssessmentLabel | null {
  const text = `${page.title}\n${page.documentText.slice(0, 8000)}`
  const signals: AssessmentSignal[] = []
  if (page.hasTimerElement || TIMER_RE.test(text)) signals.push('timer')
  if (ONE_ATTEMPT_RE.test(text)) signals.push('one-attempt')
  const proctored = Boolean(page.proctored) || PROCTORING_RE.test(text)
  if (proctored) signals.push('proctoring-tool')
  if (signals.length === 0) return null
  return { kind: EXAM_TITLE_RE.test(page.title) ? 'test' : 'quiz', proctored, signals }
}

/** The two readings together: the union of signals; proctored if either says so. */
export function mergeAssessment(a: AssessmentLabel | null, b: AssessmentLabel | null): AssessmentLabel | null {
  if (!a || !b) return a ?? b
  return {
    kind: a.kind === 'test' || b.kind === 'test' ? 'test' : 'quiz',
    proctored: a.proctored || b.proctored,
    signals: [...new Set([...a.signals, ...b.signals])]
  }
}

/** One plain line for the student: what it is and what the choice means. */
export function assessmentLine(label: AssessmentLabel): string {
  const what = label.kind === 'test' ? 'a graded test' : 'a graded quiz'
  if (label.proctored) return `This looks like ${what} that is proctored — the app leaves it to you.`
  const extra = label.signals.includes('timer') ? ' with a timer' : label.signals.includes('one-attempt') ? ' with one attempt' : ''
  return `This is ${what}${extra}. Review First stops before anything is sent; the other modes can use up the attempt.`
}
