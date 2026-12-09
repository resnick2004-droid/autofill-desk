import { app, Menu, nativeImage, Tray } from 'electron'
import type { AppOperatingMode, KeybindMap } from '@copilot/shared'

export interface TrayCallbacks {
  getMode: () => AppOperatingMode
  getKeybinds: () => KeybindMap
  isListening: () => boolean
  isOverlayVisible: () => boolean
  onOpenDashboard: () => void
  onToggleStatusBar: () => void
  onSelectMode: (mode: AppOperatingMode) => void
  onToggleListening: () => void
  onQuit: () => void
}

/**
 * Generates a crisp 18x18 monochrome template icon (macOS auto-inverts for dark/light menu bar)
 * without relying on external binary image assets.
 */
function createTrayIcon(): Electron.NativeImage {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">',
    '<rect x="2" y="2" width="14" height="14" rx="4" fill="none" stroke="#ffffff" stroke-width="1.8"/>',
    '<path d="M5.5 9.2l2.3 2.3 4.8-5.1" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    '</svg>'
  ].join('')
  const img = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  )
  if (process.platform === 'darwin') img.setTemplateImage(true)
  return img
}

export class AppTrayManager {
  private tray: Tray | null = null

  constructor(private readonly callbacks: TrayCallbacks) {}

  init(): void {
    if (this.tray) return
    try {
      this.tray = new Tray(createTrayIcon())
      this.tray.setToolTip('AutoFill Desk · Workspace & Stealth HUD')
      this.tray.on('double-click', () => this.callbacks.onOpenDashboard())
      this.refresh()
    } catch (error) {
      console.warn('[Tray] Could not create tray icon:', error)
    }
  }

  refresh(): void {
    if (!this.tray) return
    const mode = this.callbacks.getMode()
    const kb = this.callbacks.getKeybinds()
    const listening = this.callbacks.isListening()
    const overlayOn = this.callbacks.isOverlayVisible()

    const menu = Menu.buildFromTemplate([
      { label: 'Open AutoFill Desk', accelerator: kb.openDashboard, click: () => this.callbacks.onOpenDashboard() },
      {
        label: overlayOn ? 'Hide Status Bar' : 'Show Status Bar',
        accelerator: kb.toggleOverlay,
        enabled: mode !== 'stealth',
        click: () => this.callbacks.onToggleStatusBar()
      },
      { type: 'separator' },
      { label: 'Operating Mode', enabled: false },
      {
        label: 'Workspace Only',
        type: 'radio',
        checked: mode === 'assignment',
        click: () => this.callbacks.onSelectMode('assignment')
      },
      {
        label: 'Stealth Bookmark Only',
        type: 'radio',
        checked: mode === 'stealth',
        click: () => this.callbacks.onSelectMode('stealth')
      },
      {
        label: 'Workspace + Stealth Bookmark',
        type: 'radio',
        checked: mode === 'both',
        click: () => this.callbacks.onSelectMode('both')
      },
      { type: 'separator' },
      {
        label: listening ? 'Disable Quick-Fill Shortcut' : 'Enable Quick-Fill Shortcut',
        click: () => this.callbacks.onToggleListening()
      },
      { type: 'separator' },
      { label: 'Quit', accelerator: kb.quitApp, click: () => this.callbacks.onQuit() }
    ])

    this.tray.setContextMenu(menu)
  }

  dispose(): void {
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }
}

export function isMacPlatform(): boolean {
  return app.isReady() && process.platform === 'darwin'
}

