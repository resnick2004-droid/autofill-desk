/**
 * What the Check page shows for one finished task: every answer the run left, the unsure ones
 * first, and the action log's lines for it in plain words. The answers are the task's own record
 * (`PortalTaskResult.answers`, or the text the app wrote into a writing box); the log is NOT-4's,
 * read through the service layer (`getActionLog`). Nothing here decides what the app may do.
 */
import type { AutoFillActionLogEntry, PortalMissionItem, PortalTaskAnswer } from '@copilot/shared'
import { sourcesLine, writtenTextsOf } from '../task-view-model'

export interface CheckAnswer {
  label: string
  value: string
  state: PortalTaskAnswer['state']
  /** Why it needs a look, in plain words */
  note?: string
}

const STATE_ORDER: Record<PortalTaskAnswer['state'], number> = { unsure: 0, prepared: 1, filled: 2 }

/** Unsure answers first, then the ones only prepared, then the filled ones; the page's order inside each */
export function checkAnswersOf(item: PortalMissionItem): CheckAnswer[] {
  const recorded: CheckAnswer[] = (item.result?.answers ?? []).map((a) => ({
    label: a.label,
    value: a.value,
    state: a.state,
    ...(a.state === 'unsure' ? { note: a.reason || 'The page did not confirm this answer.' } : a.state === 'prepared' ? { note: a.reason || 'Worked out but not typed into the page.' } : {})
  }))
  // A writing task keeps the whole text it wrote in the page's box; show it when no per-question row says so
  // The record collapses spaces and cuts a label at 120 characters; written labels only get trimmed, so both go through the same cleanup, trimming again after the cut because a cut landing before a space leaves one on the record's label
  const labelKey = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 120).trim().toLowerCase()
  const known = new Set(recorded.map((a) => labelKey(a.label)))
  const writing: CheckAnswer[] = writtenTextsOf(item)
    .filter((w) => !known.has(labelKey(w.label || '')))
    .map((w) => ({ label: w.label || 'Your text', value: w.text, state: 'filled' as const }))
  return [...recorded, ...writing].map((a, i) => ({ a, i })).sort((x, y) => STATE_ORDER[x.a.state] - STATE_ORDER[y.a.state] || x.i - y.i).map((x) => x.a)
}

/** "6 answers · 2 need a look" */
export function checkCountWords(answers: readonly CheckAnswer[]): string {
  if (answers.length === 0) return 'No answers were typed into the page'
  const unsure = answers.filter((a) => a.state !== 'filled').length
  const total = `${answers.length} answer${answers.length === 1 ? '' : 's'}`
  return unsure > 0 ? `${total} · ${unsure} need${unsure === 1 ? 's' : ''} a look` : `${total} · all confirmed by the page`
}

/**
 * What the Check page says about the task's hand-in. "Handed in" is only said when the run itself
 * sent it; a task the student skipped or pressed Mark done on is never called handed in.
 */
export function handInChipOf(item: PortalMissionItem): { label: string; tone: 'ok' | 'neutral' } | null {
  if (item.status === 'skipped') return { label: 'Skipped', tone: 'neutral' }
  // Step by step sets submitted for a question's own Check too, then stops ready to check: only a finished task was handed in
  if (item.status === 'completed') return item.result?.submitted ? { label: 'The app handed it in', tone: 'ok' } : { label: 'Marked done', tone: 'ok' }
  return null
}

/** Where the answers came from: the course material the app was given for this task */
export function checkSourceOf(item: PortalMissionItem): string {
  return sourcesLine(item) || 'The assignment page itself'
}

/** done / held back, so a refused hand-in never reads as "Handed in" and one question's own Check never reads as a hand-in */
const ACTION_WORDS: Array<[RegExp, string, string]> = [
  [/^question-submit$/, 'Checked one question', 'Did not check a question'],
  [/^final-submit$/, 'Handed in', 'Did not hand in'],
  [/^answer$/, 'Typed an answer', 'Did not type an answer'],
  [/^click$/, 'Clicked a control', 'Did not click a control'],
  [/^screen-input$/, 'Used the keyboard on the screen', 'Did not use the keyboard on the screen']
]

/** One action-log line in plain words: "Typed an answer · Question 3" */
export function actionLineOf(e: AutoFillActionLogEntry): string {
  const words = ACTION_WORDS.find(([re]) => re.test(e.action))
  const what = words ? (e.outcome === 'refused' ? words[2] : words[1]) : e.action
  const target = e.label ? ` · ${e.label}` : ''
  return `${what}${target}`
}

export const actionOutcomeWords = (e: AutoFillActionLogEntry): string => (e.outcome === 'refused' ? 'Not done' : 'Done')

/** Oldest first for reading top to bottom; the service returns newest first */
export const actionLogInOrder = (entries: readonly AutoFillActionLogEntry[]): AutoFillActionLogEntry[] => [...entries].reverse()
