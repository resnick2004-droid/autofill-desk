/**
 * The text a student can read under one element, and what that part of the page holds besides
 * text. Structure only: no words are read, no product's class names.
 *
 * `readableTextUnder` walks through open shadow roots (a web component's text is the page's text:
 * `innerText` stops at a shadow host), a host's shadow root before its own children, one line per
 * block, leaving out what is not rendered. Frames are not entered (their text is read where the caller reads frames). The
 * same walk as course/outside-page-text.ts, which reads a whole page and its frames.
 *
 * `pageHoldsUnder` counts the controls a student would act on: boxes to tick, other places to
 * answer, file hand-ins, and lists the addresses of the frames. Controls in page chrome
 * (shared/chrome.ts) and controls the student cannot see are left out; a file input counts whether
 * shown or not (it is very often hidden behind its button).
 */
import { inPageChrome } from './chrome'
import { isRendered } from './shown'

const SKIP: Record<string, number> = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, HEAD: 1, META: 1, LINK: 1, OPTION: 1, IFRAME: 1, FRAME: 1 }
const BLOCK =
  /^(address|article|aside|blockquote|br|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tr|ul)$/i
/** Elements looked at in one walk. */
const MAX_ELEMENTS = 200000
const MAX_DEPTH = 60

export function readableTextUnder(root: any): string {
  const out: string[] = []
  let count = 0
  const walk = function (node: any, depth: number): void {
    if (!node || depth > MAX_DEPTH || count > MAX_ELEMENTS) return
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        const t = c.nodeValue
        if (t && /\S/.test(t)) out.push(t.replace(/\s+/g, ' '))
        continue
      }
      if (c.nodeType !== 1) continue
      count++
      const tag = String(c.tagName).toUpperCase()
      if (SKIP[tag] || tag === 'INPUT') continue
      let cs: any = null
      try {
        cs = getComputedStyle(c)
      } catch (e) {}
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue
      if (c.getAttribute && c.getAttribute('aria-hidden') === 'true' && !c.shadowRoot && !c.firstElementChild) continue
      const block = BLOCK.test(tag) || (cs && /^(block|flex|grid|list-item|table|table-row)/.test(cs.display))
      if (block) out.push('\n')
      if (c.shadowRoot) walk(c.shadowRoot, depth + 1)
      walk(c, depth + 1)
      if (block) out.push('\n')
    }
  }
  try {
    if (root && root.shadowRoot) walk(root.shadowRoot, 0)
    walk(root, 0)
  } catch (e) {
    return ''
  }
  return out
    .join(' ')
    .replace(/[ \t]*\n[ \t\n]*/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** True when an open shadow root under the element (or its own) holds text. */
export function hasShadowText(root: any): boolean {
  let found = false
  let count = 0
  const look = function (node: any, depth: number, inShadow: boolean): void {
    if (!node || found || depth > MAX_DEPTH || count > MAX_ELEMENTS) return
    for (let c = node.firstChild; c && !found; c = c.nextSibling) {
      if (c.nodeType === 3) {
        if (inShadow && c.nodeValue && /\S/.test(c.nodeValue)) found = true
        continue
      }
      if (c.nodeType !== 1) continue
      count++
      const tag = String(c.tagName).toUpperCase()
      if (SKIP[tag] || tag === 'INPUT' || tag === 'SLOT') continue
      if (c.shadowRoot) look(c.shadowRoot, depth + 1, true)
      look(c, depth + 1, inShadow)
    }
  }
  try {
    if (root && root.shadowRoot) look(root.shadowRoot, 0, true)
    look(root, 0, false)
  } catch (e) {
    return false
  }
  return found
}

export interface PageHolds {
  /** Boxes to tick the student can see. */
  checkboxes: number
  /** Other places to answer the student can see: text boxes, choices, lists, editors. */
  fields: number
  /** File hand-ins (shown or not). */
  files: number
  /** Addresses of the frames (absolute, http or https), in page order. */
  frames: string[]
}

const NOT_A_FIELD: Record<string, number> = { hidden: 1, submit: 1, button: 1, reset: 1, image: 1, search: 1 }
const MAX_FRAMES = 12

export function pageHoldsUnder(root: any): PageHolds {
  const holds: PageHolds = { checkboxes: 0, fields: 0, files: 0, frames: [] }
  let count = 0
  const see = function (el: any): void {
    const tag = String(el.tagName).toUpperCase()
    if (tag === 'IFRAME' || tag === 'FRAME') {
      let src = ''
      try {
        src = el.src || el.getAttribute('src') || ''
      } catch (e) {}
      if (/^https?:\/\//i.test(src) && holds.frames.length < MAX_FRAMES && holds.frames.indexOf(src) < 0) holds.frames.push(src)
      return
    }
    const role = (el.getAttribute && el.getAttribute('role')) || ''
    const editable = el.getAttribute && (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true')
    const isControl = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editable || role === 'textbox' || role === 'checkbox' || role === 'radio' || role === 'combobox'
    if (!isControl) return
    const type = tag === 'INPUT' ? String(el.getAttribute('type') || 'text').toLowerCase() : ''
    if (tag === 'INPUT' && NOT_A_FIELD[type]) return
    if (inPageChrome(el) || el.disabled) return
    if (type === 'file') {
      holds.files++
      return
    }
    if (!isRendered(el)) return
    if (type === 'checkbox' || role === 'checkbox') holds.checkboxes++
    else holds.fields++
  }
  const walk = function (node: any, depth: number): void {
    if (!node || depth > MAX_DEPTH || count > MAX_ELEMENTS) return
    for (let c = node.firstElementChild; c; c = c.nextElementSibling) {
      count++
      see(c)
      if (c.shadowRoot) walk(c.shadowRoot, depth + 1)
      walk(c, depth + 1)
    }
  }
  try {
    if (root && root.shadowRoot) walk(root.shadowRoot, 0)
    walk(root, 0)
  } catch (e) {}
  return holds
}
