/**
 * Whether the page a task opened is the assignment's own page or an error the school's site showed
 * in its place: an upload folder closed after its end date ("Not authorized"), an item not open to
 * the student, a page that is gone, or a page that never loaded. Such a page is not the assignment:
 * its words are never the instructions, and with nothing in the course data either there is nothing
 * to write from, so the task stops and says it could not open the assignment.
 *
 * Judged from how the load ended, never from the page's wording (which is in the school's own words
 * and language):
 *   - the site answered the page with an HTTP error status (400 to 599), when the browser reports it
 *     (Navigation Timing `responseStatus`; 0 means it does not say);
 *   - the site sent the tab away from the address asked for to its error page: a path segment named
 *     `error` or `errors` (D2L closes a folder this way, to `/d2l/error/403`). A bare number in the
 *     path is never read as a status: `/assignments/450` is an item id after a module link's redirect;
 *   - the tab is not on a web address at all although one was asked for: the browser's own error
 *     page (`chrome-error://`), or nothing loaded (`about:blank`).
 *
 * Pure: no electron, no page access. The status read itself is `PAGE_RESPONSE_STATUS_READ`.
 */

export interface UnavailablePage {
  /** What the site answered, in plain words a student reads after "Couldn't open this assignment: ". */
  why: string
  /** The HTTP status the site answered or put in its error page's address, when known. */
  status?: number
}

/**
 * A one-line read of the status the site answered the tab's page with, as a string ('0' when the
 * browser does not report it: a page restored from memory, a browser without the field).
 */
export const PAGE_RESPONSE_STATUS_READ =
  "(function(){try{var n=performance.getEntriesByType('navigation')[0];return String((n&&n.responseStatus)||0)}catch(e){return '0'}})()"

/** The status from `PAGE_RESPONSE_STATUS_READ`'s answer; 0 when it says nothing usable. */
export function parsePageResponseStatus(raw: string | null | undefined): number {
  const n = Number(String(raw ?? '').trim())
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : 0
}

const ERROR_SEGMENT = new Set(['error', 'errors'])

function parsed(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** A path segment without its file extension, lower case: `Error.aspx` → `error`. */
function segmentName(s: string): string {
  let name = s
  try {
    name = decodeURIComponent(s)
  } catch {
    // a stray % in an address: the segment is read as written
  }
  return name.toLowerCase().replace(/\.[a-z0-9]+$/, '')
}

/** The status a site's error address carries next to its error segment (`/error/403`), or 0. */
function statusInErrorPath(segments: string[]): number {
  for (const s of segments) {
    const n = Number(segmentName(s))
    if (Number.isInteger(n) && n >= 400 && n <= 599) return n
  }
  return 0
}

function whyOf(status: number): string {
  if (status === 401 || status === 403) return 'your school’s site says you don’t have access to it (it may be closed, or not open yet)'
  if (status === 404 || status === 410) return 'your school’s site says it doesn’t exist anymore'
  return 'your school’s site showed an error page instead'
}

/**
 * The error the site showed in place of the asked-for page, or null when the tab holds a page of
 * its own. `askedUrl` is the address the task opened; `landedUrl` the tab's address once loaded.
 */
export function unavailablePage(p: { askedUrl: string; landedUrl: string; httpStatus?: number }): UnavailablePage | null {
  const asked = parsed(p.askedUrl)
  const landed = parsed(p.landedUrl)
  if (!asked || !/^https?:$/.test(asked.protocol) || !landed) return null
  if (!/^https?:$/.test(landed.protocol)) return { why: 'its page didn’t load' }
  const status = p.httpStatus ?? 0
  if (status >= 400 && status <= 599) return { why: whyOf(status), status }
  const moved = landed.origin !== asked.origin || landed.pathname.replace(/\/+$/, '') !== asked.pathname.replace(/\/+$/, '')
  if (!moved) return null
  const segments = landed.pathname.split('/').filter(Boolean)
  if (!segments.some((s) => ERROR_SEGMENT.has(segmentName(s)))) return null
  const inPath = statusInErrorPath(segments)
  return inPath ? { why: whyOf(inPath), status: inPath } : { why: whyOf(0) }
}

/** The task's note when it stops on such a page: what happened and that nothing was written. */
export function unavailablePageNote(page: UnavailablePage): string {
  return `Couldn’t open this assignment: ${page.why}. Nothing was written. Open it on the portal to check.`
}

/**
 * A page read from a tab that holds an error page, as the rest of the task may see it: without the
 * error page's words, so they never stand in for the assignment's instructions.
 */
export function withoutErrorPageText<T extends { documentText: string; contentText?: string; pageInstructions?: string }>(snap: T): T {
  const { pageInstructions: _instructions, ...rest } = snap
  return { ...rest, documentText: '', ...(snap.contentText !== undefined ? { contentText: '' } : {}) } as T
}
