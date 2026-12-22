/**
 * Extra test suites, one file per feature area (scripts/tests/<area>.test.ts), run by
 * test-autofill.ts after the core suites. Add a suite by adding ONE line to SUITES — keeps parallel
 * work from colliding in the big test file. Use a static import per suite (the test bundle is CJS:
 * no top-level await), e.g. `import { suite as scorecardSuite } from './scorecard.test'`. Each suite runs inside the headless Electron app, gets
 * a hidden BrowserWindow factory for DOM tests, and must make zero network/API calls.
 */
import type { BrowserWindow } from 'electron'
import { suite as specCoverageSuite } from './spec-coverage.test'
import { suite as embeddedToolsSuite } from './embedded-tools.test'
import { suite as scorecardSuite } from './scorecard.test'
import { suite as textWritingSuite } from './text-writing.test'
import { suite as writingQualitySuite } from './writing-quality.test'
import { suite as voiceLearningSuite } from './voice-learning.test'
import { suite as courseSpanSuite } from './course-span.test'
import { suite as pageDialogSuite } from './page-dialog.test'
import { suite as relevanceSuite } from './relevance.test'
import { suite as autosaveGuardSuite } from './autosave-guard.test'
import { suite as screenFillGuardSuite } from './screen-fill-guard.test'
import { suite as coverageRepairSuite } from './coverage-repair.test'
import { suite as outsideResearchSuite } from './outside-research.test'
import { suite as openResearchSuite } from './open-research.test'
import { suite as groundingLookupSuite } from './grounding-lookup.test'
import { suite as courseBenchSuite } from './course-bench.test'
import { suite as groundingJudgeSuite } from './grounding-judge.test'
import { suite as evalScoreSuite } from './eval-score.test'
import { suite as evalTapSuite } from './eval-tap.test'
import { suite as evalRealAiSuite } from './eval-real-ai.test'
import { suite as evalAnswerKeySuite } from './eval-answer-key.test'
import { suite as benchmarkFlawsSuite } from './benchmark-flaws.test'
import { suite as evalRunnerSuite } from './eval-runner.test'
import { suite as portalFetchTabSuite } from './portal-fetch-tab.test'
import { suite as outsidePageReaderSuite } from './outside-page-reader.test'
import { suite as d2lConnectorSuite } from './d2l-connector.test'
import { suite as pastCourseReadSuite } from './past-course-read.test'
import { suite as canvasConnectorSuite } from './canvas-connector.test'
import { suite as moodleConnectorSuite } from './moodle-connector.test'
import { suite as evalCourseSnapshotSuite } from './eval-course-snapshot.test'
import { suite as evalMessySuite } from './eval-messy.test'
import { suite as pptxNotesSuite } from './pptx-notes.test'
import { suite as courseFirstSuite } from './course-first.test'
import { suite as documentReaderSuite } from './document-reader.test'
import { suite as textRecognitionSuite } from './text-recognition.test'
import { suite as courseNameMatchSuite } from './course-name-match.test'
import { suite as groundingChecksSuite } from './grounding-checks.test'
import { suite as markupSuite } from './markup.test'
import { suite as courseSoFarSuite } from './course-so-far.test'
import { suite as browserTransportSuite } from './browser-transport.test'
import { suite as executionPolicySuite } from './execution-policy.test'
import { suite as appBrowserStartSuite } from './app-browser-start.test'
import { suite as accessibleDescriptionsSuite } from './accessible-descriptions.test'
import { suite as editorLabelSuite } from './editor-label.test'
import { suite as diagnosticsSuite } from './diagnostics.test'
import { suite as stepScopeSuite } from './step-scope.test'
import { suite as questionAskSuite } from './question-ask.test'
import { suite as ariaWidgetsSuite } from './aria-widgets.test'
import { suite as ocrResponsivenessSuite } from './ocr-responsiveness.test'
import { suite as progressWhereSuite } from './progress-where.test'
import { suite as ocrPagesParallelSuite } from './ocr-pages-parallel.test'
import { suite as courseReadAheadSuite } from './course-read-ahead.test'
import { suite as courseReadAgainSuite } from './course-read-again.test'
import { suite as courseDueSuite } from './course-due.test'
import { suite as firstRunSuite } from './first-run.test'
import { suite as aiKeyCheckSuite } from './ai-key-check.test'
import { suite as rehearsalKitSuite } from './rehearsal-kit.test'
import { suite as taskModesSuite } from './task-modes.test'
import { suite as homeworkPagesSuite } from './homework-pages.test'
import { suite as handInPageErrorSuite } from './hand-in-page-error.test'
import { suite as reviewRunSuite } from './review-run.test'
import { suite as genericReaderSuite } from './generic-reader.test'
import { suite as statedFormatSuite } from './stated-format.test'
import { suite as savingPageTypingSuite } from './saving-page-typing.test'
import { suite as changeRequestSuite } from './change-request.test'
import { suite as saveWatchSuite } from './save-watch.test'
import { suite as requestHubSuite } from './request-hub.test'
import { suite as handInSuite } from './hand-in.test'
import { suite as chooserItemActsSuite } from './chooser-item-acts.test'
import { suite as courseOutlineSuite } from './course-outline.test'
import { suite as pdfExportSuite } from './pdf-export.test'
import { suite as externalAndEmailSweepSuite } from './external-and-email-sweep.test'
import { suite as proseMetricsSuite } from './prose-metrics.test'
import { suite as calendarAndRemindersSuite } from './calendar-and-reminders.test'
import { suite as unifiedScheduleSuite } from './unified-schedule.test'
import { suite as courseKnowledgeSuite } from './course-knowledge.test'
import { suite as courseModelSuite } from './course-model.test'
import { suite as courseModelDistillSuite } from './course-model-distill.test'
import { suite as courseModelSafetySuite } from './course-model-safety.test'
import { suite as courseModelMigrationSuite } from './course-model-migration.test'
import { suite as courseActivityPagesSuite } from './course-activity-pages.test'
import { suite as studyPlannerSuite } from './study-planner.test'
import { suite as learnerProfileSuite } from './learner-profile.test'
import { suite as studyEngineSuite } from './study-engine.test'
import { suite as studyServiceSuite } from './study-service.test'
import { suite as studyPracticeSuite } from './study-practice.test'
import { suite as outsideSourcesSuite } from './outside-sources.test'
import { suite as coursePageSuite } from './course-page.test'
import { suite as studyPageSuite } from './study-page.test'
import { suite as studyEvalSuite } from './study-eval.test'
import { suite as studyAnchorsSuite } from './study-anchors.test'
import { suite as studyRealCourseSuite } from './study-real-course.test'
import { suite as courseDefinitionTermsSuite } from './course-definition-terms.test'
import { suite as courseClaimTitlesSuite } from './course-claim-titles.test'
import { suite as courseSourceIdeaSuite } from './course-source-idea.test'
import { suite as pageChromeWordsSuite } from './page-chrome-words.test'
import { suite as recordingToolWordsSuite } from './recording-tool-words.test'
import { suite as pageUnavailableSuite } from './page-unavailable.test'

export interface SuiteContext {
  /** Creates a hidden window for DOM tests; closed automatically after the suite. */
  newWindow: () => BrowserWindow
  /** Names the step about to run and restarts the hang watchdog; a hung suite's failure names the last one. */
  step?: (name: string) => void
}

export interface TestSuite {
  name: string
  run: (ctx: SuiteContext) => Promise<void>
}

export const SUITES: TestSuite[] = [
  // one entry per suite, e.g.: scorecardSuite,
  specCoverageSuite,
  embeddedToolsSuite,
  scorecardSuite,
  textWritingSuite,
  writingQualitySuite,
  voiceLearningSuite,
  courseSpanSuite,
  pageDialogSuite,
  relevanceSuite,
  autosaveGuardSuite,
  coverageRepairSuite,
  outsideResearchSuite,
  openResearchSuite,
  groundingLookupSuite,
  courseBenchSuite,
  groundingJudgeSuite,
  evalScoreSuite,
  evalTapSuite,
  evalRealAiSuite,
  evalAnswerKeySuite,
  benchmarkFlawsSuite,
  evalRunnerSuite,
  portalFetchTabSuite,
  outsidePageReaderSuite,
  d2lConnectorSuite,
  pastCourseReadSuite,
  canvasConnectorSuite,
  moodleConnectorSuite,
  evalCourseSnapshotSuite,
  evalMessySuite,
  pptxNotesSuite,
  courseFirstSuite,
  documentReaderSuite,
  textRecognitionSuite,
  courseNameMatchSuite,
  groundingChecksSuite,
  markupSuite,
  courseSoFarSuite,
  browserTransportSuite,
  executionPolicySuite,
  appBrowserStartSuite,
  accessibleDescriptionsSuite,
  editorLabelSuite,
  diagnosticsSuite,
  stepScopeSuite,
  screenFillGuardSuite,
  questionAskSuite,
  ariaWidgetsSuite,
  ocrResponsivenessSuite,
  ocrPagesParallelSuite,
  courseReadAheadSuite,
  courseReadAgainSuite,
  progressWhereSuite,
  courseDueSuite,
  firstRunSuite,
  aiKeyCheckSuite,
  rehearsalKitSuite,
  taskModesSuite,
  homeworkPagesSuite,
  handInPageErrorSuite,
  reviewRunSuite,
  genericReaderSuite,
  statedFormatSuite,
  savingPageTypingSuite,
  changeRequestSuite,
  saveWatchSuite,
  requestHubSuite,
  handInSuite,
  chooserItemActsSuite,
  courseOutlineSuite,
  pdfExportSuite,
  externalAndEmailSweepSuite,
  proseMetricsSuite,
  calendarAndRemindersSuite,
  unifiedScheduleSuite,
  courseKnowledgeSuite,
  courseModelSuite,
  courseModelMigrationSuite,
  courseModelSafetySuite,
  courseModelDistillSuite,
  courseActivityPagesSuite,
  studyPlannerSuite,
  learnerProfileSuite,
  studyEngineSuite,
  studyServiceSuite,
  studyPracticeSuite,
  outsideSourcesSuite,
  coursePageSuite,
  studyPageSuite,
  studyEvalSuite,
  studyAnchorsSuite,
  studyRealCourseSuite,
  courseDefinitionTermsSuite,
  courseClaimTitlesSuite,
  courseSourceIdeaSuite,
  pageChromeWordsSuite,
  recordingToolWordsSuite,
  pageUnavailableSuite
]
