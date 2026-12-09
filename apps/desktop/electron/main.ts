import { app, clipboard, screen } from 'electron'
import {
  AUTOFILL_CHANNELS,
  IPC_CHANNELS,
  type AiStatusPayload,
  type AiStreamChunkPayload,
  type AiStreamStartPayload,
  type HudStatus,
  type KeybindMap
} from '@copilot/shared'
import { loadAppConfig } from './config/env'
import { registerAutoFillIpcHandlers } from './ipc/autofill-handlers'
import { registerIpcHandlers } from './ipc/handlers'
import { createAiProvider, formatAiErrorMessage } from './services/ai'
import { AuthService } from './services/auth'
import { AutoFillConfigStore } from './services/autofill/config-store'
import { AutoFillController } from './services/autofill/controller'
import { startDevHarnessServer } from './services/autofill/dev-harness'
import { AssignmentOverlayManager } from './services/autofill/overlay-window'
import { AutoFillWindowManager } from './services/autofill/window'
import { capturePrimaryScreenJpegBase64 } from './services/capture'
import {
  registerGlobalShortcuts,
  unregisterGlobalShortcuts,
  unregisterManagedShortcuts,
  type ShortcutHandlers
} from './services/shortcuts'
import { PreferencesStore } from './services/store'
import { AppTrayManager } from './services/tray'
import { HudWindowManager } from './services/window'

const config = loadAppConfig()
const store = new PreferencesStore()
const authService = new AuthService(config)
const windowManager = new HudWindowManager(store)
const aiProvider = createAiProvider(config, authService)
const autofillWindow = new AutoFillWindowManager()
const assignmentOverlay = new AssignmentOverlayManager()
let trayManager: AppTrayManager | null = null
let devHarnessServer: ReturnType<typeof startDevHarnessServer> = null

let shortcutHandlers: ShortcutHandlers | null = null

function applyAppShortcuts(keybinds: KeybindMap): void {
  if (!shortcutHandlers) return
  registerGlobalShortcuts(shortcutHandlers, keybinds)
  trayManager?.refresh()
}

const autofill = new AutoFillController(
  new AutoFillConfigStore(config.geminiApiKey),
  autofillWindow,
  assignmentOverlay,
  (payload) => windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, payload),
  (mode) => {
    windowManager.setVisible(mode === 'stealth' || mode === 'both')
    trayManager?.refresh()
  },
  (keybinds) => applyAppShortcuts(keybinds),
  (recording) => {
    if (recording) {
      unregisterManagedShortcuts()
    } else {
      applyAppShortcuts(autofill.getKeybinds())
    }
  },
  (bookmark) => {
    windowManager.send(IPC_CHANNELS.HUD_BOOKMARK_UPDATED, bookmark)
  }
)

let activeRequestId = 0
let activeAbortController: AbortController | null = null
let latestAnswer = ''
let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null

function emitStatus(status: HudStatus, message?: string): void {
  const payload: AiStatusPayload = message ? { status, message } : { status }
  windowManager.send(IPC_CHANNELS.AI_STATUS, payload)
}

function clearCopyFeedbackTimer(): void {
  if (copyFeedbackTimer) {
    clearTimeout(copyFeedbackTimer)
    copyFeedbackTimer = null
  }
}

function abortActiveStream(): void {
  if (activeAbortController) {
    activeAbortController.abort()
    activeAbortController = null
  }
}

async function triggerScreenCapture(): Promise<void> {
  clearCopyFeedbackTimer()
  abortActiveStream()

  const requestId = ++activeRequestId
  console.log(`[HUD] Capture #${requestId} triggered (mode=${aiProvider.name})`)

  const abortController = new AbortController()
  activeAbortController = abortController
  latestAnswer = ''

  // Show scanning indicator in the bookmark tab until the first streamed token arrives
  emitStatus('scanning')
  windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: 'Scanning…', tone: 'working' })

  try {
    const imageBase64 = await capturePrimaryScreenJpegBase64()
    if (requestId !== activeRequestId || abortController.signal.aborted) return

    windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: 'Working…', tone: 'working' })
    let streamStarted = false

    await aiProvider.streamScreenAnalysis({
      imageBase64,
      mimeType: 'image/jpeg',
      signal: abortController.signal,
      onChunk: (text) => {
        if (requestId !== activeRequestId || abortController.signal.aborted) return

        if (!streamStarted) {
          streamStarted = true
          const startPayload: AiStreamStartPayload = { requestId }
          windowManager.send(IPC_CHANNELS.AI_STREAM_START, startPayload)
          emitStatus('streaming')
        }

        latestAnswer += text
        const chunkPayload: AiStreamChunkPayload = { requestId, text }
        windowManager.send(IPC_CHANNELS.AI_STREAM_CHUNK, chunkPayload)
      }
    })

    if (requestId !== activeRequestId || abortController.signal.aborted) return

    if (!streamStarted || latestAnswer.trim().length === 0) {
      windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: null })
      emitStatus('error', 'No answer returned')
      return
    }

    emitStatus('ready')
    console.log(`[HUD] Capture #${requestId} complete (${latestAnswer.length} chars)`)
  } catch (error) {
    if (requestId !== activeRequestId || abortController.signal.aborted) return
    windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: null })
    const msg = formatAiErrorMessage(error)
    console.error(`[HUD] Capture #${requestId} error:`, msg)
    emitStatus('error', msg)
  } finally {
    if (activeAbortController === abortController) {
      activeAbortController = null
    }
  }
}

function copyLatestAnswer(): void {
  const textToCopy = latestAnswer.trim()
  if (!textToCopy) return

  clipboard.writeText(textToCopy)
  emitStatus('copied', 'Copied')

  clearCopyFeedbackTimer()
  copyFeedbackTimer = setTimeout(() => {
    copyFeedbackTimer = null
    if (!activeAbortController) {
      emitStatus('ready')
    }
  }, 1300)
}

// Single-instance lock & deep-link OAuth protocol handling (Windows/Linux)
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
}

app.on('second-instance', (_event, argv) => {
  const deepLink = argv.find((arg) => arg.startsWith(`${config.protocolScheme}://`))
  if (deepLink) {
    authService.handleProtocolUrl(deepLink)
  }
})

// macOS deep-link OAuth protocol handler
app.on('open-url', (event, url) => {
  event.preventDefault()
  authService.handleProtocolUrl(url)
})

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    app.dock?.hide()
  }

  app.setAsDefaultProtocolClient(config.protocolScheme)
  authService.loadSession()

  registerIpcHandlers({
    config,
    store,
    windowManager,
    authService,
    getStealthBookmark: () => autofill.getStealthBookmark()
  })
  windowManager.create()

  shortcutHandlers = {
    onCapture: () => void triggerScreenCapture(),
    onToggleDecoy: () => windowManager.send(IPC_CHANNELS.AI_TOGGLE_HIDE),
    onCopy: () => copyLatestAnswer(),
    onScroll: (direction) => windowManager.send(IPC_CHANNELS.HUD_NAV_MOVE, direction),
    onCycleTheme: () => windowManager.send(IPC_CHANNELS.HUD_CYCLE_THEME),
    onToggleLock: () => windowManager.toggleLock(),
    onNudge: (dx, dy) => windowManager.nudge(dx, dy),
    onOpenDashboard: () => autofillWindow.toggle(),
    onToggleOverlay: () => {
      autofill.toggleOverlay()
    },
    onQuit: () => app.quit()
  }

  // Main Dashboard + Assignment Mode + Stealth Mode orchestration
  registerAutoFillIpcHandlers(autofill, assignmentOverlay)
  autofill.init()
  devHarnessServer = startDevHarnessServer(autofill)
  applyAppShortcuts(autofill.getKeybinds())
  const initialMode = autofill.getOperatingMode()
  if (initialMode === 'assignment') {
    // Keep Stealth bookmark hidden until user selects Stealth or Both
    setTimeout(() => {
      if (autofill.getOperatingMode() === 'assignment') windowManager.setVisible(false)
    }, 350)
  }

  trayManager = new AppTrayManager({
    getMode: () => autofill.getOperatingMode(),
    getKeybinds: () => autofill.getKeybinds(),
    isListening: () => autofill.isListening(),
    isOverlayVisible: () => assignmentOverlay.isVisible(),
    onOpenDashboard: () => autofillWindow.show(),
    onToggleStatusBar: () => {
      autofill.toggleOverlay()
    },
    onSelectMode: (mode) => {
      autofill.saveOptions({ operatingMode: mode })
      autofillWindow.send(AUTOFILL_CHANNELS.STATUS, {
        status: autofill.getState().status,
        running: autofill.getState().running
      })
    },
    onToggleListening: () => autofill.setListening(!autofill.isListening()),
    onQuit: () => app.quit()
  })
  trayManager.init()

  autofillWindow.show()

  const clampWindow = (): void => windowManager.clampToDisplays()
  screen.on('display-metrics-changed', clampWindow)
  screen.on('display-added', clampWindow)
  screen.on('display-removed', clampWindow)

  if (config.mode === 'local' && !config.geminiApiKey) {
    console.warn('[HUD] GEMINI_API_KEY is not set. Add it to your .env file before capturing.')
  }
})

app.on('will-quit', () => {
  windowManager.stopDragging()
  clearCopyFeedbackTimer()
  abortActiveStream()
  autofill.dispose()
  devHarnessServer?.close()
  trayManager?.dispose()
  unregisterGlobalShortcuts()
})

// macOS: clicking the dock icon (shown while AutoFill Desk is open) brings the window back
app.on('activate', () => {
  if (app.isReady()) autofillWindow.show()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

