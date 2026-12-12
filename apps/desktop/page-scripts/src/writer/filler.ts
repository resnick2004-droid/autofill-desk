/**
 * Writes every answer at once (no animation) into the controls the field extractor stamped, through
 * native setters and the events a student would cause, and reads each back. Returns the DomFillReport
 * JSON `{filled, failed}` (browser/types.ts).
 */
import { findById, fireEvents, isTextBox, matchOption, norm, resolveTargetId, setNativeValue, type WriterItem } from './dom'
import { ariaWriteRole, isKeyOnlyTextbox, textboxHolds, typeIntoKeyOnlyTextbox, writeAriaChoice, writeAriaSelect } from './aria'
import { writeRichText } from './rich-text'

/** Arguments passed by `buildFillerScript()` (browser/dom-writer.ts) as a JSON literal. */
export interface FillerArgs {
  actions: WriterItem[]
}

export function fillAll(args: FillerArgs): string {
  const ACTIONS = args.actions
  const filled: Array<{ id: string; label: string; value: any }> = []
  const failed: Array<{ id: string; reason: string }> = []

  for (let i = 0; i < ACTIONS.length; i++) {
    const item = ACTIONS[i]
    if (!item || item.action === 'skip') continue

    const el = findById(document, resolveTargetId(item))
    if (!el) {
      failed.push({ id: item.id, reason: 'Element not found in DOM' })
      continue
    }

    try {
      const tag = el.tagName

      if (tag === 'SELECT') {
        const m = matchOption(el, item.value)
        const opts = m.opts
        const match = m.match
        if (!match) {
          failed.push({ id: item.id, reason: 'Option "' + item.value + '" not found in dropdown' })
          continue
        }
        setNativeValue(el, match.value)
        el.selectedIndex = opts.indexOf(match)
        fireEvents(el, ['input', 'change', 'blur'])
        if (el.value === match.value) {
          filled.push({ id: item.id, label: item.id, value: (match.textContent || match.value).trim() })
        } else {
          failed.push({ id: item.id, reason: 'Dropdown value did not persist' })
        }
        continue
      }

      if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
        if (!el.checked) {
          el.click()
          if (!el.checked) {
            el.checked = true
            fireEvents(el, ['input', 'change'])
          }
        }
        if (el.checked) {
          filled.push({ id: item.id, label: item.id, value: item.value || 'checked' })
        } else {
          failed.push({ id: item.id, reason: 'Radio/checkbox did not stay checked' })
        }
        continue
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        el.focus && el.focus()
        setNativeValue(el, item.value)
        fireEvents(el, ['input', 'change', 'blur'])
        if (norm(el.value) === norm(item.value) || String(el.value).length > 0) {
          filled.push({ id: item.id, label: item.id, value: String(el.value) })
        } else {
          failed.push({ id: item.id, reason: 'Input value did not persist' })
        }
        continue
      }

      // ARIA widgets (writer/aria.ts): clicked like a person, read back
      const widgetRole = ariaWriteRole(el)
      if (widgetRole) {
        const isList = widgetRole === 'listbox' || widgetRole === 'combobox'
        const res = isList ? writeAriaSelect(el, item.value) : writeAriaChoice(el)
        if (res.ok) {
          filled.push({ id: item.id, label: item.id, value: isList ? res.value : item.value || 'checked' })
        } else {
          failed.push({ id: item.id, reason: res.reason || 'The widget did not take the answer' })
        }
        continue
      }

      // A textbox that is not editable: keys typed, read back (the box written directly as before when keys do nothing)
      if (isKeyOnlyTextbox(el)) {
        const typed = item.plain || item.value
        let tRes = typeIntoKeyOnlyTextbox(el, typed)
        if (!tRes.ok) {
          writeRichText(el, item.value, item.rich)
          fireEvents(el, ['input', 'change', 'blur'])
          tRes = textboxHolds(el, typed)
        }
        if (tRes.ok) {
          filled.push({ id: item.id, label: item.id, value: item.value })
        } else {
          failed.push({ id: item.id, reason: tRes.reason || 'Text box remained empty' })
        }
        continue
      }

      if (isTextBox(el)) {
        el.focus && el.focus()
        writeRichText(el, item.value, item.rich)
        fireEvents(el, ['input', 'change', 'blur'])
        if (norm(el.textContent).length > 0) {
          filled.push({ id: item.id, label: item.id, value: item.value })
        } else {
          failed.push({ id: item.id, reason: 'Rich text box remained empty' })
        }
        continue
      }

      failed.push({ id: item.id, reason: 'Unsupported element type: ' + tag })
    } catch (e: any) {
      failed.push({ id: item.id, reason: String((e && e.message) || e) })
    }
  }

  return JSON.stringify({ filled: filled, failed: failed })
}
