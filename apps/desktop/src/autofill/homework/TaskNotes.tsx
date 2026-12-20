import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { copyAllText, heldBackLine, resultCheckLinesOf, resultNoteOf, writtenTextsOf } from '../task-view-model'

/** A copy button that says "Copied" for a moment after its click */
export function CopyButton({ label, text, quiet }: { label: string; text: string; quiet?: boolean }): React.JSX.Element {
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
 * What the task says about itself in its own words: the note (why it needs you, why it did not
 * finish, which fields to clear by hand), the line saying a hand-in mode ran as Review first, and
 * the check lines (requirements missed, a post's findings).
 */
export function TaskNotes({ item }: { item: PortalMissionItem }): React.JSX.Element | null {
  const note = resultNoteOf(item)
  const held = heldBackLine(item)
  const checks = resultCheckLinesOf(item)
  if (!note && !held && checks.length === 0) return null
  return (
    <div className="panel-lines">
      {note && <p className="panel-line panel-line--note">{note}</p>}
      {held && <p className="panel-line">{held}</p>}
      {checks.map((line, i) => (
        <p key={`check:${i}`} className="panel-line">
          {line}
        </p>
      ))}
    </div>
  )
}

/** Copy buttons for the text the app wrote into a writing box, for when the page's editor was closed or lost */
export function WrittenCopy({ item }: { item: PortalMissionItem }): React.JSX.Element | null {
  const written = writtenTextsOf(item)
  if (written.length === 0) return null
  return (
    <div className="deliv-actions">
      {written.map((w, i) => (
        <CopyButton key={`${i}:${w.label}`} label={written.length === 1 ? 'Copy the text' : `Copy ${w.label || `text ${i + 1}`}`} text={w.text} />
      ))}
      {written.length > 1 && <CopyButton label="Copy all" text={copyAllText(item)} quiet />}
      {item.result?.writtenCut && <span className="panel-line">The text was long: only its first part is kept here.</span>}
    </div>
  )
}
