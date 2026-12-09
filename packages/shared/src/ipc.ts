export const IPC_CHANNELS = {
  AI_STATUS: 'ai-status',
  AI_STREAM_START: 'ai-stream-start',
  AI_STREAM_CHUNK: 'ai-stream-chunk',
  AI_CLEAR: 'ai-clear',
  AI_TOGGLE_HIDE: 'ai-toggle-hide',
  HUD_NAV_MOVE: 'hud-nav-move',
  HUD_CYCLE_THEME: 'hud-cycle-theme',
  HUD_SET_THEME: 'hud-set-theme',
  HUD_LOAD_SCRIPT: 'hud-load-script',
  HUD_DRAG_START: 'hud-drag-start',
  HUD_DRAG_END: 'hud-drag-end',
  HUD_LOCK_CHANGED: 'hud-lock-changed',
  HUD_ACTIVITY: 'hud-activity',
  HUD_BOOKMARK_UPDATED: 'hud-bookmark-updated',
  HUD_GET_PREFS: 'hud-get-prefs',
  HUD_SAVE_THEME: 'hud-save-theme',
  AUTH_GET_STATUS: 'auth-get-status',
  AUTH_SIGN_IN: 'auth-sign-in',
  AUTH_SIGN_OUT: 'auth-sign-out'
} as const

export type HudStatus = 'ready' | 'scanning' | 'streaming' | 'copied' | 'error'
export type HudActivityTone = 'working' | 'success' | 'warn' | 'error'
export type NavDirection = 'left' | 'right' | 'up' | 'down'
export type BookmarkTheme = 'chrome-black' | 'chrome-warm' | 'chrome-light' | 'transparent'
export type HudMode = 'local' | 'cloud'

export interface HudActivityPayload {
  /** Short live status label shown inside the bookmark tab; null clears it */
  text: string | null
  tone?: HudActivityTone
}

export interface AiStatusPayload {
  status: HudStatus
  message?: string
}

export interface AiStreamStartPayload {
  requestId: number
}

export interface AiStreamChunkPayload {
  requestId: number
  text: string
}

export interface HudBookmarkPayload {
  label: string
  /** Optional PNG data URL (data:image/png;base64,...), null uses default icon */
  iconDataUrl: string | null
}

export interface HudScriptPayload {
  title: string
  text: string
}

export interface HudPrefsPayload {
  theme: BookmarkTheme
  locked: boolean
  mode: HudMode
  bookmarkLabel: string
  bookmarkIcon: string | null
}

export interface AuthStatusPayload {
  mode: HudMode
  authenticated: boolean
  email?: string
  plan?: PlanTier
}

export type PlanTier = 'free' | 'pro' | 'power'

export type Unsubscribe = () => void

export interface HudBridgeApi {
  readonly platform: string
  getPrefs: () => Promise<HudPrefsPayload>
  saveTheme: (theme: BookmarkTheme) => void
  startDrag: () => void
  endDrag: () => void
  getAuthStatus: () => Promise<AuthStatusPayload>
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  onAiStatus: (callback: (payload: AiStatusPayload) => void) => Unsubscribe
  onAiStreamStart: (callback: (payload: AiStreamStartPayload) => void) => Unsubscribe
  onAiStreamChunk: (callback: (payload: AiStreamChunkPayload) => void) => Unsubscribe
  onAiClear: (callback: () => void) => Unsubscribe
  onAiToggleHide: (callback: () => void) => Unsubscribe
  onNavMove: (callback: (direction: NavDirection) => void) => Unsubscribe
  onCycleTheme: (callback: () => void) => Unsubscribe
  onSetTheme: (callback: (theme: BookmarkTheme) => void) => Unsubscribe
  onLoadScript: (callback: (payload: HudScriptPayload) => void) => Unsubscribe
  onLockChanged: (callback: (locked: boolean) => void) => Unsubscribe
  onHudActivity: (callback: (payload: HudActivityPayload) => void) => Unsubscribe
  onBookmarkUpdated: (callback: (payload: HudBookmarkPayload) => void) => Unsubscribe
}

