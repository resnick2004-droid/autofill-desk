/**
 * Eval only: in a saved copy no page script runs, so the page's custom elements are never defined;
 * live, by the time a page was captured, they were. Pages that hide undefined elements until their
 * scripts load (a `:not(:defined)` style rule) would then hide every component from the extractor.
 * This defines each custom element name in the document (and its open shadow roots) as an empty
 * element class: no behaviour, only `:defined` matches as it did live. Run from a `<script>` tag the
 * eval puts in the saved page (electron/.../eval/case-pages.ts `DEFINE_CUSTOM_ELEMENTS`); it removes
 * that tag.
 */
export function defineCustomElements(): void {
  const seen: Record<string, number> = {}
  function scan(root: any): void {
    const all = root.querySelectorAll('*')
    for (let i = 0; i < all.length; i++) {
      const el = all[i]
      const n = el.localName || ''
      if (n.indexOf('-') > 0 && !seen[n]) {
        seen[n] = 1
        try {
          if (!customElements.get(n)) customElements.define(n, class extends HTMLElement {})
        } catch (e) {}
      }
      if (el.shadowRoot) scan(el.shadowRoot)
    }
  }
  try {
    scan(document)
  } catch (e) {}
  const s = document.currentScript
  if (s && s.parentNode) s.parentNode.removeChild(s)
}
