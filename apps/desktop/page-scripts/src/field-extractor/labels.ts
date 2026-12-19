/** Labels of controls, read with math (TeX annotations) and pictures (figure / image markers) kept. */
import { clean } from '../shared/text'
import type { ExtractorContext } from './context'
import { descAttr, imageDescription, imageName, imageTextMarker, withoutDescriptions } from './descriptions'
import { byIdInRoot, isHidden } from './dom'
import { captureFigureElement } from './figures'

/**
 * Text of a subtree in document order: an image gives a figure marker (or its name and
 * description), an svg / role="img" picture its name and description, KaTeX / MathML its TeX.
 * `skipEl` (the control being labelled) is left out; a nested element already placed at a marker
 * as a description is too.
 */
export function extractMathAwareText(ctx: ExtractorContext, root: Node | null, skipEl?: Element, nested?: boolean): string {
  if (!root) return ''
  if (root === skipEl) return ''
  if (root.nodeType === 3) return root.nodeValue || ''
  if (root.nodeType !== 1) return ''
  const el = root as Element
  const tag = el.tagName
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return ''
  if (nested && ctx.consumedDesc.has(el)) return ''
  if (tag === 'IMG' || tag === 'CANVAS') {
    const optFigId = captureFigureElement(ctx, el)
    const altTxt = (el.getAttribute && (el.getAttribute('alt') || el.getAttribute('title'))) || ''
    const optDesc = imageDescription(ctx, el)
    if (optFigId) {
      return (
        ' [[FIGURE id="' + optFigId + '"' + (altTxt ? ' alt="' + clean(altTxt).replace(/"/g, "'").slice(0, 80) + '"' : '') + descAttr(optDesc) + ']] '
      )
    }
    if (optDesc) return imageTextMarker(clean(altTxt || imageName(el)), optDesc)
    return altTxt
  }
  // An svg / role="img" picture inside a label: its name and description stand for it
  if (String(tag).toLowerCase() === 'svg' || (el.getAttribute && (el.getAttribute('role') || '').toLowerCase() === 'img')) {
    const pName = imageName(el)
    const pDesc = imageDescription(ctx, el)
    if (pName || pDesc) return imageTextMarker(pName, pDesc)
  }
  // Prefer TeX annotation inside KaTeX / MathML when present
  const tex = el.querySelector && el.querySelector('annotation[encoding="application/x-tex"]')
  if (tex && el.classList && (el.classList.contains('katex') || el.tagName === 'MATH')) {
    return ' ' + clean(tex.textContent) + ' '
  }
  let buf = ''
  for (let i = 0; i < el.childNodes.length; i++) {
    buf += extractMathAwareText(ctx, el.childNodes[i], skipEl, true)
  }
  return buf
}

/**
 * The label of a control: aria-label, aria-labelledby, a `label[for]` (own root first), an
 * enclosing label, a radio / checkbox's short sibling text, then placeholder / title, then (not for
 * a radio / checkbox) the text shown before it in its form, then its form name.
 */
export function getLabelText(ctx: ExtractorContext, el: Element): string {
  const standIn = editorStandInLabel(ctx, el)
  if (standIn !== null) return standIn
  const named = namedLabelText(ctx, el)
  if (named !== null) return named

  // For radio/checkbox inputs sitting next to sibling text/span in a table cell or list item
  const input = el as HTMLInputElement
  if (el.tagName === 'INPUT' && (input.type === 'radio' || input.type === 'checkbox')) {
    const p = el.parentElement
    if (p) {
      const sibText = clean(extractMathAwareText(ctx, p, el))
      // A picture's description does not count toward the 'short sibling text' limit
      if (sibText && withoutDescriptions(sibText).length <= 260) return sibText
    }
  }

  const hint = clean(el.getAttribute('placeholder') || el.getAttribute('title') || '')
  if (hint) return hint
  // A text box or list the page names nowhere: the text shown before it, not its form name (a code)
  const isChoice = el.tagName === 'INPUT' && (input.type === 'radio' || input.type === 'checkbox')
  return (!isChoice && textShownBefore(ctx, el)) || clean(input.name || '')
}

/** Ancestors climbed from a rich-text editor to the hidden textarea it writes back into. */
const STAND_IN_DEPTH = 10

/**
 * A rich-text editor's own name ("Rich Text Area. Press ALT-0 for help.") belongs to the editor
 * library, not to the question. The question's label is on what the editor stands for: the frame
 * that holds it (the editable is that frame's whole document), else the one hidden textarea beside
 * it that the page submits (`label[for]`, aria-labelledby), else that textarea's visual label: the
 * text shown just before it in its form (Canvas's text entry). null when the usual rule stands: not
 * an editable region, labelled by the page (aria-labelledby), or no stand-in found. A frame editor
 * with no stand-in keeps its own name: some portals put the field's label there (D2L's "Comments").
 */
export function editorStandInLabel(ctx: ExtractorContext, el: Element): string | null {
  const isEditable = (el as HTMLElement).isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox'
  if (!isEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.getAttribute('aria-labelledby')) return null
  const doc = el.ownerDocument
  let frame: Element | null = null
  if (doc && (el === doc.body || el === doc.documentElement)) {
    try {
      frame = (doc.defaultView && doc.defaultView.frameElement) || null
    } catch (e) {}
  }
  if (!frame && !el.getAttribute('aria-label')) return null
  if (frame) {
    const framed = namedLabelText(ctx, frame)
    if (framed) return framed
  }
  const textarea = hiddenTextareaBeside(frame || el)
  if (!textarea) return null
  return namedLabelText(ctx, textarea) || textShownBefore(ctx, textarea) || null
}

/** Longest text taken as a field's visual label: past this it is instructions, not a label. */
const VISUAL_LABEL_MAX = 160

/** Regions whose text the page announces as it changes: messages, never a field's label. */
const LIVE_REGION = '[role="alert"], [role="status"], [role="log"], [role="marquee"], [role="timer"], [aria-live]:not([aria-live="off"])'

/**
 * The visual label of a field the page names nowhere (Canvas's text-entry hand-in, a Canvas quiz's
 * essay box, which otherwise went by its form name "question_5"): the nearest
 * shown text before it in reading order, inside its own form. Buttons, hidden parts and scripts are
 * passed over, and so is a message: text in a live region, or the same text the page announces in
 * one (Canvas's editor shows "Something went wrong" above the box and announces it). A shown field
 * met first means the text belongs to that field, and a block longer than a label is instructions.
 * '' when there is no form to bound the look, or nothing fits.
 */
function textShownBefore(ctx: ExtractorContext, anchor: Element): string {
  const form = anchor.closest('form, [role="form"]')
  if (!form) return ''
  const announced: string[] = []
  const doc = anchor.ownerDocument
  const live = doc ? doc.querySelectorAll(LIVE_REGION) : []
  for (let i = 0; i < live.length; i++) {
    const parts = [live[i]].concat(Array.prototype.slice.call(live[i].children))
    for (let j = 0; j < parts.length; j++) {
      const t = clean(parts[j].textContent)
      if (t) announced.push(t)
    }
  }
  const isMessage = (t: string): boolean => announced.indexOf(t) !== -1
  const take = (t: string): string => (t.length <= VISUAL_LABEL_MAX ? t : '')
  let cur: Node = anchor
  for (let steps = 0; steps < 200; steps++) {
    const prev: Node | null = cur.previousSibling
    if (!prev) {
      const up: Node | null = cur.parentNode
      if (!up || up === form) return ''
      cur = up
      continue
    }
    cur = prev
    if (prev.nodeType === 3) {
      const t = clean(prev.nodeValue)
      if (t && !isMessage(t)) return take(t)
      continue
    }
    if (prev.nodeType !== 1) continue
    const pel = prev as Element
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BUTTON)$/.test(pel.tagName) || (pel.getAttribute('role') || '').toLowerCase() === 'button') continue
    if (isHidden(pel) || pel.matches(LIVE_REGION)) continue
    if (pel.matches(OTHER_FIELD)) return ''
    const inner = pel.querySelectorAll(OTHER_FIELD)
    for (let i = 0; i < inner.length; i++) if (!isHidden(inner[i])) return ''
    const t = clean(extractMathAwareText(ctx, pel))
    if (t && !isMessage(t)) return take(t)
  }
  return ''
}

/** Fields an editor's container may not share with it: a shown one means the climb left the editor. */
const OTHER_FIELD = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'

/**
 * The single hidden textarea in the nearest ancestor that holds one (crossing shadow roots). The
 * climb stops at a form, at a second hidden textarea, and at an ancestor holding another shown field.
 */
function hiddenTextareaBeside(anchor: Element): Element | null {
  let cur: Element | null = anchor
  for (let depth = 0; cur && depth < STAND_IN_DEPTH; depth++) {
    const parent: Element | null =
      cur.parentElement || ((cur.getRootNode && (cur.getRootNode() as ShadowRoot).host) as Element | undefined) || null
    if (!parent || parent.tagName === 'BODY' || parent.tagName === 'HTML') return null
    const hidden: Element[] = []
    const fields = parent.querySelectorAll(OTHER_FIELD)
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]
      if (f === anchor || anchor.contains(f)) continue
      if (!isHidden(f)) return null
      if (f.tagName === 'TEXTAREA') hidden.push(f)
    }
    if (hidden.length > 1) return null
    if (hidden.length === 1) return hidden[0]
    if (parent.tagName === 'FORM') return null
    cur = parent
  }
  return null
}

/**
 * The label a control is given by name: aria-label, aria-labelledby, a `label[for]` (own root
 * first), an enclosing label (the control's own text left out). null when none names it ('' when
 * aria-labelledby names only blank text: that empty label stands, as it always has).
 */
export function namedLabelText(ctx: ExtractorContext, el: Element): string | null {
  const doc = el.ownerDocument
  const aria = el.getAttribute('aria-label')
  if (aria && clean(aria)) return clean(aria)

  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy && doc) {
    const parts = labelledBy
      .split(/\s+/)
      .map(function (id) {
        const ref = byIdInRoot(el, id) || doc.getElementById(id)
        return ref ? extractMathAwareText(ctx, ref) : ''
      })
      .filter(Boolean)
    if (parts.length) return clean(parts.join(' '))
  }

  if (el.id && doc) {
    try {
      const ownRoot = (el.getRootNode ? el.getRootNode() : doc) as Document | ShadowRoot
      const lbl =
        (ownRoot && ownRoot !== doc && ownRoot.querySelector ? ownRoot.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null) ||
        doc.querySelector('label[for="' + CSS.escape(el.id) + '"]')
      if (lbl) {
        const t = clean(extractMathAwareText(ctx, lbl))
        if (t) return t
      }
    } catch (e) {}
  }

  const parentLabel = el.closest && el.closest('label')
  if (parentLabel) {
    const cloneText = clean(extractMathAwareText(ctx, parentLabel, el))
    if (cloneText) return cloneText
  }
  return null
}
