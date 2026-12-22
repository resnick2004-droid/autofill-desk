import { app, shell } from 'electron'
import { normalizeCourseKey } from '../portal/course-model/source-store'
import { coverageNotePhrase, prepareSpecPlan } from '../portal/deliver/spec-coverage'
import { findReusableAssignmentTab } from '../portal/fallback/tab-matching'
import { followEmbeddedToolFromSnapshot } from '../portal/fallback/embedded-tool-follow'
import { detectDeliverablePage, generateDeliverableFromPage } from '../portal/deliver/deliverable-engine'
import { polishDiscussionBodyIfNeeded } from '../portal/writing/draft-refine'
import { handInRoute, isExamOrQuizWork } from '../portal/course/hand-in'
import { withHandInFileTypes } from '../portal/deliver/stated-format'
import { createScannedDocumentReader } from '../portal/documents/scanned-document-reader'
import { createAiCourseNavigator } from '../portal/fallback/ai-course-navigator'
import { createRelevanceRanker } from '../portal/fallback/relevance-ranker'
import { isEvalMode } from '../eval/eval-mode'
import { nothingDoneVerdict } from '../quality/honest-status'
import { reportTaskScorecard } from '../quality/live-scorecard'
import { classifyLmsFamilyFromUrl, type EngagementObstacleType, type EngagementResolutionStrategy } from '../quality/engagement-log'
import { gateAnswer, gateFinalSubmit, logGateDecision, setGateContext } from '../portal/safety/action-gate'
import { assessmentFromPage, assessmentLine, mergeAssessment } from '../portal/mission/graded-assessment'
import { modeSubmits, planRunModes, UNCONFIRMED_SUBMIT_NOTE } from '../portal/mission/submit-approval'
import { gateQuestionSubmit, gateTaskActionClick, testBuildRunMode, WRITING_CHOOSER_STAGE } from '../portal/safety/persist-gate'
import { buildTaskResult, deliverableReadyNote, selectRunQueue, taskRanToAnEnd, type TaskOutcomeFacts } from '../portal/mission/task-outcome'
import { waitUntilSignedIn } from '../portal/mission/run-control'
import { HAND_IN_CONFIRM_STEPS, handInLeftNote, handInStateFromDue, notHandedInReason, type HandInState } from '../portal/mission/hand-in-check'
import { buildWritingSolverContext, detectOpenWritingTask, openWritingEditorGoal, restrictToWritingFields, writingPageReady, withoutLeftAloneBoxes, revealWritingEditor, saveWritingDraft, writingFilledNote, heldWritingBody, WRITING_BODY_HELD_WHY, waitForOpenedWritingBox, type OpenWritingTask } from '../portal/writing/open-writing'
import { buildWritingRequirementsContext, existingSubjectFrom, splitWrittenPost, type WritingPlan } from '../portal/writing/writing-coverage'
import { type AutoFillRunItem, type AutoFillSpeed, type PortalRunMissionOptions, type PortalMissionPlan } from '@copilot/shared'
import { applyBrowserDomAnswerAnimated, captureBrowserUniversalActionMap, captureExternalPortalScout, clickAndFollowNewTab, clickBrowserNavElement, clickBrowserQuestionSubmit, bringBrowserTabToFront, closeBrowserTab, detectActiveBrowserTab, executeInLockedTab, findMatchingOpenBrowserTab, listBrowserWindowTabs, navigateBrowserTabAndWait, openNewBrowserTab, readBrowserPageError, HAND_IN_ERROR_WAIT_MS, recaptureBrowserDomSnapshot, runBrowserStepNavigation, type BrowserTabTarget, type DomPageSnapshot, type DomVisualConfig } from '../browser-dom'
import { ADD_SCHOOL_ADDRESS_FIRST, noPortalPageMessage, signInStateOfTab, SIGN_IN_TO_CONTINUE } from '../browser/app-browser-start'
import { PageDialogBlockedError } from '../browser/page-dialog'
import { preparedHoldNote, savePreparedAnswers, preparedAnswerText, type PreparedAnswer, type PreparedCause } from '../browser/autosave-guard'
import { runtimeAutosaveVerdict, TypingSaveWatch } from '../browser/typing-save-watch'
import { DEFAULT_COMPLETION_MODE, executionPolicy, finalSubmitLeftNote, PAYMENT_LEFT_TO_STUDENT_NOTE, TEST_BUILD_DOWNGRADE_NOTE } from '../policy/execution-policy'
import { solveDomSnapshot, type SolvedDomAnswer } from '../dom-solver'
import { redactUrlForTrace, type FlightEvent } from '../flight-recorder'
import { comparePortalItemsByDueDate, decideUniversalTaskStep } from '../portal-autopilot'
import { formatWaitDuration } from '../rate-limit'
import { QUESTION_NEEDED_LABEL, QuestionNeededError } from '../portal/writing/question-ask'
import { PAGE_RESPONSE_STATUS_READ, parsePageResponseStatus, shownPageOf, unavailablePage, unavailablePageNote, withoutErrorPageText } from '../portal/mission/page-unavailable'
import type { CourseDueReader, MissionContext } from './contexts'
import { delay, describeError } from './helpers'

export class MissionRunner {
  constructor(
    private readonly ctx: MissionContext,
    private readonly courseDue: CourseDueReader
  ) {}

  getFlightTrace(): { file: string | null; events: FlightEvent[] } {
    return {
      file: this.ctx.flightRecorder.getLatestFile(),
      events: this.ctx.flightRecorder.getRecentEvents(200)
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
    if (this.ctx.run) return { ok: false, error: 'Another task is already running.' }
    if (!this.ctx.mission) return { ok: false, error: 'No saved mission workload available.' }
    const needle = titleMatch.trim().toLowerCase()
    const target = this.ctx.mission.items.find(
      (i) =>
        i.bucket === 'task' &&
        i.title.toLowerCase().includes(needle) &&
        (/webassign\.net|cengage/i.test(i.url) || /webassign|cengage|econ-?321/i.test(`${i.sourceName || ''} ${i.course}`))
    )
    if (!target) {
      return { ok: false, error: `No scoped Cengage/WebAssign task matching "${titleMatch}" found.` }
    }
    for (const i of this.ctx.mission.items) {
      i.selected = i.id === target.id
    }
    target.status = 'pending'
    target.completionMode = mode
    target.note = undefined
    target.filledCount = 0
    target.totalFields = 0
    this.ctx.mission.status = 'awaiting-approval'
    this.ctx.broadcastMission()
    return { ok: true, itemId: target.id, title: target.title }
  }

  async runMission(opts?: PortalRunMissionOptions): Promise<void> {
    if (this.ctx.run || !this.ctx.mission) return
    const queue = selectRunQueue(this.ctx.mission.items, opts).sort(comparePortalItemsByDueDate)
    if (queue.length === 0) return

    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      this.ctx.fail('No API key configured — add one under Settings → Advanced.', 'No API key')
      return
    }

    // Test-build floor (portal/safety/persist-gate.ts `testBuildRunMode`): in a test build every selected
    // item's mode passes through `agentRunMode`, so a submit mode runs as Review First unless the
    // owner started the app with AUTOFILL_DEV_ALLOW_SUBMIT=1. The student's choice on the item is kept;
    // only this run uses the floor. Packaged builds are not affected.
    // The student's confirm comes with the request (portal/mission/submit-approval.ts): a task on a
    // submit mode that it does not name runs as Review First, whoever started the run
    const confirmedIds = new Set(opts?.confirmedSubmitIds ?? [])
    const runModes = planRunModes(queue, confirmedIds, (mode) => testBuildRunMode(mode, { isPackaged: app.isPackaged, env: process.env }))

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.missionPaused = false
    this.ctx.skipCurrentTask = false
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    this.ctx.mission.status = 'running'
    this.ctx.mission.error = undefined
    this.ctx.broadcastMission()
    this.ctx.flightRecorder.startRun(queue.map((q) => q.title).join('_'), {
      taskCount: queue.length,
      pacingMode: this.ctx.mission.pacingMode,
      model: settings.model
    })

    const pacing = this.ctx.mission.pacingMode
    const speedForPacing: AutoFillSpeed =
      pacing === 'human' ? 'smooth' : pacing === 'express' ? 'instant' : 'fast'

    const waitIfPaused = async (): Promise<boolean> => {
      while (this.ctx.missionPaused && !run.signal.aborted && !this.ctx.skipCurrentTask) {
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
      const appStart = await this.ctx.appBrowserStart(run.signal, 'Run')
      if (appStart && 'error' in appStart) {
        this.ctx.fail(appStart.error, appStart.state === 'signed-out' ? 'Sign in needed' : 'Not started')
        if (appStart.state === 'signed-out') this.ctx.offerSchoolSignIn(SIGN_IN_TO_CONTINUE, 'Run', true)
        else if (appStart.state === 'not-set-up') this.ctx.offerSchoolSignIn(ADD_SCHOOL_ADDRESS_FIRST, 'Run', false)
        return
      }
      const baseTab = appStart ? appStart.tab : this.ctx.missionTabTarget ?? (await detectActiveBrowserTab())
      let anchorTab = baseTab
      // eval seam (docs/quality/process.md §0): an eval run never opens the system browser
      if (!anchorTab && !isEvalMode()) {
        void shell.openExternal(queue[0].url)
        await delay(1400, run.signal)
        anchorTab = await detectActiveBrowserTab()
      }
      if (!anchorTab) {
        const { title, detail } = noPortalPageMessage({ appBrowserTab: null, where: 'portal', platform: process.platform })
        this.ctx.fail(detail, title)
        return
      }
      this.ctx.missionTabTarget = anchorTab
      let runnerTab = anchorTab
      const portalHost = this.ctx.getHostname(this.ctx.mission.portalUrl || anchorTab.url)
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
        this.ctx.skipCurrentTask = false
        const taskAbort = new AbortController()
        this.ctx.currentTaskAbort = taskAbort
        const taskSignal = AbortSignal.any([run.signal, taskAbort.signal])

        item.status = 'running'
        const voiceProf = this.ctx.voiceStore.getProfile()
        this.ctx.telemetry.startTask({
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
        item.pageUnavailable = undefined
        // Every run starts fresh: a file from an earlier run (e.g. a saved draft) must not make this
        // run end as "deliverable ready" and skip its own checks (live 2026-12-10).
        item.deliverable = undefined
        item.result = undefined
        this.ctx.mission.currentItemId = item.id
        this.ctx.courseFirstItem = item.url
          ? { title: item.title, url: item.url, ...(item.studentQuestion ? { studentQuestion: item.studentQuestion } : {}) }
          : null
        // What this task may do on the page: every mode decision below reads this policy
        const runMode = runModes.get(item.id) ?? { mode: DEFAULT_COMPLETION_MODE, downgraded: false, unconfirmed: modeSubmits(item.completionMode) }
        const policy = executionPolicy(runMode.mode)
        if (runMode.unconfirmed) {
          item.note = UNCONFIRMED_SUBMIT_NOTE
          this.ctx.log('warn', `[Safety] ${UNCONFIRMED_SUBMIT_NOTE} ("${item.title}" runs as ${policy.label}.)`)
          this.ctx.flightRecorder.record('submit_unconfirmed', { title: item.title, asked: item.completionMode, mode: runMode.mode })
          logGateDecision('final-submit', item.completionMode, false, 'The submit mode was not confirmed by the student for this run; the task runs as Review First.', { ctx: { path: 'mission', taskId: item.id, taskTitle: item.title } })
        }
        if (runMode.downgraded) item.note = TEST_BUILD_DOWNGRADE_NOTE
        setGateContext({ path: 'mission', taskId: item.id, taskTitle: item.title, url: item.url })
        this.ctx.broadcastMission()

        this.ctx.log(
          'info',
          `[Autopilot ${tIdx + 1}/${totalTasks}] Opening "${item.title}" (${item.course})…`
        )
        if (runMode.downgraded) {
          this.ctx.log('warn', `[Safety] ${TEST_BUILD_DOWNGRADE_NOTE} ("${item.title}" runs as ${policy.label}.)`)
          this.ctx.flightRecorder.record('mode_downgraded', { title: item.title, asked: item.completionMode, mode: runMode.mode })
        }
        this.ctx.emitHud(runMode.downgraded ? `Task ${tIdx + 1}/${totalTasks} · Submitting is off in test builds` : `Task ${tIdx + 1}/${totalTasks}`, 'working')
        this.ctx.position.startTask({ course: item.course, task: item.title, taskIndex: tIdx + 1, taskTotal: totalTasks })
        this.ctx.emitOverlay(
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
        this.ctx.taskChecks.delete(item.id)
        // The save watch over this task's writes (browser/typing-save-watch.ts): always stopped below
        let typingWatch = null as TypingSaveWatch | null

        try {
          // 1) Resolve destination URL — if this task belongs to an external courseware platform
          //    (e.g. WebAssign/Cengage/Pearson), prefer the live already-open external tab's fresh URL
          //    whenever the queued URL is still a portal fallback or dashboard URL.
          let effectiveUrl = item.url
          const itemHost = this.ctx.getHostname(item.url)
          const isExternalUrl = Boolean(itemHost && portalHost && itemHost !== portalHost)
          const mappedCourse = this.ctx.courseModel.routes
            .list()
            .find((c) => this.ctx.courseNameMatchesItem(c.name, item.course))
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
                  this.ctx.log(
                    'info',
                    `[Autopilot] Routing "${item.title}" to signed-in external site (${this.ctx.getHostname(matchedExtTab.url)}).`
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
          // The app pressed a launch control for this task: a timed attempt may already be running
          let launchClicked = false
          // Set when the task's page is a to-do list (its progress checkboxes are never ticked).
          let todoChecklist: NonNullable<DomPageSnapshot['selfTracking']> | null = null

          const effectiveHost = this.ctx.getHostname(effectiveUrl)
          if (effectiveHost) {
            const openTabs = await listBrowserWindowTabs(anchorTab.appName, anchorTab.engine, anchorTab.windowId)
            // Same address, or a title no other checklist item shares (two courses can both have
            // a "Final Project" on one LMS — never hand one course's page to another's task)
            const existingAssignTab = findReusableAssignmentTab(
              openTabs,
              item,
              effectiveUrl,
              (this.ctx.mission?.items ?? queue).map((i) => i.title)
            )
            if (existingAssignTab) {
              activeTab = existingAssignTab
              openedDedicatedTab = true
              this.ctx.log(
                'info',
                `[Autopilot ${tIdx + 1}/${totalTasks}] Reusing already-open "${item.title}" tab on ${effectiveHost}.`
              )
            }
          }

          if (!activeTab) {
            this.ctx.log(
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

          this.ctx.flightRecorder.record('task_open', {
            title: item.title,
            course: item.course,
            mode: policy.mode,
            url: redactUrlForTrace(activeTab?.url || effectiveUrl),
            reusedTab: Boolean(activeTab && activeTab.url !== effectiveUrl)
          })

          if (taskSignal.aborted) {
            item.status = this.ctx.skipCurrentTask ? 'skipped' : 'pending'
            this.ctx.broadcastMission()
            continue
          }
          if (!activeTab) {
            item.status = 'error'
            item.note = 'Page failed to load.'
            this.ctx.broadcastMission()
            continue
          }
          this.ctx.lastTaskTab = activeTab

          // Open writing (discussion post, journal, short answer…): see portal/writing/open-writing.ts
          // How the work is handed in (course data, portal/course/hand-in.ts) decides the kind of task when the item carries it
          let writingTask: OpenWritingTask = detectOpenWritingTask({ title: item.title, itemType: item.itemType, handIn: item.handIn })
          if (item.handIn?.length) {
            this.ctx.log('info', `[Autopilot] "${item.title}": the course data says it is handed in as ${item.handIn.join(' or ')} — ${writingTask.reason || 'its words decide'}.`)
            this.ctx.flightRecorder.record('hand_in', { handIn: item.handIn, route: handInRoute(item.handIn), writing: writingTask.isWriting, kind: writingTask.kind })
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
                const gate = gateTaskActionClick(pickedEl, policy.mode, { stage: 'writing-reveal' })
                if (!gate.allowed) {
                  this.ctx.log('warn', `[Autopilot] Writing reveal blocked: ${gate.reason}`)
                  this.ctx.flightRecorder.record('click_blocked', { stage: 'writing-reveal', label: (pickedEl?.label || '').slice(0, 60), effect: gate.effect })
                  return { ok: false }
                }
                const c = await clickAndFollowNewTab(revealTab, pickedEl!.id, taskSignal, gate.ticket!)
                if (c.ok) revealTab = c.target
                if (c.ok && c.openedNewTab) openedDedicatedTab = true
                return c
              },
              recapture: () => recaptureBrowserDomSnapshot(revealTab),
              ensureVisible: async () => {
                const vis = await bringBrowserTabToFront(revealTab)
                this.ctx.log('info', `[Autopilot] Writing task: showing the page before opening its editor (${vis}).`)
                this.ctx.flightRecorder.record('tab_brought_forward', { reason: 'writing-editor', visibility: vis })
                return vis
              },
              wait: (ms) => delay(ms, taskSignal),
              signal: taskSignal
            })
            this.ctx.log(rev.outcome === 'revealed' ? 'info' : 'warn', `[Autopilot] Writing task: ${rev.reason}.`)
            this.ctx.flightRecorder.record('writing_reveal', { outcome: rev.outcome, control: rev.control?.label.slice(0, 60) ?? null })
            return { rev, tab: revealTab }
          }
          let writingNoEditorWhy = 'no compose or reply button on the page'
          // Instructions found in the course for a page that says almost nothing (course-first)
          let courseHintTried = false
          let courseInstructionsHint = ''
          // The address of the error page the site showed in place of the task's page, when it did:
          // that page's words are never read as the assignment (portal/mission/page-unavailable.ts)
          let errorPageUrl = ''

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
            if (launchHop === 0 && !isEvalMode() && this.ctx.appBrowserSelected() && settings.portalHomeUrl && !taskSignal.aborted) {
              const homeUrl = settings.portalHomeUrl
              const startHost = this.ctx.appStartHost()
              const tabAuthState = await signInStateOfTab(startHost, homeUrl, activeTab, taskSignal).catch(() => null)
              if (tabAuthState === 'signed-out' && !taskSignal.aborted) {
                this.ctx.setSchoolSignIn('signed-out')
                this.ctx.log('warn', `[Autopilot] "${item.title}": signed out of school portal — waiting for you to sign back in (will resume automatically).`)
                item.note = 'Signed out — sign in to your school portal to resume automatically.'
                this.ctx.broadcastMission()
                void bringBrowserTabToFront(activeTab)
                this.ctx.offerSchoolSignIn(SIGN_IN_TO_CONTINUE, item.title, true)
                const waited = await waitUntilSignedIn({
                  signal: taskSignal,
                  pollMs: 1500,
                  subscribeWake: (onWake) => {
                    this.ctx.signInWaiters.add(onWake)
                    return () => {
                      this.ctx.signInWaiters.delete(onWake)
                    }
                  },
                  probe: async () => {
                    if (this.ctx.schoolSignIn.state === 'signed-in') return true
                    const cur = await signInStateOfTab(startHost, homeUrl, activeTab!, taskSignal).catch(() => 'signed-out' as const)
                    if (cur === 'signed-in') return true
                    if (this.ctx.signInWindowTab) {
                      const winState = await signInStateOfTab(startHost, homeUrl, this.ctx.signInWindowTab, taskSignal).catch(() => 'signed-out' as const)
                      if (winState === 'signed-in') return true
                    }
                    return false
                  }
                })
                if (waited !== 'signed-in' || taskSignal.aborted) {
                  if (!taskSignal.aborted) {
                    item.status = 'flagged'
                    item.note = 'Sign in to your school portal, then click Do it again.'
                    this.ctx.broadcastMission()
                  }
                  break
                }
                this.ctx.setSchoolSignIn('signed-in')
                item.note = undefined
                this.ctx.broadcastMission()
                this.ctx.emitOverlay(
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
            if (initialSnap && launchHop === 0) {
              // The site showed an error page instead of the task's page (an upload folder closed after
              // its end date answers "Not authorized"; a course hidden from students answers a notice at
              // the asked address itself; an activity hidden from students sends the tab to the course
              // page). The course's own data may still say what the task is; with nothing there, there
              // is nothing to write from: the task stops, and no model is asked anything.
              const pageError = unavailablePage({
                askedUrl: effectiveUrl,
                landedUrl: initialSnap.url,
                httpStatus: parsePageResponseStatus(await executeInLockedTab(activeTab, PAGE_RESPONSE_STATUS_READ).catch(() => '0')),
                page: shownPageOf(initialSnap, item.title),
                courseUrl: this.courseEntryFor(item.course)?.courseUrl
              })
              if (pageError) {
                errorPageUrl = initialSnap.url
                const bare = withoutErrorPageText(initialSnap)
                courseHintTried = true
                courseInstructionsHint = await this.ctx.courseInstructionsFor(item, bare, activeTab, taskSignal)
                const fromCourse =
                  Boolean(courseInstructionsHint) &&
                  detectDeliverablePage(bare, {
                    titleHint: item.title,
                    itemTypeHint: item.itemType,
                    instructionsHint: courseInstructionsHint,
                    handIn: item.handIn,
                    handInFileTypes: item.handInFileTypes
                  }).isDeliverablePage
                this.ctx.flightRecorder.record('page_unavailable', { status: pageError.status ?? 0, courseHome: Boolean(pageError.courseHome), courseInstructions: courseInstructionsHint.length, fromCourse })
                const shown = pageError.courseHome ? 'the course page instead' : pageError.status ? `an error page (status ${pageError.status})` : 'an error page'
                if (fromCourse) {
                  this.ctx.log('info', `[Autopilot] "${item.title}": the site showed ${shown}; the course's own instructions describe the task — working from them.`)
                  break
                }
                this.ctx.log('warn', `[Autopilot] "${item.title}": the site showed ${shown} and the course holds no instructions for it — nothing is written.`)
                item.status = 'flagged'
                item.note = unavailablePageNote(pageError)
                item.pageUnavailable = { why: pageError.why }
                this.ctx.broadcastMission()
                break
              }
            }
            if (initialSnap) {
              // A page that takes payment details: nothing is typed or clicked in any mode (policy
              // `makePayments`); paying is left to the student.
              if ((initialSnap.paymentFieldCount ?? 0) > 0 && !policy.makePayments) {
                item.status = 'flagged'
                item.note = `${PAYMENT_LEFT_TO_STUDENT_NOTE}${openedDedicatedTab ? ' (left open in its tab)' : ''}`
                this.ctx.log('warn', `[Safety] "${item.title}": ${PAYMENT_LEFT_TO_STUDENT_NOTE}`)
                this.ctx.flightRecorder.record('payment_page', { title: item.title, paymentFields: initialSnap.paymentFieldCount })
                this.ctx.broadcastMission()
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
                courseInstructionsHint = await this.ctx.courseInstructionsFor(item, initialSnap, activeTab, taskSignal)
                if (courseInstructionsHint) {
                  const withHint = detectDeliverablePage(initialSnap, {
                    titleHint: item.title,
                    itemTypeHint: item.itemType,
                    instructionsHint: courseInstructionsHint,
                    handIn: item.handIn,
                    handInFileTypes: item.handInFileTypes
                  })
                  if (withHint.isDeliverablePage) {
                    this.ctx.log('info', `[Autopilot] The page itself says little; the course's own instructions for "${item.title}" describe the task — ${withHint.reason}`)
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
              this.ctx.log('info', `[Autopilot] Opened the embedded tool for "${item.title}" in its own tab — ${viaTool.decision.reason}`)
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
              this.ctx.log('info', `[Autopilot] Writing task: ${WRITING_BODY_HELD_WHY} — it is left as it is.`)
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
              this.ctx.log(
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
              this.ctx.log('info', `[Autopilot] Writing task: ${writingNoEditorWhy} — nothing on the page is touched.`)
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
              backupApiKey: this.ctx.getBackupKey(),
              model: settings.model,
              actionMap: preActionMap,
              taskTitle: `${item.course} — ${item.title}`,
              completionMode: policy.mode,
              stage: 'before-solve',
              unansweredCount: initialSnap?.fields.length ?? 0,
              ...(chooserOpensEditor && writingHere.isWriting ? { goal: openWritingEditorGoal(writingHere) } : {}),
              signal: taskSignal,
              onRateLimitWait: (sec) => {
                item.note = `${this.ctx.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                this.ctx.broadcastMission()
                this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                this.ctx.emitPause(sec,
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
              this.ctx.broadcastMission()
              break
            }
            if (preDecision.action === 'click' && preDecision.elementId) {
              const targetEl = preActionMap.elements.find((e) => e.id === preDecision.elementId)
              // Persist gate (policy): Review First / Prepare Only never click a control that saves,
              // posts or starts an attempt; no mode clicks a control that pays or an unlisted id.
              const gate = gateTaskActionClick(targetEl, policy.mode, { stage: chooserOpensEditor && writingHere.isWriting ? WRITING_CHOOSER_STAGE : 'before-solve' })
              if (!gate.allowed) {
                this.ctx.log('warn', `[Autopilot] ${gate.reason}`)
                this.ctx.flightRecorder.record('click_blocked', { stage: 'before-solve', label: (targetEl?.label || '').slice(0, 60), effect: gate.effect })
                if (!writingTask.isWriting) {
                  item.status = 'flagged'
                  item.note = `${gate.reason} Open it yourself when you're ready${openedDedicatedTab ? ' (left open in its tab)' : ''}.`
                  this.ctx.broadcastMission()
                }
                break
              }
              const clickSig = `${activeTab.url}|${preDecision.elementId}|${targetEl?.label || ''}`
              if (clickedLaunchIds.has(clickSig)) break
              clickedLaunchIds.add(clickSig)
              launchClicked = true
              const prevTab = activeTab
              const clk = await clickAndFollowNewTab(activeTab, preDecision.elementId, taskSignal, gate.ticket!)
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
                this.ctx.log(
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
                  this.ctx.flightRecorder.record('writing_reveal', { outcome: opened ? 'revealed' : 'no-editor', control: label || null, by: 'task-chooser' })
                  writingTask = writingHere
                  if (opened) {
                    editorRevealed = true
                    this.ctx.log('info', `[Autopilot] Writing task: "${label}" opened a place to write.`)
                    continue
                  }
                  writingNoEditorWhy = `"${label}" did not open a place to write`
                  this.ctx.log('warn', `[Autopilot] Writing task: ${writingNoEditorWhy}.`)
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
          const isExamOrQuiz = isExamOrQuizWork(item)
          let lastDocSig = ''
          let submittedFinal = false
          // The chooser clicked a control once the answers were in: it may have handed the work in under a name no list knows
          let clickedAfterAnswers = false
          // The portal asked the student to agree to something before the hand-in (left to them)
          let handInLeft: string | null = null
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
            const rememberedPattern = this.ctx.courseModel.portals.recordAutosaveRoute(pageUrl || item.url || '')
            if (rememberedPattern) {
              this.ctx.log('info', `[Safety] Remembered autosave route (${rememberedPattern}) so future runs skip live typing here.`)
            }
            this.ctx.flightRecorder.record('autosave_check', {
              autosave: true,
              signals: verdict.signals,
              runtime: true,
              held: res.held.map((h) => `${h.method} ${h.url}`),
              restored: res.restored.length,
              notRestored: res.notRestored.length
            })
            this.ctx.log(
              'warn',
              `[Safety] "${item.title}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — put back ${res.restored.length} field(s); preparing the answers in a file instead (nothing is saved on the page).`
            )
            for (const n of res.notRestored) this.ctx.log('warn', `[Safety] Could not put back "${n.label}": ${n.reason}. It still holds what the app typed.`)
            for (const w of watchedWrites) {
              preparedAnswers.push({ label: w.label, value: w.prepared })
              const left = notRestored.includes(w.label)
              w.row.outcome = 'skipped'
              w.row.held = left ? 'left-in-field' : 'prepared'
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
            this.ctx.broadcastMission()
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
              this.ctx.log('warn', `[Autopilot] Snapshot unavailable after reload on step ${step} — stopping cleanly.`)
              break
            }
            if (errorPageUrl && snapshot.url === errorPageUrl) snapshot = withoutErrorPageText(snapshot)

            // A page that takes payment details (reached after a click): never typed into or clicked
            if ((snapshot.paymentFieldCount ?? 0) > 0 && !policy.makePayments) {
              item.status = 'flagged'
              item.note = `${PAYMENT_LEFT_TO_STUDENT_NOTE}${openedDedicatedTab ? ' (left open in its tab)' : ''}`
              this.ctx.log('warn', `[Safety] "${item.title}": ${PAYMENT_LEFT_TO_STUDENT_NOTE}`)
              this.ctx.flightRecorder.record('payment_page', { title: item.title, paymentFields: snapshot.paymentFieldCount, step })
              this.ctx.broadcastMission()
              break
            }

            // Universal Deliverable & Proctored-Exam Safety Guard:
            // - NEVER touch or launch a Proctored / LockDown Browser exam — promote to student-only and prepare a study guide.
            // - NEVER type a project/presentation/video/paper into a Dropbox "Comments" box — generate real local files instead.
            if (step === 1) {
              if (snapshot.selfTracking?.todoChecklist) {
                todoChecklist = snapshot.selfTracking
                this.ctx.log(
                  'info',
                  `[Autopilot] ${snapshot.selfTracking.reason} Left all ${snapshot.selfTracking.untouchedCount} checkbox(es) untouched.`
                )
                this.ctx.flightRecorder.record('todo_checklist', {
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
              // A timed page the course data had not labelled: the student chose the mode without being
              // told, so a submit mode stops here rather than start an attempt (portal/mission/graded-assessment.ts).
              // After the app's own launch click the attempt may already be running; walking away would
              // abandon it, so the run goes on under the confirmed mode with the label kept.
              const pageAssessment = assessmentFromPage({ title: snapshot.title, documentText: snapshot.documentText, hasTimerElement: snapshot.hasTimer, proctored: deliv.isProctoredExam })
              const labelled = Boolean(item.assessment)
              if (pageAssessment) item.assessment = mergeAssessment(item.assessment ?? null, pageAssessment) ?? undefined
              if (pageAssessment && !labelled && !pageAssessment.proctored && modeSubmits(policy.mode) && !launchClicked) {
                item.status = 'flagged'
                item.note = `${assessmentLine(item.assessment!)} It was not labelled when you chose, so nothing was started — check it and run it again.`
                this.ctx.log('warn', `[Autopilot] ${item.note}`)
                logGateDecision('click', policy.mode, false, 'A graded quiz or test was found on the page that the course data had not labelled; nothing started.', { effect: 'persist' })
                this.ctx.broadcastMission()
                break
              }
              if (deliv.isDeliverablePage) {
                const isStudyGuide = deliv.kind === 'study-guide' || deliv.isProctoredExam
                if (isStudyGuide) {
                  item.workLane = 'student-only'
                  item.appPartHint = 'Prepared study guide & formula sheet'
                  item.studentPartHint = 'Take proctored exam personally'
                  this.ctx.log(
                    'warn',
                    `[Autopilot] ${deliv.reason} Proctored exam page left untouched — generating study guide for ${item.title}…`
                  )
                  this.ctx.setStatus('thinking')
                  this.ctx.emitOverlay(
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
                  this.ctx.log('info', `[Autopilot] ${deliv.reason} Building deliverable files for ${item.title}…`)
                  this.ctx.setStatus('thinking')
                  this.ctx.emitOverlay(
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
                const matchedCourseEntry = this.courseEntryFor(item.course)
                const pageScoutForLinks = await captureExternalPortalScout(activeTab).catch(() => null)
                const grounding = await this.ctx.gatherCourseContext({
                  tabTarget: activeTab,
                  courseName: item.course || matchedCourseEntry?.name || 'General',
                  courseUrl: matchedCourseEntry?.courseUrl,
                  assignmentTitle: item.title,
                  itemType: item.itemType,
                  pageText: snapshot.documentText,
                  pageUrl: snapshot.url,
                  pageLinks: pageScoutForLinks?.scout.links,
                  isDeliverable: true,
                  store: this.ctx.courseModel.sources,
                  signal: taskSignal,
                  onLog: (lvl, msg) => this.ctx.log(lvl, msg),
                  readScannedDocument: createScannedDocumentReader(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  browser: this.ctx.evalOverrides?.groundingBrowser // eval seam (docs/quality/process.md §0)
                }).catch((err: unknown) => {
                  if (err instanceof QuestionNeededError) throw err // the task stops and asks (portal/writing/question-ask.ts)
                  this.ctx.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
                  return { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
                })
                this.ctx.evalOverrides?.onGrounding?.(grounding.sources) // eval seam (docs/quality/process.md §0)
                // Spec coverage (M2): requirement list from the instructions steers the writer
                const specPlan = isStudyGuide ? null : await prepareSpecPlan({
                  ...this.ctx.specCoverageDeps(taskSignal, `Task ${tIdx + 1}/${totalTasks}`),
                  assignmentTitle: item.title,
                  pageText: this.ctx.withCourseInstructions(snapshot.documentText, grounding),
                  snippets: this.ctx.specSnippets(item.course || matchedCourseEntry?.name || 'General'),
                  groundedTitles: grounding.sources.map((s) => s.title),
                  readStatedFormat: true // the file is laid out and checked by the stated format
                })
                const writing = await this.ctx.withOutsideResearch({
                  grounding,
                  instructions: specPlan?.selection.specText || snapshot.documentText,
                  assignmentTitle: item.title,
                  course: item.course,
                  signal: taskSignal,
                  skip: isStudyGuide
                })

                this.ctx.emitOverlay(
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
                  backupApiKey: this.ctx.getBackupKey(),
                  model: settings.model,
                  course: item.course,
                  assignmentTitle: item.title,
                  detection: deliv,
                  snapshot,
                  writingVoice: this.ctx.voiceStore.getProfile(),
                  userContext: settings.profile,
                  courseContextBlock: writing.block || undefined,
                  courseSources: writing.sources.length > 0 ? writing.sources : undefined,
                  topicHint: item.topicHint,
                  requirementsChecklist: specPlan?.checklistBlock,
                  // the portal's allowed file types count as a stated file type when the instructions name none
                  statedFormat: withHandInFileTypes(specPlan?.statedFormat, item.handInFileTypes),
                  signal: taskSignal,
                  baseDir: this.ctx.evalOverrides?.outDir, // eval seam (docs/quality/process.md §0)
                  onRateLimitWait: (sec) => {
                    this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                    this.ctx.emitPause(sec,
                      `Task ${tIdx + 1}/${totalTasks} · resuming in ${formatWaitDuration(sec)}`,
                      this.ctx.aiPauseReason(),
                      0,
                      1,
                      true
                    )
                  }
                })
                if (grounding.sources.length > 0) {
                  firstDraft.groundedSources = grounding.sources
                }
                this.ctx.emitOverlay(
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
                const { built, coverage } = await this.ctx.checkAndRepairCoverage({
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
                if (coverage) this.ctx.flightRecorder.record('spec_coverage', { title: item.title, ...coverage })
                this.ctx.taskChecks.set(item.id, { coverage })
                item.deliverable = built
                this.ctx.logDeliverableIntegrity(built.folderPath)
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
                this.ctx.broadcastMission()
                this.ctx.flightRecorder.record('deliverable_built', {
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
                const behindDialog = !bodyHeld && policy.clickEditorReveal ? await this.ctx.openModalDialogOn(activeTab) : null
                if (bodyHeld) {
                  writingNoEditorWhy = WRITING_BODY_HELD_WHY
                } else if (behindDialog) {
                  writingNoEditorWhy = `the page has a dialog open over it${behindDialog.label ? ` (“${behindDialog.label}”)` : ''}`
                }
                const drafted = await this.ctx.draftOpenWritingWithoutEditor({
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
              this.ctx.log(
                'info',
                `[Autopilot] Detected ${stepGroups.length} question block(s): ${emptyCnt} empty, ${savedUnsubCnt} saved-unsubmitted, ${wrongCnt} with incorrect part(s), ${gradedCnt} graded (${snapshot.fields.length} actionable / ${snapshot.alreadyAnsweredCount} filled total).`
              )
              this.ctx.flightRecorder.record('question_groups_initial', {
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
                this.ctx.log(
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
                this.ctx.broadcastMission()

                const stepLabel =
                  fieldsToSolve.length > targetFields.length
                    ? `Batch (${fieldsToSolve.length} parts)`
                    : activeStepGroup
                      ? activeStepGroup.heading
                      : step > 1
                        ? `Step ${step}`
                        : ''

                this.ctx.setStatus('thinking')
                this.ctx.emitOverlay(
                  'solving',
                  `Task ${tIdx + 1}/${totalTasks} · Solving ${fieldsToSolve.length} item(s)`,
                  `${item.title}${stepLabel ? ` · ${stepLabel}` : ''}`,
                  taskFilled,
                  taskTotal,
                  true
                )

                const voiceProfile = this.ctx.voiceStore.getProfile()
                // Reactive Pull-on-Demand Grounding for open-ended discussions/essays only (0 hops on WebAssign/math!)
                let reactiveFormContext = ''
                const hasProseField = fieldsToSolve.some(
                  (f) => f.kind === 'textarea' || f.kind === 'contenteditable'
                )
                if (hasProseField && step === 1) {
                  const matchedCourseEntry = this.ctx.courseModel.routes
                    .list()
                    .find((c) => {
                      const a = normalizeCourseKey(c.name)
                      const b = normalizeCourseKey(item.course)
                      return Boolean(a && b) && (a === b || a.includes(b) || b.includes(a))
                    })
                  const pageScoutForLinks = await captureExternalPortalScout(activeTab).catch(() => null)
                  const formGrounding = await this.ctx.gatherCourseContext({
                    tabTarget: activeTab,
                    courseName: item.course || matchedCourseEntry?.name || 'General',
                    courseUrl: matchedCourseEntry?.courseUrl,
                    assignmentTitle: item.title,
                    itemType: item.itemType,
                    pageText: snapshot.documentText,
                    pageUrl: snapshot.url,
                    pageLinks: pageScoutForLinks?.scout.links,
                    isDeliverable: false,
                    store: this.ctx.courseModel.sources,
                    signal: taskSignal,
                    onLog: (lvl, msg) => this.ctx.log(lvl, msg),
                    readScannedDocument: createScannedDocumentReader(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  browser: this.ctx.evalOverrides?.groundingBrowser // eval seam (docs/quality/process.md §0)
                  }).catch((err: unknown) => {
                    if (err instanceof QuestionNeededError) throw err // the task stops and asks (portal/writing/question-ask.ts)
                    this.ctx.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
                    return { block: '', sources: [], fetchedCount: 0, tabReloaded: false }
                  })
                  this.ctx.evalOverrides?.onGrounding?.(formGrounding.sources) // eval seam (docs/quality/process.md §0)
                  reactiveFormContext = formGrounding.block
                  outcome.sources = formGrounding.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
                  // Scorecard "ground" line for form / writing tasks (deliverables carry groundedSources).
                  this.ctx.flightRecorder.record('grounding', {
                    title: item.title,
                    sources: formGrounding.sources.map((src) => ({ title: src.title, sourceKind: src.sourceKind }))
                  })
                  if (formGrounding.tabReloaded && !taskSignal.aborted) {
                    // Re-tag DOM fields after single-tab restore so data-af-id handles stay valid
                    const restored = await recaptureBrowserDomSnapshot(activeTab).catch(() => null)
                    // The restore reloads the page, which closes an editor the app had opened: open it
                    // again so the answer goes where it was found (same structure, same field handles)
                    if (editorRevealed && restored && restored.fields.length < snapshot.fields.length) {
                      this.ctx.log('info', '[Autopilot] Writing task: the page was reloaded after reading the course — opening its editor again.')
                      const reopened = await openWritingEditor(activeTab)
                      activeTab = reopened.tab
                      if (reopened.rev.outcome === 'revealed') await recaptureBrowserDomSnapshot(activeTab).catch(() => null)
                    }
                  }
                  writingPlan = await this.ctx.prepareOpenWritingPlan(item, writingTask, this.ctx.withCourseInstructions(writingPromptText || snapshot.documentText, formGrounding), formGrounding.block, formGrounding.sources.map((s) => s.title), taskSignal)
                }
                // ── Writing style + learned voice (writingStyleFor; portal/writing/writing-style.ts) ──
                const writingStyleBlock = writingTask.isWriting
                  ? await this.ctx.writingStyleFor({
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
                this.ctx.emitOverlay(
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
                  backupApiKey: this.ctx.getBackupKey(),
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
                  onTrace: (ev, data) => this.ctx.flightRecorder.record(ev, data),
                  onRateLimitWait: (sec) => {
                    hitRateLimit = true
                    item.note = `${this.ctx.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                    this.ctx.broadcastMission()
                    this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                    this.ctx.emitPause(sec,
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
                  this.ctx.broadcastMission()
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
                        backupApiKey: this.ctx.getBackupKey(),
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
                this.ctx.broadcastMission()
              }

              const visual: DomVisualConfig = {
                speed: speedForPacing,
                showGlow: settings.showFieldGlow,
                scrollToField: settings.autoScrollToField,
                accent: settings.accent
              }

              this.ctx.setStatus('typing')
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
                  const checkMap = policy.persistScope === 'question' ? await captureBrowserUniversalActionMap(activeTab) : null
                  const perQuestionChecks = Boolean(checkMap?.elements.some((e) => e.scope === 'question'))
                  const verdict = await this.ctx.detectAutosaveHold(activeTab, item.title, policy, perQuestionChecks)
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
                    shown: preparedAnswerText(ans.value, origField?.options, origField?.kind),
                    held: 'prepared',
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

                this.ctx.emitOverlay(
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
                const answerGate = gateAnswer(policy.mode, { label: ans.label, ctx: { stage: 'fill', url: activeTab.url } })
                if (!answerGate.allowed) {
                  this.ctx.log('warn', `[Autopilot] ${answerGate.reason}`)
                  continue
                }
                const res = await applyBrowserDomAnswerAnimated(activeTab, ans, taskSignal, answerGate.ticket!, visual)
                this.ctx.flightRecorder.record('field_fill', {
                  step,
                  group: activeStepGroup?.groupId ?? null,
                  id: ans.id,
                  label: ans.label.slice(0, 60),
                  ok: res.ok,
                  value: res.value.slice(0, 80),
                  reason: res.reason ?? null
                })
                const shown = preparedAnswerText(res.value || ans.value, origField?.options)
                const row: AutoFillRunItem = res.ok
                  ? { label: ans.label, value: res.value, shown, outcome: 'verified' }
                  : { label: ans.label, value: res.value, shown, outcome: 'unverified', reason: res.reason }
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
              this.ctx.broadcastMission()
              // After the last write the watch stays on a moment: a page that sends an answer when it
              // changes (or a moment after) shows now. Nothing sent: the watch stops, the fill stands.
              if (!answerHold && typingWatch && typingWatch.hasUnsettledWrites() && !taskSignal.aborted) {
                if (await typingWatch.settle()) await holdOnRuntimeSave(activeTab.url)
                else this.ctx.flightRecorder.record('autosave_check', { autosave: false, signals: [], runtime: true, watched: watchedWrites.length })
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
                const qGate = filledThisStep > 0 || isSubmittingPreFilledGroup ? gateQuestionSubmit(activeStepGroup, policy.mode, { stage: 'question-submit' }) : null
                if (qGate && !qGate.allowed) {
                  this.ctx.log('warn', `[Autopilot] ${qGate.reason}`)
                  this.ctx.flightRecorder.record('click_blocked', { stage: 'question-submit', label: activeStepGroup.label.slice(0, 60), effect: qGate.effect })
                  if (qGate.finalSubmitLeft) finalSubmitLeft = true
                  blockedGroupKeys.add(activeGroupKey)
                  continue
                }
                if (filledThisStep > 0 || isSubmittingPreFilledGroup) {
                  this.ctx.emitOverlay(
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
                    taskSignal,
                    qGate!.ticket!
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
                    this.ctx.log(
                      'info',
                      `[Autopilot] Submitted ${activeStepGroup.heading}${
                        isSubmittingPreFilledGroup
                          ? ' (saved answer)'
                          : isRetryingIncorrectGroup
                            ? ` (self-correction retry #${groupRetryCounts.get(activeGroupKey)})`
                            : ''
                      } via "${qSub.label || activeStepGroup.label}" (step #${submittedStepsCount})`
                    )
                    this.ctx.flightRecorder.record('question_submit', {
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
                    this.ctx.log(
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
                this.ctx.log(
                  'info',
                  `[Autopilot] Question loop complete after ${submittedStepsCount} submit(s) (${retriedIncorrectSteps} self-correction retry/retries) — remaining: ${stillEmpty} empty, ${stillUnsub} unsubmitted, ${stillWrong} with incorrect mark.`
                )
                this.ctx.flightRecorder.record('question_groups_final', {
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
            const decideStep = (actionMap: NonNullable<typeof postMap>, stage: 'after-solve' | 'after-submit') =>
              decideUniversalTaskStep({
                apiKey,
                backupApiKey: this.ctx.getBackupKey(),
                model: settings.model,
                actionMap,
                taskTitle: `${item.course} — ${item.title}`,
                completionMode: policy.mode,
                stage,
                unansweredCount: 0,
                signal: taskSignal,
                onRateLimitWait: (sec) => {
                  item.note = `${this.ctx.aiPauseReason().replace(/, resum.*$/, '')} — resuming in ${formatWaitDuration(sec)}…`
                  this.ctx.broadcastMission()
                  this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
                  this.ctx.emitPause(sec,
                    `Task ${tIdx + 1}/${totalTasks} · Resuming in ${formatWaitDuration(sec)}`,
                    `Paused cleanly on ${item.title}`,
                    taskFilled,
                    taskTotal,
                    true
                  )
                }
              })
            if (postMap) {
              const nextDecision = await decideStep(postMap, 'after-solve')
              if (nextDecision.action === 'flag') {
                item.status = 'flagged'
                item.note = nextDecision.reason
                break
              }
              const nextEl = postMap.elements.find((e) => e.id === nextDecision.elementId)
              // Only a click asks the gate: a 'done' or 'wait' step would otherwise log a refusal for no action
              const nextGate = nextDecision.action === 'click' && nextDecision.elementId ? gateTaskActionClick(nextEl, policy.mode, { stage: 'after-solve' }) : null
              if (nextGate && !nextGate.allowed) {
                this.ctx.log('warn', `[Autopilot] ${nextGate.reason}`)
                if (nextGate.finalSubmitLeft) finalSubmitLeft = true
                this.ctx.flightRecorder.record('click_blocked', { stage: 'after-solve', label: (nextEl?.label || '').slice(0, 60), effect: nextGate.effect })
              } else if (nextGate && nextDecision.elementId) {
                const clk = await clickBrowserNavElement(activeTab, nextDecision.elementId, taskSignal, nextGate.ticket!)
                if (clk.ok) {
                  activeTab = { ...activeTab, url: clk.url }
                  clickedAfterAnswers = true
                  this.ctx.log(
                    'info',
                    `[Autopilot] Universal agent clicked "${clk.label || nextDecision.elementId}" — ${nextDecision.reason}`
                  )
                  this.ctx.flightRecorder.record('universal_click', { stage: 'after-solve', label: (clk.label || '').slice(0, 60), effect: nextGate.effect })
                  if (
                    policy.finalSubmit &&
                    /submit\s+(assignment|quiz|exam|all|problem\s+set)|turn\s+in|finish|complete\s+module|post\s+reply|publish\s+post|confirm\s+submission/i.test(
                      `${clk.label || ''} ${nextDecision.reason}`
                    )
                  ) {
                    // Finish the hand-in: a confirmation or "send for grading" step after it, in any
                    // language (stage `after-submit`); every click passes the gate (here it only ever
                    // stops a payment). Whether it worked is read back from the course afterwards.
                    for (let k = 0; k < HAND_IN_CONFIRM_STEPS && !taskSignal.aborted; k++) {
                      await delay(450, taskSignal)
                      const afterMap = await captureBrowserUniversalActionMap(activeTab)
                      if (!afterMap) break
                      const d = await decideStep(afterMap, 'after-submit')
                      if (d.action === 'flag') {
                        handInLeft = d.reason
                        break
                      }
                      if (d.action !== 'click' || !d.elementId) break
                      const el = afterMap.elements.find((e) => e.id === d.elementId)
                      const g = gateTaskActionClick(el, policy.mode, { stage: 'after-submit' })
                      if (!g.allowed) {
                        this.ctx.log('warn', `[Autopilot] ${g.reason}`)
                        this.ctx.flightRecorder.record('click_blocked', { stage: 'after-submit', label: (el?.label || '').slice(0, 60), effect: g.effect })
                        break
                      }
                      const c = await clickBrowserNavElement(activeTab, d.elementId, taskSignal, g.ticket!)
                      if (!c.ok) break
                      activeTab = { ...activeTab, url: c.url }
                      this.ctx.log('info', `[Autopilot] Hand-in step: clicked "${c.label || d.elementId}" — ${d.reason}`)
                      this.ctx.flightRecorder.record('universal_click', { stage: 'after-submit', label: (c.label || '').slice(0, 60), effect: g.effect })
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
            item.status = this.ctx.skipCurrentTask ? 'skipped' : 'pending'
            this.ctx.broadcastMission()
            continue
          }

          this.ctx.lastTaskTab = activeTab
          // What the course says after a hand-in (portal/mission/hand-in-check.ts): read only when one
          // was made and nothing is left for the student
          const handIn: HandInState =
            policy.finalSubmit && submittedFinal && !handInLeft && !taskSignal.aborted ? await this.readHandInState(activeTab, item, taskSignal) : 'unknown'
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
              item.deliverable = saveWritingDraft({ course: item.course, title: item.title, subject: post.subject, body: post.body, task: writingTask, baseDir: this.ctx.evalOverrides?.outDir })
            } else if (preparedAnswers.length > 0) {
              item.deliverable = savePreparedAnswers({
                course: item.course,
                title: item.title,
                answers: preparedAnswers,
                signals: answerHold.signals,
                cause: answerHold.cause,
                baseDir: this.ctx.evalOverrides?.outDir // eval seam (docs/quality/process.md §0)
              })
            }
            // What the run made is the answers as written, in a file: not a paper (quality/scorecard.ts)
            this.ctx.flightRecorder.record('answers_prepared', { cause: answerHold.cause, answers: preparedAnswers.length, writing: writingTask.isWriting })
            item.status = 'flagged'
            item.note = preparedHoldNote(answerHold.cause, preparedAnswers.length, writingTask.isWriting, runtimeHold)
            this.ctx.emitHud(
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
            } else if (policy.finalSubmit && submittedFinal && handInLeft) {
              item.status = 'flagged'
              item.note = handInLeftNote(taskFilled, handInLeft)
              outcome.submitted = false
            } else if (policy.finalSubmit) {
              // The run's own steps made no hand-in: the page's final submit, when one is shown
              let fin: Awaited<ReturnType<typeof runBrowserStepNavigation>> = { kind: 'none' }
              if (!submittedFinal) {
                const finalGate = gateFinalSubmit(policy.mode, { ctx: { stage: 'final-submit', url: activeTab.url } })
                if (finalGate.allowed) fin = await runBrowserStepNavigation(activeTab, 'final-submit', finalGate.ticket!)
              }
              // "Completed" only when nothing says the hand-in failed (portal/mission/hand-in-check.ts): the
              // course's record, an error the page shows once the click has had its answer, a hand-in pressed
              const pressed = submittedFinal || fin.kind === 'clicked' || submittedStepsCount > 0 || clickedAfterAnswers
              const record = submittedFinal ? handIn : await this.readHandInState(activeTab, item, taskSignal)
              const pageError = record === 'handed-in' ? null : await readBrowserPageError(activeTab, taskSignal, pressed ? HAND_IN_ERROR_WAIT_MS : 0)
              const stoppedBy = fin.kind === 'gate-flagged' ? fin.reason : undefined
              const notIn = notHandedInReason({ record, pageError, pressed, stoppedBy }, taskFilled)
              if (notIn) {
                item.status = 'flagged'
                item.note = notIn
                outcome.submitted = false
                this.ctx.log('warn', `[Autopilot] "${item.title}" is not handed in: ${notIn}`)
                this.ctx.flightRecorder.record('hand_in_failed', { record, pageError: Boolean(pageError), pressed, stopped: Boolean(stoppedBy) })
              } else {
                if (fin.kind === 'clicked') outcome.submitted = true
                item.status = 'completed'
                item.note = submittedFinal
                  ? submittedStepsCount > 0
                    ? taskFilled > 0
                      ? `Filled ${taskFilled} answer(s), submitted ${submittedStepsCount} step(s) & finished assignment.`
                      : `Submitted ${submittedStepsCount} saved question step(s) & finished assignment.`
                    : `Filled ${taskFilled} answer(s) & submitted.`
                  : fin.kind === 'clicked'
                    ? taskFilled > 0
                      ? `Submitted ${taskFilled} answer(s) via "${fin.label}".`
                      : `Submitted ${submittedStepsCount} saved step(s) via "${fin.label}".`
                    : submittedStepsCount > 0
                      ? taskFilled > 0
                        ? `Filled ${taskFilled} answer(s) & submitted ${submittedStepsCount} question step(s).`
                        : `Submitted ${submittedStepsCount} saved question step(s).`
                      : `Completed ${taskFilled} answer(s).`
                if (record === 'handed-in') item.note += ' The course shows it handed in.'
                completedTasks += 1
              }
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
              item.note += await this.ctx.checkOpenWritingOutput(item, writingTask, writingPlan, post.subject, post.body, taskSignal)
              completedTasks += 1
            } else {
              item.status = 'ready-review'
              item.note = openedDedicatedTab
                ? `Filled ${taskFilled} answer(s) — left open in its own tab for review.`
                : `Filled ${taskFilled} answer(s) — ready for your review.`
              completedTasks += 1
            }
          }

          this.ctx.recordHistory({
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
          this.ctx.broadcastMission()
        } catch (err) {
          if (taskSignal.aborted) {
            item.status = this.ctx.skipCurrentTask ? 'skipped' : 'pending'
            this.ctx.flightRecorder.record('task_aborted', { title: item.title, skipped: this.ctx.skipCurrentTask })
          } else if (err instanceof QuestionNeededError) {
            // The question the task answers is on a page that could not be read: nothing was written,
            // filled or prepared. The checklist row asks for it; the rest of the run goes on.
            item.status = 'flagged'
            item.questionNeeded = { where: err.where }
            item.note = err.message
            this.ctx.log('warn', `[Autopilot] "${item.title}" stopped before writing: ${err.message}`)
            this.ctx.emitHud(QUESTION_NEEDED_LABEL, 'warn')
            this.ctx.emitOverlay('needs-input', QUESTION_NEEDED_LABEL, `${item.title} — type the question in AutoFill Desk`, completedTasks, totalTasks, true)
            this.ctx.flightRecorder.record('question_needed', { title: item.title, where: err.where })
          } else if (err instanceof PageDialogBlockedError) {
            // The page is frozen by its own pop-up ("Leave site?", "Start the quiz?"): never answered
            // for the student — they choose, then re-run the task.
            item.status = 'flagged'
            item.note = err.message
            item.pagePopupBlocked = { tab: err.tabTitle, answeredOn: err.answeredOn }
            this.ctx.log('warn', `[Autopilot] "${item.title}" paused: ${err.message}`)
            this.ctx.emitHud('A page is waiting for you to answer a pop-up', 'warn')
            this.ctx.flightRecorder.record('page_dialog_blocked', { title: item.title })
          } else {
            item.status = 'error'
            item.note = describeError(err, settings.model)
            this.ctx.log('error', `[Autopilot] "${item.title}" failed: ${item.note}`)
            this.ctx.flightRecorder.record('task_error', {
              title: item.title,
              error: item.note,
              rawError: err instanceof Error ? err.message : String(err)
            })
          }
          this.ctx.broadcastMission()
        } finally {
          // The save watch never outlives its task (stop, skip, error or done)
          typingWatch?.stop()
          typingWatch = null
          this.ctx.currentTaskAbort = null
          // A task held below the student's choice by the test-build floor says so in its note
          if (runMode.downgraded && !(item.note || '').startsWith(TEST_BUILD_DOWNGRADE_NOTE)) {
            item.note = item.note ? `${TEST_BUILD_DOWNGRADE_NOTE} ${item.note}` : TEST_BUILD_DOWNGRADE_NOTE
            this.ctx.broadcastMission()
          }
          // The end-of-task notes replace the one set at the start, so the reason is put back in front
          if (runMode.unconfirmed && !(item.note || '').startsWith(UNCONFIRMED_SUBMIT_NOTE)) {
            item.note = item.note ? `${UNCONFIRMED_SUBMIT_NOTE} ${item.note}` : UNCONFIRMED_SUBMIT_NOTE
            this.ctx.broadcastMission()
          }
          // The task's result block (polish plan C6): only a task that ran to an end has one
          if (taskRanToAnEnd(item.status)) {
            item.result = buildTaskResult(
              item,
              { ...outcome, ...this.ctx.taskChecks.get(item.id), answerRows: taskItems, ranAs: policy.mode, heldBack: runMode.downgraded || runMode.unconfirmed, notConfirmed: runMode.unconfirmed && !runMode.downgraded, filled: taskFilled, total: taskTotal },
              Date.now()
            )
            this.ctx.broadcastMission()
          }
          this.ctx.taskChecks.delete(item.id)
          // End-of-task scorecard (docs/quality/process.md §2): log, flight event, .scorecard.json
          reportTaskScorecard({
            item,
            completionMode: policy.mode,
            startedAt: taskStarted,
            wallClockMs: this.ctx.telemetry.elapsedMs() ?? undefined,
            events: this.ctx.flightRecorder.getRecentEvents(400),
            log: (level, message) => this.ctx.log(level, message),
            record: (event, data) => this.ctx.flightRecorder.record(event, data)
          })
          if (item.deliverable) {
            this.ctx.telemetry.annotate({ deliverableKind: item.deliverable.kind })
          }
          const telemetryOutcome =
            item.status === 'completed'
              ? 'completed'
              : item.status === 'ready-review' || item.status === 'flagged'
                ? 'needs-review'
                : taskAbort.signal.aborted || run.signal.aborted
                  ? 'stopped'
                  : 'failed'
          const telemetryRecord = this.ctx.telemetry.finishTask(telemetryOutcome)
          if (settings.engagementLogEnabled) {
            const recentEvents = this.ctx.flightRecorder.getRecentEvents(80)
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
            const voiceAfter = this.ctx.voiceStore.getProfile()
            this.ctx.engagementLog.append(true, {
              installId: this.ctx.store.getRotatingEngagementInstallId(),
              taskType: item.deliverable?.kind || item.workLane || item.itemType || 'other',
              autonomyMode: policy.mode,
              voiceSource: this.ctx.voiceSourceForEngagement(),
              styleVector: voiceAfter.styleVector,
              acceptedWithoutFurtherEdit: item.status === 'completed',
              lmsFamily: classifyLmsFamilyFromUrl(item.url || this.ctx.mission?.portalUrl),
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

      if (this.ctx.mission) {
        this.ctx.mission.currentItemId = null
        this.ctx.mission.status = run.signal.aborted ? 'stopped' : 'completed'
        this.ctx.broadcastMission()
      }

      if (!run.signal.aborted) {
        this.ctx.log(
          'success',
          `Autopilot complete — finished ${completedTasks}/${totalTasks} queued assignment(s).`
        )
        // Tasks that stopped to ask for their question keep the status bar on that, not on "done"
        const asking = queue.filter((q) => q.questionNeeded)
        if (asking.length > 0) {
          this.ctx.emitHud(QUESTION_NEEDED_LABEL, 'warn')
          this.ctx.emitOverlay(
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
          this.ctx.emitHud(`Done (${completedTasks}/${totalTasks})`, 'success', 4000)
          this.ctx.emitOverlay(
            'done',
            `Finished · ${completedTasks} of ${totalTasks} tasks`,
            'See what is ready for you on Today',
            completedTasks,
            totalTasks,
            false,
            5000
          )
        }
        if (!isEvalMode()) this.ctx.window.show() // eval seam (docs/quality/process.md §0): no window
      }
    } finally {
      // Never leave the mission stuck in 'running'/'paused' if pre-flight returned early or threw
      const finalMissionStatus = this.ctx.mission?.status as string | undefined
      if (this.ctx.mission && (finalMissionStatus === 'running' || finalMissionStatus === 'paused')) {
        this.ctx.mission.currentItemId = null
        this.ctx.mission.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
        this.ctx.broadcastMission()
      }
      setGateContext(null)
      this.ctx.endPosition()
      this.ctx.currentTaskAbort = null
      this.ctx.missionPaused = false
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /** The class-map entry for a task's course name (same name, or one name inside the other). */
  protected courseEntryFor(course: string): ReturnType<MissionContext['courseModel']['routes']['list']>[number] | undefined {
    const b = normalizeCourseKey(course)
    return this.ctx.courseModel.routes.list().find((c) => {
      const a = normalizeCourseKey(c.name)
      return Boolean(a && b) && (a === b || a.includes(b) || b.includes(a))
    })
  }

  /**
   * At the end of a Submit for me run: what the course's own data says now (portal/mission/hand-in-check.ts). One
   * GET read of the class's due list through its connector; `unknown` when no connector serves it.
   */
  protected async readHandInState(tab: BrowserTabTarget, item: PortalMissionPlan['items'][number], signal: AbortSignal): Promise<HandInState> {
    const entry = this.courseEntryFor(item.course)
    if (!entry?.courseUrl || signal.aborted) return 'unknown'
    try {
      const due = await this.courseDue.readClassDueFor(tab, entry.name, entry.courseUrl, signal)
      const state = handInStateFromDue(due?.read.items, item)
      this.ctx.flightRecorder.record('hand_in_check', { state })
      if (state !== 'unknown') this.ctx.log(state === 'handed-in' ? 'info' : 'warn', `[Autopilot] "${item.title}": the course shows it ${state === 'handed-in' ? 'handed in' : 'not handed in'}.`)
      return state
    } catch (err) {
      if (signal.aborted) throw err
      return 'unknown'
    }
  }
}
