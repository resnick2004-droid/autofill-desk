/**
 * The course-first lookup as the controller calls it (docs/roadmap.md R2): wires the connector(s),
 * the read-only fetch through the signed-in tab, the whole-document reader, the saved course and
 * the reading ladder for outside pages into one call. Returns null whenever this path cannot serve
 * the course (no connector for the portal, the course could not be read) — the caller then uses the
 * click-navigation lookup (portal/fallback/reactive-grounding.ts), unchanged.
 *
 * Read-only throughout: GET requests through the tab (or, for a tab of the app's own browser, through
 * that browser's signed-in session with no tab), pages opened in new background tabs and closed
 * again, nothing typed or clicked on any page.
 */
import type { BrowserTabTarget } from '../../browser/types'
import { canvasCourseSource } from './connectors/canvas'
import { d2lCourseSource } from './connectors/d2l'
import { gatherCourseFirstContext } from './course-first-grounding'
import type { CourseSnapshotStore } from './course-snapshot-store'
import type { CourseFirstResult, CourseLink, CourseSource, PortalFetch } from './course-source'
import { toDirectDocumentUrl } from '../documents/document-extractor'
import { readDocument } from '../documents/document-reader'
import type { GroundingBrowser } from '../fallback/grounding-browser'
import { createOutsidePageReader, type OutsidePageText } from '../documents/outside-page-reader'
import { createSessionPortalFetch } from './portal-fetch-session'
import { createTabPortalFetch } from './portal-fetch-tab'

/** Every connector the app has. The first whose `canServe` accepts the course address is used. */
export const COURSE_SOURCES: CourseSource[] = [d2lCourseSource, canvasCourseSource]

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

/**
 * The text of a page's account menu, as one expression for a browser tab: finds the sign-out control
 * (by its own words, wherever it is, shown or not, through open shadow roots), then returns the text
 * lines of the largest container around it that is still small (a menu, not the page). The signed-in
 * person's name is in that menu on every portal. Reads only; returns '' when there is none.
 */
export const ACCOUNT_MENU_TEXT_SCRIPT = `(function(){try{
var RE=/^(log\\s?out|sign\\s?out|sign\\s?off|log\\s?off)$/i;
var ATTRS=['aria-label','title','text','alt'];
var found=[],count=0;
function own(el){
  var c=[];var t=(el.textContent||'').replace(/\\s+/g,' ').trim();if(t&&t.length<=24)c.push(t);
  for(var k=0;k<ATTRS.length;k++){var v=el.getAttribute&&el.getAttribute(ATTRS[k]);if(v)c.push(String(v).replace(/\\s+/g,' ').trim())}
  if(typeof el.value==='string'&&el.value)c.push(el.value.trim());
  for(var i=0;i<c.length;i++){if(RE.test(c[i]))return true}
  return false
}
function scan(root,depth){
  if(!root||depth>40||!root.querySelectorAll)return;
  var els=root.querySelectorAll('*');
  for(var i=0;i<els.length&&found.length<4&&count<200000;i++){
    var el=els[i];count++;
    if(el.shadowRoot)scan(el.shadowRoot,depth+1);
    if(el.firstElementChild&&el.firstElementChild.firstElementChild)continue;
    if(own(el))found.push(el)
  }
}
function lines(root){
  var out=[];
  function w(n,d){
    if(!n||d>40||out.length>300)return;
    for(var c=n.firstChild;c;c=c.nextSibling){
      if(c.nodeType===3){var t=(c.nodeValue||'').replace(/\\s+/g,' ').trim();if(t)out.push(t);continue}
      if(c.nodeType!==1)continue;
      var tg=String(c.tagName).toUpperCase();
      if(tg==='SCRIPT'||tg==='STYLE')continue;
      for(var k=0;k<ATTRS.length;k++){var v=c.getAttribute&&c.getAttribute(ATTRS[k]);if(v&&v.length<=60)out.push(String(v).replace(/\\s+/g,' ').trim())}
      if(c.shadowRoot)w(c.shadowRoot,d+1);
      w(c,d+1)
    }
  }
  w(root,0);return out
}
scan(document,0);
var all=[];
for(var f=0;f<found.length;f++){
  var best=null,n=found[f];
  for(var up=0;up<14&&n;up++){
    var ls=lines(n);
    if(ls.join('\\n').length>1500)break;
    best=ls;
    n=n.parentNode;
    if(n&&n.nodeType===11)n=n.host||null;
    if(n&&n.nodeType===9)n=null
  }
  if(best)all=all.concat(best)
}
return JSON.stringify({text:all.join('\\n').slice(0,6000)})
}catch(e){return JSON.stringify({text:''})}})()`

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

  try {
    return await gatherCourseFirstContext({
      course: { name: req.courseName, courseUrl: req.courseUrl },
      assignment: {
        title: req.assignmentTitle,
        url: req.pageUrl,
        ...(accountMenuText ? { accountMenuText } : {}),
        ...(req.itemUrl && req.itemUrl !== req.pageUrl ? { altUrls: [req.itemUrl] } : {}),
        itemType: req.itemType,
        pageText: req.pageText,
        pageLinks: req.pageLinks,
        isDeliverable: Boolean(req.isDeliverable)
      },
      sources: COURSE_SOURCES,
      ctx: { fetch, readDocument, signal: req.signal, onLog: (lvl, msg) => log?.(lvl, `[Course] ${msg}`) },
      store: deps.store,
      readOutside,
      ...(req.studentQuestion ? { studentQuestion: req.studentQuestion } : {})
    })
  } finally {
    if (ownTab) await browser.close(ownTab).catch(() => undefined)
  }
}
