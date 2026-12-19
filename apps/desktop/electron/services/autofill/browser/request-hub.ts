/**
 * Request hub — the app browser's portal session's own request events, in one place (decisions.md
 * 2026-12-12 "A page is ready when its data has arrived"). Universal pattern "Async navigation & SPA
 * hydration".
 *
 * Evidence: on a real Canvas (the open-source LMS run locally) a discussion page was read before its
 * thread and its "Reply" control were drawn. The page shell had plenty of stable text (the course
 * menu) while the data request that fills the thread was still in flight; the ready rule
 * (browser/transport-owned.ts `waitForOwnedReady`: not loading, document complete, no busy marker,
 * address and text length the same on consecutive reads) cannot see a request. This module can:
 * a tab is "quiet" when none of the requests that can change what its page shows is in flight.
 *
 * Two parts:
 *  - `RequestLedger`, pure bookkeeping (no Electron; a clock is injected): per `webContentsId`, the
 *    counted requests in flight with their start time and resource type.
 *  - `RequestHub`, a thin binding to sessions: Electron allows ONE listener per `webRequest` event
 *    per session, so the hub owns the session's `onBeforeRequest`, `onCompleted` and
 *    `onErrorOccurred`. They are installed when the first tab of that session is tracked (or a
 *    delegate is set) and removed when the session has neither. The save watch
 *    (browser/save-watch.ts, transport-owned.ts `startOwnedSaveWatch`) is a DELEGATE of the
 *    `onBeforeRequest` listener: it decides every request exactly as it did with its own listener,
 *    and a request it cancels leaves the in-flight set.
 *
 * Only the app browser's portal session is ever bound (transport-owned.ts `track`). The offline
 * eval's and the replay's sessions are separate partitions with their own handlers
 * (eval/case-pages.ts, bench/replay-session.ts) and never meet this hub; an eval run never drives
 * the app browser at all (`isEvalMode()`).
 *
 * Structure and HTTP semantics only: no address, site or word is looked at.
 */

/**
 * A counted request open longer than this is a long poll or a stream (a live-update channel, a
 * server-sent feed, a request the server never answers), not the data a page is waiting to draw:
 * from then on it no longer keeps the tab from being quiet. 4 s sits above a portal's ordinary data
 * request (well under 2 s on a local LMS; a slow hosted one answers within about 3 s) and below
 * the time a long poll is held open (typically 20–60 s), so the data request is waited for and a
 * long poll opened at page load stops counting before `NETWORK_QUIET_MAX_MS` runs out.
 */
export const LONG_REQUEST_MS = 4_000

/**
 * Once the page's text alone says it is settled, waiting for the network may hold the ready wait
 * for at most this long; then the text rule alone decides. A page that polls back to back (a new
 * request always open) must not turn every read into a time-out. Longer than `LONG_REQUEST_MS`, so a
 * data request that starts just as the shell's text settles still gets its full window plus time to
 * be drawn.
 */
export const NETWORK_QUIET_MAX_MS = 6_000

/** An entry older than this is dropped (a completion the hub never saw must not pile up). */
const STALE_ENTRY_MS = 10 * 60_000

/**
 * Resource types that can change what a page shows: the document and its frames, data requests
 * (fetch and XHR both arrive as `xhr`) and scripts. Images, fonts, media, style sheets, pings,
 * web sockets and the rest are never counted: they fill in what is already there or never end.
 */
export const PAGE_REQUEST_TYPES: readonly string[] = ['mainFrame', 'subFrame', 'xhr', 'script']

/** The fields of a request event the bookkeeping reads. */
export interface RequestEventDetails {
  id: number
  resourceType: string
  /** Absent for requests no tab made (the session's own fetches, service workers) */
  webContentsId?: number
}

/** Whether a request can change what its tab's page shows (and belongs to a tab). Pure. */
export function countsForPage(d: RequestEventDetails): boolean {
  return typeof d.webContentsId === 'number' && PAGE_REQUEST_TYPES.includes(String(d.resourceType))
}

interface InFlight {
  startedAt: number
  resourceType: string
}

/** Pure bookkeeping of the counted requests in flight, per tab. */
export class RequestLedger {
  private readonly byTab = new Map<number, Map<number, InFlight>>()
  /** request id → the tab it belongs to (completion events are matched by id) */
  private readonly tabOf = new Map<number, number>()

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A request is about to start. A redirect arrives again with the same id: it continues the one
   * entry (its start time is kept). A new main-frame request means the tab is loading another
   * document: what the old one had in flight is forgotten.
   */
  started(d: RequestEventDetails): void {
    if (!countsForPage(d)) return
    const wcId = d.webContentsId as number
    if (this.tabOf.has(d.id)) return
    if (d.resourceType === 'mainFrame') this.forgetTab(wcId)
    let open = this.byTab.get(wcId)
    if (!open) {
      open = new Map()
      this.byTab.set(wcId, open)
    }
    const at = this.now()
    for (const [id, e] of open) {
      if (at - e.startedAt > STALE_ENTRY_MS) {
        open.delete(id)
        this.tabOf.delete(id)
      }
    }
    open.set(d.id, { startedAt: at, resourceType: String(d.resourceType) })
    this.tabOf.set(d.id, wcId)
  }

  /** A request completed, failed or was cancelled. Unknown ids are ignored. */
  ended(id: number): void {
    const wcId = this.tabOf.get(id)
    if (wcId === undefined) return
    this.tabOf.delete(id)
    const open = this.byTab.get(wcId)
    if (!open) return
    open.delete(id)
    if (open.size === 0) this.byTab.delete(wcId)
  }

  /** Forgets every request of a tab (it closed, or started another document). */
  forgetTab(wcId: number): void {
    const open = this.byTab.get(wcId)
    if (!open) return
    for (const id of open.keys()) this.tabOf.delete(id)
    this.byTab.delete(wcId)
  }

  /** Counted requests of the tab in flight that started less than `LONG_REQUEST_MS` ago. */
  inFlight(wcId: number): number {
    const open = this.byTab.get(wcId)
    if (!open) return 0
    const at = this.now()
    let n = 0
    for (const e of open.values()) if (at - e.startedAt < LONG_REQUEST_MS) n++
    return n
  }

  /** Every entry of the tab, long ones included (tests). */
  entries(wcId: number): Array<{ id: number; startedAt: number; resourceType: string }> {
    return [...(this.byTab.get(wcId) || new Map<number, InFlight>()).entries()].map(([id, e]) => ({ id, ...e }))
  }

  /** No counted request of the tab younger than `LONG_REQUEST_MS` is in flight. */
  isQuiet(wcId: number): boolean {
    return this.inFlight(wcId) === 0
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The binding to sessions
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type BeforeRequestCallback = (response: Electron.CallbackResponse) => void
/** The save watch's decision for one request (it must call the callback exactly once). */
export type BeforeRequestDelegate = (details: Electron.OnBeforeRequestListenerDetails, callback: BeforeRequestCallback) => void

/** The part of a session the hub uses (the real `Session`, or a fake in tests). */
export interface HubSession {
  webRequest: {
    onBeforeRequest(listener: ((details: Electron.OnBeforeRequestListenerDetails, callback: BeforeRequestCallback) => void) | null): void
    onCompleted(listener: ((details: Electron.OnCompletedListenerDetails) => void) | null): void
    onErrorOccurred(listener: ((details: Electron.OnErrorOccurredListenerDetails) => void) | null): void
  }
}

interface SessionState {
  tabs: Set<number>
  delegate: BeforeRequestDelegate | null
}

export class RequestHub {
  readonly ledger: RequestLedger
  private readonly sessions = new Map<HubSession, SessionState>()
  private readonly sessionOfTab = new Map<number, HubSession>()
  /** Per tab: a guard asked about every request of that tab before anything else; true refuses it. */
  private readonly guards = new Map<number, (details: Electron.OnBeforeRequestListenerDetails) => boolean>()

  constructor(now: () => number = Date.now) {
    this.ledger = new RequestLedger(now)
  }

  /** Starts counting a tab's requests; the first tab of a session installs the listeners. */
  trackTab(ses: HubSession | null | undefined, wcId: number): void {
    if (!ses || !ses.webRequest) return
    const st = this.install(ses)
    if (!st) return
    st.tabs.add(wcId)
    this.sessionOfTab.set(wcId, ses)
  }

  /**
   * Sets (or clears, with null) a tracked tab's guard: a request of that tab the guard answers true
   * to is cancelled before it leaves, whatever the session's delegate would say (reading-tabs.ts).
   * Gone with the tab.
   */
  setTabGuard(wcId: number, guard: ((details: Electron.OnBeforeRequestListenerDetails) => boolean) | null): void {
    if (guard) this.guards.set(wcId, guard)
    else this.guards.delete(wcId)
  }

  hasTabGuard(wcId: number): boolean {
    return this.guards.has(wcId)
  }

  /** The tab closed: its requests are forgotten; the session's last user removes the listeners. */
  untrackTab(wcId: number): void {
    this.guards.delete(wcId)
    this.ledger.forgetTab(wcId)
    const ses = this.sessionOfTab.get(wcId)
    this.sessionOfTab.delete(wcId)
    if (!ses) return
    const st = this.sessions.get(ses)
    if (!st) return
    st.tabs.delete(wcId)
    this.releaseIfUnused(ses)
  }

  /**
   * Sets (or clears, with null) the session's `onBeforeRequest` delegate: the save watch. Setting
   * one installs the listeners if no tab of the session is tracked yet.
   */
  setDelegate(ses: HubSession, delegate: BeforeRequestDelegate | null): void {
    if (delegate) {
      const st = this.install(ses)
      if (st) st.delegate = delegate
      return
    }
    const st = this.sessions.get(ses)
    if (!st) return
    st.delegate = null
    this.releaseIfUnused(ses)
  }

  /** Whether the hub's listeners are on that session (tests). */
  installedOn(ses: HubSession): boolean {
    return this.sessions.has(ses)
  }

  isQuiet(wcId: number): boolean {
    return this.ledger.isQuiet(wcId)
  }

  inFlight(wcId: number): number {
    return this.ledger.inFlight(wcId)
  }

  private install(ses: HubSession): SessionState | null {
    const known = this.sessions.get(ses)
    if (known) return known
    const st: SessionState = { tabs: new Set(), delegate: null }
    try {
      ses.webRequest.onBeforeRequest((details, callback) => this.beforeRequest(st, details, callback))
      ses.webRequest.onCompleted((details) => this.ledger.ended(details.id))
      ses.webRequest.onErrorOccurred((details) => this.ledger.ended(details.id))
    } catch {
      return null
    }
    this.sessions.set(ses, st)
    return st
  }

  private beforeRequest(st: SessionState, details: Electron.OnBeforeRequestListenerDetails, callback: BeforeRequestCallback): void {
    try {
      this.ledger.started(details)
    } catch {
      // bookkeeping only: the request goes on
    }
    const guard = typeof details.webContentsId === 'number' ? this.guards.get(details.webContentsId) : undefined
    if (guard) {
      let refuse = false
      try {
        refuse = guard(details)
      } catch {
        refuse = false
      }
      if (refuse) {
        // a request the guard refuses never runs: it leaves the in-flight set now
        this.ledger.ended(details.id)
        return callback({ cancel: true })
      }
    }
    const delegate = st.delegate
    if (!delegate) return callback({})
    let answered = false
    const once: BeforeRequestCallback = (response) => {
      if (answered) return
      answered = true
      // a request the delegate cancels never runs: it leaves the in-flight set now
      if (response && response.cancel) this.ledger.ended(details.id)
      callback(response)
    }
    try {
      delegate(details, once)
    } catch {
      once({})
    }
  }

  private releaseIfUnused(ses: HubSession): void {
    const st = this.sessions.get(ses)
    if (!st || st.tabs.size > 0 || st.delegate) return
    this.sessions.delete(ses)
    try {
      ses.webRequest.onBeforeRequest(null)
      ses.webRequest.onCompleted(null)
      ses.webRequest.onErrorOccurred(null)
    } catch {
      // the session is gone
    }
  }
}

/** The app browser's hub (transport-owned.ts). */
export const appBrowserRequestHub = new RequestHub()
