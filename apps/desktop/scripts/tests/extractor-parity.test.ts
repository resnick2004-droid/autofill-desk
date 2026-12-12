/**
 * Field-extractor parity (roadmap A6, step 1): the extractor compiled from the page-script package
 * (apps/desktop/page-scripts/src → browser/page-bundle.generated.ts) behaves exactly as the
 * hand-written string script it replaced (scripts/tests/fixtures/legacy-extractor.ts, a verbatim
 * copy kept for tests only).
 *
 * For every page, each side gets its own fresh load (plus the same preparatory steps) and runs its
 * extractor TWICE (the extractor stamps `data-af-*` attributes and clears old ones, so the second run
 * starts from the first one's stamps). After each run the JSON string must be identical, and so
 * must the page's state: the document's outerHTML, every open shadow root's and same-origin frame's
 * HTML, and the `__afDocId` each document carries. Then the structural helpers the page scripts share
 * (payment fields, answer-posting controls — as compiled into the action map —, the embedded-frame
 * scan) are compared with their hand-written originals on every element.
 *
 * Pages, collected — not hand-picked:
 *  1. every page any earlier test ran the extractor on: `installExtractorPageRecorder()` (called by
 *     test-autofill.ts before any test) records each `data:` / `file:` page a window loads and the
 *     scripts run on it up to each extractor call; the recipe is replayed here;
 *  2. every page of the mock portal (scripts/mock-portal-server.ts), crawled from its routes and links;
 *  3. invented pages for what the others may lack: open shadow roots (nested, a closed one), same-
 *     and cross-origin frames, a page mixing every kind of control, marker and landmark, and pages
 *     over the figure and answered-control caps.
 * A difference is a bug in the port: fix the port (apps/desktop/page-scripts/src), never this test.
 * Zero network/API calls (local servers only).
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, type BrowserWindow, type LoadURLOptions, type WebContents } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { PAGE_ACTION_MAP, PAGE_FIELD_EXTRACTOR } from '../../electron/services/autofill/browser/page-bundle.generated'
import { EMBEDDED_FRAME_SCAN_FN } from '../../electron/services/autofill/portal/embedded-frames'
import { startMockPortalServer } from '../mock-portal-server'
import {
  buildLegacyExtractorScript,
  LEGACY_ANSWER_POST_PAGE_FNS,
  LEGACY_EMBEDDED_FRAME_SCAN_FN,
  LEGACY_PAYMENT_PAGE_FNS
} from './fixtures/legacy-extractor'
import type { SuiteContext, TestSuite } from './suites'

// ── Recorder ────────────────────────────────────────────────────────────────────────────────────

type Step = { kind: 'js'; code: string; userGesture?: boolean } | { kind: 'extract'; prefix: string }

interface PageCase {
  /** Where the page comes from (for messages) */
  source: string
  url: string
  options?: LoadURLOptions
  /** Scripts run on the page before the compared extractor runs */
  steps: Step[]
  /** idPrefix of the compared extractor runs */
  prefix: string
  /** Wait until the page stops changing before the steps (live pages with scripts) */
  settle?: boolean
  /** Reset the serving mock portal before each load */
  beforeLoad?: () => void
}

const MAX_RECORDED_STEPS = 40
const recorded = new Map<string, PageCase>()
const recorderStats = { extractorCalls: 0, notReplayable: 0 }
let recorderInstalled = false
let recording = true

const EXTRACTOR_HEAD = `${PAGE_FIELD_EXTRACTOR}.run(`

/** The idPrefix of a compiled-extractor call, or null when the script is something else. */
function extractorPrefixOf(code: unknown): string | null {
  if (typeof code !== 'string' || !code.startsWith(EXTRACTOR_HEAD) || !code.endsWith(')')) return null
  try {
    const args = JSON.parse(code.slice(EXTRACTOR_HEAD.length, -1)) as { idPrefix?: unknown }
    return typeof args.idPrefix === 'string' ? args.idPrefix : null
  } catch {
    return null
  }
}

let snapshotRoot = ''
let snapshotCount = 0
const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024

function folderBytes(dir: string, depth = 0): number {
  if (depth > 4) return Infinity
  let total = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    total += e.isDirectory() ? folderBytes(p, depth + 1) : e.isFile() ? statSync(p).size : 0
    if (total > MAX_SNAPSHOT_BYTES) return Infinity
  }
  return total
}

/**
 * A `file:` page is copied with its folder when it is loaded (tests delete their temporary
 * folders), so it can be replayed later; the address of the copy, or null when it cannot be kept.
 */
function snapshotFilePage(url: string): string | null {
  try {
    const u = new URL(url)
    const file = fileURLToPath(u)
    const dir = dirname(file)
    if (!existsSync(file) || folderBytes(dir) > MAX_SNAPSHOT_BYTES || snapshotCount >= 300) return null
    if (!snapshotRoot) snapshotRoot = mkdtempSync(join(tmpdir(), 'extractor-parity-'))
    const copy = join(snapshotRoot, String(++snapshotCount))
    cpSync(dir, copy, { recursive: true })
    const replay = pathToFileURL(join(copy, basename(file)))
    replay.search = u.search
    replay.hash = u.hash
    return replay.href
  } catch {
    return null
  }
}

function wrapWebContents(wc: WebContents): void {
  let rec: { url: string; options?: LoadURLOptions; steps: Step[] } | null = null
  const origLoad = wc.loadURL.bind(wc)
  const origExec = wc.executeJavaScript.bind(wc)
  wc.loadURL = (url: string, options?: LoadURLOptions): Promise<void> => {
    if (recording) {
      const u = String(url)
      const replayUrl = /^data:/i.test(u) ? u : /^file:/i.test(u) ? snapshotFilePage(u) : null
      rec = replayUrl ? { url: replayUrl, options, steps: [] } : null
    }
    return origLoad(url, options)
  }
  wc.executeJavaScript = (code: string, userGesture?: boolean): Promise<any> => {
    if (recording) {
      const prefix = extractorPrefixOf(code)
      if (prefix !== null) {
        recorderStats.extractorCalls++
        if (rec && rec.steps.length <= MAX_RECORDED_STEPS) {
          const c: PageCase = { source: 'recorded test page', url: rec.url, options: rec.options, steps: rec.steps.slice(), prefix }
          const key = JSON.stringify([c.url, c.options || null, c.steps, c.prefix])
          if (!recorded.has(key)) recorded.set(key, c)
        } else {
          recorderStats.notReplayable++
        }
        if (rec) rec.steps.push({ kind: 'extract', prefix })
      } else if (rec) {
        rec.steps.push({ kind: 'js', code, userGesture })
      }
    }
    return origExec(code, userGesture)
  }
}

/**
 * Records every `data:` / `file:` page a window loads (a `file:` page copied with its folder at that
 * moment, into a temporary folder the recorded-pages suite removes) and the scripts run on it, so the parity
 * suite can replay each page the tests ran the extractor on. Call once, before any window exists.
 */
export function installExtractorPageRecorder(): void {
  if (recorderInstalled) return
  recorderInstalled = true
  app.on('web-contents-created', (_e, wc) => wrapWebContents(wc))
}

// ── Running one page on one side ─────────────────────────────────────────────────────────────────

type Side = 'legacy' | 'package'

const extractorFor = (side: Side, prefix: string): string =>
  side === 'legacy' ? buildLegacyExtractorScript(prefix) : buildExtractorScript(prefix)

/** The page's state after a run: every document's and open shadow root's HTML, and each document's __afDocId. */
const PAGE_STATE_SCRIPT = `(function(){
  var seen = 0;
  function ser(root, depth) {
    var parts = [];
    if (root.nodeType === 9) parts.push('#doc afDocId=' + String(root.__afDocId) + '\\n' + (root.documentElement ? root.documentElement.outerHTML : ''));
    else parts.push(root.innerHTML);
    if (depth > 8 || ++seen > 400) return parts.join('');
    var els = root.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (e.shadowRoot) parts.push('\\n#shadow ' + i + ' of ' + e.tagName + ':\\n' + ser(e.shadowRoot, depth + 1));
      if (e.tagName === 'IFRAME' || e.tagName === 'FRAME') {
        try { var d = e.contentDocument; if (d) parts.push('\\n#frame ' + i + ':\\n' + ser(d, depth + 1)); } catch (x) {}
      }
    }
    return parts.join('');
  }
  return ser(document, 0);
})()`

/**
 * The package's structural checks under the legacy helpers' names: the payment and answer-post
 * checks exactly as compiled into the action map (which exports them), the frame scan as bound for
 * the standalone frame-scan script.
 */
const PACKAGE_HELPER_FNS = `
  ${EMBEDDED_FRAME_SCAN_FN}
  var __afMap = ${PAGE_ACTION_MAP};
  function afPayIsField(el) { return __afMap.afPayIsField(el); }
  function afPayInForm(el) { return __afMap.afPayInForm(el); }
  function afPostSendsAnswers(el) { return __afMap.afPostSendsAnswers(el); }
`

/** The embedded helpers, evaluated on every element (document, open shadow roots, same-origin frames). */
function helperProbe(side: Side): string {
  const fns = side === 'legacy' ? LEGACY_EMBEDDED_FRAME_SCAN_FN + LEGACY_PAYMENT_PAGE_FNS + LEGACY_ANSWER_POST_PAGE_FNS : PACKAGE_HELPER_FNS
  return `(function(){
  ${fns}
  var all = [];
  function collect(root, depth) {
    if (depth > 8) return;
    var els = root.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) {
      all.push(els[i]);
      if (els[i].shadowRoot) collect(els[i].shadowRoot, depth + 1);
      if (els[i].tagName === 'IFRAME') { try { if (els[i].contentDocument) collect(els[i].contentDocument, depth + 1); } catch (x) {} }
    }
  }
  collect(document, 0);
  var marks = [];
  for (var j = 0; j < all.length; j++) {
    var m = (afPayIsField(all[j]) ? 'F' : '') + (afPayInForm(all[j]) ? 'P' : '') + (afPostSendsAnswers(all[j]) ? 'S' : '');
    if (m) marks.push(j + ':' + m);
  }
  var scan;
  try { scan = afScanEmbeddedFrames(); } catch (e) { scan = 'threw'; }
  return JSON.stringify({ elements: all.length, marks: marks, scan: scan });
})()`
}

/** The page cannot be replayed here: a step never finished, or the page did not load. */
class NotReplayable extends Error {}
class StepTimeout extends NotReplayable {}

const STEP_TIMEOUT_MS = 6000

async function exec(win: BrowserWindow, code: string, userGesture?: boolean): Promise<string> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      win.webContents.executeJavaScript(code, userGesture).then((v) => (typeof v === 'string' ? v : JSON.stringify(v))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StepTimeout('script did not finish')), STEP_TIMEOUT_MS)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Runs a script and records a throw as data (both sides must agree on it). */
async function execOutcome(win: BrowserWindow, code: string): Promise<string> {
  try {
    return await exec(win, code)
  } catch (e) {
    if (e instanceof StepTimeout) throw e
    return '<threw>'
  }
}

async function untilLoaded(win: BrowserWindow, maxMs = 4000): Promise<void> {
  const deadline = Date.now() + maxMs
  while (win.webContents.isLoading() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
}

/** Waits until nothing on the page changed for a moment (live pages hydrate, redirect, tick). */
async function settlePage(win: BrowserWindow): Promise<void> {
  await untilLoaded(win)
  await exec(
    win,
    `new Promise(function (resolve) {
      var last = Date.now(), start = last;
      var mo = new MutationObserver(function () { last = Date.now(); });
      try { mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) {}
      (function tick() {
        if (Date.now() - last >= 250 || Date.now() - start > 3000) { mo.disconnect(); resolve('settled'); }
        else setTimeout(tick, 40);
      })();
    })`
  ).catch(() => undefined)
  await untilLoaded(win)
}

interface SideResult {
  /** Extractor output and page state, run 1 then run 2 */
  runs: Array<{ output: string; state: string }>
  helpers: string
}

async function runSide(win: BrowserWindow, c: PageCase, side: Side): Promise<SideResult> {
  c.beforeLoad?.()
  await win.loadURL(c.url, c.options).catch(() => undefined)
  await untilLoaded(win)
  if (/^chrome-error:/i.test(win.webContents.getURL())) throw new NotReplayable('the page did not load')
  if (c.settle) await settlePage(win)
  for (const s of c.steps) {
    if (s.kind === 'extract') await execOutcome(win, extractorFor(side, s.prefix))
    else await exec(win, s.code, s.userGesture).catch((e) => {
      if (e instanceof StepTimeout) throw e
    })
    await untilLoaded(win)
  }
  const runs: SideResult['runs'] = []
  for (let r = 0; r < 2; r++) {
    const output = await execOutcome(win, extractorFor(side, c.prefix))
    const state = await execOutcome(win, PAGE_STATE_SCRIPT)
    runs.push({ output, state })
  }
  const helpers = await execOutcome(win, helperProbe(side))
  return { runs, helpers }
}

/** Where two different texts first differ, with some context on each side. */
function textDifference(a: string, b: string, context = 100): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return `at char ${i}: legacy …${a.slice(Math.max(0, i - context), i + context)}… vs package …${b.slice(Math.max(0, i - context), i + context)}…`
}

/** First difference between two JSON strings, as a path and the two values (for the failure message). */
function firstDifference(a: string, b: string): string {
  let pa: unknown
  let pb: unknown
  try {
    pa = JSON.parse(a)
    pb = JSON.parse(b)
  } catch {
    return textDifference(a, b)
  }
  const walk = (x: unknown, y: unknown, path: string): string | null => {
    if (typeof x !== typeof y || Array.isArray(x) !== Array.isArray(y) || (x === null) !== (y === null)) {
      return `${path}: ${JSON.stringify(x)?.slice(0, 300)} vs ${JSON.stringify(y)?.slice(0, 300)}`
    }
    if (x && typeof x === 'object') {
      const xo = x as Record<string, unknown>
      const yo = y as Record<string, unknown>
      const kx = Object.keys(xo)
      const ky = Object.keys(yo)
      if (kx.join(',') !== ky.join(',')) return `${path}: keys [${kx.join(',')}] vs [${ky.join(',')}]`
      for (const k of kx) {
        const d = walk(xo[k], yo[k], `${path}.${k}`)
        if (d) return d
      }
      return null
    }
    return x === y ? null : `${path}: ${JSON.stringify(x)?.slice(0, 300)} vs ${JSON.stringify(y)?.slice(0, 300)}`
  }
  return walk(pa, pb, '$') || 'same parsed value, different text'
}

/** The difference between the two sides, or null when identical. */
function compareSides(legacy: SideResult, pkg: SideResult): string | null {
  for (let r = 0; r < legacy.runs.length; r++) {
    const L = legacy.runs[r]
    const P = pkg.runs[r]
    if (L.output !== P.output) return `run ${r + 1} JSON differs — ${firstDifference(L.output, P.output)}`
    if (L.state !== P.state) return `run ${r + 1} page stamps differ ${textDifference(L.state, P.state, 120)}`
  }
  if (legacy.helpers !== pkg.helpers) return `embedded helpers differ — ${firstDifference(legacy.helpers, pkg.helpers)}`
  return null
}

interface ParityTally {
  pages: number
  matchedAfterRetry: number
  timedOut: number
  threwOnBothSides: number
  fields: number
  pagesWithFields: number
}

/**
 * Runs every case on both sides; a page that differs is tried again on fresh loads (a live page can
 * change between two loads: a countdown, a redirect) and must match on one of three attempts.
 */
async function runCases(ctx: SuiteContext, label: string, cases: PageCase[]): Promise<ParityTally> {
  const tally: ParityTally = { pages: 0, matchedAfterRetry: 0, timedOut: 0, threwOnBothSides: 0, fields: 0, pagesWithFields: 0 }
  const failures: string[] = []
  let win = ctx.newWindow()
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    ctx.step?.(`${label} ${i + 1}/${cases.length}`)
    let diff: string | null = 'not run'
    let attempts = 0
    let timedOut = false
    let last: SideResult | null = null
    for (attempts = 1; attempts <= 3 && diff; attempts++) {
      try {
        const legacy = await runSide(win, c, 'legacy')
        const pkg = await runSide(win, c, 'package')
        diff = compareSides(legacy, pkg)
        last = pkg
      } catch (e) {
        if (!(e instanceof NotReplayable)) throw e
        timedOut = true
        if (e instanceof StepTimeout) {
          win.destroy()
          win = ctx.newWindow()
        }
        break
      }
    }
    if (timedOut) {
      tally.timedOut++
      continue
    }
    tally.pages++
    if (diff) {
      failures.push(`${c.source} ${c.url.slice(0, 160)} (prefix ${c.prefix}, ${c.steps.length} steps): ${diff}`)
      continue
    }
    if (attempts > 2) tally.matchedAfterRetry++
    if (last && last.runs[0].output === '<threw>') tally.threwOnBothSides++
    else if (last) {
      try {
        const n = ((JSON.parse(last.runs[0].output) as { fields?: unknown[] }).fields || []).length
        tally.fields += n
        if (n > 0) tally.pagesWithFields++
      } catch {
        /* not JSON */
      }
    }
  }
  if (!win.isDestroyed()) win.destroy()
  assert.equal(failures.length, 0, `${label}: the compiled extractor differs from the legacy one on ${failures.length} page(s):\n  ${failures.join('\n  ')}`)
  return tally
}

function describe(label: string, t: ParityTally): string {
  return `${label}: ${t.pages} pages identical (${t.pagesWithFields} with answer fields, ${t.fields} fields; 2 runs each; JSON + page stamps + helpers)${
    t.matchedAfterRetry ? `, ${t.matchedAfterRetry} after a retry (live page changed between loads)` : ''
  }${t.threwOnBothSides ? `, ${t.threwOnBothSides} threw on both sides` : ''}${t.timedOut ? `, ${t.timedOut} not replayable (a step never finished or the page did not load)` : ''}`
}

// ── 1. Pages the tests ran the extractor on ─────────────────────────────────────────────────────

const recordedSuite: TestSuite = {
  name: 'extractor parity — every page the tests extracted (compiled package vs legacy string script)',
  async run(ctx) {
    recording = false
    assert.ok(recorderInstalled, 'installExtractorPageRecorder() must run before the tests (test-autofill.ts)')
    const cases = [...recorded.values()]
    assert.ok(cases.length >= 50, `expected the tests to have extracted at least 50 distinct invented pages, recorded ${cases.length}`)
    let t: ParityTally
    try {
      t = await runCases(ctx, 'recorded', cases)
    } finally {
      if (snapshotRoot) rmSync(snapshotRoot, { recursive: true, force: true })
    }
    assert.ok(t.timedOut <= Math.ceil(cases.length * 0.1), `too many recorded pages could not be replayed (${t.timedOut} of ${cases.length})`)
    console.log(
      `  ${describe('recorded test pages', t)}; ${recorderStats.extractorCalls} extractor calls seen, ${recorderStats.notReplayable} on pages not replayable here (served by a test's own server)`
    )
  }
}

// ── 2. Every mock-portal page ────────────────────────────────────────────────────────────────────

/** The mock portal's GET pages (its route table), crawled further through the links they hold. */
export const MOCK_SEEDS = [
  '/',
  '/portal/home',
  '/portal/inbox',
  '/portal/calendar',
  '/portal/grades',
  '/portal/lti/stat-401',
  '/portal/ext-courseware',
  '/portal/chaos-logout',
  '/portal/chaos-slow-spa',
  '/portal/chaos-lti-post',
  '/portal/external-hub',
  '/portal/course/econ361/modules',
  '/portal/course/econ361/module-4-reading',
  '/portal/quant-hw',
  '/portal/single-page-quiz',
  '/portal/step-wizard',
  '/portal/project-dropbox',
  '/portal/spa-module',
  '/portal/discussion',
  '/portal/external-bulletin',
  '/portal/video-assignment',
  '/portal/proctored-exam',
  '/portal/login-wall',
  '/portal/gated-quiz',
  '/portal/external-hw',
  '/unrelated'
]
const MAX_MOCK_PAGES = 120

/**
 * The mock portal's pages: its route table plus every same-origin page link they hold (no files, no
 * API). Also used by the page-script parity suites (page-scripts-parity.test.ts).
 */
export async function crawlMockPortal(ctx: SuiteContext, srv: { url: string; reset: () => void }): Promise<string[]> {
  const crawler = ctx.newWindow()
  const queue = MOCK_SEEDS.map((p) => srv.url + p)
  const seen = new Set<string>()
  const pages: string[] = []
  while (queue.length && pages.length < MAX_MOCK_PAGES) {
    const url = queue.shift() as string
    if (seen.has(url)) continue
    seen.add(url)
    ctx.step?.(`crawl ${url}`)
    srv.reset()
    await crawler.loadURL(url).catch(() => undefined)
    await untilLoaded(crawler)
    pages.push(url)
    const links = JSON.parse(
      await exec(crawler, `JSON.stringify(Array.prototype.map.call(document.querySelectorAll('a[href]'), function (a) { return a.href; }))`).catch(() => '[]')
    ) as string[]
    for (const l of links) {
      let u: URL
      try {
        u = new URL(l)
      } catch {
        continue
      }
      if (u.origin !== srv.url || /^\/(api|assets)\//.test(u.pathname) || /\.[a-z0-9]+$/i.test(u.pathname)) continue
      u.hash = ''
      if (!seen.has(u.href)) queue.push(u.href)
    }
  }
  crawler.destroy()
  return pages
}

const mockSuite: TestSuite = {
  name: 'extractor parity — every mock-portal page',
  async run(ctx) {
    recording = false
    const srv = await startMockPortalServer(0)
    try {
      const pages = await crawlMockPortal(ctx, srv)
      const cases: PageCase[] = pages.map((url) => ({ source: 'mock portal', url, steps: [], prefix: 'af', settle: true, beforeLoad: () => srv.reset() }))
      const t = await runCases(ctx, 'mock portal', cases)
      assert.ok(t.pages >= MOCK_SEEDS.length, `expected at least the ${MOCK_SEEDS.length} routed mock pages, compared ${t.pages}`)
      console.log(`  ${describe('mock-portal pages', t)}`)
    } finally {
      await srv.close()
    }
  }
}

// ── 3. Invented pages: shadow roots, frames, every marker ───────────────────────────────────────

export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export const SHADOW_PAGE = `<!DOCTYPE html><html><head><title>Shadow quiz</title></head><body><main>
<h1>Unit 3 check</h1><p>Answer every part. Parts live inside widgets.</p>
<quiz-part id="p1"></quiz-part>
<quiz-part id="p2"></quiz-part>
<closed-part></closed-part>
<div id="outer-host"></div>
<button type="button">Submit Assignment</button>
<script>
customElements.define('quiz-part', class extends HTMLElement {
  connectedCallback() {
    const r = this.attachShadow({ mode: 'open' });
    r.innerHTML = '<fieldset><legend>Part ' + this.id + ': pick one</legend>' +
      '<label><input type="radio" name="c" value="a" aria-describedby="h"> 12 units</label>' +
      '<label><input type="radio" name="c" value="b"> 14 units</label></fieldset>' +
      '<p id="h" hidden>Count the border squares only.</p>' +
      '<label for="t">Explain</label><input id="t" type="text" placeholder="your reasoning" title="One sentence">' +
      '<select aria-label="Unit"><option value="">-- choose --</option><option value="m">metres</option><option value="cm">centimetres</option></select>' +
      '<button type="button">Check Answer</button>';
  }
});
customElements.define('closed-part', class extends HTMLElement {
  connectedCallback() { const r = this.attachShadow({ mode: 'closed' }); r.innerHTML = '<input type="text" aria-label="hidden away">'; }
});
const outer = document.getElementById('outer-host').attachShadow({ mode: 'open' });
outer.innerHTML = '<section aria-label="Bonus"><div id="inner-host"></div><textarea aria-label="Bonus answer"></textarea></section>';
const inner = outer.getElementById('inner-host').attachShadow({ mode: 'open' });
inner.innerHTML = '<p>Nested part: <input type="number" aria-label="Nested number" value="4"></p><img alt="chart of results" width="120" height="80" src="${PNG}">';
</script></main></body></html>`

export const FRAME_INNER = `<!DOCTYPE html><html><head><title>Inner</title></head><body>
<div class="question"><h3>1. [– / 5 Points]</h3><label for="f1">Mean</label><input id="f1" type="text"><button type="button">Submit Answer</button></div>
<div class="question"><h3>2. [3 / 5 Points] 2 of 5 submissions used</h3><input id="f2" type="text" value="9.1" aria-label="Variance"><img alt="Incorrect" width="16" height="16" src="${PNG}"><button type="button">Submit Answer</button></div>
<canvas id="cv" width="200" height="120"></canvas>
<script>var g = document.getElementById('cv').getContext('2d'); g.fillStyle = '#3366cc'; g.fillRect(10, 10, 120, 80);</script>
</body></html>`

export const FRAME_PAGE = (other: string): string => `<!DOCTYPE html><html><head><title>Framed homework</title></head><body>
<header><nav aria-label="Course"><a href="/a">Home</a><input type="search" aria-label="Search course"></nav></header>
<main><h1>Homework 4</h1><p>Work the problems in the panel below.</p>
<iframe id="same" src="/frame-inner" width="700" height="400" title="Problems"></iframe>
<iframe id="srcdoc" srcdoc="<p>Inline note: <input type=text aria-label='Inline answer'></p>" width="300" height="100"></iframe>
<iframe id="cross" src="${other}/tool" width="800" height="500" title="External tool"></iframe>
</main><footer>Footer text</footer></body></html>`

export const KITCHEN_PAGE = `<!DOCTYPE html><html><head><title>Everything</title></head><body>
<header><h2>Course banner</h2></header>
<nav><a href="#">Grades</a> <input type="text" aria-label="nav box"></nav>
<div role="search"><input type="text" aria-label="Find"></div>
<main>
<h1>Problem Set 9</h1>
<p>Read the scenario, then answer. Use x<sup>2</sup> and H<sub>0</sub> notation; see the
<span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">\\frac{a}{b}</annotation></semantics></math></span><span aria-hidden="true">a/b</span></span> rule.</p>
<mjx-container class="MathJax"><mjx-assistive-mml><math><mi>y</mi><mo>=</mo><mi>m</mi><mi>x</mi></math></mjx-assistive-mml></mjx-container>
<table><tr><th>Year</th><th>GDP</th></tr><tr><td>2020</td><td><input type="number" aria-label="GDP 2020" maxlength="12"></td></tr></table>
<figure aria-describedby="longdesc"><img src="${PNG}" width="300" height="200" alt="Supply and demand graph"><figcaption>Figure 1: market for apples</figcaption></figure>
<div id="longdesc" hidden>The supply curve slopes up; demand slopes down; they cross at P=4.</div>
<svg width="120" height="80" role="img" aria-label="Pie chart"><title>Pie chart</title><desc>Three slices: 50%, 30%, 20%.</desc><circle cx="40" cy="40" r="30"/></svg>
<svg width="20" height="20"><title>tiny icon</title></svg>
<div role="img" aria-label="Diagram of a cell" style="width:200px;height:100px"><span>nucleus</span></div>
<span class="mq-editable-field"><span class="mq-root-block"></span><textarea></textarea></span>
<span class="mq-editable-field"><span class="mq-root-block">3x+1</span><textarea></textarea></span>
<p>Short answer: <textarea aria-label="Short answer" aria-details="rub">Old wrong answer</textarea><span class="mark-incorrect" title="Incorrect" style="display:inline-block;width:10px;height:10px"></span></p>
<div id="rub">Rubric: 2 points for the formula, 1 for units.</div>
<p><label>Agree <input type="checkbox" checked></label> <label>Show work <input type="checkbox" title="Tick when done"></label></p>
<fieldset role="radiogroup" aria-describedby="rg-hint"><legend>Pick the elasticity</legend>
<label><input type="radio" name="el" value="1"> Elastic</label><label><input type="radio" name="el" value="2" checked> Inelastic</label>
<img alt="Correct" width="16" height="16" src="${PNG}"></fieldset>
<span id="rg-hint">Think about the slope.</span>
<p><input type="radio" name="tf" value="t"> True <input type="radio" name="tf" value="f"> False <img src="${PNG}" width="90" height="60" alt="graph of curve"></p>
<select aria-label="Choose"><option>-- Select --</option><option value="x" disabled>X</option><option value="y">Y "quoted"</option></select>
<select aria-label="Picked"><option value="a">A</option><option value="b" selected>B</option></select>
<div contenteditable="true" aria-label="Essay"></div>
<div contenteditable="true" aria-label="Notes">already written</div>
<div role="textbox" aria-label="Role box"></div>
<input type="text" disabled aria-label="Disabled"><input type="text" readonly value="ro" aria-label="Readonly">
<input type="text" style="display:none" aria-label="Gone"><input type="text" style="position:absolute;clip:rect(0px,0px,0px,0px)" aria-label="Clipped">
<div inert><p>Inert text</p></div><div aria-hidden="true">Aria hidden text</div><div style="opacity:0">Faded text</div>
<input type="date" aria-label="Due"><input type="email" placeholder="you@school.edu"><input type="color" aria-label="Color">
<input type="file" aria-label="Upload"><input type="password" aria-label="Password"><input type="text" name="captcha_code">
<form method="post" action="/pay"><input autocomplete="cc-number" aria-label="Card"><input name="credit_card_cvv"><button type="submit">Check answer</button></form>
<form method="post" action="/save"><input type="text" aria-label="Saved answer"><button type="submit">Next</button></form>
<form><input type="password"><input type="text" aria-label="User name"></form>
<aside><p>Sidebar tip</p></aside>
<article><header>Article header</header><p>Article body</p></article>
<p>Attempts: 4 attempts remaining. Last attempt warning.</p>
<button type="button">Submit Answer</button>
<button type="button" style="display:none">Submit Answer</button>
<button type="button">Show Answer</button>
<input type="submit" value="Save and Continue">
<div role="button" tabindex="0" style="display:inline-block;width:120px;height:30px">Verify answer</div>
<button>Submit Assignment</button>
</main>
<footer><p>Footer</p></footer>
</body></html>`

export const CAPS_PAGE = `<!DOCTYPE html><html><head><title>Caps</title></head><body><main>
${Array.from({ length: 46 }, (_, i) => `<p>Figure ${i + 1}<img src="${PNG}" width="${80 + i}" height="60" alt="plot ${i + 1}"></p>`).join('\n')}
${Array.from({ length: 64 }, (_, i) => `<p><label for="q${i}">Question ${i + 1}</label><input id="q${i}" type="text" value="answer ${i + 1}"></p>`).join('\n')}
<div class="item"><input type="text" aria-label="Open A"></div><div class="item"><input type="text" aria-label="Open B"></div><div class="item"><p>Answered already</p></div>
<button type="button">Submit</button>
</main></body></html>`

export const DESCRIPTIONS_PAGE = `<!DOCTYPE html><html><head><title>Long descriptions</title></head><body><main>
<p>Instructions above the blocks. Answer in full sentences.</p>
<div class="q"><p>Q1</p><input type="text" aria-label="One" aria-describedby="d1 d2 missing"><span id="d1" hidden>${'Long hint text. '.repeat(160)}</span><span id="d2">Short [[note]] with "quotes"</span></div>
<div class="q"><p>Q2</p><input type="text" aria-label="Two" title="Two"><input type="text" aria-label="Three" title="A different title"></div>
<div class="q"><p>Q3</p><label><input type="radio" name="pic" value="1"><img src="${PNG}" width="120" height="80" alt="Option picture one" aria-describedby="pd1"></label>
<label><input type="radio" name="pic" value="2"><img src="${PNG}" width="120" height="80" alt="Option picture two"></label><span id="pd1">Picture one shows a rising line.</span></div>
</main></body></html>`

function serveTwoOrigins(): Promise<{ a: string; b: string; close: () => Promise<void> }> {
  const listen = (handler: http.RequestListener): Promise<http.Server> =>
    new Promise((resolve) => {
      const s = http.createServer(handler)
      s.listen(0, '127.0.0.1', () => resolve(s))
    })
  let bOrigin = ''
  const html = (res: http.ServerResponse, body: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(body)
  }
  return (async () => {
    const sb = await listen((_req, res) => html(res, `<!DOCTYPE html><html><body><h1>External tool</h1><input type="text" aria-label="Tool answer"></body></html>`))
    bOrigin = `http://127.0.0.1:${(sb.address() as AddressInfo).port}`
    const sa = await listen((req, res) => {
      const p = (req.url || '/').split('?')[0]
      if (p === '/shadow') return html(res, SHADOW_PAGE)
      if (p === '/frames') return html(res, FRAME_PAGE(bOrigin))
      if (p === '/frame-inner') return html(res, FRAME_INNER)
      if (p === '/kitchen') return html(res, KITCHEN_PAGE)
      if (p === '/caps') return html(res, CAPS_PAGE)
      if (p === '/descriptions') return html(res, DESCRIPTIONS_PAGE)
      res.writeHead(404)
      res.end()
    })
    const a = `http://127.0.0.1:${(sa.address() as AddressInfo).port}`
    const closeOne = (s: http.Server): Promise<void> =>
      new Promise((r) => {
        s.close(() => r())
        s.closeAllConnections?.()
      })
    return { a, b: bOrigin, close: async () => (await closeOne(sa), await closeOne(sb)) }
  })()
}

const inventedSuite: TestSuite = {
  name: 'extractor parity — shadow roots, frames, every marker, caps',
  async run(ctx) {
    recording = false
    const srv = await serveTwoOrigins()
    try {
      const fill = `(function(){ var t = document.querySelector('quiz-part').shadowRoot.querySelector('#t'); t.value = 'because'; return 'ok'; })()`
      const cases: PageCase[] = []
      for (const path of ['/shadow', '/frames', '/kitchen', '/caps', '/descriptions']) {
        for (const prefix of ['af', 'p7_x']) cases.push({ source: 'invented', url: srv.a + path, steps: [], prefix, settle: true })
      }
      // A run before the compared ones (stamps already on the page, incl. inside shadow roots), and a filled field
      cases.push({ source: 'invented', url: srv.a + '/shadow', steps: [{ kind: 'extract', prefix: 'af' }, { kind: 'js', code: fill }], prefix: 'af', settle: true })
      cases.push({ source: 'invented', url: srv.a + '/kitchen', steps: [{ kind: 'extract', prefix: 'zz' }], prefix: 'af', settle: true })
      const t = await runCases(ctx, 'invented', cases)
      assert.equal(t.timedOut, 0, 'every invented page runs')
      assert.equal(t.threwOnBothSides, 0, 'the extractor does not throw on the invented pages')
      console.log(`  ${describe('invented pages', t)}`)
    } finally {
      await srv.close()
    }
  }
}

/** Run last (after every suite whose pages they replay). */
export const extractorParitySuites: TestSuite[] = [recordedSuite, mockSuite, inventedSuite]
