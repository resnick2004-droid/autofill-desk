/**
 * Whether a hand-in really happened, as the course's own data says after the run (D-2).
 *
 * Clicking a submit control is not proof: a portal can answer it with a confirmation page, a
 * statement to agree to, or an error, and the work stays a draft. After a Fill and Submit run the
 * course's due list is read again (GET only, the connector's per-student state: Moodle's submission
 * status, D2L's own record…) and the task says "submitted" only when that state says so. Pure.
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
