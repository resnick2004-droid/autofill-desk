/**
 * Tabs the app opens only to read (course material, a table of contents, an outside page): the
 * safety floor under every reader (AGENTS.md "Reading tabs").
 *
 * Opening a page is a read only as long as nothing the page does next changes something somewhere
 * else. A course entry that is really the door to an outside tool looks like any other entry of
 * the course, at an address on the portal's own site, and no structure tells the two apart before
 * the page is opened; once opened, it hands the student over by sending the tool a form (an LTI
 * launch is a POST to the tool, from the tab or from a frame in it). On a homework tool that can
 * open an assignment or start an attempt.
 *
 * So the outcome is bounded instead: a reading tab may send a request that changes something
 * (any method but GET / HEAD / OPTIONS — HTTP says the others are not reads) only to the site it
 * was opened on or to the site of the page it is showing. A changing request to any other site is
 * refused before it leaves, whatever the page, the tool or the language. Pages keep working: a
 * portal's own requests, an outside page's requests to itself, and a sign-in round trip that comes
 * back to the opened site all pass.
 *
 * Only in the app's own browser, where requests can be seen (`request-hub.ts`). Pure.
 */
import { registrableSite } from './app-browser-start'
import { isChangingMethod } from './save-watch'

/**
 * Whether a reading tab refuses this request. `refusedSites`: sites this tab was already refused
 * for. A refused hand-off of the whole tab leaves the browser's error page standing at the tool's
 * own address, so "the page it is showing" would then name the tool; a site once refused stays
 * refused for that tab.
 */
export function readingTabRefuses(req: { method: string; url: string }, tab: { openedUrl: string; topUrl: string; refusedSites?: ReadonlySet<string> }): boolean {
  if (!isChangingMethod(req.method)) return false
  const site = registrableSite(req.url)
  // Not a web address (a blob, data the page made itself): nothing leaves the computer
  if (!site) return false
  if (site === registrableSite(tab.openedUrl)) return false
  if (tab.refusedSites && tab.refusedSites.has(site)) return true
  return site !== registrableSite(tab.topUrl)
}

/** The site a refused request was going to (kept per tab, see `readingTabRefuses`). */
export function refusedSiteOf(url: string): string {
  return registrableSite(url)
}
