/**
 * Read-only description of the control the app is about to click (electron/.../bench/
 * course-capture.ts `buildDescribeNavControlScript`; the bench capture and the eval runner): the
 * element stamped `data-af-nav="<id>"` by the action map, searched through open shadow roots and
 * same-origin frames, described by its visible label (aria-label, aria-labelledby, text,
 * title/value, image alt), role and tag. Returns `{ found:false }` or `{ found, label, role, tag }`.
 */
import { AF_NAV_ATTR } from '../shared/attributes'

export interface DescribeNavControlArgs {
  /** The action map's id for the control (`data-af-nav` value) */
  id: string
}

function clean(t: unknown): string {
  return String(t || '').replace(/\s+/g, ' ').trim()
}

export function describeNavControl(args: DescribeNavControlArgs): string {
  const id = args.id
  function findIn(root: any): any {
    if (!root || !root.querySelector) return null
    const hit = root.querySelector('[' + AF_NAV_ATTR + '="' + CSS.escape(id) + '"]')
    if (hit) return hit
    const all = root.querySelectorAll('*')
    for (let i = 0; i < all.length; i++) {
      const el = all[i]
      if (el.shadowRoot) {
        const sh = findIn(el.shadowRoot)
        if (sh) return sh
      }
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            const fh = findIn(el.contentDocument)
            if (fh) return fh
          }
        } catch (e) {}
      }
    }
    return null
  }
  const el = findIn(document)
  if (!el) return JSON.stringify({ found: false })
  let label = clean(el.getAttribute('aria-label'))
  if (!label && el.getAttribute('aria-labelledby')) {
    const d = el.ownerDocument
    label = clean(
      el
        .getAttribute('aria-labelledby')
        .split(/\s+/)
        .map(function (x: string) {
          const n = d.getElementById(x)
          return n ? n.textContent : ''
        })
        .join(' ')
    )
  }
  if (!label) label = clean(el.textContent)
  if (!label) label = clean(el.getAttribute('title') || el.getAttribute('value'))
  if (!label && el.querySelector) {
    const img = el.querySelector('img[alt]')
    if (img) label = clean(img.getAttribute('alt'))
  }
  return JSON.stringify({ found: true, label: label.slice(0, 160), role: el.getAttribute('role') || '', tag: String(el.tagName || '').toLowerCase() })
}
