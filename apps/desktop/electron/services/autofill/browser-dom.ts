import { execFile } from 'child_process'
import { promisify } from 'util'
import type { AutoFillAccent, AutoFillSpeed } from '@copilot/shared'
import {
  buildClickNavElementScript,
  buildPortalScoutScript,
  buildStepNavigationScript,
  buildUniversalActionMapScript,
  type PortalScoutSnapshot,
  type PortalStepActionOutcome,
  type UniversalActionMap
} from './portal-autopilot'

const execFileAsync = promisify(execFile)

export interface DomVisualConfig {
  speed: AutoFillSpeed
  showGlow: boolean
  scrollToField: boolean
  accent: AutoFillAccent
}

const ACCENT_RGB: Record<AutoFillAccent, string> = {
  blue: '91, 140, 255',
  emerald: '62, 207, 142',
  violet: '167, 139, 250',
  rose: '251, 113, 133',
  amber: '245, 165, 36'
}

const DEFAULT_VISUAL: DomVisualConfig = {
  speed: 'smooth',
  showGlow: true,
  scrollToField: true,
  accent: 'blue'
}

/**
 * Direct macOS browser HTML/DOM bridge (zero Chrome extension required).
 *
 * Uses macOS's built-in AppleScript `execute javascript` on the user's open browser
 * (Chrome, Brave, Edge, Arc, or Safari) when the user enables the browser's built-in
 * "Allow JavaScript from Apple Events" toggle.
 *
 * Key advantages over screenshot + OS mouse clicking:
 *  - Reads the ENTIRE webpage DOM (visible + off-screen + closed <select> dropdowns + tables + MathJax/KaTeX).
 *  - Locks onto the exact browser window & tab ID, so moving the mouse or switching tabs
 *    while Gemini thinks never breaks the fill or clicks into the wrong tab.
 *  - Verifies every filled value / checked state by reading the DOM back after filling.
 */

export type BrowserEngine = 'chromium' | 'safari'

export interface BrowserTabTarget {
  appName: string
  engine: BrowserEngine
  /** Chromium numeric window id (or Safari window index) */
  windowId: string
  /** Chromium numeric tab id (or Safari tab index) */
  tabId: string
  url: string
  title: string
}

export interface DomFieldOption {
  /** Option target ID (for radios/ARIA options) or option value/text (for <select>) */
  id: string
  label: string
}

export interface DomFieldDescriptor {
  id: string
  kind: 'text' | 'textarea' | 'contenteditable' | 'select' | 'radio-group' | 'checkbox'
  label: string
  options?: DomFieldOption[]
  placeholder?: string
  maxLength?: number
  /** If this field belongs to a question block with its own per-question Submit Answer button */
  qGroup?: string
  /** Set when this editable field was already submitted & marked INCORRECT by the platform (eligible for self-correction retry) */
  previousWrongValue?: string
}

export interface DomStepSubmitGroup {
  groupId: string
  label: string
  heading: string
  unansweredFieldIds: string[]
  /** Editable fields inside this question block that were graded INCORRECT and can be retried */
  incorrectFieldIds: string[]
  /** Number of already-filled (autosaved) inputs inside this question block */
  filledInputCount: number
  /** Whether this question block is visibly unsubmitted (e.g. "[– / 9 Points]"), already graded/submitted, or unknown */
  submissionState: 'unsubmitted' | 'submitted' | 'unknown'
  /** Parsed remaining submission attempts if shown on the question (null when not shown) */
  remainingAttempts: number | null
}

export interface DomFigureDescriptor {
  id: string
  alt: string
  /** Inline base64 data (without data: prefix) if captured directly via canvas */
  dataBase64?: string
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp'
  /** Original image src URL for authenticated main-process fetch if canvas was CORS-tainted */
  srcUrl?: string
}

export interface DomPageSnapshot {
  target: BrowserTabTarget
  url: string
  title: string
  /** Cleaned document text in reading order with inline [[FIELD ...]] and [[FIGURE ...]] markers */
  documentText: string
  fields: DomFieldDescriptor[]
  figures: DomFigureDescriptor[]
  totalControlsOnPage: number
  alreadyAnsweredCount: number
  /** Per-question / per-part submit buttons detected on the page (e.g. WebAssign "Submit Answer", Pearson "Check Answer") */
  stepSubmitGroups?: DomStepSubmitGroup[]
  /** Whether a whole-assignment final submit button (e.g. "Submit Assignment", "Turn In") is visible */
  hasFinalSubmit?: boolean
}

export interface DomAnswerAction {
  id: string
  action: 'fill' | 'select' | 'check' | 'skip'
  /** Exact text for fill/select, or chosen option id for radio-group */
  value: string
}

export interface DomFillReport {
  filled: Array<{ id: string; label: string; value: string }>
  failed: Array<{ id: string; reason: string }>
}

export type DomCaptureOutcome =
  | { ok: true; snapshot: DomPageSnapshot }
  | {
      ok: false
      reason:
        | 'unsupported-platform'
        | 'no-browser'
        | 'js-apple-events-disabled'
        | 'automation-denied'
        | 'restricted-page'
        | 'error'
      browserName?: string
      message: string
    }

const CHROMIUM_APPS = [
  'Google Chrome',
  'Brave Browser',
  'Microsoft Edge',
  'Arc',
  'Opera',
  'Vivaldi',
  'Chromium',
  'Google Chrome Canary'
]
const SAFARI_APPS = ['Safari', 'Safari Technology Preview']
const SUPPORTED_BROWSERS = new Set([...CHROMIUM_APPS, ...SAFARI_APPS])

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')
}

async function runAppleScript(script: string, timeoutMs = 12_000): Promise<string> {
  const { stdout } = await execFileAsync('osascript', ['-e', script], {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024
  })
  return stdout.trim()
}

/**
 * Find the active supported browser tab. Prefers the frontmost app if it is a supported browser;
 * otherwise checks running supported browsers in priority order (handles the case where AutoFill
 * Desk itself was focused right before the hotkey fired).
 */
export async function detectActiveBrowserTab(): Promise<BrowserTabTarget | null> {
  if (process.platform !== 'darwin') return null

  // 1. Check frontmost process name first
  let frontApp = ''
  try {
    frontApp = await runAppleScript(
      'tell application "System Events" to get name of first application process whose frontmost is true',
      4000
    )
  } catch {
    // Non-fatal: fall through to checking running browsers
  }

  const orderedApps: string[] = []
  if (SUPPORTED_BROWSERS.has(frontApp)) orderedApps.push(frontApp)
  for (const app of [...CHROMIUM_APPS, ...SAFARI_APPS]) {
    if (!orderedApps.includes(app)) orderedApps.push(app)
  }

  // Only probe browsers that are actually running so we never accidentally launch a closed browser
  let runningApps = new Set<string>()
  try {
    const raw = await runAppleScript(
      'tell application "System Events" to get name of every application process whose background only is false',
      4000
    )
    runningApps = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  } catch {
    return null
  }

  for (const appName of orderedApps) {
    if (!runningApps.has(appName)) continue
    const engine: BrowserEngine = SAFARI_APPS.includes(appName) ? 'safari' : 'chromium'
    const tab = await readActiveTabInfo(appName, engine)
    if (tab) return tab
  }

  return null
}

async function readActiveTabInfo(
  appName: string,
  engine: BrowserEngine
): Promise<BrowserTabTarget | null> {
  const safeApp = escapeAppleScriptString(appName)
  const sep = '|||AF_SEP|||'

  const script =
    engine === 'chromium'
      ? `tell application "${safeApp}"
  if (count of windows) = 0 then return ""
  set w to front window
  set t to active tab of w
  return ((id of w) as text) & "${sep}" & ((id of t) as text) & "${sep}" & (URL of t) & "${sep}" & (title of t)
end tell`
      : `tell application "${safeApp}"
  if (count of windows) = 0 then return ""
  set w to front window
  set t to current tab of w
  return ((id of w) as text) & "${sep}" & ((index of t) as text) & "${sep}" & (URL of t) & "${sep}" & (name of t)
end tell`

  try {
    const out = await runAppleScript(script, 4000)
    if (!out) return null
    const [windowId, tabId, url, title] = out.split(sep)
    if (!windowId || !tabId || !url) return null
    return { appName, engine, windowId, tabId, url, title: title ?? '' }
  } catch {
    return null
  }
}

/**
 * Execute JS inside a SPECIFIC locked browser tab (by windowId + tabId) so switching tabs or
 * moving the mouse while Gemini thinks never hits the wrong tab.
 */
async function executeInLockedTab(target: BrowserTabTarget, jsSource: string): Promise<string> {
  const safeApp = escapeAppleScriptString(target.appName)
  // Pass JS via an AppleScript variable loaded from a single-line escaped string
  const safeJs = escapeAppleScriptString(jsSource)

  const script =
    target.engine === 'chromium'
      ? `set jsCode to "${safeJs}"
tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  set targetTab to first tab of targetWin whose id is ${target.tabId}
  return execute targetTab javascript jsCode
end tell`
      : `set jsCode to "${safeJs}"
tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  set targetTab to tab ${target.tabId} of targetWin
  return do JavaScript jsCode in targetTab
end tell`

  return runAppleScript(script, 15_000)
}

function classifyAppleScriptError(
  error: unknown,
  browserName: string
): Extract<DomCaptureOutcome, { ok: false }> {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()

  if (
    lower.includes('javascript through applescript is turned off') ||
    lower.includes('allow javascript from apple events') ||
    lower.includes('turn on') && lower.includes('apple events')
  ) {
    const menuPath = SAFARI_APPS.includes(browserName)
      ? 'Develop → Allow JavaScript from Apple Events'
      : 'View → Developer → Allow JavaScript from Apple Events'
    return {
      ok: false,
      reason: 'js-apple-events-disabled',
      browserName,
      message: `Enable "${menuPath}" in ${browserName} for instant full-HTML mode.`
    }
  }

  if (lower.includes('not authorized') || lower.includes('-1743')) {
    return {
      ok: false,
      reason: 'automation-denied',
      browserName,
      message: `Grant Automation permission for ${browserName} in System Settings → Privacy & Security → Automation.`
    }
  }

  return { ok: false, reason: 'error', browserName, message: raw.slice(0, 220) }
}

export async function captureBrowserDomSnapshot(): Promise<DomCaptureOutcome> {
  if (process.platform !== 'darwin') {
    return { ok: false, reason: 'unsupported-platform', message: 'Direct DOM bridge is macOS-only.' }
  }

  const target = await detectActiveBrowserTab()
  if (!target) {
    return {
      ok: false,
      reason: 'no-browser',
      message: 'No active Chrome/Safari/Edge/Brave/Arc window detected.'
    }
  }

  if (/^(chrome|chrome-extension|about|edge|brave|arc|safari-extension):/i.test(target.url)) {
    return {
      ok: false,
      reason: 'restricted-page',
      browserName: target.appName,
      message: `Cannot read internal browser page (${target.url}).`
    }
  }

  try {
    const rawJson = await executeInLockedTab(target, buildExtractorScript())
    if (!rawJson) {
      return {
        ok: false,
        reason: 'error',
        browserName: target.appName,
        message: 'Browser returned an empty DOM snapshot.'
      }
    }

    const parsed = JSON.parse(rawJson) as {
      url?: string
      title?: string
      documentText?: string
      fields?: DomFieldDescriptor[]
      figures?: DomFigureDescriptor[]
      totalControlsOnPage?: number
      alreadyAnsweredCount?: number
      stepSubmitGroups?: DomStepSubmitGroup[]
      hasFinalSubmit?: boolean
    }

    return {
      ok: true,
      snapshot: {
        target,
        url: parsed.url || target.url,
        title: parsed.title || target.title,
        documentText: parsed.documentText || '',
        fields: Array.isArray(parsed.fields) ? parsed.fields : [],
        figures: Array.isArray(parsed.figures) ? parsed.figures : [],
        totalControlsOnPage: Number(parsed.totalControlsOnPage) || 0,
        alreadyAnsweredCount: Number(parsed.alreadyAnsweredCount) || 0,
        stepSubmitGroups: Array.isArray(parsed.stepSubmitGroups) ? parsed.stepSubmitGroups : [],
        hasFinalSubmit: Boolean(parsed.hasFinalSubmit)
      }
    }
  } catch (error) {
    return classifyAppleScriptError(error, target.appName)
  }
}

export async function recaptureBrowserDomSnapshot(
  target: BrowserTabTarget
): Promise<DomPageSnapshot | null> {
  try {
    const rawJson = await executeInLockedTab(target, buildExtractorScript())
    if (!rawJson) return null
    const parsed = JSON.parse(rawJson) as {
      url?: string
      title?: string
      documentText?: string
      fields?: DomFieldDescriptor[]
      figures?: DomFigureDescriptor[]
      totalControlsOnPage?: number
      alreadyAnsweredCount?: number
      stepSubmitGroups?: DomStepSubmitGroup[]
      hasFinalSubmit?: boolean
    }
    return {
      target,
      url: parsed.url || target.url,
      title: parsed.title || target.title,
      documentText: parsed.documentText || '',
      fields: Array.isArray(parsed.fields) ? parsed.fields : [],
      figures: Array.isArray(parsed.figures) ? parsed.figures : [],
      totalControlsOnPage: Number(parsed.totalControlsOnPage) || 0,
      alreadyAnsweredCount: Number(parsed.alreadyAnsweredCount) || 0,
      stepSubmitGroups: Array.isArray(parsed.stepSubmitGroups) ? parsed.stepSubmitGroups : [],
      hasFinalSubmit: Boolean(parsed.hasFinalSubmit)
    }
  } catch {
    return null
  }
}

export interface DomSingleFillResult {
  ok: boolean
  id: string
  value: string
  reason?: string
}

export async function applyBrowserDomAnswerAnimated(
  target: BrowserTabTarget,
  answer: DomAnswerAction,
  signal: AbortSignal,
  visual: DomVisualConfig = DEFAULT_VISUAL
): Promise<DomSingleFillResult> {
  if (signal.aborted) return { ok: false, id: answer.id, value: '', reason: 'Cancelled' }
  if (answer.action === 'skip') return { ok: false, id: answer.id, value: '', reason: 'Skipped' }

  // 1. Kick off smooth in-page scroll, glow highlight, and character-by-character typing
  const startRaw = await executeInLockedTab(
    target,
    buildSingleFieldAnimateStartScript(answer, visual)
  )
  if (!startRaw) {
    return { ok: false, id: answer.id, value: '', reason: 'No response from browser' }
  }

  const startInfo = JSON.parse(startRaw) as { ok?: boolean; durationMs?: number; reason?: string }
  if (!startInfo.ok) {
    return { ok: false, id: answer.id, value: '', reason: startInfo.reason || 'Element not found' }
  }

  // Wait for the in-page typing animation + green verified flash to finish (abortable anytime)
  const waitMs = Math.max(visual.speed === 'instant' ? 60 : 140, Math.min(2400, Number(startInfo.durationMs) || 260))
  await new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, waitMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })

  if (signal.aborted) return { ok: false, id: answer.id, value: '', reason: 'Cancelled' }

  // 2. Read back verified status & final DOM value from the browser
  const verifyRaw = await executeInLockedTab(target, buildSingleFieldVerifyScript(answer))
  if (!verifyRaw) {
    return { ok: false, id: answer.id, value: '', reason: 'Could not verify field' }
  }
  const verified = JSON.parse(verifyRaw) as Partial<DomSingleFillResult>
  return {
    ok: verified.ok === true,
    id: answer.id,
    value: typeof verified.value === 'string' ? verified.value : '',
    reason: typeof verified.reason === 'string' ? verified.reason : undefined
  }
}

export async function captureExternalPortalScout(
  existingTarget?: BrowserTabTarget | null
): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null> {
  if (process.platform !== 'darwin') return null
  const target = existingTarget ?? (await detectActiveBrowserTab())
  if (!target || !/^https?:\/\//i.test(target.url)) return null
  try {
    // Quick scroll-bottom-and-back sync hydration pass for lazy lists
    await executeInLockedTab(
      target,
      `(function(){var y=window.scrollY||0;var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);window.scrollTo(0,h);window.scrollTo(0,y);return '1';})()`
    ).catch(() => undefined)
    const raw = await executeInLockedTab(target, buildPortalScoutScript())
    if (!raw) return null
    const scout = JSON.parse(raw) as PortalScoutSnapshot
    return { target: { ...target, url: scout.url || target.url, title: scout.title || target.title }, scout }
  } catch {
    return null
  }
}

/** Navigate a locked Chrome/Safari/Brave/Edge/Arc tab to a URL and wait until the NEW page finishes loading */
export async function navigateBrowserTabAndWait(
  target: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs = 18_000
): Promise<BrowserTabTarget | null> {
  if (process.platform !== 'darwin' || signal.aborted) return null
  const safeApp = escapeAppleScriptString(target.appName)
  const safeUrl = escapeAppleScriptString(url)

  // Snapshot the tab's ACTUAL current URL right before navigating so we never return the stale old page
  let prevUrl = target.url
  try {
    const live = await executeInLockedTab(target, `window.location.href`)
    if (live) prevUrl = live
  } catch {
    // Fall back to cached target.url
  }

  const cleanUrl = (u: string): string => u.split('#')[0].replace(/\/+$/, '')
  const getHost = (u: string): string => {
    try {
      return new URL(u).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      return ''
    }
  }
  const prevClean = cleanUrl(prevUrl)
  const destClean = cleanUrl(url)
  const prevHost = getHost(prevUrl)
  const destHost = getHost(url)
  const expectingUrlChange = Boolean(destClean && destClean !== prevClean)
  const expectingCrossHost = Boolean(destHost && prevHost && destHost !== prevHost)

  const navScript =
    target.engine === 'chromium'
      ? `tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  set targetTab to first tab of targetWin whose id is ${target.tabId}
  set URL of targetTab to "${safeUrl}"
end tell`
      : `tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  set targetTab to tab ${target.tabId} of targetWin
  set URL of targetTab to "${safeUrl}"
end tell`

  try {
    await runAppleScript(navScript, 8000)
  } catch {
    return null
  }

  const startedAt = Date.now()
  const deadline = startedAt + timeoutMs
  let sawLoading = false
  let sawNewUrl = !expectingUrlChange

  while (!signal.aborted && Date.now() < deadline) {
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, 320)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) return null
    try {
      const stateRaw = await executeInLockedTab(
        target,
        `JSON.stringify({ ready: document.readyState, url: window.location.href, title: document.title || '' })`
      )
      const parsed = JSON.parse(stateRaw) as { ready?: string; url?: string; title?: string }
      const curUrl = parsed.url || ''
      const curClean = cleanUrl(curUrl)
      const curHost = getHost(curUrl)

      if (parsed.ready !== 'complete') {
        sawLoading = true
        continue
      }
      if (!curUrl || curUrl === 'about:blank') {
        sawLoading = true
        continue
      }

      if (curClean !== prevClean) {
        sawNewUrl = true
      }

      // Never return the stale previous host when navigating cross-domain (e.g. Lamaku -> WebAssign)
      if (expectingCrossHost && curHost === prevHost && Date.now() - startedAt < 10_000) {
        continue
      }
      // Never return the stale previous page before navigation actually begins
      if (expectingUrlChange && !sawNewUrl && !sawLoading && Date.now() - startedAt < 6000) {
        continue
      }
      // Wait through intermediate LTI/SSO bounce pages
      if (/launchlti|lti\/launch|sso\/redirect|saml/i.test(curUrl)) {
        sawLoading = true
        continue
      }

      await new Promise((r) => setTimeout(r, 450))
      return { ...target, url: curUrl, title: parsed.title || target.title }
    } catch {
      // Tab mid-navigation — keep polling until ready
      sawLoading = true
    }
  }
  return { ...target, url }
}

export async function captureBrowserUniversalActionMap(
  target: BrowserTabTarget
): Promise<UniversalActionMap | null> {
  if (process.platform !== 'darwin') return null
  try {
    const raw = await executeInLockedTab(target, buildUniversalActionMapScript())
    if (!raw) return null
    return JSON.parse(raw) as UniversalActionMap
  } catch {
    return null
  }
}

export async function clickBrowserNavElement(
  target: BrowserTabTarget,
  elementId: string,
  signal: AbortSignal
): Promise<{ ok: boolean; label?: string; href?: string; navigated: boolean; url: string; reason?: string }> {
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, navigated: false, url: target.url, reason: 'Unavailable' }
  }
  const prevUrl = target.url
  try {
    const raw = await executeInLockedTab(target, buildClickNavElementScript(elementId))
    const parsed = raw
      ? (JSON.parse(raw) as { ok?: boolean; label?: string; href?: string; reason?: string })
      : { ok: false, reason: 'No response' }
    if (!parsed.ok) {
      return { ok: false, navigated: false, url: prevUrl, reason: parsed.reason }
    }

    // Wait briefly for navigation or SPA DOM settle
    const waitMs = parsed.href && parsed.href !== prevUrl ? 1800 : 800
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, waitMs)
      signal.addEventListener('abort', onAbort, { once: true })
    })

    let nextUrl = prevUrl
    try {
      const cur = await executeInLockedTab(target, `window.location.href`)
      if (cur) nextUrl = cur
    } catch {
      // Mid-load
    }
    return {
      ok: true,
      label: parsed.label,
      href: parsed.href,
      navigated: nextUrl !== prevUrl,
      url: nextUrl
    }
  } catch (error) {
    return {
      ok: false,
      navigated: false,
      url: prevUrl,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function runBrowserStepNavigation(
  target: BrowserTabTarget,
  phase: 'launch' | 'advance' | 'final-submit'
): Promise<PortalStepActionOutcome> {
  if (process.platform !== 'darwin') return { kind: 'none' }
  try {
    const raw = await executeInLockedTab(target, buildStepNavigationScript(phase))
    if (!raw) return { kind: 'none' }
    return JSON.parse(raw) as PortalStepActionOutcome
  } catch {
    return { kind: 'none' }
  }
}

/**
 * Click a tagged per-question / per-part submit button (`[data-af-qsubmit="Q#"]`, e.g. WebAssign
 * "Submit Answer", Pearson "Check Answer", McGraw Hill "Submit Part") and wait cleanly for
 * EITHER a full-page form POST reload OR an in-place AJAX DOM update (e.g. answer-wall Part B reveal).
 */
export async function clickBrowserQuestionSubmit(
  target: BrowserTabTarget,
  groupId: string,
  signal: AbortSignal
): Promise<{ ok: boolean; label?: string; updatedDom: boolean; target: BrowserTabTarget }> {
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, updatedDom: false, target }
  }
  const safeGroup = JSON.stringify(groupId)
  const clickScript = `(function(){
  var gid = ${safeGroup};
  function findBtn(root){
    if(!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-qsubmit="' + gid + '"]');
    if(hit) return hit;
    var all = root.querySelectorAll('*');
    for(var i = 0; i < all.length; i++){
      if(all[i].shadowRoot){
        var sh = findBtn(all[i].shadowRoot);
        if(sh) return sh;
      }
      if(all[i].tagName === 'IFRAME'){
        try {
          if(all[i].contentDocument){
            var fh = findBtn(all[i].contentDocument);
            if(fh) return fh;
          }
        } catch(e){}
      }
    }
    return null;
  }
  var btn = findBtn(document);
  if(!btn || btn.disabled) return JSON.stringify({ ok: false });
  var beforeInputs = document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length;
  var beforeTextLen = document.body && document.body.innerText ? document.body.innerText.length : 0;
  var tagOnTopDoc = Boolean(document.querySelector('[data-af-qsubmit="' + gid + '"]'));
  var label = String(btn.innerText || btn.value || btn.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  try { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch(e){}
  var prevOutline = btn.style.outline;
  btn.style.outline = '3px solid #3ecf8e';
  setTimeout(function(){ try { btn.style.outline = prevOutline; } catch(e){} }, 550);
  btn.focus && btn.focus();
  btn.click();
  return JSON.stringify({
    ok: true,
    label: label.slice(0, 80),
    beforeInputs: beforeInputs,
    beforeTextLen: beforeTextLen,
    beforeUrl: window.location.href,
    tagOnTopDoc: tagOnTopDoc
  });
})();`

  let clicked: {
    ok?: boolean
    label?: string
    beforeInputs?: number
    beforeTextLen?: number
    beforeUrl?: string
    tagOnTopDoc?: boolean
  } = {}
  try {
    const raw = await executeInLockedTab(target, clickScript)
    if (raw) clicked = JSON.parse(raw)
  } catch {
    return { ok: false, updatedDom: false, target }
  }
  if (!clicked.ok) return { ok: false, updatedDom: false, target }

  // Wait cleanly for EITHER a full-page form POST reload (common on WebAssign/Brightspace/Moodle)
  // OR an in-place AJAX submission update. NEVER return while a submit button is disabled or
  // "Submitting..." / "Saving..." is visible, otherwise the next question's click can abort an in-flight POST!
  const startedAt = Date.now()
  const deadline = startedAt + 16_000
  let sawReload = false
  let updatedDom = false
  let stableCompleteHits = 0
  let latestUrl = target.url
  let latestTitle = target.title

  while (!signal.aborted && Date.now() < deadline) {
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, 320)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) break

    try {
      const probeRaw = await executeInLockedTab(
        target,
        `(function(){
          var btn = document.querySelector('[data-af-qsubmit="${groupId.replace(/"/g, '')}"]');
          var btnTxt = btn ? String(btn.innerText || btn.value || '').toLowerCase() : '';
          var busyText = /submitting|saving|grading|loading|please wait/.test(btnTxt);
          var busyAttr = Boolean(btn && (btn.disabled || btn.getAttribute('aria-busy') === 'true'));
          var spinner = Boolean(document.querySelector('[aria-busy="true"], .loading:not([hidden]), .spinner:not([hidden]), [class*="submitting" i]'));
          return JSON.stringify({
            ready: document.readyState,
            url: window.location.href,
            title: document.title || '',
            inputs: document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length,
            textLen: document.body && document.body.innerText ? document.body.innerText.length : 0,
            hasTag: Boolean(btn),
            isBusy: busyText || busyAttr || spinner
          });
        })()`
      )
      const p = JSON.parse(probeRaw) as {
        ready?: string
        url?: string
        title?: string
        inputs?: number
        textLen?: number
        hasTag?: boolean
        isBusy?: boolean
      }
      if (p.ready !== 'complete' || !p.url || p.url === 'about:blank') {
        sawReload = true
        stableCompleteHits = 0
        continue
      }
      latestUrl = p.url || latestUrl
      latestTitle = p.title || latestTitle

      // Never return while the page is actively submitting/loading!
      if (p.isBusy) {
        sawReload = true
        stableCompleteHits = 0
        continue
      }

      const tagDisappeared = Boolean(clicked.tagOnTopDoc) && !p.hasTag
      const urlChanged = Boolean(clicked.beforeUrl && p.url !== clicked.beforeUrl)
      const inputsChanged = typeof p.inputs === 'number' && p.inputs !== clicked.beforeInputs
      const textChanged = typeof p.textLen === 'number' && Math.abs(p.textLen - (clicked.beforeTextLen ?? 0)) > 20

      // Full reload completed (our data-af-qsubmit tag was wiped by fresh HTML load!)
      if (tagDisappeared || sawReload || urlChanged) {
        updatedDom = true
        stableCompleteHits += 1
        if (stableCompleteHits >= 2) {
          await new Promise((r) => setTimeout(r, 350))
          break
        }
        continue
      }

      // Pure AJAX in-place update (no reload): wait at least 2.4s from click AND confirm not busy
      // so a slower full-POST server response (taking 1.5-2.5s before starting unload) is NEVER cut off!
      if ((inputsChanged || textChanged) && Date.now() - startedAt >= 2400) {
        updatedDom = true
        stableCompleteHits += 1
        if (stableCompleteHits >= 2) {
          await new Promise((r) => setTimeout(r, 300))
          break
        }
        continue
      }

      // Silent fallback after 5.0s if neither reload nor DOM change occurred
      if (Date.now() - startedAt >= 5000) {
        break
      }
    } catch {
      // Page mid-reload after form POST — keep polling until new page is ready!
      sawReload = true
      stableCompleteHits = 0
    }
  }

  return {
    ok: true,
    label: clicked.label,
    updatedDom,
    target: { ...target, url: latestUrl, title: latestTitle }
  }
}

/** List every open tab in the target browser's window (used to read already-open external tabs & detect new LTI tabs) */
export async function listBrowserWindowTabs(
  appName: string,
  engine: BrowserEngine,
  windowId?: string
): Promise<BrowserTabTarget[]> {
  if (process.platform !== 'darwin') return []
  const safeApp = escapeAppleScriptString(appName)
  const sep = '|||AF_COL|||'
  const rowSep = '|||AF_ROW|||'

  const winExpr = windowId ? `first window whose id is ${windowId}` : 'front window'
  const script =
    engine === 'chromium'
      ? `tell application "${safeApp}"
  if (count of windows) = 0 then return ""
  set w to ${winExpr}
  set wid to (id of w) as text
  set outLines to {}
  repeat with t in tabs of w
    set end of outLines to wid & "${sep}" & ((id of t) as text) & "${sep}" & (URL of t) & "${sep}" & (title of t)
  end repeat
  set AppleScript's text item delimiters to "${rowSep}"
  return outLines as text
end tell`
      : `tell application "${safeApp}"
  if (count of windows) = 0 then return ""
  set w to ${winExpr}
  set wid to (id of w) as text
  set outLines to {}
  set idx to 1
  repeat with t in tabs of w
    set end of outLines to wid & "${sep}" & (idx as text) & "${sep}" & (URL of t) & "${sep}" & (name of t)
    set idx to idx + 1
  end repeat
  set AppleScript's text item delimiters to "${rowSep}"
  return outLines as text
end tell`

  try {
    const out = await runAppleScript(script, 5000)
    if (!out) return []
    const tabs: BrowserTabTarget[] = []
    for (const line of out.split(rowSep)) {
      if (!line.trim()) continue
      const [wid, tid, url, title] = line.split(sep)
      if (!wid || !tid || !url) continue
      tabs.push({ appName, engine, windowId: wid, tabId: tid, url, title: title ?? '' })
    }
    return tabs
  } catch {
    return []
  }
}

const STOP_MATCH_WORDS = new Set([
  'external',
  'platform',
  'site',
  'course',
  'page',
  'portal',
  'home',
  'tab',
  'homework',
  'assignments',
  'assignment',
  'quizzes',
  'content',
  'module',
  'modules',
  'online',
  'school',
  'class',
  'link',
  'open',
  'tool',
  'login',
  'email',
  'inbox'
])

/**
 * Find an ALREADY-OPEN external tab in the user's browser matching a class's external destination
 * (e.g. if the student already has WebAssign / Cengage / Pearson / Gradescope / Outlook open in Chrome,
 * Autopilot can read live due dates right off that signed-in tab without any SSO redirect).
 */
export async function findMatchingOpenBrowserTab(
  baseTarget: BrowserTabTarget,
  hints: {
    workUrl?: string
    workLabel?: string
    excludePortalDomain?: string
  }
): Promise<BrowserTabTarget | null> {
  const tabs = await listBrowserWindowTabs(baseTarget.appName, baseTarget.engine, baseTarget.windowId)
  if (tabs.length === 0) return null

  const getHost = (u: string): string => {
    try {
      return new URL(u).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      return ''
    }
  }

  const excluded = (hints.excludePortalDomain || '').toLowerCase()
  const targetHost = hints.workUrl ? getHost(hints.workUrl) : ''
  const keywords = (hints.workLabel || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP_MATCH_WORDS.has(w))

  // Prefer exact non-portal hostname match first
  if (targetHost && targetHost !== excluded) {
    const hostHit = tabs.find((t) => {
      const h = getHost(t.url)
      return h && (h === targetHost || h.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${h}`))
    })
    if (hostHit) return hostHit
  }

  // Otherwise match by distinctive platform keywords from workLabel (e.g. "webassign", "cengage", "gradescope")
  if (keywords.length > 0) {
    const kwHit = tabs.find((t) => {
      const h = getHost(t.url)
      if (!h || (excluded && (h === excluded || h.endsWith(`.${excluded}`)))) return false
      if (/^(chrome|about|edge|brave|arc):/i.test(t.url)) return false
      const hay = `${h} ${t.url} ${t.title}`.toLowerCase()
      return keywords.some((kw) => hay.includes(kw))
    })
    if (kwHit) return kwHit
  }

  return null
}

async function waitForTabReady(
  target: BrowserTabTarget,
  signal: AbortSignal,
  timeoutMs = 14_000
): Promise<BrowserTabTarget> {
  const deadline = Date.now() + timeoutMs
  let stableUrl = ''
  let stableHits = 0
  let lastTitle = target.title

  while (!signal.aborted && Date.now() < deadline) {
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, 450)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) return target
    try {
      const stateRaw = await executeInLockedTab(
        target,
        `JSON.stringify({ ready: document.readyState, url: window.location.href, title: document.title || '', textLen: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0) })`
      )
      const parsed = JSON.parse(stateRaw) as {
        ready?: string
        url?: string
        title?: string
        textLen?: number
      }
      const curUrl = parsed.url || ''
      const isIntermediateLti = /launchlti|lti\/launch|sso\/redirect|saml/i.test(curUrl)
      if (parsed.ready === 'complete' && curUrl && curUrl !== 'about:blank' && !isIntermediateLti) {
        lastTitle = parsed.title || lastTitle
        if (curUrl === stableUrl && (parsed.textLen ?? 0) > 40) {
          stableHits += 1
          if (stableHits >= 2) {
            return { ...target, url: curUrl, title: lastTitle }
          }
        } else {
          stableUrl = curUrl
          stableHits = (parsed.textLen ?? 0) > 40 ? 1 : 0
        }
      } else {
        stableUrl = ''
        stableHits = 0
      }
    } catch {
      // Mid-redirect (common during LTI SSO handoff) — keep polling
      stableUrl = ''
      stableHits = 0
    }
  }
  return { ...target, url: stableUrl || target.url, title: lastTitle }
}

/**
 * Click a tagged [data-af-nav="E#"] element AND automatically detect if Chrome/Safari opened
 * a brand-new tab (standard for LTI external tools like WebAssign/Cengage/Pearson/VitalSource).
 */
export async function clickAndFollowNewTab(
  target: BrowserTabTarget,
  elementId: string,
  signal: AbortSignal
): Promise<{
  ok: boolean
  target: BrowserTabTarget
  openedNewTab: boolean
  label?: string
  navigated: boolean
}> {
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, target, openedNewTab: false, navigated: false }
  }

  const tabsBefore = await listBrowserWindowTabs(target.appName, target.engine, target.windowId)
  const beforeIds = new Set(tabsBefore.map((t) => t.tabId))
  const prevUrl = target.url

  try {
    const raw = await executeInLockedTab(
      target,
      buildClickNavElementScript(elementId, { preferSameTab: true })
    )
    const parsed = raw
      ? (JSON.parse(raw) as { ok?: boolean; label?: string; href?: string; openedUrl?: string })
      : { ok: false }
    if (!parsed.ok) {
      return { ok: false, target, openedNewTab: false, navigated: false }
    }

    // Poll up to 4.5s for either a newly spawned tab OR same-tab navigation
    const deadline = Date.now() + 4500
    while (!signal.aborted && Date.now() < deadline) {
      await new Promise<void>((r) => setTimeout(r, 400))
      if (signal.aborted) break

      const tabsNow = await listBrowserWindowTabs(target.appName, target.engine, target.windowId)
      const spawned = tabsNow.find(
        (t) => !beforeIds.has(t.tabId) && t.url && t.url !== 'about:blank'
      )
      if (spawned) {
        const readyTab = await waitForTabReady(spawned, signal, 11_000)
        return {
          ok: true,
          target: readyTab,
          openedNewTab: true,
          label: parsed.label,
          navigated: true
        }
      }

      // Check if same tab navigated (e.g. target="_self" rewrite succeeded without popup blocker!)
      try {
        const curUrl = await executeInLockedTab(target, `window.location.href`)
        if (curUrl && curUrl !== prevUrl) {
          const readyTab = await waitForTabReady({ ...target, url: curUrl }, signal, 10_000)
          return {
            ok: true,
            target: readyTab,
            openedNewTab: false,
            label: parsed.label,
            navigated: true
          }
        }
      } catch {
        // Mid-navigation
      }
    }

    // Fallback: if Chrome's popup blocker blocked `window.open(url)` or `<a href>`, navigate directly!
    const fallbackUrl =
      (parsed.openedUrl && /^https?:\/\//i.test(parsed.openedUrl) ? parsed.openedUrl : '') ||
      (parsed.href && parsed.href !== prevUrl && /^https?:\/\//i.test(parsed.href) ? parsed.href : '')
    if (fallbackUrl && !signal.aborted) {
      const nav = await navigateBrowserTabAndWait(target, fallbackUrl, signal, 11_000)
      if (nav) {
        return {
          ok: true,
          target: nav,
          openedNewTab: false,
          label: parsed.label,
          navigated: true
        }
      }
    }

    return {
      ok: true,
      target,
      openedNewTab: false,
      label: parsed.label,
      navigated: false
    }
  } catch {
    return { ok: false, target, openedNewTab: false, navigated: false }
  }
}

/** Close a temporary tab spawned during an automated LTI external-tool launch */
export async function closeBrowserTab(target: BrowserTabTarget): Promise<void> {
  if (process.platform !== 'darwin') return
  const safeApp = escapeAppleScriptString(target.appName)
  const script =
    target.engine === 'chromium'
      ? `tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  set targetTab to first tab of targetWin whose id is ${target.tabId}
  close targetTab
end tell`
      : `tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  close tab ${target.tabId} of targetWin
end tell`
  try {
    await runAppleScript(script, 4000)
  } catch {
    // Non-fatal if user already closed it
  }
}

/**
 * Open a URL in a brand-new tab inside the user's real Chrome/Safari window (never blocked by
 * pop-up blockers, preserves all signed-in university/Cengage cookies) and wait until ready.
 * Used for `Review First` tasks so every filled assignment stays open side-by-side for review!
 */
export async function openNewBrowserTab(
  baseTarget: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs = 14_000
): Promise<BrowserTabTarget | null> {
  if (process.platform !== 'darwin' || signal.aborted) return null
  const safeApp = escapeAppleScriptString(baseTarget.appName)
  const safeUrl = escapeAppleScriptString(url)
  const sep = '|||AF_SEP|||'

  const script =
    baseTarget.engine === 'chromium'
      ? `tell application "${safeApp}"
  set targetWin to first window whose id is ${baseTarget.windowId}
  set newTab to make new tab at end of tabs of targetWin with properties {URL:"${safeUrl}"}
  return ((id of targetWin) as text) & "${sep}" & ((id of newTab) as text) & "${sep}" & (URL of newTab) & "${sep}" & (title of newTab)
end tell`
      : `tell application "${safeApp}"
  set targetWin to first window whose id is ${baseTarget.windowId}
  set newTab to make new tab at end of tabs of targetWin with properties {URL:"${safeUrl}"}
  set current tab of targetWin to newTab
  return ((id of targetWin) as text) & "${sep}" & ((index of newTab) as text) & "${sep}" & (URL of newTab) & "${sep}" & (name of newTab)
end tell`

  try {
    const out = await runAppleScript(script, 6000)
    if (!out) return null
    const [windowId, tabId, tabUrl, title] = out.split(sep)
    if (!windowId || !tabId) return null
    const created: BrowserTabTarget = {
      appName: baseTarget.appName,
      engine: baseTarget.engine,
      windowId,
      tabId,
      url: tabUrl || url,
      title: title || ''
    }
    return await waitForTabReady(created, signal, timeoutMs)
  } catch {
    return null
  }
}

export async function applyBrowserDomAnswers(
  target: BrowserTabTarget,
  answers: DomAnswerAction[]
): Promise<DomFillReport> {
  if (answers.length === 0) return { filled: [], failed: [] }

  const rawJson = await executeInLockedTab(target, buildFillerScript(answers))
  if (!rawJson) {
    return {
      filled: [],
      failed: answers.map((a) => ({ id: a.id, reason: 'No confirmation returned from browser' }))
    }
  }

  const parsed = JSON.parse(rawJson) as Partial<DomFillReport>
  return {
    filled: Array.isArray(parsed.filled) ? parsed.filled : [],
    failed: Array.isArray(parsed.failed) ? parsed.failed : []
  }
}

// =============================================================================
// In-page JavaScript: DOM Extractor & Verified Filler
// =============================================================================

/**
 * Walks the active webpage (plus same-origin iframes and open Shadow Roots),
 * extracts clean reading-order text (including tables and MathJax/KaTeX formulas),
 * tags every unanswered control with `data-af-id`, and returns compact JSON.
 */
export function buildExtractorScript(idPrefix = 'af'): string {
  const safePrefix = idPrefix.replace(/[^a-zA-Z0-9_]/g, '') || 'af'
  return `(function(){
  var ATTR = 'data-af-id';
  var ID_PREFIX = '${safePrefix}';
  var IGNORE_TAGS = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, META:1, LINK:1, HEAD:1, IFRAME:0 };
  var BLOCK_TAGS = { P:1, DIV:1, SECTION:1, ARTICLE:1, MAIN:1, LI:1, TR:1, H1:1, H2:1, H3:1, H4:1, H5:1, H6:1, BLOCKQUOTE:1, PRE:1, BR:1, HR:1, FIELDSET:1, LEGEND:1, FORM:1 };
  var SENSITIVE_RE = /password|passcode|otp|2fa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|captcha|recaptcha|turnstile|hcaptcha/i;
  var PLACEHOLDER_SELECT_RE = /^(-+\\s*)?(select|choose|pick|please select|none|—|--).*$/i;

  var seq = 0;
  var figSeq = 0;
  var fields = [];
  var figures = [];
  var MAX_FIGURES = 40;
  var totalControls = 0;
  var alreadyAnswered = 0;
  var seenElements = new WeakSet();
  var seenRadioGroups = new Map(); // doc+name -> { groupId, fieldIndex, answered, options[] }
  var out = [];

  function captureFigureElement(el) {
    if (figures.length >= MAX_FIGURES) return null;
    var tag = el.tagName;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
    var w = Math.round(rect.width || el.naturalWidth || el.width || 0);
    var h = Math.round(rect.height || el.naturalHeight || el.height || 0);
    var rawSrc = (tag === 'IMG' ? (el.currentSrc || el.src || '') : '');
    var rawAlt = clean(el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title')) || '');
    // Ignore tiny decorative icons/spacers/bullets AND generic tool-launch button images (e.g. "Use SALT" button)
    var looksLikeMathImg = /math|eqn|eq_|formula|tex|latex|graph|plot|chart|fig|table|stat|dist|hist|curve/i.test(rawSrc + ' ' + rawAlt);
    var isUiIcon = /icon|logo|avatar|check|correct|incorrect|mark|spinner|arrow|chevron|close|help|info|flag|badge|button\\s+hyperlink|use\\s+salt/i.test(rawSrc + ' ' + rawAlt);
    if (isUiIcon && (w < 180 || /button\\s+hyperlink|use\\s+salt/i.test(rawAlt))) return null;
    if (looksLikeMathImg ? (w < 28 || h < 16) : (w < 55 || h < 36)) return null;

    var figId = ID_PREFIX + '_fig_' + (++figSeq);
    var alt = clean(el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title')) || '');
    var maxEdge = 768;
    var scale = Math.min(1, maxEdge / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));

    if (tag === 'CANVAS') {
      try {
        var c = el.ownerDocument.createElement('canvas');
        c.width = cw; c.height = ch;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(el, 0, 0, cw, ch);
        var b64 = c.toDataURL('image/jpeg', 0.82).split(',')[1];
        if (b64) {
          figures.push({ id: figId, alt: alt, dataBase64: b64, mimeType: 'image/jpeg' });
          return figId;
        }
      } catch (e) {}
      return null;
    }

    if (tag === 'IMG') {
      var src = el.currentSrc || el.src || '';
      if (!src || /^data:image\\/svg/i.test(src)) return null;
      // Try direct canvas export first (works for same-origin and data: URLs)
      try {
        if (el.complete && el.naturalWidth > 0) {
          var ic = el.ownerDocument.createElement('canvas');
          ic.width = cw; ic.height = ch;
          var ictx = ic.getContext('2d');
          ictx.fillStyle = '#ffffff';
          ictx.fillRect(0, 0, cw, ch);
          ictx.drawImage(el, 0, 0, cw, ch);
          var ib64 = ic.toDataURL('image/jpeg', 0.82).split(',')[1];
          if (ib64) {
            figures.push({ id: figId, alt: alt, dataBase64: ib64, mimeType: 'image/jpeg' });
            return figId;
          }
        }
      } catch (e) {
        // Cross-origin canvas taint — record srcUrl so Electron's authenticated session fetches it
      }
      if (/^https?:\\/\\//i.test(src)) {
        figures.push({ id: figId, alt: alt, srcUrl: src });
        return figId;
      }
    }
    return null;
  }

  function clean(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim();
  }

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
      // Don't skip MathJax/KaTeX assistive elements when we extract them explicitly below
      if (!el.classList || (!el.classList.contains('mjx-assistive-mml') && !el.classList.contains('katex-mathml'))) {
        return true;
      }
    }
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return false;
    var cs = win.getComputedStyle(el);
    if (!cs) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true;
    return false;
  }

  function isInsideNavOrSearch(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var tag = cur.tagName;
      var role = (cur.getAttribute('role') || '').toLowerCase();
      if (tag === 'NAV' || role === 'navigation' || role === 'search') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isSensitive(el, label) {
    if (el.tagName === 'INPUT') {
      var t = (el.type || 'text').toLowerCase();
      if (t === 'password' || t === 'hidden' || t === 'file' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return true;
    }
    var sig = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('aria-label'), label].join(' ');
    return SENSITIVE_RE.test(sig);
  }

  function getLabelText(el) {
    var doc = el.ownerDocument;
    var aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return clean(aria);

    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy && doc) {
      var parts = labelledBy.split(/\\s+/).map(function(id) {
        var ref = doc.getElementById(id);
        return ref ? extractMathAwareText(ref) : '';
      }).filter(Boolean);
      if (parts.length) return clean(parts.join(' '));
    }

    if (el.id && doc) {
      try {
        var lbl = doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl) {
          var t = clean(extractMathAwareText(lbl));
          if (t) return t;
        }
      } catch (e) {}
    }

    var parentLabel = el.closest && el.closest('label');
    if (parentLabel) {
      var cloneText = clean(extractMathAwareText(parentLabel, el));
      if (cloneText) return cloneText;
    }

    // For radio/checkbox inputs sitting next to sibling text/span in a table cell or list item
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      var p = el.parentElement;
      if (p) {
        var sibText = clean(extractMathAwareText(p, el));
        if (sibText && sibText.length <= 260) return sibText;
      }
    }

    return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.name || '');
  }

  function extractMathAwareText(root, skipEl) {
    if (!root) return '';
    if (root === skipEl) return '';
    if (root.nodeType === 3) return root.nodeValue || '';
    if (root.nodeType !== 1) return '';
    var tag = root.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return '';
    if (tag === 'IMG' || tag === 'CANVAS') {
      var optFigId = captureFigureElement(root);
      var altTxt = root.getAttribute && (root.getAttribute('alt') || root.getAttribute('title')) || '';
      if (optFigId) return ' [[FIGURE id="' + optFigId + '"' + (altTxt ? ' alt="' + clean(altTxt).replace(/"/g, "'").slice(0, 80) + '"' : '') + ']] ';
      return altTxt;
    }
    // Prefer TeX annotation inside KaTeX / MathML when present
    var tex = root.querySelector && root.querySelector('annotation[encoding="application/x-tex"]');
    if (tex && root.classList && (root.classList.contains('katex') || root.tagName === 'MATH')) {
      return ' ' + clean(tex.textContent) + ' ';
    }
    var buf = '';
    for (var i = 0; i < root.childNodes.length; i++) {
      buf += extractMathAwareText(root.childNodes[i], skipEl);
    }
    return buf;
  }

  function detectFieldFeedback(el) {
    function classifyMarker(node) {
      if (!node || node.nodeType !== 1 || isHidden(node)) return null;
      var r = node.getBoundingClientRect ? node.getBoundingClientRect() : { width: 0, height: 0 };
      if (r.width < 4 || r.height < 4) return null;
      var sig = (
        (node.getAttribute('alt') || '') + ' ' +
        (node.getAttribute('aria-label') || '') + ' ' +
        (node.getAttribute('title') || '') + ' ' +
        (typeof node.className === 'string' ? node.className : '')
      ).toLowerCase();
      if (/\\b(incorrect|wrong|mark-?wrong|mark-?incorrect|icon-?incorrect|wa-?incorrect|red-?x)\\b/.test(sig)) return 'incorrect';
      if (/\\b(correct|mark-?correct|icon-?correct|wa-?correct)\\b/.test(sig) && !/incorrect/.test(sig)) return 'correct';
      return null;
    }

    function scanForMarker(node) {
      if (!node || node.nodeType !== 1) return null;
      var selfRes = classifyMarker(node);
      if (selfRes) return selfRes;
      if (node.querySelectorAll && !node.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="radio"]), textarea, select')) {
        var sub = node.querySelectorAll('img, span, svg, i, [aria-label], [title]');
        for (var k = 0; k < sub.length; k++) {
          var kRes = classifyMarker(sub[k]);
          if (kRes) return kRes;
        }
      }
      return null;
    }

    var direct = classifyMarker(el);
    if (direct) return direct;

    var sibs = [el.nextElementSibling, el.previousElementSibling];
    for (var s = 0; s < sibs.length; s++) {
      var sm = scanForMarker(sibs[s]);
      if (sm) return sm;
    }

    // Walk up up to 4 tight wrapper levels (e.g. WebAssign wraps <input> in 2-3 nested spans before the sibling [IMG: Incorrect]!)
    // while strictly stopping if a wrapper encloses >1 distinct text/select input so sibling feedback never leaks.
    var p = el.parentElement;
    for (var lvl = 0; lvl < 4 && p && p !== el.ownerDocument.body; lvl++) {
      var otherControls = p.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="radio"]), textarea, select');
      if (otherControls.length > 1) break;
      var pm = classifyMarker(p);
      if (pm) return pm;
      var marks = p.querySelectorAll('img, span, svg, i, [aria-label], [title]');
      for (var m = 0; m < marks.length; m++) {
        var mRes = classifyMarker(marks[m]);
        if (mRes) return mRes;
      }
      // Also check this wrapper's immediate next sibling (common when feedback icon sits right after the input wrapper span)
      var nextSibMark = scanForMarker(p.nextElementSibling);
      if (nextSibMark) return nextSibMark;
      p = p.parentElement;
    }
    return null;
  }

  function handleRadio(el) {
    if (seenElements.has(el)) return;
    seenElements.add(el);
    if (el.disabled) return;
    var doc = el.ownerDocument;
    var name = el.name || ('__anon_' + (++seq));
    var key = (doc.__afDocId || (doc.__afDocId = ++seq)) + '::' + name;
    var optLabel = getLabelText(el) || clean(el.value);

    if (!seenRadioGroups.has(key)) {
      totalControls++;
      var allInGroup = [];
      try {
        allInGroup = el.name ? Array.from(doc.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el];
      } catch (e) {
        allInGroup = [el];
      }
      var checkedEl = allInGroup.find(function(r) { return r.checked; });
      var radioFeedback = checkedEl ? detectFieldFeedback(checkedEl) : null;
      if (checkedEl && radioFeedback !== 'incorrect') {
        alreadyAnswered++;
        var checkedLbl = getLabelText(checkedEl) || clean(checkedEl.value);
        seenRadioGroups.set(key, { answered: true });
        out.push(radioFeedback === 'correct' ? ' [ALREADY CORRECT: "' + checkedLbl + '"] ' : ' [ALREADY SELECTED: "' + checkedLbl + '"] ');
        return;
      }

      var groupId = ID_PREFIX + '_' + (++seq);
      var opts = [];
      for (var i = 0; i < allInGroup.length; i++) {
        var r = allInGroup[i];
        seenElements.add(r);
        if (r.disabled || isHidden(r)) continue;
        var optId = groupId + '_' + i;
        r.setAttribute(ATTR, optId);
        var rLabel = getLabelText(r) || clean(r.value) || ('Option ' + (i + 1));
        opts.push({ id: optId, label: rLabel.slice(0, 220) });
      }
      if (opts.length === 0) return;

      var groupLabel = '';
      var fs = el.closest && el.closest('fieldset');
      if (fs) {
        var leg = fs.querySelector('legend');
        if (leg) groupLabel = clean(extractMathAwareText(leg)).slice(0, 140);
      }
      if (!groupLabel) groupLabel = clean(el.getAttribute('aria-label') || name).slice(0, 100);

      var rDesc = { id: groupId, kind: 'radio-group', label: groupLabel || 'Multiple choice', options: opts };
      var prevWrongRadio = '';
      if (checkedEl && radioFeedback === 'incorrect') {
        prevWrongRadio = getLabelText(checkedEl) || clean(checkedEl.value);
        rDesc.previousWrongValue = prevWrongRadio;
      }
      fields.push(rDesc);
      seenRadioGroups.set(key, { answered: false, groupId: groupId });
      out.push(
        ' [[RADIO id="' + groupId + '"' +
        (prevWrongRadio ? ' PREVIOUS_WRONG_ANSWER="' + prevWrongRadio.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT CORRECT CHOICE)' : '') +
        ' options=[' + opts.map(function(o){ return o.id + ': "' + o.label.replace(/"/g, "'") + '"'; }).join(' | ') + ']]] '
      );
    }
  }

  function handleControl(el) {
    if (seenElements.has(el)) return;
    if (el.disabled || el.readOnly) return;
    if (isInsideNavOrSearch(el)) return;

    var tag = el.tagName;
    if (tag === 'INPUT') {
      var type = (el.type || 'text').toLowerCase();
      if (type === 'radio') { handleRadio(el); return; }
      if (type === 'checkbox') {
        seenElements.add(el);
        var cbLabel = getLabelText(el);
        if (isSensitive(el, cbLabel)) return;
        totalControls++;
        if (el.checked) {
          alreadyAnswered++;
          out.push(' [CHECKED: "' + cbLabel + '"] ');
          return;
        }
        var cbId = ID_PREFIX + '_' + (++seq);
        el.setAttribute(ATTR, cbId);
        fields.push({ id: cbId, kind: 'checkbox', label: (cbLabel || 'Checkbox').slice(0, 180) });
        out.push(' [[CHECKBOX id="' + cbId + '" label="' + (cbLabel || 'Checkbox').replace(/"/g, "'").slice(0, 180) + '"]] ');
        return;
      }
      if (['text', 'number', 'email', 'search', 'tel', 'url', 'date', ''].indexOf(type) === -1) return;
      seenElements.add(el);
      var lbl = getLabelText(el);
      if (isSensitive(el, lbl)) return;
      totalControls++;
      var curVal = clean(el.value);
      var inpFeedback = curVal ? detectFieldFeedback(el) : null;
      if (curVal && inpFeedback !== 'incorrect') {
        alreadyAnswered++;
        out.push(inpFeedback === 'correct' ? ' [ALREADY CORRECT: "' + curVal + '"] ' : ' [ALREADY FILLED: "' + curVal + '"] ');
        return;
      }
      var id = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, id);
      var desc = { id: id, kind: 'text', label: (lbl || 'Text input').slice(0, 160) };
      if (el.placeholder) desc.placeholder = clean(el.placeholder).slice(0, 80);
      if (el.maxLength && el.maxLength > 0 && el.maxLength < 10000) desc.maxLength = el.maxLength;
      if (curVal && inpFeedback === 'incorrect') desc.previousWrongValue = curVal;
      fields.push(desc);
      out.push(
        ' [[INPUT id="' + id + '" type="' + type + '"' +
        (desc.placeholder ? ' placeholder="' + desc.placeholder.replace(/"/g, "'") + '"' : '') +
        (desc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + desc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
        ']] '
      );
      return;
    }

    if (tag === 'TEXTAREA') {
      seenElements.add(el);
      var taLbl = getLabelText(el);
      if (isSensitive(el, taLbl)) return;
      totalControls++;
      var taVal = clean(el.value);
      var taFeedback = taVal ? detectFieldFeedback(el) : null;
      if (taVal && taFeedback !== 'incorrect') {
        alreadyAnswered++;
        out.push(taFeedback === 'correct' ? ' [ALREADY CORRECT: "' + taVal.slice(0, 120) + '"] ' : ' [ALREADY FILLED: "' + taVal.slice(0, 120) + '"] ');
        return;
      }
      var taId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, taId);
      var taDesc = { id: taId, kind: 'textarea', label: (taLbl || 'Text area').slice(0, 160) };
      if (taVal && taFeedback === 'incorrect') taDesc.previousWrongValue = taVal.slice(0, 200);
      fields.push(taDesc);
      out.push(
        ' [[TEXTAREA id="' + taId + '"' +
        (taDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + taDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
        ']] '
      );
      return;
    }

    if (tag === 'SELECT') {
      seenElements.add(el);
      var selLbl = getLabelText(el);
      if (isSensitive(el, selLbl)) return;
      totalControls++;
      var selOpts = Array.from(el.options || []).map(function(o, idx) {
        return { id: String(idx), value: o.value, label: clean(o.textContent || o.label || o.value), disabled: o.disabled };
      });
      var selectedOpt = el.selectedIndex >= 0 ? selOpts[el.selectedIndex] : null;
      var isPlaceholder = !selectedOpt || !clean(selectedOpt.value) || PLACEHOLDER_SELECT_RE.test(selectedOpt.label);
      var selFeedback = !isPlaceholder ? detectFieldFeedback(el) : null;
      if (!isPlaceholder && selFeedback !== 'incorrect') {
        alreadyAnswered++;
        out.push(selFeedback === 'correct' ? ' [ALREADY CORRECT: "' + selectedOpt.label + '"] ' : ' [ALREADY SELECTED: "' + selectedOpt.label + '"] ');
        return;
      }
      var validOpts = selOpts.filter(function(o) {
        return !o.disabled && clean(o.label) && !PLACEHOLDER_SELECT_RE.test(o.label);
      }).map(function(o) { return { id: o.value || o.label, label: o.label.slice(0, 180) }; });
      if (validOpts.length === 0) return;

      var selId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, selId);
      var selDesc = { id: selId, kind: 'select', label: (selLbl || 'Dropdown').slice(0, 160), options: validOpts };
      if (!isPlaceholder && selectedOpt && selFeedback === 'incorrect') {
        selDesc.previousWrongValue = selectedOpt.label;
      }
      fields.push(selDesc);
      out.push(
        ' [[SELECT id="' + selId + '"' +
        (selDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + selDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT OPTION)' : '') +
        ' options=[' + validOpts.map(function(o){ return '"' + o.label.replace(/"/g, "'") + '"'; }).join(' | ') + ']]] '
      );
      return;
    }

    if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
      seenElements.add(el);
      var ceLbl = getLabelText(el);
      if (isSensitive(el, ceLbl)) return;
      totalControls++;
      var ceVal = clean(el.innerText || el.textContent);
      if (ceVal) {
        alreadyAnswered++;
        out.push(' [ALREADY FILLED: "' + ceVal.slice(0, 120) + '"] ');
        return;
      }
      var ceId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, ceId);
      fields.push({ id: ceId, kind: 'contenteditable', label: (ceLbl || 'Rich text answer').slice(0, 160) });
      out.push(' [[TEXTAREA id="' + ceId + '"]] ');
      return;
    }
  }

  function walk(node) {
    if (!node) return;
    if (node.nodeType === 3) {
      var t = clean(node.nodeValue);
      if (t) out.push(t + ' ');
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;

    if (node.nodeType === 1) {
      var tag = node.tagName;
      if (IGNORE_TAGS[tag]) return;
      if (isHidden(node)) return;

      // KaTeX / MathJax TeX extraction so equations aren't garbled
      if ((node.classList && node.classList.contains('katex')) || tag === 'MATH') {
        var tex = node.querySelector('annotation[encoding="application/x-tex"]');
        if (tex && clean(tex.textContent)) {
          out.push(' ' + clean(tex.textContent) + ' ');
          return;
        }
      }
      if (node.classList && (node.classList.contains('MathJax') || node.tagName === 'MJX-CONTAINER')) {
        var mml = node.querySelector('mjx-assistive-mml, math');
        if (mml) {
          var mt = clean(extractMathAwareText(mml));
          if (mt) { out.push(' ' + mt + ' '); return; }
        }
      }

      if (tag === 'IMG' || tag === 'CANVAS') {
        var figId = captureFigureElement(node);
        var alt = clean(node.getAttribute('alt') || node.getAttribute('title') || node.getAttribute('aria-label'));
        if (figId) {
          out.push(' [[FIGURE id="' + figId + '"' + (alt ? ' alt="' + alt.replace(/"/g, "'").slice(0, 100) + '"' : '') + ']] ');
        } else if (alt) {
          out.push(' [IMG: ' + alt + '] ');
        }
        return;
      }

      // MathQuill / custom math editor wrappers (common on WebAssign/Pearson/Cengage)
      if (node.classList && node.classList.contains('mq-editable-field')) {
        var mqTa = node.querySelector('textarea');
        if (mqTa && !seenElements.has(mqTa)) {
          seenElements.add(mqTa);
          totalControls++;
          var mqRoot = node.querySelector('.mq-root-block');
          var mqVal = clean(mqRoot ? mqRoot.textContent : '');
          if (mqVal) {
            alreadyAnswered++;
            out.push(' [ALREADY FILLED: "' + mqVal + '"] ');
          } else {
            var mqId = ID_PREFIX + '_' + (++seq);
            mqTa.setAttribute(ATTR, mqId);
            fields.push({ id: mqId, kind: 'text', label: (getLabelText(node) || 'Math input').slice(0, 160) });
            out.push(' [[INPUT id="' + mqId + '" type="math"]] ');
          }
          return;
        }
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable || (node.getAttribute('role') || '').toLowerCase() === 'textbox') {
        handleControl(node);
        return;
      }

      if (tag === 'TD' || tag === 'TH') {
        out.push(' | ');
      } else if (tag === 'SUP') {
        var supTxt = clean(node.textContent);
        if (supTxt && supTxt.length <= 24 && !node.querySelector('input, textarea, select')) {
          if (out.length > 0 && / $/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/ +$/, '');
          out.push('^(' + supTxt + ') ');
          return;
        }
      } else if (tag === 'SUB') {
        var subTxt = clean(node.textContent);
        if (subTxt && subTxt.length <= 24 && !node.querySelector('input, textarea, select')) {
          if (out.length > 0 && / $/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/ +$/, '');
          out.push('_' + subTxt + ' ');
          return;
        }
      } else if (BLOCK_TAGS[tag]) {
        out.push('\\n');
      }

      // Same-origin iframe support
      if (tag === 'IFRAME') {
        try {
          if (node.contentDocument && node.contentDocument.body) {
            out.push('\\n');
            walk(node.contentDocument.body);
            out.push('\\n');
          }
        } catch (e) {}
        return;
      }

      // Open Shadow DOM support
      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }
    }

    var children = node.childNodes;
    for (var i = 0; i < children.length; i++) {
      walk(children[i]);
    }

    if (node.nodeType === 1 && BLOCK_TAGS[node.tagName]) {
      out.push('\\n');
    }
  }

  // Clear old tags before re-scanning so IDs are fresh
  function clearTags(doc) {
    try {
      var prev = doc.querySelectorAll('[' + ATTR + ']');
      for (var i = 0; i < prev.length; i++) prev[i].removeAttribute(ATTR);
      var prevQ = doc.querySelectorAll('[data-af-qsubmit]');
      for (var q = 0; q < prevQ.length; q++) prevQ[q].removeAttribute('data-af-qsubmit');
      var frames = doc.querySelectorAll('iframe');
      for (var j = 0; j < frames.length; j++) {
        try { if (frames[j].contentDocument) clearTags(frames[j].contentDocument); } catch (e) {}
      }
    } catch (e) {}
  }

  clearTags(document);
  walk(document.body || document.documentElement);

  // Detect per-question / per-part submit buttons (e.g. WebAssign "Submit Answer", Pearson "Check Answer")
  // and map each unanswered field to its enclosing question block so Autopilot can submit one-by-one
  // and automatically unlock hidden answer-walled parts!
  var STEP_SUBMIT_RE = /^(submit\\s+(answer|part|question|response|work|solution|this\\s+question|and\\s+continue|&\\s+continue)|check\\s+(answer|my\\s+work|work)|save\\s+(and\\s+continue|&\\s+continue|answer)|grade\\s+question|verify\\s+answer)$/i;
  var FINAL_SUBMIT_RE = /^(submit\\s+(assignment|quiz|exam|test|all|homework|for\\s+grading)|finish\\s*(and|&)\\s*submit|turn\\s+in|submit\\s+all\\s+and\\s+finish)$/i;
  var EXCLUDE_BTN_RE = /reset|clear|cancel|delete|practice|show\\s+answer|view\\s+key|hint|help|ask\\s+your/i;

  var allRoots = [document];
  function collectRootsForSubmit(root) {
    try {
      var els = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (var i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) { allRoots.push(els[i].shadowRoot); collectRootsForSubmit(els[i].shadowRoot); }
        if (els[i].tagName === 'IFRAME') {
          try { if (els[i].contentDocument) { allRoots.push(els[i].contentDocument); collectRootsForSubmit(els[i].contentDocument); } } catch (e) {}
        }
      }
    } catch (e) {}
  }
  collectRootsForSubmit(document);

  var stepBtnEls = [];
  var hasFinalSubmit = false;
  var seenBtns = new WeakSet();
  for (var ri = 0; ri < allRoots.length; ri++) {
    var r = allRoots[ri];
    if (!r.querySelectorAll) continue;
    var btns = r.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]');
    for (var bi = 0; bi < btns.length; bi++) {
      var b = btns[bi];
      if (seenBtns.has(b) || b.disabled || isHidden(b)) continue;
      seenBtns.add(b);
      var bRect = b.getBoundingClientRect ? b.getBoundingClientRect() : { width: 0, height: 0 };
      if (bRect.width < 14 || bRect.height < 12) continue;
      var bTxt = clean(b.innerText || b.value || b.getAttribute('aria-label') || '');
      if (!bTxt || bTxt.length > 56 || EXCLUDE_BTN_RE.test(bTxt)) continue;
      if (FINAL_SUBMIT_RE.test(bTxt)) {
        hasFinalSubmit = true;
        continue;
      }
      if (STEP_SUBMIT_RE.test(bTxt)) {
        stepBtnEls.push({ el: b, label: bTxt });
      }
    }
  }

  // Build map of fieldId -> representative DOM element for fast ancestor containment check
  var fieldRepEl = {};
  for (var fi = 0; fi < fields.length; fi++) {
    var fd = fields[fi];
    var lookupId = (fd.kind === 'radio-group' && fd.options && fd.options.length > 0) ? fd.options[0].id : fd.id;
    for (var rj = 0; rj < allRoots.length; rj++) {
      try {
        var found = allRoots[rj].querySelector && allRoots[rj].querySelector('[' + ATTR + '="' + lookupId + '"]');
        if (found) { fieldRepEl[fd.id] = found; break; }
      } catch (e) {}
    }
  }

  var stepSubmitGroups = [];
  if (stepBtnEls.length > 0) {
    for (var si = 0; si < stepBtnEls.length; si++) {
      var sb = stepBtnEls[si];
      var gid = 'Q' + (si + 1);
      sb.el.setAttribute('data-af-qsubmit', gid);

      // Walk up to find the largest container around this button that does NOT swallow another step submit button
      var box = sb.el.parentElement;
      var bestBox = null;
      while (box && box !== sb.el.ownerDocument.body && box !== sb.el.ownerDocument.documentElement) {
        var containsOther = false;
        for (var oj = 0; oj < stepBtnEls.length; oj++) {
          if (oj !== si && box.contains(stepBtnEls[oj].el)) { containsOther = true; break; }
        }
        if (containsOther) break;
        if (box.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"]')) {
          bestBox = box;
        }
        box = box.parentElement;
      }
      if (!bestBox && stepBtnEls.length === 1) {
        bestBox = sb.el.closest('form, main') || sb.el.ownerDocument.body;
      }

      var groupFieldIds = [];
      var groupIncorrectIds = [];
      if (bestBox) {
        for (var fk = 0; fk < fields.length; fk++) {
          var fObj = fields[fk];
          if (fObj.qGroup) continue;
          var rep = fieldRepEl[fObj.id];
          if (rep && bestBox.contains(rep)) {
            fObj.qGroup = gid;
            if (fObj.previousWrongValue) {
              groupIncorrectIds.push(fObj.id);
            } else {
              groupFieldIds.push(fObj.id);
            }
          }
        }
      }

      var heading = '';
      var filledInputCount = 0;
      var submissionState = 'unknown';
      var remainingAttempts = null;
      if (bestBox) {
        var hEl = bestBox.querySelector('h1, h2, h3, h4, legend, [class*="question-number" i], [class*="qnum" i], [class*="header" i]');
        if (hEl) heading = clean(hEl.innerText || hEl.textContent).slice(0, 60);
        if (!heading) {
          var firstLine = String(bestBox.innerText || '').split(/\\r?\\n/).map(clean).find(function(l) { return l.length >= 3; }) || '';
          heading = firstLine.slice(0, 48);
        }

        // Count already-filled (e.g. Review-mode autosaved) controls inside this question block
        var boxControls = bestBox.querySelectorAll('input, textarea, select, [contenteditable="true"]');
        var countedRadios = {};
        for (var ci = 0; ci < boxControls.length; ci++) {
          var ctrl = boxControls[ci];
          if (ctrl.disabled || isHidden(ctrl)) continue;
          if (ctrl.tagName === 'INPUT') {
            var ct = (ctrl.type || 'text').toLowerCase();
            if (ct === 'hidden' || ct === 'submit' || ct === 'button' || ct === 'reset' || ct === 'image' || ct === 'file' || ct === 'password') continue;
            if (ct === 'radio') {
              var rn = ctrl.name || ('r' + ci);
              if (ctrl.checked && !countedRadios[rn]) { countedRadios[rn] = true; filledInputCount++; }
            } else if (ct === 'checkbox') {
              if (ctrl.checked) filledInputCount++;
            } else if (clean(ctrl.value)) {
              filledInputCount++;
            }
          } else if (ctrl.tagName === 'TEXTAREA') {
            if (clean(ctrl.value)) filledInputCount++;
          } else if (ctrl.tagName === 'SELECT') {
            var sOpt = ctrl.selectedIndex >= 0 ? ctrl.options[ctrl.selectedIndex] : null;
            if (sOpt && clean(sOpt.value) && !PLACEHOLDER_SELECT_RE.test(clean(sOpt.textContent || sOpt.value))) {
              filledInputCount++;
            }
          } else if (ctrl.isContentEditable && clean(ctrl.innerText || ctrl.textContent)) {
            filledInputCount++;
          }
        }

        // Determine universally whether this question block is NOT YET SUBMITTED vs ALREADY SUBMITTED/GRADED
        var boxText = clean(bestBox.innerText || bestBox.textContent || '');
        var hasBlankDashScore = /\\[\\s*[\\u2013\\u2014\\-]+\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:points?|pts?)\\s*\\]/i.test(boxText) ||
          /\\b0\\s*(?:of|\\/)\\s*\\d+\\s*submissions?\\s*used\\b/i.test(boxText) ||
          /\\b(not\\s+submitted|unsubmitted|saved\\s+only|not\\s+yet\\s+graded)\\b/i.test(boxText);
        var hasNumericScore = /\\[\\s*\\d+(?:\\.\\d+)?\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:points?|pts?)\\s*\\]/i.test(boxText) ||
          /\\b[1-9]\\d*\\s*(?:of|\\/)\\s*\\d+\\s*submissions?\\s*used\\b/i.test(boxText) ||
          /\\b(already\\s+submitted|graded|score:\\s*\\d)/i.test(boxText);

        // Parse remaining submission attempts when displayed (e.g. "2 of 5 submissions used" -> 3, "4 attempts remaining" -> 4)
        var usedOfMatch = boxText.match(/\\b(\\d+)\\s*(?:of|\\/)\\s*(\\d+)\\s*(?:submissions?|attempts?)\\s*used\\b/i);
        var remMatch = boxText.match(/\\b(\\d+)\\s*(?:submissions?|attempts?)\\s*(?:remaining|left)\\b/i);
        if (usedOfMatch) {
          remainingAttempts = Math.max(0, Number(usedOfMatch[2]) - Number(usedOfMatch[1]));
        } else if (remMatch) {
          remainingAttempts = Math.max(0, Number(remMatch[1]));
        } else if (/\\b(final\\s+attempt|last\\s+attempt|last\\s+submission)\\b/i.test(boxText)) {
          remainingAttempts = 1;
        }

        // Only count VISIBLE grade icons (WebAssign and other LMSs often keep hidden template grade icons in the DOM!)
        var gradeEls = bestBox.querySelectorAll(
          'img[alt*="correct" i], img[alt*="incorrect" i], [aria-label*="correct" i], [aria-label*="incorrect" i], [title*="correct" i], [title*="incorrect" i], [class*="correct-icon" i], [class*="incorrect-icon" i], [class*="mark-correct" i], [class*="mark-incorrect" i], [class*="icon-correct" i], [class*="icon-incorrect" i]'
        );
        var hasVisibleGradeIcon = false;
        for (var gi = 0; gi < gradeEls.length; gi++) {
          var gEl = gradeEls[gi];
          if (isHidden(gEl)) continue;
          var gRect = gEl.getBoundingClientRect ? gEl.getBoundingClientRect() : { width: 0, height: 0 };
          if (gRect.width >= 6 && gRect.height >= 6) {
            hasVisibleGradeIcon = true;
            break;
          }
        }

        // An explicit blank-dash score like "[– / 5 Points]" ALWAYS means unsubmitted, even if hidden template icons exist
        if (hasBlankDashScore) {
          submissionState = 'unsubmitted';
        } else if (hasNumericScore || hasVisibleGradeIcon) {
          submissionState = 'submitted';
        }
      }
      stepSubmitGroups.push({
        groupId: gid,
        label: sb.label,
        heading: heading || ('Question ' + (si + 1)),
        unansweredFieldIds: groupFieldIds,
        incorrectFieldIds: groupIncorrectIds,
        filledInputCount: filledInputCount,
        submissionState: submissionState,
        remainingAttempts: remainingAttempts
      });
    }
  }

  var text = out.join('')
    .replace(/[ \\t]+\\n/g, '\\n')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim();

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    documentText: text,
    fields: fields,
    figures: figures,
    totalControlsOnPage: totalControls,
    alreadyAnsweredCount: alreadyAnswered,
    stepSubmitGroups: stepSubmitGroups,
    hasFinalSubmit: hasFinalSubmit
  });
})()`
}

/**
 * Applies Gemini's answers directly to the tagged DOM elements inside the locked tab,
 * using React/Vue/Angular-safe native setters + event dispatching, and verifies each
 * change by reading the DOM back.
 */
export function buildFillerScript(answers: DomAnswerAction[]): string {
  const payloadJson = JSON.stringify(answers).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  var ATTR = 'data-af-id';
  var ACTIONS = ${payloadJson};
  var filled = [];
  var failed = [];

  function norm(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim().toLowerCase();
  }

  function findById(root, id) {
    var sel = '[' + ATTR + '="' + id.replace(/"/g, '\\\\"') + '"]';
    var found = root.querySelector ? root.querySelector(sel) : null;
    if (found) return found;
    // Search open shadow roots
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) {
        var sr = findById(el.shadowRoot, id);
        if (sr) return sr;
      }
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            var fr = findById(el.contentDocument, id);
            if (fr) return fr;
          }
        } catch (e) {}
      }
    }
    return null;
  }

  function setNativeValue(el, value) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var proto = el.tagName === 'TEXTAREA'
      ? win.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  function fireEvents(el, types) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    for (var i = 0; i < types.length; i++) {
      var t = types[i];
      var ev;
      if (t === 'keydown' || t === 'keypress' || t === 'keyup') {
        ev = typeof win.KeyboardEvent === 'function'
          ? new win.KeyboardEvent(t, { bubbles: true, cancelable: true, key: '0' })
          : new win.Event(t, { bubbles: true, cancelable: true });
      } else if (t === 'input' && typeof win.InputEvent === 'function') {
        ev = new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' });
      } else {
        ev = new win.Event(t, { bubbles: true, cancelable: true });
      }
      el.dispatchEvent(ev);
    }
  }
  function fireMouse(el, type) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var ev = typeof win.MouseEvent === 'function'
      ? new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win })
      : new win.Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }
  function writeChoiceControl(el) {
    el.focus && el.focus();
    fireMouse(el, 'pointerdown');
    fireMouse(el, 'mousedown');
    fireMouse(el, 'pointerup');
    fireMouse(el, 'mouseup');
    if (!el.checked) {
      el.click();
      if (!el.checked) {
        el.checked = true;
      }
    }
    fireEvents(el, ['input', 'change', 'focusout', 'blur']);
    if (el.form) {
      try { fireEvents(el.form, ['change']); } catch (e) {}
    }
  }
  function writeTextControl(el, value, isFinal) {
    el.focus && el.focus();
    if (isFinal) {
      try { el.click && el.click(); } catch (e) {}
      try { if (typeof el.select === 'function') el.select(); } catch (e) {}
      var usedExec = false;
      try {
        if (el.ownerDocument && typeof el.ownerDocument.execCommand === 'function') {
          usedExec = el.ownerDocument.execCommand('insertText', false, value);
        }
      } catch (e) {}
      if (!usedExec || String(el.value || '') !== String(value)) {
        setNativeValue(el, value);
      }
      fireEvents(el, ['keydown', 'keypress', 'input', 'keyup', 'change', 'focusout', 'blur']);
    } else {
      setNativeValue(el, value);
      fireEvents(el, ['keydown', 'input', 'keyup']);
    }
  }

  for (var i = 0; i < ACTIONS.length; i++) {
    var item = ACTIONS[i];
    if (!item || item.action === 'skip') continue;

    // For radio groups, Gemini returns the chosen option id in item.value (e.g. "af_5_2" or "f1_af_5_2")
    var targetId = item.action === 'check' && item.value && /^(?:[a-zA-Z0-9]+_)?af_\\d+_\\d+$/.test(item.value)
      ? item.value
      : item.id;

    var el = findById(document, targetId);
    if (!el) {
      failed.push({ id: item.id, reason: 'Element not found in DOM' });
      continue;
    }

    try {
      var tag = el.tagName;

      if (tag === 'SELECT') {
        var targetNorm = norm(item.value);
        var opts = Array.from(el.options || []);
        var match =
          opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
          opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
          opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
        if (!match) {
          failed.push({ id: item.id, reason: 'Option "' + item.value + '" not found in dropdown' });
          continue;
        }
        setNativeValue(el, match.value);
        el.selectedIndex = opts.indexOf(match);
        fireEvents(el, ['input', 'change', 'blur']);
        if (el.value === match.value) {
          filled.push({ id: item.id, label: item.id, value: (match.textContent || match.value).trim() });
        } else {
          failed.push({ id: item.id, reason: 'Dropdown value did not persist' });
        }
        continue;
      }

      if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
        if (!el.checked) {
          el.click();
          if (!el.checked) {
            el.checked = true;
            fireEvents(el, ['input', 'change']);
          }
        }
        if (el.checked) {
          filled.push({ id: item.id, label: item.id, value: item.value || 'checked' });
        } else {
          failed.push({ id: item.id, reason: 'Radio/checkbox did not stay checked' });
        }
        continue;
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        el.focus && el.focus();
        setNativeValue(el, item.value);
        fireEvents(el, ['input', 'change', 'blur']);
        if (norm(el.value) === norm(item.value) || String(el.value).length > 0) {
          filled.push({ id: item.id, label: item.id, value: String(el.value) });
        } else {
          failed.push({ id: item.id, reason: 'Input value did not persist' });
        }
        continue;
      }

      if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
        el.focus && el.focus();
        el.textContent = item.value;
        fireEvents(el, ['input', 'change', 'blur']);
        if (norm(el.textContent).length > 0) {
          filled.push({ id: item.id, label: item.id, value: item.value });
        } else {
          failed.push({ id: item.id, reason: 'Rich text box remained empty' });
        }
        continue;
      }

      failed.push({ id: item.id, reason: 'Unsupported element type: ' + tag });
    } catch (e) {
      failed.push({ id: item.id, reason: String(e && e.message || e) });
    }
  }

  return JSON.stringify({ filled: filled, failed: failed });
})()`
}

/**
 * Shared helper snippet for locating tagged elements (including Shadow DOM & same-origin iframes),
 * applying React/Vue/Angular-safe native values, and rendering a clean blue -> emerald highlight glow.
 */
function buildVisualHelpers(visual: DomVisualConfig = DEFAULT_VISUAL): string {
  const rgb = ACCENT_RGB[visual.accent] || ACCENT_RGB.blue
  const cfg = JSON.stringify({
    speed: visual.speed,
    showGlow: visual.showGlow,
    scrollToField: visual.scrollToField,
    rgb
  })

  return `
  var ATTR = 'data-af-id';
  var VIS = ${cfg};
  function norm(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim().toLowerCase();
  }
  function findById(root, id) {
    var sel = '[' + ATTR + '="' + id.replace(/"/g, '\\\\"') + '"]';
    var found = root.querySelector ? root.querySelector(sel) : null;
    if (found) return found;
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) { var sr = findById(el.shadowRoot, id); if (sr) return sr; }
      if (el.tagName === 'IFRAME') {
        try { if (el.contentDocument) { var fr = findById(el.contentDocument, id); if (fr) return fr; } } catch (e) {}
      }
    }
    return null;
  }
  function setNativeValue(el, value) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var proto = el.tagName === 'TEXTAREA'
      ? win.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') desc.set.call(el, value);
    else el.value = value;
  }
  function fireEvents(el, types) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    for (var i = 0; i < types.length; i++) {
      var t = types[i];
      var ev;
      if (t === 'keydown' || t === 'keypress' || t === 'keyup') {
        ev = typeof win.KeyboardEvent === 'function'
          ? new win.KeyboardEvent(t, { bubbles: true, cancelable: true, key: '0' })
          : new win.Event(t, { bubbles: true, cancelable: true });
      } else if (t === 'input' && typeof win.InputEvent === 'function') {
        ev = new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' });
      } else {
        ev = new win.Event(t, { bubbles: true, cancelable: true });
      }
      el.dispatchEvent(ev);
    }
  }
  function fireMouse(el, type) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var ev = typeof win.MouseEvent === 'function'
      ? new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win })
      : new win.Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }
  function writeChoiceControl(el) {
    el.focus && el.focus();
    fireMouse(el, 'pointerdown');
    fireMouse(el, 'mousedown');
    fireMouse(el, 'pointerup');
    fireMouse(el, 'mouseup');
    if (!el.checked) {
      el.click();
      if (!el.checked) {
        el.checked = true;
      }
    }
    fireEvents(el, ['input', 'change', 'focusout', 'blur']);
    if (el.form) {
      try { fireEvents(el.form, ['change']); } catch (e) {}
    }
  }
  function writeTextControl(el, value, isFinal) {
    el.focus && el.focus();
    if (isFinal) {
      try { el.click && el.click(); } catch (e) {}
      try { if (typeof el.select === 'function') el.select(); } catch (e) {}
      var usedExec = false;
      try {
        if (el.ownerDocument && typeof el.ownerDocument.execCommand === 'function') {
          usedExec = el.ownerDocument.execCommand('insertText', false, value);
        }
      } catch (e) {}
      if (!usedExec || String(el.value || '') !== String(value)) {
        setNativeValue(el, value);
      }
      fireEvents(el, ['keydown', 'keypress', 'input', 'keyup', 'change', 'focusout', 'blur']);
    } else {
      setNativeValue(el, value);
      fireEvents(el, ['keydown', 'input', 'keyup']);
    }
  }
  function getHighlightTarget(el) {
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      var lbl = el.closest && el.closest('label');
      if (lbl) return lbl;
    }
    if (el.closest) {
      var mq = el.closest('.mq-editable-field');
      if (mq) return mq;
    }
    return el;
  }
  function beginGlow(el) {
    var box = getHighlightTarget(el);
    var saved = {
      box: box,
      active: VIS.showGlow,
      transition: box.style.transition,
      boxShadow: box.style.boxShadow,
      borderRadius: box.style.borderRadius,
      backgroundColor: box.style.backgroundColor
    };
    if (VIS.showGlow) {
      box.style.transition = 'box-shadow 180ms ease, background-color 180ms ease';
      if (!box.style.borderRadius) box.style.borderRadius = '6px';
      box.style.boxShadow = '0 0 0 3px rgba(' + VIS.rgb + ', 0.58)';
      box.style.backgroundColor = 'rgba(' + VIS.rgb + ', 0.09)';
    }
    if (VIS.scrollToField) {
      try {
        box.scrollIntoView({ behavior: VIS.speed === 'instant' ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
      } catch (e) {}
    }
    return saved;
  }
  function finishGlow(saved, ok) {
    if (!saved.active) return;
    var box = saved.box;
    box.style.boxShadow = ok
      ? '0 0 0 3px rgba(62, 207, 142, 0.65)'
      : '0 0 0 3px rgba(242, 85, 90, 0.65)';
    box.style.backgroundColor = ok
      ? 'rgba(62, 207, 142, 0.12)'
      : 'rgba(242, 85, 90, 0.10)';
    setTimeout(function() {
      box.style.boxShadow = saved.boxShadow;
      box.style.backgroundColor = saved.backgroundColor;
      setTimeout(function() {
        box.style.transition = saved.transition;
        box.style.borderRadius = saved.borderRadius;
      }, 200);
    }, VIS.speed === 'fast' ? 220 : 340);
  }
  function resolveTargetId(item) {
    return item.action === 'check' && item.value && /^(?:[a-zA-Z0-9]+_)?af_\\d+_\\d+$/.test(item.value)
      ? item.value
      : item.id;
  }
  function computeTypePlan(text) {
    var chars = Array.from(String(text || ''));
    var len = chars.length;
    if (VIS.speed === 'instant') return { chars: chars, chunkSize: Math.max(1, len), stepMs: 0, leadMs: 0, tailMs: 20 };
    if (VIS.speed === 'fast') {
      if (len <= 16) return { chars: chars, chunkSize: 2, stepMs: 14, leadMs: 65, tailMs: 70 };
      return { chars: chars, chunkSize: Math.max(3, Math.ceil(len / 22)), stepMs: 12, leadMs: 65, tailMs: 70 };
    }
    if (len <= 14) return { chars: chars, chunkSize: 1, stepMs: 28, leadMs: 135, tailMs: 140 };
    if (len <= 45) return { chars: chars, chunkSize: 2, stepMs: 22, leadMs: 135, tailMs: 140 };
    var stepMs = 18;
    var chunkSize = Math.max(2, Math.ceil(len / 48));
    return { chars: chars, chunkSize: chunkSize, stepMs: stepMs, leadMs: 135, tailMs: 140 };
  }
`
}

/**
 * Async in-page animated single-field filler for Electron's built-in AutoFill Browser
 * (where executeJavaScript natively awaits the returned Promise).
 */
export function buildSingleFieldAsyncScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  const itemJson = JSON.stringify(answer).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(async function(){
  ${buildVisualHelpers(visual)}
  function wait(ms) { return ms > 0 ? new Promise(function(r) { setTimeout(r, ms); }) : Promise.resolve(); }

  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found in DOM' });

  var leadMs = VIS.speed === 'instant' ? 0 : (VIS.speed === 'fast' ? 65 : 140);
  var tailMs = VIS.speed === 'instant' ? 20 : (VIS.speed === 'fast' ? 75 : 160);
  var saved = beginGlow(el);
  await wait(leadMs);

  try {
    var tag = el.tagName;

    if (tag === 'SELECT') {
      var targetNorm = norm(item.value);
      var opts = Array.from(el.options || []);
      var match =
        opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
      if (!match) {
        finishGlow(saved, false);
        return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Option not found in dropdown' });
      }
      el.focus && el.focus();
      fireMouse(el, 'mousedown');
      setNativeValue(el, match.value);
      el.selectedIndex = opts.indexOf(match);
      fireEvents(el, ['input', 'change', 'focusout', 'blur']);
      if (el.form) {
        try { fireEvents(el.form, ['change']); } catch (e) {}
      }
      var selOk = el.value === match.value;
      finishGlow(saved, selOk);
      await wait(tailMs);
      return JSON.stringify({
        ok: selOk,
        id: item.id,
        value: selOk ? (match.textContent || match.value).trim() : '',
        reason: selOk ? undefined : 'Dropdown value did not persist'
      });
    }

    if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      writeChoiceControl(el);
      var chkOk = Boolean(el.checked);
      finishGlow(saved, chkOk);
      await wait(tailMs);
      return JSON.stringify({
        ok: chkOk,
        id: item.id,
        value: chkOk ? (item.value || 'checked') : '',
        reason: chkOk ? undefined : 'Radio/checkbox did not stay checked'
      });
    }

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      el.focus && el.focus();
      var plan = computeTypePlan(item.value);
      if (plan.stepMs > 0) {
        var built = '';
        for (var i = 0; i < plan.chars.length; i += plan.chunkSize) {
          built += plan.chars.slice(i, i + plan.chunkSize).join('');
          writeTextControl(el, built, false);
          await wait(plan.stepMs);
        }
      }
      writeTextControl(el, item.value, true);
      var inpOk = norm(el.value) === norm(item.value) || String(el.value).length > 0;
      finishGlow(saved, inpOk);
      await wait(plan.tailMs);
      return JSON.stringify({
        ok: inpOk,
        id: item.id,
        value: String(el.value || ''),
        reason: inpOk ? undefined : 'Input value did not persist'
      });
    }

    if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
      el.focus && el.focus();
      var cePlan = computeTypePlan(item.value);
      if (cePlan.stepMs > 0) {
        var ceBuilt = '';
        for (var j = 0; j < cePlan.chars.length; j += cePlan.chunkSize) {
          ceBuilt += cePlan.chars.slice(j, j + cePlan.chunkSize).join('');
          el.textContent = ceBuilt;
          fireEvents(el, ['input']);
          await wait(cePlan.stepMs);
        }
      }
      el.textContent = item.value;
      fireEvents(el, ['input', 'change', 'blur']);
      var ceOk = norm(el.textContent).length > 0;
      finishGlow(saved, ceOk);
      await wait(cePlan.tailMs);
      return JSON.stringify({
        ok: ceOk,
        id: item.id,
        value: String(el.textContent || ''),
        reason: ceOk ? undefined : 'Rich text box remained empty'
      });
    }

    finishGlow(saved, false);
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Unsupported element type: ' + tag });
  } catch (e) {
    finishGlow(saved, false);
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: String(e && e.message || e) });
  }
})()`
}

/**
 * Synchronous starter script for external macOS Chrome/Safari (AppleScript doesn't await Promises).
 * Schedules the smooth glow + character-by-character typing inside the page and returns the exact
 * animation duration in ms so Node waits and then calls buildSingleFieldVerifyScript.
 */
export function buildSingleFieldAnimateStartScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  const itemJson = JSON.stringify(answer).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  ${buildVisualHelpers(visual)}
  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, reason: 'Element not found in DOM' });

  var saved = beginGlow(el);
  var tag = el.tagName;
  var leadMs = VIS.speed === 'instant' ? 0 : (VIS.speed === 'fast' ? 60 : 120);
  var quickTotal = VIS.speed === 'instant' ? 60 : (VIS.speed === 'fast' ? 150 : 280);

  if (tag === 'SELECT') {
    var applySel = function() {
      var targetNorm = norm(item.value);
      var opts = Array.from(el.options || []);
      var match =
        opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
      if (match) {
        el.focus && el.focus();
        fireMouse(el, 'mousedown');
        setNativeValue(el, match.value);
        el.selectedIndex = opts.indexOf(match);
        fireEvents(el, ['input', 'change', 'focusout', 'blur']);
        if (el.form) {
          try { fireEvents(el.form, ['change']); } catch (e) {}
        }
        finishGlow(saved, el.value === match.value);
      } else {
        finishGlow(saved, false);
      }
    };
    if (leadMs === 0) applySel();
    else setTimeout(applySel, leadMs);
    return JSON.stringify({ ok: true, durationMs: quickTotal });
  }

  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    var applyChk = function() {
      writeChoiceControl(el);
      finishGlow(saved, Boolean(el.checked));
    };
    if (leadMs === 0) applyChk();
    else setTimeout(applyChk, leadMs);
    return JSON.stringify({ ok: true, durationMs: quickTotal });
  }

  if (tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
    var plan = computeTypePlan(item.value);
    var isCE = tag !== 'INPUT' && tag !== 'TEXTAREA';
    if (plan.stepMs === 0) {
      el.focus && el.focus();
      if (isCE) {
        el.textContent = item.value;
        fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur']);
      } else {
        writeTextControl(el, item.value, true);
      }
      var okInst = isCE ? norm(el.textContent).length > 0 : (norm(el.value) === norm(item.value) || String(el.value).length > 0);
      finishGlow(saved, okInst);
      return JSON.stringify({ ok: true, durationMs: 60 });
    }

    var idx = 0;
    var built = '';
    var totalSteps = Math.max(1, Math.ceil(plan.chars.length / plan.chunkSize));
    var totalMs = plan.leadMs + totalSteps * plan.stepMs + plan.tailMs;

    setTimeout(function() {
      el.focus && el.focus();
      var timer = setInterval(function() {
        built += plan.chars.slice(idx, idx + plan.chunkSize).join('');
        idx += plan.chunkSize;
        if (isCE) {
          el.textContent = built;
          fireEvents(el, ['input']);
        } else {
          writeTextControl(el, built, false);
        }

        if (idx >= plan.chars.length) {
          clearInterval(timer);
          if (isCE) {
            el.textContent = item.value;
            fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur']);
          } else {
            writeTextControl(el, item.value, true);
          }
          var ok = isCE ? norm(el.textContent).length > 0 : (norm(el.value) === norm(item.value) || String(el.value).length > 0);
          finishGlow(saved, ok);
        }
      }, plan.stepMs);
    }, plan.leadMs);

    return JSON.stringify({ ok: true, durationMs: totalMs });
  }

  finishGlow(saved, false);
  return JSON.stringify({ ok: false, reason: 'Unsupported element type: ' + tag });
})()`
}

export function buildSingleFieldVerifyScript(answer: DomAnswerAction): string {
  const itemJson = JSON.stringify(answer).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  ${buildVisualHelpers(DEFAULT_VISUAL)}
  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found' });
  var tag = el.tagName;
  if (tag === 'SELECT') {
    var sel = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    var ok = Boolean(sel && sel.value);
    return JSON.stringify({ ok: ok, id: item.id, value: ok ? (sel.textContent || sel.value).trim() : '', reason: ok ? undefined : 'Dropdown not selected' });
  }
  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    var cOk = Boolean(el.checked);
    return JSON.stringify({ ok: cOk, id: item.id, value: cOk ? (item.value || 'checked') : '', reason: cOk ? undefined : 'Did not stay checked' });
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    var iOk = String(el.value || '').trim().length > 0;
    return JSON.stringify({ ok: iOk, id: item.id, value: String(el.value || ''), reason: iOk ? undefined : 'Input remained empty' });
  }
  var txt = String(el.textContent || '').trim();
  return JSON.stringify({ ok: txt.length > 0, id: item.id, value: txt, reason: txt.length > 0 ? undefined : 'Box remained empty' });
})()`
}

