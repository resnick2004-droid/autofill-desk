/** Grading feedback shown next to an answered control (a correct / incorrect mark). */
import { isHidden } from './dom'

export type FieldFeedback = 'correct' | 'incorrect' | null

const OTHER_CONTROLS_SEL = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="radio"]), textarea, select'
const MARK_SEL = 'img, span, svg, i, [aria-label], [title]'

function classifyMarker(node: Element | null): FieldFeedback {
  if (!node || node.nodeType !== 1 || isHidden(node)) return null
  const r = node.getBoundingClientRect ? node.getBoundingClientRect() : { width: 0, height: 0 }
  if (r.width < 4 || r.height < 4) return null
  const className = (node as HTMLElement).className
  const sig = (
    (node.getAttribute('alt') || '') +
    ' ' +
    (node.getAttribute('aria-label') || '') +
    ' ' +
    (node.getAttribute('title') || '') +
    ' ' +
    (typeof className === 'string' ? className : '')
  ).toLowerCase()
  // A mark's class names often glue a prefix to the word ("icon-correct", "markwrong", a library's
  // or a product's own prefix): a class token that ENDS in the word counts, whatever the prefix.
  const tokens = typeof className === 'string' ? className.toLowerCase().split(/\s+/) : []
  const tokenEnds = function (re: RegExp): boolean {
    for (let i = 0; i < tokens.length; i++) if (tokens[i] && re.test(tokens[i])) return true
    return false
  }
  if (/\b(incorrect|wrong|mark-?wrong|mark-?incorrect|icon-?incorrect|red-?x)\b/.test(sig) || tokenEnds(/(?:incorrect|wrong)$/)) return 'incorrect'
  if ((/\b(correct|mark-?correct|icon-?correct)\b/.test(sig) || tokenEnds(/correct$/)) && !/incorrect/.test(sig)) return 'correct'
  return null
}

function scanForMarker(node: Element | null): FieldFeedback {
  if (!node || node.nodeType !== 1) return null
  const selfRes = classifyMarker(node)
  if (selfRes) return selfRes
  if (node.querySelectorAll && !node.querySelector(OTHER_CONTROLS_SEL)) {
    const sub = node.querySelectorAll(MARK_SEL)
    for (let k = 0; k < sub.length; k++) {
      const kRes = classifyMarker(sub[k])
      if (kRes) return kRes
    }
  }
  return null
}

export function detectFieldFeedback(el: Element): FieldFeedback {
  const direct = classifyMarker(el)
  if (direct) return direct

  const sibs = [el.nextElementSibling, el.previousElementSibling]
  for (let s = 0; s < sibs.length; s++) {
    const sm = scanForMarker(sibs[s])
    if (sm) return sm
  }

  // Walk up up to 4 tight wrapper levels (e.g. WebAssign wraps <input> in 2-3 nested spans before the sibling [IMG: Incorrect]!)
  // while strictly stopping if a wrapper encloses >1 distinct text/select input so sibling feedback never leaks.
  let p = el.parentElement
  for (let lvl = 0; lvl < 4 && p && p !== el.ownerDocument.body; lvl++) {
    const otherControls = p.querySelectorAll(OTHER_CONTROLS_SEL)
    if (otherControls.length > 1) break
    const pm = classifyMarker(p)
    if (pm) return pm
    const marks = p.querySelectorAll(MARK_SEL)
    for (let m = 0; m < marks.length; m++) {
      const mRes = classifyMarker(marks[m])
      if (mRes) return mRes
    }
    // Also check this wrapper's immediate next sibling (common when feedback icon sits right after the input wrapper span)
    const nextSibMark = scanForMarker(p.nextElementSibling)
    if (nextSibMark) return nextSibMark
    p = p.parentElement
  }
  return null
}
