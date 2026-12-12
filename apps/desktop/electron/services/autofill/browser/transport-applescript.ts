import { execFile } from 'child_process'
import { promisify } from 'util'
import { isEvalMode } from '../eval/eval-mode'
import { isMockBrowserEnabled, mockBrowser } from '../mock-browser'
import {
  buildClickNavElementScript,
  buildPortalScoutScript,
  buildUniversalActionMapScript
} from '../portal/page-scripts'
import type { PortalScoutSnapshot, UniversalActionMap } from '../portal/types'
import type { BrowserEngine, BrowserTabTarget, DomCaptureOutcome } from './types'
import {
  buildUnsavedAppWorkScript,
  classifyFrozenTab,
  clearFrozenTab,
  frozenTabTitle,
  isScriptTimeout,
  markTabFrozen,
  notifyUnsavedWorkProtected,
  PageDialogBlockedError,
  tabKey,
  UnsavedAppWorkError
} from './page-dialog'

const execFileAsync = promisify(execFile)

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
  // eval seam (docs/quality/process.md §0): an offline eval run never drives the real browser
  if (isEvalMode()) throw new Error('AppleScript is disabled during an offline eval run')
  const { stdout } = await execFileAsync('osascript', ['-e', script], {
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024
  })
  return stdout.trim()
}

/**
 * Find the active supported browser tab. Prefers the frontmost app if it is a supported browser;
 * otherwise checks running supported browsers in priority order (handles the case where AutoFill
 * Desk itself was focused right before the hotkey fired).
 */
export async function detectActiveBrowserTab(): Promise<BrowserTabTarget | null> {
  if (isMockBrowserEnabled()) return mockBrowser.getTarget()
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
export async function executeInLockedTab(target: BrowserTabTarget, jsSource: string): Promise<string> {
  if (isMockBrowserEnabled()) return mockBrowser.execute(jsSource)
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

  const key = tabKey(target)
  const frozen = frozenTabTitle(key)
  if (frozen !== null) throw new PageDialogBlockedError(frozen || target.title)
  try {
    const out = await runAppleScript(script, 15_000)
    clearFrozenTab(key)
    return out
  } catch (err) {
    if (!isScriptTimeout(err)) throw err
    // A timeout: is the page frozen by a pop-up ("Leave site?", alert/confirm)? (browser/page-dialog.ts)
    const probe = await probeFrozenTab(target)
    if (classifyFrozenTab(probe) === 'dialog') {
      markTabFrozen(key, probe.title || target.title)
      throw new PageDialogBlockedError(probe.title || target.title)
    }
    throw err
  }
}

/** Two quick probes after a script timeout: a plain property query, then a one-line script. */
async function probeFrozenTab(
  target: BrowserTabTarget
): Promise<{ propertyAnswered: boolean; scriptAnswered: boolean; title: string }> {
  const safeApp = escapeAppleScriptString(target.appName)
  const tabRef =
    target.engine === 'chromium'
      ? `first tab of (first window whose id is ${target.windowId}) whose id is ${target.tabId}`
      : `tab ${target.tabId} of (first window whose id is ${target.windowId})`
  let title = ''
  let propertyAnswered = false
  try {
    title = await runAppleScript(
      `tell application "${safeApp}" to get ${target.engine === 'chromium' ? 'title' : 'name'} of ${tabRef}`,
      3000
    )
    propertyAnswered = true
  } catch {
    propertyAnswered = false
  }
  if (!propertyAnswered) return { propertyAnswered, scriptAnswered: false, title }
  let scriptAnswered = false
  try {
    await runAppleScript(
      target.engine === 'chromium'
        ? `tell application "${safeApp}" to execute ${tabRef} javascript "1"`
        : `tell application "${safeApp}" to do JavaScript "1" in ${tabRef}`,
      4000
    )
    scriptAnswered = true
  } catch {
    scriptAnswered = false
  }
  return { propertyAnswered, scriptAnswered, title }
}

/** Boxes the app filled that still hold unsaved text in this tab (0 when unknown). */
export async function countUnsavedAppWork(target: BrowserTabTarget): Promise<number> {
  try {
    const raw = await executeInLockedTab(target, buildUnsavedAppWorkScript())
    const n = Number(raw)
    return Number.isFinite(n) ? n : 0
  } catch (err) {
    if (err instanceof PageDialogBlockedError) throw err
    return 0
  }
}

export function classifyAppleScriptError(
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
  timeoutMs = 18_000,
  /**
   * When the tab holds text AutoFill filled and the student hasn't sent: open the destination in a
   * new tab (default, the filled page stays as it is) or skip the navigation ('skip' → null).
   */
  onUnsavedWork: 'new-tab' | 'skip' = 'new-tab'
): Promise<BrowserTabTarget | null> {
  if (isMockBrowserEnabled()) return mockBrowser.navigate(url, signal, timeoutMs)
  if (process.platform !== 'darwin' || signal.aborted) return null
  const safeApp = escapeAppleScriptString(target.appName)
  const safeUrl = escapeAppleScriptString(url)

  // Never navigate away from text the app filled and the student hasn't sent yet: the page would
  // discard it or freeze on a "Leave site?" pop-up (browser/page-dialog.ts)
  const unsaved = await countUnsavedAppWork(target)
  if (unsaved > 0) {
    if (onUnsavedWork === 'skip') {
      notifyUnsavedWorkProtected({ tabTitle: target.title, writtenCount: unsaved, action: 'skipped' })
      return null
    }
    const fresh = await openNewBrowserTab(target, url, signal, timeoutMs)
    if (!fresh) throw new UnsavedAppWorkError(target.title, unsaved)
    notifyUnsavedWorkProtected({ tabTitle: target.title, writtenCount: unsaved, action: 'new-tab' })
    return fresh
  }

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
    } catch (err) {
      // A pop-up froze the page (e.g. the site's own "Leave site?"): stop, don't poll until the deadline
      if (err instanceof PageDialogBlockedError) throw err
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


export async function listBrowserWindowTabs(
  appName: string,
  engine: BrowserEngine,
  windowId?: string
): Promise<BrowserTabTarget[]> {
  if (isMockBrowserEnabled()) {
    const t = mockBrowser.getTarget()
    return t ? [t] : []
  }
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

  // Never hijack an external platform launch with a stale logged-out, sign-in, or error tab
  const isStaleAuthTab = (t: BrowserTabTarget): boolean =>
    /\/(logout|logged[-_]?out|signout|sign[-_]?out|login|signin|sign[-_]?in|session[-_]?expired)\b/i.test(
      t.url
    ) || /\b(logout|logged out|signed out|sign in|log in|session expired)\b/i.test(t.title || '')

  const usableTabs = tabs.filter((t) => !isStaleAuthTab(t))
  if (usableTabs.length === 0) return null

  // Prefer exact non-portal hostname match first
  if (targetHost && targetHost !== excluded) {
    const hostHit = usableTabs.find((t) => {
      const h = getHost(t.url)
      return h && (h === targetHost || h.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${h}`))
    })
    if (hostHit) return hostHit
  }

  // Otherwise match by distinctive platform keywords from workLabel (e.g. "webassign", "cengage", "gradescope")
  if (keywords.length > 0) {
    const kwHit = usableTabs.find((t) => {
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
  timeoutMs = 16_000
): Promise<BrowserTabTarget> {
  const deadline = Date.now() + timeoutMs
  let stableUrl = ''
  let stableTextLen = 0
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
      }, 500)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) return target
    try {
      const stateRaw = await executeInLockedTab(
        target,
        `(function(){
  var bodyTxt = (document.body && document.body.innerText ? document.body.innerText : '').trim();
  var hasAutoForm = !!document.querySelector('input[name="SAMLResponse"], input[name="id_token"], input[name="oauth_signature"], input[name="lti_message_type"]');
  var hasBusy = !!document.querySelector('[aria-busy="true"], [role="progressbar"]');
  var looksLoading = bodyTxt.length < 320 && /^(?:\\s*(?:loading|redirecting|launching|please wait|signing in|authenticating|one moment|connecting)[\\.…!\\s]*)+$/i.test(bodyTxt);
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: bodyTxt.length,
    hasAutoForm: hasAutoForm,
    isLoading: hasBusy && bodyTxt.length < 320 || looksLoading
  });
})()`
      )
      const parsed = JSON.parse(stateRaw) as {
        ready?: string
        url?: string
        title?: string
        textLen?: number
        hasAutoForm?: boolean
        isLoading?: boolean
      }
      const curUrl = parsed.url || ''
      const textLen = parsed.textLen ?? 0
      const isIntermediateLti =
        Boolean(parsed.hasAutoForm) ||
        /launchlti|lti\/launch|lti13|quicklink\.d2l|sso\/redirect|saml|\/wa-auth\/|\/oidc\/|\/oauth2?\/authorize|\/idp\/|\/auth\/callback/i.test(
          curUrl
        )
      if (
        parsed.ready === 'complete' &&
        curUrl &&
        curUrl !== 'about:blank' &&
        !isIntermediateLti &&
        !parsed.isLoading
      ) {
        lastTitle = parsed.title || lastTitle
        // Wait for both URL stability AND SPA text hydration stability (avoid capturing half-rendered shells)
        const textSettled = Math.abs(textLen - stableTextLen) <= 25
        if (curUrl === stableUrl && textLen > 40 && textSettled) {
          stableHits += 1
          if (stableHits >= 2) {
            return { ...target, url: curUrl, title: lastTitle }
          }
        } else {
          stableUrl = curUrl
          stableTextLen = textLen
          stableHits = textLen > 40 ? 1 : 0
        }
      } else {
        stableUrl = ''
        stableTextLen = 0
        stableHits = 0
      }
    } catch {
      // Mid-redirect (common during LTI SSO handoff) — keep polling
      stableUrl = ''
      stableTextLen = 0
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
  if (isMockBrowserEnabled()) return mockBrowser.clickAndFollow(elementId, signal)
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

    // Poll up to 6s for either a newly spawned tab OR same-tab navigation
    const deadline = Date.now() + 6000
    while (!signal.aborted && Date.now() < deadline) {
      await new Promise<void>((r) => setTimeout(r, 400))
      if (signal.aborted) break

      const tabsNow = await listBrowserWindowTabs(target.appName, target.engine, target.windowId)
      const spawned = tabsNow.find(
        (t) => !beforeIds.has(t.tabId) && t.url && t.url !== 'about:blank'
      )
      if (spawned) {
        const readyTab = await waitForTabReady(spawned, signal, 18_000)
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
          const readyTab = await waitForTabReady({ ...target, url: curUrl }, signal, 14_000)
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

/**
 * Puts a tab on screen: makes it its window's active tab, raises that window, and brings the browser
 * forward only if the page still reports itself hidden. Some portal UIs (rich-text editors, lazy
 * components) don't render in a background tab — live 2026-12-10, a discussion's new-thread editor
 * stayed on "Loading ..." until the page was visible. Returns the page's visibility afterwards.
 */
export async function bringBrowserTabToFront(target: BrowserTabTarget): Promise<'visible' | 'hidden' | 'unknown'> {
  if (isMockBrowserEnabled()) return 'visible'
  if (process.platform !== 'darwin') return 'unknown'
  const readVisibility = async (): Promise<'visible' | 'hidden' | 'unknown'> => {
    try {
      const v = String(await executeInLockedTab(target, 'document.visibilityState')).trim()
      return v === 'visible' ? 'visible' : v === 'hidden' ? 'hidden' : 'unknown'
    } catch {
      return 'unknown'
    }
  }
  if ((await readVisibility()) === 'visible') return 'visible'
  const safeApp = escapeAppleScriptString(target.appName)
  const selectTab =
    target.engine === 'chromium'
      ? `set tabIdx to 0
  repeat with i from 1 to count of tabs of targetWin
    if ((id of tab i of targetWin) as text) is "${String(target.tabId)}" then set tabIdx to i
  end repeat
  if tabIdx is 0 then return "missing"
  set active tab index of targetWin to tabIdx`
      : `set current tab of targetWin to tab ${target.tabId} of targetWin`
  const raise = (activate: boolean): string => `tell application "${safeApp}"
  set targetWin to first window whose id is ${target.windowId}
  ${selectTab}
  set index of targetWin to 1
  ${activate ? 'activate' : ''}
  return "ok"
end tell`
  try {
    // First without stealing focus from another app; only if the page is still hidden (window
    // covered by another app) bring the browser itself forward.
    await runAppleScript(raise(false), 4000)
    await new Promise((r) => setTimeout(r, 250))
    if ((await readVisibility()) === 'visible') return 'visible'
    await runAppleScript(raise(true), 4000)
    await new Promise((r) => setTimeout(r, 400))
    return await readVisibility()
  } catch {
    return 'unknown'
  }
}

/** Close a temporary tab spawned during an automated LTI external-tool launch */
export async function closeBrowserTab(target: BrowserTabTarget): Promise<void> {
  if (isMockBrowserEnabled()) return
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
  if (isMockBrowserEnabled()) return mockBrowser.navigate(url, signal, timeoutMs)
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

