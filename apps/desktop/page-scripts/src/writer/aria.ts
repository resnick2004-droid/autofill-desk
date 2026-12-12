/**
 * Answering ARIA widgets the way a person does (shared/aria.ts says which roles): a real pointer
 * sequence and click on the radio / checkbox / option, a collapsed combobox opened first and its
 * option chosen, keys typed into a `textbox` that is not editable — then the state is READ BACK
 * (aria-checked, aria-selected, the combobox's shown value). The click alone never counts. A widget
 * that only answers the keyboard gets one keyboard fallback per the ARIA authoring practices (Space;
 * Home / arrows in a list); if that changes nothing either, the item fails.
 *
 * Enter is the one key a page may read as "send": it is pressed only where the widget itself says
 * it is taking keys for a choice or a line break — a combobox whose list is open (Enter accepts the
 * option), a textbox that declares `aria-multiline` (Enter is a new line). Never on a radio, a
 * checkbox, an option or a plain listbox, and never in a single-line textbox (a line break in the
 * answer is typed there as a space).
 */
import { AF_WRITTEN_ATTR } from '../shared/attributes'
import {
  ariaIsOn,
  comboboxListbox,
  comboboxShown,
  isNativeFormControl,
  listboxOptions,
  pairedNativeInput,
  plainName,
  roleOf
} from '../shared/aria'
import { fireEvents, norm } from './dom'

export interface AriaWriteResult {
  ok: boolean
  /** What the widget shows now (the option's name, the typed text) */
  value: string
  reason?: string
}

/** The roles the writer answers by these paths ('' for a native control or any other element). */
export function ariaWriteRole(el: any): string {
  if (!el || isNativeFormControl(el)) return ''
  const r = roleOf(el)
  return r === 'radio' || r === 'checkbox' || r === 'option' || r === 'listbox' || r === 'combobox' ? r : ''
}

/** A `textbox` widget that is not an editable region (keys are its only way in). */
export function isKeyOnlyTextbox(el: any): boolean {
  return Boolean(el) && !isNativeFormControl(el) && roleOf(el) === 'textbox' && !el.isContentEditable
}

function firePointer(el: any, type: string): void {
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  let x = 0
  let y = 0
  try {
    const r = el.getBoundingClientRect()
    x = r.left + r.width / 2
    y = r.top + r.height / 2
  } catch (e) {}
  const down = type === 'pointerdown' || type === 'mousedown'
  const init: any = { bubbles: true, cancelable: true, composed: true, view: win, clientX: x, clientY: y, button: 0, buttons: down ? 1 : 0 }
  let ev: any
  if (type.indexOf('pointer') === 0 && typeof win.PointerEvent === 'function') {
    init.pointerId = 1
    init.pointerType = 'mouse'
    init.isPrimary = true
    ev = new win.PointerEvent(type, init)
  } else if (typeof win.MouseEvent === 'function') {
    ev = new win.MouseEvent(type, init)
  } else {
    ev = new win.Event(type, { bubbles: true, cancelable: true })
  }
  el.dispatchEvent(ev)
}

/** pointerdown, mousedown, focus, pointerup, mouseup, click — what a mouse click does. */
export function personClick(el: any): void {
  firePointer(el, 'pointerdown')
  firePointer(el, 'mousedown')
  try {
    el.focus && el.focus()
  } catch (e) {}
  firePointer(el, 'pointerup')
  firePointer(el, 'mouseup')
  el.click()
}

const KEY_CODES: { [key: string]: [string, number] } = {
  ' ': ['Space', 32],
  Enter: ['Enter', 13],
  Escape: ['Escape', 27],
  Home: ['Home', 36],
  ArrowDown: ['ArrowDown', 40],
  ArrowUp: ['ArrowUp', 38]
}

/** keydown (keypress for a character or Enter), keyup on the element. */
export function pressKey(el: any, key: string): void {
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const known = KEY_CODES[key]
  const code = known ? known[0] : key.length === 1 ? 'Key' + key.toUpperCase() : key
  const keyCode = known ? known[1] : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0
  const mk = function (type: string): any {
    const init: any = { bubbles: true, cancelable: true, composed: true, key: key, code: code, keyCode: keyCode, which: keyCode }
    if (type === 'keypress') init.charCode = key.length === 1 ? key.charCodeAt(0) : keyCode
    return typeof win.KeyboardEvent === 'function' ? new win.KeyboardEvent(type, init) : new win.Event(type, { bubbles: true, cancelable: true })
  }
  el.dispatchEvent(mk('keydown'))
  if (key.length === 1 || key === 'Enter') el.dispatchEvent(mk('keypress'))
  el.dispatchEvent(mk('keyup'))
}

function focusOf(el: any): any {
  try {
    el.focus && el.focus()
  } catch (e) {}
  const doc = el.ownerDocument
  const active = doc && doc.activeElement
  // Keys go where focus is: the widget, or what it moved focus to inside itself
  return active && active !== doc.body && (active === el || el.contains(active)) ? active : el
}

function stateText(el: any): string {
  const r = roleOf(el)
  return r === 'option' ? 'aria-selected' : 'aria-checked'
}

/** A radio, checkbox or (multiselectable list's) option, turned on and read back. */
export function writeAriaChoice(el: any): AriaWriteResult {
  const name = plainName(el)
  if (ariaIsOn(el)) return { ok: true, value: name }
  personClick(el)
  if (ariaIsOn(el)) return { ok: true, value: name }
  // A native input the widget stands for (shared/aria.ts): its own click may be what moves the widget
  const n = pairedNativeInput(el)
  if (n && !n.checked) {
    n.click()
    if (ariaIsOn(el)) return { ok: true, value: name }
  }
  // Keyboard fallback: Space on the focused widget
  const target = focusOf(el)
  pressKey(target, ' ')
  if (ariaIsOn(el)) return { ok: true, value: name }
  return { ok: false, value: '', reason: 'The ' + roleOf(el) + ' did not take the answer (' + stateText(el) + ' is not "true" after a click and Space)' }
}

/** The option matching a value: same name, then same name ignoring case and spaces, then one name containing the other. */
export function matchAriaOption(options: any[], value: any): number {
  const target = norm(value)
  if (!target) return -1
  const names = options.map(function (o) {
    return norm(plainName(o))
  })
  for (let i = 0; i < names.length; i++) if (names[i] === target) return i
  for (let j = 0; j < names.length; j++) if (names[j] && (names[j].indexOf(target) !== -1 || target.indexOf(names[j]) !== -1)) return j
  return -1
}

/** A listbox's or select-only combobox's option, chosen and read back. */
export function writeAriaSelect(el: any, value: any): AriaWriteResult {
  const isCombo = roleOf(el) === 'combobox'
  let listbox: any = isCombo ? comboboxListbox(el) : el
  const expanded = function (): boolean {
    return el.getAttribute('aria-expanded') === 'true'
  }
  // A collapsed combobox is opened first (its list may only be built then)
  let opened = false
  if (isCombo && !expanded()) {
    personClick(el)
    opened = true
    listbox = comboboxListbox(el)
  }
  const options: any[] = listbox ? listboxOptions(listbox) : []
  const idx = matchAriaOption(options, value)
  if (idx < 0) {
    if (opened && expanded()) pressKey(focusOf(el), 'Escape')
    return { ok: false, value: '', reason: options.length ? 'Option "' + value + '" not found in the list' : 'The list did not show its options' }
  }
  const opt = options[idx]
  const name = plainName(opt)
  const taken = function (): boolean {
    if (isCombo) {
      const shown = norm(comboboxShown(el, comboboxListbox(el)))
      if (shown && (shown === norm(name) || shown.indexOf(norm(name)) !== -1)) return true
      return ariaIsOn(opt) && !expanded()
    }
    return ariaIsOn(opt)
  }
  if (!taken()) personClick(opt)
  if (taken()) return { ok: true, value: name }
  // Keyboard fallback: focus the widget, open a collapsed combobox, Home, ArrowDown to the option;
  // then Space in a listbox, Enter in a combobox whose list is open (see the note on Enter above)
  const target = focusOf(el)
  if (isCombo && !expanded()) pressKey(target, 'ArrowDown')
  pressKey(target, 'Home')
  for (let k = 0; k < idx; k++) pressKey(target, 'ArrowDown')
  if (!taken() && !isCombo) pressKey(target, ' ')
  if (!taken() && isCombo && expanded()) pressKey(target, 'Enter')
  if (taken()) return { ok: true, value: name }
  if (isCombo && expanded()) pressKey(target, 'Escape')
  return { ok: false, value: '', reason: 'The ' + (isCombo ? 'combobox' : 'listbox') + ' did not take "' + name + '" (read back after a click and the keyboard)' }
}

/** What a widget holds now, for the verify script. */
export function readAria(el: any): AriaWriteResult {
  const r = roleOf(el)
  if (r === 'radio' || r === 'checkbox' || r === 'option') {
    const on = ariaIsOn(el)
    return { ok: on, value: on ? plainName(el) : '', reason: on ? undefined : 'Did not stay checked' }
  }
  const listbox = r === 'combobox' ? comboboxListbox(el) : el
  const options: any[] = listbox ? listboxOptions(listbox) : []
  const sel = options.filter(ariaIsOn)
  if (sel.length) return { ok: true, value: sel.map(plainName).join('; ') }
  const shown = r === 'combobox' ? comboboxShown(el, listbox) : ''
  if (shown && matchAriaOption(options, shown) >= 0) return { ok: true, value: shown }
  return { ok: false, value: '', reason: 'Nothing selected' }
}

/** Text typed key by key into a `textbox` that is not editable, read back from what it shows. */
export function typeIntoKeyOnlyTextbox(el: any, value: any): AriaWriteResult {
  // A line break is typed as Enter only where the box says it holds several lines (note on Enter above)
  const multiline = String(el.getAttribute('aria-multiline') || '').toLowerCase() === 'true'
  const text = multiline ? String(value == null ? '' : value) : String(value == null ? '' : value).replace(/\s*\n+\s*/g, ' ')
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  try {
    el.setAttribute(AF_WRITTEN_ATTR, '1')
  } catch (e) {}
  const target = focusOf(el)
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i) === '\n' ? 'Enter' : text.charAt(i)
    const init: any = { bubbles: true, cancelable: true, composed: true, inputType: ch === 'Enter' ? 'insertLineBreak' : 'insertText', data: ch === 'Enter' ? null : ch }
    const kd = typeof win.KeyboardEvent === 'function' ? new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, key: ch }) : null
    const go = kd ? target.dispatchEvent(kd) : true
    if (ch.length === 1 && typeof win.KeyboardEvent === 'function') {
      target.dispatchEvent(new win.KeyboardEvent('keypress', { bubbles: true, cancelable: true, composed: true, key: ch, charCode: ch.charCodeAt(0) } as any))
    }
    if (go && typeof win.InputEvent === 'function') {
      target.dispatchEvent(new win.InputEvent('beforeinput', init))
      target.dispatchEvent(new win.InputEvent('input', init))
    }
    if (typeof win.KeyboardEvent === 'function') target.dispatchEvent(new win.KeyboardEvent('keyup', { bubbles: true, cancelable: true, composed: true, key: ch }))
  }
  fireEvents(el, ['change'])
  return textboxHolds(el, text)
}

/** Whether a textbox shows the text (its first 60 characters, spaces and case aside). */
export function textboxHolds(el: any, text: string): AriaWriteResult {
  const shown = String(el.innerText || el.textContent || '')
  const want = norm(text).slice(0, 60)
  const ok = Boolean(want) && norm(shown).indexOf(want) !== -1
  return { ok: ok, value: ok ? shown : '', reason: ok ? undefined : 'The text box did not show the typed text' }
}
