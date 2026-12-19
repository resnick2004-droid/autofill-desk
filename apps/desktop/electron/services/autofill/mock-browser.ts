import { app, BrowserWindow, screen } from 'electron'
import type { BrowserTabTarget } from './browser/types'
import { buildClickNavElementScript } from './portal/mission/page-scripts'

/**
 * Dev-only embedded Chromium browser tab (`MOCK_BROWSER=1`).
 * Never activates in packaged production builds.
 * Lets the Simulated Student stress-test 100% of production DOM extraction,
 * writing, dirty-tracking, step-submission, and navigation scripts without
 * fighting macOS Chrome window focus or AppleScript permissions.
 */
export function isMockBrowserEnabled(): boolean {
  return process.env.MOCK_BROWSER === '1' && !app.isPackaged
}

/**
 * eval seam (docs/quality/process.md §0): the offline eval runner may take over a click on a saved
 * page whose effect was saved too (a reveal click that opened an editor: bench/course-capture.ts item
 * acts). It loads the saved after-click state into this window and returns what was clicked; null =
 * not handled (the ordinary scripted click runs on the inert saved page).
 */
export type MockClickInterceptor = (elementId: string) => Promise<{ label: string; url: string } | null>

class MockBrowserController {
  private win: BrowserWindow | null = null
  private session: Electron.Session | null = null
  private clickInterceptor: MockClickInterceptor | null = null

  /** eval seam: see MockClickInterceptor. Null (always, in the product) = no interception. */
  setClickInterceptor(fn: MockClickInterceptor | null): void {
    this.clickInterceptor = fn
  }

  /** eval seam: lets the interceptor handle a click first. Null when not handled or none is set. */
  async interceptClick(elementId: string): Promise<{ label: string; url: string } | null> {
    if (!this.clickInterceptor) return null
    try {
      return await this.clickInterceptor(elementId)
    } catch {
      return null
    }
  }

  /**
   * eval seam (docs/quality/process.md §0): the offline eval runner gives the window a session that
   * serves only the case's saved pages. Takes effect for the next window (call dispose() first).
   */
  setSession(ses: Electron.Session | null): void {
    this.session = ses
  }

  private ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    const headless = process.env.MOCK_BROWSER_HEADLESS === '1'
    const wa = screen.getPrimaryDisplay().workArea
    const winWidth = Math.min(960, Math.max(760, Math.round(wa.width * 0.52)))
    const winHeight = Math.min(820, Math.max(620, Math.round(wa.height * 0.86)))
    const winX = Math.max(wa.x, wa.x + wa.width - winWidth - 20)
    const winY = wa.y + Math.round((wa.height - winHeight) / 2)

    const win = new BrowserWindow({
      width: winWidth,
      height: winHeight,
      x: winX,
      y: winY,
      title: 'Simulated Student Browser — Mock Campus Portal',
      show: !headless,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...(this.session ? { session: this.session } : {})
      }
    })
    if (!headless) {
      win.showInactive()
    }
    win.on('closed', () => {
      this.win = null
    })
    // Intercept window.open / target="_blank" inside the same mock browser window
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void win.loadURL(url)
      }
      return { action: 'deny' }
    })
    this.win = win
    return win
  }

  getWebContents(): Electron.WebContents | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.webContents
  }

  getTarget(): BrowserTabTarget | null {
    if (!this.win || this.win.isDestroyed()) return null
    const url = this.win.webContents.getURL() || ''
    if (!/^https?:\/\//i.test(url)) return null
    return {
      appName: 'Mock Chromium',
      engine: 'chromium',
      windowId: '1',
      tabId: '1',
      url,
      title: this.win.webContents.getTitle() || ''
    }
  }

  async navigate(url: string, signal?: AbortSignal, timeoutMs = 15_000): Promise<BrowserTabTarget | null> {
    if (signal?.aborted) return null
    const win = this.ensure()
    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        win.webContents.removeListener('did-finish-load', done)
        win.webContents.removeListener('did-fail-load', done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      signal?.addEventListener('abort', done, { once: true })
      win.webContents.once('did-finish-load', done)
      win.webContents.once('did-fail-load', done)
      void win.loadURL(url).catch(done)
    })
    await new Promise((r) => setTimeout(r, 120))
    return this.getTarget()
  }

  async execute(jsSource: string): Promise<string> {
    const win = this.ensure()
    const res = await win.webContents.executeJavaScript(jsSource, true)
    if (res === undefined || res === null) return ''
    return typeof res === 'string' ? res : JSON.stringify(res)
  }

  async clickAndFollow(
    elementId: string,
    signal?: AbortSignal
  ): Promise<{
    ok: boolean
    target: BrowserTabTarget
    openedNewTab: boolean
    label?: string
    navigated: boolean
  }> {
    const win = this.ensure()
    const beforeUrl = win.webContents.getURL()
    const taken = signal?.aborted ? null : await this.interceptClick(elementId)
    if (taken) {
      const t = this.getTarget()
      return {
        ok: true,
        target: t ?? { appName: 'Mock Chromium', engine: 'chromium', windowId: '1', tabId: '1', url: taken.url, title: '' },
        openedNewTab: false,
        label: taken.label || undefined,
        navigated: true
      }
    }
    let navHappened = false
    const onNav = (): void => {
      navHappened = true
    }
    win.webContents.once('did-finish-load', onNav)

    let clickedLabel = ''
    let ok = false
    try {
      const raw = await this.execute(buildClickNavElementScript(elementId))
      const parsed = raw ? (JSON.parse(raw) as { ok?: boolean; label?: string }) : {}
      ok = Boolean(parsed.ok)
      clickedLabel = parsed.label || ''
    } catch {
      ok = false
    }

    // Wait briefly for navigation/form POST redirect if click triggered one
    const deadline = Date.now() + 2500
    while (Date.now() < deadline && !signal?.aborted) {
      if (navHappened && !win.webContents.isLoading()) break
      await new Promise((r) => setTimeout(r, 100))
    }
    win.webContents.removeListener('did-finish-load', onNav)
    await new Promise((r) => setTimeout(r, 140))

    const target = this.getTarget() ?? {
      appName: 'Mock Chromium',
      engine: 'chromium',
      windowId: '1',
      tabId: '1',
      url: win.webContents.getURL() || beforeUrl,
      title: win.webContents.getTitle() || ''
    }
    return {
      ok,
      target,
      openedNewTab: false,
      label: clickedLabel || undefined,
      navigated: target.url !== beforeUrl || navHappened
    }
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy()
      this.win = null
    }
  }
}

export const mockBrowser = new MockBrowserController()
