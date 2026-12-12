/**
 * The course-first lookup as the controller calls it (docs/roadmap.md R2): wires the connector(s),
 * the read-only fetch through the signed-in tab, the whole-document reader, the saved course and
 * the reading ladder for outside pages into one call. Returns null whenever this path cannot serve
 * the course (no connector for the portal, the course could not be read) — the caller then uses the
 * click-navigation lookup (portal/reactive-grounding.ts), unchanged.
 *
 * Read-only throughout: GET requests through the tab, pages opened in new background tabs and
 * closed again, nothing typed or clicked on any page.
 */
import type { BrowserTabTarget } from '../browser/types'
import { d2lCourseSource } from './connectors/d2l'
import { gatherCourseFirstContext } from './course-first-grounding'
import type { CourseSnapshotStore } from './course-snapshot-store'
import type { CourseFirstResult, CourseLink, CourseSource, PortalFetch } from './course-source'
import { toDirectDocumentUrl } from './document-extractor'
import { readDocument } from './document-reader'
import type { GroundingBrowser } from './grounding-browser'
import { createOutsidePageReader, type OutsidePageText } from './outside-page-reader'
import { createTabPortalFetch } from './portal-fetch-tab'

/** Every connector the app has. The first whose `canServe` accepts the course address is used. */
export const COURSE_SOURCES: CourseSource[] = [d2lCourseSource]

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
export const OUTSIDE_PAGE_TEXT_SCRIPT = `(function(){try{
var SKIP={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1,SVG:1,HEAD:1,META:1,LINK:1,OPTION:1};
var BLOCK=/^(address|article|aside|blockquote|br|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tr|ul)$/i;
var out=[],pw=false,count=0;
function walk(node,depth){
  if(!node||depth>60||count>200000)return;
  for(var c=node.firstChild;c;c=c.nextSibling){
    if(c.nodeType===3){var t=c.nodeValue;if(t&&/\\S/.test(t))out.push(t.replace(/\\s+/g,' '));continue}
    if(c.nodeType!==1)continue;
    count++;
    var tag=c.tagName;
    if(SKIP[tag]||SKIP[String(tag).toUpperCase()])continue;
    if(tag==='INPUT'){if((c.getAttribute('type')||'').toLowerCase()==='password')pw=true;continue}
    var cs=null;try{cs=getComputedStyle(c)}catch(e){}
    if(cs&&(cs.display==='none'||cs.visibility==='hidden'))continue;
    if(c.getAttribute&&c.getAttribute('aria-hidden')==='true'&&!c.shadowRoot&&!c.firstElementChild)continue;
    var block=BLOCK.test(tag)||(cs&&/^(block|flex|grid|list-item|table|table-row)/.test(cs.display));
    if(block)out.push('\\n');
    if(tag==='IFRAME'||tag==='FRAME'){try{var d=c.contentDocument;if(d&&d.body)walk(d.body,depth+1)}catch(e){}}
    else{if(c.shadowRoot)walk(c.shadowRoot,depth+1);walk(c,depth+1)}
    if(block)out.push('\\n');
  }
}
walk(document.body,0);
var text=out.join(' ').replace(/[ \\t]*\\n[ \\t\\n]*/g,'\\n').replace(/[ \\t]{2,}/g,' ').trim();
return JSON.stringify({title:document.title||'',text:text,hidden:document.visibilityState==='hidden',pw:pw})
}catch(e){return JSON.stringify({title:'',text:'',hidden:true,pw:false})}})()`

export interface CourseContextDeps {
  store: CourseSnapshotStore
  /** Where pages are opened and read: the student's browser, or saved pages in an offline run. */
  browser: GroundingBrowser
  /** Answers every connector request instead of the tab (offline runs). */
  portalFetch?: PortalFetch
  /** False in an offline run: without `portalFetch` nothing is requested and the result is null. */
  allowLiveFetch: boolean
  /** Puts a tab on screen; resolves to a function that puts back what was in front. Live only. */
  showTab?: (tab: BrowserTabTarget) => Promise<(() => Promise<void>) | null>
  /** Reads the visible tab as a picture (one model request). Live only. */
  readScreen?: (tab: BrowserTabTarget, signal: AbortSignal) => Promise<string | null>
  onLog?: (level: 'info' | 'warn', msg: string) => void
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
  pageLinks?: Array<{ text: string; href: string }>
  isDeliverable?: boolean
  signal: AbortSignal
}

function originOf(url: string | undefined): string {
  try {
    return new URL(url || '').origin
  } catch {
    return ''
  }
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

export async function gatherCourseFirst(req: CourseContextRequest, deps: CourseContextDeps): Promise<CourseFirstResult | null> {
  const log = deps.onLog
  if (!req.courseUrl || !courseSourceFor(req.courseUrl)) return null
  const { browser } = deps

  // The read-only fetch: the offline answerer, else a tab on the portal's own site
  let fetch: PortalFetch | null = deps.portalFetch ?? null
  let ownTab: BrowserTabTarget | null = null
  if (!fetch) {
    if (!deps.allowLiveFetch) return null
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
    fetch = createTabPortalFetch((js) => browser.read(on, js))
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

  try {
    return await gatherCourseFirstContext({
      course: { name: req.courseName, courseUrl: req.courseUrl },
      assignment: {
        title: req.assignmentTitle,
        url: req.pageUrl,
        ...(req.itemUrl && req.itemUrl !== req.pageUrl ? { altUrls: [req.itemUrl] } : {}),
        itemType: req.itemType,
        pageText: req.pageText,
        pageLinks: req.pageLinks,
        isDeliverable: Boolean(req.isDeliverable)
      },
      sources: COURSE_SOURCES,
      ctx: { fetch, readDocument, signal: req.signal, onLog: (lvl, msg) => log?.(lvl, `[Course] ${msg}`) },
      store: deps.store,
      readOutside
    })
  } finally {
    if (ownTab) await browser.close(ownTab).catch(() => undefined)
  }
}
