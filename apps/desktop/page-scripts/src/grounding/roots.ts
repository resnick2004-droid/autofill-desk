/**
 * The roots the grounding scripts search: the document, then every open shadow root found in a root
 * already listed (breadth first; the first 40 roots are searched for more). Frames are not entered.
 */
export function collectShadowRoots(): any[] {
  const roots: any[] = [document]
  for (let ri = 0; ri < roots.length && ri < 40; ri++) {
    try {
      roots[ri].querySelectorAll('*').forEach(function (el: any) {
        if (el.shadowRoot) roots.push(el.shadowRoot)
      })
    } catch (e) {}
  }
  return roots
}
