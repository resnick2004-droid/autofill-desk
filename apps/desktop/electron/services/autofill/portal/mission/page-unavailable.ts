/**
 * Whether the page a task opened is the assignment's own page or an error the school's site showed
 * in its place: an upload folder closed after its end date ("Not authorized"), an item not open to
 * the student, a page that is gone, or a page that never loaded. Such a page is not the assignment:
 * its words are never the instructions, and with nothing in the course data either there is nothing
 * to write from, so the task stops and says it could not open the assignment.
 *
 * Judged from how the load ended and what the page holds, never from the site's wording (which is in
 * the school's own words and language):
 *   - the site answered the page with an HTTP error status (400 to 599), when the browser reports it
 *     (Navigation Timing `responseStatus`; 0 means it does not say);
 *   - the site sent the tab away from the address asked for to its error page: a path segment named
 *     `error` or `errors` (D2L closes a folder this way, to `/d2l/error/403`). A bare number in the
 *     path is never read as a status: `/assignments/450` is an item id after a module link's redirect;
 *   - the site sent the tab away from the task's address to its course's own home page, the address
 *     the class map holds for the course. A task's page is never its course's home page, and the
 *     course page names other tasks, so its words are not read for this. Moodle answers an activity
 *     hidden from students in a visible course this way: a 303 redirect to the course page with an
 *     alert ("Sorry, this activity is currently hidden"), the course's other activities listed below
 *     it (local Moodle 5.0 test bed, 2026-12-21);
 *   - the tab is not on a web address at all although one was asked for: the browser's own error
 *     page (`chrome-error://`), or nothing loaded (`about:blank`);
 *   - the site answered the asked address itself, with an OK status, with a page that is not the task's:
 *     a few lines with nowhere to work that never name the task (`errorShownInPlace`). Moodle answers
 *     every activity of a course hidden from students this way: "This course is currently unavailable
 *     to students" and a Continue button, status 200, no redirect (local Moodle 5.0 test bed,
 *     2026-12-21). The task's own name is the one thing read from such a page, so this works in any
 *     language as well.
 *
 * Pure: no electron, no page access. The status read itself is `PAGE_RESPONSE_STATUS_READ`.
 */

export interface UnavailablePage {
  /** What the site answered, in plain words a student reads after "Couldn't open this assignment: ". */
  why: string
  /** The HTTP status the site answered or put in its error page's address, when known. */
  status?: number
  /** The site sent the tab to the course's own home page instead. */
  courseHome?: true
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

const COURSE_HOME_WHY = 'your school’s site sent you to the course page instead (it may be hidden, or not open yet)'

/**
 * Whether `landed` is the course's home page. A site's course pages are often one script told apart by
 * its query (`/course/view.php?id=22` and `?id=23` are two courses), so each query value of the home
 * address must be in the landed one too; extra values (a section) and the hash are left aside.
 */
function isCourseHome(landed: URL, home: URL | null): boolean {
  if (!home || !/^https?:$/.test(home.protocol)) return false
  if (landed.origin !== home.origin || landed.pathname.replace(/\/+$/, '') !== home.pathname.replace(/\/+$/, '')) return false
  return [...home.searchParams].every(([k, v]) => landed.searchParams.getAll(k).includes(v))
}

function whyOf(status: number): string {
  if (status === 401 || status === 403) return 'your school’s site says you don’t have access to it (it may be closed, or not open yet)'
  if (status === 404 || status === 410) return 'your school’s site says it doesn’t exist anymore'
  return 'your school’s site showed an error page instead'
}

/** What the tab's page shows, read to tell an error shown at the asked address from the task's page. */
export interface ShownPage {
  /** The task's name on the checklist. */
  taskTitle: string
  /** The page's title. */
  title: string
  /** Everything the page reads, its menus included (`documentText`). */
  text: string
  /** What the page itself says, without its menus, header and footer (`contentText`), when known. */
  ownText?: string
  /** It holds somewhere to work: an answer field, a file upload, a question's own submit, a visible frame. */
  workable: boolean
}

/** The page parts `shownPageOf` reads (a `DomPageSnapshot` of browser/types.ts has them all). */
export interface ShownPageSource {
  title: string
  documentText: string
  contentText?: string
  fields: unknown[]
  hasFileUpload?: boolean
  stepSubmitGroups?: unknown[]
  embeddedFrames?: { frames: Array<{ visible: boolean }> }
}

export function shownPageOf(snap: ShownPageSource, taskTitle: string): ShownPage {
  return {
    taskTitle,
    title: snap.title,
    text: snap.documentText,
    ...(snap.contentText !== undefined ? { ownText: snap.contentText } : {}),
    workable:
      snap.fields.length > 0 ||
      Boolean(snap.hasFileUpload) ||
      (snap.stepSubmitGroups?.length ?? 0) > 0 ||
      Boolean(snap.embeddedFrames?.frames.some((f) => f.visible))
  }
}

/**
 * The most a page may say of its own (its page marks left out) and still be read as an error message
 * rather than a task's page. Moodle's notice for a hidden course reads 112 characters, its top bar's
 * words included (local Moodle 5.0 test bed); a page longer than this that never names the task (a
 * reading, a course page) is left to the rest of the task.
 */
export const ERROR_PAGE_MAX_CHARS = 400

/**
 * The extractor's marks in a page's text (browser/dom-extractor.ts): a control, kept in `contentText`
 * even when a safety pass dropped it as a search box or a comment box, or a picture. The bracketed
 * list a choice's mark may carry is part of it (as portal/safety/non-answer-controls.ts reads them).
 */
const PAGE_MARK = /\[\[(?:INPUT|TEXTAREA|SELECT|CHECKBOX|RADIO|FIGURE)\b[^[\]]*(?:\[[^\]]*\])?[^[\]]*\]\]/g
const FIGURE_MARK = /\[\[FIGURE\b/

/** Case and accents set aside, so a name matches however the page writes it. */
function folded(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
}

/**
 * The words that name a task: runs of letters and digits in any script, two characters or more, a
 * bare number left out ("Quiz 3" is named by "quiz").
 */
function nameWords(title: string): string[] {
  const words = folded(title).match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(words.filter((w) => w.length >= 2 && !/^\p{N}+$/u.test(w)))]
}

/**
 * Whether the page's words name the task: at least half of the words of its name appear in them.
 * A name with no word to look for counts as named, since nothing can be told from it.
 */
function pageNamesTask(taskTitle: string, pageWords: string): boolean {
  const words = nameWords(taskTitle)
  if (words.length === 0) return true
  const text = folded(pageWords)
  return words.filter((w) => text.includes(w)).length * 2 >= words.length
}

/**
 * The site's own message at the asked address instead of the task's page: a page that says a little
 * (but not nothing: a blank page or a document viewer reads empty), holds nowhere to work, and names
 * the task nowhere, its title and menus included. An assignment's own page names it; an error page
 * never does, since the site does not say what was refused.
 */
export function errorShownInPlace(page: ShownPage): boolean {
  if (page.workable) return false
  const own = page.ownText ?? page.text
  // a picture may be the task itself (a scanned worksheet), whatever the words around it say
  if (FIGURE_MARK.test(own)) return false
  const says = own.replace(PAGE_MARK, ' ').replace(/\s+/g, ' ').trim().length
  if (says === 0 || says > ERROR_PAGE_MAX_CHARS) return false
  return !pageNamesTask(page.taskTitle, `${page.title}\n${page.text}`)
}

/**
 * The error the site showed in place of the asked-for page, or null when the tab holds a page of
 * its own. `askedUrl` is the address the task opened; `landedUrl` the tab's address once loaded;
 * `page` what the tab shows, for an error answered at the asked address with an OK status;
 * `courseUrl` the course's home page from the class map, when the task's course is mapped.
 */
export function unavailablePage(p: { askedUrl: string; landedUrl: string; httpStatus?: number; page?: ShownPage; courseUrl?: string }): UnavailablePage | null {
  const asked = parsed(p.askedUrl)
  const landed = parsed(p.landedUrl)
  if (!asked || !/^https?:$/.test(asked.protocol) || !landed) return null
  if (!/^https?:$/.test(landed.protocol)) return { why: 'its page didn’t load' }
  const status = p.httpStatus ?? 0
  if (status >= 400 && status <= 599) return { why: whyOf(status), status }
  const moved = landed.origin !== asked.origin || landed.pathname.replace(/\/+$/, '') !== asked.pathname.replace(/\/+$/, '')
  if (!moved) return p.page && errorShownInPlace(p.page) ? { why: whyOf(0) } : null
  if (isCourseHome(landed, parsed(p.courseUrl ?? ''))) return { why: COURSE_HOME_WHY, courseHome: true }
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
