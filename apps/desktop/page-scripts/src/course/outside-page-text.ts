/**
 * A page's whole readable text (electron/.../portal/course/course-context.ts
 * `OUTSIDE_PAGE_TEXT_SCRIPT`): visible text in document order, through open shadow roots and
 * same-site frames, one line per block. Also says whether the page reports itself hidden and whether
 * it shows a password box. Reads only. Returns `{ title, text, hidden, pw }`.
 */

const SKIP: Record<string, number> = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, HEAD: 1, META: 1, LINK: 1, OPTION: 1 }
const BLOCK =
  /^(address|article|aside|blockquote|br|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tr|ul)$/i

export function outsidePageText(): string {
  try {
    const out: string[] = []
    let pw = false
    let count = 0
    const walk = function (node: any, depth: number): void {
      if (!node || depth > 60 || count > 200000) return
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          const t = c.nodeValue
          if (t && /\S/.test(t)) out.push(t.replace(/\s+/g, ' '))
          continue
        }
        if (c.nodeType !== 1) continue
        count++
        const tag = c.tagName
        if (SKIP[tag] || SKIP[String(tag).toUpperCase()]) continue
        if (tag === 'INPUT') {
          if ((c.getAttribute('type') || '').toLowerCase() === 'password') pw = true
          continue
        }
        let cs: any = null
        try {
          cs = getComputedStyle(c)
        } catch (e) {}
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue
        if (c.getAttribute && c.getAttribute('aria-hidden') === 'true' && !c.shadowRoot && !c.firstElementChild) continue
        const block = BLOCK.test(tag) || (cs && /^(block|flex|grid|list-item|table|table-row)/.test(cs.display))
        if (block) out.push('\n')
        if (tag === 'IFRAME' || tag === 'FRAME') {
          try {
            const d = c.contentDocument
            if (d && d.body) walk(d.body, depth + 1)
          } catch (e) {}
        } else {
          if (c.shadowRoot) walk(c.shadowRoot, depth + 1)
          walk(c, depth + 1)
        }
        if (block) out.push('\n')
      }
    }
    walk(document.body, 0)
    const text = out
      .join(' ')
      .replace(/[ \t]*\n[ \t\n]*/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
    return JSON.stringify({ title: document.title || '', text: text, hidden: document.visibilityState === 'hidden', pw: pw })
  } catch (e) {
    return JSON.stringify({ title: '', text: '', hidden: true, pw: false })
  }
}
