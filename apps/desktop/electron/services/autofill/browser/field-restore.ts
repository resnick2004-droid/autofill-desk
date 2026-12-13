/**
 * Reading an answer field's state before the app writes into it, and putting it back (in-page code:
 * page-scripts/src/writer/restore.ts, entries `field-state-read` / `field-state-restore`). Used by
 * the save watch (browser/typing-save-watch.ts) when a page sent a typed answer by itself.
 *
 * What can be put back: a text box or text area (its text), a dropdown (its chosen options), radio
 * buttons and tick boxes (which were ticked), an editable region (its own markup from before).
 * What cannot: a custom ARIA widget (its state is set by the page's own script on clicks) — such a
 * field is reported as not put back, never assumed.
 */
import { PAGE_FIELD_STATE_READ, PAGE_FIELD_STATE_RESTORE } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'
import type { DomAnswerAction } from './types'

/** A field's state as read before a write (opaque to Node; handed back to the page to restore). */
export type SavedFieldState =
  | { kind: 'text'; value: string; marked: boolean }
  | { kind: 'select'; selected: number[]; marked: boolean }
  | { kind: 'choice'; checked: boolean[]; marked: boolean }
  | { kind: 'rich'; html: string; marked: boolean }
  | { kind: 'none'; reason: string }

export interface FieldStateRead {
  saved: SavedFieldState
  /** A choice's own `value` attribute (what a form sends for it) */
  tokens: string[]
}

function writerItem(answer: DomAnswerAction): { id: string; action: string; value: string } {
  return { id: answer.id, action: answer.action, value: answer.value }
}

export function buildFieldStateReadScript(answer: DomAnswerAction): string {
  return pageScriptCall(PAGE_FIELD_STATE_READ, { item: writerItem(answer) })
}

export function buildFieldStateRestoreScript(answer: DomAnswerAction, saved: SavedFieldState): string {
  return pageScriptCall(PAGE_FIELD_STATE_RESTORE, { item: writerItem(answer), saved })
}

export function parseFieldStateRead(raw: string | null | undefined): FieldStateRead | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { ok?: boolean; saved?: SavedFieldState; tokens?: unknown }
    if (!v.ok || !v.saved || typeof v.saved !== 'object' || typeof (v.saved as { kind?: unknown }).kind !== 'string') return null
    return { saved: v.saved, tokens: Array.isArray(v.tokens) ? v.tokens.map(String) : [] }
  } catch {
    return null
  }
}

export function parseFieldRestore(raw: string | null | undefined): { ok: boolean; reason?: string } {
  if (!raw) return { ok: false, reason: 'no answer from the page' }
  try {
    const v = JSON.parse(raw) as { ok?: boolean; reason?: string }
    return { ok: v.ok === true, ...(v.ok === true ? {} : { reason: String(v.reason || 'not put back') }) }
  } catch {
    return { ok: false, reason: 'no answer from the page' }
  }
}
