import {
  PORTAL_UNCHECKED_ITEM_TYPE,
  type AutoFillAttentionItem,
  type AutoFillProgressWhere
} from '@copilot/shared'

/**
 * Problem states (polish plan C9): each thing that stops the app until the student acts, in one
 * sentence with exactly one next step. Shared by Today and the floating status bar, so both say the
 * same thing. Pure: derived only from what the main process reports (sign-in state, the run's
 * position, the checklist items), never from page text.
 */

export type ProblemKind = 'frozen-tab' | 'signed-out' | 'rate-limit' | 'question' | 'unchecked'

/** The one button each problem offers. Each screen maps it to its own handler. */
export type ProblemAction = 'sign-in' | 'stop' | 'check-again' | 'type-question' | 'retry-task'

export const PROBLEM_ACTION_LABELS: Record<ProblemAction, string> = {
  'sign-in': 'Sign in',
  stop: 'Stop',
  'check-again': 'Check again',
  'type-question': 'Type the question',
  'retry-task': 'Try again'
}

/** The short tag before the sentence on the status bar */
export const PROBLEM_TAGS: Record<ProblemKind, string> = {
  'frozen-tab': 'Needs you',
  'signed-out': 'Signed out',
  'rate-limit': 'Paused',
  question: 'Needs you',
  unchecked: 'Not checked'
}

export interface Problem {
  kind: ProblemKind
  /** The one sentence: what happened and what comes next */
  sentence: string
  /** A few words for the status bar's narrow title line */
  short: string
  action: ProblemAction
  /** The checklist item the button acts on (question, frozen tab) */
  itemId?: string
  tone: 'warn' | 'danger'
}

export interface ProblemInput {
  /** The student is signed out of their school where the app works (it cannot start) */
  signedOut: boolean
  /** The school's host name, when known ("portal.school.edu") */
  school?: string
  /** A run or check is going on now */
  running: boolean
  /** Where the run is (the progress payload's `where`) */
  where?: AutoFillProgressWhere | null
  /** Checklist items (whole items or the status bar's attention list) */
  items: AutoFillAttentionItem[]
  now: number
}

const isOpen = (i: AutoFillAttentionItem): boolean => i.status !== 'completed' && i.status !== 'skipped'

/** "45 s" · "3 min" · "1 h 05 min" — how long until a pause ends */
export function waitWords(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.ceil(s / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}

/** "ECON 320" · "ECON 320 and BIO 101" · "ECON 320, BIO 101 and 2 more" */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`
}

const quoted = (t: string): string => `“${clip(t, 60)}”`

function clip(t: string, max: number): string {
  const s = (t || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** The class (and the outside tool, when the stop had its own name) an unchecked alert stands for */
function uncheckedName(i: AutoFillAttentionItem): string {
  const course = (i.course || '').trim()
  const source = (i.sourceName || '').trim()
  if (!course) return source || 'A class'
  if (source && source.toLowerCase() !== course.toLowerCase() && !source.toLowerCase().includes(course.toLowerCase())) {
    return `${course} (${source})`
  }
  return course
}

/**
 * Every problem the student can act on now, most urgent first: a frozen tab (a page waits), signed
 * out (nothing can start), a rate-limit pause (only while running), a question the app needs, then
 * classes that could not be checked. At most one problem of each kind.
 */
export function problemsOf(input: ProblemInput): Problem[] {
  const out: Problem[] = []
  const open = input.items.filter(isOpen)

  const frozen = open.filter((i) => i.status === 'flagged' && i.pagePopupBlocked)
  if (frozen.length > 0) {
    const first = frozen[0]
    const tab = quoted(first.pagePopupBlocked!.tab || first.title)
    const onBar = first.pagePopupBlocked!.answeredOn === 'status-bar'
    const more = frozen.length > 1 ? ` (${frozen.length - 1} more task${frozen.length === 2 ? '' : 's'} too)` : ''
    out.push({
      kind: 'frozen-tab',
      sentence: onBar
        ? `The ${tab} page is waiting for you to answer its pop-up on the status bar: choose there yourself, then try ${quoted(first.title)} again${more}.`
        : `A pop-up froze the ${tab} tab: click Leave or Cancel in that tab yourself, then try ${quoted(first.title)} again${more}.`,
      short: onBar ? `${quoted(first.title)} waits on a pop-up` : `A pop-up froze ${quoted(first.title)}`,
      action: 'retry-task',
      itemId: first.id,
      tone: 'warn'
    })
  }

  if (input.signedOut) {
    out.push({
      kind: 'signed-out',
      sentence: `You’re signed out of ${input.school || 'your school'}, so the app can’t check for work or start tasks until you sign in again.`,
      short: 'Signed out of your school',
      action: 'sign-in',
      tone: 'warn'
    })
  }

  const w = input.where
  if (input.running && w && w.step === 'waiting' && w.slowBecause === 'rate-limit') {
    const left = typeof w.resumesAt === 'number' ? w.resumesAt - input.now : NaN
    const when = Number.isFinite(left) && left > 0 ? `in ${waitWords(left)}` : 'in a moment'
    out.push({
      kind: 'rate-limit',
      sentence: `Paused because the free engine asked the app to slow down; it resumes by itself ${when}.`,
      short: `Paused · resumes ${when}`,
      action: 'stop',
      tone: 'warn'
    })
  }

  const asking = open.filter((i) => i.status === 'flagged' && i.questionNeeded && !(i.studentQuestion || '').trim())
  if (asking.length > 0) {
    const first = asking[0]
    const where = (first.questionNeeded!.where || '').trim()
    const others = asking.length > 1 ? ` (and ${asking.length - 1} more task${asking.length === 2 ? '' : 's'})` : ''
    out.push({
      kind: 'question',
      sentence: `${quoted(first.title)}${others} needs its question from you before the app can write it${
        where ? `: the question is on ${clip(where, 60)}, which the app could not read` : ''
      }.`,
      short: `${quoted(first.title)} needs its question`,
      action: 'type-question',
      itemId: first.id,
      tone: 'warn'
    })
  }

  const unchecked = open.filter((i) => i.itemType === PORTAL_UNCHECKED_ITEM_TYPE)
  if (unchecked.length > 0) {
    const names = [...new Set(unchecked.map(uncheckedName))]
    const one = names.length === 1
    out.push({
      kind: 'unchecked',
      sentence: `${joinNames(names)} could not be checked, so ${one ? 'its' : 'their'} work is missing from this list.`,
      short: `Couldn’t check ${one ? names[0] : `${names.length} classes`}`,
      action: 'check-again',
      tone: 'danger'
    })
  }

  return out
}
