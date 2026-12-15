import { join } from 'path'
import { app, BrowserWindow, powerMonitor, screen } from 'electron'
import { isEvalMode } from './eval/eval-mode'
import {
  AUTOFILL_OVERLAY_CHANNELS,
  type AutoFillAccent,
  type AutoFillAttentionItem,
  type AutoFillOverlayPosition,
  type AutoFillOverlayState,
  type AutoFillTheme,
  type PagePopupPrompt
} from '@copilot/shared'

const OVERLAY_WIDTH = 476
const OVERLAY_HEIGHT = 86
const MARGIN_X = 22
const MARGIN_Y = 22

const INITIAL_STATE: AutoFillOverlayState = {
  visible: false,
  stage: 'idle',
  title: 'AutoFill Desk',
  detail: 'Press hotkey or click Fill Page to start',
  completed: 0,
  total: 0,
  accent: 'blue',
  theme: 'dark',
  running: false
}

/**
 * Persistent floating dock & live progress bar for AutoFill Desk.
 * - Stays cleanly visible at bottom-center (or top-right) while Workspace mode is active,
 *   showing quick actions (Fill Page / Sweep / Desk) when idle and morphing into a live
 *   progress bar with ticking stage status + Stop button while running.
 * - Uses identical macOS 'screen-saver' + visibleOnFullScreen window level as the Stealth HUD
 *   so it floats cleanly above Chrome, Safari, and full-screen Spaces without stealing focus.
 */
export class AssignmentOverlayManager {
  private win: BrowserWindow | null = null
  private state: AutoFillOverlayState = INITIAL_STATE
  private resetTimer: ReturnType<typeof setTimeout> | null = null
  private keepOnTopTimer: ReturnType<typeof setInterval> | null = null
  private wakeTimers: Array<ReturnType<typeof setTimeout>> = []
  private systemHooksInstalled = false
  private systemSleeping = false
  private lastDisplayId: number | null = null
  private position: AutoFillOverlayPosition = 'bottom-center'
  private enabled = !isEvalMode() // eval seam (docs/quality/process.md §0): never shown in eval
  private dismissed = false
  private onVisibilityChanged?: (visible: boolean) => void

  private readonly handleSystemSleep = (): void => {
    this.systemSleeping = true
    this.clearWakeTimers()
    this.stopKeepOnTop()
    // Hide the native window cleanly before sleep/lock (without marking dismissed) so that
    // on wake/unlock WindowServer allocates a fresh Space attachment at screen-saver level.
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide()
    }
  }

  private readonly handleSystemWake = (): void => {
    this.systemSleeping = false
    this.scheduleWakeRecovery()
  }

  private readonly handleDisplayChange = (): void => {
    this.scheduleWakeRecovery()
  }

  setVisibilityListener(cb: (visible: boolean) => void): void {
    this.onVisibilityChanged = cb
  }

  getState(): AutoFillOverlayState {
    return this.state
  }

  isVisible(): boolean {
    return this.state.visible && !this.dismissed && this.enabled && this.position !== 'off'
  }

  getWebContents(): Electron.WebContents | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.webContents
  }

  /** Toggle the floating status bar ON or OFF without closing the app */
  toggle(): boolean {
    if (this.isVisible()) {
      this.dismiss()
      return false
    }
    this.restore()
    return this.isVisible()
  }

  /** User clicked × on the floating status bar — hide cleanly until toggled back on or next run */
  dismiss(): void {
    this.dismissed = true
    this.clearResetTimer()
    this.stopKeepOnTop()
    this.state = { ...this.state, visible: false }
    if (this.win && !this.win.isDestroyed()) {
      this.sendState()
      this.win.hide()
    }
    this.onVisibilityChanged?.(false)
  }

  /** Allow the floating bar to appear again (e.g. when starting a new run or changing dock position) */
  clearDismissed(): void {
    this.dismissed = false
  }

  /** Re-open the floating dock immediately (e.g. from Dashboard toggle or menu bar tray) */
  restore(): void {
    this.dismissed = false
    if (!this.enabled) return
    if (this.position === 'off') this.position = 'bottom-center'
    this.state = { ...this.state, visible: true }
    const win = this.ensure()
    this.reposition(win)
    this.raiseAboveAll(win, true)
    this.sendState()
    this.startKeepOnTop()
    // Re-assert top level once macOS WindowServer finishes ordering the re-shown window
    setTimeout(() => {
      if (this.state.visible && !this.dismissed && this.win && !this.win.isDestroyed()) {
        this.raiseAboveAll(this.win, true)
      }
    }, 120)
    this.onVisibilityChanged?.(true)
  }

  /** Enable/disable the persistent dock based on operatingMode + overlayPosition */
  syncConfig(opts: {
    enabled: boolean
    position: AutoFillOverlayPosition
    accent: AutoFillAccent
    theme: AutoFillTheme
    hotkeyHint?: string
  }): void {
    // eval seam (docs/quality/process.md §0): an offline eval app never shows the always-on-top bar
    this.enabled = opts.enabled && !isEvalMode()
    this.position = opts.position
    this.state = {
      ...this.state,
      accent: opts.accent,
      theme: opts.theme
    }

    if (!this.enabled || this.position === 'off') {
      this.hide()
      return
    }

    if (this.dismissed) {
      if (!this.state.running && this.state.stage === 'idle') {
        this.state = {
          ...this.state,
          visible: false,
          title: 'AutoFill Desk',
          detail: opts.hotkeyHint ? `Ready · ${opts.hotkeyHint} to fill` : 'Ready',
          actionLabel: undefined,
          actionPath: undefined
        }
      }
      return
    }

    if (!this.state.running && this.state.stage === 'idle') {
      this.state = {
        ...this.state,
        visible: true,
        title: 'AutoFill Desk',
        detail: opts.hotkeyHint ? `Ready · ${opts.hotkeyHint} to fill` : 'Ready',
        actionLabel: undefined,
        actionPath: undefined
      }
    } else {
      this.state = { ...this.state, visible: true }
    }

    const win = this.ensure()
    this.reposition(win)
    this.raiseAboveAll(win)
    this.sendState()
    this.startKeepOnTop()
  }

  update(next: Omit<AutoFillOverlayState, 'visible'>, revertToIdleAfterMs?: number): void {
    this.clearResetTimer()
    if (!this.enabled || this.position === 'off') {
      this.hide()
      return
    }

    // A page's pop-up waiting for the student, and the checklist items that wait on them, stay on
    // the bar whatever the progress line says
    const pagePopup = this.state.pagePopup ?? null
    const attention = this.state.attention ?? []
    if (this.dismissed) {
      this.state = { ...next, pagePopup, attention, visible: false }
      return
    }

    this.state = { ...next, pagePopup, attention, visible: true }
    const win = this.ensure()
    this.reposition(win)
    this.raiseAboveAll(win)
    this.sendState()
    this.startKeepOnTop()

    if (revertToIdleAfterMs && revertToIdleAfterMs > 0) {
      this.resetTimer = setTimeout(() => {
        this.resetTimer = null
        if (!this.enabled || this.position === 'off' || this.dismissed) {
          this.hide()
          return
        }
        this.state = {
          ...this.state,
          visible: true,
          stage: 'idle',
          title: 'AutoFill Desk',
          detail: 'Ready',
          completed: 0,
          total: 0,
          running: false,
          actionLabel: undefined,
          actionPath: undefined,
          signInAction: undefined,
          where: undefined
        }
        this.sendState()
      }, revertToIdleAfterMs)
    }
  }

  /**
   * Shows (or clears) a page's pop-up waiting for the student. It brings the bar back if the student
   * had closed it — the pop-up needs their answer — unless the bar is turned off in this mode.
   * Showing it answers nothing: only the student's click on its buttons does.
   */
  setPagePopup(prompt: PagePopupPrompt | null): void {
    this.state = { ...this.state, pagePopup: prompt }
    if (prompt && !this.isVisible() && this.enabled) {
      this.restore()
      return
    }
    if (this.win && !this.win.isDestroyed()) this.sendState()
  }

  /**
   * The checklist items that wait on the student (problem states, plan C9), refreshed whenever the
   * checklist changes. Unlike a pop-up it does not bring back a bar the student closed.
   */
  setAttention(items: AutoFillAttentionItem[]): void {
    const before = JSON.stringify(this.state.attention ?? [])
    if (before === JSON.stringify(items)) return
    this.state = { ...this.state, attention: items }
    if (this.win && !this.win.isDestroyed()) this.sendState()
  }

  hide(): void {
    this.clearResetTimer()
    this.stopKeepOnTop()
    this.state = { ...this.state, visible: false, running: false }
    if (this.win && !this.win.isDestroyed()) {
      this.sendState()
      this.win.hide()
    }
  }

  dispose(): void {
    this.clearResetTimer()
    this.clearWakeTimers()
    this.stopKeepOnTop()
    this.uninstallSystemHooks()
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy()
      this.win = null
    }
  }

  private installSystemHooks(): void {
    if (this.systemHooksInstalled) return
    this.systemHooksInstalled = true
    powerMonitor.on('suspend', this.handleSystemSleep)
    powerMonitor.on('lock-screen', this.handleSystemSleep)
    powerMonitor.on('resume', this.handleSystemWake)
    powerMonitor.on('unlock-screen', this.handleSystemWake)
    powerMonitor.on('user-did-become-active', this.handleSystemWake)
    screen.on('display-added', this.handleDisplayChange)
    screen.on('display-removed', this.handleDisplayChange)
    screen.on('display-metrics-changed', this.handleDisplayChange)
  }

  private uninstallSystemHooks(): void {
    if (!this.systemHooksInstalled) return
    this.systemHooksInstalled = false
    powerMonitor.removeListener('suspend', this.handleSystemSleep)
    powerMonitor.removeListener('lock-screen', this.handleSystemSleep)
    powerMonitor.removeListener('resume', this.handleSystemWake)
    powerMonitor.removeListener('unlock-screen', this.handleSystemWake)
    powerMonitor.removeListener('user-did-become-active', this.handleSystemWake)
    screen.removeListener('display-added', this.handleDisplayChange)
    screen.removeListener('display-removed', this.handleDisplayChange)
    screen.removeListener('display-metrics-changed', this.handleDisplayChange)
  }

  private clearWakeTimers(): void {
    for (const t of this.wakeTimers) clearTimeout(t)
    this.wakeTimers = []
  }

  /**
   * After macOS sleep/wake, lid close/open, screen lock/unlock, or monitor hotplug,
   * WindowServer frequently demotes floating transparent windows behind full-screen Spaces
   * or leaves them stranded on an old Space. Staggered hide→showInactive→level-toggle
   * re-registers the NSWindow at CGSScreenSaverWindowLevel across all Spaces.
   */
  private scheduleWakeRecovery(): void {
    this.clearWakeTimers()
    if (!this.isVisible() || this.systemSleeping) return
    const delays = [180, 700, 1800, 3200]
    for (let i = 0; i < delays.length; i++) {
      const hardReattach = i <= 1
      const timer = setTimeout(() => {
        if (!this.isVisible() || this.systemSleeping) return
        this.reattachToTopLayer(hardReattach)
        this.startKeepOnTop()
      }, delays[i])
      this.wakeTimers.push(timer)
    }
  }

  private reattachToTopLayer(hardReattach = true): void {
    if (!this.isVisible()) return
    const win = this.ensure()
    if (process.platform === 'darwin') {
      // Ensure app stays in accessory mode so screen-saver panels float above full-screen Spaces
      app.dock?.hide()
    }
    if (hardReattach && win.isVisible()) {
      win.hide()
      // Let AppKit flush orderOut before re-showing so WindowServer binds the fresh Space
      const timer = setTimeout(() => {
        if (!this.isVisible() || !this.win || this.win.isDestroyed()) return
        this.reposition(this.win)
        this.raiseAboveAll(this.win, true)
        this.sendState()
      }, 60)
      this.wakeTimers.push(timer)
      return
    }
    this.reposition(win)
    this.raiseAboveAll(win, true)
    this.sendState()
  }

  private clearResetTimer(): void {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer)
      this.resetTimer = null
    }
  }

  private startKeepOnTop(): void {
    if (this.keepOnTopTimer) return
    this.keepOnTopTimer = setInterval(() => {
      if (!this.state.visible || !this.win || this.win.isDestroyed()) {
        this.stopKeepOnTop()
        return
      }
      const cursor = screen.getCursorScreenPoint()
      const display = screen.getDisplayNearestPoint(cursor) ?? screen.getPrimaryDisplay()
      const displayChanged = this.lastDisplayId !== null && this.lastDisplayId !== display.id
      this.lastDisplayId = display.id

      this.reposition(this.win)
      if (displayChanged) {
        this.reattachToTopLayer(true)
      } else {
        this.raiseAboveAll(this.win)
      }
    }, 1500)
  }

  private stopKeepOnTop(): void {
    if (this.keepOnTopTimer) {
      clearInterval(this.keepOnTopTimer)
      this.keepOnTopTimer = null
    }
  }

  private raiseAboveAll(win: BrowserWindow, forceLevelRefresh = false): void {
    const wasHidden = !win.isVisible()
    if (wasHidden) win.showInactive()
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      if (wasHidden || forceLevelRefresh) {
        // Toggle off→on to force macOS WindowServer to re-promote a previously hidden window
        win.setAlwaysOnTop(false)
      }
      win.setAlwaysOnTop(true, 'screen-saver', 1)
    } else {
      win.setVisibleOnAllWorkspaces(true)
      win.setAlwaysOnTop(true, 'screen-saver')
    }
    win.moveTop()
  }

  private ensure(): BrowserWindow {
    this.installSystemHooks()
    if (this.win && !this.win.isDestroyed()) return this.win

    const win = new BrowserWindow({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/overlay.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.setAlwaysOnTop(true, 'screen-saver', 1)
    } else {
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true)
    }

    // Keep floating status bar out of screen shares and Vision screenshots
    win.setContentProtection(true)

    win.webContents.on('did-finish-load', () => {
      this.sendState()
      if (this.state.visible) this.raiseAboveAll(win)
    })
    win.on('closed', () => {
      this.stopKeepOnTop()
      this.win = null
    })

    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      void win.loadURL(`${rendererUrl.replace(/\/+$/, '')}/overlay.html`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/overlay.html'))
    }

    this.reposition(win)
    this.win = win
    return win
  }

  private reposition(win: BrowserWindow): void {
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor) ?? screen.getPrimaryDisplay()
    const { x, y, width, height } = display.workArea
    const posX =
      this.position === 'top-right'
        ? x + width - OVERLAY_WIDTH - MARGIN_X
        : Math.round(x + (width - OVERLAY_WIDTH) / 2)
    const posY =
      this.position === 'top-right'
        ? y + MARGIN_Y
        : y + height - OVERLAY_HEIGHT - MARGIN_Y
    const [curX, curY] = win.getPosition()
    if (curX !== posX || curY !== posY) {
      win.setPosition(posX, posY, false)
    }
  }

  private sendState(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.webContents.send(AUTOFILL_OVERLAY_CHANNELS.STATE, this.state)
  }
}
