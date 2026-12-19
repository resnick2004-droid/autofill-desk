/**
 * The course-first lookup as the controller calls it (docs/archive/roadmap-2026-12-13.md R2): wires the connector(s),
 * the read-only fetch through the signed-in tab, the whole-document reader, the saved course and
 * the reading ladder for outside pages into one call. The readers are the portal's connector, when
 * one knows the course address, then the generic outline reader (outline-source.ts), which reads
 * the course's table of contents through the browser on any portal. Returns null whenever no
 * reader could read the course — the caller then uses the click-navigation lookup
 * (portal/fallback/reactive-grounding.ts), unchanged.
 *
 * Read-only throughout: GET requests through the tab (or, for a tab of the app's own browser, through
 * that browser's signed-in session with no tab), pages opened in new background tabs and closed
 * again, nothing typed or clicked on any page.
 */
import { PAGE_ACCOUNT_MENU_TEXT, PAGE_OUTSIDE_PAGE_TEXT } from '../../browser/page-bundle.generated'
import { pageScriptCall } from '../../browser/page-script-call'
import type { BrowserTabTarget } from '../../browser/types'
import { canvasCourseSource } from './connectors/canvas'
import { d2lCourseSource } from './connectors/d2l'
import { moodleCourseSource } from './connectors/moodle'
import { gatherCourseFirstContext } from './course-first-grounding'
import { createOutlineSource } from './outline-source'
import type { CourseModel } from '../course-model/course-model'
import type { TreeStore } from '../course-model/tree-store'
import type { CourseFirstResult, CourseLink, CourseReadProgress, CourseSource, CourseSourceContext, CourseTree, PortalFetch } from './course-source'
import { toDirectDocumentUrl } from '../documents/document-extractor'
import { readDocument } from '../documents/document-reader'
import type { GroundingBrowser } from '../fallback/grounding-browser'
import { createOutsidePageReader, type OutsidePageText } from '../documents/outside-page-reader'
import { createSessionPortalFetch } from './portal-fetch-session'
import { createTabPortalFetch } from './portal-fetch-tab'

/** Every connector the app has. The first whose `canServe` accepts the course address is used. */
export const COURSE_SOURCES: CourseSource[] = [d2lCourseSource, canvasCourseSource, moodleCourseSource]

export function courseSourceFor(courseUrl: string | undefined): CourseSource | null {
  if (!courseUrl) return null
  return (
    COURSE_SOURCES.find((s) => {
      try {
        return s.canServe(courseUrl)
      } catch {
        return false
      }
    }) ?? null
  )
}

/**
 * A page's whole readable text, as one expression for a browser tab: visible text in document
 * order, through open shadow roots and same-site frames, one line per block. Also says whether the
 * page reports itself hidden and whether it shows a password box. Reads only.
 */
export const OUTSIDE_PAGE_TEXT_SCRIPT = pageScriptCall(PAGE_OUTSIDE_PAGE_TEXT)

/**
 * The text of a page's account menu, as one expression for a browser tab: finds the sign-out control
 * (by its own words, wherever it is, shown or not, through open shadow roots), then returns the text
 * lines of the largest container around it that is still small (a menu, not the page). The signed-in
 * person's name is in that menu on every portal. Reads only; returns '' when there is none.
 */
export const ACCOUNT_MENU_TEXT_SCRIPT = pageScriptCall(PAGE_ACCOUNT_MENU_TEXT)

export interface CourseContextDeps {
  store: TreeStore
  /**
   * The Course Model: what it knows of the course says which documents hold the concepts the task
   * covers (never what those concepts say: only the documents are read and sent). Absent: selection
   * by the course's own structure alone.
   */
  model?: CourseModel
  /** Read the course into the model (rules only) before asking what the task covers: an offline run has no earlier task to have done it. */
  learnFirst?: boolean
  /** Where pages are opened and read: the student's browser, or saved pages in an offline run. */
  browser: GroundingBrowser
  /** Answers every connector request instead of the tab (offline runs). */
  portalFetch?: PortalFetch
  /** False in an offline run: without `portalFetch` no connector is asked anything. */
  allowLiveFetch: boolean
  /**
   * Whether the generic outline reader (outline-source.ts) may read the course through `browser`
   * when no connector gives a tree. Absent: as `allowLiveFetch` (live: yes). An offline run says
   * yes only when its saved pages hold such a read (`CaptureIndex.outline`): saved pages that
   * never saw the walk have none of its clicks, so they run as they did before the reader existed.
   */
  outline?: boolean
  /**
   * Dev benches only: false leaves the portal's connector out, so the generic outline reader is
   * what reads a course on a portal that has one (a capture for the fallback set; its outline set
   * beside the connector's tree). Absent: the connector takes part. The product never sets it.
   */
  connectors?: boolean
  /** Puts a tab on screen; resolves to a function that puts back what was in front. Live only. */
  showTab?: (tab: BrowserTabTarget) => Promise<(() => Promise<void>) | null>
  /** Reads the visible tab as a picture (one model request). Live only. */
  readScreen?: (tab: BrowserTabTarget, signal: AbortSignal) => Promise<string | null>
  onLog?: (level: 'info' | 'warn', msg: string) => void
  /** Where the read is (course tree, document N of M, scanned page N of M), for the progress line */
  onProgress?: (where: CourseReadProgress) => void
}

export interface CourseContextRequest {
  tabTarget: BrowserTabTarget
  courseName: string
  courseUrl?: string
  assignmentTitle: string
  itemType?: string
  pageText: string
  pageUrl: string
  /** The address the checklist listed for the item, when the run has moved on from it. */
  itemUrl?: string
  pageLinks?: Array<{ text: string; href: string; chrome?: boolean }>
  isDeliverable?: boolean
  /** The question the student gave for this task (portal/writing/question-ask.ts), packed first. */
  studentQuestion?: string
  signal: AbortSignal
}

function originOf(url: string | undefined): string {
  try {
    return new URL(url || '').origin
  } catch {
    return ''
  }
}

/** How a connector's read-only GET is made (replaceable in tests only). */
export interface PortalFetchFactories {
  /** Through the app browser's own signed-in session, no tab (portal/course/portal-fetch-session.ts) */
  session: (opts: { origin: string }) => PortalFetch
  /** Through a tab of the student's browser (portal/course/portal-fetch-tab.ts) */
  tab: (read: (js: string) => Promise<string>) => PortalFetch
}

const REAL_FETCH_FACTORIES: PortalFetchFactories = {
  session: (opts) => createSessionPortalFetch(opts),
  tab: (read) => createTabPortalFetch(read)
}
let fetchFactories: PortalFetchFactories = REAL_FETCH_FACTORIES

/** Items asked about before giving up on a class's course address. */
export const COURSE_OF_ITEM_TRIES = 3

/**
 * The course address of a class the portal's home page names only through its work (no link to the
 * course there): asked of the connectors, by the addresses of the class's own items
 * (`CourseSource.courseOfItem`). The first answer a connector then accepts as its course is used; a
 * class whose items no connector knows keeps no address and is read the generic way.
 */
export async function courseUrlFromItems(
  itemUrls: string[],
  ctxFor: (itemUrl: string) => CourseSourceContext,
  sources: CourseSource[] = COURSE_SOURCES
): Promise<string | null> {
  const urls = [...new Set(itemUrls.filter((u) => /^https?:\/\//i.test(u || '')))]
  for (const source of sources) {
    if (!source.courseOfItem) continue
    for (const url of urls.slice(0, COURSE_OF_ITEM_TRIES)) {
      const ctx = ctxFor(url)
      if (ctx.signal.aborted) return null
      let found: string | null = null
      try {
        found = await source.courseOfItem(url, ctx)
      } catch {
        found = null
      }
      if (found && source.canServe(found)) return found
    }
  }
  return null
}

/** Tests: replace the fetch factories (null restores the real ones). */
export function setPortalFetchFactoriesForTest(next: PortalFetchFactories | null): void {
  fetchFactories = next ?? REAL_FETCH_FACTORIES
}

/**
 * The connector's `PortalFetch` for the tab the lookup runs on: a tab of the app's own browser reads
 * through that browser's signed-in session, limited to the tab's own site (no tab, no 32 MB limit);
 * any other tab reads through the tab, exactly as before. `fallbackUrl` gives the site when the
 * tab's own address is not known.
 */
export function portalFetchForTab(tab: BrowserTabTarget, read: (js: string) => Promise<string>, fallbackUrl?: string): PortalFetch {
  if (tab.engine === 'app') {
    const origin = originOf(tab.url) || originOf(fallbackUrl)
    if (origin) return fetchFactories.session({ origin })
  }
  return fetchFactories.tab(read)
}

/** An outside address that is a document (a file, a shared-document link): fetched and read whole. */
function documentLinkReader(browser: GroundingBrowser) {
  return async (link: CourseLink, signal: AbortSignal): Promise<{ title: string; text: string } | null> => {
    let path = ''
    try {
      path = new URL(link.href).pathname
    } catch {
      return null
    }
    const direct = toDirectDocumentUrl(link.href)
    const isFile = /\.(pdf|docx|pptx|txt|rtf)$/i.test(path)
    if (!direct && !isFile) return null
    const res = await browser.fetchPublic(direct || link.href, signal)
    if (!res.ok) return null
    const bytes = res.base64 ? Buffer.from(res.base64, 'base64') : res.text ? Buffer.from(res.text, 'utf8') : null
    if (!bytes || bytes.length === 0) return null
    const doc = await readDocument(bytes, isFile ? path : res.mime || path, { signal, baseUrl: link.href })
    if (doc.quality !== 'text' || !doc.text.trim()) return null
    return { title: link.text, text: doc.text }
  }
}

/** The fetch of a read no connector takes part in: it answers nothing (the outline reader reads through the browser). */
const NO_CONNECTOR_FETCH: PortalFetch = {
  get: async () => ({ ok: false, status: 0, mime: '', bytes: null, error: 'no connector serves this course' })
}

export async function gatherCourseFirst(req: CourseContextRequest, deps: CourseContextDeps): Promise<CourseFirstResult | null> {
  const log = deps.onLog
  if (!req.courseUrl) return null
  const { browser } = deps
  // The readers that may serve this course: the portal's connector when one knows the address
  // and its requests can be answered, then the generic outline reader through the browser
  const connector = deps.connectors === false ? null : courseSourceFor(req.courseUrl)
  const outline = (deps.outline ?? deps.allowLiveFetch) ? createOutlineSource({ browser, tab: req.tabTarget }) : null
  const connectorCanFetch = Boolean(connector) && (Boolean(deps.portalFetch) || deps.allowLiveFetch)
  if (!connectorCanFetch && !(outline && outline.canServe(req.courseUrl))) return null

  // The read-only fetch: the offline answerer, else a tab on the portal's own site
  let fetch: PortalFetch | null = deps.portalFetch ?? null
  let ownTab: BrowserTabTarget | null = null
  if (!fetch && connectorCanFetch) {
    let tab: BrowserTabTarget | null = req.tabTarget
    if (originOf(req.pageUrl) !== originOf(req.courseUrl)) {
      // The assignment is open on another site (an outside homework tool): the course's data can
      // only be read from a tab on the portal itself
      ownTab = await browser.open(req.tabTarget, req.courseUrl, req.signal, 25_000).catch(() => null)
      tab = ownTab
    }
    if (!tab) {
      log?.('warn', '[Course] could not open the course to read it; the older lookup will be used')
      return null
    }
    const on = tab
    fetch = portalFetchForTab(on, (js) => browser.read(on, js), req.courseUrl)
  }

  const readOutside = createOutsidePageReader<BrowserTabTarget>({
    readDocumentLink: documentLinkReader(browser),
    open: (url, signal) => browser.open(req.tabTarget, url, signal, 25_000),
    readText: async (tab): Promise<OutsidePageText | null> => {
      try {
        const j = JSON.parse(await browser.read(tab, OUTSIDE_PAGE_TEXT_SCRIPT)) as { title?: string; text?: string; hidden?: boolean; pw?: boolean }
        return { title: String(j.title || ''), text: String(j.text || ''), hidden: Boolean(j.hidden), signInWall: Boolean(j.pw) }
      } catch {
        return null
      }
    },
    ...(deps.showTab ? { show: deps.showTab } : {}),
    ...(deps.readScreen ? { readScreenshot: deps.readScreen } : {}),
    close: (tab) => browser.close(tab),
    wait: (ms, signal) => browser.wait(ms, signal),
    onLog: log
  })

  // Who is signed in: the account menu's text, from the page the student's work is on (reads only)
  let accountMenuText = ''
  try {
    accountMenuText = String((JSON.parse(await browser.read(req.tabTarget, ACCOUNT_MENU_TEXT_SCRIPT)) as { text?: string }).text || '')
  } catch {
    /* no account menu readable: a split, if any, is left unresolved */
  }

  // The page's own title: the course may list this page under it (a one-line read)
  let pageTitle = ''
  try {
    pageTitle = String((await browser.read(req.tabTarget, 'document.title')) || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  } catch {
    /* no title readable: the page is placed by its address or the checklist's title */
  }

  try {
    return await gatherCourseFirstContext({
      course: { name: req.courseName, courseUrl: req.courseUrl },
      assignment: {
        title: req.assignmentTitle,
        url: req.pageUrl,
        ...(pageTitle ? { pageTitle } : {}),
        ...(accountMenuText ? { accountMenuText } : {}),
        ...(req.itemUrl && req.itemUrl !== req.pageUrl ? { altUrls: [req.itemUrl] } : {}),
        itemType: req.itemType,
        pageText: req.pageText,
        pageLinks: req.pageLinks,
        isDeliverable: Boolean(req.isDeliverable)
      },
      sources: [...(connectorCanFetch ? COURSE_SOURCES : []), ...(outline ? [outline] : [])],
      ctx: { fetch: fetch ?? NO_CONNECTOR_FETCH, readDocument, signal: req.signal, onLog: (lvl, msg) => log?.(lvl, `[Course] ${msg}`) },
      store: deps.store,
      ...(deps.model
        ? {
            covers: async (tree: CourseTree) => {
              const name = tree.courseName || req.courseName
              if (deps.learnFirst) await deps.model!.refresh(name)
              return deps.model!.coveredNodeIds(name, { title: req.assignmentTitle, instructions: req.pageText })
            }
          }
        : {}),
      readOutside,
      ...(req.studentQuestion ? { studentQuestion: req.studentQuestion } : {}),
      ...(deps.onProgress ? { onProgress: deps.onProgress } : {})
    })
  } finally {
    if (ownTab) await browser.close(ownTab).catch(() => undefined)
  }
}
