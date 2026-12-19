/**
 * Starting work in the app's own browser (roadmap A4 part 2): is the student signed in to their
 * school, and which tab does a sweep or a run start from — with no tab of the student's own open.
 *
 *  - Signed in or not is decided from OUTCOMES, never from a site's markup: the portal's home page
 *    is opened in a tab that is not shown, and the page that settles is "signed out" when it is on
 *    another registrable site than the portal (an identity provider took over), when it carries a
 *    password field (a structural signal: `input[type=password]` in any frame, shown or not — a
 *    sign-in form folded behind a "sign in" button is still a sign-in form), or when it is the same
 *    page a visitor with no session gets at that address (the session changes nothing: a sign-in
 *    page that asks for the name first, a public front page); otherwise "signed in".
 *    `decidePortalSignIn` is the one pure function; `SIGN_IN_PROBE_SCRIPT` feeds it.
 *  - The starting tab: the most recently used app-browser tab on the portal's site, if one is open
 *    and signed in; else a new tab, not shown, at the portal's home address. Signed out → nothing
 *    starts; the caller tells the student to sign in (and offers the sign-in window, never forces it).
 *  - Reads only: the probe looks for a password field's presence, never at what is typed in it. The
 *    app never asks for, reads or stores a password.
 */
import type { SchoolSignInState } from '@copilot/shared'
import { PAGE_SIGN_IN_PROBE } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'
import type { BrowserTabTarget } from './types'

/** What the student sees on the status bar when a sweep or run needs them signed in. */
export const SIGN_IN_TO_CONTINUE = 'Sign in to your school to continue'
/** What the student sees when the app browser is chosen but no school address is saved yet. */
export const ADD_SCHOOL_ADDRESS_FIRST = "Add your school portal's address in Settings, then sign in"

/**
 * Why work could not start from a page, in the student's words for the browser in use. With the
 * app's own browser a tab was chosen but its page could not be read: naming Chrome or Safari there
 * sends the student to the wrong browser. `where`: what to open in their own browser ("portal home
 * screen", "dashboard"…).
 */
export function noPortalPageMessage(opts: {
  appBrowserTab: BrowserTabTarget | null
  where: string
  platform: NodeJS.Platform
}): { title: string; detail: string } {
  if (opts.appBrowserTab) {
    let host = ''
    try {
      const u = new URL(opts.appBrowserTab.url)
      if (u.protocol === 'http:' || u.protocol === 'https:') host = u.hostname
    } catch {}
    return {
      title: "Couldn't read your school portal",
      detail: host
        ? `Opened ${host} in AutoFill Desk's browser, but its page couldn't be read. Try again in a moment.`
        : "Your school portal didn't finish opening in AutoFill Desk's browser. Try again in a moment."
    }
  }
  if (opts.platform !== 'darwin') {
    return {
      title: 'No browser tab detected',
      detail: "Reading your own browser works on a Mac only. Choose “Use AutoFill Desk’s browser” in Settings → School & sign-in."
    }
  }
  return {
    title: 'No browser tab detected',
    detail: `Open your school ${opts.where} in Chrome, Safari, Brave, Edge, or Arc first (in Chrome: View → Developer → Allow JavaScript from Apple Events), or choose “Use AutoFill Desk’s browser” in Settings → School & sign-in.`
  }
}

/** The page's own state, read in every frame: where it settled, whether it carries a password field. */
export interface SignInProbe {
  /** The address of the page that settled (top frame) */
  settledUrl: string
  /** Any frame carries an `input[type=password]`, shown or not */
  hasPasswordField: boolean
  /** The paths the top page links to on its own origin (each once, in page order) */
  linkPaths?: string[]
}

function hostOf(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return ''
  }
}

/**
 * The registrable site of an address (its host's "school.edu" part), pure. No public-suffix list
 * ships with the app, so it is the last two labels of the host — three when the host ends in a
 * two-letter country code under a short second level ("x.ac.uk", "x.edu.au", "x.co.jp"). An IP
 * address or a one-label host (localhost) is its own site. '' when the address is not a web address.
 */
export function registrableSite(url: string): string {
  const host = hostOf(url)
  if (!host) return ''
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[') || !host.includes('.')) return host
  const labels = host.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1]
  const second = labels[labels.length - 2]
  const keep = tld.length === 2 && second.length <= 3 ? 3 : 2
  return labels.slice(-keep).join('.')
}

/** Whether two addresses are on the same registrable site (pure). */
export function sameRegistrableSite(a: string, b: string): boolean {
  const sa = registrableSite(a)
  return Boolean(sa) && sa === registrableSite(b)
}

/** An address without its query and fragment, and without a closing slash ('' when not an address). */
function pageKey(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/'}`
  } catch {
    return ''
  }
}

/**
 * Whether the page the session got is the page a visitor with no session gets: the same address
 * (query aside) and no links of its own beyond what the visitor's page carries (one in ten, at
 * least one, is allowed for a page that varies between two loads). Pure.
 */
export function sameAsVisitorPage(probe: SignInProbe, visitor: SignInProbe): boolean {
  const key = pageKey(probe.settledUrl)
  if (!key || key !== pageKey(visitor.settledUrl)) return false
  const theirs = new Set(visitor.linkPaths ?? [])
  const own = new Set((probe.linkPaths ?? []).filter((p) => !theirs.has(p)))
  return own.size <= Math.max(1, Math.floor(theirs.size / 10))
}

/**
 * Signed in or not, from the page that settled after opening the portal's home address. Pure.
 *  - no portal address (or not a web address) → 'not-set-up'
 *  - nothing could be read (the page did not open) → 'signed-out' (sign-in cannot be confirmed)
 *  - the page settled on another registrable site (an identity provider) → 'signed-out'
 *  - the page carries a password field, shown or not → 'signed-out'
 *  - `visitor` (what the same address gives with no session) is known and this is that page → 'signed-out'
 *  - otherwise → 'signed-in'
 * Without `visitor` (an open tab anywhere on the portal, or the visitor's page could not be read)
 * the first four rules decide alone.
 */
export function decidePortalSignIn(portalHomeUrl: string, probe: SignInProbe | null, visitor?: SignInProbe | null): SchoolSignInState {
  if (!registrableSite(portalHomeUrl)) return 'not-set-up'
  if (!probe || !registrableSite(probe.settledUrl)) return 'signed-out'
  if (!sameRegistrableSite(portalHomeUrl, probe.settledUrl)) return 'signed-out'
  if (probe.hasPasswordField) return 'signed-out'
  if (visitor && sameAsVisitorPage(probe, visitor)) return 'signed-out'
  return 'signed-in'
}

/**
 * One expression for every frame of a tab: its address, whether it carries a password field, shown
 * or not (through open shadow roots and same-origin frames; other frames are read on their own),
 * and the paths it links to on its own origin. Never reads a field's value.
 */
export const SIGN_IN_PROBE_SCRIPT = pageScriptCall(PAGE_SIGN_IN_PROBE)

/** Builds a probe from the script's result in each frame (top frame first). Pure. */
export function probeFromFrames(frames: Array<{ top: boolean; result: string | null }>): SignInProbe | null {
  let settledUrl = ''
  let hasPasswordField = false
  let linkPaths: string[] = []
  let any = false
  for (const f of frames) {
    if (!f.result) continue
    try {
      const j = JSON.parse(f.result) as { url?: string; pw?: boolean; links?: unknown }
      any = true
      if (f.top && !settledUrl) {
        settledUrl = String(j.url || '')
        if (Array.isArray(j.links)) linkPaths = j.links.filter((x): x is string => typeof x === 'string').slice(0, 400)
      }
      if (j.pw) hasPasswordField = true
    } catch {
      // a frame that answered with something else adds nothing
    }
  }
  return any && settledUrl ? { settledUrl, hasPasswordField, linkPaths } : null
}

/** The app browser as the start needs it (browser/transport.ts in the app; fakes in tests). */
export interface AppBrowserStartHost {
  /** Open app-browser tabs, the one used most recently first */
  tabsByRecentUse(): Promise<BrowserTabTarget[]>
  /** Opens a new tab, not shown, at the address and waits for it to settle; null if it could not */
  openHidden(url: string, signal: AbortSignal): Promise<BrowserTabTarget | null>
  /** Runs SIGN_IN_PROBE_SCRIPT in every frame of the tab (top first); throws when the tab is frozen or gone */
  readFrames(tab: BrowserTabTarget, js: string): Promise<Array<{ top: boolean; result: string | null }>>
  closeTab(tab: BrowserTabTarget): Promise<void>
  /**
   * Runs the script in every frame of what a visitor with NO session gets at the address (loaded
   * apart from the student's session, not shown, read only); null when it could not be read.
   * A host without it decides without the comparison.
   */
  readAsVisitor?(url: string, js: string, signal: AbortSignal): Promise<Array<{ top: boolean; result: string | null }> | null>
  /** Waits a little (re-reading a page a moment later); resolves early when stopped */
  wait(ms: number, signal: AbortSignal): Promise<void>
}

async function probeTab(host: AppBrowserStartHost, tab: BrowserTabTarget): Promise<SignInProbe | null> {
  try {
    return probeFromFrames(await host.readFrames(tab, SIGN_IN_PROBE_SCRIPT))
  } catch {
    return null
  }
}

/** What a visitor with no session gets at the portal's home address; null when it cannot be read. */
async function visitorProbe(host: AppBrowserStartHost, portalHomeUrl: string, signal: AbortSignal): Promise<SignInProbe | null> {
  if (!host.readAsVisitor || signal.aborted) return null
  try {
    const frames = await host.readAsVisitor(portalHomeUrl, SIGN_IN_PROBE_SCRIPT, signal)
    return frames ? probeFromFrames(frames) : null
  } catch {
    return null
  }
}

/**
 * Decides signed in or not on an open tab; a "signed in" read is confirmed by a second read a
 * moment later (a sign-in page drawn late by a script carries its password field by then) and then
 * set against what a visitor with no session gets (asked for only when the page's own state did
 * not already say signed out).
 */
export async function signInStateOfTab(
  host: AppBrowserStartHost,
  portalHomeUrl: string,
  tab: BrowserTabTarget,
  signal: AbortSignal
): Promise<SchoolSignInState> {
  const first = decidePortalSignIn(portalHomeUrl, await probeTab(host, tab))
  if (first !== 'signed-in' || signal.aborted) return first
  await host.wait(700, signal)
  const again = await probeTab(host, tab)
  const second = decidePortalSignIn(portalHomeUrl, again)
  if (second !== 'signed-in' || signal.aborted) return second
  return decidePortalSignIn(portalHomeUrl, again, await visitorProbe(host, portalHomeUrl, signal))
}

/**
 * Opens the portal's home address in a tab that is not shown and decides from what settles.
 * Keeps the tab when signed in and `keepTab` is set; closes it otherwise.
 */
export async function checkPortalSignIn(
  host: AppBrowserStartHost,
  portalHomeUrl: string,
  signal: AbortSignal,
  keepTab = false
): Promise<{ state: SchoolSignInState; tab: BrowserTabTarget | null }> {
  if (decidePortalSignIn(portalHomeUrl, null) === 'not-set-up') return { state: 'not-set-up', tab: null }
  const tab = await host.openHidden(portalHomeUrl, signal).catch(() => null)
  if (!tab) return { state: 'signed-out', tab: null }
  const state = await signInStateOfTab(host, portalHomeUrl, tab, signal)
  if (state === 'signed-in' && keepTab) return { state, tab }
  await host.closeTab(tab).catch(() => undefined)
  return { state, tab: null }
}

export type AppBrowserStart =
  | { ok: true; tab: BrowserTabTarget; opened: boolean }
  | { ok: false; state: 'not-set-up' | 'signed-out'; message: string }

/**
 * The tab a sweep or a run starts from in the app browser:
 *  1. the most recently used open app tab on the portal's registrable site, if it reads as signed in;
 *  2. else a new tab, not shown, opened at the portal's home address, if that reads as signed in;
 *  3. else nothing starts: 'signed-out' (sign in to continue) or 'not-set-up' (no address yet).
 * Nothing in the student's own browser is looked at.
 */
export async function chooseAppBrowserStartTab(
  host: AppBrowserStartHost,
  portalHomeUrl: string,
  signal: AbortSignal
): Promise<AppBrowserStart> {
  if (decidePortalSignIn(portalHomeUrl, null) === 'not-set-up') {
    return { ok: false, state: 'not-set-up', message: ADD_SCHOOL_ADDRESS_FIRST }
  }
  const open = (await host.tabsByRecentUse().catch(() => [] as BrowserTabTarget[])).filter((t) => sameRegistrableSite(t.url, portalHomeUrl))
  const recent = open[0]
  if (recent && !signal.aborted) {
    const state = await signInStateOfTab(host, portalHomeUrl, recent, signal)
    if (state === 'signed-in') return { ok: true, tab: recent, opened: false }
  }
  if (signal.aborted) return { ok: false, state: 'signed-out', message: SIGN_IN_TO_CONTINUE }
  const fresh = await checkPortalSignIn(host, portalHomeUrl, signal, true)
  if (fresh.state === 'signed-in' && fresh.tab) return { ok: true, tab: fresh.tab, opened: true }
  return fresh.state === 'not-set-up'
    ? { ok: false, state: 'not-set-up', message: ADD_SCHOOL_ADDRESS_FIRST }
    : { ok: false, state: 'signed-out', message: SIGN_IN_TO_CONTINUE }
}

/**
 * The school portal's address as the student typed it: https only (a bare "school.edu" gets
 * https:// in front). Returns '' for an empty entry and null for anything that is not an https
 * web address. Pure.
 */
export function normalizePortalHomeUrl(raw: string): string | null {
  const t = String(raw ?? '').trim()
  if (!t) return ''
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`
  try {
    const u = new URL(withScheme)
    if (u.protocol !== 'https:' || !u.hostname || (!u.hostname.includes('.') && u.hostname !== 'localhost')) return null
    if (u.username || u.password) return null
    return u.href
  } catch {
    return null
  }
}
