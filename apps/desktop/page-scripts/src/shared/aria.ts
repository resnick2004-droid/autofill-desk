/**
 * ARIA widgets that are answer fields, told from the accessibility structure alone (roles, states,
 * id references) — never a site's classes, ids or wording. School platforms must be accessible by
 * law, so a question built from custom widgets carries these roles:
 *
 *   radio (inside a radiogroup)        → like a group of `input[type=radio]`
 *   checkbox                           → like `input[type=checkbox]`
 *   listbox with option children       → like a `select` (an `aria-multiselectable` one: each option
 *                                        like a checkbox)
 *   combobox that only opens a listbox → like a `select` with the listbox's options
 *
 * (`textbox` was already read like an editable region.) `switch` is a setting, never an answer.
 * A native control (input, select, textarea) is never read as a widget, whatever its role; neither
 * is a link, nor anything in a bar or menu of commands.
 * Used by the field extractor (reading), the writer (answering and reading back) and the eval's
 * control dump mirrors the same states.
 */
import { clean } from './text'

/** The widget roles read as answer fields (plus `switch`, recognised so it is never one). */
export const ARIA_FIELD_ROLES: { [role: string]: number } = { radio: 1, checkbox: 1, listbox: 1, combobox: 1, switch: 1 }

/** Native form controls: their own tags decide what they are, never a role on them. */
export function isNativeFormControl(el: Element | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false
  const t = el.tagName
  return t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA'
}

/** The element's role (the first token of its role attribute, lower case), '' when none. */
export function roleOf(el: Element | null | undefined): string {
  if (!el || el.nodeType !== 1 || !el.getAttribute) return ''
  return clean(el.getAttribute('role')).toLowerCase().split(' ')[0] || ''
}

/** A link (an anchor or area with an href): a click runs its href, whatever role it carries. */
export function isNativeLink(el: Element | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false
  const t = el.tagName
  return (t === 'A' || t === 'AREA') && el.hasAttribute('href')
}

/** Inside a bar or menu of commands (toolbar, menubar, menu, tablist): what sits there acts on the page. */
export function inCommandBar(el: Element): boolean {
  return Boolean(el.closest && el.closest('[role="toolbar"], [role="menubar"], [role="menu"], [role="tablist"]'))
}

/**
 * The ARIA widget role of an element that may be an answer field ('' otherwise). A native control
 * and a link keep what their tags make them: a link with the checkbox role is still a command (the
 * click gate reads it as a toggle that saves, portal/safety/persist-gate.ts), never an answer.
 */
export function ariaWidgetRole(el: Element | null | undefined): string {
  if (!el || isNativeFormControl(el) || isNativeLink(el)) return ''
  const r = roleOf(el)
  return ARIA_FIELD_ROLES[r] ? r : ''
}

/** On: a radio / checkbox with aria-checked="true", an option with aria-selected (or aria-checked) "true". */
export function ariaIsOn(el: Element | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false
  if (roleOf(el) === 'option') return el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true'
  return el.getAttribute('aria-checked') === 'true'
}

/** Disabled by its own state, a `disabled` attribute, or an ancestor's aria-disabled (inherited, ARIA 1.2). */
export function ariaDisabled(el: Element): boolean {
  if (el.hasAttribute('disabled')) return true
  return Boolean(el.closest && el.closest('[aria-disabled="true"]'))
}

/** Read-only by its own aria-readonly or its group's (radiogroup, listbox, grid …). */
export function ariaReadonly(el: Element): boolean {
  return Boolean(el.closest && el.closest('[aria-readonly="true"]'))
}

/** The element an id names, in the element's own root (document or shadow root), then its document. */
export function idRef(el: Element, id: string): Element | null {
  if (!id) return null
  try {
    const root = (el.getRootNode ? el.getRootNode() : el.ownerDocument) as Document | ShadowRoot
    const own = root && (root as Document).getElementById ? (root as Document).getElementById(id) : root && root.querySelector ? root.querySelector('#' + CSS.escape(id)) : null
    if (own) return own
    return el.ownerDocument ? el.ownerDocument.getElementById(id) : null
  } catch (e) {
    return null
  }
}

/** Elements named by an id-list attribute (aria-controls, aria-owns, aria-labelledby …), in order. */
export function idListRefs(el: Element, attr: string): Element[] {
  const out: Element[] = []
  const ids = clean(el.getAttribute(attr)).split(' ')
  for (let i = 0; i < ids.length; i++) {
    const ref = ids[i] ? idRef(el, ids[i]) : null
    if (ref && out.indexOf(ref) === -1) out.push(ref)
  }
  return out
}

/** A listbox's options: its own `option` descendants (not a nested listbox's) and the options it owns. */
export function listboxOptions(lb: Element): Element[] {
  const out: Element[] = []
  const own = lb.querySelectorAll('[role="option"]')
  for (let i = 0; i < own.length; i++) {
    if (own[i].closest('[role="listbox"]') === lb) out.push(own[i])
  }
  const owned = idListRefs(lb, 'aria-owns')
  for (let j = 0; j < owned.length; j++) {
    if (roleOf(owned[j]) === 'option' && out.indexOf(owned[j]) === -1) out.push(owned[j])
  }
  return out
}

/** The listbox a combobox opens: named by aria-controls / aria-owns (or holding one), else inside it. */
export function comboboxListbox(cb: Element): Element | null {
  const refs = idListRefs(cb, 'aria-controls').concat(idListRefs(cb, 'aria-owns'))
  for (let i = 0; i < refs.length; i++) {
    if (roleOf(refs[i]) === 'listbox') return refs[i]
    const inner = refs[i].querySelector('[role="listbox"]')
    if (inner) return inner
  }
  return cb.querySelector('[role="listbox"]')
}

/** The combobox that opens this listbox (it holds it, or names it by aria-controls / aria-owns), or null. */
export function comboboxOfListbox(lb: Element): Element | null {
  const around = lb.parentElement ? lb.parentElement.closest('[role="combobox"]') : null
  if (around && !isNativeFormControl(around)) return around
  if (!lb.id) return null
  try {
    const root = (lb.getRootNode ? lb.getRootNode() : lb.ownerDocument) as Document | ShadowRoot
    const docs: Array<Document | ShadowRoot> = [root]
    if (lb.ownerDocument && root !== lb.ownerDocument) docs.push(lb.ownerDocument)
    const id = CSS.escape(lb.id)
    for (let i = 0; i < docs.length; i++) {
      const c = docs[i].querySelector('[role="combobox"][aria-controls~="' + id + '"], [role="combobox"][aria-owns~="' + id + '"]')
      if (c) return c
    }
  } catch (e) {}
  return null
}

/** A combobox the student types into (it is, or holds, an editable field): a text field, not a list choice. */
export function comboboxIsEditable(cb: Element): boolean {
  if ((cb as HTMLElement).isContentEditable) return true
  return Boolean(cb.querySelector && cb.querySelector('input:not([type="hidden"]), textarea, [contenteditable="true"], [contenteditable=""]'))
}

/** Plain accessible name of a widget part: aria-label, aria-labelledby, else its text (used by the writer). */
export function plainName(el: Element): string {
  const al = clean(el.getAttribute('aria-label'))
  if (al) return al
  const lb = idListRefs(el, 'aria-labelledby')
  if (lb.length) {
    const t = clean(
      lb
        .map(function (r) {
          return r.textContent || ''
        })
        .join(' ')
    )
    if (t) return t
  }
  return clean((el as HTMLElement).innerText || el.textContent)
}

/** What a select-only combobox shows: its text without the listbox it holds, else aria-valuetext. */
export function comboboxShown(cb: Element, listbox: Element | null): string {
  let t = ''
  const walk = function (n: Node): void {
    if (n === listbox) return
    if (n.nodeType === 3) {
      t += n.nodeValue || ''
      return
    }
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c)
  }
  walk(cb)
  return clean(t) || clean(cb.getAttribute('aria-valuetext'))
}

// ── A native input paired with a styled widget ──────────────────────────────────────────────

/**
 * The native radio / checkbox that stands for the same answer as a `radio` / `checkbox` widget:
 * one inside the widget, the control of the label that holds the widget, or the widget's adjacent
 * sibling. Null when there is none.
 */
export function pairedNativeInput(w: Element): HTMLInputElement | null {
  const role = roleOf(w)
  if ((role !== 'radio' && role !== 'checkbox') || isNativeFormControl(w)) return null
  const sel = 'input[type="' + role + '"]'
  const inner = w.querySelector(sel) as HTMLInputElement | null
  if (inner) return inner
  const lab = w.closest('label') as HTMLLabelElement | null
  if (lab) {
    const ctl = lab.control as HTMLInputElement | null
    if (ctl && ctl.matches && ctl.matches(sel)) return ctl
    const held = lab.querySelector(sel) as HTMLInputElement | null
    if (held && !held.parentElement!.closest('[role="' + role + '"]')) return held
  }
  const sibs = [w.previousElementSibling, w.nextElementSibling]
  for (let i = 0; i < sibs.length; i++) {
    const s = sibs[i]
    if (s && s.matches && s.matches(sel)) return s as HTMLInputElement
  }
  return null
}

/** The widget a native radio / checkbox is paired with (the inverse of pairedNativeInput), or null. */
export function pairedWidget(input: Element): Element | null {
  if (input.tagName !== 'INPUT') return null
  const type = String((input as HTMLInputElement).type || '').toLowerCase()
  if (type !== 'radio' && type !== 'checkbox') return null
  const sel = '[role="' + type + '"]'
  const cands: Element[] = []
  const around = input.parentElement ? input.parentElement.closest(sel) : null
  if (around) cands.push(around)
  const lab = (input.closest('label') || ((input as HTMLInputElement).labels && (input as HTMLInputElement).labels![0])) as Element | null
  if (lab) {
    const ws = lab.querySelectorAll(sel)
    for (let i = 0; i < ws.length; i++) cands.push(ws[i])
  }
  const sibs = [input.previousElementSibling, input.nextElementSibling]
  for (let j = 0; j < sibs.length; j++) if (sibs[j] && sibs[j]!.matches(sel)) cands.push(sibs[j]!)
  for (let k = 0; k < cands.length; k++) {
    if (!isNativeFormControl(cands[k]) && pairedNativeInput(cands[k]) === input) return cands[k]
  }
  return null
}

/**
 * The rule for a native input paired with a widget: the native input is the control a click reaches
 * when it is itself shown at a clickable size — not hidden (hidden, aria-hidden, display, visibility,
 * opacity 0), taking pointer events, wider and taller than 2 px and not clipped away. Otherwise the
 * widget is what the student clicks, and the native input is never reported.
 */
export function nativeIsClickable(n: Element): boolean {
  const e = n as HTMLElement
  if (e.hidden || e.getAttribute('aria-hidden') === 'true') return false
  const win = e.ownerDocument && e.ownerDocument.defaultView
  const cs = win && win.getComputedStyle ? win.getComputedStyle(e) : null
  if (cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || cs.pointerEvents === 'none') return false
    if (/rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)|rect\(\s*1px[ ,]+1px[ ,]+1px[ ,]+1px\s*\)/.test(String(cs.clip || ''))) return false
    if (/inset\(\s*(50%|100%)/.test(String(cs.clipPath || ''))) return false
  }
  const r = e.getBoundingClientRect ? e.getBoundingClientRect() : null
  if (r && (r.width <= 2 || r.height <= 2)) return false
  return true
}

/** A native radio / checkbox that a widget stands for (the widget is reported, the input never is). */
export function nativeOwnedByWidget(input: Element): boolean {
  const w = pairedWidget(input)
  return Boolean(w) && !nativeIsClickable(input)
}
