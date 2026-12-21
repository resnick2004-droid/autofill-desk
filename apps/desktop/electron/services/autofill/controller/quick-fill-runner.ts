import { screen, systemPreferences, type Display } from 'electron'
import { prepareSpecPlan } from '../portal/deliver/spec-coverage'
import { detectDeliverablePage, generateDeliverableFromPage } from '../portal/deliver/deliverable-engine'
import { createScannedDocumentReader } from '../portal/documents/scanned-document-reader'
import { createAiCourseNavigator } from '../portal/fallback/ai-course-navigator'
import { createRelevanceRanker } from '../portal/fallback/relevance-ranker'
import { settleScanningStatus } from '../portal/mission/run-control'
import { type AutoFillRunItem } from '@copilot/shared'
import { capturePrimaryScreen, fingerprintDiff, type PrimaryScreenCapture } from '../../capture'
import { applyBrowserDomAnswerAnimated, captureBrowserDomSnapshot, captureExternalPortalScout, detectActiveBrowserTab, isAppBrowserTabFocused, recaptureBrowserDomSnapshot, type DomPageSnapshot, type DomVisualConfig } from '../browser-dom'
import { autosaveHoldNote, savePreparedAnswers, type AutosaveVerdict, preparedAnswerText, runtimeHoldNote, type PreparedAnswer } from '../browser/autosave-guard'
import { runtimeAutosaveVerdict, TypingSaveWatch } from '../browser/typing-save-watch'
import { executionPolicy } from '../policy/execution-policy'
import { gateAnswer } from '../portal/safety/action-gate'
import { ScreenFillGuard, tabOnScreen } from './screen-fill-guard'
import { AutoFillConfigStore } from '../config-store'
import { solveDomSnapshot, type SolvedDomAnswer } from '../dom-solver'
import { isInputAutomationSupported, runFillSteps, scrollPageDown, scrollPageUp, type FillStep, type ScreenRect } from '../input-driver'
import { looksLikePortalDashboard } from '../portal-autopilot'
import { computeRateLimitWaitMs, formatWaitDuration, isRateLimitError, MAX_RATE_LIMIT_WAITS, waitWithCountdown } from '../rate-limit'
import { detectFormFields, type DetectedField } from '../vision'
import { buildWritingVoiceBlock } from '../voice-engine'
import type { PortalScanner, QuickFillContext } from './contexts'
import { CAPTURE_MAX_EDGE, HIDE_SETTLE_MS, MAX_SCROLL_PASSES, VIEWPORT_SCROLL_FRACTION, SCROLL_SETTLE_MS, END_OF_PAGE_MAD_THRESHOLD, END_OF_PAGE_CHANGED_RATIO_THRESHOLD, MAX_PAGE_MEMORY_CHARS, STALE_SCREEN_MAD_THRESHOLD, STALE_SCREEN_CHANGED_RATIO_THRESHOLD, OVERLOAD_RETRY_DELAYS_MS, FALLBACK_FAST_MODEL, delay, isTransientOverload, engineTierLabel, describeError, shortHudError, preview } from './helpers'

export class QuickFillRunner {
  constructor(
    private readonly ctx: QuickFillContext,
    private readonly sweep: PortalScanner
  ) {}

  // ---------------------------------------------------------------------------
  // Capture → Gemini → type pipeline
  // ---------------------------------------------------------------------------

  async fillScreen(): Promise<void> {
    if (this.ctx.run) return

    const { key: apiKey } = this.ctx.store.getApiKey()
    const settings = this.ctx.store.getSettings()

    if (!apiKey) {
      this.ctx.fail('No API key configured — add one under Settings → Advanced.', 'No API key')
      return
    }

    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    // -------------------------------------------------------------------------
    // Tier 1 (macOS Direct Browser): Direct Webpage HTML/DOM extraction & filling
    // Reads all visible + off-screen questions & dropdowns directly from the
    // live tab in Chrome/Safari/Brave/Edge/Arc, locks onto that tab ID,
    // and verifies every single filled value via DOM read-back.
    // -------------------------------------------------------------------------
    // The tab behind the screen when the page read found nothing to fill, for the screenshot fill's saving-page check
    let screenTab: { target: DomPageSnapshot['target'] | null; title: string } | null = null
    let screenGuard: ScreenFillGuard | null = null
    if (process.platform === 'darwin') {
      try {
        this.ctx.setStatus('capturing')
        this.ctx.emitHud('Reading HTML…', 'working')
        this.ctx.emitOverlay('reading', 'Connecting to browser…', 'Checking live webpage HTML', 0, 0, true)
        const domResult = await captureBrowserDomSnapshot()
        if (run.signal.aborted) {
          this.ctx.unregisterAbortKey()
          this.ctx.run = null
          this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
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
            this.ctx.unregisterAbortKey()
            this.ctx.run = null
            const hasMappedDestinations = this.ctx.courseModel.routes
              .list()
              .some(
                (c) =>
                  c.enabled &&
                  c.location !== 'dashboard' &&
                  c.location !== 'in-person' &&
                  Boolean(c.workUrl)
              )
            if (hasMappedDestinations) {
              await this.sweep.runDailySweep()
            } else {
              await this.sweep.scanPortal(captured)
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
          screenTab = { target: tabOnScreen(snapshot.target, isAppBrowserTabFocused), title: snapshot.title || snapshot.url }
          this.ctx.log(
            'info',
            `HTML mode (${snapshot.target.appName}) found 0 standard DOM inputs — falling back to screenshot mode.`
          )
        } else if (
          domResult.reason === 'js-apple-events-disabled' ||
          domResult.reason === 'automation-denied'
        ) {
          this.ctx.log('warn', `${domResult.message} Falling back to screenshot mode.`)
        }
      } catch (error) {
        if (run.signal.aborted) {
          this.ctx.unregisterAbortKey()
          this.ctx.run = null
          this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
          return
        }
        this.ctx.log(
          'warn',
          `HTML mode unavailable (${error instanceof Error ? error.message : String(error)}) — falling back to screenshot mode.`
        )
      }
    }

    // -------------------------------------------------------------------------
    // Mode 2 (Fallback): Screenshot + Auto-Scroll with stale-screen guard
    // -------------------------------------------------------------------------
    if (!isInputAutomationSupported()) {
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      this.ctx.fail(`Typing automation isn't supported on ${process.platform}.`, 'Unsupported')
      return
    }
    if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      systemPreferences.isTrustedAccessibilityClient(true)
      this.ctx.refreshPermissions()
      this.ctx.fail(
        'Grant Accessibility permission (System Settings → Privacy & Security), then retry.',
        'Need access'
      )
      return
    }

    const hideWindow = settings.hideWindowWhileFilling && this.ctx.window.isVisible()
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
      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Scanning…', 'working')
      this.ctx.emitOverlay('reading', 'Scanning screen…', 'Preparing full-page capture', 0, 0, true)
      this.ctx.log(
        'info',
        settings.autoScrollFullPage
          ? 'Starting full-page AutoFill sweep (move mouse to a corner or press Esc to abort)…'
          : 'Capturing primary screen…'
      )
      if (hideWindow) {
        this.ctx.window.hide()
        await delay(HIDE_SETTLE_MS, run.signal)
        if (run.signal.aborted) return
      }

      // If full-page sweep is enabled, scroll all the way to the top of the webpage first
      // so the user never has to manually start at the top to avoid missing earlier questions.
      if (settings.autoScrollFullPage) {
        const topOutcome = await this.scrollToPageTop(run.signal)
        if (topOutcome === 'failsafe') {
          this.ctx.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
          this.ctx.emitHud('Stopped', 'warn', 2000)
          return
        }
        if (topOutcome === 'cancelled' || run.signal.aborted) return
      }

      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Scanning…', 'working')
      this.ctx.emitOverlay('reading', 'Capturing screen…', 'Section 1 snapshot', 0, 0, true)
      let currentCapture = await captureFull()
      if (run.signal.aborted) return

      // No page read ran (Windows, or the read failed): the app-browser tab in front is still known and watchable
      if (!screenTab) {
        const front = await detectActiveBrowserTab().catch(() => null)
        screenTab = { target: tabOnScreen(front, isAppBrowserTabFocused), title: front?.title || front?.url || '' }
      }
      // The screenshot fill runs under Review First (as the fill-this-page hotkey does)
      const guard = new ScreenFillGuard(screenTab?.target ?? null, screenTab?.title ?? '', 'fill-and-review', run.signal, {
        detect: (tab, title, policy) => this.ctx.detectAutosaveHold(tab, title, policy),
        log: (level, message) => this.ctx.log(level, message),
        recordRoute: (url) => {
          this.ctx.courseModel.portals.recordAutosaveRoute(url)
        }
      })
      screenGuard = guard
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
        this.ctx.setStatus('thinking')
        this.ctx.emitHud(pass > 1 ? `Working (p${pass})…` : 'Working…', 'working')
        this.ctx.emitOverlay(
          'solving',
          pass > 1 ? `Analyzing section ${pass}…` : 'Analyzing screen…',
          totalAnswered > 0 ? `${totalAnswered} answered so far` : engineTierLabel(settings.model),
          totalAnswered,
          0,
          true
        )
        this.ctx.log('info', `${passPrefix}Analyzing ${currentCapture.width}×${currentCapture.height} (${engineTierLabel(settings.model)})…`)
        const started = Date.now()
        const { block: voiceBlock } = buildWritingVoiceBlock(
          this.ctx.voiceStore.getProfile(),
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

        this.ctx.log(
          'info',
          `${passPrefix}Found ${fields.length} field(s) in ${((Date.now() - started) / 1000).toFixed(1)}s.`
        )

        // A field whose label reads as a control that saves, submits or pays is never touched, and on a
        // page that saves as you type (or cannot be watched) nothing is typed: the answers go to a file
        // (portal/safety/persist-gate.ts gateScreenField, controller/screen-fill-guard.ts)
        const selection = await guard.select(fields)
        if (run.signal.aborted) return
        const { actionable } = selection
        const screenTicket = selection.ticket
        for (const row of selection.rows) {
          totalSkipped += 1
          runItems.push(row)
        }
        for (const field of fields) {
          if (field.action === 'skip') {
            totalSkipped += 1
            runItems.push({ label: field.label, value: '', outcome: 'skipped', reason: field.reason })
            this.ctx.log('info', `${passPrefix}Skip "${field.label}"${field.reason ? ` — ${field.reason}` : ''}`)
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
            this.ctx.log(
              'warn',
              `Screen/tab changed while thinking (mad=${stale.mad.toFixed(1)}, changed=${(stale.changedRatio * 100).toFixed(1)}%) — stopped to avoid clicking the wrong place.`
            )
            this.ctx.emitHud('Tab changed', 'warn', 3000)
            this.ctx.emitOverlay('stopped', 'Screen changed', 'Stopped safely to avoid clicking wrong tab', totalAnswered, 0, false, 3000)
            break
          }

          const { steps, screenRect } = this.toFillSteps(actionable, currentCapture.display)
          this.ctx.setStatus('typing')
          this.ctx.emitHud(`Answering 1/${steps.length}`, 'working')
          this.ctx.emitOverlay('filling', `Filling section ${pass}`, actionable[0]?.label ?? '', 0, steps.length, true)
          this.ctx.log('info', `${passPrefix}Filling ${steps.length} answer(s)…`)
          const rowsBefore = runItems.length
          guard.beforeTyping(actionable)

          const outcome = await runFillSteps({
            ticket: screenTicket!,
            steps,
            screen: screenRect,
            signal: run.signal,
            startDelayMs: pass === 1 ? 750 : 200,
            onStepStart: (index) => {
              this.ctx.emitHud(`Answering ${index + 1}/${steps.length}`, 'working')
              this.ctx.emitOverlay(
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
              this.ctx.log(
                'success',
                field.action === 'click'
                  ? `Clicked "${field.label}"${field.value ? ` → ${preview(field.value)}` : ''}`
                  : `Typed "${field.label}": ${preview(field.value)}`
              )
            }
          })

          if (outcome === 'failsafe') {
            hitFailsafe = true
            this.ctx.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
            this.ctx.emitHud('Stopped', 'warn', 2000)
            break
          }
          if (outcome === 'cancelled' || run.signal.aborted) break
          const turned = await guard.afterTyping(actionable, runItems.slice(rowsBefore))
          totalAnswered -= turned
          totalSkipped += turned
          if (turned > 0) break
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
          this.ctx.setStatus('scrolling')
          this.ctx.emitHud(totalAnswered > 0 ? `Scroll (${totalAnswered})…` : 'Scrolling…', 'working')
          this.ctx.emitOverlay(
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
            this.ctx.log('warn', 'Failsafe triggered (mouse in a corner) — stopped.')
            this.ctx.emitHud('Stopped', 'warn', 2000)
            break
          }
          if (scrollOutcome === 'cancelled' || run.signal.aborted) break

          await delay(SCROLL_SETTLE_MS, run.signal)
          if (run.signal.aborted) break

          this.ctx.setStatus('capturing')
          this.ctx.emitHud('Scanning…', 'working')
          this.ctx.emitOverlay(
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
          this.ctx.log(
            'info',
            `${passPrefix}Scroll check: minimal change (mad=${mad.toFixed(2)}, changed=${(changedRatio * 100).toFixed(2)}%)`
          )
        }

        if (hitFailsafe || run.signal.aborted) break
        if (!nextCapture) {
          this.ctx.log('info', 'Reached the bottom of the webpage.')
          break
        }

        currentCapture = nextCapture
      }

      const held = !run.signal.aborted ? guard.finish() : null
      if (!hitFailsafe && !run.signal.aborted) {
        this.ctx.recordHistory({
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
        if (held) {
          this.ctx.log('warn', `[Safety] ${held.note} Saved to "${held.path}".`)
          this.ctx.emitHud(held.hud, 'warn', 6000)
          this.ctx.emitOverlay('done', `Prepared ${held.count} answer${held.count === 1 ? '' : 's'}`, held.detail, held.count, held.count, false, 8000, { label: 'Open Answers', path: held.path })
        } else if (totalAnswered > 0) {
          this.ctx.log(
            'success',
            `Done — answered ${totalAnswered} field(s)${passesRun > 1 ? ` across ${passesRun} page sections` : ''}.`
          )
          this.ctx.emitHud(`Done (${totalAnswered})`, 'success', 3000)
          this.ctx.emitOverlay('done', `Completed · ${totalAnswered} filled`, `Across ${passesRun} screen section(s)`, totalAnswered, totalAnswered, false, 4000)
        } else {
          this.ctx.log('warn', 'No unanswered fields detected on this webpage.')
          this.ctx.emitHud('No fields', 'warn', 2500)
          this.ctx.emitOverlay('stopped', 'No unanswered fields found', 'Everything visible appears filled', 0, 0, false, 3000)
        }
      }
    } catch (error) {
      if (run.signal.aborted) return
      this.ctx.fail(describeError(error, settings.model), shortHudError(error))
      return
    } finally {
      screenGuard?.stop()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (hideWindow) this.ctx.window.showInactive()
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  protected async runQuickDeliverable(
    snapshot: DomPageSnapshot,
    deliv: ReturnType<typeof detectDeliverablePage>,
    apiKey: string,
    settings: ReturnType<AutoFillConfigStore['getSettings']>,
    run: AbortController
  ): Promise<void> {
    try {
      const isStudyGuide = deliv.kind === 'study-guide' || deliv.isProctoredExam
      this.ctx.log(
        isStudyGuide ? 'warn' : 'info',
        isStudyGuide
          ? `[Quick-Fill] ${deliv.reason} Proctored exam left untouched — preparing Study Guide & Quick-Review Cues…`
          : `[Quick-Fill] ${deliv.reason} Building deliverable files…`
      )
      this.ctx.setStatus('thinking')
      this.ctx.emitHud(isStudyGuide ? 'Study guide…' : `Building ${deliv.kind}…`, 'working')
      this.ctx.emitOverlay(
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
      const quickStart = await this.ctx.appBrowserStart(run.signal, 'Building files', true).catch(() => null)
      const quickTab =
        quickStart && 'tab' in quickStart
          ? quickStart.tab
          : quickStart
            ? null
            : await detectActiveBrowserTab().catch(() => null)
      const quickScout = quickTab ? await captureExternalPortalScout(quickTab).catch(() => null) : null
      const quickGrounding = quickTab
        ? await this.ctx.gatherCourseContext({
            tabTarget: quickTab,
            courseName: '',
            assignmentTitle: snapshot.title || 'Assignment Deliverable',
            pageText: snapshot.documentText,
            pageUrl: snapshot.url,
            pageLinks: quickScout?.scout.links,
            isDeliverable: true,
            store: this.ctx.courseModel.sources,
            signal: run.signal,
            onLog: (lvl, msg) => this.ctx.log(lvl, msg),
            readScannedDocument: createScannedDocumentReader(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  aiNavigator: createAiCourseNavigator(this.ctx.store.getApiKey().key, this.ctx.getBackupKey()),
                  relevanceRanker: createRelevanceRanker(this.ctx.store.getApiKey().key, this.ctx.getBackupKey())
          }).catch((err: unknown) => {
            this.ctx.log('warn', `[Grounding] Course lookup failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing with the assignment page alone`)
            return { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
          })
        : { block: '', sources: [] as Array<{ title: string; sourceKind: string }>, fetchedCount: 0 }
      const specPlan = isStudyGuide ? null : await prepareSpecPlan({
        ...this.ctx.specCoverageDeps(run.signal, 'Deliverable'),
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        pageText: snapshot.documentText,
        snippets: this.ctx.specSnippets(''),
        groundedTitles: quickGrounding.sources.map((s) => s.title),
        readStatedFormat: true
      })
      const quickWriting = await this.ctx.withOutsideResearch({
        grounding: quickGrounding,
        instructions: specPlan?.selection.specText || snapshot.documentText,
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        course: '',
        signal: run.signal,
        skip: isStudyGuide
      })

      const quickDraft = await generateDeliverableFromPage({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        course: '',
        assignmentTitle: snapshot.title || 'Assignment Deliverable',
        detection: deliv,
        snapshot,
        writingVoice: this.ctx.voiceStore.getProfile(),
        userContext: settings.profile,
        courseContextBlock: quickWriting.block || undefined,
        courseSources: quickWriting.sources.length > 0 ? quickWriting.sources : undefined,
        requirementsChecklist: specPlan?.checklistBlock,
        statedFormat: specPlan?.statedFormat,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec,
            `Resuming in ${formatWaitDuration(sec)}…`,
            this.ctx.aiPauseReason(),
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
      const { built, coverage: quickCoverage } = await this.ctx.checkAndRepairCoverage({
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
      if (quickCoverage) this.ctx.flightRecorder.record('spec_coverage', { title: snapshot.title, ...quickCoverage })

      const title = snapshot.title || 'Assignment Deliverable'
      this.ctx.lastDeliverable = {
        title,
        course: '',
        summary: built,
        createdAt: Date.now()
      }
      this.ctx.logDeliverableIntegrity(built.folderPath)
      const labels = built.files.map((f) => f.label).join(' + ')
      this.ctx.flightRecorder.record('deliverable_built', {
        source: 'quick-fill',
        title,
        kind: built.kind,
        proctoredUntouched: isStudyGuide,
        files: built.files.map((f) => f.label)
      })
      this.ctx.log(
        'success',
        isStudyGuide
          ? `[Quick-Fill] Study guide ready (${labels || built.kind}) → ${built.folderPath} (proctored exam page left untouched).`
          : `[Quick-Fill] Deliverable ready (${labels || built.kind}) → ${built.folderPath} (Comments box untouched).`
      )
      this.ctx.emitHud(isStudyGuide ? 'Study guide ready' : 'Deliverable ready', 'success', 4500)
      this.ctx.emitOverlay(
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
      this.ctx.fail(describeError(error, settings.model), shortHudError(error))
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  protected async runDomFill(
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
      this.ctx.log(
        'info',
        `HTML mode (${snapshot.target.appName}): ${snapshot.fields.length} unanswered field(s)${figNote}, ${snapshot.alreadyAnsweredCount} already answered on "${snapshot.title || snapshot.url}".`
      )

      if (snapshot.fields.length === 0) {
        this.ctx.log('info', 'All fields on this webpage are already answered.')
        this.ctx.emitHud('All filled', 'success', 2500)
        this.ctx.emitOverlay(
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
        const rememberedPattern = this.ctx.courseModel.portals.recordAutosaveRoute(activeSnapshot.target.url || snapshot.url || '')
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
          `[Safety] "${snapshot.title || snapshot.url}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — put back ${res.restored.length} field(s); preparing the answers in a file instead (nothing is saved on the page).`
        )
        for (const n of res.notRestored) this.ctx.log('warn', `[Safety] Could not put back "${n.label}": ${n.reason}. It still holds what the app typed.`)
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
              this.ctx.log(
                'info',
                `${passPrefix}[Batch ${batchIndex}/${totalBatches}] Skip "${item.label}"${item.reason ? ` — ${item.reason}` : ''}`
              )
              continue
            }

            const lbl = labelById.get(item.id) ?? item.label
            if (autosaveHold === undefined) {
              // The fill-this-page hotkey fills and never submits: it runs under the Review First policy
              autosaveHold = await this.ctx.detectAutosaveHold(activeSnapshot.target, snapshot.title || snapshot.url, executionPolicy('fill-and-review'))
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
            this.ctx.setStatus('typing')
            this.ctx.emitHud(`Filling ${totalFilled + 1}/${totalTarget}`, 'working')
            this.ctx.emitOverlay(
              'filling',
              `Filling · ${snapshot.target.appName}`,
              `${lbl}${item.value ? ` → ${preview(item.value)}` : ''}`,
              totalFilled,
              totalTarget,
              true
            )

            if (typingWatch) await typingWatch.beforeWrite(item, lbl)
            // The fill-this-page hotkey types answers and never submits: Review First through the one gate
            const answerGate = gateAnswer('fill-and-review', { label: lbl, ctx: { path: 'quick-fill', stage: 'fill', url: activeSnapshot.target.url } })
            if (!answerGate.allowed) {
              totalSkipped += 1
              runItems.push({ label: lbl, value: item.value, outcome: 'skipped', reason: answerGate.reason })
              continue
            }
            const result = await applyBrowserDomAnswerAnimated(
              activeSnapshot.target,
              item,
              run.signal,
              answerGate.ticket!,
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
              this.ctx.log('success', `Verified "${lbl}" → ${preview(result.value)}`)
            } else {
              totalFailed += 1
              this.ctx.log('warn', `Unverified "${lbl}" — ${result.reason || 'Failed'}`)
            }
            this.ctx.emitHud(`Filled ${totalFilled}/${totalTarget}`, 'working')
            this.ctx.emitOverlay(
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

        this.ctx.setStatus('thinking')
        const voiceProfile = this.ctx.voiceStore.getProfile()
        await solveDomSnapshot({
          apiKey,
          backupApiKey: this.ctx.getBackupKey(),
          model: settings.model,
          context: settings.profile,
          answerStyle: settings.answerStyle,
          writingVoice: voiceProfile,
          snapshot: activeSnapshot,
          signal: run.signal,
          onChunkStart: ({ chunkIndex, totalChunks, chunkFields }) => {
            if (totalFilled === 0) {
              this.ctx.setStatus('thinking')
              const hudLabel =
                domPass > 1
                  ? 'Re-checking…'
                  : totalChunks > 1
                    ? `Solving ${chunkIndex}/${totalChunks}…`
                    : 'Solving HTML…'
              this.ctx.emitHud(hudLabel, 'working')
              this.ctx.emitOverlay(
                'solving',
                domPass > 1 ? 'Checking follow-up fields…' : `Solving ${totalTarget} fields…`,
                `${snapshot.title || snapshot.url} · Batch ${chunkIndex}/${totalChunks}`,
                totalFilled,
                totalTarget,
                true
              )
            }
            this.ctx.log(
              'info',
              `${passPrefix}[Batch ${chunkIndex}/${totalChunks}] Solving ${chunkFields} field(s) (${engineTierLabel(settings.model)})…`
            )
          },
          onChunkRetry: (attempt, total) => {
            this.ctx.log('warn', `Solver busy — retrying (${attempt}/${total})…`)
            if (totalFilled === 0) {
              this.ctx.emitHud(`Retrying (${attempt}/${total})…`, 'warn')
              this.ctx.emitOverlay(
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
            this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.ctx.emitPause(sec,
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
          else this.ctx.flightRecorder.record('autosave_check', { autosave: false, signals: [], runtime: true, watched: watchedWrites.length })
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
        this.ctx.log(
          'info',
          `Re-scan found ${genuinelyRemaining.length} remaining unanswered field(s) — running pass ${domPass + 1}…`
        )
        activeSnapshot = { ...refreshed, fields: genuinelyRemaining }
      }

      if (run.signal.aborted) {
        this.ctx.recordHistory({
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

      this.ctx.recordHistory({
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
        this.ctx.log('warn', `[Safety] ${holdNote} Saved to "${savedPath}".`)
        this.ctx.emitHud(runtimeNotRestored ? 'Answers prepared — the page tried to save while typing' : 'Answers prepared — page saves as you type', 'warn', 6000)
        this.ctx.emitOverlay(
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
        this.ctx.log(
          'success',
          `Done (HTML mode) — verified ${totalFilled}/${totalTarget} field(s)${extra ? ` (${extra})` : ''}.`
        )
        this.ctx.emitHud(`Done (${totalFilled})`, 'success', 3500)
        this.ctx.emitOverlay(
          'done',
          `Done · ${totalFilled} verified`,
          `${snapshot.title || snapshot.url} · ${((Date.now() - runStarted) / 1000).toFixed(1)}s`,
          totalFilled,
          totalFilled,
          false,
          4500
        )
      } else {
        this.ctx.log('warn', 'No fields could be verified/filled on this webpage.')
        this.ctx.emitHud('No fields', 'warn', 2500)
        this.ctx.emitOverlay('stopped', 'No fields filled', snapshot.title || snapshot.url, 0, 0, false, 3000)
      }
    } catch (error) {
      if (run.signal.aborted) return
      const errMsg = describeError(error, settings.model)
      this.ctx.recordHistory({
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
      this.ctx.fail(errMsg, shortHudError(error))
    } finally {
      // The save watch never outlives this fill (stop, error or done)
      typingWatch?.stop()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  protected async detectWithRetry(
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
          backupApiKey: params.backupApiKey ?? this.ctx.getBackupKey(),
          model: activeModel
        })
      } catch (error) {
        if (params.signal.aborted) throw error

        if (isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
          const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
          this.ctx.log(
            'warn',
            `Rate limit reached — pausing cleanly for ${Math.ceil(waitMs / 1000)}s before continuing section ${pass}…`
          )
          await waitWithCountdown(waitMs, params.signal, (sec) => {
            this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.ctx.emitPause(sec,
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
          this.ctx.log('warn', `${engineTierLabel(activeModel)} busy — retrying with Turbo Engine…`)
          activeModel = FALLBACK_FAST_MODEL
        } else {
          this.ctx.log('warn', `Solver busy — retrying in ${(waitMs / 1000).toFixed(1)}s…`)
        }
        this.ctx.emitHud(`Retrying (${attempt}/${OVERLOAD_RETRY_DELAYS_MS.length})…`, 'warn')
        this.ctx.emitOverlay(
          'retrying',
          `High load — retry ${attempt}/${OVERLOAD_RETRY_DELAYS_MS.length}`,
          `Waiting ${(waitMs / 1000).toFixed(1)}s before retrying section ${pass}…`,
          0,
          0,
          true
        )
        await delay(waitMs, params.signal)
        if (params.signal.aborted) throw error
        this.ctx.emitHud(pass > 1 ? `Working (p${pass})…` : 'Working…', 'working')
        this.ctx.emitOverlay(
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
  protected toFillSteps(fields: DetectedField[], display: Display): { steps: FillStep[]; screenRect: ScreenRect } {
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

  protected async scrollToPageTop(signal: AbortSignal): Promise<'completed' | 'failsafe' | 'cancelled'> {
    const display = screen.getPrimaryDisplay()
    const maxUpSweeps = 35
    let prevFp = (
      await capturePrimaryScreen({ maxWidth: 640, maxHeight: 360, fingerprintOnly: true })
    ).fingerprint
    if (signal.aborted) return 'cancelled'

    let movedAny = false
    for (let i = 0; i < maxUpSweeps; i++) {
      this.ctx.setStatus('scrolling')
      this.ctx.emitHud('To top…', 'working')
      this.ctx.emitOverlay('scrolling', 'Scrolling to top…', 'Checking from the beginning of the page', 0, 0, true)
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
        if (movedAny) this.ctx.log('info', 'Scrolled to top of webpage — starting full-page sweep.')
        return 'completed'
      }
      movedAny = true
      prevFp = nextFp
    }

    return 'completed'
  }

  protected toScrollTarget(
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

}
