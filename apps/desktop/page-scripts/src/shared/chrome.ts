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
const LANDMARK_CHROME = 'nav, [role="navigation"], [role="search"], [role="contentinfo"], [role="banner"]'
const COMMAND_CHROME = '[role="toolbar"], [role="menubar"], [role="menu"], [role="tablist"]'
const SECTIONING = 'article, aside, main, nav, section, [role="article"], [role="main"], [role="region"], [role="complementary"]'

export function inPageChrome(el: Element | null | undefined): boolean {
  if (!el || !el.closest) return false
  if (el.closest(LANDMARK_CHROME) || el.closest(COMMAND_CHROME)) return true
  const edge = el.closest('footer, header')
  if (edge && !(edge.parentElement && edge.parentElement.closest(SECTIONING))) return true
  const app = el.closest('[role="application"]')
  return Boolean(app && app.tagName !== 'BODY' && app.tagName !== 'HTML' && !app.querySelector('main, [role="main"]'))
}
