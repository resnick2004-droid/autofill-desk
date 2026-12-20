/**
 * Per-question / per-part submit controls (e.g. "Submit Answer", "Check Answer"): each unanswered
 * field is mapped to its enclosing question block so the app can submit one block at a time (and
 * unlock answer-walled parts). The control is stamped `data-af-qsubmit` (its group) and
 * `data-af-qscope` (its scope, from structure only: portal/safety/persist-gate.ts ControlScope).
 */
import { AF_QSCOPE_ATTR, AF_QSUBMIT_ATTR } from '../shared/attributes'
import { afPayInForm } from '../shared/payment'
import { ariaDisabled, ariaIsOn, ariaWidgetRole, listboxOptions, roleOf } from '../shared/aria'
import { clean } from '../shared/text'
import { ARIA_FIELD_SEL, ATTR, EXCLUDE_BTN_RE, FINAL_SUBMIT_RE, PLACEHOLDER_SELECT_RE, SCOPE_FIELD_SEL, STEP_SUBMIT_RE } from './constants'
import type { ExtractorContext } from './context'
import { isHidden } from './dom'

type Root = Document | ShadowRoot
type Control = HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement

export interface StepSubmitGroup {
  groupId: string
  label: string
  heading: string
  unansweredFieldIds: string[]
  incorrectFieldIds: string[]
  filledInputCount: number
  submissionState: 'unsubmitted' | 'submitted' | 'unknown'
  remainingAttempts: number | null
  scope: 'page' | 'question'
  paymentForm: boolean
}

interface StepButton {
  el: HTMLElement
  label: string
  /** The question block (null when it is the whole page or none was found) */
  box?: Element | null
}

export interface StepGroupsResult {
  stepSubmitGroups: StepSubmitGroup[]
  hasFinalSubmit: boolean
  /** The question blocks found around per-question submit controls */
  questionBoxes: Element[]
  /** field id -> the element stamped for it (a radio group's first option) */
  fieldRepEl: { [fieldId: string]: Element }
}

/** The document, then every open shadow root and readable same-origin frame document, nested. */
function collectRoots(doc: Document): Root[] {
  const allRoots: Root[] = [doc]
  function collect(root: Root): void {
    try {
      const els = root.querySelectorAll ? root.querySelectorAll('*') : []
      for (let i = 0; i < els.length; i++) {
        const shadow = els[i].shadowRoot
        if (shadow) {
          allRoots.push(shadow)
          collect(shadow)
        }
        if (els[i].tagName === 'IFRAME') {
          try {
            const fd = (els[i] as HTMLIFrameElement).contentDocument
            if (fd) {
              allRoots.push(fd)
              collect(fd)
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
  }
  collect(doc)
  return allRoots
}

/** Answered (e.g. Review-mode autosaved) controls inside a question block, a radio group counted once. */
function countFilledControls(box: Element): number {
  let filledInputCount = 0
  const boxControls = box.querySelectorAll('input, textarea, select, [contenteditable="true"]')
  const countedRadios: { [name: string]: boolean } = {}
  for (let ci = 0; ci < boxControls.length; ci++) {
    const ctrl = boxControls[ci] as Control
    if (ctrl.disabled || isHidden(ctrl)) continue
    if (ctrl.tagName === 'INPUT') {
      const ct = (ctrl.type || 'text').toLowerCase()
      if (ct === 'hidden' || ct === 'submit' || ct === 'button' || ct === 'reset' || ct === 'image' || ct === 'file' || ct === 'password') continue
      if (ct === 'radio') {
        const rn = ctrl.name || 'r' + ci
        if (ctrl.checked && !countedRadios[rn]) {
          countedRadios[rn] = true
          filledInputCount++
        }
      } else if (ct === 'checkbox') {
        if (ctrl.checked) filledInputCount++
      } else if (clean(ctrl.value)) {
        filledInputCount++
      }
    } else if (ctrl.tagName === 'TEXTAREA') {
      if (clean(ctrl.value)) filledInputCount++
    } else if (ctrl.tagName === 'SELECT') {
      const sOpt = ctrl.selectedIndex >= 0 ? ctrl.options[ctrl.selectedIndex] : null
      if (sOpt && clean(sOpt.value) && !PLACEHOLDER_SELECT_RE.test(clean(sOpt.textContent || sOpt.value))) {
        filledInputCount++
      }
    } else if (ctrl.isContentEditable && clean(ctrl.innerText || ctrl.textContent)) {
      filledInputCount++
    }
  }
  // ARIA widgets answered (a radiogroup counted once, a single-choice listbox by its chosen option)
  const widgets = box.querySelectorAll('[role="radio"], [role="checkbox"], [role="listbox"]')
  const countedGroups: Element[] = []
  for (let wi = 0; wi < widgets.length; wi++) {
    const w = widgets[wi]
    if (!ariaWidgetRole(w) || ariaDisabled(w) || isHidden(w)) continue
    const wr = roleOf(w)
    if (wr === 'listbox') {
      if (w.getAttribute('aria-multiselectable') === 'true') {
        filledInputCount += listboxOptions(w).filter(ariaIsOn).length
      } else if (listboxOptions(w).some(ariaIsOn)) {
        filledInputCount++
      }
      continue
    }
    if (!ariaIsOn(w)) continue
    if (wr === 'radio') {
      const grp = w.closest('[role="radiogroup"]') || w.parentElement
      if (grp && countedGroups.indexOf(grp) !== -1) continue
      if (grp) countedGroups.push(grp)
    }
    filledInputCount++
  }
  return filledInputCount
}

interface BlockState {
  submissionState: 'unsubmitted' | 'submitted' | 'unknown'
  remainingAttempts: number | null
}

/** Determine universally whether a question block is NOT YET SUBMITTED vs ALREADY SUBMITTED/GRADED, and attempts left. */
function readBlockState(box: HTMLElement): BlockState {
  let submissionState: BlockState['submissionState'] = 'unknown'
  let remainingAttempts: number | null = null
  const boxText = clean(box.innerText || box.textContent || '')
  const hasBlankDashScore =
    /\[\s*[\u2013\u2014\-]+\s*\/\s*\d+(?:\.\d+)?\s*(?:points?|pts?)\s*\]/i.test(boxText) ||
    /\b0\s*(?:of|\/)\s*\d+\s*submissions?\s*used\b/i.test(boxText) ||
    /\b(not\s+submitted|unsubmitted|saved\s+only|not\s+yet\s+graded)\b/i.test(boxText)
  const hasNumericScore =
    /\[\s*\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*(?:points?|pts?)\s*\]/i.test(boxText) ||
    /\b[1-9]\d*\s*(?:of|\/)\s*\d+\s*submissions?\s*used\b/i.test(boxText) ||
    /\b(already\s+submitted|graded|score:\s*\d)/i.test(boxText)

  // Parse remaining submission attempts when displayed (e.g. "2 of 5 submissions used" -> 3, "4 attempts remaining" -> 4)
  const usedOfMatch = boxText.match(/\b(\d+)\s*(?:of|\/)\s*(\d+)\s*(?:submissions?|attempts?)\s*used\b/i)
  const remMatch = boxText.match(/\b(\d+)\s*(?:submissions?|attempts?)\s*(?:remaining|left)\b/i)
  if (usedOfMatch) {
    remainingAttempts = Math.max(0, Number(usedOfMatch[2]) - Number(usedOfMatch[1]))
  } else if (remMatch) {
    remainingAttempts = Math.max(0, Number(remMatch[1]))
  } else if (/\b(final\s+attempt|last\s+attempt|last\s+submission)\b/i.test(boxText)) {
    remainingAttempts = 1
  }

  // Only count VISIBLE grade icons (WebAssign and other LMSs often keep hidden template grade icons in the DOM!)
  const gradeEls = box.querySelectorAll(
    'img[alt*="correct" i], img[alt*="incorrect" i], [aria-label*="correct" i], [aria-label*="incorrect" i], [title*="correct" i], [title*="incorrect" i], [class*="correct-icon" i], [class*="incorrect-icon" i], [class*="mark-correct" i], [class*="mark-incorrect" i], [class*="icon-correct" i], [class*="icon-incorrect" i]'
  )
  let hasVisibleGradeIcon = false
  for (let gi = 0; gi < gradeEls.length; gi++) {
    const gEl = gradeEls[gi]
    if (isHidden(gEl)) continue
    const gRect = gEl.getBoundingClientRect ? gEl.getBoundingClientRect() : { width: 0, height: 0 }
    if (gRect.width >= 6 && gRect.height >= 6) {
      hasVisibleGradeIcon = true
      break
    }
  }

  // An explicit blank-dash score like "[– / 5 Points]" ALWAYS means unsubmitted, even if hidden template icons exist
  if (hasBlankDashScore) {
    submissionState = 'unsubmitted'
  } else if (hasNumericScore || hasVisibleGradeIcon) {
    submissionState = 'submitted'
  }
  return { submissionState: submissionState, remainingAttempts: remainingAttempts }
}

/** A control's label names a per-question or final submit (the lists in constants.ts; nothing new). */
export function isAnswerSubmitLabel(label: string): boolean {
  if (!label || label.length > 56 || EXCLUDE_BTN_RE.test(label)) return false
  return FINAL_SUBMIT_RE.test(label) || STEP_SUBMIT_RE.test(label)
}

/** Submit-type controls that each sit alone in a block holding answer fields, in one shared form; none unless at least two do. */
function structuralQuestionSubmits(doc: Document, allRoots: Root[]): StepButton[] {
  const cands: StepButton[] = []
  const seen = new WeakSet<Element>()
  for (let ri = 0; ri < allRoots.length; ri++) {
    const r = allRoots[ri]
    if (!r.querySelectorAll) continue
    const btns = r.querySelectorAll('input[type="submit"], button[type="submit"]')
    for (let bi = 0; bi < btns.length; bi++) {
      const b = btns[bi] as HTMLButtonElement & HTMLInputElement
      if (seen.has(b) || b.disabled || isHidden(b)) continue
      seen.add(b)
      const rect = b.getBoundingClientRect ? b.getBoundingClientRect() : { width: 0, height: 0 }
      if (rect.width < 14 || rect.height < 12) continue
      const label = clean(b.innerText || b.value || b.getAttribute('aria-label') || '')
      if (!label || label.length > 56 || EXCLUDE_BTN_RE.test(label) || FINAL_SUBMIT_RE.test(label)) continue
      cands.push({ el: b, label })
    }
  }
  if (cands.length < 2) return []
  const withFields: StepButton[] = []
  for (let ci = 0; ci < cands.length; ci++) {
    let box = cands[ci].el.parentElement
    let holds = false
    while (box && box !== doc.body && box !== doc.documentElement) {
      let containsOther = false
      for (let oj = 0; oj < cands.length; oj++) {
        if (oj !== ci && box.contains(cands[oj].el)) {
          containsOther = true
          break
        }
      }
      if (containsOther) break
      if (box.querySelector(SCOPE_FIELD_SEL)) holds = true
      box = box.parentElement
    }
    if (holds) withFields.push(cands[ci])
  }
  // Only buttons sharing one form with another candidate (a quiz's one response form holds every
  // question's check): a search box or a reply form elsewhere on the page is a different form.
  const shared = withFields.filter((c) => {
    const f = c.el.closest('form')
    return !!f && withFields.some((o) => o !== c && o.el.closest('form') === f)
  })
  return shared.length >= 2 ? shared : []
}

export function findStepGroups(ctx: ExtractorContext, doc: Document): StepGroupsResult {
  const fields = ctx.fields
  const allRoots = collectRoots(doc)

  const stepBtnEls: StepButton[] = []
  let hasFinalSubmit = false
  const seenBtns = new WeakSet<Element>()
  for (let ri = 0; ri < allRoots.length; ri++) {
    const r = allRoots[ri]
    if (!r.querySelectorAll) continue
    const btns = r.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')
    for (let bi = 0; bi < btns.length; bi++) {
      const b = btns[bi] as HTMLButtonElement & HTMLInputElement
      if (seenBtns.has(b) || b.disabled || isHidden(b)) continue
      seenBtns.add(b)
      const bRect = b.getBoundingClientRect ? b.getBoundingClientRect() : { width: 0, height: 0 }
      if (bRect.width < 14 || bRect.height < 12) continue
      const bTxt = clean(b.innerText || b.value || b.getAttribute('aria-label') || '')
      if (!bTxt || bTxt.length > 56 || EXCLUDE_BTN_RE.test(bTxt)) continue
      if (FINAL_SUBMIT_RE.test(bTxt)) {
        hasFinalSubmit = true
        continue
      }
      if (STEP_SUBMIT_RE.test(bTxt)) {
        stepBtnEls.push({ el: b, label: bTxt })
      }
    }
  }

  // A page whose questions each carry their own submit control under a label this list does not
  // know (a quiz's per-question "Check", in any language): structure alone says so when at least two
  // submit-type controls each sit alone in a block that holds answer fields. Only used when no
  // control matched by label, so a page the lists already read is unchanged.
  if (stepBtnEls.length === 0) {
    for (const g of structuralQuestionSubmits(doc, allRoots)) stepBtnEls.push(g)
  }

  // Build map of fieldId -> representative DOM element for fast ancestor containment check
  const fieldRepEl: { [fieldId: string]: Element } = {}
  for (let fi = 0; fi < fields.length; fi++) {
    const fd = fields[fi]
    const lookupId = fd.kind === 'radio-group' && fd.options && fd.options.length > 0 ? fd.options[0].id : fd.id
    for (let rj = 0; rj < allRoots.length; rj++) {
      try {
        const found = allRoots[rj].querySelector && allRoots[rj].querySelector('[' + ATTR + '="' + lookupId + '"]')
        if (found) {
          fieldRepEl[fd.id] = found
          break
        }
      } catch (e) {}
    }
  }

  const stepSubmitGroups: StepSubmitGroup[] = []
  const questionBoxes: Element[] = []
  if (stepBtnEls.length > 0) {
    for (let si = 0; si < stepBtnEls.length; si++) {
      const sb = stepBtnEls[si]
      const gid = 'Q' + (si + 1)
      sb.el.setAttribute(AF_QSUBMIT_ATTR, gid)

      // Walk up to find the largest container around this button that does NOT swallow another step submit button
      let box = sb.el.parentElement
      let bestBox: HTMLElement | null = null
      while (box && box !== sb.el.ownerDocument.body && box !== sb.el.ownerDocument.documentElement) {
        let containsOther = false
        for (let oj = 0; oj < stepBtnEls.length; oj++) {
          if (oj !== si && box.contains(stepBtnEls[oj].el)) {
            containsOther = true
            break
          }
        }
        if (containsOther) break
        if (box.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"], ' + ARIA_FIELD_SEL)) {
          bestBox = box
        }
        box = box.parentElement
      }
      let wholePageBox = false
      if (!bestBox && stepBtnEls.length === 1) {
        bestBox = (sb.el.closest('form, main') as HTMLElement | null) || sb.el.ownerDocument.body
        wholePageBox = true
      }
      sb.box = wholePageBox ? null : bestBox

      const groupFieldIds: string[] = []
      const groupIncorrectIds: string[] = []
      if (bestBox) questionBoxes.push(bestBox)
      if (bestBox) {
        for (let fk = 0; fk < fields.length; fk++) {
          const fObj = fields[fk]
          if (fObj.qGroup) continue
          const rep = fieldRepEl[fObj.id]
          if (rep && bestBox.contains(rep)) {
            fObj.qGroup = gid
            if (fObj.previousWrongValue) {
              groupIncorrectIds.push(fObj.id)
            } else {
              groupFieldIds.push(fObj.id)
            }
          }
        }
      }

      let heading = ''
      let filledInputCount = 0
      let state: BlockState = { submissionState: 'unknown', remainingAttempts: null }
      if (bestBox) {
        const hEl = bestBox.querySelector('h1, h2, h3, h4, legend, [class*="question-number" i], [class*="qnum" i], [class*="header" i]') as HTMLElement | null
        if (hEl) heading = clean(hEl.innerText || hEl.textContent).slice(0, 60)
        if (!heading) {
          const firstLine =
            String(bestBox.innerText || '')
              .split(/\r?\n/)
              .map(clean)
              .find(function (l) {
                return l.length >= 3
              }) || ''
          heading = firstLine.slice(0, 48)
        }
        filledInputCount = countFilledControls(bestBox)
        state = readBlockState(bestBox)
      }
      stepSubmitGroups.push({
        groupId: gid,
        label: sb.label,
        heading: heading || 'Question ' + (si + 1),
        unansweredFieldIds: groupFieldIds,
        incorrectFieldIds: groupIncorrectIds,
        filledInputCount: filledInputCount,
        submissionState: state.submissionState,
        remainingAttempts: state.remainingAttempts,
        scope: 'page',
        paymentForm: afPayInForm(sb.el)
      })
    }

    // Scope of each block's submit control, from structure only (portal/safety/persist-gate.ts ControlScope;
    // the gate lets a mode that never makes the final submit click a 'question' control only). The
    // blocks above are disjoint by construction (each is the largest container around its control
    // that holds no other block's control). A block is per-question when the page holds at least two
    // blocks that each hold answer fields and carry their own submit control, and this block holds a
    // strict subset of the page's answer fields. One block, the form / main / body fallback, or a
    // block without fields covers the page (or nothing) and stays 'page'. The control is stamped so
    // the action map carries the same scope (data-af-qscope, cleared with data-af-qsubmit).
    const scopeFieldCount = function (root: Root | Element): number {
      let n = 0
      try {
        const list = root.querySelectorAll ? root.querySelectorAll(SCOPE_FIELD_SEL) : []
        for (let li = 0; li < list.length; li++) {
          if (!isHidden(list[li])) n++
        }
      } catch (e) {}
      return n
    }
    let pageAnswerFields = 0
    for (let pr = 0; pr < allRoots.length; pr++) pageAnswerFields += scopeFieldCount(allRoots[pr])
    const boxFieldCounts: number[] = []
    let blocksWithFields = 0
    for (let bc = 0; bc < stepBtnEls.length; bc++) {
      const box = stepBtnEls[bc].box
      const cnt = box ? scopeFieldCount(box) : 0
      boxFieldCounts.push(cnt)
      if (cnt > 0) blocksWithFields++
    }
    for (let sc = 0; sc < stepBtnEls.length; sc++) {
      const perQuestion = blocksWithFields >= 2 && boxFieldCounts[sc] > 0 && boxFieldCounts[sc] < pageAnswerFields
      stepSubmitGroups[sc].scope = perQuestion ? 'question' : 'page'
      try {
        stepBtnEls[sc].el.setAttribute(AF_QSCOPE_ATTR, stepSubmitGroups[sc].scope)
      } catch (e) {}
    }
  }

  return { stepSubmitGroups: stepSubmitGroups, hasFinalSubmit: hasFinalSubmit, questionBoxes: questionBoxes, fieldRepEl: fieldRepEl }
}
