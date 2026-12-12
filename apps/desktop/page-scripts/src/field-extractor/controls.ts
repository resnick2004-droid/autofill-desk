/**
 * Answer controls: each unanswered control becomes a field (stamped `data-af-id`) and an inline
 * marker in the reading-order text; an answered one becomes an "ALREADY …" note.
 */
import { ariaDisabled, ariaReadonly, isNativeFormControl, nativeOwnedByWidget, roleOf } from '../shared/aria'
import { clean } from '../shared/text'
import { ATTR, PLACEHOLDER_SELECT_RE } from './constants'
import type { ExtractorContext, FieldOption, FieldRecord } from './context'
import { controlDescription, descAttr, joinDescription, labelCap } from './descriptions'
import { isHidden, isInsideNavOrSearch } from './dom'
import { detectFieldFeedback } from './feedback'
import { extractMathAwareText, getLabelText } from './labels'
import { controlSignals, isSensitive, noteAnswered } from './signals'

type Control = HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement
type DocWithId = Document & { __afDocId?: number }

const TEXT_INPUT_TYPES = ['text', 'number', 'email', 'search', 'tel', 'url', 'date', '']

function nextId(ctx: ExtractorContext): string {
  return ctx.idPrefix + '_' + ++ctx.seq
}

/** A radio group, handled once (at its first radio) for the whole group of the same name. */
function handleRadio(ctx: ExtractorContext, el: HTMLInputElement): void {
  if (ctx.seenElements.has(el)) return
  ctx.seenElements.add(el)
  if (el.disabled) return
  const doc = el.ownerDocument as DocWithId
  const name = el.name || '__anon_' + ++ctx.seq
  const key = (doc.__afDocId || (doc.__afDocId = ++ctx.seq)) + '::' + name
  // Read for its effects only (it may capture a figure in the label, which numbers figures in reading order)
  getLabelText(ctx, el)

  if (ctx.seenRadioGroups.has(key)) return
  ctx.totalControls++
  let allInGroup: HTMLInputElement[] = []
  try {
    allInGroup = el.name ? Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el]
  } catch (e) {
    allInGroup = [el]
  }
  const checkedEl = allInGroup.find(function (r) {
    return r.checked
  })
  const radioFeedback = checkedEl ? detectFieldFeedback(checkedEl) : null
  if (checkedEl && radioFeedback !== 'incorrect') {
    const checkedLbl = getLabelText(ctx, checkedEl) || clean(checkedEl.value)
    noteAnswered(
      ctx,
      checkedEl,
      'radio-group',
      '',
      checkedLbl,
      allInGroup.slice(0, 20).map(function (r, ri) {
        return { id: String(ri), label: (getLabelText(ctx, r) || clean(r.value)).slice(0, 80) }
      })
    )
    ctx.seenRadioGroups.set(key, { answered: true })
    ctx.out.push(radioFeedback === 'correct' ? ' [ALREADY CORRECT: "' + checkedLbl + '"] ' : ' [ALREADY SELECTED: "' + checkedLbl + '"] ')
    return
  }

  const groupId = nextId(ctx)
  const opts: FieldOption[] = []
  const optDescs: string[] = []
  for (let i = 0; i < allInGroup.length; i++) {
    const r = allInGroup[i]
    ctx.seenElements.add(r)
    if (r.disabled || isHidden(r)) continue
    // One a styled widget stands for is reported there (shared/aria.ts)
    if (nativeOwnedByWidget(r)) continue
    const optId = groupId + '_' + i
    r.setAttribute(ATTR, optId)
    const rLabel = getLabelText(ctx, r) || clean(r.value) || 'Option ' + (i + 1)
    opts.push({ id: optId, label: labelCap(ctx, rLabel, 220) })
    optDescs.push(controlDescription(ctx, r, rLabel))
  }
  if (opts.length === 0) return

  let groupLabel = ''
  const fs = el.closest && el.closest('fieldset')
  if (fs) {
    const leg = fs.querySelector('legend')
    if (leg) groupLabel = clean(extractMathAwareText(ctx, leg)).slice(0, 140)
  }
  if (!groupLabel) groupLabel = clean(el.getAttribute('aria-label') || name).slice(0, 100)

  // The group's description: its container's (fieldset / radiogroup) and one every option shares;
  // a description of one option only goes with that option
  const groupDescParts: string[] = []
  const grpEl = el.closest && el.closest('fieldset, [role="radiogroup"]')
  if (grpEl) groupDescParts.push(controlDescription(ctx, grpEl, groupLabel))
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
  const radioGroupDesc = joinDescription(ctx, groupDescParts, groupLabel)

  const rDesc: FieldRecord = { id: groupId, kind: 'radio-group', label: groupLabel || 'Multiple choice', options: opts }
  if (radioGroupDesc) rDesc.description = radioGroupDesc
  let prevWrongRadio = ''
  if (checkedEl && radioFeedback === 'incorrect') {
    prevWrongRadio = getLabelText(ctx, checkedEl) || clean(checkedEl.value)
    rDesc.previousWrongValue = prevWrongRadio
  }
  ctx.fields.push(rDesc)
  ctx.seenRadioGroups.set(key, { answered: false, groupId: groupId })
  ctx.out.push(
    ' [[RADIO id="' +
      groupId +
      '"' +
      descAttr(radioGroupDesc) +
      (prevWrongRadio ? ' PREVIOUS_WRONG_ANSWER="' + prevWrongRadio.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT CORRECT CHOICE)' : '') +
      ' options=[' +
      opts
        .map(function (o) {
          return o.id + ': "' + o.label.replace(/"/g, "'") + '"'
        })
        .join(' | ') +
      ']]] '
  )
}

function handleCheckbox(ctx: ExtractorContext, el: HTMLInputElement): void {
  ctx.seenElements.add(el)
  const cbLabel = getLabelText(ctx, el)
  if (isSensitive(ctx, el, cbLabel)) return
  ctx.totalControls++
  if (el.checked) {
    noteAnswered(ctx, el, 'checkbox', cbLabel, 'checked')
    ctx.out.push(' [CHECKED: "' + cbLabel + '"] ')
    return
  }
  const cbId = nextId(ctx)
  el.setAttribute(ATTR, cbId)
  const cbField: FieldRecord = { id: cbId, kind: 'checkbox', label: labelCap(ctx, cbLabel || 'Checkbox', 180), signals: controlSignals(el) }
  const cbDescText = controlDescription(ctx, el, cbLabel)
  if (cbDescText) cbField.description = cbDescText
  ctx.fields.push(cbField)
  ctx.out.push(' [[CHECKBOX id="' + cbId + '" label="' + labelCap(ctx, (cbLabel || 'Checkbox').replace(/"/g, "'"), 180) + '"' + descAttr(cbDescText) + ']] ')
}

function handleTextInput(ctx: ExtractorContext, el: HTMLInputElement, type: string): void {
  ctx.seenElements.add(el)
  const lbl = getLabelText(ctx, el)
  if (isSensitive(ctx, el, lbl)) return
  ctx.totalControls++
  const curVal = clean(el.value)
  const inpFeedback = curVal ? detectFieldFeedback(el) : null
  if (curVal && inpFeedback !== 'incorrect') {
    noteAnswered(ctx, el, 'text', lbl, curVal)
    ctx.out.push(inpFeedback === 'correct' ? ' [ALREADY CORRECT: "' + curVal + '"] ' : ' [ALREADY FILLED: "' + curVal + '"] ')
    return
  }
  const id = nextId(ctx)
  el.setAttribute(ATTR, id)
  const desc: FieldRecord = { id: id, kind: 'text', label: (lbl || 'Text input').slice(0, 160), signals: controlSignals(el) }
  if (el.placeholder) desc.placeholder = clean(el.placeholder).slice(0, 80)
  if (el.maxLength && el.maxLength > 0 && el.maxLength < 10000) desc.maxLength = el.maxLength
  if (curVal && inpFeedback === 'incorrect') desc.previousWrongValue = curVal
  const inDescText = controlDescription(ctx, el, lbl)
  if (inDescText) desc.description = inDescText
  ctx.fields.push(desc)
  ctx.out.push(
    ' [[INPUT id="' +
      id +
      '" type="' +
      type +
      '"' +
      (desc.placeholder ? ' placeholder="' + desc.placeholder.replace(/"/g, "'") + '"' : '') +
      descAttr(inDescText) +
      (desc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + desc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
      ']] '
  )
}

function handleTextarea(ctx: ExtractorContext, el: HTMLTextAreaElement): void {
  ctx.seenElements.add(el)
  const taLbl = getLabelText(ctx, el)
  if (isSensitive(ctx, el, taLbl)) return
  ctx.totalControls++
  const taVal = clean(el.value)
  const taFeedback = taVal ? detectFieldFeedback(el) : null
  if (taVal && taFeedback !== 'incorrect') {
    noteAnswered(ctx, el, 'textarea', taLbl, taVal)
    ctx.out.push(taFeedback === 'correct' ? ' [ALREADY CORRECT: "' + taVal.slice(0, 120) + '"] ' : ' [ALREADY FILLED: "' + taVal.slice(0, 120) + '"] ')
    return
  }
  const taId = nextId(ctx)
  el.setAttribute(ATTR, taId)
  const taDesc: FieldRecord = { id: taId, kind: 'textarea', label: (taLbl || 'Text area').slice(0, 160), signals: controlSignals(el) }
  if (taVal && taFeedback === 'incorrect') taDesc.previousWrongValue = taVal.slice(0, 200)
  const taDescText = controlDescription(ctx, el, taLbl)
  if (taDescText) taDesc.description = taDescText
  ctx.fields.push(taDesc)
  ctx.out.push(
    ' [[TEXTAREA id="' +
      taId +
      '"' +
      descAttr(taDescText) +
      (taDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + taDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
      ']] '
  )
}

interface SelectOptionInfo {
  id: string
  value: string
  label: string
  disabled: boolean
}

function handleSelect(ctx: ExtractorContext, el: HTMLSelectElement): void {
  ctx.seenElements.add(el)
  const selLbl = getLabelText(ctx, el)
  if (isSensitive(ctx, el, selLbl)) return
  ctx.totalControls++
  const selOpts: SelectOptionInfo[] = Array.from(el.options || []).map(function (o, idx) {
    return { id: String(idx), value: o.value, label: clean(o.textContent || o.label || o.value), disabled: o.disabled }
  })
  const selectedOpt = el.selectedIndex >= 0 ? selOpts[el.selectedIndex] : null
  const isPlaceholder = !selectedOpt || !clean(selectedOpt.value) || PLACEHOLDER_SELECT_RE.test(selectedOpt.label)
  const selFeedback = !isPlaceholder ? detectFieldFeedback(el) : null
  if (!isPlaceholder && selFeedback !== 'incorrect') {
    const chosen = selectedOpt as SelectOptionInfo
    noteAnswered(
      ctx,
      el,
      'select',
      selLbl,
      chosen.label,
      selOpts.slice(0, 30).map(function (o) {
        return { id: o.id, label: String(o.label || '').slice(0, 80) }
      })
    )
    ctx.out.push(selFeedback === 'correct' ? ' [ALREADY CORRECT: "' + chosen.label + '"] ' : ' [ALREADY SELECTED: "' + chosen.label + '"] ')
    return
  }
  const validOpts: FieldOption[] = selOpts
    .filter(function (o) {
      return !o.disabled && clean(o.label) && !PLACEHOLDER_SELECT_RE.test(o.label)
    })
    .map(function (o) {
      return { id: o.value || o.label, label: o.label.slice(0, 180) }
    })
  if (validOpts.length === 0) return

  const selId = nextId(ctx)
  el.setAttribute(ATTR, selId)
  const selDesc: FieldRecord = { id: selId, kind: 'select', label: (selLbl || 'Dropdown').slice(0, 160), options: validOpts, signals: controlSignals(el) }
  if (!isPlaceholder && selectedOpt && selFeedback === 'incorrect') {
    selDesc.previousWrongValue = selectedOpt.label
  }
  const selDescText = controlDescription(ctx, el, selLbl)
  if (selDescText) selDesc.description = selDescText
  ctx.fields.push(selDesc)
  ctx.out.push(
    ' [[SELECT id="' +
      selId +
      '"' +
      descAttr(selDescText) +
      (selDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + selDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT OPTION)' : '') +
      ' options=[' +
      validOpts
        .map(function (o) {
          return '"' + o.label.replace(/"/g, "'") + '"'
        })
        .join(' | ') +
      ']]] '
  )
}

function handleEditable(ctx: ExtractorContext, el: HTMLElement): void {
  ctx.seenElements.add(el)
  const ceLbl = getLabelText(ctx, el)
  if (isSensitive(ctx, el, ceLbl)) return
  ctx.totalControls++
  const ceVal = clean(el.innerText || el.textContent)
  if (ceVal) {
    noteAnswered(ctx, el, 'contenteditable', ceLbl, ceVal)
    ctx.out.push(' [ALREADY FILLED: "' + ceVal.slice(0, 120) + '"] ')
    return
  }
  const ceId = nextId(ctx)
  el.setAttribute(ATTR, ceId)
  const ceField: FieldRecord = { id: ceId, kind: 'contenteditable', label: (ceLbl || 'Rich text answer').slice(0, 160), signals: controlSignals(el) }
  const ceDescText = controlDescription(ctx, el, ceLbl)
  if (ceDescText) ceField.description = ceDescText
  ctx.fields.push(ceField)
  ctx.out.push(' [[TEXTAREA id="' + ceId + '"' + descAttr(ceDescText) + ']] ')
}

/** An input, textarea, select, editable region or role="textbox" met by the walk. */
export function handleControl(ctx: ExtractorContext, node: Element): void {
  const el = node as Control
  if (ctx.seenElements.has(el)) return
  if (el.disabled || el.readOnly) return
  if (isInsideNavOrSearch(el)) return

  const tag = el.tagName
  const role = roleOf(el)
  // A widget's own aria-disabled / aria-readonly (an element with the textbox role)
  if (role === 'textbox' && !isNativeFormControl(el) && (ariaDisabled(el) || ariaReadonly(el))) return
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase()
    // A switch is a setting, not an answer
    if (role === 'switch') return
    // A native radio / checkbox a styled widget stands for: the widget is the field (shared/aria.ts)
    if ((type === 'radio' || type === 'checkbox') && nativeOwnedByWidget(el)) {
      ctx.seenElements.add(el)
      return
    }
    if (type === 'radio') {
      handleRadio(ctx, el)
      return
    }
    if (type === 'checkbox') {
      handleCheckbox(ctx, el)
      return
    }
    if (TEXT_INPUT_TYPES.indexOf(type) === -1) return
    handleTextInput(ctx, el, type)
    return
  }
  if (tag === 'TEXTAREA') {
    handleTextarea(ctx, el)
    return
  }
  if (tag === 'SELECT') {
    handleSelect(ctx, el)
    return
  }
  if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
    handleEditable(ctx, el)
  }
}
