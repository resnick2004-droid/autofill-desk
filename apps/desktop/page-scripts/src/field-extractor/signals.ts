/** Structural facts about a control: sensitivity, payment, and the signals that keep non-answer controls out. */
import { isNativeFormControl, roleOf } from '../shared/aria'
import { afPayAttrs, afPayIsField } from '../shared/payment'
import { clean } from '../shared/text'
import { SENSITIVE_RE } from './constants'
import type { AnsweredControl, ControlSignals, ExtractorContext, FieldOption } from './context'

type FormControl = HTMLInputElement

/** Counts a control already answered and keeps what it is (first 60). */
export function noteAnswered(
  ctx: ExtractorContext,
  el: Element | null,
  kind: string,
  label: unknown,
  value: unknown,
  options?: FieldOption[]
): void {
  ctx.alreadyAnswered++
  if (ctx.answeredControls.length >= 60) return
  const d: AnsweredControl = { kind: kind, label: String(label || '').slice(0, 160), value: String(value || '').slice(0, 80) }
  try {
    if (el) d.signals = controlSignals(el)
  } catch (e) {}
  if (el && (el as FormControl).placeholder) d.placeholder = clean((el as FormControl).placeholder).slice(0, 80)
  if (options) d.options = options
  ctx.answeredControls.push(d)
}

/** Never offered as an answer field: password / hidden / file / button inputs, payment fields, sensitive names. */
export function isSensitive(ctx: ExtractorContext, el: Element, label: string): boolean {
  const input = el as FormControl
  if (el.tagName === 'INPUT') {
    const t = (input.type || 'text').toLowerCase()
    if (t === 'password' || t === 'hidden' || t === 'file' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return true
  }
  // A textbox widget (not a native field) is a payment field by the same attribute test
  if (afPayIsField(el) || (roleOf(el) === 'textbox' && !isNativeFormControl(el) && afPayAttrs(el))) {
    ctx.paymentFieldCount++
    return true
  }
  const sig = [input.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('aria-label'), label].join(' ')
  return SENSITIVE_RE.test(sig)
}

// Structural facts used (outside the page) to keep non-answer controls out of answer slots:
// portal/safety/non-answer-controls.ts. Roles, input types and ARIA labels only — never site markup.
export function controlSignals(el: Element): ControlSignals {
  const s: ControlSignals = {}
  try {
    if (el.tagName === 'INPUT') s.inputType = String((el as FormControl).type || 'text').toLowerCase()
    if (el.getAttribute('name')) s.name = String(el.getAttribute('name')).slice(0, 60)
    const ac = el.getAttribute('autocomplete')
    if (ac) s.autocomplete = String(ac).slice(0, 40)
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null
    const win = el.ownerDocument && el.ownerDocument.defaultView
    const cs = win && win.getComputedStyle ? win.getComputedStyle(el) : null
    const clipped = Boolean(
      cs &&
        (/rect\(\s*(0|1)px[ ,]+(0|1)px[ ,]+(0|1)px[ ,]+(0|1)px\s*\)|rect\(\s*0[ ,]+0[ ,]+0[ ,]+0\s*\)/.test(String(cs.clip || '')) ||
          /inset\(\s*(50%|100%)/.test(String(cs.clipPath || '')))
    )
    if (r && (r.width <= 2 || r.height <= 2 || r.right < -200 || r.bottom < -200)) s.visuallyHidden = true
    if (clipped) s.visuallyHidden = true
    let cur: Element | null = el
    for (let d = 0; d < 14 && cur; d++) {
      let next: Element | null = cur.parentElement
      if (!next && cur.getRootNode) {
        const rn = cur.getRootNode() as ShadowRoot
        next = rn && rn.host ? rn.host : null
      }
      cur = next
      if (!cur || cur.nodeType !== 1) break
      const role = (cur.getAttribute('role') || '').toLowerCase()
      if (role === 'search' || cur.tagName === 'SEARCH') s.inSearch = true
      if (!s.region && (role || /^(NAV|FORM|SECTION|FIELDSET|ASIDE|HEADER|FOOTER)$/.test(cur.tagName))) {
        const al = cur.getAttribute('aria-label')
        if (al && clean(al)) s.region = clean(al).slice(0, 80)
      }
    }
    const form = (el as FormControl).form || (el.closest ? el.closest('form') : null)
    if (form && form.querySelector && form.querySelector('input[type="password"]')) s.inLoginForm = true
    // A multi-line box: whether it is a rich-text editor, and how much room it takes on the page
    // (open-writing.ts chooses the body of a piece by these, not by its label)
    const editable = Boolean((el as HTMLElement).isContentEditable)
    if (editable) s.richText = true
    if (editable || el.tagName === 'TEXTAREA' || roleOf(el) === 'textbox') {
      let box = r
      const doc = el.ownerDocument
      const frame = doc && el === doc.body && win ? (win.frameElement as Element | null) : null
      if (frame && frame.getBoundingClientRect) box = frame.getBoundingClientRect()
      if (box) s.area = Math.max(0, Math.round(box.width) * Math.round(box.height))
    }
  } catch (e) {}
  return s
}
