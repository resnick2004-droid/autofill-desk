import { useRef } from 'react'
import type React from 'react'
import type { AutoFillProgressWhere, PortalMissionItem } from '@copilot/shared'
import { formatElapsed, type WhereWords } from '../progress-words'
import {
  TASK_STEP_WORDS,
  taskStepOf,
  taskStepStates,
  taskStepsFor,
  type TaskStepKey,
  type TaskStepState
} from '../task-view-model'

const MARK: Record<TaskStepState, string> = { done: '✓', current: '', todo: '', skipped: '–' }
const STATE_WORDS: Record<TaskStepState, string> = { done: 'done', current: 'now', todo: 'to come', skipped: 'not needed' }

/**
 * The task view's step list (polish plan C5, interface side): reading the assignment → reading the
 * course → writing → filling in → ready for you, each done / current / to come, driven only by
 * `where.step`. Under the current step: the document or question and its N of M, the page N of M,
 * the time so far and why the step is slow. A wait (rate limit) stays on the step it interrupted.
 */
export function TaskSteps({
  where,
  words,
  item,
  now,
  paused
}: {
  where: AutoFillProgressWhere
  words: WhereWords
  item: PortalMissionItem | undefined
  now: number
  paused: boolean
}): React.JSX.Element {
  // The lines this task has been on, kept for the task's lifetime (a new task starts a new list)
  const taskKey = `${where.task ?? ''}|${where.taskStartedAt ?? ''}`
  const seen = useRef<{ key: string; visited: Set<TaskStepKey>; last: TaskStepKey | null }>({ key: '', visited: new Set(), last: null })
  if (seen.current.key !== taskKey) seen.current = { key: taskKey, visited: new Set(), last: null }
  const reported = taskStepOf(where.step)
  const current = reported ?? seen.current.last ?? 'assignment'
  if (seen.current.last && seen.current.last !== current) seen.current.visited.add(seen.current.last)
  seen.current.last = current

  const steps = taskStepsFor(item)
  const states = taskStepStates(steps, current, seen.current.visited)
  const waiting = where.step === 'waiting'
  const detail = [words.item ? `“${words.item}”` : '', ...words.counts].filter(Boolean).join(' · ')
  const since = words.since

  return (
    <ol className="task-steps" aria-label="Steps of this task">
      {states.map(({ key, state }) => (
        <li key={key} className={`task-step is-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
          <span className="task-step-mark" aria-hidden="true">
            {MARK[state]}
          </span>
          <div className="task-step-body">
            <span className="task-step-name">
              {TASK_STEP_WORDS[key]}
              <span className="visually-hidden"> ({STATE_WORDS[state]})</span>
            </span>
            {state === 'current' && (
              <div className="task-step-now">
                {(paused || waiting || (words.step && words.step !== TASK_STEP_WORDS[key])) && (
                  <span>{paused ? 'Paused' : words.step}</span>
                )}
                {detail && <span>{detail}</span>}
                {since !== null && <span className="progress-time">{formatElapsed(now - since)} so far</span>}
                {words.slow && <span className="task-step-slow">{words.slow}</span>}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}
