import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { app, dialog, globalShortcut, screen, shell, systemPreferences, type Display } from 'electron'
import { MissionStore } from './storage/mission-store'
import { DeadlineNotifier } from './deadline-notifier'
import { courseReadSummary, ProgressPosition, ProgressThrottle, stepOfCourseRead, type StepDetail } from './progress-position'
import type { CourseReadProgress } from './portal/course/course-source'
import {
  detectProviderFromKey,
  generateStructuredJson,
  providerDisplayName,
  setLlmAttemptObserver,
  setLlmUsageObserver,
  type LlmAttemptEvent
} from './llm-router'
import { CourseContextStore, isLowSubstanceSnippet, normalizeCourseKey } from './portal/course/course-context-store'
import { harvestInstructorContactsForCourses } from './portal/course/instructor-contacts'
import {
  applyEmailSweepToMission,
  extractEmailAssignmentsAndUpdates,
  readMatchingEmailThreads
} from './portal/course/email-sweep'
import { applySpecCoverage, coverageNotePhrase, prepareSpecPlan } from './portal/deliver/spec-coverage'
import { summarizeIntegrityReport } from './portal/deliver/output-integrity'
import { findReusableAssignmentTab } from './portal/fallback/tab-matching'
import { followEmbeddedToolFromSnapshot, openEmbeddedToolTab, scoutThroughEmbeddedTool } from './portal/fallback/embedded-tool-follow'
import { decideEmbeddedToolForScout } from './portal/fallback/embedded-frames'
import {
  detectDeliverablePage,
  readDeliverableIntegrityReport,
  generateDeliverableFromPage,
  loadStoredBlueprint,
  refineDeliverableFromFeedback,
  restoreDeliverableUndoSnapshot
} from './portal/deliver/deliverable-engine'
import { countWrittenWords, polishDiscussionBodyIfNeeded, refineWritingDraftText } from './portal/writing/draft-refine'
import { findEmptySections, repairCoverageGaps, snapshotDeliverableFolder } from './portal/deliver/coverage-repair'
import { RESEARCH_MISSING_STEP, asksForOutsideResearch, researchOutsideSources } from './portal/writing/outside-research'
import { isMockSolverEnabled } from './mock-solver'
import { gatherReactiveCourseContext, type ReactiveGroundingResult } from './portal/fallback/reactive-grounding'
import { CourseSnapshotStore } from './portal/course/course-snapshot-store'
import { courseSourceFor, courseUrlFromItems, gatherCourseFirst, portalFetchForTab } from './portal/course/course-context'
import {
  courseDuePlan,
  dropSelfTrackingItems,
  dropSettledItems,
  isListedOnChecklist,
  loadWithOneRetry,
  readClassDue,
  stopLoadFailed,
  uncheckedClassAlert,
  type ClassDueResult
} from './portal/mission/course-due'
import { courseDueState } from './portal/course/course-due-list'
import type { CourseSourceContext } from './portal/course/course-source'
import type { CourseFirstResult } from './portal/course/course-source'
import { createOutlineSource } from './portal/course/outline-source'
import { handInRoute } from './portal/course/hand-in'
import { withHandInFileTypes } from './portal/deliver/stated-format'
import { readPageFromScreen } from './portal/documents/screen-page-reader'
import { createScannedDocumentReader, type ScannedDocumentReader } from './portal/documents/scanned-document-reader'
import { readDocument } from './portal/documents/document-reader'
import { extractVoiceSamplesFromDocumentText } from './portal/writing/voice-import'
import { createAiCourseNavigator, type AiCourseNavigator } from './portal/fallback/ai-course-navigator'
import { createRelevanceRanker, type RelevanceRanker } from './portal/fallback/relevance-ranker'
import { createGroundingJudge, type GroundingJudge } from './portal/fallback/grounding-judge'
import { liveGroundingBrowser, type GroundingBrowser } from './portal/fallback/grounding-browser'
import { evalIsolationProblem, isEvalMode } from './eval/eval-mode'
import type { EvalControllerAccess, EvalOverrides } from './eval/controller-access'
import { runCourseFirstProbeCase, type CourseFirstProbeCase } from './bench/course-first-probe'
import { buildDescribeNavControlScript, CourseCaptureStore, createRecordingBrowser, createReplayBrowser, type CapturedAssignment, type ItemAct, type ItemActControl, type ReplayMiss } from './bench/course-capture'
import { openEditorByChooserForCapture } from './bench/item-act-chooser'
import { runGroundingCase, type GroundingCaseResult } from './bench/grounding-batch'
import { clearReplayServing, makeReplayWindow, setReplayServing } from './bench/replay-session'
import { nothingDoneVerdict } from './quality/honest-status'
import { reportTaskScorecard } from './quality/live-scorecard'
import { TaskTelemetryTracker } from './quality/task-telemetry'
import {
  classifyLmsFamilyFromUrl,
  EngagementLogStore,
  type EngagementObstacleType,
  type EngagementResolutionStrategy,
  type EngagementVoiceSource
} from './quality/engagement-log'
import { deliverablesRoot } from './portal/deliver/deliverables-root'
import { classifyControl, gateControlClick, gateReadingWalkAddress, gateReadingWalkClick, gateTaskActionClick, navControlDescription, resolveReloadedNavElement, stepGroupControlDescription, testBuildRunMode } from './portal/safety/persist-gate'
import { applyDefaultCompletionMode, buildTaskResult, deliverableReadyNote, isDefaultCompletionMode, selectRunQueue, taskRanToAnEnd, type TaskOutcomeFacts } from './portal/mission/task-outcome'
import { isAbortLikeError, raceNullableWithAbort, settleScanningStatus, stopMissionImmediately, waitUntilSignedIn } from './portal/mission/run-control'
import {
  DRAFT_BODY_ID,
  DRAFT_SUBJECT_ID,
  buildDraftOnlySnapshot,
  buildWritingSolverContext,
  detectOpenWritingTask,
  findWritingEditor,
  openWritingEditorGoal,
  restrictToWritingFields,
  writingPageReady,
  withoutLeftAloneBoxes,
  revealWritingEditor,
  saveWritingDraft,
  writingFilledNote,
  heldWritingBody,
  WRITING_BODY_HELD_WHY,
  writingBehindDialogNote,
  writingBodyHeldNote,
  writingNoEditorNote,
  writingNoun,
  waitForOpenedWritingBox,
  type OpenWritingTask
} from './portal/writing/open-writing'
import {
  buildWritingRequirementsContext,
  checkWrittenPost,
  existingSubjectFrom,
  prepareWritingPlan,
  splitWrittenPost,
  type WritingPlan
} from './portal/writing/writing-coverage'
import {
  AUTOFILL_CHANNELS,
  AUTOFILL_DEFAULT_HOTKEY,
  DEFAULT_KEYBINDS,
  type AppOperatingMode,
  type BrowserTransport,
  type SchoolSignInPayload,
  type SchoolSignInState,
  type AutoFillAccent,
  type AutoFillAnswerStyle,
  type AutoFillLogEntry,
  type AutoFillLogLevel,
  type AutoFillOptionsPatch,
  type AutoFillOverlayPosition,
  type AutoFillOverlayState,
  type AutoFillPermissionKind,
  type AutoFillPermissions,
  type AutoFillProgressPayload,
  type AutoFillProgressStep,
  type AutoFillProgressWhere,
  type AutoFillResult,
  type AutoFillRunItem,
  type AutoFillRunRecord,
  type AutoFillSpeed,
  type AutoFillState,
  type AutoFillStatus,
  type AutoFillStatusPayload,
  type AutoFillTheme,
  type CourseMapEntry,
  type CourseMapPatch,
  type CourseWorkLocation,
  type DiscoveredClassCandidate,
  type HudActivityPayload,
  type HudActivityTone,
  type HudBookmarkPayload,
  type AutoFillAttentionItem,
  PORTAL_UNCHECKED_ITEM_TYPE,
  type KeybindActionId,
  type KeybindMap,
  type PortalItemPatch,
  type PortalRunMissionOptions,
  type PortalDeliverableSummary,
  type PortalMissionPlan,
  type PortalPacingMode,
  type PortalSource,
  type PortalSourceKind,
  type PortalTaskWrittenText,
  type QuickDeliverableRecord,
  type RefineDeliverableInput,
  type RefineDeliverableResult,
  type RefineWritingDraftInput,
  type RefineWritingDraftResult,
  type SilentCourseHint,
  type StealthBookmarkTheme,
  type UndoRefineDeliverableResult,
  type WritingVoiceSampleInput,
  type WritingVoiceSettingsPatch,
  type WritingVoiceTestResult
} from '@copilot/shared'
import { formatAiErrorMessage } from '../ai'
import { capturePrimaryScreen, capturePrimaryScreenJpegBase64, fingerprintDiff, type PrimaryScreenCapture } from '../capture'
import { validateCustomKeybind } from '../shortcuts'
import {
  applyBrowserDomAnswerAnimated,
  captureBrowserDomSnapshot,
  captureBrowserUniversalActionMap,
  captureExternalPortalScout,
  clickAndFollowNewTab,
  clickBrowserNavElement,
  clickBrowserQuestionSubmit,
  bringBrowserTabToFront,
  closeBrowserTab,
  detectActiveBrowserTab,
  findMatchingOpenBrowserTab,
  listBrowserWindowTabs,
  navigateBrowserTabAndWait,
  openNewBrowserTab,
  recaptureBrowserDomSnapshot,
  runBrowserStepNavigation,
  type BrowserTabTarget,
  type DomPageSnapshot,
  type DomVisualConfig
} from './browser-dom'
import {
  getActiveBrowserTransport,
  onAppBrowserPageDialog,
  onAppBrowserPageDialogClosed,
  openPortalSignInWindow,
  releasePopupWaits,
  setActiveBrowserTransport
} from './browser/transport'
import {
  ADD_SCHOOL_ADDRESS_FIRST,
  checkPortalSignIn,
  chooseAppBrowserStartTab,
  normalizePortalHomeUrl,
  registrableSite,
  signInStateOfTab,
  SIGN_IN_TO_CONTINUE,
  type AppBrowserStartHost
} from './browser/app-browser-start'
import { createAppBrowserStartHost } from './browser/app-browser-start-host'
import { createPagePopupRelay, type PagePopupRelay } from './browser/page-popup-relay'
import { buildOpenModalDialogScript, onUnsavedWorkProtected, PageDialogBlockedError, parseOpenModalDialog, type OpenModalDialog } from './browser/page-dialog'
import { PAGE_SCROLL_PAGE_DOWN } from './browser/page-bundle.generated'
import { pageScriptCall } from './browser/page-script-call'
import {
  autosaveHoldNote,
  buildAutosaveProbeScript,
  parseAutosaveVerdict,
  preparedHoldNote,
  savePreparedAnswers,
  type AutosaveVerdict,
  preparedAnswerText,
  runtimeHoldNote,
  type PreparedAnswer,
  type PreparedCause
} from './browser/autosave-guard'
import { runtimeAutosaveVerdict, TypingSaveWatch } from './browser/typing-save-watch'
import {
  executionPolicy,
  finalSubmitLeftNote,
  isPortalCompletionMode,
  PAYMENT_LEFT_TO_STUDENT_NOTE,
  TEST_BUILD_DOWNGRADE_NOTE,
  type ExecutionPolicy
} from './policy/execution-policy'
import { AutoFillConfigStore, maskApiKey } from './config-store'
import { CampusMemoryStore } from './campus-memory'
import { CourseMapStore, isUsableCourseWorkUrl } from './course-map-store'
import { solveDomSnapshot, type SolvedDomAnswer } from './dom-solver'
import { FlightRecorder, redactUrlForTrace, type FlightEvent } from './flight-recorder'
import {
  isInputAutomationSupported,
  runFillSteps,
  scrollPageDown,
  scrollPageUp,
  type FillStep,
  type ScreenRect
} from './input-driver'
import type { AssignmentOverlayManager } from './overlay-window'
import {
  analyzeCourseWorkspace,
  comparePortalItemsByDueDate,
  decideDiscoveryTargets,
  decideExternalLaunchStep,
  decideUniversalTaskStep,
  detectExternalToolFromSyllabus,
  exportIcsCalendarInvite,
  extractCoursesFromActionMap,
  isLoginWallSnapshot,
  looksLikePortalDashboard,
  mergeMissionPlans,
  scoutPortalDashboard,
  type DiscoveredCourseLink,
  type PortalScoutSnapshot
} from './portal-autopilot'
import {
  computeRateLimitWaitMs,
  formatWaitDuration,
  isRateLimitError,
  MAX_RATE_LIMIT_WAITS,
  waitWithCountdown,
  withRateLimitPause
} from './rate-limit'
import { detectFormFields, type DetectedField } from './vision'
import {
  analyzeVoiceProfile,
  buildWritingVoiceBlock,
  testWritingVoice
} from './voice-engine'
import { WritingVoiceStore } from './voice-store'
// Zero-setup voice + writing-style templates (see writingStyleFor below)
import { executeInLockedTab } from './browser-dom'
import { isMockBrowserEnabled } from './mock-browser'
import { learnVoiceFromPortal, snippet as voiceSnippet } from './portal/writing/voice-learning'
import { buildWritingStyleBlock } from './portal/writing/writing-style'
import {
  applyStudentQuestion,
  cleanStudentQuestion,
  QUESTION_NEEDED_LABEL,
  QuestionNeededError,
  questionStop
} from './portal/writing/question-ask'
import type { AutoFillWindowManager } from './window'

const MAX_LOG_ENTRIES = 300
const MAX_HISTORY_ENTRIES = 25
const ABORT_ACCELERATOR = 'Escape'
const CAPTURE_MAX_EDGE = 1920
/** Time for the AutoFill window to disappear before the screenshot is taken */
const HIDE_SETTLE_MS = 250
/** Safety cap on how many screen sections a single full-page sweep will scroll through */
const MAX_SCROLL_PASSES = 120
/** Scroll ~48% of display height (~55% of browser viewport in exact pixels) so ~45% overlap keeps every question intact */
const VIEWPORT_SCROLL_FRACTION = 0.48
/** Wait after scrolling so smooth scroll animations and lazy webpage content finish painting */
const SCROLL_SETTLE_MS = 400
/** Screen is considered unmoved only when BOTH mean RGB diff AND changed-pixel ratio are tiny */
const END_OF_PAGE_MAD_THRESHOLD = 0.45
const END_OF_PAGE_CHANGED_RATIO_THRESHOLD = 0.006
/** Max characters of accumulated page context kept across scroll passes */
const MAX_PAGE_MEMORY_CHARS = 4500
/** Threshold above which a screen change while thinking means the user switched tabs/scrolled */
const STALE_SCREEN_MAD_THRESHOLD = 4.5
const STALE_SCREEN_CHANGED_RATIO_THRESHOLD = 0.12
/** Retry backoff delays (ms) when Gemini returns transient 503 overload */
const OVERLOAD_RETRY_DELAYS_MS = [1500, 3000]

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isTransientOverload(error: unknown): boolean {
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  )
}

const FALLBACK_FAST_MODEL = 'gemini-3.5-flash-lite'

function engineTierLabel(model: string): string {
  const lower = model.toLowerCase()
  if (lower.includes('lite')) return 'Turbo Engine'
  if (lower.includes('pro')) return 'Precision Engine'
  return 'Deep Engine'
}

export interface StealthHudBridge {
  getTheme: () => StealthBookmarkTheme
  setTheme: (theme: StealthBookmarkTheme) => void
  isLocked: () => boolean
  toggleLock: () => boolean
  loadScript: (title: string, text: string) => void
}

export class AutoFillController {
  private status: AutoFillStatus = 'idle'
  private listening = false
  private registeredHotkey: string | null = null
  private hotkeySuspended = false
  private logs: AutoFillLogEntry[] = []
  private nextLogId = 1
  private history: AutoFillRunRecord[] = []
  private nextRunId = 1
  private run: AbortController | null = null
  private hudClearTimer: ReturnType<typeof setTimeout> | null = null
  private stealthBridge: StealthHudBridge | null = null
  private progress: AutoFillProgressPayload = {
    active: false,
    stage: 'idle',
    title: '',
    detail: '',
    completed: 0,
    total: 0
  }
  /** Where a run or sweep is, for the student (progress-position.ts); attached to every progress update */
  private readonly position = new ProgressPosition()
  /** At most about four progress updates a second reach the windows; a step's last one always does */
  private readonly progressOut = new ProgressThrottle({ intervalMs: 250 })
  /** The work in progress when a rate-limit pause began, put back when the pause is over */
  private beforePause: { where: AutoFillProgressWhere; emit: [AutoFillOverlayState['stage'], string, string, number, number] } | null = null
  /** The work in progress when the student clicked Pause, put back unchanged on Resume (keeps elapsed timer) */
  private beforeUserPause: { where: AutoFillProgressWhere; emit: [AutoFillOverlayState['stage'], string, string, number, number] } | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private lastWorkEmit: [AutoFillOverlayState['stage'], string, string, number, number] | null = null
  /** True while `resendProgress` sends the last update again: the position is not touched */
  private resending = false
  private lastDeliverable: QuickDeliverableRecord | null = null
  private readonly voiceStore = new WritingVoiceStore()
  private readonly campusMemory = new CampusMemoryStore()
  private readonly courseMap = new CourseMapStore()
  private readonly courseContextStore = new CourseContextStore()
  /** Courses read once as data (portal/course/course-source.ts) and saved on this computer. */
  private readonly courseSnapshotStore = new CourseSnapshotStore(app.getPath('userData'))
  /** One course-first lookup per assignment page and run (classification and grounding share it). */
  private readonly courseFirstRuns = new Map<string, Promise<CourseFirstResult | null>>()
  /**
   * The checklist item being worked on now: its title, the address the checklist listed, and the
   * question the student gave for it (portal/writing/question-ask.ts), if any.
   */
  private courseFirstItem: { title: string; url: string; studentQuestion?: string } | null = null
  private readonly flightRecorder = new FlightRecorder()
  /** Sanitized local per-task cost, cache-savings & quality ledger (<userData>/task-telemetry.jsonl). */
  private readonly telemetry = new TaskTelemetryTracker(
    isEvalMode() ? null : join(app.getPath('userData'), 'task-telemetry.jsonl')
  )
  /** Opt-in, zero-PII local engagement log (<userData>/engagement-log.jsonl). Disabled by default. */
  private readonly engagementLog = new EngagementLogStore(
    isEvalMode() ? null : join(app.getPath('userData'), 'engagement-log.jsonl')
  )
  private readonly refineRoundsByFolder = new Map<string, number>()
  private readonly writingUndoSnapshots = new Map<
    string,
    { written: PortalTaskWrittenText[]; draftStart?: string; fileBackups: Array<{ path: string; content: string }> }
  >()
  private readonly missionStore = new MissionStore()
  private readonly deadlineNotifier = new DeadlineNotifier({
    isEnabled: () => this.store.getSettings().deadlineRemindersEnabled !== false,
    getMission: () => this.mission,
    onOpenApp: () => this.window.show()
  })
  private mission: PortalMissionPlan | null = null
  /** Checklist items the list has already given a mode (new ones take the saved default: task-outcome.ts) */
  private readonly modeKnownItemIds = new Set<string>()
  private missionTabTarget: BrowserTabTarget | null = null
  /** The tab the last task worked in (the dev harness reads it: `portal-tab`, `/browser/tab-fields`) */
  private lastTaskTab: BrowserTabTarget | null = null
  /**
   * What the checks after writing found for each running task (requirement coverage, a post's
   * other findings), by item id: kept with the task's result when it ends (`buildTaskResult`).
   */
  private readonly taskChecks = new Map<string, Pick<TaskOutcomeFacts, 'coverage' | 'checkNotes'>>()
  /** Signed in to the school in the app's own browser (browser/app-browser-start.ts) */
  private schoolSignIn: SchoolSignInPayload = { state: 'not-set-up', checking: false }
  private schoolSignInCheck: Promise<SchoolSignInState> | null = null
  private schoolSignInAbort: AbortController | null = null
  /** The sign-in window the student signs in by hand (watched until it closes) */
  private signInWindowTab: BrowserTabTarget | null = null
  private signInNavWake: (() => void) | null = null
  /** Callbacks woken immediately whenever schoolSignIn flips to 'signed-in' (e.g. mid-run wait). */
  private readonly signInWaiters = new Set<() => void>()
  /** Page pop-ups in the app's own browser, shown on the status bar (never answered by the app) */
  private popupRelay: PagePopupRelay | null = null
  private nextMissionId = 1
  private missionPaused = false
  private skipCurrentTask = false
  private currentTaskAbort: AbortController | null = null
  /**
   * eval seam (docs/quality/process.md §0): set only by the offline eval runner (eval/runner.ts)
   * through `evalAccess()`, which returns null outside eval mode. Always null in the product.
   */
  private evalOverrides: EvalOverrides | null = null

  constructor(
    private readonly store: AutoFillConfigStore,
    private readonly window: AutoFillWindowManager,
    private readonly overlay: AssignmentOverlayManager,
    private readonly onHudActivity?: (payload: HudActivityPayload) => void,
    private readonly onModeOrListenerChanged?: (mode: AppOperatingMode, listening: boolean) => void,
    private readonly onKeybindsChanged?: (keybinds: KeybindMap) => void,
    private readonly onRecordingChanged?: (recording: boolean) => void,
    private readonly onStealthBookmarkChanged?: (payload: HudBookmarkPayload) => void
  ) {
    // A filled Review First page is never navigated away (browser/page-dialog.ts): say so in the log
    onUnsavedWorkProtected(({ tabTitle, writtenCount, action }) => {
      this.log(
        'info',
        `[Browser] Left the "${tabTitle.slice(0, 60)}" tab as it is — it holds ${writtenCount} box(es) AutoFill filled for your review${
          action === 'new-tab' ? '; opened a new tab instead' : ''
        }.`
      )
      this.flightRecorder.record('tab_protected', { writtenCount, action })
    })
    if (!isEvalMode()) {
      setLlmUsageObserver((ev) => this.telemetry.recordUsage(ev))
      this.deadlineNotifier.start()
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /** Latest reason an AI call had to wait, so pauses say why (busy vs. limit vs. today's cap). */
  private lastAiWait: { kind: LlmAttemptEvent['kind']; at: number } | null = null
  private loggedAiAttempts = new Map<string, number>()

  private onLlmAttempt(e: LlmAttemptEvent): void {
    // A skip costs no time, so it never explains a pause; everything else is the latest cause.
    if (e.kind !== 'skipped-daily-cap') this.lastAiWait = { kind: e.kind, at: Date.now() }
    // Principle 11: a call that is being tried again (busy engine, dropped connection) is said on
    // the screens at once, on the step in hand, whichever of the many call sites is waiting
    if ((e.kind === 'busy' || e.kind === 'network') && this.position.markSlow(e.kind === 'busy' ? 'engine-busy' : 'connection-lost')) {
      this.resendProgress()
    }
    // One log line per model/key/cause per minute: enough to diagnose, never a flood.
    const sig = `${e.keyRole}|${e.model}|${e.kind}`
    const now = Date.now()
    if (now - (this.loggedAiAttempts.get(sig) ?? 0) < 60_000) return
    this.loggedAiAttempts.set(sig, now)
    const what =
      e.kind === 'daily-cap' || e.kind === 'skipped-daily-cap'
        ? `used up for today${e.retryInSec ? ` (resets in ${formatWaitDuration(e.retryInSec)})` : ''}`
        : e.kind === 'rate-limit'
          ? `rate-limited${e.retryInSec ? ` (retry in ${formatWaitDuration(e.retryInSec)})` : ''}`
          : e.kind === 'busy'
            ? 'busy (provider overloaded)'
            : e.kind === 'network'
              ? 'connection dropped'
              : 'failed'
    this.log(
      e.kind === 'skipped-daily-cap' ? 'info' : 'warn',
      `[AI] ${e.model} on ${e.keyRole} key ${what}${e.kind === 'skipped-daily-cap' ? ' — skipped' : `: ${e.detail}`}`
    )
    this.flightRecorder.record('llm_attempt_failed', {
      provider: e.provider,
      model: e.model,
      keyRole: e.keyRole,
      kind: e.kind,
      retryInSec: e.retryInSec ?? null,
      detail: e.detail
    })
  }

  /** Status-bar wording for a pause, from the most recent AI wait. */
  private aiPauseReason(): string {
    const w = this.lastAiWait && Date.now() - this.lastAiWait.at < 5 * 60_000 ? this.lastAiWait : null
    if (!w) return 'Paused — AI service busy, resuming automatically'
    if (w.kind === 'daily-cap' || w.kind === 'skipped-daily-cap') {
      return "Paused — today's free AI limit is used up; resumes automatically when it resets"
    }
    if (w.kind === 'rate-limit') return 'Paused — AI rate limit reached, resuming automatically'
    if (w.kind === 'network') return 'Paused — connection dropped, retrying automatically'
    return 'Paused — AI service busy, resuming automatically'
  }

  init(): void {
    const settings = this.store.getSettings()
    setActiveBrowserTransport(settings.browserTransport)
    this.schoolSignIn = { state: settings.portalHomeUrl ? 'signed-out' : 'not-set-up', checking: false }
    this.startPagePopupRelay()
    if (this.appBrowserSelected()) void this.checkSchoolSignIn()
    setLlmAttemptObserver((e) => this.onLlmAttempt(e))
    this.loadPersistedMission()
    this.overlay.setAttention(this.attentionItems())
    this.overlay.setVisibilityListener(() => {
      this.setStatus(this.status)
      this.onModeOrListenerChanged?.(this.store.getSettings().operatingMode, this.listening)
    })
    this.syncOverlayConfig()
    this.log('info', `Config: ${this.store.getFilePath()}`)
    if (!isInputAutomationSupported()) {
      this.log('warn', `Typing automation isn't supported on ${process.platform}; only macOS and Windows.`)
    }
    if (settings.listenerEnabled && settings.operatingMode !== 'stealth') {
      const result = this.setListening(true)
      if (!result.ok) this.log('warn', `Listener not restored: ${result.error}`)
    } else {
      this.setStatus('idle')
    }
    this.onModeOrListenerChanged?.(settings.operatingMode, this.listening)
  }

  private syncOverlayConfig(): void {
    const settings = this.store.getSettings()
    this.overlay.syncConfig({
      enabled: settings.operatingMode !== 'stealth',
      position: settings.overlayPosition,
      accent: settings.accent,
      theme: settings.theme,
      hotkeyHint: settings.hotkey.replace('CommandOrControl', process.platform === 'darwin' ? '⌘' : 'Ctrl')
    })
  }

  /** Which browser the app drives when no tab is named (browser/transport.ts). */
  getBrowserTransport(): BrowserTransport {
    return getActiveBrowserTransport()
  }

  /** Persists and applies the `browserTransport` setting (Settings → Advanced, or the dev harness). */
  setBrowserTransport(next: BrowserTransport): BrowserTransport {
    const before = getActiveBrowserTransport()
    const saved = this.store.update({ browserTransport: next }).browserTransport
    setActiveBrowserTransport(saved)
    // A tab remembered from the other browser is never reused across the switch
    if (saved !== before) this.missionTabTarget = null
    this.log('info', `Browser transport: ${saved === 'app-browser' ? "the app's own browser" : "the student's browser"}`)
    if (saved === 'app-browser' && saved !== before) void this.checkSchoolSignIn()
    return saved
  }

  /**
   * Saves the school portal's address (https only; '' clears it). Returns false and changes nothing
   * for anything else. In the app's own browser the sign-in is checked again at the new address.
   */
  setPortalHomeUrl(raw: string): boolean {
    const next = normalizePortalHomeUrl(raw)
    if (next === null) return false
    const before = this.store.getSettings().portalHomeUrl
    this.store.update({ portalHomeUrl: next })
    if (next !== before) {
      this.log('info', next ? `School portal address saved (${this.getHostname(next)}).` : 'School portal address cleared.')
      if (!next) this.setSchoolSignIn('not-set-up')
      else if (this.appBrowserSelected()) void this.checkSchoolSignIn()
      else this.setSchoolSignIn('signed-out')
    }
    return true
  }

  // ---------------------------------------------------------------------------
  // The app's own browser: school sign-in, the tab work starts from, page pop-ups (A4 part 2)
  // ---------------------------------------------------------------------------

  /** The app's own browser is chosen and actually drives untargeted work (not the mock, not an eval). */
  private appBrowserSelected(): boolean {
    return getActiveBrowserTransport() === 'app-browser' && !isMockBrowserEnabled() && !isEvalMode()
  }

  getSchoolSignIn(): SchoolSignInPayload {
    return { ...this.schoolSignIn }
  }

  private setSchoolSignIn(state: SchoolSignInState, checking = false): void {
    const becameSignedIn = state === 'signed-in' && this.schoolSignIn.state !== 'signed-in'
    if (this.schoolSignIn.state === state && this.schoolSignIn.checking === checking) return
    this.schoolSignIn = { state, checking }
    this.window.send(AUTOFILL_CHANNELS.SCHOOL_SIGN_IN_STATE, { ...this.schoolSignIn })
    if (state === 'signed-in') {
      for (const wake of [...this.signInWaiters]) {
        try {
          wake()
        } catch {
          // non-fatal waiter error
        }
      }
      // Clear any stale "Sign in to your school to continue" banner on the status bar
      if (becameSignedIn && this.overlay.getState().signInAction && !this.run) {
        const settings = this.store.getSettings()
        this.overlay.update(
          {
            stage: 'done',
            title: 'Signed in',
            detail: 'Ready to check for work or start your tasks',
            completed: 0,
            total: 0,
            accent: settings.accent,
            theme: settings.theme,
            running: false,
            signInAction: false
          },
          4000
        )
      }
    }
  }

  private appStartHost(): AppBrowserStartHost {
    return createAppBrowserStartHost()
  }

  /**
   * Opens the portal's home address in a tab that is not shown and decides signed in or not from
   * what settles (browser/app-browser-start.ts). One check at a time; the state is pushed to the window.
   */
  checkSchoolSignIn(): Promise<SchoolSignInState> {
    if (this.schoolSignInCheck) return this.schoolSignInCheck
    const home = this.store.getSettings().portalHomeUrl
    if (!home) {
      this.setSchoolSignIn('not-set-up')
      return Promise.resolve('not-set-up')
    }
    if (isEvalMode() || isMockBrowserEnabled()) return Promise.resolve(this.schoolSignIn.state)
    this.setSchoolSignIn(this.schoolSignIn.state, true)
    const ctl = new AbortController()
    this.schoolSignInAbort = ctl
    const timer = setTimeout(() => ctl.abort(), 45_000)
    const run = checkPortalSignIn(this.appStartHost(), home, ctl.signal)
      .then((r) => r.state)
      .catch(() => 'signed-out' as SchoolSignInState)
      .then((state) => {
        clearTimeout(timer)
        if (this.schoolSignInAbort === ctl) this.schoolSignInAbort = null
        this.schoolSignInCheck = null
        this.setSchoolSignIn(ctl.signal.aborted ? this.schoolSignIn.state : state)
        this.flightRecorder.record('school_sign_in_checked', { state, site: registrableSite(home) })
        return state
      })
    this.schoolSignInCheck = run
    return run
  }

  /**
   * Opens the app browser's sign-in window at the school portal for the student to sign in by hand
   * (only ever on the student's click). While it is open its page is checked immediately after each
   * navigation and on a 2 s fallback poll; when it closes, the portal is checked once more.
   */
  openSchoolSignIn(targetUrl?: string): { ok: boolean; error?: string } {
    if (isEvalMode()) return { ok: false, error: 'Not available during an offline eval run.' }
    // Optional explicit https:// URL (e.g. School Email sign-in window) opens directly in the app's persistent session
    if (targetUrl) {
      const clean = normalizePortalHomeUrl(targetUrl)
      if (!clean) {
        return { ok: false, error: 'Address must start with https://.' }
      }
      const tab = openPortalSignInWindow(clean)
      if (!tab) return { ok: false, error: 'The sign-in window could not be opened.' }
      this.log('info', `Sign-in window opened for ${this.getHostname(clean)} — you sign in there yourself; AutoFill never sees your password.`)
      return { ok: true }
    }
    const home = this.store.getSettings().portalHomeUrl
    if (!home) return { ok: false, error: ADD_SCHOOL_ADDRESS_FIRST }
    if (normalizePortalHomeUrl(home) === null) {
      return { ok: false, error: "Your school portal's address must start with https:// — fix it in Settings." }
    }
    if (this.signInWindowTab) {
      void bringBrowserTabToFront(this.signInWindowTab)
      return { ok: true }
    }
    let navTimer: ReturnType<typeof setTimeout> | null = null
    const triggerNavCheck = (): void => {
      if (navTimer) clearTimeout(navTimer)
      navTimer = setTimeout(() => {
        navTimer = null
        this.signInNavWake?.()
      }, 350)
    }
    const tab = openPortalSignInWindow(
      home,
      () => {
        if (navTimer) clearTimeout(navTimer)
        this.signInWindowTab = null
        this.signInNavWake?.()
        this.signInNavWake = null
        void this.checkSchoolSignIn()
      },
      triggerNavCheck
    )
    if (!tab) return { ok: false, error: 'The sign-in window could not be opened.' }
    this.signInWindowTab = tab
    this.log('info', `Sign-in window opened for ${this.getHostname(home)} — you sign in there yourself; AutoFill never sees your password.`)
    void this.watchSignInWindow(tab, home)
    return { ok: true }
  }

  /** While the sign-in window is open, reads its page after every navigation or every 2 s and updates state. */
  private async watchSignInWindow(tab: BrowserTabTarget, home: string): Promise<void> {
    const ctl = new AbortController()
    const waitNavOrTick = (ms: number): Promise<void> =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          this.signInNavWake = null
          resolve()
        }, ms)
        this.signInNavWake = () => {
          clearTimeout(t)
          this.signInNavWake = null
          resolve()
        }
      })
    for (let i = 0; i < 600 && this.signInWindowTab?.tabId === tab.tabId; i++) {
      await waitNavOrTick(i === 0 ? 1200 : 2000)
      if (this.signInWindowTab?.tabId !== tab.tabId) break
      const state = await signInStateOfTab(this.appStartHost(), home, tab, ctl.signal).catch(() => null)
      if (state && this.signInWindowTab?.tabId === tab.tabId) this.setSchoolSignIn(state)
    }
  }

  /**
   * App-browser mode only: the tab a sweep or run starts from (browser/app-browser-start.ts), or why
   * it cannot start. Null in the student's-browser mode (and for the mock and offline eval runs),
   * where callers keep today's path unchanged. A signed-out start does not open the sign-in window:
   * the status bar says to sign in and offers the button.
   */
  private async appBrowserStart(
    signal: AbortSignal,
    what: string,
    quiet = false
  ): Promise<{ tab: BrowserTabTarget } | { error: string; state: SchoolSignInState | 'stopped' } | null> {
    if (!this.appBrowserSelected()) return null
    const home = this.store.getSettings().portalHomeUrl
    this.setSchoolSignIn(this.schoolSignIn.state, true)
    const start = await chooseAppBrowserStartTab(this.appStartHost(), home, signal)
    if (signal.aborted) {
      this.setSchoolSignIn(this.schoolSignIn.state)
      return { error: 'Stopped.', state: 'stopped' }
    }
    if (start.ok) {
      this.setSchoolSignIn('signed-in')
      this.log('info', `[${what}] Starting in AutoFill Desk's browser (${start.opened ? 'opened your school portal in the background' : 'your open school tab'}).`)
      this.flightRecorder.record('app_browser_start', { what, opened: start.opened, site: registrableSite(home) })
      return { tab: start.tab }
    }
    this.setSchoolSignIn(start.state)
    this.log('warn', `[${what}] ${start.message}.`)
    this.flightRecorder.record('app_browser_start_blocked', { what, state: start.state })
    if (!quiet) this.offerSchoolSignIn(start.state === 'signed-out' ? SIGN_IN_TO_CONTINUE : ADD_SCHOOL_ADDRESS_FIRST, what, start.state === 'signed-out')
    return { error: start.message, state: start.state }
  }

  /** Status bar: says what the student needs to do; a "Sign in" button when signing in is the step. */
  private offerSchoolSignIn(title: string, what: string, withButton: boolean): void {
    this.emitHud(title, 'warn', 6000)
    const settings = this.store.getSettings()
    if (settings.operatingMode === 'stealth') return
    this.overlay.clearDismissed()
    this.progressOut.flush()
    this.overlay.update({
      stage: 'error',
      title,
      detail: withButton ? `${what} starts once you're signed in to your school portal.` : `${what} needs your school portal's address first.`,
      completed: 0,
      total: 0,
      accent: settings.accent,
      theme: settings.theme,
      running: false,
      signInAction: withButton
    })
  }

  /** Page pop-ups in the app's own browser go to the status bar; the app never answers them. */
  private startPagePopupRelay(): void {
    if (isEvalMode() || this.popupRelay) return
    const relay = createPagePopupRelay({
      show: (prompt) => this.overlay.setPagePopup(prompt),
      onLog: (lvl, msg) => this.log(lvl, msg)
    })
    this.popupRelay = relay
    onAppBrowserPageDialog((info) => {
      relay.opened(info)
      if (info.type !== 'beforeunload') {
        this.emitHud('A page is asking you something — answer it on the status bar', 'warn', 6000)
        this.flightRecorder.record('page_popup_shown', { type: info.type })
      }
    })
    onAppBrowserPageDialogClosed((info) => {
      relay.closed(info.popupId)
      this.onHudActivity?.({ text: null })
    })
  }

  dispose(): void {
    this.deadlineNotifier.stop()
    this.clearHudTimer()
    this.run?.abort()
    this.overlay.dispose()
    this.unregisterHotkey()
    this.unregisterAbortKey()
  }

  // ---------------------------------------------------------------------------
  // State for the renderer
  // ---------------------------------------------------------------------------

  getState(): AutoFillState {
    const settings = this.store.getSettings()
    const apiKey = this.store.getApiKey()
    const backupKey = this.store.getBackupApiKey()
    const backupKeys = this.store.getBackupApiKeys()
    return {
      platform: process.platform,
      apiKey: {
        source: apiKey.source,
        hint: maskApiKey(apiKey.key),
        provider: apiKey.key ? providerDisplayName(detectProviderFromKey(apiKey.key)) : undefined
      },
      backupApiKey: {
        source: backupKey.source,
        hint: maskApiKey(backupKey.key),
        provider: backupKey.key
          ? providerDisplayName(detectProviderFromKey(backupKey.key))
          : undefined
      },
      backupApiKeys: backupKeys.map((entry, index) => ({
        index,
        source: entry.source,
        hint: maskApiKey(entry.key),
        provider: providerDisplayName(detectProviderFromKey(entry.key))
      })),
      profile: settings.profile,
      profileName: settings.profileName,
      operatingMode: settings.operatingMode,
      model: settings.model,
      answerStyle: settings.answerStyle,
      fillSpeed: settings.fillSpeed,
      showFieldGlow: settings.showFieldGlow,
      autoScrollToField: settings.autoScrollToField,
      autoScrollFullPage: settings.autoScrollFullPage,
      theme: settings.theme,
      accent: settings.accent,
      overlayPosition: settings.overlayPosition,
      overlayVisible: this.overlay.isVisible(),
      hotkey: settings.hotkey,
      defaultHotkey: AUTOFILL_DEFAULT_HOTKEY,
      keybinds: settings.keybinds,
      defaultKeybinds: { ...DEFAULT_KEYBINDS },
      stealthBookmarkLabel: settings.stealthBookmarkLabel,
      stealthBookmarkIcon: settings.stealthBookmarkIcon,
      stealthBookmarkTheme: this.stealthBridge?.getTheme() ?? 'chrome-black',
      stealthBookmarkLocked: this.stealthBridge?.isLocked() ?? false,
      portalHomeUrl: settings.portalHomeUrl,
      browserTransport: getActiveBrowserTransport(),
      schoolSignIn: { ...this.schoolSignIn },
      progress: { ...this.progress },
      lastDeliverable: this.lastDeliverable,
      writingVoice: this.voiceStore.getProfile(),
      portalSources: settings.portalSources,
      campusMemory: this.campusMemory.getSummary(),
      courseMap: this.courseMap.list(),
      courseContextCounts: Object.fromEntries(
        this.courseMap.list().map((c) => [c.id, this.courseContextStore.listForCourse(c.name).length])
      ),
      mission: this.mission ? { ...this.mission, items: this.mission.items.map((i) => ({ ...i })) } : null,
      defaultCompletionMode: settings.defaultCompletionMode,
      // Read from the gate itself (never changes it): a test build runs a submit mode as Review First
      submitOff: testBuildRunMode('fill-and-submit', { isPackaged: app.isPackaged, env: process.env }).downgraded,
      hideWindowWhileFilling: settings.hideWindowWhileFilling,
      engagementLogEnabled: settings.engagementLogEnabled,
      deadlineRemindersEnabled: settings.deadlineRemindersEnabled,
      engagementLogCount: this.engagementLog.countEntries(),
      listening: this.listening,
      status: this.status,
      running: this.run !== null,
      logs: [...this.logs],
      history: [...this.history],
      permissions: this.getPermissions()
    }
  }

  getOperatingMode(): AppOperatingMode {
    return this.store.getSettings().operatingMode
  }

  getKeybinds(): KeybindMap {
    return this.store.getSettings().keybinds
  }

  getStealthBookmark(): HudBookmarkPayload {
    const s = this.store.getSettings()
    return { label: s.stealthBookmarkLabel, iconDataUrl: s.stealthBookmarkIcon }
  }

  setStealthHudBridge(bridge: StealthHudBridge): void {
    this.stealthBridge = bridge
  }

  getResolvedApiKeys(): { primary: string; backup: string } {
    return {
      primary: this.store.getApiKey().key,
      backup: this.store.getBackupApiKey().key
    }
  }

  /** Logs the output-integrity check saved beside a deliverable (bucket A context / D output). */
  private logDeliverableIntegrity(folderPath: string): void {
    const report = readDeliverableIntegrityReport(folderPath)
    if (!report) return
    this.log(report.findings.length === 0 ? 'info' : 'warn', `[Integrity] ${summarizeIntegrityReport(report)}`)
    for (const f of report.findings.slice(0, 8)) {
      this.log('warn', `[Integrity] ${f.bucket} · ${f.problem} · ${f.where} — "${f.sample}"`)
    }
    this.flightRecorder.record('deliverable_integrity', { checked: report.checked, findings: report.findings })
  }

  /** Wiring for spec-coverage model calls (requirement list + coverage judge): pause, log, cache dir. */
  private specCoverageDeps(signal: AbortSignal, progressLabel: string) {
    return {
      apiKey: this.store.getApiKey().key,
      backupApiKey: this.getBackupKey(),
      cacheDir: app.getPath('userData'),
      signal,
      onLog: (lvl: 'info' | 'warn', msg: string) => this.log(lvl, msg),
      onRateLimitWait: (sec: number) => {
        this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
        this.emitPause(sec, `${progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 1, true)
      }
    }
  }

  /**
   * Outside research when the instructions ask for it (articles, data, reports): one Google-search
   * call, only retrieved pages kept. Returns the grounding merged with the research (research first,
   * so the writer's size cap never cuts it) and a note for the student when research was asked for
   * but none could be added. Study guides and mock runs never search.
   */
  private async withOutsideResearch(params: {
    grounding: { block: string; sources: Array<{ title: string; sourceKind: string }> }
    instructions: string
    assignmentTitle: string
    course: string
    signal: AbortSignal
    skip?: boolean
  }): Promise<{ block: string; sources: Array<{ title: string; sourceKind: string }>; missingStep?: string }> {
    const { grounding } = params
    if (params.skip || isMockSolverEnabled() || !asksForOutsideResearch(params.instructions)) {
      return { block: grounding.block, sources: grounding.sources }
    }
    this.emitHud('Searching for outside sources…', 'working')
    const research = await researchOutsideSources({
      apiKey: this.store.getApiKey().key,
      backupApiKey: this.getBackupKey(),
      assignmentTitle: params.assignmentTitle,
      courseName: params.course,
      instructions: params.instructions,
      signal: params.signal,
      onLog: (lvl, msg) => this.log(lvl, msg)
    })
    if (!research) return { block: grounding.block, sources: grounding.sources, missingStep: RESEARCH_MISSING_STEP }
    this.flightRecorder.record('outside_research', {
      title: params.assignmentTitle,
      sources: research.sources.map((s) => ({ publisher: s.publisher, year: s.year, title: s.title.slice(0, 120) })),
      queries: research.queries.slice(0, 6)
    })
    return {
      block: [research.block, grounding.block].filter(Boolean).join('\n\n'),
      sources: [...grounding.sources, ...research.sources.map((s) => ({ title: s.title, sourceKind: 'web-article' }))]
    }
  }

  /**
   * Runs the requirement check on a finished deliverable and, if it finds a few gaps, one targeted
   * revision (kept only if it covers more; otherwise the original files are restored).
   */
  private async checkAndRepairCoverage(params: {
    built: PortalDeliverableSummary
    plan: Awaited<ReturnType<typeof prepareSpecPlan>>
    course: string
    assignmentTitle: string
    courseContextBlock?: string
    courseSources?: Array<{ title: string; sourceKind: string }>
    signal: AbortSignal
    progressLabel: string
  }): Promise<{ built: PortalDeliverableSummary; coverage: Awaited<ReturnType<typeof applySpecCoverage>> }> {
    const { plan, course, assignmentTitle, courseContextBlock, courseSources, signal, progressLabel } = params
    const deps = this.specCoverageDeps(signal, progressLabel)
    const check = (summary: PortalDeliverableSummary) => applySpecCoverage({ ...deps, plan, summary })
    const coverage = await check(params.built)
    const emptyIn = (summary: PortalDeliverableSummary): string[] => {
      const stored = loadStoredBlueprint(summary.folderPath)
      return stored ? findEmptySections(stored.blueprint) : []
    }
    const emptySections = emptyIn(params.built)
    if (emptySections.length > 0) this.log('warn', `[Coverage] Empty labelled part(s): ${emptySections.join('; ').slice(0, 300)}`)
    if (!coverage || (coverage.missing.length === 0 && emptySections.length === 0) || signal.aborted) {
      return { built: params.built, coverage }
    }
    const groundedSources = params.built.groundedSources
    let restore: () => Promise<void>
    try {
      restore = snapshotDeliverableFolder(params.built.folderPath)
    } catch {
      return { built: params.built, coverage }
    }
    const settings = this.store.getSettings()
    const result = await repairCoverageGaps({
      summary: params.built,
      coverage,
      kind: params.built.kind,
      emptySections,
      countEmpty: (summary) => emptyIn(summary).length,
      signal,
      onLog: (lvl, msg) => this.log(lvl, msg),
      restore,
      check,
      refine: async (instruction) => {
        this.emitHud('Adding missing requirements…', 'working')
        const revised = await refineDeliverableFromFeedback({
          apiKey: this.store.getApiKey().key,
          backupApiKey: this.getBackupKey(),
          model: settings.model,
          folderPath: params.built.folderPath,
          course,
          assignmentTitle,
          refinementPrompt: instruction,
          courseContextBlock,
          courseSources,
          writingVoice: this.voiceStore.getProfile(),
          signal,
          onRateLimitWait: deps.onRateLimitWait
        })
        if (groundedSources) revised.groundedSources = groundedSources
        return revised
      }
    })
    return { built: result.summary, coverage: result.coverage }
  }

  /**
   * Course-first lookup for one assignment page (docs/roadmap.md R2): the course read once as a
   * tree, the assignment placed in it, its instructions and its unit's material selected by rule.
   * The portal's connector reads the course when there is one; on every other portal, and when the
   * connector gives nothing, the generic outline reader does (portal/course/outline-source.ts).
   * Null when the course has no address or no reader could read it. One lookup per page and run:
   * recognising the task and grounding it both use the same result.
   */
  private courseFirstFor(args: Parameters<typeof gatherReactiveCourseContext>[0]): Promise<CourseFirstResult | null> {
    if (!args.courseUrl) return Promise.resolve(null)
    // The item being worked on keeps the address the checklist listed, wherever the run has gone
    // since (an outside tool in its own tab): its place in the course is found from that address.
    const itemUrl = this.courseFirstItem && this.courseFirstItem.title === args.assignmentTitle ? this.courseFirstItem.url : ''
    const studentQuestion = this.studentQuestionFor(args.assignmentTitle)
    // The student's question is part of the key: a question given since the last lookup is packed
    const key = `${normalizeCourseKey(args.courseName)}|${args.assignmentTitle}|${(itemUrl || args.pageUrl).split('#')[0]}|${studentQuestion}`
    const running = this.courseFirstRuns.get(key)
    if (running) return running
    if (this.courseFirstRuns.size > 40) this.courseFirstRuns.clear()
    const live = !isEvalMode()
    const apiKey = this.store.getApiKey().key
    const run = gatherCourseFirst(
      {
        tabTarget: args.tabTarget,
        courseName: args.courseName,
        courseUrl: args.courseUrl,
        assignmentTitle: args.assignmentTitle,
        itemType: args.itemType,
        pageText: args.pageText,
        pageUrl: args.pageUrl,
        ...(itemUrl ? { itemUrl } : {}),
        pageLinks: args.pageLinks,
        isDeliverable: args.isDeliverable,
        ...(studentQuestion ? { studentQuestion } : {}),
        signal: args.signal
      },
      {
        store: this.courseSnapshotStore,
        browser: this.evalOverrides?.groundingBrowser ?? liveGroundingBrowser, // eval seam (docs/quality/process.md §0)
        portalFetch: this.evalOverrides?.portalFetch, // eval seam: the case's saved course answers every request
        allowLiveFetch: live,
        // eval seam: saved pages are read as an outline only when they hold such a read. The mock
        // browser has one page and no second tab: a reader that opens the course beside the
        // student's work would carry that page away, so it is not run there
        outline: (live && !isMockBrowserEnabled()) || Boolean(this.evalOverrides?.outlineCaptured),
        // Live only: a board that draws its posts only when shown is put on screen, read, and what
        // was in front is put back; a page with no readable text is read from a picture of it.
        ...(live
          ? {
              showTab: async (tab: BrowserTabTarget) => {
                const before = await detectActiveBrowserTab().catch(() => null)
                const vis = await bringBrowserTabToFront(tab)
                this.flightRecorder.record('tab_brought_forward', { reason: 'outside-page', visibility: vis })
                return async () => {
                  if (before) await bringBrowserTabToFront(before)
                }
              },
              readScreen: (tab: BrowserTabTarget, signal: AbortSignal) =>
                readPageFromScreen(
                  {
                    captureScreen: () => capturePrimaryScreenJpegBase64(),
                    pageDown: async () =>
                      (await liveGroundingBrowser.read(
                        tab,
                        pageScriptCall(PAGE_SCROLL_PAGE_DOWN)
                      )) === 'true',
                    backToTop: async () => {
                      await liveGroundingBrowser.read(tab, '(function(){window.scrollTo(0,0);return "ok"})()')
                    }
                  },
                  { apiKey, backupApiKey: this.getBackupKey() },
                  signal
                )
            }
          : {}),
        onLog: (lvl, msg) => this.log(lvl, msg),
        onProgress: (where) => this.onCourseRead(where)
      }
    ).catch((err: unknown) => {
      this.log('warn', `[Course] course-first lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)})`)
      return null
    })
    this.courseFirstRuns.set(key, run)
    return run
  }

  /**
   * Course material for one assignment: the course-first selection when a reader (the portal's
   * connector, else the generic outline reader) read the course and it found something; otherwise
   * the click-navigation lookup, unchanged (the last resort).
   *
   * FALLBACK ONLY: the click-navigation lookup's model helpers (relevance ranker, course navigator,
   * grounding judge — portal/fallback/reactive-grounding.ts) run only on that second branch. Once
   * course-first has handed over a package none of them may be called; the eval fails a case that
   * does (`fallback-helper`, eval/runner.ts).
   */
  private async gatherCourseContext(
    args: Parameters<typeof gatherReactiveCourseContext>[0]
  ): Promise<ReactiveGroundingResult & { courseInstructions?: string }> {
    const cf = await this.courseFirstFor(args)
    if (cf) {
      // eval seam (docs/quality/process.md §0)
      this.evalOverrides?.onCourseFirst?.({
        placement: cf.placement.how,
        packed: cf.packed.map((s) => ({ title: s.title, role: s.role, chars: s.chars, whole: s.whole })),
        left: cf.left.map((l) => ({ title: l.title, why: l.why }))
      })
      // The scorecard's ground stage reads `named`, `materialSources` and `used` (quality/scorecard.ts)
      this.flightRecorder.record('course_first', {
        placement: cf.placement.how,
        packed: cf.packed.map((s) => ({ title: s.title.slice(0, 80), role: s.role, chars: s.chars, whole: s.whole })),
        left: cf.left.length,
        named: cf.named.map((x) => ({ title: x.title.slice(0, 120), how: x.how, presence: x.presence, ...(x.why ? { why: x.why } : {}) })),
        materialSources: cf.materialSources,
        used: Boolean(cf.block),
        missingQuestion: cf.missingQuestion?.where ?? null
      })
      // The question the task answers could not be read (AGENTS.md principle 8): without the
      // student's own copy of it nothing is written — the task stops and asks (portal/writing/question-ask.ts)
      const stopWhere = questionStop(cf.missingQuestion, this.studentQuestionFor(args.assignmentTitle))
      if (stopWhere !== null) {
        this.log('warn', `[Course] The question for "${args.assignmentTitle}" is in ${stopWhere} and could not be read — nothing is written; the task asks the student for it.`)
        throw new QuestionNeededError(stopWhere)
      }
      if (cf.missingQuestion) {
        this.log('info', `[Course] The question for "${args.assignmentTitle}" could not be read in ${cf.missingQuestion.where} — using the question the student gave (first in the package).`)
      }
      if (cf.block) return { block: cf.block, sources: cf.sources, fetchedCount: cf.fetchedCount, courseInstructions: cf.instructionsText }
      this.log('info', '[Course] The course tree had nothing for this task — using the older lookup.')
    }
    if (this.run && this.position.active) {
      const now = this.position.current()
      const label = now?.taskIndex && now.taskTotal ? `Task ${now.taskIndex}/${now.taskTotal} · ` : ''
      this.emitOverlay('reading', `${label}Reading ${args.courseName || 'the course'}`, `Looking through the course for what “${args.assignmentTitle}” needs`, 0, 0, true, undefined, undefined, { step: 'reading-course' })
    }
    return gatherReactiveCourseContext(args)
  }

  /** The question the student gave for the checklist item being worked on, when its title matches ('' otherwise). */
  private studentQuestionFor(assignmentTitle: string): string {
    const cur = this.courseFirstItem
    return cur && cur.title === assignmentTitle ? cleanStudentQuestion(cur.studentQuestion) : ''
  }

  /** The page's text plus the instructions the course itself holds for this assignment, when any. */
  private withCourseInstructions(pageText: string, grounding: unknown): string {
    const instr = String((grounding as { courseInstructions?: string } | null)?.courseInstructions || '').trim()
    return instr ? `${pageText}\n\nInstructions for this assignment, from the course:\n${instr}` : pageText
  }

  /**
   * The instructions the course holds for an assignment whose own page says almost nothing (they
   * sit in the module's description, the upload folder, an earlier item of the series). '' when the
   * portal has no connector or nothing was found.
   */
  private async courseInstructionsFor(item: PortalMissionPlan['items'][number], snap: DomPageSnapshot, tab: BrowserTabTarget, signal: AbortSignal): Promise<string> {
    const entry = this.courseMap.list().find((c) => this.courseNameMatchesItem(c.name, item.course))
    if (!entry?.courseUrl) return ''
    const cf = await this.courseFirstFor({
      tabTarget: tab,
      courseName: item.course || entry.name || 'General',
      courseUrl: entry.courseUrl,
      assignmentTitle: item.title,
      itemType: item.itemType,
      pageText: snap.documentText,
      pageUrl: snap.url,
      isDeliverable: true,
      store: this.courseContextStore,
      signal
    })
    return cf?.instructionsText || ''
  }

  /** Course material grounding has saved for a course, as spec-source candidates. */
  private specSnippets(courseName: string) {
    return this.courseContextStore.listForCourse(courseName).filter((sn) => !isLowSubstanceSnippet(sn))
  }

  /**
   * Whether this page saves answers while typing and the execution policy says not to type into it
   * (browser/autosave-guard.ts; policy `typeIntoAutosavingPage`). Returns the verdict to hold on, or
   * null to fill normally.
   */
  /** A dialog the page has open over itself in this tab, or null (also when the tab cannot be asked). */
  private async openModalDialogOn(tab: BrowserTabTarget): Promise<OpenModalDialog | null> {
    try {
      const found = parseOpenModalDialog(await executeInLockedTab(tab, buildOpenModalDialogScript()))
      return found.open ? found : null
    } catch {
      return null
    }
  }

  private async detectAutosaveHold(tab: BrowserTabTarget, title: string, policy: ExecutionPolicy): Promise<AutosaveVerdict | null> {
    if (policy.typeIntoAutosavingPage) return null
    if (tab.url && this.campusMemory.isKnownAutosaveRoute(tab.url)) {
      const rememberedVerdict: AutosaveVerdict = {
        autosave: true,
        signals: ['remembered autosave route from earlier run']
      }
      this.flightRecorder.record('autosave_check', {
        autosave: true,
        signals: rememberedVerdict.signals,
        remembered: true
      })
      if (policy.typeAnswers && this.evalOverrides?.typeOnSavingPages?.() === true) {
        this.log('info', `[Eval] "${title}" matches a remembered autosave route — typing into the saved page for this eval run only.`)
        this.flightRecorder.record('autosave_eval_typing', { signals: rememberedVerdict.signals })
        return null
      }
      this.log(
        'warn',
        `[Safety] "${title}" matches a remembered autosave route — preparing the answers in a file instead of entering them (nothing is saved on the page).`
      )
      return rememberedVerdict
    }
    let verdict: AutosaveVerdict | null = null
    try {
      verdict = parseAutosaveVerdict(await executeInLockedTab(tab, buildAutosaveProbeScript()))
    } catch (err) {
      this.log('warn', `[Safety] Couldn't check whether "${title}" saves answers as they're typed: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`)
      return null
    }
    this.flightRecorder.record('autosave_check', { autosave: verdict?.autosave ?? null, signals: verdict?.signals ?? [] })
    if (!verdict?.autosave) return null
    // eval seam (docs/quality/process.md §0): an offline eval run with `--type-on-saving-pages` types
    // into the SAVED page to measure delivery there (eval/saving-page-typing.ts re-checks eval mode,
    // isolated app data and the sealed network on every call). The policy table is not consulted
    // for this and never changes; the product never has eval overrides.
    if (policy.typeAnswers && this.evalOverrides?.typeOnSavingPages?.() === true) {
      this.log('info', `[Eval] "${title}" saves answers as they're typed — typing into the saved page for this eval run only.`)
      this.flightRecorder.record('autosave_eval_typing', { signals: verdict.signals })
      return null
    }
    this.log(
      'warn',
      `[Safety] "${title}" saves answers as soon as they're typed (${verdict.signals.join('; ')}) — preparing the answers in a file instead of entering them (nothing is saved on the page).`
    )
    return verdict
  }

  /**
   * Open-writing task whose editor couldn't be reached: draft the post anyway from the page's prompt
   * (+ course grounding), save it as a file, and flag the task with a plain note. Never "Filled N".
   */
  private async draftOpenWritingWithoutEditor(p: {
    item: PortalMissionPlan['items'][number]
    task: OpenWritingTask
    snapshot: DomPageSnapshot
    why: string
    apiKey: string
    model: string
    profile: string
    signal: AbortSignal
    /** Prepare Only: the editor was left closed on purpose (policy `clickEditorReveal` off). */
    preparedOnly?: boolean
    /** The page has a dialog open over itself: the place to write may sit behind it (browser/page-dialog.ts). */
    behindDialog?: OpenModalDialog | null
    /** The place to write already holds text that was not sent: it was left as it is. */
    bodyHeld?: boolean
  }): Promise<{ sources: Array<{ title: string; sourceKind: string }>; draft: string }> {
    const { item, task, snapshot, signal } = p
    const drafted: { sources: Array<{ title: string; sourceKind: string }>; draft: string } = { sources: [], draft: '' }
    const noun = writingNoun(task)
    this.log(
      p.preparedOnly ? 'info' : 'warn',
      p.preparedOnly
        ? `[Autopilot] Writing task, Prepare Only: drafting the ${noun} into a file — nothing on the page is touched.`
        : p.bodyHeld
          ? `[Autopilot] Writing task: ${p.why} — drafting the ${noun} into a file, the page's text is left as it is.`
          : `[Autopilot] Writing task: no editor found (${p.why}) — drafting the ${noun} for the student to paste.`
    )
    this.setStatus('thinking')
    let grounding = ''
    let courseInstr: unknown = null
    let groundedTitles: string[] = []
    const course = this.courseMap
      .list()
      .find((c) => this.courseNameMatchesItem(c.name, item.course))
    try {
      const g = await this.gatherCourseContext({
        tabTarget: snapshot.target,
        courseName: item.course || course?.name || 'General',
        courseUrl: course?.courseUrl,
        assignmentTitle: item.title,
        itemType: item.itemType,
        pageText: snapshot.documentText,
        pageUrl: snapshot.url,
        isDeliverable: false,
        store: this.courseContextStore,
        signal,
        onLog: (lvl, msg) => this.log(lvl, msg),
        readScannedDocument: createScannedDocumentReader(p.apiKey, this.getBackupKey()),
        aiNavigator: createAiCourseNavigator(p.apiKey, this.getBackupKey()),
        relevanceRanker: createRelevanceRanker(p.apiKey, this.getBackupKey()),
        browser: this.evalOverrides?.groundingBrowser // eval seam (docs/quality/process.md §0)
      })
      this.evalOverrides?.onGrounding?.(g.sources) // eval seam (docs/quality/process.md §0)
      grounding = g.block
      courseInstr = g
      groundedTitles = g.sources.map((src) => src.title)
      drafted.sources = g.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
      this.flightRecorder.record('grounding', {
        title: item.title,
        sources: g.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
      })
    } catch (err) {
      if (err instanceof QuestionNeededError) throw err // the task stops and asks (portal/writing/question-ask.ts)
      this.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — drafting from the page alone`)
    }
    const plan = await this.prepareOpenWritingPlan(item, task, this.withCourseInstructions(snapshot.documentText, courseInstr), grounding, groundedTitles, signal)
    // ── Writing style + learned voice (writingStyleFor) ──
    const writingStyleBlock = await this.writingStyleFor({
      item,
      task,
      tab: snapshot.target,
      pageUrl: snapshot.url,
      promptText: snapshot.documentText,
      groundingBlock: grounding,
      signal,
      plan
    })
    let subject = ''
    let body = ''
    try {
      const answers = await solveDomSnapshot({
        apiKey: p.apiKey,
        backupApiKey: this.getBackupKey(),
        model: p.model,
        context: [p.profile, `Course: ${item.course} — ${item.title}`, buildWritingSolverContext(task), buildWritingRequirementsContext(plan, task), grounding, writingStyleBlock]
          .filter(Boolean)
          .join('\n'),
        answerStyle: 'match-page',
        writingVoice: this.voiceStore.getProfile(),
        snapshot: buildDraftOnlySnapshot(snapshot, task),
        signal,
        onTrace: (ev, data) => this.flightRecorder.record(ev, data),
        onRateLimitWait: (sec) => this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
      })
      subject = answers.find((a) => a.id === DRAFT_SUBJECT_ID && a.action === 'fill')?.value ?? ''
      body = answers.find((a) => a.id === DRAFT_BODY_ID && a.action === 'fill')?.value ?? ''
    } catch (err) {
      if (signal.aborted) return drafted
      this.log('warn', `[Autopilot] Drafting the ${noun} failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`)
    }
    if (signal.aborted) return drafted
    drafted.draft = body
    if (body.trim()) {
      // eval seam (docs/quality/process.md §0): baseDir is undefined outside eval (~/Documents default)
      item.deliverable = saveWritingDraft({ course: item.course, title: item.title, subject, body, task, baseDir: this.evalOverrides?.outDir })
    }
    item.status = 'flagged'
    item.note =
      p.preparedOnly && body.trim()
        ? preparedHoldNote('prepare-only', 0, true)
        : p.bodyHeld
          ? writingBodyHeldNote(task, Boolean(body.trim()))
          : p.behindDialog
            ? writingBehindDialogNote(task, p.behindDialog.label, Boolean(body.trim()))
            : writingNoEditorNote(task, p.why, Boolean(body.trim()))
    this.flightRecorder.record('writing_draft_only', {
      why: p.why,
      drafted: Boolean(body.trim()),
      chars: body.length,
      ...(p.behindDialog ? { behindDialog: true } : {}),
      ...(p.bodyHeld ? { bodyHeld: true } : {})
    })
    item.note += await this.checkOpenWritingOutput(item, task, plan, subject, body, signal)
    this.broadcastMission()
    return drafted
  }

  /** Writing task's requirement list, length target and course sources to reference (portal/writing/writing-coverage.ts). */
  private async prepareOpenWritingPlan(
    item: PortalMissionPlan['items'][number],
    task: OpenWritingTask,
    pageText: string,
    groundingBlock: string,
    groundedTitles: string[],
    signal: AbortSignal
  ): Promise<WritingPlan | null> {
    if (!task.isWriting || signal.aborted) return null
    return prepareWritingPlan({
      ...this.specCoverageDeps(signal, 'Writing'),
      task,
      assignmentTitle: item.title,
      pageText,
      groundingBlock,
      groundedTitles,
      snippets: this.specSnippets(item.course)
    }).catch(() => null)
  }

  /**
   * Checks a written post (coverage + specificity + length), logs it, records `spec_coverage` /
   * `writing_check` for the scorecard, adds steps to a saved draft, and returns the note suffix.
   */
  private async checkOpenWritingOutput(
    item: PortalMissionPlan['items'][number],
    task: OpenWritingTask,
    plan: WritingPlan | null,
    subject: string,
    body: string,
    signal: AbortSignal
  ): Promise<string> {
    if (!task.isWriting || !body.trim()) return ''
    const res = await checkWrittenPost({
      ...this.specCoverageDeps(signal, 'Writing'),
      plan,
      task,
      subject,
      body,
      assignmentTitle: item.title,
      course: item.course
    }).catch(() => null)
    if (!res) return ''
    for (const l of res.log) this.log(l.level, l.text)
    if (res.coverage) this.flightRecorder.record('spec_coverage', { title: item.title, ...res.coverage })
    this.flightRecorder.record('writing_check', { title: item.title, ...res.event })
    this.taskChecks.set(item.id, { coverage: res.coverage, checkNotes: res.checkNotes })
    if (item.deliverable) item.deliverable.humanSteps = [...res.humanSteps, ...item.deliverable.humanSteps]
    return res.notePhrase ? ` ${res.notePhrase}` : ''
  }

  // ── Zero-setup voice + writing style (portal/writing/voice-learning.ts, portal/writing/writing-style.ts) ──────────
  /**
   * Open-writing task: when this course has no fresh learned voice, read the student's own past
   * posts in its discussions (read-only: links opened by address in a temporary tab, nothing clicked
   * or posted; cached per course with a refresh interval), then build the writing-style block — the
   * template for this kind of writing + the student's voice. Never throws; '' for other tasks.
   */
  private async writingStyleFor(p: {
    item: PortalMissionPlan['items'][number]
    task: OpenWritingTask
    tab: BrowserTabTarget
    pageUrl: string
    promptText: string
    groundingBlock: string
    signal: AbortSignal
    /** The task's writing plan: a length the prompt didn't state is set to the style's target */
    plan?: WritingPlan | null
  }): Promise<string> {
    if (!p.task.isWriting) return ''
    const course = p.item.course || ''
    try {
      const due = this.voiceStore.portalLearningDue(course)
      if (due.due && !isMockBrowserEnabled() && !p.signal.aborted && /^https?:\/\//i.test(p.pageUrl)) {
        this.log('info', `[Voice] Learning how you write from your own past posts in ${course} (${due.reason}) — reading only, nothing is clicked or posted.`)
        this.emitHud('Learning your writing voice…', 'working')
        const courseEntry = this.courseMap.list().find((c) => this.courseNameMatchesItem(c.name, course))
        const res = await learnVoiceFromPortal({
          currentUrl: p.pageUrl,
          courseUrl: courseEntry?.courseUrl,
          courseName: course,
          signal: p.signal,
          onLog: (lvl, msg) => this.log(lvl, msg),
          ops: {
            scanCurrentPage: (js) => executeInLockedTab(p.tab, js),
            openTemp: (url) => openNewBrowserTab(p.tab, url, p.signal, 12_000),
            navigateTemp: (t, url) => navigateBrowserTabAndWait(t as BrowserTabTarget, url, p.signal, 10_000),
            scanTemp: (t, js) => executeInLockedTab(t as BrowserTabTarget, js),
            closeTemp: (t) => closeBrowserTab(t as BrowserTabTarget)
          }
        })
        if (!p.signal.aborted) {
          this.voiceStore.savePortalLearning(
            course,
            res.status,
            res.posts.map((x) => ({ title: x.title, dateText: x.dateText, isReply: x.isReply, text: x.text }))
          )
          // Counts and short titles only — never post text
          this.log(
            res.posts.length ? 'success' : 'info',
            `[Voice] ${
              res.posts.length
                ? `Learned your voice from ${res.posts.length} of your past post(s) in ${course}: ${res.posts
                    .slice(0, 4)
                    .map((x) => `"${voiceSnippet(x.title, 40)}" (${x.words}w)`)
                    .join(', ')}`
                : `No past posts of yours to learn from yet (${res.reason})`
            } — ${res.pagesRead} page(s) read, ${res.classmatePostsSeen} classmate post(s) left out.`
          )
          // The temporary tab is closed; put the task's own tab (with its editor) back on screen
          if (res.pagesRead > 0) await bringBrowserTabToFront(p.tab).catch(() => 'unknown')
          this.flightRecorder.record('voice_learning', {
            status: res.status,
            posts: res.posts.length,
            pagesRead: res.pagesRead,
            topicsVisited: res.topicsVisited,
            classmatePostsSkipped: res.classmatePostsSeen,
            identityFound: res.identityFound
          })
        }
      }
    } catch (err) {
      this.log('warn', `[Voice] Looking up your past posts failed (${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}) — writing without them.`)
    }
    const style = buildWritingStyleBlock(p.task, this.voiceStore.getProfile(), {
      course,
      promptText: p.promptText,
      title: p.item.title,
      groundingBlock: p.groundingBlock
    })
    this.log('info', `[Writing] Style: ${style.summary}.`)
    // One length target: the after-writing check measures against what the style block asked for
    // (the student's past-post length), not a different default (live 2026-12-10: 120 words judged
    // against 150–250 while the model was told 118–178).
    if (p.plan && !p.plan.length.explicit) {
      const { min, max, source } = style.length
      p.plan.length = {
        explicit: false,
        label: `${min}–${max} words${source === 'past-posts' ? ' (like your past posts)' : ''}`,
        words: { min, max }
      }
    }
    this.flightRecorder.record('writing_style', {
      kind: style.kind,
      lengthSource: style.length.source,
      minWords: style.length.min,
      maxWords: style.length.max,
      anchors: style.anchors.length,
      voiceCourseLearned: style.voice.courseLearned,
      voiceOtherLearned: style.voice.otherLearned,
      voiceManual: style.voice.manual,
      exemplars: style.voice.exemplars
    })
    return style.block
  }
  // ── end zero-setup voice + writing style ──────────────────────────────────────────────────────────

  private getBackupKey(): string | undefined {
    const keys = this.store.getBackupApiKeys().map((entry) => entry.key.trim()).filter(Boolean)
    return keys.length > 0 ? keys.join('\n') : undefined
  }

  notifyStealthStateChanged(): void {
    const payload: AutoFillStatusPayload = { status: this.status, running: this.run !== null }
    this.window.send(AUTOFILL_CHANNELS.STATUS, payload)
  }

  setStealthTheme(theme: StealthBookmarkTheme): AutoFillState {
    if (
      theme === 'chrome-black' ||
      theme === 'chrome-warm' ||
      theme === 'chrome-light' ||
      theme === 'transparent'
    ) {
      this.stealthBridge?.setTheme(theme)
      this.notifyStealthStateChanged()
    }
    return this.getState()
  }

  toggleStealthLock(): AutoFillState {
    this.stealthBridge?.toggleLock()
    this.notifyStealthStateChanged()
    return this.getState()
  }

  loadTeleprompterScript(input: { title: string; filePath?: string; text?: string }): AutoFillResult {
    let formattedText = ''
    if (input.filePath) {
      const allowedRoot = resolve(deliverablesRoot())
      const resolved = resolve(input.filePath)
      if (!resolved.startsWith(`${allowedRoot}/`) && !resolved.startsWith(`${allowedRoot}\\`)) {
        return { ok: false, error: 'Script file path is outside the Deliverables folder.' }
      }
      try {
        const raw = readFileSync(resolved, 'utf8')
        formattedText = formatTeleprompterText(raw)
      } catch {
        return { ok: false, error: 'Script file is empty or could not be read.' }
      }
    } else {
      formattedText = (input.text || '').trim()
    }

    if (!formattedText) {
      return { ok: false, error: 'Script file is empty or could not be read.' }
    }

    if (this.store.getSettings().operatingMode === 'assignment') {
      this.saveOptions({ operatingMode: 'both' })
    }

    if (!this.stealthBridge) {
      return { ok: false, error: 'Stealth Bookmark is unavailable right now.' }
    }
    const scriptTitle = (input.title || '').trim() || 'Speaker Script'
    this.stealthBridge.loadScript(scriptTitle, formattedText)
    this.log('info', `Loaded "${scriptTitle}" into Stealth Teleprompter.`)
    return { ok: true }
  }

  isListening(): boolean {
    return this.listening
  }

  getPermissions(): AutoFillPermissions | null {
    if (process.platform !== 'darwin') return null
    return {
      screen: systemPreferences.getMediaAccessStatus('screen'),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false)
    }
  }

  refreshPermissions(): void {
    this.window.send(AUTOFILL_CHANNELS.PERMISSIONS, this.getPermissions())
  }

  async openPermissionSettings(kind: AutoFillPermissionKind): Promise<void> {
    if (process.platform !== 'darwin') return
    if (kind === 'accessibility') {
      // Registers the app in the Accessibility list and shows the system prompt
      systemPreferences.isTrustedAccessibilityClient(true)
    }
    const pane = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
  }

  // ---------------------------------------------------------------------------
  // Settings mutations
  // ---------------------------------------------------------------------------

  saveApiKey(apiKey: string): AutoFillState {
    this.store.setApiKey(apiKey)
    const trimmed = apiKey.trim()
    const provider = trimmed ? providerDisplayName(detectProviderFromKey(trimmed)) : ''
    this.log('success', provider ? `${provider} API key saved.` : 'Saved API key removed.')
    if (trimmed && this.store.getSettings().operatingMode !== 'stealth' && !this.listening) {
      this.setListening(true)
    }
    return this.getState()
  }

  saveBackupApiKey(apiKey: string): AutoFillState {
    this.store.setBackupApiKey(apiKey)
    const count = this.store.getBackupApiKeys().length
    this.log('success', apiKey.trim() ? `Failover key saved (${count} failover key${count === 1 ? '' : 's'} active).` : 'Failover keys cleared.')
    return this.getState()
  }

  addBackupApiKey(rawKey: string): AutoFillState {
    this.store.addBackupApiKeys(rawKey)
    const count = this.store.getBackupApiKeys().length
    this.log('success', `Failover key pool updated (${count} failover key${count === 1 ? '' : 's'} ready).`)
    return this.getState()
  }

  removeBackupApiKey(index: number): AutoFillState {
    this.store.removeBackupApiKey(index)
    const count = this.store.getBackupApiKeys().length
    this.log('info', `Removed failover key (${count} remaining).`)
    return this.getState()
  }

  saveProfile(profile: string): AutoFillResult {
    try {
      this.store.update({ profile: profile.slice(0, 50_000) })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  saveOptions(patch: AutoFillOptionsPatch): AutoFillState {
    const next: {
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
      deadlineRemindersEnabled?: boolean
      defaultCompletionMode?: AutoFillOptionsPatch['defaultCompletionMode']
    } = {}

    if (typeof patch.profileName === 'string' && patch.profileName.trim()) {
      next.profileName = patch.profileName.trim().slice(0, 40)
    }
    if (
      patch.operatingMode === 'assignment' ||
      patch.operatingMode === 'stealth' ||
      patch.operatingMode === 'both'
    ) {
      next.operatingMode = patch.operatingMode
    }
    if (typeof patch.model === 'string' && patch.model.trim()) next.model = patch.model.trim()
    if (
      patch.answerStyle === 'concise' ||
      patch.answerStyle === 'match-page' ||
      patch.answerStyle === 'detailed'
    ) {
      next.answerStyle = patch.answerStyle
    }
    if (patch.fillSpeed === 'smooth' || patch.fillSpeed === 'fast' || patch.fillSpeed === 'instant') {
      next.fillSpeed = patch.fillSpeed
    }
    if (typeof patch.showFieldGlow === 'boolean') next.showFieldGlow = patch.showFieldGlow
    if (typeof patch.autoScrollToField === 'boolean') next.autoScrollToField = patch.autoScrollToField
    if (typeof patch.autoScrollFullPage === 'boolean') {
      next.autoScrollFullPage = patch.autoScrollFullPage
    }
    if (patch.theme === 'dark' || patch.theme === 'midnight' || patch.theme === 'light') {
      next.theme = patch.theme
    }
    if (
      patch.accent === 'blue' ||
      patch.accent === 'emerald' ||
      patch.accent === 'violet' ||
      patch.accent === 'rose' ||
      patch.accent === 'amber'
    ) {
      next.accent = patch.accent
    }
    if (
      patch.overlayPosition === 'bottom-center' ||
      patch.overlayPosition === 'top-right' ||
      patch.overlayPosition === 'off'
    ) {
      next.overlayPosition = patch.overlayPosition
    }
    if (typeof patch.stealthBookmarkLabel === 'string') {
      next.stealthBookmarkLabel = patch.stealthBookmarkLabel
    }
    if ('stealthBookmarkIcon' in patch) {
      next.stealthBookmarkIcon = patch.stealthBookmarkIcon ?? null
    }
    if (typeof patch.hideWindowWhileFilling === 'boolean') {
      next.hideWindowWhileFilling = patch.hideWindowWhileFilling
    }
    if (typeof patch.engagementLogEnabled === 'boolean') {
      next.engagementLogEnabled = patch.engagementLogEnabled
    }
    if (typeof patch.deadlineRemindersEnabled === 'boolean') {
      next.deadlineRemindersEnabled = patch.deadlineRemindersEnabled
    }
    if (isDefaultCompletionMode(patch.defaultCompletionMode)) {
      next.defaultCompletionMode = patch.defaultCompletionMode
    }

    const updated = this.store.update(next)

    if (typeof patch.portalHomeUrl === 'string') {
      if (!this.setPortalHomeUrl(patch.portalHomeUrl)) {
        this.log('warn', "That school portal address wasn't saved — it must be an https:// address.")
      }
    }
    if (patch.browserTransport === 'student-browser' || patch.browserTransport === 'app-browser') {
      this.setBrowserTransport(patch.browserTransport)
    }

    if (typeof patch.stealthBookmarkLabel === 'string' || 'stealthBookmarkIcon' in patch) {
      this.onStealthBookmarkChanged?.({
        label: updated.stealthBookmarkLabel,
        iconDataUrl: updated.stealthBookmarkIcon
      })
    }

    if (next.operatingMode) {
      if (next.operatingMode === 'stealth') {
        // Temporarily release the Quick-Fill hotkey in stealth-only mode without wiping saved preference
        if (this.listening) {
          this.unregisterHotkey()
          this.listening = false
          if (!this.run) this.setStatus('idle')
        }
      } else if (updated.listenerEnabled && !this.listening) {
        this.setListening(true)
      }
      this.log('info', `Switched to ${next.operatingMode} mode.`)
      this.onModeOrListenerChanged?.(next.operatingMode, this.listening)
    }

    if (next.overlayPosition && next.overlayPosition !== 'off') {
      this.overlay.clearDismissed()
    }
    if (next.operatingMode || next.overlayPosition || next.theme || next.accent) {
      this.syncOverlayConfig()
      if (next.overlayPosition) {
        this.onModeOrListenerChanged?.(updated.operatingMode, this.listening)
      }
    }

    return this.getState()
  }

  setHotkey(accelerator: string): AutoFillResult & { hotkey: string } {
    const res = this.setKeybind('fillPage', accelerator)
    return { ok: res.ok, error: res.error, hotkey: res.hotkey }
  }

  setKeybind(
    action: KeybindActionId,
    accelerator: string
  ): AutoFillResult & { keybinds: KeybindMap; hotkey: string } {
    const settings = this.store.getSettings()
    const currentMap = settings.keybinds
    const candidate = accelerator.trim()
    const check = validateCustomKeybind(candidate, currentMap, action)
    if (!check.ok) {
      return { ok: false, error: check.error, keybinds: currentMap, hotkey: settings.hotkey }
    }

    if (action === 'fillPage') {
      const hadRegistration = this.registeredHotkey !== null
      this.unregisterHotkey()
      if (!this.registerHotkey(candidate)) {
        if (hadRegistration) this.registerHotkey(settings.hotkey)
        return {
          ok: false,
          error: `${candidate} is unavailable or invalid on this OS.`,
          keybinds: currentMap,
          hotkey: settings.hotkey
        }
      }
      if (!this.listening || this.hotkeySuspended) this.unregisterHotkey()
    } else {
      // Probe availability with Electron before saving (shortcuts are suspended while recording)
      const wasAlreadyReg = globalShortcut.isRegistered(candidate)
      if (!wasAlreadyReg) {
        let probeOk = false
        try {
          probeOk = globalShortcut.register(candidate, () => undefined)
        } catch {
          probeOk = false
        }
        if (!probeOk) {
          return {
            ok: false,
            error: `${candidate} is unavailable or reserved by another app.`,
            keybinds: currentMap,
            hotkey: settings.hotkey
          }
        }
        globalShortcut.unregister(candidate)
      }
    }

    const updated = this.store.update({
      keybinds: { ...currentMap, [action]: candidate }
    })
    if (!this.hotkeySuspended) {
      this.onKeybindsChanged?.(updated.keybinds)
    }
    this.syncOverlayConfig()
    this.log('info', `Keybind "${action}" updated to ${candidate}`)
    return { ok: true, keybinds: updated.keybinds, hotkey: updated.hotkey }
  }

  resetKeybinds(): AutoFillState {
    const updated = this.store.update({ keybinds: { ...DEFAULT_KEYBINDS } })
    if (this.listening && !this.hotkeySuspended) {
      this.unregisterHotkey()
      this.registerHotkey(updated.hotkey)
    }
    if (!this.hotkeySuspended) {
      this.onKeybindsChanged?.(updated.keybinds)
    }
    this.syncOverlayConfig()
    this.log('info', 'All keybinds reset to defaults.')
    return this.getState()
  }

  /** While the renderer records a new shortcut, release all shortcuts so the keypress reaches the window */
  setHotkeyRecording(recording: boolean): void {
    this.hotkeySuspended = recording
    this.onRecordingChanged?.(recording)
    if (!this.listening) return
    if (recording) {
      this.unregisterHotkey()
    } else if (!this.registeredHotkey) {
      const { hotkey } = this.store.getSettings()
      if (!this.registerHotkey(hotkey)) this.log('error', `Couldn't re-register ${hotkey}.`)
    }
  }

  setListening(listening: boolean): AutoFillResult & { listening: boolean } {
    if (!listening) {
      this.unregisterHotkey()
      this.listening = false
      this.store.update({ listenerEnabled: false })
      this.log('info', 'Background listener stopped.')
      if (!this.run) this.setStatus('idle')
      this.onModeOrListenerChanged?.(this.store.getSettings().operatingMode, false)
      return { ok: true, listening: false }
    }

    const settings = this.store.getSettings()
    let modeChanged = false
    if (settings.operatingMode === 'stealth') {
      this.store.update({ operatingMode: 'both' })
      modeChanged = true
    }
    const { hotkey } = settings
    if (!this.hotkeySuspended && !this.registerHotkey(hotkey)) {
      return { ok: false, error: `Couldn't register ${hotkey} (in use by another app?)`, listening: false }
    }

    this.listening = true
    this.store.update({ listenerEnabled: true })
    if (modeChanged) this.syncOverlayConfig()
    this.log('success', `Listening — press ${hotkey} over a webpage to auto-fill answers.`)
    if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
      this.log('warn', 'Accessibility permission is missing — clicks and typing will be blocked by macOS.')
    }
    if (!this.run) this.setStatus('listening')
    this.onModeOrListenerChanged?.(this.store.getSettings().operatingMode, true)
    return { ok: true, listening: true }
  }

  clearLog(): void {
    this.logs = []
  }

  clearHistory(): void {
    this.history = []
    this.window.send(AUTOFILL_CHANNELS.HISTORY, [])
  }

  saveVoiceSample(input: WritingVoiceSampleInput): AutoFillState {
    this.voiceStore.saveSample(input)
    return this.getState()
  }

  /**
   * 1-click zero-token local import of a student's own past paper (`.docx`, `.pdf`, `.txt`, `.md`)
   * into `My Voice`, extracting 1–3 representative body paragraphs for stylometric calibration.
   */
  async importVoiceDocument(
    register: WritingVoiceSampleInput['register'] = 'analytical'
  ): Promise<{
    ok: boolean
    canceled?: boolean
    importedCount: number
    filename?: string
    error?: string
    state: AutoFillState
  }> {
    try {
      const pick = await dialog.showOpenDialog({
        title: 'Import a past paper you wrote',
        properties: ['openFile'],
        filters: [
          { name: 'Documents', extensions: ['docx', 'pdf', 'txt', 'md'] }
        ]
      })
      if (pick.canceled || !pick.filePaths[0]) {
        return { ok: true, canceled: true, importedCount: 0, state: this.getState() }
      }
      const filePath = pick.filePaths[0]
      const filename = basename(filePath)
      const buf = readFileSync(filePath)
      const ext = filename.toLowerCase().split('.').pop() || ''
      const contentType =
        ext === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : ext === 'pdf'
            ? 'application/pdf'
            : 'text/plain'
      const parsed = await readDocument(buf, contentType)
      if (!parsed.text || parsed.text.trim().length < 120) {
        return {
          ok: false,
          importedCount: 0,
          filename,
          error: 'Could not read enough prose text from that file (scanned image PDFs need selectable text).',
          state: this.getState()
        }
      }
      const samples = extractVoiceSamplesFromDocumentText(parsed.text, filename, register, 3)
      if (samples.length === 0) {
        return {
          ok: false,
          importedCount: 0,
          filename,
          error: 'No full body paragraphs were found in that file.',
          state: this.getState()
        }
      }
      for (const s of samples) {
        this.voiceStore.saveSample(s)
      }
      this.log('success', `[My Voice] Imported ${samples.length} writing sample(s) locally from "${filename}".`)
      return { ok: true, importedCount: samples.length, filename, state: this.getState() }
    } catch (err) {
      return {
        ok: false,
        importedCount: 0,
        error: err instanceof Error ? err.message : 'Could not import document.',
        state: this.getState()
      }
    }
  }

  deleteVoiceSample(sampleId: string): AutoFillState {
    this.voiceStore.deleteSample(sampleId)
    return this.getState()
  }

  updateVoiceSettings(patch: WritingVoiceSettingsPatch): AutoFillState {
    this.voiceStore.updateSettings(patch)
    return this.getState()
  }

  private voiceSourceForEngagement(): EngagementVoiceSource {
    const profile = this.voiceStore.getProfile()
    const hasManual = profile.samples.length > 0
    const hasPortal = (profile.learning?.samples.length ?? 0) > 0
    if (hasManual && hasPortal) return 'mixed'
    if (hasManual) return 'manual'
    if (hasPortal) return 'portal'
    return 'none'
  }

  recordVoiceTestOutcome(outcome: 'accepted' | 'regenerated' | 'adjusted'): void {
    const settings = this.store.getSettings()
    if (!settings.engagementLogEnabled) return
    const profile = this.voiceStore.getProfile()
    this.engagementLog.append(true, {
      installId: this.store.getRotatingEngagementInstallId(),
      taskType: 'voice-test',
      autonomyMode: 'other',
      voiceSource: this.voiceSourceForEngagement(),
      styleVector: profile.styleVector,
      voiceTestOutcome: outcome,
      acceptedWithoutFurtherEdit: outcome === 'accepted',
      resolutionStrategy: 'none',
      resolutionSuccess: true
    })
  }

  clearEngagementLog(): AutoFillState {
    this.engagementLog.clear()
    return this.getState()
  }

  /**
   * Dev harness only: runs the outside-research step alone (one search call) and returns what it
   * kept and the log lines, so the search path can be checked without a full deliverable run.
   */
  async runResearchProbe(input: {
    assignmentTitle: string
    instructions: string
    course?: string
  }): Promise<{ ok: boolean; asked: boolean; sources?: Array<{ publisher: string; year: string; title: string; url: string; facts: number }>; queries?: string[]; log: string[] }> {
    const log: string[] = []
    const asked = asksForOutsideResearch(input.instructions)
    const ctl = new AbortController()
    const research = await researchOutsideSources({
      apiKey: this.store.getApiKey().key,
      backupApiKey: this.getBackupKey(),
      assignmentTitle: input.assignmentTitle,
      courseName: input.course || '',
      instructions: input.instructions,
      signal: ctl.signal,
      onLog: (lvl, msg) => {
        log.push(`${lvl}: ${msg}`)
        this.log(lvl, msg)
      }
    })
    return {
      ok: Boolean(research),
      asked,
      sources: research?.sources.map((s) => ({ publisher: s.publisher, year: s.year, title: s.title, url: s.url, facts: s.facts.length })),
      queries: research?.queries,
      log
    }
  }

  private courseBenchRunning = false

  /**
   * Course grounding benchmark (dev harness only; bench/course-capture.ts). `capture` runs the app's
   * own grounding live, read-only, for each listed assignment and saves every page it saw;
   * `replay` runs the current grounding code offline over that capture and scores every assignment.
   * Runs in the background: progress and the scorecard go to the log ("[Bench]") and to
   * benchmark/course-capture/<course>/replay-*.json.
   */
  startCourseGroundingBench(input: {
    mode: 'capture' | 'replay'
    course: string
    assignments?: CapturedAssignment[]
    /** Use the AI ranker/navigator (the app's default); false = rules only, no model calls */
    ai?: boolean
    /** Add the grounding judge (portal/fallback/grounding-judge.ts) on top of the AI ranker/navigator */
    judge?: boolean
    /** Replay only these assignment ids */
    ids?: string[]
    /** Replay: share one store across assignments in list order (as the app does over a term) */
    sequential?: boolean
    /** Capture: 'item-acts' = only the saved after-click states of open-writing pages (no grounding run) */
    only?: 'item-acts'
    /**
     * A label added to the course's folder name (letters, digits, dashes): the capture goes to
     * `<course>--<label>` and leaves the course's own capture — which eval cases point at — untouched.
     */
    label?: string
    /** Capture: 'outline' = the course-first pass leaves the portal's connector out (the generic outline reader's walk is what is saved). */
    reader?: 'outline'
  }): { ok: boolean; error?: string; dir?: string } {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    const courseEntry = this.courseMap.list().find((c) => this.courseNameMatchesItem(c.name, input.course))
    if (!courseEntry?.courseUrl) return { ok: false, error: `no course home link saved for "${input.course}"` }
    const slug = courseEntry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const label = (input.label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const dir = join(app.getPath('userData'), 'benchmark', 'course-capture', label ? `${slug}--${label}` : slug)
    if (input.mode === 'capture' && !input.assignments?.length) return { ok: false, error: 'assignments are required to capture' }
    if (input.mode === 'replay' && !existsSync(join(dir, 'capture.json'))) return { ok: false, error: 'no capture for this course yet' }
    this.courseBenchRunning = true
    const judge = input.ai !== false && Boolean(input.judge)
    const run = input.mode === 'capture'
      ? this.captureCourseForBench(dir, courseEntry.name, courseEntry.courseUrl, input.assignments || [], input.ai !== false, judge, input.only, input.reader)
      : this.replayCourseGrounding(dir, input.ai !== false, input.ids, Boolean(input.sequential), judge)
    run
      .catch((err: unknown) => this.log('warn', `[Bench] ${input.mode} failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`))
      .finally(() => {
        this.courseBenchRunning = false
      })
    return { ok: true, dir }
  }

  /**
   * Dev only (dev-harness POST /bench/course-first; bench/course-first-probe.ts): the course-first
   * lookup run live and read-only for a list of assignments through the chosen browser, into a
   * throwaway course store, with the result saved under benchmark/course-first-live/ (private).
   * Tabs are never shown; nothing is clicked or typed; no model is asked.
   */
  startCourseFirstProbe(input: {
    course: string
    courseUrl?: string
    assignments?: CapturedAssignment[]
    /** 'outline': the portal's connector is left out, so the generic outline reader reads the course. */
    reader?: 'outline'
    /** Only look: the entries the outline reader would open, read and not clicked; no assignment is opened. */
    look?: boolean
  }): { ok: boolean; error?: string; out?: string } {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    // The course's home address: the one given (an eval case carries it), else the saved course map's
    const given = /^https:\/\//i.test(input.courseUrl || '') ? { name: input.course, courseUrl: input.courseUrl as string } : null
    const courseEntry = given ?? this.courseMap.list().find((c) => this.courseNameMatchesItem(c.name, input.course))
    if (!courseEntry?.courseUrl) return { ok: false, error: `no course home link saved for "${input.course}"` }
    const assignments = input.assignments || []
    if (!assignments.length && !input.look) return { ok: false, error: 'assignments are required' }
    const slug = courseEntry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const outDir = join(app.getPath('userData'), 'benchmark', 'course-first-live')
    const out = join(outDir, `${slug}${input.look ? '--outline-look' : input.reader === 'outline' ? '--outline' : ''}.json`)
    this.courseBenchRunning = true
    const run = async (): Promise<void> => {
      const ctl = new AbortController()
      const appStart = await this.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) throw new Error(appStart.error)
      const fromTab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!fromTab) throw new Error('no browser tab to open background tabs from')
      if (input.look) {
        // Read and not clicked: what the outline reader would open on this course
        const source = createOutlineSource({ browser: liveGroundingBrowser, tab: fromTab })
        const seen: string[] = []
        const look = await source.look(
          { courseUrl: courseEntry.courseUrl as string },
          { fetch: { get: async () => ({ ok: false, status: 0, mime: '', bytes: null, error: 'no connector' }) }, readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }), signal: ctl.signal, onLog: (_l, m) => void seen.push(String(m).slice(0, 200)) }
        )
        mkdirSync(outDir, { recursive: true, mode: 0o700 })
        writeFileSync(out, JSON.stringify({ course: courseEntry.name, at: new Date().toISOString(), look, log: seen }), { mode: 0o600 })
        this.log('success', `[Bench] Outline look saved: ${look ? `${look.entries.length} entr${look.entries.length === 1 ? 'y' : 'ies'} in the table of contents, ${look.groups.length} group(s), ${look.sections} headed unit(s)` : 'the course page could not be read'} (nothing clicked)`)
        return
      }
      const storeDir = mkdtempSync(join(tmpdir(), 'af-cf-probe-'))
      const cases: CourseFirstProbeCase[] = []
      try {
        const store = new CourseSnapshotStore(storeDir)
        this.log('info', `[Bench] Course-first probe: ${assignments.length} assignment(s) of ${courseEntry.name} (read-only, tabs never shown, ${appStart ? "the app's own browser" : "the student's browser"})`)
        for (const [i, a] of assignments.entries()) {
          const res = await runCourseFirstProbeCase({ browser: liveGroundingBrowser, fromTab, assignment: a, course: courseEntry.name, courseUrl: courseEntry.courseUrl as string, store, signal: ctl.signal, reader: input.reader })
          cases.push(res)
          const size = (res.packed || []).reduce((n, s) => n + s.chars, 0)
          this.log('info', `[Bench]   ${i + 1}/${assignments.length} ${res.outcome}: ${(res.packed || []).length} source(s), ${size} chars, ${(res.left || []).length} left (${Math.round(res.ms / 1000)}s)`)
          if (res.outcome === 'signed-out') break
        }
      } finally {
        rmSync(storeDir, { recursive: true, force: true })
        mkdirSync(outDir, { recursive: true, mode: 0o700 })
        writeFileSync(out, JSON.stringify({ course: courseEntry.name, transport: appStart ? 'app-browser' : 'student-browser', ...(input.reader ? { reader: input.reader } : {}), at: new Date().toISOString(), cases }), { mode: 0o600 })
      }
      this.log('success', `[Bench] Course-first probe saved: ${cases.filter((c) => c.outcome === 'ok').length}/${assignments.length} read`)
    }
    run()
      .catch((err: unknown) => this.log('warn', `[Bench] course-first probe failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`))
      .finally(() => {
        this.courseBenchRunning = false
      })
    return { ok: true, out }
  }

  /**
   * Dev-only, read-only: what each mapped course's own data says is due (the connector's `listDue`
   * through portal/mission/course-due.ts — no page opened, no model call), with the student's state
   * of each item as the portal gives it (done / exempt / open / unknown) and whether the checklist
   * would list it. The reference a sweep's checklist is compared with. Titles are cut short; the
   * file stays in the private data folder.
   */
  async listCoursesDue(): Promise<{
    ok: boolean
    error?: string
    out?: string
    courses?: Array<{
      course: string
      source: string
      nodes: number
      activities: number
      dated: number
      upcoming: number
      listed: number
      done: number
      exempt: number
      open: number
      unknown: number
      served: boolean
    }>
  }> {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    this.courseBenchRunning = true
    try {
      const ctl = new AbortController()
      const appStart = await this.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) return { ok: false, error: appStart.error }
      const tab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!tab) return { ok: false, error: 'no browser tab to read through' }
      const now = Date.now()
      const evidence: Record<string, Record<string, number>> = {}
      const detail: Array<{
        course: string
        source: string
        nodes: number
        activities: number
        served: boolean
        items: Array<{ kind: string; title: string; dueAt: string | null; hidden: boolean; state: string; canSubmit: boolean | null; closesAt: string | null; listed: boolean }>
      }> = []
      for (const c of this.courseMap.list()) {
        if (!c.enabled || !c.courseUrl) continue
        const source = courseSourceFor(c.courseUrl)
        if (!source) {
          detail.push({ course: c.name, source: 'none', nodes: 0, activities: 0, served: false, items: [] })
          continue
        }
        const dueCtx = this.courseDueContext(tab, c.courseUrl, ctl.signal)
        const due = await readClassDue(source, { name: c.name, courseUrl: c.courseUrl }, dueCtx, now)
        // The states compared with a second record of the student, where the portal keeps one
        const second = due.read.items && source.dueEvidence ? await source.dueEvidence({ name: c.name, courseUrl: c.courseUrl }, dueCtx, due.read.items).catch(() => null) : null
        if (second && due.read.items) {
          const has = new Set(second.withResult)
          const tally: Record<string, number> = {}
          for (const i of due.read.items.filter((x) => second.known.includes(x.id))) {
            const k = `${courseDueState(i)} · ${has.has(i.id) ? 'has a result' : 'no result'}`
            tally[k] = (tally[k] ?? 0) + 1
          }
          evidence[c.name] = tally
          this.log('info', `[Bench] ${c.name}: states against the student's own results — ${Object.entries(tally).map(([k, n]) => `${k}: ${n}`).join(' | ') || 'nothing to compare'}`)
        }
        detail.push({
          course: c.name,
          source: due.read.items ? source.id : `${source.id}: not read`,
          nodes: due.read.tree?.nodes.length ?? 0,
          activities: due.read.activities,
          served: due.served,
          items: (due.read.items ?? []).map((n) => ({
            kind: n.kind,
            title: n.title.slice(0, 60),
            dueAt: n.dueAt ?? null,
            hidden: Boolean(n.hidden),
            state: courseDueState(n),
            canSubmit: n.canSubmit ?? null,
            closesAt: n.closesAt ?? null,
            listed: isListedOnChecklist(n, now)
          }))
        })
      }
      const outDir = join(app.getPath('userData'), 'benchmark', 'course-first-live')
      const out = join(outDir, 'due-list.json')
      mkdirSync(outDir, { recursive: true, mode: 0o700 })
      writeFileSync(out, JSON.stringify({ at: new Date(now).toISOString(), courses: detail, evidence }, null, 1), { mode: 0o600 })
      const count = (items: (typeof detail)[number]['items'], state: string): number => items.filter((i) => i.state === state).length
      return {
        ok: true,
        out,
        courses: detail.map((d) => ({
          course: d.course,
          source: d.source,
          nodes: d.nodes,
          activities: d.activities,
          dated: d.items.filter((i) => i.dueAt).length,
          upcoming: d.items.filter((i) => i.dueAt && !i.hidden && Date.parse(i.dueAt) >= now).length,
          listed: d.items.filter((i) => i.listed).length,
          done: count(d.items, 'done'),
          exempt: count(d.items, 'exempt'),
          open: count(d.items, 'open'),
          unknown: count(d.items, 'unknown'),
          served: d.served
        }))
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    } finally {
      this.courseBenchRunning = false
    }
  }

  /** Reading one class's course data through the student's tab or session (GET only, no file read). */
  private courseDueContext(tab: BrowserTabTarget, courseUrl: string, signal: AbortSignal): CourseSourceContext {
    return {
      // The course's own site, wherever the tab is at the moment (session reads go by this origin)
      fetch: portalFetchForTab({ ...tab, url: courseUrl }, (js) => liveGroundingBrowser.read(tab, js), courseUrl),
      readDocument: async (bytes) => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: bytes.length }),
      signal,
      onLog: (level, msg) => this.log(level, `[Course data] ${msg}`)
    }
  }

  /** What one class's own data says is due (portal/mission/course-due.ts); null when no connector serves it. */
  private async readClassDueFor(tab: BrowserTabTarget, name: string, courseUrl: string, signal: AbortSignal): Promise<ClassDueResult | null> {
    const source = courseSourceFor(courseUrl)
    if (!source || signal.aborted) return null
    const due = await readClassDue(source, { name, courseUrl }, this.courseDueContext(tab, courseUrl, signal))
    this.log(
      'info',
      `[Course data] ${name}: ${
        due.read.items === null
          ? 'course data not read — its pages are read instead'
          : due.served
            ? `${due.listed.length} due of ${due.read.activities} activit${due.read.activities === 1 ? 'y' : 'ies'}`
            : 'no activities in the course data — its pages are read instead'
      }`
    )
    return due
  }

  /** The course-data part of the checklist for these classes: one annotation call for all of them. */
  private courseDuePlanFor(classes: ClassDueResult[], base: PortalMissionPlan, apiKey: string, model: string, signal: AbortSignal, label: string): Promise<PortalMissionPlan | null> {
    return courseDuePlan(
      classes,
      base,
      this.nextMissionId++,
      {
        apiKey,
        backupApiKey: this.getBackupKey(),
        model,
        signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec, `${label} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
        }
      },
      (level, msg) => this.log(level, `[Course data] ${msg}`)
    )
  }

  /** Scouted items that are a class's own self-tracking list (tree kind `checklist`) are not work. */
  private dropSelfTrackingFrom(plan: PortalMissionPlan, classes: ClassDueResult[]): void {
    const { items, dropped } = dropSelfTrackingItems(plan.items, classes.flatMap((c) => c.checklistAddresses))
    for (const d of dropped) {
      this.log('info', `[Course data] dropped "${d.title.slice(0, 60)}" (${d.course}): the class's own self-tracking list, not work to do`)
    }
    // The same for an activity the class's own data holds and does not list (done, closed, hidden)
    const settled = dropSettledItems(items, classes.filter((c) => c.served).flatMap((c) => c.settledAddresses))
    for (const d of settled.dropped) {
      this.log('info', `[Course data] dropped "${d.title.slice(0, 60)}" (${d.course}): the class's own data says it is done, closed or not open`)
    }
    plan.items = settled.items
  }

  /**
   * Dev-only, read-only: the SHAPE of what a GET on the portal's own site returns through the
   * signed-in tab — status, type, size, and for JSON the field names and list lengths. Never the
   * values. For working out what a portal's data interface offers before a connector reads it.
   */
  async portalGetShape(path: string): Promise<{ ok: boolean; error?: string; status?: number; mime?: string; bytes?: number; shape?: unknown }> {
    try {
      const ctl = new AbortController()
      const appStart = await this.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) return { ok: false, error: appStart.error }
      const tab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!tab) return { ok: false, error: 'no browser tab to read through' }
      const home = this.store.getSettings().portalHomeUrl || tab.url
      const url = new URL(path, new URL(home).origin)
      if (url.origin !== new URL(home).origin) return { ok: false, error: 'only the portal\'s own site' }
      const res = await portalFetchForTab(tab, (js) => liveGroundingBrowser.read(tab, js), home).get(url.toString(), ctl.signal)
      const shapeOf = (v: unknown, depth: number): unknown => {
        if (Array.isArray(v)) return { list: v.length, of: v.length && depth < 3 ? shapeOf(v[0], depth + 1) : null }
        if (v && typeof v === 'object') {
          if (depth >= 3) return 'object'
          const o: Record<string, unknown> = {}
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = x === null ? 'null' : typeof x === 'object' ? shapeOf(x, depth + 1) : typeof x
          return o
        }
        return v === null ? 'null' : typeof v
      }
      let shape: unknown = null
      if (res.bytes && /json/i.test(res.mime)) {
        try {
          shape = shapeOf(JSON.parse(res.bytes.toString('utf8').replace(/^while\(1\);/, '')), 0)
        } catch {
          shape = 'unparsed'
        }
      }
      return { ok: res.ok, status: res.status, mime: res.mime, bytes: res.bytes?.length ?? 0, shape }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    }
  }

  private benchAi(
    ai: boolean,
    judge = false
  ): { relevanceRanker?: RelevanceRanker; aiNavigator?: AiCourseNavigator; readScannedDocument?: ScannedDocumentReader; groundingJudge?: GroundingJudge } {
    const key = this.store.getApiKey().key
    if (!ai || !key) return {}
    return {
      relevanceRanker: createRelevanceRanker(key, this.getBackupKey()),
      aiNavigator: createAiCourseNavigator(key, this.getBackupKey()),
      readScannedDocument: createScannedDocumentReader(key, this.getBackupKey()),
      groundingJudge: judge ? createGroundingJudge(key, this.getBackupKey()) : undefined
    }
  }

  /** Bench mode label: pages are captured per mode; judged runs share the AI-mode capture's pages first. */
  private benchMode(ai: boolean, judge: boolean): 'rules' | 'ai' | 'judged' {
    return !ai ? 'rules' : judge ? 'judged' : 'ai'
  }

  private async captureCourseForBench(dir: string, course: string, courseUrl: string, assignments: CapturedAssignment[], ai: boolean, judge = false, only?: 'item-acts', reader?: 'outline'): Promise<void> {
    const serializePath = join(app.getAppPath(), 'scripts', 'page-corpus', 'capture-page.js')
    if (!existsSync(serializePath)) throw new Error('page serializer (scripts/page-corpus/capture-page.js) not found')
    const serializeJs = readFileSync(serializePath, 'utf8')
    // App-browser mode: the app's own tab on the portal (or a new one), never the student's browser
    const appStart = await this.appBrowserStart(new AbortController().signal, 'Bench')
    if (appStart && 'error' in appStart) throw new Error(appStart.error)
    const fromTab = appStart ? appStart.tab : await detectActiveBrowserTab()
    if (!fromTab) throw new Error('no Chrome window to open background tabs in')
    const capture = new CourseCaptureStore(dir, { course, courseUrl, assignments })
    const browser = createRecordingBrowser(liveGroundingBrowser, capture, serializeJs, (m) => this.log('warn', `[Bench] ${m}`))
    const ctl = new AbortController()
    this.log('info', `[Bench] Capturing ${assignments.length} assignment(s) of ${course} (read-only, background tabs${only === 'item-acts' ? ', editor states only' : ''})`)
    for (const [i, a] of assignments.entries()) {
      this.log('info', `[Bench] ${i + 1}/${assignments.length} "${a.title.slice(0, 70)}"`)
      const mode = this.benchMode(ai, judge)
      capture.scope = `${mode}:${a.id}`
      if (only === 'item-acts') {
        await this.captureItemActs({ capture, browser, fromTab, a, serializeJs, signal: ctl.signal, ai })
        capture.save()
        continue
      }
      const res = await runGroundingCase({
        browser,
        fromTab,
        assignment: a,
        course,
        courseUrl,
        store: new CourseContextStore({ filePath: null }),
        signal: ctl.signal,
        otherAssignmentTitles: assignments.map((x) => x.title),
        ...this.benchAi(ai, judge)
      }).catch((err: unknown) => {
        this.log('warn', `[Bench] "${a.title.slice(0, 60)}" failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`)
        return null
      })
      if (res?.signedOut) {
        capture.dropScope(capture.scope)
        capture.save()
        this.log('warn', '[Bench] Signed out of the portal (its sign-in page came back) — capture stopped, nothing from this run kept. Sign in and run it again.')
        return
      }
      if (res) {
        capture.index.live = capture.index.live ?? {}
        capture.index.live[mode] = { ...(capture.index.live[mode] ?? {}), [a.id]: { verdict: res.verdict, sources: res.sources.map((s) => s.title), log: res.log } }
        this.log('info', `[Bench]   live (${mode}): ${res.verdict} — ${res.reasons.join('; ')} (${res.sources.length} source(s), ${Math.round(res.ms / 1000)}s)`)
      }
      capture.save()
      // The course-first lookup reads pages the click-navigation above never visits (an outside page
      // the assignment's unit links to; on a portal with no connector, the walk through the
      // course's table of contents — outline-source.ts). Run it once through the same recording
      // browser, read-only and with no model, so a replay finds those pages and clicks too
      if (/^https?:\/\//i.test(courseUrl)) {
        const storeDir = mkdtempSync(join(tmpdir(), 'af-cf-capture-'))
        try {
          const cf = await runCourseFirstProbeCase({ browser, fromTab, assignment: a, course, courseUrl, store: new CourseSnapshotStore(storeDir), signal: ctl.signal, reader })
          this.log('info', `[Bench]   course-first: ${cf.outcome} — ${(cf.packed || []).length} source(s) (its pages saved)`)
        } catch (err: unknown) {
          this.log('warn', `[Bench]   course-first pass failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`)
        } finally {
          rmSync(storeDir, { recursive: true, force: true })
        }
        capture.save()
      }
      // Open writing: also save the page after the product's own reveal click (eval item tab)
      await this.captureItemActs({ capture, browser, fromTab, a, serializeJs, signal: ctl.signal, ai })
      capture.save()
    }
    capture.save()
    this.log('success', `[Bench] Capture saved: ${Object.keys(capture.index.pages).length} page state(s), ${Object.keys(capture.index.fetchInTab).length + Object.keys(capture.index.fetchPublic).length} document(s)`)
  }

  /**
   * Item acts (bench/course-capture.ts; docs/quality/process.md §0) for one assignment, live. Only
   * for a page the product treats as open writing (`detectOpenWritingTask` on its own read of the
   * page and the item's hand-in, as the product calls it). In a background tab it runs the PRODUCT's
   * own `revealWritingEditor`, so exactly the control the product would click in Review First is
   * clicked: before the click the control must be reveal-class (`classifyControl`) and allowed by the
   * Review First gate (`gateControlClick`), else nothing is clicked and the capture stops. When no
   * word rule knows a compose control and the request has `ai: true`, it asks the task chooser as the
   * product does (bench/item-act-chooser.ts): Review First gate, never a persisting control, judged
   * by outcome; the saved act is marked `by: 'task-chooser'`. After the click the page (frames
   * included) is saved as an item act. Nothing is ever typed. If no editor appears in the
   * background, the tab is brought to the front once, the reveal is retried once, and the tab the
   * student had active is restored. A tab that stays open after closing (a page pop-up asked first)
   * is left as it is — never answered (browser/page-dialog.ts) — and reported.
   */
  private async captureItemActs(p: {
    capture: CourseCaptureStore
    browser: GroundingBrowser
    fromTab: BrowserTabTarget
    a: CapturedAssignment
    serializeJs: string
    signal: AbortSignal
    /** Ask the task chooser when no word rule knows a compose control (the capture request's `ai`) */
    ai: boolean
  }): Promise<void> {
    const { capture, a, signal } = p
    let clicks = 0
    let saved = false
    let leftOpen = 0
    let chooserNote = ''
    const chooserKey = p.ai ? this.store.getApiKey().key : ''
    const attempt = async (inFront: boolean): Promise<'revealed' | 'not-writing' | 'has-editor' | 'no-control' | 'gate-stop' | 'not-found' | 'no-tab'> => {
      const tab = await p.browser.open(p.fromTab, a.url, signal, 30_000)
      if (!tab) return 'no-tab'
      const opened: BrowserTabTarget[] = [tab]
      let tabNow: BrowserTabTarget = tab
      try {
        if (inFront) await bringBrowserTabToFront(tab)
        const snap = await recaptureBrowserDomSnapshot(tab)
        const task = detectOpenWritingTask({ title: a.title, itemType: a.itemType, pageText: snap?.documentText, handIn: a.handIn })
        if (!task.isWriting) return 'not-writing'
        // The product reveals only when no editor is on the page yet
        if (snap && findWritingEditor(snap.fields)) return 'has-editor'
        let lastMap: Awaited<ReturnType<typeof captureBrowserUniversalActionMap>> = null
        let gateStop = false
        let clicked: ItemActControl | null = null
        let by: ItemAct['by']
        const describe = async (id: string): Promise<ItemActControl | null> => {
          let d: { found?: boolean; label?: string; role?: string; tag?: string } = {}
          try {
            d = JSON.parse((await executeInLockedTab(tabNow, buildDescribeNavControlScript(id))) || '{}')
          } catch {
            d = {}
          }
          return d.found && d.label ? { label: d.label, ...(d.role ? { role: d.role } : {}), ...(d.tag ? { tag: d.tag } : {}) } : null
        }
        const clickNow = async (id: string, control: ItemActControl): Promise<{ ok: boolean }> => {
          const c = await clickAndFollowNewTab(tabNow, id, signal)
          if (c.ok) {
            clicks += 1
            clicked = control
            if (c.openedNewTab) opened.push(c.target)
            tabNow = c.target
          }
          return c
        }
        const rev = await revealWritingEditor({
          captureActionMap: async () => (lastMap = await captureBrowserUniversalActionMap(tabNow)),
          click: async (id) => {
            const el = lastMap?.elements.find((e) => e.id === id)
            const desc = navControlDescription(el)
            if (!el || classifyControl(desc).effect !== 'reveal' || !gateControlClick(desc, 'fill-and-review').allowed) {
              gateStop = true
              return { ok: false }
            }
            const control = await describe(id)
            if (!control) {
              gateStop = true
              return { ok: false }
            }
            return clickNow(id, control)
          },
          recapture: () => recaptureBrowserDomSnapshot(tabNow),
          wait: (ms) => delay(ms, signal),
          signal
        })
        if (gateStop) return 'gate-stop'
        let revealed = rev.outcome === 'revealed'
        if (rev.outcome === 'no-reveal-control') {
          // No word rule knows a compose control: the product asks the task chooser (only with `ai`)
          const settings = this.store.getSettings()
          const res = await openEditorByChooserForCapture({
            ai: Boolean(chooserKey),
            task,
            before: snap?.fields ?? [],
            captureActionMap: () => captureBrowserUniversalActionMap(tabNow),
            decide: ({ actionMap, goal, unansweredCount }) =>
              decideUniversalTaskStep({
                apiKey: chooserKey,
                backupApiKey: this.getBackupKey(),
                model: settings.model,
                actionMap,
                taskTitle: `${capture.index.course} — ${a.title}`,
                completionMode: 'fill-and-review',
                stage: 'before-solve',
                unansweredCount,
                goal,
                signal
              }),
            describe,
            click: clickNow,
            recapture: () => recaptureBrowserDomSnapshot(tabNow),
            wait: (ms) => delay(ms, signal),
            signal
          })
          chooserNote = ` — ${res.reason}`
          if (res.outcome === 'not-asked' || res.outcome === 'no-pick') return 'no-control'
          if (res.outcome === 'gate-stop') return 'gate-stop'
          if (res.outcome === 'click-failed') return 'not-found'
          by = 'task-chooser'
          revealed = res.outcome === 'opened'
          if (!revealed) return 'not-found'
        }
        const control = clicked as ItemActControl | null
        if (control) {
          // A rich-text editor keeps loading after its first field shows (a plain box is swapped for
          // the editor frame, whose container stays hidden until it is ready). Save the state only
          // once the page's fields have stopped changing, or the replay holds a half-loaded editor.
          let lastSig = ''
          let stable = 0
          let editorReady = false
          for (let i = 0; i < 12 && stable < 2 && !signal.aborted; i += 1) {
            await delay(900, signal)
            const s = await recaptureBrowserDomSnapshot(tabNow)
            const sig = (s?.fields ?? []).map((f) => `${f.kind}:${f.label ?? ''}`).join('|')
            stable = sig === lastSig ? stable + 1 : 0
            lastSig = sig
            editorReady = Boolean(s && findWritingEditor(s.fields))
          }
          // Some editors finish loading only in a visible tab (the product shows the tab for a writing
          // task). No editor among the settled fields = not captured: the caller retries in front.
          this.log('info', `[Bench]   item acts: settled fields — ${lastSig.slice(0, 160) || 'none'}`)
          if (!editorReady) return 'not-found'
          const raw = await executeInLockedTab(tabNow, p.serializeJs).catch(() => '')
          // Keyed by the address the student's tab showed and the one the checklist links to
          const keys = [...new Set([tab.url, a.url])]
          for (const k of keys) if (raw && capture.putItemAct(k, control, raw, undefined, by)) saved = true
        }
        return revealed ? 'revealed' : 'not-found'
      } finally {
        for (const t of opened.reverse()) {
          await p.browser.close(t).catch(() => undefined)
          const still = await listBrowserWindowTabs(t.appName, t.engine, t.windowId).catch(() => [] as BrowserTabTarget[])
          if (still.some((x) => String(x.tabId) === String(t.tabId))) leftOpen += 1
        }
      }
    }
    let outcome = await attempt(false)
    let inFront = false
    if (outcome === 'not-found' && !signal.aborted) {
      inFront = true
      outcome = await attempt(true)
      await bringBrowserTabToFront(p.fromTab).catch(() => 'unknown')
    }
    const WHAT: Record<typeof outcome, string> = {
      revealed: `editor captured: yes${inFront ? ' (tab in front)' : ''}`,
      'not-writing': 'not open writing — skipped',
      'has-editor': 'editor already on the page — nothing to click',
      'no-control': 'editor captured: no (no compose / new-post control)',
      'gate-stop': 'editor captured: no (the control is not one the capture may click in Review First — stopped, nothing clicked)',
      'no-tab': 'editor captured: no (page did not open)',
      'not-found': 'editor captured: no (no editor appeared)'
    }
    const what = `${WHAT[outcome]}${outcome === 'not-writing' || outcome === 'has-editor' ? '' : chooserNote}`
    this.log(outcome === 'revealed' || outcome === 'not-writing' || outcome === 'has-editor' ? 'info' : 'warn', `[Bench]   item acts: ${what}; ${clicks} click(s)${saved ? ', state saved' : ''}`)
    if (leftOpen) {
      this.log('warn', `[Bench]   ${leftOpen} capture tab(s) stayed open — the page may be asking before it closes (a pop-up). AutoFill never answers it: close that tab yourself.`)
    }
  }

  private async replayCourseGrounding(dir: string, ai: boolean, ids: string[] | undefined, sequential: boolean, judge = false): Promise<void> {
    const capture = new CourseCaptureStore(dir)
    const { course, courseUrl } = capture.index
    const cases = capture.index.assignments.filter((a) => !ids?.length || ids.includes(a.id))
    const ctl = new AbortController()
    const shared = sequential ? new CourseContextStore({ filePath: null }) : null
    const results: Array<GroundingCaseResult & { misses: ReplayMiss[]; live: { verdict: string; sources: string[] } | null; sameAsLive: boolean | null }> = []
    const mode = this.benchMode(ai, judge)
    const otherAssignmentTitles = capture.index.assignments.map((x) => x.title)
    this.log('info', `[Bench] Replaying grounding for ${cases.length} assignment(s) of ${course} offline (${mode === 'judged' ? 'AI ranking + grounding judge' : ai ? 'with AI ranking' : 'rules only'}${sequential ? ', shared store' : ''})`)
    clearReplayServing()
    for (const a of cases) {
      const misses: ReplayMiss[] = []
      // A judged run replays its own captured path; without one, the AI run's pages are the closest
      capture.scope = `${mode === 'judged' && !capture.index.live?.judged ? 'ai' : mode}:${a.id}`
      const browser = createReplayBrowser({ store: capture, makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
      try {
        const res = await runGroundingCase({
          browser,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: courseUrl, title: '' },
          assignment: a,
          course,
          courseUrl,
          store: shared ?? new CourseContextStore({ filePath: null }),
          signal: ctl.signal,
          otherAssignmentTitles,
          ...this.benchAi(ai, judge)
        })
        const live = capture.index.live?.[mode]?.[a.id]
        const sameAsLive = live ? live.sources.join('|') === res.sources.map((s) => s.title).join('|') : null
        results.push({ ...res, misses, live: live ?? null, sameAsLive })
        const src = res.sources.map((s) => `"${s.title.slice(0, 40)}"${s.noise ? ` [${s.noise}]` : s.admin ? ' [admin]' : ''}`).join(', ') || '—'
        const judged = res.judge ? ` | judge: ${res.judge.enough ? 'enough' : `missing ${res.judge.lookFor.map((x) => `"${x.slice(0, 40)}"`).join(', ') || '?'}`} (${res.judge.calls} call(s), ${res.judge.lookups} lookup(s))` : ''
        this.log(res.verdict === 'FAIL' ? 'warn' : 'info', `[Bench] ${res.verdict.padEnd(4)} ${a.title.slice(0, 60)} — ${res.reasons.join('; ')} | writer got: ${src}${judged}${misses.length ? ` | ${misses.filter((m) => m.kind !== 'page-approx').length} not captured, ${misses.filter((m) => m.kind === 'page-approx').length} approx` : ''}${sameAsLive === null ? '' : sameAsLive ? ' | = live' : ` | live was ${live?.verdict}: ${live?.sources.map((t) => `"${t.slice(0, 30)}"`).join(', ') || '—'}`}`)
      } finally {
        browser.closeAll()
        clearReplayServing()
      }
    }
    const tally = (v: string): number => results.filter((r) => r.verdict === v).length
    const out = join(dir, `replay-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    writeFileSync(out, JSON.stringify({ ai, judge, mode, sequential, results }, null, 2), { mode: 0o600 })
    const noise = results.reduce((n, r) => n + r.sources.filter((s) => s.noise).length, 0)
    const sent = results.reduce((n, r) => n + r.sources.length, 0)
    const compared = results.filter((r) => r.sameAsLive !== null)
    const fidelity = compared.length ? ` · replay = live on ${compared.filter((r) => r.sameAsLive).length}/${compared.length}` : ''
    this.log('success', `[Bench] Grounding replay (${mode}): ${tally('PASS')} PASS · ${tally('WARN')} WARN · ${tally('FAIL')} FAIL of ${results.length} · noise ${noise}/${sent} source(s) sent · ${results.reduce((n, r) => n + r.misses.filter((m) => m.kind !== 'page-approx').length, 0)} uncaptured${fidelity} — details in ${out.split('/').slice(-2).join('/')}`)
  }

  /**
   * Benchmark baseline (roadmap M3, dev harness only): what a student gets by pasting the assignment
   * into a chatbot — the same model the app uses, no course material, no checks, no voice. Runs on
   * the app's own key; the key never leaves the main process.
   */
  async runBenchmarkBaseline(input: {
    prompt: string
    taskRole?: 'solve-turbo' | 'deliverable'
  }): Promise<{ ok: boolean; text?: string; model?: string; error?: string }> {
    const key = this.store.getApiKey().key
    if (!key) return { ok: false, error: 'No API key saved in the app' }
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 180_000)
    try {
      const res = await withRateLimitPause(
        () =>
          generateStructuredJson({
            apiKey: key,
            backupApiKey: this.getBackupKey(),
            tier: 'turbo',
            taskRole: input.taskRole || 'solve-turbo',
            systemInstruction:
              'You are a helpful assistant. Do exactly what the user asks. Reply with JSON only: {"answer": "<your complete response, as you would write it in a chat>"}.',
            promptText: input.prompt,
            maxOutputTokens: 8192,
            signal: ctl.signal
          }),
        ctl.signal
      )
      let text = res.text
      try {
        const parsed = JSON.parse(res.text) as { answer?: unknown }
        if (typeof parsed.answer === 'string') text = parsed.answer
      } catch {
        // keep the raw text
      }
      return { ok: true, text, model: res.model }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    } finally {
      clearTimeout(timer)
    }
  }

  async analyzeVoice(): Promise<{ ok: boolean; state: AutoFillState; error?: string }> {
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        state: this.getState(),
        error: 'Add an API key under Settings → Advanced first to generate your Voice Blueprint.'
      }
    }
    const settings = this.store.getSettings()
    const profile = this.voiceStore.getProfile()
    try {
      const { summary, avoidWords } = await analyzeVoiceProfile({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        samples: profile.samples,
        metrics: profile.metrics
      })
      this.voiceStore.saveAnalysis(summary, avoidWords)
      return { ok: true, state: this.getState() }
    } catch (error) {
      return {
        ok: false,
        state: this.getState(),
        error: error instanceof Error ? error.message : 'Could not analyze writing voice.'
      }
    }
  }

  async testVoice(prompt: string): Promise<WritingVoiceTestResult> {
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        error: 'Add an API key under Settings → Advanced first to preview your writing voice.'
      }
    }
    const settings = this.store.getSettings()
    const profile = this.voiceStore.getProfile()
    try {
      return await testWritingVoice({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        profile,
        prompt
      })
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not generate preview.'
      }
    }
  }

  openPortalUrl(url: string): void {
    if (!/^https?:\/\//i.test(url)) return
    void shell.openExternal(url)
  }

  /** The tab the last task worked in, for the dev harness (null before any task ran). */
  getLastTaskTab(): BrowserTabTarget | null {
    return this.lastTaskTab
  }

  openLocalPath(filePath: string): void {
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(filePath)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return
    }
    void shell.openPath(resolved).then((errStr) => {
      if (errStr) this.log('warn', `Could not open "${resolved}": ${errStr}`)
    })
  }

  /**
   * In-app Refine: rebuild an already-generated deliverable in place from a 1-line tweak,
   * reusing the grounded course materials saved in its .blueprint.json. No tab switching,
   * no copy-pasting, no re-grounding — the whole point is to beat ChatGPT's back-and-forth.
   */
  async refineDeliverable(input: RefineDeliverableInput): Promise<RefineDeliverableResult> {
    if (this.run) {
      return { ok: false, error: 'Another task is currently running — stop or wait for it first.' }
    }
    const folderPath = (input.folderPath || '').trim()
    if (!folderPath) {
      return { ok: false, error: 'No deliverable folder to refine.' }
    }
    // Same allow-list guard as openLocalPath: never write outside the deliverables root.
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(folderPath)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return { ok: false, error: 'That folder is outside the AutoFill Deliverables directory.' }
    }
    const refinementPrompt = (input.refinementPrompt || '').trim()
    if (!refinementPrompt) {
      return { ok: false, error: 'Type a one-line tweak describing what to change.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        error: 'Add an API key under Settings → Advanced first to refine deliverables.'
      }
    }
    const settings = this.store.getSettings()
    const refineStarted = Date.now()
    const countBlueprintWords = (folder: string): number => {
      const stored = loadStoredBlueprint(folder)?.blueprint
      if (!stored) return 0
      const parts: string[] = []
      for (const sec of stored.sections || []) {
        if (sec.heading) parts.push(sec.heading)
        if (Array.isArray(sec.paragraphs)) parts.push(...sec.paragraphs)
      }
      for (const sl of stored.slides || []) {
        if (sl.heading) parts.push(sl.heading)
        if (Array.isArray(sl.bullets)) parts.push(...sl.bullets)
        if (sl.speakerNotes) parts.push(sl.speakerNotes)
      }
      return parts.join(' ').trim().split(/\s+/).filter(Boolean).length
    }
    const wordsBefore = countBlueprintWords(resolved)
    const ac = new AbortController()
    this.run = ac
    this.registerAbortKey()
    this.setStatus('thinking')
    this.emitHud('Refining deliverable…', 'working')
    this.emitOverlay(
      'solving',
      'Refining deliverable',
      'Rebuilding files in place from your tweak…',
      0,
      1,
      true
    )
    let refineReceipt: { changeReceipt: string; canUndo: boolean; guardNote?: string } | undefined
    try {
      const summary = await refineDeliverableFromFeedback({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        folderPath: resolved,
        course: (input.course || '').trim(),
        assignmentTitle: (input.assignmentTitle || '').trim() || 'Assignment Deliverable',
        refinementPrompt,
        critiqueTags: Array.isArray(input.critiqueTags) ? input.critiqueTags : undefined,
        courseSources:
          input.groundedSources && input.groundedSources.length > 0
            ? input.groundedSources
            : undefined,
        writingVoice: this.voiceStore.getProfile(),
        saveUndoBackup: true,
        onReceipt: (r) => {
          refineReceipt = r
        },
        signal: ac.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec,
            `Resuming in ${formatWaitDuration(sec)}…`,
            this.aiPauseReason(),
            0,
            1,
            true
          )
        }
      })
      if (ac.signal.aborted) {
        return { ok: false, error: 'Stopped refining deliverable.' }
      }
      this.logDeliverableIntegrity(summary.folderPath)
      // Preserve the grounded-sources badge if the refine pass didn't re-attach it.
      if (input.groundedSources && input.groundedSources.length > 0 && !summary.groundedSources) {
        summary.groundedSources = input.groundedSources
      }
      this.applyRefinedDeliverable(resolved, summary)
      const wordsAfter = countBlueprintWords(resolved)
      const lengthDeltaRatio = wordsBefore > 0 && wordsAfter > 0 ? wordsAfter / wordsBefore : undefined
      const round = (this.refineRoundsByFolder.get(resolved) ?? 0) + 1
      this.refineRoundsByFolder.set(resolved, round)
      const critiqueTags = Array.isArray(input.critiqueTags) ? input.critiqueTags : []
      if (critiqueTags.length > 0) {
        const biasResult = this.voiceStore.recordCritiqueTags(
          input.taskType || summary.kind || 'paper',
          resolved,
          critiqueTags
        )
        if (biasResult.newlyApplied.length > 0) {
          this.log(
            'info',
            `[Voice] Auto-learned style preference from repeat feedback: ${biasResult.newlyApplied.join(' · ')}`
          )
        }
      }
      if (settings.engagementLogEnabled) {
        const profile = this.voiceStore.getProfile()
        this.engagementLog.append(true, {
          installId: this.store.getRotatingEngagementInstallId(),
          taskType: input.taskType || summary.kind || 'other',
          autonomyMode: 'refine',
          voiceSource: this.voiceSourceForEngagement(),
          styleVector: profile.styleVector,
          critiqueTags,
          freeTextUsed: Boolean(refinementPrompt),
          revisionRound: round,
          lengthDeltaRatio,
          acceptedWithoutFurtherEdit: false,
          resolutionStrategy: 'refine-in-place',
          resolutionSuccess: true,
          timeToSettleMs: Date.now() - refineStarted
        })
      }
      const labels = summary.files.map((f) => f.label).join(' + ')
      this.log(
        'success',
        `[Refine] Rebuilt deliverable (${labels || summary.kind}) in place → ${summary.folderPath}${refineReceipt?.changeReceipt ? ` · ${refineReceipt.changeReceipt}` : ''}`
      )
      this.emitHud('Deliverable refined', 'success', 4000)
      this.emitOverlay(
        'done',
        'Deliverable refined',
        refineReceipt?.changeReceipt || labels || 'Files updated in place',
        summary.files.length,
        summary.files.length,
        false,
        4500
      )
      return {
        ok: true,
        summary,
        changeReceipt: refineReceipt?.changeReceipt,
        canUndo: refineReceipt?.canUndo,
        guardNote: refineReceipt?.guardNote
      }
    } catch (error) {
      if (ac.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, error: 'Stopped refining deliverable.' }
      }
      const message = error instanceof Error ? error.message : 'Could not refine deliverable.'
      this.emitHud('Refine failed', 'warn', 4000)
      this.emitOverlay('error', 'Refine failed', message, 0, 1, false, 4500)
      this.log('error', `[Refine] ${message}`)
      return { ok: false, error: message }
    } finally {
      this.unregisterAbortKey()
      if (this.run === ac) this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /** Patch the refined summary back into the quick-fill record and any matching mission item (incl. item.result). */
  private applyRefinedDeliverable(folderPath: string, summary: PortalDeliverableSummary): void {
    const norm = resolve(folderPath)
    if (
      this.lastDeliverable &&
      resolve(this.lastDeliverable.summary.folderPath) === norm
    ) {
      this.lastDeliverable = { ...this.lastDeliverable, summary }
    }
    let missionChanged = false
    if (this.mission) {
      for (const item of this.mission.items) {
        const matchDeliverable = item.deliverable && resolve(item.deliverable.folderPath) === norm
        const matchResult = item.result?.folderPath && resolve(item.result.folderPath) === norm
        if (matchDeliverable || matchResult) {
          item.deliverable = summary
          if (item.result) {
            item.result = {
              ...item.result,
              folderPath: summary.folderPath,
              files: summary.files
            }
          }
          missionChanged = true
        }
      }
    }
    if (missionChanged) this.broadcastMission()
  }

  /** Restores the previous deliverable version backed up right before Refine. */
  async undoRefineDeliverable(folderPath: string): Promise<UndoRefineDeliverableResult> {
    if (this.run) {
      return { ok: false, error: 'Wait for the current task to finish first.' }
    }
    const trimmed = (folderPath || '').trim()
    if (!trimmed) return { ok: false, error: 'No deliverable folder to restore.' }
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(trimmed)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return { ok: false, error: 'That folder is outside the AutoFill Deliverables directory.' }
    }
    const restored = restoreDeliverableUndoSnapshot(resolved)
    if (!restored) {
      return { ok: false, error: 'No earlier version is saved to undo.' }
    }
    this.applyRefinedDeliverable(resolved, restored)
    this.log('info', `[Refine] Restored previous deliverable version → ${resolved}`)
    return { ok: true, summary: restored }
  }

  /** Targeted in-place revision for a finished discussion post or open-writing draft. */
  async refineWritingDraft(input: RefineWritingDraftInput): Promise<RefineWritingDraftResult> {
    if (this.run) {
      return { ok: false, error: 'Another task is currently running — stop or wait for it first.' }
    }
    const itemId = (input.itemId || '').trim()
    const refinementPrompt = (input.refinementPrompt || '').trim()
    if (!itemId || !refinementPrompt) {
      return { ok: false, error: 'Pick a quick fix or type what you want changed.' }
    }
    const item = this.mission?.items.find((i) => i.id === itemId)
    const existing = item?.result?.written
    if (!item || !item.result || !existing || existing.length === 0) {
      return { ok: false, error: 'No drafted text found for this task.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.store.getSettings()
    const refineStarted = Date.now()
    const wordsBefore = countWrittenWords(existing)
    const ac = new AbortController()
    this.run = ac
    this.registerAbortKey()
    this.setStatus('thinking')
    this.emitHud('Revising draft…', 'working')
    this.emitOverlay('solving', 'Revising draft', 'Applying your fix…', 0, 1, true)
    try {
      const courseSnippets = this.courseContextStore.listForCourse(item.course || '')
      const courseContextBlock = courseSnippets
        .slice(0, 6)
        .map((s) => `### ${s.title}\n${s.excerpt.slice(0, 2_500)}`)
        .join('\n\n')

      const guarded = await refineWritingDraftText({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        course: item.course || '',
        title: item.title,
        existing,
        refinementPrompt,
        critiqueTags: Array.isArray(input.critiqueTags) ? input.critiqueTags : undefined,
        courseContextBlock: courseContextBlock || undefined,
        writingVoice: this.voiceStore.getProfile(),
        signal: ac.signal
      })
      if (ac.signal.aborted) {
        return { ok: false, error: 'Stopped revising draft.' }
      }

      // Backup current text + any saved .md draft files for 1-click Undo
      const fileBackups: Array<{ path: string; content: string }> = []
      const allowedRoot = resolve(deliverablesRoot())
      for (const f of item.result.files || []) {
        if (!f.path.endsWith('.md')) continue
        const p = resolve(f.path)
        if (!p.startsWith(`${allowedRoot}/`) && !p.startsWith(`${allowedRoot}\\`)) continue
        try {
          if (existsSync(p)) {
            fileBackups.push({ path: p, content: readFileSync(p, 'utf8') })
          }
        } catch {
          // Best effort
        }
      }
      this.writingUndoSnapshots.set(item.id, {
        written: existing.map((w) => ({ ...w })),
        draftStart: item.result.draftStart,
        fileBackups
      })

      // Update task result & any saved .md draft file in place
      item.result = {
        ...item.result,
        written: guarded.written,
        draftStart: (guarded.written[guarded.written.length - 1]?.text || guarded.written[0]?.text || '').slice(0, 240)
      }
      if (fileBackups.length > 0) {
        const mdBody = [
          `# ${item.title}`,
          '',
          ...guarded.written.flatMap((w) => [w.label ? `## ${w.label}` : '', w.text, ''])
        ]
          .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
          .join('\n')
        try {
          writeFileSync(fileBackups[0].path, mdBody, 'utf8')
        } catch {
          // Best effort
        }
      }
      this.broadcastMission()

      const wordsAfter = countWrittenWords(guarded.written)
      const lengthDeltaRatio = wordsBefore > 0 && wordsAfter > 0 ? wordsAfter / wordsBefore : undefined
      const critiqueTags = Array.isArray(input.critiqueTags) ? input.critiqueTags : []
      if (critiqueTags.length > 0) {
        const biasResult = this.voiceStore.recordCritiqueTags(
          item.itemType || 'discussion',
          item.id,
          critiqueTags
        )
        if (biasResult.newlyApplied.length > 0) {
          this.log(
            'info',
            `[Voice] Auto-learned style preference from repeat feedback: ${biasResult.newlyApplied.join(' · ')}`
          )
        }
      }
      if (settings.engagementLogEnabled) {
        const profile = this.voiceStore.getProfile()
        this.engagementLog.append(true, {
          installId: this.store.getRotatingEngagementInstallId(),
          taskType: 'discussion',
          autonomyMode: 'refine',
          voiceSource: this.voiceSourceForEngagement(),
          styleVector: profile.styleVector,
          critiqueTags,
          freeTextUsed: Boolean(refinementPrompt),
          revisionRound: 1,
          lengthDeltaRatio,
          acceptedWithoutFurtherEdit: false,
          resolutionStrategy: 'refine-in-place',
          resolutionSuccess: true,
          timeToSettleMs: Date.now() - refineStarted
        })
      }

      this.log('success', `[Refine] Updated draft for "${item.title}" · ${guarded.changeReceipt}`)
      this.emitHud('Draft updated', 'success', 3500)
      this.emitOverlay('done', 'Draft updated', guarded.changeReceipt, 1, 1, false, 4000)
      return {
        ok: true,
        mission: this.mission ? { ...this.mission, items: this.mission.items.map((i) => ({ ...i })) } : null,
        changeReceipt: guarded.changeReceipt,
        canUndo: true,
        guardNote: guarded.guardNote
      }
    } catch (error) {
      if (ac.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, error: 'Stopped revising draft.' }
      }
      const message = error instanceof Error ? error.message : 'Could not revise draft.'
      this.emitHud('Revision failed', 'warn', 3500)
      this.emitOverlay('error', 'Revision failed', message, 0, 1, false, 4000)
      this.log('error', `[Refine] ${message}`)
      return { ok: false, error: message }
    } finally {
      this.unregisterAbortKey()
      if (this.run === ac) this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /** Restores the previous text of an open-writing / discussion draft before its last Refine. */
  async undoRefineWritingDraft(itemId: string): Promise<RefineWritingDraftResult> {
    const snap = this.writingUndoSnapshots.get(itemId)
    const item = this.mission?.items.find((i) => i.id === itemId)
    if (!snap || !item || !item.result) {
      return { ok: false, error: 'No earlier draft is saved to undo.' }
    }
    item.result = {
      ...item.result,
      written: snap.written,
      draftStart: snap.draftStart
    }
    for (const fb of snap.fileBackups) {
      try {
        writeFileSync(fb.path, fb.content, 'utf8')
      } catch {
        // Best effort
      }
    }
    this.writingUndoSnapshots.delete(itemId)
    this.broadcastMission()
    this.log('info', `[Refine] Restored previous draft for "${item.title}"`)
    return {
      ok: true,
      mission: this.mission ? { ...this.mission, items: this.mission.items.map((i) => ({ ...i })) } : null,
      changeReceipt: 'Restored previous draft.',
      canUndo: false
    }
  }

  // ---------------------------------------------------------------------------
  // Portal Autopilot — Scout, Mission Queue & Autonomous Multi-Step Runner
  // ---------------------------------------------------------------------------

  private loadPersistedMission(): void {
    const loaded = this.missionStore.load()
    if (!loaded) return
    this.mission = loaded.mission
    this.nextMissionId = loaded.nextMissionId
    for (const i of loaded.mission.items) this.modeKnownItemIds.add(i.id)
  }

  private persistMission(): void {
    this.missionStore.save(this.mission)
  }

  private broadcastMission(): void {
    // Work found after the student chose how far the app goes starts in that mode (Settings)
    if (this.mission) {
      applyDefaultCompletionMode(this.mission.items, this.modeKnownItemIds, () => this.store.getSettings().defaultCompletionMode)
    }
    this.persistMission()
    const payload = this.mission
      ? { ...this.mission, items: this.mission.items.map((i) => ({ ...i })) }
      : null
    this.window.send(AUTOFILL_CHANNELS.PORTAL_MISSION, payload)
    this.overlay.setAttention(this.attentionItems())
  }

  /**
   * Checklist items that wait on the student, for the status bar (problem states, plan C9): a class
   * that could not be checked, a task that needs its question, a tab frozen by a pop-up.
   */
  private attentionItems(): AutoFillAttentionItem[] {
    return (this.mission?.items ?? [])
      .filter(
        (i) =>
          i.status !== 'completed' &&
          i.status !== 'skipped' &&
          (i.itemType === PORTAL_UNCHECKED_ITEM_TYPE || (i.status === 'flagged' && Boolean(i.questionNeeded || i.pagePopupBlocked)))
      )
      .map((i) => ({
        id: i.id,
        title: i.title,
        course: i.course,
        itemType: i.itemType,
        status: i.status,
        ...(i.sourceName ? { sourceName: i.sourceName } : {}),
        ...(i.questionNeeded ? { questionNeeded: { ...i.questionNeeded } } : {}),
        ...(i.studentQuestion ? { studentQuestion: i.studentQuestion } : {}),
        ...(i.pagePopupBlocked ? { pagePopupBlocked: { ...i.pagePopupBlocked } } : {})
      }))
  }

  async attachCourseNotes(
    courseName: string
  ): Promise<{ ok: boolean; added?: number; state: AutoFillState; error?: string }> {
    const cleanCourse = courseName.trim()
    if (!cleanCourse) {
      return { ok: false, state: this.getState(), error: 'Course name is required.' }
    }
    try {
      const result = await dialog.showOpenDialog({
        title: `Add Course Notes / Slides for ${cleanCourse}`,
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: 'Course Materials',
            extensions: ['pdf', 'docx', 'pptx', 'txt', 'md', 'html']
          }
        ]
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: true, added: 0, state: this.getState() }
      }
      let added = 0
      for (const filePath of result.filePaths) {
        const snippet = this.courseContextStore.ingestLocalFile(cleanCourse, filePath)
        if (snippet) added += 1
      }
      if (added > 0) {
        this.log(
          'success',
          `[Course Notes] Attached ${added} file(s) for ${cleanCourse} (used reactively when assignments reference them).`
        )
      }
      return { ok: true, added, state: this.getState() }
    } catch (error) {
      return {
        ok: false,
        state: this.getState(),
        error: error instanceof Error ? error.message : 'Could not attach course notes.'
      }
    }
  }

  clearCourseNotes(courseName: string): AutoFillState {
    const existing = this.courseContextStore.listForCourse(courseName)
    for (const s of existing) {
      this.courseContextStore.removeSnippet(s.id)
    }
    if (existing.length > 0) {
      this.log('info', `[Course Notes] Cleared ${existing.length} cached note(s) for ${courseName}.`)
    }
    return this.getState()
  }

  private applyItemPatch(
    item: PortalMissionPlan['items'][number],
    patch: PortalItemPatch
  ): void {
    if (typeof patch.selected === 'boolean') {
      item.selected = patch.selected && Boolean(item.url) && item.bucket === 'task'
    }
    if (typeof patch.topicHint === 'string') {
      item.topicHint = patch.topicHint.trim() || undefined
    }
    if (typeof patch.studentQuestion === 'string') {
      // The question a stopped task asked for (portal/writing/question-ask.ts): kept on the task; the task is
      // queued again so the next Run writes it from this question
      applyStudentQuestion(item, patch.studentQuestion)
    }
    if (isPortalCompletionMode(patch.completionMode)) {
      item.completionMode = patch.completionMode
    }
    if (
      patch.status === 'pending' ||
      patch.status === 'ready-review' ||
      patch.status === 'completed' ||
      patch.status === 'skipped' ||
      patch.status === 'flagged'
    ) {
      item.status = patch.status
      if (patch.status === 'completed' || patch.status === 'skipped') {
        item.selected = false
        if (!item.note) item.note = patch.status === 'completed' ? 'Marked done.' : 'Dismissed.'
      } else if (patch.status === 'pending') {
        if (item.note === 'Marked done.' || item.note === 'Dismissed.') {
          item.note = undefined
        }
        // Queued again after the student answered the page's pop-up themselves
        item.pagePopupBlocked = undefined
      }
    }
  }

  updateMissionItem(itemId: string, patch: PortalItemPatch): PortalMissionPlan | null {
    if (!this.mission) return null
    const item = this.mission.items.find((i) => i.id === itemId)
    if (!item) return this.mission
    this.applyItemPatch(item, patch)
    this.broadcastMission()
    return this.mission
  }

  bulkUpdateMissionItems(itemIds: string[], patch: PortalItemPatch): PortalMissionPlan | null {
    if (!this.mission || itemIds.length === 0) return this.mission
    const targetSet = new Set(itemIds)
    for (const item of this.mission.items) {
      if (targetSet.has(item.id)) {
        this.applyItemPatch(item, patch)
      }
    }
    this.broadcastMission()
    return this.mission
  }

  /**
   * Dev harness only (benchmark M3): puts a past assignment on the checklist so the real pipeline
   * can run on it (e.g. an earlier week's discussion whose own post is the reference). Not selected,
   * Review First. Removed with removeMissionItems when the benchmark run is done.
   */
  addBenchmarkItem(input: { id: string; title: string; course: string; url: string; itemType?: string }): PortalMissionPlan | null {
    if (!this.mission) return null
    if (!/^bench_[a-z0-9_]+$/i.test(input.id)) throw new Error('benchmark item ids start with bench_')
    this.mission.items = this.mission.items.filter((i) => i.id !== input.id)
    const item: PortalMissionPlan['items'][number] = {
      id: input.id,
      title: input.title,
      course: input.course,
      sourceName: (() => {
        try {
          return new URL(input.url).hostname
        } catch {
          return undefined
        }
      })(),
      importance: 'standard',
      importanceReason: 'Benchmark task (past assignment)',
      bucket: 'task',
      itemType: input.itemType || 'Discussion Post',
      workLane: 'fillable',
      summary: 'Benchmark task (past assignment) — Review First, nothing is posted.',
      url: input.url,
      selected: false,
      dueLabel: 'Past assignment (benchmark)',
      completionMode: 'fill-and-review',
      status: 'pending',
      filledCount: 0,
      totalFields: 0
    }
    this.mission.items.push(item)
    this.broadcastMission()
    return this.mission
  }

  removeMissionItems(itemIds: string[]): PortalMissionPlan | null {
    if (!this.mission || itemIds.length === 0) return this.mission
    const removeSet = new Set(itemIds)
    // Never delete the actively executing task mid-run
    if (this.mission.currentItemId) {
      removeSet.delete(this.mission.currentItemId)
    }
    this.mission.items = this.mission.items.filter((item) => !removeSet.has(item.id))
    this.broadcastMission()
    return this.mission
  }

  setMissionPacing(pacing: PortalPacingMode): PortalMissionPlan | null {
    if (!this.mission) return null
    if (pacing === 'human' || pacing === 'balanced' || pacing === 'express') {
      this.mission.pacingMode = pacing
      this.broadcastMission()
    }
    return this.mission
  }

  togglePauseMission(): PortalMissionPlan | null {
    if (!this.mission || (this.mission.status !== 'running' && this.mission.status !== 'paused')) {
      return this.mission
    }
    this.missionPaused = !this.missionPaused
    this.mission.status = this.missionPaused ? 'paused' : 'running'
    this.broadcastMission()
    if (this.missionPaused) {
      if (this.position.active && this.position.stepNow !== 'waiting') {
        const at = this.position.current()
        if (at && this.lastWorkEmit) {
          this.beforeUserPause = { where: at, emit: this.lastWorkEmit }
        }
      }
      this.emitOverlay(
        'stopped',
        'Paused',
        'Click Resume in AutoFill Desk to continue',
        0,
        0,
        false
      )
    } else {
      const saved = this.beforeUserPause ?? this.beforePause
      this.beforeUserPause = null
      if (saved && this.position.active) {
        // Restore the exact step and original start timestamp so elapsed seconds never reset to 0s
        this.position.restore(saved.where)
        const [stage, title, detail, completed, total] = saved.emit
        this.resending = true
        try {
          this.emitOverlay(stage, title, detail, completed, total, true)
        } finally {
          this.resending = false
        }
      } else {
        const activeItem = this.mission.items.find((i) => i.id === this.mission?.currentItemId)
        this.emitOverlay(
          'solving',
          activeItem ? `${activeItem.course} · ${activeItem.title}` : 'Resuming…',
          activeItem ? 'Continuing where you left off' : this.mission.portalTitle,
          0,
          0,
          true
        )
      }
    }
    return this.mission
  }

  skipCurrentMissionItem(): void {
    if (!this.mission || (this.mission.status !== 'running' && this.mission.status !== 'paused')) return
    this.skipCurrentTask = true
    if (this.missionPaused) {
      this.missionPaused = false
      this.mission.status = 'running'
      this.broadcastMission()
    }
    releasePopupWaits()
    this.currentTaskAbort?.abort()
  }

  clearMission(): void {
    if (this.run && this.mission?.status === 'running') {
      this.abort('Mission cleared')
    }
    this.mission = null
    this.missionPaused = false
    this.broadcastMission()
  }

  restoreMission(mission: PortalMissionPlan): PortalMissionPlan | null {
    if (!mission || typeof mission !== 'object' || !Array.isArray(mission.items)) {
      return null
    }
    this.mission = {
      ...mission,
      status:
        mission.status === 'running' || mission.status === 'scanning'
          ? 'awaiting-approval'
          : mission.status,
      currentItemId: null,
      items: mission.items.map((i) => ({ ...i }))
    }
    // An undo puts back items as they were, modes included
    for (const i of this.mission.items) this.modeKnownItemIds.add(i.id)
    this.broadcastMission()
    return this.mission
  }

  /** Dev-only fresh-student reset for automated Simulated Student UX walkthroughs */
  resetForDevStudent(opts?: { clearKey?: boolean }): AutoFillState {
    if (app.isPackaged) return this.getState()
    this.stopActiveRun()
    this.mission = null
    this.lastDeliverable = null
    this.missionTabTarget = null
    this.courseMap.clear()
    this.campusMemory.clear()
    this.clearHistory()
    this.store.update({
      portalHomeUrl: '',
      operatingMode: 'assignment',
      overlayPosition: 'bottom-center',
      fillSpeed: 'smooth',
      listenerEnabled: false
    })
    if (this.listening) {
      this.setListening(false)
    }
    if (opts?.clearKey) {
      this.store.setApiKey('')
    }
    this.broadcastMission()
    this.syncOverlayConfig()
    this.onModeOrListenerChanged?.('assignment', this.listening)
    this.notifyStealthStateChanged()
    return this.getState()
  }

  /**
   * eval seam (docs/quality/process.md §0): what the offline eval runner (eval/runner.ts) may do with
   * the controller to run one saved case through the real runMission(). Null outside eval mode
   * (AUTOFILL_EVAL=1 in a dev build), so the product can never reach it.
   */
  evalAccess(): EvalControllerAccess | null {
    // Eval mode AND an isolated temp app data folder (eval/eval-mode.ts): a case run resets the
    // course map, saved course material and history, so it must never touch the real ones
    if (!isEvalMode() || evalIsolationProblem() !== null) return null
    return {
      setOverrides: (o) => {
        this.evalOverrides = o
      },
      resetForCase: () => {
        this.stopActiveRun()
        this.mission = null
        this.missionTabTarget = null
        this.lastDeliverable = null
        this.courseMap.clear()
        this.courseContextStore.clear()
        this.courseFirstRuns.clear()
        this.campusMemory.clear()
        this.clearHistory()
        try {
          rmSync(join(app.getPath('userData'), 'spec-requirements-cache.json'), { force: true })
        } catch {
          // nothing cached
        }
        if (this.listening) this.setListening(false)
        // Fastest visual settings the product supports; no status bar window
        this.store.update({
          operatingMode: 'assignment',
          overlayPosition: 'off',
          listenerEnabled: false,
          showFieldGlow: false,
          autoScrollToField: false,
          autoScrollFullPage: false,
          fillSpeed: 'instant'
        })
        this.syncOverlayConfig()
      },
      seedCourse: ({ name, courseUrl }) => {
        this.courseMap.upsert({ name, portalDomain: this.getHostname(courseUrl), courseUrl, location: 'course-page' })
      },
      setMission: (plan, tab) => {
        this.mission = plan
        this.missionTabTarget = tab
      },
      runMission: async () => {
        // A run still active (or no key) would make runMission() return at once: say so instead of
        // scoring an empty case
        if (this.run) throw new Error('a previous run is still active')
        if (!this.mission) throw new Error('no checklist item was set')
        if (!this.store.getApiKey().key) throw new Error('the eval app has no API key placeholder')
        await this.runMission()
      },
      isRunning: () => this.run !== null,
      getMission: () => this.mission,
      stop: () => this.stopActiveRun(),
      recentEvents: (limit) => this.flightRecorder.getRecentEvents(limit),
      courseSnippets: (course) => this.courseContextStore.listForCourse(course)
    }
  }

  async exportCalendarInvite(itemId: string): Promise<{ ok: boolean; error?: string }> {
    const item = this.mission?.items.find((i) => i.id === itemId)
    if (!item) return { ok: false, error: 'Item not found.' }
    return exportIcsCalendarInvite(item)
  }

  async addPortalSource(input?: {
    name?: string
    url?: string
    kind?: PortalSourceKind
  }): Promise<{ ok: boolean; state: AutoFillState; error?: string }> {
    let url = input?.url?.trim() || ''
    let name = input?.name?.trim() || ''

    if (!url) {
      const captured = await captureExternalPortalScout()
      if (!captured) {
        return {
          ok: false,
          state: this.getState(),
          error: 'Open a school portal, email inbox, or homework site in Chrome/Safari first, or enter its URL.'
        }
      }
      url = captured.scout.url
      if (!name) name = captured.scout.title || new URL(url).hostname.replace(/^www\./, '')
    }

    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    try {
      const parsed = new URL(url)
      if (!name) name = parsed.hostname.replace(/^www\./, '')
    } catch {
      return { ok: false, state: this.getState(), error: 'Enter a valid http(s) URL.' }
    }

    const lower = `${name} ${url}`.toLowerCase()
    const inferredKind: PortalSourceKind =
      input?.kind ||
      (/mail|outlook|gmail|inbox/.test(lower)
        ? 'email'
        : /webassign|pearson|vitalsource|mheducation|connect|gradescope|zybooks|aleks/.test(lower)
          ? 'homework'
          : 'portal')

    const existing = this.store.getSettings().portalSources
    const cleanUrl = url.split('#')[0]
    if (existing.some((s) => s.url.split('#')[0] === cleanUrl)) {
      return { ok: true, state: this.getState() }
    }

    const nextSource: PortalSource = {
      id: `src_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: name.slice(0, 48),
      url,
      kind: inferredKind
    }
    this.store.update({ portalSources: [...existing, nextSource].slice(0, 12) })
    return { ok: true, state: this.getState() }
  }

  removePortalSource(sourceId: string): AutoFillState {
    const existing = this.store.getSettings().portalSources
    this.store.update({ portalSources: existing.filter((s) => s.id !== sourceId) })
    return this.getState()
  }

  clearCampusMemory(): AutoFillState {
    this.campusMemory.clear()
    this.log('info', 'Cleared learned Campus Memory routes.')
    return this.getState()
  }

  private getHostname(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      return ''
    }
  }

  private isStaleAuthUrl(url: string): boolean {
    return /\/(logout|logged[-_]?out|signout|sign[-_]?out|signed[-_]?out|login|signin|sign[-_]?in|session[-_]?expired|session[-_]?timeout|sso\/error)\b/i.test(
      url
    )
  }

  private normalizeCourseTag(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  private courseNameMatchesItem(courseName: string, itemCourse: string): boolean {
    const a = this.normalizeCourseTag(courseName)
    const b = this.normalizeCourseTag(itemCourse)
    if (!a || !b) return false
    return a === b || (a.length >= 5 && b.startsWith(`${a} `)) || (b.length >= 5 && a.startsWith(`${b} `))
  }

  private computeSilentCourses(
    discoveredCourses: Array<{ name: string; courseUrl: string }> | undefined,
    items: PortalMissionPlan['items'],
    portalUrl: string
  ): SilentCourseHint[] {
    if (!discoveredCourses || discoveredCourses.length === 0) return []
    const portalDomain = this.getHostname(portalUrl)
    const silent: SilentCourseHint[] = []
    for (const c of discoveredCourses) {
      const hasItems = items.some((i) => this.courseNameMatchesItem(c.name, i.course))
      if (hasItems) continue
      const mapped = this.courseMap.find(c.name, c.courseUrl)
      // If already explicitly mapped (external / course-page / in-person / disabled), don't nag
      if (mapped && (mapped.location !== 'unknown' || !mapped.enabled)) continue
      silent.push({ name: c.name, courseUrl: c.courseUrl, portalDomain })
    }
    return silent
  }

  async addCourseMapEntry(input: {
    name: string
    courseUrl?: string
    location?: CourseWorkLocation
    workUrl?: string
    workLabel?: string
    attachActiveTab?: boolean
  }): Promise<{ ok: boolean; state: AutoFillState; error?: string }> {
    const name = input.name.trim()
    if (!name) {
      return { ok: false, state: this.getState(), error: 'Enter a class name.' }
    }

    let workUrl = (input.workUrl || '').trim()
    let workLabel = (input.workLabel || '').trim()
    let location: CourseWorkLocation = input.location || 'external'
    let portalDomain = input.courseUrl ? this.getHostname(input.courseUrl) : ''

    if (input.attachActiveTab) {
      const captured = await captureExternalPortalScout()
      if (!captured) {
        return {
          ok: false,
          state: this.getState(),
          error: 'Open the class site (e.g. Cengage, WebAssign, or course tab) in Chrome or Safari first.'
        }
      }
      workUrl = captured.scout.url
      const host = this.getHostname(workUrl)
      if (!workLabel) workLabel = captured.scout.title?.slice(0, 36) || host || 'Linked Tab'
      location = portalDomain && host && host !== portalDomain ? 'external' : 'external'
      if (!portalDomain) portalDomain = host
    }

    if (workUrl && !/^https?:\/\//i.test(workUrl)) workUrl = `https://${workUrl}`
    if (!portalDomain && workUrl) portalDomain = this.getHostname(workUrl)

    this.courseMap.upsert({
      name,
      portalDomain,
      courseUrl: input.courseUrl || '',
      location,
      workUrl,
      workLabel: workLabel || (location === 'in-person' ? 'In-Person Only' : this.getHostname(workUrl) || 'Linked Site'),
      enabled: location !== 'in-person'
    })

    // Clear from silentCourses banner if present
    if (this.mission?.silentCourses?.length) {
      this.mission.silentCourses = this.mission.silentCourses.filter(
        (s) => !this.courseNameMatchesItem(s.name, name)
      )
      this.broadcastMission()
    }

    return { ok: true, state: this.getState() }
  }

  async updateCourseMapEntry(courseId: string, patch: CourseMapPatch): Promise<AutoFillState> {
    const existing = this.courseMap.findById(courseId)
    if (!existing) return this.getState()

    const nextPatch: CourseMapPatch = { ...patch }
    if (patch.attachActiveTab) {
      const captured = await captureExternalPortalScout()
      if (captured) {
        const url = captured.scout.url
        const host = this.getHostname(url)
        nextPatch.workUrl = url
        nextPatch.workLabel = captured.scout.title?.slice(0, 36) || host || 'Linked Tab'
        nextPatch.location =
          existing.portalDomain && host && host !== existing.portalDomain
            ? 'external'
            : 'course-page'
        nextPatch.enabled = true
        nextPatch.notes = `Linked directly to ${host || 'browser tab'}.`
      }
    }
    if (nextPatch.workUrl && !/^https?:\/\//i.test(nextPatch.workUrl)) {
      nextPatch.workUrl = `https://${nextPatch.workUrl}`
    }

    const updated = this.courseMap.update(courseId, nextPatch)
    if (updated && this.mission) {
      let missionChanged = false
      if (updated.enabled === false) {
        const before = this.mission.items.length
        this.mission.items = this.mission.items.filter(
          (i) => !this.courseNameMatchesItem(updated.name, i.course)
        )
        if (this.mission.items.length !== before) {
          const t = this.mission.items.filter((i) => i.bucket === 'task').length
          const a = this.mission.items.filter((i) => i.bucket !== 'task').length
          this.mission.summary = `${t} assignment${t === 1 ? '' : 's'} · ${a} alert${a === 1 ? '' : 's'}`
          missionChanged = true
        }
      }
      if (this.mission.silentCourses?.length) {
        this.mission.silentCourses = this.mission.silentCourses.filter(
          (s) => !this.courseNameMatchesItem(s.name, updated.name)
        )
        missionChanged = true
      }
      if (missionChanged) this.broadcastMission()
    }
    return this.getState()
  }

  removeCourseMapEntry(courseId: string): AutoFillState {
    const existing = this.courseMap.findById(courseId)
    this.courseMap.remove(courseId)
    // Also immediately remove any stale items belonging to the removed class from the active Workload queue
    if (existing && this.mission) {
      const before = this.mission.items.length
      this.mission.items = this.mission.items.filter(
        (i) => !this.courseNameMatchesItem(existing.name, i.course)
      )
      if (this.mission.items.length !== before) {
        const t = this.mission.items.filter((i) => i.bucket === 'task').length
        const a = this.mission.items.filter((i) => i.bucket !== 'task').length
        this.mission.summary = `${t} assignment${t === 1 ? '' : 's'} · ${a} alert${a === 1 ? '' : 's'}`
      }
      if (this.mission.silentCourses?.length) {
        this.mission.silentCourses = this.mission.silentCourses.filter(
          (s) => !this.courseNameMatchesItem(s.name, existing.name)
        )
      }
      this.broadcastMission()
    }
    return this.getState()
  }

  clearCourseMap(): AutoFillState {
    this.courseMap.clear()
    this.log('info', 'Cleared saved Course Map.')
    return this.getState()
  }

  /**
   * Cross an external platform barrier cleanly (zero vendor hardcoding):
   * 1) FIRST checks if a matching external tab (e.g. WebAssign/Cengage/Gradescope/Outlook)
   *    is ALREADY open & signed in inside Chrome/Safari — reads due dates straight off it!
   * 2) Otherwise navigates to the launch/wrapper URL and runs up to 3 Universal Observe->Click
   *    hops while tracking newly spawned LTI tabs (e.g. Lamaku -> VitalSource -> WebAssign).
   * 3) Closes any temporary spawned tab cleanly if read succeeded (leaves login walls open so
   *    the student can sign in once if needed).
   */
  private async reachAndScoutExternalPlatform(params: {
    baseTab: BrowserTabTarget
    portalDomain: string
    courseName: string
    expectedPlatform: string
    startUrl: string
    apiKey: string
    model: string
    pacingMode: PortalPacingMode
    signal: AbortSignal
    progressLabel: string
    maxHops?: number
  }): Promise<{
    baseTab: BrowserTabTarget
    plan: PortalMissionPlan | null
    reachedUrl: string
    loginNeeded: boolean
    fromOpenTab: boolean
    /** The stop ended on a failed load (judged from outcomes, portal/mission/course-due.ts `stopLoadFailed`). */
    loadFailed?: boolean
  }> {
    const EXTERNAL_DEST_BUDGET_MS = 45_000
    const destDeadline = Date.now() + EXTERNAL_DEST_BUDGET_MS
    const hopLimit = Math.max(1, Math.min(6, params.maxHops ?? 5))

    // 1) Check if the student ALREADY has this external platform open in another Chrome/Safari tab
    const openMatch = await raceNullableWithAbort(
      findMatchingOpenBrowserTab(params.baseTab, {
        workUrl: params.startUrl,
        workLabel: params.expectedPlatform,
        excludePortalDomain: params.portalDomain
      }),
      params.signal
    )
    if (openMatch && !params.signal.aborted) {
      const openCap = await raceNullableWithAbort(captureExternalPortalScout(openMatch), params.signal)
      if (openCap && !isLoginWallSnapshot(openCap.scout)) {
        this.log(
          'info',
          `[External] ${params.courseName}: reading already-open tab "${openCap.scout.title || openMatch.url}"`
        )
        const openPlan = await scoutPortalDashboard({
          apiKey: params.apiKey,
          backupApiKey: this.getBackupKey(),
          model: params.model,
          scout: openCap.scout,
          sourceName: `${params.courseName} · ${params.expectedPlatform}`,
          writingVoice: this.voiceStore.getProfile(),
          pacingMode: params.pacingMode,
          missionId: this.nextMissionId++,
          signal: params.signal,
          onRateLimitWait: (sec) => {
            this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
          }
        })
        for (const item of openPlan.items) {
          if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
        }
        // Only trust the already-open tab shortcut if it actually yielded tasks/alerts OR we have
        // no course launch URL to follow. If an open tab returned 0 items (e.g. stale landing or
        // expired session page), fall through and follow the real LTI launch URL!
        if (openPlan.items.length > 0 || !params.startUrl) {
          return {
            baseTab: params.baseTab,
            plan: openPlan,
            reachedUrl: openCap.scout.url,
            loginNeeded: false,
            fromOpenTab: true
          }
        }
        this.log(
          'info',
          `[External] ${params.courseName}: open tab "${openCap.scout.title || openMatch.url}" had 0 items — following course LTI launch instead.`
        )
      }
    }

    // 2) Navigate baseTab to the wrapper/launch URL if needed
    let baseTab = params.baseTab
    if (params.startUrl && baseTab.url.split('#')[0] !== params.startUrl.split('#')[0]) {
      const nav = await navigateBrowserTabAndWait(baseTab, params.startUrl, params.signal, 10_000)
      if (!nav || params.signal.aborted) {
        return { baseTab, plan: null, reachedUrl: params.startUrl, loginNeeded: false, fromOpenTab: false, loadFailed: !nav }
      }
      baseTab = nav
    }

    // 3) Up to 6 universal launch hops across LTI airlocks, VitalSource wrappers, publisher course hubs & new tabs
    let activeExternalTab: BrowserTabTarget = baseTab
    const spawnedTabs: BrowserTabTarget[] = []
    let finalScout: PortalScoutSnapshot | null = null
    let loginNeeded = false

    const sleepMs = async (ms: number): Promise<void> => {
      await new Promise<void>((r) => {
        if (params.signal.aborted) return r()
        const onAbort = (): void => {
          clearTimeout(t)
          r()
        }
        const t = setTimeout(() => {
          params.signal.removeEventListener('abort', onAbort)
          r()
        }, ms)
        params.signal.addEventListener('abort', onAbort, { once: true })
      })
    }

    const captureWithRetry = async (
      tab: BrowserTabTarget
    ): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null> => {
      if (params.signal.aborted) return null
      let cap = await raceNullableWithAbort(captureExternalPortalScout(tab), params.signal)
      if (!cap && !params.signal.aborted) {
        await sleepMs(1400)
        if (!params.signal.aborted) cap = await raceNullableWithAbort(captureExternalPortalScout(tab), params.signal)
      }
      if (cap && !params.signal.aborted) {
        const txt = (cap.scout.pageText || '').replace(/\[[A-Z\s&-]+\]/g, '').trim()
        const looksSparselyHydrated =
          txt.length < 280 ||
          /\b(loading|redirecting|please wait|launching)\b/i.test(txt.slice(0, 220))
        if (looksSparselyHydrated) {
          await sleepMs(2200)
          if (!params.signal.aborted) {
            const refreshed = await raceNullableWithAbort(captureExternalPortalScout(cap.target), params.signal)
            if (refreshed) cap = refreshed
          }
        }
      }
      return cap
    }

    const followedEmbedded = new Set<string>()
    let freeEmbeddedHops = 0
    for (let hop = 0; hop < hopLimit; hop++) {
      if (params.signal.aborted || Date.now() > destDeadline) break
      const cap = await captureWithRetry(activeExternalTab)
      if (!cap) {
        this.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} could not read tab ${redactUrlForTrace(activeExternalTab.url)}`
        )
        break
      }
      activeExternalTab = cap.target
      finalScout = cap.scout
      // The browser's own error page or an empty document: nothing to decide on, nothing to scout
      if (stopLoadFailed({ navigated: true, scout: cap.scout }).failed) break

      if (isLoginWallSnapshot(cap.scout)) {
        this.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} sign-in wall at ${redactUrlForTrace(cap.scout.url)}`
        )
        loginNeeded = true
        break
      }

      // A page that only wraps an embedded external tool (e.g. an LTI frame in a shadow root): open the
      // tool's own address in its own tab and keep scouting there (portal/fallback/embedded-frames.ts).
      const embedded = decideEmbeddedToolForScout(cap.scout, followedEmbedded)
      const toolTab = embedded.follow
        ? await openEmbeddedToolTab(activeExternalTab, embedded, params.signal, followedEmbedded)
        : null
      if (toolTab) {
        spawnedTabs.push(toolTab)
        activeExternalTab = toolTab
        // Following an embedded LTI frame (e.g. LMS content page -> Cengage/WebAssign frame)
        // is an automatic wrapper handoff, not a user click — don't burn a navigation hop (up to 2).
        if (freeEmbeddedHops < 2) {
          freeEmbeddedHops += 1
          hop -= 1
        }
        this.log('info', `[External] ${params.courseName}: hop ${hop + 1} opened embedded tool in its own tab — ${embedded.reason}`)
        continue
      }

      const actionMap = await raceNullableWithAbort(captureBrowserUniversalActionMap(activeExternalTab), params.signal)
      if (params.signal.aborted) break
      const decision = await decideExternalLaunchStep({
        apiKey: params.apiKey,
        backupApiKey: this.getBackupKey(),
        model: params.model,
        courseName: params.courseName,
        expectedPlatform: params.expectedPlatform,
        portalDomain: params.portalDomain,
        scout: cap.scout,
        actionMap,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
        }
      })

      if (decision.action === 'ready') {
        this.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} ready on ${redactUrlForTrace(cap.scout.url)} (${cap.scout.pageText.length} chars, ${cap.scout.links.length} links)`
        )
        break
      }
      if (decision.action === 'login-needed') {
        this.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} login-needed on ${redactUrlForTrace(cap.scout.url)} (${decision.reason})`
        )
        loginNeeded = true
        break
      }
      if (decision.action === 'stop') {
        this.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} stopped on ${redactUrlForTrace(cap.scout.url)} (${decision.reason}; ${cap.scout.pageText.length} chars, ${cap.scout.links.length} links)`
        )
        break
      }

      if (decision.action === 'click' && decision.elementId) {
        // Persist gate: this walk only reads, so it is held to the strictest mode whatever the
        // student chose for tasks. The model's pick is never the last word on what is clicked.
        const pickedEl = actionMap?.elements.find((e) => e.id === decision.elementId)
        const gate = gateReadingWalkClick(pickedEl)
        if (!gate.allowed) {
          this.log('warn', `[External] ${params.courseName}: hop ${hop + 1} ${gate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'external-launch', label: (pickedEl?.label || '').slice(0, 60), effect: gate.effect })
          break
        }
        const clk = await clickAndFollowNewTab(activeExternalTab, decision.elementId, params.signal)
        if (!clk.ok) {
          this.log(
            'warn',
            `[External] ${params.courseName}: hop ${hop + 1} click "${decision.elementId}" did not complete`
          )
          break
        }
        if (clk.openedNewTab) {
          spawnedTabs.push(clk.target)
          activeExternalTab = clk.target
        } else {
          activeExternalTab = clk.target
          if (activeExternalTab.tabId === baseTab.tabId) baseTab = activeExternalTab
        }
        this.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} clicked "${clk.label || decision.elementId}"${
            clk.openedNewTab ? ` → followed new tab (${redactUrlForTrace(clk.target.url)})` : ''
          }`
        )
        continue
      }

      if (decision.action === 'open-url' && decision.url) {
        const gate = gateReadingWalkAddress(decision.url)
        if (!gate.allowed) {
          this.log('warn', `[External] ${params.courseName}: hop ${hop + 1} not opening ${redactUrlForTrace(decision.url)} — ${gate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'external-launch', label: 'address', effect: gate.effect })
          break
        }
        const nav = await navigateBrowserTabAndWait(activeExternalTab, decision.url, params.signal, 12_000)
        if (!nav) break
        activeExternalTab = nav
        if (activeExternalTab.tabId === baseTab.tabId) baseTab = activeExternalTab
        this.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} opened ${redactUrlForTrace(decision.url)}`
        )
        continue
      }
      break
    }

    // Re-capture final page after last hop if needed
    if (!loginNeeded && !params.signal.aborted) {
      const cap = await captureWithRetry(activeExternalTab)
      if (cap) {
        activeExternalTab = cap.target
        finalScout = cap.scout
        if (isLoginWallSnapshot(cap.scout)) loginNeeded = true
      }
    }

    let plan: PortalMissionPlan | null = null
    const loadFailed = !loginNeeded && !params.signal.aborted && stopLoadFailed({ navigated: true, scout: finalScout }).failed
    if (loadFailed) {
      this.log('warn', `[External] ${params.courseName}: the page did not load (${redactUrlForTrace(finalScout?.url || activeExternalTab.url)})`)
    }
    if (finalScout && !loginNeeded && !loadFailed && !params.signal.aborted) {
      plan = await scoutPortalDashboard({
        apiKey: params.apiKey,
        backupApiKey: this.getBackupKey(),
        model: params.model,
        scout: finalScout,
        sourceName: `${params.courseName} · ${params.expectedPlatform}`,
        writingVoice: this.voiceStore.getProfile(),
        pacingMode: params.pacingMode,
        missionId: this.nextMissionId++,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
        }
      })

      // Late SPA hydration safety net: if an external platform returned 0 items on first read,
      // wait briefly for XHR/React assignment rows to finish rendering and re-scout once if DOM grew.
      if (plan.items.length === 0 && !params.signal.aborted) {
        const prevLen = finalScout.pageText.length
        await sleepMs(3000)
        if (!params.signal.aborted) {
          const lateCap = await captureExternalPortalScout(activeExternalTab)
          if (lateCap && !isLoginWallSnapshot(lateCap.scout) && lateCap.scout.pageText.length > prevLen + 120) {
            activeExternalTab = lateCap.target
            finalScout = lateCap.scout
            this.log(
              'info',
              `[External] ${params.courseName}: late SPA content arrived (${prevLen} → ${lateCap.scout.pageText.length} chars) — re-scanning…`
            )
            plan = await scoutPortalDashboard({
              apiKey: params.apiKey,
              backupApiKey: this.getBackupKey(),
              model: params.model,
              scout: finalScout,
              sourceName: `${params.courseName} · ${params.expectedPlatform}`,
              writingVoice: this.voiceStore.getProfile(),
              pacingMode: params.pacingMode,
              missionId: this.nextMissionId++,
              signal: params.signal
            })
          }
        }
      }

      for (const item of plan.items) {
        if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
      }
      this.log(
        'info',
        `[External] ${params.courseName}: scouted ${plan.items.length} item(s) on ${redactUrlForTrace(finalScout.url)}`
      )
    }

    // Close temporary spawned LTI tabs cleanly when finished (leave open if sign-in is needed so user can log in!)
    if (!loginNeeded && spawnedTabs.length > 0) {
      for (const tmpTab of spawnedTabs) {
        await closeBrowserTab(tmpTab)
      }
    }

    return {
      baseTab,
      plan,
      reachedUrl: finalScout?.url || params.startUrl,
      loginNeeded,
      fromOpenTab: false,
      loadFailed
    }
  }

  /**
   * Inspect ONE course inside the locked real browser tab:
   * - Opens the course URL
   * - Uses Universal analyzeCourseWorkspace (zero hardcoded vendors) to spot native tabs OR external LTI tools (Cengage, WebAssign, Pearson, etc.)
   * - Follows 1 hop if needed to reach the real assignment list or external platform
   * - Saves the learned destination to CourseMapStore & returns any harvested assignments
   */
  private async inspectSingleCourseInTab(params: {
    tabTarget: BrowserTabTarget
    courseName: string
    courseUrl: string
    portalDomain: string
    apiKey: string
    model: string
    pacingMode: PortalPacingMode
    signal: AbortSignal
    progressLabel?: string
  }): Promise<{
    tabTarget: BrowserTabTarget
    entry: CourseMapEntry
    plan: PortalMissionPlan | null
  }> {
    let activeTarget = params.tabTarget
    const stepLabel = params.progressLabel || `Inspecting ${params.courseName}`

    if (params.courseUrl && activeTarget.url.split('#')[0] !== params.courseUrl.split('#')[0]) {
      const nav = await navigateBrowserTabAndWait(activeTarget, params.courseUrl, params.signal)
      if (!nav || params.signal.aborted) {
        const fallback = this.courseMap.upsert({
          name: params.courseName,
          portalDomain: params.portalDomain,
          courseUrl: params.courseUrl,
          location: 'unknown',
          workUrl: params.courseUrl,
          workLabel: 'Could not open'
        })
        return { tabTarget: activeTarget, entry: fallback, plan: null }
      }
      activeTarget = nav
    }

    const firstCap = await captureExternalPortalScout(activeTarget)
    if (!firstCap || params.signal.aborted) {
      const fallback = this.courseMap.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'unknown',
        workUrl: params.courseUrl,
        workLabel: 'Course Page'
      })
      return { tabTarget: activeTarget, entry: fallback, plan: null }
    }
    activeTarget = firstCap.target

    if (isLoginWallSnapshot(firstCap.scout)) {
      const entry = this.courseMap.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: firstCap.scout.url,
        workLabel: this.getHostname(firstCap.scout.url) || 'External Login',
        enabled: true,
        needsSignIn: true,
        notes: 'Sign in once on this site in Chrome/Safari so the app can read your assignments.'
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    const actionMap = await captureBrowserUniversalActionMap(activeTarget)
    const analysis = await analyzeCourseWorkspace({
      apiKey: params.apiKey,
      backupApiKey: this.getBackupKey(),
      model: params.model,
      courseName: params.courseName,
      scout: firstCap.scout,
      actionMap,
      portalDomain: params.portalDomain,
      signal: params.signal,
      onRateLimitWait: (sec) => {
        this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
        this.emitPause(sec, `${stepLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
      }
    })

    let finalScout = firstCap.scout
    if (analysis.needsFollowUp && !params.signal.aborted) {
      if (analysis.workUrl && analysis.workUrl.split('#')[0] !== firstCap.scout.url.split('#')[0]) {
        const addrGate = gateReadingWalkAddress(analysis.workUrl)
        if (!addrGate.allowed) {
          this.log('warn', `[CourseMap] ${params.courseName}: not opening ${redactUrlForTrace(analysis.workUrl)} — ${addrGate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'course-inspect', label: 'address', effect: addrGate.effect })
        } else {
          const nav = await navigateBrowserTabAndWait(activeTarget, analysis.workUrl, params.signal)
          if (nav) {
            activeTarget = nav
            const secondCap = await captureExternalPortalScout(activeTarget)
            if (secondCap) {
              activeTarget = secondCap.target
              finalScout = secondCap.scout
            }
          }
        }
      } else if (analysis.nextClickElementId) {
        const pickedEl = actionMap?.elements.find((e) => e.id === analysis.nextClickElementId)
        const clkGate = gateReadingWalkClick(pickedEl)
        if (!clkGate.allowed) {
          this.log('warn', `[CourseMap] ${params.courseName}: ${clkGate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'course-inspect', label: (pickedEl?.label || '').slice(0, 60), effect: clkGate.effect })
        } else {
          const clk = await clickBrowserNavElement(activeTarget, pickedEl!.id, params.signal)
          if (clk.ok) {
            activeTarget = { ...activeTarget, url: clk.url }
            await delay(900, params.signal)
            const secondCap = await captureExternalPortalScout(activeTarget)
            if (secondCap) {
              activeTarget = secondCap.target
              finalScout = secondCap.scout
            }
          }
        }
      }
    }

    const finalHost = this.getHostname(finalScout.url)
    const resolvedLocation: CourseWorkLocation =
      analysis.location === 'in-person' || analysis.location === 'email'
        ? analysis.location
        : params.portalDomain && finalHost && finalHost !== params.portalDomain
          ? 'external'
          : analysis.location

    if (isLoginWallSnapshot(finalScout)) {
      const entry = this.courseMap.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: finalScout.url,
        workLabel: analysis.workLabel || finalHost || 'External Platform',
        enabled: true,
        needsSignIn: true,
        notes: 'Sign in once on this external platform in Chrome/Safari to sync assignments.'
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    if (resolvedLocation === 'in-person') {
      const entry = this.courseMap.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'in-person',
        workUrl: '',
        workLabel: analysis.workLabel || 'In-Person Only',
        enabled: false,
        notes: analysis.notes || 'No online homework detected.',
        lastCheckedAt: Date.now(),
        lastFoundCount: 0
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    // If this class hosts homework on an EXTERNAL platform (e.g. WebAssign Cengage, Pearson, VitalSource),
    // automatically cross LTI airlocks / new browser tabs OR read an already-open tab!
    if (resolvedLocation === 'external' && !params.signal.aborted) {
      const extLabel = analysis.workLabel || finalHost || 'External Platform'
      const extStartUrl = analysis.workUrl || finalScout.url
      const extRes = await this.reachAndScoutExternalPlatform({
        baseTab: activeTarget,
        portalDomain: params.portalDomain,
        courseName: params.courseName,
        expectedPlatform: extLabel,
        startUrl: extStartUrl,
        apiKey: params.apiKey,
        model: params.model,
        pacingMode: params.pacingMode,
        signal: params.signal,
        progressLabel: stepLabel
      })
      activeTarget = extRes.baseTab
      let mergedExtPlan = extRes.plan

      // If this class ALSO has a portal Assignments tab alongside the external tool, check it too!
      if (
        analysis.secondaryWorkUrl &&
        !params.signal.aborted &&
        analysis.secondaryWorkUrl.split('#')[0] !== extRes.reachedUrl.split('#')[0]
      ) {
        const secNav = await navigateBrowserTabAndWait(activeTarget, analysis.secondaryWorkUrl, params.signal, 9000)
        if (secNav && !params.signal.aborted) {
          activeTarget = secNav
          const secCap = await captureExternalPortalScout(activeTarget)
          if (secCap && !isLoginWallSnapshot(secCap.scout)) {
            activeTarget = secCap.target
            const secPlan = await scoutPortalDashboard({
              apiKey: params.apiKey,
              backupApiKey: this.getBackupKey(),
              model: params.model,
              scout: secCap.scout,
              sourceName: `${params.courseName} · Portal`,
              writingVoice: this.voiceStore.getProfile(),
              pacingMode: params.pacingMode,
              missionId: this.nextMissionId++,
              signal: params.signal
            })
            for (const item of secPlan.items) {
              if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
            }
            if (secPlan.items.length > 0) {
              mergedExtPlan = mergedExtPlan ? mergeMissionPlans(mergedExtPlan, secPlan) : secPlan
            }
          }
        }
      }

      const extTasks = mergedExtPlan?.items.filter((i) => i.bucket === 'task').length ?? 0
      const extAlerts = mergedExtPlan?.items.filter((i) => i.bucket !== 'task').length ?? 0
      const reachedHost = this.getHostname(extRes.reachedUrl)
      // Keep the real external URL only if we crossed off the portal domain, did NOT hit a login/logout wall,
      // and actually found work; otherwise preserve the course's LTI launch URL so future sweeps re-authenticate cleanly!
      const savedUrl =
        !extRes.loginNeeded &&
        reachedHost &&
        reachedHost !== params.portalDomain &&
        !this.isStaleAuthUrl(extRes.reachedUrl) &&
        (mergedExtPlan?.items.length ?? 0) > 0
          ? extRes.reachedUrl
          : extStartUrl

      this.log(
        'info',
        `[Map] ${params.courseName} → ${extLabel}${extRes.fromOpenTab ? ' (open tab)' : ''} (${extTasks} assignment(s), ${extAlerts} alert(s))`
      )

      const entry = this.courseMap.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: savedUrl,
        workLabel: extLabel,
        enabled: true,
        notes: extRes.loginNeeded
          ? `Sign in once on ${extLabel} in Chrome/Safari — the app will read it the next time it checks for new work.`
          : extRes.fromOpenTab
            ? `Synced directly from your open ${extLabel} tab.`
            : analysis.notes,
        lastCheckedAt: Date.now(),
        lastFoundCount: mergedExtPlan?.items.length ?? 0
      })

      return { tabTarget: activeTarget, entry, plan: mergedExtPlan }
    }

    // If we landed on the course's Syllabus page directly, run the Syllabus "Tool Radar" FIRST
    // (never treat a syllabus page itself as a live assignment queue!)
    const landedOnSyllabus = Boolean(
      analysis.syllabusUrl &&
        finalScout.url.split('#')[0] === analysis.syllabusUrl.split('#')[0]
    )
    if (landedOnSyllabus && !params.signal.aborted) {
      const radar = await detectExternalToolFromSyllabus({
        apiKey: params.apiKey,
        backupApiKey: this.getBackupKey(),
        model: params.model,
        courseName: params.courseName,
        portalDomain: params.portalDomain,
        scout: finalScout,
        signal: params.signal
      })
      if (radar.hasExternalTool) {
        this.log(
          'info',
          `[Syllabus Radar] ${params.courseName} uses external platform: ${radar.platformName}`
        )
        const extRes = await this.reachAndScoutExternalPlatform({
          baseTab: activeTarget,
          portalDomain: params.portalDomain,
          courseName: params.courseName,
          expectedPlatform: radar.platformName,
          startUrl: radar.externalUrl || params.courseUrl,
          apiKey: params.apiKey,
          model: params.model,
          pacingMode: params.pacingMode,
          signal: params.signal,
          progressLabel: stepLabel
        })
        activeTarget = extRes.baseTab
        const safeWorkUrl =
          !extRes.loginNeeded &&
          extRes.reachedUrl &&
          !this.isStaleAuthUrl(extRes.reachedUrl) &&
          (extRes.plan?.items.length ?? 0) > 0
            ? extRes.reachedUrl
            : radar.externalUrl || params.courseUrl
        const entry = this.courseMap.upsert({
          name: params.courseName,
          portalDomain: params.portalDomain,
          courseUrl: params.courseUrl,
          location: 'external',
          workUrl: safeWorkUrl,
          workLabel: radar.platformName,
          enabled: true,
          notes:
            radar.note ||
            `Detected ${radar.platformName} in syllabus — open it in Chrome or click Link Tab.`,
          lastCheckedAt: Date.now(),
          lastFoundCount: extRes.plan?.items.length ?? 0
        })
        return { tabTarget: activeTarget, entry, plan: extRes.plan }
      }
    }

    // Scout any open assignments on the primary destination page!
    let subPlan = await scoutPortalDashboard({
      apiKey: params.apiKey,
      backupApiKey: this.getBackupKey(),
      model: params.model,
      scout: finalScout,
      sourceName: `${params.courseName} · ${analysis.workLabel || finalHost || 'Course'}`,
      writingVoice: this.voiceStore.getProfile(),
      pacingMode: params.pacingMode,
      missionId: this.nextMissionId++,
      signal: params.signal,
      onRateLimitWait: (sec) => {
        this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
        this.emitPause(sec, `${stepLabel} · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
      }
    })

    // Also check secondary coursework tab (e.g. Quizzes or Content/External Tool alongside Assignments)
    if (
      analysis.secondaryWorkUrl &&
      !params.signal.aborted &&
      analysis.secondaryWorkUrl.split('#')[0] !== finalScout.url.split('#')[0]
    ) {
      const secNav = await navigateBrowserTabAndWait(activeTarget, analysis.secondaryWorkUrl, params.signal, 9000)
      if (secNav && !params.signal.aborted) {
        activeTarget = secNav
        const secCap = await captureExternalPortalScout(activeTarget)
        if (secCap && !isLoginWallSnapshot(secCap.scout)) {
          activeTarget = secCap.target
          const secPlan = await scoutPortalDashboard({
            apiKey: params.apiKey,
            backupApiKey: this.getBackupKey(),
            model: params.model,
            scout: secCap.scout,
            sourceName: `${params.courseName} · Secondary`,
            writingVoice: this.voiceStore.getProfile(),
            pacingMode: params.pacingMode,
            missionId: this.nextMissionId++,
            signal: params.signal
          })
          if (secPlan.items.length > 0) {
            subPlan = mergeMissionPlans(subPlan, secPlan)
            // If primary tab had 0 items and secondary had items, remember the productive secondary URL!
            if (subPlan.items.length === secPlan.items.length) {
              finalScout = secCap.scout
            }
          }
        }
      }
    }

    // Syllabus "Tool Radar" fallback: if a portal class returned 0 tasks, check its Syllabus ONCE
    // purely to see if homework lives on an external platform (never trusting static syllabus dates!).
    if (
      subPlan.items.filter((i) => i.bucket === 'task').length === 0 &&
      analysis.syllabusUrl &&
      !params.signal.aborted
    ) {
      const sylNav = await navigateBrowserTabAndWait(activeTarget, analysis.syllabusUrl, params.signal, 9000)
      if (sylNav && !params.signal.aborted) {
        activeTarget = sylNav
        const sylCap = await captureExternalPortalScout(activeTarget)
        if (sylCap && !isLoginWallSnapshot(sylCap.scout)) {
          activeTarget = sylCap.target
          const radar = await detectExternalToolFromSyllabus({
            apiKey: params.apiKey,
            backupApiKey: this.getBackupKey(),
            model: params.model,
            courseName: params.courseName,
            portalDomain: params.portalDomain,
            scout: sylCap.scout,
            signal: params.signal
          })
          if (radar.hasExternalTool) {
            this.log(
              'info',
              `[Syllabus Radar] ${params.courseName} uses external platform: ${radar.platformName}`
            )
            const extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTarget,
              portalDomain: params.portalDomain,
              courseName: params.courseName,
              expectedPlatform: radar.platformName,
              startUrl: radar.externalUrl || params.courseUrl,
              apiKey: params.apiKey,
              model: params.model,
              pacingMode: params.pacingMode,
              signal: params.signal,
              progressLabel: stepLabel
            })
            activeTarget = extRes.baseTab
            if (extRes.plan && extRes.plan.items.length > 0) {
              subPlan = mergeMissionPlans(subPlan, extRes.plan)
            }
            const safeWorkUrl =
              !extRes.loginNeeded &&
              extRes.reachedUrl &&
              !this.isStaleAuthUrl(extRes.reachedUrl) &&
              (extRes.plan?.items.length ?? 0) > 0
                ? extRes.reachedUrl
                : radar.externalUrl || params.courseUrl
            const entry = this.courseMap.upsert({
              name: params.courseName,
              portalDomain: params.portalDomain,
              courseUrl: params.courseUrl,
              location: 'external',
              workUrl: safeWorkUrl,
              workLabel: radar.platformName,
              enabled: true,
              notes:
                radar.note ||
                `Detected ${radar.platformName} in syllabus — open it in Chrome or click Link Tab.`,
              lastCheckedAt: Date.now(),
              lastFoundCount: subPlan.items.length
            })
            return { tabTarget: activeTarget, entry, plan: subPlan }
          }
        }
      }
    }

    // Ensure items found inside a course page carry the course name if the page omitted it
    for (const item of subPlan.items) {
      if (!item.course || item.course.toLowerCase() === 'general') {
        item.course = params.courseName
      }
    }

    const foundTasks = subPlan.items.filter((i) => i.bucket === 'task').length
    const foundAlerts = subPlan.items.filter((i) => i.bucket !== 'task').length
    this.log(
      'info',
      `[Map] ${params.courseName} → ${analysis.workLabel || finalHost || 'Course Page'} (${foundTasks} assignment(s), ${foundAlerts} alert(s))`
    )

    const workUrl = analysis.workUrl || finalScout.url
    if (subPlan.items.length > 0 && workUrl) {
      this.campusMemory.recordProductiveRoute(
        params.courseUrl || finalScout.url,
        workUrl,
        `${params.courseName} (${analysis.workLabel})`,
        subPlan.items.length
      )
    }

    const entry = this.courseMap.upsert({
      name: params.courseName,
      portalDomain: params.portalDomain,
      courseUrl: params.courseUrl,
      location: resolvedLocation,
      workUrl,
      workLabel: analysis.workLabel || finalHost || 'Course Page',
      enabled: true,
      notes: analysis.notes,
      lastCheckedAt: Date.now(),
      lastFoundCount: subPlan.items.length
    })

    return { tabTarget: activeTarget, entry, plan: subPlan }
  }

  /**
   * Step 1 of "Map My Classes": Fast 2-second class discovery pass.
   * Lists every class found on the student's school portal tagged as active / past / future
   * so the user can confirm their exact current-semester classes BEFORE we scrape anything.
   */
  async discoverClasses(): Promise<{
    ok: boolean
    portalTitle?: string
    portalUrl?: string
    candidates: DiscoveredClassCandidate[]
    error?: string
  }> {
    if (this.run) {
      return { ok: false, candidates: [], error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, candidates: [], error: 'Add an API key under Settings first.' }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()

    try {
      this.setStatus('capturing')
      this.emitHud('Finding classes…', 'working')
      this.position.startSweep()
      this.emitOverlay(
        'reading',
        'Finding your current classes…',
        'Checking dashboard for active semester courses',
        0,
        0,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: 'Your portal’s home page' }
      )

      const appStart = await this.appBrowserStart(run.signal, 'Finding classes')
      if (appStart && 'error' in appStart) return { ok: false, candidates: [], error: appStart.error }
      const captured = appStart ? await captureExternalPortalScout(appStart.tab) : await captureExternalPortalScout()
      if (!captured) {
        const msg = 'Open your school portal home screen in Chrome, Safari, Brave, Edge, or Arc first.'
        this.emitOverlay('error', 'No browser tab detected', msg, 0, 0, false, 4500)
        return { ok: false, candidates: [], error: msg }
      }

      const activeTab = captured.target
      this.missionTabTarget = activeTab
      if (/^https?:\/\//i.test(captured.scout.url) && !isLoginWallSnapshot(captured.scout)) {
        this.store.update({ portalHomeUrl: captured.scout.url })
      }
      const actionMap = await captureBrowserUniversalActionMap(activeTab)

      this.setStatus('thinking')
      const inv = await extractCoursesFromActionMap({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        scout: captured.scout,
        actionMap,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec, `Finding classes · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
        }
      })

      const candidates: DiscoveredClassCandidate[] = inv.courses.map((c) => {
        const existing = this.courseMap.find(c.name, c.courseUrl)
        return {
          name: c.name,
          courseUrl: c.courseUrl,
          elementId: c.elementId,
          termLabel: c.termLabel,
          termStatus: c.termStatus,
          // Pre-check only current active semester classes (or ones the user already explicitly enabled)
          selected: existing ? existing.enabled : c.termStatus === 'active'
        }
      })

      // Sort active classes first so current semester is right at the top
      const rank = { active: 0, future: 1, past: 2 }
      candidates.sort((a, b) => rank[a.termStatus] - rank[b.termStatus])

      this.emitOverlay(
        'done',
        `Found ${candidates.filter((c) => c.selected).length} active class(es)`,
        'Confirm your classes in AutoFill Desk',
        1,
        1,
        false,
        3000
      )
      this.window.show()
      return {
        ok: true,
        portalTitle: captured.scout.title,
        portalUrl: captured.scout.url,
        candidates
      }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, candidates: [], error: 'Stopped finding classes.' }
      }
      const errMsg = describeError(error, settings.model)
      this.fail(errMsg, shortHudError(error))
      return { ok: false, candidates: [], error: errMsg }
    } finally {
      this.endPosition()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Step 2 of "Map My Classes": Maps ONLY the user's confirmed active classes
   * (skipping past/future semester classes cleanly) and merges their assignments.
   */
  async mapClasses(selectedCandidates?: DiscoveredClassCandidate[]): Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.run) {
      return { ok: false, state: this.getState(), mission: this.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, state: this.getState(), mission: this.mission, error: 'Add an API key under Settings first.' }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    try {
      this.setStatus('capturing')
      this.emitHud('Mapping classes…', 'working')
      this.position.startSweep()
      this.emitOverlay(
        'reading',
        'Setting up your classes · Reading your portal’s home page',
        'Checking where each active class hosts its homework',
        0,
        0,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: 'Your portal’s home page' }
      )

      const appStart = await this.appBrowserStart(run.signal, 'Mapping classes')
      if (appStart && 'error' in appStart) {
        return { ok: false, state: this.getState(), mission: this.mission, error: appStart.error }
      }
      const captured = appStart ? await captureExternalPortalScout(appStart.tab) : await captureExternalPortalScout()
      if (!captured) {
        const msg =
          'Open your school portal dashboard in Chrome, Safari, Brave, Edge, or Arc first.'
        this.emitOverlay('error', 'No browser tab detected', msg, 0, 0, false, 4500)
        return { ok: false, state: this.getState(), mission: this.mission, error: msg }
      }

      let activeTab = captured.target
      const portalUrl = captured.scout.url
      const portalDomain = this.getHostname(portalUrl)
      this.missionTabTarget = activeTab
      if (/^https?:\/\//i.test(portalUrl) && !isLoginWallSnapshot(captured.scout)) {
        this.store.update({ portalHomeUrl: portalUrl })
      }

      this.setStatus('thinking')
      let combined: PortalMissionPlan = await scoutPortalDashboard({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        scout: captured.scout,
        writingVoice: this.voiceStore.getProfile(),
        pacingMode: this.mission?.pacingMode ?? 'balanced',
        missionId: this.nextMissionId++,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec, `Setting up your classes · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
        }
      })

      let discovered: DiscoveredCourseLink[] = []
      if (selectedCandidates && selectedCandidates.length > 0) {
        // User explicitly confirmed their current-semester classes!
        // Only inspect & map the checked ones; never scrape past/future unchecked ones.
        discovered = selectedCandidates
          .filter((c) => c.selected)
          .map((c) => ({
            name: c.name,
            courseUrl: c.courseUrl,
            elementId: c.elementId,
            termLabel: c.termLabel,
            termStatus: c.termStatus
          }))
      } else {
        // Fallback when called directly without pre-selection: auto-filter to active semester only!
        const homeActionMap = await captureBrowserUniversalActionMap(activeTab)
        const homeInventory = await extractCoursesFromActionMap({
          apiKey,
          backupApiKey: this.getBackupKey(),
          model: settings.model,
          scout: captured.scout,
          actionMap: homeActionMap,
          signal: run.signal
        })
        discovered = homeInventory.courses.filter((c) => c.termStatus === 'active')
      }

      // Filter dashboard items to keep only active classes (if user picked specific classes, drop unchecked past/future classes!)
      if (selectedCandidates && selectedCandidates.length > 0) {
        const excluded = selectedCandidates.filter((c) => !c.selected)
        if (excluded.length > 0) {
          combined.items = combined.items.filter(
            (item) => !excluded.some((ex) => this.courseNameMatchesItem(ex.name, item.course))
          )
        }
      }

      this.mission = { ...combined, status: 'scanning', silentCourses: [] }
      this.broadcastMission()

      // Inspect EVERY confirmed active class so assignments inside course tabs / external tools
      // (like Assignments, Quizzes, Content, WebAssign Cengage) are harvested right into Workload!
      const toInspect: DiscoveredCourseLink[] = []
      for (const course of discovered) {
        const homeTasks = combined.items.filter(
          (i) => i.bucket === 'task' && this.courseNameMatchesItem(course.name, i.course)
        ).length
        // A class the portal's home names only through its work (no link to the course there): the
        // course's address is worked out from one of its own items, by the connector that knows them
        if (!course.courseUrl && !course.elementId && homeTasks > 0) {
          const itemUrls = combined.items.filter((i) => i.bucket === 'task' && this.courseNameMatchesItem(course.name, i.course)).map((i) => i.url)
          const found = await courseUrlFromItems(itemUrls, (u) => this.courseDueContext(activeTab, u, run.signal)).catch(() => null)
          if (found) {
            course.courseUrl = found
            this.log('info', `[Course data] "${course.name}": the course's address was found from its own work — ${redactUrlForTrace(found)}`)
          }
        }
        const existing = this.courseMap.find(course.name, course.courseUrl)
        if (course.courseUrl || course.elementId) {
          toInspect.push(course)
        } else if (homeTasks > 0) {
          this.courseMap.upsert({
            name: course.name,
            portalDomain,
            courseUrl: course.courseUrl,
            location: 'dashboard',
            workUrl: portalUrl,
            workLabel: 'Portal Home',
            enabled: true,
            lastCheckedAt: Date.now(),
            lastFoundCount: homeTasks
          })
        } else {
          this.courseMap.upsert({
            name: course.name,
            portalDomain,
            courseUrl: '',
            location: existing?.location ?? 'unknown',
            workUrl: existing?.workUrl ?? '',
            workLabel: existing?.workLabel ?? 'Link open tab',
            enabled: existing?.enabled ?? true
          })
        }
      }

      // Inspect every confirmed class (up to 10)
      const maxCourses = Math.min(toInspect.length, 10)
      const mapDue: ClassDueResult[] = []
      for (let i = 0; i < maxCourses; i++) {
        if (run.signal.aborted) break
        const course = toInspect[i]
        this.emitHud(`Mapping ${i + 1}/${maxCourses}`, 'working')
        this.emitOverlay(
          'reading',
          `Mapping ${i + 1}/${maxCourses} · ${course.name}`,
          'Finding assignments & external tools for this class…',
          i,
          maxCourses,
          true,
          undefined,
          undefined,
          { step: 'finding-work', course: course.name, item: course.name, itemIndex: i + 1, itemTotal: maxCourses }
        )

        let resolvedCourseUrl = course.courseUrl
        // If this course was a clickable JS card without a direct URL, return to home,
        // re-tag fresh [E#] elements (since page reload clears old tags), and click by name!
        if (!resolvedCourseUrl && course.elementId) {
          if (activeTab.url.split('#')[0] !== portalUrl.split('#')[0]) {
            const back = await navigateBrowserTabAndWait(activeTab, portalUrl, run.signal, 9000)
            if (back) activeTab = back
          }
          const freshMap = await captureBrowserUniversalActionMap(activeTab)
          const normTarget = this.normalizeCourseTag(course.name)
          const matchedEl =
            freshMap?.elements.find((e) => {
              const normLabel = this.normalizeCourseTag(`${e.label} ${e.context}`)
              return normTarget && normLabel.includes(normTarget)
            }) ?? resolveReloadedNavElement(freshMap, { label: course.name, elementId: course.elementId }, true)
          if (matchedEl?.href) {
            const addrGate = gateReadingWalkAddress(matchedEl.href)
            if (addrGate.allowed) {
              resolvedCourseUrl = matchedEl.href
            } else {
              this.log('warn', `[CourseMap] ${course.name}: not opening ${redactUrlForTrace(matchedEl.href)} — ${addrGate.reason}`)
              this.flightRecorder.record('click_blocked', { stage: 'map-classes', label: matchedEl.label.slice(0, 60), effect: addrGate.effect })
            }
          } else {
            // Never fall back to a stale course.elementId after reload; require a fresh gated match.
            const clkGate = gateReadingWalkClick(matchedEl)
            if (!clkGate.allowed) {
              this.log('warn', `[CourseMap] ${course.name}: ${clkGate.reason}`)
              this.flightRecorder.record('click_blocked', { stage: 'map-classes', label: (matchedEl?.label || course.name).slice(0, 60), effect: clkGate.effect })
            } else {
              const clk = await clickBrowserNavElement(activeTab, matchedEl!.id, run.signal)
              if (clk.ok) {
                activeTab = { ...activeTab, url: clk.url }
                await delay(900, run.signal)
                resolvedCourseUrl = clk.url
              }
            }
          }
        }

        const result = await this.inspectSingleCourseInTab({
          tabTarget: activeTab,
          courseName: course.name,
          courseUrl: resolvedCourseUrl,
          portalDomain,
          apiKey,
          model: settings.model,
          pacingMode: combined.pacingMode,
          signal: run.signal,
          progressLabel: `Map ${i + 1}/${maxCourses} · ${course.name}`
        })
        activeTab = result.tabTarget
        // Course data first (portal/mission/course-due.ts): a class its data answers for keeps only
        // what an outside tool lists from the page reading; its own items come from the data
        const due = resolvedCourseUrl ? await this.readClassDueFor(activeTab, course.name, resolvedCourseUrl, run.signal) : null
        if (due) mapDue.push(due)
        const keepScouted = !due?.served || result.entry.location === 'external'
        if (result.plan && result.plan.items.length > 0 && keepScouted) {
          combined = mergeMissionPlans(combined, result.plan)
          this.mission = { ...combined, status: 'scanning', silentCourses: [] }
          this.broadcastMission()
        }
      }

      // The course-data items of every class its data answers for, annotated by one call
      const mapDuePlan = run.signal.aborted ? null : await this.courseDuePlanFor(mapDue, combined, apiKey, settings.model, run.signal, 'Setting up your classes')
      if (mapDuePlan) {
        combined = mergeMissionPlans(combined, mapDuePlan)
        this.mission = { ...combined, status: 'scanning', silentCourses: [] }
        this.broadcastMission()
      }

      // If the home portal exposes a dedicated "Work To Do" / "Upcoming" rollup page, check it once too
      const normUrlPath = (u: string): string => {
        try {
          const parsed = new URL(u)
          return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
        } catch {
          return u.split('#')[0].split('?')[0].replace(/\/+$/, '')
        }
      }
      const portalPath = normUrlPath(portalUrl)
      const alreadyScoutedPaths = new Set<string>([
        portalPath,
        ...toInspect
          .slice(0, maxCourses)
          .map((c) => (c.courseUrl ? normUrlPath(c.courseUrl) : ''))
          .filter(Boolean),
        ...combined.items
          .map((i) => (i.url ? normUrlPath(i.url) : ''))
          .filter(Boolean)
      ])
      const hasMappedTasks = combined.items.some((i) => i.bucket === 'task')
      const workToDoLink = captured.scout.links.find((l) => {
        if (!/worktodo|to-?do|upcoming|planner/i.test(`${l.text} ${l.href}`)) return false
        const linkPath = normUrlPath(l.href)
        if (!linkPath || linkPath === portalPath) return false
        if (hasMappedTasks && alreadyScoutedPaths.has(linkPath)) return false
        return true
      })
      if (workToDoLink && !run.signal.aborted) {
        const wNav = await navigateBrowserTabAndWait(activeTab, workToDoLink.href, run.signal, 9000)
        if (wNav && !run.signal.aborted) {
          activeTab = wNav
          const wCap = await captureExternalPortalScout(activeTab)
          if (
            wCap &&
            !isLoginWallSnapshot(wCap.scout) &&
            (!hasMappedTasks || normUrlPath(wCap.scout.url) !== portalPath)
          ) {
            activeTab = wCap.target
            const wPlan = await scoutPortalDashboard({
              apiKey,
              backupApiKey: this.getBackupKey(),
              model: settings.model,
              scout: wCap.scout,
              sourceName: 'Work To Do',
              writingVoice: this.voiceStore.getProfile(),
              pacingMode: combined.pacingMode,
              missionId: this.nextMissionId++,
              signal: run.signal
            })
            if (selectedCandidates && selectedCandidates.length > 0) {
              const excluded = selectedCandidates.filter((c) => !c.selected)
              wPlan.items = wPlan.items.filter(
                (item) => !excluded.some((ex) => this.courseNameMatchesItem(ex.name, item.course))
              )
            }
            if (wPlan.items.length > 0) {
              combined = mergeMissionPlans(combined, wPlan)
            }
          }
        }
      }

      // Return cleanly to the student's starting portal home page
      if (!run.signal.aborted && activeTab.url.split('#')[0] !== portalUrl.split('#')[0]) {
        await navigateBrowserTabAndWait(activeTab, portalUrl, run.signal, 9000, 'skip')
      }

      this.dropSelfTrackingFrom(combined, mapDue)
      const finalTasks = combined.items.filter((i) => i.bucket === 'task').length
      const finalAlerts = combined.items.filter((i) => i.bucket !== 'task').length
      combined.summary = `${finalTasks} assignment${finalTasks === 1 ? '' : 's'} · ${finalAlerts} alert${
        finalAlerts === 1 ? '' : 's'
      }`
      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      combined.silentCourses = this.computeSilentCourses(discovered, combined.items, portalUrl)
      this.mission = combined
      this.broadcastMission()

      if (run.signal.aborted) {
        return { ok: false, state: this.getState(), mission: combined, error: 'Class mapping stopped.' }
      }

      const mappedCount = this.courseMap.list().length
      const taskCount = combined.items.filter((i) => i.bucket === 'task').length
      this.log(
        'success',
        `Mapped ${mappedCount} class(es) & found ${taskCount} assignment(s). Future Daily Sweeps will jump straight to your saved destinations.`
      )
      this.emitHud(`Mapped (${mappedCount})`, 'success', 3500)
      this.emitOverlay(
        'done',
        `Mapped ${mappedCount} class${mappedCount === 1 ? '' : 'es'} · ${taskCount} task${taskCount === 1 ? '' : 's'}`,
        'Your classes and what is due are on Today',
        maxCourses || 1,
        maxCourses || 1,
        false,
        4500
      )
      this.window.show()
      return { ok: true, state: this.getState(), mission: combined }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.mission, true)) this.broadcastMission()
        return { ok: false, state: this.getState(), mission: this.mission, error: 'Class mapping stopped.' }
      }
      if (settleScanningStatus(this.mission, false)) this.broadcastMission()
      const errMsg = describeError(error, settings.model)
      this.fail(errMsg, shortHudError(error))
      return { ok: false, state: this.getState(), mission: this.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.endPosition()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /** Inspect ONE specific class (e.g. from the Silent Class banner or Course Map) and merge its work */
  async inspectCourse(input: {
    courseId?: string
    name: string
    courseUrl?: string
  }): Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.run) {
      return { ok: false, state: this.getState(), mission: this.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, state: this.getState(), mission: this.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const existing = input.courseId
      ? this.courseMap.findById(input.courseId)
      : this.courseMap.find(input.name, input.courseUrl)
    const courseName = existing?.name || input.name.trim()
    const targetUrl =
      (existing?.workUrl && isUsableCourseWorkUrl(existing.workUrl) ? existing.workUrl : '') ||
      existing?.courseUrl ||
      input.courseUrl ||
      ''
    if (!targetUrl) {
      return {
        ok: false,
        state: this.getState(),
        mission: this.mission,
        error: `No URL saved for ${courseName} yet — open it in Chrome/Safari and click "Link open tab".`
      }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    try {
      this.setStatus('capturing')
      this.emitHud(`Checking ${courseName}`, 'working')
      this.emitOverlay(
        'reading',
        `Inspecting ${courseName}…`,
        'Finding where assignments & external tools live for this class',
        0,
        1,
        true
      )

      // App-browser mode: the app's own tab on the portal (or a new one, not shown); signed out → no start
      const appStart = await this.appBrowserStart(run.signal, `Checking ${courseName}`)
      if (appStart && 'error' in appStart) {
        return { ok: false, state: this.getState(), mission: this.mission, error: appStart.error }
      }
      let activeTab = appStart ? appStart.tab : this.missionTabTarget ?? (await detectActiveBrowserTab())
      if (!activeTab) {
        void shell.openExternal(targetUrl)
        await delay(1400, run.signal)
        activeTab = await detectActiveBrowserTab()
      }
      if (!activeTab) {
        return {
          ok: false,
          state: this.getState(),
          mission: this.mission,
          error: 'Open Chrome or Safari first so Autopilot can inspect this class.'
        }
      }
      const startUrl = activeTab.url
      const portalDomain = existing?.portalDomain || this.getHostname(startUrl)

      const result = await this.inspectSingleCourseInTab({
        tabTarget: activeTab,
        courseName,
        courseUrl: existing?.courseUrl || targetUrl,
        portalDomain,
        apiKey,
        model: settings.model,
        pacingMode: this.mission?.pacingMode ?? 'balanced',
        signal: run.signal,
        progressLabel: `Inspecting ${courseName}`
      })

      if (result.plan && result.plan.items.length > 0) {
        const merged = this.mission ? mergeMissionPlans(this.mission, result.plan) : result.plan
        merged.silentCourses = (merged.silentCourses ?? []).filter(
          (s) => !this.courseNameMatchesItem(s.name, courseName)
        )
        this.mission = merged
      } else if (this.mission?.silentCourses) {
        this.mission.silentCourses = this.mission.silentCourses.filter(
          (s) => !this.courseNameMatchesItem(s.name, courseName)
        )
      }
      this.broadcastMission()

      const found = result.plan?.items.length ?? 0
      this.log(
        'success',
        `Mapped ${courseName} → ${result.entry.workLabel}${found > 0 ? ` (${found} item(s) merged)` : ''}.`
      )
      this.emitHud(`Mapped ${courseName}`, 'success', 3000)
      this.emitOverlay(
        'done',
        `${courseName} → ${result.entry.workLabel}`,
        found > 0 ? `Added ${found} item(s) to your workspace` : result.entry.notes || 'Saved to My Classes',
        1,
        1,
        false,
        4000
      )
      this.window.show()
      return { ok: true, state: this.getState(), mission: this.mission }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.mission, true)) this.broadcastMission()
        return { ok: false, state: this.getState(), mission: this.mission, error: 'Stopped checking class.' }
      }
      const errMsg = describeError(error, settings.model)
      this.fail(errMsg, shortHudError(error))
      return { ok: false, state: this.getState(), mission: this.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Fast Everyday "Daily Sweep":
   * Reads the portal home screen once, then jumps DIRECTLY to every enabled non-dashboard
   * class destination in CourseMapStore (e.g. Cengage, Course Modules, External site) + saved
   * Portal Sources — zero slow exploratory crawling.
   */
  async runDailySweep(): Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.run) {
      return { ok: false, mission: this.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, mission: this.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    try {
      this.setStatus('capturing')
      this.emitHud('Checking for new work…', 'working')
      this.position.startSweep()
      this.emitOverlay('reading', 'Checking for new work · Reading your portal’s home page', 'Finding what is due in your classes', 0, 1, true, undefined, undefined, {
        step: 'finding-work',
        item: 'Your portal’s home page'
      })

      const savedHomeUrl = settings.portalHomeUrl
      // App-browser mode: start from the app's own tab on the portal (or a new one, not shown)
      const appStart = await this.appBrowserStart(run.signal, 'Checking for new work')
      if (run.signal.aborted) return { ok: false, mission: this.mission, error: 'Stopped checking for new work.' }
      if (appStart && 'error' in appStart) return { ok: false, mission: this.mission, error: appStart.error }
      let captured = appStart
        ? await raceNullableWithAbort(captureExternalPortalScout(appStart.tab), run.signal)
        : await raceNullableWithAbort(captureExternalPortalScout(), run.signal)
      if (run.signal.aborted) return { ok: false, mission: this.mission, error: 'Stopped checking for new work.' }
      if (!captured && !appStart && savedHomeUrl && !run.signal.aborted) {
        this.log('info', `[Daily Sweep] Opening saved portal home (${this.getHostname(savedHomeUrl)})…`)
        void shell.openExternal(savedHomeUrl)
        await delay(1500, run.signal)
        if (!run.signal.aborted) {
          captured = await raceNullableWithAbort(captureExternalPortalScout(), run.signal)
        }
      }
      if (run.signal.aborted) return { ok: false, mission: this.mission, error: 'Stopped checking for new work.' }
      if (!captured) {
        const msg = 'Open your school portal in Chrome, Safari, Brave, Edge, or Arc first.'
        this.emitOverlay('error', 'No browser tab detected', msg, 0, 0, false, 4500)
        return { ok: false, mission: this.mission, error: msg }
      }

      if (savedHomeUrl && !run.signal.aborted) {
        const cleanComparable = (u: string): string => u.split('#')[0].replace(/\/+$/, '').toLowerCase()
        const activeClean = cleanComparable(captured.scout.url)
        const savedClean = cleanComparable(savedHomeUrl)
        const activeHost = this.getHostname(captured.scout.url)
        const savedHost = this.getHostname(savedHomeUrl)
        if (savedClean && activeClean && activeClean !== savedClean) {
          let portalTab: BrowserTabTarget | null = null
          try {
            const openTabs = await listBrowserWindowTabs(
              captured.target.appName,
              captured.target.engine,
              captured.target.windowId
            )
            const exactPortalTab = openTabs.find((t) => cleanComparable(t.url) === savedClean)
            const sameHostTab = openTabs.find((t) => this.getHostname(t.url) === savedHost)
            if (exactPortalTab) {
              portalTab = exactPortalTab
            } else if (sameHostTab) {
              portalTab =
                (await navigateBrowserTabAndWait(sameHostTab, savedHomeUrl, run.signal, 10_000)) ??
                sameHostTab
            } else {
              portalTab =
                (await openNewBrowserTab(captured.target, savedHomeUrl, run.signal)) ??
                (await navigateBrowserTabAndWait(captured.target, savedHomeUrl, run.signal, 10_000))
            }
          } catch {
            portalTab = await navigateBrowserTabAndWait(captured.target, savedHomeUrl, run.signal, 10_000)
          }
          if (portalTab && !run.signal.aborted) {
            const reCap = await captureExternalPortalScout(portalTab)
            if (reCap) {
              this.log(
                'info',
                `[Daily Sweep] Returned from ${activeHost || 'active tab'} to saved portal home (${savedHost}).`
              )
              captured = reCap
            }
          }
        }
      }

      let activeTab = captured.target
      const startUrl = captured.scout.url
      this.missionTabTarget = activeTab

      // Skip the redundant home-page LLM scout whenever every enabled class in the student's
      // course map is already served by a read-only course-data connector (or is external/in-person).
      // Saves an entire large free-tier LLM call on every sweep!
      const enabledCourses = this.courseMap.list().filter((c) => c.enabled)
      const allServedWithoutHomeScout =
        enabledCourses.length > 0 &&
        enabledCourses.some((c) => Boolean(c.courseUrl && courseSourceFor(c.courseUrl))) &&
        enabledCourses.every(
          (c) =>
            c.location === 'in-person' ||
            c.location === 'external' ||
            Boolean(c.courseUrl && courseSourceFor(c.courseUrl))
        )

      let combined: PortalMissionPlan = allServedWithoutHomeScout
        ? {
            id: this.nextMissionId++,
            portalTitle: captured.scout.title || this.getHostname(startUrl) || 'School Portal',
            portalUrl: startUrl,
            scannedAt: Date.now(),
            status: 'scanning',
            currentItemId: null,
            summary: '',
            pacingMode: this.mission?.pacingMode ?? 'balanced',
            items: []
          }
        : await scoutPortalDashboard({
            apiKey,
            backupApiKey: this.getBackupKey(),
            model: settings.model,
            scout: captured.scout,
            writingVoice: this.voiceStore.getProfile(),
            pacingMode: this.mission?.pacingMode ?? 'balanced',
            missionId: this.nextMissionId++,
            signal: run.signal,
            onRateLimitWait: (sec) => {
              this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
              this.emitPause(sec, `Checking for new work · resuming in ${formatWaitDuration(sec)}`, this.aiPauseReason(), 0, 0, true)
            }
          })
      if (allServedWithoutHomeScout) {
        this.log('info', '[Daily Sweep] Reading all classes directly from course data (skipped redundant home-page AI scan).')
      }

      const discovered = (combined as PortalMissionPlan & {
        discoveredCourses?: Array<{ name: string; courseUrl: string }>
      }).discoveredCourses ?? []

      const visited = new Set<string>([startUrl.split('#')[0]])
      const destinations: Array<{
        label: string
        url: string
        courseUrl?: string
        courseId?: string
        courseName?: string
        isExternal?: boolean
        workLabel?: string
      }> = []

      // 1) Add every enabled non-dashboard Course Map destination (e.g. Cengage, Modules, WebAssign)
      for (const c of this.courseMap.list()) {
        if (!c.enabled || c.location === 'dashboard' || c.location === 'in-person') continue
        // Self-heal if an earlier sweep accidentally saved a broken/stale URL: fall back to courseUrl!
        const rawUrl =
          c.workUrl && isUsableCourseWorkUrl(c.workUrl)
            ? c.workUrl
            : c.courseUrl || c.workUrl
        const clean = rawUrl.split('#')[0]
        if (!clean || visited.has(clean)) continue
        visited.add(clean)
        destinations.push({
          label: `${c.name} (${c.workLabel || 'External'})`,
          url: rawUrl,
          courseUrl: c.courseUrl,
          courseId: c.id,
          courseName: c.name,
          isExternal: c.location === 'external',
          workLabel: c.workLabel
        })
      }

      // 2) Add extra saved Portal Sources (non-email portals go through page scouting; email sources
      // run through the dedicated syllabus-filtered read-only School Email Scanner below!)
      const emailSources = settings.portalSources.filter((s) => s.kind === 'email' && /^https?:\/\//i.test(s.url))
      for (const src of settings.portalSources) {
        if (src.kind === 'email') continue
        const clean = src.url.split('#')[0]
        if (!clean || visited.has(clean)) continue
        visited.add(clean)
        destinations.push({ label: src.name, url: src.url })
      }

      // Course data first (portal/mission/course-due.ts): for every mapped class a connector serves,
      // what is due comes from the course's own data, and its course pages are not read by a model
      const dueClasses: ClassDueResult[] = []
      const dueServed = new Map<string, ClassDueResult>()
      const dataClasses = this.courseMap.list().filter((c) => c.enabled && c.courseUrl && courseSourceFor(c.courseUrl))
      for (const [n, c] of dataClasses.entries()) {
        if (run.signal.aborted) break
        this.emitOverlay(
          'reading',
          'Checking for new work · Reading what your classes list as due',
          `${c.name} · class ${n + 1} of ${dataClasses.length}`,
          n,
          dataClasses.length,
          true,
          undefined,
          undefined,
          { step: 'finding-work', course: c.name, item: c.name, itemIndex: n + 1, itemTotal: dataClasses.length }
        )
        const due = await this.readClassDueFor(activeTab, c.name, c.courseUrl, run.signal)
        if (!due) continue
        dueClasses.push(due)
        if (due.served) dueServed.set(c.id, due)

        // Universal external-tool discovery: whenever a class's course tree contains an external
        // homework/courseware LTI tool (Cengage, WebAssign, Pearson, McGraw Hill, Gradescope, etc.),
        // NEVER let LMS course-data skip it — auto-promote to an external destination so Daily Sweep
        // always launches directly into the external tool and reads its due assignments!
        if (due.externalTools.length > 0) {
          const primaryTool = due.externalTools[0]
          if (c.location !== 'external' || !isUsableCourseWorkUrl(c.workUrl)) {
            this.log(
              'info',
              `[Daily Sweep] ${c.name}: detected external tool "${primaryTool.title}" in course data — sweeping it directly.`
            )
            this.courseMap.update(c.id, {
              location: 'external',
              workUrl: primaryTool.url,
              workLabel: primaryTool.title
            })
          }
          const existingIdx = destinations.findIndex((d) => d.courseId === c.id)
          if (existingIdx >= 0) {
            destinations[existingIdx] = {
              ...destinations[existingIdx],
              label: `${c.name} (${primaryTool.title})`,
              url: isUsableCourseWorkUrl(destinations[existingIdx].url) && destinations[existingIdx].isExternal
                ? destinations[existingIdx].url
                : primaryTool.url,
              courseUrl: c.courseUrl,
              isExternal: true,
              workLabel: primaryTool.title
            }
          } else {
            destinations.push({
              label: `${c.name} (${primaryTool.title})`,
              url: primaryTool.url,
              courseUrl: c.courseUrl,
              courseId: c.id,
              courseName: c.name,
              isExternal: true,
              workLabel: primaryTool.title
            })
          }
        }
      }
      const duePlan = await this.courseDuePlanFor(dueClasses, combined, apiKey, settings.model, run.signal, 'Checking for new work')
      if (duePlan) combined = mergeMissionPlans(combined, duePlan)

      // A class its course data answers for is done: its course page is not a stop (an outside tool
      // still is), so the steps counted below are the ones really taken
      for (let i = destinations.length - 1; i >= 0; i--) {
        const dest = destinations[i]
        const dueFor = dest.courseId ? dueServed.get(dest.courseId) : undefined
        if (!dueFor || dest.isExternal) continue
        this.log('info', `[Daily Sweep] ${dest.label}: ${dueFor.listed.length} item(s) from the course data — page not read`)
        this.courseMap.upsert({
          name: dest.courseName || dest.label,
          portalDomain: this.getHostname(startUrl),
          location: this.courseMap.findById(dest.courseId!)?.location ?? 'course-page',
          needsSignIn: false,
          lastCheckedAt: Date.now(),
          lastFoundCount: dueFor.listed.length
        })
        destinations.splice(i, 1)
      }

      const totalSteps = destinations.length + 1
      this.mission = { ...combined, status: destinations.length > 0 ? 'scanning' : 'awaiting-approval' }
      this.broadcastMission()

      for (let i = 0; i < destinations.length; i++) {
        if (run.signal.aborted) break
        const dest = destinations[i]
        this.emitHud(`Sweep ${i + 2}/${totalSteps}`, 'working')
        this.emitOverlay(
          'reading',
          `Checking for new work · ${i + 2} of ${totalSteps}`,
          dest.courseName ? `Finding what is due in ${dest.courseName}` : `Checking ${dest.label}…`,
          i + 1,
          totalSteps,
          true,
          undefined,
          undefined,
          { step: 'finding-work', item: dest.label, itemIndex: i + 2, itemTotal: totalSteps, ...(dest.courseName ? { course: dest.courseName } : {}) }
        )

        let subPlan: PortalMissionPlan | null = null
        // A stop that ended on a failed load twice: an alert on the checklist, never "nothing due"
        const recordUnchecked = (why: string): void => {
          this.log('warn', `[Daily Sweep] ${dest.label}: could not be checked (${why}, tried twice) — shown as an alert, not as "nothing due"`)
          const alert = uncheckedClassAlert({ courseName: dest.courseName || dest.label, label: dest.label, url: dest.url, why, missionId: combined.id, index: i })
          combined = mergeMissionPlans(combined, { ...combined, items: [alert] })
          this.mission = { ...combined, status: 'scanning' }
          this.broadcastMission()
        }
        if (dest.isExternal) {
          // Self-heal poisoned or stale saved workUrls (e.g. chrome-error://, /oauth2/callback)
          // directly back to the course's LMS LTI launch page before navigating!
          const initialExtUrl = isUsableCourseWorkUrl(dest.url)
            ? dest.url
            : isUsableCourseWorkUrl(dest.courseUrl)
              ? dest.courseUrl!
              : dest.url
          if (initialExtUrl !== dest.url && dest.courseId) {
            this.log(
              'info',
              `[Daily Sweep] ${dest.label}: healed invalid saved external URL → launching via course page`
            )
            this.courseMap.update(dest.courseId, { workUrl: initialExtUrl })
          }

          // For external platforms (e.g. WebAssign Cengage, Pearson, McGraw Hill), check already-open
          // tabs first, then follow LTI launch + newly opened tabs automatically!
          let extRes = await this.reachAndScoutExternalPlatform({
            baseTab: activeTab,
            portalDomain: this.getHostname(startUrl),
            courseName: dest.courseName || dest.label,
            expectedPlatform: dest.workLabel || dest.label,
            startUrl: initialExtUrl,
            apiKey,
            model: settings.model,
            pacingMode: combined.pacingMode,
            signal: run.signal,
            progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
            maxHops: 5
          })
          activeTab = extRes.baseTab

          // If a saved direct external URL failed to load, hit a login wall, or returned 0 items,
          // automatically retry via the course's LMS LTI launch page so SSO re-authenticates seamlessly!
          const canRetryViaCourseLti =
            !run.signal.aborted &&
            Boolean(dest.courseUrl && isUsableCourseWorkUrl(dest.courseUrl)) &&
            dest.courseUrl!.split('#')[0] !== initialExtUrl.split('#')[0]
          const shouldRetryViaLti =
            canRetryViaCourseLti &&
            (extRes.loginNeeded || extRes.loadFailed || (extRes.plan?.items.length ?? 0) === 0)

          if (shouldRetryViaLti) {
            const why = extRes.loginNeeded
              ? 'external session expired'
              : extRes.loadFailed
                ? 'saved external URL did not load'
                : 'saved external page showed no assignments'
            this.log(
              'info',
              `[Daily Sweep] ${dest.label} (${why}) — retrying via course LTI launch…`
            )
            extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTab,
              portalDomain: this.getHostname(startUrl),
              courseName: dest.courseName || dest.label,
              expectedPlatform: dest.workLabel || dest.label,
              startUrl: dest.courseUrl!,
              apiKey,
              model: settings.model,
              pacingMode: combined.pacingMode,
              signal: run.signal,
              progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
              maxHops: 5
            })
            activeTab = extRes.baseTab
          }

          if (extRes.loadFailed && !extRes.loginNeeded && !run.signal.aborted) {
            const retryUrl = canRetryViaCourseLti ? dest.courseUrl! : initialExtUrl
            this.log('warn', `[Daily Sweep] ${dest.label}: the page did not load — trying once more…`)
            extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTab,
              portalDomain: this.getHostname(startUrl),
              courseName: dest.courseName || dest.label,
              expectedPlatform: dest.workLabel || dest.label,
              startUrl: retryUrl,
              apiKey,
              model: settings.model,
              pacingMode: combined.pacingMode,
              signal: run.signal,
              progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
              maxHops: 5
            })
            activeTab = extRes.baseTab
            if (extRes.loadFailed && !extRes.loginNeeded && !run.signal.aborted) {
              recordUnchecked('the page did not load')
              continue
            }
          }

          subPlan = extRes.plan
          if (extRes.loginNeeded) {
            this.log('warn', `[Daily Sweep] ${dest.label} needs sign-in — left tab open for you.`)
            if (dest.courseId) {
              this.courseMap.update(dest.courseId, { needsSignIn: true })
            }
          } else if (dest.courseId) {
            const reachedHost = extRes.reachedUrl ? this.getHostname(extRes.reachedUrl) : ''
            const portalHost = this.getHostname(startUrl)
            const savedCourse = this.courseMap.findById(dest.courseId)
            const canSaveWorkUrl =
              Boolean(reachedHost) &&
              reachedHost !== portalHost &&
              Boolean(extRes.reachedUrl) &&
              !this.isStaleAuthUrl(extRes.reachedUrl) &&
              (subPlan?.items.length ?? 0) > 0
            const shouldHealSavedUrl = Boolean(
              dest.courseUrl && savedCourse?.workUrl && this.isStaleAuthUrl(savedCourse.workUrl)
            )
            this.courseMap.update(dest.courseId, {
              needsSignIn: false,
              ...(canSaveWorkUrl
                ? { workUrl: extRes.reachedUrl }
                : shouldHealSavedUrl
                  ? { workUrl: dest.courseUrl }
                  : {})
            })
          }
        } else {
          const load = await loadWithOneRetry(async () => {
            const nav = await navigateBrowserTabAndWait(activeTab, dest.url, run.signal)
            if (nav) activeTab = nav
            const cap = nav && !run.signal.aborted ? await raceNullableWithAbort(captureExternalPortalScout(activeTab), run.signal) : null
            return { value: cap, ...stopLoadFailed({ navigated: Boolean(nav), scout: cap?.scout ?? null }) }
          }, run.signal)
          if (run.signal.aborted) continue
          let subCap = load.failed ? null : load.value
          if (!subCap) {
            recordUnchecked(load.why || 'the page could not be read')
            continue
          }
          activeTab = subCap.target
          // Page only wraps an embedded external tool: scout the tool in its own tab instead.
          const viaTool = await scoutThroughEmbeddedTool(subCap, run.signal, new Set<string>())
          if (viaTool) {
            this.log('info', `[Daily Sweep] ${dest.label}: opened embedded tool — ${viaTool.decision.reason}`)
            subCap = { target: activeTab, scout: viaTool.scout }
            await closeBrowserTab(viaTool.spawnedTab)
          }

          if (isLoginWallSnapshot(subCap.scout)) {
            this.log('warn', `[Daily Sweep] ${dest.label} needs sign-in — skipped cleanly.`)
            if (dest.courseId) {
              this.courseMap.update(dest.courseId, { needsSignIn: true })
            }
            continue
          }

          subPlan = await scoutPortalDashboard({
            apiKey,
            backupApiKey: this.getBackupKey(),
            model: settings.model,
            scout: subCap.scout,
            sourceName: dest.label,
            writingVoice: this.voiceStore.getProfile(),
            pacingMode: combined.pacingMode,
            missionId: this.nextMissionId++,
            signal: run.signal,
            onRateLimitWait: (sec) => {
              this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
              this.emitPause(sec, `Checking for new work · resuming in ${formatWaitDuration(sec)}`, `Paused cleanly on ${dest.label}`, i + 1, totalSteps, true)
            }
          })
        }

        if (!subPlan) continue

        if (dest.courseName) {
          for (const item of subPlan.items) {
            if (!item.course || item.course.toLowerCase() === 'general') {
              item.course = dest.courseName
            }
          }
        }
        if (dest.courseId) {
          this.courseMap.upsert({
            name: dest.courseName || dest.label,
            portalDomain: this.getHostname(startUrl),
            location: this.courseMap.findById(dest.courseId)?.location ?? 'external',
            needsSignIn: false,
            lastCheckedAt: Date.now(),
            lastFoundCount: subPlan.items.length
          })
        }

        combined = mergeMissionPlans(combined, subPlan)
        this.mission = { ...combined, status: 'scanning' }
        this.broadcastMission()
      }

      // 3) Read-only School Email Scanner (professor emails matched from syllabi + course codes)
      if (!run.signal.aborted && emailSources.length > 0) {
        const mappedCourseNames = this.courseMap
          .list()
          .filter((c) => c.enabled)
          .map((c) => c.name)
        const userDataDir = app.getPath('userData')
        const contactBook = harvestInstructorContactsForCourses({
          userDataDir,
          courseNames: mappedCourseNames
        })
        const knownProfCount = contactBook.allEmails.size
        for (const emailSrc of emailSources) {
          if (run.signal.aborted) break
          this.emitHud('Checking email…', 'working')
          this.emitOverlay(
            'reading',
            `Checking professor emails · ${emailSrc.name}`,
            knownProfCount > 0
              ? `Matching against ${knownProfCount} instructor email${knownProfCount === 1 ? '' : 's'} from your syllabi`
              : 'Scanning recent course emails (read-only)',
            totalSteps,
            totalSteps + 1,
            true,
            undefined,
            undefined,
            { step: 'finding-work', item: emailSrc.name }
          )
          try {
            const readRes = await readMatchingEmailThreads({
              baseTab: activeTab,
              emailUrl: emailSrc.url,
              contactBook,
              courseNames: mappedCourseNames,
              userDataDir,
              signal: run.signal,
              onProgress: (detail, done, total) => {
                this.emitOverlay(
                  'reading',
                  `Checking professor emails · ${emailSrc.name}`,
                  detail,
                  done,
                  Math.max(1, total),
                  true,
                  undefined,
                  undefined,
                  { step: 'finding-work', item: emailSrc.name, itemIndex: done + 1, itemTotal: total }
                )
              }
            })

            if (readRes.needsSignIn) {
              this.log(
                'warn',
                `[Email Sweep] ${emailSrc.name} needs sign-in — open Settings → School and sign-in to sign in to school email.`
              )
              const alert = uncheckedClassAlert({
                courseName: emailSrc.name,
                label: emailSrc.name,
                url: emailSrc.url,
                why: 'sign in to school email in Settings first',
                missionId: combined.id,
                index: combined.items.length
              })
              combined = mergeMissionPlans(combined, { ...combined, items: [alert] })
              continue
            }

            if (!readRes.ok) {
              this.log('warn', `[Email Sweep] ${emailSrc.name}: ${readRes.error || 'could not read inbox'}`)
              continue
            }

            if (readRes.threads.length === 0) {
              this.log(
                'info',
                `[Email Sweep] ${emailSrc.name}: scanned ${readRes.scannedRows} inbox row(s) — no new professor emails.`
              )
              continue
            }

            const extraction = await extractEmailAssignmentsAndUpdates({
              apiKey,
              backupApiKey: this.getBackupKey(),
              model: settings.model,
              threads: readRes.threads,
              enrolledCourses: mappedCourseNames,
              existingItems: combined.items.map((it) => ({
                course: it.course,
                title: it.title,
                dueLabel: it.dueLabel
              })),
              signal: run.signal
            })

            const merged = applyEmailSweepToMission({
              mission: combined,
              extraction,
              emailUrl: emailSrc.url,
              defaultCompletionMode: settings.defaultCompletionMode,
              courseContext: this.courseContextStore
            })
            combined = merged.mission
            this.mission = { ...combined, status: 'scanning' }
            this.broadcastMission()
            this.log(
              'info',
              `[Email Sweep] ${emailSrc.name}: scanned ${readRes.scannedRows} row(s) → ${readRes.threads.length} professor email(s) → +${merged.addedTasks} new, ${merged.updatedTasks} updated, ${merged.savedNotes} note(s) saved.`
            )
          } catch (emailErr) {
            if (run.signal.aborted || isAbortLikeError(emailErr)) break
            this.log(
              'warn',
              `[Email Sweep] ${emailSrc.name} skipped cleanly (${emailErr instanceof Error ? emailErr.message : String(emailErr)})`
            )
          }
        }
      }

      if (!run.signal.aborted && destinations.length > 0 && activeTab.url.split('#')[0] !== startUrl.split('#')[0]) {
        await navigateBrowserTabAndWait(activeTab, startUrl, run.signal, 9000, 'skip')
      }

      // Exclude any items belonging to paused/disabled classes in the user's Course Map
      const pausedCourses = this.courseMap.list().filter((c) => !c.enabled)
      if (pausedCourses.length > 0) {
        combined.items = combined.items.filter(
          (item) => !pausedCourses.some((pc) => this.courseNameMatchesItem(pc.name, item.course))
        )
      }
      this.dropSelfTrackingFrom(combined, dueClasses)

      const finalTasks = combined.items.filter((i) => i.bucket === 'task').length
      const finalAlerts = combined.items.filter((i) => i.bucket !== 'task').length
      combined.summary = `${finalTasks} assignment${finalTasks === 1 ? '' : 's'} · ${finalAlerts} alert${
        finalAlerts === 1 ? '' : 's'
      }`
      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      combined.silentCourses = this.computeSilentCourses(discovered, combined.items, startUrl)

      // Preserve finished / ready-review work, deliverables, results & user preferences across Daily Sweeps
      const prevItems = this.mission?.items ?? []
      if (prevItems.length > 0) {
        const keyOf = (i: (typeof prevItems)[number]): string =>
          (i.url || `${i.course}::${i.title}`).toLowerCase().replace(/#.*$/, '').trim()
        const prevByKey = new Map(prevItems.map((i) => [keyOf(i), i]))
        const seenKeys = new Set<string>()
        combined.items = combined.items.map((fresh) => {
          const k = keyOf(fresh)
          seenKeys.add(k)
          const old = prevByKey.get(k)
          if (!old) return fresh
          const keepStatus =
            old.status === 'completed' || old.status === 'ready-review' || old.status === 'flagged'
          return {
            ...fresh,
            id: old.id,
            completionMode: old.completionMode,
            ...(old.topicHint ? { topicHint: old.topicHint } : {}),
            ...(old.studentQuestion ? { studentQuestion: old.studentQuestion } : {}),
            ...(keepStatus
              ? {
                  status: old.status,
                  selected: false,
                  filledCount: old.filledCount,
                  totalFields: old.totalFields,
                  note: old.note,
                  deliverable: old.deliverable,
                  result: old.result
                }
              : {})
          }
        })
        // Keep recently completed items in Done even if the portal dropped them from its open due list
        for (const old of prevItems) {
          if (old.status === 'completed' && !seenKeys.has(keyOf(old))) {
            combined.items.push(old)
          }
        }
      }

      this.mission = combined
      this.broadcastMission()

      if (run.signal.aborted) {
        return { ok: false, mission: combined, error: 'Stopped checking for new work.' }
      }

      const taskCount = combined.items.filter((i) => i.bucket === 'task' && i.status !== 'completed').length
      this.log(
        'success',
        taskCount > 0
          ? `Daily Sweep complete: ${taskCount} open assignment(s) across ${totalSteps} stop(s).`
          : `Up to date — no new work found across ${totalSteps} stop(s).`
      )
      this.emitHud(taskCount > 0 ? `Sweep (${taskCount})` : 'Up to date', 'success', 3500)
      this.emitOverlay(
        'done',
        taskCount > 0
          ? `Checked · ${taskCount} task${taskCount === 1 ? '' : 's'} to do`
          : 'Up to date — no new work found',
        'Your list is on Today',
        totalSteps,
        totalSteps,
        false,
        4500
      )
      this.window.show()
      return { ok: true, mission: combined }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.mission, true)) this.broadcastMission()
        return { ok: false, mission: this.mission, error: 'Stopped checking for new work.' }
      }
      if (settleScanningStatus(this.mission, false)) this.broadcastMission()
      const errMsg = describeError(error, settings.model)
      this.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.endPosition()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Universal Discovery Explorer (Zero site templates):
   * 1) Checks local Campus Memory for previously learned high-signal pages on this school's domain.
   * 2) When deepCourses is enabled OR the home dashboard didn't list individual assignments,
   *    uses the Universal Action Map [E1..E120] + AI Navigator to dynamically open tabs/courses/views,
   *    extract specific assignment titles & deadlines, and save productive routes to Campus Memory.
   */
  private async explorePortalUniversally(params: {
    basePlan: PortalMissionPlan
    portalUrl: string
    tabTarget: BrowserTabTarget
    sourcePrefix?: string
    deepCourses: boolean
    apiKey: string
    model: string
    signal: AbortSignal
  }): Promise<PortalMissionPlan> {
    let plan = params.basePlan
    let activeTarget = params.tabTarget
    const homeTaskCount = plan.items.filter((i) => i.bucket === 'task').length
    const learnedRoutes = this.campusMemory.getRoutesForUrl(params.portalUrl, 4)

    const shouldExplore =
      params.deepCourses || learnedRoutes.length > 0 || homeTaskCount < 2
    if (!shouldExplore || params.signal.aborted) return plan

    const visited = new Set<string>([params.portalUrl.split('#')[0]])
    const targets: Array<{ label: string; url?: string; elementId?: string }> = []
    let latestPortalMap: Awaited<ReturnType<typeof captureBrowserUniversalActionMap>> = null

    for (const r of learnedRoutes) {
      if (visited.has(r.url)) continue
      targets.push({ label: r.label, url: r.url })
    }

    if (targets.length < 4 && (params.deepCourses || homeTaskCount < 2)) {
      if (activeTarget.url.split('#')[0] !== params.portalUrl.split('#')[0]) {
        const nav = await navigateBrowserTabAndWait(activeTarget, params.portalUrl, params.signal)
        if (!nav || params.signal.aborted) return plan
        activeTarget = nav
      }

      const actionMap = await captureBrowserUniversalActionMap(activeTarget)
      latestPortalMap = actionMap
      if (actionMap && !actionMap.safetyFlag && !params.signal.aborted) {
        const picked = await decideDiscoveryTargets({
          apiKey: params.apiKey,
          backupApiKey: this.getBackupKey(),
          model: params.model,
          actionMap,
          visitedUrls: visited,
          maxTargets: Math.max(1, 5 - targets.length),
          signal: params.signal,
          onRateLimitWait: (sec) => {
            this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              'Paused cleanly during universal portal discovery',
              0,
              0,
              true
            )
          }
        })
        for (const p of picked) {
          const cleanHref = p.href ? p.href.split('#')[0] : ''
          if (cleanHref && targets.some((t) => t.url === cleanHref)) continue
          targets.push({ label: p.label, url: p.href || undefined, elementId: p.elementId })
        }
      }
    }

    const maxHops = Math.min(5, targets.length)
    for (let i = 0; i < maxHops; i++) {
      if (params.signal.aborted) break
      const t = targets[i]
      if (t.url && visited.has(t.url.split('#')[0])) continue

      this.emitOverlay(
        'reading',
        `Exploring ${i + 1}/${maxHops} · ${t.label}`,
        'Finding exact assignment titles, due dates & announcements…',
        i,
        maxHops,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: t.label, itemIndex: i + 1, itemTotal: maxHops }
      )

      let reachedUrl = ''
      if (t.url) {
        const addrGate = gateReadingWalkAddress(t.url)
        if (!addrGate.allowed) {
          this.log('warn', `[Discovery] Not opening ${redactUrlForTrace(t.url)} — ${addrGate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'discovery', label: t.label.slice(0, 60), effect: addrGate.effect })
          continue
        }
        const loaded = await navigateBrowserTabAndWait(activeTarget, t.url, params.signal)
        if (!loaded || params.signal.aborted) continue
        activeTarget = loaded
        reachedUrl = loaded.url
      } else if (t.elementId) {
        let reloaded = false
        if (activeTarget.url.split('#')[0] !== params.portalUrl.split('#')[0]) {
          const back = await navigateBrowserTabAndWait(activeTarget, params.portalUrl, params.signal)
          if (!back || params.signal.aborted) continue
          activeTarget = back
          latestPortalMap = await captureBrowserUniversalActionMap(activeTarget)
          reloaded = true
        }
        const pickedEl = resolveReloadedNavElement(latestPortalMap, { elementId: t.elementId, label: t.label }, reloaded)
        const clkGate = gateReadingWalkClick(pickedEl)
        if (!clkGate.allowed) {
          this.log('warn', `[Discovery] ${t.label}: ${clkGate.reason}`)
          this.flightRecorder.record('click_blocked', { stage: 'discovery', label: (pickedEl?.label || t.label).slice(0, 60), effect: clkGate.effect })
          continue
        }
        const clicked = await clickBrowserNavElement(activeTarget, pickedEl!.id, params.signal)
        if (!clicked.ok || params.signal.aborted) continue
        reachedUrl = clicked.url
        activeTarget = { ...activeTarget, url: reachedUrl }
      } else {
        continue
      }

      if (reachedUrl) visited.add(reachedUrl.split('#')[0])
      const subCaptured = await captureExternalPortalScout(activeTarget)
      if (!subCaptured || params.signal.aborted) continue
      activeTarget = subCaptured.target

      const subPlan = await scoutPortalDashboard({
        apiKey: params.apiKey,
        backupApiKey: this.getBackupKey(),
        model: params.model,
        scout: subCaptured.scout,
        sourceName: params.sourcePrefix ? `${params.sourcePrefix} · ${t.label}` : t.label,
        writingVoice: this.voiceStore.getProfile(),
        pacingMode: plan.pacingMode,
        missionId: this.nextMissionId++,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec,
            `Paused · resuming in ${formatWaitDuration(sec)}`,
            `Paused cleanly while reading ${t.label}`,
            i,
            maxHops,
            true
          )
        }
      })

      const foundCount = subPlan.items.length
      if (foundCount > 0 && reachedUrl) {
        this.campusMemory.recordProductiveRoute(params.portalUrl, reachedUrl, t.label, foundCount)
      }
      plan = mergeMissionPlans(plan, subPlan)
    }

    return plan
  }

  async scanPortal(
    preCaptured?: { target: BrowserTabTarget; scout: PortalScoutSnapshot } | null,
    opts?: { merge?: boolean; deepCourses?: boolean; sourceName?: string }
  ): Promise<{ ok: boolean; mission: PortalMissionPlan | null; error?: string }> {
    if (this.run) {
      return { ok: false, mission: this.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        mission: this.mission,
        error: 'Add an API key under Settings → Advanced first.'
      }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    const previousMission = opts?.merge ? this.mission : null
    const missionId = previousMission?.id ?? this.nextMissionId++
    if (!previousMission) {
      this.mission = {
        id: missionId,
        portalTitle: preCaptured?.scout.title || 'School Portal',
        portalUrl: preCaptured?.scout.url || '',
        scannedAt: Date.now(),
        pacingMode: this.mission?.pacingMode ?? 'balanced',
        status: 'scanning',
        summary: 'Scanning full page top-to-bottom for assignments, emails & deadlines…',
        currentItemId: null,
        items: []
      }
      this.broadcastMission()
    }

    try {
      this.setStatus('capturing')
      this.emitHud('Scanning page…', 'working')
      this.emitOverlay(
        'reading',
        opts?.merge ? 'Scanning & merging page…' : 'Scanning page top-to-bottom…',
        'Capturing every assignment, due date, email & announcement',
        0,
        0,
        true
      )

      // App-browser mode (no tab handed in): the app's own tab on the portal, or a new one not shown
      let appStartTab: BrowserTabTarget | null = null
      if (!preCaptured) {
        const appStart = await this.appBrowserStart(run.signal, 'Scanning your portal')
        if (appStart && 'error' in appStart) {
          if (!previousMission && this.mission) {
            this.mission = { ...this.mission, status: 'error', error: appStart.error }
            this.broadcastMission()
          }
          return { ok: false, mission: this.mission, error: appStart.error }
        }
        appStartTab = appStart ? appStart.tab : null
      }
      const captured =
        preCaptured ?? (appStartTab ? await captureExternalPortalScout(appStartTab) : await captureExternalPortalScout())
      if (!captured) {
        const msg =
          'Open your school dashboard, email inbox, or homework site in Chrome, Safari, Brave, Edge, or Arc first (with Allow JavaScript from Apple Events enabled).'
        if (!previousMission && this.mission) {
          this.mission = { ...this.mission, status: 'error', error: msg }
          this.broadcastMission()
        }
        this.emitOverlay('error', 'No browser tab detected', msg, 0, 0, false, 4500)
        return { ok: false, mission: this.mission, error: msg }
      }

      const { target: tabTarget, scout } = captured
      this.missionTabTarget = tabTarget
      if (
        !opts?.merge &&
        /^https?:\/\//i.test(scout.url) &&
        !isLoginWallSnapshot(scout) &&
        (looksLikePortalDashboard(null, scout) || !this.store.getSettings().portalHomeUrl)
      ) {
        this.store.update({ portalHomeUrl: scout.url })
      }

      this.setStatus('thinking')
      this.emitHud('Organizing queue…', 'working')
      this.emitOverlay(
        'solving',
        'Extracting exact assignments & deadlines…',
        'Prioritizing critical exams, urgent due dates & emails',
        0,
        0,
        true
      )

      let plan = await scoutPortalDashboard({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        scout,
        sourceName: opts?.sourceName,
        writingVoice: this.voiceStore.getProfile(),
        pacingMode: this.mission?.pacingMode ?? 'balanced',
        missionId,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec,
            `Paused · resuming in ${formatWaitDuration(sec)}`,
            'Paused cleanly on portal scan — will continue automatically',
            0,
            0,
            true
          )
        }
      })

      const discoveredFromScan = (plan as PortalMissionPlan & {
        discoveredCourses?: Array<{ name: string; courseUrl: string }>
      }).discoveredCourses

      // Universal Discovery Explorer + Campus Memory (zero site-specific URL rules)
      plan = await this.explorePortalUniversally({
        basePlan: plan,
        portalUrl: scout.url,
        tabTarget,
        sourcePrefix: opts?.sourceName,
        deepCourses: Boolean(opts?.deepCourses),
        apiKey,
        model: settings.model,
        signal: run.signal
      })

      const finalPlan = previousMission ? mergeMissionPlans(previousMission, plan) : plan
      finalPlan.silentCourses = this.computeSilentCourses(
        discoveredFromScan,
        finalPlan.items,
        scout.url
      )
      this.mission = finalPlan
      this.broadcastMission()

      const taskCount = finalPlan.items.filter((i) => i.bucket === 'task').length
      const alertCount = finalPlan.items.filter((i) => i.bucket !== 'task').length
      this.log(
        'success',
        `Portal Scout ready: ${taskCount} task(s) & ${alertCount} alert(s) awaiting approval.`
      )
      this.emitHud(`Queue ready (${taskCount})`, 'success', 3500)
      this.emitOverlay(
        'done',
        `Found ${taskCount} task${taskCount === 1 ? '' : 's'}`,
        'Your list is on Today',
        taskCount,
        taskCount,
        false,
        4500
      )
      this.window.show()
      return { ok: true, mission: finalPlan }
    } catch (error) {
      if (run.signal.aborted) {
        if (this.mission) {
          this.mission.status = 'stopped'
          this.broadcastMission()
        }
        return { ok: false, mission: this.mission, error: 'Scan stopped.' }
      }
      const errMsg = describeError(error, settings.model)
      if (this.mission && !previousMission) {
        this.mission.status = 'error'
        this.mission.error = errMsg
        this.broadcastMission()
      }
      this.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  /** Sweep across ALL saved School Sources (University Portal, Email Inbox, VitalSource, WebAssign, etc.) */
  async scanAllPortalSources(opts?: {
    deepCourses?: boolean
  }): Promise<{ ok: boolean; mission: PortalMissionPlan | null; error?: string }> {
    if (this.run) {
      return { ok: false, mission: this.mission, error: 'Another task is currently running.' }
    }
    const sources = this.store.getSettings().portalSources
    if (sources.length === 0) {
      return {
        ok: false,
        mission: this.mission,
        error: 'Add at least one School Source (portal, email, or homework site) first.'
      }
    }
    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      return { ok: false, mission: this.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    const missionId = this.nextMissionId++
    let combined: PortalMissionPlan | null = null
    this.mission = {
      id: missionId,
      portalTitle: `Scanning ${sources.length} School Source${sources.length === 1 ? '' : 's'}…`,
      portalUrl: sources[0].url,
      scannedAt: Date.now(),
      pacingMode: this.mission?.pacingMode ?? 'balanced',
      status: 'scanning',
      summary: `Checking ${sources.map((s) => s.name).join(', ')}…`,
      currentItemId: null,
      items: []
    }
    this.broadcastMission()

    try {
      // App-browser mode: the app's own tab on the portal (or a new one, not shown); signed out → no start
      const appStart = await this.appBrowserStart(run.signal, 'Scanning your sources')
      if (appStart && 'error' in appStart) {
        this.mission = { ...this.mission!, status: 'error', error: appStart.error }
        this.broadcastMission()
        return { ok: false, mission: this.mission, error: appStart.error }
      }
      let activeTab = appStart ? appStart.tab : this.missionTabTarget ?? (await detectActiveBrowserTab())
      if (!activeTab) {
        void shell.openExternal(sources[0].url)
        await delay(1400, run.signal)
        activeTab = await detectActiveBrowserTab()
      }
      if (!activeTab) {
        const msg = 'Open Chrome or Safari first so Autopilot can scan your saved sources.'
        this.mission = { ...this.mission!, status: 'error', error: msg }
        this.broadcastMission()
        return { ok: false, mission: this.mission, error: msg }
      }
      this.missionTabTarget = activeTab

      for (let i = 0; i < sources.length; i++) {
        if (run.signal.aborted) break
        const src = sources[i]
        this.setStatus('capturing')
        this.emitHud(`Source ${i + 1}/${sources.length}`, 'working')
        this.emitOverlay(
          'reading',
          `Source ${i + 1}/${sources.length} · ${src.name}`,
          'Scrolling full page to capture every task, email & due date…',
          i,
          sources.length,
          true
        )

        const loaded = await navigateBrowserTabAndWait(activeTab, src.url, run.signal)
        if (!loaded || run.signal.aborted) continue
        activeTab = loaded

        const captured = await captureExternalPortalScout(activeTab)
        if (!captured || run.signal.aborted) continue
        activeTab = captured.target
        const { scout } = captured

        this.setStatus('thinking')
        this.emitOverlay(
          'solving',
          `Source ${i + 1}/${sources.length} · Reading ${src.name}`,
          'Extracting specific assignments, dates & messages…',
          i,
          sources.length,
          true
        )

        let srcPlan = await scoutPortalDashboard({
          apiKey,
          backupApiKey: this.getBackupKey(),
          model: settings.model,
          scout,
          sourceName: src.name,
          writingVoice: this.voiceStore.getProfile(),
          pacingMode: this.mission?.pacingMode ?? 'balanced',
          missionId: this.nextMissionId++,
          signal: run.signal,
          onRateLimitWait: (sec) => {
            this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              `Paused cleanly on ${src.name} — will continue automatically`,
              i,
              sources.length,
              true
            )
          }
        })

        if (src.kind === 'portal' && !run.signal.aborted) {
          srcPlan = await this.explorePortalUniversally({
            basePlan: srcPlan,
            portalUrl: scout.url,
            tabTarget: activeTab,
            sourcePrefix: src.name,
            deepCourses: Boolean(opts?.deepCourses),
            apiKey,
            model: settings.model,
            signal: run.signal
          })
        }

        combined = mergeMissionPlans(combined, srcPlan)
        this.mission = { ...combined, status: 'scanning' }
        this.broadcastMission()
      }

      if (!combined) {
        const msg =
          'Could not read any saved sources — verify you are logged in inside Chrome or Safari.'
        this.mission = { ...this.mission!, status: 'error', error: msg }
        this.broadcastMission()
        return { ok: false, mission: this.mission, error: msg }
      }

      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      this.mission = combined
      this.broadcastMission()

      const taskCount = combined.items.filter((i) => i.bucket === 'task').length
      this.emitHud(`Unified (${taskCount})`, 'success', 3500)
      this.emitOverlay(
        'done',
        `Scanned ${sources.length} source${sources.length === 1 ? '' : 's'} · ${taskCount} task(s)`,
        'Your list is on Today',
        sources.length,
        sources.length,
        false,
        4500
      )
      this.window.show()
      return { ok: true, mission: combined }
    } catch (error) {
      const errMsg = describeError(error, settings.model)
      if (this.mission) {
        this.mission.status = 'error'
        this.mission.error = errMsg
        this.broadcastMission()
      }
      this.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  getFlightTrace(): { file: string | null; events: FlightEvent[] } {
    return {
      file: this.flightRecorder.getLatestFile(),
      events: this.flightRecorder.getRecentEvents(200)
    }
  }

  /**
   * Strictly scoped helper for the dev-only loopback harness: selects ONLY a single Cengage/WebAssign
   * task matching `titleMatch`, deselects everything else, and resets it to `pending` so autonomous
   * test-fix cycles never touch any other class or assignment.
   */
  prepareScopedCengageTask(
    titleMatch: string,
    mode: PortalMissionPlan['items'][number]['completionMode'] = 'fill-and-review'
  ): { ok: boolean; itemId?: string; title?: string; error?: string } {
    if (this.run) return { ok: false, error: 'Another task is already running.' }
    if (!this.mission) return { ok: false, error: 'No saved mission workload available.' }
    const needle = titleMatch.trim().toLowerCase()
    const target = this.mission.items.find(
      (i) =>
        i.bucket === 'task' &&
        i.title.toLowerCase().includes(needle) &&
        (/webassign\.net|cengage/i.test(i.url) || /webassign|cengage|econ-?321/i.test(`${i.sourceName || ''} ${i.course}`))
    )
    if (!target) {
      return { ok: false, error: `No scoped Cengage/WebAssign task matching "${titleMatch}" found.` }
    }
    for (const i of this.mission.items) {
      i.selected = i.id === target.id
    }
    target.status = 'pending'
    target.completionMode = mode
    target.note = undefined
    target.filledCount = 0
    target.totalFields = 0
    this.mission.status = 'awaiting-approval'
    this.broadcastMission()
    return { ok: true, itemId: target.id, title: target.title }
  }

  async runMission(opts?: PortalRunMissionOptions): Promise<void> {
    if (this.run || !this.mission) return
    const queue = selectRunQueue(this.mission.items, opts).sort(comparePortalItemsByDueDate)
    if (queue.length === 0) return

    const { key: apiKey } = this.store.getApiKey()
    if (!apiKey) {
      this.fail('No API key configured — add one under Settings → Advanced.', 'No API key')
      return
    }

    // Test-build floor (portal/safety/persist-gate.ts `testBuildRunMode`): in a test build every selected
    // item's mode passes through `agentRunMode`, so a submit mode runs as Review First unless the
    // owner started the app with AUTOFILL_DEV_ALLOW_SUBMIT=1. The student's choice on the item is kept;
    // only this run uses the floor. Packaged builds are not affected.
    const runModes = new Map(
      queue.map((q) => [q.id, testBuildRunMode(q.completionMode, { isPackaged: app.isPackaged, env: process.env })] as const)
    )

    const settings = this.store.getSettings()
    const run = new AbortController()
    this.run = run
    this.missionPaused = false
    this.skipCurrentTask = false
    this.registerAbortKey()
    this.overlay.clearDismissed()

    this.mission.status = 'running'
    this.mission.error = undefined
    this.broadcastMission()
    this.flightRecorder.startRun(queue.map((q) => q.title).join('_'), {
      taskCount: queue.length,
      pacingMode: this.mission.pacingMode,
      model: settings.model
    })

    const pacing = this.mission.pacingMode
    const speedForPacing: AutoFillSpeed =
      pacing === 'human' ? 'smooth' : pacing === 'express' ? 'instant' : 'fast'

    const waitIfPaused = async (): Promise<boolean> => {
      while (this.missionPaused && !run.signal.aborted && !this.skipCurrentTask) {
        await delay(250, run.signal)
      }
      return !run.signal.aborted
    }

    const waitHumanPause = async (signal: AbortSignal): Promise<void> => {
      if (pacing === 'express') {
        await delay(40, signal)
      } else if (pacing === 'balanced') {
        await delay(300, signal)
      } else {
        // Human-paced natural reading/thinking pause (1.6s - 3.6s)
        const ms = 1600 + Math.floor(Math.random() * 2000)
        await delay(ms, signal)
      }
    }

    let completedTasks = 0
    const totalTasks = queue.length

    try {
      // App-browser mode: the app's own tab on the portal (or a new one, not shown). Signed out → the
      // run does not start; the status bar offers the sign-in (never opened by itself mid-run).
      const appStart = await this.appBrowserStart(run.signal, 'Run')
      if (appStart && 'error' in appStart) {
        this.fail(appStart.error, appStart.state === 'signed-out' ? 'Sign in needed' : 'Not started')
        if (appStart.state === 'signed-out') this.offerSchoolSignIn(SIGN_IN_TO_CONTINUE, 'Run', true)
        else if (appStart.state === 'not-set-up') this.offerSchoolSignIn(ADD_SCHOOL_ADDRESS_FIRST, 'Run', false)
        return
      }
      const baseTab = appStart ? appStart.tab : this.missionTabTarget ?? (await detectActiveBrowserTab())
      let anchorTab = baseTab
      // eval seam (docs/quality/process.md §0): an eval run never opens the system browser
      if (!anchorTab && !isEvalMode()) {
        void shell.openExternal(queue[0].url)
        await delay(1400, run.signal)
        anchorTab = await detectActiveBrowserTab()
      }
      if (!anchorTab) {
        this.fail('Open Chrome or Safari first so Autopilot can run your queued tasks.', 'No browser')
        return
      }
      this.missionTabTarget = anchorTab
      let runnerTab = anchorTab
      const portalHost = this.getHostname(this.mission.portalUrl || anchorTab.url)
      const getUrlPath = (u: string): string => {
        try {
          return new URL(u).pathname.replace(/\/+$/, '').toLowerCase()
        } catch {
          return ''
        }
      }

      for (let tIdx = 0; tIdx < queue.length; tIdx++) {
        if (run.signal.aborted) break
        if (!(await waitIfPaused())) break

        const item = queue[tIdx]
        this.skipCurrentTask = false
        const taskAbort = new AbortController()
        this.currentTaskAbort = taskAbort
        const taskSignal = AbortSignal.any([run.signal, taskAbort.signal])

        item.status = 'running'
        const voiceProf = this.voiceStore.getProfile()
        this.telemetry.startTask({
          taskId: item.id,
          course: item.course,
          taskType: item.workLane || item.itemType || 'assignment',
          voiceActive: voiceProf.strength !== 'off' && voiceProf.samples.length > 0
        })
        item.filledCount = 0
        item.totalFields = 0
        item.note = undefined
        item.questionNeeded = undefined
        item.pagePopupBlocked = undefined
        // Every run starts fresh: a file from an earlier run (e.g. a saved draft) must not make this
        // run end as "deliverable ready" and skip its own checks (live 2026-12-10).
        item.deliverable = undefined
        item.result = undefined
        this.mission.currentItemId = item.id
        this.courseFirstItem = item.url
          ? { title: item.title, url: item.url, ...(item.studentQuestion ? { studentQuestion: item.studentQuestion } : {}) }
          : null
        // What this task may do on the page: every mode decision below reads this policy
        const runMode = runModes.get(item.id) ?? { mode: item.completionMode, downgraded: false }
        const policy = executionPolicy(runMode.mode)
        if (runMode.downgraded) item.note = TEST_BUILD_DOWNGRADE_NOTE
        this.broadcastMission()

        this.log(
          'info',
          `[Autopilot ${tIdx + 1}/${totalTasks}] Opening "${item.title}" (${item.course})…`
        )
        if (runMode.downgraded) {
          this.log('warn', `[Safety] ${TEST_BUILD_DOWNGRADE_NOTE} ("${item.title}" runs as ${policy.label}.)`)
          this.flightRecorder.record('mode_downgraded', { title: item.title, asked: item.completionMode, mode: runMode.mode })
        }
        this.emitHud(runMode.downgraded ? `Task ${tIdx + 1}/${totalTasks} · Submitting is off in test builds` : `Task ${tIdx + 1}/${totalTasks}`, 'working')
        this.position.startTask({ course: item.course, task: item.title, taskIndex: tIdx + 1, taskTotal: totalTasks })
        this.emitOverlay(
          'reading',
          `Task ${tIdx + 1}/${totalTasks} · ${item.course}`,
          `Opening ${item.title}…`,
          completedTasks,
          totalTasks,
          true,
          undefined,
          undefined,
          { step: 'reading-assignment' }
        )

        const taskStarted = Date.now()
        const taskItems: AutoFillRunItem[] = []
        let taskFilled = 0
        let taskTotal = 0
        let taskSkipped = 0
        let taskFailed = 0
        // What this task did, for its result block on Today (task-outcome.ts buildTaskResult)
        const outcome: Pick<TaskOutcomeFacts, 'prepared' | 'submitted' | 'sources' | 'draft' | 'written'> = { prepared: 0, submitted: false, sources: [], draft: '' }
        this.taskChecks.delete(item.id)
        // The save watch over this task's writes (browser/typing-save-watch.ts): always stopped below
        let typingWatch = null as TypingSaveWatch | null

        try {
          // 1) Resolve destination URL — if this task belongs to an external courseware platform
          //    (e.g. WebAssign/Cengage/Pearson), prefer the live already-open external tab's fresh URL
          //    whenever the queued URL is still a portal fallback or dashboard URL.
          let effectiveUrl = item.url
          const itemHost = this.getHostname(item.url)
          const isExternalUrl = Boolean(itemHost && portalHost && itemHost !== portalHost)
          const mappedCourse = this.courseMap
            .list()
            .find((c) => this.courseNameMatchesItem(c.name, item.course))
          const isExternalCourse = mappedCourse?.location === 'external'

          if (isExternalUrl || isExternalCourse) {
            // Only override item.url with the course's external workUrl when item.url is missing
            // or points to a generic course/portal home page — NEVER clobber a direct in-portal
            // quiz, dropbox, wizard, or assignment URL!
            const itemPath = getUrlPath(effectiveUrl)
            const isDirectPortalTask =
              !isExternalUrl &&
              Boolean(effectiveUrl) &&
              !/\/(home|dashboard|course\/[^/]+)\/?$/i.test(itemPath)
            if (!isDirectPortalTask) {
              const matchedExtTab = await findMatchingOpenBrowserTab(anchorTab, {
                workUrl: isExternalUrl ? item.url : mappedCourse?.workUrl,
                workLabel: mappedCourse?.workLabel || item.sourceName || item.course,
                excludePortalDomain: portalHost
              })
              if (matchedExtTab) {
                const extPath = getUrlPath(matchedExtTab.url)
                if (!isExternalUrl || (itemPath && itemPath === extPath)) {
                  effectiveUrl = matchedExtTab.url
                  this.log(
                    'info',
                    `[Autopilot] Routing "${item.title}" to signed-in external site (${this.getHostname(matchedExtTab.url)}).`
                  )
                }
              } else if (!isExternalUrl && mappedCourse?.workUrl) {
                effectiveUrl = mappedCourse.workUrl
              }
            }
          }

          // 2) Reuse an already-open tab for THIS EXACT assignment if the student already has it open
          //    (avoids spawning duplicate WebAssign/Cengage tabs on re-runs!). Otherwise open a fresh
          //    dedicated tab for Review First / Step-by-Step / External tasks.
          const keepTabOpen = policy.keepTabOpen
          const openDedicated = keepTabOpen || isExternalUrl || isExternalCourse
          let activeTab: BrowserTabTarget | null = null
          let openedDedicatedTab = false
          // Set when the task's page is a to-do list (its progress checkboxes are never ticked).
          let todoChecklist: NonNullable<DomPageSnapshot['selfTracking']> | null = null

          const effectiveHost = this.getHostname(effectiveUrl)
          if (effectiveHost) {
            const openTabs = await listBrowserWindowTabs(anchorTab.appName, anchorTab.engine, anchorTab.windowId)
            // Same address, or a title no other checklist item shares (two courses can both have
            // a "Final Project" on one LMS — never hand one course's page to another's task)
            const existingAssignTab = findReusableAssignmentTab(
              openTabs,
              item,
              effectiveUrl,
              (this.mission?.items ?? queue).map((i) => i.title)
            )
            if (existingAssignTab) {
              activeTab = existingAssignTab
              openedDedicatedTab = true
              this.log(
                'info',
                `[Autopilot ${tIdx + 1}/${totalTasks}] Reusing already-open "${item.title}" tab on ${effectiveHost}.`
              )
            }
          }

          if (!activeTab) {
            this.log(
              'info',
              `[Autopilot ${tIdx + 1}/${totalTasks}] Navigating to ${effectiveHost || 'page'} (${openDedicated ? 'new tab' : 'runner tab'})…`
            )
            if (openDedicated) {
              const freshTab = await openNewBrowserTab(anchorTab, effectiveUrl, taskSignal)
              if (freshTab) {
                activeTab = freshTab
                openedDedicatedTab = true
              }
            }
            if (!activeTab && !taskSignal.aborted) {
              const navTab = await navigateBrowserTabAndWait(runnerTab, effectiveUrl, taskSignal)
              if (navTab) {
                activeTab = navTab
                runnerTab = navTab
              }
            }
          }

          this.flightRecorder.record('task_open', {
            title: item.title,
            course: item.course,
            mode: policy.mode,
            url: redactUrlForTrace(activeTab?.url || effectiveUrl),
            reusedTab: Boolean(activeTab && activeTab.url !== effectiveUrl)
          })

          if (taskSignal.aborted) {
            item.status = this.skipCurrentTask ? 'skipped' : 'pending'
            this.broadcastMission()
            continue
          }
          if (!activeTab) {
            item.status = 'error'
            item.note = 'Page failed to load.'
            this.broadcastMission()
            continue
          }
          this.lastTaskTab = activeTab

          // Open writing (discussion post, journal, short answer…): see portal/writing/open-writing.ts
          // How the work is handed in (course data, portal/course/hand-in.ts) decides the kind of task when the item carries it
          let writingTask: OpenWritingTask = detectOpenWritingTask({ title: item.title, itemType: item.itemType, handIn: item.handIn })
          if (item.handIn?.length) {
            this.log('info', `[Autopilot] "${item.title}": the course data says it is handed in as ${item.handIn.join(' or ')} — ${writingTask.reason || 'its words decide'}.`)
            this.flightRecorder.record('hand_in', { handIn: item.handIn, route: handInRoute(item.handIn), writing: writingTask.isWriting, kind: writingTask.kind })
          }
          let writingPromptText = ''
          let writingPlan: WritingPlan | null = null
          const writingWritten: Array<{ label: string; value: string; kind?: string }> = []
          // Subject already in the editor when the task started (kept, not rewritten)
          let writingExistingSubject = ''
          let writingRevealTried = false
          // No compose or reply control known on a writing task: the multi-line boxes shown before the
          // task chooser's click, to judge by outcome whether it opened a place to write
          let chooserOpensEditor: DomPageSnapshot['fields'] | null = null
          // The editor was opened by the app (a click that persists nothing: Reply, Compose, New thread)
          let editorRevealed = false
          /** Opens a writing task's editor from `from`; returns the outcome and the tab it ended on. */
          const openWritingEditor = async (
            from: BrowserTabTarget
          ): Promise<{ rev: Awaited<ReturnType<typeof revealWritingEditor>>; tab: BrowserTabTarget }> => {
            let revealTab: BrowserTabTarget = from
            let lastRevealMap: Awaited<ReturnType<typeof captureBrowserUniversalActionMap>> = null
            const rev = await revealWritingEditor({
              captureActionMap: async () => (lastRevealMap = await captureBrowserUniversalActionMap(revealTab)),
              click: async (id) => {
                const pickedEl = lastRevealMap?.elements.find((e) => e.id === id)
                const gate = pickedEl
                  ? gateControlClick(navControlDescription(pickedEl), policy.mode)
                  : gateTaskActionClick(pickedEl, policy.mode)
                if (!gate.allowed) {
                  this.log('warn', `[Autopilot] Writing reveal blocked: ${gate.reason}`)
                  this.flightRecorder.record('click_blocked', { stage: 'writing-reveal', label: (pickedEl?.label || '').slice(0, 60), effect: gate.effect })
                  return { ok: false }
                }
                const c = await clickAndFollowNewTab(revealTab, pickedEl!.id, taskSignal)
                if (c.ok) revealTab = c.target
                if (c.ok && c.openedNewTab) openedDedicatedTab = true
                return c
              },
              recapture: () => recaptureBrowserDomSnapshot(revealTab),
              ensureVisible: async () => {
                const vis = await bringBrowserTabToFront(revealTab)
                this.log('info', `[Autopilot] Writing task: showing the page before opening its editor (${vis}).`)
                this.flightRecorder.record('tab_brought_forward', { reason: 'writing-editor', visibility: vis })
                return vis
              },
              wait: (ms) => delay(ms, taskSignal),
              signal: taskSignal
            })
            this.log(rev.outcome === 'revealed' ? 'info' : 'warn', `[Autopilot] Writing task: ${rev.reason}.`)
            this.flightRecorder.record('writing_reveal', { outcome: rev.outcome, control: rev.control?.label.slice(0, 60) ?? null })
            return { rev, tab: revealTab }
          }
          let writingNoEditorWhy = 'no compose or reply button on the page'
          // Instructions found in the course for a page that says almost nothing (course-first)
          let courseHintTried = false
          let courseInstructionsHint = ''

          // 3) Universal Observe -> Decide -> Act gate & launch loop (up to 4 hops:
          //    e.g. click assignment on WebAssign list -> Start Quiz -> Confirm & Start -> questions)
          const clickedLaunchIds = new Set<string>()
          const followedEmbedded = new Set<string>()
          for (let launchHop = 0; launchHop < 4; launchHop++) {
            if (taskSignal.aborted) break
            const initialSnap = await recaptureBrowserDomSnapshot(activeTab)
            // Mid-run sign-in wall recovery (app-browser mode): if the school portal logged the
            // student out while opening this task, show the page, notify the student, and poll
            // until they finish signing in — resuming automatically with no manual Pause/Resume.
            if (launchHop === 0 && !isEvalMode() && this.appBrowserSelected() && settings.portalHomeUrl && !taskSignal.aborted) {
              const homeUrl = settings.portalHomeUrl
              const startHost = this.appStartHost()
              const tabAuthState = await signInStateOfTab(startHost, homeUrl, activeTab, taskSignal).catch(() => null)
              if (tabAuthState === 'signed-out' && !taskSignal.aborted) {
                this.setSchoolSignIn('signed-out')
                this.log('warn', `[Autopilot] "${item.title}": signed out of school portal — waiting for you to sign back in (will resume automatically).`)
                item.note = 'Signed out — sign in to your school portal to resume automatically.'
                this.broadcastMission()
                void bringBrowserTabToFront(activeTab)
                this.offerSchoolSignIn(SIGN_IN_TO_CONTINUE, item.title, true)
                const waited = await waitUntilSignedIn({
                  signal: taskSignal,
                  pollMs: 1500,
                  subscribeWake: (onWake) => {
                    this.signInWaiters.add(onWake)
                    return () => {
                      this.signInWaiters.delete(onWake)
                    }
                  },
                  probe: async () => {
                    if (this.schoolSignIn.state === 'signed-in') return true
                    const cur = await signInStateOfTab(startHost, homeUrl, activeTab!, taskSignal).catch(() => 'signed-out' as const)
                    if (cur === 'signed-in') return true
                    if (this.signInWindowTab) {
                      const winState = await signInStateOfTab(startHost, homeUrl, this.signInWindowTab, taskSignal).catch(() => 'signed-out' as const)
                      if (winState === 'signed-in') return true
                    }
                    return false
                  }
                })
                if (waited !== 'signed-in' || taskSignal.aborted) {
                  if (!taskSignal.aborted) {
                    item.status = 'flagged'
                    item.note = 'Sign in to your school portal, then click Do it again.'
                    this.broadcastMission()
                  }
                  break
                }
                this.setSchoolSignIn('signed-in')
                item.note = undefined
                this.broadcastMission()
                this.emitOverlay(
                  'reading',
                  `Task ${tIdx + 1}/${totalTasks} · ${item.course}`,
                  `Signed in — resuming ${item.title}…`,
                  completedTasks,
                  totalTasks,
                  true,
                  undefined,
                  undefined,
                  { step: 'reading-assignment' }
                )
                const reloaded = await navigateBrowserTabAndWait(activeTab, effectiveUrl, taskSignal)
                if (reloaded) activeTab = reloaded
                continue
              }
            }
            if (initialSnap) {
              // A page that takes payment details: nothing is typed or clicked in any mode (policy
              // `makePayments`); paying is left to the student.
              if ((initialSnap.paymentFieldCount ?? 0) > 0 && !policy.makePayments) {
                item.status = 'flagged'
                item.note = `${PAYMENT_LEFT_TO_STUDENT_NOTE}${openedDedicatedTab ? ' (left open in its tab)' : ''}`
                this.log('warn', `[Safety] "${item.title}": ${PAYMENT_LEFT_TO_STUDENT_NOTE}`)
                this.flightRecorder.record('payment_page', { title: item.title, paymentFields: initialSnap.paymentFieldCount })
                this.broadcastMission()
                break
              }
              // Safety promotion: if this page is ALREADY a proctored exam or non-form deliverable
              // (video recording / file dropbox), break immediately before touching any gate button!
              const preDeliv = detectDeliverablePage(initialSnap, {
                titleHint: item.title,
                itemTypeHint: item.itemType,
                handIn: item.handIn,
                handInFileTypes: item.handInFileTypes
              })
              if (preDeliv.isDeliverablePage) break
              // A to-do list page has nothing to launch, and its buttons (Update / Save) persist the
              // student's progress marks: never click anything on it.
              if (initialSnap.selfTracking?.todoChecklist) break
              // A page with nothing on it to fill and no stated task: the instructions may live in
              // the course itself (module description, upload folder, an earlier item of the series).
              // Read them once and judge the kind of task from them before clicking anything.
              if (
                launchHop === 0 &&
                !courseHintTried &&
                !writingTask.isWriting &&
                initialSnap.fields.length === 0 &&
                (initialSnap.stepSubmitGroups?.length ?? 0) === 0
              ) {
                courseHintTried = true
                courseInstructionsHint = await this.courseInstructionsFor(item, initialSnap, activeTab, taskSignal)
                if (courseInstructionsHint) {
                  const withHint = detectDeliverablePage(initialSnap, {
                    titleHint: item.title,
                    itemTypeHint: item.itemType,
                    instructionsHint: courseInstructionsHint,
                    handIn: item.handIn,
                    handInFileTypes: item.handInFileTypes
                  })
                  if (withHint.isDeliverablePage) {
                    this.log('info', `[Autopilot] The page itself says little; the course's own instructions for "${item.title}" describe the task — ${withHint.reason}`)
                    break
                  }
                }
              }
            }
            // Page only wraps an embedded external tool (LTI frame): continue in the tool's own tab.
            const viaTool: Awaited<ReturnType<typeof followEmbeddedToolFromSnapshot>> = initialSnap
              ? await followEmbeddedToolFromSnapshot(initialSnap, activeTab, taskSignal, followedEmbedded)
              : null
            if (viaTool) {
              this.log('info', `[Autopilot] Opened the embedded tool for "${item.title}" in its own tab — ${viaTool.decision.reason}`)
              activeTab = viaTool.tab
              openedDedicatedTab = true
              continue
            }
            const hasAnswerableField = Boolean(
              initialSnap?.fields.some(
                (f) => !/\b(search|filter|find)\b/i.test(`${f.label} ${f.placeholder || ''}`)
              )
            )
            // Open writing: the editor sits behind a compose / new-thread / reply control. Reveal it
            // (that click persists nothing) instead of asking the model what to click.
            const writingHere = writingTask.isWriting
              ? writingTask
              : detectOpenWritingTask({ title: item.title, itemType: item.itemType, pageText: initialSnap?.documentText, handIn: item.handIn })
            // One written piece: the page is ready when its editor is on it. A search box, a sort
            // list or a page number is no place to write (told by structure, in any language), so
            // such a page still has its editor to open.
            // A place to write that already holds unsent text (the app's from an earlier run, or
            // the student's) is not one to write on, and neither is a smaller box beside it. When
            // it is a rich-text editor the editor is open: nothing is clicked to open another.
            const heldHere = heldWritingBody(writingHere, initialSnap?.fields, initialSnap?.answeredControls)
            if (heldHere.held && heldHere.rich) {
              writingTask = writingHere
              writingPromptText = initialSnap?.documentText || ''
              writingNoEditorWhy = WRITING_BODY_HELD_WHY
              this.log('info', `[Autopilot] Writing task: ${WRITING_BODY_HELD_WHY} — it is left as it is.`)
              break
            }
            const pieceReady = heldHere.held ? false : initialSnap ? writingPageReady(writingHere, initialSnap.fields) : null
            const hasRealQuestionPage =
              Boolean(initialSnap) &&
              (pieceReady !== null
                ? pieceReady
                : (initialSnap!.stepSubmitGroups?.length ?? 0) > 0 ||
                  initialSnap!.fields.length >= 2 ||
                  hasAnswerableField ||
                  initialSnap!.alreadyAnsweredCount >= 2)
            if (hasRealQuestionPage) {
              // Logged so an early exit is visible (a discussion page once looked "answered" because of
              // a search box with text, a sort dropdown and a page number).
              this.log(
                'info',
                `[Autopilot] Ready to answer: ${initialSnap!.fields.length} field(s) to fill, ${initialSnap!.stepSubmitGroups?.length ?? 0} question block(s), ${initialSnap!.alreadyAnsweredCount} already answered.`
              )
              writingExistingSubject = existingSubjectFrom(initialSnap!.answeredControls)
              break
            }

            if (writingHere.isWriting && !writingRevealTried && !policy.clickEditorReveal) {
              // Prepare Only: the editor is left closed; the post is drafted into a file instead
              writingRevealTried = true
              writingPromptText = initialSnap?.documentText || ''
              writingTask = writingHere
              writingNoEditorWhy = `${policy.label}: the editor was left closed`
              this.log('info', `[Autopilot] Writing task: ${writingNoEditorWhy} — nothing on the page is touched.`)
              break
            }
            if (writingHere.isWriting && !writingRevealTried) {
              writingRevealTried = true
              writingPromptText = initialSnap?.documentText || ''
              const opened = await openWritingEditor(activeTab)
              const rev = opened.rev
              activeTab = opened.tab
              if (rev.outcome === 'revealed') {
                editorRevealed = true
                writingTask = writingHere
                continue
              }
              if (rev.outcome !== 'no-reveal-control') {
                writingTask = writingHere
                writingNoEditorWhy = rev.reason
                break
              }
              // Nothing known to open an editor: the task chooser below picks the control (any
              // language, any label), through the same click gate; its click is judged by outcome
              chooserOpensEditor = initialSnap?.fields ?? []
            }

            const preActionMap = await captureBrowserUniversalActionMap(activeTab)
            if (!preActionMap) break

            const preDecision = await decideUniversalTaskStep({
              apiKey,
              backupApiKey: this.getBackupKey(),
              model: settings.model,
              actionMap: preActionMap,
              taskTitle: `${item.course} — ${item.title}`,
              completionMode: policy.mode,
              stage: 'before-solve',
              unansweredCount: initialSnap?.fields.length ?? 0,
              ...(chooserOpensEditor && writingHere.isWriting ? { goal: openWritingEditorGoal(writingHere) } : {}),
              signal: taskSignal,
              onRateLimitWait: (sec) => {
                item.note = `${this.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                this.broadcastMission()
                this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                this.emitPause(sec,
                  `Task ${tIdx + 1}/${totalTasks} · Resuming in ${formatWaitDuration(sec)}`,
                  `Paused cleanly on ${item.title}`,
                  taskFilled,
                  taskTotal,
                  true
                )
              }
            })
            if (preDecision.action === 'flag') {
              item.status = 'flagged'
              item.note = openedDedicatedTab
                ? `${preDecision.reason} (left open in its tab)`
                : preDecision.reason
              this.broadcastMission()
              break
            }
            if (preDecision.action === 'click' && preDecision.elementId) {
              const targetEl = preActionMap.elements.find((e) => e.id === preDecision.elementId)
              // Persist gate (policy): Review First / Prepare Only never click a control that saves,
              // posts or starts an attempt; no mode clicks a control that pays or an unlisted id.
              const gate = targetEl
                ? gateControlClick(navControlDescription(targetEl), policy.mode)
                : gateTaskActionClick(targetEl, policy.mode)
              if (!gate.allowed) {
                this.log('warn', `[Autopilot] ${gate.reason}`)
                this.flightRecorder.record('click_blocked', { stage: 'before-solve', label: (targetEl?.label || '').slice(0, 60), effect: gate.effect })
                if (!writingTask.isWriting) {
                  item.status = 'flagged'
                  item.note = `${gate.reason} Open it yourself when you're ready${openedDedicatedTab ? ' (left open in its tab)' : ''}.`
                  this.broadcastMission()
                }
                break
              }
              const clickSig = `${activeTab.url}|${preDecision.elementId}|${targetEl?.label || ''}`
              if (clickedLaunchIds.has(clickSig)) break
              clickedLaunchIds.add(clickSig)
              const prevTab = activeTab
              const clk = await clickAndFollowNewTab(activeTab, preDecision.elementId, taskSignal)
              if (clk.ok) {
                if (clk.navigated || clk.openedNewTab) {
                  activeTab = clk.target
                  // If an intermediate dedicated launch tab spawned a real assignment child tab, close the empty launch tab
                  if (
                    clk.openedNewTab &&
                    openedDedicatedTab &&
                    prevTab.tabId !== anchorTab.tabId &&
                    prevTab.tabId !== activeTab.tabId
                  ) {
                    await closeBrowserTab(prevTab)
                  }
                  if (clk.openedNewTab) openedDedicatedTab = true
                }
                this.log(
                  'info',
                  `[Autopilot] Universal agent clicked "${clk.label || preDecision.elementId}" (${preDecision.reason})`
                )
                await delay(650, taskSignal)
                if (chooserOpensEditor && writingHere.isWriting) {
                  // A writing task: did the click open a place to write? A multi-line box that was not
                  // there before is now shown (a page may draw it late: a few reads). If not, the
                  // piece is drafted for pasting, as when nothing opens an editor.
                  const before = chooserOpensEditor
                  chooserOpensEditor = null
                  const judgeTab = activeTab
                  const opened = await waitForOpenedWritingBox(before, {
                    recapture: () => recaptureBrowserDomSnapshot(judgeTab),
                    wait: (ms) => delay(ms, taskSignal),
                    signal: taskSignal
                  })
                  const label = (clk.label || targetEl?.label || '').slice(0, 60)
                  this.flightRecorder.record('writing_reveal', { outcome: opened ? 'revealed' : 'no-editor', control: label || null, by: 'task-chooser' })
                  writingTask = writingHere
                  if (opened) {
                    editorRevealed = true
                    this.log('info', `[Autopilot] Writing task: "${label}" opened a place to write.`)
                    continue
                  }
                  writingNoEditorWhy = `"${label}" did not open a place to write`
                  this.log('warn', `[Autopilot] Writing task: ${writingNoEditorWhy}.`)
                  break
                }
                continue
              }
            }
            // The chooser found nothing to open the editor with: the piece is drafted for pasting
            if (chooserOpensEditor && writingHere.isWriting) writingTask = writingHere
            break
          }
          if (item.status === 'flagged') {
            continue
          }

          const maxSteps = policy.maxSteps
          const isExamOrQuiz = handInRoute(item.handIn) === 'quiz' || /\b(exam|midterm|final|test|quiz)\b/i.test(`${item.title} ${item.itemType}`)
          let lastDocSig = ''
          let submittedFinal = false
          let submittedStepsCount = 0
          let retriedIncorrectSteps = 0
          let pausedAtAnswerWall = false
          // A persisting control the gate left to the student because it acts on the whole assignment
          // in a mode that never makes the final submit (policy `persistScope: 'question'`)
          let finalSubmitLeft = false
          // Answers held back from the page and saved to a file instead (browser/autosave-guard.ts):
          // always in Prepare Only (policy `typeAnswers` off); on a page that saves while you type when
          // the policy says not to type into it (`typeIntoAutosavingPage`, checked before the first write).
          let answerHold: { cause: PreparedCause; signals: string[] } | null | undefined = policy.typeAnswers
            ? undefined
            : { cause: 'prepare-only', signals: [] }
          const preparedAnswers: PreparedAnswer[] = []
          // A page that looked like no saving page but SENT a typed answer by itself while the app
          // wrote (caught by the save watch in the app's own browser): what was written under the
          // current watch, so a held request turns every one of them into a prepared answer
          const watchedWrites: Array<{ row: AutoFillRunItem; label: string; prepared: string; ok: boolean; written: { label: string; value: string; kind?: string } | null }> = []
          let runtimeHold = null as { notRestored: string[] } | null
          const holdOnRuntimeSave = async (pageUrl?: string): Promise<void> => {
            if (!typingWatch || answerHold) return
            const res = await typingWatch.restoreAndStop()
            const verdict = runtimeAutosaveVerdict(res)
            const notRestored = res.notRestored.map((n) => n.label)
            const rememberedPattern = this.campusMemory.recordAutosaveRoute(pageUrl || item.url || '')
            if (rememberedPattern) {
              this.log('info', `[Safety] Remembered autosave route (${rememberedPattern}) so future runs skip live typing here.`)
            }
            this.flightRecorder.record('autosave_check', {
              autosave: true,
              signals: verdict.signals,
              runtime: true,
              held: res.held.map((h) => `${h.method} ${h.url}`),
              restored: res.restored.length,
              notRestored: res.notRestored.length
            })
            this.log(
              'warn',
              `[Safety] "${item.title}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — put back ${res.restored.length} field(s); preparing the answers in a file instead (nothing is saved on the page).`
            )
            for (const n of res.notRestored) this.log('warn', `[Safety] Could not put back "${n.label}": ${n.reason}. It still holds what the app typed.`)
            for (const w of watchedWrites) {
              preparedAnswers.push({ label: w.label, value: w.prepared })
              const left = notRestored.includes(w.label)
              w.row.outcome = 'skipped'
              w.row.reason = left
                ? 'Typed, then the page tried to save it by itself — the request was held back, but the field could not be put back: clear it yourself'
                : 'Not entered — the page tried to save it as it was typed; the request was held back and the field put back'
              if (w.ok) taskFilled -= 1
              else taskFailed -= 1
              taskSkipped += 1
              if (w.written) {
                const at = writingWritten.indexOf(w.written)
                if (at >= 0) writingWritten.splice(at, 1)
              }
            }
            watchedWrites.length = 0
            item.filledCount = taskFilled
            answerHold = { cause: 'autosave', signals: verdict.signals }
            runtimeHold = { notRestored }
            this.broadcastMission()
          }
          let sawStepGroupsBefore = false
          const groupSubmitAttempts = new Map<string, number>()
          const groupRetryCounts = new Map<string, number>()
          const transientMissKeys = new Set<string>()
          const submittedPreFilledKeys = new Set<string>()
          const blockedGroupKeys = new Set<string>()
          // Reload-safe answer cache: solves ALL visible questions in 1 batched API call instead of 16 separate calls
          // (cuts rate-limit usage & latency by ~10x while still submitting one-by-one safely across POST reloads!)
          interface CachedFieldAnswer {
            action: 'fill' | 'select' | 'check' | 'skip'
            value: string
            label: string
            reason: string
            radioOptionLabel?: string
            radioOptionIdx?: number
          }
          const solvedAnswerCache = new Map<string, CachedFieldAnswer>()
          const makeFieldSig = (
            gk: string,
            f: DomPageSnapshot['fields'][number],
            idxInGroup: number
          ): string =>
            `${gk}|${f.kind}|${f.label.toLowerCase().slice(0, 80)}|${idxInGroup}|${f.previousWrongValue || ''}`

          for (let step = 1; step <= maxSteps; step++) {
            if (taskSignal.aborted) break
            if (!(await waitIfPaused())) break

            // Retry snapshot capture cleanly across slow POST reloads (e.g. WebAssign 16-question Submit Answer reload)
            let snapshot: DomPageSnapshot | null = null
            for (let snapTry = 0; snapTry < 12 && !taskSignal.aborted; snapTry++) {
              const cand = await recaptureBrowserDomSnapshot(activeTab)
              if (cand) {
                const groupsNow = cand.stepSubmitGroups?.length ?? 0
                // If we already know this page has per-question blocks and it briefly returns 0 mid-reload, wait & retry!
                if (sawStepGroupsBefore && groupsNow === 0 && snapTry < 5) {
                  await delay(850, taskSignal)
                  continue
                }
                snapshot = cand
                break
              }
              await delay(900, taskSignal)
            }
            if (taskSignal.aborted) break
            if (!snapshot) {
              this.log('warn', `[Autopilot] Snapshot unavailable after reload on step ${step} — stopping cleanly.`)
              break
            }

            // A page that takes payment details (reached after a click): never typed into or clicked
            if ((snapshot.paymentFieldCount ?? 0) > 0 && !policy.makePayments) {
              item.status = 'flagged'
              item.note = `${PAYMENT_LEFT_TO_STUDENT_NOTE}${openedDedicatedTab ? ' (left open in its tab)' : ''}`
              this.log('warn', `[Safety] "${item.title}": ${PAYMENT_LEFT_TO_STUDENT_NOTE}`)
              this.flightRecorder.record('payment_page', { title: item.title, paymentFields: snapshot.paymentFieldCount, step })
              this.broadcastMission()
              break
            }

            // Universal Deliverable & Proctored-Exam Safety Guard:
            // - NEVER touch or launch a Proctored / LockDown Browser exam — promote to student-only and prepare a study guide.
            // - NEVER type a project/presentation/video/paper into a Dropbox "Comments" box — generate real local files instead.
            if (step === 1) {
              if (snapshot.selfTracking?.todoChecklist) {
                todoChecklist = snapshot.selfTracking
                this.log(
                  'info',
                  `[Autopilot] ${snapshot.selfTracking.reason} Left all ${snapshot.selfTracking.untouchedCount} checkbox(es) untouched.`
                )
                this.flightRecorder.record('todo_checklist', {
                  entries: snapshot.selfTracking.entries.map((e) => e.slice(0, 120)),
                  untouched: snapshot.selfTracking.untouchedCount
                })
              }
              const deliv = detectDeliverablePage(snapshot, {
                titleHint: item.title,
                itemTypeHint: item.itemType,
                instructionsHint: courseInstructionsHint || undefined,
                handIn: item.handIn,
                handInFileTypes: item.handInFileTypes
              })
              if (deliv.isDeliverablePage) {
                const isStudyGuide = deliv.kind === 'study-guide' || deliv.isProctoredExam
                if (isStudyGuide) {
                  item.workLane = 'student-only'
                  item.appPartHint = 'Prepared study guide & formula sheet'
                  item.studentPartHint = 'Take proctored exam personally'
                  this.log(
                    'warn',
                    `[Autopilot] ${deliv.reason} Proctored exam page left untouched — generating study guide for ${item.title}…`
                  )
                  this.setStatus('thinking')
                  this.emitOverlay(
                    'solving',
                    `Task ${tIdx + 1}/${totalTasks} · Preparing study guide`,
                    `Proctored exam untouched — building study guide & formulas for ${item.title}…`,
                    0,
                    1,
                    true,
                    undefined,
                    undefined,
                    { step: 'reading-assignment' }
                  )
                } else {
                  item.workLane = 'copilot-prep'
                  if (deliv.kind === 'video-script') {
                    item.appPartHint = 'Prepared Teleprompter script & cue sheet'
                    item.studentPartHint = 'Record video/audio & upload file'
                  } else if (deliv.kind === 'presentation' || deliv.kind === 'mixed') {
                    item.appPartHint = 'Built .pptx slides & Teleprompter script'
                    item.studentPartHint = 'Review slides, present or record & upload'
                  } else {
                    item.appPartHint = 'Drafted formatted .docx paper & citations'
                    item.studentPartHint = 'Review draft & upload final file'
                  }
                  this.log('info', `[Autopilot] ${deliv.reason} Building deliverable files for ${item.title}…`)
                  this.setStatus('thinking')
                  this.emitOverlay(
                    'solving',
                    `Task ${tIdx + 1}/${totalTasks} · Building ${deliv.kind}`,
                    `Generating ready-to-use files for ${item.title} (Comments box untouched)…`,
                    0,
                    1,
                    true,
                    undefined,
                    undefined,
                    { step: 'reading-assignment' }
                  )
                }
                // Reactive Pull-on-Demand Grounding: inspect assignment & pull only referenced rubrics/readings/slides
                const matchedCourseEntry = this.courseMap
                  .list()
                  .find((c) => {
                    const a = normalizeCourseKey(c.name)
                    const b = normalizeCourseKey(item.course)
                    return Boolean(a && b) && (a === b || a.includes(b) || b.includes(a))
                  })
                const pageScoutForLinks = await captureExternalPortalScout(activeTab).catch(() => null)
                const grounding = await this.gatherCourseContext({
                  tabTarget: activeTab,
                  courseName: item.course || matchedCourseEntry?.name || 'General',
                  courseUrl: matchedCourseEntry?.courseUrl,
                  assignmentTitle: item.title,
                  itemType: item.itemType,
                  pageText: snapshot.documentText,
                  pageUrl: snapshot.url,
                  pageLinks: pageScoutForLinks?.scout.links,
                  isDeliverable: true,
                  store: this.courseContextStore,
                  signal: taskSignal,
                  onLog: (lvl, msg) => this.log(lvl, msg),
                  readScannedDocument: createScannedDocumentReader(this.store.getApiKey().key, this.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.store.getApiKey().key, this.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.store.getApiKey().key, this.getBackupKey()),
                  browser: this.evalOverrides?.groundingBrowser // eval seam (docs/quality/process.md §0)
                }).catch((err: unknown) => {
                  if (err instanceof QuestionNeededError) throw err // the task stops and asks (portal/writing/question-ask.ts)
                  this.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
                  return { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
                })
                this.evalOverrides?.onGrounding?.(grounding.sources) // eval seam (docs/quality/process.md §0)
                // Spec coverage (M2): requirement list from the instructions steers the writer
                const specPlan = isStudyGuide ? null : await prepareSpecPlan({
                  ...this.specCoverageDeps(taskSignal, `Task ${tIdx + 1}/${totalTasks}`),
                  assignmentTitle: item.title,
                  pageText: this.withCourseInstructions(snapshot.documentText, grounding),
                  snippets: this.specSnippets(item.course || matchedCourseEntry?.name || 'General'),
                  groundedTitles: grounding.sources.map((s) => s.title),
                  readStatedFormat: true // the file is laid out and checked by the stated format
                })
                const writing = await this.withOutsideResearch({
                  grounding,
                  instructions: specPlan?.selection.specText || snapshot.documentText,
                  assignmentTitle: item.title,
                  course: item.course,
                  signal: taskSignal,
                  skip: isStudyGuide
                })

                this.emitOverlay(
                  'solving',
                  `Task ${tIdx + 1}/${totalTasks} · Writing`,
                  `Writing ${item.title}${writing.sources.length > 0 ? ` from ${writing.sources.length} course source${writing.sources.length === 1 ? '' : 's'}` : ''}`,
                  0,
                  1,
                  true,
                  undefined,
                  undefined,
                  { step: 'writing' }
                )
                const firstDraft = await generateDeliverableFromPage({
                  apiKey,
                  backupApiKey: this.getBackupKey(),
                  model: settings.model,
                  course: item.course,
                  assignmentTitle: item.title,
                  detection: deliv,
                  snapshot,
                  writingVoice: this.voiceStore.getProfile(),
                  userContext: settings.profile,
                  courseContextBlock: writing.block || undefined,
                  courseSources: writing.sources.length > 0 ? writing.sources : undefined,
                  topicHint: item.topicHint,
                  requirementsChecklist: specPlan?.checklistBlock,
                  // the portal's allowed file types count as a stated file type when the instructions name none
                  statedFormat: withHandInFileTypes(specPlan?.statedFormat, item.handInFileTypes),
                  signal: taskSignal,
                  baseDir: this.evalOverrides?.outDir, // eval seam (docs/quality/process.md §0)
                  onRateLimitWait: (sec) => {
                    this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                    this.emitPause(sec,
                      `Task ${tIdx + 1}/${totalTasks} · resuming in ${formatWaitDuration(sec)}`,
                      this.aiPauseReason(),
                      0,
                      1,
                      true
                    )
                  }
                })
                if (grounding.sources.length > 0) {
                  firstDraft.groundedSources = grounding.sources
                }
                this.emitOverlay(
                  'solving',
                  `Task ${tIdx + 1}/${totalTasks} · Checking`,
                  `Checking the draft of ${item.title} against what the instructions ask for`,
                  0,
                  1,
                  true,
                  undefined,
                  undefined,
                  { step: 'checking' }
                )
                const { built, coverage } = await this.checkAndRepairCoverage({
                  built: firstDraft,
                  plan: specPlan,
                  course: item.course,
                  assignmentTitle: item.title,
                  courseContextBlock: writing.block || undefined,
                  courseSources: writing.sources.length > 0 ? writing.sources : undefined,
                  signal: taskSignal,
                  progressLabel: `Task ${tIdx + 1}/${totalTasks}`
                })
                if (writing.missingStep) built.humanSteps = [writing.missingStep, ...built.humanSteps]
                if (coverage) this.flightRecorder.record('spec_coverage', { title: item.title, ...coverage })
                this.taskChecks.set(item.id, { coverage })
                item.deliverable = built
                this.logDeliverableIntegrity(built.folderPath)
                item.status = 'ready-review'
                // A file-only task fills no field on the page: the files are in the deliverable
                item.filledCount = 0
                item.totalFields = 0
                const labels = built.files.map((f) => f.label).join(' + ')
                // What the student does next comes from what was made (a deck with its script is
                // presented; a paper is not), never from words in the title
                item.note = isStudyGuide
                  ? `Proctored exam left untouched — prepared ${labels || 'study guide'} for your personal exam.`
                  : deliverableReadyNote(built, { todoChecklist: Boolean(todoChecklist) })
                if (coverage) item.note = `${item.note} ${coverageNotePhrase(coverage)}`
                this.broadcastMission()
                this.flightRecorder.record('deliverable_built', {
                  title: item.title,
                  kind: built.kind,
                  workLane: item.workLane,
                  proctoredUntouched: isStudyGuide,
                  files: built.files.map((f) => f.label),
                  specCoverage: coverage
                })
                break
              }

              // Open writing with no editor reachable: still draft it, save it, and say where it goes.
              // "No editor" for one written piece is "no place to write on the page": a search box or
              // a sort list left on it is not one (writingPageReady), and nothing was written yet.
              const bodyHeld = writingWritten.length === 0 && heldWritingBody(writingTask, snapshot.fields, snapshot.answeredControls).held
              const noPlaceToWrite =
                snapshot.fields.length === 0 || (writingWritten.length === 0 && writingPageReady(writingTask, snapshot.fields) === false) || bodyHeld
              if (writingTask.isWriting && noPlaceToWrite && !todoChecklist) {
                // A dialog the page opened over itself hides the place to write: say so, never answer it
                const behindDialog = !bodyHeld && policy.clickEditorReveal ? await this.openModalDialogOn(activeTab) : null
                if (bodyHeld) {
                  writingNoEditorWhy = WRITING_BODY_HELD_WHY
                } else if (behindDialog) {
                  writingNoEditorWhy = `the page has a dialog open over it${behindDialog.label ? ` (“${behindDialog.label}”)` : ''}`
                }
                const drafted = await this.draftOpenWritingWithoutEditor({
                  item,
                  task: writingTask,
                  snapshot,
                  why: writingNoEditorWhy,
                  behindDialog,
                  bodyHeld,
                  apiKey,
                  model: settings.model,
                  profile: settings.profile,
                  signal: taskSignal,
                  preparedOnly: !policy.clickEditorReveal
                })
                outcome.sources = drafted.sources
                outcome.draft = drafted.draft
                break
              }
            }

            const stepGroups = snapshot.stepSubmitGroups ?? []
            if (stepGroups.length > 0) sawStepGroupsBefore = true
            const canSubmitSteps = policy.submitSteps
            const keyForGroup = (g: { groupId: string; heading: string; label: string }): string => {
              // Strip dynamic score bracket like "[– / 9 Points]" or "[5 / 9 Points]" from heading so Q5 keeps
              // the EXACT same key before AND after grading!
              const stableHead = (g.heading || g.groupId)
                .replace(/\[\s*[^\]]*(?:points?|pts?)\s*\]/gi, '')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase()
              return `${stableHead || g.groupId.toLowerCase()}|${g.label.toLowerCase()}`
            }

            if (step === 1 && stepGroups.length > 0) {
              const emptyCnt = stepGroups.filter((g) => g.unansweredFieldIds.length > 0).length
              const savedUnsubCnt = stepGroups.filter(
                (g) => g.unansweredFieldIds.length === 0 && g.filledInputCount > 0 && g.submissionState === 'unsubmitted'
              ).length
              const wrongCnt = stepGroups.filter((g) => (g.incorrectFieldIds?.length ?? 0) > 0).length
              const gradedCnt = stepGroups.filter(
                (g) =>
                  g.unansweredFieldIds.length === 0 &&
                  (g.incorrectFieldIds?.length ?? 0) === 0 &&
                  g.submissionState === 'submitted'
              ).length
              this.log(
                'info',
                `[Autopilot] Detected ${stepGroups.length} question block(s): ${emptyCnt} empty, ${savedUnsubCnt} saved-unsubmitted, ${wrongCnt} with incorrect part(s), ${gradedCnt} graded (${snapshot.fields.length} actionable / ${snapshot.alreadyAnsweredCount} filled total).`
              )
              this.flightRecorder.record('question_groups_initial', {
                totalBlocks: stepGroups.length,
                emptyCnt,
                savedUnsubCnt,
                wrongCnt,
                gradedCnt,
                figures: snapshot.figures.length,
                blocks: stepGroups.map((g) => ({
                  id: g.groupId,
                  state: g.submissionState,
                  empty: g.unansweredFieldIds.length,
                  wrong: g.incorrectFieldIds?.length ?? 0,
                  filled: g.filledInputCount,
                  rem: g.remainingAttempts,
                  heading: g.heading.slice(0, 48)
                }))
              })
            }

            // TWO-PASS PRIORITY ORDER (Q1 -> Q16):
            //  Pass 1 (Finish the whole assignment FIRST):
            //    - Handle ALL empty questions and ALL filled-but-unsubmitted ("[– / X Points]") questions top-to-bottom
            //      so retries on an earlier stubborn question NEVER block unfinished questions at the bottom!
            //  Pass 2 (Self-correction polish AFTER every question has been answered & submitted):
            //    - Retry graded-incorrect inputs on multi-attempt homework (max 1 retry per question, >=2 attempts left).
            let activeStepGroup: (typeof stepGroups)[number] | null = null
            let stepActionKind: 'empty' | 'prefilled' | 'retry-incorrect' | 'none' = 'none'
            if (canSubmitSteps && stepGroups.length > 0) {
              // Pass 1: empty or saved-unsubmitted questions first
              for (const g of stepGroups) {
                const gk = keyForGroup(g)
                if (blockedGroupKeys.has(gk) || (groupSubmitAttempts.get(gk) ?? 0) >= 6) continue
                if (g.unansweredFieldIds.length > 0) {
                  activeStepGroup = g
                  stepActionKind = 'empty'
                  break
                }
                if (
                  g.filledInputCount > 0 &&
                  g.submissionState === 'unsubmitted' &&
                  !submittedPreFilledKeys.has(gk)
                ) {
                  activeStepGroup = g
                  stepActionKind = 'prefilled'
                  break
                }
              }

              // Pass 2: only once ALL questions are answered & submitted, self-correct graded-incorrect parts (1 retry max)
              // Prefer questions whose corrected answers are ALREADY in solvedAnswerCache (0 API calls!) first!
              if (!activeStepGroup && !isExamOrQuiz) {
                const eligibleRetries: Array<{
                  g: (typeof stepGroups)[number]
                  cached: boolean
                }> = []
                for (const g of stepGroups) {
                  const gk = keyForGroup(g)
                  if (blockedGroupKeys.has(gk) || (groupSubmitAttempts.get(gk) ?? 0) >= 6) continue
                  const wrongIds = g.incorrectFieldIds ?? []
                  const hasSafeAttempts = g.remainingAttempts === null || g.remainingAttempts >= 2
                  if (wrongIds.length > 0 && hasSafeAttempts && (groupRetryCounts.get(gk) ?? 0) < 1) {
                    const gFields = snapshot.fields.filter((f) => wrongIds.includes(f.id))
                    const isCached =
                      gFields.length > 0 &&
                      gFields.every((gf, gi) => solvedAnswerCache.has(makeFieldSig(gk, gf, gi)))
                    eligibleRetries.push({ g, cached: isCached })
                  }
                }
                const picked = eligibleRetries.find((e) => e.cached) ?? eligibleRetries[0]
                if (picked) {
                  activeStepGroup = picked.g
                  stepActionKind = 'retry-incorrect'
                }
              }
            }
            const isSubmittingPreFilledGroup = stepActionKind === 'prefilled'
            const isRetryingIncorrectGroup = stepActionKind === 'retry-incorrect'

            // Focus ONLY on the active question block's fields (empty or incorrect) so a POST reload never wipes
            // later questions AND the solver gets ONLY this question's clean text + charts!
            const groupKeyById = new Map(stepGroups.map((g) => [g.groupId, keyForGroup(g)]))
            const targetFields = restrictToWritingFields(writingTask, activeStepGroup
              ? stepActionKind === 'empty'
                ? snapshot.fields.filter((f) => activeStepGroup.unansweredFieldIds.includes(f.id))
                : stepActionKind === 'retry-incorrect'
                  ? snapshot.fields.filter((f) => (activeStepGroup.incorrectFieldIds ?? []).includes(f.id))
                  : []
              : snapshot.fields.filter((f) => {
                  if (f.previousWrongValue) return false
                  if (!f.qGroup) return true
                  const k = groupKeyById.get(f.qGroup)
                  return !k || !blockedGroupKeys.has(k)
                }), {
                  // One piece, written once: a box left on the page after the body went in (a
                  // submission comments box) is never taken for the body on a later step
                  bodyWritten: writingWritten.some((w) => w.kind === 'textarea' || w.kind === 'contenteditable'),
                  // Before anything was written: a body that holds unsent text is never replaced
                  // by another box of the page
                  answered: writingWritten.length === 0 ? snapshot.answeredControls : null
                })

            const docSig = `${snapshot.url}|${targetFields.map((f) => `${f.label}:${f.previousWrongValue || ''}`).join('|')}|${
              activeStepGroup ? keyForGroup(activeStepGroup) : ''
            }|${stepActionKind}`
            if (step > 1 && docSig === lastDocSig && targetFields.length === 0 && !isSubmittingPreFilledGroup) {
              break
            }
            lastDocSig = docSig

            let filledThisStep = 0
            let hadMultiGroupBatchMiss = false
            if (targetFields.length > 0) {
              // Build reload-safe signatures for the active question's target fields
              const activeGk = activeStepGroup ? keyForGroup(activeStepGroup) : '__page__'
              const targetSigs = targetFields.map((f, idx) => makeFieldSig(activeGk, f, idx))
              const allActiveCached =
                activeStepGroup !== null && targetSigs.every((sig) => solvedAnswerCache.has(sig))

              let solved: SolvedDomAnswer[] = []
              if (allActiveCached) {
                // 0 API calls! Re-bind cached answers to this reloaded page's fresh field & radio option IDs
                for (let fi = 0; fi < targetFields.length; fi++) {
                  const f = targetFields[fi]
                  const cached = solvedAnswerCache.get(targetSigs[fi])!
                  let resolvedValue = cached.value
                  let resolvedAction = cached.action
                  if (f.kind === 'radio-group' && resolvedAction === 'check') {
                    const opts = f.options ?? []
                    const optMatch =
                      (cached.radioOptionLabel
                        ? opts.find((o) => o.label === cached.radioOptionLabel)
                        : undefined) ??
                      (typeof cached.radioOptionIdx === 'number' ? opts[cached.radioOptionIdx] : undefined)
                    if (optMatch) {
                      resolvedValue = optMatch.id
                    } else {
                      resolvedAction = 'skip'
                      resolvedValue = ''
                    }
                  }
                  solved.push({
                    id: f.id,
                    action: resolvedAction,
                    value: resolvedValue,
                    label: f.label,
                    reason: cached.reason
                  })
                }
                this.log(
                  'info',
                  `[Autopilot] Using cached batch answer(s) for ${activeStepGroup!.heading.slice(0, 40)} (0 API calls)`
                )
              } else {
                // Batch-solve ALL uncached fields of the current pass (Pass 1 empty OR Pass 2 retries)
                // in ONE batched API call instead of 1 call per question — 10x fewer calls & virtually zero rate limits!
                const batchFields: DomPageSnapshot['fields'] = []
                const batchSigByFieldId = new Map<string, string>()
                if (activeStepGroup && (stepActionKind === 'empty' || stepActionKind === 'retry-incorrect')) {
                  for (const g of stepGroups) {
                    const gk = keyForGroup(g)
                    if (blockedGroupKeys.has(gk) || (groupSubmitAttempts.get(gk) ?? 0) >= 6) continue
                    const ids =
                      stepActionKind === 'empty'
                        ? g.unansweredFieldIds
                        : !isExamOrQuiz &&
                            (g.remainingAttempts === null || g.remainingAttempts >= 2) &&
                            (groupRetryCounts.get(gk) ?? 0) < 1
                          ? (g.incorrectFieldIds ?? [])
                          : []
                    if (ids.length === 0) continue
                    const gFields = snapshot.fields.filter((f) => ids.includes(f.id))
                    for (let gi = 0; gi < gFields.length; gi++) {
                      const gf = gFields[gi]
                      const sig = makeFieldSig(gk, gf, gi)
                      if (!solvedAnswerCache.has(sig)) {
                        batchFields.push(gf)
                        batchSigByFieldId.set(gf.id, sig)
                      }
                    }
                  }
                }
                const fieldsToSolve = batchFields.length > targetFields.length ? batchFields : targetFields
                if (fieldsToSolve === targetFields) {
                  for (let ti = 0; ti < targetFields.length; ti++) {
                    batchSigByFieldId.set(targetFields[ti].id, targetSigs[ti])
                  }
                }

                // A writing task: the boxes left alone (not the subject or the body) are taken out
                // of the page text too, so nothing asks for them
                const solveSnapshot = withoutLeftAloneBoxes(
                  fieldsToSolve.length === snapshot.fields.length
                    ? snapshot
                    : { ...snapshot, fields: fieldsToSolve },
                  writingTask,
                  fieldsToSolve
                )

                taskTotal += targetFields.length
                item.totalFields = taskTotal
                this.broadcastMission()

                const stepLabel =
                  fieldsToSolve.length > targetFields.length
                    ? `Batch (${fieldsToSolve.length} parts)`
                    : activeStepGroup
                      ? activeStepGroup.heading
                      : step > 1
                        ? `Step ${step}`
                        : ''

                this.setStatus('thinking')
                this.emitOverlay(
                  'solving',
                  `Task ${tIdx + 1}/${totalTasks} · Solving ${fieldsToSolve.length} item(s)`,
                  `${item.title}${stepLabel ? ` · ${stepLabel}` : ''}`,
                  taskFilled,
                  taskTotal,
                  true
                )

                const voiceProfile = this.voiceStore.getProfile()
                // Reactive Pull-on-Demand Grounding for open-ended discussions/essays only (0 hops on WebAssign/math!)
                let reactiveFormContext = ''
                const hasProseField = fieldsToSolve.some(
                  (f) => f.kind === 'textarea' || f.kind === 'contenteditable'
                )
                if (hasProseField && step === 1) {
                  const matchedCourseEntry = this.courseMap
                    .list()
                    .find((c) => {
                      const a = normalizeCourseKey(c.name)
                      const b = normalizeCourseKey(item.course)
                      return Boolean(a && b) && (a === b || a.includes(b) || b.includes(a))
                    })
                  const pageScoutForLinks = await captureExternalPortalScout(activeTab).catch(() => null)
                  const formGrounding = await this.gatherCourseContext({
                    tabTarget: activeTab,
                    courseName: item.course || matchedCourseEntry?.name || 'General',
                    courseUrl: matchedCourseEntry?.courseUrl,
                    assignmentTitle: item.title,
                    itemType: item.itemType,
                    pageText: snapshot.documentText,
                    pageUrl: snapshot.url,
                    pageLinks: pageScoutForLinks?.scout.links,
                    isDeliverable: false,
                    store: this.courseContextStore,
                    signal: taskSignal,
                    onLog: (lvl, msg) => this.log(lvl, msg),
                    readScannedDocument: createScannedDocumentReader(this.store.getApiKey().key, this.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.store.getApiKey().key, this.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.store.getApiKey().key, this.getBackupKey()),
                  browser: this.evalOverrides?.groundingBrowser // eval seam (docs/quality/process.md §0)
                  }).catch((err: unknown) => {
                    if (err instanceof QuestionNeededError) throw err // the task stops and asks (portal/writing/question-ask.ts)
                    this.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
                    return { block: '', sources: [], fetchedCount: 0, tabReloaded: false }
                  })
                  this.evalOverrides?.onGrounding?.(formGrounding.sources) // eval seam (docs/quality/process.md §0)
                  reactiveFormContext = formGrounding.block
                  outcome.sources = formGrounding.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
                  // Scorecard "ground" line for form / writing tasks (deliverables carry groundedSources).
                  this.flightRecorder.record('grounding', {
                    title: item.title,
                    sources: formGrounding.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
                  })
                  if (formGrounding.tabReloaded && !taskSignal.aborted) {
                    // Re-tag DOM fields after single-tab restore so data-af-id handles stay valid
                    const restored = await recaptureBrowserDomSnapshot(activeTab).catch(() => null)
                    // The restore reloads the page, which closes an editor the app had opened: open it
                    // again so the answer goes where it was found (same structure, same field handles)
                    if (editorRevealed && restored && restored.fields.length < snapshot.fields.length) {
                      this.log('info', '[Autopilot] Writing task: the page was reloaded after reading the course — opening its editor again.')
                      const reopened = await openWritingEditor(activeTab)
                      activeTab = reopened.tab
                      if (reopened.rev.outcome === 'revealed') await recaptureBrowserDomSnapshot(activeTab).catch(() => null)
                    }
                  }
                  writingPlan = await this.prepareOpenWritingPlan(item, writingTask, this.withCourseInstructions(writingPromptText || snapshot.documentText, formGrounding), formGrounding.block, formGrounding.sources.map((s) => s.title), taskSignal)
                }
                // ── Writing style + learned voice (writingStyleFor; portal/writing/writing-style.ts) ──
                const writingStyleBlock = writingTask.isWriting
                  ? await this.writingStyleFor({
                      item,
                      task: writingTask,
                      tab: activeTab,
                      pageUrl: snapshot.url,
                      promptText: writingPromptText || snapshot.documentText,
                      groundingBlock: reactiveFormContext,
                      signal: taskSignal,
                      plan: writingPlan
                    })
                  : ''
                // ── end writing style ──
                this.emitOverlay(
                  'solving',
                  `Task ${tIdx + 1}/${totalTasks} · Writing answers`,
                  `${item.title}${stepLabel ? ` · ${stepLabel}` : ''}: ${fieldsToSolve.length} item${fieldsToSolve.length === 1 ? '' : 's'}`,
                  taskFilled,
                  taskTotal,
                  true,
                  undefined,
                  undefined,
                  { step: 'writing' }
                )
                let hitRateLimit = false
                const batchSolved = await solveDomSnapshot({
                  apiKey,
                  backupApiKey: this.getBackupKey(),
                  model: settings.model,
                  context: [
                    settings.profile,
                    `Course: ${item.course} — ${item.title}`,
                    fieldsToSolve.length === targetFields.length && activeStepGroup
                      ? `Current question section: ${activeStepGroup.heading}`
                      : '',
                    buildWritingSolverContext(writingTask, writingPromptText),
                    buildWritingRequirementsContext(writingPlan, writingTask),
                    reactiveFormContext,
                    writingStyleBlock
                  ]
                    .filter(Boolean)
                    .join('\n'),
                  answerStyle: writingTask.isWriting ? 'match-page' : settings.answerStyle,
                  writingVoice: voiceProfile,
                  snapshot: solveSnapshot,
                  signal: taskSignal,
                  onTrace: (ev, data) => this.flightRecorder.record(ev, data),
                  onRateLimitWait: (sec) => {
                    hitRateLimit = true
                    item.note = `${this.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                    this.broadcastMission()
                    this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                    this.emitPause(sec,
                      `Task ${tIdx + 1}/${totalTasks} · Resuming in ${formatWaitDuration(sec)}`,
                      `Paused cleanly on ${item.title} — no progress lost`,
                      taskFilled,
                      taskTotal,
                      true
                    )
                  }
                })
                if (hitRateLimit) {
                  item.note = undefined
                  this.broadcastMission()
                }
                if (taskSignal.aborted) break

                // Store every batch-solved answer in our reload-safe cache so subsequent questions use 0 API calls!
                const solveFieldMap = new Map(fieldsToSolve.map((f) => [f.id, f]))
                for (const ans of batchSolved) {
                  const sig = batchSigByFieldId.get(ans.id)
                  const f = solveFieldMap.get(ans.id)
                  if (!sig || !f) continue
                  let radioOptionLabel: string | undefined
                  let radioOptionIdx: number | undefined
                  if (f.kind === 'radio-group' && ans.action === 'check' && f.options) {
                    const idx = f.options.findIndex((o) => o.id === ans.value)
                    if (idx >= 0) {
                      radioOptionIdx = idx
                      radioOptionLabel = f.options[idx].label
                    }
                  }
                  solvedAnswerCache.set(sig, {
                    action: ans.action,
                    value: ans.value,
                    label: ans.label,
                    reason: ans.reason,
                    radioOptionLabel,
                    radioOptionIdx
                  })
                }
                const targetIdSet = new Set(targetFields.map((f) => f.id))
                solved = batchSolved.filter((a) => targetIdSet.has(a.id))
                // Zero-token-gated statistical polish for long discussion/writing bodies (skipped in eval)
                if (writingTask.isWriting && !isEvalMode() && !taskSignal.aborted) {
                  for (const ans of solved) {
                    if (ans.action === 'fill' && typeof ans.value === 'string' && ans.value.length >= 280) {
                      const res = await polishDiscussionBodyIfNeeded({
                        body: ans.value,
                        apiKey,
                        backupApiKey: this.getBackupKey(),
                        model: settings.model,
                        promptContext: `Course: ${item.course}\nAssignment: ${item.title}`,
                        writingVoice: voiceProfile,
                        courseContextBlock: reactiveFormContext,
                        signal: taskSignal
                      })
                      if (res.polished) {
                        ans.value = res.body
                      }
                    }
                  }
                }
                if (solved.length === 0 && fieldsToSolve.length > targetFields.length) {
                  hadMultiGroupBatchMiss = true
                }
              }

              if (allActiveCached) {
                taskTotal += targetFields.length
                item.totalFields = taskTotal
                this.broadcastMission()
              }

              const visual: DomVisualConfig = {
                speed: speedForPacing,
                showGlow: settings.showFieldGlow,
                scrollToField: settings.autoScrollToField,
                accent: settings.accent
              }

              this.setStatus('typing')
              const fieldById = new Map(targetFields.map((f) => [f.id, f]))
              for (const ans of solved) {
                if (taskSignal.aborted) break
                if (!(await waitIfPaused())) break
                if (ans.action === 'skip') {
                  taskSkipped += 1
                  taskItems.push({
                    label: ans.label,
                    value: '',
                    outcome: 'skipped',
                    reason: ans.reason
                  })
                  continue
                }
                // Never waste a retry attempt by re-submitting the exact same previous wrong answer!
                const origField = fieldById.get(ans.id)
                if (
                  origField?.previousWrongValue &&
                  ans.value.trim().toLowerCase() === origField.previousWrongValue.trim().toLowerCase()
                ) {
                  taskSkipped += 1
                  taskItems.push({
                    label: ans.label,
                    value: ans.value,
                    outcome: 'skipped',
                    reason: 'Matched previous incorrect answer — skipped to save attempt'
                  })
                  continue
                }
                if (answerHold === undefined) {
                  const verdict = await this.detectAutosaveHold(activeTab, item.title, policy)
                  answerHold = verdict ? { cause: 'autosave', signals: verdict.signals } : null
                }
                if (answerHold === null) {
                  // Not a saving page by its look: in the app's own browser the save watch sees what the
                  // page sends while the app writes (one watch per tab; Review First only)
                  if (typingWatch && !typingWatch.isFor(activeTab)) {
                    typingWatch.stop()
                    typingWatch = null
                    watchedWrites.length = 0
                  }
                  if (!typingWatch) typingWatch = TypingSaveWatch.forFill(policy, activeTab, taskSignal)
                  // The page already sent a written value by itself: stop writing, put it back, prepare the rest
                  if (typingWatch && typingWatch.heldCount() > 0) await holdOnRuntimeSave(activeTab.url)
                }
                if (answerHold) {
                  preparedAnswers.push({ label: ans.label, value: preparedAnswerText(ans.value, origField?.options, origField?.kind) })
                  taskItems.push({
                    label: ans.label,
                    value: ans.value,
                    outcome: 'skipped',
                    reason:
                      answerHold.cause === 'prepare-only'
                        ? 'Not entered — Prepare Only'
                        : 'Not entered — this page saves answers as they are typed'
                  })
                  continue
                }
                await waitHumanPause(taskSignal)
                if (taskSignal.aborted) break

                this.emitOverlay(
                  'filling',
                  `Task ${tIdx + 1}/${totalTasks} · Answering (${taskFilled + 1}/${taskTotal})`,
                  ans.label || item.title,
                  taskFilled,
                  taskTotal,
                  true,
                  undefined,
                  undefined,
                  { step: 'filling', ...(ans.label ? { item: ans.label } : {}), ...(taskTotal > 0 ? { itemIndex: Math.min(taskFilled + 1, taskTotal), itemTotal: taskTotal } : {}) }
                )
                if (typingWatch) await typingWatch.beforeWrite(ans, ans.label)
                const res = await applyBrowserDomAnswerAnimated(activeTab, ans, taskSignal, visual)
                this.flightRecorder.record('field_fill', {
                  step,
                  group: activeStepGroup?.groupId ?? null,
                  id: ans.id,
                  label: ans.label.slice(0, 60),
                  ok: res.ok,
                  value: res.value.slice(0, 80),
                  reason: res.reason ?? null
                })
                const row: AutoFillRunItem = res.ok
                  ? { label: ans.label, value: res.value, outcome: 'verified' }
                  : { label: ans.label, value: res.value, outcome: 'unverified', reason: res.reason }
                taskItems.push(row)
                let written: { label: string; value: string; kind?: string } | null = null
                if (res.ok) {
                  taskFilled += 1
                  filledThisStep += 1
                  item.filledCount = taskFilled
                  if (writingTask.isWriting) {
                    written = { label: ans.label, value: ans.value, kind: origField?.kind }
                    writingWritten.push(written)
                  }
                } else {
                  taskFailed += 1
                }
                if (typingWatch) {
                  watchedWrites.push({ row, label: ans.label, prepared: preparedAnswerText(ans.value, origField?.options, origField?.kind), ok: res.ok, written })
                }
              }
              this.broadcastMission()
              // After the last write the watch stays on a moment: a page that sends an answer when it
              // changes (or a moment after) shows now. Nothing sent: the watch stops, the fill stands.
              if (!answerHold && typingWatch && typingWatch.hasUnsettledWrites() && !taskSignal.aborted) {
                if (await typingWatch.settle()) await holdOnRuntimeSave(activeTab.url)
                else this.flightRecorder.record('autosave_check', { autosave: false, signals: [], runtime: true, watched: watchedWrites.length })
              }
            }

            // Held answers (Prepare Only, or a page that saves as you type): the page is never typed
            // into, stepped through, clicked on or submitted
            if (answerHold) break

            // If this page has per-question / per-part submit buttons (answer wall):
            if (stepGroups.length > 0) {
              if (!canSubmitSteps) {
                // Review First mode: NEVER submit, but warn clearly that hidden parts may sit behind the answer wall!
                pausedAtAnswerWall = true
                break
              }

              if (activeStepGroup) {
                const activeGroupKey = keyForGroup(activeStepGroup)
                // The block's own submit passes the click gate too: a mode that never makes the final
                // submit clicks it only when the page's structure shows it acts on this one block
                const qGate = filledThisStep > 0 || isSubmittingPreFilledGroup ? gateControlClick(stepGroupControlDescription(activeStepGroup), policy.mode) : null
                if (qGate && !qGate.allowed) {
                  this.log('warn', `[Autopilot] ${qGate.reason}`)
                  this.flightRecorder.record('click_blocked', { stage: 'question-submit', label: activeStepGroup.label.slice(0, 60), effect: qGate.effect })
                  if (qGate.finalSubmitLeft) finalSubmitLeft = true
                  blockedGroupKeys.add(activeGroupKey)
                  continue
                }
                if (filledThisStep > 0 || isSubmittingPreFilledGroup) {
                  this.emitOverlay(
                    'filling',
                    `Task ${tIdx + 1}/${totalTasks} · Submitting ${activeStepGroup.heading}`,
                    isSubmittingPreFilledGroup
                      ? `Submitting saved answer via "${activeStepGroup.label}"…`
                      : `Clicking "${activeStepGroup.label}" & checking for unlocked parts…`,
                    taskFilled,
                    taskTotal,
                    true
                  )
                  const qSub = await clickBrowserQuestionSubmit(
                    activeTab,
                    activeStepGroup.groupId,
                    taskSignal
                  )
                  if (qSub.ok) {
                    activeTab = qSub.target
                    submittedStepsCount += 1
                    groupSubmitAttempts.set(
                      activeGroupKey,
                      (groupSubmitAttempts.get(activeGroupKey) ?? 0) + 1
                    )
                    if (isSubmittingPreFilledGroup) {
                      submittedPreFilledKeys.add(activeGroupKey)
                    }
                    if (isRetryingIncorrectGroup) {
                      retriedIncorrectSteps += 1
                      groupRetryCounts.set(activeGroupKey, (groupRetryCounts.get(activeGroupKey) ?? 0) + 1)
                    }
                    this.log(
                      'info',
                      `[Autopilot] Submitted ${activeStepGroup.heading}${
                        isSubmittingPreFilledGroup
                          ? ' (saved answer)'
                          : isRetryingIncorrectGroup
                            ? ` (self-correction retry #${groupRetryCounts.get(activeGroupKey)})`
                            : ''
                      } via "${qSub.label || activeStepGroup.label}" (step #${submittedStepsCount})`
                    )
                    this.flightRecorder.record('question_submit', {
                      step,
                      group: activeStepGroup.groupId,
                      heading: activeStepGroup.heading.slice(0, 48),
                      kind: stepActionKind,
                      filledThisStep,
                      updatedDom: qSub.updatedDom
                    })
                    await delay(pacing === 'human' ? 1200 : 280, taskSignal)
                    // Loop immediately so any newly unlocked answer-wall Part B or retry feedback is handled right away!
                    continue
                  } else {
                    blockedGroupKeys.add(activeGroupKey)
                    continue
                  }
                } else {
                  // No fillable/changed answers for this question block — don't submit unchanged/blank answers!
                  // If a multi-group batch call dropped this question's chunk due to a transient error (0 answers
                  // returned for it while sibling chunks succeeded), defer it ONCE so it gets its own individual solve
                  // instead of immediately burning its retry cap!
                  if (hadMultiGroupBatchMiss && !transientMissKeys.has(activeGroupKey)) {
                    transientMissKeys.add(activeGroupKey)
                    this.log(
                      'info',
                      `[Autopilot] Batch chunk missed ${activeStepGroup.heading.slice(0, 40)} transiently — will retry individually.`
                    )
                    continue
                  }
                  if (isRetryingIncorrectGroup) {
                    const prevTries = groupRetryCounts.get(activeGroupKey) ?? 0
                    groupRetryCounts.set(activeGroupKey, prevTries + 1)
                  } else {
                    blockedGroupKeys.add(activeGroupKey)
                  }
                  continue
                }
              } else {
                const stillEmpty = stepGroups.filter((g) => g.unansweredFieldIds.length > 0).length
                const stillUnsub = stepGroups.filter((g) => g.submissionState === 'unsubmitted' && g.filledInputCount > 0).length
                const stillWrong = stepGroups.filter((g) => (g.incorrectFieldIds?.length ?? 0) > 0).length
                this.log(
                  'info',
                  `[Autopilot] Question loop complete after ${submittedStepsCount} submit(s) (${retriedIncorrectSteps} self-correction retry/retries) — remaining: ${stillEmpty} empty, ${stillUnsub} unsubmitted, ${stillWrong} with incorrect mark.`
                )
                this.flightRecorder.record('question_groups_final', {
                  submittedStepsCount,
                  retriedIncorrectSteps,
                  stillEmpty,
                  stillUnsub,
                  stillWrong,
                  blocks: stepGroups.map((g) => ({
                    id: g.groupId,
                    state: g.submissionState,
                    empty: g.unansweredFieldIds.length,
                    wrong: g.incorrectFieldIds?.length ?? 0,
                    filled: g.filledInputCount,
                    heading: g.heading.slice(0, 48)
                  }))
                })
                // All per-question blocks on this page have already been handled — do NOT fall
                // through to generic post-solve clicking (which would re-click a clean Submit button!).
                break
              }
            }

            // Universal Observe -> Decide -> Act step progression (multi-page Next Question / final Submit Assignment)
            const postMap = await captureBrowserUniversalActionMap(activeTab)
            if (postMap) {
              const nextDecision = await decideUniversalTaskStep({
                apiKey,
                backupApiKey: this.getBackupKey(),
                model: settings.model,
                actionMap: postMap,
                taskTitle: `${item.course} — ${item.title}`,
                completionMode: policy.mode,
                stage: 'after-solve',
                unansweredCount: 0,
                signal: taskSignal,
                onRateLimitWait: (sec) => {
                  item.note = `${this.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                  this.broadcastMission()
                  this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                  this.emitPause(sec,
                    `Task ${tIdx + 1}/${totalTasks} · Resuming in ${formatWaitDuration(sec)}`,
                    `Paused cleanly on ${item.title}`,
                    taskFilled,
                    taskTotal,
                    true
                  )
                }
              })
              if (nextDecision.action === 'flag') {
                item.status = 'flagged'
                item.note = nextDecision.reason
                break
              }
              const nextEl = postMap.elements.find((e) => e.id === nextDecision.elementId)
              const nextGate = nextEl
                ? gateControlClick(navControlDescription(nextEl), policy.mode)
                : gateTaskActionClick(nextEl, policy.mode)
              if (nextDecision.action === 'click' && nextDecision.elementId && !nextGate.allowed) {
                this.log('warn', `[Autopilot] ${nextGate.reason}`)
                if (nextGate.finalSubmitLeft) finalSubmitLeft = true
                this.flightRecorder.record('click_blocked', { stage: 'after-solve', label: (nextEl?.label || '').slice(0, 60), effect: nextGate.effect })
              } else if (nextDecision.action === 'click' && nextDecision.elementId) {
                const clk = await clickBrowserNavElement(activeTab, nextDecision.elementId, taskSignal)
                if (clk.ok) {
                  activeTab = { ...activeTab, url: clk.url }
                  this.log(
                    'info',
                    `[Autopilot] Universal agent clicked "${clk.label || nextDecision.elementId}" — ${nextDecision.reason}`
                  )
                  if (
                    policy.finalSubmit &&
                    /submit\s+(assignment|quiz|exam|all|problem\s+set)|turn\s+in|finish|complete\s+module|post\s+reply|publish\s+post|confirm\s+submission/i.test(
                      `${clk.label || ''} ${nextDecision.reason}`
                    )
                  ) {
                    // Handle two-step confirmation modals (e.g. "Confirm Submission") universally
                    await delay(450, taskSignal)
                    const confirmMap = await captureBrowserUniversalActionMap(activeTab)
                    const confirmEl = confirmMap?.elements.find((e) =>
                      /\b(confirm\s+(submission|submit|and\s+submit|&?\s*submit)|yes,?\s*submit)\b/i.test(e.label)
                    )
                    // The confirm click passes the gate too: in this mode it only ever stops a payment
                    const confirmGate = confirmEl ? gateControlClick(navControlDescription(confirmEl), policy.mode) : null
                    if (confirmEl && confirmGate && !confirmGate.allowed) {
                      this.log('warn', `[Autopilot] ${confirmGate.reason}`)
                      this.flightRecorder.record('click_blocked', { stage: 'confirm', label: confirmEl.label.slice(0, 60), effect: confirmGate.effect })
                    } else if (confirmEl) {
                      const confirmClk = await clickBrowserNavElement(activeTab, confirmEl.id, taskSignal)
                      if (confirmClk.ok) {
                        activeTab = { ...activeTab, url: confirmClk.url }
                        this.log(
                          'info',
                          `[Autopilot] Confirmed submission via "${confirmClk.label || confirmEl.id}".`
                        )
                      }
                    }
                    submittedFinal = true
                    // Allow async SPA fetch() submission requests to finish before navigating away
                    await delay(450, taskSignal)
                    break
                  }
                  await delay(pacing === 'human' ? 1400 : 750, taskSignal)
                  continue
                }
              }
            }

            // Check if a conditional follow-up field appeared on the same page
            if (step === 1) {
              await delay(300, taskSignal)
              const recheck = await recaptureBrowserDomSnapshot(activeTab)
              if (recheck && recheck.fields.length > 0) continue
            }
            break
          }

          if (taskSignal.aborted) {
            item.status = this.skipCurrentTask ? 'skipped' : 'pending'
            this.broadcastMission()
            continue
          }

          this.lastTaskTab = activeTab
          outcome.prepared = preparedAnswers.length
          outcome.submitted = outcome.submitted || submittedFinal || submittedStepsCount > 0
          if (!outcome.draft && writingTask.isWriting) {
            outcome.draft = splitWrittenPost(writingWritten.length > 0 ? writingWritten : preparedAnswers).body
          }
          // The whole text written into the page's writing fields, kept with the result (copyable)
          if (writingTask.isWriting && writingWritten.length > 0) outcome.written = writingWritten

          // Prepare Only with nothing worked out falls through to the honest status below
          if (
            answerHold &&
            item.status !== 'flagged' &&
            (answerHold.cause === 'autosave' || preparedAnswers.length > 0)
          ) {
            // Nothing typed: the prepared answers (or the drafted post) are in a file for the student
            if (writingTask.isWriting) {
              const post = splitWrittenPost(preparedAnswers)
              if (!post.subject && writingExistingSubject) post.subject = writingExistingSubject
              // eval seam (docs/quality/process.md §0): baseDir is undefined outside eval
              item.deliverable = saveWritingDraft({ course: item.course, title: item.title, subject: post.subject, body: post.body, task: writingTask, baseDir: this.evalOverrides?.outDir })
            } else if (preparedAnswers.length > 0) {
              item.deliverable = savePreparedAnswers({
                course: item.course,
                title: item.title,
                answers: preparedAnswers,
                signals: answerHold.signals,
                cause: answerHold.cause,
                baseDir: this.evalOverrides?.outDir // eval seam (docs/quality/process.md §0)
              })
            }
            // What the run made is the answers as written, in a file: not a paper (quality/scorecard.ts)
            this.flightRecorder.record('answers_prepared', { cause: answerHold.cause, answers: preparedAnswers.length, writing: writingTask.isWriting })
            item.status = 'flagged'
            item.note = preparedHoldNote(answerHold.cause, preparedAnswers.length, writingTask.isWriting, runtimeHold)
            this.emitHud(
              answerHold.cause === 'prepare-only'
                ? 'Answers prepared — nothing entered on the page'
                : runtimeHold
                  ? 'Answers prepared — the page tried to save while typing'
                  : 'Answers prepared — page saves as you type',
              'warn'
            )
          } else if (item.deliverable && item.deliverable.files.length > 0 && item.status !== 'flagged') {
            item.status = 'ready-review'
            completedTasks += 1
          } else if (item.status !== 'flagged') {
            // Honest status (quality/honest-status.ts): nothing filled, submitted or built is never "ready"
            const nothingDone = nothingDoneVerdict({
              todoEntries: todoChecklist?.entries ?? null,
              filled: taskFilled,
              totalFields: taskTotal,
              submittedSteps: submittedStepsCount,
              submittedFinal,
              openedDedicatedTab
            })
            if (nothingDone) {
              item.status = nothingDone.status
              item.note = nothingDone.note
            } else if (policy.finalSubmit && submittedFinal) {
              item.status = 'completed'
              item.note =
                submittedStepsCount > 0
                  ? taskFilled > 0
                    ? `Filled ${taskFilled} answer(s), submitted ${submittedStepsCount} step(s) & finished assignment.`
                    : `Submitted ${submittedStepsCount} saved question step(s) & finished assignment.`
                  : `Filled ${taskFilled} answer(s) & submitted.`
              completedTasks += 1
            } else if (policy.finalSubmit) {
              // Only look for a final whole-assignment submit button if this isn't purely per-question graded
              // OR if a real final submit button exists outside navigation bars
              const fin = await runBrowserStepNavigation(activeTab, 'final-submit')
              if (fin.kind === 'clicked') outcome.submitted = true
              item.status = 'completed'
              item.note =
                fin.kind === 'clicked'
                  ? taskFilled > 0
                    ? `Submitted ${taskFilled} answer(s) via "${fin.label}".`
                    : `Submitted ${submittedStepsCount} saved step(s) via "${fin.label}".`
                  : submittedStepsCount > 0
                    ? taskFilled > 0
                      ? `Filled ${taskFilled} answer(s) & submitted ${submittedStepsCount} question step(s).`
                      : `Submitted ${submittedStepsCount} saved question step(s).`
                    : `Completed ${taskFilled} answer(s).`
              completedTasks += 1
            } else if (finalSubmitLeft && !policy.finalSubmit) {
              // Filled (and questions checked one by one); the whole-assignment control was left alone
              item.status = 'ready-review'
              item.note = finalSubmitLeftNote(taskFilled, submittedStepsCount)
              completedTasks += 1
            } else if (pausedAtAnswerWall) {
              item.status = 'ready-review'
              item.note = `Filled ${taskFilled} visible answer(s) — paused at answer wall (each part requires submitting to unlock the next). Review in tab, or switch to Step-by-Step / Fill and Submit to unlock all parts.`
              completedTasks += 1
            } else if (policy.submitSteps && submittedStepsCount > 0) {
              item.status = 'ready-review'
              item.note =
                taskFilled > 0
                  ? `Filled ${taskFilled} answer(s) across ${submittedStepsCount} unlocked step(s) — stopped before final assignment submit.`
                  : `Submitted ${submittedStepsCount} saved question step(s) — stopped before final assignment submit.`
              completedTasks += 1
            } else if (writingTask.isWriting) {
              item.status = 'ready-review'
              item.note = writingFilledNote(writingTask, taskFilled, openedDedicatedTab)
              const post = splitWrittenPost(writingWritten)
              if (!post.subject && writingExistingSubject) post.subject = writingExistingSubject
              item.note += await this.checkOpenWritingOutput(item, writingTask, writingPlan, post.subject, post.body, taskSignal)
              completedTasks += 1
            } else {
              item.status = 'ready-review'
              item.note = openedDedicatedTab
                ? `Filled ${taskFilled} answer(s) — left open in its own tab for review.`
                : `Filled ${taskFilled} answer(s) — ready for your review.`
              completedTasks += 1
            }
          }

          this.recordHistory({
            title: `${item.course} · ${item.title}`,
            url: item.url,
            mode: 'html',
            totalFields: taskTotal,
            filledCount: taskFilled,
            failedCount: taskFailed,
            skippedCount: taskSkipped,
            durationMs: Date.now() - taskStarted,
            status: 'completed',
            items: taskItems
          })
          this.broadcastMission()
        } catch (err) {
          if (taskSignal.aborted) {
            item.status = this.skipCurrentTask ? 'skipped' : 'pending'
            this.flightRecorder.record('task_aborted', { title: item.title, skipped: this.skipCurrentTask })
          } else if (err instanceof QuestionNeededError) {
            // The question the task answers is on a page that could not be read: nothing was written,
            // filled or prepared. The checklist row asks for it; the rest of the run goes on.
            item.status = 'flagged'
            item.questionNeeded = { where: err.where }
            item.note = err.message
            this.log('warn', `[Autopilot] "${item.title}" stopped before writing: ${err.message}`)
            this.emitHud(QUESTION_NEEDED_LABEL, 'warn')
            this.emitOverlay('needs-input', QUESTION_NEEDED_LABEL, `${item.title} — type the question in AutoFill Desk`, completedTasks, totalTasks, true)
            this.flightRecorder.record('question_needed', { title: item.title, where: err.where })
          } else if (err instanceof PageDialogBlockedError) {
            // The page is frozen by its own pop-up ("Leave site?", "Start the quiz?"): never answered
            // for the student — they choose, then re-run the task.
            item.status = 'flagged'
            item.note = err.message
            item.pagePopupBlocked = { tab: err.tabTitle, answeredOn: err.answeredOn }
            this.log('warn', `[Autopilot] "${item.title}" paused: ${err.message}`)
            this.emitHud('A page is waiting for you to answer a pop-up', 'warn')
            this.flightRecorder.record('page_dialog_blocked', { title: item.title })
          } else {
            item.status = 'error'
            item.note = describeError(err, settings.model)
            this.log('error', `[Autopilot] "${item.title}" failed: ${item.note}`)
            this.flightRecorder.record('task_error', {
              title: item.title,
              error: item.note,
              rawError: err instanceof Error ? err.message : String(err)
            })
          }
          this.broadcastMission()
        } finally {
          // The save watch never outlives its task (stop, skip, error or done)
          typingWatch?.stop()
          typingWatch = null
          this.currentTaskAbort = null
          // A task held below the student's choice by the test-build floor says so in its note
          if (runMode.downgraded && !(item.note || '').startsWith(TEST_BUILD_DOWNGRADE_NOTE)) {
            item.note = item.note ? `${TEST_BUILD_DOWNGRADE_NOTE} ${item.note}` : TEST_BUILD_DOWNGRADE_NOTE
            this.broadcastMission()
          }
          // The task's result block (polish plan C6): only a task that ran to an end has one
          if (taskRanToAnEnd(item.status)) {
            item.result = buildTaskResult(
              item,
              { ...outcome, ...this.taskChecks.get(item.id), ranAs: policy.mode, heldBack: runMode.downgraded, filled: taskFilled, total: taskTotal },
              Date.now()
            )
            this.broadcastMission()
          }
          this.taskChecks.delete(item.id)
          // End-of-task scorecard (docs/quality/process.md §2): log, flight event, .scorecard.json
          reportTaskScorecard({
            item,
            completionMode: policy.mode,
            startedAt: taskStarted,
            events: this.flightRecorder.getRecentEvents(400),
            log: (level, message) => this.log(level, message),
            record: (event, data) => this.flightRecorder.record(event, data)
          })
          if (item.deliverable) {
            this.telemetry.annotate({ deliverableKind: item.deliverable.kind })
          }
          const telemetryOutcome =
            item.status === 'completed'
              ? 'completed'
              : item.status === 'ready-review' || item.status === 'flagged'
                ? 'needs-review'
                : taskAbort.signal.aborted || run.signal.aborted
                  ? 'stopped'
                  : 'failed'
          const telemetryRecord = this.telemetry.finishTask(telemetryOutcome)
          if (settings.engagementLogEnabled) {
            const recentEvents = this.flightRecorder.getRecentEvents(80)
            let obstacleType: EngagementObstacleType = 'none'
            if (item.questionNeeded) {
              obstacleType = 'missing-question'
            } else if (item.pagePopupBlocked) {
              obstacleType = 'modal-dialog'
            } else {
              const autoEv = [...recentEvents]
                .reverse()
                .find((e) => {
                  const d = e.data as Record<string, unknown> | undefined
                  return e.event === 'autosave_check' && d?.autosave === true
                })
              if (autoEv) {
                const d = autoEv.data as Record<string, unknown> | undefined
                obstacleType = d?.remembered
                  ? 'autosave-remembered'
                  : d?.runtime
                    ? 'autosave-runtime'
                    : 'autosave-static'
              }
            }
            const resolutionStrategy: EngagementResolutionStrategy =
              telemetryOutcome === 'stopped'
                ? 'stopped'
                : item.questionNeeded || item.pagePopupBlocked
                  ? 'ask-student'
                  : item.deliverable
                    ? 'build-deliverable'
                    : taskFilled > 0
                      ? 'fill-page'
                      : item.result?.files?.length
                        ? 'prepare-file'
                        : 'none'
            const voiceAfter = this.voiceStore.getProfile()
            this.engagementLog.append(true, {
              installId: this.store.getRotatingEngagementInstallId(),
              taskType: item.deliverable?.kind || item.workLane || item.itemType || 'other',
              autonomyMode: policy.mode,
              voiceSource: this.voiceSourceForEngagement(),
              styleVector: voiceAfter.styleVector,
              acceptedWithoutFurtherEdit: item.status === 'completed',
              lmsFamily: classifyLmsFamilyFromUrl(item.url || this.mission?.portalUrl),
              obstacleType,
              resolutionStrategy,
              resolutionSuccess: item.status === 'completed' || item.status === 'ready-review',
              timeToSettleMs: Date.now() - taskStarted,
              llmCalls: telemetryRecord?.llmCalls,
              promptTokens: telemetryRecord?.promptTokens,
              cachedReadTokens: telemetryRecord?.cachedReadTokens,
              completionTokens: telemetryRecord?.completionTokens,
              estimatedCostUsd: telemetryRecord?.estimatedCostUsd
            })
          }
        }
      }

      if (this.mission) {
        this.mission.currentItemId = null
        this.mission.status = run.signal.aborted ? 'stopped' : 'completed'
        this.broadcastMission()
      }

      if (!run.signal.aborted) {
        this.log(
          'success',
          `Autopilot complete — finished ${completedTasks}/${totalTasks} queued assignment(s).`
        )
        // Tasks that stopped to ask for their question keep the status bar on that, not on "done"
        const asking = queue.filter((q) => q.questionNeeded)
        if (asking.length > 0) {
          this.emitHud(QUESTION_NEEDED_LABEL, 'warn')
          this.emitOverlay(
            'needs-input',
            QUESTION_NEEDED_LABEL,
            asking.length === 1
              ? `${asking[0].title} — type the question in AutoFill Desk`
              : `${asking.length} tasks — type their questions in AutoFill Desk`,
            completedTasks,
            totalTasks,
            false
          )
        } else {
          this.emitHud(`Done (${completedTasks}/${totalTasks})`, 'success', 4000)
          this.emitOverlay(
            'done',
            `Finished · ${completedTasks} of ${totalTasks} tasks`,
            'See what is ready for you on Today',
            completedTasks,
            totalTasks,
            false,
            5000
          )
        }
        if (!isEvalMode()) this.window.show() // eval seam (docs/quality/process.md §0): no window
      }
    } finally {
      // Never leave the mission stuck in 'running'/'paused' if pre-flight returned early or threw
      const finalMissionStatus = this.mission?.status as string | undefined
      if (this.mission && (finalMissionStatus === 'running' || finalMissionStatus === 'paused')) {
        this.mission.currentItemId = null
        this.mission.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
        this.broadcastMission()
      }
      this.endPosition()
      this.currentTaskAbort = null
      this.missionPaused = false
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  openSettings(): void {
    this.window.show()
  }

  stopActiveRun(): void {
    this.abort('Stopped by user')
  }

  toggleOverlay(): AutoFillState {
    const settings = this.store.getSettings()
    if (settings.operatingMode === 'stealth') return this.getState()
    if (this.overlay.isVisible()) {
      this.overlay.dismiss()
    } else {
      if (settings.overlayPosition === 'off') {
        this.store.update({ overlayPosition: 'bottom-center' })
      }
      this.overlay.clearDismissed()
      this.syncOverlayConfig()
      this.overlay.restore()
    }
    return this.getState()
  }

  // ---------------------------------------------------------------------------
  // Hotkey plumbing
  // ---------------------------------------------------------------------------

  private registerHotkey(accelerator: string): boolean {
    try {
      const ok = globalShortcut.register(accelerator, () => this.onHotkey())
      if (ok) this.registeredHotkey = accelerator
      return ok
    } catch {
      return false
    }
  }

  private unregisterHotkey(): void {
    if (!this.registeredHotkey) return
    globalShortcut.unregister(this.registeredHotkey)
    this.registeredHotkey = null
  }

  private registerAbortKey(): void {
    // eval seam (docs/quality/process.md §0): a background eval run never takes the global Esc key
    if (isEvalMode()) return
    try {
      globalShortcut.register(ABORT_ACCELERATOR, () => this.abort('Esc pressed'))
    } catch {
      // Non-fatal: corner failsafe and the hotkey still abort
    }
  }

  private unregisterAbortKey(): void {
    if (globalShortcut.isRegistered(ABORT_ACCELERATOR)) globalShortcut.unregister(ABORT_ACCELERATOR)
  }

  private onHotkey(): void {
    if (this.run) {
      this.abort('Hotkey pressed again')
      return
    }
    void this.fillScreen()
  }

  private abort(reason: string): void {
    const hadRun = Boolean(this.run)
    const hadSignInCheck = Boolean(this.schoolSignInAbort)
    // Always unblock pending waits, pause flags, and stuck mission states even if this.run already cleared
    this.missionPaused = false
    releasePopupWaits()
    this.currentTaskAbort?.abort()
    this.schoolSignInAbort?.abort()
    if (this.run) {
      this.run.abort()
    }
    const missionChanged = stopMissionImmediately(this.mission)
    if (missionChanged) {
      this.broadcastMission()
    }
    if (hadRun || hadSignInCheck || missionChanged || this.progress.active || this.status !== 'idle') {
      this.log('warn', `Aborted — ${reason}.`)
      this.endPosition()
      this.emitHud('Stopped', 'warn', 2000)
      this.emitOverlay('stopped', 'Stopped', reason, 0, 0, false, 2400)
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  // ---------------------------------------------------------------------------
  // Capture → Gemini → type pipeline
  // ---------------------------------------------------------------------------

  async fillScreen(): Promise<void> {
    if (this.run) return

    const { key: apiKey } = this.store.getApiKey()
    const settings = this.store.getSettings()

    if (!apiKey) {
      this.fail('No API key configured — add one under Settings → Advanced.', 'No API key')
      return
    }

    const run = new AbortController()
    this.run = run
    this.registerAbortKey()
    this.overlay.clearDismissed()

    // -------------------------------------------------------------------------
    // Tier 1 (macOS Direct Browser): Direct Webpage HTML/DOM extraction & filling
    // Reads all visible + off-screen questions & dropdowns directly from the
    // live tab in Chrome/Safari/Brave/Edge/Arc, locks onto that tab ID,
    // and verifies every single filled value via DOM read-back.
    // -------------------------------------------------------------------------
    if (process.platform === 'darwin') {
      try {
        this.setStatus('capturing')
        this.emitHud('Reading HTML…', 'working')
        this.emitOverlay('reading', 'Connecting to browser…', 'Checking live webpage HTML', 0, 0, true)
        const domResult = await captureBrowserDomSnapshot()
        if (run.signal.aborted) {
          this.unregisterAbortKey()
          this.run = null
          this.setStatus(this.listening ? 'listening' : 'idle')
          return
        }

        if (domResult.ok) {
          const { snapshot } = domResult
          const deliv = detectDeliverablePage(snapshot)
          const hasActualFileInput = Boolean(
            (snapshot as DomPageSnapshot & { hasFileUpload?: boolean }).hasFileUpload
          )
          if (
            deliv.isDeliverablePage &&
            (deliv.isProctoredExam ||
              deliv.kind === 'study-guide' ||
              deliv.kind === 'video-script' ||
              hasActualFileInput ||
              snapshot.fields.length > 0)
          ) {
            await this.runQuickDeliverable(snapshot, deliv, apiKey, settings, run)
            return
          }
          if (snapshot.fields.length > 3) {
            await this.runDomFill(snapshot, apiKey, settings, run)
            return
          }
          const captured = await captureExternalPortalScout(snapshot.target)
          if (captured && looksLikePortalDashboard(snapshot, captured.scout)) {
            this.unregisterAbortKey()
            this.run = null
            const hasMappedDestinations = this.courseMap
              .list()
              .some(
                (c) =>
                  c.enabled &&
                  c.location !== 'dashboard' &&
                  c.location !== 'in-person' &&
                  Boolean(c.workUrl)
              )
            if (hasMappedDestinations) {
              await this.runDailySweep()
            } else {
              await this.scanPortal(captured)
            }
            return
          }
          if (deliv.isDeliverablePage) {
            await this.runQuickDeliverable(snapshot, deliv, apiKey, settings, run)
            return
          }
          if (snapshot.fields.length > 0 || snapshot.totalControlsOnPage > 0) {
            await this.runDomFill(snapshot, apiKey, settings, run)
            return
          }
          this.log(
            'info',
            `HTML mode (${snapshot.target.appName}) found 0 standard DOM inputs — falling back to screenshot mode.`
          )
        } else if (
          domResult.reason === 'js-apple-events-disabled' ||
          domResult.reason === 'automation-denied'
        ) {
          this.log('warn', `${domResult.message} Falling back to screenshot mode.`)
        }
      } catch (error) {
        if (run.signal.aborted) {
          this.unregisterAbortKey()
          this.run = null
          this.setStatus(this.listening ? 'listening' : 'idle')
          return
        }
        this.log(
          'warn',
          `HTML mode unavailable (${error instanceof Error ? error.message : String(error)}) — falling back to screenshot mode.`
        )
      }
    }

    // -------------------------------------------------------------------------
    // Mode 2 (Fallback): Screenshot + Auto-Scroll with stale-screen guard
    // -------------------------------------------------------------------------
    if (!isInputAutomationSupported()) {
      this.unregisterAbortKey()
      this.run = null
      this.fail(`Typing automation isn't supported on ${process.platform}.`, 'Unsupported')
      return
    }
    if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
      this.unregisterAbortKey()
      this.run = null
      systemPreferences.isTrustedAccessibilityClient(true)
      this.refreshPermissions()
      this.fail(
        'Grant Accessibility permission (System Settings → Privacy & Security), then retry.',
        'Need access'
      )
      return
    }

    const hideWindow = settings.hideWindowWhileFilling && this.window.isVisible()
    const maxPasses = settings.autoScrollFullPage ? MAX_SCROLL_PASSES : 1

    const captureFull = async (fingerprintOnly = false): Promise<PrimaryScreenCapture> => {
      const display = screen.getPrimaryDisplay()
      const scale = Math.min(1, CAPTURE_MAX_EDGE / Math.max(display.size.width, display.size.height))
      return capturePrimaryScreen({
        maxWidth: Math.round(display.size.width * scale),
        maxHeight: Math.round(display.size.height * scale),
        jpegQuality: 85,
        fingerprintOnly
      })
    }

    try {
      // 1. Initial capture
      this.setStatus('capturing')
      this.emitHud('Scanning…', 'working')
      this.emitOverlay('reading', 'Scanning screen…', 'Preparing full-page capture', 0, 0, true)
      this.log(
        'info',
        settings.autoScrollFullPage
          ? 'Starting full-page AutoFill sweep (move mouse to a corner or press Esc to abort)…'
          : 'Capturing primary screen…'
      )
      if (hideWindow) {
        this.window.hide()
        await delay(HIDE_SETTLE_MS, run.signal)
        if (run.signal.aborted) return
      }

      // If full-page sweep is enabled, scroll all the way to the top of the webpage first
      // so the user never has to manually start at the top to avoid missing earlier questions.
      if (settings.autoScrollFullPage) {
        const topOutcome = await this.scrollToPageTop(run.signal)
        if (topOutcome === 'failsafe') {
          this.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
          this.emitHud('Stopped', 'warn', 2000)
          return
        }
        if (topOutcome === 'cancelled' || run.signal.aborted) return
      }

      this.setStatus('capturing')
      this.emitHud('Scanning…', 'working')
      this.emitOverlay('reading', 'Capturing screen…', 'Section 1 snapshot', 0, 0, true)
      let currentCapture = await captureFull()
      if (run.signal.aborted) return

      const pageMemory: string[] = []
      const runStarted = Date.now()
      const runItems: AutoFillRunItem[] = []
      let totalAnswered = 0
      let totalSkipped = 0
      let passesRun = 0
      let hitFailsafe = false

      for (let pass = 1; pass <= maxPasses; pass++) {
        passesRun = pass
        const passPrefix = settings.autoScrollFullPage ? `[Section ${pass}] ` : ''

        // 2. Analyze single current screenshot with Gemini (single-image grounding gives best box_2d accuracy)
        this.setStatus('thinking')
        this.emitHud(pass > 1 ? `Working (p${pass})…` : 'Working…', 'working')
        this.emitOverlay(
          'solving',
          pass > 1 ? `Analyzing section ${pass}…` : 'Analyzing screen…',
          totalAnswered > 0 ? `${totalAnswered} answered so far` : engineTierLabel(settings.model),
          totalAnswered,
          0,
          true
        )
        this.log('info', `${passPrefix}Analyzing ${currentCapture.width}×${currentCapture.height} (${engineTierLabel(settings.model)})…`)
        const started = Date.now()
        const { block: voiceBlock } = buildWritingVoiceBlock(
          this.voiceStore.getProfile(),
          pageMemory.join('\n') || settings.profile
        )
        const { fields, pageContext } = await this.detectWithRetry(
          {
            apiKey,
            model: settings.model,
            context: settings.profile,
            answerStyle: settings.answerStyle,
            writingVoiceBlock: voiceBlock,
            earlierPageContext: pageMemory.join('\n---\n'),
            imageBase64: currentCapture.imageBase64,
            signal: run.signal
          },
          pass
        )
        if (run.signal.aborted) return

        if (pageContext) {
          pageMemory.push(pageContext)
          while (pageMemory.join('\n---\n').length > MAX_PAGE_MEMORY_CHARS && pageMemory.length > 1) {
            pageMemory.shift()
          }
        }

        this.log(
          'info',
          `${passPrefix}Found ${fields.length} field(s) in ${((Date.now() - started) / 1000).toFixed(1)}s.`
        )

        const actionable = fields.filter((f) => f.action !== 'skip')
        for (const field of fields) {
          if (field.action === 'skip') {
            totalSkipped += 1
            runItems.push({ label: field.label, value: '', outcome: 'skipped', reason: field.reason })
            this.log('info', `${passPrefix}Skip "${field.label}"${field.reason ? ` — ${field.reason}` : ''}`)
          }
        }

        // 3. Click & type all answers visible in this viewport (with stale-screen / tab-change guard)
        if (actionable.length > 0) {
          // Use identical capture dimensions as currentCapture so unchanged pixels have ~0.0% diff
          const preFillFp = (await captureFull(true)).fingerprint
          if (run.signal.aborted) break

          const stale = fingerprintDiff(currentCapture.fingerprint, preFillFp)
          if (
            stale.mad >= STALE_SCREEN_MAD_THRESHOLD ||
            stale.changedRatio >= STALE_SCREEN_CHANGED_RATIO_THRESHOLD
          ) {
            hitFailsafe = true
            this.log(
              'warn',
              `Screen/tab changed while thinking (mad=${stale.mad.toFixed(1)}, changed=${(stale.changedRatio * 100).toFixed(1)}%) — stopped to avoid clicking the wrong place.`
            )
            this.emitHud('Tab changed', 'warn', 3000)
            this.emitOverlay('stopped', 'Screen changed', 'Stopped safely to avoid clicking wrong tab', totalAnswered, 0, false, 3000)
            break
          }

          const { steps, screenRect } = this.toFillSteps(actionable, currentCapture.display)
          this.setStatus('typing')
          this.emitHud(`Answering 1/${steps.length}`, 'working')
          this.emitOverlay('filling', `Filling section ${pass}`, actionable[0]?.label ?? '', 0, steps.length, true)
          this.log('info', `${passPrefix}Filling ${steps.length} answer(s)…`)

          const outcome = await runFillSteps({
            steps,
            screen: screenRect,
            signal: run.signal,
            startDelayMs: pass === 1 ? 750 : 200,
            onStepStart: (index) => {
              this.emitHud(`Answering ${index + 1}/${steps.length}`, 'working')
              this.emitOverlay(
                'filling',
                `Filling section ${pass}`,
                actionable[index]?.label ?? '',
                index,
                steps.length,
                true
              )
            },
            onStepDone: (index) => {
              const step = steps[index]
              const field = actionable[index]
              if (!step || !field) return
              totalAnswered += 1
              runItems.push({ label: field.label, value: field.value || 'clicked', outcome: 'verified' })
              this.log(
                'success',
                field.action === 'click'
                  ? `Clicked "${field.label}"${field.value ? ` → ${preview(field.value)}` : ''}`
                  : `Typed "${field.label}": ${preview(field.value)}`
              )
            }
          })

          if (outcome === 'failsafe') {
            hitFailsafe = true
            this.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
            this.emitHud('Stopped', 'warn', 2000)
            break
          }
          if (outcome === 'cancelled' || run.signal.aborted) break
        }

        // 4. Scroll down to the next section of the webpage; physical viewport diff detects the true bottom
        if (!settings.autoScrollFullPage || pass >= maxPasses) break

        // Grab a post-fill fingerprint at identical capture dimensions right before scrolling
        const preScrollFp =
          actionable.length > 0 ? (await captureFull(true)).fingerprint : currentCapture.fingerprint
        if (run.signal.aborted) break

        // Try scrolling at primary anchor (center), and if the screen didn't move, confirm with a
        // second scroll at an alternate anchor (in case center was over a non-scrollable widget)
        const anchors: Array<{ xFrac: number; yFrac: number; scale: number }> = [
          { xFrac: 0.5, yFrac: 0.55, scale: 1.0 },
          { xFrac: 0.25, yFrac: 0.5, scale: 1.35 }
        ]

        let nextCapture: PrimaryScreenCapture | null = null
        for (const anchor of anchors) {
          this.setStatus('scrolling')
          this.emitHud(totalAnswered > 0 ? `Scroll (${totalAnswered})…` : 'Scrolling…', 'working')
          this.emitOverlay(
            'scrolling',
            `Moving to section ${pass + 1}…`,
            totalAnswered > 0 ? `${totalAnswered} answered so far` : 'Advancing down the page',
            totalAnswered,
            0,
            true
          )
          const { scrollPoint, screenRect, deltaPx } = this.toScrollTarget(
            currentCapture.display,
            anchor.xFrac,
            anchor.yFrac,
            anchor.scale
          )
          const scrollOutcome = await scrollPageDown({
            x: scrollPoint.x,
            y: scrollPoint.y,
            deltaPx,
            screen: screenRect,
            signal: run.signal
          })
          if (scrollOutcome === 'failsafe') {
            hitFailsafe = true
            this.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
            this.emitHud('Stopped', 'warn', 2000)
            break
          }
          if (scrollOutcome === 'cancelled' || run.signal.aborted) break

          await delay(SCROLL_SETTLE_MS, run.signal)
          if (run.signal.aborted) break

          this.setStatus('capturing')
          this.emitHud('Scanning…', 'working')
          this.emitOverlay(
            'reading',
            `Scanning section ${pass + 1}…`,
            totalAnswered > 0 ? `${totalAnswered} answered so far` : 'Capturing next viewport',
            totalAnswered,
            0,
            true
          )
          const candidate = await captureFull()
          if (run.signal.aborted) break

          const { mad, changedRatio } = fingerprintDiff(preScrollFp, candidate.fingerprint)
          const moved =
            mad >= END_OF_PAGE_MAD_THRESHOLD || changedRatio >= END_OF_PAGE_CHANGED_RATIO_THRESHOLD
          if (moved) {
            nextCapture = candidate
            break
          }
          this.log(
            'info',
            `${passPrefix}Scroll check: minimal change (mad=${mad.toFixed(2)}, changed=${(changedRatio * 100).toFixed(2)}%)`
          )
        }

        if (hitFailsafe || run.signal.aborted) break
        if (!nextCapture) {
          this.log('info', 'Reached the bottom of the webpage.')
          break
        }

        currentCapture = nextCapture
      }

      if (!hitFailsafe && !run.signal.aborted) {
        this.recordHistory({
          title: 'Screen Capture Fill',
          url: '',
          mode: 'screenshot',
          totalFields: totalAnswered + totalSkipped,
          filledCount: totalAnswered,
          failedCount: 0,
          skippedCount: totalSkipped,
          durationMs: Date.now() - runStarted,
          status: 'completed',
          items: runItems
        })
        if (totalAnswered > 0) {
          this.log(
            'success',
            `Done — answered ${totalAnswered} field(s)${passesRun > 1 ? ` across ${passesRun} page sections` : ''}.`
          )
          this.emitHud(`Done (${totalAnswered})`, 'success', 3000)
          this.emitOverlay('done', `Completed · ${totalAnswered} filled`, `Across ${passesRun} screen section(s)`, totalAnswered, totalAnswered, false, 4000)
        } else {
          this.log('warn', 'No unanswered fields detected on this webpage.')
          this.emitHud('No fields', 'warn', 2500)
          this.emitOverlay('stopped', 'No unanswered fields found', 'Everything visible appears filled', 0, 0, false, 3000)
        }
      }
    } catch (error) {
      if (run.signal.aborted) return
      this.fail(describeError(error, settings.model), shortHudError(error))
      return
    } finally {
      this.unregisterAbortKey()
      this.run = null
      if (hideWindow) this.window.showInactive()
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  private async runQuickDeliverable(
    snapshot: DomPageSnapshot,
    deliv: ReturnType<typeof detectDeliverablePage>,
    apiKey: string,
    settings: ReturnType<AutoFillConfigStore['getSettings']>,
    run: AbortController
  ): Promise<void> {
    try {
      const isStudyGuide = deliv.kind === 'study-guide' || deliv.isProctoredExam
      this.log(
        isStudyGuide ? 'warn' : 'info',
        isStudyGuide
          ? `[Quick-Fill] ${deliv.reason} Proctored exam left untouched — preparing Study Guide & Quick-Review Cues…`
          : `[Quick-Fill] ${deliv.reason} Building deliverable files…`
      )
      this.setStatus('thinking')
      this.emitHud(isStudyGuide ? 'Study guide…' : `Building ${deliv.kind}…`, 'working')
      this.emitOverlay(
        'solving',
        isStudyGuide ? 'Preparing study guide' : 'Building deliverable',
        isStudyGuide
          ? 'Proctored exam untouched — building study guide & formulas…'
          : 'Generating ready-to-use files (Comments box untouched)…',
        0,
        1,
        true
      )
      // App-browser mode: the app's own tab on the portal (never the student's browser); signed out →
      // the files are still built, without course material
      const quickStart = await this.appBrowserStart(run.signal, 'Building files', true).catch(() => null)
      const quickTab =
        quickStart && 'tab' in quickStart
          ? quickStart.tab
          : quickStart
            ? null
            : await detectActiveBrowserTab().catch(() => null)
      const quickScout = quickTab ? await captureExternalPortalScout(quickTab).catch(() => null) : null
      const quickGrounding = quickTab
        ? await this.gatherCourseContext({
            tabTarget: quickTab,
            courseName: '',
            assignmentTitle: snapshot.title || 'Assignment Deliverable',
            pageText: snapshot.documentText,
            pageUrl: snapshot.url,
            pageLinks: quickScout?.scout.links,
            isDeliverable: true,
            store: this.courseContextStore,
            signal: run.signal,
            onLog: (lvl, msg) => this.log(lvl, msg),
            readScannedDocument: createScannedDocumentReader(this.store.getApiKey().key, this.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.store.getApiKey().key, this.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.store.getApiKey().key, this.getBackupKey())
          }).catch((err: unknown) => {
            this.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
            return { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
          })
        : { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
      const specPlan = isStudyGuide ? null : await prepareSpecPlan({
        ...this.specCoverageDeps(run.signal, 'Deliverable'),
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        pageText: snapshot.documentText,
        snippets: this.specSnippets(''),
        groundedTitles: quickGrounding.sources.map((s) => s.title),
        readStatedFormat: true
      })
      const quickWriting = await this.withOutsideResearch({
        grounding: quickGrounding,
        instructions: specPlan?.selection.specText || snapshot.documentText,
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        course: '',
        signal: run.signal,
        skip: isStudyGuide
      })

      const quickDraft = await generateDeliverableFromPage({
        apiKey,
        backupApiKey: this.getBackupKey(),
        model: settings.model,
        course: '',
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        detection: deliv,
        snapshot,
        writingVoice: this.voiceStore.getProfile(),
        userContext: settings.profile,
        courseContextBlock: quickWriting.block || undefined,
        courseSources: quickWriting.sources.length > 0 ? quickWriting.sources : undefined,
        requirementsChecklist: specPlan?.checklistBlock,
        statedFormat: specPlan?.statedFormat,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.emitPause(sec,
            `Resuming in ${formatWaitDuration(sec)}…`,
            this.aiPauseReason(),
            0,
            1,
            true
          )
        }
      })
      if (quickGrounding.sources.length > 0) {
        quickDraft.groundedSources = quickGrounding.sources
      }
      if (run.signal.aborted) return
      const { built, coverage: quickCoverage } = await this.checkAndRepairCoverage({
        built: quickDraft,
        plan: specPlan,
        course: '',
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        courseContextBlock: quickWriting.block || undefined,
        courseSources: quickWriting.sources.length > 0 ? quickWriting.sources : undefined,
        signal: run.signal,
        progressLabel: 'Deliverable'
      })
      if (quickWriting.missingStep) built.humanSteps = [quickWriting.missingStep, ...built.humanSteps]
      if (quickCoverage) this.flightRecorder.record('spec_coverage', { title: snapshot.title, ...quickCoverage })

      const title = snapshot.title || 'Assignment Deliverable'
      this.lastDeliverable = {
        title,
        course: '',
        summary: built,
        createdAt: Date.now()
      }
      this.logDeliverableIntegrity(built.folderPath)
      const labels = built.files.map((f) => f.label).join(' + ')
      this.flightRecorder.record('deliverable_built', {
        source: 'quick-fill',
        title,
        kind: built.kind,
        proctoredUntouched: isStudyGuide,
        files: built.files.map((f) => f.label)
      })
      this.log(
        'success',
        isStudyGuide
          ? `[Quick-Fill] Study guide ready (${labels || built.kind}) → ${built.folderPath} (proctored exam page left untouched).`
          : `[Quick-Fill] Deliverable ready (${labels || built.kind}) → ${built.folderPath} (Comments box untouched).`
      )
      this.emitHud(isStudyGuide ? 'Study guide ready' : 'Deliverable ready', 'success', 4500)
      this.emitOverlay(
        'done',
        isStudyGuide ? 'Study guide ready' : 'Deliverable ready',
        labels || 'Ready-to-use files saved to Documents/AutoFill Deliverables',
        built.files.length,
        built.files.length,
        false,
        9000,
        { label: 'Open Folder', path: built.folderPath }
      )
    } catch (error) {
      if (run.signal.aborted) return
      this.fail(describeError(error, settings.model), shortHudError(error))
    } finally {
      if (settleScanningStatus(this.mission, run.signal.aborted)) this.broadcastMission()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  private async runDomFill(
    snapshot: DomPageSnapshot,
    apiKey: string,
    settings: ReturnType<AutoFillConfigStore['getSettings']>,
    run: AbortController
  ): Promise<void> {
    const runStarted = Date.now()
    const runItems: AutoFillRunItem[] = []
    const visual: DomVisualConfig = {
      speed: settings.fillSpeed,
      showGlow: settings.showFieldGlow,
      scrollToField: settings.autoScrollToField,
      accent: settings.accent
    }
    // The save watch over this fill's writes (browser/typing-save-watch.ts): always stopped below
    let typingWatch = null as TypingSaveWatch | null

    try {
      const figNote =
        snapshot.figures.length > 0 ? `, ${snapshot.figures.length} figure(s)` : ''
      this.log(
        'info',
        `HTML mode (${snapshot.target.appName}): ${snapshot.fields.length} unanswered field(s)${figNote}, ${snapshot.alreadyAnsweredCount} already answered on "${snapshot.title || snapshot.url}".`
      )

      if (snapshot.fields.length === 0) {
        this.log('info', 'All fields on this webpage are already answered.')
        this.emitHud('All filled', 'success', 2500)
        this.emitOverlay(
          'done',
          'All fields already answered',
          snapshot.title || snapshot.url,
          snapshot.alreadyAnsweredCount,
          snapshot.alreadyAnsweredCount,
          false,
          3000
        )
        return
      }

      let activeSnapshot = snapshot
      let totalTarget = snapshot.fields.length
      let totalFilled = 0
      let totalFailed = 0
      let totalSkipped = 0
      const skippedLabels = new Set<string>()
      // Pages that save answers while typing are never typed into (browser/autosave-guard.ts)
      let autosaveHold: AutosaveVerdict | null | undefined
      const preparedAnswers: PreparedAnswer[] = []
      const maxDomPasses = 2
      // A page that looked like no saving page but SENT a typed answer by itself while the app wrote
      // (the save watch, app browser only): what was written, so a held request turns it into prepared answers
      const watchedWrites: Array<{ row: AutoFillRunItem; label: string; prepared: string; ok: boolean }> = []
      let runtimeNotRestored = null as string[] | null
      const holdOnRuntimeSave = async (): Promise<void> => {
        if (!typingWatch || autosaveHold) return
        const res = await typingWatch.restoreAndStop()
        const verdict = runtimeAutosaveVerdict(res)
        runtimeNotRestored = res.notRestored.map((n) => n.label)
        const rememberedPattern = this.campusMemory.recordAutosaveRoute(activeSnapshot.target.url || snapshot.url || '')
        if (rememberedPattern) {
          this.log('info', `[Safety] Remembered autosave route (${rememberedPattern}) so future runs skip live typing here.`)
        }
        this.flightRecorder.record('autosave_check', {
          autosave: true,
          signals: verdict.signals,
          runtime: true,
          held: res.held.map((h) => `${h.method} ${h.url}`),
          restored: res.restored.length,
          notRestored: res.notRestored.length
        })
        this.log(
          'warn',
          `[Safety] "${snapshot.title || snapshot.url}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — put back ${res.restored.length} field(s); preparing the answers in a file instead (nothing is saved on the page).`
        )
        for (const n of res.notRestored) this.log('warn', `[Safety] Could not put back "${n.label}": ${n.reason}. It still holds what the app typed.`)
        for (const w of watchedWrites) {
          preparedAnswers.push({ label: w.label, value: w.prepared })
          w.row.outcome = 'skipped'
          w.row.reason = runtimeNotRestored.includes(w.label)
            ? 'Typed, then the page tried to save it by itself — the request was held back, but the field could not be put back: clear it yourself'
            : 'Not entered — the page tried to save it as it was typed; the request was held back and the field put back'
          if (w.ok) totalFilled -= 1
          else totalFailed -= 1
          totalSkipped += 1
        }
        watchedWrites.length = 0
        autosaveHold = verdict
      }

      for (let domPass = 1; domPass <= maxDomPasses; domPass++) {
        if (run.signal.aborted) return
        if (activeSnapshot.fields.length === 0) break

        const labelById = new Map(activeSnapshot.fields.map((f) => [f.id, f.label]))
        const passPrefix = domPass > 1 ? `[Verify pass ${domPass}] ` : ''
        let filledThisPass = 0

        const readyBatches = new Map<number, SolvedDomAnswer[]>()
        let nextBatchToAnimate = 1
        let drainPromise: Promise<void> = Promise.resolve()

        const animateSingleBatch = async (
          batchIndex: number,
          totalBatches: number,
          solved: SolvedDomAnswer[]
        ): Promise<void> => {
          for (const item of solved) {
            if (run.signal.aborted) return
            if (item.action === 'skip') {
              totalSkipped += 1
              skippedLabels.add(item.label)
              runItems.push({ label: item.label, value: '', outcome: 'skipped', reason: item.reason })
              this.log(
                'info',
                `${passPrefix}[Batch ${batchIndex}/${totalBatches}] Skip "${item.label}"${item.reason ? ` — ${item.reason}` : ''}`
              )
              continue
            }

            const lbl = labelById.get(item.id) ?? item.label
            if (autosaveHold === undefined) {
              // The fill-this-page hotkey fills and never submits: it runs under the Review First policy
              autosaveHold = await this.detectAutosaveHold(activeSnapshot.target, snapshot.title || snapshot.url, executionPolicy('fill-and-review'))
              // Not a saving page by its look: in the app's own browser the save watch sees what the page sends
              if (autosaveHold === null) typingWatch = TypingSaveWatch.forFill(executionPolicy('fill-and-review'), activeSnapshot.target, run.signal)
            }
            // The page already sent a written value by itself: stop writing, put it back, prepare the rest
            if (!autosaveHold && typingWatch && typingWatch.heldCount() > 0) await holdOnRuntimeSave()
            if (autosaveHold) {
              totalSkipped += 1
              preparedAnswers.push({ label: lbl, value: preparedAnswerText(item.value, activeSnapshot.fields.find((f) => f.id === item.id)?.options, activeSnapshot.fields.find((f) => f.id === item.id)?.kind) })
              runItems.push({ label: lbl, value: item.value, outcome: 'skipped', reason: 'Not entered — this page saves answers as they are typed' })
              continue
            }
            this.setStatus('typing')
            this.emitHud(`Filling ${totalFilled + 1}/${totalTarget}`, 'working')
            this.emitOverlay(
              'filling',
              `Filling · ${snapshot.target.appName}`,
              `${lbl}${item.value ? ` → ${preview(item.value)}` : ''}`,
              totalFilled,
              totalTarget,
              true
            )

            if (typingWatch) await typingWatch.beforeWrite(item, lbl)
            const result = await applyBrowserDomAnswerAnimated(
              activeSnapshot.target,
              item,
              run.signal,
              visual
            )
            if (run.signal.aborted) return

            const row: AutoFillRunItem = result.ok
              ? { label: lbl, value: result.value, outcome: 'verified' }
              : { label: lbl, value: '', outcome: 'unverified', reason: result.reason || 'Failed' }
            runItems.push(row)
            if (typingWatch) {
              const f = activeSnapshot.fields.find((x) => x.id === item.id)
              watchedWrites.push({ row, label: lbl, prepared: preparedAnswerText(item.value, f?.options, f?.kind), ok: result.ok })
            }
            if (result.ok) {
              totalFilled += 1
              filledThisPass += 1
              this.log('success', `Verified "${lbl}" → ${preview(result.value)}`)
            } else {
              totalFailed += 1
              this.log('warn', `Unverified "${lbl}" — ${result.reason || 'Failed'}`)
            }
            this.emitHud(`Filled ${totalFilled}/${totalTarget}`, 'working')
            this.emitOverlay(
              'filling',
              `Filling · ${snapshot.target.appName}`,
              `${lbl} → ${preview(result.value || item.value)}`,
              totalFilled,
              totalTarget,
              true
            )
          }
        }

        const scheduleDrain = (totalBatches: number): void => {
          drainPromise = drainPromise.then(async () => {
            while (!run.signal.aborted && readyBatches.has(nextBatchToAnimate)) {
              const batch = readyBatches.get(nextBatchToAnimate)!
              readyBatches.delete(nextBatchToAnimate)
              const idx = nextBatchToAnimate++
              await animateSingleBatch(idx, totalBatches, batch)
            }
          })
        }

        this.setStatus('thinking')
        const voiceProfile = this.voiceStore.getProfile()
        await solveDomSnapshot({
          apiKey,
          backupApiKey: this.getBackupKey(),
          model: settings.model,
          context: settings.profile,
          answerStyle: settings.answerStyle,
          writingVoice: voiceProfile,
          snapshot: activeSnapshot,
          signal: run.signal,
          onChunkStart: ({ chunkIndex, totalChunks, chunkFields }) => {
            if (totalFilled === 0) {
              this.setStatus('thinking')
              const hudLabel =
                domPass > 1
                  ? 'Re-checking…'
                  : totalChunks > 1
                    ? `Solving ${chunkIndex}/${totalChunks}…`
                    : 'Solving HTML…'
              this.emitHud(hudLabel, 'working')
              this.emitOverlay(
                'solving',
                domPass > 1 ? 'Checking follow-up fields…' : `Solving ${totalTarget} fields…`,
                `${snapshot.title || snapshot.url} · Batch ${chunkIndex}/${totalChunks}`,
                totalFilled,
                totalTarget,
                true
              )
            }
            this.log(
              'info',
              `${passPrefix}[Batch ${chunkIndex}/${totalChunks}] Solving ${chunkFields} field(s) (${engineTierLabel(settings.model)})…`
            )
          },
          onChunkRetry: (attempt, total) => {
            this.log('warn', `Solver busy — retrying (${attempt}/${total})…`)
            if (totalFilled === 0) {
              this.emitHud(`Retrying (${attempt}/${total})…`, 'warn')
              this.emitOverlay(
                'retrying',
                `High load — retrying (${attempt}/${total})`,
                'Switching to backup solver automatically…',
                totalFilled,
                totalTarget,
                true
              )
            }
          },
          onRateLimitWait: (sec) => {
            this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              'Paused cleanly on current question — progress preserved',
              totalFilled,
              totalTarget,
              true
            )
          },
          onChunkSolved: (solved, { chunkIndex, totalChunks }) => {
            if (run.signal.aborted) return
            readyBatches.set(chunkIndex, solved)
            scheduleDrain(totalChunks)
          }
        })

        await drainPromise

        // After the last write the watch stays on a moment: a page that sends an answer when it
        // changes (or a moment after) shows now. Nothing sent: the watch stops, the fill stands.
        if (!run.signal.aborted && !autosaveHold && typingWatch && typingWatch.hasUnsettledWrites()) {
          if (await typingWatch.settle()) await holdOnRuntimeSave()
          else this.flightRecorder.record('autosave_check', { autosave: false, signals: [], runtime: true, watched: watchedWrites.length })
        }
        if (autosaveHold) break

        if (run.signal.aborted || domPass >= maxDomPasses || filledThisPass === 0) break

        // Quick re-scan on the locked tab to catch any dynamically revealed or missed fields
        await delay(250, run.signal)
        if (run.signal.aborted) return
        const refreshed = await recaptureBrowserDomSnapshot(snapshot.target)
        if (!refreshed || refreshed.fields.length === 0) break
        const genuinelyRemaining = refreshed.fields.filter((f) => !skippedLabels.has(f.label))
        if (genuinelyRemaining.length === 0) break
        totalTarget += genuinelyRemaining.length
        this.log(
          'info',
          `Re-scan found ${genuinelyRemaining.length} remaining unanswered field(s) — running pass ${domPass + 1}…`
        )
        activeSnapshot = { ...refreshed, fields: genuinelyRemaining }
      }

      if (run.signal.aborted) {
        this.recordHistory({
          title: snapshot.title || snapshot.url,
          url: snapshot.url,
          mode: 'html',
          totalFields: totalTarget,
          filledCount: totalFilled,
          failedCount: totalFailed,
          skippedCount: totalSkipped,
          durationMs: Date.now() - runStarted,
          status: 'stopped',
          items: runItems
        })
        return
      }

      this.recordHistory({
        title: snapshot.title || snapshot.url,
        url: snapshot.url,
        mode: 'html',
        totalFields: totalTarget,
        filledCount: totalFilled,
        failedCount: totalFailed,
        skippedCount: totalSkipped,
        durationMs: Date.now() - runStarted,
        status: 'completed',
        items: runItems
      })

      if (autosaveHold && preparedAnswers.length > 0) {
        const saved = savePreparedAnswers({
          course: '',
          title: snapshot.title || 'This page',
          answers: preparedAnswers,
          signals: autosaveHold.signals
        })
        const savedPath = saved.files[0]?.path ?? saved.folderPath
        const holdNote = runtimeNotRestored ? runtimeHoldNote(preparedAnswers.length, false, runtimeNotRestored) : autosaveHoldNote(preparedAnswers.length, false)
        this.log('warn', `[Safety] ${holdNote} Saved to "${savedPath}".`)
        this.emitHud(runtimeNotRestored ? 'Answers prepared — the page tried to save while typing' : 'Answers prepared — page saves as you type', 'warn', 6000)
        this.emitOverlay(
          'done',
          `Prepared ${preparedAnswers.length} answer${preparedAnswers.length === 1 ? '' : 's'}`,
          'Page saves as you type — open your prepared answers file',
          preparedAnswers.length,
          preparedAnswers.length,
          false,
          8000,
          { label: 'Open Answers', path: savedPath }
        )
      } else if (totalFilled > 0) {
        const extra = [
          totalFailed > 0 ? `${totalFailed} unverified` : '',
          totalSkipped > 0 ? `${totalSkipped} skipped` : ''
        ]
          .filter(Boolean)
          .join(', ')
        this.log(
          'success',
          `Done (HTML mode) — verified ${totalFilled}/${totalTarget} field(s)${extra ? ` (${extra})` : ''}.`
        )
        this.emitHud(`Done (${totalFilled})`, 'success', 3500)
        this.emitOverlay(
          'done',
          `Done · ${totalFilled} verified`,
          `${snapshot.title || snapshot.url} · ${((Date.now() - runStarted) / 1000).toFixed(1)}s`,
          totalFilled,
          totalFilled,
          false,
          4500
        )
      } else {
        this.log('warn', 'No fields could be verified/filled on this webpage.')
        this.emitHud('No fields', 'warn', 2500)
        this.emitOverlay('stopped', 'No fields filled', snapshot.title || snapshot.url, 0, 0, false, 3000)
      }
    } catch (error) {
      if (run.signal.aborted) return
      const errMsg = describeError(error, settings.model)
      this.recordHistory({
        title: snapshot.title || snapshot.url,
        url: snapshot.url,
        mode: 'html',
        totalFields: snapshot.fields.length,
        filledCount: 0,
        failedCount: 0,
        skippedCount: 0,
        durationMs: Date.now() - runStarted,
        status: 'error',
        error: errMsg,
        items: runItems
      })
      this.fail(errMsg, shortHudError(error))
    } finally {
      // The save watch never outlives this fill (stop, error or done)
      typingWatch?.stop()
      this.unregisterAbortKey()
      this.run = null
      if (this.status !== 'error') this.setStatus(this.listening ? 'listening' : 'idle')
    }
  }

  private async detectWithRetry(
    params: Parameters<typeof detectFormFields>[0],
    pass: number
  ): ReturnType<typeof detectFormFields> {
    let attempt = 0
    let rateLimitWaits = 0
    let activeModel = params.model
    while (true) {
      try {
        return await detectFormFields({
          ...params,
          backupApiKey: params.backupApiKey ?? this.getBackupKey(),
          model: activeModel
        })
      } catch (error) {
        if (params.signal.aborted) throw error

        if (isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
          const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
          this.log(
            'warn',
            `Rate limit reached — pausing cleanly for ${Math.ceil(waitMs / 1000)}s before continuing section ${pass}…`
          )
          await waitWithCountdown(waitMs, params.signal, (sec) => {
            this.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              `Paused cleanly on section ${pass} — will continue automatically`,
              0,
              0,
              true
            )
          })
          if (params.signal.aborted) throw error
          continue
        }

        if (!isTransientOverload(error) || attempt >= OVERLOAD_RETRY_DELAYS_MS.length) {
          throw error
        }
        const waitMs = OVERLOAD_RETRY_DELAYS_MS[attempt++]
        // If a heavier engine stalled or returned 503, switch to Turbo Engine on retry
        if (activeModel !== FALLBACK_FAST_MODEL) {
          this.log('warn', `${engineTierLabel(activeModel)} busy — retrying with Turbo Engine…`)
          activeModel = FALLBACK_FAST_MODEL
        } else {
          this.log('warn', `Solver busy — retrying in ${(waitMs / 1000).toFixed(1)}s…`)
        }
        this.emitHud(`Retrying (${attempt}/${OVERLOAD_RETRY_DELAYS_MS.length})…`, 'warn')
        this.emitOverlay(
          'retrying',
          `High load — retry ${attempt}/${OVERLOAD_RETRY_DELAYS_MS.length}`,
          `Waiting ${(waitMs / 1000).toFixed(1)}s before retrying section ${pass}…`,
          0,
          0,
          true
        )
        await delay(waitMs, params.signal)
        if (params.signal.aborted) throw error
        this.emitHud(pass > 1 ? `Working (p${pass})…` : 'Working…', 'working')
        this.emitOverlay(
          'solving',
          pass > 1 ? `Analyzing section ${pass}…` : 'Analyzing screen…',
          `Retrying with ${engineTierLabel(activeModel)}`,
          0,
          0,
          true
        )
      }
    }
  }

  /** Convert Gemini's normalized [ymin, xmin, ymax, xmax] boxes into OS click coordinates */
  private toFillSteps(fields: DetectedField[], display: Display): { steps: FillStep[]; screenRect: ScreenRect } {
    const { bounds } = display

    const toInputPoint = (x: number, y: number): { x: number; y: number } =>
      // Windows SendInput/SetCursorPos run DPI-aware, i.e. physical pixels; macOS CG uses points (= DIPs)
      process.platform === 'win32' ? screen.dipToScreenPoint({ x, y }) : { x, y }

    const steps = fields.map<FillStep>((field) => {
      const [ymin, xmin, ymax, xmax] = field.box
      const dipX = bounds.x + ((xmin + xmax) / 2 / 1000) * bounds.width
      const dipY = bounds.y + ((ymin + ymax) / 2 / 1000) * bounds.height
      const point = toInputPoint(dipX, dipY)
      return {
        label: field.label,
        x: point.x,
        y: point.y,
        text: field.action === 'type' ? field.value : null,
        multiline: field.fieldType === 'textarea'
      }
    })

    const screenRect =
      process.platform === 'win32'
        ? screen.dipToScreenRect(null, bounds)
        : { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }

    return { steps, screenRect }
  }

  private async scrollToPageTop(signal: AbortSignal): Promise<'completed' | 'failsafe' | 'cancelled'> {
    const display = screen.getPrimaryDisplay()
    const maxUpSweeps = 35
    let prevFp = (
      await capturePrimaryScreen({ maxWidth: 640, maxHeight: 360, fingerprintOnly: true })
    ).fingerprint
    if (signal.aborted) return 'cancelled'

    let movedAny = false
    for (let i = 0; i < maxUpSweeps; i++) {
      this.setStatus('scrolling')
      this.emitHud('To top…', 'working')
      this.emitOverlay('scrolling', 'Scrolling to top…', 'Checking from the beginning of the page', 0, 0, true)
      const { scrollPoint, screenRect } = this.toScrollTarget(display, 0.5, 0.55, 1.0)
      const outcome = await scrollPageUp({
        x: scrollPoint.x,
        y: scrollPoint.y,
        deltaPx: Math.round(display.bounds.height * 1.15),
        screen: screenRect,
        signal
      })
      if (outcome !== 'completed') return outcome

      await delay(200, signal)
      if (signal.aborted) return 'cancelled'

      const nextFp = (
        await capturePrimaryScreen({ maxWidth: 640, maxHeight: 360, fingerprintOnly: true })
      ).fingerprint
      if (signal.aborted) return 'cancelled'

      const { mad, changedRatio } = fingerprintDiff(prevFp, nextFp)
      const moved =
        mad >= END_OF_PAGE_MAD_THRESHOLD || changedRatio >= END_OF_PAGE_CHANGED_RATIO_THRESHOLD
      if (!moved) {
        if (movedAny) this.log('info', 'Scrolled to top of webpage — starting full-page sweep.')
        return 'completed'
      }
      movedAny = true
      prevFp = nextFp
    }

    return 'completed'
  }

  private toScrollTarget(
    display: Display,
    xFrac = 0.5,
    yFrac = 0.55,
    scale = 1.0
  ): {
    scrollPoint: { x: number; y: number }
    screenRect: ScreenRect
    deltaPx: number
  } {
    const { bounds } = display
    const dipX = bounds.x + bounds.width * xFrac
    const dipY = bounds.y + bounds.height * yFrac
    const scrollPoint =
      process.platform === 'win32' ? screen.dipToScreenPoint({ x: dipX, y: dipY }) : { x: dipX, y: dipY }
    const screenRect =
      process.platform === 'win32'
        ? screen.dipToScreenRect(null, bounds)
        : { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    return {
      scrollPoint,
      screenRect,
      deltaPx: Math.round(bounds.height * VIEWPORT_SCROLL_FRACTION * scale)
    }
  }

  // ---------------------------------------------------------------------------
  // Status + log
  // ---------------------------------------------------------------------------

  private fail(message: string, hudLabel = 'Failed'): void {
    this.log('error', message)
    this.setStatus('error')
    this.emitHud(hudLabel, 'error', 4500)
    this.emitOverlay('error', hudLabel, message, 0, 0, false, 4500)
    // Fall back to the resting state after a moment so the pill doesn't stay red forever
    setTimeout(() => {
      if (this.status === 'error' && !this.run) this.setStatus(this.listening ? 'listening' : 'idle')
    }, 4000)
  }

  private recordHistory(entry: Omit<AutoFillRunRecord, 'id' | 'timestamp'>): void {
    const record: AutoFillRunRecord = {
      id: this.nextRunId++,
      timestamp: Date.now(),
      ...entry
    }
    this.history.unshift(record)
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES
    }
    this.window.send(AUTOFILL_CHANNELS.HISTORY, [...this.history])
  }

  /**
   * The one place progress leaves the main process: to the desk window (`AUTOFILL_CHANNELS.PROGRESS`)
   * and to the status bar. While a run or sweep is on, the update carries where it is (`where`):
   * `step` names the step (else the stage stands for it) and the detail fields what is known about
   * it. Throttled to about four updates a second; the last update of a step always arrives, and an
   * update that ends the run (not `running`) goes at once.
   */
  private emitOverlay(
    stage: AutoFillOverlayState['stage'],
    title: string,
    detail: string,
    completed: number,
    total: number,
    running: boolean,
    autoHideMs?: number,
    action?: { label: string; path: string },
    where?: { step?: AutoFillProgressStep } & StepDetail
  ): void {
    if (running && this.position.active && !this.resending) {
      const step = where?.step ?? this.position.stepForStage(stage)
      if (step) {
        const { step: _named, ...known } = where ?? {}
        // Same step and nothing new said about it: what is known (document 3 of 12) stays
        if (where || step !== this.position.stepNow) this.position.step(step, known)
      }
      if (stage !== 'retrying' && step !== 'waiting') {
        // The work moved on: "the engine is busy" (set by a failed call) no longer holds
        this.position.workMoved()
        this.lastWorkEmit = [stage, title, detail, completed, total]
        this.endPause()
      }
    }
    const whereNow = running ? this.position.current() : undefined
    this.progress = {
      active: running,
      stage,
      title,
      detail,
      completed,
      total,
      ...(whereNow ? { where: whereNow } : {})
    }
    const payload = { ...this.progress }
    const settings = this.store.getSettings()
    const overlayState =
      settings.operatingMode === 'stealth'
        ? null
        : {
            stage,
            title,
            detail,
            completed,
            total,
            accent: settings.accent,
            theme: settings.theme,
            running,
            actionLabel: action?.label,
            actionPath: action?.path,
            ...(whereNow ? { where: whereNow } : {})
          }
    this.progressOut.push(
      `${running}|${stage}|${whereNow?.step ?? ''}|${whereNow?.taskIndex ?? ''}`,
      () => {
        this.window.send(AUTOFILL_CHANNELS.PROGRESS, payload)
        if (overlayState) this.overlay.update(overlayState, autoHideMs)
      },
      !running
    )
  }

  /** Sends the last work update again with the position as it is now (a slow reason was just set on it). */
  private resendProgress(): void {
    const last = this.lastWorkEmit
    if (!last || !this.position.active) return
    this.resending = true
    try {
      this.emitOverlay(last[0], last[1], last[2], last[3], last[4], true)
    } finally {
      this.resending = false
    }
  }

  /**
   * A rate-limit pause of `sec` seconds: the step is `waiting` (slow because of the rate limit) and,
   * when the pause is over, the work it interrupted is shown again (the same step, its start time).
   */
  private emitPause(sec: number, title: string, detail: string, completed: number, total: number, running: boolean): void {
    if (this.position.active && this.position.stepNow !== 'waiting') {
      const at = this.position.current()
      if (at) {
        const fallbackEmit: [AutoFillOverlayState['stage'], string, string, number, number] = this.lastWorkEmit ?? [
          at.step === 'finding-work' ? 'reading' : 'solving',
          at.course && at.task ? `${at.course} · ${at.task}` : title.replace(/\s*·\s*resuming.*$/i, ''),
          'Resuming automatically…',
          completed,
          total
        ]
        this.beforePause = { where: at, emit: fallbackEmit }
      }
    }
    this.emitOverlay('retrying', title, detail, completed, total, running, undefined, undefined, {
      step: 'waiting',
      slowBecause: 'rate-limit',
      resumesAt: Date.now() + Math.max(1, sec) * 1000
    })
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null
      const back = this.beforePause
      this.beforePause = null
      if (!this.run || this.missionPaused) return
      // Clear any stale "resuming in Ns…" countdown text left on the active checklist item
      const activeItem = this.mission?.items.find((i) => i.id === this.mission?.currentItemId)
      if (activeItem?.note && /resuming in\s+\d/i.test(activeItem.note)) {
        activeItem.note = undefined
        this.broadcastMission()
      }
      if (!this.position.active || this.position.stepNow !== 'waiting') return
      if (back) {
        this.position.restore(back.where)
        const [stage, t, d, c, n] = back.emit
        this.resending = true
        try {
          this.emitOverlay(stage, t, d, c, n, true)
        } finally {
          this.resending = false
        }
      } else {
        this.emitOverlay('solving', 'Resuming…', 'Continuing your task automatically', completed, total, true)
      }
    }, Math.max(1, sec) * 1000 + 250)
    this.pauseTimer.unref?.()
  }

  private endPause(): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.pauseTimer = null
    this.beforePause = null
  }

  /** The run or sweep is over: no position on later updates. */
  private endPosition(): void {
    this.endPause()
    this.beforeUserPause = null
    this.lastWorkEmit = null
    this.position.clear()
  }

  /** A course-first read's position (course tree, document N of M, scanned page N of M) on the progress line. */
  private onCourseRead(p: CourseReadProgress): void {
    if (!this.run || !this.position.active) return
    const now = this.position.current()
    const { step, detail } = stepOfCourseRead(p)
    const label = now?.taskIndex && now.taskTotal ? `Task ${now.taskIndex}/${now.taskTotal}` : ''
    const text = courseReadSummary(p, now?.course || '', label)
    this.emitOverlay('reading', text.title, text.detail, p.kind === 'pages' ? p.page : 0, p.kind === 'pages' ? p.pageTotal : 0, true, undefined, undefined, { step, ...detail })
  }

  private clearHudTimer(): void {
    if (this.hudClearTimer) {
      clearTimeout(this.hudClearTimer)
      this.hudClearTimer = null
    }
  }

  private emitHud(text: string | null, tone?: HudActivityTone, autoClearMs?: number): void {
    this.clearHudTimer()
    const settings = this.store.getSettings()
    // Only send Assignment status into the Stealth bookmark strip if Both modes are active
    if (settings.operatingMode !== 'assignment') {
      this.onHudActivity?.(text ? { text, tone } : { text: null })
    }
    if (text && autoClearMs) {
      this.hudClearTimer = setTimeout(() => {
        this.hudClearTimer = null
        if (this.store.getSettings().operatingMode !== 'assignment') {
          this.onHudActivity?.({ text: null })
        }
      }, autoClearMs)
    }
  }

  private setStatus(status: AutoFillStatus): void {
    this.status = status
    if (!this.run && this.progress.active && (status === 'idle' || status === 'listening' || status === 'error')) {
      this.progress = {
        active: false,
        stage: status === 'error' ? 'error' : 'idle',
        title: '',
        detail: '',
        completed: 0,
        total: 0
      }
      const idle = { ...this.progress }
      this.progressOut.push(`false|${idle.stage}||`, () => this.window.send(AUTOFILL_CHANNELS.PROGRESS, idle), true)
    }
    const payload: AutoFillStatusPayload = { status, running: this.run !== null }
    this.window.send(AUTOFILL_CHANNELS.STATUS, payload)
  }

  private log(level: AutoFillLogLevel, message: string): void {
    const entry: AutoFillLogEntry = { id: this.nextLogId++, timestamp: Date.now(), level, message }
    this.logs.push(entry)
    if (this.logs.length > MAX_LOG_ENTRIES) this.logs.splice(0, this.logs.length - MAX_LOG_ENTRIES)
    this.window.send(AUTOFILL_CHANNELS.LOG, entry)
    console.log(`[AutoFill] ${level.toUpperCase()} ${message}`)
  }
}

function describeError(error: unknown, model: string): string {
  const tier = engineTierLabel(model)
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  if ((error instanceof Error && error.name === 'TimeoutError') || lower.includes('timed out') || lower.includes('timeout')) {
    return `${tier} timed out — retry or switch solver profile under Settings → Advanced.`
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
    return 'API key was rejected — check your key under Settings → Advanced.'
  }
  if (lower.includes('404') || (lower.includes('model') && lower.includes('not found'))) {
    return `${tier} isn't available right now — switch solver profile under Settings → Advanced.`
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return `${tier} is overloaded right now — wait a moment and try again.`
  }
  if (lower.startsWith('input automation failed')) return raw
  return formatAiErrorMessage(error)
}

function shortHudError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  if ((error instanceof Error && error.name === 'TimeoutError') || lower.includes('timed out') || lower.includes('timeout')) {
    return 'Timed out'
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return 'Overloaded'
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return 'Rate limit'
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('401')) {
    return 'Bad API key'
  }
  if (lower.includes('screen') && lower.includes('permission')) {
    return 'Need screen perm'
  }
  if (lower.includes('404') || (lower.includes('model') && lower.includes('not found'))) {
    return 'Engine error'
  }
  return 'Failed'
}

function preview(value: string): string {
  const single = value.replace(/\s+/g, ' ')
  return single.length > 48 ? `"${single.slice(0, 45)}…"` : `"${single}"`
}

function formatTeleprompterText(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n')
  // Slide-First Teleprompter Formatting: strip the top-level # Title, subtitle, and preamble
  // before the first "## Slide 1" / "## Segment 1" / "## Part 1" heading so the 152px Stealth
  // Bookmark HUD opens immediately on spoken words instead of truncating the document title.
  const firstCueMatch = text.match(/^#{1,6}\s+(?:slide|segment|part)\s+\d+\b/im)
  if (firstCueMatch && typeof firstCueMatch.index === 'number') {
    text = text.slice(firstCueMatch.index)
  } else {
    text = text
      .replace(/^\s*#\s+[^\n]+\n*/m, '')
      .replace(/^\s*(?:_[^_\n]+_|\*[^*\n]+\*)\s*\n*/m, '')
      .replace(/^\s*---+\s*\n*/m, '')
  }

  return text
    .replace(/^#{1,6}\s+(.+)$/gm, (_match, heading: string) => `[${heading.trim()}]`)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?;:]|$)/gm, '$1$2')
    .replace(/\*/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
