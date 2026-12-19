/**
 * ARIA widgets read as answer fields (shared/aria.ts says which roles), with the same field records
 * and inline markers as their native equivalents:
 *
 *   radios of a radiogroup    → one `radio-group` field, `[[RADIO …]]`, each radio stamped `<id>_<i>`
 *   checkbox                  → `checkbox`, `[[CHECKBOX …]]`
 *   listbox (single choice)   → `select`, `[[SELECT …]]`, options by name
 *   listbox (multiselectable) → each option a `checkbox`, `[[CHECKBOX …]]`
 *   combobox opening a listbox (select-only) → `select`, `[[SELECT …]]`, the listbox's options
 *
 * State from aria-checked / aria-selected / the combobox's shown value; answered ones become the
 * same "ALREADY …" notes as native ones. Disabled (aria-disabled, inherited; a disabled attribute),
 * read-only (aria-readonly), mixed checkboxes, payment and sensitive widgets, widgets inside
 * navigation, search or a bar or menu of commands, a lone checkbox that is only a toggle
 * (loneToggle), a link whatever its role, and `switch` (a setting) are no fields: their text is
 * read as text.
 */
import { afPayAttrs } from '../shared/payment'
import {
  ariaDisabled,
  ariaIsOn,
  ariaReadonly,
  comboboxIsEditable,
  comboboxListbox,
  comboboxOfListbox,
  comboboxShown,
  inCommandBar,
  isNativeFormControl,
  isNativeLink,
  listboxOptions,
  nativeIsClickable,
  pairedNativeInput,
  roleOf
} from '../shared/aria'
import { clean } from '../shared/text'
import { ATTR, PLACEHOLDER_SELECT_RE, SCOPE_FIELD_SEL } from './constants'
import type { ExtractorContext, FieldOption, FieldRecord } from './context'
import { controlDescription, descAttr, joinDescription, labelCap } from './descriptions'
import { isHidden, isInsideNavOrSearch } from './dom'
import { detectFieldFeedback } from './feedback'
import { extractMathAwareText, namedLabelText } from './labels'
import { controlSignals, isSensitive, noteAnswered } from './signals'
import { isAnswerSubmitLabel } from './step-groups'

/** 'field': the widget (and its subtree) was read at a marker or note; 'text': walk it as text. */
export type AriaOutcome = 'field' | 'text'

function nextId(ctx: ExtractorContext): string {
  return ctx.idPrefix + '_' + ++ctx.seq
}

/**
 * A widget's accessible name: aria-label, aria-labelledby, its label element; then (for radios,
 * checkboxes and options, named from their content) its own text; then its title.
 */
function widgetName(ctx: ExtractorContext, el: Element, fromContent: boolean): string {
  const named = namedLabelText(ctx, el)
  if (named) return named
  if (fromContent) {
    const own = clean(extractMathAwareText(ctx, el))
    if (own) return own
  }
  return clean(el.getAttribute('title'))
}

/** No field: disabled, read-only, inside navigation / search or a bar or menu of commands. */
function inert(el: Element): boolean {
  return ariaDisabled(el) || ariaReadonly(el) || isInsideNavOrSearch(el) || inCommandBar(el)
}

/** The page (the widget's own root, then its document) carries a control that sends answers. */
function pageSendsAnswers(el: Element): boolean {
  const roots: Array<Document | ShadowRoot> = []
  const own = (el.getRootNode ? el.getRootNode() : null) as Document | ShadowRoot | null
  if (own && (own.nodeType === 9 || own.nodeType === 11)) roots.push(own)
  if (el.ownerDocument && roots.indexOf(el.ownerDocument) === -1) roots.push(el.ownerDocument)
  for (let r = 0; r < roots.length; r++) {
    const btns = roots[r].querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i] as HTMLButtonElement & HTMLInputElement
      if (b.disabled || isHidden(b)) continue
      if (isAnswerSubmitLabel(clean(b.innerText || b.value || b.getAttribute('aria-label') || ''))) return true
    }
  }
  return false
}

/** An answer control that stands beside `el`: a native field or a widget that could itself be a field. */
function isAnswerControl(b: Element): boolean {
  if (isHidden(b) || ariaDisabled(b) || ariaReadonly(b) || isInsideNavOrSearch(b) || inCommandBar(b)) return false
  if (isNativeFormControl(b)) {
    const c = b as HTMLInputElement
    if (c.disabled || c.readOnly || roleOf(b) === 'switch') return false
    const t = b.tagName === 'INPUT' ? String(c.type || 'text').toLowerCase() : ''
    return !(t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'file' || t === 'password' || t === 'search')
  }
  if (isNativeLink(b)) return false
  const r = roleOf(b)
  return r === 'radio' || r === 'checkbox' || r === 'listbox' || r === 'combobox' || r === 'textbox' || (b as HTMLElement).isContentEditable
}

/**
 * A lone toggle is not an answer. A checkbox widget is an answer option where the page gives it a
 * place among answers: inside a form, beside other answer controls (a question's parts come
 * together), or on a page with a control that sends answers. Standing alone outside all three it
 * switches something on the page — a filter, a subscription, a view — and clicking it can save: it
 * is read as text and left to the click gate (portal/safety/persist-gate.ts reads it as a toggle).
 */
function loneToggle(el: Element): boolean {
  if (el.closest('form')) return false
  let scope: Element | null = el.parentElement
  for (let d = 0; d < 4 && scope; d++) {
    const near = scope.querySelectorAll(SCOPE_FIELD_SEL)
    for (let i = 0; i < near.length; i++) {
      if (near[i] !== el && !el.contains(near[i]) && isAnswerControl(near[i])) return false
    }
    scope = scope.parentElement
  }
  return !pageSendsAnswers(el)
}

/** A payment widget (never filled, counted so the task is flagged) or a sensitive one. */
function excluded(ctx: ExtractorContext, el: Element, label: string): boolean {
  if (afPayAttrs(el)) {
    ctx.paymentFieldCount++
    return true
  }
  return isSensitive(ctx, el, label)
}

/** The radios of one group: the radiogroup's own radios, else the radios around it (up to four levels). */
function groupRadios(el: Element): { group: Element | null; radios: Element[] } {
  const own = function (scope: Element, grp: Element | null): Element[] {
    const out: Element[] = []
    const all = scope.querySelectorAll('[role="radio"]')
    for (let i = 0; i < all.length; i++) {
      if (all[i].closest('[role="radiogroup"]') === grp && roleOf(all[i]) === 'radio') out.push(all[i])
    }
    return out
  }
  const group = el.closest('[role="radiogroup"]')
  if (group) return { group: group, radios: own(group, group) }
  let scope: Element | null = el.parentElement
  for (let d = 0; d < 4 && scope; d++) {
    const rs = own(scope, null)
    if (rs.length > 1) return { group: null, radios: rs }
    scope = scope.parentElement
  }
  return { group: null, radios: [el] }
}

function markSeen(ctx: ExtractorContext, el: Element): void {
  ctx.seenElements.add(el)
  const n = pairedNativeInput(el)
  if (n) ctx.seenElements.add(n)
}

function handleRadioGroup(ctx: ExtractorContext, el: Element): AriaOutcome {
  const g = groupRadios(el)
  const radios = g.radios
  // (A disabled or read-only group never gets here: the first radio inherits its state.) A disabled
  // radio of the group is no option; its text is read where it stands.
  for (let s = 0; s < radios.length; s++) if (!ariaDisabled(radios[s]) && !ariaReadonly(radios[s])) markSeen(ctx, radios[s])
  ctx.totalControls++
  const checkedEl = radios.find(function (r) {
    return ariaIsOn(r)
  })
  const feedback = checkedEl ? detectFieldFeedback(checkedEl) : null
  if (checkedEl && feedback !== 'incorrect') {
    const checkedLbl = widgetName(ctx, checkedEl, true)
    noteAnswered(
      ctx,
      checkedEl,
      'radio-group',
      '',
      checkedLbl,
      radios.slice(0, 20).map(function (r, ri) {
        return { id: String(ri), label: widgetName(ctx, r, true).slice(0, 80) }
      })
    )
    ctx.out.push(feedback === 'correct' ? ' [ALREADY CORRECT: "' + checkedLbl + '"] ' : ' [ALREADY SELECTED: "' + checkedLbl + '"] ')
    return 'field'
  }

  const groupId = nextId(ctx)
  const opts: FieldOption[] = []
  const optDescs: string[] = []
  for (let i = 0; i < radios.length; i++) {
    const r = radios[i]
    if (ariaDisabled(r) || ariaReadonly(r) || isHidden(r)) continue
    const optId = groupId + '_' + i
    r.setAttribute(ATTR, optId)
    const rLabel = widgetName(ctx, r, true) || 'Option ' + (i + 1)
    opts.push({ id: optId, label: labelCap(ctx, rLabel, 220) })
    optDescs.push(controlDescription(ctx, r, rLabel))
  }
  if (opts.length === 0) return 'text'

  let groupLabel = g.group ? widgetName(ctx, g.group, false).slice(0, 140) : ''
  if (!groupLabel) {
    const fs = el.closest('fieldset')
    const leg = fs ? fs.querySelector('legend') : null
    if (leg) groupLabel = clean(extractMathAwareText(ctx, leg)).slice(0, 140)
  }

  const groupDescParts: string[] = []
  if (g.group) groupDescParts.push(controlDescription(ctx, g.group, groupLabel))
  const sharedDesc = optDescs.every(function (d) {
    return d === optDescs[0]
  })
  if (sharedDesc) {
    if (optDescs[0]) groupDescParts.push(optDescs[0])
  } else {
    for (let od = 0; od < opts.length; od++) {
      if (optDescs[od]) opts[od].label = labelCap(ctx, opts[od].label + ' | description: ' + optDescs[od], 220)
    }
  }
  const groupDesc = joinDescription(ctx, groupDescParts, groupLabel)

  const rec: FieldRecord = { id: groupId, kind: 'radio-group', label: groupLabel || 'Multiple choice', options: opts }
  if (groupDesc) rec.description = groupDesc
  let prevWrong = ''
  if (checkedEl && feedback === 'incorrect') {
    prevWrong = widgetName(ctx, checkedEl, true)
    rec.previousWrongValue = prevWrong
  }
  ctx.fields.push(rec)
  ctx.out.push(
    ' [[RADIO id="' +
      groupId +
      '"' +
      descAttr(groupDesc) +
      (prevWrong ? ' PREVIOUS_WRONG_ANSWER="' + prevWrong.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT CORRECT CHOICE)' : '') +
      ' options=[' +
      opts
        .map(function (o) {
          return o.id + ': "' + o.label.replace(/"/g, "'") + '"'
        })
        .join(' | ') +
      ']]] '
  )
  return 'field'
}

/** One checkbox field (a checkbox widget, or an option of a multiselectable listbox). */
function pushCheckbox(ctx: ExtractorContext, el: Element, label: string, extraDesc: string): void {
  ctx.totalControls++
  if (ariaIsOn(el)) {
    noteAnswered(ctx, el, 'checkbox', label, 'checked')
    ctx.out.push(' [CHECKED: "' + label + '"] ')
    return
  }
  const cbId = nextId(ctx)
  el.setAttribute(ATTR, cbId)
  const rec: FieldRecord = { id: cbId, kind: 'checkbox', label: labelCap(ctx, label || 'Checkbox', 180), signals: controlSignals(el) }
  const desc = extraDesc ? joinDescription(ctx, [extraDesc, controlDescription(ctx, el, label)], label) : controlDescription(ctx, el, label)
  if (desc) rec.description = desc
  ctx.fields.push(rec)
  ctx.out.push(' [[CHECKBOX id="' + cbId + '" label="' + labelCap(ctx, (label || 'Checkbox').replace(/"/g, "'"), 180) + '"' + descAttr(desc) + ']] ')
}

function handleCheckbox(ctx: ExtractorContext, el: Element): AriaOutcome {
  markSeen(ctx, el)
  // A mixed checkbox sets a whole group (it is not one answer)
  if (el.getAttribute('aria-checked') === 'mixed') return 'text'
  const label = widgetName(ctx, el, true)
  if (excluded(ctx, el, label)) return 'text'
  pushCheckbox(ctx, el, label, '')
  return 'field'
}

/** A select field from a listbox's options (`host` is stamped: the listbox, or the combobox that opens it). */
function pushSelect(ctx: ExtractorContext, host: Element, label: string, options: Element[], shown: string): AriaOutcome {
  ctx.totalControls++
  const names = options.map(function (o) {
    return widgetName(ctx, o, true)
  })
  let selIdx = -1
  for (let i = 0; i < options.length; i++) {
    if (ariaIsOn(options[i])) {
      selIdx = i
      break
    }
  }
  // A select-only combobox may show its value without marking the option
  if (selIdx < 0 && shown) {
    for (let j = 0; j < names.length; j++) {
      if (clean(names[j]).toLowerCase() === clean(shown).toLowerCase()) {
        selIdx = j
        break
      }
    }
  }
  const selName = selIdx >= 0 ? names[selIdx] : ''
  const isPlaceholder = !selName || PLACEHOLDER_SELECT_RE.test(selName)
  const feedback = !isPlaceholder ? detectFieldFeedback(host) : null
  if (!isPlaceholder && feedback !== 'incorrect') {
    noteAnswered(
      ctx,
      host,
      'select',
      label,
      selName,
      names.slice(0, 30).map(function (n, k) {
        return { id: String(k), label: String(n || '').slice(0, 80) }
      })
    )
    ctx.out.push(feedback === 'correct' ? ' [ALREADY CORRECT: "' + selName + '"] ' : ' [ALREADY SELECTED: "' + selName + '"] ')
    return 'field'
  }
  const valid: FieldOption[] = []
  for (let k = 0; k < options.length; k++) {
    const n = names[k]
    if (!n || ariaDisabled(options[k]) || PLACEHOLDER_SELECT_RE.test(n)) continue
    valid.push({ id: n, label: n.slice(0, 180) })
  }
  if (valid.length === 0) return 'text'
  const selId = nextId(ctx)
  host.setAttribute(ATTR, selId)
  const rec: FieldRecord = { id: selId, kind: 'select', label: (label || 'Dropdown').slice(0, 160), options: valid, signals: controlSignals(host) }
  if (!isPlaceholder && feedback === 'incorrect') rec.previousWrongValue = selName
  const desc = controlDescription(ctx, host, label)
  if (desc) rec.description = desc
  ctx.fields.push(rec)
  ctx.out.push(
    ' [[SELECT id="' +
      selId +
      '"' +
      descAttr(desc) +
      (rec.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + rec.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT OPTION)' : '') +
      ' options=[' +
      valid
        .map(function (o) {
          return '"' + o.label.replace(/"/g, "'") + '"'
        })
        .join(' | ') +
      ']]] '
  )
  return 'field'
}

function handleListbox(ctx: ExtractorContext, lb: Element): AriaOutcome {
  ctx.seenElements.add(lb)
  // The popup of a combobox: the combobox reads it
  if (comboboxOfListbox(lb)) return 'field'
  const options = listboxOptions(lb).filter(function (o) {
    return !isHidden(o)
  })
  for (let i = 0; i < options.length; i++) ctx.seenElements.add(options[i])
  const label = widgetName(ctx, lb, false)
  if (excluded(ctx, lb, label)) return 'text'
  if (lb.getAttribute('aria-multiselectable') !== 'true') return pushSelect(ctx, lb, label, options, '')
  // Several answers: each option is a checkbox; a name given only as an attribute is said once first
  const lbDesc = controlDescription(ctx, lb, label)
  if (clean(lb.getAttribute('aria-label'))) ctx.out.push(' ' + label + ' ')
  let any = false
  for (let k = 0; k < options.length; k++) {
    const o = options[k]
    if (ariaDisabled(o)) continue
    pushCheckbox(ctx, o, widgetName(ctx, o, true), lbDesc)
    any = true
  }
  return any ? 'field' : 'text'
}

function handleCombobox(ctx: ExtractorContext, cb: Element): AriaOutcome {
  ctx.seenElements.add(cb)
  const listbox = comboboxListbox(cb)
  if (listbox) ctx.seenElements.add(listbox)
  // A combobox the student types into is a text field (read where its editable part is)
  if (comboboxIsEditable(cb)) return 'text'
  // Options built only when it opens are not read (the extractor never clicks)
  const options = listbox ? listboxOptions(listbox) : []
  if (options.length === 0) return 'text'
  const label = widgetName(ctx, cb, false)
  if (excluded(ctx, cb, label)) return 'text'
  return pushSelect(ctx, cb, label, options, comboboxShown(cb, listbox))
}

/** An element with an ARIA widget role met by the walk (`role` from shared/aria.ts ariaWidgetRole). */
export function handleAriaWidget(ctx: ExtractorContext, el: Element, role: string): AriaOutcome {
  if (ctx.seenElements.has(el)) return 'field'
  if (role === 'switch') return 'text'
  if (inert(el)) {
    ctx.seenElements.add(el)
    return 'text'
  }
  if (role === 'radio' || role === 'checkbox') {
    // A native input paired with this widget, itself clickable: the native input is the field
    const n = pairedNativeInput(el)
    if (n && nativeIsClickable(n)) return 'text'
    if (role === 'checkbox' && loneToggle(el)) return 'text'
    return role === 'radio' ? handleRadioGroup(ctx, el) : handleCheckbox(ctx, el)
  }
  if (role === 'listbox') return handleListbox(ctx, el)
  if (role === 'combobox') return handleCombobox(ctx, el)
  return 'text'
}
