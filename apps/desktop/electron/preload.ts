import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC_CHANNELS,
  type AiStatusPayload,
  type AiStreamChunkPayload,
  type AiStreamStartPayload,
  type AuthStatusPayload,
  type BookmarkTheme,
  type HudActivityPayload,
  type HudBookmarkPayload,
  type HudBridgeApi,
  type HudPrefsPayload,
  type HudScriptPayload,
  type NavDirection
} from '@copilot/shared/ipc'

const hudApi: HudBridgeApi = {
  platform: process.platform,

  getPrefs: () => ipcRenderer.invoke(IPC_CHANNELS.HUD_GET_PREFS) as Promise<HudPrefsPayload>,

  saveTheme: (theme: BookmarkTheme) => {
    ipcRenderer.send(IPC_CHANNELS.HUD_SAVE_THEME, theme)
  },

  startDrag: () => {
    ipcRenderer.send(IPC_CHANNELS.HUD_DRAG_START)
  },

  endDrag: () => {
    ipcRenderer.send(IPC_CHANNELS.HUD_DRAG_END)
  },

  getAuthStatus: () =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_STATUS) as Promise<AuthStatusPayload>,

  signIn: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_SIGN_IN) as Promise<void>,

  signOut: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_SIGN_OUT) as Promise<void>,

  onAiStatus: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: AiStatusPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.AI_STATUS, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_STATUS, listener)
    }
  },

  onAiStreamStart: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: AiStreamStartPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.AI_STREAM_START, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_STREAM_START, listener)
    }
  },

  onAiStreamChunk: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: AiStreamChunkPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.AI_STREAM_CHUNK, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_STREAM_CHUNK, listener)
    }
  },

  onAiClear: (callback) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_CHANNELS.AI_CLEAR, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_CLEAR, listener)
    }
  },

  onAiToggleHide: (callback) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_CHANNELS.AI_TOGGLE_HIDE, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_TOGGLE_HIDE, listener)
    }
  },

  onNavMove: (callback) => {
    const listener = (_event: IpcRendererEvent, direction: NavDirection): void => {
      callback(direction)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_NAV_MOVE, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_NAV_MOVE, listener)
    }
  },

  onCycleTheme: (callback) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_CYCLE_THEME, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_CYCLE_THEME, listener)
    }
  },

  onSetTheme: (callback) => {
    const listener = (_event: IpcRendererEvent, theme: BookmarkTheme): void => {
      callback(theme)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_SET_THEME, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_SET_THEME, listener)
    }
  },

  onLoadScript: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: HudScriptPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_LOAD_SCRIPT, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_LOAD_SCRIPT, listener)
    }
  },

  onLockChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, locked: boolean): void => {
      callback(locked)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_LOCK_CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_LOCK_CHANGED, listener)
    }
  },

  onHudActivity: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: HudActivityPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_ACTIVITY, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_ACTIVITY, listener)
    }
  },

  onBookmarkUpdated: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: HudBookmarkPayload): void => {
      callback(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.HUD_BOOKMARK_UPDATED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.HUD_BOOKMARK_UPDATED, listener)
    }
  }
}

contextBridge.exposeInMainWorld('hudApi', hudApi)
