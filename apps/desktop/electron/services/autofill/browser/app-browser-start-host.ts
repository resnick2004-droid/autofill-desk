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
  openNewBrowserTab
} from './transport'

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
    wait: (ms, signal) => pause(ms, signal)
  }
}
