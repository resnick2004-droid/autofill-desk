/**
 * A dialog the page has opened over itself, by structure and outcome (no words). A shown element
 * that is a dialog (`<dialog>`, the dialog or alertdialog role) is modal when
 *  - it says so: the browser's own `:modal`, `aria-modal="true"`, an alert dialog; or
 *  - the page outside it is hidden from assistive technology or inert (how a dialog is made modal
 *    without `aria-modal`; the local Canvas's "restore auto-save?" dialog, 2026-12-12); or
 *  - the page behind it cannot be reached by the pointer (the dialog or its backdrop covers the
 *    window).
 * Everything behind such a dialog is out of reach for the student, so a place to write that sits
 * there is not reachable until the dialog is answered. Pages keep closed dialogs in the document:
 * only a shown one counts; a panel with the dialog role that leaves the page in reach is not modal.
 *
 * Returns JSON `{ open, label, seen }`: the label is the dialog's own name (aria-label, the element
 * aria-labelledby points at, else its first heading), cut short; `seen` is what the probe made of
 * each dialog element (dev harness). The app never answers the dialog (browser/page-dialog.ts): the
 * student is told it is there.
 */
import { isRendered } from '../shared/shown'
import { clean } from '../shared/text'

const LABEL_MAX = 80

/** The dialog says it is modal: the browser's own modal `<dialog>`, `aria-modal`, an alert dialog. */
function declaresModal(el: any): boolean {
  if (el.tagName === 'DIALOG') {
    try {
      if (el.matches(':modal')) return true
    } catch (e) {}
  }
  const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase()
  const modal = String(el.getAttribute('aria-modal') || '').toLowerCase()
  // An alert dialog interrupts the page by definition (WAI-ARIA): modal unless it says it is not
  if (role === 'alertdialog') return modal !== 'false'
  return modal === 'true'
}

function viewport(doc: Document): { w: number; h: number } {
  const win: any = doc.defaultView || window
  return { w: win.innerWidth || doc.documentElement.clientWidth || 0, h: win.innerHeight || doc.documentElement.clientHeight || 0 }
}

/**
 * The page outside the dialog is taken away from assistive technology or made inert: the way a
 * dialog is made modal without `aria-modal`. At some level above the dialog, a sibling branch that
 * fills at least half the window each way is `aria-hidden` or `inert`.
 */
function outsideIsHidden(el: any, doc: Document): boolean {
  const vp = viewport(doc)
  if (!vp.w || !vp.h) return false
  let p = el
  for (let up = 0; p && p.parentElement && up < 40; up++) {
    const sibs = p.parentElement.children
    for (let i = 0; i < sibs.length; i++) {
      const s = sibs[i]
      if (s === p) continue
      if (s.getAttribute('aria-hidden') !== 'true' && !s.hasAttribute('inert')) continue
      try {
        const r = s.getBoundingClientRect()
        if (r.width >= vp.w / 2 && r.height >= vp.h / 2) return true
      } catch (e) {}
    }
    p = p.parentElement
  }
  return false
}

/**
 * The page behind the dialog cannot be reached by the pointer: at every point sampled near the
 * window's edges the topmost element belongs to the dialog — the dialog itself, or a layer laid
 * over the whole window (fixed or absolute, at least nine tenths of it each way) that holds the
 * dialog or holds nothing but itself (a backdrop).
 */
function blocksThePage(el: any, doc: Document): boolean {
  const vp = viewport(doc)
  const win: any = doc.defaultView || window
  if (vp.w < 40 || vp.h < 40 || !doc.elementFromPoint) return false
  const xs = [8, vp.w / 2, vp.w - 8]
  const ys = [8, vp.h / 2, vp.h - 8]
  let sampled = 0
  for (let i = 0; i < xs.length; i++) {
    for (let j = 0; j < ys.length; j++) {
      if (i === 1 && j === 1) continue
      let hit: any = null
      try {
        hit = doc.elementFromPoint(xs[i], ys[j])
      } catch (e) {}
      if (!hit) return false
      sampled++
      if (el.contains(hit)) continue
      let layer = false
      try {
        const cs = win.getComputedStyle(hit)
        const r = hit.getBoundingClientRect()
        const covers = r.width >= vp.w * 0.9 && r.height >= vp.h * 0.9
        const laid = cs.position === 'fixed' || cs.position === 'absolute'
        layer = covers && laid && (hit.contains(el) || !clean(hit.textContent || ''))
      } catch (e) {}
      if (!layer) return false
    }
  }
  return sampled > 0
}

function isDialogElement(el: any): boolean {
  if (el.tagName === 'DIALOG') return true
  const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase()
  return role === 'dialog' || role === 'alertdialog'
}

function isModal(el: any, doc: Document): boolean {
  if (!isDialogElement(el)) return false
  return declaresModal(el) || outsideIsHidden(el, doc) || blocksThePage(el, doc)
}

function shown(el: any): boolean {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false
  if (!isRendered(el)) return false
  try {
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  } catch (e) {
    return true
  }
}

function labelOf(el: any, doc: Document): string {
  let label = clean(el.getAttribute('aria-label') || '')
  if (!label) {
    const ids = String(el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    const parts: string[] = []
    for (let i = 0; i < ids.length; i++) {
      const t = doc.getElementById(ids[i])
      if (t) parts.push(clean(t.textContent || ''))
    }
    label = clean(parts.join(' '))
  }
  if (!label) {
    const h = el.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')
    if (h) label = clean(h.textContent || '')
  }
  return label.slice(0, LABEL_MAX)
}

/** What the probe saw of one dialog element, for the dev harness (why it did or did not count). */
function seenOf(el: any, doc: Document): Record<string, unknown> {
  let w = 0
  let h = 0
  try {
    const r = el.getBoundingClientRect()
    w = Math.round(r.width)
    h = Math.round(r.height)
  } catch (e) {}
  return {
    tag: String(el.tagName || '').toLowerCase(),
    role: String(el.getAttribute('role') || ''),
    ariaModal: String(el.getAttribute('aria-modal') || ''),
    ariaHidden: String(el.getAttribute('aria-hidden') || ''),
    rendered: isRendered(el),
    declaresModal: declaresModal(el),
    outsideHidden: outsideIsHidden(el, doc),
    blocksPage: blocksThePage(el, doc),
    w: w,
    h: h,
    label: labelOf(el, doc).slice(0, 60)
  }
}

export function openModalDialog(): string {
  const found: { open: boolean; label: string; seen: Array<Record<string, unknown>> } = { open: false, label: '', seen: [] }
  function scan(root: any, doc: Document, depth: number): boolean {
    if (!root || depth > 4) return false
    let els: any = []
    try {
      els = root.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"], [aria-modal]')
    } catch (e) {}
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      if (found.seen.length < 8) found.seen.push(seenOf(el, doc))
      if (shown(el) && isModal(el, doc)) {
        found.open = true
        found.label = labelOf(el, doc)
        return true
      }
    }
    let all: any = []
    try {
      all = root.querySelectorAll('*')
    } catch (e) {}
    for (let j = 0; j < all.length && j < 20000; j++) {
      const a = all[j]
      if (a.shadowRoot && scan(a.shadowRoot, doc, depth + 1)) return true
      if (a.tagName === 'IFRAME') {
        try {
          if (a.contentDocument && scan(a.contentDocument, a.contentDocument, depth + 1)) return true
        } catch (e) {}
      }
    }
    return false
  }
  try {
    scan(document, document, 0)
  } catch (e) {}
  return JSON.stringify(found)
}
