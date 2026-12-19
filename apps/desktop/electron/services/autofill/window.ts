import { join } from 'path'
import { app, BrowserWindow, screen, shell } from 'electron'

/**
 * The AutoFill Desk settings window: a normal, visible, focusable app window
 * (unlike the HUD bookmark strip). Closing it hides it; the app keeps running.
 */
export class AutoFillWindowManager {
  private win: BrowserWindow | null = null
  private quitting = false

  constructor() {
    app.on('before-quit', () => {
      this.quitting = true
    })
  }

  show(): void {
    const win = this.ensure()
    if (win.isMinimized()) win.restore()
    win.setAlwaysOnTop(false)
    win.show()
    if (process.platform === 'darwin') {
      app.focus({ steal: true })
    }
    win.moveTop()
    win.focus()
  }

  /** Re-show without stealing focus from the app the user is filling */
  showInactive(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.setAlwaysOnTop(false)
    this.win.showInactive()
  }

  hide(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.hide()
  }

  toggle(): void {
    if (this.isVisible() && this.win?.isFocused()) this.hide()
    else this.show()
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized())
  }

  getWebContents(): Electron.WebContents | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.webContents
  }

  send<T>(channel: string, payload?: T): void {
    if (!this.win || this.win.isDestroyed()) return
    if (payload === undefined) this.win.webContents.send(channel)
    else this.win.webContents.send(channel, payload)
  }

  private ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    const isSideBySideSim = !app.isPackaged && process.env.MOCK_BROWSER === '1' && process.env.MOCK_BROWSER_HEADLESS !== '1'
    const wa = isSideBySideSim ? screen.getPrimaryDisplay().workArea : null
    const win = new BrowserWindow({
      width: isSideBySideSim && wa ? Math.min(860, Math.max(780, Math.round(wa.width * 0.46))) : 960,
      height: isSideBySideSim && wa ? Math.min(820, Math.max(620, Math.round(wa.height * 0.86))) : 680,
      ...(isSideBySideSim && wa
        ? { x: wa.x + 16, y: wa.y + Math.round((wa.height - Math.min(820, Math.max(620, Math.round(wa.height * 0.86)))) / 2) }
        : { center: true }),
      minWidth: 780,
      minHeight: 560,
      title: 'AutoFill Desk',
      backgroundColor: '#0e1014',
      show: false,
      movable: true,
      alwaysOnTop: false,
      autoHideMenuBar: true,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      webPreferences: {
        preload: join(__dirname, '../preload/autofill.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    win.once('ready-to-show', () => {
      win.setAlwaysOnTop(false)
      win.show()
      if (process.platform === 'darwin') {
        app.focus({ steal: true })
      }
      win.moveTop()
      win.focus()
    })

    // Keep running in the background when the window is closed
    win.on('close', (event) => {
      if (this.quitting) return
      event.preventDefault()
      win.hide()
    })

    win.on('closed', () => {
      this.win = null
    })

    // Open external links (and mailto) in the default OS app, never inside AutoFill Desk
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(?:https?:\/\/|mailto:)/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      void win.loadURL(`${rendererUrl.replace(/\/+$/, '')}/autofill.html`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/autofill.html'))
    }

    this.win = win
    return win
  }
}
