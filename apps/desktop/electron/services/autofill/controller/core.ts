import { readFileSync, rmSync } from 'fs'
import { basename, join, resolve } from 'path'
import { app, dialog, globalShortcut, shell, systemPreferences } from 'electron'
import { MissionStore } from '../storage/mission-store'
import { DeadlineNotifier } from '../deadline-notifier'
import { courseReadSummary, ProgressPosition, ProgressThrottle, stepOfCourseRead, type StepDetail } from '../progress-position'
import type { CourseReadProgress } from '../portal/course/course-source'
import { checkAiKey } from '../key-check'
import { detectProviderFromKey, providerDisplayName, setLlmAttemptObserver, setLlmUsageObserver, type LlmAttemptEvent } from '../llm-router'
import { isLowSubstanceSnippet, normalizeCourseKey } from '../portal/course-model/source-store'
import { applySpecCoverage, prepareSpecPlan } from '../portal/deliver/spec-coverage'
import { summarizeIntegrityReport } from '../portal/deliver/output-integrity'
import { readDeliverableIntegrityReport, loadStoredBlueprint, refineDeliverableFromFeedback } from '../portal/deliver/deliverable-engine'
import { findEmptySections, repairCoverageGaps, snapshotDeliverableFolder } from '../portal/deliver/coverage-repair'
import { RESEARCH_MISSING_STEP, asksForOutsideResearch, researchOutsideSources } from '../portal/writing/outside-research'
import { isMockSolverEnabled } from '../mock-solver'
import { gatherReactiveCourseContext, type ReactiveGroundingResult } from '../portal/fallback/reactive-grounding'
import { CourseModel } from '../portal/course-model/course-model'
import { courseNamesMatch } from '../portal/course-model/route-store'
import type { ModelDistillerFn } from '../portal/course-model/concept-types'
import { createModelDistiller } from '../portal/course-model/model-distiller'
import { createPracticeWriter, createWrittenGrader, type PracticeWriterFn, type WrittenGraderFn } from '../portal/study/practice/question-writer'
import { studyNotesFor, withStudyNotes } from '../portal/study/study-grounding'
import { gatherCourseFirst } from '../portal/course/course-context'
import type { CourseFirstResult } from '../portal/course/course-source'
import { readPageFromScreen } from '../portal/documents/screen-page-reader'
import { createScannedDocumentReader } from '../portal/documents/scanned-document-reader'
import { readDocument } from '../portal/documents/document-reader'
import { extractVoiceSamplesFromDocumentText } from '../portal/writing/voice-import'
import { createAiCourseNavigator } from '../portal/fallback/ai-course-navigator'
import { createRelevanceRanker } from '../portal/fallback/relevance-ranker'
import { liveGroundingBrowser } from '../portal/fallback/grounding-browser'
import { evalIsolationProblem, isEvalMode } from '../eval/eval-mode'
import type { EvalControllerAccess, EvalOverrides } from '../eval/controller-access'
import { TaskTelemetryTracker } from '../quality/task-telemetry'
import { AiUsageLog, toAiUsageRecord } from '../quality/ai-usage-log'
import { classifyLlmCall } from '../eval/llm-tap'
import { EngagementLogStore, type EngagementVoiceSource } from '../quality/engagement-log'
import { deliverablesRoot } from '../portal/deliver/deliverables-root'
import { testBuildRunMode } from '../portal/safety/persist-gate'
import { applyDefaultCompletionMode, isDefaultCompletionMode, type TaskOutcomeFacts } from '../portal/mission/task-outcome'
import { stopMissionImmediately } from '../portal/mission/run-control'
import { DRAFT_BODY_ID, DRAFT_SUBJECT_ID, buildDraftOnlySnapshot, buildWritingSolverContext, saveWritingDraft, writingBehindDialogNote, writingBodyHeldNote, writingNoEditorNote, writingNoun, type OpenWritingTask } from '../portal/writing/open-writing'
import { buildWritingRequirementsContext, checkWrittenPost, prepareWritingPlan, type WritingPlan } from '../portal/writing/writing-coverage'
import { AUTOFILL_CHANNELS, AUTOFILL_DEFAULT_HOTKEY, DEFAULT_KEYBINDS, type AiKeyConnectResult, type AppOperatingMode, type BrowserTransport, type SchoolSignInPayload, type SchoolSignInState, type AutoFillAccent, type AutoFillAnswerStyle, type AutoFillLogEntry, type AutoFillLogLevel, type AutoFillOptionsPatch, type AutoFillOverlayPosition, type AutoFillOverlayState, type AutoFillPermissionKind, type AutoFillPermissions, type AutoFillProgressPayload, type AutoFillProgressStep, type AutoFillProgressWhere, type AutoFillResult, type AutoFillRunRecord, type AutoFillSpeed, type AutoFillState, type AutoFillStatus, type AutoFillStatusPayload, type AutoFillTheme, type CourseMapPatch, type CourseWorkLocation, type HudActivityPayload, type HudActivityTone, type HudBookmarkPayload, type AutoFillAttentionItem, PORTAL_UNCHECKED_ITEM_TYPE, type KeybindActionId, type KeybindMap, type PortalItemPatch, type PortalRunMissionOptions, type PortalDeliverableSummary, type PortalMissionPlan, type PortalPacingMode, type PortalSource, type PortalSourceKind, type PortalTaskWrittenText, type QuickDeliverableRecord, type SilentCourseHint, type StealthBookmarkTheme, type WritingVoiceSampleInput, type WritingVoiceSettingsPatch } from '@copilot/shared'
import { capturePrimaryScreenJpegBase64 } from '../../capture'
import { validateCustomKeybind } from '../../shortcuts'
import { captureExternalPortalScout, bringBrowserTabToFront, closeBrowserTab, detectActiveBrowserTab, navigateBrowserTabAndWait, openNewBrowserTab, type BrowserTabTarget, type DomPageSnapshot } from '../browser-dom'
import { getActiveBrowserTransport, onAppBrowserPageDialog, onAppBrowserPageDialogClosed, openPortalSignInWindow, releasePopupWaits, setActiveBrowserTransport } from '../browser/transport'
import { ADD_SCHOOL_ADDRESS_FIRST, checkPortalSignIn, chooseAppBrowserStartTab, noPortalPageMessage, normalizePortalHomeUrl, registrableSite, signInStateOfTab, SIGN_IN_TO_CONTINUE, type AppBrowserStartHost } from '../browser/app-browser-start'
import { createAppBrowserStartHost } from '../browser/app-browser-start-host'
import { createPagePopupRelay, type PagePopupRelay } from '../browser/page-popup-relay'
import { buildOpenModalDialogScript, onUnsavedWorkProtected, parseOpenModalDialog, type OpenModalDialog } from '../browser/page-dialog'
import { PAGE_SCROLL_PAGE_DOWN } from '../browser/page-bundle.generated'
import { pageScriptCall } from '../browser/page-script-call'
import { buildAutosaveProbeScript, parseAutosaveVerdict, preparedHoldNote, type AutosaveVerdict } from '../browser/autosave-guard'
import { holdsOnAutosavingPage, isPortalCompletionMode, type ExecutionPolicy } from '../policy/execution-policy'
import { AutoFillConfigStore, maskApiKey } from '../config-store'
import { solveDomSnapshot } from '../dom-solver'
import { FlightRecorder } from '../flight-recorder'
import { configureActionLog, readActionLog, type ActionLogEntry, type ActionLogQuery } from '../action-log'
import { assessmentFromCourseData } from '../portal/mission/graded-assessment'
import { extractAiUseRuleFromPackage } from '../portal/course/ai-use-rule'
import { isInputAutomationSupported } from '../input-driver'
import type { AssignmentOverlayManager } from '../overlay-window'
import { exportIcsCalendarInvite } from '../portal-autopilot'
import { formatWaitDuration } from '../rate-limit'
import { WritingVoiceStore } from '../voice-store'
import { executeInLockedTab } from '../browser-dom'
import { isMockBrowserEnabled } from '../mock-browser'
import { learnVoiceFromPortal, snippet as voiceSnippet } from '../portal/writing/voice-learning'
import { buildWritingStyleBlock } from '../portal/writing/writing-style'
import { applyStudentQuestion, cleanStudentQuestion, QuestionNeededError, questionStop } from '../portal/writing/question-ask'
import type { AutoFillWindowManager } from '../window'
import { MAX_LOG_ENTRIES, MAX_HISTORY_ENTRIES, ABORT_ACCELERATOR, formatTeleprompterText, type StealthHudBridge } from './helpers'

export abstract class ControllerCore {
  status: AutoFillStatus = 'idle'
  listening = false
  protected registeredHotkey: string | null = null
  protected hotkeySuspended = false
  protected logs: AutoFillLogEntry[] = []
  protected nextLogId = 1
  protected history: AutoFillRunRecord[] = []
  protected nextRunId = 1
  run: AbortController | null = null
  protected hudClearTimer: ReturnType<typeof setTimeout> | null = null
  protected stealthBridge: StealthHudBridge | null = null
  protected progress: AutoFillProgressPayload = {
    active: false,
    stage: 'idle',
    title: '',
    detail: '',
    completed: 0,
    total: 0
  }
  /** Where a run or sweep is, for the student (progress-position.ts); attached to every progress update */
  readonly position = new ProgressPosition()
  /** At most about four progress updates a second reach the windows; a step's last one always does */
  protected readonly progressOut = new ProgressThrottle({ intervalMs: 250 })
  /** The work in progress when a rate-limit pause began, put back when the pause is over */
  protected beforePause: { where: AutoFillProgressWhere; emit: [AutoFillOverlayState['stage'], string, string, number, number] } | null = null
  /** The work in progress when the student clicked Pause, put back unchanged on Resume (keeps elapsed timer) */
  protected beforeUserPause: { where: AutoFillProgressWhere; emit: [AutoFillOverlayState['stage'], string, string, number, number] } | null = null
  protected pauseTimer: ReturnType<typeof setTimeout> | null = null
  protected lastWorkEmit: [AutoFillOverlayState['stage'], string, string, number, number] | null = null
  /** True while `resendProgress` sends the last update again: the position is not touched */
  protected resending = false
  lastDeliverable: QuickDeliverableRecord | null = null
  readonly voiceStore = new WritingVoiceStore()
  /**
   * Everything the app knows about the student's courses, in one place (portal/course-model): the courses
   * read once as data and saved on this computer, the sources read outside them, what each says
   * (concepts, objectives, links to assignments and exams, the student's notes), where each class's work
   * lives, and what is learned per school site. Automate and Study read the same one.
   */
  readonly courseModel = new CourseModel(app.getPath('userData'))
  /** Aborted when the app closes: model calls that outlive a window (the course model's background distilling) stop with it. */
  private readonly shutdown = new AbortController()
  /**
   * Reads what is saved of the course into the model (rules only, local) after the task that read it has
   * its sources, so the next task of this course and Study find its concepts. The model writing the concepts
   * is Study's, between runs (`courseDistiller`).
   */
  protected learnCourse(courseName: string): void {
    setTimeout(() => {
      this.courseModel.refresh(courseName).catch((e: unknown) => {
        this.log('warn', `[Course] what was read of the course could not be learned (${e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120)})`)
      })
    }, 0).unref()
  }

  /** The Course Model Study reads (the same one Automate reads). */
  getCourseModel(): CourseModel {
    return this.courseModel
  }

  /**
   * The model that writes a course's concepts, from the student's own key; none without one or in a
   * test build with the mock solver. Its calls go through the router, one attempt each (no waiting out a
   * rate limit: a refused source is asked again later), are stopped when the app closes, and are not made while a run is going: the student's key and its limits belong
   * to the work in front of them (a call refused here leaves its source to be asked again later).
   */
  courseDistiller(): ModelDistillerFn | undefined {
    const apiKey = this.store.getApiKey().key
    if (!apiKey || isMockSolverEnabled()) return undefined
    const ask = createModelDistiller({ apiKey, backupApiKey: this.getBackupKey(), signal: this.shutdown.signal, pauseOnRateLimit: false })
    return (source) => {
      if (this.run !== null) return Promise.reject(new Error('A run is going: the model waits for it to end'))
      return ask(source)
    }
  }

  /** The model that writes a unit's practice questions: the student's own key, between runs, one attempt per call (like `courseDistiller`). */
  practiceWriter(): PracticeWriterFn | undefined {
    const apiKey = this.store.getApiKey().key
    if (!apiKey || isMockSolverEnabled()) return undefined
    const write = createPracticeWriter({ apiKey, backupApiKey: this.getBackupKey(), signal: this.shutdown.signal, pauseOnRateLimit: false })
    return (req) => (this.run !== null ? Promise.reject(new Error('A run is going: the model waits for it to end')) : write(req))
  }

  /** The model that grades a written practice answer against its source; the student is waiting on it, so it may wait out a rate limit. */
  practiceGrader(): WrittenGraderFn | undefined {
    const apiKey = this.store.getApiKey().key
    if (!apiKey || isMockSolverEnabled()) return undefined
    return createWrittenGrader({ apiKey, backupApiKey: this.getBackupKey(), signal: this.shutdown.signal })
  }

  /** One course-first lookup per assignment page and run (classification and grounding share it). */
  protected readonly courseFirstRuns = new Map<string, Promise<CourseFirstResult | null>>()
  /**
   * The checklist item being worked on now: its title, the address the checklist listed, and the
   * question the student gave for it (portal/writing/question-ask.ts), if any.
   */
  courseFirstItem: { title: string; url: string; studentQuestion?: string } | null = null
  readonly flightRecorder = new FlightRecorder()
  /** Sanitized local per-task cost, cache-savings & quality ledger (<userData>/task-telemetry.jsonl). */
  readonly telemetry = new TaskTelemetryTracker(
    isEvalMode() ? null : join(app.getPath('userData'), 'task-telemetry.jsonl')
  )
  /** Every model call, tied to a task or not (<userData>/ai-usage.jsonl); the cost meter's source. */
  readonly aiUsageLog = new AiUsageLog(isEvalMode() ? null : join(app.getPath('userData'), 'ai-usage.jsonl'))
  /** Opt-in, zero-PII local engagement log (<userData>/engagement-log.jsonl). Disabled by default. */
  readonly engagementLog = new EngagementLogStore(
    isEvalMode() ? null : join(app.getPath('userData'), 'engagement-log.jsonl')
  )
  readonly refineRoundsByFolder = new Map<string, number>()
  readonly writingUndoSnapshots = new Map<
    string,
    { written: PortalTaskWrittenText[]; draftStart?: string; fileBackups: Array<{ path: string; content: string }> }
  >()
  protected readonly missionStore = new MissionStore()
  protected readonly deadlineNotifier = new DeadlineNotifier({
    isEnabled: () => this.store.getSettings().deadlineRemindersEnabled !== false,
    getMission: () => this.mission,
    onOpenApp: () => this.window.show()
  })
  mission: PortalMissionPlan | null = null
  /** Checklist items the list has already given a mode (new ones take the saved default: task-outcome.ts) */
  protected readonly modeKnownItemIds = new Set<string>()
  missionTabTarget: BrowserTabTarget | null = null
  /** The tab the last task worked in (the dev harness reads it: `portal-tab`, `/browser/tab-fields`) */
  lastTaskTab: BrowserTabTarget | null = null
  /**
   * What the checks after writing found for each running task (requirement coverage, a post's
   * other findings), by item id: kept with the task's result when it ends (`buildTaskResult`).
   */
  readonly taskChecks = new Map<string, Pick<TaskOutcomeFacts, 'coverage' | 'checkNotes'>>()
  /** Signed in to the school in the app's own browser (browser/app-browser-start.ts) */
  schoolSignIn: SchoolSignInPayload = { state: 'not-set-up', checking: false }
  protected schoolSignInCheck: Promise<SchoolSignInState> | null = null
  protected schoolSignInAbort: AbortController | null = null
  /** The sign-in window the student signs in by hand (watched until it closes) */
  signInWindowTab: BrowserTabTarget | null = null
  protected signInNavWake: (() => void) | null = null
  /** Callbacks woken immediately whenever schoolSignIn flips to 'signed-in' (e.g. mid-run wait). */
  readonly signInWaiters = new Set<() => void>()
  /** Page pop-ups in the app's own browser, shown on the status bar (never answered by the app) */
  protected popupRelay: PagePopupRelay | null = null
  nextMissionId = 1
  missionPaused = false
  skipCurrentTask = false
  currentTaskAbort: AbortController | null = null
  /**
   * eval seam (docs/quality/process.md §0): set only by the offline eval runner (eval/runner.ts)
   * through `evalAccess()`, which returns null outside eval mode. Always null in the product.
   */
  evalOverrides: EvalOverrides | null = null

  constructor(
    readonly store: AutoFillConfigStore,
    readonly window: AutoFillWindowManager,
    readonly overlay: AssignmentOverlayManager,
    protected readonly onHudActivity?: (payload: HudActivityPayload) => void,
    protected readonly onModeOrListenerChanged?: (mode: AppOperatingMode, listening: boolean) => void,
    protected readonly onKeybindsChanged?: (keybinds: KeybindMap) => void,
    protected readonly onRecordingChanged?: (recording: boolean) => void,
    protected readonly onStealthBookmarkChanged?: (payload: HudBookmarkPayload) => void
  ) {
    // Every decision of the portal action gate is written here and read back through getActionLog
    configureActionLog(join(app.getPath('userData'), 'action-log'))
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
      setLlmUsageObserver((ev) => {
        this.telemetry.recordUsage(ev)
        this.aiUsageLog.record(toAiUsageRecord(ev, ev.purpose ?? (ev.request ? classifyLlmCall(ev.request) : 'other'), this.telemetry.activeTaskId() ?? undefined))
      })
      this.deadlineNotifier.start()
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /** Latest reason an AI call had to wait, so pauses say why (busy vs. limit vs. today's cap). */
  protected lastAiWait: { kind: LlmAttemptEvent['kind']; at: number } | null = null
  protected loggedAiAttempts = new Map<string, number>()

  protected onLlmAttempt(e: LlmAttemptEvent): void {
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
  aiPauseReason(): string {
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

  protected syncOverlayConfig(): void {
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
  appBrowserSelected(): boolean {
    return getActiveBrowserTransport() === 'app-browser' && !isMockBrowserEnabled() && !isEvalMode()
  }

  getSchoolSignIn(): SchoolSignInPayload {
    return { ...this.schoolSignIn }
  }

  setSchoolSignIn(state: SchoolSignInState, checking = false): void {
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

  appStartHost(): AppBrowserStartHost {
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
  protected async watchSignInWindow(tab: BrowserTabTarget, home: string): Promise<void> {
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
  async appBrowserStart(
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

  /**
   * Work could not start from a page: the status bar says why in the words of the browser in use, and
   * the log and flight record keep it. Returns the message for the caller's result.
   */
  noPortalPage(what: string, where: string, appBrowserTab: BrowserTabTarget | null): string {
    const { title, detail } = noPortalPageMessage({ appBrowserTab, where, platform: process.platform })
    this.log('warn', `[${what}] ${title}: ${detail}`)
    this.flightRecorder.record('no_portal_page', { what, appBrowser: Boolean(appBrowserTab) })
    this.emitOverlay('error', title, detail, 0, 0, false, 4500)
    return detail
  }

  /** Status bar: says what the student needs to do; a "Sign in" button when signing in is the step. */
  offerSchoolSignIn(title: string, what: string, withButton: boolean): void {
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
  protected startPagePopupRelay(): void {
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
    this.shutdown.abort()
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
      campusMemory: this.courseModel.portals.getSummary(),
      courseMap: this.courseModel.routes.list(),
      courseContextCounts: Object.fromEntries(
        this.courseModel.routes.list().map((c) => [c.id, this.courseModel.sources.listForCourse(c.name).length])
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
  logDeliverableIntegrity(folderPath: string): void {
    const report = readDeliverableIntegrityReport(folderPath)
    if (!report) return
    this.log(report.findings.length === 0 ? 'info' : 'warn', `[Integrity] ${summarizeIntegrityReport(report)}`)
    for (const f of report.findings.slice(0, 8)) {
      this.log('warn', `[Integrity] ${f.bucket} · ${f.problem} · ${f.where} — "${f.sample}"`)
    }
    this.flightRecorder.record('deliverable_integrity', { checked: report.checked, findings: report.findings })
  }

  /** Wiring for spec-coverage model calls (requirement list + coverage judge): pause, log, cache dir. */
  specCoverageDeps(signal: AbortSignal, progressLabel: string) {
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
  async withOutsideResearch(params: {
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
  async checkAndRepairCoverage(params: {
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
   * Course-first lookup for one assignment page (docs/archive/roadmap-2026-12-13.md R2): the course read once as a
   * tree, the assignment placed in it, its instructions and its unit's material selected by rule.
   * The portal's connector reads the course when there is one; on every other portal, and when the
   * connector gives nothing, the generic outline reader does (portal/course/outline-source.ts).
   * Null when the course has no address or no reader could read it. One lookup per page and run:
   * recognising the task and grounding it both use the same result.
   */
  protected courseFirstFor(args: Parameters<typeof gatherReactiveCourseContext>[0]): Promise<CourseFirstResult | null> {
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
        store: this.courseModel.tree,
        model: this.courseModel,
        learnFirst: !live,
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
    )
      .then(async (result) => {
        // What the read saved is learned from once the task has its sources, so the next task of this course
        // (and Study) find its concepts. Never in the eval: each case there learns the course it reads first
        // (`learnFirst`), not what an earlier case learned.
        if (result && live) this.learnCourse(args.courseName)
        return result
      })
      .catch((err: unknown) => {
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
  async gatherCourseContext(
    args: Parameters<typeof gatherReactiveCourseContext>[0]
  ): Promise<ReactiveGroundingResult & { courseInstructions?: string }> {
    const cf = await this.courseFirstFor(args)
    if (cf) {
      // The course's own rule on AI tools goes beside the task; it never changes what the run does
      const aiRule = extractAiUseRuleFromPackage(cf.block)
      // The task being run, by id: two courses can list the same title
      const listed = this.mission?.items.find((i) => i.id === this.mission?.currentItemId)
      if (listed && aiRule && listed.aiUseRule !== aiRule) {
        listed.aiUseRule = aiRule
        this.broadcastMission()
      }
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
      if (cf.block) return this.withStudyNotes({ block: cf.block, sources: cf.sources, fetchedCount: cf.fetchedCount, courseInstructions: cf.instructionsText }, args, cf.instructionsText || args.pageText)
      this.log('info', '[Course] The course tree had nothing for this task — using the older lookup.')
    }
    if (this.run && this.position.active) {
      const now = this.position.current()
      const label = now?.taskIndex && now.taskTotal ? `Task ${now.taskIndex}/${now.taskTotal} · ` : ''
      this.emitOverlay('reading', `${label}Reading ${args.courseName || 'the course'}`, `Looking through the course for what “${args.assignmentTitle}” needs`, 0, 0, true, undefined, undefined, { step: 'reading-course' })
    }
    return this.withStudyNotes(await gatherReactiveCourseContext(args), args, args.pageText)
  }

  /**
   * The course material with what the student wrote down or starred while studying this course
   * as its last source (portal/study/study-grounding.ts). A course never studied adds nothing.
   */
  private withStudyNotes<T extends { block: string }>(result: T, args: { courseName?: string; assignmentTitle: string }, instructions: string): T {
    if (!result.block || !args.courseName) return result
    const notes = studyNotesFor(this.courseModel.concepts.load(args.courseName), { title: args.assignmentTitle, instructions })
    const block = withStudyNotes(result.block, notes)
    if (!notes || block === result.block) return result
    this.log('info', `[Course] The student's own study notes for this course go with the material (${notes.notes} note(s), ${notes.starred} starred).`)
    this.flightRecorder.record('study_notes', { notes: notes.notes, starred: notes.starred, chars: notes.text.length })
    return { ...result, block }
  }

  /** The question the student gave for the checklist item being worked on, when its title matches ('' otherwise). */
  protected studentQuestionFor(assignmentTitle: string): string {
    const cur = this.courseFirstItem
    return cur && cur.title === assignmentTitle ? cleanStudentQuestion(cur.studentQuestion) : ''
  }

  /** The page's text plus the instructions the course itself holds for this assignment, when any. */
  withCourseInstructions(pageText: string, grounding: unknown): string {
    const instr = String((grounding as { courseInstructions?: string } | null)?.courseInstructions || '').trim()
    return instr ? `${pageText}\n\nInstructions for this assignment, from the course:\n${instr}` : pageText
  }

  /**
   * The instructions the course holds for an assignment whose own page says almost nothing (they
   * sit in the module's description, the upload folder, an earlier item of the series). '' when the
   * portal has no connector or nothing was found.
   */
  async courseInstructionsFor(item: PortalMissionPlan['items'][number], snap: DomPageSnapshot, tab: BrowserTabTarget, signal: AbortSignal): Promise<string> {
    const entry = this.courseModel.routes.list().find((c) => this.courseNameMatchesItem(c.name, item.course))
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
      store: this.courseModel.sources,
      signal
    })
    return cf?.instructionsText || ''
  }

  /** Course material grounding has saved for a course, as spec-source candidates. */
  specSnippets(courseName: string) {
    return this.courseModel.sources.listForCourse(courseName).filter((sn) => !isLowSubstanceSnippet(sn))
  }

  /**
   * Whether this page saves answers while typing and the execution policy says not to type into it
   * (browser/autosave-guard.ts; policy `typeIntoAutosavingPage`). Returns the verdict to hold on, or
   * null to fill normally.
   */
  /** A dialog the page has open over itself in this tab, or null (also when the tab cannot be asked). */
  async openModalDialogOn(tab: BrowserTabTarget): Promise<OpenModalDialog | null> {
    try {
      const found = parseOpenModalDialog(await executeInLockedTab(tab, buildOpenModalDialogScript()))
      return found.open ? found : null
    } catch {
      return null
    }
  }

  /**
   * `perQuestionChecks`: the page lists a control that submits one question block. A mode limited
   * to single questions (Step by step) may press that control, and it saves more than the draft a
   * saving page keeps, so it types there; without such a control it still holds.
   */
  async detectAutosaveHold(
    tab: BrowserTabTarget,
    title: string,
    policy: ExecutionPolicy,
    perQuestionChecks = false
  ): Promise<AutosaveVerdict | null> {
    if (!holdsOnAutosavingPage(policy, perQuestionChecks)) return null
    if (tab.url && this.courseModel.portals.isKnownAutosaveRoute(tab.url)) {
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
  async draftOpenWritingWithoutEditor(p: {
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
    const course = this.courseModel.routes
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
        store: this.courseModel.sources,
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
  async prepareOpenWritingPlan(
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
  async checkOpenWritingOutput(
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
  async writingStyleFor(p: {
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
        const courseEntry = this.courseModel.routes.list().find((c) => this.courseNameMatchesItem(c.name, course))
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

  getBackupKey(): string | undefined {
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
    // The log is shown to the student (Settings, History): no provider name, never the key
    this.log('success', trimmed ? 'AI key saved.' : 'Saved AI key removed.')
    if (trimmed && this.store.getSettings().operatingMode !== 'stealth' && !this.listening) {
      this.setListening(true)
    }
    return this.getState()
  }

  /** Tests a pasted key with one tiny call and keeps it only when the AI accepted it. */
  async connectAiKey(apiKey: string): Promise<AiKeyConnectResult> {
    const check = await checkAiKey(apiKey)
    const state = check.accepted ? this.saveApiKey(apiKey) : this.getState()
    return { message: check.message, saved: check.accepted, works: check.works, state }
  }

  saveBackupApiKey(apiKey: string): AutoFillState {
    this.store.setBackupApiKey(apiKey)
    const count = this.store.getBackupApiKeys().length
    this.log('success', apiKey.trim() ? `Spare key saved (${count} spare key${count === 1 ? '' : 's'} ready).` : 'Spare keys cleared.')
    return this.getState()
  }

  addBackupApiKey(rawKey: string): AutoFillState {
    this.store.addBackupApiKeys(rawKey)
    const count = this.store.getBackupApiKeys().length
    this.log('success', `Spare keys updated (${count} spare key${count === 1 ? '' : 's'} ready).`)
    return this.getState()
  }

  removeBackupApiKey(index: number): AutoFillState {
    this.store.removeBackupApiKey(index)
    const count = this.store.getBackupApiKeys().length
    this.log('info', `Removed a spare key (${count} remaining).`)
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

  voiceSourceForEngagement(): EngagementVoiceSource {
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


  abstract runMission(opts?: PortalRunMissionOptions): Promise<void>
  abstract fillScreen(): Promise<void>

  // ---------------------------------------------------------------------------
  // Portal Autopilot — Scout, Mission Queue & Autonomous Multi-Step Runner
  // ---------------------------------------------------------------------------

  protected loadPersistedMission(): void {
    const loaded = this.missionStore.load()
    if (!loaded) return
    this.mission = loaded.mission
    this.nextMissionId = loaded.nextMissionId
    for (const i of loaded.mission.items) this.modeKnownItemIds.add(i.id)
  }

  protected persistMission(): void {
    this.missionStore.save(this.mission)
  }

  broadcastMission(): void {
    // Work found after the student chose how far the app goes starts in that mode (Settings)
    if (this.mission) {
      applyDefaultCompletionMode(this.mission.items, this.modeKnownItemIds, () => this.store.getSettings().defaultCompletionMode)
      // A graded quiz or test is labelled from the course data before the student picks a mode
      for (const i of this.mission.items) {
        if (!i.assessment && i.bucket === 'task') {
          const label = assessmentFromCourseData(i)
          if (label) i.assessment = label
        }
      }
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
  protected attentionItems(): AutoFillAttentionItem[] {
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
        const snippet = this.courseModel.addStudentFile(cleanCourse, filePath)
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
    const existing = this.courseModel.sources.listForCourse(courseName)
    for (const s of existing) {
      this.courseModel.sources.removeSnippet(s.id)
    }
    if (existing.length > 0) {
      this.log('info', `[Course Notes] Cleared ${existing.length} cached note(s) for ${courseName}.`)
    }
    return this.getState()
  }

  protected applyItemPatch(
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
    this.courseModel.routes.clear()
    this.courseModel.portals.clear()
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
        this.courseModel.routes.clear()
        this.courseModel.sources.clear()
        this.courseFirstRuns.clear()
        this.courseModel.portals.clear()
        this.clearHistory()
        try {
          rmSync(join(app.getPath('userData'), 'spec-requirements-cache.json'), { force: true })
          // A case's study notes never reach the next case
          this.courseModel.concepts.clearAll()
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
        this.courseModel.routes.upsert({ name, portalDomain: this.getHostname(courseUrl), courseUrl, location: 'course-page' })
      },
      seedStudyNotes: (course, notes) => {
        for (const n of notes) this.courseModel.concepts.upsertStudentNote(course, n)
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
      courseSnippets: (course) => this.courseModel.sources.listForCourse(course)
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

  /** What the app did or declined to do on a portal, newest first (service layer; no screen reads it yet). */
  getActionLog(query: ActionLogQuery = {}): ActionLogEntry[] {
    return readActionLog(query)
  }

  clearCampusMemory(): AutoFillState {
    this.courseModel.portals.clear()
    this.log('info', 'Cleared learned Campus Memory routes.')
    return this.getState()
  }

  getHostname(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      return ''
    }
  }

  isStaleAuthUrl(url: string): boolean {
    return /\/(logout|logged[-_]?out|signout|sign[-_]?out|signed[-_]?out|login|signin|sign[-_]?in|session[-_]?expired|session[-_]?timeout|sso\/error)\b/i.test(
      url
    )
  }

  normalizeCourseTag(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  courseNameMatchesItem(courseName: string, itemCourse: string): boolean {
    return courseNamesMatch(courseName, itemCourse)
  }

  computeSilentCourses(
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
      const mapped = this.courseModel.routes.find(c.name, c.courseUrl)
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

    this.courseModel.routes.upsert({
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
    const existing = this.courseModel.routes.findById(courseId)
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

    const updated = this.courseModel.routes.update(courseId, nextPatch)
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
    const existing = this.courseModel.routes.findById(courseId)
    this.courseModel.routes.remove(courseId)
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
    this.courseModel.routes.clear()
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

  protected registerHotkey(accelerator: string): boolean {
    try {
      const ok = globalShortcut.register(accelerator, () => this.onHotkey())
      if (ok) this.registeredHotkey = accelerator
      return ok
    } catch {
      return false
    }
  }

  protected unregisterHotkey(): void {
    if (!this.registeredHotkey) return
    globalShortcut.unregister(this.registeredHotkey)
    this.registeredHotkey = null
  }

  registerAbortKey(): void {
    // eval seam (docs/quality/process.md §0): a background eval run never takes the global Esc key
    if (isEvalMode()) return
    try {
      globalShortcut.register(ABORT_ACCELERATOR, () => this.abort('Esc pressed'))
    } catch {
      // Non-fatal: corner failsafe and the hotkey still abort
    }
  }

  unregisterAbortKey(): void {
    if (globalShortcut.isRegistered(ABORT_ACCELERATOR)) globalShortcut.unregister(ABORT_ACCELERATOR)
  }

  protected onHotkey(): void {
    if (this.run) {
      this.abort('Hotkey pressed again')
      return
    }
    void this.fillScreen()
  }

  protected abort(reason: string): void {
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
  // Status + log
  // ---------------------------------------------------------------------------

  fail(message: string, hudLabel = 'Failed'): void {
    this.log('error', message)
    this.setStatus('error')
    this.emitHud(hudLabel, 'error', 4500)
    this.emitOverlay('error', hudLabel, message, 0, 0, false, 4500)
    // Fall back to the resting state after a moment so the pill doesn't stay red forever
    setTimeout(() => {
      if (this.status === 'error' && !this.run) this.setStatus(this.listening ? 'listening' : 'idle')
    }, 4000)
  }

  recordHistory(entry: Omit<AutoFillRunRecord, 'id' | 'timestamp'>): void {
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
  emitOverlay(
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
  protected resendProgress(): void {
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
  emitPause(sec: number, title: string, detail: string, completed: number, total: number, running: boolean): void {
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

  protected endPause(): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.pauseTimer = null
    this.beforePause = null
  }

  /** The run or sweep is over: no position on later updates. */
  endPosition(): void {
    this.endPause()
    this.beforeUserPause = null
    this.lastWorkEmit = null
    this.position.clear()
  }

  /** A course-first read's position (course tree, document N of M, scanned page N of M) on the progress line. */
  protected onCourseRead(p: CourseReadProgress): void {
    if (!this.run || !this.position.active) return
    const now = this.position.current()
    const { step, detail } = stepOfCourseRead(p)
    const label = now?.taskIndex && now.taskTotal ? `Task ${now.taskIndex}/${now.taskTotal}` : ''
    const text = courseReadSummary(p, now?.course || '', label)
    this.emitOverlay('reading', text.title, text.detail, p.kind === 'pages' ? p.page : 0, p.kind === 'pages' ? p.pageTotal : 0, true, undefined, undefined, { step, ...detail })
  }

  protected clearHudTimer(): void {
    if (this.hudClearTimer) {
      clearTimeout(this.hudClearTimer)
      this.hudClearTimer = null
    }
  }

  emitHud(text: string | null, tone?: HudActivityTone, autoClearMs?: number): void {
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

  setStatus(status: AutoFillStatus): void {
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

  log(level: AutoFillLogLevel, message: string): void {
    const entry: AutoFillLogEntry = { id: this.nextLogId++, timestamp: Date.now(), level, message }
    this.logs.push(entry)
    if (this.logs.length > MAX_LOG_ENTRIES) this.logs.splice(0, this.logs.length - MAX_LOG_ENTRIES)
    this.window.send(AUTOFILL_CHANNELS.LOG, entry)
    console.log(`[AutoFill] ${level.toUpperCase()} ${message}`)
  }
}
