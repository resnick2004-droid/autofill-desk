import { join } from 'path'
import { app, BrowserWindow, powerMonitor, screen } from 'electron'
import { IPC_CHANNELS } from '@copilot/shared'
import { HUD_WINDOW_HEIGHT, HUD_WINDOW_WIDTH, type PreferencesStore } from './store'

export class HudWindowManager {
  private win: BrowserWindow | null = null
  private isClickThroughLocked = false
  private desiredVisible = true
  private dragInterval: ReturnType<typeof setInterval> | null = null
  private dragOffsetX = 0
  private dragOffsetY = 0
  private wakeInstalled = false
  private wakeTimers: Array<ReturnType<typeof setTimeout>> = []

  constructor(private readonly store: PreferencesStore) {}

  private readonly handleSystemWake = (): void => {
    for (const t of this.wakeTimers) clearTimeout(t)
    this.wakeTimers = []
    for (const ms of [250, 1200]) {
      this.wakeTimers.push(
        setTimeout(() => {
          if (!this.win || this.win.isDestroyed() || !this.win.isVisible()) return
          if (process.platform === 'darwin') {
            app.dock?.hide()
            this.win.hide()
            this.clampToDisplays()
            this.win.showInactive()
            this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
            this.win.setAlwaysOnTop(false)
            this.win.setAlwaysOnTop(true, 'screen-saver', 1)
            this.win.moveTop()
          } else {
            this.clampToDisplays()
            this.win.setAlwaysOnTop(true, 'screen-saver')
            this.win.moveTop()
          }
        }, ms)
      )
    }
  }

  create(initialVisible = true): BrowserWindow {
    this.desiredVisible = initialVisible
    const initial = this.store.load()
    this.isClickThroughLocked = Boolean(initial.locked)

    const win = new BrowserWindow({
      width: HUD_WINDOW_WIDTH,
      height: HUD_WINDOW_HEIGHT,
      x: initial.x,
      y: initial.y,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    if (process.platform === 'darwin') {
      win.setAlwaysOnTop(true, 'screen-saver', 1)
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    } else {
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true)
    }

    // Ghost Mode: exclude HUD from screen shares (Zoom/Meet/Teams), OBS, and screenshots
    win.setContentProtection(true)

    // Draggable by default without stealing focus; lockable via Cmd/Ctrl+Shift+M (persisted)
    if (this.isClickThroughLocked) {
      win.setIgnoreMouseEvents(true, { forward: true })
    } else {
      win.setIgnoreMouseEvents(false)
    }

    win.once('ready-to-show', () => {
      win.setPosition(initial.x, initial.y, false)
      if (this.desiredVisible) {
        this.raiseAndShow(win)
      }
      console.log('[HUD] Ready at:', JSON.stringify(win.getBounds()), `visible=${this.desiredVisible}`)
    })

    win.on('closed', () => {
      this.stopDragging()
      for (const t of this.wakeTimers) clearTimeout(t)
      this.wakeTimers = []
      if (this.wakeInstalled) {
        this.wakeInstalled = false
        powerMonitor.removeListener('resume', this.handleSystemWake)
        powerMonitor.removeListener('unlock-screen', this.handleSystemWake)
        powerMonitor.removeListener('user-did-become-active', this.handleSystemWake)
      }
      this.win = null
    })

    if (!this.wakeInstalled) {
      this.wakeInstalled = true
      powerMonitor.on('resume', this.handleSystemWake)
      powerMonitor.on('unlock-screen', this.handleSystemWake)
      powerMonitor.on('user-did-become-active', this.handleSystemWake)
    }

    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      void win.loadURL(rendererUrl)
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'))
    }

    this.win = win
    return win
  }

  send<T>(channel: string, payload?: T): void {
    if (!this.win || this.win.isDestroyed()) return
    if (payload === undefined) {
      this.win.webContents.send(channel)
    } else {
      this.win.webContents.send(channel, payload)
    }
  }

  isLocked(): boolean {
    return this.isClickThroughLocked
  }

  getWebContents(): Electron.WebContents | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.webContents
  }

  private raiseAndShow(win: BrowserWindow): void {
    this.clampToDisplays()
    win.showInactive()
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.setAlwaysOnTop(false)
      win.setAlwaysOnTop(true, 'screen-saver', 1)
    } else {
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true)
    }
    win.moveTop()
  }

  setVisible(visible: boolean): void {
    this.desiredVisible = visible
    if (!this.win || this.win.isDestroyed()) {
      if (visible) this.create(true)
      return
    }
    if (visible) this.raiseAndShow(this.win)
    else this.win.hide()
  }

  toggleLock(): void {
    this.isClickThroughLocked = !this.isClickThroughLocked
    this.store.update({ locked: this.isClickThroughLocked }, true)
    if (!this.win || this.win.isDestroyed()) return

    if (this.isClickThroughLocked) {
      this.stopDragging()
      this.win.setIgnoreMouseEvents(true, { forward: true })
    } else {
      this.win.setIgnoreMouseEvents(false)
    }
    this.send(IPC_CHANNELS.HUD_LOCK_CHANGED, this.isClickThroughLocked)
  }

  startDragging(): void {
    if (!this.win || this.win.isDestroyed() || this.isClickThroughLocked) return
    this.stopDragging()

    const cursor = screen.getCursorScreenPoint()
    const bounds = this.win.getBounds()
    this.dragOffsetX = cursor.x - bounds.x
    this.dragOffsetY = cursor.y - bounds.y

    this.dragInterval = setInterval(() => {
      if (!this.win || this.win.isDestroyed()) {
        this.stopDragging()
        return
      }
      const nextCursor = screen.getCursorScreenPoint()
      const current = this.store.load()
      const next = this.store.clampToVirtualDesktop(
        nextCursor.x - this.dragOffsetX,
        nextCursor.y - this.dragOffsetY
      )
      if (current.x !== next.x || current.y !== next.y) {
        this.store.update({ x: next.x, y: next.y }, false)
        this.win.setPosition(next.x, next.y, false)
      }
    }, 16)
  }

  stopDragging(): void {
    if (this.dragInterval) {
      clearInterval(this.dragInterval)
      this.dragInterval = null
      this.store.persist()
    }
  }

  nudge(dx: number, dy: number): void {
    if (!this.win || this.win.isDestroyed()) return
    const current = this.store.load()
    const updated = this.store.update({ x: current.x + dx, y: current.y + dy }, true)
    this.win.setPosition(updated.x, updated.y, false)
  }

  clampToDisplays(): void {
    if (!this.win || this.win.isDestroyed()) return
    const current = this.store.load()
    const clamped = this.store.update({ x: current.x, y: current.y }, false)
    this.win.setPosition(clamped.x, clamped.y, false)
  }
}

