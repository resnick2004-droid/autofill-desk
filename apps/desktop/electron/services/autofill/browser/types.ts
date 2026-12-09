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

export type BrowserEngine = 'chromium' | 'safari'

export interface BrowserTabTarget {
  appName: string
  engine: BrowserEngine
  /** Chromium numeric window id (or Safari window index) */
  windowId: string
  /** Chromium numeric tab id (or Safari tab index) */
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
}

export interface DomFigureDescriptor {
  id: string
  alt: string
  /** Inline base64 data (without data: prefix) if captured directly via canvas */
  dataBase64?: string
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp'
  /** Original image src URL for authenticated main-process fetch if canvas was CORS-tainted */
  srcUrl?: string
}

export interface DomPageSnapshot {
  target: BrowserTabTarget
  url: string
  title: string
  /** Cleaned document text in reading order with inline [[FIELD ...]] and [[FIGURE ...]] markers */
  documentText: string
  fields: DomFieldDescriptor[]
  figures: DomFigureDescriptor[]
  totalControlsOnPage: number
  alreadyAnsweredCount: number
  /** Per-question / per-part submit buttons detected on the page (e.g. WebAssign "Submit Answer", Pearson "Check Answer") */
  stepSubmitGroups?: DomStepSubmitGroup[]
  /** Whether a whole-assignment final submit button (e.g. "Submit Assignment", "Turn In") is visible */
  hasFinalSubmit?: boolean
  /** Whether the page contains an <input type="file"> upload control (presentation/paper dropbox) */
  hasFileUpload?: boolean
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
