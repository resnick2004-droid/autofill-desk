/**
 * Whether a hand-in really happened, as the course's own data and the page say after the run (D-2).
 *
 * Clicking a submit control is not proof: a portal can answer it with a confirmation page, a
 * statement to agree to, or an error, and the work stays a draft. After a Fill and Submit run the
 * course's due list is read again (GET only, the connector's per-student state: Moodle's submission
 * status, D2L's own record…) and the page is looked at for an error it shows
 * (page-scripts/src/submit/page-error.ts); the task says "Completed" only when nothing says the
 * hand-in failed and something was pressed to make it. Pure.
 */
import type { CourseDueItem } from '../course/course-source'
import { isSameItemAddress } from '../course/course-select'

/** What the course data says about the task after the run. */
export type HandInState = 'handed-in' | 'not-handed-in' | 'unknown'

/** Look-decide-act steps allowed after a hand-in click (confirm page, "send for grading", …). */
export const HAND_IN_CONFIRM_STEPS = 3

/**
 * The task's state in a fresh read of its course's due list: matched by course-data id first, then by
 * address. `unknown` when the course was not read, the task is not in it, or the portal states nothing.
 */
export function handInStateFromDue(
  due: CourseDueItem[] | null | undefined,
  item: { courseDataId?: string; url?: string; altUrls?: string[] }
): HandInState {
  if (!due || due.length === 0) return 'unknown'
  const addresses = [item.url, ...(item.altUrls ?? [])].filter((u): u is string => Boolean(u))
  const found =
    (item.courseDataId ? due.find((d) => d.id === item.courseDataId) : undefined) ??
    due.find((d) => [d.url, ...(d.altUrls ?? [])].some((u) => addresses.some((a) => isSameItemAddress(u, a))))
  if (!found || found.done === undefined) return 'unknown'
  return found.done ? 'handed-in' : 'not-handed-in'
}

/** The task's note when the submit was clicked but the course still shows the work as not handed in. */
export function notHandedInNote(filled: number): string {
  const what = filled > 0 ? `Entered ${filled} answer(s) and pressed submit` : 'Pressed submit'
  return `${what}, but the course still shows this as not handed in. Open it, check it, and hand it in yourself.`
}

/** The task's note when the portal asks the student to agree to something before the hand-in. */
export function handInLeftNote(filled: number, why: string): string {
  const what = filled > 0 ? `Entered ${filled} answer(s)` : 'Got it ready'
  return `${what}; the last hand-in step is left for you: ${why.replace(/\s+/g, ' ').trim().slice(0, 160)}`
}

/** What a Submit for me run knows at its end about whether the work went in. */
export interface HandInEvidence {
  /** The course's own record, read after the run */
  record: HandInState
  /** An error message the page shows at the end, or null */
  pageError: string | null
  /** A control that may hand the work in was pressed: the hand-in itself, a question's own submit, or a control the chooser picked once the answers were in */
  pressed: boolean
  /** Why the last hand-in step stopped before pressing anything (a sign-in wall, a proctored exam), when it did */
  stoppedBy?: string
}

/** One sentence of the page's words: on one line, cut at `max`, ending in a full stop. */
const sentenceOf = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  const cut = t.length > max ? `${t.slice(0, max - 1)}…` : t
  return /[.!?…]$/.test(cut) ? cut : `${cut}.`
}

/** The task's note when the page shows an error after the run: the page's own words, then what is left. */
export function pageErrorNote(filled: number, message: string, pressed: boolean): string {
  const what = pressed ? (filled > 0 ? `Entered ${filled} answer(s) and pressed submit` : 'Pressed submit') : filled > 0 ? `Entered ${filled} answer(s)` : 'Got it ready'
  return `${what}, but the page shows an error: “${sentenceOf(message, 100)}” It is not handed in. Open it, check it, and hand it in yourself.`
}

/** The task's note when nothing that hands the work in was pressed. */
export function nothingPressedNote(filled: number, stoppedBy?: string): string {
  const what = filled > 0 ? `Entered ${filled} answer(s)` : 'Got it ready'
  const why = stoppedBy ? `the hand-in stopped: ${sentenceOf(stoppedBy, 120)}` : 'the app found no button on the page that hands it in.'
  return `${what}, but ${why} It is not handed in. Open it, check it, and hand it in yourself.`
}

/**
 * Why a Submit for me run is not handed in, as the task's note; null when it may say "Completed".
 * The course's record saying handed in settles it; otherwise an error the page shows, nothing
 * pressed, or a record saying not handed in each mean the work did not go in.
 */
export function notHandedInReason(e: HandInEvidence, filled: number): string | null {
  if (e.record === 'handed-in') return null
  if (e.pageError) return pageErrorNote(filled, e.pageError, e.pressed)
  if (!e.pressed) return nothingPressedNote(filled, e.stoppedBy)
  if (e.record === 'not-handed-in') return notHandedInNote(filled)
  return null
}
