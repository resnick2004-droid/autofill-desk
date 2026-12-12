/**
 * The app's own browser as browser/app-browser-start.ts needs it, over the routing layer
 * (browser/transport.ts): its tabs by recent use, a new tab that is not shown, a read in every frame,
 * closing a tab. Used by the controller and by the Electron self-test, so both drive the same thing.
 */
import type { AppBrowserStartHost } from './app-browser-start'
import {
  APP_BROWSER_ANCHOR,
  closeBrowserTab,
  executeInAppBrowserFrames,
  listAppBrowserTabsByRecentUse,
  openNewBrowserTab,
  readPageAsVisitor
} from './transport'

type VisitorFrames = Array<{ top: boolean; result: string | null }>

/** A portal's page for a visitor with no session does not change from minute to minute: one read serves ten minutes. */
const VISITOR_READ_KEEP_MS = 10 * 60_000
const visitorReads = new Map<string, { at: number; frames: VisitorFrames }>()

async function visitorRead(url: string, js: string, signal: AbortSignal): Promise<VisitorFrames | null> {
  const kept = visitorReads.get(url)
  if (kept && Date.now() - kept.at < VISITOR_READ_KEEP_MS) return kept.frames
  const frames = await readPageAsVisitor(url, js, signal)
  if (frames && frames.some((f) => f.top && f.result)) visitorReads.set(url, { at: Date.now(), frames })
  return frames
}

/** Forgets the kept visitor reads (tests). */
export function forgetVisitorReads(): void {
  visitorReads.clear()
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

export function createAppBrowserStartHost(opts: { openTimeoutMs?: number } = {}): AppBrowserStartHost {
  return {
    tabsByRecentUse: () => listAppBrowserTabsByRecentUse(),
    openHidden: (url, signal) => openNewBrowserTab(APP_BROWSER_ANCHOR, url, signal, opts.openTimeoutMs ?? 25_000),
    readFrames: (tab, js) => executeInAppBrowserFrames(tab, js),
    closeTab: (tab) => closeBrowserTab(tab),
    readAsVisitor: (url, js, signal) => visitorRead(url, js, signal),
    wait: (ms, signal) => pause(ms, signal)
  }
}
