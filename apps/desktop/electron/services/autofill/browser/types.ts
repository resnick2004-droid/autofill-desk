import type { AutoFillAccent, AutoFillSpeed } from '@copilot/shared'

export interface DomVisualConfig {
  speed: AutoFillSpeed
  showGlow: boolean
  scrollToField: boolean
  accent: AutoFillAccent
}

export const ACCENT_RGB: Record<AutoFillAccent, string> = {
  blue: '91, 140, 255',
  emerald: '62, 207, 142',
  violet: '167, 139, 250',
  rose: '251, 113, 133',
  amber: '245, 165, 36'
}

export const DEFAULT_VISUAL: DomVisualConfig = {
  speed: 'smooth',
  showGlow: true,
  scrollToField: true,
  accent: 'blue'
}

/**
 * Direct macOS browser HTML/DOM bridge (zero Chrome extension required).
 *
 * Uses macOS's built-in AppleScript `execute javascript` on the user's open browser
 * (Chrome, Brave, Edge, Arc, or Safari) when the user enables the browser's built-in
 * "Allow JavaScript from Apple Events" toggle.
 *
 * Key advantages over screenshot + OS mouse clicking:
 *  - Reads the ENTIRE webpage DOM (visible + off-screen + closed <select> dropdowns + tables + MathJax/KaTeX).
 *  - Locks onto the exact browser window & tab ID, so moving the mouse or switching tabs
 *    while Gemini thinks never breaks the fill or clicks into the wrong tab.
 *  - Verifies every filled value / checked state by reading the DOM back after filling.
 */

/**
 * 'chromium' / 'safari': a tab of the student's own browser, driven through AppleScript
 * (browser/transport-applescript.ts). 'app': a tab of the app's own browser — an Electron window on
 * the app's persistent portal session (browser/transport-owned.ts). browser/transport.ts routes by it.
 */
export type BrowserEngine = 'chromium' | 'safari' | 'app'

export interface BrowserTabTarget {
  /** The browser's name; 'AutoFill Desk' for a tab of the app's own browser */
  appName: string
  engine: BrowserEngine
  /** Chromium numeric window id (or Safari window index; the BrowserWindow id for an 'app' tab) */
  windowId: string
  /** Chromium numeric tab id (or Safari tab index; the webContents id for an 'app' tab) */
  tabId: string
  url: string
  title: string
}

export interface DomFieldOption {
  /** Option target ID (for radios/ARIA options) or option value/text (for <select>) */
  id: string
  label: string
}

export interface DomFieldDescriptor {
  id: string
  kind: 'text' | 'textarea' | 'contenteditable' | 'select' | 'radio-group' | 'checkbox'
  label: string
  options?: DomFieldOption[]
  placeholder?: string
  maxLength?: number
  /** If this field belongs to a question block with its own per-question Submit Answer button */
  qGroup?: string
  /** Set when this editable field was already submitted & marked INCORRECT by the platform (eligible for self-correction retry) */
  previousWrongValue?: string
  /**
   * The control's accessible description: the text its `aria-describedby` / `aria-details` name
   * (read even when hidden, e.g. a hover tooltip holding the expected answer form) plus a `title`
   * that differs from the label. Also shown as `description="…"` at the field's marker in
   * `documentText`. Bounded by DESCRIPTION_MAX_CHARS (browser/dom-extractor.ts).
   */
  description?: string
  /**
   * Structural facts the extractor saw about the control (input type, autocomplete, visibility,
   * labelled region, size of a multi-line box). Used to keep non-answer controls — search boxes,
   * pagination, sign-in fields, hidden helper inputs — out of answer slots
   * (portal/safety/non-answer-controls.ts), and to find the body of a written piece by structure
   * (portal/writing/open-writing.ts).
   */
  signals?: DomFieldSignals
}

export interface DomFieldSignals {
  inputType?: string
  name?: string
  autocomplete?: string
  /** Rendered at (near) zero size, clipped away or far off-screen */
  visuallyHidden?: boolean
  /** Inside a role="search" landmark (crossing shadow-root boundaries) */
  inSearch?: boolean
  /** Inside a form that also holds a password field (a sign-in form) */
  inLoginForm?: boolean
  /** aria-label of the nearest labelled landmark/group around the control (e.g. "Pagination") */
  region?: string
  /** An editable region (contenteditable): a rich-text editor, not a plain box */
  richText?: boolean
  /**
   * Rendered size in square CSS pixels of a multi-line box (textarea, editable region, textbox
   * widget); for the body of an editor's frame, the frame's size. Chooses the body of a written
   * piece by structure (portal/writing/open-writing.ts `findWritingEditor`).
   */
  area?: number
}

export interface DomStepSubmitGroup {
  groupId: string
  label: string
  heading: string
  unansweredFieldIds: string[]
  /** Editable fields inside this question block that were graded INCORRECT and can be retried */
  incorrectFieldIds: string[]
  /** Number of already-filled (autosaved) inputs inside this question block */
  filledInputCount: number
  /** Whether this question block is visibly unsubmitted (e.g. "[– / 9 Points]"), already graded/submitted, or unknown */
  submissionState: 'unsubmitted' | 'submitted' | 'unknown'
  /** Parsed remaining submission attempts if shown on the question (null when not shown) */
  remainingAttempts: number | null
  /**
   * What the block's submit control acts on, from structure only (portal/safety/persist-gate.ts
   * `ControlScope`): `question` when the page holds at least two disjoint blocks that each hold
   * answer fields and carry their own submit control (so this block holds a strict subset of the
   * page's answer fields); otherwise `page`. Absent (older snapshots): unknown.
   */
  scope?: 'question' | 'page'
  /** The block's submit control belongs to a form that takes payment details (never clicked). */
  paymentForm?: boolean
}

export interface DomFigureDescriptor {
  id: string
  alt: string
  /** Inline base64 data (without data: prefix) if captured directly via canvas */
  dataBase64?: string
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp'
  /** Original image src URL for authenticated main-process fetch if canvas was CORS-tainted */
  srcUrl?: string
  /**
   * The image's accessible description: text named by `aria-describedby` / `aria-details` (hidden
   * or not) and the rendered caption of the figure it alone illustrates. Also shown as
   * `description="…"` at the figure's marker. Bounded by DESCRIPTION_MAX_CHARS.
   */
  description?: string
}

/**
 * One embedded frame (`<iframe>`/`<frame>`) found anywhere on the page — light DOM, inside (nested)
 * open shadow roots, or inside readable same-origin frames. See portal/fallback/embedded-frames.ts.
 */
export interface EmbeddedFrameInfo {
  /** Raw `src` attribute */
  src: string
  /** Absolute address of the frame (its current address when readable, else the resolved `src`) */
  resolvedSrc: string
  /** title / aria-label / name */
  title: string
  /** Number of shadow roots enclosing the frame (0 = light DOM) */
  shadowDepth: number
  /** Number of frames enclosing the frame (0 = top document) */
  frameDepth: number
  width: number
  height: number
  /** Frame area / top viewport area, capped at 1 */
  areaShare: number
  visible: boolean
  /** The frame's document can be read from the page (same origin, loaded) */
  readable: boolean
  /** The frame's address is on another origin than the page */
  crossOrigin: boolean
  /** Visible text length inside the frame (readable frames only; 0 otherwise) */
  textLength: number
  /** MIME type of a readable frame's document (e.g. text/html, application/pdf) */
  contentType?: string
}

export interface EmbeddedFrameScan {
  /** Visible text of the page itself (incl. open shadow roots; excl. frames and navigation chrome), capped */
  ownTextLength: number
  viewportWidth: number
  viewportHeight: number
  frames: EmbeddedFrameInfo[]
}

/** A control that already holds a value when the page was read (never offered to the solver). */
export type DomAnsweredControl = Pick<DomFieldDescriptor, 'kind' | 'label' | 'placeholder' | 'options' | 'signals'> & {
  value?: string
}

export interface DomPageSnapshot {
  target: BrowserTabTarget
  /** Every embedded frame on the page (see portal/fallback/embedded-frames.ts); absent on older captures */
  embeddedFrames?: EmbeddedFrameScan
  url: string
  title: string
  /** Cleaned document text in reading order with inline [[FIELD ...]] and [[FIGURE ...]] markers */
  documentText: string
  /**
   * `documentText` without what the walk read inside page chrome: navigation and search landmarks,
   * the page's own header and footer, bars and menus of commands, an editor's own frame
   * (page-scripts/src/shared/chrome.ts). What the page itself says, so a course menu's tool names
   * ("Video Assignment") never name the task. Its field markers stay as the extractor wrote them
   * (the safety passes rewrite only `documentText`): read it for words, never for fields. Absent
   * on older captures.
   */
  contentText?: string
  fields: DomFieldDescriptor[]
  figures: DomFigureDescriptor[]
  totalControlsOnPage: number
  alreadyAnsweredCount: number
  /** What the already-answered controls are (so search/sort/page controls can be discounted). */
  answeredControls?: DomAnsweredControl[]
  /** Per-question / per-part submit buttons detected on the page (e.g. WebAssign "Submit Answer", Pearson "Check Answer") */
  stepSubmitGroups?: DomStepSubmitGroup[]
  /**
   * The page's own instructions: rendered text of the main content outside every question block
   * and outside navigation / banner / footer / complementary / search landmarks. Set only when the
   * page has question blocks (per-question submit groups, or the field-holding branches of the fields'
   * common container); bounded by PAGE_INSTRUCTIONS_MAX_CHARS (browser/dom-extractor.ts).
   * dom-solver.ts carries it into every answer call as `<assignment_instructions>`.
   */
  pageInstructions?: string
  /** Whether a whole-assignment final submit button (e.g. "Submit Assignment", "Turn In") is visible */
  hasFinalSubmit?: boolean
  /** Whether the page contains an <input type="file"> upload control (presentation/paper dropbox) */
  hasFileUpload?: boolean
  /** The page has an element with role="timer" (a running countdown: a timed assessment). */
  hasTimer?: boolean
  /**
   * Payment fields on the page (standard `autocomplete` payment tokens or card fields;
   * page-scripts/src/shared/payment.ts). Never in `fields`, never typed into in any mode; the task is flagged.
   */
  paymentFieldCount?: number
  /**
   * Set when self-tracking controls (to-do / "mark as done" / progress checkboxes) were removed from
   * `fields` so nothing ever ticks them (see portal/safety/self-tracking.ts). `todoChecklist` means the
   * whole page is a to-do list — the work is what its entries describe, not a form.
   */
  selfTracking?: {
    todoChecklist: boolean
    entries: string[]
    untouchedCount: number
    reason: string
  }
  /**
   * Controls removed from `fields` because they are not answer slots (search, pagination, sort,
   * hidden helper inputs, sign-in fields — see portal/safety/non-answer-controls.ts).
   */
  nonAnswerControls?: Array<{ label: string; reason: string }>
}

export interface DomAnswerAction {
  id: string
  action: 'fill' | 'select' | 'check' | 'skip'
  /** Exact text for fill/select, or chosen option id for radio-group */
  value: string
}

export interface DomFillReport {
  filled: Array<{ id: string; label: string; value: string }>
  failed: Array<{ id: string; reason: string }>
}

export type DomCaptureOutcome =
  | { ok: true; snapshot: DomPageSnapshot }
  | {
      ok: false
      reason:
        | 'unsupported-platform'
        | 'no-browser'
        | 'js-apple-events-disabled'
        | 'automation-denied'
        | 'restricted-page'
        | 'error'
      browserName?: string
      message: string
    }


export interface DomSingleFillResult {
  ok: boolean
  id: string
  value: string
  reason?: string
}

/** How a new tab is opened (`openNewBrowserTab`). */
export interface OpenTabOptions {
  /**
   * The tab is opened only to read (course material, a table of contents, an outside page). In the
   * app's own browser it then cannot send a changing request to another site (reading-tabs.ts): a
   * course entry that is the door to an outside tool cannot hand the student over. The student's
   * own browser has no such control; there the option changes nothing.
   */
  readOnly?: boolean
}
