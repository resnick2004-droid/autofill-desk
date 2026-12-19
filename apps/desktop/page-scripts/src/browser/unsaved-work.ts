/**
 * Counts boxes the app wrote that still hold text (light DOM, shadow roots, same-origin frames),
 * for electron/.../browser/page-dialog.ts `buildUnsavedAppWorkScript`. A page that was submitted or
 * posted has navigated away, so anything left is unsaved. Returns the count as a string.
 */
import { AF_WRITTEN_ATTR } from '../shared/attributes'

export function unsavedAppWork(): string {
  let n = 0
  function scan(root: any, depth: number): void {
    if (!root || depth > 4) return
    let els: any = []
    try {
      els = root.querySelectorAll('[' + AF_WRITTEN_ATTR + ']')
    } catch (e) {}
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      let v = ''
      try {
        v = el.isContentEditable ? String(el.textContent || '') : String(el.value == null ? '' : el.value)
      } catch (e) {}
      if (v.trim()) n++
    }
    let all: any = []
    try {
      all = root.querySelectorAll('*')
    } catch (e) {}
    for (let j = 0; j < all.length && j < 20000; j++) {
      const a = all[j]
      if (a.shadowRoot) scan(a.shadowRoot, depth + 1)
      if (a.tagName === 'IFRAME') {
        try {
          if (a.contentDocument) scan(a.contentDocument, depth + 1)
        } catch (e) {}
      }
    }
  }
  scan(document, 0)
  return String(n)
}
