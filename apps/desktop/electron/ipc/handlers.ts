import { ipcMain } from 'electron'
import {
  IPC_CHANNELS,
  type AuthStatusPayload,
  type BookmarkTheme,
  type HudPrefsPayload
} from '@copilot/shared'
import type { AppConfig } from '../config/env'
import type { AuthService } from '../services/auth'
import { VALID_THEMES, type PreferencesStore } from '../services/store'
import type { HudWindowManager } from '../services/window'

export interface IpcDeps {
  config: AppConfig
  store: PreferencesStore
  windowManager: HudWindowManager
  authService: AuthService
  getStealthBookmark: () => { label: string; iconDataUrl: string | null }
  onThemeChanged?: () => void
}

export function registerIpcHandlers({
  config,
  store,
  windowManager,
  authService,
  getStealthBookmark,
  onThemeChanged
}: IpcDeps): void {
  ipcMain.handle(IPC_CHANNELS.HUD_GET_PREFS, (): HudPrefsPayload => {
    const bm = getStealthBookmark()
    return {
      theme: store.load().theme,
      locked: windowManager.isLocked(),
      mode: config.mode,
      bookmarkLabel: bm.label,
      bookmarkIcon: bm.iconDataUrl
    }
  })

  ipcMain.on(IPC_CHANNELS.HUD_SAVE_THEME, (_event, nextTheme: BookmarkTheme) => {
    if (!VALID_THEMES.includes(nextTheme)) return
    store.update({ theme: nextTheme }, true)
    onThemeChanged?.()
  })

  ipcMain.on(IPC_CHANNELS.HUD_DRAG_START, () => {
    windowManager.startDragging()
  })

  ipcMain.on(IPC_CHANNELS.HUD_DRAG_END, () => {
    windowManager.stopDragging()
  })

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_STATUS, (): AuthStatusPayload => authService.getStatus())

  ipcMain.handle(IPC_CHANNELS.AUTH_SIGN_IN, async (): Promise<void> => {
    await authService.openBrowserSignIn()
  })

  ipcMain.handle(IPC_CHANNELS.AUTH_SIGN_OUT, async (): Promise<void> => {
    authService.clearSession()
  })
}

