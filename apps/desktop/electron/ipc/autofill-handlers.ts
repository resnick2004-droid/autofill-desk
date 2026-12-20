import { ipcMain, shell } from 'electron'
import {
  AUTOFILL_CHANNELS,
  AUTOFILL_OVERLAY_CHANNELS,
  type AutoFillOptionsPatch,
  type AutoFillPermissionKind,
  type CourseMapPatch,
  type CourseWorkLocation,
  type DiscoveredClassCandidate,
  type KeybindActionId,
  type PortalItemPatch,
  type PortalMissionPlan,
  type PortalPacingMode,
  type PortalSourceKind,
  type HumanizeWritingDraftInput,
  type RefineDeliverableInput,
  type RefineWritingDraftInput,
  type StealthBookmarkTheme,
  type WritingVoiceSampleInput,
  type WritingVoiceSettingsPatch
} from '@copilot/shared'
import { FREE_KEY_PAGE_URL } from '../services/autofill/key-check'
import { isMockSolverEnabled } from '../services/autofill/mock-solver'
import type { AutoFillController } from '../services/autofill/controller'
import type { AssignmentOverlayManager } from '../services/autofill/overlay-window'
import { createStudentPopupAnswerHandler } from './page-popup-ipc'
import { parseActionLogQuery } from '../services/autofill/action-log'
import { parseRunMissionRequest } from '../services/autofill/portal/mission/submit-approval'

export function registerAutoFillIpcHandlers(
  controller: AutoFillController,
  overlay: AssignmentOverlayManager
): void {
  ipcMain.handle(AUTOFILL_CHANNELS.GET_STATE, () => controller.getState())

  ipcMain.handle(AUTOFILL_CHANNELS.SAVE_API_KEY, (_event, apiKey: unknown) =>
    controller.saveApiKey(typeof apiKey === 'string' ? apiKey : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.CONNECT_AI_KEY, (_event, apiKey: unknown) =>
    controller.connectAiKey(typeof apiKey === 'string' ? apiKey : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.OPEN_FREE_KEY_PAGE, async () => {
    // The stand-in model runs (sim, tests) never open a real browser window
    if (!isMockSolverEnabled()) await shell.openExternal(FREE_KEY_PAGE_URL)
  })

  ipcMain.handle(AUTOFILL_CHANNELS.CLEAR_API_KEY, () => controller.saveApiKey(''))

  ipcMain.handle(AUTOFILL_CHANNELS.SAVE_BACKUP_API_KEY, (_event, apiKey: unknown) =>
    controller.saveBackupApiKey(typeof apiKey === 'string' ? apiKey : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.CLEAR_BACKUP_API_KEY, () => controller.saveBackupApiKey(''))

  ipcMain.handle(AUTOFILL_CHANNELS.ADD_BACKUP_API_KEY, (_event, apiKey: unknown) =>
    controller.addBackupApiKey(typeof apiKey === 'string' ? apiKey : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.REMOVE_BACKUP_API_KEY, (_event, index: unknown) =>
    controller.removeBackupApiKey(typeof index === 'number' ? index : -1)
  )

  ipcMain.handle(AUTOFILL_CHANNELS.SAVE_PROFILE, (_event, profile: unknown) =>
    controller.saveProfile(typeof profile === 'string' ? profile : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.SAVE_OPTIONS, (_event, patch: unknown) =>
    controller.saveOptions(patch && typeof patch === 'object' ? (patch as AutoFillOptionsPatch) : {})
  )

  ipcMain.handle(AUTOFILL_CHANNELS.SET_HOTKEY, (_event, accelerator: unknown) =>
    controller.setHotkey(typeof accelerator === 'string' ? accelerator : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.SET_KEYBIND, (_event, action: unknown, accelerator: unknown) =>
    controller.setKeybind(
      action as KeybindActionId,
      typeof accelerator === 'string' ? accelerator : ''
    )
  )

  ipcMain.handle(AUTOFILL_CHANNELS.RESET_KEYBINDS, () => controller.resetKeybinds())

  ipcMain.handle(AUTOFILL_CHANNELS.SET_HOTKEY_RECORDING, (_event, recording: unknown) => {
    controller.setHotkeyRecording(recording === true)
  })

  ipcMain.handle(AUTOFILL_CHANNELS.SET_LISTENING, (_event, listening: unknown) =>
    controller.setListening(listening === true)
  )

  ipcMain.handle(AUTOFILL_CHANNELS.CLEAR_LOG, () => {
    controller.clearLog()
  })

  ipcMain.handle(AUTOFILL_CHANNELS.CLEAR_HISTORY, () => {
    controller.clearHistory()
  })

  ipcMain.handle(AUTOFILL_CHANNELS.OPEN_PERMISSION_SETTINGS, async (_event, kind: unknown) => {
    if (kind === 'screen' || kind === 'accessibility') {
      await controller.openPermissionSettings(kind as AutoFillPermissionKind)
    }
  })

  ipcMain.handle(AUTOFILL_CHANNELS.FILL_PAGE, () => void controller.fillScreen())

  ipcMain.handle(AUTOFILL_CHANNELS.STOP_RUN, () => {
    controller.stopActiveRun()
  })

  ipcMain.handle(AUTOFILL_CHANNELS.TOGGLE_OVERLAY, () => controller.toggleOverlay())

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_SAVE_SAMPLE, (_event, input: unknown) =>
    controller.saveVoiceSample(
      input && typeof input === 'object'
        ? (input as WritingVoiceSampleInput)
        : { promptText: '', register: 'academic', response: '' }
    )
  )

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_IMPORT_DOCUMENT, (_event, register: unknown) =>
    controller.importVoiceDocument(
      typeof register === 'string' ? (register as WritingVoiceSampleInput['register']) : undefined
    )
  )

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_DELETE_SAMPLE, (_event, sampleId: unknown) =>
    controller.deleteVoiceSample(typeof sampleId === 'string' ? sampleId : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_UPDATE_SETTINGS, (_event, patch: unknown) =>
    controller.updateVoiceSettings(
      patch && typeof patch === 'object' ? (patch as WritingVoiceSettingsPatch) : {}
    )
  )

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_ANALYZE, () => controller.analyzeVoice())

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_TEST, (_event, prompt: unknown) =>
    controller.testVoice(typeof prompt === 'string' ? prompt : '')
  )

  ipcMain.handle(AUTOFILL_CHANNELS.VOICE_TEST_OUTCOME, (_event, outcome: unknown) => {
    if (outcome === 'accepted' || outcome === 'regenerated' || outcome === 'adjusted') {
      controller.recordVoiceTestOutcome(outcome)
    }
  })

  ipcMain.handle(AUTOFILL_CHANNELS.ENGAGEMENT_LOG_CLEAR, () => controller.clearEngagementLog())

  // Portal Autopilot — Mission Queue & Daily Briefing
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_SCAN, (_event, opts: unknown) =>
    controller.scanPortal(undefined, {
      deepCourses: Boolean((opts as { deepCourses?: boolean } | undefined)?.deepCourses)
    })
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_SCAN_MERGE, (_event, opts: unknown) =>
    controller.scanPortal(undefined, {
      merge: true,
      deepCourses: Boolean((opts as { deepCourses?: boolean } | undefined)?.deepCourses)
    })
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_SCAN_ALL_SOURCES, (_event, opts: unknown) =>
    controller.scanAllPortalSources({
      deepCourses: Boolean((opts as { deepCourses?: boolean } | undefined)?.deepCourses)
    })
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_ADD_SOURCE, (_event, input: unknown) =>
    controller.addPortalSource(
      input && typeof input === 'object'
        ? (input as { name?: string; url?: string; kind?: PortalSourceKind })
        : undefined
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_REMOVE_SOURCE, (_event, sourceId: unknown) =>
    controller.removePortalSource(typeof sourceId === 'string' ? sourceId : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_CLEAR_MEMORY, () => controller.clearCampusMemory())
  ipcMain.handle(AUTOFILL_CHANNELS.ACTION_LOG_LIST, (_event, query: unknown) => controller.getActionLog(parseActionLogQuery(query)))
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_DISCOVER_CLASSES, () => controller.discoverClasses())
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_MAP_CLASSES, (_event, candidates: unknown) =>
    controller.mapClasses(
      Array.isArray(candidates) ? (candidates as DiscoveredClassCandidate[]) : undefined
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_INSPECT_COURSE, (_event, input: unknown) =>
    controller.inspectCourse(
      input && typeof input === 'object'
        ? (input as { courseId?: string; name: string; courseUrl?: string })
        : { name: '' }
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_DAILY_SWEEP, () => controller.runDailySweep())
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_ADD_COURSE, (_event, input: unknown) =>
    controller.addCourseMapEntry(
      input && typeof input === 'object'
        ? (input as {
            name: string
            courseUrl?: string
            location?: CourseWorkLocation
            workUrl?: string
            workLabel?: string
            attachActiveTab?: boolean
          })
        : { name: '' }
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_UPDATE_COURSE, (_event, courseId: unknown, patch: unknown) =>
    controller.updateCourseMapEntry(
      typeof courseId === 'string' ? courseId : '',
      patch && typeof patch === 'object' ? (patch as CourseMapPatch) : {}
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_REMOVE_COURSE, (_event, courseId: unknown) =>
    controller.removeCourseMapEntry(typeof courseId === 'string' ? courseId : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_CLEAR_COURSE_MAP, () => controller.clearCourseMap())
  ipcMain.handle(AUTOFILL_CHANNELS.COURSE_CONTEXT_ATTACH_FILE, (_event, courseName: unknown) =>
    controller.attachCourseNotes(typeof courseName === 'string' ? courseName : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.COURSE_CONTEXT_CLEAR, (_event, courseName: unknown) =>
    controller.clearCourseNotes(typeof courseName === 'string' ? courseName : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_RUN_MISSION, (_event, opts: unknown) => {
    // The student's confirm travels with the request; the controller runs any task on a submit mode
    // that this does not name as Review First (portal/mission/submit-approval.ts)
    void controller.runMission(parseRunMissionRequest(opts))
  })
  ipcMain.handle(
    AUTOFILL_CHANNELS.PORTAL_UPDATE_ITEM,
    (_event, itemId: unknown, patch: unknown) =>
      controller.updateMissionItem(
        typeof itemId === 'string' ? itemId : '',
        patch && typeof patch === 'object' ? (patch as PortalItemPatch) : {}
      )
  )
  ipcMain.handle(
    AUTOFILL_CHANNELS.PORTAL_BULK_UPDATE_ITEMS,
    (_event, itemIds: unknown, patch: unknown) =>
      controller.bulkUpdateMissionItems(
        Array.isArray(itemIds) ? itemIds.filter((id): id is string => typeof id === 'string') : [],
        patch && typeof patch === 'object' ? (patch as PortalItemPatch) : {}
      )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_REMOVE_ITEMS, (_event, itemIds: unknown) =>
    controller.removeMissionItems(
      Array.isArray(itemIds) ? itemIds.filter((id): id is string => typeof id === 'string') : []
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_SET_PACING, (_event, pacing: unknown) =>
    controller.setMissionPacing(pacing as PortalPacingMode)
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_PAUSE_RESUME, () => controller.togglePauseMission())
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_SKIP_CURRENT, () => controller.skipCurrentMissionItem())
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_CLEAR_MISSION, () => controller.clearMission())
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_EXPORT_ICS, (_event, itemId: unknown) =>
    controller.exportCalendarInvite(typeof itemId === 'string' ? itemId : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_OPEN_URL, (_event, url: unknown) => {
    if (typeof url === 'string') controller.openPortalUrl(url)
  })
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_OPEN_LOCAL_PATH, (_event, filePath: unknown) => {
    if (typeof filePath === 'string' && filePath.trim()) {
      controller.openLocalPath(filePath.trim())
    }
  })
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_REFINE_DELIVERABLE, (_event, input: unknown) =>
    controller.refineDeliverable(
      input && typeof input === 'object'
        ? (input as RefineDeliverableInput)
        : ({
            folderPath: '',
            course: '',
            assignmentTitle: '',
            refinementPrompt: ''
          } as RefineDeliverableInput)
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_UNDO_REFINE_DELIVERABLE, (_event, folderPath: unknown) =>
    controller.undoRefineDeliverable(typeof folderPath === 'string' ? folderPath : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_REFINE_WRITING_DRAFT, (_event, input: unknown) =>
    controller.refineWritingDraft(
      input && typeof input === 'object'
        ? (input as RefineWritingDraftInput)
        : ({ itemId: '', refinementPrompt: '' } as RefineWritingDraftInput)
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_HUMANIZE_WRITING_DRAFT, (_event, input: unknown) =>
    controller.humanizeWritingDraft(
      input && typeof input === 'object'
        ? (input as HumanizeWritingDraftInput)
        : ({ itemId: '' } as HumanizeWritingDraftInput)
    )
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_UNDO_WRITING_DRAFT, (_event, itemId: unknown) =>
    controller.undoRefineWritingDraft(typeof itemId === 'string' ? itemId : '')
  )
  ipcMain.handle(AUTOFILL_CHANNELS.PORTAL_RESTORE_MISSION, (_event, mission: unknown) =>
    controller.restoreMission(mission as PortalMissionPlan)
  )
  // AutoFill Desk's own browser: the student signs in to their school (or school email) by hand, in its window
  ipcMain.handle(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN, (_event, url?: unknown) =>
    controller.openSchoolSignIn(typeof url === 'string' && url.trim() ? url.trim() : undefined)
  )
  ipcMain.handle(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN_CHECK, async () => {
    await controller.checkSchoolSignIn()
    return controller.getSchoolSignIn()
  })
  ipcMain.handle(AUTOFILL_CHANNELS.STEALTH_SET_THEME, (_event, theme: unknown) =>
    controller.setStealthTheme(theme as StealthBookmarkTheme)
  )
  ipcMain.handle(AUTOFILL_CHANNELS.STEALTH_TOGGLE_LOCK, () => controller.toggleStealthLock())
  ipcMain.handle(AUTOFILL_CHANNELS.STEALTH_LOAD_SCRIPT, (_event, input: unknown) =>
    controller.loadTeleprompterScript(
      input && typeof input === 'object'
        ? (input as { title: string; filePath?: string; text?: string })
        : { title: '' }
    )
  )

  // Floating Assignment Mode status pill controls
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.GET_STATE, () => overlay.getState())
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.START, () => void controller.fillScreen())
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.SCAN_PORTAL, () => {
    const state = controller.getState()
    const hasMapped = state.courseMap.some((c) => c.enabled)
    if (hasMapped) {
      void controller.runDailySweep()
    } else if (state.portalHomeUrl) {
      void controller.discoverClasses()
    } else {
      void controller.scanPortal()
    }
  })
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.STOP, () => controller.stopActiveRun())
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.OPEN_DASHBOARD, () => controller.openSettings())
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.OPEN_LOCAL_PATH, (_event, filePath: unknown) => {
    if (typeof filePath === 'string' && filePath.trim()) {
      controller.openLocalPath(filePath.trim())
    }
  })
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.DISMISS, () => overlay.dismiss())
  ipcMain.handle(AUTOFILL_OVERLAY_CHANNELS.SIGN_IN, () => {
    controller.openSchoolSignIn()
  })
  // A page's pop-up shown on the status bar: the student's click on OK/Cancel is the ONLY answer.
  // This handler holds the one function that passes it to the page (claimed once, here).
  ipcMain.handle(
    AUTOFILL_OVERLAY_CHANNELS.ANSWER_PAGE_POPUP,
    createStudentPopupAnswerHandler({
      isStatusBar: (sender) => {
        const own = overlay.getWebContents()
        return Boolean(own) && sender === own
      }
    })
  )
}
