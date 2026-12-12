import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { copyAllText, heldBackLine, leftForYou, madeFilesOf, madeFolderOf, resultCheckLinesOf, resultNoteOf, sourcesLine, whatWasDone, writtenTextsOf } from '../task-view-model'

/** A task has a result block once it has run to an end, or when it made files */
export function hasTaskResult(item: PortalMissionItem): boolean {
  return Boolean(item.result) || madeFilesOf(item).length > 0
}

/** A copy button that says "Copied" for a moment after its click */
function CopyButton({ label, text, quiet }: { label: string; text: string; quiet?: boolean }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className={`af-btn af-btn--sm${quiet ? ' af-btn--quiet' : ''}`}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1600)
        })
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

/**
 * The result of one finished task (polish plan C6): what was filled or the draft's first lines, the
 * files it made with Open and Show in folder, the course sources used, what is left for the
 * student in one sentence, and one button to open the page. Everything comes from the task's own
 * recorded fields (`item.result`, `item.deliverable`). `extra` holds a file's own tools (load the
 * script in the teleprompter, ask for a change). Closed by default where a list holds many (Done).
 */
export function TaskResult({
  item,
  defaultOpen = true,
  extra,
  onOpenFile,
  onOpenPage,
  onRedo,
  redoDisabled
}: {
  item: PortalMissionItem
  defaultOpen?: boolean
  extra?: React.ReactNode
  onOpenFile: (path: string) => void
  onOpenPage: (url: string) => void
  /** Runs this one task again (a finished task is redone only when asked for by name) */
  onRedo?: () => void
  redoDisabled?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  const done = whatWasDone(item)
  const left = leftForYou(item)
  const held = heldBackLine(item)
  const sources = sourcesLine(item)
  const files = madeFilesOf(item)
  const folder = madeFolderOf(item)
  const written = writtenTextsOf(item)
  const note = resultNoteOf(item)
  const checks = resultCheckLinesOf(item)
  const r = item.result

  if (!open) {
    return (
      <div className="task-result task-result--closed">
        <span className="task-result-summary">{done ?? left}</span>
        <button type="button" className="af-link-btn" aria-expanded={false} onClick={() => setOpen(true)}>
          Show what it did
        </button>
      </div>
    )
  }

  return (
    <div className="task-result" role="group" aria-label={`Result of ${item.title}`}>
      {done && <div className="task-result-done">{done}</div>}
      {r?.draftStart && <blockquote className="task-result-draft">{r.draftStart}</blockquote>}
      {written.length > 0 && (
        <div className="deliv-actions task-result-copy">
          {written.map((w, i) => (
            <CopyButton
              key={`${i}:${w.label}`}
              label={written.length === 1 ? 'Copy the text' : `Copy ${w.label || `text ${i + 1}`}`}
              text={w.text}
            />
          ))}
          {written.length > 1 && <CopyButton label="Copy all" text={copyAllText(item)} quiet />}
          {r?.writtenCut && <span className="task-result-line">The text was long: only its first part is kept here.</span>}
        </div>
      )}
      {held && <div className="task-result-line">{held}</div>}
      {files.length > 0 && (
        <div className="deliv-actions">
          {files.map((f) => (
            <button key={f.path} type="button" className="af-btn af-btn--sm" onClick={() => onOpenFile(f.path)}>
              Open {f.label}
            </button>
          ))}
          {folder && (
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => onOpenFile(folder)}>
              Show in folder
            </button>
          )}
        </div>
      )}
      {sources ? (
        <div className="task-result-line">
          <strong>From your course:</strong> {sources}
        </div>
      ) : r && (r.filled > 0 || r.prepared > 0 || files.length > 0) ? (
        <div className="task-result-line">No course material was needed beyond the assignment page.</div>
      ) : null}
      <div className="task-result-left">
        <span>
          <strong>Left for you:</strong> {left}
        </span>
        {item.url && (
          <button type="button" className="af-btn af-btn--sm" onClick={() => onOpenPage(item.url)}>
            Open the page
          </button>
        )}
        {onRedo && (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={redoDisabled} onClick={onRedo}>
            Do it again
          </button>
        )}
      </div>
      {checks.map((line, i) => (
        <div key={`check:${i}`} className="task-result-line">
          {line}
        </div>
      ))}
      {note && <div className="task-result-note">{note}</div>}
      {extra}
      {!defaultOpen && (
        <button type="button" className="af-link-btn af-link--muted task-result-hide" aria-expanded onClick={() => setOpen(false)}>
          Hide
        </button>
      )}
    </div>
  )
}
