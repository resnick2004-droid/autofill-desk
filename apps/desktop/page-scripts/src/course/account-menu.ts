/**
 * The text of a page's account menu (electron/.../portal/course/course-context.ts
 * `ACCOUNT_MENU_TEXT_SCRIPT`): finds the sign-out control (by its own words, wherever it is, shown or
 * not, through open shadow roots), then returns the text lines of the largest container around it
 * that is still small (a menu, not the page). The signed-in person's name is in that menu on every
 * portal. Reads only; returns `{ text }`, '' when there is none.
 */

const RE = /^(log\s?out|sign\s?out|sign\s?off|log\s?off)$/i
const ATTRS = ['aria-label', 'title', 'text', 'alt']

function own(el: any): boolean {
  const c: string[] = []
  const t = (el.textContent || '').replace(/\s+/g, ' ').trim()
  if (t && t.length <= 24) c.push(t)
  for (let k = 0; k < ATTRS.length; k++) {
    const v = el.getAttribute && el.getAttribute(ATTRS[k])
    if (v) c.push(String(v).replace(/\s+/g, ' ').trim())
  }
  if (typeof el.value === 'string' && el.value) c.push(el.value.trim())
  for (let i = 0; i < c.length; i++) {
    if (RE.test(c[i])) return true
  }
  return false
}

function lines(root: any): string[] {
  const out: string[] = []
  function w(n: any, d: number): void {
    if (!n || d > 40 || out.length > 300) return
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        const t = (c.nodeValue || '').replace(/\s+/g, ' ').trim()
        if (t) out.push(t)
        continue
      }
      if (c.nodeType !== 1) continue
      const tg = String(c.tagName).toUpperCase()
      if (tg === 'SCRIPT' || tg === 'STYLE') continue
      for (let k = 0; k < ATTRS.length; k++) {
        const v = c.getAttribute && c.getAttribute(ATTRS[k])
        if (v && v.length <= 60) out.push(String(v).replace(/\s+/g, ' ').trim())
      }
      if (c.shadowRoot) w(c.shadowRoot, d + 1)
      w(c, d + 1)
    }
  }
  w(root, 0)
  return out
}

export function accountMenuText(): string {
  try {
    const found: any[] = []
    let count = 0
    const scan = function (root: any, depth: number): void {
      if (!root || depth > 40 || !root.querySelectorAll) return
      const els = root.querySelectorAll('*')
      for (let i = 0; i < els.length && found.length < 4 && count < 200000; i++) {
        const el = els[i]
        count++
        if (el.shadowRoot) scan(el.shadowRoot, depth + 1)
        if (el.firstElementChild && el.firstElementChild.firstElementChild) continue
        if (own(el)) found.push(el)
      }
    }
    scan(document, 0)
    let all: string[] = []
    for (let f = 0; f < found.length; f++) {
      let best: string[] | null = null
      let n = found[f]
      for (let up = 0; up < 14 && n; up++) {
        const ls = lines(n)
        if (ls.join('\n').length > 1500) break
        best = ls
        n = n.parentNode
        if (n && n.nodeType === 11) n = n.host || null
        if (n && n.nodeType === 9) n = null
      }
      if (best) all = all.concat(best)
    }
    return JSON.stringify({ text: all.join('\n').slice(0, 6000) })
  } catch (e) {
    return JSON.stringify({ text: '' })
  }
}
