/**
 * The last rung of the reading ladder (AGENTS.md principle 8 and the Generalization rule): when the
 * question a task answers sits on an outside page (a post board, a shared document) that could not be
 * read, the app asks the student for it instead of writing from a guess.
 *
 *   - Whether the question is missing is decided elsewhere, unchanged (course-first-grounding.ts
 *     `detectMissingQuestion`). This module decides only what happens after.
 *   - No question from the student: the task stops before any writer call, fills and prepares
 *     nothing, whatever the completion mode (`questionStop`, `QuestionNeededError`). The checklist
 *     row asks for the question; the status bar says "Needs the question".
 *   - A question from the student (kept on the checklist item, `PortalMissionItem.studentQuestion`):
 *     the stop no longer applies, and the question goes first in the package the writer gets,
 *     marked as given by the student (`STUDENT_QUESTION_TITLE`).
 *
 * Pure: no electron, no file system, no page access. Nothing here opens the outside page or posts.
 */
import type { PortalMissionItem } from '@copilot/shared'

/** Longest question kept (characters). A question longer than this is cut at a word. */
export const STUDENT_QUESTION_MAX_CHARS = 4000

/** Title of the package source that carries the student's question (its head line says so). */
export const STUDENT_QUESTION_TITLE = 'The question to answer, as given by the student'

/** Short status-bar and checklist state of a task that waits for its question. */
export const QUESTION_NEEDED_LABEL = 'Needs the question'

/** The question as kept: line breaks normalised, runs of blank lines folded, trimmed, clipped. */
export function cleanStudentQuestion(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (text.length <= STUDENT_QUESTION_MAX_CHARS) return text
  const cut = text.slice(0, STUDENT_QUESTION_MAX_CHARS)
  const space = cut.lastIndexOf(' ')
  return (space > STUDENT_QUESTION_MAX_CHARS * 0.8 ? cut.slice(0, space) : cut).trim()
}

/**
 * Whether the task must stop and ask: the grounding reported the question missing and the student
 * has not given one. Returns where the question is (plain words), or null to go on writing.
 */
export function questionStop(missing: { where: string } | undefined | null, studentQuestion: string | undefined | null): string | null {
  if (!missing) return null
  if (cleanStudentQuestion(studentQuestion)) return null
  return missing.where || 'a page the instructions point to'
}

/** The plain reason shown on the task (what happened, and what the student does next). */
export function questionNeededNote(where: string): string {
  return `Couldn't read the question this task answers (${where}). Type or paste it below and run the task again — nothing was written or filled yet.`
}

/** What the task says once the student has given the question. */
export const QUESTION_SAVED_NOTE = 'Got your question — the next Run writes this task from it.'

/**
 * The student's answer to the ask, applied to the checklist item (kept with the mission like the
 * item's other student input). A task that was waiting for it is queued again for the next Run; an
 * empty text clears the question.
 */
export function applyStudentQuestion(item: PortalMissionItem, raw: string): void {
  const q = cleanStudentQuestion(raw)
  item.studentQuestion = q || undefined
  if (q && item.questionNeeded) {
    item.questionNeeded = undefined
    item.status = 'pending'
    item.selected = Boolean(item.url) && item.bucket === 'task'
    item.note = QUESTION_SAVED_NOTE
  }
}

/**
 * Thrown by the grounding step when a task must stop and ask; the mission loop catches it and ends
 * the task in the asking state. Never thrown when the student has given the question.
 */
export class QuestionNeededError extends Error {
  readonly where: string
  constructor(where: string) {
    super(questionNeededNote(where))
    this.name = 'QuestionNeededError'
    this.where = where
  }
}

/**
 * The instructions line that carries the student's question, for callers that read the
 * instructions as text (requirement list, task recognition). Marked as the student's.
 */
export function studentQuestionInstructionsLine(question: string): string {
  const q = cleanStudentQuestion(question)
  return q ? `${STUDENT_QUESTION_TITLE}:\n${q}` : ''
}
