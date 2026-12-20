import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { handsInOnRun } from '../homework/homework-model'
import { ModeConfirm } from './ModeConfirm'

/**
 * The one way a single task is started from Today, Homework, Courses or Calendar, or run again:
 * `runMission` with exactly that task. A task that sends something on the page (Submit for me,
 * Step by step: `handsInOnRun`) asks first, with the one confirmation (ModeConfirm); nothing
 * else changes the task.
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
    start: (item) => (handsInOnRun(item) ? setAsking(item) : run(item)),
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
