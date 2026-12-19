/** Small DOM predicates and text helpers of the field extractor. */
import { clean } from '../shared/text'
import { CONTROL_ROLES } from './constants'

/** Hidden for the walk: hidden / aria-hidden (MathJax / KaTeX assistive copies excepted), display, visibility, opacity 0. */
export function isHidden(el: Node | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false
  const e = el as HTMLElement
  if (e.hidden || e.getAttribute('aria-hidden') === 'true') {
    // Don't skip MathJax/KaTeX assistive elements when we extract them explicitly below
    if (!e.classList || (!e.classList.contains('mjx-assistive-mml') && !e.classList.contains('katex-mathml'))) {
      return true
    }
  }
  const win = e.ownerDocument && e.ownerDocument.defaultView
  if (!win) return false
  const cs = win.getComputedStyle(e)
  if (!cs) return false
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true
  return false
}

/** A form control, an editable region or an element with a control role. */
export function isControlEl(n: Node | null | undefined): boolean {
  if (!n || n.nodeType !== 1) return false
  const e = n as Element
  const t = e.tagName
  if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'BUTTON') return true
  if (e.getAttribute('contenteditable') !== null && e.getAttribute('contenteditable') !== 'false') return true
  const role = (e.getAttribute('role') || '').toLowerCase()
  return Boolean(role && CONTROL_ROLES[role])
}

export function isInsideNavOrSearch(el: Element): boolean {
  let cur: Element | null = el
  while (cur && cur.nodeType === 1) {
    const tag = cur.tagName
    const role = (cur.getAttribute('role') || '').toLowerCase()
    if (tag === 'NAV' || role === 'navigation' || role === 'search') return true
    cur = cur.parentElement
  }
  return false
}

/** Safe inside a marker attribute: no double quotes, no marker brackets. */
export function attrSafe(s: unknown): string {
  return String(s || '').replace(/"/g, "'").split('[[').join('[ [').split(']]').join('] ]')
}

export function clip(s: unknown, max: number): string {
  const t = clean(s)
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

export function sameText(a: unknown, b: unknown): boolean {
  return clean(a).toLowerCase() === clean(b).toLowerCase()
}

// The id's element in the element's own root (its document or its shadow root), as the standard resolves it
export function byIdInRoot(el: Element, id: string): Element | null {
  if (!id) return null
  try {
    const root = (el.getRootNode ? el.getRootNode() : el.ownerDocument) as (Document | ShadowRoot) | null
    if (root && (root as Document).getElementById) return (root as Document).getElementById(id)
    if (root && root.querySelector) return root.querySelector('#' + CSS.escape(id))
  } catch (e) {}
  return null
}
