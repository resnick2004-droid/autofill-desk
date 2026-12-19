/**
 * Who may let a task submit: the student, once, when they start the run.
 *
 * The owner's ask (2026-12-19): "we don't want to auto submit files for anything regardless of the
 * importance of the assignment, they should have the ability to determine if they want to auto
 * submit, or review." So the student picks per task between review and auto-submit (Step-by-Step,
 * Fill and Submit); a new task starts on Review First unless the student set their own default; the
 * app never picks auto-submit itself, whatever the importance. Picking auto-submit and confirming
 * the one question at Start is the approval — no separate list.
 *
 * The confirmation is enforced here, in the main process, not only in the window: a run request that
 * names no confirmation for a task on a submit mode (a stale window, a retry, a harness call, a
 * script) runs that task as Review First. The ids come only from the IPC handler that carries the
 * student's confirm (ipc/autofill-handlers.ts PORTAL_RUN_MISSION).
 *
 * Pure: no Electron, no I/O. Test-build floor (persist-gate.ts `testBuildRunMode`) is applied by the caller on top.
 */
import type { PortalCompletionMode, PortalRunMissionOptions } from '@copilot/shared'
import { DEFAULT_COMPLETION_MODE, executionPolicy } from '../../policy/execution-policy'

export interface RunModeDecision {
  mode: PortalCompletionMode
  /** The task asked for a submit mode and the student's confirmation did not cover it. */
  unconfirmed: boolean
}

/** True for a mode that clicks a control that saves or sends (Step-by-Step, Fill and Submit). */
export function modeSubmits(mode: PortalCompletionMode): boolean {
  const p = executionPolicy(mode)
  return p.clickPersist || p.submitSteps || p.finalSubmit
}

/** The ids of tasks the student confirmed, from an untrusted request body. */
export function parseConfirmedSubmitIds(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

export function resolveSubmitMode(
  asked: PortalCompletionMode,
  taskId: string,
  confirmed: ReadonlySet<string>
): RunModeDecision {
  if (!modeSubmits(asked)) return { mode: asked, unconfirmed: false }
  return confirmed.has(taskId) ? { mode: asked, unconfirmed: false } : { mode: DEFAULT_COMPLETION_MODE, unconfirmed: true }
}

/**
 * The mode each queued task runs in: its own, unless it is a submit mode the student did not
 * confirm (Review First), and then the caller's floor (the test build's) on top. runMission builds
 * its run modes only here.
 */
export function planRunModes(
  queue: ReadonlyArray<{ id: string; completionMode: PortalCompletionMode }>,
  confirmed: ReadonlySet<string>,
  floor: (mode: PortalCompletionMode) => { mode: PortalCompletionMode; downgraded: boolean }
): Map<string, { mode: PortalCompletionMode; downgraded: boolean; unconfirmed: boolean }> {
  return new Map(
    queue.map((q) => {
      const approved = resolveSubmitMode(q.completionMode, q.id, confirmed)
      return [q.id, { ...floor(approved.mode), unconfirmed: approved.unconfirmed }] as const
    })
  )
}

/** What a task says when its submit mode ran as Review First for want of the student's confirmation. */
export const UNCONFIRMED_SUBMIT_NOTE =
  "Submitting was not confirmed for this run — filled for you to review. Pick it again and confirm to let the app submit."

/** The run request as the IPC handler receives it (untrusted): ids to run and ids the student confirmed. */
export function parseRunMissionRequest(opts: unknown): PortalRunMissionOptions & { confirmedSubmitIds: string[] } {
  const body = opts && typeof opts === 'object' ? (opts as { itemIds?: unknown; confirmedSubmitIds?: unknown }) : {}
  const itemIds = parseConfirmedSubmitIds(body.itemIds)
  return { ...(itemIds.length > 0 ? { itemIds } : {}), confirmedSubmitIds: parseConfirmedSubmitIds(body.confirmedSubmitIds) }
}
