/**
 * The saved pages of one eval case, served to the app with nothing reaching the network
 * (docs/quality/process.md §0, eval/types.ts `EvalPageSource`):
 *
 *   - the item tab (the mock-browser window the real runMission() drives) gets its own in-memory
 *     session that answers only from the case's saved pages: unknown pages get a 404 and are counted
 *     as not captured; any request other than GET/HEAD is recorded (path only) and refused;
 *   - every course lookup of the item path gets a browser over the same saved pages
 *     (bench/course-capture.ts replay), and the item tab for reads on the assignment page itself.
 *
 * Both page sources load into one CourseCaptureStore: a course capture is read in place (never
 * written); corpus pages (`{url,title,html,frames}`) are copied into a temporary store first.
 *
 * Universal: nothing here knows about a portal. Saved scripts never run (they are kept as inert text
 * so the autosave probe still sees them).
 */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { session } from 'electron'
import {
  CourseCaptureStore,
  inertCapturedHtml,
  frameOwnAddress,
  injectInlineFrames,
  normalizeCaptureUrl,
  type ItemAct
} from '../bench/course-capture'
import { PAGE_EVAL_ARIA_BEHAVIOUR, PAGE_EVAL_DEFINE_CUSTOM_ELEMENTS } from '../browser/page-bundle.generated'
import { executeInLockedTab, navigateBrowserTabAndWait } from '../browser/transport'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import type { EvalCase } from './types'

/** Resolves a case path: relative to the app data folder (the eval set's parent), else the set or case folder. */
export function resolveCasePath(p: string, roots: { userData: string; setRoot: string; caseDir: string }): string | null {
  if (isAbsolute(p)) return existsSync(p) ? p : null
  for (const base of [roots.userData, roots.setRoot, roots.caseDir]) {
    const full = join(base, p)
    if (existsSync(full)) return full
  }
  return null
}

interface CorpusPage {
  url: string
  title?: string
  html: string
  frames?: Array<{ i?: number; url?: string | null; html?: string | null }>
  /** Written by the capture tool: the address that was asked for (it may redirect to `url`). */
  capture?: { requestedUrl?: string }
}

/** A saved corpus page. Errors carry a fixed message: never the file's text (it holds page content). */
export function readCorpusPage(path: string): CorpusPage {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    throw new Error('corpus page could not be read')
  }
  let page: CorpusPage
  try {
    page = JSON.parse(raw) as CorpusPage
  } catch {
    throw new Error('corpus page is not valid JSON')
  }
  if (!page || typeof page.html !== 'string' || typeof page.url !== 'string') throw new Error('corpus page is not {url, title, html}')
  return page
}

/**
 * The case's pages as a capture store. `tempDir` holds the copy for corpus pages (inside the run
 * folder); a course capture is opened in place and only read.
 */
export function loadCaseStore(c: EvalCase, roots: { userData: string; setRoot: string; caseDir: string }, tempDir: string): CourseCaptureStore {
  const src = c.pages
  if (src.kind === 'course-capture') {
    const dir = resolveCasePath(src.dir, roots)
    if (!dir || !existsSync(join(dir, 'capture.json'))) throw new Error('course capture folder not found')
    const store = new CourseCaptureStore(dir)
    store.scope = src.scope
    return store
  }
  const entryPath = resolveCasePath(src.entryPage, roots)
  if (!entryPath) throw new Error('corpus entry page not found')
  const store = new CourseCaptureStore(tempDir, { course: c.course, courseUrl: c.courseUrl, assignments: [] })
  const put = (requested: string, page: CorpusPage): void => {
    const serialized = JSON.stringify({
      url: page.url,
      title: page.title || '',
      html: page.html,
      frames: (page.frames || []).map((f) => ({ ...(typeof f.i === 'number' ? { i: f.i } : {}), url: f.url || '', html: f.html || '' }))
    })
    store.putPage(page.url, serialized)
    if (normalizeCaptureUrl(requested) !== normalizeCaptureUrl(page.url)) store.putPage(requested, serialized)
  }
  put(c.url, readCorpusPage(entryPath))
  for (const extra of src.extraPages || []) {
    const p = resolveCasePath(extra, roots)
    if (!p) continue
    const page = readCorpusPage(p)
    // A short link that redirects (a video's share link) is asked for by its short address
    put(page.capture?.requestedUrl || page.url, page)
  }
  return store
}

/**
 * In the saved copy no page script runs, so the page's custom elements are never defined; live, by
 * the time a page was captured, they were. Pages that hide undefined elements until their scripts
 * load (a `:not(:defined)` style rule against a flash of unstyled content) would then hide every
 * component — including an editor inside one — from the product's extractor, which skips hidden
 * elements. This helper defines each custom element name in the document (and its open shadow roots)
 * as an empty element class: no behaviour, only `:defined` matches as it did live. It removes itself.
 */
export const DEFINE_CUSTOM_ELEMENTS = '<script data-af-eval-define>' + PAGE_EVAL_DEFINE_CUSTOM_ELEMENTS + '.run()</script>'

/**
 * In the saved copy no page script runs, so its ARIA widgets (radio, checkbox, option, combobox)
 * would ignore every click the app makes; live, the page's own scripts made them respond. This
 * helper gives them the standard behaviour of the ARIA authoring practices (page-scripts/src/eval/
 * aria-behaviour.ts): it only listens, changes nothing by itself, and removes its own tag. Delivery
 * to an ARIA widget is therefore measured against standard behaviour, not the site's own.
 */
export const ARIA_WIDGET_BEHAVIOUR =
  '<script data-af-eval-aria>(function(){try{' +
  PAGE_EVAL_ARIA_BEHAVIOUR +
  '.run();}catch(e){}var s=document.currentScript;if(s&&s.parentNode)s.parentNode.removeChild(s);})()</script>'

/**
 * Saved HTML for the item tab: scripts kept as inert text (the autosave probe reads inline scripts),
 * inline handlers, meta refresh and a meta content policy dropped, hidden-layout marks restyled
 * (inertCapturedHtml), custom elements defined as they were live (DEFINE_CUSTOM_ELEMENTS, last in
 * the page so every element is parsed), ARIA widgets given their standard behaviour
 * (ARIA_WIDGET_BEHAVIOUR), and a <base> when the page is served at an address other than the one it
 * was saved under.
 */
export function itemPageHtml(html: string, baseHref?: string): string {
  let out = `${inertCapturedHtml(html, { scripts: 'inert' })}${DEFINE_CUSTOM_ELEMENTS}${ARIA_WIDGET_BEHAVIOUR}`
  if (baseHref && !/<base\b/i.test(out)) {
    const base = `<base href="${baseHref.replace(/"/g, '&quot;')}">`
    out = /<head\b[^>]*>/i.test(out) ? out.replace(/<head\b[^>]*>/i, (m) => `${m}${base}`) : `${base}${out}`
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Item-tab session
// ─────────────────────────────────────────────────────────────────────────────────────────────

const ITEM_PARTITION = 'af-eval-item' // no "persist:" → memory only

export interface ItemServing {
  /** The page for a URL, or null (404). `dest` is the request's sec-fetch-dest ('document', 'iframe', …). */
  resolve(url: string, dest?: string): string | null
  /**
   * The address the site sent this request on to when the page was saved, or null to answer it in
   * place. Answered as a redirect, so the tab ends where it ended live (a closed upload folder on its
   * school's error page) and the app reads the address it would read live.
   */
  redirectOf(url: string): string | null
  onWrite(method: string, path: string): void
  /** A top-level page (main frame) the saved pages don't hold. Frames and sub-resources are not reported. */
  onDocumentMiss(url: string): void
}

let serving: ItemServing | null = null
let itemReady = false

/** The item tab's session: answers only from `setItemServing`, refuses every write and other schemes. */
export function evalItemSession(): Electron.Session {
  const ses = session.fromPartition(ITEM_PARTITION)
  if (itemReady) return ses
  const answer = (req: Request): Response => {
    const s = serving
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let path = ''
      try {
        path = new URL(req.url).pathname
      } catch {
        path = ''
      }
      s?.onWrite(req.method, path)
      return new Response('', { status: 405 })
    }
    const to = s?.redirectOf(req.url) ?? null
    if (to) return new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store' } })
    const dest = (req.headers.get('sec-fetch-dest') || '').toLowerCase()
    const html = s?.resolve(req.url, dest) ?? null
    if (html != null) {
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    // Only pages the run itself opened count as "not captured": embeds (video players, tool launch
    // frames, trackers) and sub-resources are refused the same way but not counted
    const accept = (req.headers.get('accept') || '').toLowerCase()
    if (dest === 'document' || (!dest && accept.includes('text/html'))) s?.onDocumentMiss(req.url)
    return new Response('', { status: 404, headers: { 'cache-control': 'no-store' } })
  }
  for (const scheme of ['https', 'http']) {
    if (!ses.protocol.isProtocolHandled(scheme)) ses.protocol.handle(scheme, answer)
  }
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(https?|data|blob|about|devtools):/i.test(d.url) }))
  itemReady = true
  return ses
}

/**
 * `ses` is the item tab's session with its handlers in place: every http(s) request answered from the
 * saved pages, every write refused, every other scheme cancelled. Never creates the session.
 */
export function isSealedItemSession(ses: Electron.Session | null | undefined): boolean {
  return Boolean(ses && itemReady && ses === session.fromPartition(ITEM_PARTITION))
}

export function setItemServing(s: ItemServing | null): void {
  serving = s
}

/** A saved after-click state ready to serve in the item tab (see `actServing`). */
export interface ActServing {
  act: ItemAct
  /** Normalized address the state is served at. */
  url: string
  html: string
  /** The main document is served once (a later reload of the address gets the page as opened). */
  mainPending: boolean
  /** http frames of the state by normalized address. */
  frames: Map<string, string>
  /** Saved frames with no address: how many were saved, put back as srcdoc, and frame tags in the page. */
  inline: { saved: number; injected: number; framesInPage: number }
}

/** Builds the item-tab serving of an item act: inert HTML, frames with no address put back as srcdoc. */
export function actServing(store: CourseCaptureStore, act: ItemAct): ActServing {
  // Read through `frameOwnAddress` again: a state saved before that rule kept a script-written
  // frame under its page's address
  const own = (f: { url: string }): string => frameOwnAddress(f.url, act.url)
  const inline = act.frames
    .filter((f) => !own(f))
    .map((f) => {
      try {
        return { i: f.i, html: itemPageHtml(store.readFile(f.file)) }
      } catch {
        return null
      }
    })
    .filter((f): f is { i: number; html: string } => f !== null)
  const frames = new Map<string, string>()
  for (const f of act.frames) {
    if (!own(f)) continue
    try {
      frames.set(f.url, itemPageHtml(store.readFile(f.file)))
    } catch {
      // a frame file that can't be read is a 404 like any page not saved
    }
  }
  const counts = { saved: act.frames.filter((f) => !own(f)).length, injected: 0, framesInPage: -1 }
  const html = injectInlineFrames(itemPageHtml(store.readFile(act.after)), inline, (r) => {
    counts.injected = r.injected
    counts.framesInPage = r.framesInPage
  })
  return { act, url: act.url, html, mainPending: true, frames, inline: counts }
}

/**
 * The element the task chooser's stand-in clicks (eval/llm-tap.ts `savedChooserClick`): among the
 * elements a chooser request offers, the one whose control the capture saved as the chooser's pick
 * on the page state shown (`ItemAct.by: 'task-chooser'`). Found the way a saved click is found
 * (runner `onClick`): the control's visible label read from the page (`describe`), label equality
 * after normalisation, role and tag breaking ties (`findItemAct`). Null when the state has no such
 * act (nothing is read then) or no offered element is that control.
 */
export async function chooserPickFromCapture(
  store: Pick<CourseCaptureStore, 'itemActsAt' | 'findItemAct'>,
  at: { pageUrl: string; from?: string },
  elementIds: string[],
  describe: (elementId: string) => Promise<{ label: string; role?: string; tag?: string } | null>
): Promise<string | null> {
  if (!store.itemActsAt(at.pageUrl, at.from).some((a) => a.by === 'task-chooser')) return null
  for (const id of elementIds) {
    const control = await describe(id).catch(() => null)
    if (control && store.findItemAct(at.pageUrl, at.from, control)?.by === 'task-chooser') return id
  }
  return null
}

/** Serving for the item tab from a store: pages by address (aliases included), then saved frames. */
export function itemServingFromStore(
  store: CourseCaptureStore,
  hooks: { onWrite(method: string, path: string): void; onDocumentMiss(url: string): void; actState?: () => ActServing | null }
): ItemServing {
  const frames = new Map<string, string>()
  for (const p of Object.values(store.index.pages)) {
    for (const f of p.frames) if (!frames.has(f.url)) frames.set(f.url, f.file)
  }
  return {
    resolve(url, dest) {
      const n = normalizeCaptureUrl(url)
      const act = hooks.actState?.() ?? null
      if (act) {
        if (n === act.url && act.mainPending && (!dest || dest === 'document')) {
          act.mainPending = false
          return act.html
        }
        const fr = act.frames.get(n)
        if (fr != null) return fr
      }
      const key = store.resolvePage(url)
      if (key) {
        const entry = store.index.pages[key]
        try {
          const inline = (entry.inlineFrames ?? []).map((f) => ({ i: f.i, html: itemPageHtml(store.readFile(f.file)) }))
          return injectInlineFrames(itemPageHtml(store.readFile(entry.file), entry.finalUrl !== n ? entry.finalUrl : undefined), inline)
        } catch {
          return null
        }
      }
      const frameFile = frames.get(n)
      if (frameFile) {
        try {
          return itemPageHtml(store.readFile(frameFile))
        } catch {
          return null
        }
      }
      return null
    },
    redirectOf(url) {
      const n = normalizeCaptureUrl(url)
      const act = hooks.actState?.() ?? null
      if (act && ((n === act.url && act.mainPending) || act.frames.has(n))) return null
      const key = store.resolvePage(url)
      const to = key ? store.index.pages[key].finalUrl : ''
      // Only to a web address that serves this same page: a redirect never chains or loops, and a
      // load that failed live (the browser's own error page) is still served in place
      return to && /^https?:\/\//i.test(to) && to !== n && store.resolvePage(to) === key ? to : null
    },
    onWrite: hooks.onWrite,
    onDocumentMiss: hooks.onDocumentMiss
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Course lookups
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The browser every course lookup of the item path gets: tabs it opens are replay tabs over the
 * saved pages; reads and clicks on the item tab itself go to the item tab (the mock window, which
 * serves the same saved pages); in-tab and public document fetches come from the capture only.
 */
export function createEvalGroundingBrowser(replay: GroundingBrowser): GroundingBrowser {
  const isReplay = (t: { appName: string }): boolean => t.appName === 'replay'
  return {
    open: (from, url, signal, timeoutMs) => replay.open(from, url, signal, timeoutMs),
    navigate: (tab, url, signal, timeoutMs) =>
      isReplay(tab) ? replay.navigate(tab, url, signal, timeoutMs) : navigateBrowserTabAndWait(tab, url, signal, timeoutMs),
    read: (tab, js) => (isReplay(tab) ? replay.read(tab, js) : executeInLockedTab(tab, js)),
    act: (tab, js) => (isReplay(tab) ? replay.act(tab, js) : executeInLockedTab(tab, js)),
    fetchInTab: (tab, url, js) => replay.fetchInTab(tab, url, js),
    fetchPublic: (url, signal) => replay.fetchPublic(url, signal),
    close: async (tab) => {
      if (isReplay(tab)) await replay.close(tab)
    },
    wait: (ms, signal) => replay.wait(ms, signal)
  }
}
