import { devNow } from './services/autofill/dev-clock'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { app, clipboard, screen } from 'electron'
import { installHiddenMode, installStandInAi } from './services/autofill/hidden-mode'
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
import { registerStudyIpcHandlers } from './ipc/study-handlers'
import { privateNamesOf, registerDiagnosticsIpcHandlers } from './ipc/diagnostics-handlers'
import { createAiProvider, formatAiErrorMessage } from './services/ai'
import { AuthService } from './services/auth'
import { AutoFillConfigStore } from './services/autofill/config-store'
import { AutoFillController } from './services/autofill/controller'
import { startDevHarnessServer } from './services/autofill/dev-harness'
import { isEvalMode } from './services/autofill/eval/eval-mode'
import { mockBrowser } from './services/autofill/mock-browser'
import { AssignmentOverlayManager } from './services/autofill/overlay-window'
import { deliverablesRoot } from './services/autofill/portal/deliver/deliverables-root'
import { configureSavedRecognition, shutdownTextRecognition } from './services/autofill/portal/documents/text-recognition'
import { safeSheetName } from './services/autofill/portal/study/study-export'
import { OutsideSourceService } from './services/autofill/portal/study/outside/outside-service'
import { StudyService } from './services/autofill/portal/study/study-service'
import { pruneManagedStorage } from './services/autofill/storage/storage-hygiene'
import { pruneCourseReads } from './services/autofill/portal/course-model/read-hygiene'
import { migrateLegacyUserDataIfNeeded } from './services/autofill/storage/userdata-migration'
import { AutoFillWindowManager } from './services/autofill/window'
import { capturePrimaryScreenJpegBase64 } from './services/capture'
import { installCrashGuard } from './services/crash-guard'
import {
  registerGlobalShortcuts,
  unregisterGlobalShortcuts,
  unregisterManagedShortcuts,
  type ShortcutHandlers
} from './services/shortcuts'
import { PreferencesStore } from './services/store'
import { AppTrayManager } from './services/tray'
import { HudWindowManager } from './services/window'
import { runSelfCheck } from './self-check'

// `--self-check` (electron/self-check.ts) works in a data folder of its own, made for the run and
// removed after it: a packaged app's default folder is the student's, and the check reads and
// writes nothing of theirs. Set before anything below opens a file.
// Windows shows a toast (deadline reminders) only for an app whose id matches the installed
// shortcut's: electron-builder stamps the shortcut with the appId of electron-builder.yml.
if (process.platform === 'win32') app.setAppUserModelId('com.autofilldesk.desktop')

const SELF_CHECK = process.argv.includes('--self-check')
const selfCheckDataDir = SELF_CHECK ? mkdtempSync(join(tmpdir(), 'autofill-self-check-')) : null
if (selfCheckDataDir) {
  app.setPath('userData', selfCheckDataDir)
} else if (!app.isPackaged && process.env.AUTOFILL_DEV_USER_DATA) {
  // Isolated dev-only userData path for automated Simulated Student walkthroughs
  app.setPath('userData', process.env.AUTOFILL_DEV_USER_DATA)
} else if (app.isPackaged && !isEvalMode()) {
  // Non-destructive one-time migration when upgrading from legacy HUD Copilot / @copilot/desktop
  migrateLegacyUserDataIfNeeded(app.getPath('userData'))
}

// Scans recognised on this computer are kept (by file content and engine version) so a course's
// readings are recognised once; AUTOFILL_OCR_CACHE_DIR, when set (the eval), is used instead
configureSavedRecognition({ dir: join(app.getPath('userData'), 'ocr-results') })

// Sanitized, secret-redacted crash logs (0o600 rotated) for uncaught errors in normal app runs
const crashGuard =
  !SELF_CHECK && !isEvalMode()
    ? installCrashGuard({
        logDir: join(app.getPath('userData'), 'crash-logs'),
        appVersion: app.getVersion()
      })
    : null

const config = loadAppConfig()
const store = new PreferencesStore()
const authService = new AuthService(config)
const windowManager = new HudWindowManager(store)
const autofillWindow = new AutoFillWindowManager()
const assignmentOverlay = new AssignmentOverlayManager()
let trayManager: AppTrayManager | null = null
let devHarnessServer: ReturnType<typeof startDevHarnessServer> = null

let shortcutHandlers: ShortcutHandlers | null = null

function applyAppShortcuts(keybinds: KeybindMap): void {
  // eval seam (docs/quality/process.md §0): an offline eval run takes no global shortcut
  if (!shortcutHandlers || isEvalMode()) return
  const stealthActive = autofill.getOperatingMode() !== 'assignment'
  registerGlobalShortcuts(shortcutHandlers, keybinds, { stealthActive })
  trayManager?.refresh()
}

const autofill = new AutoFillController(
  new AutoFillConfigStore(config.geminiApiKey),
  autofillWindow,
  assignmentOverlay,
  (payload) => windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, payload),
  (mode) => {
    windowManager.setVisible(mode === 'stealth' || mode === 'both')
    applyAppShortcuts(autofill.getKeybinds())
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

const aiProvider = createAiProvider(config, authService, () => autofill.getResolvedApiKeys())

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

autofill.setStealthHudBridge({
  getTheme: () => store.load().theme,
  setTheme: (theme) => {
    store.update({ theme }, true)
    windowManager.send(IPC_CHANNELS.HUD_SET_THEME, theme)
  },
  isLocked: () => windowManager.isLocked(),
  toggleLock: () => {
    windowManager.toggleLock()
    return windowManager.isLocked()
  },
  loadScript: (title, text) => {
    clearCopyFeedbackTimer()
    abortActiveStream()
    activeRequestId += 1
    latestAnswer = text
    windowManager.setVisible(true)
    windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: null })
    windowManager.send(IPC_CHANNELS.HUD_LOAD_SCRIPT, { title, text })
    emitStatus('ready')
  }
})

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
    const imageBase64 =
      process.env.MOCK_SOLVER === '1' && !app.isPackaged
        ? '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
        : await capturePrimaryScreenJpegBase64()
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
// `--self-check` runs beside an open copy of the app and takes no lock
const gotSingleInstanceLock = SELF_CHECK || app.requestSingleInstanceLock()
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

// An eval run never shows in the Dock or takes focus from the person working at the machine
if (process.platform === 'darwin' && isEvalMode()) app.setActivationPolicy('accessory')
installHiddenMode()
installStandInAi()

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    app.dock?.hide()
  }
  if (SELF_CHECK) {
    // Checks the parts shipped as files, prints the result and exits: no window, tray or shortcut
    void runSelfCheck().then((code) => {
      try {
        if (selfCheckDataDir) rmSync(selfCheckDataDir, { recursive: true, force: true })
      } catch {
        // the system clears its temp folder
      }
      app.exit(code)
    })
    return
  }

  app.setAsDefaultProtocolClient(config.protocolScheme)
  authService.loadSession()

  registerIpcHandlers({
    config,
    store,
    windowManager,
    authService,
    getStealthBookmark: () => autofill.getStealthBookmark(),
    onThemeChanged: () => autofill.notifyStealthStateChanged()
  })
  // eval seam (docs/quality/process.md §0): an offline eval run shows no window (no HUD, tray or
  // desk); it is driven only through the dev harness
  const evalRun = isEvalMode()
  const initialMode = autofill.getOperatingMode()
  if (!evalRun) windowManager.create(initialMode !== 'assignment')

  shortcutHandlers = {
    onCapture: () => {
      if (autofill.getOperatingMode() === 'assignment') return
      void triggerScreenCapture()
    },
    onToggleDecoy: () => {
      // Abort any in-flight Quick Answer stream so it never breaks disguise seconds later
      abortActiveStream()
      windowManager.send(IPC_CHANNELS.HUD_ACTIVITY, { text: null })
      windowManager.send(IPC_CHANNELS.AI_TOGGLE_HIDE)
    },
    onCopy: () => copyLatestAnswer(),
    onScroll: (direction) => windowManager.send(IPC_CHANNELS.HUD_NAV_MOVE, direction),
    onCycleTheme: () => windowManager.send(IPC_CHANNELS.HUD_CYCLE_THEME),
    onToggleLock: () => {
      windowManager.toggleLock()
      autofill.notifyStealthStateChanged()
    },
    onNudge: (dx, dy) => windowManager.nudge(dx, dy),
    onOpenDashboard: () => autofillWindow.toggle(),
    onToggleOverlay: () => {
      autofill.toggleOverlay()
    },
    onQuit: () => app.quit()
  }

  // Main Dashboard + Assignment Mode + Stealth Mode orchestration
  registerAutoFillIpcHandlers(autofill, assignmentOverlay)
  // Study reads what the app already saved (the courses Automate worked on, the to-do list) and
  // writes only its own local files; cheat sheets go beside the other files the app makes
  registerStudyIpcHandlers(
    new StudyService({
      baseDir: app.getPath('userData'),
      model: autofill.getCourseModel(),
      distiller: () => autofill.courseDistiller(),
      practiceWriter: () => autofill.practiceWriter(),
      practiceGrader: () => autofill.practiceGrader(),
      outside: new OutsideSourceService({ baseDir: app.getPath('userData') }),
      checklist: () => autofill.getState().mission?.items ?? [],
      now: devNow,
      sheetsDir: (course) => join(deliverablesRoot(), 'Study', safeSheetName(course))
    })
  )
  // Updates & help: the update check (only once a release address is set) and a problem report
  // the student reads, saves and sends themselves
  registerDiagnosticsIpcHandlers({
    crashLogDir: join(app.getPath('userData'), 'crash-logs'),
    logs: () => autofill.getState().logs,
    privateNames: () => privateNamesOf(autofill.getState())
  })
  autofill.init()
  devHarnessServer = startDevHarnessServer({
    autofill,
    autofillWindow,
    assignmentOverlay,
    hudWindow: windowManager,
    triggerStealthCapture: triggerScreenCapture
  })
  applyAppShortcuts(autofill.getKeybinds())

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
  if (!evalRun) {
    trayManager.init()
    autofillWindow.show()
    setTimeout(() => {
      try {
        pruneManagedStorage({ userDataDir: app.getPath('userData') })
        pruneCourseReads({ userDataDir: app.getPath('userData') })
      } catch {
        // Non-fatal storage hygiene pass
      }
    }, 15_000).unref()
  }

  const clampWindow = (): void => windowManager.clampToDisplays()
  screen.on('display-metrics-changed', clampWindow)
  screen.on('display-added', clampWindow)
  screen.on('display-removed', clampWindow)

  if (config.mode === 'local' && !autofill.getResolvedApiKeys().primary) {
    console.warn('[HUD] No API key configured yet. Add one in Settings → Advanced before capturing.')
  }
})

app.on('will-quit', () => {
  windowManager.stopDragging()
  clearCopyFeedbackTimer()
  abortActiveStream()
  mockBrowser.dispose()
  autofill.dispose()
  void shutdownTextRecognition()
  devHarnessServer?.close()
  trayManager?.dispose()
  unregisterGlobalShortcuts()
  crashGuard?.uninstall()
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

