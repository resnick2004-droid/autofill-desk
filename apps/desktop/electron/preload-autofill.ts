import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
// Import only from the standalone autofill module so this preload bundles into one file
import {
  AUTOFILL_CHANNELS,
  type AutoFillBridgeApi,
  type AutoFillLogEntry,
  type AutoFillPermissions,
  type AutoFillProgressPayload,
  type AutoFillRunRecord,
  type AutoFillStatusPayload,
  type PortalMissionPlan,
  type SchoolSignInPayload
} from '@copilot/shared/autofill'
import { STUDY_CHANNELS, type StudyBridgeApi } from '@copilot/shared/study'
import { DIAGNOSTICS_CHANNELS, type DiagnosticsBridgeApi } from '@copilot/shared/diagnostics'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const autofillApi: AutoFillBridgeApi = {
  platform: process.platform,
  getState: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.GET_STATE),
  saveApiKey: (apiKey) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SAVE_API_KEY, apiKey),
  connectAiKey: (apiKey) => ipcRenderer.invoke(AUTOFILL_CHANNELS.CONNECT_AI_KEY, apiKey),
  openFreeKeyPage: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.OPEN_FREE_KEY_PAGE),
  clearApiKey: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.CLEAR_API_KEY),
  saveBackupApiKey: (apiKey) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SAVE_BACKUP_API_KEY, apiKey),
  clearBackupApiKey: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.CLEAR_BACKUP_API_KEY),
  addBackupApiKey: (apiKey) => ipcRenderer.invoke(AUTOFILL_CHANNELS.ADD_BACKUP_API_KEY, apiKey),
  removeBackupApiKey: (index) => ipcRenderer.invoke(AUTOFILL_CHANNELS.REMOVE_BACKUP_API_KEY, index),
  saveProfile: (profile) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SAVE_PROFILE, profile),
  saveOptions: (patch) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SAVE_OPTIONS, patch),
  setHotkey: (accelerator) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SET_HOTKEY, accelerator),
  setKeybind: (action, accelerator) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.SET_KEYBIND, action, accelerator),
  resetKeybinds: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.RESET_KEYBINDS),
  setHotkeyRecording: (recording) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.SET_HOTKEY_RECORDING, recording),
  setListening: (listening) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SET_LISTENING, listening),
  clearLog: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.CLEAR_LOG),
  clearHistory: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.CLEAR_HISTORY),
  openPermissionSettings: (kind) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.OPEN_PERMISSION_SETTINGS, kind),
  fillPage: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.FILL_PAGE),
  stopRun: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.STOP_RUN),
  toggleOverlay: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.TOGGLE_OVERLAY),
  saveVoiceSample: (input) => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_SAVE_SAMPLE, input),
  importVoiceDocument: (register) => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_IMPORT_DOCUMENT, register),
  deleteVoiceSample: (sampleId) => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_DELETE_SAMPLE, sampleId),
  updateVoiceSettings: (patch) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_UPDATE_SETTINGS, patch),
  analyzeVoice: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_ANALYZE),
  testVoice: (prompt) => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_TEST, prompt),
  recordVoiceTestOutcome: (outcome) => ipcRenderer.invoke(AUTOFILL_CHANNELS.VOICE_TEST_OUTCOME, outcome),
  clearEngagementLog: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.ENGAGEMENT_LOG_CLEAR),
  scanPortal: (opts) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_SCAN, opts),
  scanAndMergePortal: (opts) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_SCAN_MERGE, opts),
  scanAllPortalSources: (opts) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_SCAN_ALL_SOURCES, opts),
  addPortalSource: (input) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_ADD_SOURCE, input),
  removePortalSource: (sourceId) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_REMOVE_SOURCE, sourceId),
  clearCampusMemory: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_CLEAR_MEMORY),
  getActionLog: (query) => ipcRenderer.invoke(AUTOFILL_CHANNELS.ACTION_LOG_LIST, query),
  discoverClasses: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_DISCOVER_CLASSES),
  mapClasses: (selectedCandidates) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_MAP_CLASSES, selectedCandidates),
  inspectCourse: (input) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_INSPECT_COURSE, input),
  runDailySweep: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_DAILY_SWEEP),
  addCourseMapEntry: (input) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_ADD_COURSE, input),
  updateCourseMapEntry: (courseId, patch) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_UPDATE_COURSE, courseId, patch),
  removeCourseMapEntry: (courseId) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_REMOVE_COURSE, courseId),
  clearCourseMap: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_CLEAR_COURSE_MAP),
  attachCourseNotes: (courseName) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.COURSE_CONTEXT_ATTACH_FILE, courseName),
  clearCourseNotes: (courseName) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.COURSE_CONTEXT_CLEAR, courseName),
  runMission: (opts) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_RUN_MISSION, opts),
  updateMissionItem: (itemId, patch) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_UPDATE_ITEM, itemId, patch),
  bulkUpdateMissionItems: (itemIds, patch) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_BULK_UPDATE_ITEMS, itemIds, patch),
  removeMissionItems: (itemIds) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_REMOVE_ITEMS, itemIds),
  setMissionPacing: (pacing) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_SET_PACING, pacing),
  togglePauseMission: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_PAUSE_RESUME),
  skipCurrentMissionItem: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_SKIP_CURRENT),
  clearMission: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_CLEAR_MISSION),
  exportCalendarInvite: (itemId) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_EXPORT_ICS, itemId),
  openPortalUrl: (url) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_OPEN_URL, url),
  openLocalPath: (filePath) => ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_OPEN_LOCAL_PATH, filePath),
  refineDeliverable: (input) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_REFINE_DELIVERABLE, input),
  undoRefineDeliverable: (folderPath) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_UNDO_REFINE_DELIVERABLE, folderPath),
  refineWritingDraft: (input) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_REFINE_WRITING_DRAFT, input),
  humanizeWritingDraft: (input) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_HUMANIZE_WRITING_DRAFT, input),
  undoRefineWritingDraft: (itemId) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_UNDO_WRITING_DRAFT, itemId),
  restoreMission: (mission) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.PORTAL_RESTORE_MISSION, mission),
  setStealthTheme: (theme) => ipcRenderer.invoke(AUTOFILL_CHANNELS.STEALTH_SET_THEME, theme),
  toggleStealthLock: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.STEALTH_TOGGLE_LOCK),
  loadTeleprompterScript: (input) =>
    ipcRenderer.invoke(AUTOFILL_CHANNELS.STEALTH_LOAD_SCRIPT, input),
  signInToSchool: (url?: string) => ipcRenderer.invoke(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN, url),
  checkSchoolSignIn: () => ipcRenderer.invoke(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN_CHECK),
  onSchoolSignIn: (callback) =>
    subscribe<SchoolSignInPayload>(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN_STATE, callback),
  onStatus: (callback) => subscribe<AutoFillStatusPayload>(AUTOFILL_CHANNELS.STATUS, callback),
  onProgress: (callback) =>
    subscribe<AutoFillProgressPayload>(AUTOFILL_CHANNELS.PROGRESS, callback),
  onLog: (callback) => subscribe<AutoFillLogEntry>(AUTOFILL_CHANNELS.LOG, callback),
  onHistory: (callback) => subscribe<AutoFillRunRecord[]>(AUTOFILL_CHANNELS.HISTORY, callback),
  onPermissions: (callback) =>
    subscribe<AutoFillPermissions | null>(AUTOFILL_CHANNELS.PERMISSIONS, callback),
  onMission: (callback) => subscribe<PortalMissionPlan | null>(AUTOFILL_CHANNELS.PORTAL_MISSION, callback)
}

/** The Study tab's side of the bridge (electron/ipc/study-handlers.ts). */
const studyApi: StudyBridgeApi = {
  overview: () => ipcRenderer.invoke(STUDY_CHANNELS.OVERVIEW),
  addExam: (input) => ipcRenderer.invoke(STUDY_CHANNELS.ADD_EXAM, input),
  dismissExam: (examId) => ipcRenderer.invoke(STUDY_CHANNELS.DISMISS_EXAM, examId),
  setDailyMinutes: (minutes) => ipcRenderer.invoke(STUDY_CHANNELS.SET_DAILY_MINUTES, minutes),
  markBlock: (examId, blockId, done) => ipcRenderer.invoke(STUDY_CHANNELS.MARK_BLOCK, examId, blockId, done),
  course: (course) => ipcRenderer.invoke(STUDY_CHANNELS.COURSE, course),
  session: (input) => ipcRenderer.invoke(STUDY_CHANNELS.SESSION, input),
  answer: (input) => ipcRenderer.invoke(STUDY_CHANNELS.ANSWER, input),
  adapt: (input) => ipcRenderer.invoke(STUDY_CHANNELS.ADAPT, input),
  guide: (input) => ipcRenderer.invoke(STUDY_CHANNELS.GUIDE, input),
  exportSheet: (input) => ipcRenderer.invoke(STUDY_CHANNELS.EXPORT_SHEET, input),
  saveNote: (input) => ipcRenderer.invoke(STUDY_CHANNELS.SAVE_NOTE, input),
  deleteNote: (input) => ipcRenderer.invoke(STUDY_CHANNELS.DELETE_NOTE, input),
  star: (input) => ipcRenderer.invoke(STUDY_CHANNELS.STAR, input),
  practice: (input) => ipcRenderer.invoke(STUDY_CHANNELS.PRACTICE, input),
  practiceQuiz: (input) => ipcRenderer.invoke(STUDY_CHANNELS.PRACTICE_QUIZ, input),
  practiceAnswer: (input) => ipcRenderer.invoke(STUDY_CHANNELS.PRACTICE_ANSWER, input),
  coursePage: (course) => ipcRenderer.invoke(STUDY_CHANNELS.COURSE_PAGE, course)
}

contextBridge.exposeInMainWorld('autofillApi', autofillApi)
contextBridge.exposeInMainWorld('studyApi', studyApi)

/** Settings → Updates & help (electron/ipc/diagnostics-handlers.ts). */
const diagnosticsApi: DiagnosticsBridgeApi = {
  version: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.VERSION),
  checkForUpdate: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.CHECK_FOR_UPDATE),
  lastUpdateCheck: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.LAST_UPDATE_CHECK),
  openUpdate: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.OPEN_UPDATE),
  buildProblemReport: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.BUILD_PROBLEM_REPORT),
  saveProblemReport: () => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.SAVE_PROBLEM_REPORT)
}
contextBridge.exposeInMainWorld('diagnosticsApi', diagnosticsApi)
