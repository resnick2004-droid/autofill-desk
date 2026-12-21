/**
 * The browser transport the rest of the app calls (roadmap A4): the same thirteen operations as
 * browser/transport-applescript.ts, routed per call.
 *
 *  - A target with `engine: 'app'` (a tab of the app's own browser) goes to browser/transport-owned.ts;
 *    any other target goes to the AppleScript transport, untouched. An 'app' tab never reaches
 *    AppleScript and a student-browser tab never reaches the app browser.
 *  - Calls that name no tab (`detectActiveBrowserTab`, `captureExternalPortalScout` without a target)
 *    follow the active-transport setting (`browserTransport` in config.json; a new install's is
 *    the app's own browser, config-store.ts). While the mock browser or an offline eval run is on they go to the AppleScript module,
 *    exactly as before (it serves the mock and refuses AppleScript in eval mode).
 *  - Calls that name a browser instead of a tab (`listBrowserWindowTabs`, `classifyAppleScriptError`)
 *    go to the browser they name: the app browser for 'AutoFill Desk' / engine 'app'.
 */
import type { BrowserTransport } from '@copilot/shared'
import { requireTicket, type GateTicket } from '../portal/safety/action-gate'
import { isEvalMode } from '../eval/eval-mode'
import { isMockBrowserEnabled } from '../mock-browser'
import type { PortalScoutSnapshot, UniversalActionMap } from '../portal/types'
import type { OpenTabMatchHints } from './tab-match'
import * as applescript from './transport-applescript'
import * as owned from './transport-owned'
import type { BrowserEngine, BrowserTabTarget, DomCaptureOutcome, OpenTabOptions } from './types'

/** The thirteen operations every transport offers (signatures of browser/transport-applescript.ts). */
export interface BrowserTransportBackend {
  detectActiveBrowserTab(): Promise<BrowserTabTarget | null>
  executeInLockedTab(target: BrowserTabTarget, jsSource: string): Promise<string>
  countUnsavedAppWork(target: BrowserTabTarget): Promise<number>
  classifyAppleScriptError(error: unknown, browserName: string): Extract<DomCaptureOutcome, { ok: false }>
  captureExternalPortalScout(
    existingTarget?: BrowserTabTarget | null
  ): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null>
  navigateBrowserTabAndWait(
    target: BrowserTabTarget,
    url: string,
    signal: AbortSignal,
    timeoutMs?: number,
    onUnsavedWork?: 'new-tab' | 'skip'
  ): Promise<BrowserTabTarget | null>
  captureBrowserUniversalActionMap(target: BrowserTabTarget): Promise<UniversalActionMap | null>
  listBrowserWindowTabs(appName: string, engine: BrowserEngine, windowId?: string): Promise<BrowserTabTarget[]>
  findMatchingOpenBrowserTab(baseTarget: BrowserTabTarget, hints: OpenTabMatchHints): Promise<BrowserTabTarget | null>
  clickAndFollowNewTab(
    target: BrowserTabTarget,
    elementId: string,
    signal: AbortSignal
  ): Promise<{ ok: boolean; target: BrowserTabTarget; openedNewTab: boolean; label?: string; navigated: boolean }>
  bringBrowserTabToFront(target: BrowserTabTarget): Promise<'visible' | 'hidden' | 'unknown'>
  closeBrowserTab(target: BrowserTabTarget): Promise<void>
  openNewBrowserTab(
    baseTarget: BrowserTabTarget,
    url: string,
    signal: AbortSignal,
    timeoutMs?: number,
    opts?: OpenTabOptions
  ): Promise<BrowserTabTarget | null>
}

/** The operation names, for tests that check every one is routed. */
export const TRANSPORT_OPERATIONS: ReadonlyArray<keyof BrowserTransportBackend> = [
  'detectActiveBrowserTab',
  'executeInLockedTab',
  'countUnsavedAppWork',
  'classifyAppleScriptError',
  'captureExternalPortalScout',
  'navigateBrowserTabAndWait',
  'captureBrowserUniversalActionMap',
  'listBrowserWindowTabs',
  'findMatchingOpenBrowserTab',
  'clickAndFollowNewTab',
  'bringBrowserTabToFront',
  'closeBrowserTab',
  'openNewBrowserTab'
]

const REAL: { applescript: BrowserTransportBackend; owned: BrowserTransportBackend } = {
  applescript,
  owned
}
let backends = REAL

/** Tests: replace one or both backends with fakes (null restores the real ones). */
export function setTransportBackendsForTest(next: Partial<typeof REAL> | null): void {
  backends = next ? { ...REAL, ...next } : REAL
}

/**
 * What this module routes by until the controller applies the saved setting at start (and in unit
 * tests that never start one). Not the product's default: that is config-store.ts `DEFAULTS`.
 */
export const DEFAULT_BROWSER_TRANSPORT: BrowserTransport = 'student-browser'
let active: BrowserTransport = DEFAULT_BROWSER_TRANSPORT

/** Applies the persisted `browserTransport` setting (the controller calls this at start and on change). */
export function setActiveBrowserTransport(next: BrowserTransport): void {
  active = next === 'app-browser' ? 'app-browser' : 'student-browser'
}

export function getActiveBrowserTransport(): BrowserTransport {
  return active
}

function isAppTarget(t: { engine?: string } | null | undefined): boolean {
  return Boolean(t && t.engine === owned.APP_BROWSER_ENGINE)
}

function forTarget(t: BrowserTabTarget | null | undefined): BrowserTransportBackend {
  return isAppTarget(t) ? backends.owned : backends.applescript
}

/** The backend for a call that names no tab. */
function forUntargeted(): BrowserTransportBackend {
  // The mock browser and offline eval runs are served by the AppleScript module, as before
  if (isMockBrowserEnabled() || isEvalMode()) return backends.applescript
  return active === 'app-browser' ? backends.owned : backends.applescript
}

/** The transport a call that names no tab would use now: 'owned' or 'applescript' (tests, status). */
export function untargetedTransportName(): 'owned' | 'applescript' {
  return forUntargeted() === backends.owned ? 'owned' : 'applescript'
}

export function detectActiveBrowserTab(): Promise<BrowserTabTarget | null> {
  return forUntargeted().detectActiveBrowserTab()
}

/** Whether this app-browser tab's window has focus now (false for any other tab). */
export function isAppBrowserTabFocused(tab: BrowserTabTarget): boolean {
  return tab.engine === 'app' && owned.isOwnedTabFocused(tab)
}

/**
 * Always checks the student's desktop browser (Chrome/Safari/Arc/Brave/Edge), even when
 * `browserTransport` is set to `'app-browser'`, so single-page `"Fill this page"` works on
 * whichever browser the student is currently looking at.
 */
export function detectActiveExternalBrowserTab(): Promise<BrowserTabTarget | null> {
  return backends.applescript.detectActiveBrowserTab()
}

export function executeInLockedTab(target: BrowserTabTarget, jsSource: string): Promise<string> {
  return forTarget(target).executeInLockedTab(target, jsSource)
}

export function countUnsavedAppWork(target: BrowserTabTarget): Promise<number> {
  return forTarget(target).countUnsavedAppWork(target)
}

export function classifyAppleScriptError(error: unknown, browserName: string): Extract<DomCaptureOutcome, { ok: false }> {
  const b = browserName === owned.APP_BROWSER_NAME ? backends.owned : backends.applescript
  return b.classifyAppleScriptError(error, browserName)
}

export function captureExternalPortalScout(
  existingTarget?: BrowserTabTarget | null
): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null> {
  const b = existingTarget ? forTarget(existingTarget) : forUntargeted()
  return b.captureExternalPortalScout(existingTarget)
}

export function navigateBrowserTabAndWait(
  target: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs?: number,
  onUnsavedWork?: 'new-tab' | 'skip'
): Promise<BrowserTabTarget | null> {
  return forTarget(target).navigateBrowserTabAndWait(target, url, signal, timeoutMs, onUnsavedWork)
}

export function captureBrowserUniversalActionMap(target: BrowserTabTarget): Promise<UniversalActionMap | null> {
  return forTarget(target).captureBrowserUniversalActionMap(target)
}

export function listBrowserWindowTabs(appName: string, engine: BrowserEngine, windowId?: string): Promise<BrowserTabTarget[]> {
  const b = engine === owned.APP_BROWSER_ENGINE || appName === owned.APP_BROWSER_NAME ? backends.owned : backends.applescript
  return b.listBrowserWindowTabs(appName, engine, windowId)
}

export function findMatchingOpenBrowserTab(baseTarget: BrowserTabTarget, hints: OpenTabMatchHints): Promise<BrowserTabTarget | null> {
  return forTarget(baseTarget).findMatchingOpenBrowserTab(baseTarget, hints)
}

export async function clickAndFollowNewTab(
  target: BrowserTabTarget,
  elementId: string,
  signal: AbortSignal,
  ticket: GateTicket
): Promise<{ ok: boolean; target: BrowserTabTarget; openedNewTab: boolean; label?: string; navigated: boolean }> {
  requireTicket(ticket, 'click', elementId)
  return forTarget(target).clickAndFollowNewTab(target, elementId, signal)
}

export function bringBrowserTabToFront(target: BrowserTabTarget): Promise<'visible' | 'hidden' | 'unknown'> {
  return forTarget(target).bringBrowserTabToFront(target)
}

export function closeBrowserTab(target: BrowserTabTarget): Promise<void> {
  return forTarget(target).closeBrowserTab(target)
}

export function openNewBrowserTab(
  baseTarget: BrowserTabTarget,
  url: string,
  signal: AbortSignal,
  timeoutMs?: number,
  opts?: OpenTabOptions
): Promise<BrowserTabTarget | null> {
  return forTarget(baseTarget).openNewBrowserTab(baseTarget, url, signal, timeoutMs, opts)
}

/** The app browser's sign-in window (https only; the student signs in by hand). */
export const openPortalSignInWindow = owned.openPortalSignInWindow
export const APP_BROWSER_NAME = owned.APP_BROWSER_NAME

/**
 * The student's answer to a page pop-up: claimable ONCE, by the status bar's IPC handler
 * (electron/ipc/page-popup-ipc.ts). See browser/transport-owned.ts.
 */
export const claimStudentPopupAnswer = owned.claimStudentPopupAnswer
export const releasePopupWaits = owned.releasePopupWaits
export const onAppBrowserPageDialog = owned.onOwnedPageDialog
export const onAppBrowserPageDialogClosed = owned.onOwnedPageDialogClosed

/** A base target naming the app browser (to open a new app-browser tab from when none is open). */
export const APP_BROWSER_ANCHOR: BrowserTabTarget = Object.freeze({
  appName: owned.APP_BROWSER_NAME,
  engine: owned.APP_BROWSER_ENGINE,
  windowId: '0',
  tabId: '0',
  url: '',
  title: ''
})

/** Whether a tab belongs to the app's own browser (pure). */
export function isAppBrowserTab(t: { engine?: string } | null | undefined): boolean {
  return isAppTarget(t)
}

/** The app browser's open tabs, the one used most recently first (app-browser start, A4). */
export function listAppBrowserTabsByRecentUse(): Promise<BrowserTabTarget[]> {
  return backends.owned === owned ? owned.listOwnedTabsByRecentUse() : Promise.resolve([])
}

/**
 * What a visitor with no session gets at an address, read in every frame (the app browser's engine,
 * a memory-only session, a window that is never shown; reads only). Null when it could not be read.
 */
export function readPageAsVisitor(
  url: string,
  jsSource: string,
  signal: AbortSignal
): Promise<Array<{ top: boolean; result: string | null }> | null> {
  return owned.readPageAsVisitor(url, jsSource, signal)
}

/**
 * For the dev harness, read only: the app-browser tab the last task worked in when it is still open,
 * else the one used most recently; null when the app browser has no tab on a web address.
 */
export async function appBrowserTabToInspect(lastTaskTab: BrowserTabTarget | null): Promise<BrowserTabTarget | null> {
  if (lastTaskTab && isAppTarget(lastTaskTab)) {
    const live = owned.liveOwnedTarget(lastTaskTab)
    if (live) return live
  }
  return (await listAppBrowserTabsByRecentUse())[0] ?? null
}

/** A picture of an app-browser tab's page, read only (not shown, not brought forward). */
export function captureAppBrowserTabPage(target: BrowserTabTarget): Promise<Electron.NativeImage | null> {
  if (!isAppTarget(target)) return Promise.resolve(null)
  return owned.captureOwnedTabPage(target)
}

/** Whether a page pop-up holds an app-browser tab (no script runs there until the student answers). */
export function appBrowserTabHasPopup(target: BrowserTabTarget): boolean {
  return isAppTarget(target) && owned.ownedTabHasDialog(target)
}

/** Runs a one-expression script in every frame of an app-browser tab, other origins included. */
export function executeInAppBrowserFrames(
  target: BrowserTabTarget,
  jsSource: string
): Promise<Array<{ url: string; top: boolean; result: string | null; error?: string }>> {
  if (!isAppTarget(target)) return Promise.reject(new Error('Not a tab of the app browser'))
  return owned.executeInOwnedFrames(target, jsSource)
}
