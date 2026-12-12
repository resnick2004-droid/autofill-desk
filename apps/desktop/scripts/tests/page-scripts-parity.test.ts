/**
 * Page-script parity (roadmap A6, step 2): the portal scripts (scroll sweep, scout, step navigation,
 * action map, click), the writer scripts (fill all, one field async / animated / verify) and the
 * autosave probe, compiled from the page-script package (apps/desktop/page-scripts/src →
 * browser/page-bundle.generated.ts), behave exactly as the hand-written string scripts they replaced
 * (scripts/tests/fixtures/legacy-page-scripts.ts, copied verbatim from 6e7d29a, only renamed).
 *
 * Every comparison runs the SAME builder arguments on two fresh loads of the same page (same
 * preparatory steps; a preparatory call of one of these scripts runs in that side's version), with
 * event listeners installed on every window, open shadow root and same-origin frame just before the
 * script, then compares:
 *  - the returned value (the exact string, and whether the call returned a promise);
 *  - the page state right after it returned (or resolved): every document's outerHTML, every open
 *    shadow root's and same-origin frame's HTML, every form control's value / checked /
 *    selectedIndex / disabled, every editable region's text, the focused element, each document's
 *    `__afDocId` (and scroll positions, for the scroll sweep);
 *  - the events dispatched so far: type, constructor, target (tag, id, name, data-af-id, position),
 *    key / inputType, the target's value / text / checked at that moment, where it was seen;
 *  - after the script's own timers ran out (highlight fade, outline, animated typing) and any
 *    navigation a click caused settled: the address, the page state and the event log again.
 * A script that only reads (scout, scroll sweep, action map, autosave probe, verify, step navigation
 * that finds nothing) therefore also proves it changed nothing the other did not.
 *
 * Pages, collected — not hand-picked:
 *  1. every call of these scripts any earlier test made (recorded as they run by
 *     `installPageScriptRecorder()`, with the page and the scripts run on it before; `data:` and
 *     `file:` pages are replayable);
 *  2. every mock-portal page (scripts/mock-portal-server.ts, crawled): the read-only scripts and the
 *     three step-navigation phases on each; clicks on the route pages; the writer on every page with
 *     answer fields (answers made for each field the extractor found, plus failure cases);
 *  3. invented pages for the rest: every field kind the writer handles (text, textarea, number,
 *     select, radio, checkbox, contenteditable, a rich-text editor mock, a textbox role, a math box),
 *     open shadow roots, same-origin frames, a React-style controlled input and a value setter hooked
 *     on the prototype, failure paths (missing, disabled, read-only, refused, unsupported, wrong
 *     option, a click that is cancelled), every visual setting; links / forms / window.open for the
 *     click; each step-navigation rule and safety stop; autosave signals in scripts, text, elements
 *     and nested frames; scrolling panes; and the field extractor's invented pages.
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
import { buildAutosaveProbeScript } from '../../electron/services/autofill/browser/autosave-guard'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import {
  buildFillerScript,
  buildSingleFieldAnimateStartScript,
  buildSingleFieldAsyncScript,
  buildSingleFieldVerifyScript
} from '../../electron/services/autofill/browser/dom-writer'
import {
  PAGE_ACTION_MAP,
  PAGE_AUTOSAVE_PROBE,
  PAGE_CLICK_NAV_ELEMENT,
  PAGE_DOM_FILLER,
  PAGE_PORTAL_SCOUT,
  PAGE_PORTAL_SCROLL_SWEEP,
  PAGE_SINGLE_FIELD_ANIMATE,
  PAGE_SINGLE_FIELD_ASYNC,
  PAGE_SINGLE_FIELD_VERIFY,
  PAGE_STEP_NAVIGATION
} from '../../electron/services/autofill/browser/page-bundle.generated'
import { ACCENT_RGB, type DomAnswerAction, type DomFieldDescriptor, type DomVisualConfig } from '../../electron/services/autofill/browser/types'
import {
  buildClickNavElementScript,
  buildPortalScoutScript,
  buildPortalScrollSweepScript,
  buildStepNavigationScript,
  buildUniversalActionMapScript
} from '../../electron/services/autofill/portal/page-scripts'
import { startMockPortalServer, type RunningMockPortalServer } from '../mock-portal-server'
import { CAPS_PAGE, crawlMockPortal, DESCRIPTIONS_PAGE, FRAME_INNER, FRAME_PAGE, KITCHEN_PAGE, MOCK_SEEDS, SHADOW_PAGE } from './extractor-parity.test'
import {
  buildLegacyAutosaveProbeScript,
  buildLegacyClickNavElementScript,
  buildLegacyFillerScript,
  buildLegacyPortalScoutScript,
  buildLegacyPortalScrollSweepScript,
  buildLegacySingleFieldAnimateStartScript,
  buildLegacySingleFieldAsyncScript,
  buildLegacySingleFieldVerifyScript,
  buildLegacyStepNavigationScript,
  buildLegacyUniversalActionMapScript
} from './fixtures/legacy-page-scripts'
import type { SuiteContext, TestSuite } from './suites'

// ── The scripts compared ──────────────────────────────────────────────────────────────────────────

type ScriptName =
  | 'scroll sweep'
  | 'scout'
  | 'step navigation'
  | 'action map'
  | 'click nav element'
  | 'filler'
  | 'single field async'
  | 'single field animate'
  | 'single field verify'
  | 'autosave probe'

/** One call of a script: the builder's own arguments (the same on both sides). */
interface Call {
  name: ScriptName
  args: unknown[]
}

interface Spec {
  /** The compiled module the package builder calls (to recognise a recorded call) */
  page: string
  legacy: (...a: any[]) => string
  pkg: (...a: any[]) => string
  /** The builder arguments back from the JSON arguments of a recorded package call */
  decode: (pageArgs: any) => unknown[]
}

const ACCENT_BY_RGB = new Map(Object.entries(ACCENT_RGB).map(([accent, rgb]) => [rgb, accent]))

/** A writer item back to the answer it came from (the builder adds `rich` / `plain` itself). */
function answerOf(item: any): DomAnswerAction {
  const { rich: _rich, plain: _plain, ...answer } = item || {}
  return answer as DomAnswerAction
}

function visualOf(vis: any): DomVisualConfig {
  return { speed: vis.speed, showGlow: vis.showGlow, scrollToField: vis.scrollToField, accent: (ACCENT_BY_RGB.get(vis.rgb) || 'blue') as DomVisualConfig['accent'] }
}

const SPECS: Record<ScriptName, Spec> = {
  'scroll sweep': { page: PAGE_PORTAL_SCROLL_SWEEP, legacy: buildLegacyPortalScrollSweepScript, pkg: buildPortalScrollSweepScript, decode: () => [] },
  scout: { page: PAGE_PORTAL_SCOUT, legacy: buildLegacyPortalScoutScript, pkg: buildPortalScoutScript, decode: () => [] },
  'step navigation': { page: PAGE_STEP_NAVIGATION, legacy: buildLegacyStepNavigationScript, pkg: buildStepNavigationScript, decode: (a) => [a.phase] },
  'action map': { page: PAGE_ACTION_MAP, legacy: buildLegacyUniversalActionMapScript, pkg: buildUniversalActionMapScript, decode: () => [] },
  'click nav element': {
    page: PAGE_CLICK_NAV_ELEMENT,
    legacy: buildLegacyClickNavElementScript,
    pkg: buildClickNavElementScript,
    decode: (a) => [a.targetId, { preferSameTab: a.preferSameTab }]
  },
  filler: { page: PAGE_DOM_FILLER, legacy: buildLegacyFillerScript, pkg: buildFillerScript, decode: (a) => [(a.actions as unknown[]).map(answerOf)] },
  'single field async': {
    page: PAGE_SINGLE_FIELD_ASYNC,
    legacy: buildLegacySingleFieldAsyncScript,
    pkg: buildSingleFieldAsyncScript,
    decode: (a) => [answerOf(a.item), visualOf(a.vis)]
  },
  'single field animate': {
    page: PAGE_SINGLE_FIELD_ANIMATE,
    legacy: buildLegacySingleFieldAnimateStartScript,
    pkg: buildSingleFieldAnimateStartScript,
    decode: (a) => [answerOf(a.item), visualOf(a.vis)]
  },
  'single field verify': { page: PAGE_SINGLE_FIELD_VERIFY, legacy: buildLegacySingleFieldVerifyScript, pkg: buildSingleFieldVerifyScript, decode: (a) => [a.item] },
  'autosave probe': { page: PAGE_AUTOSAVE_PROBE, legacy: buildLegacyAutosaveProbeScript, pkg: buildAutosaveProbeScript, decode: () => [] }
}

const SCRIPT_NAMES = Object.keys(SPECS) as ScriptName[]

/** Scripts that only read the page. */
const READ_ONLY: ScriptName[] = ['scout', 'scroll sweep', 'action map', 'autosave probe', 'single field verify']

type Side = 'legacy' | 'package'

function codeFor(side: Side, call: Call): string {
  const spec = SPECS[call.name]
  return side === 'legacy' ? spec.legacy(...call.args) : spec.pkg(...call.args)
}

/** The script call a code string is (a package builder's output), or null. */
function callOf(code: unknown): Call | null {
  if (typeof code !== 'string' || !code.endsWith(')')) return null
  for (const name of SCRIPT_NAMES) {
    const head = SPECS[name].page + '.run('
    if (!code.startsWith(head)) continue
    const inner = code.slice(head.length, -1)
    try {
      const args = SPECS[name].decode(inner ? JSON.parse(inner) : undefined)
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

type Step = { kind: 'js'; code: string; userGesture?: boolean } | { kind: 'script'; call: Call }

interface PageCase {
  source: string
  url: string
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
      if (!call && typeof code === 'string' && SCRIPT_NAMES.some((n) => code.startsWith(SPECS[n].page + '.run('))) recorderStats.undecodable++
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

/** The page's state: HTML of every document / shadow root / frame, controls, editable text, focus, doc ids. */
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
      parts.push('#doc afDocId=' + String(root.__afDocId) + ' url=' + root.URL + '\\n' + (root.documentElement ? root.documentElement.outerHTML : ''));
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

const EVENT_TYPES = [
  'focus', 'blur', 'focusin', 'focusout', 'beforeinput', 'input', 'change', 'keydown', 'keypress', 'keyup',
  'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'reset', 'select', 'invalid'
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
        // The browser's own focus bookkeeping for a whole window (a trusted blur / focus of the top
        // window when focus first moves into a frame) follows the window's focus state, not the
        // script; element-level focus events, trusted or not, are all kept.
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
  function done(kind, value, isAsync) {
    return JSON.stringify({ kind: kind, value: value, async: isAsync, state: __afParityState(${withScroll}), events: (window.__afEvLog || []).slice() });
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
  return JSON.stringify({ url: location.href, state: __afParityState(${withScroll}), events: window.__afEvLog || null });
})()`
}

// ── Running one page on one side ─────────────────────────────────────────────────────────────────

class NotReplayable extends Error {}
class StepTimeout extends NotReplayable {}

const STEP_TIMEOUT_MS = 10_000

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

/** How long a script's own timers run after it returned (highlight fade, outline, typing), in ms. */
function timersAfter(call: Call, immediate: string): number {
  let value: any = null
  try {
    const r = JSON.parse(immediate) as { kind: string; value: string }
    value = r.kind === 'string' ? JSON.parse(r.value) : null
  } catch {
    value = null
  }
  const vis = call.args[1] as DomVisualConfig | undefined
  switch (call.name) {
    case 'step navigation':
      return value && value.kind === 'clicked' ? 700 : 0
    case 'click nav element':
      return value && value.ok ? 700 : 0
    case 'single field async':
      return vis?.showGlow === false ? 30 : 650
    case 'single field animate':
      return (value && value.ok ? Number(value.durationMs) || 0 : 0) + (vis?.showGlow === false ? 150 : 650)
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
  await win.loadURL(c.url, c.options).catch(() => undefined)
  await untilLoaded(win)
  if (/^chrome-error:/i.test(win.webContents.getURL())) throw new NotReplayable('the page did not load')
  if (c.settle) await settlePage(win)
  for (const s of c.steps) {
    const code = s.kind === 'script' ? codeFor(side, s.call) : s.code
    await exec(win, code, s.kind === 'js' ? s.userGesture : undefined).catch((e) => {
      if (e instanceof StepTimeout) throw e
    })
    await untilLoaded(win)
  }
  const results: TargetResult[] = []
  for (const t of c.targets) {
    const withScroll = t.name === 'scroll sweep'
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
function targetDifference(L: TargetResult, P: TargetResult): string | null {
  if (L.immediate === P.immediate && L.late === P.late) return null
  const parts = (s: string): Record<string, unknown> => {
    try {
      return JSON.parse(s) as Record<string, unknown>
    } catch {
      return { raw: s }
    }
  }
  for (const [label, a, b] of [
    ['right after the call', parts(L.immediate), parts(P.immediate)],
    ['after its timers', parts(L.late), parts(P.late)]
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
  pages: Set<string>
  comparisons: number
}

const tallies = new Map<string, Map<ScriptName, ScriptTally>>()

function tallyFor(group: string, name: ScriptName): ScriptTally {
  let g = tallies.get(group)
  if (!g) tallies.set(group, (g = new Map()))
  let t = g.get(name)
  if (!t) g.set(name, (t = { pages: new Set(), comparisons: 0 }))
  return t
}

interface RunTally {
  cases: number
  comparisons: number
  matchedAfterRetry: number
  notReplayable: number
  /** What differed on the first attempt of each case that matched only on a later one */
  retried: string[]
}

/**
 * Runs every case on both sides; a case that differs is run again on fresh loads (a live page can
 * change between two loads) and must match on one of three attempts.
 */
async function runCases(ctx: SuiteContext, group: string, label: string, cases: PageCase[]): Promise<RunTally> {
  const tally: RunTally = { cases: 0, comparisons: 0, matchedAfterRetry: 0, notReplayable: 0, retried: [] }
  const failures: string[] = []
  let win = newWindow(ctx)
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    ctx.step?.(`${label} ${i + 1}/${cases.length} ${c.targets.map((t) => t.name).join(', ')}`)
    let diff: string | null = 'not run'
    let attempts = 0
    let skipped = false
    let firstDiff = ''
    for (attempts = 1; attempts <= 3 && diff; attempts++) {
      try {
        const legacy = await runSide(win, c, 'legacy')
        const pkg = await runSide(win, c, 'package')
        diff = null
        for (let t = 0; t < c.targets.length && !diff; t++) {
          const d = targetDifference(legacy[t], pkg[t])
          if (d) diff = `${c.targets[t].name} (${JSON.stringify(c.targets[t].args).slice(0, 160)}): ${d}`
        }
        if (diff && !firstDiff) firstDiff = diff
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
    if (diff) {
      failures.push(`${c.source} ${c.url.slice(0, 160)} (${c.steps.length} steps): ${diff}`)
      continue
    }
    if (attempts > 2) {
      tally.matchedAfterRetry++
      tally.retried.push(`${c.url.slice(0, 100)}: ${firstDiff.slice(0, 700)}`)
    }
    for (const t of c.targets) {
      const s = tallyFor(group, t.name)
      s.pages.add(c.url)
      s.comparisons++
      tally.comparisons++
    }
  }
  if (!win.isDestroyed()) win.destroy()
  assert.equal(failures.length, 0, `${label}: the compiled page scripts differ from the legacy ones on ${failures.length} case(s):\n  ${failures.join('\n  ')}`)
  return tally
}

function describe(label: string, t: RunTally): string {
  return `${label}: ${t.cases} page loads × 2 sides, ${t.comparisons} script runs identical (return value, page state, controls, events, after timers)${
    t.matchedAfterRetry ? `, ${t.matchedAfterRetry} after a retry (live page changed between loads)` : ''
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
  'page-script parity — every call the tests made',
  3,
  'recorded test pages',
  async () => {
    assert.ok(recorderInstalled, 'installPageScriptRecorder() must run before the tests (test-autofill.ts)')
    const cases = [...recorded.values()]
    assert.ok(cases.length >= 40, `expected the tests to have run these scripts on at least 40 distinct replayable pages, recorded ${cases.length}`)
    return cases
  },
  (all, t) => {
    if (snapshotRoot) rmSync(snapshotRoot, { recursive: true, force: true })
    const skipped = t.reduce((n, x) => n + x.notReplayable, 0)
    assert.ok(skipped <= Math.ceil(all.length * 0.1), `too many recorded pages could not be replayed (${skipped} of ${all.length})`)
    const names = new Set(all.flatMap((c) => c.targets.map((x) => x.name)))
    console.log(
      `  recorded: ${all.length} cases over ${names.size} scripts; ${recorderStats.calls} calls seen, ${recorderStats.notReplayable} on pages not replayable here (served by a test's own server)${
        recorderStats.undecodable ? `, ${recorderStats.undecodable} calls not decodable` : ''
      }`
    )
    assert.equal(recorderStats.undecodable, 0, 'every recorded call is decodable back to its builder arguments')
  }
)

// ── 2. Every mock-portal page ────────────────────────────────────────────────────────────────────

const READ_SEQUENCE: Call[] = [
  { name: 'scout', args: [] },
  { name: 'action map', args: [] },
  { name: 'autosave probe', args: [] },
  { name: 'scroll sweep', args: [] }
]
const STEP_SEQUENCE: Call[] = [
  { name: 'step navigation', args: ['launch'] },
  { name: 'step navigation', args: ['advance'] },
  { name: 'step navigation', args: ['final-submit'] }
]

let mockServer: Promise<RunningMockPortalServer> | null = null
let mockPages: Promise<string[]> | null = null
const getMock = (): Promise<RunningMockPortalServer> => (mockServer ||= startMockPortalServer(0))
async function getMockPages(ctx: SuiteContext): Promise<string[]> {
  const srv = await getMock()
  return (mockPages ||= crawlMockPortal(ctx, srv))
}

const INSTANT: DomVisualConfig = { speed: 'instant', showGlow: false, scrollToField: false, accent: 'blue' }
const INSTANT_GLOW: DomVisualConfig = { speed: 'instant', showGlow: true, scrollToField: true, accent: 'violet' }
const FAST: DomVisualConfig = { speed: 'fast', showGlow: true, scrollToField: true, accent: 'emerald' }
const SMOOTH: DomVisualConfig = { speed: 'smooth', showGlow: true, scrollToField: false, accent: 'rose' }

const LS = String.fromCharCode(0x2028)

/** Answers for the fields the extractor found, each kind its own way, plus failure cases. */
function answersFor(fields: DomFieldDescriptor[]): DomAnswerAction[] {
  const out: DomAnswerAction[] = []
  fields.forEach((f, i) => {
    if (f.kind === 'radio-group') {
      const opts = f.options || []
      if (opts.length) out.push({ id: f.id, action: 'check', value: opts[opts.length - 1].id })
    } else if (f.kind === 'checkbox') {
      out.push({ id: f.id, action: 'check', value: '' })
    } else if (f.kind === 'select') {
      const opts = f.options || []
      out.push({ id: f.id, action: 'select', value: opts.length ? opts[opts.length - 1].label : 'x' })
      out.push({ id: f.id, action: 'select', value: 'zz no such option' })
    } else if (f.kind === 'textarea') {
      out.push({ id: f.id, action: 'fill', value: `First **point** ${i}.\n\nSecond point:\n- a\n- b` })
    } else if (f.kind === 'contenteditable') {
      out.push({ id: f.id, action: 'fill', value: `## Part ${i}\n\nSome *emphasis* and \`code\`.\n\n1. one\n2. two` })
    } else {
      out.push({ id: f.id, action: 'fill', value: f.signals?.inputType === 'number' ? '12.5' : `Answer ${i}` })
    }
  })
  out.push({ id: 'af_999_9', action: 'fill', value: 'no such field' })
  return out
}

async function extractedFields(win: BrowserWindow, url: string, reset?: () => void): Promise<DomFieldDescriptor[]> {
  reset?.()
  await win.loadURL(url).catch(() => undefined)
  await settlePage(win)
  try {
    return ((JSON.parse(await exec(win, buildExtractorScript())) as { fields?: DomFieldDescriptor[] }).fields || []).slice(0, 12)
  } catch {
    return []
  }
}

async function actionMapIds(win: BrowserWindow, url: string, reset?: () => void): Promise<string[]> {
  reset?.()
  await win.loadURL(url).catch(() => undefined)
  await settlePage(win)
  try {
    return ((JSON.parse(await exec(win, buildUniversalActionMapScript())) as { elements?: Array<{ id: string; role: string }> }).elements || [])
      .filter((e) => e.role !== 'iframe')
      .map((e) => e.id)
  } catch {
    return []
  }
}

/** The writer cases on one page with answer fields. */
function writerCases(source: string, url: string, answers: DomAnswerAction[], opts: { settle?: boolean; beforeLoad?: () => void; visuals: DomVisualConfig[] }): PageCase[] {
  const extract: Step = { kind: 'js', code: buildExtractorScript() }
  const base = { source, url, settle: opts.settle, beforeLoad: opts.beforeLoad, steps: [extract] }
  const verify = answers.map((a): Call => ({ name: 'single field verify', args: [a] }))
  const cases: PageCase[] = [{ ...base, targets: [{ name: 'filler', args: [answers] }, ...verify] }]
  for (const vis of opts.visuals) {
    cases.push({ ...base, targets: [...answers.map((a): Call => ({ name: 'single field async', args: [a, vis] })), ...verify] })
    cases.push({ ...base, targets: [...answers.map((a): Call => ({ name: 'single field animate', args: [a, vis] })), ...verify] })
  }
  return cases
}

const mockReadSuites = chunkedSuites('page-script parity — every mock-portal page (read, step navigation)', 3, 'mock-portal pages', async (ctx) => {
  const srv = await getMock()
  const pages = await getMockPages(ctx)
  assert.ok(pages.length >= MOCK_SEEDS.length, `expected at least the ${MOCK_SEEDS.length} routed mock pages, crawled ${pages.length}`)
  return pages.map((url) => ({ source: 'mock portal', url, steps: [], targets: [...READ_SEQUENCE, ...STEP_SEQUENCE], settle: true, beforeLoad: () => srv.reset() }))
})

const mockActSuites = chunkedSuites(
  'page-script parity — mock-portal clicks and writing',
  5,
  'mock-portal pages',
  async (ctx) => {
    const srv = await getMock()
    const pages = await getMockPages(ctx)
    const probe = newWindow(ctx)
    const cases: PageCase[] = []
    try {
      // Clicks: the route pages, three controls each (first, middle, last), both tab modes
      for (const path of MOCK_SEEDS) {
        const url = srv.url + path
        ctx.step?.(`map ${url}`)
        const ids = await actionMapIds(probe, url, () => srv.reset())
        const picks = [...new Set([ids[0], ids[Math.floor(ids.length / 2)], ids[ids.length - 1]].filter(Boolean))]
        picks.forEach((id, k) =>
          cases.push({
            source: 'mock portal',
            url,
            settle: true,
            beforeLoad: () => srv.reset(),
            steps: [{ kind: 'script', call: { name: 'action map', args: [] } }],
            targets: [{ name: 'click nav element', args: [id, { preferSameTab: k % 2 === 1 }] }]
          })
        )
      }
      // Writing: every page with answer fields
      for (const url of pages) {
        ctx.step?.(`fields ${url}`)
        const fields = await extractedFields(probe, url, () => srv.reset())
        if (!fields.length) continue
        cases.push(...writerCases('mock portal', url, answersFor(fields), { settle: true, beforeLoad: () => srv.reset(), visuals: [INSTANT, FAST] }))
      }
    } finally {
      probe.destroy()
    }
    return cases
  },
  async () => {
    if (mockServer) await (await mockServer).close()
  }
)

// ── 3. Invented pages ───────────────────────────────────────────────────────────────────────────

const WRITER_PAGE = `<!DOCTYPE html><html><head><title>Writer</title></head><body><main>
<h1>Every field kind</h1>
<form id="f1" method="post" action="/posted">
<label>Name <input id="t1" type="text" data-af-id="af_1_1"></label>
<textarea id="ta" data-af-id="af_1_2"></textarea>
<input id="num" type="number" data-af-id="af_1_3">
<select id="sel" name="unit" data-af-id="af_1_4"><option value="">-- choose --</option><option value="m">Metres</option><option value="cm">Centimetres</option><option value="km">kilometres total</option></select>
<fieldset><legend>Pick</legend><input type="radio" name="r" id="r1" value="a" data-af-id="af_1_5"><label for="r1">A</label>
<input type="radio" name="r" id="r2" value="b" data-af-id="af_1_6"><label for="r2">B</label></fieldset>
<label><input id="cb" type="checkbox" data-af-id="af_1_7"> Agree</label>
<input id="cbon" type="checkbox" checked data-af-id="af_1_8">
</form>
<div id="ce" contenteditable="true" data-af-id="af_2_1"></div>
<div id="ce1" contenteditable="true" data-af-id="af_2_5">old text</div>
<div id="rt" role="textbox" data-af-id="af_2_2"></div>
<div class="editor-mock"><div id="ce2" contenteditable="true" data-af-id="af_2_3"><p>old</p></div><textarea id="mirror" hidden></textarea></div>
<span class="mq-editable-field"><span class="mq-root-block"></span><textarea id="mq" data-af-id="af_2_4"></textarea></span>
<input id="dis" type="text" disabled data-af-id="af_3_1">
<input id="ro" type="text" readonly value="fixed" data-af-id="af_3_2">
<input id="discb" type="checkbox" disabled data-af-id="af_3_3">
<div id="plain" data-af-id="af_3_4">not editable</div>
<input id="react" type="text" data-af-id="af_4_1">
<input id="rejecting" type="text" data-af-id="af_4_2">
<input id="quote" type="text" data-af-id='af_"q"_1'>
<select id="sel2" data-af-id="af_4_3"><option value="x">X</option></select>
<input id="cancelcb" type="checkbox" data-af-id="af_4_4">
<select id="sel3" data-af-id="af_4_5" disabled><option value="p">P</option><option value="q">Q</option></select>
<div id="host"></div>
<iframe id="fr" src="/writer-frame" width="600" height="220" title="Frame part"></iframe>
</main>
<script>
var protoDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
// A value setter hooked on the prototype (as some frameworks and test harnesses do): logged on the page
Object.defineProperty(HTMLInputElement.prototype, 'value', { configurable: true, get: protoDesc.get, set: function (v) {
  document.body.setAttribute('data-setter-log', (document.body.getAttribute('data-setter-log') || '') + '|' + (this.id || '?') + '=' + v);
  protoDesc.set.call(this, v);
} });
// React-style controlled input: a value tracker on the node instance, state updated from input events
var react = document.getElementById('react');
var tracked = '';
Object.defineProperty(react, 'value', { configurable: true, get: function () { return protoDesc.get.call(this); }, set: function (v) { tracked = String(v); protoDesc.set.call(this, v); } });
var state = '';
react.addEventListener('input', function () {
  var now = react.value;
  if (now !== tracked) { state = now; tracked = now; }
  react.setAttribute('data-state', state + '/' + tracked);
});
react.addEventListener('change', function () { react.setAttribute('data-changed', react.value); });
// A controlled input that refuses what is typed
var rej = document.getElementById('rejecting');
rej.addEventListener('input', function () { protoDesc.set.call(rej, ''); });
// A checkbox whose click is cancelled
document.getElementById('cancelcb').addEventListener('click', function (e) { e.preventDefault(); });
// A rich-text editor mock: mirrors its HTML into a hidden textarea on input, normalises on blur
var ce2 = document.getElementById('ce2');
ce2.addEventListener('input', function () { document.getElementById('mirror').value = ce2.innerHTML; });
ce2.addEventListener('blur', function () { ce2.setAttribute('data-blurred', String(ce2.childNodes.length)); });
document.getElementById('f1').addEventListener('change', function (e) { document.getElementById('f1').setAttribute('data-last-change', e.target.id); });
document.getElementById('f1').addEventListener('submit', function (e) { e.preventDefault(); });
var host = document.getElementById('host').attachShadow({ mode: 'open' });
host.innerHTML = '<label>Shadow text <input id="st" type="text" data-af-id="af_5_1"></label><textarea id="sta" data-af-id="af_5_2"></textarea>' +
  '<input type="radio" name="sr" id="sr1" data-af-id="af_5_3"><input type="radio" name="sr" id="sr2" data-af-id="af_5_4">' +
  '<div id="sce" contenteditable="true" data-af-id="af_5_5"></div><select id="ssel" data-af-id="af_5_6"><option>one</option><option>two</option></select>';
host.getElementById('st').addEventListener('input', function (e) { e.target.setAttribute('data-seen', e.target.value); });
</script></body></html>`

const WRITER_FRAME = `<!DOCTYPE html><html><body>
<form method="post" action="/frame-post"><input id="fi" type="text" data-af-id="af_6_1">
<select id="fs" data-af-id="af_6_2"><option value="1">One</option><option value="2">Two</option></select>
<label><input id="fc" type="checkbox" data-af-id="af_6_3"> Frame box</label></form>
<div id="fce" contenteditable="true" data-af-id="af_6_4"></div>
<script>document.getElementById('fi').addEventListener('keydown', function (e) { e.target.setAttribute('data-keys', (e.target.getAttribute('data-keys') || '') + e.key); });</script>
</body></html>`

const RICH = '# Title\n\nA paragraph with **bold**, *italic*, ~~gone~~, `code` and a [link](https://example.org/x).\n\n> Quoted line\n\n- one\n  - nested\n- two\n\n3. three\n4. four\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\nlet x = 1\n```'

const WRITER_ANSWERS: DomAnswerAction[] = [
  { id: 'af_1_1', action: 'fill', value: 'Ada Lovelace' },
  { id: 'af_1_1', action: 'skip', value: 'never written' },
  { id: 'af_1_2', action: 'fill', value: 'First para.\n\nSecond **bold** para with a [link](https://example.org).\n\n- one\n- two' },
  { id: 'af_1_3', action: 'fill', value: '42.5' },
  { id: 'af_1_4', action: 'select', value: 'centimetres' },
  { id: 'af_1_4', action: 'select', value: 'kilometres' },
  { id: 'af_1_4', action: 'select', value: 'm' },
  { id: 'af_1_5', action: 'check', value: 'af_1_6' },
  { id: 'af_1_7', action: 'check', value: '' },
  { id: 'af_1_8', action: 'check', value: 'yes' },
  { id: 'af_2_1', action: 'fill', value: RICH },
  { id: 'af_2_5', action: 'fill', value: 'Line one\nLine two\n\nPara two' + LS + 'after a line separator' },
  { id: 'af_2_2', action: 'fill', value: 'Just one line' },
  { id: 'af_2_3', action: 'fill', value: 'Editor *mock* text' },
  { id: 'af_2_4', action: 'fill', value: 'x^2+1' },
  { id: 'af_3_1', action: 'fill', value: 'into a disabled box' },
  { id: 'af_3_2', action: 'fill', value: 'into a read-only box' },
  { id: 'af_3_3', action: 'check', value: '' },
  { id: 'af_3_4', action: 'fill', value: 'unsupported' },
  { id: 'af_4_1', action: 'fill', value: 'controlled value' },
  { id: 'af_4_2', action: 'fill', value: 'refused' },
  { id: 'af_"q"_1', action: 'fill', value: 'quoted id "here"' },
  { id: 'af_4_3', action: 'select', value: 'nope' },
  { id: 'af_4_4', action: 'check', value: '' },
  { id: 'af_4_5', action: 'select', value: 'Q' },
  { id: 'af_5_1', action: 'fill', value: 'in a shadow root' },
  { id: 'af_5_2', action: 'fill', value: 'shadow area' },
  { id: 'af_5_3', action: 'check', value: 'af_5_4' },
  { id: 'af_5_5', action: 'fill', value: 'Shadow **rich**' },
  { id: 'af_5_6', action: 'select', value: 'two' },
  { id: 'af_6_1', action: 'fill', value: 'in a frame' },
  { id: 'af_6_2', action: 'select', value: 'Two' },
  { id: 'af_6_3', action: 'check', value: '' },
  { id: 'af_6_4', action: 'fill', value: 'Frame line one\n\nFrame line two' },
  { id: 'af_9_9', action: 'fill', value: 'missing element' },
  { id: 'af_1_1', action: 'fill', value: '' }
]

/** Short answers for the slow visual settings (one per kind). */
const SHORT_ANSWERS: DomAnswerAction[] = [
  { id: 'af_1_1', action: 'fill', value: 'Short text' },
  { id: 'af_1_4', action: 'select', value: 'Metres' },
  { id: 'af_1_5', action: 'check', value: 'af_1_5' },
  { id: 'af_1_7', action: 'check', value: '' },
  { id: 'af_2_1', action: 'fill', value: 'Hi **there**' },
  { id: 'af_2_2', action: 'fill', value: 'role box' },
  { id: 'af_2_4', action: 'fill', value: 'y=2x' },
  { id: 'af_4_1', action: 'fill', value: 'react it' },
  { id: 'af_4_2', action: 'fill', value: 'no' },
  { id: 'af_3_4', action: 'fill', value: 'x' },
  { id: 'af_5_1', action: 'fill', value: 'shadow' },
  { id: 'af_6_1', action: 'fill', value: 'frame' },
  { id: 'af_9_9', action: 'fill', value: 'gone' }
]

const STEP_PAGE = (body: string): string => `<!DOCTYPE html><html><head><title>Steps</title></head><body>
<header><button>Start Assignment</button></header><nav><button>Continue</button></nav>
<main>${body}</main>
<script>document.addEventListener('click', function (e) { var t = e.target; document.body.setAttribute('data-clicked', (document.body.getAttribute('data-clicked') || '') + '|' + (t.textContent || t.value || '').trim()); }, true);
document.querySelectorAll('form').forEach(function (f) { f.addEventListener('submit', function (e) { e.preventDefault(); document.body.setAttribute('data-submitted', f.id || 'form'); }); });</script>
</body></html>`

const STEP_VARIANTS: Record<string, string> = {
  launch: `<button style="display:none">Begin</button><button disabled>Resume Attempt</button>
<button>Start this very long button label that goes on and on well beyond sixty characters total</button>
<a class="btn" href="#x">Load Homework 3 in a new window</a><button>Start Quiz</button>`,
  advance: `<p>Please check my work now</p><button>Cancel and continue</button><input type="submit" value="Save &amp; Continue" form="nope">
<button type="button">Next →</button><a role="button" href="#n">Next Question</a>`,
  advance2: `<button type="button">Check my work please</button><button>Reset</button>`,
  final: `<form id="pay" method="post"><input autocomplete="cc-number" aria-label="Card"><button>Submit Assignment</button></form>
<button>Grade Assignment</button><button>Grades assignment</button><form id="q" method="post"><input name="a"><button>Turn In</button></form>`,
  finalQuiz: `<button>submit quiz</button><button>Submit All and Finish</button>`,
  proctor: `<p>This exam uses Respondus LockDown Browser.</p><button>Start Quiz</button>`,
  login: `<form><input type="password" aria-label="Password"><button>Sign in</button></form><button>Start Quiz</button>`,
  captcha: `<iframe src="/recaptcha-frame" width="300" height="80"></iframe><button>Start Quiz</button>`,
  tiny: `<button style="width:10px;height:10px;padding:0;font-size:2px">Start Quiz</button><button style="opacity:0">Begin</button><span><button>Open Assignment</button></span>`,
  none: `<p>Nothing to press.</p><button>Help</button>`
}

const CLICK_PAGE = (other: string): string => `<!DOCTYPE html><html><head><title>Clicks</title></head><body><main>
<p><a id="l1" href="/landed?from=l1">Plain link to a page</a></p>
<p><a id="l2" href="/landed?from=l2" target="_blank">Opens in a new tab</a></p>
<p><a id="l3" href="/landed?from=l3" target="_BLANK" style="outline: 1px dashed red">Upper-case blank, own outline</a></p>
<form id="fb" action="/landed" method="get" target="_blank"><input type="hidden" name="from" value="form"><button id="b1" type="submit">Launch external tool</button></form>
<form id="fother" action="/landed" target="_blank"><input type="hidden" name="from" value="other"></form>
<button id="b2" type="button" onclick="window.open('/opened?x=1', '_blank')">Open with window.open</button>
<button id="b3" type="button" onclick="window.open('relative/path')">Open a relative address</button>
<button id="b4" type="button" onclick="window.open()">Open nothing</button>
<div role="button" id="d1" tabindex="0" style="display:inline-block;width:150px;height:30px" onclick="this.setAttribute('data-hit','1')">Role button card</div>
<span role="tab" id="tab1" style="display:inline-block;width:80px;height:24px" onclick="this.setAttribute('aria-selected','true')">Week 2</span>
<a id="l4" href="javascript:void(document.body.setAttribute('data-js','1'))">Script link</a>
<div id="chost"></div>
<iframe id="cf" src="/click-frame" width="500" height="120" title="Inner"></iframe>
<iframe id="lti" src="${other}/tool" width="700" height="300" title="External tool"></iframe>
</main>
<script>document.addEventListener('click', function (e) { document.body.setAttribute('data-clicks', (document.body.getAttribute('data-clicks') || '') + '|' + (e.target.id || e.target.tagName)); }, true);
var r = document.getElementById('chost').attachShadow({ mode: 'open' });
r.innerHTML = '<button id="sb" type="button" onclick="this.setAttribute(\\'data-hit\\',\\'1\\')">Shadow button</button><a id="sl" href="/landed?from=shadow">Shadow link</a>';</script>
</body></html>`

const CLICK_FRAME = `<!DOCTYPE html><html><body><button id="fbtn" type="button" onclick="this.setAttribute('data-hit','1')">Frame button</button><a id="fl" href="/landed?from=frame" target="_blank">Frame link</a></body></html>`

const AUTOSAVE_PAGES: Record<string, string> = {
  'autosave-script': `<!DOCTYPE html><html><body><p>Quiz</p><input type="text" aria-label="Answer"><script>var cfg = { autosave: true }; function startAutoSave() {} new WA.Assignment.AutosaveManager;</script></body></html>`,
  'autosave-text': `<!DOCTYPE html><html><body><p>Question 1</p><input type="text"><p>All changes   saved at 12:03</p></body></html>`,
  'autosave-el': `<!DOCTYPE html><html><body><input type="search" autosave="x" class="autosave-box"><div class="draft auto-save-status"></div></body></html>`,
  'autosave-search-only': `<!DOCTYPE html><html><body><input type="search" id="autosave-q"><p>No saving here.</p></body></html>`,
  'autosave-frames': `<!DOCTYPE html><html><body><p>Outer</p><iframe src="/nest?d=1" width="400" height="300"></iframe></body></html>`,
  'autosave-none': `<!DOCTYPE html><html><body><p>A plain page with a <a href="/x">link</a>.</p><script src="/autosave.js"></script></body></html>`
}

const SCOUT_PAGE = `<!DOCTYPE html><html><head><title>Dashboard</title></head><body>
<nav><a href="/home">Home</a><input type="text" aria-label="nav search"></nav>
<aside><h3>To Do</h3><ul><li><a href="/a/1">Essay 1</a> due Friday 11:59 PM</li><li><a href="/a/2">Quiz 2</a> due Monday</li></ul></aside>
<div class="planner-items" aria-label="Coming up">Reading response &mdash; due tomorrow &nbsp; &nbsp; at noon</div>
<table><tr><th>Assignment</th><th>Due</th><th>Points</th></tr><tr><td><a href="/a/3">Lab 3</a></td><td>Oct 3</td><td>10</td></tr><tr><td><a href="/a/4">Lab 4</a></td><td></td><td>10</td></tr></table>
<table><tr><td><table><tr><td>inner</td><td>cell</td></tr><tr><td>row</td><td>two</td></tr></table></td></tr></table>
<div role="grid"><div role="row"><span role="columnheader">Name</span><span role="columnheader">When</span></div><div role="row"><span role="gridcell"><a href="/a/5">Project</a></span><span role="gridcell">Dec 9</span></div></div>
<section class="card"><h4>Discussion</h4><p>Reply to two classmates.</p><a href="/d/1">Week 5 discussion</a></section>
<a href="/a/1">Essay 1</a><a href="#">Hash</a><a href="mailto:x@y.z">Mail</a><a href="/hidden" style="display:none">Hidden link</a><a href="/x">X</a>
<input type="password"><input type="hidden" name="h"><textarea></textarea><select><option>1</option></select><div contenteditable="true"></div>
<div id="sh"></div><iframe src="/scout-frame" width="400" height="150"></iframe>
<script>document.getElementById('sh').attachShadow({ mode: 'open' }).innerHTML = '<p>Shadow widget: <a href="/s/1">Shadow task</a> due soon, line one</p><p>line two</p>';</script>
</body></html>`

const SCOUT_FRAME = `<!DOCTYPE html><html><body><h2>Embedded tool</h2><p>Frame text that is long enough to keep.</p><a href="/f/1">Frame task</a><input type="text"></body></html>`

const SCROLL_PAGE = `<!DOCTYPE html><html><head><title>Long</title><style>.pane{height:320px;overflow-y:auto;border:1px solid #ccc}.tall{height:2400px}</style></head><body>
<div class="tall">Top of a long page</div>
<main class="pane" id="pane"><div style="height:2000px">Pane content <span id="lazy"></span></div></main>
<section style="height:300px;overflow-y:scroll"><div style="height:500px">small pane</div></section>
<script>var n = 0; window.addEventListener('scroll', function () { n++; document.getElementById('lazy').textContent = 'scrolled'; });</script>
</body></html>`

function serveInvented(): Promise<{ a: string; close: () => Promise<void> }> {
  const listen = (handler: http.RequestListener): Promise<http.Server> =>
    new Promise((resolve) => {
      const s = http.createServer(handler)
      s.listen(0, '127.0.0.1', () => resolve(s))
    })
  const html = (res: http.ServerResponse, body: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(body)
  }
  return (async () => {
    // A second origin for the cross-origin frame of the extractor's frame page
    const sb = await listen((_req, res) => html(res, `<!DOCTYPE html><html><body><h1>External tool</h1><input type="text" aria-label="Tool answer"></body></html>`))
    const bOrigin = `http://127.0.0.1:${(sb.address() as AddressInfo).port}`
    const sa = await listen((req, res) => {
      const u = new URL(req.url || '/', 'http://x')
      const p = u.pathname
      if (p === '/writer') return html(res, WRITER_PAGE)
      if (p === '/writer-frame') return html(res, WRITER_FRAME)
      if (p.startsWith('/step/')) return html(res, STEP_PAGE(STEP_VARIANTS[p.slice(6)] || ''))
      if (p === '/clicks') return html(res, CLICK_PAGE(bOrigin))
      if (p === '/click-frame') return html(res, CLICK_FRAME)
      if (p === '/scout') return html(res, SCOUT_PAGE)
      if (p === '/scout-frame') return html(res, SCOUT_FRAME)
      if (p === '/scroll') return html(res, SCROLL_PAGE)
      if (p === '/nest') {
        const d = Number(u.searchParams.get('d') || '1')
        return html(res, `<!DOCTYPE html><html><body><p>Level ${d}${d === 5 ? ' - saved automatically' : ''}</p>${d < 5 ? `<iframe src="/nest?d=${d + 1}" width="300" height="200"></iframe>` : ''}</body></html>`)
      }
      if (p.slice(1) in AUTOSAVE_PAGES) return html(res, AUTOSAVE_PAGES[p.slice(1)])
      if (p === '/shadow') return html(res, SHADOW_PAGE)
      if (p === '/frames') return html(res, FRAME_PAGE(bOrigin))
      if (p === '/frame-inner') return html(res, FRAME_INNER)
      if (p === '/kitchen') return html(res, KITCHEN_PAGE)
      if (p === '/caps') return html(res, CAPS_PAGE)
      if (p === '/descriptions') return html(res, DESCRIPTIONS_PAGE)
      if (p === '/landed' || p === '/opened' || p === '/posted' || p === '/frame-post' || p === '/recaptcha-frame') {
        return html(res, `<!DOCTYPE html><html><body><h1>${p}</h1><p>${u.search.replace(/[<>&]/g, '')}</p></body></html>`)
      }
      res.writeHead(404)
      res.end()
    })
    const a = `http://127.0.0.1:${(sa.address() as AddressInfo).port}`
    const closeOne = (s: http.Server): Promise<void> =>
      new Promise((r) => {
        s.close(() => r())
        s.closeAllConnections?.()
      })
    return { a, close: async () => (await closeOne(sa), await closeOne(sb)) }
  })()
}

let invented: Promise<{ a: string; close: () => Promise<void> }> | null = null
const getInvented = (): Promise<{ a: string; close: () => Promise<void> }> => (invented ||= serveInvented())

const INVENTED_READ_PATHS = [
  '/writer', '/clicks', '/scout', '/scroll', '/shadow', '/frames', '/kitchen', '/caps', '/descriptions',
  ...Object.keys(AUTOSAVE_PAGES).map((k) => '/' + k),
  ...Object.keys(STEP_VARIANTS).map((k) => '/step/' + k)
]

const inventedReadSuites = chunkedSuites('page-script parity — invented pages (read, step navigation)', 1, 'invented pages', async () => {
  const srv = await getInvented()
  const cases: PageCase[] = INVENTED_READ_PATHS.map((p) => ({ source: 'invented', url: srv.a + p, steps: [], targets: [...READ_SEQUENCE, ...STEP_SEQUENCE], settle: true }))
  // Each phase on its own fresh page too (the sequence above runs a phase after an earlier one clicked)
  for (const k of Object.keys(STEP_VARIANTS)) {
    for (const call of STEP_SEQUENCE) cases.push({ source: 'invented', url: srv.a + '/step/' + k, steps: [], targets: [call], settle: true })
  }
  // The read-only scripts after the extractor stamped the page (question scopes, ids)
  for (const p of ['/kitchen', '/frames', '/shadow', '/writer']) {
    cases.push({ source: 'invented', url: srv.a + p, steps: [{ kind: 'js', code: buildExtractorScript() }], targets: READ_SEQUENCE, settle: true })
  }
  return cases
})

const inventedActSuites = chunkedSuites(
  'page-script parity — invented pages (writing, clicks)',
  4,
  'invented pages',
  async (ctx) => {
    const srv = await getInvented()
    const url = srv.a + '/writer'
    const cases: PageCase[] = []
    const verifyAll = WRITER_ANSWERS.map((a): Call => ({ name: 'single field verify', args: [a] }))
    cases.push({ source: 'invented', url, steps: [], settle: true, targets: [{ name: 'filler', args: [WRITER_ANSWERS] }, ...verifyAll] })
    cases.push({ source: 'invented', url, steps: [], settle: true, targets: [{ name: 'filler', args: [[]] }, { name: 'filler', args: [SHORT_ANSWERS] }] })
    for (const vis of [INSTANT, INSTANT_GLOW]) {
      cases.push({ source: 'invented', url, steps: [], settle: true, targets: [...WRITER_ANSWERS.map((a): Call => ({ name: 'single field async', args: [a, vis] })), ...verifyAll] })
      cases.push({ source: 'invented', url, steps: [], settle: true, targets: [...WRITER_ANSWERS.map((a): Call => ({ name: 'single field animate', args: [a, vis] })), ...verifyAll] })
    }
    const verifyShort = SHORT_ANSWERS.map((a): Call => ({ name: 'single field verify', args: [a] }))
    for (const vis of [FAST, SMOOTH]) {
      cases.push({ source: 'invented', url, steps: [], settle: true, targets: [...SHORT_ANSWERS.map((a): Call => ({ name: 'single field async', args: [a, vis] })), ...verifyShort] })
      cases.push({ source: 'invented', url, steps: [], settle: true, targets: [...SHORT_ANSWERS.map((a): Call => ({ name: 'single field animate', args: [a, vis] })), ...verifyShort] })
    }
    // The long rich answers with a visible speed (chunked typing into a textarea and a rich-text box)
    const long = [WRITER_ANSWERS[2], WRITER_ANSWERS[10], WRITER_ANSWERS[11]]
    cases.push({ source: 'invented', url, steps: [], settle: true, targets: long.map((a): Call => ({ name: 'single field async', args: [a, FAST] })) })
    cases.push({ source: 'invented', url, steps: [], settle: true, targets: long.map((a): Call => ({ name: 'single field animate', args: [a, FAST] })) })
    // The extractor's own stamps on its invented pages: answers made from what it found
    const probe = newWindow(ctx)
    try {
      for (const p of ['/kitchen', '/shadow', '/frames', '/descriptions']) {
        const fields = await extractedFields(probe, srv.a + p)
        if (fields.length) cases.push(...writerCases('invented', srv.a + p, answersFor(fields), { settle: true, visuals: [INSTANT] }))
      }
      // Clicks: every control the map lists on the click page and the step pages, both tab modes, and a missing id
      for (const p of ['/clicks', '/step/final', '/kitchen']) {
        const ids = await actionMapIds(probe, srv.a + p)
        for (const id of [...ids, 'E999']) {
          for (const preferSameTab of [false, true]) {
            cases.push({
              source: 'invented',
              url: srv.a + p,
              settle: true,
              steps: [{ kind: 'script', call: { name: 'action map', args: [] } }],
              targets: [{ name: 'click nav element', args: preferSameTab ? [id, { preferSameTab: true }] : [id] }]
            })
          }
        }
      }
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
  name: 'page-script parity — every script compared',
  async run() {
    const groups = [...tallies.keys()]
    const lines: string[] = []
    for (const name of SCRIPT_NAMES) {
      const cells = groups.map((g) => {
        const t = tallies.get(g)?.get(name)
        return t ? `${g}: ${t.pages.size} pages / ${t.comparisons} runs` : `${g}: —`
      })
      const total = groups.reduce((n, g) => n + (tallies.get(g)?.get(name)?.comparisons || 0), 0)
      lines.push(`    ${name.padEnd(22)} ${String(total).padStart(5)} identical runs  (${cells.join('; ')})`)
      assert.ok(total > 0, `${name}: no comparison ran`)
      if (!READ_ONLY.includes(name)) {
        // Scripts that act are compared on invented pages built for them
        assert.ok((tallies.get('invented pages')?.get(name)?.comparisons || 0) > 0, `${name}: not compared on the invented pages`)
      }
    }
    console.log(`  page-script parity, legacy string script vs compiled package (identical on every run):\n${lines.join('\n')}`)
  }
}

/** Run last (after every suite whose pages they replay). */
export const pageScriptParitySuites: TestSuite[] = [
  ...recordedSuites,
  ...mockReadSuites,
  ...mockActSuites,
  ...inventedReadSuites,
  ...inventedActSuites,
  summarySuite
]
