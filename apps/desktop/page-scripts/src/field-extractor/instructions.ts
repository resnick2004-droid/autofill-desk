/**
 * The page's own instructions: the rendered text of the page's main content outside every question
 * block and outside navigation / banner / footer / complementary / search landmarks. Decided by
 * structure only: landmark roles (and their HTML equivalents), the question blocks, reading order.
 * Only when the page has question blocks.
 */
import { clean } from '../shared/text'
import { BLOCK_TAGS, IGNORE_TAGS, SKIP_LANDMARK_ROLES } from './constants'
import { isControlEl, isHidden } from './dom'

function isSkippedLandmark(el: Element): boolean {
  const role = (el.getAttribute('role') || '').toLowerCase()
  if (role) return Boolean(SKIP_LANDMARK_ROLES[role])
  const tg = el.tagName
  if (tg === 'NAV' || tg === 'ASIDE' || tg === 'SEARCH') return true
  if (tg === 'HEADER' || tg === 'FOOTER') {
    // banner / contentinfo unless scoped to a sectioning element or the main content
    let up = el.parentElement
    while (up) {
      const ut = up.tagName
      const ur = (up.getAttribute('role') || '').toLowerCase()
      if (ut === 'ARTICLE' || ut === 'ASIDE' || ut === 'MAIN' || ut === 'NAV' || ut === 'SECTION' || ur === 'main' || ur === 'article' || ur === 'region') return false
      up = up.parentElement
    }
    return true
  }
  return false
}

// Hidden as the accessibility tree has it: not rendered (display / visibility), hidden, inert or
// aria-hidden. Opacity does not hide text from it — a panel whose opening animation never ran
// (a tab in the background) still holds its text, and the page says it is open.
function hiddenFromAccessibility(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return true
  const win = el.ownerDocument && el.ownerDocument.defaultView
  const cs = win ? win.getComputedStyle(el) : null
  return Boolean(cs && (cs.display === 'none' || cs.visibility === 'hidden'))
}

/** The visible main landmark holding the block, else the block's document body. */
function instructionsRoot(box: Element): Element {
  const bdoc = box.ownerDocument || document
  try {
    const mains = bdoc.querySelectorAll('main, [role="main"]')
    for (let mi = 0; mi < mains.length; mi++) {
      if (!isHidden(mains[mi]) && mains[mi].contains(box)) return mains[mi]
    }
  } catch (e) {}
  return bdoc.body || bdoc.documentElement
}

function collectInstructions(root: Element, blocks: Element[], max: number): string {
  const parts: string[] = []
  let size = 0
  function visit(n: Node | null, depth: number): void {
    if (!n || depth > 200 || size > max * 2) return
    if (n.nodeType === 3) {
      const tt = clean(n.nodeValue)
      if (tt) {
        parts.push(tt + ' ')
        size += tt.length + 1
      }
      return
    }
    if (n.nodeType !== 1 && n.nodeType !== 11) return
    if (n.nodeType === 1) {
      const el = n as HTMLElement
      const ntag = el.tagName
      if (IGNORE_TAGS[ntag] || ntag === 'TEMPLATE' || ntag === 'IFRAME' || ntag === 'FRAME') return
      if (blocks.indexOf(el) !== -1) return
      if (hiddenFromAccessibility(el) || isSkippedLandmark(el) || isControlEl(el)) return
      if (ntag === 'IMG' || ntag === 'CANVAS' || String(ntag).toLowerCase() === 'svg') return
      if (BLOCK_TAGS[ntag]) parts.push('\n')
      if (el.shadowRoot) visit(el.shadowRoot, depth + 1)
    }
    for (let ci = 0; ci < n.childNodes.length; ci++) visit(n.childNodes[ci], depth + 1)
    if (n.nodeType === 1 && BLOCK_TAGS[(n as Element).tagName]) parts.push('\n')
  }
  visit(root, 0)
  const joined = parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
  return joined.length > max ? joined.slice(0, max - 1).trimEnd() + '…' : joined
}

// The question blocks the instructions stand outside of. With per-question submit controls they
// are those controls' blocks. Without (one submit for the page, or none left): the branches of
// the fields' nearest common container that hold a field, and the siblings built like them (same
// element, role and class — questions already answered, which hold no field any more).
function instructionBlocksFor(questionBoxes: Element[], fieldRepEl: { [fieldId: string]: Element }): Element[] {
  let instructionBlocks = questionBoxes.slice()
  if (instructionBlocks.length === 0) {
    try {
      const repEls: Element[] = []
      for (const rk in fieldRepEl) {
        if (fieldRepEl[rk]) repEls.push(fieldRepEl[rk])
      }
      if (repEls.length >= 2) {
        let common = repEls[0].parentElement
        while (common) {
          let holdsAll = true
          for (let rc = 1; rc < repEls.length; rc++) {
            if (!common.contains(repEls[rc])) {
              holdsAll = false
              break
            }
          }
          if (holdsAll) break
          common = common.parentElement
        }
        if (common) {
          const builtLike = function (el: Element): string {
            return el.tagName + '|' + (el.getAttribute('role') || '') + '|' + clean(el.getAttribute('class'))
          }
          const blockKinds: { [kind: string]: number } = {}
          const kids = common.children
          for (let kc = 0; kc < kids.length; kc++) {
            for (let rd = 0; rd < repEls.length; rd++) {
              if (kids[kc].contains(repEls[rd])) {
                instructionBlocks.push(kids[kc])
                blockKinds[builtLike(kids[kc])] = 1
                break
              }
            }
          }
          for (let kd = 0; kd < kids.length; kd++) {
            if (instructionBlocks.indexOf(kids[kd]) === -1 && blockKinds[builtLike(kids[kd])]) instructionBlocks.push(kids[kd])
          }
        }
      }
    } catch (e) {
      instructionBlocks = []
    }
  }
  return instructionBlocks
}

/** The page's instructions text ('' when the page has no question blocks). */
export function pageInstructionsText(questionBoxes: Element[], fieldRepEl: { [fieldId: string]: Element }, max: number): string {
  const instructionBlocks = instructionBlocksFor(questionBoxes, fieldRepEl)
  let pageInstructions = ''
  if (instructionBlocks.length > 0) {
    try {
      pageInstructions = collectInstructions(instructionsRoot(instructionBlocks[0]), instructionBlocks, max)
    } catch (e) {
      pageInstructions = ''
    }
  }
  return pageInstructions
}
