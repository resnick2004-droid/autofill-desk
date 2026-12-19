/**
 * Eval only: every form control in document order (shadow roots and same-origin frames included), as
 * JSON (electron/.../eval/delivery-observe.ts `CONTROL_DUMP_SCRIPT`, parsed by `parseControlDump`).
 * Controls are keyed by their position in this fixed walk (`k0`, `k1`, …). Reads only.
 *
 * `within`: the key of the control whose widget this one is part of — the nearest dumped control
 * that contains it, or one that names it (or an element holding it) by `aria-controls`, `aria-owns`
 * or `aria-activedescendant` (a combobox's list kept elsewhere in the page). Structure only.
 */
import { AF_ID_ATTR } from '../shared/attributes'

interface DumpedControl {
  key: string
  afId: string
  tag: string
  type: string
  label: string
  value: string
  checked: boolean
  selected: string
  within?: string
}

interface AriaControl {
  tag?: string
  type: string
  checked: boolean
  value: string
  selected: string
  label: string
}

const SKIP: Record<string, number> = { hidden: 1, submit: 1, button: 1, image: 1, reset: 1, file: 1, password: 1 }

function clean(t: unknown): string {
  return String(t || '').replace(/\s+/g, ' ').trim()
}

function labelOf(el: any): string {
  let t = el.getAttribute('aria-label') || ''
  if (!t && el.labels && el.labels.length) t = el.labels[0].innerText || el.labels[0].textContent || ''
  if (!t && el.closest) {
    const l = el.closest('label')
    if (l) t = l.innerText || l.textContent || ''
  }
  if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || ''
  return clean(t).slice(0, 160)
}

function roleOf(el: any): string {
  return clean(el.getAttribute('role')).toLowerCase().split(' ')[0]
}

function ariaOn(el: any): boolean {
  return roleOf(el) === 'option'
    ? el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true'
    : el.getAttribute('aria-checked') === 'true'
}

function idRefs(el: any, attr: string): any[] {
  const out: any[] = []
  const ids = clean(el.getAttribute(attr)).split(' ')
  const rt = el.getRootNode ? el.getRootNode() : document
  for (let i = 0; i < ids.length; i++) {
    if (!ids[i]) continue
    const r = (rt.getElementById ? rt.getElementById(ids[i]) : null) || el.ownerDocument.getElementById(ids[i])
    if (r) out.push(r)
  }
  return out
}

function options(lb: any): any[] {
  const out: any[] = []
  const all = lb.querySelectorAll('[role="option"]')
  for (let i = 0; i < all.length; i++) if (all[i].closest('[role="listbox"]') === lb) out.push(all[i])
  return out
}

function listboxOf(cb: any): any {
  const refs = idRefs(cb, 'aria-controls').concat(idRefs(cb, 'aria-owns'))
  for (let i = 0; i < refs.length; i++) {
    if (roleOf(refs[i]) === 'listbox') return refs[i]
    const inner = refs[i].querySelector('[role="listbox"]')
    if (inner) return inner
  }
  return cb.querySelector('[role="listbox"]')
}

function nameOf(el: any): string {
  return clean(el.getAttribute('aria-label') || el.innerText || el.textContent).slice(0, 160)
}

function shownOf(cb: any, lb: any): string {
  let t = ''
  ;(function w(n: any): void {
    if (n === lb) return
    if (n.nodeType === 3) {
      t += n.nodeValue
      return
    }
    for (let c = n.firstChild; c; c = c.nextSibling) w(c)
  })(cb)
  return clean(t)
}

// ARIA widgets that are answer fields (shared/aria.ts): radios / checkboxes (and the options of a
// multiselectable listbox) as choices, a single-choice listbox / select-only combobox as a select
// (tag "select", its chosen option's name), a textbox that is not editable as text
function ariaControl(el: any): AriaControl | null {
  const role = roleOf(el)
  if (role === 'radio' || role === 'checkbox') return { type: role, checked: ariaOn(el), value: '', selected: '', label: nameOf(el) }
  if (role === 'option') {
    const olb = el.closest('[role="listbox"]')
    if (olb && olb.getAttribute('aria-multiselectable') === 'true') return { type: 'checkbox', checked: ariaOn(el), value: '', selected: '', label: nameOf(el) }
    return null
  }
  if (role === 'listbox') {
    if (el.getAttribute('aria-multiselectable') === 'true' || (el.parentElement && el.parentElement.closest('[role="combobox"]'))) return null
    const sel = options(el).filter(ariaOn).map(nameOf).join('; ')
    return { tag: 'select', type: 'listbox', checked: false, value: sel, selected: sel, label: '' }
  }
  if (role === 'combobox') {
    if (el.isContentEditable || el.querySelector('input:not([type="hidden"]), textarea, [contenteditable="true"], [contenteditable=""]')) return null
    const lb = listboxOf(el)
    const chosen = lb ? options(lb).filter(ariaOn).map(nameOf).join('; ') : ''
    const shown = chosen || shownOf(el, lb)
    return { tag: 'select', type: 'combobox', checked: false, value: shown, selected: shown, label: '' }
  }
  if (role === 'textbox' && !el.isContentEditable)
    return { type: 'textbox', checked: false, value: String(el.innerText || el.textContent || ''), selected: '', label: '' }
  return null
}

export function controlDump(): string {
  const out: DumpedControl[] = []
  const els: any[] = []
  let n = 0
  function visit(root: any): void {
    const all = root.querySelectorAll('*')
    for (let j = 0; j < all.length; j++) {
      const el = all[j]
      const tag = el.tagName
      const type = tag === 'INPUT' ? String(el.type || 'text').toLowerCase() : ''
      const ce = el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)
      const isControl = (tag === 'INPUT' && !SKIP[type]) || tag === 'TEXTAREA' || tag === 'SELECT' || (ce && tag !== 'INPUT' && tag !== 'TEXTAREA')
      const aria = !isControl && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && el.hasAttribute('role') ? ariaControl(el) : null
      if (aria) {
        els.push(el)
        out.push({
          key: 'k' + n++,
          afId: el.getAttribute(AF_ID_ATTR) || '',
          tag: aria.tag || tag.toLowerCase(),
          type: aria.type,
          label: aria.label || labelOf(el),
          value: aria.value,
          checked: aria.checked,
          selected: aria.selected
        })
      }
      if (isControl) {
        els.push(el)
        const key = 'k' + n++
        let value = ''
        let selected = ''
        if (tag === 'SELECT') {
          value = String(el.value || '')
          selected = el.selectedIndex >= 0 && el.options[el.selectedIndex] ? clean(el.options[el.selectedIndex].text) : ''
        } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
          value = String(el.value || '')
        } else {
          value = String(el.innerText || el.textContent || '')
        }
        out.push({
          key: key,
          afId: el.getAttribute(AF_ID_ATTR) || '',
          tag: tag.toLowerCase(),
          type: type || (ce ? 'contenteditable' : tag.toLowerCase()),
          label: labelOf(el),
          value: value,
          checked: Boolean(el.checked),
          selected: selected
        })
      }
      if (el.shadowRoot) visit(el.shadowRoot)
      if (tag === 'IFRAME' || tag === 'FRAME') {
        try {
          if (el.contentDocument) visit(el.contentDocument)
        } catch (e) {}
      }
    }
  }
  visit(document)
  markWithin(out, els)
  return JSON.stringify(out)
}

/** Sets `within` on each control that is part of another dumped control's widget (see the header). */
function markWithin(out: DumpedControl[], els: any[]): void {
  const keyOf = new Map<any, string>()
  for (let i = 0; i < els.length; i++) keyOf.set(els[i], out[i].key)
  // Contained: the nearest dumped ancestor (open shadow roots crossed to their host)
  for (let i = 0; i < els.length; i++) {
    let p: any = els[i].parentElement || (els[i].getRootNode && els[i].getRootNode().host) || null
    while (p) {
      const k = keyOf.get(p)
      if (k) {
        out[i].within = k
        break
      }
      p = p.parentElement || (p.getRootNode && p.getRootNode().host) || null
    }
  }
  // Named: what a control points at by aria-controls / aria-owns / aria-activedescendant, and every
  // dumped control inside it
  for (let i = 0; i < els.length; i++) {
    const refs = idRefs(els[i], 'aria-controls').concat(idRefs(els[i], 'aria-owns'), idRefs(els[i], 'aria-activedescendant'))
    for (let r = 0; r < refs.length; r++) {
      for (let j = 0; j < els.length; j++) {
        if (j === i || out[j].within) continue
        if (els[j] === refs[r] || (refs[r].contains && refs[r].contains(els[j]))) out[j].within = out[i].key
      }
    }
  }
}
