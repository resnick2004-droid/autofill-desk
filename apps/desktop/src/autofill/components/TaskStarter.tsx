import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { laneOf } from '../today-model'
import { sendsOnRun } from '../task-view-model'
import { ModeConfirm } from './ModeConfirm'

/** A task Start would send for the student (Fill and Submit, or Step-by-Step) on a page the app fills: the one that asks first. */
export const startSubmits = (item: PortalMissionItem): boolean => sendsOnRun(item.completionMode) && laneOf(item) === 'fillable'

/**
 * The one way a single task is started from Home, Courses or Calendar: `runMission` with exactly
 * that task, as the list's "Do it again" does. A task set to Fill and Submit asks first, with the
 * same confirmation as the list's Start (ModeConfirm); nothing else changes the task.
 */
export function useTaskStarter(submitOff: boolean): {
  start: (item: PortalMissionItem) => void
  /** The confirmation to place on the page while one is asked; null otherwise. */
  confirm: React.JSX.Element | null
  asking: boolean
} {
  const [asking, setAsking] = useState<PortalMissionItem | null>(null)
  const run = (item: PortalMissionItem, confirmed = false): void => {
    void window.autofillApi?.runMission({ itemIds: [item.id], ...(confirmed ? { confirmedSubmitIds: [item.id] } : {}) })
  }
  return {
    start: (item) => (startSubmits(item) ? setAsking(item) : run(item)),
    asking: asking !== null,
    confirm: asking ? (
      <ModeConfirm
        tasks={[asking]}
        submitOff={submitOff}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const item = asking
          setAsking(null)
          run(item, true)
        }}
      />
    ) : null
  }
}
