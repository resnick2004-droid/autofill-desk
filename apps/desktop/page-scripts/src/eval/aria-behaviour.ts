/**
 * Eval only (eval/case-pages.ts `ARIA_WIDGET_BEHAVIOUR`): in a saved page no script runs, so its ARIA
 * widgets would ignore every click — live, the page's own scripts made them respond. This gives each
 * widget the standard behaviour of the ARIA authoring practices, the way DEFINE_CUSTOM_ELEMENTS gives
 * custom elements their definitions: a click (or Space) on a radio checks it and unchecks the rest
 * of its group; on a checkbox toggles it (a mixed one is left alone); on an option selects it (toggles
 * it in a multiselectable listbox) and, in a combobox's list, shows it in the combobox and closes
 * the list; on a combobox opens or closes its list. Disabled and read-only widgets do nothing.
 * Nothing is clicked or changed by this script itself; it only listens.
 */
import { ariaDisabled, ariaIsOn, ariaReadonly, comboboxListbox, comboboxOfListbox, isNativeFormControl, plainName, roleOf } from '../shared/aria'

const ACTIVE: { [role: string]: number } = { radio: 1, checkbox: 1, option: 1, combobox: 1 }

function widgetOf(e: Event): Element | null {
  const path = e.composedPath ? e.composedPath() : [e.target]
  for (let i = 0; i < path.length; i++) {
    const n = path[i] as Element
    if (!n || n.nodeType !== 1 || !n.getAttribute) continue
    if (ACTIVE[roleOf(n)] && !isNativeFormControl(n)) return n
  }
  return null
}

function setOn(el: Element, on: boolean): void {
  el.setAttribute(roleOf(el) === 'option' ? 'aria-selected' : 'aria-checked', on ? 'true' : 'false')
}

function showList(lb: Element | null, on: boolean): void {
  if (!lb) return
  const h = lb as HTMLElement
  if (on) {
    h.removeAttribute('hidden')
    if (h.style && h.style.display === 'none') h.style.display = ''
  } else {
    h.setAttribute('hidden', '')
  }
}

/** The combobox shows the chosen option's name (its own text, the list it holds kept). */
function showChoice(cb: Element, lb: Element | null, name: string): void {
  if (lb && cb.contains(lb)) {
    const kids = Array.prototype.slice.call(cb.childNodes) as Node[]
    for (let i = 0; i < kids.length; i++) if (kids[i] !== lb) cb.removeChild(kids[i])
    cb.insertBefore(cb.ownerDocument!.createTextNode(name), lb)
  } else {
    cb.textContent = name
  }
}

function act(w: Element): void {
  if (ariaDisabled(w) || ariaReadonly(w)) return
  const r = roleOf(w)
  if (r === 'radio') {
    const group = w.closest('[role="radiogroup"]') || w.parentElement
    const radios = group ? group.querySelectorAll('[role="radio"]') : []
    for (let i = 0; i < radios.length; i++) setOn(radios[i], radios[i] === w)
    setOn(w, true)
    return
  }
  if (r === 'checkbox') {
    if (w.getAttribute('aria-checked') !== 'mixed') setOn(w, !ariaIsOn(w))
    return
  }
  if (r === 'option') {
    const lb = w.closest('[role="listbox"]')
    if (!lb) return
    if (lb.getAttribute('aria-multiselectable') === 'true') {
      setOn(w, !ariaIsOn(w))
      return
    }
    const opts = lb.querySelectorAll('[role="option"]')
    for (let j = 0; j < opts.length; j++) setOn(opts[j], opts[j] === w)
    const cb = comboboxOfListbox(lb)
    if (cb) {
      showChoice(cb, lb, plainName(w))
      cb.setAttribute('aria-expanded', 'false')
      showList(lb, false)
    }
    return
  }
  if (r === 'combobox') {
    const open = w.getAttribute('aria-expanded') !== 'true'
    w.setAttribute('aria-expanded', open ? 'true' : 'false')
    showList(comboboxListbox(w), open)
  }
}

export function run(): void {
  document.addEventListener('click', function (e) {
    const w = widgetOf(e)
    if (w) act(w)
  })
  document.addEventListener('keydown', function (e) {
    if (e.key !== ' ') return
    const w = widgetOf(e)
    if (w && roleOf(w) !== 'combobox') act(w)
  })
}
