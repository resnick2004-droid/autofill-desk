/**
 * Portal scout: reads ALL visible text top-to-bottom (main document + open shadow roots + same-origin
 * frames), hoists to-do / upcoming / sidebar widgets and leaf tables, and captures every link with its
 * surrounding row or card. Returns the PortalScoutSnapshot JSON (electron/.../portal/types.ts).
 */
import { afScanEmbeddedFrames } from '../shared/embedded-frames'
import { clean as cleanInline } from '../shared/text'
import { collectOpenRoots } from './roots'

function cleanMultiline(s: unknown): string {
  return String(s || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(function (line) {
      return line.replace(/\t+/g, ' | ').replace(/ {2,}/g, ' ').trim()
    })
    .filter(Boolean)
    .join('\n')
}

function isHidden(el: any): boolean {
  if (!el || el.nodeType !== 1) return true
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const cs = win.getComputedStyle(el)
  return !cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0'
}

/**
 * A control the student can actually see: rendered, with everything that contains it rendered too.
 * `isHidden` reads the element's own style, and `display` is not inherited: a field inside a
 * folded-away dialog still computes as shown. A portal page can carry a password field in such a
 * dialog on every signed-in page; counted as shown, it made a real assignment page read as a
 * sign-in wall (measured on a real page, 2026-12-12).
 */
function isRendered(el: any): boolean {
  try {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    return el.getClientRects().length > 0
  } catch (e) {
    return true
  }
}

interface ScoutLink {
  text: string
  href: string
  context: string
}

export function portalScout(): string {
  const roots: any[] = collectOpenRoots()

  let formControlCount = 0
  let hasPasswordInput = false
  const links: ScoutLink[] = []
  const seenHref = new Set<string>()
  const prioritySections: string[] = []
  const structuredTables: string[] = []

  for (let r = 0; r < roots.length; r++) {
    const root = roots[r]
    if (!root.querySelectorAll) continue

    root.querySelectorAll('input, textarea, select, [contenteditable="true"]').forEach(function (el: any) {
      if (isHidden(el) || !isRendered(el)) return
      if (el.tagName === 'INPUT') {
        const t = (el.type || 'text').toLowerCase()
        if (t === 'password') {
          hasPasswordInput = true
          return
        }
        if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].indexOf(t) >= 0) return
      }
      const nav = el.closest && el.closest('nav, [role="search"]')
      if (nav) return
      formControlCount++
    })

    // Preserve leaf structured assignment tables (skip outer layout wrappers that contain nested tables)
    root.querySelectorAll('table, [role="table"], [role="grid"]').forEach(function (tbl: any) {
      if (isHidden(tbl)) return
      if (tbl.tagName === 'TABLE' && tbl.querySelector('table')) return
      const rows = tbl.querySelectorAll('tr, [role="row"]')
      if (!rows || rows.length < 2) return
      const formatted: string[] = []
      for (let ri = 0; ri < rows.length && ri < 80; ri++) {
        const row = rows[ri]
        if (isHidden(row)) continue
        const cells = row.querySelectorAll('th, td, [role="columnheader"], [role="cell"], [role="gridcell"]')
        const parts: string[] = []
        let nonEmpty = 0
        for (let ci = 0; ci < cells.length; ci++) {
          const cellTxt = cleanInline(cells[ci].innerText || cells[ci].textContent || '')
          if (cellTxt) nonEmpty++
          parts.push(cellTxt ? cellTxt.slice(0, 140) : '\u2014')
        }
        if (nonEmpty >= 2) formatted.push(parts.join(' | '))
      }
      if (formatted.length >= 2) {
        structuredTables.push(formatted.join('\n').slice(0, 6000))
      }
    })

    // Hoist To-Do, Upcoming, Due, and Sidebar panels to the top with line breaks preserved
    root
      .querySelectorAll('aside, [class*="todo" i], [id*="todo" i], [class*="upcoming" i], [class*="planner" i], [aria-label*="to do" i], [aria-label*="coming up" i]')
      .forEach(function (sec: any) {
        if (isHidden(sec)) return
        const txt = cleanMultiline(sec.innerText || sec.textContent || '')
        if (txt.length >= 20 && txt.length <= 5000) {
          prioritySections.push(txt)
        }
      })

    root.querySelectorAll('a[href]').forEach(function (a: any) {
      if (isHidden(a)) return
      const href = a.href || ''
      if (!href || !/^https?:\/\//i.test(href)) return
      if (href === window.location.href || href.endsWith('#')) return
      const text = cleanInline(a.innerText || a.textContent || a.getAttribute('aria-label') || '')
      if (!text || text.length < 2) return
      const card = a.closest('tr, [role="row"], li, article, [class*="todo" i], [class*="planner" i], [class*="assignment" i], [class*="upcoming" i], [class*="card" i], section')
      let ctx = ''
      if (card && (card.tagName === 'TR' || card.getAttribute('role') === 'row')) {
        const rowCells = card.querySelectorAll('th, td, [role="cell"], [role="gridcell"]')
        const cParts: string[] = []
        for (let k = 0; k < rowCells.length; k++) {
          const ct = cleanInline(rowCells[k].innerText || rowCells[k].textContent || '')
          if (ct) cParts.push(ct)
        }
        ctx = cParts.join(' | ')
      } else if (card) {
        ctx = cleanInline(card.innerText || card.textContent || '')
      }
      if (ctx.length < text.length + 12 && a.parentElement && a.parentElement.parentElement) {
        ctx = cleanInline(a.parentElement.parentElement.innerText || a.parentElement.parentElement.textContent || '')
      }
      ctx = (ctx || text).slice(0, 320)
      const key = href + '|' + text.slice(0, 60)
      if (seenHref.has(key)) return
      seenHref.add(key)
      links.push({ text: text.slice(0, 140), href: href, context: ctx })
    })
  }

  // Collect visible text from open shadow roots & same-origin frames with line breaks preserved
  const shadowChunks: string[] = []
  const seenShadow = new Set<string>()
  for (let sIdx = 1; sIdx < roots.length; sIdx++) {
    const sRoot = roots[sIdx]
    try {
      const rawTxt = sRoot.body ? sRoot.body.innerText || sRoot.body.textContent || '' : sRoot.textContent || ''
      const cleaned = cleanMultiline(rawTxt)
      if (cleaned.length >= 16 && !seenShadow.has(cleaned.slice(0, 120))) {
        seenShadow.add(cleaned.slice(0, 120))
        shadowChunks.push(cleaned.slice(0, 2500))
      }
    } catch (e) {}
  }

  const tableBlock = structuredTables.length
    ? '[STRUCTURED ASSIGNMENT TABLES (COLUMNS SEPARATED BY |)]\n' + Array.from(new Set(structuredTables)).join('\n---\n').slice(0, 12000) + '\n\n'
    : ''
  const hoisted = prioritySections.length
    ? '[PRIORITY TO-DO & SIDEBAR WIDGETS]\n' + Array.from(new Set(prioritySections)).join('\n---\n').slice(0, 8000) + '\n\n'
    : ''
  const shadowText = shadowChunks.length ? '[EMBEDDED WIDGETS & SHADOW DOM]\n' + shadowChunks.join('\n---\n').slice(0, 9000) + '\n\n' : ''
  const bodyText = cleanMultiline(document.body ? document.body.innerText : '').slice(0, 16000)
  const pageText = (tableBlock + hoisted + shadowText + '[FULL PAGE TOP-TO-BOTTOM]\n' + bodyText).slice(0, 36000)
  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageText: pageText,
    links: links.slice(0, 200),
    formControlCount: formControlCount,
    hasPasswordInput: hasPasswordInput,
    embeddedFrames: (function () {
      try {
        return afScanEmbeddedFrames()
      } catch (e) {
        return undefined
      }
    })()
  })
}
