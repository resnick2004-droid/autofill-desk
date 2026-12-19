import { type StatedFormat } from './stated-format'
import { type PortalDeliverableKind, type PortalWorkLane } from '@copilot/shared'

export interface DeliverableDetectionResult {
  isDeliverablePage: boolean
  kind: PortalDeliverableKind
  hasFileUpload: boolean
  hasOnlyCommentInputs: boolean
  requiresRecording: boolean
  isProctoredExam: boolean
  requiresProctoring: boolean
  reason: string
}

export interface WorkLaneClassification {
  workLane: PortalWorkLane
  appPartHint: string
  studentPartHint: string
}

export type DeliverableSlideLayout =
  | 'bullets'
  | 'two-column'
  | 'callout'
  | 'table'
  | 'metrics'
  | 'process'
  | 'photo-split'
  | 'chart-split'
  | 'diagram'
  | 'statement'
  | 'roadmap'
  | 'timeline'
  | 'comparison'

export interface DeliverableMetricCard {
  value: string
  label: string
  detail?: string
}

export interface DeliverableProcessStep {
  stepTitle: string
  detail: string
}

export interface DeliverableSlideSpec {
  heading: string
  bullets: string[]
  speakerNotes: string
  kicker?: string
  layout?: DeliverableSlideLayout
  callout?: string
  rightColumn?: string[]
  tableRows?: string[][]
  /** Dynamic, slide-specific heading for the left column (never a hardcoded template label). */
  leftHeading?: string
  /** Dynamic, slide-specific heading for the right column (never a hardcoded template label). */
  rightHeading?: string
  /** Dynamic, slide-specific heading for the hero callout banner (never a hardcoded template label). */
  calloutHeading?: string
  /** 2-3 concrete KPI / big-stat cards for `layout: 'metrics'`. */
  metrics?: DeliverableMetricCard[]
  /** 3-4 numbered horizontal flow steps for `layout: 'process'` / `'diagram'`. */
  steps?: DeliverableProcessStep[]
  /** Optional 2-5 concrete visual keywords for Wikimedia Commons photography (e.g. "Oahu valley rainforest Hawaii"). */
  imageQuery?: string
  /** Optional contextual section eyebrow (e.g. "1 · Market Structure", "3 · Macro Conditions"). */
  sectionLabel?: string
  /** Optional crisp vector icon name (from icon-library.ts). */
  icon?: string
}

export interface DeliverableSectionSpec {
  heading: string
  paragraphs: string[]
}

export interface DeliverableBlueprint {
  title: string
  subtitle: string
  kind: PortalDeliverableKind
  slides: DeliverableSlideSpec[]
  sections: DeliverableSectionSpec[]
  citations: string[]
  humanStepsRemaining: string[]
  /**
   * What the reference check kept off the References (applyReferenceCheck), carried across
   * re-checks (Refine, coverage repair) so a reference flagged once stays counted and listed.
   */
  referenceCheck?: ReferenceCheckRecord
  /**
   * The format the instructions state (portal/deliver/stated-format.ts), applied when the Word file
   * is built and kept with the blueprint so Refine and the coverage repair rebuild it the same way.
   * Absent = today's layout.
   */
  statedFormat?: StatedFormat
}

export interface ReferenceCheckRecord {
  /** References left in the References section after the check (all match a sent source). */
  verified: number
  /** Author matches a sent source, title does not; `source` is the title of that source. */
  titleMismatch: Array<{ citation: string; source: string }>
  /** Match no source that was sent to the writer. */
  noSentSource: string[]
}
