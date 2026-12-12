/**
 * The writer's page helpers: find a stamped control (document, open shadow roots, same-origin
 * frames), set a value through the native setter (React / Vue / Angular controlled inputs see it),
 * dispatch the events a typing student would cause, and match a dropdown option.
 */
import { AF_ID_ATTR, AF_WRITTEN_ATTR } from '../shared/attributes'

/** One answer as the app sends it (DomAnswerAction, browser/types.ts), with the markup read in Node. */
export interface WriterItem {
  id: string
  action: string
  value: any
  /** Rich-text blocks (format/markup.ts MarkupBlock), present only when the text has formatting */
  rich?: any[]
  /** The plain text the typing animation shows, with `rich` */
  plain?: string
}

/** A radio group's chosen option id (e.g. "af_5_2" or "f1_af_5_2"), as the field extractor stamps it. */
const OPTION_ID_RE = /^(?:[a-zA-Z0-9]+_)?af_\d+_\d+$/

export function norm(s: unknown): string {
  return String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function findById(root: any, id: any): any {
  // An id that is not text (a number, nothing) names no element; it must not stop the other answers
  const sel = '[' + AF_ID_ATTR + '="' + String(id == null ? '' : id).replace(/"/g, '\\"') + '"]'
  const found = root.querySelector ? root.querySelector(sel) : null
  if (found) return found
  // Search open shadow roots and same-origin frames
  const all = root.querySelectorAll ? root.querySelectorAll('*') : []
  for (let i = 0; i < all.length; i++) {
    const el = all[i]
    if (el.shadowRoot) {
      const sr = findById(el.shadowRoot, id)
      if (sr) return sr
    }
    if (el.tagName === 'IFRAME') {
      try {
        if (el.contentDocument) {
          const fr = findById(el.contentDocument, id)
          if (fr) return fr
        }
      } catch (e) {}
    }
  }
  return null
}

/** For a radio group the chosen option id comes in `value`; otherwise the control is `id`. */
export function resolveTargetId(item: WriterItem): any {
  return item.action === 'check' && item.value && OPTION_ID_RE.test(item.value) ? item.value : item.id
}

export function setNativeValue(el: any, value: any): void {
  // Marks text the app wrote: a tab holding it unsaved is never navigated away (page-dialog guard)
  try {
    el.setAttribute(AF_WRITTEN_ATTR, '1')
  } catch (e) {}
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const proto =
    el.tagName === 'TEXTAREA'
      ? win.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  if (desc && typeof desc.set === 'function') {
    desc.set.call(el, value)
  } else {
    el.value = value
  }
}

export function fireEvents(el: any, types: string[]): void {
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  for (let i = 0; i < types.length; i++) {
    const t = types[i]
    let ev
    if (t === 'keydown' || t === 'keypress' || t === 'keyup') {
      ev =
        typeof win.KeyboardEvent === 'function'
          ? new win.KeyboardEvent(t, { bubbles: true, cancelable: true, key: '0' })
          : new win.Event(t, { bubbles: true, cancelable: true })
    } else if (t === 'input' && typeof win.InputEvent === 'function') {
      ev = new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' })
    } else {
      ev = new win.Event(t, { bubbles: true, cancelable: true })
    }
    el.dispatchEvent(ev)
  }
}

export function fireMouse(el: any, type: string): void {
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const ev =
    typeof win.MouseEvent === 'function'
      ? new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win })
      : new win.Event(type, { bubbles: true, cancelable: true })
  el.dispatchEvent(ev)
}

export function writeChoiceControl(el: any): void {
  el.focus && el.focus()
  fireMouse(el, 'pointerdown')
  fireMouse(el, 'mousedown')
  fireMouse(el, 'pointerup')
  fireMouse(el, 'mouseup')
  if (!el.checked) {
    el.click()
    if (!el.checked) {
      el.checked = true
    }
  }
  fireEvents(el, ['input', 'change', 'focusout', 'blur'])
  if (el.form) {
    try {
      fireEvents(el.form, ['change'])
    } catch (e) {}
  }
}

export function writeTextControl(el: any, value: any, isFinal: boolean): void {
  try {
    el.setAttribute(AF_WRITTEN_ATTR, '1')
  } catch (e) {}
  el.focus && el.focus()
  if (isFinal) {
    try {
      el.click && el.click()
    } catch (e) {}
    try {
      if (typeof el.select === 'function') el.select()
    } catch (e) {}
    let usedExec = false
    try {
      if (el.ownerDocument && typeof el.ownerDocument.execCommand === 'function') {
        usedExec = el.ownerDocument.execCommand('insertText', false, value)
      }
    } catch (e) {}
    if (!usedExec || String(el.value || '') !== String(value)) {
      setNativeValue(el, value)
    }
    fireEvents(el, ['keydown', 'keypress', 'input', 'keyup', 'change', 'focusout', 'blur'])
  } else {
    setNativeValue(el, value)
    fireEvents(el, ['keydown', 'input', 'keyup'])
  }
}

/**
 * The dropdown option for a value: same value or same text, then same value ignoring case and
 * spaces, then one text containing the other. `opts` is the select's options as an array.
 */
export function matchOption(el: any, value: any): { opts: any[]; match: any } {
  const targetNorm = norm(value)
  const opts: any[] = Array.from(el.options || [])
  const match =
    opts.find(function (o) {
      return o.value === value || norm(o.textContent) === targetNorm
    }) ||
    opts.find(function (o) {
      return norm(o.value) === targetNorm
    }) ||
    opts.find(function (o) {
      return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1
    })
  return { opts: opts, match: match }
}

/** A rich-text box: an editable region or an element with the textbox role. */
export function isTextBox(el: any): boolean {
  return el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox'
}
