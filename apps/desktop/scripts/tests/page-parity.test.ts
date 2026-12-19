/**
 * Page-script comparison against a BASELINE build (plan task B8: site names and word lists out of
 * the generic page reader). Every compiled page script listed below is run twice on fresh loads of
 * the same page: once as compiled from the sources at the baseline commit
 * (scripts/tests/fixtures/page-bundle.baseline.ts, the generated module at 978072a, unedited) and
 * once as compiled now (browser/page-bundle.generated.ts). Same builder arguments on both sides.
 *
 * Compared, as in the page-script move's parity suites (git 678b92e^): the returned value; the page
 * state right after it returned (every document's, open shadow root's and same-origin frame's HTML,
 * form-control values, editable text, focus, scroll); the events dispatched; and the same after the
 * script's own timers ran out and any navigation it caused settled.
 *
 * Pages: every call of these scripts an earlier test made on a replayable page (recorded as the
 * tests run), every mock-portal page (crawled) with its clicks, the repo's public sample pages, the
 * invented pages of the step-3 suite, and the invented pages of B8 (other sites' markup, a second
 * language). Zero network/API calls.
 *
 * A difference is allowed only where EXPECTED_DIFFERENCES names it (script + page + why); every
 * other difference fails. The summary prints, per script, "identical on N pages; different on
 * these, and why".
 *
 * Opt-in (about 15 minutes): PAGE_PARITY=1 npm run test:autofill
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, type BrowserWindow, type LoadURLOptions, type WebContents } from 'electron'
import { SIGN_IN_PROBE_SCRIPT } from '../../electron/services/autofill/browser/app-browser-start'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import {
  PAGE_ACCOUNT_MENU_TEXT,
  PAGE_ATTACHMENT_FETCH,
  PAGE_DESCRIBE_NAV_CONTROL,
  PAGE_EMBEDDED_FRAME_SCAN,
  PAGE_EVAL_ACT_PROBE,
  PAGE_EVAL_CONTROL_DUMP,
  PAGE_IN_PAGE_NAV_CLICK,
  PAGE_IN_PAGE_NAV_ENTRIES,
  PAGE_MATERIAL_PAGE,
  PAGE_NAVIGATION_STATE,
  PAGE_NAVIGATOR_CLICK,
  PAGE_NAVIGATOR_SNAPSHOT,
  PAGE_OUTSIDE_PAGE_TEXT,
  PAGE_PAGE_STATE,
  PAGE_PDFJS_EXTRACT_POLL,
  PAGE_PDFJS_EXTRACT_START,
  PAGE_PORTAL_FETCH_CHUNK,
  PAGE_PORTAL_FETCH_FORGET,
  PAGE_PORTAL_FETCH_START,
  PAGE_PORTAL_FETCH_STATUS,
  PAGE_QUESTION_SUBMIT_CLICK,
  PAGE_QUESTION_SUBMIT_PROBE,
  PAGE_REPLAY_INJECT_FRAMES,
  PAGE_SCROLL_HYDRATE,
  PAGE_SCROLL_PAGE_DOWN,
  PAGE_SIGN_IN_PROBE,
  PAGE_UNSAVED_APP_WORK,
  PAGE_VOICE_LEARNING_PAGE
} from '../../electron/services/autofill/browser/page-bundle.generated'
import { buildUnsavedAppWorkScript } from '../../electron/services/autofill/browser/page-dialog'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import { buildDescribeNavControlScript } from '../../electron/services/autofill/bench/course-capture'
import { ACT_STATE_PROBE } from '../../electron/services/autofill/eval/act-probe'
import { DEFINE_CUSTOM_ELEMENTS } from '../../electron/services/autofill/eval/case-pages'
import { CONTROL_DUMP_SCRIPT } from '../../electron/services/autofill/eval/delivery-observe'
import { ACCOUNT_MENU_TEXT_SCRIPT, OUTSIDE_PAGE_TEXT_SCRIPT } from '../../electron/services/autofill/portal/course/course-context'
import { buildChunkScript, buildForgetScript, buildStartScript, buildStatusScript } from '../../electron/services/autofill/portal/course/portal-fetch-tab'
import { buildBrowserAttachmentFetchScript } from '../../electron/services/autofill/portal/documents/document-extractor'
import { buildNavigatorClickScript, buildNavigatorSnapshotScript } from '../../electron/services/autofill/portal/fallback/ai-course-navigator'
import { buildEmbeddedFrameScanScript } from '../../electron/services/autofill/portal/fallback/embedded-frames'
import {
  buildClickInPageNavEntryScript,
  buildInPageNavEntriesScript,
  buildMaterialPageExtractorScript
} from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import { buildVoiceLearningPageScript } from '../../electron/services/autofill/portal/writing/voice-learning'
import { startMockPortalServer, type RunningMockPortalServer } from '../mock-portal-server'
import * as BASE from './fixtures/page-bundle.baseline'
import { B8_PAGE_MARK } from './generic-reader.test'
import * as CURRENT from '../../electron/services/autofill/browser/page-bundle.generated'
import { buildPortalScoutScript, buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import type { SuiteContext, TestSuite } from './suites'

// The module-private builders of step-submit.ts, reactive-grounding.ts and quality/case-replay.ts,
// written out as they are (a recorded call is accepted only when this gives back the same text)
const buildQuestionSubmitClickScript = (groupId: string): string => pageScriptCall(PAGE_QUESTION_SUBMIT_CLICK, { gid: groupId })
const buildQuestionSubmitProbeScript = (groupId: string): string => pageScriptCall(PAGE_QUESTION_SUBMIT_PROBE, { gid: groupId.replace(/"/g, '') })
const buildPdfJsExtractStartScript = (documentUrl: string): string => pageScriptCall(PAGE_PDFJS_EXTRACT_START, { docUrl: documentUrl })
const buildPdfJsExtractPollScript = (): string => pageScriptCall(PAGE_PDFJS_EXTRACT_POLL)
const injectFramesScript = (frames: Array<{ i: number; html: string }>): string => pageScriptCall(PAGE_REPLAY_INJECT_FRAMES, { frames })

// ── The scripts compared ──────────────────────────────────────────────────────────────────────────

/** Not a script: a read of the loaded page, the same on both sides (the custom-element helper runs as the page loads). */
const DEFINED_PROBE = `(function(){
  var names = {}, all = [], roots = [document];
  for (var r = 0; r < roots.length; r++) {
    var els = roots[r].querySelectorAll('*');
    for (var i = 0; i < els.length; i++) { all.push(els[i]); if (els[i].shadowRoot) roots.push(els[i].shadowRoot); }
  }
  var defined = 0, undef = 0;
  all.forEach(function (el) {
    var n = el.localName || '';
    if (n.indexOf('-') > 0) names[n] = customElements.get(n) ? (customElements.get(n).name || 'anonymous') + ':' + String(customElements.get(n)).slice(0, 40) : 'undefined';
    try { if (el.matches(':defined')) defined++; else undef++; } catch (e) {}
  });
  return JSON.stringify({ names: names, defined: defined, undef: undef, scripts: document.querySelectorAll('script').length,
    helper: document.querySelectorAll('script[data-af-eval-define]').length, shown: Array.prototype.map.call(document.querySelectorAll('[data-show]'), function (e) { return getComputedStyle(e).display; }) });
})()`

interface Spec {
  /** The compiled module the package builder calls (to recognise a recorded call); '' = not recorded */
  page: string
  pkg: (...a: any[]) => string
  /** The builder arguments back from the JSON arguments of a recorded package call */
  decode: (pageArgs: any) => unknown[]
  /** Scroll positions are part of the state compared */
  scroll?: boolean
}

const none = (): unknown[] => []

const SPECS = {
  'question submit click': {
    page: PAGE_QUESTION_SUBMIT_CLICK,
    pkg: buildQuestionSubmitClickScript,
    decode: (a: any) => [a.gid],
    scroll: true
  },
  'question submit probe': {
    page: PAGE_QUESTION_SUBMIT_PROBE,
    pkg: buildQuestionSubmitProbeScript,
    decode: (a: any) => [a.gid]
  },
  'embedded frame scan': { page: PAGE_EMBEDDED_FRAME_SCAN, pkg: buildEmbeddedFrameScanScript, decode: none },
  'control dump': { page: PAGE_EVAL_CONTROL_DUMP, pkg: () => CONTROL_DUMP_SCRIPT, decode: none },
  'act probe': { page: PAGE_EVAL_ACT_PROBE, pkg: () => ACT_STATE_PROBE, decode: none },
  'custom elements defined': { page: '', pkg: () => DEFINED_PROBE, decode: none },
  'sign-in probe': { page: PAGE_SIGN_IN_PROBE, pkg: () => SIGN_IN_PROBE_SCRIPT, decode: none },
  'unsaved app work': { page: PAGE_UNSAVED_APP_WORK, pkg: buildUnsavedAppWorkScript, decode: none },
  'page state': { page: PAGE_PAGE_STATE, pkg: () => pageScriptCall(PAGE_PAGE_STATE), decode: none },
  'navigation state': {
    page: PAGE_NAVIGATION_STATE,
    pkg: () => pageScriptCall(PAGE_NAVIGATION_STATE),
    decode: none
  },
  'scroll hydrate': {
    page: PAGE_SCROLL_HYDRATE,
    pkg: () => pageScriptCall(PAGE_SCROLL_HYDRATE),
    decode: none,
    scroll: true
  },
  'scroll page down': {
    page: PAGE_SCROLL_PAGE_DOWN,
    pkg: () => pageScriptCall(PAGE_SCROLL_PAGE_DOWN),
    decode: none,
    scroll: true
  },
  'portal fetch start': {
    page: PAGE_PORTAL_FETCH_START,
    pkg: buildStartScript,
    decode: (a: any) => [a.url, a.key, a.maxBytes]
  },
  'portal fetch status': { page: PAGE_PORTAL_FETCH_STATUS, pkg: buildStatusScript, decode: (a: any) => [a.key] },
  'portal fetch chunk': {
    page: PAGE_PORTAL_FETCH_CHUNK,
    pkg: buildChunkScript,
    decode: (a: any) => [a.key, a.from, a.to - a.from]
  },
  'portal fetch forget': { page: PAGE_PORTAL_FETCH_FORGET, pkg: buildForgetScript, decode: (a: any) => [a.key] },
  'outside page text': { page: PAGE_OUTSIDE_PAGE_TEXT, pkg: () => OUTSIDE_PAGE_TEXT_SCRIPT, decode: none },
  'account menu text': { page: PAGE_ACCOUNT_MENU_TEXT, pkg: () => ACCOUNT_MENU_TEXT_SCRIPT, decode: none },
  'pdf.js start': {
    page: PAGE_PDFJS_EXTRACT_START,
    pkg: buildPdfJsExtractStartScript,
    decode: (a: any) => [a.docUrl]
  },
  'pdf.js poll': { page: PAGE_PDFJS_EXTRACT_POLL, pkg: buildPdfJsExtractPollScript, decode: none },
  // The app's call carries the share services (connector data); a test may pass its own
  'material page': {
    page: PAGE_MATERIAL_PAGE,
    pkg: (args?: unknown) => (args === undefined ? buildMaterialPageExtractorScript() : pageScriptCall(PAGE_MATERIAL_PAGE, args)),
    decode: (a: unknown) => [a]
  },
  'in-page nav entries': { page: PAGE_IN_PAGE_NAV_ENTRIES, pkg: buildInPageNavEntriesScript, decode: none },
  'in-page nav click': {
    page: PAGE_IN_PAGE_NAV_CLICK,
    pkg: buildClickInPageNavEntryScript,
    decode: (a: any) => [a.want],
    scroll: true
  },
  'navigator snapshot': { page: PAGE_NAVIGATOR_SNAPSHOT, pkg: buildNavigatorSnapshotScript, decode: none },
  'navigator click': {
    page: PAGE_NAVIGATOR_CLICK,
    pkg: buildNavigatorClickScript,
    decode: (a: any) => [Number(a.want)],
    scroll: true
  },
  'attachment fetch': {
    page: PAGE_ATTACHMENT_FETCH,
    pkg: buildBrowserAttachmentFetchScript,
    decode: (a: any) => [a.url]
  },
  'voice page': {
    page: PAGE_VOICE_LEARNING_PAGE,
    pkg: buildVoiceLearningPageScript,
    decode: (a: any) => [a.known]
  },
  'describe nav control': {
    page: PAGE_DESCRIBE_NAV_CONTROL,
    pkg: buildDescribeNavControlScript,
    decode: (a: any) => [a.id]
  },
  'inject frames': { page: PAGE_REPLAY_INJECT_FRAMES, pkg: injectFramesScript, decode: (a: any) => [a.frames] },
  // B8: the generic readers whose site / word pieces may change (not in the step-3 suite)
  'field extractor': {
    page: CURRENT.PAGE_FIELD_EXTRACTOR,
    pkg: (prefix?: string) => buildExtractorScript(prefix),
    decode: (a: any) => [a && a.idPrefix]
  },
  'action map': { page: CURRENT.PAGE_ACTION_MAP, pkg: buildUniversalActionMapScript, decode: none },
  'portal scout': { page: CURRENT.PAGE_PORTAL_SCOUT, pkg: buildPortalScoutScript, decode: none }
} satisfies Record<string, Spec>

type ScriptName = keyof typeof SPECS
const SCRIPT_NAMES = Object.keys(SPECS) as ScriptName[]
const spec = (n: ScriptName): Spec => SPECS[n] as Spec

/** One call of a script: the builder's own arguments (the same on both sides); `waitMs` overrides the wait after it. */
interface Call {
  name: ScriptName
  args: unknown[]
  waitMs?: number
}

type Side = 'legacy' | 'package'

/** Each compiled module's text now and at the baseline, longest first. */
const MODULES = Object.keys(CURRENT)
  .filter((k) => /^PAGE_/.test(k) && typeof (CURRENT as Record<string, unknown>)[k] === 'string')
  .map((k) => ({ name: k, now: (CURRENT as Record<string, string>)[k], base: (BASE as Record<string, string | undefined>)[k] }))
  .sort((a, b) => b.now.length - a.now.length)

/** The same code with every compiled module swapped for its baseline build (a new module stays as it is). */
export function toBaseline(code: string): string {
  let out = code
  for (const m of MODULES) if (m.base !== undefined && m.base !== m.now && out.includes(m.now)) out = out.split(m.now).join(m.base)
  return out
}

function codeFor(side: Side, call: Call): string {
  const code = spec(call.name).pkg(...call.args)
  return side === 'legacy' ? toBaseline(code) : code
}

/** The script call a code string is (a package builder's output), or null. */
function callOf(code: unknown): Call | null {
  if (typeof code !== 'string' || !code.endsWith(')')) return null
  for (const name of SCRIPT_NAMES) {
    const page = spec(name).page
    if (!page) continue
    const head = page + '.run('
    if (!code.startsWith(head)) continue
    const inner = code.slice(head.length, -1)
    try {
      const args = spec(name).decode(inner ? JSON.parse(inner) : undefined)
      const call: Call = { name, args }
      // The builder must give back exactly the recorded call, or the legacy side would not be its twin
      return codeFor('package', call) === code ? call : null
    } catch {
      return null
    }
  }
  return null
}

// ── Recorder ────────────────────────────────────────────────────────────────────────────────────

type Step = { kind: 'js'; code: string; userGesture?: boolean; waitMs?: number } | { kind: 'script'; call: Call }

interface PageCase {
  source: string
  url: string
  /** Before loading a page that differs by side, at the same address (the custom-element helper is part of the page) */
  serveSide?: (side: Side) => void
  options?: LoadURLOptions
  /** Run before the compared scripts (a script step runs in the side's own version) */
  steps: Step[]
  /** Compared one after another on the same load */
  targets: Call[]
  settle?: boolean
  beforeLoad?: () => void
}

const MAX_RECORDED_STEPS = 40
const recorded = new Map<string, PageCase>()
const recorderStats = { calls: 0, notReplayable: 0, undecodable: 0 }
let recorderInstalled = false
let recording = true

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

/** A `file:` page is copied with its folder when loaded (tests delete their folders); the copy's address. */
function snapshotFilePage(url: string): string | null {
  try {
    const u = new URL(url)
    const file = fileURLToPath(u)
    const dir = dirname(file)
    if (!existsSync(file) || folderBytes(dir) > MAX_SNAPSHOT_BYTES || snapshotCount >= 300) return null
    if (!snapshotRoot) snapshotRoot = mkdtempSync(join(tmpdir(), 'page-scripts-parity-'))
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
      const call = callOf(code)
      if (!call && typeof code === 'string' && SCRIPT_NAMES.some((n) => spec(n).page && code.startsWith(spec(n).page + '.run('))) recorderStats.undecodable++
      if (call) {
        recorderStats.calls++
        if (rec && rec.steps.length <= MAX_RECORDED_STEPS) {
          const c: PageCase = { source: 'recorded test page', url: rec.url, options: rec.options, steps: rec.steps.slice(), targets: [call] }
          const key = JSON.stringify([c.url, c.options || null, c.steps, c.targets])
          if (!recorded.has(key)) recorded.set(key, c)
        } else {
          recorderStats.notReplayable++
        }
        if (rec) rec.steps.push({ kind: 'script', call })
      } else if (rec) {
        rec.steps.push({ kind: 'js', code, userGesture })
      }
    }
    return origExec(code, userGesture)
  }
}

/**
 * Records every call of these page scripts the tests make, with its `data:` / `file:` page and the
 * scripts run on it before. Call once, before any window exists (test-autofill.ts).
 */
export function installPageScriptRecorder(): void {
  if (recorderInstalled) return
  recorderInstalled = true
  app.on('web-contents-created', (_e, wc) => wrapWebContents(wc))
}

// ── In-page probes ──────────────────────────────────────────────────────────────────────────────

/** The page's state: HTML of every document / shadow root / frame, controls, editable text, focus, scroll. */
const STATE_FN = `function __afParityState(withScroll) {
  var seen = 0;
  function where(el) {
    if (!el) return 'null';
    if (el.nodeType === 9) return '#document';
    if (el.nodeType !== 1) return '#node' + el.nodeType;
    var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    var pos = -1;
    try { pos = Array.prototype.indexOf.call(root.querySelectorAll('*'), el); } catch (e) {}
    return el.tagName + (el.id ? '#' + el.id : '') + '@' + pos;
  }
  function controls(root) {
    var out = [];
    var els = root.querySelectorAll('input, textarea, select, [contenteditable], [role="textbox"]');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      var r = { at: where(e) };
      if (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT') { r.value = e.value; r.disabled = e.disabled; }
      if (e.tagName === 'INPUT') { r.checked = e.checked; r.indeterminate = e.indeterminate; }
      if (e.tagName === 'SELECT') r.selectedIndex = e.selectedIndex;
      if (e.isContentEditable || e.getAttribute('role') === 'textbox') r.text = e.textContent;
      out.push(JSON.stringify(r));
    }
    return out.join('\\n');
  }
  function scrolls(root) {
    var out = [];
    var els = root.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) if (els[i].scrollTop || els[i].scrollLeft) out.push(where(els[i]) + ':' + els[i].scrollTop + ',' + els[i].scrollLeft);
    return out.join(' ');
  }
  function ser(root, depth) {
    var parts = [];
    if (root.nodeType === 9) {
      parts.push('#doc url=' + root.URL + '\\n' + (root.documentElement ? root.documentElement.outerHTML : ''));
      parts.push('\\n#focus ' + where(root.activeElement));
      if (withScroll && root.defaultView) parts.push('\\n#scroll ' + root.defaultView.scrollX + ',' + root.defaultView.scrollY + ' ' + scrolls(root));
    } else {
      parts.push(root.innerHTML);
      if (withScroll) parts.push('\\n#scroll ' + scrolls(root));
    }
    parts.push('\\n#controls\\n' + controls(root));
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
}`

/** The scripts' own page globals (a pdf.js read in progress, tab fetches kept by key). */
const GLOBALS_FN = `function __afParityGlobals() {
  var pf = window.__afPortalFetch, keys = {};
  if (pf) Object.keys(pf).forEach(function (k) { var r = pf[k]; keys[k] = r ? { done: r.done, s: r.s, ct: r.ct, u: r.u, n: r.n, e: r.e, b: r.b ? r.b.length : -1 } : null; });
  return JSON.stringify({ pdf: window.__afPdfExtract === undefined ? '<none>' : window.__afPdfExtract, pf: pf === undefined ? '<none>' : keys });
}`

const EVENT_TYPES = [
  'focus', 'blur', 'focusin', 'focusout', 'beforeinput', 'input', 'change', 'keydown', 'keypress', 'keyup',
  'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'reset', 'select', 'invalid', 'scroll', 'load'
]

/** Listeners on every window, open shadow root and same-origin frame, logging into the top window. */
const EVENTS_INSTALL = `(function(){
  var log = window.__afEvLog = [];
  var TYPES = ${JSON.stringify(EVENT_TYPES)};
  function d(t) {
    if (!t) return 'null';
    if (t.window === t) return '#window';
    if (t.nodeType === 9) return '#document';
    if (t.nodeType === 11) return '#shadow-root';
    if (t.nodeType !== 1) return '#node' + t.nodeType;
    var root = t.getRootNode ? t.getRootNode() : t.ownerDocument;
    var pos = -1;
    try { pos = Array.prototype.indexOf.call(root.querySelectorAll('*'), t); } catch (e) {}
    return t.tagName + (t.id ? '#' + t.id : '') + (t.getAttribute('name') ? '[name=' + t.getAttribute('name') + ']' : '') +
      (t.getAttribute('data-af-id') ? '[af=' + t.getAttribute('data-af-id') + ']' : '') + '@' + pos;
  }
  function attach(target, where) {
    TYPES.forEach(function (ty) {
      target.addEventListener(ty, function (e) {
        var t = e.target;
        if (t && t.window === t && e.isTrusted && (e.type === 'blur' || e.type === 'focus')) return;
        var rec = where + '|' + e.type + '|' + (e.constructor && e.constructor.name) + '|' + d(t) + '|b' + e.bubbles + '|c' + e.cancelable + '|' + e.eventPhase + '|tr' + e.isTrusted;
        if (e.key !== undefined) rec += '|key=' + e.key;
        if (e.inputType !== undefined) rec += '|it=' + e.inputType;
        if (t && t.nodeType === 1) {
          if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') rec += '|v=' + t.value;
          if (t.tagName === 'INPUT') rec += '|ck=' + t.checked;
          if (t.isContentEditable) rec += '|t=' + String(t.textContent).slice(0, 300);
        }
        log.push(rec);
      }, true);
    });
  }
  var w = 0, s = 0;
  function walkRoot(root) {
    var els = root.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.shadowRoot) { attach(el.shadowRoot, 's' + (s++)); walkRoot(el.shadowRoot); }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try { var cd = el.contentDocument; if (cd && cd.defaultView) { attach(cd.defaultView, 'w' + (w++)); walkRoot(cd); } } catch (e) {}
      }
    }
  }
  attach(window, 'w' + (w++));
  walkRoot(document);
  return 'listening';
})()`

/** Runs one script expression, then reads the state and the events before any other task runs. */
function harness(code: string, withScroll: boolean): string {
  const expr = code.trim().replace(/;$/, '')
  return `(function(){
  ${STATE_FN}
  ${GLOBALS_FN}
  function done(kind, value, isAsync) {
    return JSON.stringify({ kind: kind, value: value, async: isAsync, state: __afParityState(${withScroll}), globals: __afParityGlobals(), events: (window.__afEvLog || []).slice() });
  }
  var r;
  try { r = (${expr}); } catch (e) { return done('threw', String(e && e.message || e), false); }
  if (r && typeof r.then === 'function') {
    return r.then(function (v) { return done(typeof v === 'string' ? 'string' : typeof v, typeof v === 'string' ? v : String(v), true); },
      function (e) { return done('rejected', String(e && e.message || e), true); });
  }
  return done(typeof r === 'string' ? 'string' : typeof r, typeof r === 'string' ? r : String(r), false);
})()`
}

function lateProbe(withScroll: boolean): string {
  return `(function(){
  ${STATE_FN}
  ${GLOBALS_FN}
  return JSON.stringify({ url: location.href, state: __afParityState(${withScroll}), globals: __afParityGlobals(), events: window.__afEvLog || null });
})()`
}

// ── Running one page on one side ─────────────────────────────────────────────────────────────────

class NotReplayable extends Error {}
class StepTimeout extends NotReplayable {}

const STEP_TIMEOUT_MS = 15_000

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

async function execOutcome(win: BrowserWindow, code: string): Promise<string> {
  try {
    return await exec(win, code)
  } catch (e) {
    if (e instanceof StepTimeout) throw e
    return '<threw>'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function untilLoaded(win: BrowserWindow, maxMs = 4000): Promise<void> {
  const deadline = Date.now() + maxMs
  while (win.webContents.isLoading() && Date.now() < deadline) await sleep(25)
}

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

/** How long a script's own timers and what it started run after it returned, in ms. */
function timersAfter(call: Call, immediate: string): number {
  if (call.waitMs !== undefined) return call.waitMs
  let value: any = null
  let raw = ''
  try {
    const r = JSON.parse(immediate) as { kind: string; value: string }
    raw = r.kind === 'string' ? r.value : ''
    value = raw ? JSON.parse(raw) : null
  } catch {
    value = null
  }
  switch (call.name) {
    case 'question submit click':
      return value && value.ok ? 900 : 0
    case 'navigator click':
    case 'in-page nav click':
      return raw === 'clicked' ? 700 : 0
    case 'pdf.js start':
      return raw === 'started' ? 2500 : 300
    case 'portal fetch start':
      return value && value.started ? 900 : 0
    case 'scroll hydrate':
    case 'scroll page down':
      return 150
    default:
      return 0
  }
}

interface TargetResult {
  immediate: string
  late: string
}

function newWindow(ctx: SuiteContext): BrowserWindow {
  const win = ctx.newWindow()
  // A click that opens a window opens none here; a page that asks before unloading never blocks the next load
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
  return win
}

async function runSide(win: BrowserWindow, c: PageCase, side: Side): Promise<TargetResult[]> {
  c.beforeLoad?.()
  c.serveSide?.(side)
  await win.loadURL(c.url, c.options).catch(() => undefined)
  await untilLoaded(win)
  if (/^chrome-error:/i.test(win.webContents.getURL())) throw new NotReplayable('the page did not load')
  if (c.settle) await settlePage(win)
  for (const s of c.steps) {
    const code = s.kind === 'script' ? codeFor(side, s.call) : s.code
    await exec(win, code, s.kind === 'js' ? s.userGesture : undefined).catch((e) => {
      if (e instanceof StepTimeout) throw e
    })
    if (s.kind === 'js' && s.waitMs) await sleep(s.waitMs)
    await untilLoaded(win)
  }
  const results: TargetResult[] = []
  for (const t of c.targets) {
    const withScroll = Boolean(spec(t.name).scroll)
    await execOutcome(win, EVENTS_INSTALL)
    const before = win.webContents.getURL()
    const immediate = await execOutcome(win, harness(codeFor(side, t), withScroll))
    const wait = timersAfter(t, immediate)
    if (wait) await sleep(wait)
    await untilLoaded(win)
    if (win.webContents.getURL() !== before) await settlePage(win)
    const late = await execOutcome(win, lateProbe(withScroll))
    results.push({ immediate, late })
  }
  return results
}

function textDifference(a: string, b: string, context = 120): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return `at char ${i}: legacy …${a.slice(Math.max(0, i - context), i + context)}… vs package …${b.slice(Math.max(0, i - context), i + context)}…`
}

/** Which part of a target's result differs, or null. */
/**
 * A mark added to a result since the baseline build, taken out before the comparison so the rest
 * of the result is still compared: the scout's links carry `chrome: true` when they sit in page
 * chrome (page-scripts shared/chrome.ts; generic-reader.test.ts section 7 checks the mark itself).
 */
function withoutNewMarks(name: ScriptName, r: TargetResult): TargetResult {
  if (name !== 'portal scout') return r
  const strip = (s: string): string => s.replace(/,(\\*)"chrome\1":true/g, '')
  return { ...r, immediate: strip(r.immediate), late: strip(r.late) }
}

function targetDifference(Lr: TargetResult, Pr: TargetResult): string | null {
  if (Lr.immediate === Pr.immediate && Lr.late === Pr.late) return null
  const parts = (s: string): Record<string, unknown> => {
    try {
      return JSON.parse(s) as Record<string, unknown>
    } catch {
      return { raw: s }
    }
  }
  for (const [label, a, b] of [
    ['right after the call', parts(Lr.immediate), parts(Pr.immediate)],
    ['after its timers', parts(Lr.late), parts(Pr.late)]
  ] as const) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = JSON.stringify(a[k])
      const y = JSON.stringify(b[k])
      if (x !== y) return `${label}, ${k} differs ${textDifference(x ?? 'undefined', y ?? 'undefined')}`
    }
  }
  return 'results differ'
}

// ── Tally ───────────────────────────────────────────────────────────────────────────────────────

interface ScriptTally {
  /** Pages where every run of the script was identical to the baseline build */
  pages: Set<string>
  /** Pages where a run differed (each named by EXPECTED_DIFFERENCES) */
  differentPages: Set<string>
  comparisons: number
  identical: number
  /** Runs whose result was not an empty / missing / failure answer (the script found something) */
  found: number
}

const tallies = new Map<string, Map<ScriptName, ScriptTally>>()

function tallyFor(group: string, name: ScriptName): ScriptTally {
  let g = tallies.get(group)
  if (!g) tallies.set(group, (g = new Map()))
  let t = g.get(name)
  if (!t) g.set(name, (t = { pages: new Set(), differentPages: new Set(), comparisons: 0, identical: 0, found: 0 }))
  return t
}

/** Whether a run's answer carries something (not '', '0', 'missing', `{ok:false}`, `{found:false}`, `[]`, an error). */
function foundSomething(immediate: string): boolean {
  try {
    const r = JSON.parse(immediate) as { kind: string; value: string }
    const v = r.value
    if (r.kind === 'threw' || r.kind === 'rejected') return false
    if (!v || v === '0' || v === 'missing' || v === 'no-pdfjs' || v === '[]') return false
    if (/^\{"(ok|found)":false\}$/.test(v) || /^\{"(gone|e)":/.test(v) || /"error":/.test(v)) return false
    return true
  } catch {
    return false
  }
}

interface RunTally {
  cases: number
  comparisons: number
  matchedAfterRetry: number
  notReplayable: number
  retried: string[]
}

/**
 * Differences B8 makes on purpose: the script, the pages (matched on "<source> <address>") and why.
 * Anything else that differs fails the comparison.
 */
interface ExpectedDifference {
  script: ScriptName
  page: RegExp
  why: string
}
const EXPECTED_DIFFERENCES: ExpectedDifference[] = [
  {
    script: 'navigation state',
    page: /^invented .*\/state\/(?:loading|wait|saml|es-spinner|es-refresh|ja-status)$/,
    why: 'a short page whose only sign of waiting was an English loading message ("Loading…", "Please wait", "Signing in") no longer counts as loading; structure (busy/progress marker, timed redirect, status region, spinner, hand-off form) does, in any language'
  },
  {
    script: 'navigation state',
    page: /^invented .*\/state\/es-handoff$/,
    why: 'a hand-off form is also read by its shape (a short page\'s POST form with only hidden fields), not only by standard protocol field names'
  },
  {
    script: 'action map',
    page: /^invented .*\/(?:signin\/password|controls|outside)$/,
    why: 'a password field the student can see is a sign-in wall in any language (safetyFlag set); the English sign-in words are no longer needed (the invented board page /outside carries a shown, unlabelled password input)'
  },
  ...(['material page', 'navigation state', 'action map', 'field extractor'] as ScriptName[]).map((script) => ({
    script,
    // The pages generic-reader.test.ts writes to show each change (marked with B8_PAGE_MARK)
    page: new RegExp('^recorded test page data:.*' + encodeURIComponent(B8_PAGE_MARK).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    why: "B8's own regression pages (generic-reader.test.ts: landmark-less material page, waiting shown by structure in Spanish/Japanese, plain \"Loading…\", hand-off form by shape, Spanish sign-in page, French grading marks): each asserts the new answer"
  }))
]

/** Every difference accepted, for the summary. */
const acceptedDifferences: Array<{ script: ScriptName; page: string; why: string; detail: string }> = []

function expectedFor(script: ScriptName, page: string): ExpectedDifference | undefined {
  return EXPECTED_DIFFERENCES.find((e) => e.script === script && e.page.test(page))
}

/**
 * Runs every case on both sides; a case that differs is run again on fresh loads (a live page can
 * change between two loads) and must match on one of three attempts, unless the difference is one
 * EXPECTED_DIFFERENCES names.
 */
async function runCases(ctx: SuiteContext, group: string, label: string, cases: PageCase[]): Promise<RunTally> {
  const tally: RunTally = { cases: 0, comparisons: 0, matchedAfterRetry: 0, notReplayable: 0, retried: [] }
  const failures: string[] = []
  let win = newWindow(ctx)
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    const pageId = `${c.source} ${c.url}`
    ctx.step?.(`${label} ${i + 1}/${cases.length} ${c.url.slice(0, 80)} ${c.targets.map((t) => t.name).join(', ').slice(0, 200)}`)
    let diffs: Array<{ t: number; text: string }> = [{ t: -1, text: 'not run' }]
    let attempts = 0
    let skipped = false
    let firstDiff = ''
    let found: boolean[] = []
    for (attempts = 1; attempts <= 3 && diffs.length; attempts++) {
      try {
        const legacy = await runSide(win, c, 'legacy')
        const pkg = await runSide(win, c, 'package')
        diffs = []
        for (let t = 0; t < c.targets.length; t++) {
          const d = targetDifference(legacy[t], withoutNewMarks(c.targets[t].name, pkg[t]))
          if (d) diffs.push({ t, text: `${c.targets[t].name} (${JSON.stringify(c.targets[t].args).slice(0, 160)}): ${d}` })
        }
        found = legacy.map((r) => foundSomething(r.immediate))
        if (diffs.length && !firstDiff) firstDiff = diffs[0].text
        // A difference B8 makes on purpose does not go away on a reload: stop retrying
        if (diffs.length && diffs.every((d) => expectedFor(c.targets[d.t].name, pageId))) break
      } catch (e) {
        if (!(e instanceof NotReplayable)) throw e
        skipped = true
        if (e instanceof StepTimeout) {
          win.destroy()
          win = newWindow(ctx)
        }
        break
      }
    }
    if (skipped) {
      tally.notReplayable++
      continue
    }
    tally.cases++
    const unexpected = diffs.filter((d) => !expectedFor(c.targets[d.t].name, pageId))
    if (unexpected.length) {
      failures.push(`${c.source} ${c.url.slice(0, 160)} (${c.steps.length} steps): ${unexpected.map((d) => d.text).join('\n      ')}`)
      continue
    }
    for (const d of diffs) {
      const name = c.targets[d.t].name
      acceptedDifferences.push({ script: name, page: c.url, why: (expectedFor(name, pageId) as ExpectedDifference).why, detail: d.text.slice(0, 600) })
    }
    if (!diffs.length && attempts > 2) {
      tally.matchedAfterRetry++
      tally.retried.push(`${c.url.slice(0, 100)}: ${firstDiff.slice(0, 700)}`)
    }
    const differing = new Set(diffs.map((d) => d.t))
    c.targets.forEach((t, k) => {
      const s = tallyFor(group, t.name)
      if (differing.has(k)) s.differentPages.add(c.url)
      else s.pages.add(c.url)
      s.comparisons++
      if (!differing.has(k)) s.identical++
      if (found[k]) s.found++
      tally.comparisons++
    })
  }
  if (!win.isDestroyed()) win.destroy()
  assert.equal(failures.length, 0, `${label}: the page scripts differ from the baseline build on ${failures.length} case(s) B8 does not expect:\n  ${failures.join('\n  ')}`)
  return tally
}

function describe(label: string, t: RunTally): string {
  return `${label}: ${t.cases} cases × 2 sides, ${t.comparisons} script runs compared (return value, page state, controls, events, globals, after timers)${
    t.matchedAfterRetry ? `, ${t.matchedAfterRetry} after a retry (page changed between loads)` : ''
  }${t.notReplayable ? `, ${t.notReplayable} not replayable (a step never finished or the page did not load)` : ''}`
}

/** Cases split over several suites (each suite has its own time limit). */
function chunkedSuites(
  name: string,
  parts: number,
  group: string,
  build: (ctx: SuiteContext) => Promise<PageCase[]>,
  check?: (all: PageCase[], t: RunTally[]) => void | Promise<void>
): TestSuite[] {
  let all: Promise<PageCase[]> | null = null
  const runTallies: RunTally[] = []
  return Array.from({ length: parts }, (_, part) => ({
    name: `${name} (${part + 1}/${parts})`,
    async run(ctx: SuiteContext) {
      recording = false
      if (!all) all = build(ctx)
      const cases = await all
      const mine = cases.filter((_, i) => i % parts === part)
      const t = await runCases(ctx, group, `${name} ${part + 1}/${parts}`, mine)
      runTallies.push(t)
      console.log(`  ${describe(`${name} ${part + 1}/${parts}`, t)}`)
      for (const r of t.retried) console.log(`    matched on a later attempt; first attempt: ${r}`)
      if (part === parts - 1) await check?.(cases, runTallies)
    }
  }))
}

// ── 1. Every call the tests made ────────────────────────────────────────────────────────────────

const recordedSuites = chunkedSuites(
  'page-script parity (B8) — every call the tests made',
  1,
  'recorded test pages',
  async () => {
    assert.ok(recorderInstalled, 'installPageScriptRecorder() must run before the tests (test-autofill.ts)')
    const cases = [...recorded.values()]
    assert.ok(cases.length >= 10, `expected the tests to have run these scripts on at least 10 distinct replayable pages, recorded ${cases.length}`)
    return cases
  },
  (all, t) => {
    if (snapshotRoot) rmSync(snapshotRoot, { recursive: true, force: true })
    const skipped = t.reduce((n, x) => n + x.notReplayable, 0)
    assert.ok(skipped <= Math.ceil(all.length * 0.1), `too many recorded pages could not be replayed (${skipped} of ${all.length})`)
    const names = new Set(all.flatMap((c) => c.targets.map((x) => x.name)))
    console.log(
      `  recorded: ${all.length} cases over ${names.size} scripts (${[...names].join(', ')}); ${recorderStats.calls} calls seen, ${recorderStats.notReplayable} on pages not replayable here (served by a test's own server)${
        recorderStats.undecodable ? `, ${recorderStats.undecodable} calls not decodable` : ''
      }`
    )
    assert.equal(recorderStats.undecodable, 0, 'every recorded call is decodable back to its builder arguments')
  }
)

// ── 2. Every mock-portal page ────────────────────────────────────────────────────────────────────

const MOCK_SEEDS = [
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

/** The mock portal's pages: its route table plus every same-origin page link they hold (no files, no API). */
async function crawlMockPortal(ctx: SuiteContext, srv: { url: string; reset: () => void }): Promise<string[]> {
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

/** Every read the scripts make, one after another on one load (the navigator's stamps, then the description of them). */
function readSequence(extra: { attachments?: string[]; known?: string[] } = {}): Call[] {
  const known = extra.known ?? ['', 'Jordan Lee']
  return [
    { name: 'page state', args: [] },
    { name: 'navigation state', args: [] },
    { name: 'sign-in probe', args: [] },
    { name: 'unsaved app work', args: [] },
    { name: 'embedded frame scan', args: [] },
    { name: 'control dump', args: [] },
    { name: 'act probe', args: [] },
    { name: 'outside page text', args: [] },
    { name: 'account menu text', args: [] },
    { name: 'material page', args: [] },
    { name: 'in-page nav entries', args: [] },
    ...known.map((k): Call => ({ name: 'voice page', args: [k] })),
    { name: 'pdf.js poll', args: [] },
    { name: 'question submit probe', args: ['Q1'] },
    ...(extra.attachments || []).map((u): Call => ({ name: 'attachment fetch', args: [u] })),
    { name: 'navigator snapshot', args: [] },
    { name: 'describe nav control', args: ['1'] },
    { name: 'describe nav control', args: ['2'] },
    { name: 'describe nav control', args: ['E1'] },
    { name: 'scroll hydrate', args: [] },
    { name: 'scroll page down', args: [] },
    { name: 'scroll page down', args: [] },
    // B8: the generic readers that stamp the page last (each stamps its own attribute)
    { name: 'portal scout', args: [] },
    { name: 'action map', args: [] },
    { name: 'field extractor', args: [] }
  ]
}

let mockServer: Promise<RunningMockPortalServer> | null = null
let mockPages: Promise<string[]> | null = null
const getMock = (): Promise<RunningMockPortalServer> => (mockServer ||= startMockPortalServer(0))
async function getMockPages(ctx: SuiteContext): Promise<string[]> {
  const srv = await getMock()
  return (mockPages ||= crawlMockPortal(ctx, srv))
}

/** What a page offers to click, read on a probe load: stamped question submits, navigator elements, TOC entries. */
async function clickables(
  win: BrowserWindow,
  url: string,
  reset?: () => void
): Promise<{ groups: string[]; navigator: number; entries: string[] }> {
  reset?.()
  await win.loadURL(url).catch(() => undefined)
  await settlePage(win)
  const out = { groups: [] as string[], navigator: 0, entries: [] as string[] }
  try {
    await exec(win, buildExtractorScript())
    out.groups = JSON.parse(
      await exec(win, `JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-af-qsubmit]'), function (e) { return e.getAttribute('data-af-qsubmit'); }))`)
    ) as string[]
  } catch {
    out.groups = []
  }
  try {
    out.navigator = ((JSON.parse(await exec(win, buildNavigatorSnapshotScript())) as { items?: unknown[] }).items || []).length
  } catch {
    out.navigator = 0
  }
  try {
    out.entries = (JSON.parse(await exec(win, buildInPageNavEntriesScript())) as Array<{ text: string }>).map((e) => e.text)
  } catch {
    out.entries = []
  }
  return out
}

/** Click cases on one page: question submits (after the extractor stamped them), navigator elements, TOC entries. */
function clickCases(source: string, url: string, k: { groups: string[]; navigator: number; entries: string[] }, base: Partial<PageCase>): PageCase[] {
  const cases: PageCase[] = []
  const extract: Step = { kind: 'js', code: buildExtractorScript() }
  for (const gid of [...new Set(k.groups)].slice(0, 4)) {
    cases.push({
      ...base,
      source,
      url,
      steps: [extract],
      targets: [
        { name: 'question submit probe', args: [gid] },
        { name: 'question submit click', args: [gid] },
        { name: 'question submit probe', args: [gid] }
      ]
    })
  }
  if (k.groups.length) cases.push({ ...base, source, url, steps: [extract], targets: [{ name: 'question submit click', args: ['Q-none'] }] })
  const picks = [...new Set([1, Math.ceil(k.navigator / 2), k.navigator].filter((n) => n >= 1))]
  for (const n of [...picks, 999]) {
    cases.push({ ...base, source, url, steps: [], targets: [{ name: 'navigator snapshot', args: [] }, { name: 'navigator click', args: [n] }] })
  }
  for (const text of [...k.entries.slice(0, 3), 'no such entry']) {
    cases.push({ ...base, source, url, steps: [], targets: [{ name: 'in-page nav click', args: [text] }] })
  }
  return cases
}

const mockReadSuites = chunkedSuites('page-script parity (B8) — every mock-portal page (reads)', 3, 'mock-portal pages', async (ctx) => {
  const srv = await getMock()
  const pages = await getMockPages(ctx)
  assert.ok(pages.length >= MOCK_SEEDS.length, `expected at least the ${MOCK_SEEDS.length} routed mock pages, crawled ${pages.length}`)
  const attachments = ['/portal/rubric/capstone-rubric.txt', '/portal/no-such-file.pdf']
  const cases: PageCase[] = pages.map((url) => ({
    source: 'mock portal',
    url,
    steps: [],
    targets: readSequence({ attachments }),
    settle: true,
    beforeLoad: () => srv.reset()
  }))
  // The same reads after the extractor stamped the page (question submits, field ids)
  for (const url of pages.filter((u) => /quant-hw|quiz|wizard|dropbox|discussion|spa-module|external-hw/.test(u))) {
    cases.push({ source: 'mock portal', url, steps: [{ kind: 'js', code: buildExtractorScript() }], targets: readSequence(), settle: true, beforeLoad: () => srv.reset() })
  }
  return cases
})

const mockActSuites = chunkedSuites(
  'page-script parity (B8) — mock-portal clicks and fetches',
  10,
  'mock-portal pages',
  async (ctx) => {
    const srv = await getMock()
    const pages = await getMockPages(ctx)
    const probe = newWindow(ctx)
    const cases: PageCase[] = []
    const base = { settle: true, beforeLoad: () => srv.reset() }
    try {
      for (const url of pages) {
        ctx.step?.(`clickables ${url}`)
        cases.push(...clickCases('mock portal', url, await clickables(probe, url, () => srv.reset()), base))
      }
    } finally {
      probe.destroy()
    }
    // The tab fetch through a mock page: a file, a page, a missing path, another site, a non-web address
    const home = srv.url + '/portal/home'
    for (const [i, path] of ['/portal/rubric/capstone-rubric.txt', '/portal/quant-hw', '/portal/missing', 'http://localhost:9/x', 'ftp://example.invalid/f'].entries()) {
      const key = `rk${i}`
      cases.push({
        ...base,
        source: 'mock portal',
        url: home,
        steps: [],
        targets: [
          { name: 'portal fetch start', args: [path, key, 96 * 1024 * 1024] },
          { name: 'portal fetch status', args: [key] },
          { name: 'portal fetch chunk', args: [key, 0, 300] },
          { name: 'portal fetch chunk', args: [key, 300, 3000000] },
          { name: 'portal fetch forget', args: [key] },
          { name: 'portal fetch status', args: [key] }
        ]
      })
    }
    return cases
  },
  async () => {
    if (mockServer) await (await mockServer).close()
  }
)

// ── 3. The repo's public sample pages ───────────────────────────────────────────────────────────

const publicSuites = chunkedSuites('page-script parity (B8) — public sample pages', 1, 'public sample pages', async (ctx) => {
  const dir = [join(process.cwd(), 'apps/desktop/public'), join(process.cwd(), 'public')].find((d) => existsSync(d))
  assert.ok(dir, 'apps/desktop/public not found')
  const urls = readdirSync(dir)
    .filter((f) => f.endsWith('.html'))
    .map((f) => pathToFileURL(join(dir, f)).href)
  const cases: PageCase[] = urls.map((url) => ({ source: 'public page', url, steps: [], targets: readSequence(), settle: true }))
  const probe = newWindow(ctx)
  try {
    for (const url of urls) cases.push(...clickCases('public page', url, await clickables(probe, url), { settle: true }))
  } finally {
    probe.destroy()
  }
  return cases
})

// ── 4. Invented pages ───────────────────────────────────────────────────────────────────────────

const QSUBMIT_PAGE = `<!DOCTYPE html><html><head><title>Per-question submit</title><style>.tall{height:1600px}</style></head><body><main>
<div class="tall">Intro</div>
<form id="q1" onsubmit="event.preventDefault();document.getElementById('res1').textContent='graded'.repeat(8)"><label>Q1 <input name="a1" value="4"></label>
<button type="submit" data-af-qsubmit="Q1" id="b1">Check   Answer
</button><div id="res1"></div></form>
<div><input type="button" data-af-qsubmit="Q2" value="Submit Part" onclick="var d=document.createElement('input');d.name='b2';this.parentNode.appendChild(d);this.value='Submitting...';this.setAttribute('aria-busy','true')"></div>
<div><button data-af-qsubmit="Q3" aria-label="Save question three" onclick="this.disabled=true"></button></div>
<div><button data-af-qsubmit="Q4" disabled>Disabled</button></div>
<div><button data-af-qsubmit='Q"5' onclick="location.href='#graded'">Quoted id</button></div>
<div class="loading">Loading results</div><div class="spinner" hidden></div>
<x-host id="host"></x-host>
<iframe id="fr" srcdoc="&lt;button data-af-qsubmit=&quot;Q7&quot; onclick=&quot;this.textContent='Saving'&quot;&gt;Frame submit&lt;/button&gt;"></iframe>
<div contenteditable="true">Notes</div>
</main>
<script>var h=document.getElementById('host').attachShadow({mode:'open'});h.innerHTML='<button data-af-qsubmit="Q6" onclick="this.setAttribute(\\'data-hit\\',\\'1\\')">Shadow submit</button>';
document.addEventListener('focusin', function(e){ document.body.setAttribute('data-focus', e.target.id || e.target.tagName); });</script>
</body></html>`

const UNSAVED_PAGE = `<!DOCTYPE html><html><body>
<input data-af-written="1" value="typed"><input data-af-written="1" value="   "><textarea data-af-written="1">An answer</textarea>
<div contenteditable="true" data-af-written="1">Rich text</div><div contenteditable="true" data-af-written="1"> </div>
<select data-af-written="1"><option value="x" selected>x</option></select><span data-af-written="1">not editable</span>
<x-host id="h"></x-host><iframe id="f" srcdoc="&lt;textarea data-af-written=1&gt;framed&lt;/textarea&gt;&lt;iframe srcdoc='&amp;lt;input data-af-written=1 value=deep&amp;gt;'&gt;&lt;/iframe&gt;"></iframe>
<script>var s=document.getElementById('h').attachShadow({mode:'open'});s.innerHTML='<input data-af-written="1" value="in shadow"><input data-af-written="1">';</script>
</body></html>`

const SIGN_IN_PAGES: Record<string, string> = {
  plain: `<!DOCTYPE html><html><body><a href="/courses">Courses</a><a href="/courses">Again</a><a href="/grades?x=1">Grades</a><a href="http://localhost:1/other">Other</a><a href="#top">Top</a></body></html>`,
  password: `<!DOCTYPE html><html><body><form><input type="password" name="p"></form><a href="/help">Help</a></body></html>`,
  'hidden-password': `<!DOCTYPE html><html><body><div style="display:none"><input type="password"></div></body></html>`,
  'shadow-password': `<!DOCTYPE html><html><body><x-login id="l"></x-login><script>document.getElementById('l').attachShadow({mode:'open'}).innerHTML='<x-inner></x-inner><input type="password">';</script></body></html>`,
  'frame-password': `<!DOCTYPE html><html><body><iframe srcdoc="&lt;input type=password&gt;"></iframe><a href="/a">A</a></body></html>`,
  'deep-shadow': `<!DOCTYPE html><html><body><div id="d0"></div><script>var r=document.getElementById('d0');for(var i=0;i<9;i++){var h=document.createElement('x-n');(r.shadowRoot||r).appendChild(h);r=h.attachShadow({mode:'open'});}r.innerHTML='<input type="password">';</script></body></html>`
}

const OUTSIDE_PAGE = `<!DOCTYPE html><html><head><title>Board</title><style>.hide{display:none}.inv{visibility:hidden}.flex{display:flex}</style></head><body>
<header><nav><a href="/">Home</a> <span>Menu</span></nav></header>
<main><h1>Week 5 board</h1><p>First   paragraph
 with <b>bold</b> text.</p><ul><li>One</li><li>Two</li></ul><table><tr><td>a</td><td>b</td></tr></table>
<div class="hide">Hidden text</div><div class="inv">Invisible text</div><span aria-hidden="true">x</span><span aria-hidden="true"><i>kept?</i></span>
<div class="flex"><span>Flex A</span><span>Flex B</span></div><select><option>Opt</option></select><svg><text>svg text</text></svg>
<input type="password"><input type="text" value="typed"><noscript>ns</noscript><template><p>tpl</p></template>
<x-card id="c"></x-card><iframe srcdoc="&lt;p&gt;Frame paragraph&lt;/p&gt;&lt;div&gt;Frame div&lt;/div&gt;"></iframe><br>Tail&nbsp;text</main>
<script>document.getElementById('c').attachShadow({mode:'open'}).innerHTML='<p>Shadow para</p><slot></slot>';</script></body></html>`

const ACCOUNT_PAGES: Record<string, string> = {
  menu: `<!DOCTYPE html><html><body><header><div class="menu"><span>Jordan Lee</span><span>jordan@school.edu</span><a href="/profile" title="Profile">Profile</a><button>Log out</button></div></header><main><p>${'Course text. '.repeat(30)}</p></main></body></html>`,
  shadow: `<!DOCTYPE html><html><body><x-nav id="n"></x-nav><script>document.getElementById('n').attachShadow({mode:'open'}).innerHTML='<div><img alt="Avatar of Sam Rivera"><span>Sam Rivera</span><a aria-label="Sign Out" href="/logout"><i></i></a></div>';</script></body></html>`,
  input: `<!DOCTYPE html><html><body><div><p>Signed in as Ana</p><input type="submit" value="Sign off"></div><div><span>Other</span><button>Logout</button></div><div><button>Log off</button></div><div><button>signout</button></div><div><button>sign out</button></div></body></html>`,
  big: `<!DOCTYPE html><html><body><div><div>${'<p>line of a big container that is far too long</p>'.repeat(60)}<div><span>Pat Kim</span><button>Log out</button></div></div></div></body></html>`,
  none: `<!DOCTYPE html><html><body><p>No menu here</p><button>Logout of everything now please</button></body></html>`
}

const PDF_PAGES: Record<string, string> = {
  viewer: `<!DOCTYPE html><html><body><div id="viewer"></div><script>
function page(i){ return Promise.resolve({ getTextContent: function(){ return Promise.resolve({ items: [{ str: 'Page ' + i + '  text', hasEOL: true }, { str: 'second\\tline' }, { str: '', hasEOL: true }, { str: '  ' }] }); } }); }
window.PDFViewerApplication = { pdfDocument: { numPages: 3, getPage: page } };</script></body></html>`,
  'late-doc': `<!DOCTYPE html><html><body><script>
window.PDFViewerApplication = { pdfDocument: null };
setTimeout(function(){ window.PDFViewerApplication.pdfDocument = { numPages: 2, getPage: function(i){ return i === 1 ? Promise.reject(new Error('bad page')) : Promise.resolve({ getTextContent: function(){ return Promise.resolve({ items: [{ str: 'Late page ' + i }] }); } }); } }; }, 700);
</script></body></html>`,
  lib: `<!DOCTYPE html><html><body><script>
window.pdfjsLib = { getDocument: function(u){ return { promise: Promise.resolve({ numPages: 50, getPage: function(i){ return Promise.resolve({ getTextContent: function(){ return Promise.resolve({ items: [{ str: u + ' p' + i + ' ' + 'w'.repeat(2000) }] }); } }); } }) }; } };
</script></body></html>`,
  'lib-fails': `<!DOCTYPE html><html><body><script>window.pdfjsLib = { getDocument: function(){ return { promise: Promise.reject(new Error('cannot open ' + 'x'.repeat(300))) }; } };</script></body></html>`,
  'framed-viewer': `<!DOCTYPE html><html><body><x-wrap id="w"></x-wrap><script>
var f = document.createElement('iframe');
f.srcdoc = '<script>window.PDFViewerApplication = { pdfDocument: { numPages: 1, getPage: function(){ return Promise.resolve({ getTextContent: function(){ return Promise.resolve({ items: [] }); } }); } } };<\\/script>';
document.getElementById('w').attachShadow({mode:'open'}).appendChild(f);
</script></body></html>`,
  none: `<!DOCTYPE html><html><body><p>No viewer</p></body></html>`
}

const MATERIAL_PAGE = (other: string): string => `<!DOCTYPE html><html><head><title>Reading 4</title></head><body>
<header><a href="/download/all.zip">Download all</a></header>
<main><h1>Week 4 reading</h1><p>Read   the chapter.&nbsp;Then answer.</p>
<div class="video-transcript">Transcript line one
  line two</div><div aria-label="Captions transcript panel">Short</div>
<a href="/files/chapter4.pdf">Chapter 4 (PDF)</a> <a href="javascript:void(0)">Assignment instructions</a>
<a href="https://docs.google.com/document/d/abc/edit">Shared doc</a> <a href="https://drive.google.com/file/d/x/view">Drive</a>
<a href="https://www.dropbox.com/s/abc/f.docx">Dropbox</a> <a href="/page">Grading criteria for project</a> <a href="/rubric">Rubric</a>
<a href="/rubric">Rubric again</a> <a href="/slides.pptx#p2">Slides</a> <a href="/x" aria-label="Project overview link"><img alt=""></a>
<div data-location="/content/enforced/notes.docx?ou=1"></div><div data-src="/img/photo.png"></div>
<iframe src="/viewer.html?file=%252Fcontent%252Fdoc%2520one.pdf" width="400" height="300"></iframe>
<iframe srcdoc="&lt;h2&gt;Framed reading&lt;/h2&gt;&lt;p&gt;${'Framed text. '.repeat(40)}&lt;/p&gt;&lt;a href='/framed/guidelines'&gt;Guidelines&lt;/a&gt;"></iframe>
<iframe src="${other}/remote.pdf" width="200" height="200"></iframe><embed src="/files/handout.pdf"><object data="/viewer?url=/files/obj.pdf"></object>
<x-links id="xl"></x-links></main>
<script>document.getElementById('xl').attachShadow({mode:'open'}).innerHTML='<a href="/shadow/requirements">Requirements</a><a href="/shadow/other">Other</a>';</script>
</body></html>`

const NAV_PAGE = `<!DOCTYPE html><html><head><title>Course content</title><style>.hid{display:none}</style></head><body>
<nav><ul><li><a href="javascript:void(0)" onclick="document.body.setAttribute('data-open','nav-home')">Course Home</a></li></ul></nav>
<main><ul role="tree">
<li class="d2l-le-TreeAccordionItem d2l-le-TreeAccordionItem-SelectedRoot"><a href="#" onclick="document.body.setAttribute('data-open','week1');return false">Week 1: Foundations</a></li>
<li class="item unselected"><a href="javascript:openModule(2)">Week 2: Methods
 and more</a><span class="sr hid">selected</span></li>
<li class="item"><a onclick="document.body.setAttribute('data-open','week3')">Week 3: Ethics readings</a><span class="sr">Selected</span></li>
<li><a href="#" class="hid">Hidden entry</a></li>
<li role="treeitem" aria-label="Syllabus and schedule" aria-selected="false" onclick="document.body.setAttribute('data-open','syll')">Syl</li>
<li role="treeitem" aria-current="page">Current item</li>
<li><a href="#">ab</a></li><li><a href="#">Week 1: Foundations</a></li>
</ul><x-toc id="t"></x-toc></main>
<script>function openModule(n){ document.body.setAttribute('data-open','week'+n); }
document.getElementById('t').attachShadow({mode:'open'}).innerHTML='<a href="#" onclick="this.setAttribute(\\'data-hit\\',\\'1\\');return false">Shadow module</a><div role="treeitem">Shadow tree item</div>';</script>
</body></html>`

const NAVIGATOR_PAGE = `<!DOCTYPE html><html><head><title>Modules</title></head><body>
<header role="banner"><a href="/home">Home</a><button aria-label="Open account menu">JL</button></header>
<nav><a href="/grades">Grades</a><a href="javascript:void(0)">Script link</a></nav>
<main>
<section><h2>Week 1</h2><ul><li><a href="/w1/reading">Reading one</a></li><li><button aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">Show more</button></li></ul></section>
<details><summary>Unit 2 folder</summary><ul><li><a href="/u2/slides">Slides</a></li></ul></details>
<div role="tab">Overview tab</div><div role="menuitem" title="Menu entry"></div><span onclick="1">Clickable span</span>
<form><button>Submit form</button><input type="submit" value="Send"><input type="button" value="Plain"><button type="button">Typed button</button></form>
<a href="/img"><img alt="Picture link"></a><a href="#">#</a><a href="/w1/reading">Reading one</a><a href="/dup">Reading one</a>
<div role="link" data-af-nav="77">Old stamp</div><a href="/hidden" style="display:none">Hidden</a><a href="/zero" style="display:inline-block;width:0;height:0;overflow:hidden"></a>
<div role="region"><div role="group"><span role="heading">Group heading</span><div role="button">Grouped</div></div></div>
${Array.from({ length: 150 }, (_, i) => `<a href="/many/${i}">Item ${i}</a>`).join(' ')}
<x-nav id="xn"></x-nav>
</main>
<p><a href="/page-level">Page level link</a></p>
<script>document.getElementById('xn').attachShadow({mode:'open'}).innerHTML='<a href="/shadow">Shadow link</a><button onclick="this.setAttribute(\\'data-hit\\',\\'1\\')">Shadow button</button>';
document.addEventListener('click', function(e){ e.preventDefault(); document.body.setAttribute('data-clicked', (e.target.textContent || e.target.value || '').trim()); }, true);</script>
</body></html>`

const DESCRIBE_PAGE = `<!DOCTYPE html><html><body>
<button data-af-nav="E1" aria-label="  Labelled   control ">x</button>
<span id="l1">Labelled</span><span id="l2">by two</span><div data-af-nav="E2" role="button" aria-labelledby="l1 l2 missing">ignored</div>
<a data-af-nav="E3" href="/x">  Text
 link </a><input data-af-nav="E4" type="submit" value="Value label"><div data-af-nav="E5" title="Title label"></div>
<a data-af-nav="E6" href="/i"><img alt="Image label"></a><div data-af-nav='E"7'>Quoted id</div><div data-af-nav="E8"></div>
<x-h id="h"></x-h><iframe srcdoc="&lt;button data-af-nav=E10&gt;Frame control&lt;/button&gt;"></iframe>
<script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<button data-af-nav="E9" role="tab">Shadow control</button>';</script>
</body></html>`

const SCROLL_PAGE = `<!DOCTYPE html><html><head><title>Long</title><style>.tall{height:5000px}</style></head><body><div class="tall">Tall</div><div id="end">End</div>
<script>window.addEventListener('scroll', function(){ document.body.setAttribute('data-scrolled', String(Math.round(window.scrollY))); });</script></body></html>`

const STATE_PAGES: Record<string, string> = {
  loading: `<!DOCTYPE html><html><body><p>Loading…</p></body></html>`,
  wait: `<!DOCTYPE html><html><body><div>Please wait...</div><div>Redirecting</div></body></html>`,
  busy: `<!DOCTYPE html><html><body><div aria-busy="true">Working</div></body></html>`,
  progress: `<!DOCTYPE html><html><body><div role="progressbar"></div><p>${'Long text. '.repeat(40)}</p></body></html>`,
  autoform: `<!DOCTYPE html><html><head><title>Launch</title></head><body><form><input type="hidden" name="lti_message_type" value="x"></form></body></html>`,
  saml: `<!DOCTYPE html><html><body><form><input name="SAMLResponse" value="x"><input name="id_token"></form><p>Signing in</p></body></html>`,
  empty: `<!DOCTYPE html><html><head><title></title></head><body></body></html>`,
  // B8: waiting shown by structure only, in other languages
  'es-spinner': `<!DOCTYPE html><html><head><style>@keyframes g{to{transform:rotate(360deg)}}.r{width:20px;height:20px;border:2px solid #888;animation:g 1s linear infinite}</style></head><body><div class="r"></div><p>Cargando…</p></body></html>`,
  'es-refresh': `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="30; url=/state/empty"></head><body><p>Redirigiendo a la herramienta…</p></body></html>`,
  'ja-status': `<!DOCTYPE html><html><body><div role="status">読み込み中です</div></body></html>`,
  'es-handoff': `<!DOCTYPE html><html><body><p>Conectando…</p><form method="post" action="/state/empty"><input type="hidden" name="ficha" value="a1"></form></body></html>`
}

const VOICE_PAGE = `<!DOCTYPE html><html><head><title>Week 6 discussion</title></head><body>
<header><nav><button aria-haspopup="true" aria-label="Jordan Lee, avatar">JL</button><a href="/logout">Log out</a></nav></header>
<main>
<article><h3><a href="/threads/1">My take on week 6</a></h3><div>Jordan Lee posted Oct 3, 2026 11:02 PM</div>
<p>I think the reading makes a strong case for regulation, because markets alone did not fix the problem in the case.</p>
<p>Second, the author's data from 2019 shows a clear trend that supports this view across all regions studied.</p>
<a href="/threads/1#reply">Reply</a><span>3 replies</span>
<article><div>Sam Rivera replied Oct 4</div><p>Good point, but I wonder whether the data really generalises to other countries and other years at all.</p></article>
</article>
<article><div>Posted by: Sam Rivera - Sep 2</div><p>This is someone else's long post with many words that should not be learned as the student's voice at all.</p></article>
<div role="comment"><div>by Jordan Lee on Sep 20</div><h4>Re: Ethics question</h4><p>Replying here with a short but real sentence that has enough words to count as prose, yes.</p></div>
<ul><li><a href="/threads/2">Thread two</a> <span>Jordan Lee</span> <span>Sep 23</span></li><li><a href="/threads/3">Thread three</a> <span>Started by Pat Kim</span></li></ul>
<table><tr><td><a href="/threads/4">Old thread</a></td><td>Last post by Jordan Lee</td></tr></table>
<article><span>Jordan Lee</span><x-body id="xb"></x-body></article>
<p>You are logged in as Jordan Lee (Log out)</p>
<blockquote>Jordan Lee posted something quoted here</blockquote>
<iframe srcdoc="&lt;article&gt;&lt;div&gt;Author: Jordan Lee&lt;/div&gt;&lt;p&gt;Framed post body with enough words in it to be prose for the counter here.&lt;/p&gt;&lt;/article&gt;"></iframe>
</main>
<footer><a href="/help">Help</a></footer>
<script>document.getElementById('xb').attachShadow({mode:'open'}).innerHTML='<p>Shadow post text with enough words to be read as a real paragraph by the walker, surely.</p>';</script>
</body></html>`

const CONTROLS_PAGE = `<!DOCTYPE html><html><body><form>
<label>Name <input name="n" value="Ana"></label><input type="hidden" value="h"><input type="submit"><input type="file"><input type="password" value="p">
<input type="checkbox" checked aria-label="Agree"><input type="radio" name="r" placeholder="Radio"><textarea title="Essay">Text</textarea>
<select name="s"><option>One</option><option selected>  Two  options </option></select><select><option value="">-</option></select>
<div contenteditable="true">Editable <b>rich</b><div contenteditable="true">nested</div></div>
<div role="radiogroup"><div role="radio" aria-checked="true">Yes</div><div role="radio" aria-checked="false" aria-label="No answer">No</div></div>
<div role="checkbox" aria-checked="true">Check me</div>
<div role="listbox" aria-label="Pick"><div role="option" aria-selected="true">Alpha</div><div role="option">Beta</div></div>
<div role="listbox" aria-multiselectable="true"><div role="option" aria-checked="true">M1</div><div role="option">M2</div></div>
<div role="combobox" aria-controls="lb1">Shown <span>value</span><div role="listbox" id="inner"><div role="option">I</div></div></div>
<div role="listbox" id="lb1"><div role="option" aria-selected="true">Chosen option</div></div>
<div role="combobox"><input type="text"></div><div role="combobox" aria-owns="lb2">Owned</div><div id="lb2"><div role="listbox"><div role="option">Deep</div></div></div>
<div role="textbox">Plain textbox</div><div role="textbox" contenteditable="true">Editable textbox</div><div role="button">Btn</div>
<label><span>Wrapped</span><input id="w"></label><input data-af-id="af_1_1" aria-label="Stamped">
</form><x-c id="xc"></x-c><iframe srcdoc="&lt;input value=framed&gt;&lt;div role=checkbox aria-checked=false&gt;F&lt;/div&gt;"></iframe>
<script>document.getElementById('xc').attachShadow({mode:'open'}).innerHTML='<input value="shadow" aria-label="In shadow"><div role="radio" aria-checked="true">SR</div>';</script>
</body></html>`

const ACT_PAGE = `<!DOCTYPE html><html><head><style>.hid{display:none}.inv{visibility:hidden}.clear{opacity:0}</style></head><body>
<div><iframe id="e1" srcdoc="&lt;body contenteditable=true&gt;&lt;/body&gt;"></iframe></div>
<div class="hid"><iframe srcdoc="&lt;body contenteditable=true&gt;&lt;/body&gt;"></iframe></div>
<undefined-el><iframe srcdoc="&lt;body contenteditable=true&gt;Already text&lt;/body&gt;"></iframe></undefined-el>
<div data-af-h="1" class="katex"><span><iframe srcdoc="&lt;body contenteditable=true&gt;&lt;/body&gt;"></iframe></span></div>
<iframe srcdoc="&lt;body&gt;Not editable&lt;/body&gt;"></iframe>
<iframe srcdoc="&lt;body name=captcha-box contenteditable=true&gt;&lt;/body&gt;"></iframe>
<iframe srcdoc="&lt;script&gt;document.designMode='on'&lt;/script&gt;"></iframe>
<x-host id="xh"></x-host><div contenteditable="true">Editable div<span contenteditable="true">inner</span></div>
<script>var sr=document.getElementById('xh').attachShadow({mode:'open'});sr.innerHTML='<div class="inv"><iframe srcdoc="&lt;body contenteditable=true&gt;&lt;/body&gt;"></iframe></div><x-in id="xi"></x-in>';
sr.getElementById('xi').attachShadow({mode:'open'}).innerHTML='<div class="clear"><iframe srcdoc="&lt;body contenteditable=true&gt;&lt;/body&gt;"></iframe></div>';</script>
</body></html>`

const FRAMES_PAGE = (other: string): string => `<!DOCTYPE html><html><body><p>Shell page with little text.</p>
<iframe src="${other}/tool" width="900" height="600"></iframe><iframe src="/frame-text" width="300" height="250"></iframe>
<iframe srcdoc="&lt;p&gt;tiny&lt;/p&gt;" width="10" height="10"></iframe><x-lti id="x"></x-lti><frameset></frameset>
<script>var f=document.createElement('iframe');f.src='${other}/launch?lti=1';f.width=800;f.height=500;document.getElementById('x').attachShadow({mode:'open'}).appendChild(f);</script></body></html>`

const DEFINE_PAGES: Record<string, string> = {
  basic: `<!DOCTYPE html><html><head><style>:not(:defined){display:none}</style></head><body><x-editor data-show="1"><p>Editor</p></x-editor><my-card data-show="1"></my-card><x-editor></x-editor><notdash></notdash></body></html>`,
  shadow: `<!DOCTYPE html><html><body><div id="h"></div><script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<inner-el></inner-el><x-editor></x-editor>';</script></body></html>`,
  predefined: `<!DOCTYPE html><html><body><script>customElements.define('x-pre', class XPre extends HTMLElement {});</script><x-pre data-show="1"></x-pre><x-new></x-new><bad-Name></bad-Name></body></html>`,
  none: `<!DOCTYPE html><html><body><p>No custom elements</p></body></html>`
}

const INJECT_PAGE = `<!DOCTYPE html><html><body><iframe id="a" sandbox="allow-scripts"></iframe><frameset></frameset><iframe id="b"></iframe><x-h id="h"></x-h>
<script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<iframe id="c" sandbox></iframe>';</script></body></html>`

function binary(...bytes: number[]): Buffer {
  return Buffer.from(bytes)
}

/** Which side's custom-element helper the `/define/` pages carry (set before each load) */
let defineSide: Side = 'package'

function serveInvented(): Promise<{ a: string; b: string; close: () => Promise<void> }> {
  const listen = (handler: http.RequestListener): Promise<http.Server> =>
    new Promise((resolve) => {
      const s = http.createServer(handler)
      s.listen(0, '127.0.0.1', () => resolve(s))
    })
  const html = (res: http.ServerResponse, body: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(body)
  }
  return (async () => {
    // A second origin: cross-origin frames, fetches to another site
    const sb = await listen((req, res) => {
      if ((req.url || '').startsWith('/remote.pdf')) {
        res.writeHead(200, { 'Content-Type': 'application/pdf' })
        return res.end(binary(0x25, 0x50, 0x44, 0x46, 0x2d))
      }
      html(res, `<!DOCTYPE html><html><body><h1>External tool</h1><input type="text" aria-label="Tool answer"></body></html>`)
    })
    const b = `http://127.0.0.1:${(sb.address() as AddressInfo).port}`
    const pdfBytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(Array.from({ length: 70000 }, (_, i) => i % 256))])
    const zipBytes = Buffer.concat([binary(0x50, 0x4b, 0x03, 0x04), Buffer.alloc(100, 7)])
    const sa = await listen((req, res) => {
      const u = new URL(req.url || '/', 'http://x')
      const p = u.pathname
      if (p === '/qsubmit') return html(res, QSUBMIT_PAGE)
      if (p === '/unsaved') return html(res, UNSAVED_PAGE)
      if (p.startsWith('/signin/')) return html(res, SIGN_IN_PAGES[p.slice(8)] || '')
      if (p === '/outside') return html(res, OUTSIDE_PAGE)
      if (p.startsWith('/account/')) return html(res, ACCOUNT_PAGES[p.slice(9)] || '')
      if (p.startsWith('/pdf/')) return html(res, PDF_PAGES[p.slice(5)] || '')
      if (p === '/material') return html(res, MATERIAL_PAGE(b))
      if (p === '/nav') return html(res, NAV_PAGE)
      if (p === '/navigator') return html(res, NAVIGATOR_PAGE)
      if (p === '/describe') return html(res, DESCRIBE_PAGE)
      if (p === '/scroll') return html(res, SCROLL_PAGE)
      if (p.startsWith('/state/')) return html(res, STATE_PAGES[p.slice(7)] || '')
      if (p === '/voice') return html(res, VOICE_PAGE)
      if (p === '/controls') return html(res, CONTROLS_PAGE)
      if (p === '/act') return html(res, ACT_PAGE)
      if (p === '/frames') return html(res, FRAMES_PAGE(b))
      if (p === '/frame-text') return html(res, `<!DOCTYPE html><html><body><p>${'Readable frame text. '.repeat(10)}</p></body></html>`)
      if (p === '/inject') return html(res, INJECT_PAGE)
      if (p.startsWith('/define/')) {
        const page = DEFINE_PAGES[p.slice(8)] || ''
        const snippet = defineSide === 'legacy' ? toBaseline(DEFINE_CUSTOM_ELEMENTS) : DEFINE_CUSTOM_ELEMENTS
        return html(res, page.replace('</body>', () => snippet + '</body>'))
      }
      // Files for the fetch scripts
      if (p === '/f/doc.pdf') {
        res.writeHead(200, { 'Content-Type': 'application/pdf; name=doc.pdf', 'Content-Length': String(pdfBytes.length) })
        return res.end(pdfBytes)
      }
      if (p === '/f/deck.pptx') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        return res.end(zipBytes)
      }
      if (p === '/f/zip-as-text') {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        return res.end(zipBytes)
      }
      if (p === '/f/notes.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end('Notes: café, naïve, — dash, \u{1F600} emoji\n'.repeat(20))
      }
      if (p === '/f/data.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end('{"a":1}')
      }
      if (p === '/f/page.xhtml') {
        res.writeHead(200, { 'Content-Type': 'application/xhtml+xml' })
        return res.end('<html xmlns="http://www.w3.org/1999/xhtml"><body>x</body></html>')
      }
      if (p === '/f/empty') {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        return res.end()
      }
      if (p === '/f/claims-big') {
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': String(13 * 1024 * 1024) })
        return res.end(Buffer.alloc(13 * 1024 * 1024, 1))
      }
      if (p === '/f/chunked') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.write(Buffer.alloc(5000, 2))
        return res.end(Buffer.alloc(5000, 3))
      }
      if (p === '/f/redirect') {
        res.writeHead(302, { Location: '/f/notes.txt?from=redirect' })
        return res.end()
      }
      if (p === '/f/forbidden') {
        res.writeHead(403, { 'Content-Type': 'text/html' })
        return res.end('<p>no</p>')
      }
      if (p === '/f/slow') {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.write('first part ')
        setTimeout(() => res.end('second part'), 2500)
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/html' })
      res.end('<p>missing</p>')
    })
    const a = `http://127.0.0.1:${(sa.address() as AddressInfo).port}`
    const closeOne = (s: http.Server): Promise<void> =>
      new Promise((r) => {
        s.close(() => r())
        s.closeAllConnections?.()
      })
    return { a, b, close: async () => (await closeOne(sa), await closeOne(sb)) }
  })()
}

let invented: Promise<{ a: string; b: string; close: () => Promise<void> }> | null = null
const getInvented = (): Promise<{ a: string; b: string; close: () => Promise<void> }> => (invented ||= serveInvented())

const INVENTED_PAGES = [
  '/qsubmit',
  '/unsaved',
  ...Object.keys(SIGN_IN_PAGES).map((k) => '/signin/' + k),
  '/outside',
  ...Object.keys(ACCOUNT_PAGES).map((k) => '/account/' + k),
  '/material',
  '/nav',
  '/navigator',
  '/describe',
  '/scroll',
  ...Object.keys(STATE_PAGES).map((k) => '/state/' + k),
  '/voice',
  '/controls',
  '/act',
  '/frames',
  '/inject'
]

const FETCH_PATHS = [
  '/f/doc.pdf',
  '/f/deck.pptx',
  '/f/zip-as-text',
  '/f/notes.txt',
  '/f/data.json',
  '/f/page.xhtml',
  '/f/empty',
  '/f/claims-big',
  '/f/chunked',
  '/f/redirect',
  '/f/forbidden',
  '/f/missing',
  'f/notes.txt?rel=1',
  'javascript:alert(1)',
  'ftp://example.invalid/x'
]

const inventedReadSuites = chunkedSuites('page-script parity (B8) — invented pages (reads)', 2, 'invented pages', async () => {
  const srv = await getInvented()
  const cases: PageCase[] = INVENTED_PAGES.map((p) => ({ source: 'invented', url: srv.a + p, steps: [], targets: readSequence({ known: ['', 'Jordan Lee', 'Sam Rivera', 'Jordan A. Lee'] }), settle: true }))
  // The reads after the extractor stamped the page
  for (const p of ['/qsubmit', '/controls', '/unsaved', '/voice']) {
    cases.push({ source: 'invented', url: srv.a + p, steps: [{ kind: 'js', code: buildExtractorScript() }], targets: readSequence(), settle: true })
  }
  // Describe every stamped control on the describe page (and ids that need escaping or are missing)
  cases.push({
    source: 'invented',
    url: srv.a + '/describe',
    steps: [],
    settle: true,
    targets: ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E"7', 'E8', 'E9', 'E10', 'E11', "a']b", ''].map((id): Call => ({ name: 'describe nav control', args: [id] }))
  })
  // The voice read with every name the caller may know, including long and odd ones
  cases.push({
    source: 'invented',
    url: srv.a + '/voice',
    steps: [],
    settle: true,
    targets: ['', 'Jordan Lee', 'jordan lee', 'Lee', 'Sam Rivera', 'Pat Kim', 'X'.repeat(120), 'O’Brien "Quote" '].map((k): Call => ({ name: 'voice page', args: [k] }))
  })
  // The custom-element helper: the page as loaded with each side's helper in it
  for (const k of Object.keys(DEFINE_PAGES)) {
    cases.push({
      source: 'invented',
      url: srv.a + '/define/' + k,
      serveSide: (side) => {
        defineSide = side
      },
      steps: [],
      settle: true,
      targets: [{ name: 'custom elements defined', args: [] }, { name: 'control dump', args: [] }, { name: 'act probe', args: [] }]
    })
  }
  return cases
})

const inventedActSuites = chunkedSuites(
  'page-script parity (B8) — invented pages (clicks, fetches, pdf.js, frames)',
  8,
  'invented pages',
  async (ctx) => {
    const srv = await getInvented()
    const cases: PageCase[] = []
    // Question submits: every stamped control (light DOM, shadow root, frame, disabled, quoted id, missing)
    for (const gid of ['Q1', 'Q2', 'Q3', 'Q4', 'Q"5', 'Q6', 'Q7', 'Q9']) {
      cases.push({
        source: 'invented',
        url: srv.a + '/qsubmit',
        steps: [],
        settle: true,
        targets: [
          { name: 'question submit probe', args: [gid] },
          { name: 'question submit click', args: [gid] },
          { name: 'question submit probe', args: [gid] }
        ]
      })
    }
    // Navigator: snapshot then a click on elements across the list, a missing one; snapshots twice (stamps cleared)
    for (const n of [1, 2, 3, 5, 8, 13, 40, 100, 140, 141, 0]) {
      cases.push({ source: 'invented', url: srv.a + '/navigator', steps: [], settle: true, targets: [{ name: 'navigator snapshot', args: [] }, { name: 'navigator click', args: [n] }] })
    }
    cases.push({
      source: 'invented',
      url: srv.a + '/navigator',
      steps: [],
      settle: true,
      targets: [{ name: 'navigator click', args: [77] }, { name: 'navigator snapshot', args: [] }, { name: 'navigator snapshot', args: [] }, { name: 'navigator click', args: [77] }]
    })
    // Table of contents: every entry by its text (any case), tree items, shadow entries, a missing one
    for (const text of ['Week 1: Foundations', 'WEEK 2: METHODS', 'Week 3: Ethics readings', 'Syllabus and schedule', 'Current item', 'Shadow module', 'Shadow tree item', 'Course Home', 'Hidden entry', 'ab', 'nothing']) {
      cases.push({ source: 'invented', url: srv.a + '/nav', steps: [], settle: true, targets: [{ name: 'in-page nav entries', args: [] }, { name: 'in-page nav click', args: [text] }] })
    }
    // Attachment fetch: every file kind, failures, another site, non-web addresses
    cases.push({
      source: 'invented',
      url: srv.a + '/material',
      steps: [],
      settle: true,
      targets: [...FETCH_PATHS, srv.b + '/remote.pdf', srv.a + '/f/notes.txt'].map((u): Call => ({ name: 'attachment fetch', args: [u] }))
    })
    // Tab fetch: start → status → chunks → forget → status, for each file kind and limit
    FETCH_PATHS.forEach((path, i) => {
      for (const max of [96 * 1024 * 1024, 4000]) {
        const key = `k${i}-${max}`
        cases.push({
          source: 'invented',
          url: srv.a + '/material',
          steps: [],
          settle: true,
          targets: [
            { name: 'portal fetch status', args: [key] },
            { name: 'portal fetch start', args: [path, key, max] },
            { name: 'portal fetch status', args: [key] },
            { name: 'portal fetch chunk', args: [key, 0, 3000] },
            { name: 'portal fetch chunk', args: [key, 3000, 3000000] },
            { name: 'portal fetch chunk', args: [key, 99999999, 3] },
            { name: 'portal fetch forget', args: [key] },
            { name: 'portal fetch status', args: [key] },
            { name: 'portal fetch chunk', args: [key, 0, 3] }
          ]
        })
      }
    })
    // A request still running when it is forgotten (its result must not come back), and one to another site
    cases.push({
      source: 'invented',
      url: srv.a + '/material',
      steps: [],
      settle: true,
      targets: [
        { name: 'portal fetch start', args: ['/f/slow', 'slow', 1000000], waitMs: 200 },
        { name: 'portal fetch status', args: ['slow'] },
        { name: 'portal fetch forget', args: ['slow'], waitMs: 3000 },
        { name: 'portal fetch status', args: ['slow'] },
        { name: 'portal fetch start', args: [srv.b + '/remote.pdf', 'other', 1000000] },
        { name: 'portal fetch forget', args: ['never-started'] }
      ]
    })
    // pdf.js: each viewer kind, the poll before, during and after
    for (const k of Object.keys(PDF_PAGES)) {
      cases.push({
        source: 'invented',
        url: srv.a + '/pdf/' + k,
        steps: [],
        settle: true,
        targets: [
          { name: 'pdf.js poll', args: [] },
          { name: 'pdf.js start', args: [`${srv.a}/files/${k}.pdf`], waitMs: k === 'late-doc' ? 300 : undefined },
          { name: 'pdf.js poll', args: [], waitMs: k === 'late-doc' ? 2000 : 0 },
          { name: 'pdf.js poll', args: [] }
        ]
      })
    }
    // A viewer whose document never loads: the start waits out its 16 tries
    cases.push({
      source: 'invented',
      url: srv.a + '/pdf/none',
      steps: [{ kind: 'js', code: `(function(){ window.PDFViewerApplication = { pdfDocument: null }; return 'ok'; })()` }],
      settle: true,
      targets: [
        { name: 'pdf.js start', args: ['/never.pdf'], waitMs: 8700 },
        { name: 'pdf.js poll', args: [] }
      ]
    })
    // Scrolling: down to the bottom and back, on a long page and a short one
    for (const p of ['/scroll', '/state/empty']) {
      cases.push({
        source: 'invented',
        url: srv.a + p,
        steps: [{ kind: 'js', code: `(function(){ window.scrollTo(0, 1200); return 'ok'; })()`, waitMs: 100 }],
        settle: true,
        targets: [
          { name: 'scroll hydrate', args: [] },
          ...Array.from({ length: 8 }, (): Call => ({ name: 'scroll page down', args: [] })),
          { name: 'scroll hydrate', args: [] }
        ]
      })
    }
    // Frames put back into a replayed page: in range, out of range, shadow frames, odd text
    const frameSets = [
      [{ i: 0, html: '<p>Frame zero</p>' }],
      [
        { i: 1, html: '<h1>One</h1><script>document.body.setAttribute("data-ran","1")<\/script>' },
        { i: 2, html: '<p>In shadow   line</p>' },
        { i: 7, html: '<p>none</p>' }
      ],
      []
    ]
    for (const frames of frameSets) {
      cases.push({ source: 'invented', url: srv.a + '/inject', steps: [], settle: true, targets: [{ name: 'inject frames', args: [frames] }, { name: 'control dump', args: [] }] })
    }
    // Unsaved work after a page script changed what the app wrote
    cases.push({
      source: 'invented',
      url: srv.a + '/unsaved',
      steps: [{ kind: 'js', code: `(function(){ document.querySelector('textarea').value = '  '; document.querySelector('input').removeAttribute('data-af-written'); return 'ok'; })()` }],
      settle: true,
      targets: [{ name: 'unsaved app work', args: [] }]
    })
    // Clickables found by the probe on the invented pages, as on the mock portal
    const probe = newWindow(ctx)
    try {
      for (const p of ['/qsubmit', '/navigator', '/nav', '/material', '/voice']) cases.push(...clickCases('invented', srv.a + p, await clickables(probe, srv.a + p), { settle: true }))
    } finally {
      probe.destroy()
    }
    return cases
  },
  async () => {
    if (invented) await (await invented).close()
  }
)

// ── Summary ─────────────────────────────────────────────────────────────────────────────────────

const summarySuite: TestSuite = {
  name: 'page-script parity (B8) — every script compared',
  async run() {
    const groups = [...tallies.keys()]
    const lines: string[] = []
    let all = 0
    let same = 0
    for (const name of SCRIPT_NAMES) {
      const cells = groups.map((g) => {
        const t = tallies.get(g)?.get(name)
        return t
          ? `${g}: identical on ${t.pages.size} pages${t.differentPages.size ? `, different on ${t.differentPages.size}` : ''} / ${t.comparisons} runs (${t.found} found something)`
          : `${g}: -`
      })
      const total = groups.reduce((n, g) => n + (tallies.get(g)?.get(name)?.comparisons || 0), 0)
      const identical = groups.reduce((n, g) => n + (tallies.get(g)?.get(name)?.identical || 0), 0)
      const found = groups.reduce((n, g) => n + (tallies.get(g)?.get(name)?.found || 0), 0)
      all += total
      same += identical
      lines.push(`    ${name.padEnd(24)} ${String(identical).padStart(5)} of ${String(total).padStart(5)} runs identical, ${String(found).padStart(4)} with a result  (${cells.join('; ')})`)
      assert.ok(total > 0, `${name}: no comparison ran`)
      assert.ok(found > 0, `${name}: never compared on a page where it found something`)
    }
    console.log(`  page scripts, baseline build (978072a) vs now: ${same} of ${all} runs identical:\n${lines.join('\n')}`)
    if (acceptedDifferences.length) {
      const byWhy = new Map<string, Array<{ script: string; page: string; detail: string }>>()
      for (const d of acceptedDifferences) {
        const k = `${d.script} — ${d.why}`
        if (!byWhy.has(k)) byWhy.set(k, [])
        ;(byWhy.get(k) as Array<{ script: string; page: string; detail: string }>).push(d)
      }
      console.log('  different, and why (each named in EXPECTED_DIFFERENCES):')
      for (const [k, ds] of byWhy) {
        const pages = [...new Set(ds.map((d) => d.page.replace(/^http:\/\/127\.0\.0\.1:\d+/, '')))]
        console.log(`    ${k}\n      on ${pages.length} page(s): ${pages.slice(0, 12).join(', ')}${pages.length > 12 ? ', …' : ''}\n      e.g. ${ds[0].detail.slice(0, 400)}`)
      }
    } else {
      console.log('  no differences')
    }
  }
}

/** Run last (after every suite whose pages they replay). */
export const pageParitySuites: TestSuite[] = [
  ...recordedSuites,
  ...mockReadSuites,
  ...mockActSuites,
  ...publicSuites,
  ...inventedReadSuites,
  ...inventedActSuites,
  summarySuite
]
