/**
 * AutoFill Desk IPC contract.
 *
 * Kept in its own module (no runtime imports from ./ipc) so the AutoFill preload
 * bundles into a single self-contained file, as sandboxed preloads require.
 */

export const AUTOFILL_CHANNELS = {
  GET_STATE: 'autofill:get-state',
  SAVE_API_KEY: 'autofill:save-api-key',
  CONNECT_AI_KEY: 'autofill:connect-ai-key',
  OPEN_FREE_KEY_PAGE: 'autofill:open-free-key-page',
  CLEAR_API_KEY: 'autofill:clear-api-key',
  SAVE_BACKUP_API_KEY: 'autofill:save-backup-api-key',
  CLEAR_BACKUP_API_KEY: 'autofill:clear-backup-api-key',
  ADD_BACKUP_API_KEY: 'autofill:add-backup-api-key',
  REMOVE_BACKUP_API_KEY: 'autofill:remove-backup-api-key',
  SAVE_PROFILE: 'autofill:save-profile',
  SAVE_OPTIONS: 'autofill:save-options',
  SET_HOTKEY: 'autofill:set-hotkey',
  SET_KEYBIND: 'autofill:set-keybind',
  RESET_KEYBINDS: 'autofill:reset-keybinds',
  SET_HOTKEY_RECORDING: 'autofill:set-hotkey-recording',
  SET_LISTENING: 'autofill:set-listening',
  CLEAR_LOG: 'autofill:clear-log',
  CLEAR_HISTORY: 'autofill:clear-history',
  OPEN_PERMISSION_SETTINGS: 'autofill:open-permission-settings',
  FILL_PAGE: 'autofill:fill-page',
  STOP_RUN: 'autofill:stop-run',
  TOGGLE_OVERLAY: 'autofill:toggle-overlay',
  VOICE_SAVE_SAMPLE: 'autofill:voice-save-sample',
  VOICE_IMPORT_DOCUMENT: 'autofill:voice-import-document',
  VOICE_DELETE_SAMPLE: 'autofill:voice-delete-sample',
  VOICE_UPDATE_SETTINGS: 'autofill:voice-update-settings',
  VOICE_ANALYZE: 'autofill:voice-analyze',
  VOICE_TEST: 'autofill:voice-test',
  VOICE_TEST_OUTCOME: 'autofill:voice-test-outcome',
  ENGAGEMENT_LOG_CLEAR: 'autofill:engagement-log-clear',
  PORTAL_SCAN: 'autofill:portal-scan',
  PORTAL_SCAN_MERGE: 'autofill:portal-scan-merge',
  PORTAL_SCAN_ALL_SOURCES: 'autofill:portal-scan-all-sources',
  PORTAL_ADD_SOURCE: 'autofill:portal-add-source',
  PORTAL_REMOVE_SOURCE: 'autofill:portal-remove-source',
  PORTAL_CLEAR_MEMORY: 'autofill:portal-clear-memory',
  ACTION_LOG_LIST: 'autofill:action-log-list',
  PORTAL_DISCOVER_CLASSES: 'autofill:portal-discover-classes',
  PORTAL_MAP_CLASSES: 'autofill:portal-map-classes',
  PORTAL_INSPECT_COURSE: 'autofill:portal-inspect-course',
  PORTAL_DAILY_SWEEP: 'autofill:portal-daily-sweep',
  PORTAL_ADD_COURSE: 'autofill:portal-add-course',
  PORTAL_UPDATE_COURSE: 'autofill:portal-update-course',
  PORTAL_REMOVE_COURSE: 'autofill:portal-remove-course',
  PORTAL_CLEAR_COURSE_MAP: 'autofill:portal-clear-course-map',
  COURSE_CONTEXT_ATTACH_FILE: 'autofill:course-context-attach-file',
  COURSE_CONTEXT_CLEAR: 'autofill:course-context-clear',
  PORTAL_RUN_MISSION: 'autofill:portal-run-mission',
  PORTAL_UPDATE_ITEM: 'autofill:portal-update-item',
  PORTAL_BULK_UPDATE_ITEMS: 'autofill:portal-bulk-update-items',
  PORTAL_REMOVE_ITEMS: 'autofill:portal-remove-items',
  PORTAL_SET_PACING: 'autofill:portal-set-pacing',
  PORTAL_PAUSE_RESUME: 'autofill:portal-pause-resume',
  PORTAL_SKIP_CURRENT: 'autofill:portal-skip-current',
  PORTAL_CLEAR_MISSION: 'autofill:portal-clear-mission',
  PORTAL_EXPORT_ICS: 'autofill:portal-export-ics',
  PORTAL_OPEN_URL: 'autofill:portal-open-url',
  PORTAL_OPEN_LOCAL_PATH: 'autofill:portal-open-local-path',
  PORTAL_REFINE_DELIVERABLE: 'autofill:portal-refine-deliverable',
  PORTAL_UNDO_REFINE_DELIVERABLE: 'autofill:portal-undo-refine-deliverable',
  PORTAL_REFINE_WRITING_DRAFT: 'autofill:portal-refine-writing-draft',
  /** Optional one-click pass that rewrites a drafted answer to sound more natural (shares the writing-draft undo) */
  PORTAL_HUMANIZE_WRITING_DRAFT: 'autofill:portal-humanize-writing-draft',
  PORTAL_UNDO_WRITING_DRAFT: 'autofill:portal-undo-writing-draft',
  PORTAL_RESTORE_MISSION: 'autofill:portal-restore-mission',
  /** Opens AutoFill Desk's own browser window at the school portal for the student to sign in by hand */
  SCHOOL_SIGN_IN: 'autofill:school-sign-in',
  /** Checks again whether the student is signed in to their school in AutoFill Desk's browser */
  SCHOOL_SIGN_IN_CHECK: 'autofill:school-sign-in-check',
  /** Pushed: the school sign-in state changed (SchoolSignInPayload) */
  SCHOOL_SIGN_IN_STATE: 'autofill:school-sign-in-state',
  STEALTH_SET_THEME: 'autofill:stealth-set-theme',
  STEALTH_TOGGLE_LOCK: 'autofill:stealth-toggle-lock',
  STEALTH_LOAD_SCRIPT: 'autofill:stealth-load-script',
  PORTAL_MISSION: 'autofill:portal-mission',
  PROGRESS: 'autofill:progress',
  STATUS: 'autofill:status',
  LOG: 'autofill:log',
  HISTORY: 'autofill:history',
  PERMISSIONS: 'autofill:permissions'
} as const

export const AUTOFILL_OVERLAY_CHANNELS = {
  GET_STATE: 'af-overlay:get-state',
  START: 'af-overlay:start',
  SCAN_PORTAL: 'af-overlay:scan-portal',
  STOP: 'af-overlay:stop',
  OPEN_DASHBOARD: 'af-overlay:open-dashboard',
  OPEN_LOCAL_PATH: 'af-overlay:open-local-path',
  DISMISS: 'af-overlay:dismiss',
  /** The student clicked "Sign in" on the status bar */
  SIGN_IN: 'af-overlay:sign-in',
  /** The student clicked a button of a page's pop-up shown on the status bar (their answer, passed to the page) */
  ANSWER_PAGE_POPUP: 'af-overlay:answer-page-popup',
  STATE: 'af-overlay:state'
} as const

export const AUTOFILL_DEFAULT_HOTKEY = 'CommandOrControl+Shift+A'
export const AUTOFILL_DEFAULT_MODEL = 'gemini-3.5-flash-lite'
export const AUTOFILL_DEFAULT_ANSWER_STYLE = 'concise' as const
export const AUTOFILL_SETTINGS_SHORTCUT = 'CommandOrControl+Shift+,'
export const AUTOFILL_DEFAULT_STEALTH_LABEL = 'ESPN - Live Scores'

export type KeybindActionId =
  | 'fillPage'
  | 'openDashboard'
  | 'toggleOverlay'
  | 'stealthCapture'
  | 'stealthToggleDecoy'
  | 'stealthCopy'
  | 'stealthCycleTheme'
  | 'stealthToggleLock'
  | 'quitApp'

export type KeybindMap = Record<KeybindActionId, string>

export const DEFAULT_KEYBINDS: KeybindMap = {
  fillPage: 'CommandOrControl+Shift+A',
  openDashboard: 'CommandOrControl+Shift+,',
  toggleOverlay: 'CommandOrControl+Shift+O',
  stealthCapture: 'CommandOrControl+Shift+Space',
  stealthToggleDecoy: 'CommandOrControl+Shift+X',
  stealthCopy: 'CommandOrControl+Shift+C',
  stealthCycleTheme: 'CommandOrControl+Shift+D',
  stealthToggleLock: 'CommandOrControl+Shift+M',
  quitApp: 'CommandOrControl+Shift+Q'
}

export type AppOperatingMode = 'assignment' | 'stealth' | 'both'
/**
 * Which browser the app drives when no particular tab is named: the student's own browser through
 * AppleScript (default), or the app's own browser windows on a persistent session (roadmap A4).
 */
export type BrowserTransport = 'student-browser' | 'app-browser'
/**
 * Whether the student is signed in to their school in AutoFill Desk's own browser: no portal address
 * yet, signed out (the portal sends them to a sign-in page), or signed in. Decided from what the
 * portal's home page does when opened, never from a site's own markup.
 */
export type SchoolSignInState = 'not-set-up' | 'signed-out' | 'signed-in'

export interface SchoolSignInPayload {
  state: SchoolSignInState
  /** A check is running now */
  checking: boolean
}

/**
 * A page's own pop-up (alert, confirm, prompt) in AutoFill Desk's browser, waiting for the student.
 * Shown on the status bar with the buttons that kind of pop-up has; only the student's click answers it.
 */
export interface PagePopupPrompt {
  /** Identifies this one pop-up (an answer to an older one is ignored) */
  id: string
  kind: 'alert' | 'confirm' | 'prompt'
  /** The site of the page that is asking (host name only) */
  site: string
  /** The page's own message, plain text, clipped */
  message: string
  /** How many other pop-ups wait after this one */
  more: number
}

export type PagePopupChoice = 'ok' | 'cancel'
export type AutoFillAnswerStyle = 'concise' | 'match-page' | 'detailed'
export type AutoFillSpeed = 'smooth' | 'fast' | 'instant'
/** 'system' follows the computer; 'midnight' is kept for older settings files (Settings offers Light · Dark · System). */
export type AutoFillTheme = 'light' | 'dark' | 'system' | 'midnight'
export type StealthBookmarkTheme = 'chrome-black' | 'chrome-warm' | 'chrome-light' | 'transparent'
export type AutoFillAccent = 'blue' | 'emerald' | 'violet' | 'rose' | 'amber'
export type AutoFillOverlayPosition = 'bottom-center' | 'top-right' | 'off'
export type AutoFillStatus = 'idle' | 'listening' | 'capturing' | 'thinking' | 'typing' | 'scrolling' | 'error'
export type AutoFillLogLevel = 'info' | 'success' | 'warn' | 'error'
export type AutoFillApiKeySource = 'config' | 'env' | 'none'
export type AutoFillPermissionKind = 'screen' | 'accessibility'
export type WritingVoiceRegister = 'casual' | 'discussion' | 'academic' | 'analytical' | 'formal'
export type WritingVoiceStrength = 'off' | 'subtle' | 'match'

export interface WritingVoiceSample {
  id: string
  promptId?: string
  promptText: string
  register: WritingVoiceRegister
  response: string
  wordCount: number
  updatedAt: number
  /** 'portal' = learned (read-only) from the student's own past posts; absent/'manual' = Voice tab */
  source?: 'manual' | 'portal'
  /** portal samples: the course the post was written in */
  course?: string
  /** portal samples: date shown next to the post, as written on the page */
  postedAt?: string
  /** portal samples: a reply to a classmate rather than an initial post */
  isReply?: boolean
}

export type WritingVoiceLearnStatus = 'learned' | 'none-found' | 'no-identity' | 'no-discussions' | 'failed'

/** Per course: when the app last looked for the student's past posts and what it found */
export interface WritingVoiceLearnedCourse {
  course: string
  count: number
  checkedAt: number
  status: WritingVoiceLearnStatus
}

/** Zero-setup voice: samples learned from the student's own past posts on the portal */
export interface WritingVoiceLearning {
  enabled: boolean
  samples: WritingVoiceSample[]
  courses: WritingVoiceLearnedCourse[]
}

export interface WritingVoiceMetrics {
  sampleCount: number
  totalWords: number
  avgSentenceLength: number
  sentenceLengthVariance: number
  contractionRate: number
  avgWordLength: number
  usesSemicolons: boolean
  usesEmDashes: boolean
  exclamationRate: number
  readingTone: string
  commonStarters: string[]
}

export interface WritingStyleVector {
  avgSentenceWords: number
  contractionRate: number
  /** 0 (casual) to 1 (formal analytical). */
  formalityScore: number
  prefersPlainProse: boolean
}

export interface WritingStylePreferences {
  length: 'shorter' | 'standard' | 'detailed'
  tone: 'casual' | 'balanced' | 'formal'
  plainProse: boolean
}

export type RefineCritiqueTag =
  | 'too-long'
  | 'too-formal'
  | 'needs-course-material'
  | 'missed-requirement'
  | 'fix-formatting'
  | 'add-detail'

export interface WritingVoiceLearnedBias {
  taskType: string
  tag: RefineCritiqueTag
  count: number
  appliedLabel: string
  updatedAt: number
}

export interface WritingVoiceProfile {
  strength: WritingVoiceStrength
  samples: WritingVoiceSample[]
  metrics: WritingVoiceMetrics
  styleVector?: WritingStyleVector
  preferences?: WritingStylePreferences
  learnedBiases?: WritingVoiceLearnedBias[]
  aiSummary: string
  avoidWords: string[]
  customNotes: string
  analyzedAt: number | null
  /** Stable per-install seed so zero-sample users still get one consistent, independent baseline voice. */
  baselineSeed?: string
  /** Learned from the student's past posts (kept apart from the Voice-tab samples above) */
  learning?: WritingVoiceLearning
}

export interface WritingVoiceSampleInput {
  id?: string
  promptId?: string
  promptText: string
  register: WritingVoiceRegister
  response: string
}

export interface WritingVoiceSettingsPatch {
  strength?: WritingVoiceStrength
  aiSummary?: string
  avoidWords?: string[]
  customNotes?: string
  /** Learn the voice from the student's own past posts on the portal (default on) */
  learnFromPortal?: boolean
  preferences?: Partial<WritingStylePreferences>
  resetLearnedBiases?: boolean
}

export interface WritingVoiceTestResult {
  ok: boolean
  answer?: string
  detectedRegister?: WritingVoiceRegister
  usedSampleIds?: string[]
  usedSampleLabels?: string[]
  error?: string
}

export type PortalItemImportance = 'critical' | 'high' | 'standard' | 'fyi'
export type PortalItemBucket = 'task' | 'upcoming' | 'action_needed' | 'note'
/**
 * How far the app goes on a task (AGENTS.md principle 7): `prepare-only` works the answers out and
 * saves them to a file without touching the page; `fill-and-review` fills and leaves submitting to
 * the student; `submit-steps` also checks each question; `fill-and-submit` fills and submits.
 * What each mode may do is decided in one place (electron/services/autofill/policy/execution-policy.ts).
 */
export type PortalCompletionMode = 'prepare-only' | 'fill-and-review' | 'submit-steps' | 'fill-and-submit'

/** The modes as the student sees them, in menu order: label and one line on what each does for them. */
export const PORTAL_COMPLETION_MODES: ReadonlyArray<{ value: PortalCompletionMode; label: string; description: string }> = [
  { value: 'fill-and-review', label: 'Review first', description: 'Fills in your answers on the page and leaves submitting to you' },
  { value: 'prepare-only', label: 'Prepare only', description: 'Works out your answers and saves them in a file — nothing on the page is touched' },
  { value: 'submit-steps', label: 'Step by step', description: 'Fills and checks each question as it goes, then stops before the final submit' },
  { value: 'fill-and-submit', label: 'Submit for me', description: 'Fills in your answers and submits the assignment for you' }
]

/**
 * The modes the student can set for new work (Settings → How far the app goes). Step by step is a
 * per-task choice only, so it is never a default.
 */
export type DefaultCompletionMode = 'prepare-only' | 'fill-and-review' | 'fill-and-submit'
export const DEFAULT_COMPLETION_MODE_CHOICES: readonly DefaultCompletionMode[] = ['fill-and-review', 'fill-and-submit', 'prepare-only']

/**
 * What a finished task did, recorded by the run where it already knows each fact (controller
 * `runMission`), for the task's result block on Today. Never parsed back out of the note text.
 */
export interface PortalTaskResult {
  /** The mode the task really ran in (a submit mode runs as Review first in a test build) */
  ranAs: PortalCompletionMode
  /** The test-build floor held the task below the student's choice (`completionMode`) */
  heldBack?: boolean
  /** With heldBack: the student had not confirmed the submit mode for this run (not the test-build floor) */
  notConfirmed?: boolean
  /** Answers typed into the page */
  filled: number
  /** Questions the page asked (0 when the task had no form) */
  total: number
  /** Answers worked out into a file instead of typed (Prepare only, a page that saves as you type) */
  prepared: number
  /** The run sent something on the page (a final submit, or questions checked one by one) */
  submitted: boolean
  /** Course material the writing was given, in the order it was given */
  sources: Array<{ title: string; sourceKind: string }>
  /** The first lines of the text the app wrote (a post, a reply), when it wrote prose */
  draftStart?: string
  /**
   * Each answer the run worked out for a question of the page, for the Check page: what was typed
   * (or only prepared), and whether the page took it. Bounded; a value is cut short. A record of
   * what happened: nothing reads it to decide what the app may do.
   */
  answers?: PortalTaskAnswer[]
  /**
   * The files this run made (a deck, a paper, a script, a post or answers saved to a file), with the
   * folder and the deliverable's kind. Absent when the run made no file.
   */
  files?: PortalDeliverableSummary['files']
  folderPath?: string
  fileKind?: PortalDeliverableKind
  /**
   * A writing task (discussion post, open-ended answer): the whole text the app wrote into each
   * writing field of the page, so the student can copy it if the page's editor is closed or lost.
   * Bounded per task (`writtenCut` when the last text was cut). Never sent anywhere.
   */
  written?: PortalTaskWrittenText[]
  writtenCut?: boolean
  /**
   * The check of what was made against the instructions' requirement list: how many it covers and
   * the requirements it misses, as the list words them. Absent when the instructions had no list.
   */
  coverage?: PortalTaskCoverage
  /** Steps a stated format leaves to the student (`PortalDeliverableSummary.studentSteps`). */
  studentSteps?: DeliverableStudentStep[]
  /**
   * What the check of a written post found besides coverage, one sentence each (a post that names
   * no course source, a length off the asked one, steps the instructions leave to the student).
   */
  checkNotes?: string[]
  finishedAt: number
}

/** One question's answer as the run left it (`PortalTaskResult.answers`). */
export interface PortalTaskAnswer {
  /** The question's label on the page */
  label: string
  /** The answer as worked out, cut to 300 characters */
  value: string
  /** filled: typed and the page holds it · unsure: typed but the page did not confirm it · prepared: worked out, not typed */
  state: 'filled' | 'unsure' | 'prepared'
  /** Why it is unsure or was only prepared, in plain words */
  reason?: string
}

/** `PortalTaskResult.coverage`: covered of total requirements, and the missing ones (bounded). */
export interface PortalTaskCoverage {
  covered: number
  total: number
  missing: string[]
}

/** One writing field's text as the app wrote it into the page (`PortalTaskResult.written`). */
export interface PortalTaskWrittenText {
  /** The field's label on the page */
  label: string
  /** The text as it stands in the field: a rich-text box's text without the writer's markup marks */
  text: string
}
export type PortalPacingMode = 'human' | 'balanced' | 'express'

/**
 * The `itemType` of a checklist alert for a class or outside tool whose page failed to load twice
 * during a check (portal/mission/course-due.ts `uncheckedClassAlert`): its work is missing from the
 * list. The interface says which class and offers to check again (problem states, plan C9).
 */
export const PORTAL_UNCHECKED_ITEM_TYPE = 'Could not be checked'
export type PortalItemStatus =
  | 'pending'
  | 'running'
  | 'ready-review'
  | 'completed'
  | 'skipped'
  | 'flagged'
  | 'error'

export interface PortalSuggestedAction {
  kind: 'email' | 'calendar' | 'manual'
  label: string
  recipient?: string
  subject?: string
  body?: string
  eventTitle?: string
  eventDate?: string
  eventTime?: string
  eventLocation?: string
  eventNotes?: string
}

export type PortalSourceKind = 'portal' | 'email' | 'homework' | 'other'

export interface PortalSource {
  id: string
  name: string
  url: string
  kind: PortalSourceKind
}

export interface CampusMemorySummary {
  domains: number
  routes: number
}

export type CourseWorkLocation =
  | 'dashboard'
  | 'course-page'
  | 'external'
  | 'email'
  | 'in-person'
  | 'unknown'

export interface CourseMapEntry {
  id: string
  name: string
  portalDomain: string
  courseUrl: string
  location: CourseWorkLocation
  workUrl: string
  workLabel: string
  enabled: boolean
  needsSignIn?: boolean
  notes?: string
  lastCheckedAt?: number
  lastFoundCount?: number
}

export interface CourseMapPatch {
  name?: string
  courseUrl?: string
  location?: CourseWorkLocation
  workUrl?: string
  workLabel?: string
  enabled?: boolean
  needsSignIn?: boolean
  notes?: string
  attachActiveTab?: boolean
}

export interface SilentCourseHint {
  name: string
  courseUrl: string
  portalDomain: string
}

export interface DiscoveredClassCandidate {
  name: string
  courseUrl: string
  elementId?: string
  termLabel?: string
  termStatus: 'active' | 'past' | 'future'
  selected: boolean
}

export type PortalDeliverableKind =
  | 'presentation'
  | 'paper'
  | 'video-script'
  | 'study-guide'
  | 'mixed'
  | 'project'

export type PortalWorkLane = 'fillable' | 'copilot-prep' | 'student-only'

/**
 * How a piece of work is handed in on the portal, as the course's own data states it (a connector
 * reads it; never guessed from words): `text` typed on the portal, `file` an uploaded file, `post` a
 * post on a discussion, `quiz` a quiz, `tool` an outside tool, `none` nothing handed in on the
 * portal (on paper, in person). A portal may allow several (typed text or a file).
 */
export type CourseHandIn = 'text' | 'file' | 'post' | 'quiz' | 'tool' | 'none'

export interface PortalDeliverableSummary {
  kind: PortalDeliverableKind
  folderPath: string
  files: Array<{ label: string; path: string; kind: 'pptx' | 'docx' | 'script' | 'pdf' | 'xlsx' }>
  humanSteps: string[]
  /**
   * Steps a stated format leaves to the student because the app cannot meet it in the file it
   * builds (portal/deliver/file-format-check.ts), as structure; the screens choose the words.
   * Absent when there is none.
   */
  studentSteps?: DeliverableStudentStep[]
  /** Course materials/rubrics reactively pulled and cited while generating this deliverable */
  groundedSources?: Array<{ title: string; sourceKind: string }>
  /**
   * The reference check's outcome for the References section (portal/deliver/deliverable-engine.ts
   * applyReferenceCheck): references that match a source sent to the writer, references whose
   * author matches a sent source but whose title does not, and references that match no sent
   * source. The last two are kept off the References and listed in the review steps.
   */
  references?: DeliverableReferenceCounts
}

/**
 * A step left to the student by a stated format. `convert-file`: the instructions ask for the work
 * in another file type than the one the app built ("submit as a PDF" and the app built a Word
 * file): save or export `filePath` as `to` before handing it in.
 */
export interface DeliverableStudentStep {
  kind: 'convert-file'
  /** The file the app built, as listed in `files`. */
  fileLabel: string
  filePath: string
  /** Its type. */
  from: 'docx' | 'pptx'
  /** The type the instructions ask for: 'pdf', 'doc', 'odt', 'rtf', 'txt', 'ppt', 'google-docs', 'google-slides'. */
  to: string
  /** The requirement line that asks for it, as the requirement list words it. */
  requirement?: string
}

/** How a file type is named to the student: what the instructions ask for, and the "save as" choice. */
const STEP_FILE_TYPE_WORDS: Record<string, { noun: string; saveAs: string }> = {
  pdf: { noun: 'a PDF', saveAs: 'PDF' },
  doc: { noun: 'an older Word file (.doc)', saveAs: 'Word 97–2004 (.doc)' },
  odt: { noun: 'an OpenDocument file (.odt)', saveAs: 'OpenDocument Text (.odt)' },
  rtf: { noun: 'a Rich Text file (.rtf)', saveAs: 'Rich Text (.rtf)' },
  txt: { noun: 'a plain text file (.txt)', saveAs: 'Plain Text (.txt)' },
  ppt: { noun: 'an older PowerPoint file (.ppt)', saveAs: 'PowerPoint 97–2004 (.ppt)' }
}
const STEP_FROM_WORDS: Record<DeliverableStudentStep['from'], string> = { docx: 'the Word file', pptx: 'the PowerPoint file' }

/**
 * A step left to the student, in one plain sentence built from its structure (never from the
 * requirement's own text): "The instructions ask for a PDF: save the Word file as PDF before you
 * upload it." Any from/to pair has words; an unknown type is named by its file ending.
 */
export function studentStepSentence(step: DeliverableStudentStep): string {
  const from = STEP_FROM_WORDS[step.from] ?? `the .${step.from} file`
  const to = String(step.to || '').toLowerCase()
  if (to === 'google-docs' || to === 'google-slides') {
    const app = to === 'google-docs' ? 'Google Docs' : 'Google Slides'
    return `The instructions ask for ${to === 'google-docs' ? 'a Google Doc' : 'Google Slides'}: upload ${from} to Google Drive and open it in ${app} before you share it.`
  }
  const words = STEP_FILE_TYPE_WORDS[to] ?? { noun: `a .${to} file`, saveAs: `.${to}` }
  return `The instructions ask for ${words.noun}: save ${from} as ${words.saveAs} before you upload it.`
}

/** Each step's sentence once (two files converted the same way say it once). */
export function studentStepSentences(steps: DeliverableStudentStep[] | undefined): string[] {
  const out: string[] = []
  for (const s of steps ?? []) {
    const line = studentStepSentence(s)
    if (!out.includes(line)) out.push(line)
  }
  return out
}

export interface DeliverableReferenceCounts {
  verified: number
  titleMismatch: number
  noSentSource: number
}

export interface RefineDeliverableInput {
  /** Absolute folder of an already-generated deliverable (holds its .blueprint.json + files) */
  folderPath: string
  course: string
  assignmentTitle: string
  /** 1-line natural-language tweak, e.g. "Use Kenya M-Pesa as the case study, add KPIs to slide 5" */
  refinementPrompt: string
  /** Grounded course sources already cited by the original deliverable, forwarded for continuity */
  groundedSources?: Array<{ title: string; sourceKind: string }>
  /** Structured one-click critique enums selected by the student (drives self-tuning carryover) */
  critiqueTags?: RefineCritiqueTag[]
  /** Optional task kind/lane for per-taskType repeat-fix carryover */
  taskType?: string
}

export interface RefineDeliverableResult {
  ok: boolean
  summary?: PortalDeliverableSummary
  /** Plain-English change receipt (e.g. "22% shorter (840 → 655 words) · 6 slides & 4 sources kept") */
  changeReceipt?: string
  /** True when a prior snapshot is available for 1-click Undo */
  canUndo?: boolean
  /** Optional warning when a safety guard intervened or a requested direction wasn't met */
  guardNote?: string
  error?: string
}

export interface UndoRefineDeliverableResult {
  ok: boolean
  summary?: PortalDeliverableSummary
  error?: string
}

export interface RefineWritingDraftInput {
  itemId: string
  refinementPrompt: string
  critiqueTags?: RefineCritiqueTag[]
}

export interface RefineWritingDraftResult {
  ok: boolean
  mission?: PortalMissionPlan | null
  changeReceipt?: string
  canUndo?: boolean
  guardNote?: string
  error?: string
}

/** How hard the optional Humanizer rewrites a drafted answer (UI shows plain labels for each). */
export type HumanizerStrength = 'light' | 'standard' | 'strong'

/**
 * Input for the optional one-click Humanizer. It only ever runs on the student's own click — it is
 * never applied automatically — and it rewrites the already-drafted text in place, preserving My Voice.
 */
export interface HumanizeWritingDraftInput {
  itemId: string
  strength?: HumanizerStrength
}

export interface PortalMissionItem {
  id: string
  title: string
  course: string
  sourceName?: string
  importance: PortalItemImportance
  importanceReason: string
  bucket: PortalItemBucket
  itemType: string
  /** Universal capability lane: fillable (user chooses Review first / Auto-Submit), copilot-prep (hybrid deliverables), or student-only */
  workLane?: PortalWorkLane
  /** 1-line summary of the slice AutoFill Desk completes (e.g., "Drafts .pptx slides + Teleprompter script") */
  appPartHint?: string
  /** 1-line summary of what remains student-mandated (e.g., "Record 4-min video & upload .mp4") */
  studentPartHint?: string
  /** Optional 1-line student topic/angle note for Co-Pilot Prep deliverables */
  topicHint?: string
  /**
   * The question this task answers, typed or pasted by the student after a run stopped to ask for it
   * (`questionNeeded`). Kept with the task; the next run puts it first in what the writer gets.
   */
  studentQuestion?: string
  /**
   * Set when the last run stopped without writing because the question the task answers sits on an
   * outside page (a post board, a shared document) that could not be read. `where` says where it is,
   * in plain words. The checklist row then asks the student for the question.
   */
  questionNeeded?: { where: string }
  /**
   * Set when the last run stopped because a page's own pop-up ("Leave site?", "Start the quiz?")
   * froze the task's tab (browser/page-dialog.ts `PageDialogBlockedError`). `tab` is the tab's
   * title; `answeredOn` says where the student answers it: in their own browser, or on the status
   * bar (AutoFill Desk's browser). The app never answers it; cleared when the task runs again.
   */
  pagePopupBlocked?: { tab: string; answeredOn: 'browser' | 'status-bar' }
  /**
   * Set when the last run stopped because the task's page was an error the school's site showed in
   * its place (a folder closed after its end date, an item not open to the student) and the course
   * held no instructions for it either (portal/mission/page-unavailable.ts). `why` is what the site
   * answered, in plain words. Nothing was written; cleared when the task runs again.
   */
  pageUnavailable?: { why: string }
  dueLabel: string
  /** Optional ISO local datetime (e.g. "2026-12-09T23:59") for exact chronological sorting */
  dueAt?: string
  summary: string
  url: string
  /**
   * Set when the item was listed from the course's own data (a connector), not read off a page by
   * a model: the activity's stable id in the course tree (`<kind>:<portal id>`). Its title, kind and
   * due date are the course data's and win when a page scout lists the same activity.
   */
  courseDataId?: string
  /** Other addresses that open the same item (course data), for matching a scouted duplicate. */
  altUrls?: string[]
  /**
   * How the work is handed in, as the course data states it (course data only; absent when the
   * data says nothing). When present it decides what kind of task this is (writing, a file, a quiz).
   */
  handIn?: CourseHandIn[]
  /** The file types the portal takes for a file hand-in (lower case, no dot), when the data gives them. */
  handInFileTypes?: string[]
  selected: boolean
  completionMode: PortalCompletionMode
  status: PortalItemStatus
  filledCount: number
  totalFields: number
  note?: string
  suggestedAction?: PortalSuggestedAction
  deliverable?: PortalDeliverableSummary
  /** What the last run of this task did (absent until it has run to an end) */
  result?: PortalTaskResult
  /**
   * Set when the course data or the task's page shows a graded quiz or test, so the student sees it
   * before choosing how far the app goes (portal/mission/graded-assessment.ts). Advice only.
   */
  assessment?: PortalAssessmentLabel
  /** The course's own rule on AI tools, as written, kept on the task (no screen reads it yet); never blocks (portal/course/ai-use-rule.ts). */
  aiUseRule?: string
}

export interface PortalAssessmentLabel {
  kind: 'quiz'
  proctored: boolean
  /** Why it was labelled */
  signals: PortalAssessmentSignal[]
}

export type PortalAssessmentSignal = 'course-data-quiz' | 'timer' | 'proctoring-tool'

/** One decision of the portal action gate (action-log.ts), as the service layer returns it. */
export interface AutoFillActionLogEntry {
  ts: string
  action: string
  path: string
  stage?: string
  mode: string
  outcome: 'allowed' | 'refused'
  reason: string
  label?: string
  effect?: string
  taskId?: string
  taskTitle?: string
  url?: string
}

export interface AutoFillActionLogQuery {
  taskId?: string
  outcome?: 'allowed' | 'refused'
  /** Newest first; default 100, at most 500. */
  limit?: number
}

export interface PortalMissionPlan {
  id: number
  portalTitle: string
  portalUrl: string
  scannedAt: number
  pacingMode: PortalPacingMode
  status: 'scanning' | 'awaiting-approval' | 'running' | 'paused' | 'completed' | 'stopped' | 'error'
  summary: string
  currentItemId: string | null
  error?: string
  items: PortalMissionItem[]
  /** Enrolled courses spotted on the portal that had 0 assignments and aren't mapped yet */
  silentCourses?: SilentCourseHint[]
}

/** What a Start runs (`runMission`): no ids → the checked tasks still to do (`isTaskFinished`). */
export interface PortalRunMissionOptions {
  /** Run exactly these tasks, finished or not (the row's "Do it again") */
  itemIds?: string[]
  /**
   * The tasks on a submit mode (Step-by-Step, Fill and Submit) the student confirmed at Start. The
   * main process runs any other task on a submit mode as Review First, whoever asked
   * (portal/mission/submit-approval.ts). Only the student's confirm puts an id here.
   */
  confirmedSubmitIds?: string[]
}

/**
 * A task the last run finished: ready for the student's review, done, skipped, or set aside with its
 * work prepared for the student (files made or answers worked out) and nothing it still waits on.
 * Start leaves it out; the student redoes it from its row, by name (`PortalRunMissionOptions`).
 */
export function isTaskFinished(
  item: Pick<PortalMissionItem, 'status' | 'result' | 'questionNeeded' | 'pagePopupBlocked'>
): boolean {
  if (item.status === 'ready-review' || item.status === 'completed' || item.status === 'skipped') return true
  if (item.status !== 'flagged' || item.questionNeeded || item.pagePopupBlocked) return false
  const r = item.result
  return Boolean(r && (r.prepared > 0 || (r.files?.length ?? 0) > 0))
}

export interface PortalItemPatch {
  selected?: boolean
  completionMode?: PortalCompletionMode
  status?: PortalItemStatus
  topicHint?: string
  /** The question the task answers, given by the student (an empty string clears it). */
  studentQuestion?: string
}

export interface AutoFillRunItem {
  label: string
  value: string
  outcome: 'verified' | 'unverified' | 'skipped'
  reason?: string
  /** The answer in the option's words when the question is a choice (`value` holds its internal id); the runner sets it on every row */
  shown?: string
  /** Why a skipped row is still an answer: worked out and kept off the page, or typed and left in the field by a hold */
  held?: 'prepared' | 'left-in-field'
}

export interface AutoFillRunRecord {
  id: number
  timestamp: number
  title: string
  url: string
  mode: 'html' | 'screenshot'
  totalFields: number
  filledCount: number
  failedCount: number
  skippedCount: number
  durationMs: number
  status: 'completed' | 'stopped' | 'error'
  error?: string
  items: AutoFillRunItem[]
}

export interface AutoFillOverlayState {
  visible: boolean
  /** `needs-input`: a task stopped to ask the student for something only they can give (the question). */
  stage: 'idle' | 'reading' | 'solving' | 'filling' | 'scrolling' | 'retrying' | 'done' | 'stopped' | 'error' | 'needs-input'
  title: string
  detail: string
  completed: number
  total: number
  accent: AutoFillAccent
  theme: AutoFillTheme
  running: boolean
  actionLabel?: string
  actionPath?: string
  /** Shows a "Sign in" button (a sweep or run needs the student signed in to their school) */
  signInAction?: boolean
  /** A page's pop-up waiting for the student's answer (shown in place of the progress line) */
  pagePopup?: PagePopupPrompt | null
  /** Structured position for the status bar (see `AutoFillProgressWhere`, declared below) */
  where?: AutoFillProgressWhere
  /**
   * Checklist items that wait on the student (a class that could not be checked, a task that
   * needs its question, a tab frozen by a pop-up), so the status bar says so with one button.
   * Kept across progress updates; refreshed whenever the checklist changes.
   */
  attention?: AutoFillAttentionItem[]
}

/** What the status bar needs of a checklist item that waits on the student (problem states, plan C9). */
export type AutoFillAttentionItem = Pick<
  PortalMissionItem,
  'id' | 'title' | 'course' | 'sourceName' | 'itemType' | 'status' | 'questionNeeded' | 'studentQuestion' | 'pagePopupBlocked'
>

/**
 * The step of a task in words a student can picture (principle 11): what the app is doing now.
 * `finding-work` is a sweep; the rest are the steps of one task, in the order they happen.
 */
export type AutoFillProgressStep =
  | 'finding-work'
  | 'reading-course'
  | 'reading-document'
  | 'reading-assignment'
  | 'writing'
  | 'filling'
  | 'checking'
  | 'waiting'

/** Why a step is taking long. The interface turns the code into a sentence; no prose travels here. */
export type AutoFillSlowReason =
  | 'scanned-pages'
  | 'many-documents'
  | 'large-document'
  | 'rate-limit'
  | 'slow-site'
  /** The engine answered "busy" (or not at all) and the call is being tried again */
  | 'engine-busy'
  /** The connection to the engine dropped and the call is being tried again */
  | 'connection-lost'

/**
 * Where the app is, for the student: which course and task, which step of how many, which item
 * (a document, a question) of how many, which page of how many, since when, and why it is slow.
 * Every field but `step` is optional: the harness fills in what it knows and never invents a
 * count. `title` / `detail` of the payload stay the one-line summary for the status bar.
 */
export interface AutoFillProgressWhere {
  step: AutoFillProgressStep
  /** The course as the student knows it ("ECON 320") */
  course?: string
  /** The assignment's name */
  task?: string
  /** Position of the task in this run (1-based) and how many tasks the run holds */
  taskIndex?: number
  taskTotal?: number
  /** The thing being worked on now: a document's title, a question's label */
  item?: string
  /** Item N of M within the step (document 12 of 31, question 3 of 10); 1-based */
  itemIndex?: number
  itemTotal?: number
  /** Page N of M within the item (a scanned reading) */
  page?: number
  pageTotal?: number
  /** When this step began (ms since epoch) */
  stepStartedAt?: number
  /** When the task began (ms since epoch) */
  taskStartedAt?: number
  slowBecause?: AutoFillSlowReason
  /** A pause that ends by itself (a rate limit): when the work resumes (ms since epoch) */
  resumesAt?: number
}

export interface AutoFillProgressPayload {
  active: boolean
  stage: AutoFillOverlayState['stage']
  title: string
  detail: string
  completed: number
  total: number
  /** Structured position; absent when idle and from code paths that do not report it yet */
  where?: AutoFillProgressWhere
}

export interface QuickDeliverableRecord {
  title: string
  course: string
  summary: PortalDeliverableSummary
  createdAt: number
}

export interface AutoFillLogEntry {
  id: number
  timestamp: number
  level: AutoFillLogLevel
  message: string
}

export interface AutoFillStatusPayload {
  status: AutoFillStatus
  running: boolean
}

export interface AutoFillPermissions {
  /** Electron media access status for screen capture ('granted' | 'denied' | 'not-determined' | ...) */
  screen: string
  accessibility: boolean
}

export interface AutoFillState {
  platform: string
  apiKey: {
    source: AutoFillApiKeySource
    /** Masked preview such as "AIza…9xQk", never the full key */
    hint: string
    /** Auto-detected provider label (Gemini, OpenRouter, OpenAI, Claude) */
    provider?: string
  }
  backupApiKey?: {
    source: AutoFillApiKeySource
    hint: string
    provider?: string
  }
  /** Ordered failover key pool (encrypted in OS keychain; rotates automatically on 429/daily cap) */
  backupApiKeys?: Array<{
    index: number
    source: AutoFillApiKeySource
    hint: string
    provider?: string
  }>
  profile: string
  profileName: string
  operatingMode: AppOperatingMode
  model: string
  answerStyle: AutoFillAnswerStyle
  fillSpeed: AutoFillSpeed
  showFieldGlow: boolean
  autoScrollToField: boolean
  autoScrollFullPage: boolean
  theme: AutoFillTheme
  accent: AutoFillAccent
  overlayPosition: AutoFillOverlayPosition
  overlayVisible: boolean
  hotkey: string
  defaultHotkey: string
  keybinds: KeybindMap
  defaultKeybinds: KeybindMap
  stealthBookmarkLabel: string
  stealthBookmarkIcon: string | null
  stealthBookmarkTheme: StealthBookmarkTheme
  stealthBookmarkLocked: boolean
  portalHomeUrl: string
  /** Which browser the app works in: the student's own, or AutoFill Desk's (signed in once) */
  browserTransport: BrowserTransport
  /** Signed in to the school in AutoFill Desk's browser (meaningful with browserTransport 'app-browser') */
  schoolSignIn: SchoolSignInPayload
  progress: AutoFillProgressPayload
  lastDeliverable: QuickDeliverableRecord | null
  writingVoice: WritingVoiceProfile
  portalSources: PortalSource[]
  campusMemory: CampusMemorySummary
  courseMap: CourseMapEntry[]
  /** Cached reactive course-material snippet counts keyed by course id */
  courseContextCounts?: Record<string, number>
  mission: PortalMissionPlan | null
  /** The mode new work on the list starts in (Settings → How far the app goes) */
  defaultCompletionMode: DefaultCompletionMode
  /**
   * True in a test build: a submit mode runs as Review first (portal/safety/persist-gate.ts
   * `testBuildRunMode`). Read from the gate so the interface can say nothing will be sent; it
   * changes nothing.
   */
  submitOff: boolean
  hideWindowWhileFilling: boolean
  /** Explicit opt-in for sanitized local engagement-log.jsonl (default false) */
  engagementLogEnabled?: boolean
  /** Local OS deadline notifications 24h and 3h before unstarted tasks are due (default true). */
  deadlineRemindersEnabled?: boolean
  engagementLogCount?: number
  listening: boolean
  status: AutoFillStatus
  running: boolean
  logs: AutoFillLogEntry[]
  history: AutoFillRunRecord[]
  /** null on platforms without a permission model (Windows) */
  permissions: AutoFillPermissions | null
}

export interface AutoFillOptionsPatch {
  profileName?: string
  operatingMode?: AppOperatingMode
  model?: string
  answerStyle?: AutoFillAnswerStyle
  fillSpeed?: AutoFillSpeed
  showFieldGlow?: boolean
  autoScrollToField?: boolean
  autoScrollFullPage?: boolean
  theme?: AutoFillTheme
  accent?: AutoFillAccent
  overlayPosition?: AutoFillOverlayPosition
  stealthBookmarkLabel?: string
  stealthBookmarkIcon?: string | null
  hideWindowWhileFilling?: boolean
  engagementLogEnabled?: boolean
  /** Local OS deadline notifications 24h and 3h before unstarted tasks are due (default true). */
  deadlineRemindersEnabled?: boolean
  browserTransport?: BrowserTransport
  /** The school portal's address: https only (an empty string clears it) */
  portalHomeUrl?: string
  /** The mode new work starts in (Step by step is not one: it is a per-task choice) */
  defaultCompletionMode?: DefaultCompletionMode
}

export interface AutoFillResult {
  ok: boolean
  error?: string
}

export type AutoFillUnsubscribe = () => void

/** The first-run key test: the student's own words for the result, and the state after a kept key. */
export interface AiKeyConnectResult {
  message: string
  /** The key reached the AI (or is real but used up for today) and was saved */
  saved: boolean
  /** The test call itself went through */
  works: boolean
  state: AutoFillState
}

export interface AutoFillBridgeApi {
  readonly platform: string
  getState: () => Promise<AutoFillState>
  saveApiKey: (apiKey: string) => Promise<AutoFillState>
  /** Tests the pasted key with one tiny call and saves it only when the AI accepts it */
  connectAiKey: (apiKey: string) => Promise<AiKeyConnectResult>
  /** Opens the provider's free key page in the student's browser */
  openFreeKeyPage: () => Promise<void>
  clearApiKey: () => Promise<AutoFillState>
  saveBackupApiKey: (apiKey: string) => Promise<AutoFillState>
  clearBackupApiKey: () => Promise<AutoFillState>
  addBackupApiKey: (apiKey: string) => Promise<AutoFillState>
  removeBackupApiKey: (index: number) => Promise<AutoFillState>
  saveProfile: (profile: string) => Promise<AutoFillResult>
  saveOptions: (patch: AutoFillOptionsPatch) => Promise<AutoFillState>
  setHotkey: (accelerator: string) => Promise<AutoFillResult & { hotkey: string }>
  setKeybind: (
    action: KeybindActionId,
    accelerator: string
  ) => Promise<AutoFillResult & { keybinds: KeybindMap; hotkey: string }>
  resetKeybinds: () => Promise<AutoFillState>
  setHotkeyRecording: (recording: boolean) => Promise<void>
  setListening: (listening: boolean) => Promise<AutoFillResult & { listening: boolean }>
  clearLog: () => Promise<void>
  clearHistory: () => Promise<void>
  openPermissionSettings: (kind: AutoFillPermissionKind) => Promise<void>
  fillPage: () => Promise<void>
  stopRun: () => Promise<void>
  toggleOverlay: () => Promise<AutoFillState>
  saveVoiceSample: (input: WritingVoiceSampleInput) => Promise<AutoFillState>
  importVoiceDocument: (register?: WritingVoiceRegister) => Promise<{
    ok: boolean
    canceled?: boolean
    importedCount: number
    filename?: string
    error?: string
    state: AutoFillState
  }>
  deleteVoiceSample: (sampleId: string) => Promise<AutoFillState>
  updateVoiceSettings: (patch: WritingVoiceSettingsPatch) => Promise<AutoFillState>
  analyzeVoice: () => Promise<{ ok: boolean; state: AutoFillState; error?: string }>
  testVoice: (prompt: string) => Promise<WritingVoiceTestResult>
  recordVoiceTestOutcome: (outcome: 'accepted' | 'regenerated' | 'adjusted') => Promise<void>
  clearEngagementLog: () => Promise<AutoFillState>
  scanPortal: (opts?: { deepCourses?: boolean }) => Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }>
  scanAndMergePortal: (opts?: { deepCourses?: boolean }) => Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }>
  scanAllPortalSources: (opts?: { deepCourses?: boolean }) => Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }>
  addPortalSource: (input?: {
    name?: string
    url?: string
    kind?: PortalSourceKind
  }) => Promise<{ ok: boolean; state: AutoFillState; error?: string }>
  removePortalSource: (sourceId: string) => Promise<AutoFillState>
  clearCampusMemory: () => Promise<AutoFillState>
  /** What the app did or declined to do on a portal, newest first (every decision of the action gate). */
  getActionLog: (query?: AutoFillActionLogQuery) => Promise<AutoFillActionLogEntry[]>
  discoverClasses: () => Promise<{
    ok: boolean
    portalTitle?: string
    portalUrl?: string
    candidates: DiscoveredClassCandidate[]
    error?: string
  }>
  mapClasses: (selectedCandidates?: DiscoveredClassCandidate[]) => Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }>
  inspectCourse: (input: {
    courseId?: string
    name: string
    courseUrl?: string
  }) => Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }>
  runDailySweep: () => Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }>
  addCourseMapEntry: (input: {
    name: string
    courseUrl?: string
    location?: CourseWorkLocation
    workUrl?: string
    workLabel?: string
    attachActiveTab?: boolean
  }) => Promise<{ ok: boolean; state: AutoFillState; error?: string }>
  updateCourseMapEntry: (courseId: string, patch: CourseMapPatch) => Promise<AutoFillState>
  removeCourseMapEntry: (courseId: string) => Promise<AutoFillState>
  clearCourseMap: () => Promise<AutoFillState>
  attachCourseNotes: (courseName: string) => Promise<{ ok: boolean; added?: number; state: AutoFillState; error?: string }>
  clearCourseNotes: (courseName: string) => Promise<AutoFillState>
  /** Start: the checked tasks still to do; `itemIds` redoes exactly those tasks, finished or not. */
  runMission: (opts?: PortalRunMissionOptions) => Promise<void>
  updateMissionItem: (itemId: string, patch: PortalItemPatch) => Promise<PortalMissionPlan | null>
  bulkUpdateMissionItems: (
    itemIds: string[],
    patch: PortalItemPatch
  ) => Promise<PortalMissionPlan | null>
  removeMissionItems: (itemIds: string[]) => Promise<PortalMissionPlan | null>
  setMissionPacing: (pacing: PortalPacingMode) => Promise<PortalMissionPlan | null>
  togglePauseMission: () => Promise<PortalMissionPlan | null>
  skipCurrentMissionItem: () => Promise<void>
  clearMission: () => Promise<void>
  exportCalendarInvite: (itemId: string) => Promise<{ ok: boolean; error?: string }>
  openPortalUrl: (url: string) => Promise<void>
  openLocalPath: (filePath: string) => Promise<void>
  refineDeliverable: (input: RefineDeliverableInput) => Promise<RefineDeliverableResult>
  undoRefineDeliverable: (folderPath: string) => Promise<UndoRefineDeliverableResult>
  refineWritingDraft: (input: RefineWritingDraftInput) => Promise<RefineWritingDraftResult>
  /** Optional, student-click-only: rewrite a drafted answer to read more naturally (undo via undoRefineWritingDraft) */
  humanizeWritingDraft: (input: HumanizeWritingDraftInput) => Promise<RefineWritingDraftResult>
  undoRefineWritingDraft: (itemId: string) => Promise<RefineWritingDraftResult>
  restoreMission: (mission: PortalMissionPlan) => Promise<PortalMissionPlan | null>
  setStealthTheme: (theme: StealthBookmarkTheme) => Promise<AutoFillState>
  toggleStealthLock: () => Promise<AutoFillState>
  loadTeleprompterScript: (input: {
    title: string
    filePath?: string
    text?: string
  }) => Promise<AutoFillResult>
  /** Opens AutoFill Desk's sign-in window at the school portal or an optional https URL (e.g. school email) */
  signInToSchool: (url?: string) => Promise<AutoFillResult>
  checkSchoolSignIn: () => Promise<SchoolSignInPayload>
  onSchoolSignIn: (callback: (payload: SchoolSignInPayload) => void) => AutoFillUnsubscribe
  onStatus: (callback: (payload: AutoFillStatusPayload) => void) => AutoFillUnsubscribe
  onProgress: (callback: (payload: AutoFillProgressPayload) => void) => AutoFillUnsubscribe
  onLog: (callback: (entry: AutoFillLogEntry) => void) => AutoFillUnsubscribe
  onHistory: (callback: (history: AutoFillRunRecord[]) => void) => AutoFillUnsubscribe
  onPermissions: (callback: (permissions: AutoFillPermissions | null) => void) => AutoFillUnsubscribe
  onMission: (callback: (mission: PortalMissionPlan | null) => void) => AutoFillUnsubscribe
}

export interface AutoFillOverlayBridgeApi {
  getState: () => Promise<AutoFillOverlayState>
  start: () => Promise<void>
  scanPortal: () => Promise<void>
  stop: () => Promise<void>
  openDashboard: () => Promise<void>
  openLocalPath: (filePath: string) => Promise<void>
  dismiss: () => Promise<void>
  signIn: () => Promise<void>
  /** The student's own click on a page pop-up's button; the app never calls this by itself */
  answerPagePopup: (popupId: string, choice: PagePopupChoice) => Promise<boolean>
  onState: (callback: (state: AutoFillOverlayState) => void) => AutoFillUnsubscribe
}
