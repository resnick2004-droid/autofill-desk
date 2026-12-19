/** The roots the portal scripts read: the document, every open shadow root (nested), readable same-origin frames. */

export type PageRoot = Document | ShadowRoot

/**
 * The document first, then each open shadow root and each same-origin frame's document (one that has
 * a body) in document order, each followed by the roots inside it. Errors (a frame that cannot be
 * read) are skipped.
 */
export function collectOpenRoots(): PageRoot[] {
  const roots: PageRoot[] = [document]
  function collectRoots(root: any): void {
    try {
      const all = root.querySelectorAll ? root.querySelectorAll('*') : []
      for (let i = 0; i < all.length; i++) {
        const el = all[i]
        if (el.shadowRoot) {
          roots.push(el.shadowRoot)
          collectRoots(el.shadowRoot)
        }
        if (el.tagName === 'IFRAME') {
          try {
            if (el.contentDocument && el.contentDocument.body) {
              roots.push(el.contentDocument)
              collectRoots(el.contentDocument)
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
  }
  collectRoots(document)
  return roots
}
