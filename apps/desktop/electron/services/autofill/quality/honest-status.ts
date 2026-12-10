/**
 * Honest status: a task where nothing was filled, submitted or built is never reported as ready.
 * Pure (no electron, no I/O) so the mission runner, the offline case replay and the tests all use
 * the same rule. The mission runner applies it before its submit / review branches.
 */
import type { PortalItemStatus } from '@copilot/shared'

export interface NothingDoneInput {
  /** The page's to-do entries when it is a to-do / self-tracking list, else null. */
  todoEntries: string[] | null
  filled: number
  totalFields: number
  submittedSteps: number
  submittedFinal: boolean
  /** The task's page was left open in its own tab. */
  openedDedicatedTab: boolean
}

export interface StatusVerdict {
  status: PortalItemStatus
  note: string
}

/**
 * Returns the flagged status + plain note when the task did nothing the student could review;
 * null when work was done (the caller then decides between review and submit wording).
 */
export function nothingDoneVerdict(input: NothingDoneInput): StatusVerdict | null {
  const { todoEntries, filled, totalFields, submittedSteps, submittedFinal, openedDedicatedTab } = input
  if (todoEntries && filled === 0 && submittedSteps === 0) {
    // A to-do list is not work the app can fill: say what the list asks for, honestly.
    const listed = todoEntries.slice(0, 4).join('; ')
    return {
      status: 'flagged',
      note: `This page is a to-do list, not a form — nothing was ticked or changed.${listed ? ` It lists: ${listed}.` : ''} Open the actual assignment to work on it.`
    }
  }
  if (filled === 0 && totalFields === 0 && submittedSteps === 0) {
    return {
      status: 'flagged',
      note: openedDedicatedTab
        ? 'No fillable or unsubmitted questions found on this page — left open in its own tab to check manually.'
        : 'No fillable or unsubmitted questions found on this page — check manually.'
    }
  }
  if (filled === 0 && submittedSteps === 0 && !submittedFinal) {
    // Fields were found but none could be filled: never report that as ready for review.
    return {
      status: 'flagged',
      note: `Found ${totalFields} field(s) but couldn't fill any of them — nothing was changed. Check this page yourself.`
    }
  }
  return null
}
