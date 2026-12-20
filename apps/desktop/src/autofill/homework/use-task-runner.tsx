import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { ModeConfirm } from '../components/ModeConfirm'
import { useTaskStarter } from '../components/TaskStarter'
import { handInTasksOf } from './homework-model'

/**
 * How both pages start work. One task: the shared starter (a task set to hand in asks once,
 * naming it). Start all: every task given runs together, and the one question names every task
 * it would hand in; nothing is asked when none of them hands anything in. Only the student's
 * confirm puts a task's id in `confirmedSubmitIds`; the main process holds any other task on a
 * hand-in mode to Review first, whoever asks.
 */
export function useTaskRunner(submitOff: boolean): {
  startOne: (item: PortalMissionItem) => void
  startAll: (tasks: readonly PortalMissionItem[]) => void
  confirm: React.JSX.Element | null
  asking: boolean
} {
  const starter = useTaskStarter(submitOff)
  const [all, setAll] = useState<PortalMissionItem[] | null>(null)
  const run = (tasks: readonly PortalMissionItem[], confirmed: readonly PortalMissionItem[]): void => {
    void window.autofillApi?.runMission({ itemIds: tasks.map((t) => t.id), ...(confirmed.length > 0 ? { confirmedSubmitIds: confirmed.map((t) => t.id) } : {}) })
  }
  const handIn = all ? handInTasksOf(all) : []
  return {
    startOne: starter.start,
    startAll: (tasks) => {
      if (tasks.length === 0) return
      if (handInTasksOf(tasks).length === 0) run(tasks, [])
      else setAll([...tasks])
    },
    asking: starter.asking || all !== null,
    confirm: all ? (
      <ModeConfirm
        tasks={handIn}
        submitOff={submitOff}
        onCancel={() => setAll(null)}
        onConfirm={() => {
          const tasks = all
          setAll(null)
          run(tasks, handInTasksOf(tasks))
        }}
      />
    ) : (
      starter.confirm
    )
  }
}
