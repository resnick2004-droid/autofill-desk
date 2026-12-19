import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { submitConfirmWords } from '../task-view-model'
import { Modal } from './UiPrimitives'

/**
 * The one plain confirmation of Submit for me, or Step-by-Step's per-question submit (polish plan C7): asked when such a run is
 * started, naming how many tasks and which, never per answer. In a test build it says that nothing
 * is sent (the gate runs them as Review first; this only reports it).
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
  return (
    <Modal
      title={w.title}
      onClose={onCancel}
      actions={
        <>
          <button type="button" className="af-btn af-btn--primary" onClick={onConfirm}>
            {w.confirm}
          </button>
          <button type="button" className="af-btn af-btn--quiet" onClick={onCancel}>
            Cancel
          </button>
        </>
      }
    >
      <ul className="mode-confirm-list">
        {tasks.map((t) => (
          <li key={t.id}>
            {t.title}
            {t.course ? <span className="af-muted"> · {t.course}</span> : null}
            {t.assessment ? <span className="af-muted"> · graded quiz or test</span> : null}
          </li>
        ))}
      </ul>
      <p>{w.body}</p>
    </Modal>
  )
}
