/**
 * The app's own browser (roadmap A4; decision 2026-12-12 "Transport spike result"): Electron windows
 * on one persistent session (`persist:portal`), driven directly instead of through AppleScript.
 * The same thirteen operations as browser/transport-applescript.ts with the same return contracts;
 * browser/transport.ts routes a target with `engine: 'app'` here.
 *
 *  - Identity: a tab is a window. `appName: 'AutoFill Desk'`, `engine: 'app'`, `windowId` = the
 *    BrowserWindow id, `tabId` = its webContents id. All the app's windows count as one browser
 *    window when tabs are listed.
 *  - Windows are never shown, except the sign-in window (`openPortalSignInWindow`, also in a hidden
 *    run that allows it: browser/hidden-sign-in.ts), a tab put in front on purpose, and a page's own
 *    new window when its opener is shown. The student signs in by
 *    hand; the app never types, reads or stores a password. The browser keeps its own identity (the
 *    user agent is not rewritten).
 *  - A page's new window (a link with a target, a tool launch that opens an EMPTY named window and
 *    then sends its form into it) becomes a new tab in the same session. http(s) and an empty start
 *    are allowed, every other scheme is refused (`decideWindowOpen`).
 *  - Session-only sign-in cookies get a two-week expiry and are written out on a timer and on quit
 *    (`keepSessionCookies`), so the sign-in survives a restart; the portal's own idle time-out still
 *    ends the session on its side.
 *  - Page pop-ups (alert, confirm, prompt, leave-page) arrive as debugger events. They are REPORTED
 *    through browser/page-dialog.ts (the tab is marked frozen, calls to it fail fast with
 *    PageDialogBlockedError) and NEVER answered by the app. Other windows keep working meanwhile.
 *    An alert, confirm or prompt is relayed to the student (browser/page-popup-relay.ts shows it on
 *    the status bar); the student's click is the only answer, passed on through the one function
 *    `claimStudentPopupAnswer()` hands out, once, to the status bar's IPC handler. While the student
 *    can answer, a call to that tab waits for the answer (bounded) instead of failing at once.
 *  - Never navigate away from text the app filled and the student hasn't sent (same rule as the
 *    AppleScript transport: a new tab instead, or skip).
 *  - Offline eval runs never drive it (`isEvalMode()`, same guard as AppleScript).
 *  - A save watch on a tab (`startOwnedSaveWatch`, browser/save-watch.ts): while the app writes,
 *    a request of that tab with a changing method that carries a value the app wrote is held back.
 *    It is a delegate of the session's one `onBeforeRequest` listener, which the request hub owns.
 *  - The request hub (browser/request-hub.ts) counts each tab's requests in flight that can change
 *    what its page shows; a page is ready only once its tab is quiet (bounded, `waitForOwnedReady`).
 *  - `electron` is required lazily, behind a small injected host (`setOwnedBrowserHost`), so modules
 *    that import the routing layer load under plain node and tests can use fakes.
 */
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  DownloadItem,
  Session,
  WebContents
} from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isEvalMode } from '../eval/eval-mode'
import { redactUrlForTrace } from '../flight-recorder'
import {
  buildClickNavElementScript,
  buildPortalScoutScript,
  buildUniversalActionMapScript
} from '../portal/mission/page-scripts'
import type { PortalScoutSnapshot, UniversalActionMap } from '../portal/types'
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
import { PAGE_PAGE_STATE, PAGE_SCROLL_HYDRATE } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'
import { readingTabRefuses, refusedSiteOf } from './reading-tabs'
import { appBrowserRequestHub, NETWORK_QUIET_MAX_MS, type BeforeRequestDelegate, type HubSession } from './request-hub'
import { decideWatchedRequest, isChangingMethod, type HeldRequest } from './save-watch'
import { revealSignInWindow } from './hidden-sign-in'
import { matchOpenTab, type OpenTabMatchHints } from './tab-match'
import type { BrowserEngine, BrowserTabTarget, DomCaptureOutcome, OpenTabOptions } from './types'

export const APP_BROWSER_NAME = 'AutoFill Desk'
export const APP_BROWSER_ENGINE: BrowserEngine = 'app'
export const PORTAL_PARTITION = 'persist:portal'
/** No "persist:" → memory only: nothing of a visitor read is kept */
export const VISITOR_PARTITION = 'af-visitor'

/** Same as the AppleScript transport's script timeout (browser/transport-applescript.ts). */
const SCRIPT_TIMEOUT_MS = 15_000
const SESSION_COOKIE_KEEP_SECONDS = 14 * 86_400
const EVAL_BLOCKED = 'The app browser is disabled during an offline eval run'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Host: the Electron surface, injected (tests use a fake)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface OwnedBrowserHost {
  /** The persistent portal session (`persist:portal`). */
  portalSession(): Session
  /** A session kept in memory only, apart from the portal's: what a visitor with no sign-in gets. */
  visitorSession?(): Session
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow
  /** Registers a handler for the app's `before-quit`. */
  onBeforeQuit(handler: (event: { preventDefault(): void }) => void): void
  quit(): void
  /** Where a file the page downloads is saved (a browser's own downloads folder by default). */
  downloadsDir(): string
}

function electronHost(): OwnedBrowserHost {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require('electron') as typeof import('electron')
  return {
    portalSession: () => electron.session.fromPartition(PORTAL_PARTITION),
    visitorSession: () => electron.session.fromPartition(VISITOR_PARTITION),
    createWindow: (options) => new electron.BrowserWindow(options),
    onBeforeQuit: (handler) => {
      electron.app.on('before-quit', handler)
    },
    quit: () => electron.app.quit(),
    downloadsDir: () => electron.app.getPath('downloads')
  }
}

let host: OwnedBrowserHost | null = null

/** Replaces the Electron host (tests); null goes back to the real one on next use. */
export function setOwnedBrowserHost(next: OwnedBrowserHost | null): void {
  host = next
  preparedSession = null
}

function getHost(): OwnedBrowserHost {
  // eval seam (docs/quality/process.md §0): an offline eval run never drives a real browser
  if (isEvalMode()) throw new Error(EVAL_BLOCKED)
  if (!host) host = electronHost()
  return host
}

export interface OwnedTransportOptions {
  /** How often session-only cookies are given an expiry and written out. Default 30 s. */
  keepCookiesEveryMs?: number
  /**
   * How long a call to a tab waits for the student to answer that tab's pop-up (only while the
   * status bar can show it). Then the call fails as a frozen tab. Default 5 min.
   */
  popupAnswerWaitMs?: number
  /** Folder downloads are saved to; default the host's downloads folder. */
  downloadDir?: string
}

const options: Required<Pick<OwnedTransportOptions, 'keepCookiesEveryMs' | 'popupAnswerWaitMs'>> & OwnedTransportOptions = {
  keepCookiesEveryMs: 30_000,
  popupAnswerWaitMs: 5 * 60_000
}

/** Set before first use (the self-test points downloads at a temp folder and shortens the timer). */
export function configureOwnedTransport(next: OwnedTransportOptions): void {
  Object.assign(options, next)
  if (keeperTimer && next.keepCookiesEveryMs) {
    clearInterval(keeperTimer)
    keeperTimer = null
    startCookieKeeper()
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Session: downloads, kept sign-in cookies
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface OwnedDownload {
  /** Address without its query (redactUrlForTrace) */
  url: string
  mime: string
  path: string
  bytes: number
  state: 'started' | 'completed' | 'cancelled' | 'interrupted'
}

const downloads: OwnedDownload[] = []
let preparedSession: Session | null = null

/** The app browser's session (created and prepared on first use). */
export function getOwnedPortalSession(): Session {
  const h = getHost()
  const ses = h.portalSession()
  if (preparedSession === ses) return ses
  preparedSession = ses
  ses.on('will-download', (_e: unknown, item: DownloadItem) => onDownload(item))
  startCookieKeeper()
  installQuitHook()
  return ses
}

function onDownload(item: DownloadItem): void {
  const dir = options.downloadDir || getHost().downloadsDir()
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    // the save below reports the failure
  }
  const name = basename(item.getFilename() || 'download') || 'download'
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length) || 'download'
  let to = join(dir, name)
  for (let i = 1; existsSync(to) && i < 1000; i++) to = join(dir, `${stem} (${i})${ext}`)
  item.setSavePath(to)
  const rec: OwnedDownload = { url: redactUrlForTrace(item.getURL()), mime: item.getMimeType(), path: to, bytes: 0, state: 'started' }
  downloads.push(rec)
  item.once('done', (_e: unknown, state: 'completed' | 'cancelled' | 'interrupted') => {
    rec.state = state
    rec.bytes = item.getReceivedBytes()
    console.log(`[AppBrowser] download ${state}: ${rec.url} (${rec.bytes} bytes)`)
  })
}

/** Files pages saved through the app browser, oldest first. */
export function listOwnedDownloads(): OwnedDownload[] {
  return downloads.map((d) => ({ ...d }))
}

/**
 * A portal's sign-in usually lives in SESSION cookies (no expiry), which a browser drops when it
 * closes. This gives each one a two-week expiry so the profile keeps it, and writes the store out.
 * No password is ever stored. Returns how many cookies were kept.
 */
export async function keepSessionCookies(): Promise<number> {
  const ses = getOwnedPortalSession()
  const until = Math.floor(Date.now() / 1000) + SESSION_COOKIE_KEEP_SECONDS
  let n = 0
  for (const c of await ses.cookies.get({})) {
    if (!c.session) continue
    const cookieHost = String(c.domain || '').replace(/^\./, '')
    try {
      await ses.cookies.set({
        url: `${c.secure ? 'https' : 'http'}://${cookieHost}${c.path || '/'}`,
        name: c.name,
        value: c.value,
        ...(c.hostOnly ? {} : { domain: c.domain }),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: until
      })
      n++
    } catch {
      // a cookie the store refuses is left as it was
    }
  }
  await ses.cookies.flushStore().catch(() => undefined)
  return n
}

let keeperTimer: ReturnType<typeof setInterval> | null = null
let quitHookInstalled = false

/**
 * Tests that drive this module with a fake host: stop the cookie timer and forget the fake's tabs,
 * so nothing later reaches a real session through the default host.
 */
export function stopOwnedTransportForTest(): void {
  if (keeperTimer) clearInterval(keeperTimer)
  keeperTimer = null
  tabs.clear()
}

function startCookieKeeper(): void {
  if (keeperTimer) return
  keeperTimer = setInterval(() => void keepSessionCookies().catch(() => undefined), options.keepCookiesEveryMs)
  keeperTimer.unref?.()
}

function installQuitHook(): void {
  if (quitHookInstalled) return
  quitHookInstalled = true
  const h = getHost()
  let leaving = false
  h.onBeforeQuit((event) => {
    if (leaving) return
    leaving = true
    event.preventDefault()
    if (keeperTimer) clearInterval(keeperTimer)
    keeperTimer = null
    const bounded = new Promise<void>((r) => setTimeout(r, 4000))
    void Promise.race([keepSessionCookies().catch(() => 0), bounded]).finally(() => h.quit())
  })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tabs (one window each)
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface OwnedTab {
  win: BrowserWindow
  wc: WebContents
  windowId: string
  tabId: string
  openerTabId: string | null
  createdAt: number
  lastActive: number
  /** A page pop-up waiting for the student (never answered by the app). */
  dialog: OwnedDialog | null
  /** When the page last raised a leave-page prompt (0 = never). */
  leavePromptAt: number
  /** A reading tab (reading-tabs.ts): the address it was opened to read. */
  readingFrom?: string
}

interface OwnedDialog {
  type: string
  /** Identifies this pop-up: an answer meant for an earlier one never reaches a later one */
  popupId: string
  /** The page's own message, as the page wrote it */
  message: string
  /** The address of the page (or frame) that asks */
  url: string
  /** A prompt's own default text (the only text ever passed back, on the student's OK) */
  defaultPrompt: string
}

const tabs = new Map<string, OwnedTab>()
const childListeners = new Set<(child: OwnedTab) => void>()
let nextPopupId = 1

export interface OwnedPageDialogInfo {
  tabTitle: string
  type: string
  target: BrowserTabTarget
  popupId: string
  message: string
  /** The asking page's address */
  url: string
}
export type OwnedPageDialogListener = (info: OwnedPageDialogInfo) => void
let dialogListener: OwnedPageDialogListener | null = null
let dialogClosedListener: ((info: { popupId: string; target: BrowserTabTarget }) => void) | null = null

/** Called when a page in the app browser opens a pop-up (it is left open for the student). */
export function onOwnedPageDialog(listener: OwnedPageDialogListener | null): void {
  dialogListener = listener
}

/** Called when a page's pop-up has closed (the student answered it, or its window went away). */
export function onOwnedPageDialogClosed(listener: ((info: { popupId: string; target: BrowserTabTarget }) => void) | null): void {
  dialogClosedListener = listener
}

/** The pop-up kinds the student can answer through the app (a leave-page prompt is kept as before). */
export function isStudentAnswerablePopup(type: string): type is 'alert' | 'confirm' | 'prompt' {
  return type === 'alert' || type === 'confirm' || type === 'prompt'
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The student's answer to a page pop-up: the ONLY way a pop-up in the app browser is answered
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type StudentPopupAnswerOutcome = 'answered' | 'gone' | 'not-answerable'
export type StudentPopupAnswer = (popupId: string, choice: 'ok' | 'cancel') => Promise<StudentPopupAnswerOutcome>

let studentAnswerClaimed = false

/**
 * Hands out, ONCE per run of the app, the function that passes the student's click on a page
 * pop-up's button to the page. The status bar's IPC handler (electron/ipc/page-popup-ipc.ts) claims
 * it when the handlers are registered; any later claim throws, so no other code can answer a
 * pop-up. The app itself never decides an answer: no timer, default or mode calls it
 * (`executionPolicy(...).answerPagePopups` is false for every mode).
 *  - alert: its only button is OK.
 *  - confirm: OK or Cancel, as clicked.
 *  - prompt: Cancel, or OK with the page's own default text (the app never types an answer).
 *  - a leave-page prompt is not answerable here (the page is kept, as before).
 */
export function claimStudentPopupAnswer(): StudentPopupAnswer {
  if (studentAnswerClaimed) throw new Error('The answer to page pop-ups is already held by the status bar')
  studentAnswerClaimed = true
  return passStudentPopupAnswer
}

/** Whether the status bar can answer pop-ups (its handler is registered). */
export function studentCanAnswerPopups(): boolean {
  return studentAnswerClaimed
}

async function passStudentPopupAnswer(popupId: string, choice: 'ok' | 'cancel'): Promise<StudentPopupAnswerOutcome> {
  if (isEvalMode()) return 'gone'
  const tab = [...tabs.values()].find((t) => t.dialog?.popupId === popupId)
  if (!tab || !liveTab(tab) || !tab.dialog) return 'gone'
  const d = tab.dialog
  if (!isStudentAnswerablePopup(d.type)) return 'not-answerable'
  const accept = d.type === 'alert' ? true : choice === 'ok'
  try {
    await tab.wc.debugger.sendCommand('Page.handleJavaScriptDialog', {
      accept,
      ...(d.type === 'prompt' && accept ? { promptText: d.defaultPrompt } : {})
    })
  } catch {
    return 'gone'
  }
  console.log(`[AppBrowser] the student answered a page pop-up (${d.type}: ${accept ? 'OK' : 'Cancel'})`)
  return 'answered'
}

let popupWaitGeneration = 0

/** Ends every wait for a pop-up answer now (the student stopped or skipped the work). Answers nothing. */
export function releasePopupWaits(): void {
  popupWaitGeneration++
}

/**
 * While the student can answer this tab's pop-up, wait for them (the pop-up closes), up to
 * `popupAnswerWaitMs`, the tab closing, or `releasePopupWaits()`. Returns whether it closed.
 */
async function waitForStudentAnswer(tab: OwnedTab): Promise<boolean> {
  if (!tab.dialog || !studentAnswerClaimed || !isStudentAnswerablePopup(tab.dialog.type)) return !tab.dialog
  const gen = popupWaitGeneration
  const until = Date.now() + options.popupAnswerWaitMs
  while (tab.dialog && liveTab(tab) && gen === popupWaitGeneration && Date.now() < until) {
    await new Promise<void>((r) => setTimeout(r, 200))
  }
  return !tab.dialog && Boolean(liveTab(tab))
}

/** A frozen-tab error for this tab: names the status bar when the student can answer there. */
function dialogBlocked(tab: OwnedTab | null, title: string): PageDialogBlockedError {
  return tab?.dialog && studentAnswerClaimed && isStudentAnswerablePopup(tab.dialog.type)
    ? new PageDialogBlockedError(title, 'status-bar')
    : new PageDialogBlockedError(title)
}

/**
 * The window-open rule: http(s) and an empty start (`''`, `about:blank` — a tool launch opens an
 * empty named window, then sends its form into it) are allowed; every other scheme is refused. Pure.
 */
export function decideWindowOpen(url: string): 'allow' | 'deny' {
  const u = String(url ?? '').trim()
  if (u === '' || u.toLowerCase() === 'about:blank') return 'allow'
  try {
    const protocol = new URL(u).protocol
    return protocol === 'http:' || protocol === 'https:' ? 'allow' : 'deny'
  } catch {
    return 'deny'
  }
}

/** An address the app itself may load into one of its tabs. Pure. */
export function isLoadableAddress(url: string): boolean {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function windowOptions(show: boolean): BrowserWindowConstructorOptions {
  return {
    width: 1180,
    height: 860,
    show,
    title: APP_BROWSER_NAME,
    webPreferences: {
      session: getOwnedPortalSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // a window that is never shown still runs its page's timers at full speed
      backgroundThrottling: false
    }
  }
}

function targetOf(tab: OwnedTab): BrowserTabTarget {
  let url = ''
  let title = ''
  try {
    url = tab.wc.getURL()
    title = tab.wc.getTitle()
  } catch {
    // destroyed meanwhile
  }
  return { appName: APP_BROWSER_NAME, engine: APP_BROWSER_ENGINE, windowId: tab.windowId, tabId: tab.tabId, url, title }
}

/** Changing requests reading tabs were kept from sending to another site, newest last (host and path only). */
const refusedByReadingTabs: Array<{ at: number; method: string; to: string }> = []

/** What reading tabs refused since the app started (dev harness, tests): method and address without its query. */
export function readingTabRefusals(): ReadonlyArray<{ at: number; method: string; to: string }> {
  return refusedByReadingTabs
}

/**
 * Makes a tab a reading tab (reading-tabs.ts): it can send a changing request only to the site it
 * was opened on or the site of the page it shows. A window the page opens is one too.
 */
function guardReadingTab(tab: OwnedTab, openedUrl: string): void {
  const wc = tab.wc
  tab.readingFrom = openedUrl
  const refusedSites = new Set<string>()
  appBrowserRequestHub.setTabGuard(wc.id, (d) => {
    // The page the tab has loaded, not an address it is only on its way to
    let topUrl = ''
    try {
      topUrl = wc.isDestroyed() ? '' : wc.mainFrame.url
    } catch {
      topUrl = ''
    }
    if (!readingTabRefuses({ method: d.method, url: d.url }, { openedUrl, topUrl, refusedSites })) return false
    refusedSites.add(refusedSiteOf(d.url))
    refusedByReadingTabs.push({ at: Date.now(), method: String(d.method).toUpperCase(), to: redactUrlForTrace(d.url) })
    if (refusedByReadingTabs.length > 200) refusedByReadingTabs.shift()
    return true
  })
}

function track(win: BrowserWindow, openerTabId: string | null): OwnedTab {
  const wc = win.webContents
  const tab: OwnedTab = {
    win,
    wc,
    windowId: String(win.id),
    tabId: String(wc.id),
    openerTabId,
    createdAt: Date.now(),
    lastActive: Date.now(),
    dialog: null,
    leavePromptAt: 0
  }
  const key = tabKey({ appName: APP_BROWSER_NAME, windowId: tab.windowId, tabId: tab.tabId })
  tabs.set(tab.tabId, tab)
  win.on('focus', () => {
    tab.lastActive = Date.now()
  })
  const wcId = wc.id
  // Its requests are counted from the start (the session's listeners are installed with its first tab)
  appBrowserRequestHub.trackTab((wc as { session?: HubSession }).session, wcId)
  // A window a reading tab opens reads under the same rule
  const openerReadsFrom = openerTabId ? tabs.get(openerTabId)?.readingFrom : undefined
  if (openerReadsFrom) guardReadingTab(tab, openerReadsFrom)
  // A save watch never outlives its page: stopped when the tab closes or loads another document
  wc.on('did-navigate', () => stopSaveWatchOf(wcId))
  win.on('closed', () => {
    stopSaveWatchOf(wcId)
    appBrowserRequestHub.untrackTab(wcId)
    tabs.delete(tab.tabId)
    clearFrozenTab(key)
    const gone = tab.dialog
    tab.dialog = null
    if (gone) {
      try {
        dialogClosedListener?.({
          popupId: gone.popupId,
          target: { appName: APP_BROWSER_NAME, engine: APP_BROWSER_ENGINE, windowId: tab.windowId, tabId: tab.tabId, url: '', title: '' }
        })
      } catch {
        // reporting only
      }
    }
  })

  // A page's own pop-up: with the debugger attached it arrives as an event instead of freezing the
  // app. It is reported (frozen-tab path) and never answered.
  try {
    wc.debugger.attach('1.3')
    wc.debugger.on(
      'message',
      (_e: unknown, method: string, params: { type?: string; message?: string; url?: string; defaultPrompt?: string }) => {
        if (method === 'Page.javascriptDialogOpening') {
          const type = String(params?.type || 'dialog')
          const d: OwnedDialog = {
            type,
            popupId: `p${nextPopupId++}`,
            message: String(params?.message ?? ''),
            url: String(params?.url ?? ''),
            defaultPrompt: String(params?.defaultPrompt ?? '')
          }
          tab.dialog = d
          if (type === 'beforeunload') tab.leavePromptAt = Date.now()
          const t = targetOf(tab)
          markTabFrozen(key, t.title)
          console.warn(
            type === 'beforeunload'
              ? `[AppBrowser] leave-page prompt in "${t.title}" — the page is kept, never left`
              : `[AppBrowser] page pop-up (${type}) in "${t.title}" — left for the student to answer`
          )
          try {
            dialogListener?.({ tabTitle: t.title, type, target: t, popupId: d.popupId, message: d.message, url: d.url || t.url })
          } catch {
            // reporting only
          }
        } else if (method === 'Page.javascriptDialogClosed') {
          const closed = tab.dialog
          tab.dialog = null
          clearFrozenTab(key)
          if (closed) {
            try {
              dialogClosedListener?.({ popupId: closed.popupId, target: targetOf(tab) })
            } catch {
              // reporting only
            }
          }
        }
      }
    )
    void wc.debugger.sendCommand('Page.enable').catch(() => undefined)
  } catch {
    // no debugger (e.g. developer tools open): pop-ups fall back to the browser's own box
  }

  wc.setWindowOpenHandler(({ url }) => {
    if (decideWindowOpen(url) === 'deny') {
      console.warn(`[AppBrowser] refused a new window to a non-web address`)
      return { action: 'deny' }
    }
    return { action: 'allow', overrideBrowserWindowOptions: windowOptions(!win.isDestroyed() && win.isVisible()) }
  })
  wc.on('did-create-window', (child: BrowserWindow) => {
    const c = track(child, tab.tabId)
    for (const l of [...childListeners]) {
      try {
        l(c)
      } catch {
        // a listener's failure is its own
      }
    }
  })
  return tab
}

function liveTab(target: { tabId: string }): OwnedTab | null {
  const tab = tabs.get(String(target.tabId))
  if (!tab) return null
  if (tab.win.isDestroyed() || tab.wc.isDestroyed()) {
    tabs.delete(tab.tabId)
    return null
  }
  return tab
}

function openWindow(url: string, show: boolean, openerTabId: string | null = null): OwnedTab {
  const win = getHost().createWindow(windowOptions(show))
  const tab = track(win, openerTabId)
  if (url) void win.loadURL(url).catch(() => undefined)
  return tab
}

/**
 * Opens a VISIBLE window of the app browser at `url` (https only) for the student to sign in by hand,
 * in the same session every other app-browser tab uses. Returns the tab, or null.
 */
export function openPortalSignInWindow(
  url: string,
  onClosed?: () => void,
  onNavigated?: () => void
): BrowserTabTarget | null {
  if (isEvalMode()) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  const tab = openWindow(parsed.href, true)
  revealSignInWindow(tab.win)
  tab.lastActive = Date.now()
  if (onNavigated) {
    const notify = (): void => {
      try {
        onNavigated()
      } catch {
        // the caller's own failure
      }
    }
    tab.wc.on('did-navigate', notify)
    tab.wc.on('did-navigate-in-page', notify)
    tab.wc.on('did-finish-load', notify)
  }
  if (onClosed) {
    tab.win.on('closed', () => {
      try {
        onClosed()
      } catch {
        // the caller's own failure
      }
    })
  }
  console.log(`[AppBrowser] sign-in window opened at ${redactUrlForTrace(parsed.href)}`)
  return { ...targetOf(tab), url: targetOf(tab).url || parsed.href }
}

/** Closes every app-browser window (tests; the app's quit closes them anyway). */
export function closeAllOwnedTabs(): void {
  for (const tab of [...tabs.values()]) {
    try {
      if (!tab.win.isDestroyed()) tab.win.destroy()
    } catch {
      // already gone
    }
  }
  tabs.clear()
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Save watch: a page that sends a typed answer by itself (browser/save-watch.ts)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A watch on one tab: the values the app wrote, and the requests held back. */
export interface OwnedSaveWatch {
  /** Adds what to look for (tokens shorter than the minimum are ignored by the matcher). */
  addTokens(tokens: readonly string[]): void
  /** The requests held back so far (method, address without query, time; never a body). */
  held(): HeldRequest[]
  /** Whether it still watches (off once stopped, the tab closed or loaded another document). */
  isOn(): boolean
  stop(): void
}

interface SaveWatchState {
  wcId: number
  tokens: Set<string>
  held: HeldRequest[]
  on: boolean
}

const saveWatches = new Map<number, SaveWatchState>()
let saveWatchSession: Session | null = null

function stopSaveWatchOf(wcId: number): void {
  const w = saveWatches.get(wcId)
  if (!w) return
  w.on = false
  saveWatches.delete(wcId)
  releaseSaveWatchListener()
}

/** The body of a request as text: its bytes, and blob parts read through the session (bounded). */
async function requestBodyText(ses: Session, parts: ReadonlyArray<{ bytes?: Buffer; blobUUID?: string; file?: string }> | undefined): Promise<string> {
  const out: string[] = []
  for (const p of parts || []) {
    if (p.bytes && p.bytes.length) out.push(p.bytes.toString('utf8'))
    else if (p.blobUUID) {
      const b = await Promise.race([ses.getBlobData(p.blobUUID).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 1500))])
      if (b && b.length) out.push(b.toString('utf8'))
    }
    // a file part is a file the page uploads, never text the app typed
  }
  return out.join('\n')
}

/**
 * The save watch's decision on each request of the session, while a watch is on: a delegate of the
 * session's one `onBeforeRequest` listener, which the request hub owns (browser/request-hub.ts;
 * nothing else in the app registers one on the portal session; the eval's and the replay's sessions
 * are their own). A request it cancels leaves the hub's in-flight set.
 */
function ensureSaveWatchListener(ses: Session): void {
  if (saveWatchSession === ses) return
  saveWatchSession = ses
  appBrowserRequestHub.setDelegate(ses as unknown as HubSession, saveWatchDecision(ses))
}

function saveWatchDecision(ses: Session): BeforeRequestDelegate {
  return (details, callback) => {
    const w = details.webContentsId != null ? saveWatches.get(details.webContentsId) : undefined
    if (!w || !w.on || w.tokens.size === 0 || !isChangingMethod(details.method)) return callback({})
    void requestBodyText(ses, details.uploadData as ReadonlyArray<{ bytes?: Buffer; blobUUID?: string; file?: string }>)
      .then((body) => {
        if (w.on && decideWatchedRequest({ method: details.method, url: details.url, body }, [...w.tokens]) === 'cancel') {
          const rec: HeldRequest = { method: String(details.method).toUpperCase(), url: redactUrlForTrace(details.url), at: Date.now() }
          w.held.push(rec)
          console.warn(`[AppBrowser] held back a ${rec.method} the page sent by itself carrying a typed answer: ${rec.url}`)
          callback({ cancel: true })
        } else callback({})
      })
      .catch(() => callback({}))
  }
}

function releaseSaveWatchListener(): void {
  if (saveWatches.size > 0 || !saveWatchSession) return
  appBrowserRequestHub.setDelegate(saveWatchSession as unknown as HubSession, null)
  saveWatchSession = null
}

/**
 * The tab's requests in flight that can change what its page shows (browser/request-hub.ts), and
 * whether it is quiet. Null when it is not an open app tab.
 */
export function ownedTabNetworkState(target: { tabId: string }): { inFlight: number; quiet: boolean } | null {
  const tab = liveTab(target)
  if (!tab) return null
  const n = appBrowserRequestHub.inFlight(tab.wc.id)
  return { inFlight: n, quiet: n === 0 }
}

/**
 * Starts a save watch on an app-browser tab (one per tab: a new one replaces the old). Null when the
 * tab is not an open app tab or this is an offline eval run. Stopped by `stop()`, the signal, the
 * tab closing or the tab loading another document.
 */
export function startOwnedSaveWatch(target: BrowserTabTarget, signal?: AbortSignal): OwnedSaveWatch | null {
  if (isEvalMode() || target.engine !== APP_BROWSER_ENGINE) return null
  const tab = liveTab(target)
  if (!tab) return null
  const wcId = tab.wc.id
  stopSaveWatchOf(wcId)
  const ses = tab.wc.session
  const state: SaveWatchState = { wcId, tokens: new Set(), held: [], on: true }
  saveWatches.set(wcId, state)
  ensureSaveWatchListener(ses)
  const stop = (): void => {
    if (saveWatches.get(wcId) === state) stopSaveWatchOf(wcId)
    state.on = false
  }
  if (signal) {
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  }
  return {
    addTokens: (tokens) => {
      for (const t of tokens) if (t) state.tokens.add(t)
    },
    held: () => state.held.map((h) => ({ ...h })),
    isOn: () => state.on,
    stop
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Scripts
// ─────────────────────────────────────────────────────────────────────────────────────────────

function timeoutError(ms: number): Error {
  const err = new Error(`The page script timed out after ${Math.round(ms / 1000)} s`) as Error & { killed?: boolean }
  err.killed = true
  return err
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(timeoutError(ms)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
}

/** A script's value as the string the AppleScript transport returns (its output, trimmed). Pure. */
export function scriptResultText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  try {
    return (JSON.stringify(value) ?? '').trim()
  } catch {
    return String(value).trim()
  }
}

/**
 * Runs a single-expression script in the tab's page and returns its string result (no 32 MB limit).
 * A page pop-up, or a timeout while the tab still answers but its page doesn't, is a frozen tab →
 * PageDialogBlockedError (browser/page-dialog.ts).
 */
export async function executeInLockedTab(target: BrowserTabTarget, jsSource: string): Promise<string> {
  getHost()
  const tab = liveTab(target)
  if (!tab) throw new Error('That app browser tab is closed')
  const key = tabKey(target)
  // A pop-up the student can answer on the status bar: work on this tab pauses until they do
  if (tab.dialog) await waitForStudentAnswer(tab)
  if (tab.dialog) {
    const title = targetOf(tab).title || target.title
    markTabFrozen(key, title)
    throw dialogBlocked(tab, title)
  }
  const frozen = frozenTabTitle(key)
  if (frozen !== null) throw new PageDialogBlockedError(frozen || target.title)
  try {
    const out = await withTimeout(tab.wc.executeJavaScript(jsSource, true) as Promise<unknown>, SCRIPT_TIMEOUT_MS)
    clearFrozenTab(key)
    return scriptResultText(out)
  } catch (err) {
    if (!isScriptTimeout(err)) throw err
    const probe = await probeFrozenTab(tab)
    if (tab.dialog || classifyFrozenTab(probe) === 'dialog') {
      const title = probe.title || target.title
      markTabFrozen(key, title)
      throw dialogBlocked(tab, title)
    }
    throw err
  }
}

/** After a timeout: does the tab still answer (title), and does its page run a one-line script? */
async function probeFrozenTab(tab: OwnedTab): Promise<{ propertyAnswered: boolean; scriptAnswered: boolean; title: string }> {
  if (tab.wc.isDestroyed()) return { propertyAnswered: false, scriptAnswered: false, title: '' }
  const title = tab.wc.getTitle()
  let scriptAnswered = false
  try {
    await withTimeout(tab.wc.executeJavaScript('1', true) as Promise<unknown>, 3000)
    scriptAnswered = true
  } catch {
    scriptAnswered = false
  }
  return { propertyAnswered: true, scriptAnswered, title }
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

/** The app browser has no permission or setting to point the student at: any failure is plain. */
export function classifyOwnedTransportError(error: unknown, browserName: string): Extract<DomCaptureOutcome, { ok: false }> {
  const raw = error instanceof Error ? error.message : String(error)
  return { ok: false, reason: 'error', browserName, message: raw.slice(0, 220) }
}

/**
 * Runs a single-expression script in EVERY frame of the tab, other origins included (read directly,
 * no hop through the top page). Results in frame order, the top page first.
 */
export async function executeInOwnedFrames(
  target: BrowserTabTarget,
  jsSource: string
): Promise<Array<{ url: string; top: boolean; result: string | null; error?: string }>> {
  getHost()
  const tab = liveTab(target)
  if (!tab) throw new Error('That app browser tab is closed')
  if (tab.dialog) throw new PageDialogBlockedError(targetOf(tab).title || target.title)
  const out: Array<{ url: string; top: boolean; result: string | null; error?: string }> = []
  const main = tab.wc.mainFrame
  for (const f of main.framesInSubtree) {
    try {
      const v = await withTimeout(f.executeJavaScript(jsSource, true) as Promise<unknown>, SCRIPT_TIMEOUT_MS)
      out.push({ url: f.url, top: f === main, result: scriptResultText(v) })
    } catch (err) {
      out.push({ url: f.url, top: f === main, result: null, error: err instanceof Error ? err.message.slice(0, 120) : 'failed' })
    }
  }
  return out
}

/** The accessibility tree as the browser computes it, counted by role (ignored nodes left out). */
export async function readOwnedAccessibilityRoles(target: BrowserTabTarget): Promise<{ nodes: number; named: number; byRole: Record<string, number> } | null> {
  getHost()
  const tab = liveTab(target)
  if (!tab) return null
  try {
    await tab.wc.debugger.sendCommand('Accessibility.enable')
    const tree = (await tab.wc.debugger.sendCommand('Accessibility.getFullAXTree')) as {
      nodes?: Array<{ ignored?: boolean; role?: { value?: string }; name?: { value?: string } }>
    }
    const byRole: Record<string, number> = {}
    let nodes = 0
    let named = 0
    for (const node of tree.nodes || []) {
      if (node.ignored) continue
      const role = node.role?.value || 'none'
      byRole[role] = (byRole[role] || 0) + 1
      nodes++
      if (node.name?.value) named++
    }
    return { nodes, named, byRole }
  } catch {
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Waiting for a page
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Structural state only: ready state, address, text length, a sign-in hand-off form, a busy page. */
const PAGE_STATE_SCRIPT = pageScriptCall(PAGE_PAGE_STATE)

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((r) => {
    if (signal.aborted) return r()
    const onAbort = (): void => {
      clearTimeout(t)
      r()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      r()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Waits until the tab's page has settled: the browser is not loading, the document is complete,
 * the address is a web address (an empty start is still loading), no sign-in hand-off form or busy
 * marker, and the address and text length are the same on consecutive reads — AND the tab is quiet
 * (browser/request-hub.ts: no request that can change what the page shows in flight, a long poll
 * excepted), with the text stable again after it went quiet (the response has to be drawn). A page
 * shell with plenty of stable text can still be waiting for the data that fills it.
 *
 * Bounded: once the text conditions are first met, waiting for the network may hold the return for
 * at most `NETWORK_QUIET_MAX_MS` (a page that polls back to back is never quiet); then the text rule
 * alone decides. Returns the tab as it then is (as it last was on time-out; `timeoutMs` still wins).
 * A page pop-up stops the wait (`rethrowDialog` throws it).
 */
async function waitForOwnedReady(
  target: BrowserTabTarget,
  signal: AbortSignal,
  timeoutMs: number,
  rethrowDialog: boolean
): Promise<BrowserTabTarget> {
  const deadline = Date.now() + timeoutMs
  let stableUrl = ''
  let stableTextLen = 0
  // consecutive equal reads (the text rule), and those of them taken while the tab was quiet
  let stableHits = 0
  let quietHits = 0
  // when the text rule was first met on this address (0 = not yet): the network wait's bound
  let textMetAt = 0
  let last = target
  while (!signal.aborted && Date.now() < deadline) {
    await pause(350, signal)
    if (signal.aborted) break
    const tab = liveTab(target)
    if (!tab) return last
    last = { ...targetOf(tab), url: targetOf(tab).url || last.url, title: targetOf(tab).title || last.title }
    if (tab.dialog) {
      if (rethrowDialog) throw new PageDialogBlockedError(last.title)
      return last
    }
    if (tab.wc.isLoading()) {
      stableUrl = ''
      stableHits = 0
      quietHits = 0
      continue
    }
    try {
      const st = JSON.parse(await executeInLockedTab(target, PAGE_STATE_SCRIPT)) as {
        ready?: string
        url?: string
        title?: string
        textLen?: number
        hasAutoForm?: boolean
        busy?: boolean
      }
      const curUrl = st.url || ''
      const textLen = st.textLen ?? 0
      if (st.ready !== 'complete' || !isLoadableAddress(curUrl) || st.hasAutoForm || st.busy) {
        stableUrl = ''
        stableHits = 0
        quietHits = 0
        continue
      }
      last = { ...last, url: curUrl, title: st.title || last.title }
      // read after the page state, so a request that ended before this read counts as ended
      const quiet = appBrowserRequestHub.isQuiet(tab.wc.id)
      const settled = Math.abs(textLen - stableTextLen) <= 25
      if (curUrl === stableUrl && settled) {
        stableHits += 1
        // not quiet: the count starts again, so the response is drawn before the page is ready
        quietHits = quiet ? quietHits + 1 : 0
      } else {
        if (curUrl !== stableUrl) textMetAt = 0
        stableUrl = curUrl
        stableTextLen = textLen
        stableHits = 1
        quietHits = quiet ? 1 : 0
      }
      // The browser says loading is over; a near-empty page needs a few more quiet reads
      const needed = textLen > 40 ? 2 : 4
      if (stableHits >= needed && !textMetAt) textMetAt = Date.now()
      if (quietHits >= needed) return last
      // a page that is never quiet (back-to-back polling): after the bound, the text rule alone
      if (stableHits >= needed && Date.now() - textMetAt >= NETWORK_QUIET_MAX_MS) return last
    } catch (err) {
      if (err instanceof PageDialogBlockedError && rethrowDialog) throw err
      stableUrl = ''
      stableHits = 0
      quietHits = 0
    }
  }
  return last
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The thirteen operations (same contracts as browser/transport-applescript.ts)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The app-browser tab the student or the app used last (a focused window first); null if none. */
export async function detectActiveBrowserTab(): Promise<BrowserTabTarget | null> {
  if (isEvalMode()) return null
  const live = [...tabs.values()].map((t) => liveTab(t)).filter((t): t is OwnedTab => Boolean(t))
  const focused = live.find((t) => {
    try {
      return t.win.isFocused()
    } catch {
      return false
    }
  })
  const pick =
    focused && isLoadableAddress(focused.wc.getURL())
      ? focused
      : live.filter((t) => isLoadableAddress(t.wc.getURL())).sort((a, b) => b.lastActive - a.lastActive)[0]
  return pick ? targetOf(pick) : null
}

/** Whether the window of this app-browser tab has focus. */
export function isOwnedTabFocused(target: { tabId: string }): boolean {
  try {
    return liveTab(target)?.win.isFocused() ?? false
  } catch {
    return false
  }
}

/** Open app-browser tabs on a web address, the one used most recently first. */
export async function listOwnedTabsByRecentUse(): Promise<BrowserTabTarget[]> {
  if (isEvalMode()) return []
  return [...tabs.values()]
    .map((t) => liveTab(t))
    .filter((t): t is OwnedTab => Boolean(t) && isLoadableAddress((t as OwnedTab).wc.getURL()))
    .sort((a, b) => b.lastActive - a.lastActive)
    .map(targetOf)
}

/** Every open app-browser tab (all its windows count as one browser window). */
export async function listBrowserWindowTabs(
  _appName: string,
  _engine: BrowserEngine,
  _windowId?: string
): Promise<BrowserTabTarget[]> {
  if (isEvalMode()) return []
  return [...tabs.values()]
    .map((t) => liveTab(t))
    .filter((t): t is OwnedTab => Boolean(t))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(targetOf)
    .filter((t) => Boolean(t.url))
}

export async function findMatchingOpenBrowserTab(
  baseTarget: BrowserTabTarget,
  hints: OpenTabMatchHints
): Promise<BrowserTabTarget | null> {
  const list = await listBrowserWindowTabs(baseTarget.appName, baseTarget.engine, baseTarget.windowId)
  return matchOpenTab(list, hints)
}

export async function captureExternalPortalScout(
  existingTarget?: BrowserTabTarget | null
): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null> {
  if (isEvalMode()) return null
  const target = existingTarget ?? (await detectActiveBrowserTab())
  if (!target || !isLoadableAddress(target.url)) return null
  try {
    await executeInLockedTab(
      target,
      pageScriptCall(PAGE_SCROLL_HYDRATE)
    ).catch(() => undefined)
    const raw = await executeInLockedTab(target, buildPortalScoutScript())
    if (!raw) return null
    const scout = JSON.parse(raw) as PortalScoutSnapshot
    return { target: { ...target, url: scout.url || target.url, title: scout.title || target.title }, scout }
  } catch {
    return null
  }
}

export async function captureBrowserUniversalActionMap(target: BrowserTabTarget): Promise<UniversalActionMap | null> {
  try {
    const raw = await executeInLockedTab(target, buildUniversalActionMapScript())
    if (!raw) return null
    return JSON.parse(raw) as UniversalActionMap
  } catch {
    return null
  }
}

/** Navigate an app-browser tab and wait until the NEW page has settled. */
export async function navigateBrowserTabAndWait(
  target: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs = 18_000,
  onUnsavedWork: 'new-tab' | 'skip' = 'new-tab'
): Promise<BrowserTabTarget | null> {
  if (isEvalMode() || signal.aborted) return null
  if (!isLoadableAddress(url)) return null
  const tab = liveTab(target)
  if (!tab) return null

  // Never navigate away from text the app filled and the student hasn't sent (browser/page-dialog.ts)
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

  tab.lastActive = Date.now()
  const startedAt = Date.now()
  const prevUrl = tab.wc.getURL()
  const deadline = Date.now() + timeoutMs
  await loadInTab(tab, url, deadline, signal)
  if (signal.aborted) return null
  // A leave-page prompt held the navigation: Electron keeps the page (the answer that discards
  // nothing). The tab was not navigated — reported as the frozen-tab case, as on AppleScript.
  if (tab.leavePromptAt >= startedAt) {
    for (let i = 0; i < 10 && tab.dialog && liveTab(tab); i++) await pause(50, signal)
    if (liveTab(tab) && tab.wc.getURL() === prevUrl) throw new PageDialogBlockedError(targetOf(tab).title || target.title)
  }
  const ready = await waitForOwnedReady(target, signal, Math.max(1500, deadline - Date.now()), true)
  if (signal.aborted) return null
  if (!liveTab(target)) return null
  return isLoadableAddress(ready.url) ? ready : { ...target, url }
}

/**
 * Starts loading `url` and waits for the load (redirects included) to finish, a page pop-up to open
 * (a leave-page prompt holds the load), the tab to close, a stop, or the deadline.
 */
async function loadInTab(tab: OwnedTab, url: string, deadline: number, signal: AbortSignal): Promise<void> {
  let settled = false
  void tab.wc.loadURL(url).then(
    () => {
      settled = true
    },
    () => {
      // superseded by a redirect the page made, or failed: the settle wait below decides
      settled = true
    }
  )
  while (!settled && !signal.aborted && Date.now() < deadline && liveTab(tab) && !tab.dialog) {
    await pause(150, signal)
  }
}

const preparedVisitorSessions = new WeakSet<Session>()

/**
 * What a visitor with NO session gets at `url`: the address is loaded in a window that is never
 * shown, on a memory-only session emptied before each read (no cookie goes in, none is kept), the
 * one-expression script runs in every frame once the page has settled, and the window is destroyed.
 * Reads only: the page can open no window, show no pop-up and save no file, and the window is not
 * one of the app browser's tabs. Null when it could not be read.
 */
export async function readPageAsVisitor(
  url: string,
  jsSource: string,
  signal: AbortSignal,
  timeoutMs = 20_000
): Promise<Array<{ top: boolean; result: string | null }> | null> {
  if (isEvalMode() || signal.aborted || !isLoadableAddress(url)) return null
  let win: BrowserWindow | null = null
  try {
    const h = getHost()
    if (!h.visitorSession) return null
    const ses = h.visitorSession()
    if (!preparedVisitorSessions.has(ses)) {
      preparedVisitorSessions.add(ses)
      ses.on('will-download', (e: { preventDefault(): void }) => e.preventDefault())
    }
    await ses.clearStorageData().catch(() => undefined)
    win = h.createWindow({
      width: 1180,
      height: 860,
      show: false,
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        disableDialogs: true
      }
    })
    const wc = win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.setAudioMuted(true)
    void win.loadURL(url).catch(() => undefined)
    // settled: not loading, the document complete, and address and size of the markup the same three reads running
    const deadline = Date.now() + timeoutMs
    let last = ''
    let same = 0
    while (!signal.aborted && Date.now() < deadline && !win.isDestroyed() && same < 3) {
      await pause(350, signal)
      if (win.isDestroyed() || wc.isLoading()) {
        same = 0
        continue
      }
      let now = ''
      try {
        const state = await withTimeout(
          wc.executeJavaScript('document.readyState+"|"+document.getElementsByTagName("*").length', true) as Promise<unknown>,
          4000
        )
        now = `${wc.getURL()}|${String(state)}`
      } catch {
        same = 0
        continue
      }
      if (now === last && now.includes('|complete|')) same++
      else same = 0
      last = now
    }
    if (signal.aborted || win.isDestroyed() || same < 3) return null
    const out: Array<{ top: boolean; result: string | null }> = []
    const main = wc.mainFrame
    for (const f of main.framesInSubtree) {
      try {
        const v = await withTimeout(f.executeJavaScript(jsSource, true) as Promise<unknown>, SCRIPT_TIMEOUT_MS)
        out.push({ top: f === main, result: scriptResultText(v) })
      } catch {
        out.push({ top: f === main, result: null })
      }
    }
    return out
  } catch {
    return null
  } finally {
    try {
      if (win && !win.isDestroyed()) win.destroy()
    } catch {
      // already gone
    }
  }
}

/** Opens `url` in a new (not shown) app-browser tab and waits until it has settled. */
export async function openNewBrowserTab(
  _baseTarget: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs = 14_000,
  opts?: OpenTabOptions
): Promise<BrowserTabTarget | null> {
  if (isEvalMode() || signal.aborted) return null
  if (!isLoadableAddress(url)) return null
  try {
    const tab = openWindow('', false)
    if (opts?.readOnly) guardReadingTab(tab, url)
    const deadline = Date.now() + timeoutMs
    await loadInTab(tab, url, deadline, signal)
    const created: BrowserTabTarget = { ...targetOf(tab), url: targetOf(tab).url || url }
    return await waitForOwnedReady(created, signal, Math.max(1500, deadline - Date.now()), false)
  } catch {
    return null
  }
}

/**
 * Click a tagged [data-af-nav="E#"] element and follow where it leads: a new window the page opens
 * (seen as it is created — `did-create-window` — not by polling tab lists; a tool launch's empty
 * window counts once its form has landed in it), or the same tab navigating.
 */
export async function clickAndFollowNewTab(
  target: BrowserTabTarget,
  elementId: string,
  signal: AbortSignal
): Promise<{ ok: boolean; target: BrowserTabTarget; openedNewTab: boolean; label?: string; navigated: boolean }> {
  if (isEvalMode() || signal.aborted) return { ok: false, target, openedNewTab: false, navigated: false }
  const tab = liveTab(target)
  if (!tab) return { ok: false, target, openedNewTab: false, navigated: false }

  const children: OwnedTab[] = []
  const descends = (c: OwnedTab): boolean => {
    // a window the page opened, or one a window it opened opened in turn
    for (let t: OwnedTab | undefined = c, i = 0; t && i < 8; i++) {
      if (t.openerTabId === tab.tabId) return true
      t = t.openerTabId ? tabs.get(t.openerTabId) : undefined
    }
    return false
  }
  const listener = (c: OwnedTab): void => {
    if (descends(c)) children.push(c)
  }
  childListeners.add(listener)
  const prevUrl = tab.wc.getURL() || target.url
  try {
    const raw = await executeInLockedTab(target, buildClickNavElementScript(elementId, { preferSameTab: true }))
    const parsed = raw
      ? (JSON.parse(raw) as { ok?: boolean; label?: string; href?: string; openedUrl?: string })
      : { ok: false }
    if (!parsed.ok) return { ok: false, target, openedNewTab: false, navigated: false }

    const deadline = Date.now() + 6000
    while (!signal.aborted && Date.now() < deadline) {
      await pause(200, signal)
      if (signal.aborted) break
      const spawned = children.find((c) => liveTab(c))
      if (spawned) {
        const readyTab = await waitForOwnedReady(targetOf(spawned), signal, 18_000, false)
        return { ok: true, target: readyTab, openedNewTab: true, label: parsed.label, navigated: true }
      }
      const curUrl = liveTab(target) ? tab.wc.getURL() : ''
      if (curUrl && curUrl !== prevUrl) {
        const readyTab = await waitForOwnedReady({ ...target, url: curUrl }, signal, 14_000, false)
        return { ok: true, target: readyTab, openedNewTab: false, label: parsed.label, navigated: true }
      }
    }

    const fallbackUrl =
      (parsed.openedUrl && isLoadableAddress(parsed.openedUrl) ? parsed.openedUrl : '') ||
      (parsed.href && parsed.href !== prevUrl && isLoadableAddress(parsed.href) ? parsed.href : '')
    if (fallbackUrl && !signal.aborted) {
      const nav = await navigateBrowserTabAndWait(target, fallbackUrl, signal, 11_000)
      if (nav) return { ok: true, target: nav, openedNewTab: false, label: parsed.label, navigated: true }
    }
    return { ok: true, target, openedNewTab: false, label: parsed.label, navigated: false }
  } catch {
    return { ok: false, target, openedNewTab: false, navigated: false }
  } finally {
    childListeners.delete(listener)
  }
}

/** Shows the tab's window (the page then reports itself visible). */
export async function bringBrowserTabToFront(target: BrowserTabTarget): Promise<'visible' | 'hidden' | 'unknown'> {
  if (isEvalMode()) return 'unknown'
  const tab = liveTab(target)
  if (!tab) return 'unknown'
  try {
    tab.win.show()
    tab.lastActive = Date.now()
    return 'visible'
  } catch {
    return 'unknown'
  }
}

/**
 * Closes a tab the app opened. A tab still holding text the app filled and the student hasn't sent,
 * or one frozen by a page pop-up, is not closed: it is shown instead, for the student.
 */
export async function closeBrowserTab(target: BrowserTabTarget): Promise<void> {
  if (isEvalMode()) return
  const tab = liveTab(target)
  if (!tab) return
  if (tab.dialog) {
    // a pop-up still waits for the student: the tab stays (shown), nothing is answered
    try {
      tab.win.show()
    } catch {
      // gone
    }
    return
  }
  let unsaved = 0
  let frozen = false
  try {
    unsaved = await countUnsavedAppWork(target)
  } catch {
    frozen = true
  }
  if (unsaved > 0 || frozen || tab.dialog) {
    if (unsaved > 0) notifyUnsavedWorkProtected({ tabTitle: target.title, writtenCount: unsaved, action: 'skipped' })
    try {
      tab.win.show()
    } catch {
      // gone
    }
    return
  }
  try {
    tab.win.destroy()
  } catch {
    // already closed
  }
}

/** Plain error outcome for a failure in the app browser (no OS permission is involved). */
export const classifyAppleScriptError = classifyOwnedTransportError

/** Whether a stored target belongs to the app browser (pure). */
export function isOwnedTarget(t: { engine?: string; appName?: string } | null | undefined): boolean {
  return Boolean(t && t.engine === APP_BROWSER_ENGINE)
}

/** Tab key → whether a pop-up is open there (tests and status). */
export function ownedTabHasDialog(target: { tabId: string }): boolean {
  return Boolean(liveTab(target)?.dialog)
}

/** The tab as it stands now, when it is still open (null once closed). */
export function liveOwnedTarget(target: { tabId: string }): BrowserTabTarget | null {
  const tab = liveTab(target)
  return tab ? targetOf(tab) : null
}

/**
 * A picture of the tab's page as it is, for the dev harness: read only. The tab is not shown, not
 * brought forward and its last-use time is not touched; a hidden tab stays hidden (`stayHidden`).
 */
export async function captureOwnedTabPage(target: { tabId: string }): Promise<Electron.NativeImage | null> {
  const tab = liveTab(target)
  if (!tab) return null
  return tab.wc.capturePage(undefined, { stayHidden: true, stayAwake: false })
}
