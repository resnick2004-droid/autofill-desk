/**
 * The browser as course grounding sees it (reactive-grounding.ts, ai-course-navigator.ts).
 *
 * Grounding only ever does six things with the browser: open a tab, navigate it, run a read-only
 * script, run a script that changes the page (a click, starting pdf.js), fetch a file through the
 * tab's session, and fetch a public document directly. Keeping those behind one interface lets the
 * same grounding code run against the student's real Chrome (AppleScript, the default), a recorder
 * that saves what it saw (benchmark capture), or an offline replay of saved pages (batch replay —
 * scripts/course-replay), so a change can be judged on every assignment of a course without a
 * live run.
 */
import {
  closeBrowserTab,
  executeInLockedTab,
  navigateBrowserTabAndWait,
  openNewBrowserTab
} from '../../browser/transport'
import type { BrowserTabTarget } from '../../browser/types'
import { fetchPublicDocument, type BrowserAttachmentFetchResult } from '../documents/document-extractor'

export interface GroundingBrowser {
  /** Opens `url` in a new tab next to `from`; null if it could not load. */
  open(from: BrowserTabTarget, url: string, signal: AbortSignal, timeoutMs: number): Promise<BrowserTabTarget | null>
  /** Navigates `tab` to `url` and waits for it to load; null if it could not. */
  navigate(tab: BrowserTabTarget, url: string, signal: AbortSignal, timeoutMs: number): Promise<BrowserTabTarget | null>
  /** Runs a script that only reads the page (scout, extractor); returns its string result. */
  read(tab: BrowserTabTarget, js: string): Promise<string>
  /** Runs a script that changes the page (a click, a viewer start); returns its string result. */
  act(tab: BrowserTabTarget, js: string): Promise<string>
  /** Runs `buildBrowserAttachmentFetchScript(url)` in the tab (same-site file, student's session). */
  fetchInTab(tab: BrowserTabTarget, url: string, js: string): Promise<string>
  /** Fetches a public document directly (never with the student's session). */
  fetchPublic(url: string, signal?: AbortSignal): Promise<BrowserAttachmentFetchResult>
  close(tab: BrowserTabTarget): Promise<void>
  /** Waits between polls (replay skips the wait: the saved page never changes on its own). */
  wait(ms: number, signal: AbortSignal): Promise<void>
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

/** The student's real browser (AppleScript transport). */
export const liveGroundingBrowser: GroundingBrowser = {
  // Every tab a reader opens is a reading tab (browser/reading-tabs.ts)
  open: (from, url, signal, timeoutMs) => openNewBrowserTab(from, url, signal, timeoutMs, { readOnly: true }),
  navigate: (tab, url, signal, timeoutMs) => navigateBrowserTabAndWait(tab, url, signal, timeoutMs),
  read: (tab, js) => executeInLockedTab(tab, js),
  act: (tab, js) => executeInLockedTab(tab, js),
  fetchInTab: (tab, _url, js) => executeInLockedTab(tab, js),
  fetchPublic: (url, signal) => fetchPublicDocument(url, signal),
  close: (tab) => closeBrowserTab(tab),
  wait: waitMs
}
