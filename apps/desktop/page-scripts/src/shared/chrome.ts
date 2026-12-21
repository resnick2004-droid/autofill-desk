/**
 * Page chrome, by structure (no words, no product's class names): what frames the content instead
 * of being it.
 *
 *  - a navigation or search landmark;
 *  - the page's own footer or header (contentinfo, banner): a `footer` / `header` element counts
 *    only when it belongs to the page, not to an article or section inside it (the HTML rule);
 *  - a bar or menu of commands (toolbar, menubar, menu, tablist);
 *  - a widget that runs as its own application (an editor with its toolbar and status line), never
 *    an application region that holds the page's main content.
 */
const NAVIGATION_LANDMARK = 'nav, [role="navigation"]'
const EDGE_LANDMARK = '[role="search"], [role="contentinfo"], [role="banner"]'
const COMMAND_CHROME = '[role="toolbar"], [role="menubar"], [role="menu"], [role="tablist"]'
const SECTIONING = 'article, aside, main, nav, section, [role="article"], [role="main"], [role="region"], [role="complementary"]'

/**
 * Page chrome other than a navigation landmark: the search landmark, the page's own footer or
 * header, a bar or menu of commands, an editor's own frame. A course's table of contents is often
 * a navigation landmark itself, so the reader of one (course/outline.ts) asks this.
 */
export function inPageChromeOutsideNavigation(el: Element | null | undefined): boolean {
  if (!el || !el.closest) return false
  if (el.closest(EDGE_LANDMARK) || el.closest(COMMAND_CHROME)) return true
  const edge = el.closest('footer, header')
  if (edge && !(edge.parentElement && edge.parentElement.closest(SECTIONING))) return true
  const app = el.closest('[role="application"]')
  return Boolean(app && app.tagName !== 'BODY' && app.tagName !== 'HTML' && !app.querySelector('main, [role="main"]'))
}

export function inPageChrome(el: Element | null | undefined): boolean {
  if (!el || !el.closest) return false
  return Boolean(el.closest(NAVIGATION_LANDMARK)) || inPageChromeOutsideNavigation(el)
}

/**
 * The element itself begins page chrome by the same rules; its ancestors are not asked. For a walk
 * from the top of the page that carries what it is inside down through shadow roots and frames,
 * where `closest` stops at each root. A footer or header inside a web component counts as the
 * page's own only when no sectioning element holds the component.
 */
export function startsPageChrome(el: Element): boolean {
  if (!el.matches) return false
  if (el.matches(NAVIGATION_LANDMARK) || el.matches(EDGE_LANDMARK) || el.matches(COMMAND_CHROME)) return true
  if (el.matches('footer, header')) {
    let up: Element | null = composedParent(el)
    while (up) {
      if (up.matches(SECTIONING)) return false
      up = composedParent(up)
    }
    return true
  }
  return el.matches('[role="application"]') && el.tagName !== 'BODY' && el.tagName !== 'HTML' && !el.querySelector('main, [role="main"]')
}

function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement
  const root = el.parentNode as ShadowRoot | null
  return root && root.nodeType === 11 && root.host ? root.host : null
}
