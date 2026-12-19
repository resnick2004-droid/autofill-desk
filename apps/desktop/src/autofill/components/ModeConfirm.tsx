import { useEffect, useRef } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { submitConfirmWords } from '../task-view-model'

/**
 * The one plain confirmation of a mode that presses Submit for the student (Fill and Submit, or Step-by-Step's per-question submit; polish plan C7): asked when such a run is
 * started, naming how many tasks and which, never per answer. In a test build it says that nothing
 * is sent (the gate runs them as Review First; this only reports it).
 */
export function ModeConfirm({
  tasks,
  submitOff,
  onConfirm,
  onCancel
}: {
  tasks: PortalMissionItem[]
  submitOff: boolean
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  const w = submitConfirmWords(tasks, submitOff)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel
  // Focus starts on Cancel (the safe choice); Escape cancels
  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancel.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="notice notice--warn mode-confirm" role="alertdialog" aria-labelledby="mode-confirm-title" aria-describedby="mode-confirm-body">
      <div className="mode-confirm-copy">
        <strong id="mode-confirm-title">{w.title}</strong>
        <ul className="mode-confirm-list">
          {tasks.map((t) => (
            <li key={t.id}>
              {t.title}
              {t.course ? <span className="af-muted"> · {t.course}</span> : null}
              {t.assessment ? <span className="af-muted"> · graded quiz or test</span> : null}
            </li>
          ))}
        </ul>
        <span id="mode-confirm-body">{w.body}</span>
      </div>
      <div className="af-inline-compact">
        <button type="button" className="af-btn af-btn--primary af-btn--sm" onClick={onConfirm}>
          {w.confirm}
        </button>
        <button ref={cancelRef} type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
