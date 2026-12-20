/**
 * Execution policy — what the app may do on a portal page in each completion mode.
 *
 * AGENTS.md principle 7 (amended 2026-12-11): the student picks how far the app goes —
 * Auto-Fill & Submit, Review first, Prepare only (and Step by step). The deterministic rules that
 * detect submit buttons, controls that save on click, pages that save while you type and payment
 * controls stay as the safety floor, but each is a gate that reads this table instead of a mode
 * string or a hardcoded constant. Every mode decision in the app reads `executionPolicy(mode)`.
 *
 * Pure: no I/O, no Electron. The table is the contract (roadmap A6, gates half):
 *
 * | field                    | prepare-only | fill-and-review | submit-steps | fill-and-submit |
 * |--------------------------|--------------|-----------------|--------------|-----------------|
 * | typeAnswers              | no           | yes             | yes          | yes             |
 * | typeIntoAutosavingPage   | no           | no (file+flag)  | no*          | yes*            |
 * | clickEditorReveal        | no           | yes             | yes          | yes             |
 * | clickPersist             | no           | no              | yes          | yes (today)     |
 * | submitSteps              | no           | no              | yes          | yes             |
 * | finalSubmit              | no           | no              | no           | yes             |
 * | persistScope (derived)   | none         | none            | question     | any             |
 * | fillSelfTracking         | never        | never           | never        | never           |
 * | answerPagePopups         | never        | never           | never        | never           |
 * | makePayments             | never        | never           | never        | never           |
 * | navigateAndRead          | yes          | yes             | yes          | yes             |
 *
 * `persistScope` is not a stored cell: it follows from the three rows above it and is what the click
 * gate reads (portal/safety/persist-gate.ts `gateControlClick`). `question`: a persisting control is clicked
 * only when the page's structure shows it acts on one question block (`ControlDescription.scope`,
 * browser/dom-extractor.ts); a control on the whole page, or of unknown scope, is left to the student,
 * so Step by step can check each question but never make the final submission. `any`: every
 * persisting control but a payment. `none`: no persisting control.
 *
 * * The A6 contract table says "yes" for the submit modes. Submit for me types into such a page
 *   (owner, 2026-12-18, D-2: it may already click every save and submit control, so a page keeping a
 *   draft is less than it is allowed; held, no submit mode could hand in a typed-text assignment on a
 *   Moodle or Canvas editor). Step by step, which never makes the final submission, holds too, except
 *   on a page that shows per-question checks (`holdsOnAutosavingPage`).
 *   An agent's run in a test build is Review first (persist-gate.ts test-build floor) and never types
 *   there.
 */
import type { PortalCompletionMode } from '@copilot/shared'

export interface ExecutionPolicy {
  readonly mode: PortalCompletionMode
  /** What the student sees for this mode (no internal names). */
  readonly label: string
  /** Type or select answers on the page. Off: answers are saved to a file and the task flagged. */
  readonly typeAnswers: boolean
  /** Type into a page that saves answers while you type (browser/autosave-guard.ts). */
  readonly typeIntoAutosavingPage: boolean
  /** Click a control classed `reveal` that opens a writing editor (compose / reply / new thread). */
  readonly clickEditorReveal: boolean
  /** Click a control classed `persist` (submit, post, save, start an attempt…; portal/safety/persist-gate.ts). */
  readonly clickPersist: boolean
  /** Click per-question check / submit-step buttons (answer walls). */
  readonly submitSteps: boolean
  /** Submit the whole assignment at the end. */
  readonly finalSubmit: boolean
  /**
   * Which persisting controls the click gate lets through (derived from `clickPersist`,
   * `submitSteps`, `finalSubmit`; see the table): `none`, `question` (only a control whose structure
   * shows it acts on one question block — never the whole assignment), or `any`.
   */
  readonly persistScope: PersistScope
  /** Fill a self-tracking control (to-do / mark-as-done checkbox; portal/safety/self-tracking.ts). Never. */
  readonly fillSelfTracking: false
  /** Answer a page pop-up ("Leave site?", "Start the quiz?") for the student (browser/page-dialog.ts). Never. */
  readonly answerPagePopups: false
  /** Pay for anything: click a payment control or type into a payment field. Never. */
  readonly makePayments: false
  /** Navigate and read: links, tabs, opening the task's page. */
  readonly navigateAndRead: true
  /**
   * Leave the task in its own tab for the student afterwards (today: every mode but Auto-Fill &
   * Submit). Not a table row; derived from `finalSubmit` so the tab choice follows the same policy.
   */
  readonly keepTabOpen: boolean
  /** Page-loop budget: modes that never step through answer walls need only a few passes (today 3 vs 70). */
  readonly maxSteps: number
}

/** Which persisting controls a mode may click (derived; see `ExecutionPolicy.persistScope`). */
export type PersistScope = 'none' | 'question' | 'any'

type ModeRow = Omit<
  ExecutionPolicy,
  'mode' | 'label' | 'fillSelfTracking' | 'answerPagePopups' | 'makePayments' | 'navigateAndRead' | 'keepTabOpen' | 'maxSteps' | 'persistScope'
>

/** A mode that may not make the final submission clicks only per-question persisting controls. */
function persistScopeOf(row: ModeRow): PersistScope {
  if (!row.clickPersist) return 'none'
  if (row.finalSubmit) return 'any'
  return row.submitSteps ? 'question' : 'none'
}

const ROWS: Record<PortalCompletionMode, ModeRow & { label: string }> = {
  'prepare-only': {
    label: 'Prepare only',
    typeAnswers: false,
    typeIntoAutosavingPage: false,
    clickEditorReveal: false,
    clickPersist: false,
    submitSteps: false,
    finalSubmit: false
  },
  'fill-and-review': {
    label: 'Review first',
    typeAnswers: true,
    typeIntoAutosavingPage: false,
    clickEditorReveal: true,
    clickPersist: false,
    submitSteps: false,
    finalSubmit: false
  },
  'submit-steps': {
    label: 'Step by step',
    typeAnswers: true,
    // Held, except on a page that lists a control submitting one question (a quiz's per-question
    // Check): the mode may press it, and it saves more than the draft the page keeps, so the mission
    // types there (`detectAutosaveHold`, `perQuestionChecks`). Elsewhere a saving page would keep the
    // whole draft on the portal without a question submit to go with it.
    typeIntoAutosavingPage: false,
    clickEditorReveal: true,
    clickPersist: true,
    submitSteps: true,
    finalSubmit: false
  },
  'fill-and-submit': {
    label: 'Submit for me',
    typeAnswers: true,
    typeIntoAutosavingPage: true, // it may click every save and submit control already (D-2)

    clickEditorReveal: true,
    clickPersist: true,
    submitSteps: true,
    finalSubmit: true
  }
}

function build(mode: PortalCompletionMode): ExecutionPolicy {
  const row = ROWS[mode]
  return Object.freeze({
    mode,
    ...row,
    fillSelfTracking: false as const,
    answerPagePopups: false as const,
    makePayments: false as const,
    navigateAndRead: true as const,
    persistScope: persistScopeOf(row),
    keepTabOpen: !row.finalSubmit,
    maxSteps: row.submitSteps ? 70 : 3
  })
}

const POLICIES: Readonly<Record<PortalCompletionMode, ExecutionPolicy>> = Object.freeze({
  'prepare-only': build('prepare-only'),
  'fill-and-review': build('fill-and-review'),
  'submit-steps': build('submit-steps'),
  'fill-and-submit': build('fill-and-submit')
})

export const COMPLETION_MODES: readonly PortalCompletionMode[] = Object.freeze(['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit'])

/** The mode a new task starts in: the student chooses anything further (principle 7). */
export const DEFAULT_COMPLETION_MODE: PortalCompletionMode = 'fill-and-review'

export function isPortalCompletionMode(v: unknown): v is PortalCompletionMode {
  return typeof v === 'string' && (COMPLETION_MODES as readonly string[]).includes(v)
}

/** The frozen policy for a mode. An unknown value gets the default mode's policy (Review first). */
export function executionPolicy(mode: PortalCompletionMode | string | null | undefined): ExecutionPolicy {
  return isPortalCompletionMode(mode) ? POLICIES[mode] : POLICIES[DEFAULT_COMPLETION_MODE]
}

/** For records that may carry no mode (replays, old flight logs): null when the value is not a mode. */
export function executionPolicyOrNull(mode: string | null | undefined): ExecutionPolicy | null {
  return isPortalCompletionMode(mode) ? POLICIES[mode] : null
}

/**
 * A test build: unpacked and started for development or by a harness. The same condition enables
 * the dev harness (dev-harness.ts). In a test build a run is held to the test-phase floor
 * (portal/safety/persist-gate.ts `testBuildRunMode`); a packaged build never is.
 */
export function isTestBuild(build: { isPackaged: boolean; env: Record<string, string | undefined> }): boolean {
  return !build.isPackaged && (Boolean(build.env.ELECTRON_RENDERER_URL) || build.env.DEV_HARNESS === '1')
}

/** What a task on a page that takes payment details says (every mode). */
export const PAYMENT_LEFT_TO_STUDENT_NOTE =
  "This page asks for payment details — the app never pays for anything, so nothing was entered or clicked. Paying is left to you."

/**
 * What a task says when the gate left a whole-assignment control to the student in a mode that
 * checks single questions only (policy `persistScope: 'question'`).
 */
export const FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE =
  'Submitting the whole assignment is left to you — this mode checks single questions only and never makes the final submit.'

/**
 * Whether a page that saves answers as they are typed stops the mission from typing. Only a mode
 * limited to single questions (`persistScope: 'question'`) is let through, and only where the page
 * shows a per-question check to press; Review first and Prepare only still hold.
 */
export function holdsOnAutosavingPage(policy: ExecutionPolicy, perQuestionChecks: boolean): boolean {
  if (policy.typeIntoAutosavingPage) return false
  return !(perQuestionChecks && policy.persistScope === 'question')
}

/** The end-of-task note of such a task: what was filled and checked, then the note above. */
export function finalSubmitLeftNote(filled: number, checkedSteps: number): string {
  const done =
    filled > 0 && checkedSteps > 0
      ? `Filled ${filled} answer(s) and checked ${checkedSteps} question(s)`
      : filled > 0
        ? `Filled ${filled} answer(s)`
        : checkedSteps > 0
          ? `Checked ${checkedSteps} saved question(s)`
          : 'Nothing was filled'
  return `${done}. ${FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE}`
}

/** What a downgraded task says (plain words, principle 10). */
export const TEST_BUILD_DOWNGRADE_NOTE = 'Submitting is off in test builds — filled for you to review.'
